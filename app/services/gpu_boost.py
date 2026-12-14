"""Unified GPU boost execution profile and runtime-verified FFmpeg encoder probing."""

from __future__ import annotations

import os
import shutil
import subprocess as _std_subprocess
from functools import lru_cache
from types import SimpleNamespace
from typing import Any


_SUPPORTED_H264_ENCODERS = ("h264_nvenc", "h264_qsv", "h264_amf")
subprocess = SimpleNamespace(
    **{
        k: getattr(_std_subprocess, k)
        for k in dir(_std_subprocess)
        if not k.startswith("__")
    }
)


def _detached_process_kwargs() -> dict[str, Any]:
    kwargs: dict[str, Any] = {"stdin": subprocess.DEVNULL}
    if os.name == "nt":
        kwargs["creationflags"] = (
            getattr(subprocess, "CREATE_NO_WINDOW", 0)
            | getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)
        )
    return kwargs


def _env_flag(name: str) -> bool:
    return str(os.getenv(name, "")).strip().lower() in {"1", "true", "yes", "on"}


def _env_int(name: str) -> int | None:
    raw = os.getenv(name)
    if raw is None or not str(raw).strip():
        return None
    try:
        return int(round(float(str(raw).strip())))
    except (TypeError, ValueError):
        return None


def _first_env_int(*names: str) -> int | None:
    for name in names:
        value = _env_int(name)
        if value is not None:
            return value
    return None


@lru_cache(maxsize=1)
def _ffmpeg_encoders_text() -> str:
    if not shutil.which("ffmpeg"):
        return ""
    try:
        result = subprocess.run(
            ["ffmpeg", "-hide_banner", "-encoders"],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=5.0,
            check=False,
            **_detached_process_kwargs(),
        )
        stdout = getattr(result, "stdout", "") or ""
        stderr = getattr(result, "stderr", "") or ""
        return f"{stdout}{stderr}"
    except Exception:
        return ""


@lru_cache(maxsize=16)
def probe_h264_encoder(encoder: str) -> bool:
    """Verify whether an FFmpeg H.264 encoder initializes cleanly on live hardware."""
    enc = str(encoder or "").strip()
    if not enc:
        return False
    if enc == "libx264":
        return bool(shutil.which("ffmpeg"))

    encoders_text = _ffmpeg_encoders_text()
    if enc not in encoders_text:
        return False

    try:
        result = subprocess.run(
            [
                "ffmpeg",
                "-nostdin",
                "-hide_banner",
                "-loglevel",
                "error",
                "-f",
                "lavfi",
                "-i",
                "color=c=black:s=256x256:r=1:d=0.1",
                "-frames:v",
                "1",
                "-c:v",
                enc,
                "-f",
                "null",
                "-",
            ],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=8.0,
            check=False,
            **_detached_process_kwargs(),
        )
        return getattr(result, "returncode", 1) == 0
    except Exception:
        return False


def available_h264_encoders() -> dict[str, bool]:
    """Return runtime-verified availability for supported hardware H.264 encoders."""
    return {enc: probe_h264_encoder(enc) for enc in _SUPPORTED_H264_ENCODERS}


def select_h264_encoder() -> str:
    """Select fastest runtime-verified H.264 encoder: NVENC > QSV > AMF > libx264."""
    for enc in _SUPPORTED_H264_ENCODERS:
        if probe_h264_encoder(enc):
            return enc
    return "libx264"


def should_release_vram_after_inpaint(vram_total_mb: int | None = None) -> bool:
    """Release resident CUDA sessions between stages on <= 4.5 GB GPUs or when requested."""
    if _env_flag("REUP_RELEASE_INPAINT_VRAM"):
        return True
    effective_vram = (
        vram_total_mb
        if vram_total_mb is not None
        else _first_env_int("REUP_GPU_VRAM_TOTAL_MB", "REUP_VRAM_TOTAL_MB")
    )
    return bool(effective_vram is not None and 0 < int(effective_vram) <= 4608)


def resolve_gpu_execution_profile(
    boost_level: int | None = None,
    *,
    vram_total_mb: int | None = None,
    vram_percent: int | None = None,
    temperature_c: int | None = None,
    stability_mode: bool = False,
) -> dict[str, Any]:
    """Resolve unified GPU execution concurrency, FFmpeg threads, and VRAM cleanup policy."""
    if boost_level is None:
        env_level = _env_int("REUP_BOOST_GPU_LEVEL")
        if env_level is not None:
            raw_level = env_level
        elif _env_flag("REUP_BOOST_GPU"):
            raw_level = 50
        else:
            raw_level = 0
    else:
        try:
            raw_level = int(round(float(boost_level)))
        except (TypeError, ValueError):
            raw_level = 0

    clamped_level = max(0, min(100, raw_level))
    effective_stability = bool(stability_mode) or _env_flag("REUP_STABILITY_MODE")
    eff_vram_total = (
        vram_total_mb
        if vram_total_mb is not None
        else _first_env_int("REUP_GPU_VRAM_TOTAL_MB", "REUP_VRAM_TOTAL_MB")
    )
    eff_vram_pct = (
        vram_percent
        if vram_percent is not None
        else _first_env_int("REUP_GPU_VRAM_PERCENT", "REUP_VRAM_PERCENT")
    )
    eff_temp_c = temperature_c if temperature_c is not None else _env_int("REUP_GPU_TEMP_C")

    if (
        clamped_level == 0
        or effective_stability
        or (eff_temp_c is not None and eff_temp_c >= 84)
        or (eff_vram_pct is not None and eff_vram_pct >= 88)
    ):
        nvenc_workers = 1
    elif clamped_level >= 75:
        vram_tight = (eff_vram_total is not None and eff_vram_total > 0 and eff_vram_total < 3500) or (
            eff_vram_pct is not None and eff_vram_pct >= 78
        )
        nvenc_workers = 2 if vram_tight else 3
    else:
        nvenc_workers = 2

    ffmpeg_decode_threads = "4" if effective_stability else "0"
    if effective_stability or clamped_level < 25:
        ffmpeg_filter_threads = "2"
    elif clamped_level < 75:
        ffmpeg_filter_threads = "4"
    else:
        ffmpeg_filter_threads = "0"

    whisper_cuda_workers = 1 if (clamped_level == 0 or effective_stability) else 2
    release_vram = should_release_vram_after_inpaint(vram_total_mb=eff_vram_total)

    return {
        "boost_level": clamped_level,
        "nvenc_parallel_workers": nvenc_workers,
        "ffmpeg_decode_threads": ffmpeg_decode_threads,
        "ffmpeg_filter_threads": ffmpeg_filter_threads,
        "whisper_cuda_workers": whisper_cuda_workers,
        "release_vram_after_inpaint": release_vram,
    }
