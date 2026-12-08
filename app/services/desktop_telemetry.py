"""Real-time hardware telemetry, model readiness, and safe Boost GPU advisor."""

from __future__ import annotations

import ctypes
import os
import shutil
import subprocess
import threading
import time
from pathlib import Path
from typing import Any

from runtime_paths import (
    get_downloads_dir,
    get_logs_dir,
    get_models_dir,
    get_output_dir,
    get_runtime_root,
)

_CACHE_LOCK = threading.Lock()
_CACHE_TTL_SECONDS = 2.0
_CACHE_DATA: dict[str, Any] | None = None
_CACHE_AT: float = 0.0

_READY_CACHE: dict[str, Any] | None = None
_READY_AT: float = 0.0
_READY_TTL_SECONDS = 30.0


class _MemoryStatusEx(ctypes.Structure):
    _fields_ = [
        ("dwLength", ctypes.c_ulong),
        ("dwMemoryLoad", ctypes.c_ulong),
        ("ullTotalPhys", ctypes.c_ulonglong),
        ("ullAvailPhys", ctypes.c_ulonglong),
        ("ullTotalPageFile", ctypes.c_ulonglong),
        ("ullAvailPageFile", ctypes.c_ulonglong),
        ("ullTotalVirtual", ctypes.c_ulonglong),
        ("ullAvailVirtual", ctypes.c_ulonglong),
        ("ullAvailExtendedVirtual", ctypes.c_ulonglong),
    ]


def _query_memory_windows() -> dict[str, Any]:
    if os.name != "nt":
        return {"total_mb": 0, "used_mb": 0, "percent": 0}
    try:
        stat = _MemoryStatusEx()
        stat.dwLength = ctypes.sizeof(_MemoryStatusEx)
        if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(stat)):
            total_mb = int(stat.ullTotalPhys // (1024 * 1024))
            avail_mb = int(stat.ullAvailPhys // (1024 * 1024))
            used_mb = max(0, total_mb - avail_mb)
            return {
                "total_mb": total_mb,
                "used_mb": used_mb,
                "percent": int(stat.dwMemoryLoad),
            }
    except Exception:
        pass
    return {"total_mb": 0, "used_mb": 0, "percent": 0}


def _query_nvidia_gpu() -> dict[str, Any]:
    """Query primary NVIDIA GPU metrics via nvidia-smi (non-blocking, fast)."""
    try:
        proc = subprocess.run(
            [
                "nvidia-smi",
                "--query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu",
                "--format=csv,noheader,nounits",
            ],
            capture_output=True,
            text=True,
            timeout=1.5,
            check=False,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        if proc.returncode != 0 or not proc.stdout.strip():
            return {"available": False}
        first_line = proc.stdout.strip().splitlines()[0]
        parts = [p.strip() for p in first_line.split(",")]
        if len(parts) < 5:
            return {"available": False}
        name = parts[0]
        util = int(float(parts[1])) if parts[1].replace(".", "", 1).isdigit() else 0
        vram_used = int(float(parts[2])) if parts[2].replace(".", "", 1).isdigit() else 0
        vram_total = int(float(parts[3])) if parts[3].replace(".", "", 1).isdigit() else 0
        temp_c = int(float(parts[4])) if parts[4].replace(".", "", 1).isdigit() else 0
        vram_pct = round((vram_used / vram_total) * 100) if vram_total > 0 else 0
        return {
            "available": True,
            "name": name,
            "utilization_percent": max(0, min(100, util)),
            "vram_used_mb": vram_used,
            "vram_total_mb": vram_total,
            "vram_percent": max(0, min(100, vram_pct)),
            "temperature_c": temp_c,
        }
    except Exception:
        return {"available": False}


def _query_readiness() -> dict[str, Any]:
    global _READY_CACHE, _READY_AT
    now = time.monotonic()
    if _READY_CACHE is not None and (now - _READY_AT) < _READY_TTL_SECONDS:
        return dict(_READY_CACHE)

    ffmpeg_ok = bool(shutil.which("ffmpeg"))
    nvenc_ok = False
    if ffmpeg_ok:
        try:
            proc = subprocess.run(
                ["ffmpeg", "-hide_banner", "-encoders"],
                capture_output=True,
                text=True,
                timeout=2.5,
                check=False,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
            nvenc_ok = "h264_nvenc" in (proc.stdout or "")
        except Exception:
            nvenc_ok = False

    cuda_ort = False
    dml_ort = False
    try:
        import onnxruntime as ort

        providers = set(ort.get_available_providers())
        cuda_ort = "CUDAExecutionProvider" in providers
        dml_ort = "DmlExecutionProvider" in providers
    except Exception:
        pass

    models_dir = get_models_dir()
    lama_ready = any(
        p.is_file() and p.stat().st_size > 10_000_000
        for p in (
            models_dir / "inpainting" / "lama_fp32.onnx",
            models_dir / "lama" / "lama_fp32.onnx",
            models_dir / "lama_fp32.onnx",
        )
    )
    migan_ready = any(
        p.is_file() and p.stat().st_size > 5_000_000
        for p in (
            models_dir / "inpainting" / "migan_pipeline_v2.onnx",
            models_dir / "migan" / "migan_pipeline_v2.onnx",
            models_dir / "migan_pipeline_v2.onnx",
        )
    )

    result = {
        "ffmpeg": ffmpeg_ok,
        "nvenc": nvenc_ok,
        "cuda_ort": cuda_ort,
        "directml_ort": dml_ort,
        "lama_model": lama_ready,
        "migan_model": migan_ready,
    }
    _READY_CACHE = dict(result)
    _READY_AT = now
    return result


def compute_safe_boost_advice(
    gpu: dict[str, Any],
    memory: dict[str, Any],
    readiness: dict[str, Any],
) -> dict[str, Any]:
    """Recommend a safe boost_level (0..100) and detect thermal/VRAM pressure."""
    if not gpu.get("available"):
        ram_pct = int(memory.get("percent") or 0)
        if ram_pct >= 90:
            return {
                "recommended_boost_level": 0,
                "thermal_status": "throttle",
                "should_throttle": True,
                "throttle_reason": f"RAM đang cao ({ram_pct}%), tạm giảm về 0% ổn định.",
            }
        return {
            "recommended_boost_level": 35 if readiness.get("directml_ort") else 25,
            "thermal_status": "optimal",
            "should_throttle": False,
            "throttle_reason": "",
        }

    temp_c = int(gpu.get("temperature_c") or 0)
    vram_pct = int(gpu.get("vram_percent") or 0)
    ram_pct = int(memory.get("percent") or 0)

    if temp_c >= 86:
        return {
            "recommended_boost_level": 25,
            "thermal_status": "throttle",
            "should_throttle": True,
            "throttle_reason": f"Nhiệt độ GPU cao ({temp_c}°C), tự giảm nhịp để bảo vệ máy.",
        }
    if vram_pct >= 90:
        return {
            "recommended_boost_level": 35,
            "thermal_status": "throttle",
            "should_throttle": True,
            "throttle_reason": f"VRAM gần đầy ({vram_pct}%), tự hạ Boost GPU để tránh tràn VRAM.",
        }
    if ram_pct >= 92:
        return {
            "recommended_boost_level": 25,
            "thermal_status": "throttle",
            "should_throttle": True,
            "throttle_reason": f"RAM hệ thống cao ({ram_pct}%), tự giảm tải song song.",
        }
    if temp_c >= 78 or vram_pct >= 78:
        return {
            "recommended_boost_level": 50,
            "thermal_status": "warm",
            "should_throttle": False,
            "throttle_reason": "",
        }
    return {
        "recommended_boost_level": 75 if readiness.get("cuda_ort") else 50,
        "thermal_status": "optimal",
        "should_throttle": False,
        "throttle_reason": "",
    }


def get_hardware_snapshot(*, force: bool = False) -> dict[str, Any]:
    """Return cached live GPU/CPU/RAM/Disk telemetry + readiness + Boost advice."""
    global _CACHE_DATA, _CACHE_AT
    now = time.monotonic()
    with _CACHE_LOCK:
        if not force and _CACHE_DATA is not None and (now - _CACHE_AT) < _CACHE_TTL_SECONDS:
            return dict(_CACHE_DATA)

    gpu = _query_nvidia_gpu()
    memory = _query_memory_windows()
    readiness = _query_readiness()
    root = get_runtime_root()
    try:
        disk_usage = shutil.disk_usage(root if root.exists() else Path.cwd())
        disk = {
            "free_bytes": int(disk_usage.free),
            "total_bytes": int(disk_usage.total),
            "used_bytes": int(disk_usage.used),
            "free_gb": round(disk_usage.free / (1024 ** 3), 2),
        }
    except OSError:
        disk = {"free_bytes": 0, "total_bytes": 0, "used_bytes": 0, "free_gb": 0.0}

    advice = compute_safe_boost_advice(gpu, memory, readiness)
    snapshot = {
        "ok": True,
        "timestamp": int(time.time()),
        "cpu_cores": os.cpu_count() or 1,
        "memory": memory,
        "gpu": gpu,
        "disk": disk,
        "readiness": readiness,
        **advice,
    }
    with _CACHE_LOCK:
        _CACHE_DATA = dict(snapshot)
        _CACHE_AT = time.monotonic()
    return snapshot


def open_local_folder(target: str) -> dict[str, Any]:
    """Open an allowed local ReupAI folder directly in Windows Explorer."""
    mapping = {
        "output": get_output_dir(),
        "downloads": get_downloads_dir(),
        "logs": get_logs_dir(),
        "runtime": get_runtime_root(),
    }
    key = (target or "output").strip().lower()
    folder = mapping.get(key)
    if folder is None:
        raise ValueError(f"Thư mục không hợp lệ: {target}")
    folder.mkdir(parents=True, exist_ok=True)
    if os.name == "nt":
        os.startfile(str(folder))
    return {"ok": True, "target": key, "path": str(folder.resolve())}
