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


def load_desktop_prefs() -> dict[str, Any]:
    path = _prefs_path()
    try:
        if path.is_file():
            raw = json.loads(path.read_text(encoding="utf-8"))
            return {
                "notifications_enabled": bool(raw.get("notifications_enabled", True)),
            }
    except Exception:
        pass
    return {"notifications_enabled": True}


def save_desktop_prefs(*, notifications_enabled: bool | None = None) -> dict[str, Any]:
    prefs = load_desktop_prefs()
    if notifications_enabled is not None:
        prefs["notifications_enabled"] = bool(notifications_enabled)
    _prefs_path().write_text(json.dumps(prefs, ensure_ascii=False, indent=2), encoding="utf-8")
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
