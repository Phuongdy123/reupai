"""Local disk storage analyzer and safe auto-cleanup manager for Desktop Client."""

from __future__ import annotations

import json
import shutil
import time
from pathlib import Path
from typing import Any

from runtime_paths import (
    get_config_dir,
    get_downloads_dir,
    get_jobs_dir,
    get_logs_dir,
    get_output_dir,
    get_projects_dir,
    get_runtime_root,
    get_temp_dir,
)

DEFAULT_RETENTION_DAYS = 7
VIDEO_EXTENSIONS = {".mp4", ".mkv", ".mov", ".webm", ".avi", ".flv"}


def _policy_path() -> Path:
    path = get_config_dir() / "storage_policy.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    return path


def load_storage_policy() -> dict[str, Any]:
    path = _policy_path()
    try:
        if path.is_file():
            raw = json.loads(path.read_text(encoding="utf-8"))
            days = int(raw.get("auto_clean_days", DEFAULT_RETENTION_DAYS))
            return {
                "auto_clean_days": max(0, min(90, days)),
                "auto_clean_on_startup": bool(raw.get("auto_clean_on_startup", True)),
            }
    except Exception:
        pass
    return {"auto_clean_days": DEFAULT_RETENTION_DAYS, "auto_clean_on_startup": True}


def save_storage_policy(*, auto_clean_days: int | None = None, auto_clean_on_startup: bool | None = None) -> dict[str, Any]:
    policy = load_storage_policy()
    if auto_clean_days is not None:
        policy["auto_clean_days"] = max(0, min(90, int(auto_clean_days)))
    if auto_clean_on_startup is not None:
        policy["auto_clean_on_startup"] = bool(auto_clean_on_startup)
    _policy_path().write_text(json.dumps(policy, ensure_ascii=False, indent=2), encoding="utf-8")
    return policy


def _dir_stats(directory: Path) -> tuple[int, int]:
    total_bytes = 0
    file_count = 0
    if not directory.exists():
        return 0, 0
    for entry in directory.rglob("*"):
        try:
            if entry.is_file():
                total_bytes += entry.stat().st_size
                file_count += 1
        except OSError:
            continue
    return total_bytes, file_count


def _find_checkpoint_dirs() -> list[Path]:
    found: list[Path] = []
    for base in (get_jobs_dir(), get_projects_dir(), get_downloads_dir()):
        if not base.exists():
            continue
        for ckpt in base.rglob(".clean_checkpoint"):
            if ckpt.is_dir():
                found.append(ckpt)
    return found


def get_storage_summary() -> dict[str, Any]:
    dl_bytes, dl_count = _dir_stats(get_downloads_dir())
    out_bytes, out_count = _dir_stats(get_output_dir())
    temp_bytes, temp_count = _dir_stats(get_temp_dir())
    log_bytes, log_count = _dir_stats(get_logs_dir())

    ckpt_bytes = 0
    ckpt_count = 0
    for ckpt in _find_checkpoint_dirs():
        b, c = _dir_stats(ckpt)
        ckpt_bytes += b
        ckpt_count += c

    root = get_runtime_root()
    try:
        usage = shutil.disk_usage(root if root.exists() else Path.cwd())
        disk = {
            "free_bytes": int(usage.free),
            "total_bytes": int(usage.total),
            "used_bytes": int(usage.used),
        }
    except OSError:
        disk = {"free_bytes": 0, "total_bytes": 0, "used_bytes": 0}

    return {
        "ok": True,
        "downloads": {"bytes": dl_bytes, "files": dl_count},
        "outputs": {"bytes": out_bytes, "files": out_count},
        "temp": {"bytes": temp_bytes + ckpt_bytes, "files": temp_count + ckpt_count},
        "logs": {"bytes": log_bytes, "files": log_count},
        "total_managed_bytes": dl_bytes + out_bytes + temp_bytes + ckpt_bytes + log_bytes,
        "disk": disk,
        "policy": load_storage_policy(),
    }


def _collect_completed_output_stems() -> set[str]:
    stems: set[str] = set()
    out_dir = get_output_dir()
    if not out_dir.exists():
        return stems
    for entry in out_dir.rglob("*"):
        try:
            if entry.is_file() and entry.suffix.lower() in VIDEO_EXTENSIONS and entry.stat().st_size > 10_000:
                stem = entry.stem.lower()
                stems.add(stem)
                for token in stem.replace("-", "_").split("_"):
                    if len(token) >= 6:
                        stems.add(token)
        except OSError:
            continue
    return stems


def cleanup_storage(
    *,
    scope: str = "temp",
    retention_days: int | None = None,
    active_video_ids: set[str] | None = None,
) -> dict[str, Any]:
    """Safely clean temporary files, stale cache/logs, or already-rendered sources."""
    active_ids = {str(v).lower() for v in (active_video_ids or set()) if v}
    now = time.time()
    deleted_files = 0
    reclaimed_bytes = 0

    def _safe_unlink(file_path: Path) -> None:
        nonlocal deleted_files, reclaimed_bytes
        try:
            size = file_path.stat().st_size
            file_path.unlink()
            deleted_files += 1
            reclaimed_bytes += size
        except OSError:
            pass

    if scope in {"temp", "all"}:
        cutoff = now - 3600  # Keep temp files touched within the last hour
        temp_dir = get_temp_dir()
        if temp_dir.exists():
            for entry in sorted(temp_dir.rglob("*"), reverse=True):
                try:
                    if entry.is_file() and entry.stat().st_mtime < cutoff:
                        _safe_unlink(entry)
                    elif entry.is_dir() and not any(entry.iterdir()):
                        entry.rmdir()
                except OSError:
                    continue
        for ckpt in _find_checkpoint_dirs():
            parent_name = ckpt.parent.name.lower()
            if any(aid in parent_name for aid in active_ids):
                continue
            try:
                if ckpt.stat().st_mtime < cutoff:
                    b, c = _dir_stats(ckpt)
                    shutil.rmtree(ckpt, ignore_errors=True)
                    deleted_files += c
                    reclaimed_bytes += b
            except OSError:
                continue

    if scope in {"old_cache", "all"}:
        days = DEFAULT_RETENTION_DAYS if retention_days is None else max(1, int(retention_days))
        cutoff = now - days * 86400
        for folder in (get_temp_dir(), get_logs_dir()):
            if not folder.exists():
                continue
            for entry in folder.rglob("*"):
                try:
                    if entry.is_file() and entry.name != "ReupAI-Local-Engine.log" and entry.stat().st_mtime < cutoff:
                        _safe_unlink(entry)
                except OSError:
                    continue

    if scope == "done_sources":
        done_stems = _collect_completed_output_stems()
        dl_dir = get_downloads_dir()
        if dl_dir.exists() and done_stems:
            for entry in dl_dir.rglob("*"):
                try:
                    if not entry.is_file() or entry.suffix.lower() not in VIDEO_EXTENSIONS:
                        continue
                    stem = entry.stem.lower()
                    if any(aid in stem for aid in active_ids):
                        continue
                    if stem in done_stems or any(tok in done_stems for tok in stem.replace("-", "_").split("_") if len(tok) >= 6):
                        _safe_unlink(entry)
                except OSError:
                    continue

    return {
        "ok": True,
        "scope": scope,
        "deleted_files": deleted_files,
        "reclaimed_bytes": reclaimed_bytes,
    }


def run_startup_cleanup() -> dict[str, Any]:
    """Run lightweight automatic cache sweep on engine startup if enabled."""
    policy = load_storage_policy()
    if not policy.get("auto_clean_on_startup") or int(policy.get("auto_clean_days") or 0) <= 0:
        return {"ok": True, "skipped": True}
    return cleanup_storage(scope="old_cache", retention_days=int(policy["auto_clean_days"]))
