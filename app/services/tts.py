import atexit
import asyncio
import ctypes
import gc
import hashlib
import json
import os
import re
import shutil
import subprocess
import threading
import time
import unicodedata
import wave
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

from pydub import AudioSegment

try:
    from services import dubbing_context
except ImportError:
    from app.services import dubbing_context


# FFmpeg/ffprobe run hundreds of times in a long voiceover job.  A detached
# Windows child must not depend on a terminal pipe that may be closed while the
# job is still running.
MEDIA_CREATIONFLAGS = getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0

try:
    import edge_tts
except Exception:
    edge_tts = None


# =========================================================
# CONFIG
# =========================================================

INPUT_SRT = "app/output/vietnamese.srt"
VIDEO_FILE = "app/downloads/test2.mp4"
TTS_FOLDER = "app/temp/tts"
OUTPUT_AUDIO = "app/output/vietnamese_voice.wav"
MANIFEST_FILE = "app/output/tts_manifest.json"


# =========================================================
# REUP AI TTS PROVIDER
# =========================================================
#
# Primary:
#   VieNeu-TTS v3 Turbo, local ONNX/CPU
#
# Voice presets:
#   hai_dang -> Hải Đăng (default)
#   truc_ly  -> Trúc Ly
#
# Can override before launching Reup AI:
#   set REUP_TTS_VOICE=hai_dang
#   set REUP_TTS_VOICE=truc_ly
#
# Optional:
#   set REUP_VIENEU_BACKEND=onnx
#   set REUP_TTS_EDGE_FALLBACK=1
# =========================================================

TTS_PROVIDER = (
    os.getenv(
        "REUP_TTS_PROVIDER",
        "vieneu",
    )
    .strip()
    .lower()
)
VOICE_PITCH_SEMITONES = 0.0
TTS_PRONUNCIATION_DICT = ""
CHARACTER_VOICE_MAP = None


def normalize_voice_pitch(value, default: float = 0.0) -> float:
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return default
    if parsed != parsed or parsed in (float("inf"), float("-inf")):
        return default
    return round(max(-6.0, min(6.0, parsed)), 1)


def parse_pronunciation_dict(raw: str | None) -> list[tuple[str, str]]:
    entries: list[tuple[str, str]] = []
    for line in str(raw or "").splitlines():
        s = line.strip()
        if not s or s.startswith("#"):
            continue
        sep = "=>" if "=>" in s else ("=" if "=" in s else (":" if ":" in s else ""))
        if not sep:
            continue
        src, dst = s.split(sep, 1)
        src, dst = src.strip(), dst.strip()
        if src and dst:
            entries.append((src, dst))
    return entries


def prepare_tts_spoken_text(text: str, pronunciation_dict: str | None = None) -> str:
    """Normalize Vietnamese spoken symbols/abbreviations and apply custom TTS pronunciation rules."""
    spoken = str(text or "").strip()
    if not spoken:
        return spoken
    if dubbing_context.is_non_speech_sfx_cue(spoken):
        return ""
    raw_dict = TTS_PRONUNCIATION_DICT if pronunciation_dict is None else pronunciation_dict
    for src, dst in parse_pronunciation_dict(raw_dict):
        pattern = re.compile(rf"(?<!\w){re.escape(src)}(?!\w)", flags=re.IGNORECASE)
        spoken = pattern.sub(dst, spoken)
    # Natural Vietnamese spoken expansions (audio-only, never touches subtitle text)
    spoken = re.sub(r"(\d+(?:[.,]\d+)?)\s*%", r"\1 phần trăm", spoken)
    spoken = re.sub(r"\b(\d{1,4})\s*[-–~]\s*(\d{1,4})\b", r"\1 đến \2", spoken)
    spoken = re.sub(r"\bTP\.?\s*HCM\b", "thành phố Hồ Chí Minh", spoken, flags=re.IGNORECASE)
    spoken = re.sub(r"\bCEO\b", "xi i ô", spoken)
    return spoken

VIENEU_BACKEND = (
    os.getenv(
        "REUP_VIENEU_BACKEND",
        "onnx",
    )
    .strip()
    .lower()
    or "onnx"
)

try:
    # ONNX Runtime defaults to half the logical cores (capped at eight).  The
    # turbo mode below runs two independent engines, so four threads each keeps
    # the i5-12450H busy without oversubscribing it.
    VIENEU_THREADS = int(os.getenv("REUP_VIENEU_THREADS", "0"))
except ValueError:
    VIENEU_THREADS = 0

def _available_memory_gb():
    """Return currently available physical RAM, or zero when it cannot be read."""
    try:
        if os.name == "nt":
            class _MemoryStatus(ctypes.Structure):
                _fields_ = [
                    ("dwLength", ctypes.c_ulong), ("dwMemoryLoad", ctypes.c_ulong),
                    ("ullTotalPhys", ctypes.c_ulonglong), ("ullAvailPhys", ctypes.c_ulonglong),
                    ("ullTotalPageFile", ctypes.c_ulonglong), ("ullAvailPageFile", ctypes.c_ulonglong),
                    ("ullTotalVirtual", ctypes.c_ulonglong), ("ullAvailVirtual", ctypes.c_ulonglong),
                    ("ullAvailExtendedVirtual", ctypes.c_ulonglong),
                ]
            status = _MemoryStatus()
            status.dwLength = ctypes.sizeof(_MemoryStatus)
            if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(status)):
                return status.ullAvailPhys / (1024 ** 3)
        else:
            available_pages = os.sysconf("SC_AVPHYS_PAGES")
            page_size = os.sysconf("SC_PAGE_SIZE")
            return available_pages * page_size / (1024 ** 3)
    except (AttributeError, OSError, ValueError):
        pass
    return 0.0


def _auto_tts_workers():
    """Use two ONNX sessions when CPU and free RAM leave room (~450 MB per session)."""
    if (os.cpu_count() or 1) >= 6 and _available_memory_gb() >= 3.5:
        return 2
    return 1


_tts_workers_setting = os.getenv("REUP_TTS_ONNX_WORKERS", "auto").strip().lower()
if _tts_workers_setting == "auto":
    TTS_ONNX_WORKERS = _auto_tts_workers()
else:
    try:
        TTS_ONNX_WORKERS = max(1, min(int(_tts_workers_setting), 2))
    except ValueError:
        TTS_ONNX_WORKERS = _auto_tts_workers()

try:
    VIENEU_TEMPERATURE = float(
        os.getenv(
            "REUP_VIENEU_TEMPERATURE",
            "0.8",
        )
    )
except ValueError:
    VIENEU_TEMPERATURE = 0.8

EDGE_FALLBACK_ENABLED = (
    os.getenv(
        "REUP_TTS_EDGE_FALLBACK",
        "1",
    )
    .strip()
    .lower()
    in {
        "1",
        "true",
        "yes",
        "on",
    }
)

VOICE_ALIASES = {
    "hai_dang": "Hải Đăng",
    "hai dang": "Hải Đăng",
    "hải đăng": "Hải Đăng",
    "truc_ly": "Trúc Ly",
    "truc ly": "Trúc Ly",
    "trúc ly": "Trúc Ly",
    "nam_minh": "Hải Đăng",
    "nam minh": "Hải Đăng",
    "hoai_my": "vi-VN-HoaiMyNeural",
}

EDGE_VOICE_PROFILES = {
    "vi-VN-HoaiMyNeural": ("vi-VN-HoaiMyNeural", "+0Hz", "+0%"),
    "vi-VN-NamMinhNeural": ("vi-VN-NamMinhNeural", "+0Hz", "+0%"),
    "hoai_my_tram": ("vi-VN-HoaiMyNeural", "-6Hz", "+4%"),
    "nam_minh_tram": ("vi-VN-NamMinhNeural", "-6Hz", "+4%"),
    "hoai_my_shorts": ("vi-VN-HoaiMyNeural", "+8Hz", "+8%"),
    "nam_minh_shorts": ("vi-VN-NamMinhNeural", "+8Hz", "+8%"),
    # English voices
    "en-US-JennyNeural": ("en-US-JennyNeural", "+0Hz", "+0%"),
    "en-US-GuyNeural": ("en-US-GuyNeural", "+0Hz", "+0%"),
    "en-US-AriaNeural": ("en-US-AriaNeural", "+0Hz", "+0%"),
    "en-US-AndrewNeural": ("en-US-AndrewNeural", "+0Hz", "+0%"),
    "en-GB-SoniaNeural": ("en-GB-SoniaNeural", "+0Hz", "+0%"),
    "en-GB-RyanNeural": ("en-GB-RyanNeural", "+0Hz", "+0%"),
    # Multi-language Edge-TTS voices
    "zh-CN-XiaoxiaoNeural": ("zh-CN-XiaoxiaoNeural", "+0Hz", "+0%"),
    "zh-CN-YunxiNeural": ("zh-CN-YunxiNeural", "+0Hz", "+0%"),
    "zh-CN-XiaoyiNeural": ("zh-CN-XiaoyiNeural", "+0Hz", "+0%"),
    "zh-CN-YunjianNeural": ("zh-CN-YunjianNeural", "+0Hz", "+0%"),
    "ja-JP-NanamiNeural": ("ja-JP-NanamiNeural", "+0Hz", "+0%"),
    "ja-JP-KeitaNeural": ("ja-JP-KeitaNeural", "+0Hz", "+0%"),
    "ko-KR-SunHiNeural": ("ko-KR-SunHiNeural", "+0Hz", "+0%"),
    "ko-KR-InJoonNeural": ("ko-KR-InJoonNeural", "+0Hz", "+0%"),
    "th-TH-PremwadeeNeural": ("th-TH-PremwadeeNeural", "+0Hz", "+0%"),
    "th-TH-NiwatNeural": ("th-TH-NiwatNeural", "+0Hz", "+0%"),
    "id-ID-GadisNeural": ("id-ID-GadisNeural", "+0Hz", "+0%"),
    "id-ID-ArdiNeural": ("id-ID-ArdiNeural", "+0Hz", "+0%"),
    "ms-MY-YasminNeural": ("ms-MY-YasminNeural", "+0Hz", "+0%"),
    "ms-MY-OsmanNeural": ("ms-MY-OsmanNeural", "+0Hz", "+0%"),
    "fil-PH-BlessicaNeural": ("fil-PH-BlessicaNeural", "+0Hz", "+0%"),
    "fil-PH-AngeloNeural": ("fil-PH-AngeloNeural", "+0Hz", "+0%"),
    "hi-IN-SwaraNeural": ("hi-IN-SwaraNeural", "+0Hz", "+0%"),
    "hi-IN-MadhurNeural": ("hi-IN-MadhurNeural", "+0Hz", "+0%"),
    "km-KH-SreymomNeural": ("km-KH-SreymomNeural", "+0Hz", "+0%"),
    "km-KH-PisethNeural": ("km-KH-PisethNeural", "+0Hz", "+0%"),
    "my-MM-NilarNeural": ("my-MM-NilarNeural", "+0Hz", "+0%"),
    "my-MM-ThihaNeural": ("my-MM-ThihaNeural", "+0Hz", "+0%"),
    "lo-LA-KeomanyNeural": ("lo-LA-KeomanyNeural", "+0Hz", "+0%"),
    "lo-LA-ChanthavongNeural": ("lo-LA-ChanthavongNeural", "+0Hz", "+0%"),
    "fr-FR-DeniseNeural": ("fr-FR-DeniseNeural", "+0Hz", "+0%"),
    "fr-FR-HenriNeural": ("fr-FR-HenriNeural", "+0Hz", "+0%"),
    "es-ES-ElviraNeural": ("es-ES-ElviraNeural", "+0Hz", "+0%"),
    "es-ES-AlvaroNeural": ("es-ES-AlvaroNeural", "+0Hz", "+0%"),
    "de-DE-KatjaNeural": ("de-DE-KatjaNeural", "+0Hz", "+0%"),
    "de-DE-ConradNeural": ("de-DE-ConradNeural", "+0Hz", "+0%"),
    "ru-RU-SvetlanaNeural": ("ru-RU-SvetlanaNeural", "+0Hz", "+0%"),
    "ru-RU-DmitryNeural": ("ru-RU-DmitryNeural", "+0Hz", "+0%"),
    "pt-BR-FranciscaNeural": ("pt-BR-FranciscaNeural", "+0Hz", "+0%"),
    "pt-BR-AntonioNeural": ("pt-BR-AntonioNeural", "+0Hz", "+0%"),
    "it-IT-ElsaNeural": ("it-IT-ElsaNeural", "+0Hz", "+0%"),
    "it-IT-DiegoNeural": ("it-IT-DiegoNeural", "+0Hz", "+0%"),
    "tr-TR-EmelNeural": ("tr-TR-EmelNeural", "+0Hz", "+0%"),
    "tr-TR-AhmetNeural": ("tr-TR-AhmetNeural", "+0Hz", "+0%"),
    "ar-SA-ZariyahNeural": ("ar-SA-ZariyahNeural", "+0Hz", "+0%"),
    "ar-SA-HamedNeural": ("ar-SA-HamedNeural", "+0Hz", "+0%"),
    "pl-PL-ZofiaNeural": ("pl-PL-ZofiaNeural", "+0Hz", "+0%"),
    "pl-PL-MarekNeural": ("pl-PL-MarekNeural", "+0Hz", "+0%"),
    "nl-NL-ColetteNeural": ("nl-NL-ColetteNeural", "+0Hz", "+0%"),
    "nl-NL-MaartenNeural": ("nl-NL-MaartenNeural", "+0Hz", "+0%"),
}

DEFAULT_VOICE_BY_LANGUAGE = {
    "vi": "Trúc Ly",
    "en": "en-US-JennyNeural",
    "zh": "zh-CN-XiaoxiaoNeural",
    "ja": "ja-JP-NanamiNeural",
    "ko": "ko-KR-SunHiNeural",
    "th": "th-TH-PremwadeeNeural",
    "id": "id-ID-GadisNeural",
    "ms": "ms-MY-YasminNeural",
    "fil": "fil-PH-BlessicaNeural",
    "hi": "hi-IN-SwaraNeural",
    "km": "km-KH-SreymomNeural",
    "my": "my-MM-NilarNeural",
    "lo": "lo-LA-KeomanyNeural",
    "fr": "fr-FR-DeniseNeural",
    "es": "es-ES-ElviraNeural",
    "de": "de-DE-KatjaNeural",
    "ru": "ru-RU-SvetlanaNeural",
    "pt": "pt-BR-FranciscaNeural",
    "it": "it-IT-ElsaNeural",
    "tr": "tr-TR-EmelNeural",
    "ar": "ar-SA-ZariyahNeural",
    "pl": "pl-PL-ZofiaNeural",
    "nl": "nl-NL-ColetteNeural",
}


def default_voice_for_language(target_language):
    code = str(target_language or "vi").strip().lower()
    return DEFAULT_VOICE_BY_LANGUAGE.get(code, "Trúc Ly")


def resolve_voice_for_target_language(voice_name, target_language=None):
    normalized = normalize_voice_name(voice_name)
    target = str(target_language or "vi").strip().lower() or "vi"
    if target == "vi":
        return normalized
    if normalized in EDGE_VOICE_PROFILES and not normalized.startswith("vi-"):
        return normalized
    return default_voice_for_language(target)


_EDGE_PROBE_LOCK = threading.Lock()
_EDGE_PROBE_CACHE = {"checked_at": 0.0, "ok": False}


def _edge_tts_online_available() -> bool:
    """Return True when internet/Edge-TTS is enabled and reachable."""
    if _is_offline_mode() or not _edge_fallback_allowed() or edge_tts is None:
        return False
    now = time.monotonic()
    with _EDGE_PROBE_LOCK:
        if now - _EDGE_PROBE_CACHE["checked_at"] < 120.0:
            return _EDGE_PROBE_CACHE["ok"]
    ok = False
    try:
        import socket
        with socket.create_connection(("speech.platform.bing.com", 443), timeout=2.5):
            ok = True
    except OSError:
        ok = False
    with _EDGE_PROBE_LOCK:
        _EDGE_PROBE_CACHE["checked_at"] = now
        _EDGE_PROBE_CACHE["ok"] = ok
    return ok


def resolve_auto_voice(voice_name):
    """Resolve 'auto' to fast online Edge-TTS when online, or local VieNeu when offline."""
    raw = str(voice_name or "").strip().lower()
    if raw in {"auto", "tu_dong", "tự động"}:
        return "vi-VN-HoaiMyNeural" if _edge_tts_online_available() else "Trúc Ly"
    return normalize_voice_name(voice_name)


def _effective_tts_provider():
    resolved = resolve_auto_voice(VOICE)
    return "edge" if resolved in EDGE_VOICE_PROFILES else TTS_PROVIDER


def normalize_voice_name(value):
    raw = str(value or "").strip()

    if not raw:
        return "Trúc Ly"

    if raw.lower() in {"auto", "tu_dong", "tự động"}:
        return "auto"

    return VOICE_ALIASES.get(
        raw.lower(),
        raw,
    )


VOICE = normalize_voice_name(
    os.getenv(
        "REUP_TTS_VOICE",
        "Trúc Ly",
    )
)

# Edge fallback only. VieNeu remains primary.
EDGE_VOICE = "vi-VN-HoaiMyNeural"
_DEAD_EDGE_VOICES = set()
SECONDARY_VOICE = None
EDGE_RATE = "+0%"
EDGE_PITCH = "+0Hz"

MAX_RETRIES = 3

# Existing timing behavior is preserved.
# We only lower the warning threshold so very large atempo changes are visible.
COMFORT_SPEED_WARNING = 1.22

# Toc do doc co ban. 1.00 = toc do goc 1.0x.
try:
    BASE_TTS_SPEED = float(
        os.getenv("REUP_TTS_SPEED", "1.00")
    )
except ValueError:
    BASE_TTS_SPEED = 1.00

BASE_TTS_SPEED = max(0.5, min(BASE_TTS_SPEED, 2.0))


# =========================================================
# VIENEU ENGINE - LAZY SINGLETON
# =========================================================

_VIENEU_ENGINE = None
_VIENEU_VOICE_IDS = None
_PARALLEL_VIENEU = threading.local()
_PARALLEL_VIENEU_ENGINES = []
_PARALLEL_VIENEU_LOCK = threading.Lock()


def _close_vieneu():
    global _VIENEU_ENGINE

    engine = _VIENEU_ENGINE

    _VIENEU_ENGINE = None

    engines = [engine] if engine is not None else []
    with _PARALLEL_VIENEU_LOCK:
        engines.extend(_PARALLEL_VIENEU_ENGINES)
        _PARALLEL_VIENEU_ENGINES.clear()

    for item in engines:
        try:
            item.close()
        except Exception:
            pass


atexit.register(
    _close_vieneu
)


def _create_vieneu_engine():
    """Create one local VieNeu engine with the configured ONNX thread budget."""
    try:
        from vieneu import Vieneu
    except Exception as error:
        raise RuntimeError(
            "Chua cai VieNeu-TTS. "
            "Chay: venv\\Scripts\\python.exe -m pip install -U vieneu"
        ) from error

    kwargs = {"backend": VIENEU_BACKEND}
    # Divide a bounded CPU budget between ONNX engines. This avoids each
    # concurrent model independently claiming half of all logical processors.
    workers = TTS_ONNX_WORKERS if _parallel_onnx_enabled() else 1
    thread_budget = VIENEU_THREADS or min(8, max(4, (os.cpu_count() or 4) - 2))
    kwargs["threads"] = max(1, thread_budget // workers)
    return Vieneu(**kwargs)


def _vieneu_fallback_voice_for_edge(voice_key):
    """Map Vietnamese Edge-TTS profiles to local offline VieNeu ONNX voices."""
    key = str(voice_key or "").strip()
    lower = key.lower()
    if lower in {"trúc ly", "truc ly", "truc_ly"} or lower.startswith("vi-vn-hoaimy") or lower.startswith("hoai_my"):
        return "Trúc Ly"
    if lower in {"hải đăng", "hai dang", "hai_dang", "nam minh", "nam_minh"} or lower.startswith("vi-vn-namminh") or lower.startswith("nam_minh"):
        return "Hải Đăng"
    return None


def _get_vieneu_engine(voice_name=None):
    global _VIENEU_ENGINE
    global _VIENEU_VOICE_IDS

    target_voice = voice_name or VOICE

    if _VIENEU_ENGINE is not None:
        return _VIENEU_ENGINE

    print(
        "\n[VieNeu] Dang load v3 Turbo..."
    )

    print(
        f"[VieNeu] Backend: {VIENEU_BACKEND}"
    )

    _VIENEU_ENGINE = _create_vieneu_engine()

    try:
        voices = (
            _VIENEU_ENGINE
            .list_preset_voices()
        )

        _VIENEU_VOICE_IDS = {
            item[1]
            if (
                isinstance(
                    item,
                    (list, tuple),
                )
                and len(item) >= 2
            )
            else str(item)
            for item in voices
        }

    except Exception:
        _VIENEU_VOICE_IDS = None

    if (
        _VIENEU_VOICE_IDS
        and target_voice
        not in _VIENEU_VOICE_IDS
    ):
        available = ", ".join(
            sorted(
                _VIENEU_VOICE_IDS
            )
        )

        raise RuntimeError(
            f"VieNeu khong co voice '{target_voice}'. "
            f"Available: {available}"
        )

    print(
        f"[VieNeu] Voice: {target_voice}"
    )

    print(
        "[VieNeu] Ready."
    )

    return _VIENEU_ENGINE


def _get_parallel_vieneu_engine():
    """Return one ONNX engine per worker thread; sessions must not be shared."""
    engine = getattr(_PARALLEL_VIENEU, "engine", None)
    if engine is None:
        engine = _create_vieneu_engine()
        _PARALLEL_VIENEU.engine = engine
        with _PARALLEL_VIENEU_LOCK:
            _PARALLEL_VIENEU_ENGINES.append(engine)
    return engine


def set_voice(
    voice_name
):
    global VOICE

    resolved = resolve_auto_voice(
        voice_name
    )

    VOICE = resolved

    return VOICE


# =========================================================
# TIME UTILS
# =========================================================

def srt_time_to_ms(
    time_text: str
):
    hours, minutes, rest = (
        time_text.split(":")
    )

    seconds, milliseconds = (
        rest.split(",")
    )

    return (
        int(hours) * 3600000
        + int(minutes) * 60000
        + int(seconds) * 1000
        + int(milliseconds)
    )


# =========================================================
# READ SRT
# =========================================================

def read_srt(
    file_path
):
    if not os.path.exists(
        file_path
    ):
        raise FileNotFoundError(
            f"Khong tim thay file: {file_path}"
        )

    with open(
        file_path,
        "r",
        encoding="utf-8-sig",
    ) as file:
        content = file.read()

    blocks = re.split(
        r"\n\s*\n",
        content.strip(),
    )

    results = []

    for block in blocks:
        lines = (
            block.strip()
            .splitlines()
        )

        if len(lines) < 3:
            continue

        try:
            subtitle_id = int(
                lines[0].strip()
            )
        except ValueError:
            continue

        if " --> " not in lines[1]:
            continue

        start, end = (
            lines[1].split(
                " --> ",
                1,
            )
        )

        text = " ".join(
            line.strip()
            for line in lines[2:]
        )

        start_ms = (
            srt_time_to_ms(
                start.strip()
            )
        )

        end_ms = (
            srt_time_to_ms(
                end.strip()
            )
        )

        results.append(
            {
                "id":
                    subtitle_id,

                "start":
                    start.strip(),

                "end":
                    end.strip(),

                "start_ms":
                    start_ms,

                "end_ms":
                    end_ms,

                "duration_ms":
                    end_ms
                    - start_ms,

                "text":
                    text,
            }
        )

    return results


# =========================================================
# DURATION HELPERS
# =========================================================

def get_video_duration_ms(
    video_path
):
    if not os.path.exists(
        video_path
    ):
        return None

    command = [
        "ffprobe",
        "-v",
        "error",
        "-show_entries",
        "format=duration",
        "-of",
        "default=noprint_wrappers=1:nokey=1",
        video_path,
    ]

    result = subprocess.run(
        command,
        capture_output=True,
        text=True,
        check=True,
        stdin=subprocess.DEVNULL,
        creationflags=MEDIA_CREATIONFLAGS,
    )

    seconds = float(
        result.stdout.strip()
    )

    return int(
        seconds * 1000
    )


def get_audio_duration(
    audio_path
):
    # VieNeu and FFmpeg clips are PCM WAV. Reading their header avoids
    # launching ffprobe twice for every subtitle in a long job.
    if str(audio_path).lower().endswith(".wav"):
        try:
            with wave.open(str(audio_path), "rb") as wav:
                frame_rate = wav.getframerate()
                if frame_rate > 0 and wav.getnframes() > 0:
                    return wav.getnframes() / frame_rate
        except (OSError, EOFError, wave.Error):
            pass
    command = [
        "ffprobe",
        "-v",
        "error",
        "-show_entries",
        "format=duration",
        "-of",
        "default=noprint_wrappers=1:nokey=1",
        audio_path,
    ]

    result = subprocess.run(
        command,
        capture_output=True,
        text=True,
        check=True,
        stdin=subprocess.DEVNULL,
        creationflags=MEDIA_CREATIONFLAGS,
    )

    return float(
        result.stdout.strip()
    )


# =========================================================
# VIENEU LOCAL TTS
# =========================================================

def generate_vieneu_tts(
    text,
    output_path,
    engine=None,
    voice_override=None,
):
    target_voice = normalize_voice_name(voice_override) if voice_override else VOICE
    engine = engine or _get_vieneu_engine(voice_name=target_voice)

    audio = engine.infer(
        text=str(text).strip(),
        voice=target_voice,
        temperature=
            VIENEU_TEMPERATURE,
    )

    if audio is None or len(audio) == 0:
        raise RuntimeError(
            "VieNeu tra ve audio rong."
        )

    output = Path(
        output_path
    )

    output.parent.mkdir(
        parents=True,
        exist_ok=True,
    )

    engine.save(
        audio,
        str(output),
    )

    if (
        not output.exists()
        or output.stat().st_size <= 0
    ):
        raise RuntimeError(
            "VieNeu khong tao duoc WAV."
        )


# =========================================================
# EDGE FALLBACK
# =========================================================

_EDGE_PACE_LOCK = threading.Lock()
_LAST_EDGE_REQ_AT = 0.0
_EDGE_LOOP_LOCK = threading.Lock()
_EDGE_ASYNC_LOOP = None


def _get_edge_async_loop():
    """Maintain one persistent background asyncio loop so Edge-TTS avoids 3,000+ loop startups."""
    global _EDGE_ASYNC_LOOP
    with _EDGE_LOOP_LOCK:
        if _EDGE_ASYNC_LOOP is not None and _EDGE_ASYNC_LOOP.is_running():
            return _EDGE_ASYNC_LOOP
        loop = asyncio.new_event_loop()
        thread = threading.Thread(target=loop.run_forever, name="reup-edge-tts-loop", daemon=True)
        thread.start()
        _EDGE_ASYNC_LOOP = loop
        return loop


def _run_edge_coro(coro):
    loop = _get_edge_async_loop()
    future = asyncio.run_coroutine_threadsafe(coro, loop)
    return future.result(timeout=75)


def _edge_local_prosody_filter(edge_pitch: str, edge_rate: str) -> str:
    """Apply preset pitch/rate locally via FFmpeg so Microsoft's v2 SSML endpoint never rejects custom prosody."""
    pitch_factor = 1.0
    rate_factor = 1.0
    m_pitch = re.fullmatch(r"([+-]?\d+(?:\.\d+)?)Hz", str(edge_pitch or "").strip(), re.IGNORECASE)
    if m_pitch:
        hz = float(m_pitch.group(1))
        if abs(hz) > 0.1:
            pitch_factor = max(0.85, min(1.18, 1.0 + hz * 0.0065))
    m_rate = re.fullmatch(r"([+-]?\d+(?:\.\d+)?)%", str(edge_rate or "").strip())
    if m_rate:
        pct = float(m_rate.group(1))
        if abs(pct) > 0.1:
            rate_factor = max(0.75, min(1.35, 1.0 + pct / 100.0))
    if abs(pitch_factor - 1.0) < 0.005 and abs(rate_factor - 1.0) < 0.005:
        return ""
    tempo = max(0.5, min(2.0, rate_factor / pitch_factor))
    return f"asetrate={int(round(24000 * pitch_factor))},aresample=44100,atempo={tempo:.4f}"


async def _generate_edge_mp3_once(
    text,
    output_path,
    voice_override=None,
):
    if edge_tts is None:
        raise RuntimeError(
            "edge-tts chua duoc cai."
        )

    target_key = normalize_voice_name(voice_override) if voice_override else VOICE
    profile = EDGE_VOICE_PROFILES.get(target_key)
    edge_voice = profile[0] if profile else EDGE_VOICE
    clean_text = str(text or "").strip() or "."
    communicate = edge_tts.Communicate(
        text=clean_text,
        voice=edge_voice,
        boundary="SentenceBoundary",
    )

    await communicate.save(
        output_path
    )


_DEAD_BING_VOICES: dict[str, float] = {}
_GOOGLE_TTS_LOCAL = threading.local()


def _google_tts_lang_for_voice(edge_voice: str) -> str:
    prefix = str(edge_voice or "vi-VN").split("-", 1)[0].strip().lower()
    if prefix == "zh":
        return "zh-CN"
    return prefix or "vi"


def _split_tts_chunks(text: str, max_chars: int = 175) -> list[str]:
    cleaned = re.sub(r"\s+", " ", str(text or "").strip()) or "."
    if len(cleaned) <= max_chars:
        return [cleaned]
    parts: list[str] = []
    remaining = cleaned
    while len(remaining) > max_chars:
        window = remaining[:max_chars]
        cut = -1
        for sep in (". ", "! ", "? ", "; ", ", ", " "):
            idx = window.rfind(sep)
            if idx >= max_chars // 3:
                cut = idx + len(sep)
                break
        if cut <= 0:
            cut = max_chars
        chunk = remaining[:cut].strip()
        if chunk:
            parts.append(chunk)
        remaining = remaining[cut:].strip()
    if remaining:
        parts.append(remaining)
    return parts or [cleaned[:max_chars]]


def _generate_google_online_mp3(text: str, output_path: str, lang: str = "vi") -> None:
    """Fast keep-alive online TTS failover when Microsoft Bing ReadAloud drops requests."""
    import requests as _tts_requests

    session = getattr(_GOOGLE_TTS_LOCAL, "session", None)
    if session is None:
        session = _tts_requests.Session()
        session.headers.update({"User-Agent": "Mozilla/5.0"})
        _GOOGLE_TTS_LOCAL.session = session

    chunks = _split_tts_chunks(text, max_chars=175)
    mp3_parts: list[bytes] = []
    for chunk in chunks:
        resp = session.get(
            "https://translate.googleapis.com/translate_tts",
            params={"ie": "UTF-8", "client": "gtx", "tl": lang, "q": chunk},
            timeout=10,
        )
        resp.raise_for_status()
        if not resp.content or len(resp.content) < 64:
            raise RuntimeError("Online TTS returned empty audio.")
        mp3_parts.append(resp.content)
    Path(output_path).parent.mkdir(parents=True, exist_ok=True)
    Path(output_path).write_bytes(b"".join(mp3_parts))


def generate_edge_fallback(
    text,
    output_wav,
    voice_override=None,
):
    global _LAST_EDGE_REQ_AT
    output_wav = str(output_wav)
    temp_mp3 = output_wav + ".edge.mp3"

    target_key = normalize_voice_name(voice_override) if voice_override else VOICE
    profile = EDGE_VOICE_PROFILES.get(target_key)
    edge_voice, edge_pitch, edge_rate = profile or (EDGE_VOICE, EDGE_PITCH, EDGE_RATE)
    prosody_af = _edge_local_prosody_filter(edge_pitch, edge_rate)

    try:
        bing_cooldown_until = _DEAD_BING_VOICES.get(edge_voice, 0.0)
        bing_ok = False
        if time.monotonic() >= bing_cooldown_until and edge_tts is not None:
            with _EDGE_PACE_LOCK:
                now = time.monotonic()
                wait = 0.03 - (now - _LAST_EDGE_REQ_AT)
                if wait > 0:
                    time.sleep(wait)
                _LAST_EDGE_REQ_AT = time.monotonic()
            try:
                _run_edge_coro(
                    _generate_edge_mp3_once(
                        text,
                        temp_mp3,
                        voice_override=voice_override,
                    )
                )
                bing_ok = os.path.isfile(temp_mp3) and os.path.getsize(temp_mp3) > 64
            except Exception as bing_err:
                _DEAD_BING_VOICES[edge_voice] = time.monotonic() + 300.0
                print(f"[TTS Online] Edge ({edge_voice}) tam nghen ({type(bing_err).__name__}) -> chuyen sang Online TTS du phong sieu toc.")

        if not bing_ok:
            _generate_google_online_mp3(
                str(text or ""),
                temp_mp3,
                lang=_google_tts_lang_for_voice(edge_voice),
            )

        ffmpeg_cmd = [
            "ffmpeg",
            "-nostdin",
            "-y",
            "-i",
            temp_mp3,
        ]
        if prosody_af:
            ffmpeg_cmd.extend(["-af", prosody_af])
        ffmpeg_cmd.extend([
            "-ar",
            "44100",
            "-ac",
            "2",
            output_wav,
        ])

        subprocess.run(
            ffmpeg_cmd,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            check=True,
            stdin=subprocess.DEVNULL,
            creationflags=MEDIA_CREATIONFLAGS,
        )

    finally:
        try:
            if os.path.exists(temp_mp3):
                os.remove(temp_mp3)
        except OSError:
            pass


# =========================================================
# GENERATE ONE TTS CLIP
# =========================================================

def _write_silent_pcm_wav(
    output_path: str | Path,
    duration_ms: int = 100,
    sample_rate: int = 44100,
    channels: int = 2,
) -> None:
    """Write a valid silent 16-bit PCM WAV file atomically."""
    out = Path(output_path)
    out.parent.mkdir(parents=True, exist_ok=True)
    nframes = max(1, int(round(sample_rate * max(1, int(duration_ms)) / 1000.0)))
    silence = b"\x00" * (nframes * channels * 2)
    tmp = out.with_name(f"{out.name}.tmp.wav")
    try:
        with wave.open(str(tmp), "wb") as wf:
            wf.setnchannels(channels)
            wf.setsampwidth(2)
            wf.setframerate(sample_rate)
            wf.writeframes(silence)
        os.replace(tmp, out)
    except Exception:
        tmp.unlink(missing_ok=True)
        raise


def generate_tts(
    text,
    output_path,
    engine=None,
    voice_override=None,
):
    text = prepare_tts_spoken_text(text)
    if not text:
        _write_silent_pcm_wav(output_path, duration_ms=100)
        return
    active_voice = resolve_auto_voice(voice_override) if voice_override else resolve_auto_voice(VOICE)
    provider = "edge" if active_voice in EDGE_VOICE_PROFILES else TTS_PROVIDER
    profile = EDGE_VOICE_PROFILES.get(active_voice)
    edge_backend_voice = profile[0] if profile else EDGE_VOICE

    # If offline mode is active or Microsoft's backend for this Edge voice already
    # failed in this session, route directly to local VieNeu without wasting retries.
    if provider == "edge" and (_is_offline_mode() or edge_backend_voice in _DEAD_EDGE_VOICES):
        local_vn = _vieneu_fallback_voice_for_edge(active_voice)
        if local_vn:
            provider = "vieneu"
            active_voice = local_vn

    if provider not in {
        "vieneu",
        "edge",
    }:
        raise ValueError(
            f"TTS provider khong hop le: "
            f"{provider}"
        )

    last_error = None

    for attempt in range(
        1,
        MAX_RETRIES + 1,
    ):
        try:
            if provider == "vieneu":
                if _VIENEU_VOICE_IDS and active_voice not in _VIENEU_VOICE_IDS:
                    mapped_vn = _vieneu_fallback_voice_for_edge(active_voice)
                    if mapped_vn and mapped_vn in _VIENEU_VOICE_IDS:
                        active_voice = mapped_vn
                generate_vieneu_tts(
                    text,
                    output_path,
                    engine=engine,
                    voice_override=active_voice,
                )
            else:
                generate_edge_fallback(
                    text,
                    output_path,
                    voice_override=active_voice,
                )

            if (
                os.path.exists(
                    output_path
                )
                and os.path.getsize(
                    output_path
                ) > 0
            ):
                return

            raise RuntimeError(
                "TTS file rong."
            )

        except Exception as error:
            last_error = error

            print(
                f"TTS {provider} loi "
                f"{attempt}/{MAX_RETRIES}: "
                f"{error}"
            )

            if (
                provider == "vieneu"
                and _edge_fallback_allowed()
            ):
                print(
                    "[TTS] Thu Edge-TTS fallback..."
                )

                try:
                    generate_edge_fallback(
                        text,
                        output_path,
                        voice_override=active_voice,
                    )

                    if (
                        os.path.exists(
                            output_path
                        )
                        and os.path.getsize(
                            output_path
                        ) > 0
                    ):
                        return

                except Exception as fallback_error:
                    print(
                        "[TTS] Edge fallback loi: "
                        + str(
                            fallback_error
                        )
                    )
            elif provider == "edge":
                local_vn_voice = _vieneu_fallback_voice_for_edge(active_voice)
                err_name = type(error).__name__
                err_msg = str(error).lower()
                is_voice_dead = (
                    "403" in err_msg
                    or "getaddrinfo" in err_msg
                    or "cannot connect" in err_msg
                    or "timed out" in err_msg
                    or err_name in {"WSServerHandshakeError", "NoAudioReceived", "ClientConnectorError", "TimeoutError"}
                )
                if local_vn_voice and (is_voice_dead or attempt >= MAX_RETRIES):
                    if is_voice_dead:
                        _DEAD_EDGE_VOICES.add(edge_backend_voice)
                    print(f"[TTS] Edge-TTS ({edge_backend_voice}) bi chan/loi -> tu dong chuyen sang VieNeu offline ({local_vn_voice})...")
                    try:
                        generate_vieneu_tts(
                            text,
                            output_path,
                            engine=engine or _get_parallel_vieneu_engine(),
                            voice_override=local_vn_voice,
                        )
                        if os.path.exists(output_path) and os.path.getsize(output_path) > 0:
                            return
                    except Exception as vn_error:
                        print(f"[TTS] VieNeu offline fallback loi: {vn_error}")

            if attempt >= MAX_RETRIES:
                raise last_error

            wait_time = (
                attempt * 2
            )

            print(
                f"Thu lai sau "
                f"{wait_time}s..."
            )

            time.sleep(
                wait_time
            )


# =========================================================
# BUILD ATEMPO FILTER
# =========================================================

def build_atempo_filter(
    speed_ratio
):
    filters = []
    ratio = float(
        speed_ratio
    )

    while ratio > 2.0:
        filters.append(
            "atempo=2.0"
        )
        ratio /= 2.0

    while ratio < 0.5:
        filters.append(
            "atempo=0.5"
        )
        ratio /= 0.5

    filters.append(
        f"atempo={ratio:.6f}"
    )

    return ",".join(
        filters
    )


# =========================================================
# FIT AUDIO TO SUBTITLE SLOT
# =========================================================

def _trim_pcm_silence(
    frames,
    framerate: int,
    *,
    lead_pad_ms: float = 15.0,
    tail_pad_ms: float = 45.0,
    threshold_ratio: float = 0.015,
):
    """Trim leading and trailing TTS dead silence so voice starts right when the subtitle appears."""
    import numpy as np

    total = frames.shape[0]
    if total <= 0 or framerate <= 0:
        return frames
    amp = np.max(np.abs(frames), axis=1) if frames.ndim == 2 else np.abs(frames)
    peak = float(np.max(amp))
    if peak < 120.0:
        # Deliberately silent / SFX placeholder clip — keep untouched.
        return frames
    threshold = max(180.0, peak * float(threshold_ratio))
    active = np.flatnonzero(amp >= threshold)
    if active.size == 0:
        return frames

    lead_pad = int(round((lead_pad_ms / 1000.0) * framerate))
    tail_pad = int(round((tail_pad_ms / 1000.0) * framerate))
    start_idx = max(0, int(active[0]) - lead_pad)
    end_idx = min(total, int(active[-1]) + 1 + tail_pad)
    if end_idx - start_idx < max(1, int(0.04 * framerate)):
        return frames
    if start_idx == 0 and end_idx == total:
        return frames

    trimmed = frames[start_idx:end_idx].copy()
    fade_samples = min(int(round(0.005 * framerate)), trimmed.shape[0] // 4)
    if fade_samples > 1:
        if start_idx > 0:
            ramp_in = np.linspace(0.0, 1.0, num=fade_samples, dtype=np.float32)[:, None]
            trimmed[:fade_samples] *= ramp_in
        if end_idx < total:
            ramp_out = np.linspace(1.0, 0.0, num=fade_samples, dtype=np.float32)[:, None]
            trimmed[-fade_samples:] *= ramp_out
    return trimmed


def _measure_active_wav_duration(input_file: str) -> float | None:
    """Measure WAV speech duration after trimming dead leading/trailing silence."""
    if not str(input_file).lower().endswith(".wav"):
        return None
    try:
        with wave.open(str(input_file), "rb") as src:
            nchannels = src.getnchannels()
            sampwidth = src.getsampwidth()
            framerate = src.getframerate()
            comptype = src.getcomptype()
            nframes = src.getnframes()
            if comptype != "NONE" or sampwidth != 2 or framerate <= 0 or nframes <= 0 or nchannels not in (1, 2):
                return None
            raw_bytes = src.readframes(nframes)
        import numpy as np

        samples = np.frombuffer(raw_bytes, dtype="<i2")
        if samples.size == 0:
            return None
        frames = samples.reshape(-1, nchannels).astype(np.float32)
        trimmed = _trim_pcm_silence(frames, framerate)
        return trimmed.shape[0] / float(framerate)
    except Exception:
        return None


def _trim_wav_file_in_place(wav_path: str) -> float | None:
    """Trim leading/trailing silence from an already-rendered 16-bit PCM WAV file."""
    try:
        with wave.open(str(wav_path), "rb") as src:
            nchannels = src.getnchannels()
            sampwidth = src.getsampwidth()
            framerate = src.getframerate()
            comptype = src.getcomptype()
            nframes = src.getnframes()
            if comptype != "NONE" or sampwidth != 2 or framerate <= 0 or nframes <= 0 or nchannels not in (1, 2):
                return None
            raw_bytes = src.readframes(nframes)
        import numpy as np

        samples = np.frombuffer(raw_bytes, dtype="<i2")
        if samples.size == 0:
            return None
        frames = samples.reshape(-1, nchannels).astype(np.float32)
        trimmed = _trim_pcm_silence(frames, framerate)
        if trimmed.shape[0] == frames.shape[0]:
            return frames.shape[0] / float(framerate)
        pcm_out = np.clip(np.rint(trimmed), -32768, 32767).astype("<i2")
        partial = str(wav_path) + ".trim.wav"
        with wave.open(partial, "wb") as dst:
            dst.setnchannels(nchannels)
            dst.setsampwidth(2)
            dst.setframerate(framerate)
            dst.writeframes(pcm_out.tobytes())
        os.replace(partial, str(wav_path))
        return pcm_out.shape[0] / float(framerate)
    except Exception:
        try:
            os.remove(str(wav_path) + ".trim.wav")
        except OSError:
            pass
        return None


def _fast_pcm_wav_to_44k_stereo(input_file: str, output_file: str) -> tuple[float, float] | None:
    """Convert uncompressed 16-bit PCM WAV to 44.1kHz stereo WAV in memory without spawning ffmpeg."""
    if not str(input_file).lower().endswith(".wav"):
        return None
    try:
        with wave.open(str(input_file), "rb") as src:
            nchannels = src.getnchannels()
            sampwidth = src.getsampwidth()
            framerate = src.getframerate()
            comptype = src.getcomptype()
            nframes = src.getnframes()
            if comptype != "NONE" or sampwidth != 2 or framerate <= 0 or nframes <= 0 or nchannels not in (1, 2):
                return None
            orig_duration = nframes / float(framerate)
            raw_bytes = src.readframes(nframes)
        import numpy as np

        samples = np.frombuffer(raw_bytes, dtype="<i2")
        if samples.size == 0:
            return None
        if nchannels == 2:
            frames = samples.reshape(-1, 2).astype(np.float32)
        else:
            frames = samples.astype(np.float32)[:, None]

        frames = _trim_pcm_silence(frames, framerate)

        if framerate != 44100:
            out_len = max(1, int(round(frames.shape[0] * (44100.0 / float(framerate)))))
            x_old = np.linspace(0.0, 1.0, num=frames.shape[0], endpoint=False, dtype=np.float64)
            x_new = np.linspace(0.0, 1.0, num=out_len, endpoint=False, dtype=np.float64)
            if frames.shape[1] == 1:
                col = np.interp(x_new, x_old, frames[:, 0])
                stereo = np.column_stack((col, col))
            else:
                left = np.interp(x_new, x_old, frames[:, 0])
                right = np.interp(x_new, x_old, frames[:, 1])
                stereo = np.column_stack((left, right))
        else:
            stereo = np.repeat(frames, 2, axis=1) if frames.shape[1] == 1 else frames

        pcm_out = np.clip(np.rint(stereo), -32768, 32767).astype("<i2")
        partial = str(output_file) + ".partial.wav"
        with wave.open(partial, "wb") as dst:
            dst.setnchannels(2)
            dst.setsampwidth(2)
            dst.setframerate(44100)
            dst.writeframes(pcm_out.tobytes())
        os.replace(partial, str(output_file))
        final_dur = pcm_out.shape[0] / 44100.0
        return orig_duration, final_dur
    except Exception:
        try:
            os.remove(str(output_file) + ".partial.wav")
        except OSError:
            pass
        return None


def fit_audio(
    input_file,
    output_file,
    target_duration_seconds,
    max_slot_seconds=None,
    pitch_override=None,
):
    original_duration = get_audio_duration(input_file)
    active_duration = _measure_active_wav_duration(str(input_file)) or original_duration
    speed_ratio = float(BASE_TTS_SPEED)

    # Gently speed up only when active speech would otherwise spill into the next subtitle cue
    # so the previous sentence finishes cleanly before the next subtitle jumps (zero overlap).
    if max_slot_seconds is not None and float(max_slot_seconds) >= 0.35 and active_duration > 0:
        projected = active_duration / max(0.5, speed_ratio)
        if projected > float(max_slot_seconds):
            needed = active_duration / float(max_slot_seconds)
            speed_ratio = min(1.45, max(speed_ratio, needed))

    pitch_st = normalize_voice_pitch(
        VOICE_PITCH_SEMITONES if pitch_override is None else pitch_override
    )
    has_pitch = abs(pitch_st) >= 0.1
    if abs(speed_ratio - 1.0) <= 0.005 and not has_pitch:
        fast_result = _fast_pcm_wav_to_44k_stereo(str(input_file), str(output_file))
        if fast_result is not None:
            orig_d, final_duration = fast_result
            overflow_seconds = max(
                0.0,
                final_duration - max(float(target_duration_seconds), 0.0),
            )
            return {
                "original_duration": orig_d,
                "final_duration": final_duration,
                "speed": speed_ratio,
                "overflow_seconds": overflow_seconds,
            }

    if has_pitch:
        pitch_factor = 2.0 ** (pitch_st / 12.0)
        tempo_comp = max(0.5, min(2.0, speed_ratio / pitch_factor))
        atempo_filter = (
            f"aresample=44100,asetrate={int(round(44100 * pitch_factor))},"
            f"aresample=44100,{build_atempo_filter(tempo_comp)}"
        )
    else:
        atempo_filter = build_atempo_filter(speed_ratio)

    partial_output = str(output_file) + ".partial.wav"
    command = [
        "ffmpeg",
        "-nostdin",
        "-y",
        "-i",
        input_file,
        "-filter:a",
        atempo_filter,
        "-ar",
        "44100",
        "-ac",
        "2",
        partial_output,
    ]

    for attempt in range(3):
        try:
            if os.path.exists(partial_output):
                os.remove(partial_output)
            subprocess.run(
                command,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.PIPE,
                text=True,
                encoding="utf-8",
                errors="replace",
                check=True,
                creationflags=MEDIA_CREATIONFLAGS,
            )
            if not os.path.isfile(partial_output) or os.path.getsize(partial_output) <= 44:
                raise RuntimeError("FFmpeg tao WAV rong.")
            os.replace(partial_output, output_file)
            break
        except (OSError, subprocess.CalledProcessError, RuntimeError) as error:
            if attempt == 2:
                try:
                    os.remove(partial_output)
                except FileNotFoundError:
                    pass
                detail = (
                    (error.stderr or "").strip()[-500:]
                    if isinstance(error, subprocess.CalledProcessError)
                    else str(error)
                )
                raise RuntimeError(
                    f"FFmpeg khong xu ly duoc clip TTS sau 3 lan: {detail}"
                ) from error
            time.sleep(0.5 * (attempt + 1))

    final_duration = _trim_wav_file_in_place(str(output_file)) or get_audio_duration(
        output_file
    )

    overflow_seconds = max(
        0.0,
        final_duration
        - max(
            float(target_duration_seconds),
            0.0,
        ),
    )

    return {
        "original_duration": original_duration,
        "final_duration": final_duration,
        "speed": speed_ratio,
        "overflow_seconds": overflow_seconds,
    }


# =========================================================
# JSON
# =========================================================

def save_json(
    data,
    output_path
):
    directory = os.path.dirname(
        output_path
    )

    if directory:
        os.makedirs(
            directory,
            exist_ok=True,
        )

    with open(
        output_path,
        "w",
        encoding="utf-8",
    ) as file:
        json.dump(
            data,
            file,
            ensure_ascii=False,
            indent=2,
        )


# =========================================================
# CACHE NAME
# =========================================================

def _safe_voice_slug():
    if VOICE == "Hải Đăng":
        return "hai_dang"

    if VOICE == "Trúc Ly":
        return "truc_ly"

    import unicodedata

    normalized = unicodedata.normalize("NFKD", VOICE).encode("ascii", "ignore").decode("ascii")
    value = normalized.replace("đ", "d").replace("Đ", "D").lower().replace(" ", "_")
    value = re.sub(r"[^a-z0-9_]+", "", value)
    return value or "voice"


def _tts_file_paths(subtitle_id, voice_slug):
    raw_wav = os.path.join(
        TTS_FOLDER,
        (
            f"{subtitle_id:04d}"
            f"_raw_"
            f"{TTS_PROVIDER}_"
            f"{voice_slug}.wav"
        ),
    )
    fitted_wav = os.path.join(
        TTS_FOLDER,
        f"{subtitle_id:04d}.wav",
    )
    return raw_wav, fitted_wav


def _is_offline_mode():
    return str(os.getenv("REUP_OFFLINE_MODE", "")).strip().lower() in {"1", "true", "yes", "on"}


def _is_stability_mode():
    return str(os.getenv("REUP_STABILITY_MODE", "")).strip().lower() in {"1", "true", "yes", "on"}


def _edge_fallback_allowed():
    if _is_offline_mode():
        return False
    env_flag = os.getenv("REUP_TTS_EDGE_FALLBACK")
    if env_flag is not None:
        return env_flag.strip().lower() in {"1", "true", "yes", "on"}
    return EDGE_FALLBACK_ENABLED


def _parallel_onnx_enabled():
    if _is_stability_mode():
        return False
    workers_env = os.getenv("REUP_TTS_ONNX_WORKERS", "").strip()
    if workers_env == "1":
        return False
    return (
        _effective_tts_provider() == "vieneu"
        and VIENEU_BACKEND == "onnx"
        and TTS_ONNX_WORKERS > 1
    )


def _generate_parallel_raw_tts(
    pending,
    on_progress=None,
    total_count=None,
    already_done=0,
):
    """Generate independent subtitle lines concurrently with separate ONNX engines.

    Each worker owns an engine because the ONNX engine serializes its sessions.
    Two workers are intentionally the maximum: this uses extra RAM while keeping
    the CPU and laptop thermals stable for the rest of the pipeline.
    """
    if not pending:
        return

    total = total_count or (len(pending) + already_done)
    print(
        f"\n[TTS Turbo] Tao {len(pending)} cau bang {TTS_ONNX_WORKERS} ONNX engines "
        f"({VIENEU_THREADS or 'auto'} luong/engine)."
    )

    def run_one(text, output_path, voice_name=None):
        generate_tts(
            text,
            output_path,
            engine=_get_parallel_vieneu_engine(),
            voice_override=voice_name,
        )
        return output_path

    executor = ThreadPoolExecutor(max_workers=TTS_ONNX_WORKERS)
    try:
        futures = {}
        for item in pending:
            if len(item) >= 5:
                index, subtitle_id, text, output_path, voice_name = item[:5]
            else:
                index, subtitle_id, text, output_path = item[:4]
                voice_name = None
            futures[executor.submit(run_one, text, output_path, voice_name)] = (index, subtitle_id)
        completed = 0
        for future in as_completed(futures):
            index, subtitle_id = futures[future]
            future.result()
            completed += 1
            if on_progress is not None:
                on_progress("raw", already_done + completed, total)
            print(
                f"[TTS Turbo] {completed}/{len(pending)} xong "
                f"(subtitle {index}, ID {subtitle_id})."
            )
    except Exception:
        executor.shutdown(wait=False, cancel_futures=True)
        raise
    else:
        executor.shutdown(wait=True)


# =========================================================
# CREATE ALL TTS CLIPS
# =========================================================

_FEMALE_VOICE_TOKENS = (
    "hoai my", "hoaimy", "truc ly", "trucly", "ngoc huyen", "ngochuyen",
    "ngoc linh", "ngoclinh", "ngoc tran", "ngoctran", "doan trang", "doantrang",
    "thuc doan", "thucdoan", "my duyen", "myduyen", "mai anh", "maianh",
    "quynh anh", "quynhanh", "thuy dung", "thuydung", "kim thanh", "kimthanh",
    "pham tuyen", "phamtuyen", "jenny", "aria", "sonia", "natasha",
)
_MALE_VOICE_TOKENS = (
    "nam minh", "namminh", "hai dang", "haidang", "quoc tuan", "quoctuan",
    "minh duc", "minhduc", "minh triet", "minhtriet", "duc tri", "ductri",
    "quang son", "quangson", "thai son", "thaison", "thanh binh", "thanhbinh",
    "thien minh", "thienminh", "thien tam duc", "thientamduc",
    "xuan vinh", "xuanvinh", "adam", "guy", "ryan", "andrew",
)


def _normalize_voice_label(voice_name: str | None) -> str:
    text = unicodedata.normalize("NFKD", str(voice_name or ""))
    ascii_text = "".join(ch for ch in text if not unicodedata.combining(ch)).replace("đ", "d").replace("Đ", "D")
    return re.sub(r"[_\-\s]+", " ", ascii_text).strip().lower()


def _voice_gender(voice_name: str | None) -> str | None:
    norm = _normalize_voice_label(voice_name)
    if not norm:
        return None
    if any(tok in norm for tok in _FEMALE_VOICE_TOKENS):
        return "female"
    if any(tok in norm for tok in _MALE_VOICE_TOKENS):
        return "male"
    return None


def _subtitle_bounds_ms(subtitle: dict) -> tuple[int, int]:
    if "start_ms" in subtitle and "end_ms" in subtitle:
        return int(subtitle["start_ms"]), int(subtitle["end_ms"])
    return srt_time_to_ms(subtitle["start"]), srt_time_to_ms(subtitle["end"])


def estimate_subtitle_pitches(subtitles: list[dict], wav_path: str | Path) -> dict[int, float | None]:
    """Estimate per-subtitle median fundamental frequency (Hz) via YIN CMND."""
    import numpy as np

    result: dict[int, float | None] = {}
    path = Path(wav_path)
    if not path.is_file() or not subtitles:
        return result
    try:
        with wave.open(str(path), "rb") as wf:
            sr = int(wf.getframerate())
            channels = int(wf.getnchannels())
            sampwidth = int(wf.getsampwidth())
            nframes = int(wf.getnframes())
            if sr <= 0 or sampwidth != 2 or nframes <= 0:
                return result
            raw = np.frombuffer(wf.readframes(nframes), dtype="<i2").astype(np.float32) / 32768.0
    except (OSError, wave.Error, ValueError):
        return result

    if channels > 1:
        raw = raw.reshape(-1, channels).mean(axis=1)

    win_len = max(320, int(round(sr * 0.040)))
    half_win = win_len // 2
    hop = max(120, int(round(sr * 0.015)))
    min_lag = max(2, int(sr / 450.0))
    max_lag = min(half_win - 1, int(sr / 75.0))
    if max_lag <= min_lag:
        return result
    tau_scale = np.arange(1, max_lag + 1, dtype=np.float32)

    for sub in subtitles:
        sid = int(sub["id"])
        s_ms, e_ms = _subtitle_bounds_ms(sub)
        s_idx = max(0, int(s_ms * sr / 1000))
        e_idx = min(len(raw), int(e_ms * sr / 1000))
        seg = raw[s_idx:e_idx]
        if len(seg) < win_len:
            result[sid] = None
            continue
        f0_vals: list[float] = []
        for i in range(0, len(seg) - win_len + 1, hop):
            frame = seg[i:i + win_len]
            if float(np.sqrt(np.mean(frame * frame))) < 0.015:
                continue
            x = frame[:half_win]
            d = np.zeros(max_lag + 1, dtype=np.float32)
            for tau in range(1, max_lag + 1):
                diff = x - frame[tau:tau + half_win]
                d[tau] = float(np.dot(diff, diff))
            cs = np.cumsum(d[1:])
            cmnd = np.ones(max_lag + 1, dtype=np.float32)
            cmnd[1:] = d[1:] * tau_scale / np.maximum(cs, 1e-9)
            cand = np.where(cmnd[min_lag:max_lag] < 0.20)[0]
            if len(cand):
                tau = min_lag + int(cand[0])
                while tau + 1 < max_lag and cmnd[tau + 1] < cmnd[tau]:
                    tau += 1
                f0_vals.append(float(sr) / float(tau))
        result[sid] = round(float(np.median(f0_vals)), 1) if f0_vals else None
    return result


def _load_speaker_roles(job_dir: Path | None) -> dict[int, str]:
    if job_dir is None:
        return {}
    roles_path = job_dir / "speaker_roles.json"
    if not roles_path.is_file():
        return {}
    try:
        data = json.loads(roles_path.read_text(encoding="utf-8"))
    except (OSError, ValueError, TypeError):
        return {}
    if not isinstance(data, dict):
        return {}
    roles: dict[int, str] = {}
    for k, v in data.items():
        gender = str(v or "").strip().lower()
        if gender in {"male", "female"}:
            try:
                roles[int(k)] = gender
            except (TypeError, ValueError):
                pass
    return roles


def _assign_multi_voice_speakers(
    subtitles: list[dict],
    primary_voice: str,
    secondary_voice: str,
    *,
    speaker_roles: dict[int, str] | None = None,
    source_audio_path: str | Path | None = None,
) -> list[tuple[str, str]]:
    """Assign primary/secondary voice per subtitle line using LLM speaker roles or acoustic F0."""
    import numpy as np

    cleaned_texts = [
        (str(sub.get("text") or "").lstrip("-— ").strip() or str(sub.get("text") or ""))
        for sub in subtitles
    ]
    g_primary = _voice_gender(primary_voice)
    g_secondary = _voice_gender(secondary_voice)
    opposite_genders = bool(g_primary and g_secondary and g_primary != g_secondary)
    gender_to_voice = {g_primary: primary_voice, g_secondary: secondary_voice} if opposite_genders else {}

    # 1. Prefer explicit speaker roles from Gemini translation when voices have opposite genders.
    roles = speaker_roles or {}
    if opposite_genders and any(int(sub["id"]) in roles for sub in subtitles):
        assigned: list[tuple[str, str]] = []
        last_gender = g_primary
        for idx, sub in enumerate(subtitles):
            g = roles.get(int(sub["id"]), last_gender)
            last_gender = g
            assigned.append((cleaned_texts[idx], gender_to_voice.get(g, primary_voice)))
        return assigned

    # 2. Acoustic YIN pitch clustering on original audio when voices have opposite genders.
    if opposite_genders and source_audio_path and Path(source_audio_path).is_file():
        pitches = estimate_subtitle_pitches(subtitles, source_audio_path)
        voiced = [hz for hz in pitches.values() if hz is not None]
        if len(voiced) >= 2:
            arr = np.asarray(voiced, dtype=np.float32)
            p15, p85 = float(np.percentile(arr, 15)), float(np.percentile(arr, 85))
            q25, q75 = float(np.percentile(arr, 25)), float(np.percentile(arr, 75))
            threshold = 180.0
            if p15 < 165.0 and p85 > 185.0:
                male_med = float(np.median(arr[arr < 175.0])) if np.any(arr < 175.0) else p15
                female_med = float(np.median(arr[arr >= 175.0])) if np.any(arr >= 175.0) else p85
                threshold = max(160.0, min(210.0, (male_med + female_med) * 0.5))

            female_share = float(np.mean(arr >= threshold))
            iqr = q75 - q25
            if female_share >= 0.90 and iqr < 45.0:
                v = gender_to_voice["female"]
                return [(txt, v) for txt in cleaned_texts]
            if female_share <= 0.10 and iqr < 45.0:
                v = gender_to_voice["male"]
                return [(txt, v) for txt in cleaned_texts]

            raw_genders: list[str | None] = []
            raw_hz: list[float | None] = []
            bounds = [_subtitle_bounds_ms(sub) for sub in subtitles]
            for sub in subtitles:
                hz = pitches.get(int(sub["id"]))
                raw_hz.append(hz)
                raw_genders.append(None if hz is None else ("female" if hz >= threshold else "male"))

            # Fill unvoiced/short lines from nearest neighbor within 400ms gap
            filled: list[str] = []
            for i, g in enumerate(raw_genders):
                if g is not None:
                    filled.append(g)
                    continue
                chosen = filled[-1] if filled else None
                if chosen is None:
                    for j in range(i + 1, len(raw_genders)):
                        if raw_genders[j] is not None:
                            chosen = raw_genders[j]
                            break
                elif i > 0 and bounds[i][0] - bounds[i - 1][1] > 400 and i + 1 < len(raw_genders) and raw_genders[i + 1] is not None:
                    if bounds[i + 1][0] - bounds[i][1] < bounds[i][0] - bounds[i - 1][1]:
                        chosen = raw_genders[i + 1]
                filled.append(chosen or (g_primary or "female"))

            # Smooth isolated 1-line weak flips sandwiched between identical speakers
            for i in range(1, len(filled) - 1):
                hz = raw_hz[i]
                if (
                    filled[i - 1] == filled[i + 1]
                    and filled[i] != filled[i - 1]
                    and (hz is None or abs(hz - threshold) < 18.0)
                    and bounds[i][0] - bounds[i - 1][1] <= 250
                    and bounds[i + 1][0] - bounds[i][1] <= 250
                ):
                    filled[i] = filled[i - 1]

            return [(cleaned_texts[i], gender_to_voice.get(filled[i], primary_voice)) for i in range(len(subtitles))]

    # 3. Text-only fallback: switch ONLY on explicit dialogue dashes or clear turn pauses (>=650ms after sentence end).
    assigned_fallback: list[tuple[str, str]] = []
    turn = 0
    for idx, sub in enumerate(subtitles):
        raw_txt = str(sub.get("text") or "").strip()
        if idx > 0:
            prev_raw = str(subtitles[idx - 1].get("text") or "").strip()
            prev_s, prev_e = _subtitle_bounds_ms(subtitles[idx - 1])
            cur_s, _ = _subtitle_bounds_ms(sub)
            gap_ms = cur_s - prev_e
            if raw_txt.startswith(("-", "—")):
                turn = 1 - turn
            elif gap_ms >= 650 and prev_raw.endswith((".", "?", "!")):
                turn = 1 - turn
        voice_choice = secondary_voice if turn == 1 else primary_voice
        assigned_fallback.append((cleaned_texts[idx], voice_choice))
    return assigned_fallback


def _load_character_roster(job_dir: Path | None) -> dict | None:
    if isinstance(CHARACTER_VOICE_MAP, dict) and CHARACTER_VOICE_MAP.get("characters"):
        return CHARACTER_VOICE_MAP
    if job_dir is not None:
        p = job_dir / "characters.json"
        if p.is_file():
            try:
                data = json.loads(p.read_text(encoding="utf-8"))
                if isinstance(data, dict) and data.get("characters"):
                    return data
            except (OSError, ValueError, TypeError):
                pass
    return None


def _assign_character_dubbing_plan(
    subtitles: list[dict],
    roster: dict,
    default_voice: str,
) -> list[tuple[str, str, float | None]]:
    """Map each subtitle cue to (clean_text, normalized_voice, pitch_semitones) for N-character dubbing."""
    chars = roster.get("characters") or []
    by_id: dict[str, dict] = {}
    by_name: dict[str, dict] = {}
    by_gender: dict[str, list[dict]] = {"male": [], "female": []}
    for ch in chars:
        if not isinstance(ch, dict):
            continue
        cid = str(ch.get("id") or "").strip()
        if cid:
            by_id[cid] = ch
        cname = str(ch.get("name") or "").strip().lower()
        if cname:
            by_name[cname] = ch
        g = str(ch.get("gender") or "").strip().lower()
        if g in by_gender:
            by_gender[g].append(ch)

    cue_map = roster.get("cue_map") if isinstance(roster.get("cue_map"), dict) else {}
    # Also allow explicit speaker_names.json matching if cue_map is partial
    plan: list[tuple[str, str, float | None]] = []
    last_char = chars[0] if chars and isinstance(chars[0], dict) else None
    for sub in subtitles:
        sid = str(int(sub["id"]))
        clean_txt = str(sub.get("text") or "").lstrip("-— ").strip() or str(sub.get("text") or "")
        ch = by_id.get(str(cue_map.get(sid) or ""))
        if ch is None:
            sp_name = str(sub.get("speaker_name") or "").strip().lower()
            if sp_name and sp_name in by_name:
                ch = by_name[sp_name]
        if ch is None:
            ch = last_char
        if ch is not None:
            last_char = ch
            raw_v = ch.get("voice") or ch.get("suggested_voice") or default_voice
            v_norm = normalize_voice_name(raw_v) or default_voice
            p_raw = ch.get("pitch_st") if ch.get("pitch_st") is not None else ch.get("suggested_pitch_st")
            p_val = normalize_voice_pitch(p_raw) if p_raw is not None else None
            plan.append((clean_txt, v_norm, p_val))
        else:
            plan.append((clean_txt, default_voice, None))
    return plan


def _load_matching_translation_debug(job_dir: Path | None, subtitles: list[dict]) -> dict[int, dict]:
    """Load translation_debug.json only when it aligns 1:1 with subtitle IDs."""
    if job_dir is None or not subtitles:
        return {}
    debug_path = job_dir / "translation_debug.json"
    if not debug_path.is_file():
        return {}
    try:
        data = json.loads(debug_path.read_text(encoding="utf-8"))
    except (OSError, ValueError, TypeError):
        return {}
    if not isinstance(data, list) or len(data) != len(subtitles):
        return {}
    by_id: dict[int, dict] = {}
    for row in data:
        if not isinstance(row, dict) or "id" not in row:
            return {}
        try:
            sid = int(row["id"])
        except (TypeError, ValueError):
            return {}
        if sid in by_id:
            return {}
        by_id[sid] = row
    expected_ids = {int(s["id"]) for s in subtitles}
    if len(expected_ids) != len(subtitles) or set(by_id.keys()) != expected_ids:
        return {}
    return by_id


def _single_cue_max_slot_seconds(subtitles: list[dict], idx: int) -> float | None:
    if idx + 1 >= len(subtitles):
        return None
    cur_start_ms, _ = _subtitle_bounds_ms(subtitles[idx])
    next_sub = subtitles[idx + 1]
    if "start_ms" not in next_sub and "start" not in next_sub:
        return None
    next_start_ms = int(next_sub["start_ms"]) if "start_ms" in next_sub else srt_time_to_ms(next_sub["start"])
    if next_start_ms > cur_start_ms:
        return max(0.35, (next_start_ms - cur_start_ms - 40) / 1000.0)
    return None


def create_tts_clips(
    subtitles,
    reuse_fitted=False,
    on_progress=None,
):
    os.makedirs(
        TTS_FOLDER,
        exist_ok=True,
    )

    manifest = []

    total = len(
        subtitles
    )

    voice_slug = (
        _safe_voice_slug()
    )

    # Optional multi-character (N voices + pitch) or 2-voice dialogue alternation
    job_dir = Path(TTS_FOLDER).resolve().parent
    roster = _load_character_roster(job_dir)
    sec_voice = normalize_voice_name(SECONDARY_VOICE) if SECONDARY_VOICE else None
    use_character_roster = bool(roster and len(roster.get("characters") or []) >= 1 and len(subtitles) > 0)
    use_multi_voice = bool(not use_character_roster and sec_voice and sec_voice != VOICE and len(subtitles) > 1)
    if use_character_roster:
        voice_slug = f"{voice_slug}_cast{len(roster.get('characters') or [])}"
    elif use_multi_voice:
        sec_slug = re.sub(r"[^a-zA-Z0-9_-]+", "_", str(sec_voice)).strip("_").lower() or "sec"
        voice_slug = f"{voice_slug}_mv_{sec_slug}"

    line_voices = []
    line_pitches: list[float | None] = []
    if use_character_roster:
        plan = _assign_character_dubbing_plan(subtitles, roster, VOICE)
        line_voices = [(t, v) for (t, v, _p) in plan]
        line_pitches = [p for (_t, _v, p) in plan]
    elif use_multi_voice:
        roles = _load_speaker_roles(job_dir)
        audio_candidates = [
            job_dir / "source_16k.wav",
            Path(VIDEO_FILE) if VIDEO_FILE else None,
        ]
        source_wav = next((p for p in audio_candidates if p and p.is_file() and p.suffix.lower() == ".wav"), None)
        line_voices = _assign_multi_voice_speakers(
            subtitles,
            VOICE,
            sec_voice,
            speaker_roles=roles,
            source_audio_path=source_wav,
        )
        line_pitches = [None] * len(subtitles)
    else:
        line_voices = [(subtitle["text"], VOICE) for subtitle in subtitles]
        line_pitches = [None] * len(subtitles)

    # Upfront SFX silent resolution and split-sentence continuation coalescing
    # before parallel TTS synthesis / fitting queues run.
    is_silent_sfx = [False] * total
    is_coalesced_head = [False] * total
    is_coalesced_silent = [False] * total
    coalesced_target_seconds: dict[int, float] = {}
    coalesced_max_slot_seconds: dict[int, float | None] = {}

    for idx, subtitle in enumerate(subtitles):
        line_text, _line_voice = line_voices[idx]
        if prepare_tts_spoken_text(line_text) == "":
            is_silent_sfx[idx] = True
            raw_wav, _fitted_wav = _tts_file_paths(subtitle["id"], voice_slug)
            _write_silent_pcm_wav(raw_wav, duration_ms=100)

    debug_by_id = _load_matching_translation_debug(job_dir, subtitles)
    if debug_by_id:
        i = 0
        while i < total:
            if is_silent_sfx[i]:
                i += 1
                continue
            sub_i = subtitles[i]
            dbg_i = debug_by_id.get(int(sub_i["id"]))
            if (
                not dbg_i
                or dbg_i.get("is_sfx")
                or dbg_i.get("group_id") is None
                or dbg_i.get("group_role") != "start"
                or str(dbg_i.get("translated_text") or "").strip() != str(sub_i.get("text") or "").strip()
            ):
                i += 1
                continue

            gid = dbg_i["group_id"]
            voice_i = line_voices[i][1]
            group_indices = [i]
            j = i + 1
            while j < total:
                if is_silent_sfx[j]:
                    break
                sub_j = subtitles[j]
                dbg_j = debug_by_id.get(int(sub_j["id"]))
                if (
                    not dbg_j
                    or dbg_j.get("is_sfx")
                    or dbg_j.get("group_id") != gid
                    or dbg_j.get("group_role") not in {"cont", "end"}
                    or str(dbg_j.get("translated_text") or "").strip() != str(sub_j.get("text") or "").strip()
                    or line_voices[j][1] != voice_i
                ):
                    break
                _, prev_end_ms = _subtitle_bounds_ms(subtitles[j - 1])
                cur_start_ms, _ = _subtitle_bounds_ms(sub_j)
                if cur_start_ms - prev_end_ms > 200:
                    break
                group_indices.append(j)
                if dbg_j.get("group_role") == "end":
                    j += 1
                    break
                j += 1

            if len(group_indices) >= 2:
                head_idx = group_indices[0]
                tail_end_idx = group_indices[-1]
                joined_parts = [
                    str(line_voices[k][0] or "").strip()
                    for k in group_indices
                    if str(line_voices[k][0] or "").strip()
                ]
                joined_text = re.sub(r"\s+([,.;:!?…])", r"\1", " ".join(joined_parts))
                if joined_text:
                    line_voices[head_idx] = (joined_text, voice_i)
                    is_coalesced_head[head_idx] = True
                    start_s_ms, _ = _subtitle_bounds_ms(subtitles[head_idx])
                    _, end_e_ms = _subtitle_bounds_ms(subtitles[tail_end_idx])
                    coalesced_target_seconds[head_idx] = max(0.1, (end_e_ms - start_s_ms) / 1000.0)
                    next_after_start_ms = (
                        _subtitle_bounds_ms(subtitles[tail_end_idx + 1])[0]
                        if (tail_end_idx + 1) < total
                        else None
                    )
                    coalesced_max_slot_seconds[head_idx] = (
                        max(0.35, (next_after_start_ms - start_s_ms - 40) / 1000.0)
                        if (next_after_start_ms is not None and next_after_start_ms > start_s_ms)
                        else None
                    )
                    for k in group_indices[1:]:
                        is_coalesced_silent[k] = True
                        k_raw, k_fitted = _tts_file_paths(subtitles[k]["id"], voice_slug)
                        _write_silent_pcm_wav(k_raw, duration_ms=20)
                        _write_silent_pcm_wav(k_fitted, duration_ms=20)
                i = tail_end_idx + 1
            else:
                i += 1

    # Run Edge-only secondary lines in parallel only when sec_voice is an Edge profile.
    if use_multi_voice and sec_voice in EDGE_VOICE_PROFILES:
        sec_pending = []
        for idx, subtitle in enumerate(subtitles):
            if is_silent_sfx[idx] or is_coalesced_silent[idx]:
                continue
            line_text, line_voice = line_voices[idx]
            if line_voice != sec_voice:
                continue
            raw_wav, _ = _tts_file_paths(subtitle["id"], voice_slug)
            if not (os.path.isfile(raw_wav) and os.path.getsize(raw_wav) > 44):
                sec_pending.append((line_text, raw_wav))
        if sec_pending:
            pool = ThreadPoolExecutor(max_workers=min(6, len(sec_pending)))
            try:
                sec_futures = [
                    pool.submit(generate_tts, item[0], item[1], voice_override=sec_voice)
                    for item in sec_pending
                ]
                sec_done = 0
                for fut in as_completed(sec_futures):
                    fut.result()
                    sec_done += 1
                    if on_progress is not None:
                        on_progress("raw", sec_done, len(sec_pending))
            except Exception:
                pool.shutdown(wait=False, cancel_futures=True)
                raise
            else:
                pool.shutdown(wait=True)

    # Auto mode enables two workers only when the CPU and free-memory budget
    # can support them; REUP_TTS_ONNX_WORKERS=1 keeps a low-memory fallback.
    if _parallel_onnx_enabled():
        pending = []
        already_done = 0
        for index, subtitle in enumerate(subtitles, start=1):
            idx = index - 1
            if is_silent_sfx[idx] or is_coalesced_silent[idx]:
                already_done += 1
                continue
            subtitle_id = subtitle["id"]
            raw_wav, _ = _tts_file_paths(subtitle_id, voice_slug)
            if os.path.isfile(raw_wav) and os.path.getsize(raw_wav) > 44:
                already_done += 1
            else:
                line_text, line_voice = line_voices[idx]
                pending.append((index, subtitle_id, line_text, raw_wav, line_voice))
        _generate_parallel_raw_tts(
            pending,
            on_progress=on_progress,
            total_count=total,
            already_done=already_done,
        )
    elif _effective_tts_provider() == "edge" and len(subtitles) > 1:
        pending_edge = []
        already_done = 0
        for idx, subtitle in enumerate(subtitles):
            if is_silent_sfx[idx] or is_coalesced_silent[idx]:
                already_done += 1
                continue
            raw_wav, _ = _tts_file_paths(subtitle["id"], voice_slug)
            if os.path.isfile(raw_wav) and os.path.getsize(raw_wav) > 44:
                already_done += 1
            else:
                line_text, line_voice = line_voices[idx]
                pending_edge.append((line_text, raw_wav, line_voice))
        if pending_edge:
            pool = ThreadPoolExecutor(max_workers=min(6, len(pending_edge)))
            try:
                edge_futures = [
                    pool.submit(generate_tts, item[0], item[1], voice_override=item[2])
                    for item in pending_edge
                ]
                edge_done = already_done
                for fut in as_completed(edge_futures):
                    fut.result()
                    edge_done += 1
                    if on_progress is not None:
                        on_progress("raw", edge_done, total)
            except Exception:
                pool.shutdown(wait=False, cancel_futures=True)
                raise
            else:
                pool.shutdown(wait=True)

    fit_cache = {}
    if not _is_stability_mode() and len(subtitles) > 1:
        from collections import Counter
        id_counts = Counter(item["id"] for item in subtitles)
        fit_pending = []
        already_fitted = 0
        for idx, subtitle in enumerate(subtitles):
            subtitle_id = subtitle["id"]
            if id_counts[subtitle_id] != 1:
                continue
            if is_silent_sfx[idx] or is_coalesced_silent[idx]:
                already_fitted += 1
                continue
            raw_wav, fitted_wav = _tts_file_paths(subtitle_id, voice_slug)
            if not (os.path.isfile(raw_wav) and os.path.getsize(raw_wav) > 44):
                continue
            if (
                reuse_fitted
                and not is_coalesced_head[idx]
                and os.path.isfile(fitted_wav)
                and os.path.getsize(fitted_wav) > 44
            ):
                already_fitted += 1
                continue
            tgt_s = (
                coalesced_target_seconds[idx]
                if is_coalesced_head[idx]
                else (subtitle["duration_ms"] / 1000.0)
            )
            max_slot_s = (
                coalesced_max_slot_seconds[idx]
                if is_coalesced_head[idx]
                else _single_cue_max_slot_seconds(subtitles, idx)
            )
            cue_pitch = line_pitches[idx] if idx < len(line_pitches) else None
            fit_pending.append((subtitle_id, raw_wav, fitted_wav, tgt_s, max_slot_s, cue_pitch))
        if len(fit_pending) > 1:
            workers = min(10, max(4, os.cpu_count() or 6), len(fit_pending))
            with ThreadPoolExecutor(max_workers=workers) as executor:
                futures = {
                    executor.submit(
                        fit_audio,
                        r_wav,
                        f_wav,
                        tgt_s,
                        max_slot_seconds=max_slot_s,
                        pitch_override=cue_pitch,
                    ): sid
                    for sid, r_wav, f_wav, tgt_s, max_slot_s, cue_pitch in fit_pending
                }
                fit_done = already_fitted
                for future in as_completed(futures):
                    fit_cache[futures[future]] = future.result()
                    fit_done += 1
                    if on_progress is not None:
                        on_progress("clips", fit_done, total)

    verbose_log = total <= 80
    for index, subtitle in enumerate(
        subtitles,
        start=1,
    ):
        idx = index - 1
        subtitle_id = (
            subtitle[
                "id"
            ]
        )
        should_log = verbose_log or index == 1 or index == total or index % 50 == 0

        line_voice = line_voices[idx][1]
        if should_log:
            print(f"\n==============================\nTTS {index}/{total} - ID {subtitle_id} ({line_voice})")

        raw_wav, fitted_wav = _tts_file_paths(subtitle_id, voice_slug)

        if is_silent_sfx[idx] or is_coalesced_silent[idx]:
            dur_ms = 100 if is_silent_sfx[idx] else 20
            _write_silent_pcm_wav(raw_wav, duration_ms=dur_ms)
            _write_silent_pcm_wav(fitted_wav, duration_ms=dur_ms)
            dur_s = dur_ms / 1000.0
            fit_info = {
                "original_duration": dur_s,
                "final_duration": dur_s,
                "speed": 1.0,
                "overflow_seconds": 0.0,
            }
            speed = 1.0
            warning = None
        else:
            raw_existed = os.path.isfile(raw_wav) and os.path.getsize(raw_wav) > 44
            if not raw_existed:
                if should_log:
                    print("Dang tao voice...")
                line_text = line_voices[idx][0]
                generate_tts(
                    line_text,
                    raw_wav,
                    voice_override=line_voice,
                )

            target_seconds = (
                coalesced_target_seconds[idx]
                if is_coalesced_head[idx]
                else (subtitle["duration_ms"] / 1000.0)
            )
            max_slot_seconds = (
                coalesced_max_slot_seconds[idx]
                if is_coalesced_head[idx]
                else _single_cue_max_slot_seconds(subtitles, idx)
            )

            fit_info = fit_cache.get(subtitle_id)
            if (
                fit_info is None
                and reuse_fitted
                and not is_coalesced_head[idx]
                and raw_existed
                and os.path.isfile(fitted_wav)
                and os.path.getsize(fitted_wav) > 44
            ):
                try:
                    original_duration = get_audio_duration(raw_wav)
                    final_duration = get_audio_duration(fitted_wav)
                    if max_slot_seconds is None or final_duration <= max_slot_seconds + 0.05:
                        fit_info = {
                            "original_duration": original_duration,
                            "final_duration": final_duration,
                            "speed": BASE_TTS_SPEED,
                            "overflow_seconds": max(0.0, final_duration - max(target_seconds, 0.0)),
                        }
                except (OSError, subprocess.CalledProcessError, ValueError):
                    fit_info = None
            if fit_info is None:
                cue_pitch = line_pitches[idx] if idx < len(line_pitches) else None
                fit_info = fit_audio(
                    raw_wav,
                    fitted_wav,
                    target_seconds,
                    max_slot_seconds=max_slot_seconds,
                    pitch_override=cue_pitch,
                )

            speed = fit_info["speed"]
            if should_log:
                print(
                    f"Slot: {target_seconds:.2f}s | TTS: {fit_info['original_duration']:.2f}s "
                    f"| Final: {fit_info['final_duration']:.2f}s | Speed: {speed:.2f}x"
                )

            warning = None

            overflow_seconds = float(
                fit_info.get(
                    "overflow_seconds",
                    0.0,
                )
            )

            if overflow_seconds > 0.05:
                warning = (
                    f"Cau thoai dai hon slot {overflow_seconds:.2f}s. "
                    "Giu nguyen toc do 1.10x, khong tu tang toc."
                )
                if should_log:
                    print("CANH BAO: " + warning)

        entry = {
            **subtitle,

            "tts_provider":
                _effective_tts_provider(),

            "tts_voice":
                line_voice,

            "tts_backend":
                (
                    VIENEU_BACKEND
                    if _effective_tts_provider()
                    == "vieneu"
                    else "edge"
                ),

            "raw_audio":
                raw_wav,

            "audio_file":
                fitted_wav,

            "original_audio_duration":
                fit_info[
                    "original_duration"
                ],

            "final_audio_duration":
                fit_info[
                    "final_duration"
                ],

            "speed":
                speed,

            "warning":
                warning,
        }
        if is_coalesced_silent[idx]:
            entry["coalesced_silent"] = True
        manifest.append(entry)

        # Fitted WAV files are independently reusable after interruption.
        # Persist the growing manifest in batches to avoid quadratic writes
        # for multi-hour videos with thousands of subtitle lines.
        if index % 25 == 0 or index == total:
            save_json(manifest, MANIFEST_FILE)
        if on_progress is not None:
            on_progress("clips", index, total)

    return manifest


# =========================================================
# BUILD FULL TIMELINE
# =========================================================

def _timeline_manifest_signature(manifest, duration_ms: int, output_suffix: str) -> str:
    hasher = hashlib.sha256()
    hasher.update(f"v1|{duration_ms}|{output_suffix}|{VOICE}|{BASE_TTS_SPEED:.3f}|{len(manifest)}".encode("utf-8"))
    for item in manifest:
        audio_file = str(item.get("audio_file") or "")
        size = 0
        try:
            size = os.path.getsize(audio_file)
        except OSError:
            pass
        hasher.update(f"|{item.get('start_ms')}:{size}:{item.get('final_audio_duration')}".encode("utf-8"))
    return hasher.hexdigest()


def _read_clip_pcm_44k_stereo(audio_path: str):
    """Return int16 numpy array of shape (frames, 2) at 44.1kHz stereo."""
    import numpy as np

    if str(audio_path).lower().endswith(".wav"):
        try:
            with wave.open(str(audio_path), "rb") as w:
                if (w.getnchannels(), w.getsampwidth(), w.getframerate(), w.getcomptype()) == (2, 2, 44100, "NONE"):
                    nframes = w.getnframes()
                    if nframes <= 0:
                        return np.zeros((0, 2), dtype="<i2")
                    return np.frombuffer(w.readframes(nframes), dtype="<i2").reshape(-1, 2)
        except (OSError, EOFError, wave.Error, ValueError):
            pass
    seg = AudioSegment.from_file(audio_path).set_frame_rate(44100).set_channels(2).set_sample_width(2)
    raw = seg.raw_data
    if not raw:
        return np.zeros((0, 2), dtype="<i2")
    return np.frombuffer(raw, dtype="<i2").reshape(-1, 2)


def build_voice_timeline(
    manifest,
    total_duration_ms,
    on_progress=None,
):
    print(
        "\n=============================="
    )

    print(
        "DANG GHEP VOICE TIMELINE"
    )

    print(
        "=============================="
    )

    # Overlaying each line onto a full-length AudioSegment copies the entire
    # timeline per line. Assemble 30s windows inside 10-minute resumable
    # checkpoint blocks using vectorized numpy PCM mixing so multi-hour jobs
    # finish in seconds and use FLAC when >3.8 GB PCM would exceed WAV's 4 GB limit.
    import numpy as np

    duration_ms = max(0, int(total_duration_ms))
    output_path = Path(OUTPUT_AUDIO)
    output_path.parent.mkdir(parents=True, exist_ok=True)

    window_ms = 30_000
    windows_per_block = 20  # 10 minutes per checkpoint block
    block_ms = window_ms * windows_per_block
    window_count = max(1, (duration_ms + window_ms - 1) // window_ms) if duration_ms else 1
    window_clips = [[] for _ in range(window_count)]
    ordered_manifest = sorted(
        (item for item in manifest if not item.get("coalesced_silent")),
        key=lambda x: int(x.get("start_ms") or 0),
    )
    for idx, item in enumerate(ordered_manifest):
        audio_path = str(item["audio_file"])
        start_ms = max(0, int(item["start_ms"]))
        duration_seconds = item.get("final_audio_duration")
        if duration_seconds is None:
            duration_seconds = get_audio_duration(audio_path)
        clip_duration_ms = max(0, int(round(float(duration_seconds) * 1000)))
        if clip_duration_ms and start_ms < duration_ms:
            clip_end = min(duration_ms, start_ms + clip_duration_ms)
            # Hard non-overlap guard: NEVER allow previous voice cue to step onto the next subtitle's voice
            if idx + 1 < len(ordered_manifest):
                next_start_ms = max(0, int(ordered_manifest[idx + 1].get("start_ms") or 0))
                if next_start_ms > start_ms:
                    clip_end = min(clip_end, max(start_ms + 80, next_start_ms - 30))
            if clip_end <= start_ms:
                continue
            for window_index in range(start_ms // window_ms, (clip_end - 1) // window_ms + 1):
                if window_index < window_count:
                    window_clips[window_index].append((start_ms, clip_end, audio_path))

    chunk_dir = output_path.with_name(f"{output_path.stem}.timeline_chunks")
    meta_path = chunk_dir / "checkpoint.json"
    signature = _timeline_manifest_signature(manifest, duration_ms, output_path.suffix.lower())
    reuse_chunks = False
    if meta_path.is_file():
        try:
            saved = json.loads(meta_path.read_text(encoding="utf-8"))
            reuse_chunks = isinstance(saved, dict) and saved.get("signature") == signature
        except (OSError, ValueError):
            reuse_chunks = False
    if not reuse_chunks and chunk_dir.exists():
        shutil.rmtree(chunk_dir, ignore_errors=True)
    chunk_dir.mkdir(parents=True, exist_ok=True)
    if not reuse_chunks:
        try:
            tmp_meta = chunk_dir / "checkpoint.json.tmp"
            tmp_meta.write_text(json.dumps({"signature": signature, "duration_ms": duration_ms}), encoding="utf-8")
            os.replace(tmp_meta, meta_path)
        except OSError:
            pass

    last_clip_cache = {"path": None, "pcm": None}
    block_files: list[Path] = []
    block_starts = list(range(0, duration_ms, block_ms)) or [0]
    for block_index, block_start in enumerate(block_starts):
        block_end = min(duration_ms, block_start + block_ms)
        block_path = chunk_dir / f"block_{block_index:05d}.wav"
        block_tmp = chunk_dir / f"block_{block_index:05d}.tmp.wav"
        expected_frames = max(0, int(round((block_end - block_start) * 44.1)))
        min_valid_bytes = 44 + max(0, expected_frames * 4 - 4096)
        if reuse_chunks and block_path.is_file() and block_path.stat().st_size >= min_valid_bytes:
            block_files.append(block_path)
            if on_progress is not None:
                on_progress("timeline", block_end, duration_ms)
            print(f"[CHECKPOINT] Bo qua block voice da hoan thanh: {block_end / 1000:.0f}/{duration_ms / 1000:.0f}s")
            continue

        try:
            with wave.open(str(block_tmp), "wb") as output:
                output.setnchannels(2)
                output.setsampwidth(2)
                output.setframerate(44100)
                first_w = block_start // window_ms
                last_w = max(first_w, (max(block_start + 1, block_end) - 1) // window_ms)
                for window_index in range(first_w, min(window_count, last_w + 1)):
                    window_start = window_index * window_ms
                    window_end = min(block_end, window_start + window_ms)
                    if window_end <= window_start:
                        continue
                    timeline = (
                        AudioSegment.silent(
                            duration=window_end - window_start,
                            frame_rate=44100,
                        )
                        .set_channels(2)
                        .set_sample_width(2)
                    )
                    clips_in_window = window_clips[window_index]
                    if not clips_in_window:
                        output.writeframes(timeline.raw_data)
                    else:
                        win_frames = len(timeline.raw_data) // 4
                        mix = np.zeros((win_frames, 2), dtype=np.int32)
                        for clip_start, clip_end, audio_path in clips_in_window:
                            if last_clip_cache["path"] == audio_path and last_clip_cache["pcm"] is not None:
                                clip_pcm = last_clip_cache["pcm"]
                            else:
                                clip_pcm = _read_clip_pcm_44k_stereo(audio_path)
                                last_clip_cache["path"] = audio_path
                                last_clip_cache["pcm"] = clip_pcm
                            if clip_pcm.shape[0] == 0:
                                continue
                            max_clip_frames = max(0, int(round((clip_end - clip_start) * 44.1)))
                            usable_frames = min(clip_pcm.shape[0], max_clip_frames)
                            src_offset = max(0, int(round((window_start - clip_start) * 44.1)))
                            dst_offset = max(0, int(round((clip_start - window_start) * 44.1)))
                            if src_offset >= usable_frames or dst_offset >= win_frames:
                                continue
                            copy_frames = min(usable_frames - src_offset, win_frames - dst_offset)
                            if copy_frames > 0:
                                seg_pcm = clip_pcm[src_offset:src_offset + copy_frames]
                                # Smooth 20ms fade-out if clip was clamped before the next subtitle cue
                                if usable_frames < clip_pcm.shape[0] and (src_offset + copy_frames) >= usable_frames:
                                    fade_n = min(copy_frames, 882)
                                    if fade_n > 1:
                                        seg_pcm = seg_pcm.copy()
                                        ramp = np.linspace(1.0, 0.0, fade_n, dtype=np.float32)[:, None]
                                        seg_pcm[-fade_n:] = (seg_pcm[-fade_n:].astype(np.float32) * ramp).astype(np.int32)
                                mix[dst_offset:dst_offset + copy_frames] += seg_pcm
                        output.writeframes(np.clip(mix, -32768, 32767).astype("<i2").tobytes())
                    if on_progress is not None:
                        on_progress("timeline", window_end, duration_ms)
                    if window_index == first_w or window_end >= block_end:
                        print(f"Voice timeline: {window_end / 1000:.0f}/{duration_ms / 1000:.0f}s")
            os.replace(block_tmp, block_path)
            block_files.append(block_path)
            gc.collect()
        except Exception:
            block_tmp.unlink(missing_ok=True)
            raise

    estimated_pcm_bytes = int(duration_ms / 1000.0 * 44100 * 4)
    use_ffmpeg_concat = output_path.suffix.lower() != ".wav" or estimated_pcm_bytes >= 3_800_000_000
    temporary_path = output_path.with_name(f"{output_path.stem}.tmp{output_path.suffix}")
    try:
        if use_ffmpeg_concat:
            if output_path.suffix.lower() == ".wav" and estimated_pcm_bytes >= 3_800_000_000:
                print("[WARN] Timeline vuot 3.8 GB cho chuan WAV -> dong goi FLAC de khong bi loi 4GB.")
                output_path = output_path.with_suffix(".flac")
                temporary_path = output_path.with_name(f"{output_path.stem}.tmp.flac")
            concat_list = chunk_dir / "concat.txt"
            concat_list.write_text(
                "".join(f"file '{path.resolve().as_posix()}'\n" for path in block_files),
                encoding="utf-8",
            )
            codec_args = (
                ["-c:a", "flac", "-compression_level", "3"]
                if output_path.suffix.lower() == ".flac"
                else ["-c:a", "aac", "-b:a", "192k"]
            )
            result = subprocess.run(
                [
                    "ffmpeg", "-y", "-nostdin",
                    "-f", "concat", "-safe", "0", "-i", str(concat_list),
                    *codec_args,
                    str(temporary_path),
                ],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.PIPE,
                text=True,
                encoding="utf-8",
                errors="replace",
                check=False,
                creationflags=MEDIA_CREATIONFLAGS,
            )
            if result.returncode != 0:
                raise RuntimeError("Ghep voice timeline FLAC that bai: " + (result.stderr or "")[-400:])
        else:
            with wave.open(str(temporary_path), "wb") as final_wav:
                final_wav.setnchannels(2)
                final_wav.setsampwidth(2)
                final_wav.setframerate(44100)
                for block_path in block_files:
                    with wave.open(str(block_path), "rb") as part_wav:
                        while True:
                            frames = part_wav.readframes(65536)
                            if not frames:
                                break
                            final_wav.writeframes(frames)
        os.replace(temporary_path, output_path)
        shutil.rmtree(chunk_dir, ignore_errors=True)
    except Exception:
        temporary_path.unlink(missing_ok=True)
        raise

    print(
        "\nDa tao voice timeline:"
    )

    print(
        output_path
    )
    return str(output_path)


# =========================================================
# MAIN
# =========================================================

if __name__ == "__main__":
    print(
        "\n=============================="
    )

    print(
        "BAT DAU VIETNAMESE TTS"
    )

    print(
        "=============================="
    )

    print(
        f"Provider: "
        f"{TTS_PROVIDER}"
    )

    print(
        f"Voice: "
        f"{VOICE}"
    )

    print(
        f"Backend: "
        f"{VIENEU_BACKEND}"
    )

    subtitles = read_srt(
        INPUT_SRT
    )

    print(
        f"\nTong subtitle: "
        f"{len(subtitles)}"
    )

    if not subtitles:
        raise RuntimeError(
            "Khong co subtitle."
        )

    manifest = create_tts_clips(
        subtitles
    )

    video_duration = (
        get_video_duration_ms(
            VIDEO_FILE
        )
    )

    if video_duration is None:
        video_duration = (
            subtitles[-1][
                "end_ms"
            ]
            + 1000
        )

    print(
        f"\nVideo duration: "
        f"{video_duration / 1000:.2f}s"
    )

    build_voice_timeline(
        manifest,
        video_duration,
    )

    print(
        "\n=============================="
    )

    print(
        "HOAN THANH TTS"
    )

    print(
        "=============================="
    )
