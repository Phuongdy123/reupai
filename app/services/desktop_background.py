"""Background execution, Windows startup registration, sleep guard, and Offline readiness helpers."""

from __future__ import annotations

import ctypes
import os
import socket
import sys
import threading
import time
from importlib.util import find_spec
from pathlib import Path
from typing import Any

from services.desktop_notifications import load_desktop_prefs, save_desktop_prefs

RUN_REG_PATH = r"Software\Microsoft\Windows\CurrentVersion\Run"
RUN_VALUE_NAME = "ReupAI"

ES_CONTINUOUS = 0x80000000
ES_SYSTEM_REQUIRED = 0x00000001

_STATE_LOCK = threading.Lock()
_SLEEP_GUARD_ACTIVE = False
_NET_CACHE: tuple[float, bool] | None = None
_OFFLINE_CAPS_CACHE: tuple[float, dict[str, Any]] | None = None


def set_windows_sleep_guard(keep_awake: bool) -> bool:
    """Prevent or allow Windows automatic system sleep while background jobs run."""
    global _SLEEP_GUARD_ACTIVE
    want = bool(keep_awake)
    with _STATE_LOCK:
        if os.name != "nt":
            _SLEEP_GUARD_ACTIVE = want
            return False
        flags = (ES_CONTINUOUS | ES_SYSTEM_REQUIRED) if want else ES_CONTINUOUS
        try:
            ctypes.windll.kernel32.SetThreadExecutionState(flags)
            _SLEEP_GUARD_ACTIVE = want
            return True
        except Exception:
            return False


def is_sleep_guard_active() -> bool:
    with _STATE_LOCK:
        return _SLEEP_GUARD_ACTIVE


def get_autostart_command() -> str:
    """Build the command used by Windows Run registry to launch Local Engine in background."""
    if getattr(sys, "frozen", False):
        return f'"{Path(sys.executable).resolve()}" --background'

    exe = Path(sys.executable).resolve()
    pythonw = exe.with_name("pythonw.exe")
    launcher = pythonw if pythonw.is_file() else exe
    entry = Path(__file__).resolve().parents[1] / "desktop_entry.py"
    return f'"{launcher}" "{entry}" --background'


def get_windows_autostart_enabled() -> bool:
    """Return True if HKCU\\...\\Run\\ReupAI is registered on Windows."""
    if os.name != "nt":
        return bool(load_desktop_prefs().get("autostart_background", False))
    try:
        import winreg

        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, RUN_REG_PATH, 0, winreg.KEY_READ) as key:
            val, _ = winreg.QueryValueEx(key, RUN_VALUE_NAME)
        return bool(str(val or "").strip())
    except FileNotFoundError:
        return False
    except OSError:
        return False


def set_windows_autostart_enabled(enabled: bool) -> bool:
    """Register or unregister HKCU\\...\\Run\\ReupAI for silent tray startup."""
    if os.name != "nt":
        return bool(enabled)
    try:
        import winreg

        with winreg.CreateKeyEx(winreg.HKEY_CURRENT_USER, RUN_REG_PATH, 0, winreg.KEY_SET_VALUE) as key:
            if enabled:
                winreg.SetValueEx(key, RUN_VALUE_NAME, 0, winreg.REG_SZ, get_autostart_command())
            else:
                try:
                    winreg.DeleteValue(key, RUN_VALUE_NAME)
                except FileNotFoundError:
                    pass
        return bool(enabled)
    except OSError as exc:
        raise RuntimeError(f"Không thể cập nhật tự khởi động cùng Windows: {exc}") from exc


def apply_offline_env(offline_mode: bool) -> None:
    """Sync global Offline Mode preference into process environment variables."""
    if offline_mode:
        os.environ["REUP_OFFLINE_MODE"] = "1"
        os.environ["REUP_TTS_EDGE_FALLBACK"] = "0"
    else:
        os.environ.pop("REUP_OFFLINE_MODE", None)
        os.environ.pop("REUP_TTS_EDGE_FALLBACK", None)


def apply_saved_desktop_environment() -> dict[str, Any]:
    """Load saved prefs at startup and apply Offline env + cleanup stale sleep guard."""
    prefs = load_desktop_prefs()
    apply_offline_env(bool(prefs.get("offline_mode", False)))
    return prefs


def check_internet_online(*, force: bool = False) -> bool:
    """Fast connectivity probe (cached 5s) without downloading external pages."""
    global _NET_CACHE
    now = time.monotonic()
    with _STATE_LOCK:
        if not force and _NET_CACHE is not None and (now - _NET_CACHE[0]) < 5.0:
            return _NET_CACHE[1]

    online = False
    for host, port in (("1.1.1.1", 443), ("8.8.8.8", 443), ("reupai.cloud", 443)):
        try:
            with socket.create_connection((host, port), timeout=0.9):
                online = True
                break
        except OSError:
            continue

    with _STATE_LOCK:
        _NET_CACHE = (now, online)
    return online


def _nllb_cache_ready() -> bool:
    """Lightweight check whether NLLB local model files and transformers exist without heavy torch load."""
    try:
        if find_spec("transformers") is None or find_spec("torch") is None:
            return False
    except (ImportError, AttributeError, ValueError):
        return False

    hf_home = Path(os.getenv("HF_HOME") or (Path.home() / ".cache" / "huggingface")).expanduser()
    hub_dir = hf_home / "hub"
    if not hub_dir.is_dir():
        return False
    for candidate in hub_dir.glob("models--*nllb*"):
        snapshots = candidate / "snapshots"
        if snapshots.is_dir() and any(snapshots.iterdir()):
            return True
    return False


def get_offline_capabilities(*, force: bool = False) -> dict[str, Any]:
    """Report which AI pipelines can run 100% locally without internet."""
    global _OFFLINE_CAPS_CACHE
    now = time.monotonic()
    with _STATE_LOCK:
        if not force and _OFFLINE_CAPS_CACHE is not None and (now - _OFFLINE_CAPS_CACHE[0]) < 15.0:
            return dict(_OFFLINE_CAPS_CACHE[1])

    from services.desktop_telemetry import get_hardware_snapshot
    from services.engine_runtime import runtime_diagnostics

    diag = runtime_diagnostics()
    comps = diag.get("components") or {}
    hw = get_hardware_snapshot()
    readiness = hw.get("readiness") or {}
    caps = {
        "whisper_stt": bool(comps.get("whisper_modules")),
        "ocr": bool(comps.get("ocr")),
        "vietnamese_tts": bool(comps.get("vietnamese_tts")),
        "inpainting": bool(readiness.get("lama_model") or readiness.get("migan_model")),
        "ffmpeg": bool((diag.get("tools") or {}).get("ffmpeg")),
        "nllb_cached": _nllb_cache_ready(),
        "ready_core": bool(
            comps.get("whisper_modules")
            and comps.get("vietnamese_tts")
            and (diag.get("tools") or {}).get("ffmpeg")
        ),
    }
    with _STATE_LOCK:
        _OFFLINE_CAPS_CACHE = (now, caps)
    return dict(caps)


def get_desktop_preferences_snapshot(*, force: bool = False) -> dict[str, Any]:
    """Return full Desktop background & offline preference state."""
    prefs = load_desktop_prefs()
    autostart_actual = get_windows_autostart_enabled()
    if autostart_actual != bool(prefs.get("autostart_background", False)):
        prefs = save_desktop_prefs(autostart_background=autostart_actual)
    return {
        **prefs,
        "sleep_guard_active": is_sleep_guard_active(),
        "internet_online": check_internet_online(force=force),
        "offline_capabilities": get_offline_capabilities(force=force),
        "autostart_command": get_autostart_command(),
    }


def update_desktop_preferences(payload: dict[str, Any] | None = None) -> dict[str, Any]:
    """Validate, persist, and apply Desktop background & offline preferences."""
    body = payload or {}
    kwargs: dict[str, bool | None] = {}
    for key in (
        "notifications_enabled",
        "offline_mode",
        "keep_running_in_background",
        "prevent_sleep_while_busy",
    ):
        if key in body:
            kwargs[key] = bool(body[key])

    if "autostart_background" in body:
        target = bool(body["autostart_background"])
        actual = set_windows_autostart_enabled(target)
        kwargs["autostart_background"] = actual

    prefs = save_desktop_prefs(**kwargs)
    apply_offline_env(bool(prefs.get("offline_mode", False)))
    if "prevent_sleep_while_busy" in body and not bool(prefs.get("prevent_sleep_while_busy", True)):
        set_windows_sleep_guard(False)
    return get_desktop_preferences_snapshot(force=True)
