"""Native Windows desktop notifications (Tray balloon + PowerShell Toast fallback)."""

from __future__ import annotations

import json
import os
import subprocess
import threading
from pathlib import Path
from typing import Any, Callable

from runtime_paths import get_config_dir

_TRAY_CALLBACK: Callable[[str, str], None] | None = None
_LOCK = threading.Lock()


def _prefs_path() -> Path:
    path = get_config_dir() / "desktop_prefs.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    return path


DEFAULT_DESKTOP_PREFS: dict[str, Any] = {
    "notifications_enabled": True,
    "offline_mode": False,
    "keep_running_in_background": True,
    "autostart_background": False,
    "prevent_sleep_while_busy": True,
}


def load_desktop_prefs() -> dict[str, Any]:
    path = _prefs_path()
    prefs = dict(DEFAULT_DESKTOP_PREFS)
    try:
        if path.is_file():
            raw = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(raw, dict):
                for key, default_val in DEFAULT_DESKTOP_PREFS.items():
                    if key in raw:
                        prefs[key] = bool(raw.get(key))
                    else:
                        prefs[key] = bool(default_val)
    except Exception:
        pass
    return prefs


def save_desktop_prefs(
    *,
    notifications_enabled: bool | None = None,
    offline_mode: bool | None = None,
    keep_running_in_background: bool | None = None,
    autostart_background: bool | None = None,
    prevent_sleep_while_busy: bool | None = None,
) -> dict[str, Any]:
    with _LOCK:
        prefs = load_desktop_prefs()
        updates = {
            "notifications_enabled": notifications_enabled,
            "offline_mode": offline_mode,
            "keep_running_in_background": keep_running_in_background,
            "autostart_background": autostart_background,
            "prevent_sleep_while_busy": prevent_sleep_while_busy,
        }
        for key, val in updates.items():
            if val is not None:
                prefs[key] = bool(val)
        path = _prefs_path()
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps(prefs, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(tmp, path)
        return prefs


def register_tray_notifier(callback: Callable[[str, str], None] | None) -> None:
    """Register pystray's icon.notify(message, title) callback when tray is active."""
    global _TRAY_CALLBACK
    with _LOCK:
        _TRAY_CALLBACK = callback


def _send_windows_toast(title: str, message: str) -> None:
    if os.name != "nt":
        return
    safe_title = title.replace("'", "''").replace("\n", " ")[:120]
    safe_msg = message.replace("'", "''").replace("\n", " ")[:260]
    ps_script = (
        "[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] > $null;"
        "$tpl = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent("
        "[Windows.UI.Notifications.ToastTemplateType]::ToastText02);"
        "$nodes = $tpl.GetElementsByTagName('text');"
        f"$nodes.Item(0).AppendChild($tpl.CreateTextNode('{safe_title}')) > $null;"
        f"$nodes.Item(1).AppendChild($tpl.CreateTextNode('{safe_msg}')) > $null;"
        "$toast = [Windows.UI.Notifications.ToastNotification]::new($tpl);"
        "[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('ReupAI').Show($toast)"
    )
    try:
        subprocess.run(
            ["powershell", "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", ps_script],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=5,
            check=False,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
    except Exception:
        pass


def notify_desktop(title: str, message: str, *, force: bool = False) -> bool:
    """Fire a non-blocking Windows desktop notification if enabled."""
    if not force and not load_desktop_prefs().get("notifications_enabled", True):
        return False

    with _LOCK:
        cb = _TRAY_CALLBACK

    def _deliver() -> None:
        if cb is not None:
            try:
                cb(message, title)
                return
            except Exception:
                pass
        _send_windows_toast(title, message)

    threading.Thread(target=_deliver, name="reupai-notify", daemon=True).start()
    return True
