"""10-second Brand Voice Cloning profile manager (local WAV normalization + VieNeu ref)."""

from __future__ import annotations

import base64
import json
import os
import re
import shutil
import subprocess
import sys
import time
import uuid
from pathlib import Path
from typing import Any

from runtime_paths import get_data_dir


def _voices_dir() -> Path:
    d = get_data_dir() / "custom_voices"
    d.mkdir(parents=True, exist_ok=True)
    return d


def _manifest_path() -> Path:
    return _voices_dir() / "voices.json"


def _find_ffmpeg() -> str | None:
    bundle = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parents[2]))
    binary = bundle / "bin" / "ffmpeg.exe"
    if binary.is_file():
        return str(binary)
    return shutil.which("ffmpeg")


def list_custom_voices() -> list[dict[str, Any]]:
    path = _manifest_path()
    try:
        if path.is_file():
            raw = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(raw, list):
                valid = []
                for item in raw:
                    if isinstance(item, dict) and item.get("id"):
                        wav = _voices_dir() / f"{item['id']}.wav"
                        if wav.is_file():
                            valid.append(item)
                return valid
    except Exception:
        pass
    return []


def _save_manifest(items: list[dict[str, Any]]) -> None:
    path = _manifest_path()
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(items, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, path)


def get_custom_voice_by_name_or_id(identifier: str) -> dict[str, Any] | None:
    key = (identifier or "").strip().lower()
    if not key:
        return None
    for v in list_custom_voices():
        if v["id"].lower() == key or str(v.get("name") or "").strip().lower() == key or f"clone:{v['id']}".lower() == key:
            out = dict(v)
            out["wav_path"] = str((_voices_dir() / f"{v['id']}.wav").resolve())
            return out
    return None


def create_custom_voice(
    *,
    name: str,
    audio_base64: str,
    ref_text: str = "",
    filename: str = "sample.wav",
) -> dict[str, Any]:
    """Normalize a 5-15s uploaded voice sample to 24kHz mono WAV and register it."""
    clean_name = re.sub(r"\s+", " ", (name or "").strip())[:48]
    if not clean_name:
        raise ValueError("Vui lòng đặt tên cho giọng nói thương hiệu.")
    b64 = (audio_base64 or "").strip()
    if "," in b64 and b64.startswith("data:"):
        b64 = b64.split(",", 1)[1]
    if not b64:
        raise ValueError("Thiếu dữ liệu file âm thanh mẫu (10 giây).")
    raw_bytes = base64.b64decode(b64)
    if len(raw_bytes) < 2048 or len(raw_bytes) > 25 * 1024 * 1024:
        raise ValueError("File âm thanh mẫu phải từ 2 KB đến 25 MB (khuyên dùng 8–15 giây).")

    ffmpeg = _find_ffmpeg()
    if not ffmpeg:
        raise RuntimeError("Không tìm thấy FFmpeg để chuẩn hóa mẫu giọng nói.")

    vid = uuid.uuid4().hex[:10]
    ext = Path(filename or "sample.wav").suffix.lower() or ".wav"
    if ext not in {".wav", ".mp3", ".m4a", ".ogg", ".flac", ".webm"}:
        ext = ".wav"
    raw_tmp = _voices_dir() / f"{vid}_raw{ext}"
    out_wav = _voices_dir() / f"{vid}.wav"
    try:
        raw_tmp.write_bytes(raw_bytes)
        proc = subprocess.run(
            [
                ffmpeg, "-y", "-hide_banner", "-loglevel", "error",
                "-i", str(raw_tmp),
                "-t", "15",
                "-ac", "1", "-ar", "24000",
                "-af", "loudnorm=I=-16:TP=-1.5:LRA=11",
                str(out_wav),
            ],
            capture_output=True,
            text=True,
            timeout=30,
            check=False,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        if proc.returncode != 0 or not out_wav.is_file() or out_wav.stat().st_size < 4096:
            raise RuntimeError("Không chuẩn hóa được file mẫu giọng nói. Hãy thử file WAV/MP3 rõ tiếng.")
    finally:
        raw_tmp.unlink(missing_ok=True)

    # Estimate duration from 24kHz 16-bit mono PCM WAV
    size_bytes = out_wav.stat().st_size
    duration_sec = round(max(1.0, (size_bytes - 44) / (24000 * 2)), 1)

    record = {
        "id": vid,
        "name": clean_name,
        "ref_text": (ref_text or "").strip()[:240],
        "duration_sec": duration_sec,
        "created_at": int(time.time()),
    }
    items = list_custom_voices()
    items.append(record)
    _save_manifest(items)
    return {"ok": True, "voice": record}


def delete_custom_voice(voice_id: str) -> dict[str, Any]:
    vid = (voice_id or "").strip()
    items = list_custom_voices()
    kept = [v for v in items if v.get("id") != vid]
    (_voices_dir() / f"{vid}.wav").unlink(missing_ok=True)
    _save_manifest(kept)
    return {"ok": True, "deleted": len(items) - len(kept)}


def synthesize_with_custom_voice(text: str, output_wav: Path, voice_record: dict[str, Any]) -> bool:
    """Attempt zero-shot VieNeu voice cloning with reference WAV; returns False if unavailable."""
    ref_wav = Path(str(voice_record.get("wav_path") or ""))
    if not ref_wav.is_file():
        return False
    try:
        from services import tts as _tts_mod

        getter = getattr(_tts_mod, "_get_vieneu", None) or getattr(_tts_mod, "get_vieneu", None)
        if not callable(getter):
            return False
        model = getter()
        encode_ref = getattr(model, "encode_reference", None)
        infer = getattr(model, "infer", None)
        if callable(encode_ref) and callable(infer):
            ref_codes = encode_ref(str(ref_wav))
            ref_txt = str(voice_record.get("ref_text") or "Xin chào các bạn đã đến với kênh.")
            audio = infer(text=text, ref_codes=ref_codes, ref_text=ref_txt)
            import soundfile as sf

            sf.write(str(output_wav), audio, 24000)
            return output_wav.is_file() and output_wav.stat().st_size > 1024
    except Exception:
        pass
    return False
