r"""Dedicated Desktop App window launcher and Web fallback controller.

The Desktop Client runs the ReupAI workspace inside a dedicated Chromium
app-mode window (Edge -> Chrome -> Playwright Chromium) with an isolated
profile under %LOCALAPPDATA%\ReupAI\desktop_profile and background
anti-throttling flags, while keeping the standard web browser flow intact as
the secondary platform.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import threading
import time
import uuid
from urllib.parse import urlsplit
import webbrowser
from pathlib import Path

from runtime_paths import get_browser_dir, get_runtime_root


DEFAULT_WEB_URL = "https://www.reupai.cloud"
DEFAULT_DESKTOP_ENTRY_URL = "http://127.0.0.1:17888/desktop"


def get_web_app_url() -> str:
    configured = os.getenv("REUP_WEB_URL", "").strip()
    return (configured or DEFAULT_WEB_URL).rstrip("/")


def get_desktop_target_url() -> str:
    return f"{get_web_app_url()}/app?client=desktop"


def get_desktop_profile_dir() -> Path:
    path = get_runtime_root() / "desktop_profile"
    path.mkdir(parents=True, exist_ok=True)
    return path


def _chromium_timestamp() -> str:
    return str(int((time.time() + 11644473600) * 1_000_000))


def _origin_patterns(web_url: str) -> list[str]:
    candidates = [web_url, DEFAULT_WEB_URL, "https://reupai.cloud"]
    patterns: list[str] = []
    for raw in candidates:
        parsed = urlsplit(str(raw or "").strip())
        if not parsed.scheme or not parsed.hostname:
            continue
        port = parsed.port or (443 if parsed.scheme == "https" else 80)
        pattern = f"{parsed.scheme}://{parsed.hostname}:{port},*"
        if pattern not in patterns:
            patterns.append(pattern)
    return patterns


def ensure_desktop_profile_permissions(profile_dir: Path, web_url: str | None = None) -> Path:
    """Pre-grant Chromium Local/Loopback Network Access for ReupAI origins and clear auto-embargo."""
    default_dir = profile_dir / "Default"
    default_dir.mkdir(parents=True, exist_ok=True)
    prefs_path = default_dir / "Preferences"

    prefs: dict = {}
    if prefs_path.is_file():
        try:
            loaded = json.loads(prefs_path.read_text(encoding="utf-8-sig"))
            if isinstance(loaded, dict):
                prefs = loaded
        except (OSError, ValueError, TypeError):
            prefs = {}

    profile_section = prefs.setdefault("profile", {})
    if not isinstance(profile_section, dict):
        profile_section = {}
        prefs["profile"] = profile_section
    content_settings = profile_section.setdefault("content_settings", {})
    if not isinstance(content_settings, dict):
        content_settings = {}
        profile_section["content_settings"] = content_settings
    exceptions = content_settings.setdefault("exceptions", {})
    if not isinstance(exceptions, dict):
        exceptions = {}
        content_settings["exceptions"] = exceptions

    ts = _chromium_timestamp()
    patterns = _origin_patterns(web_url or get_web_app_url())
    for key in ("local_network_access", "loopback_network", "local_network", "insecure_private_network"):
        bucket = exceptions.setdefault(key, {})
        if not isinstance(bucket, dict):
            bucket = {}
            exceptions[key] = bucket
        for pattern in patterns:
            bucket[pattern] = {"last_modified": ts, "setting": 1}

    autoblock = exceptions.get("permission_autoblocking_data")
    if isinstance(autoblock, dict):
        for pattern in patterns:
            entry = autoblock.get(pattern)
            if not isinstance(entry, dict):
                continue
            setting = entry.get("setting")
            if isinstance(setting, dict):
                for blocked_key in ("LoopbackNetwork", "LocalNetworkAccess", "LocalNetwork"):
                    setting.pop(blocked_key, None)
                if not setting:
                    autoblock.pop(pattern, None)

    temp_path = prefs_path.with_name(f"Preferences.{uuid.uuid4().hex}.tmp")
    try:
        temp_path.write_text(json.dumps(prefs, ensure_ascii=False), encoding="utf-8")
        temp_path.replace(prefs_path)
    except OSError:
        try:
            temp_path.unlink(missing_ok=True)
        except OSError:
            pass
    return prefs_path


def _windows_browser_candidates() -> list[Path]:
    program_files = os.getenv("ProgramFiles", r"C:\Program Files")
    program_files_x86 = os.getenv("ProgramFiles(x86)", r"C:\Program Files (x86)")
    local_app_data = os.getenv("LOCALAPPDATA", "")

    candidates: list[Path] = []
    # 1. Microsoft Edge (preinstalled on Windows 10/11)
    for base in (program_files_x86, program_files, local_app_data):
        if base:
            candidates.append(Path(base) / "Microsoft" / "Edge" / "Application" / "msedge.exe")
    which_edge = shutil.which("msedge")
    if which_edge:
        candidates.append(Path(which_edge))

    # 2. Google Chrome
    for base in (program_files, program_files_x86, local_app_data):
        if base:
            candidates.append(Path(base) / "Google" / "Chrome" / "Application" / "chrome.exe")
    which_chrome = shutil.which("chrome")
    if which_chrome:
        candidates.append(Path(which_chrome))

    return candidates


def _playwright_chromium_candidates() -> list[Path]:
    browser_dir = get_browser_dir()
    if not browser_dir.is_dir():
        return []
    found: list[Path] = []
    for pattern in ("chromium-*/chrome-win64/chrome.exe", "chromium-*/chrome-win/chrome.exe", "chromium-*/chrome-linux/chrome"):
        found.extend(sorted(browser_dir.glob(pattern), reverse=True))
    return found


def find_chromium_binary() -> Path | None:
    override = os.getenv("REUP_DESKTOP_BROWSER_PATH", "").strip()
    if override:
        override_path = Path(override).expanduser()
        if override_path.is_file():
            return override_path

    for candidate in _windows_browser_candidates():
        if candidate.is_file():
            return candidate

    for candidate in _playwright_chromium_candidates():
        if candidate.is_file():
            return candidate

    return None


def build_desktop_launch_args(executable: Path, url: str, profile_dir: Path) -> list[str]:
    return [
        str(executable),
        f"--app={url}",
        f"--user-data-dir={profile_dir}",
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-extensions",
        "--disable-sync",
        "--disable-features=LocalNetworkAccessChecks,LocalNetworkAccessChecksSplitPermissions",
        "--disable-background-timer-throttling",
        "--disable-renderer-backgrounding",
        "--disable-backgrounding-occluded-windows",
        "--window-size=1380,880",
    ]


def _focus_windows_by_pid_or_title(pid: int | None, title_fragment: str = "ReupAI") -> bool:
    if os.name != "nt":
        return False
    try:
        import ctypes
        from ctypes import wintypes

        user32 = ctypes.windll.user32
        matched_hwnds: list[int] = []

        @ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
        def enum_proc(hwnd, _lparam):
            if not user32.IsWindowVisible(hwnd):
                return True
            proc_id = wintypes.DWORD()
            user32.GetWindowThreadProcessId(hwnd, ctypes.byref(proc_id))
            length = user32.GetWindowTextLengthW(hwnd)
            title = ""
            if length > 0:
                buf = ctypes.create_unicode_buffer(length + 1)
                user32.GetWindowTextW(hwnd, buf, length + 1)
                title = buf.value
            if (pid and proc_id.value == pid and title) or (title_fragment.lower() in title.lower() and "local engine" not in title.lower()):
                matched_hwnds.append(hwnd)
            return True

        user32.EnumWindows(enum_proc, 0)
        if not matched_hwnds:
            return False
        hwnd = matched_hwnds[0]
        if user32.IsIconic(hwnd):
            user32.ShowWindow(hwnd, 9)  # SW_RESTORE
        else:
            user32.ShowWindow(hwnd, 5)  # SW_SHOW
        user32.SetForegroundWindow(hwnd)
        return True
    except Exception:
        return False


class DesktopWindowController:
    """Thread-safe controller for opening and focusing the ReupAI Desktop App window."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._process: subprocess.Popen | None = None

    def _is_process_alive(self) -> bool:
        return self._process is not None and self._process.poll() is None

    def focus_existing(self) -> bool:
        with self._lock:
            alive = self._is_process_alive()
            pid = self._process.pid if alive and self._process is not None else None
        if not alive:
            return False
        # In Windows App-Mode, Edge/Chrome may hand off to an already-running
        # browser process for that profile and exit immediately, or stay alive
        # with the UI PID. Focus by PID first, falling back to ReupAI window title.
        return _focus_windows_by_pid_or_title(pid, "ReupAI")

    def open_desktop(self, url: str = DEFAULT_DESKTOP_ENTRY_URL) -> dict[str, object]:
        ui_mode = os.getenv("REUP_UI_MODE", "desktop").strip().lower()
        if ui_mode == "web":
            web_url = get_web_app_url()
            webbrowser.open(web_url)
            return {"mode": "web", "launched": True, "focused": False, "url": web_url}

        if self.focus_existing():
            return {"mode": "desktop", "launched": False, "focused": True, "url": url}

        executable = find_chromium_binary()
        if executable is None:
            web_url = get_web_app_url()
            webbrowser.open(web_url)
            return {"mode": "web_fallback", "launched": True, "focused": False, "url": web_url}

        profile_dir = get_desktop_profile_dir()
        ensure_desktop_profile_permissions(profile_dir, get_web_app_url())
        args = build_desktop_launch_args(executable, url, profile_dir)
        popen_kwargs: dict[str, object] = {"close_fds": True}
        if os.name == "nt":
            popen_kwargs["creationflags"] = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        process = subprocess.Popen(args, **popen_kwargs)
        with self._lock:
            self._process = process
        return {
            "mode": "desktop",
            "launched": True,
            "focused": False,
            "browser": str(executable),
            "pid": process.pid,
            "url": url,
        }

    def open_web(self, url: str | None = None) -> dict[str, object]:
        target = (url or get_web_app_url()).strip()
        webbrowser.open(target)
        return {"mode": "web", "launched": True, "url": target}

    def close(self) -> None:
        with self._lock:
            process = self._process
            self._process = None
        if process is not None and process.poll() is None:
            try:
                process.terminate()
            except OSError:
                pass


desktop_controller = DesktopWindowController()
