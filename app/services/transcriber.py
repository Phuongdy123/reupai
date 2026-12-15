from __future__ import annotations

import gc
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import wave
from functools import lru_cache
from pathlib import Path
from typing import Callable


# =========================
# LOAD WHISPER MODEL
# =========================

WHISPER_MODEL = os.getenv("REUP_WHISPER_MODEL", "small").strip() or "small"
WHISPER_DEVICE = os.getenv("REUP_WHISPER_DEVICE", "auto").strip().lower() or "auto"


def _positive_int(name: str, default: int) -> int:
    try:
        value = int(os.getenv(name, str(default)))
        return value if value > 0 else default
    except (TypeError, ValueError):
        return default


WHISPER_BEAM_SIZE = _positive_int("REUP_WHISPER_BEAM_SIZE", 1)
_CUDA_DISABLED_FOR_SESSION = False
_LONG_AUDIO_THRESHOLD_SECONDS = 15 * 60
_CHUNK_SECONDS = 10 * 60
_CHUNK_OVERLAP_SECONDS = 2
_CHECKPOINT_SCHEMA = 1


def _audio_signature(audio_path: str, duration: float, language: str | None) -> str:
    """Identify one audio file + recognition settings for checkpoint reuse."""
    try:
        size = os.stat(audio_path).st_size
    except OSError:
        size = 0
    raw = "|".join([
        str(_CHECKPOINT_SCHEMA), str(size), f"{duration:.2f}", WHISPER_MODEL,
        str(language or "auto"), str(WHISPER_BEAM_SIZE),
        str(_CHUNK_SECONDS), str(_CHUNK_OVERLAP_SECONDS),
    ])
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def _load_transcription_checkpoint(path: str, signature: str, duration: float) -> dict | None:
    try:
        data = json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if not isinstance(data, dict) or data.get("signature") != signature:
        return None
    try:
        if abs(float(data.get("duration", 0)) - duration) > 0.5:
            return None
        next_frame = int(data.get("next_frame", 0))
        results = [
            {"start": float(item["start"]), "end": float(item["end"]), "text": str(item["text"])}
            for item in data.get("results", [])
        ]
    except (KeyError, TypeError, ValueError):
        return None
    if next_frame <= 0:
        return None
    return {"results": results, "next_frame": next_frame, "language": data.get("language")}


def _save_transcription_checkpoint(
    path: str, signature: str, duration: float, next_frame: int,
    language: str | None, results: list[dict],
) -> None:
    """Atomically persist finished windows so a stop or crash never loses them."""
    target = Path(path)
    try:
        target.parent.mkdir(parents=True, exist_ok=True)
        temporary = target.with_name(target.name + ".tmp")
        temporary.write_text(json.dumps({
            "signature": signature, "duration": duration, "next_frame": next_frame,
            "language": language, "results": results,
        }, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        os.replace(temporary, target)
    except OSError as error:
        print(f"Khong luu duoc checkpoint Whisper: {error}")


def _cpu_threads() -> int:
    """Leave capacity for the Local Engine and browser while transcribing."""
    configured = _positive_int("REUP_WHISPER_CPU_THREADS", 0)
    if configured:
        return configured
    threads = min(12, max(4, (os.cpu_count() or 4) - 1))
    if str(os.getenv("REUP_STABILITY_MODE", "")).strip().lower() in {"1", "true", "yes", "on"}:
        return min(6, threads)
    return threads


@lru_cache(maxsize=1)
def _ensure_native_runtime() -> None:
    """Keep a broken native import from terminating the video job process."""
    with tempfile.TemporaryDirectory(prefix="reupai-whisper-check-") as scratch:
        report_path = Path(scratch) / "result.json"
        if getattr(sys, "frozen", False):
            command = [sys.executable, "--check-whisper", str(report_path)]
        else:
            command = [
                sys.executable, "-c",
                "import ctranslate2; from faster_whisper import WhisperModel",
            ]
        try:
            completed = subprocess.run(
                command,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.PIPE,
                text=True,
                timeout=90,
                check=False,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
        except (OSError, subprocess.TimeoutExpired) as error:
            raise RuntimeError(
                "Không thể kiểm tra thư viện nhận diện giọng nói Whisper trên máy này. "
                f"Chi tiết: {type(error).__name__}: {error}"
            ) from error
        if completed.returncode == 0:
            return
        detail = ""
        if report_path.is_file():
            try:
                report = json.loads(report_path.read_text(encoding="utf-8"))
                detail = str(report.get("error", ""))[:320]
            except (OSError, ValueError):
                pass
        if not detail:
            detail = (completed.stderr or "").strip()[-320:]
        if not detail:
            detail = f"tiến trình kiểm tra dừng với mã {completed.returncode}"
        raise RuntimeError(
            "Whisper/CTranslate2 không nạp được thư viện hệ thống. "
            "Hãy cài lại bản ReupAI đầy đủ và gửi nhật ký nếu lỗi tiếp diễn. "
            f"Chi tiết: {detail}"
        )


@lru_cache(maxsize=1)
def _whisper_model_class():
    _ensure_native_runtime()
    try:
        from faster_whisper import WhisperModel
    except (ImportError, OSError) as error:
        raise RuntimeError(
            "Whisper/CTranslate2 không nạp được sau bước kiểm tra độc lập. "
            f"Chi tiết: {type(error).__name__}: {error}"
        ) from error
    return WhisperModel


@lru_cache(maxsize=1)
def _register_cuda_dll_dirs() -> None:
    """Register bundled or Python-installed NVIDIA CUDA DLL folders on Windows."""
    if os.name != "nt" or not hasattr(os, "add_dll_directory"):
        return
    candidates: list[Path] = []
    cuda_env = os.getenv("CUDA_PATH", "").strip()
    if cuda_env:
        candidates.append(Path(cuda_env) / "bin")
    roots = {
        Path(sys.prefix) / "Lib" / "site-packages",
        Path(__file__).resolve().parents[2] / "venv" / "Lib" / "site-packages",
    }
    meipass = getattr(sys, "_MEIPASS", None)
    if meipass:
        roots.add(Path(meipass))
    exe_internal = Path(sys.executable).resolve().parent / "_internal"
    if exe_internal.is_dir():
        roots.add(exe_internal)
    for base in roots:
        nvidia_root = base / "nvidia"
        if nvidia_root.is_dir():
            candidates.extend(p / "bin" for p in nvidia_root.iterdir() if (p / "bin").is_dir())
        ct2_dir = base / "ctranslate2"
        if ct2_dir.is_dir():
            candidates.append(ct2_dir)
    for folder in candidates:
        try:
            if folder.is_dir():
                os.add_dll_directory(str(folder))
                os.environ["PATH"] = str(folder) + os.pathsep + os.environ.get("PATH", "")
        except OSError:
            pass


def _whisper_cuda_workers() -> int:
    """Scale CUDA Whisper workers from the unified GPU boost execution profile."""
    stability = str(os.getenv("REUP_STABILITY_MODE", "")).strip().lower() in {"1", "true", "yes", "on"}
    for mod_name in ("services.gpu_boost", "app.services.gpu_boost"):
        try:
            mod = __import__(mod_name, fromlist=["resolve_gpu_execution_profile"])
            resolve_fn = getattr(mod, "resolve_gpu_execution_profile", None)
            if callable(resolve_fn):
                profile = resolve_fn(stability_mode=stability)
                if isinstance(profile, dict) and "whisper_cuda_workers" in profile:
                    return max(1, int(profile["whisper_cuda_workers"]))
        except Exception:
            continue
    env_workers = _positive_int("REUP_WHISPER_CUDA_WORKERS", 0)
    if env_workers:
        return 1 if stability else max(1, min(4, env_workers))
    raw_level = os.getenv("REUP_BOOST_GPU_LEVEL")
    if raw_level is not None and raw_level.strip() != "":
        try:
            level = max(0, min(100, int(round(float(raw_level)))))
        except (TypeError, ValueError):
            level = 50 if os.getenv("REUP_BOOST_GPU", "").strip() == "1" else 0
    else:
        level = 50 if os.getenv("REUP_BOOST_GPU", "").strip() == "1" else 0
    return 1 if (stability or level == 0) else 2


def _create_model():
    """Prefer CUDA when its libraries are usable, then safely fall back to CPU."""
    _register_cuda_dll_dirs()
    WhisperModel = _whisper_model_class()
    if _CUDA_DISABLED_FOR_SESSION:
        return _cpu_model()
    cpu_options = {
        "device": "cpu",
        "compute_type": "int8",
        "cpu_threads": _cpu_threads(),
        "num_workers": 2 if (_cpu_threads() >= 6) else 1,
    }
    if WHISPER_DEVICE in {"cpu", "none"}:
        print(f"Whisper: {WHISPER_MODEL} / CPU / {_cpu_threads()} threads")
        return WhisperModel(WHISPER_MODEL, **cpu_options)

    if WHISPER_DEVICE in {"auto", "cuda", "gpu"}:
        cuda_workers = _whisper_cuda_workers()
        try:
            model = WhisperModel(
                WHISPER_MODEL,
                device="cuda",
                compute_type="float16",
                num_workers=cuda_workers,
            )
            print(f"Whisper: {WHISPER_MODEL} / NVIDIA CUDA / float16 (workers={cuda_workers})")
            return model
        except Exception as error:
            if WHISPER_DEVICE in {"cuda", "gpu"}:
                print(f"Whisper CUDA khong kha dung, chuyen sang CPU: {error}")
            else:
                print("Whisper CUDA khong kha dung, dung CPU toi uu.")

    print(f"Whisper: {WHISPER_MODEL} / CPU / {_cpu_threads()} threads")
    return WhisperModel(WHISPER_MODEL, **cpu_options)


@lru_cache(maxsize=1)
def _model():
    # Delay the model load until a transcription job actually needs it. This
    # keeps the local engine responsive and lets Gemini preflight fail fast.
    return _create_model()


@lru_cache(maxsize=1)
def _cpu_model():
    return _whisper_model_class()(
        WHISPER_MODEL,
        device="cpu",
        compute_type="int8",
        cpu_threads=_cpu_threads(),
        num_workers=1,
    )


def release_models() -> None:
    """Free cached Whisper CTranslate2 weights after transcription finishes."""
    _model.cache_clear()
    _cpu_model.cache_clear()
    gc.collect()


def _is_cuda_runtime_error(error: Exception) -> bool:
    value = str(error).lower()
    return any(token in value for token in (
        "cublas", "cudnn", "cudart", "cuda driver", "cuda error",
        "libcuda", "nvidia driver", "no cuda",
    ))


def _estimate_max_speech_duration(text: str) -> float:
    """Estimate a generous upper bound for how long a subtitle line is actually spoken."""
    clean = " ".join(str(text or "").strip().split())
    if not clean:
        return 1.5
    cjk_chars = sum(1 for ch in clean if "\u4e00" <= ch <= "\u9fff" or "\u3040" <= ch <= "\u30ff" or "\uac00" <= ch <= "\ud7af")
    if cjk_chars >= max(2, len(clean) // 3):
        return max(2.2, min(12.0, cjk_chars * 0.38 + 1.4))
    words = len(clean.split())
    return max(2.2, min(14.0, words * 0.65 + 1.5))


def _tighten_segment_timestamps(segment_start: float, segment_end: float, text: str, words=None, prev_end: float = 0.0) -> tuple[float, float]:
    """Keep silent intro/pauses empty instead of stretching a later line back to 00:00."""
    start = max(prev_end, float(segment_start))
    end = max(start, float(segment_end))

    # 1. Prefer exact Whisper word-level timestamps when available
    if words:
        valid_starts = [float(w.start) for w in words if getattr(w, "start", None) is not None and str(getattr(w, "word", "")).strip()]
        valid_ends = [float(w.end) for w in words if getattr(w, "end", None) is not None and str(getattr(w, "word", "")).strip()]
        if valid_starts and valid_ends:
            w_start = max(prev_end, valid_starts[0] - 0.08)
            w_end = max(w_start + 0.15, min(end, valid_ends[-1] + 0.08))
            start, end = w_start, w_end

    # 2. Safety clamp: if a short sentence still spans way too much leading silence (e.g. 00:00 -> 00:11 for 5 chars),
    # shift start closer to where speech ends so silent intro (00:00 -> 00:05+) stays completely empty.
    max_natural = _estimate_max_speech_duration(text)
    if (end - start) > (max_natural + 1.8):
        start = max(prev_end, end - max_natural)

    return round(start, 3), round(max(start + 0.1, end), 3)


def build_whisper_initial_prompt(
    language: str | None = None,
    video_title: str = "",
    glossary: str | list | None = None,
) -> str | None:
    """Build a concise, language-safe Whisper initial_prompt so character names & topic terms are heard accurately."""
    import re

    clean_title = re.sub(r"\s+", " ", str(video_title or "").strip())[:140]
    terms: list[str] = []
    if isinstance(glossary, list):
        for item in glossary:
            if isinstance(item, dict):
                s = str(item.get("source") or "").strip()
                if s and s not in terms:
                    terms.append(s)
    elif isinstance(glossary, str) and glossary.strip():
        for raw_line in glossary.splitlines():
            part = re.split(r"=>|->|=|:", raw_line, maxsplit=1)[0].strip()
            if part and len(part) <= 24 and part not in terms:
                terms.append(part)
    terms = terms[:15]

    lang = str(language or "").strip().lower()
    has_cjk = bool(re.search(r"[\u4e00-\u9fff]", clean_title + " ".join(terms)))
    pieces: list[str] = []
    if lang == "zh" or (not lang and has_cjk):
        pieces.append("以下是普通话视频对话，请使用简体中文准确转录。")
    if clean_title:
        pieces.append(clean_title)
    if terms:
        pieces.append("，".join(terms) if (lang == "zh" or has_cjk) else ", ".join(terms))
    prompt = " ".join(p for p in pieces if p).strip()
    return prompt[:280] if prompt else None


_CJK_CHAR_RE = re.compile(r"[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]")
_LATIN_WORD_RE = re.compile(r"[A-Za-z]+")
_WHISPER_HALLUCINATION_EXACT = {
    "thank you for watching",
    "thanks for watching",
    "please subscribe",
    "subscribe to my channel",
    "like and subscribe",
    "amara.org",
    "subtitles by amara.org",
    "music",
    "[music]",
    "(music)",
    "[âm nhạc]",
    "谢谢观看",
    "感谢观看",
    "请不吝点赞",
    "欢迎订阅",
    "字幕由",
}
_BGM_MEME_PATTERNS = (
    "where did you come from",
    "but it you come from",
    "but it you go",
    "cutting a dough",
    "cotton eye joe",
    "cotton-eye joe",
    "long time ago",
)


_REPEATED_CJK_SFX_RE = re.compile(r"^([\u4e00-\u9fff])\1{3,}$")
_REAL_LAUGH_OR_EXCLAMATION_CHARS = set("哈嘻嘿呵呜哇啊哦诶嗯")


def _is_hallucinated_or_music_segment(segment) -> bool:
    """Filter obvious Whisper music/silence hallucinations while preserving real speech."""
    txt = str(getattr(segment, "text", "") or "").strip()
    if not txt:
        return True
    low = txt.lower().strip(" .!?,~♪♫[]()")
    if not low or "♪" in txt or "♫" in txt:
        return True
    if low in _WHISPER_HALLUCINATION_EXACT or txt.lower() in _WHISPER_HALLUCINATION_EXACT:
        return True
    if any(marker in low for marker in ("amara.org", "请不吝点赞", "字幕由")):
        return True
    # Drop repetitive non-laughter SFX/beat hallucinations (e.g. "东东东东东", "咚咚咚咚咚")
    compact_txt = re.sub(r"[\s.,!?~。，！？]+", "", txt)
    rep_match = _REPEATED_CJK_SFX_RE.match(compact_txt)
    if rep_match and rep_match.group(1) not in _REAL_LAUGH_OR_EXCLAMATION_CHARS:
        return True

    no_speech = getattr(segment, "no_speech_prob", None)
    avg_logprob = getattr(segment, "avg_logprob", None)
    compression = getattr(segment, "compression_ratio", None)
    try:
        duration = max(0.0, float(getattr(segment, "end", 0.0)) - float(getattr(segment, "start", 0.0)))
    except (TypeError, ValueError):
        duration = 0.0

    if isinstance(no_speech, (int, float)):
        if no_speech >= 0.90:
            return True
        if no_speech >= 0.75 and isinstance(avg_logprob, (int, float)) and avg_logprob <= -0.95:
            return True
    if isinstance(avg_logprob, (int, float)) and avg_logprob <= -1.45:
        return True
    if isinstance(compression, (int, float)) and compression >= 2.6:
        return True

    # Isolated 1-character CJK SFX bursts with short duration and low confidence
    cjk_chars = _CJK_CHAR_RE.findall(txt)
    if len(txt) == 1 and len(cjk_chars) == 1 and 0 < duration <= 0.65:
        if (isinstance(avg_logprob, (int, float)) and avg_logprob <= -0.85) or (
            isinstance(no_speech, (int, float)) and no_speech >= 0.55
        ):
            return True
    return False


def _filter_bgm_language_drift_segments(
    results: list[dict],
    detected_language: str | None = None,
) -> list[dict]:
    """Remove garbled English BGM/meme-song bursts inside predominantly CJK videos."""
    if len(results) < 3:
        return results

    cjk_count = sum(1 for r in results if _CJK_CHAR_RE.search(str(r.get("text") or "")))
    lang = str(detected_language or "").strip().lower()
    is_cjk_video = lang in {"zh", "ja", "ko"} or (cjk_count >= 2 and cjk_count / len(results) >= 0.35)
    if not is_cjk_video:
        return results

    def _is_ascii_english_line(text: str) -> bool:
        return bool(_LATIN_WORD_RE.search(text)) and not _CJK_CHAR_RE.search(text)

    # Count normalized repetitions among ASCII-only lines to spot looped BGM hooks
    ascii_norm_counts: dict[str, int] = {}
    for item in results:
        t = str(item.get("text") or "").strip()
        if _is_ascii_english_line(t):
            norm = re.sub(r"[^a-z0-9]+", " ", t.lower()).strip()
            if norm:
                ascii_norm_counts[norm] = ascii_norm_counts.get(norm, 0) + 1

    cleaned: list[dict] = []
    i = 0
    n = len(results)
    while i < n:
        t = str(results[i].get("text") or "").strip()
        if not _is_ascii_english_line(t):
            cleaned.append(results[i])
            i += 1
            continue

        # Collect a contiguous run of ASCII-only lines
        j = i
        while j < n and _is_ascii_english_line(str(results[j].get("text") or "").strip()):
            j += 1
        run = results[i:j]
        run_low = " ".join(str(x.get("text") or "").lower() for x in run)
        has_meme_bgm = any(pat in run_low for pat in _BGM_MEME_PATTERNS)
        has_repeated_hook = any(
            ascii_norm_counts.get(re.sub(r"[^a-z0-9]+", " ", str(x.get("text") or "").lower()).strip(), 0) >= 2
            for x in run
        )
        # Drop contiguous English BGM bleed-through clusters (>=2 lines with meme/repeated hook)
        if len(run) >= 2 and (has_meme_bgm or has_repeated_hook):
            print(f"[transcriber] Bo qua {len(run)} cau nhac nen/meme tieng Anh nhieu trong video {lang or 'CJK'}.")
        elif len(run) == 1 and has_meme_bgm:
            print(f"[transcriber] Bo qua 1 cau nhac nen tieng Anh nhieu: {t!r}")
        else:
            cleaned.extend(run)
        i = j

    return cleaned if cleaned else results


def _run_transcription(
    model,
    audio,
    language: str | None = None,
    *,
    on_progress: Callable[[float, float], None] | None = None,
    progress_offset: float = 0.0,
    progress_total: float | None = None,
    on_segment: Callable[[dict], None] | None = None,
    initial_prompt: str | None = None,
):
    """Materialize segments while reporting decoded audio as Whisper yields it."""
    options = {
        "beam_size": WHISPER_BEAM_SIZE,
        "best_of": 1,
        "temperature": 0.0,
        "without_timestamps": False,
        "word_timestamps": True,
        "condition_on_previous_text": False,
        "no_speech_threshold": 0.65,
        "hallucination_silence_threshold": 2.0,
        "vad_filter": True,
        "vad_parameters": {
            "threshold": 0.30,
            "min_silence_duration_ms": 500,
            "speech_pad_ms": 250,
        },
    }
    if language:
        options["language"] = language
    if initial_prompt and str(initial_prompt).strip():
        options["initial_prompt"] = str(initial_prompt).strip()[:280]
    for _ in range(4):
        try:
            segments, info = model.transcribe(audio, **options)
            break
        except Exception as error:
            err_low = str(error).lower()
            if "hallucination_silence_threshold" in err_low and "hallucination_silence_threshold" in options:
                options.pop("hallucination_silence_threshold", None)
            elif "no_speech_threshold" in err_low and "no_speech_threshold" in options:
                options.pop("no_speech_threshold", None)
            elif "initial_prompt" in err_low and "initial_prompt" in options:
                options.pop("initial_prompt", None)
            elif "word_timestamps" in err_low and "word_timestamps" in options:
                options.pop("word_timestamps", None)
            elif ("vad" in err_low or "onnx" in err_low) and "vad_filter" in options:
                options.pop("vad_filter", None)
                options.pop("vad_parameters", None)
            else:
                raise
    else:
        segments, info = model.transcribe(audio, **options)
    decoded = []
    prev_end = 0.0
    for segment in segments:
        txt = str(getattr(segment, "text", "") or "").strip()
        if not txt or _is_hallucinated_or_music_segment(segment):
            continue
        tight_start, tight_end = _tighten_segment_timestamps(
            float(segment.start),
            float(segment.end),
            txt,
            words=getattr(segment, "words", None),
            prev_end=prev_end,
        )
        try:
            segment.start = tight_start
            segment.end = tight_end
        except Exception:
            pass
        prev_end = tight_end
        decoded.append(segment)
        if on_segment and txt:
            on_segment({"start": float(segment.start), "end": float(segment.end), "text": txt})
        if on_progress and progress_total and progress_total > 0:
            on_progress(min(progress_offset + float(segment.end), progress_total), progress_total)
    return decoded, info


def _transcribe_once(
    audio,
    language: str | None = None,
    *,
    on_progress: Callable[[float, float], None] | None = None,
    progress_offset: float = 0.0,
    progress_total: float | None = None,
    on_segment: Callable[[dict], None] | None = None,
    initial_prompt: str | None = None,
):
    global _CUDA_DISABLED_FOR_SESSION
    model = _model()
    try:
        return _run_transcription(model, audio, language, on_progress=on_progress, progress_offset=progress_offset,
                                  progress_total=progress_total, on_segment=on_segment, initial_prompt=initial_prompt)
    except Exception as error:
        # CUDA can fail only when the first audio window is decoded. Retry that
        # window on CPU; already completed long-audio windows are retained.
        if WHISPER_DEVICE not in {"auto", "cuda", "gpu"} or not _is_cuda_runtime_error(error):
            raise
        print(f"Whisper CUDA loi ({error}); chuyen sang CPU toi uu.")
        _CUDA_DISABLED_FOR_SESSION = True
        _model.cache_clear()
        return _run_transcription(_cpu_model(), audio, language, on_progress=on_progress, progress_offset=progress_offset,
                                  progress_total=progress_total, on_segment=on_segment, initial_prompt=initial_prompt)


def _chunkable_wav_duration(audio_path: str) -> float | None:
    """Return a duration only for the PCM format produced by the pipeline."""
    try:
        with wave.open(audio_path, "rb") as source:
            if (source.getnchannels(), source.getsampwidth(), source.getframerate(), source.getcomptype()) != (1, 2, 16000, "NONE"):
                return None
            return source.getnframes() / 16000
    except (OSError, EOFError, wave.Error):
        return None


def _transcribe_long_wav(
    audio_path: str,
    duration: float,
    on_progress: Callable[[float, float], None] | None,
    source_language: str | None = None,
    on_segment: Callable[[dict], None] | None = None,
    checkpoint_path: str | None = None,
    initial_prompt: str | None = None,
) -> list[dict]:
    """Bound decode memory by transcribing ten-minute audio windows.

    Each finished window is checkpointed, so a stopped or failed job resumes
    after the last completed window instead of re-running Whisper from zero.
    """
    import numpy as np

    chunk_frames = _CHUNK_SECONDS * 16000
    overlap_frames = _CHUNK_OVERLAP_SECONDS * 16000
    results: list[dict] = []
    language: str | None = source_language
    signature = _audio_signature(audio_path, duration, source_language) if checkpoint_path else ""
    resume_frame = 0
    if checkpoint_path:
        saved = _load_transcription_checkpoint(checkpoint_path, signature, duration)
        if saved:
            results = saved["results"]
            resume_frame = saved["next_frame"]
            language = saved["language"] or language
            print(f"Whisper: tiep tuc tu checkpoint, bo qua {resume_frame / 16000:.0f}/{duration:.0f} giay da nhan dien ({len(results)} doan).")
            if on_segment:
                for segment in results:
                    on_segment(segment.copy())
            if on_progress:
                on_progress(min(resume_frame / 16000, duration), duration)

    def persist(next_frame: int) -> None:
        if checkpoint_path:
            _save_transcription_checkpoint(checkpoint_path, signature, duration, next_frame, language, results)

    with wave.open(audio_path, "rb") as source:
        total_frames = source.getnframes()
        for core_start in range(0, total_frames, chunk_frames):
            core_end = min(total_frames, core_start + chunk_frames)
            if core_end <= resume_frame:
                continue
            read_start = max(0, core_start - overlap_frames)
            read_end = min(total_frames, core_end + overlap_frames)
            source.setpos(read_start)
            raw = source.readframes(read_end - read_start)
            if len(raw) != (read_end - read_start) * 2:
                raise RuntimeError("Không đọc đủ dữ liệu âm thanh cho Whisper.")
            pcm = np.frombuffer(raw, dtype="<i2")
            processed = core_end / 16000
            if not np.any(pcm):
                print(f"Whisper: {processed:.0f}/{duration:.0f} giay; bo qua khoang im lang")
                if on_progress:
                    on_progress(processed, duration)
                persist(core_end)
                continue
            audio = pcm.astype(np.float32) / 32768.0
            read_offset = read_start / 16000
            floor = core_start / 16000
            ceiling = core_end / 16000

            def stream_chunk_segment(segment: dict) -> None:
                if not on_segment:
                    return
                start = read_offset + float(segment.get("start", 0))
                end = read_offset + float(segment.get("end", 0))
                midpoint = (start + end) / 2
                # The overlap gives Whisper context, but each utterance belongs
                # to one core window so the live preview never duplicates it.
                if floor <= midpoint < ceiling and end > start:
                    on_segment({**segment, "start": max(0.0, start), "end": min(duration, end)})

            segments, info = _transcribe_once(
                audio, language,
                on_progress=on_progress,
                progress_offset=read_offset,
                progress_total=duration,
                on_segment=stream_chunk_segment if on_segment else None,
                initial_prompt=initial_prompt,
            )
            if not language and segments and (getattr(info, "language_probability", 0) or 0) >= 0.6:
                language = info.language
            for segment in segments:
                start = read_offset + segment.start
                end = read_offset + segment.end
                midpoint = (start + end) / 2
                # Assign overlapping speech to exactly one core window.
                if not floor <= midpoint < ceiling:
                    continue
                text = segment.text.strip()
                if not text:
                    continue
                start = max(0.0, min(duration, start))
                if results:
                    start = max(start, results[-1]["end"])
                end = min(duration, end)
                if end <= start:
                    continue
                results.append({"start": start, "end": end, "text": text})
                if on_segment:
                    on_segment(results[-1].copy())
            print(f"Whisper: {processed:.0f}/{duration:.0f} giay; {len(results)} doan loi thoai")
            if on_progress:
                on_progress(processed, duration)
            persist(core_end)
            del raw, pcm, audio
            if (core_start // chunk_frames) % 6 == 5:
                gc.collect()
    return _filter_bgm_language_drift_segments(results, detected_language=language)


# =========================
# TRANSCRIBE AUDIO
# =========================

def _prepare_speech_clarity_audio(audio_path: str) -> tuple[str, Path | None]:
    """Filter non-speech rumble/hiss and normalize volume in ~1s so Whisper hears anime/meme dialogue clearly."""
    src = Path(audio_path)
    if not src.is_file() or os.getenv("REUP_WHISPER_PREFILTER", "1").strip().lower() in {"0", "false", "no", "off"}:
        return audio_path, None
    ffmpeg_bin = shutil.which("ffmpeg") or "ffmpeg"
    if getattr(sys, "frozen", False):
        bundled_ffmpeg = Path(getattr(sys, "_MEIPASS", Path(sys.executable).parent)) / "bin" / "ffmpeg.exe"
        if bundled_ffmpeg.is_file():
            ffmpeg_bin = str(bundled_ffmpeg)
    tmp_path: Path | None = None
    try:
        fd, raw_name = tempfile.mkstemp(prefix="reup_speech_", suffix=".wav")
        os.close(fd)
        tmp_path = Path(raw_name)
        cmd = [
            ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error",
            "-i", str(src),
            "-af", "highpass=f=90,lowpass=f=7800,dynaudnorm=f=150:g=15",
            "-ar", "16000", "-ac", "1",
            str(tmp_path),
        ]
        run_kwargs: dict = {"capture_output": True, "timeout": 60, "check": False}
        if sys.platform == "win32":
            run_kwargs["creationflags"] = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        proc = subprocess.run(cmd, **run_kwargs)
        if proc.returncode == 0 and tmp_path.is_file() and tmp_path.stat().st_size > 1024:
            return str(tmp_path), tmp_path
    except Exception:
        pass
    if tmp_path:
        try:
            tmp_path.unlink(missing_ok=True)
        except OSError:
            pass
    return audio_path, None


def transcribe(
    audio_path: str,
    *,
    on_progress: Callable[[float, float], None] | None = None,
    language: str | None = None,
    on_segment: Callable[[dict], None] | None = None,
    checkpoint_path: str | None = None,
    initial_prompt: str | None = None,
):
    print("Dang nhan dien audio...")

    effective_audio, temp_audio = _prepare_speech_clarity_audio(audio_path)
    try:
        duration = _chunkable_wav_duration(effective_audio)
        if duration is not None and duration > _LONG_AUDIO_THRESHOLD_SECONDS:
            return _transcribe_long_wav(
                effective_audio, duration, on_progress, language, on_segment, checkpoint_path,
                initial_prompt=initial_prompt,
            )

        total = duration or 0
        segments, info = _transcribe_once(
            effective_audio, language, on_progress=on_progress, progress_total=total or None,
            on_segment=on_segment, initial_prompt=initial_prompt,
        )
        if on_progress:
            total = duration or getattr(info, "duration", 0) or 0
            if total > 0:
                on_progress(total, total)

        print(f"Language detected: {info.language}")
        print(
            f"Language probability: "
            f"{info.language_probability:.2f}"
        )

        results = []

        for segment in segments:

            text = segment.text.strip()

            # bỏ segment rỗng
            if not text:
                continue

            print(
                f"{segment.start:.2f} --> "
                f"{segment.end:.2f} | "
                f"{text}"
            )

            results.append({
                "start": segment.start,
                "end": segment.end,
                "text": text
            })

        return _filter_bgm_language_drift_segments(results, detected_language=getattr(info, "language", None) or language)
    finally:
        if temp_audio is not None:
            try:
                temp_audio.unlink(missing_ok=True)
            except OSError:
                pass


# =========================
# FORMAT TIME CHO SRT
# =========================

def format_srt_time(seconds: float):

    total_milliseconds = round(
        seconds * 1000
    )

    hours = (
        total_milliseconds
        // 3_600_000
    )

    minutes = (
        total_milliseconds
        % 3_600_000
        // 60_000
    )

    secs = (
        total_milliseconds
        % 60_000
        // 1000
    )

    milliseconds = (
        total_milliseconds
        % 1000
    )

    return (
        f"{hours:02}:"
        f"{minutes:02}:"
        f"{secs:02},"
        f"{milliseconds:03}"
    )


# =========================
# SAVE SRT
# =========================

def save_srt(
    segments,
    output_path: str
):

    # tự tạo thư mục output nếu chưa tồn tại
    output_dir = os.path.dirname(
        output_path
    )

    if output_dir:
        os.makedirs(
            output_dir,
            exist_ok=True
        )

    with open(
        output_path,
        "w",
        encoding="utf-8-sig"
    ) as file:

        for index, segment in enumerate(
            segments,
            start=1
        ):

            start_time = format_srt_time(
                segment["start"]
            )

            end_time = format_srt_time(
                segment["end"]
            )

            text = segment["text"]

            file.write(
                f"{index}\n"
            )

            file.write(
                f"{start_time} --> "
                f"{end_time}\n"
            )

            file.write(
                f"{text}\n\n"
            )

    print(
        f"\nDa tao subtitle: "
        f"{output_path}"
    )


def _parse_srt_time_seconds(timestamp: str) -> float | None:
    match = re.match(r"^\s*(\d{1,3}):(\d{2}):(\d{2})[,.](\d{3})\s*$", str(timestamp or ""))
    if not match:
        return None
    hours, minutes, secs, millis = (int(part) for part in match.groups())
    if minutes >= 60 or secs >= 60:
        return None
    return round(hours * 3600.0 + minutes * 60.0 + secs + millis / 1000.0, 3)


def read_srt(file_path: str | os.PathLike[str]) -> list[dict]:
    """Read an SRT file into float-second segment dicts matching ``transcribe()``."""
    path_str = os.fspath(file_path)
    if not os.path.exists(path_str):
        raise FileNotFoundError(f"Khong tim thay file: {path_str}")

    with open(path_str, "r", encoding="utf-8-sig") as file:
        content = file.read()

    if not content.strip():
        return []

    blocks = re.split(r"\r?\n\s*\r?\n", content.strip())
    time_pattern = re.compile(
        r"(\d{1,3}:\d{2}:\d{2}[,.]\d{3})\s*-->\s*(\d{1,3}:\d{2}:\d{2}[,.]\d{3})"
    )

    results: list[dict] = []
    auto_id = 1
    for block in blocks:
        lines = [line.strip() for line in block.splitlines() if line.strip()]
        if len(lines) < 2:
            continue

        if lines[0].isdigit():
            subtitle_id = int(lines[0])
            time_index = 1
        else:
            subtitle_id = auto_id
            time_index = 0

        if time_index >= len(lines):
            continue

        match = time_pattern.search(lines[time_index])
        if not match:
            continue

        start_sec = _parse_srt_time_seconds(match.group(1))
        end_sec = _parse_srt_time_seconds(match.group(2))
        if start_sec is None or end_sec is None or end_sec < start_sec:
            continue

        text = " ".join(lines[time_index + 1 :]).strip()
        if not text:
            continue

        results.append(
            {
                "id": subtitle_id,
                "start": start_sec,
                "end": end_sec,
                "text": text,
            }
        )
        auto_id = max(auto_id + 1, subtitle_id + 1)

    return results


# =========================
# MAIN
# =========================

if __name__ == "__main__":

    print(
        "\n===== BAT DAU WHISPER =====\n"
    )

    audio_path = "app/temp/horizontal_test.wav"
    output_path = "app/output/horizontal_chinese.srt"

    if not os.path.exists(audio_path):
        print(
            f"Khong tim thay audio: {audio_path}"
        )
        exit()

    results = transcribe(
        audio_path
    )

    print(
        "\n===== KET QUA ====="
    )

    print(
        f"Tong segments: {len(results)}"
    )

    if results:

        save_srt(
            results,
            output_path
        )

    else:

        print(
            "Khong co subtitle de xuat."
        )

    print(
        "\n===== BAT DAU WHISPER =====\n"
    )

    audio_path = (
        "app/temp/test2.wav"
    )

    output_path = (
        "app/output/chinese.srt"
    )

    # kiểm tra audio tồn tại
    if not os.path.exists(
        audio_path
    ):

        print(
            f"Khong tim thay audio: "
            f"{audio_path}"
        )

        exit()

    # Whisper
    results = transcribe(
        audio_path
    )

    print(
        "\n===== KET QUA ====="
    )

    print(
        f"Tong segments: "
        f"{len(results)}"
    )

    # Xuất SRT
    if results:

        save_srt(
            results,
            output_path
        )

    else:

        print(
            "Khong co subtitle de xuat."
        )
