"""Persistent Desktop Batch Queue with Auto-Throttle, Scheduler & Crash Recovery."""

from __future__ import annotations

import ctypes
import json
import os
import sys
import threading
import time
import uuid
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, Callable

from runtime_paths import get_data_dir
from services.desktop_background import apply_offline_env, set_windows_sleep_guard
from services.desktop_notifications import load_desktop_prefs, notify_desktop
from services.desktop_telemetry import get_hardware_snapshot


def resolve_schedule_timestamp(schedule_time: str | None) -> float | None:
    """Convert 'HH:MM' local time string into the next matching Unix timestamp."""
    raw = (schedule_time or "").strip()
    if not raw:
        return None
    parts = raw.split(":")
    if len(parts) != 2:
        return None
    try:
        hour = int(parts[0])
        minute = int(parts[1])
    except ValueError:
        return None
    if not (0 <= hour <= 23 and 0 <= minute <= 59):
        return None
    now = datetime.now()
    target = now.replace(hour=hour, minute=minute, second=0, microsecond=0)
    if target <= now:
        target = target + timedelta(days=1)
    return target.timestamp()


def _trigger_windows_sleep() -> None:
    if os.name != "nt":
        return
    try:
        ctypes.windll.powrprof.SetSuspendState(False, True, False)
    except Exception:
        pass


def _should_release_vram_after_inpaint(vram_total_mb: int | None = None) -> bool:
    for mod_name in ("services.gpu_boost", "app.services.gpu_boost"):
        try:
            mod = __import__(mod_name, fromlist=["should_release_vram_after_inpaint"])
            fn = getattr(mod, "should_release_vram_after_inpaint", None)
            if callable(fn):
                return bool(fn(vram_total_mb))
        except Exception:
            continue
    if vram_total_mb is not None and 0 < vram_total_mb <= 4608:
        return True
    return os.getenv("REUP_RELEASE_INPAINT_VRAM", "").strip().lower() in {"1", "true", "yes", "on"}


def _release_resident_gpu_models() -> None:
    for mod_name, fn_name in (
        ("services.lama_inpainter", "release_lama_model"),
        ("services.migan", "release_inpainting_model"),
        ("services.subtitle_ocr", "release_ocr_models"),
    ):
        mod = sys.modules.get(mod_name) or sys.modules.get(f"app.{mod_name}")
        if mod is None:
            continue
        fn = getattr(mod, fn_name, None)
        if callable(fn):
            try:
                fn()
            except Exception:
                pass


class QueueItemCancelled(Exception):
    """Raised when a running queue item is intentionally stopped by the user."""


class DesktopBatchQueue:
    """Background sequential batch processor with thermal/VRAM auto-throttle."""

    def __init__(self, state_path: Path | None = None) -> None:
        self._state_path = state_path or (get_data_dir() / "batch_queue.json")
        self._lock = threading.Lock()
        self._wakeup = threading.Event()
        self._stop = threading.Event()
        self._paused = False
        self._items: list[dict[str, Any]] = []
        self._recent_completed: list[dict[str, Any]] = []
        self._runner: Callable[[dict[str, Any]], None] | None = None
        self._cancel_handler: Callable[[dict[str, Any]], None] | None = None
        self._worker: threading.Thread | None = None
        self._throttle_note: str = ""
        self._recovered_count: int = 0
        self._wiped_ids: set[str] = set()
        self._load_state()

    def _load_state(self) -> None:
        try:
            if not self._state_path.is_file():
                return
            data = json.loads(self._state_path.read_text(encoding="utf-8"))
            items = data.get("items") if isinstance(data, dict) else []
            if not isinstance(items, list):
                items = []
            recent = data.get("recent_completed") if isinstance(data, dict) else []
            if not isinstance(recent, list):
                recent = []
            recovered = 0
            cleaned_items: list[dict[str, Any]] = []
            for item in items:
                if not isinstance(item, dict) or not item.get("id"):
                    continue
                if item.get("status") == "completed":
                    recent.append(item)
                    continue
                if item.get("status") == "running":
                    item["status"] = "queued"
                    item["progress"] = 0
                    item["stage"] = ""
                    item["note"] = "Tự phục hồi sau sự cố — tiếp tục từ checkpoint"
                    recovered += 1
                cleaned_items.append(item)
            self._items = cleaned_items
            self._recent_completed = [i for i in recent if isinstance(i, dict) and i.get("video_id")][-25:]
            self._paused = bool(data.get("paused", False)) if isinstance(data, dict) else False
            self._recovered_count = recovered
            if recovered:
                self._save_state_locked()
        except Exception:
            self._items = []
            self._recent_completed = []

    def _save_state_locked(self) -> None:
        try:
            self._state_path.parent.mkdir(parents=True, exist_ok=True)
            tmp = self._state_path.with_suffix(".tmp")
            payload = {
                "paused": self._paused,
                "updated_at": time.time(),
                "items": self._items[-200:],
                "recent_completed": self._recent_completed[-25:],
            }
            tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
            os.replace(tmp, self._state_path)
        except OSError:
            pass

    def start(
        self,
        runner: Callable[[dict[str, Any]], None],
        cancel_handler: Callable[[dict[str, Any]], None] | None = None,
    ) -> None:
        with self._lock:
            self._runner = runner
            if cancel_handler is not None:
                self._cancel_handler = cancel_handler
            if self._worker is not None and self._worker.is_alive():
                return
            self._stop.clear()
            self._worker = threading.Thread(target=self._loop, name="reupai-batch-queue", daemon=True)
            self._worker.start()
        if self._recovered_count > 0:
            notify_desktop(
                "ReupAI đã phục hồi hàng đợi",
                f"Đã tự động khôi phục {self._recovered_count} video đang xử lý dở từ checkpoint.",
            )
            self._wakeup.set()

    def stop(self) -> None:
        self._stop.set()
        self._wakeup.set()
        worker = self._worker
        if worker is not None and worker.is_alive() and worker is not threading.current_thread():
            worker.join(timeout=3.0)
        set_windows_sleep_guard(False)

    def _sync_sleep_guard(self) -> None:
        prefs = load_desktop_prefs()
        if not prefs.get("prevent_sleep_while_busy", True) or self._stop.is_set():
            set_windows_sleep_guard(False)
            return
        with self._lock:
            has_running = any(i.get("status") == "running" for i in self._items)
            has_pending = (not self._paused) and any(
                i.get("status") in {"queued", "scheduled"} for i in self._items
            )
        set_windows_sleep_guard(has_running or has_pending)

    def active_video_ids(self) -> set[str]:
        with self._lock:
            return {
                str(i.get("video_id") or "")
                for i in self._items
                if i.get("status") in {"queued", "scheduled", "running"} and i.get("video_id")
            }

    def is_cancel_requested(self, item_id: str) -> bool:
        if self._stop.is_set():
            return True
        target = str(item_id or "").strip()
        if not target:
            return False
        with self._lock:
            if target in self._wiped_ids:
                return True
            for item in self._items:
                if item.get("id") == target:
                    return bool(item.get("cancel_requested")) or item.get("status") == "cancelled"
        return False

    def enqueue(
        self,
        items: list[dict[str, Any]],
        *,
        schedule_time: str | None = None,
        post_action: str = "none",
    ) -> list[dict[str, Any]]:
        sched_ts = resolve_schedule_timestamp(schedule_time)
        action = post_action if post_action in {"none", "sleep"} else "none"
        added: list[dict[str, Any]] = []
        now = time.time()
        with self._lock:
            for raw in items:
                video_id = str(raw.get("video_id") or "").strip()
                if not video_id:
                    continue
                cfg = dict(raw.get("config") or {})
                boost = int(cfg.get("gpu_boost_level", raw.get("boost_level", 50)))
                boost = max(0, min(100, boost))
                cfg["gpu_boost_level"] = boost
                cfg["boost_gpu"] = boost > 0
                raw_url = str(raw.get("url") or cfg.get("url") or "").strip()
                cover_url = str(raw.get("cover_url") or raw.get("thumbnail") or "").strip()
                cover_path = str(raw.get("cover_path") or "").strip()
                platform = str(raw.get("platform") or "").strip()
                duration = int(raw.get("duration") or raw.get("duration_sec") or 0)
                play_count = int(raw.get("play_count") or raw.get("view_count") or raw.get("views") or 0)
                like_count = int(raw.get("like_count") or 0)
                title = str(raw.get("title") or video_id)[:140]
                channel = str(raw.get("channel") or "default")
                mode = str(raw.get("mode") or "voiceover")

                existing = next(
                    (
                        it for it in self._items
                        if it.get("video_id") == video_id and it.get("status") in {"queued", "scheduled"}
                    ),
                    None,
                )
                if existing is not None:
                    existing["title"] = title or existing.get("title") or video_id
                    if raw_url:
                        existing["url"] = raw_url
                    existing["channel"] = channel or existing.get("channel") or "default"
                    existing["mode"] = mode or existing.get("mode") or "voiceover"
                    existing["config"] = {**dict(existing.get("config") or {}), **cfg}
                    existing["boost_level"] = boost
                    existing["effective_boost_level"] = boost
                    if cover_url:
                        existing["cover_url"] = cover_url
                        existing["thumbnail"] = cover_url
                    if cover_path:
                        existing["cover_path"] = cover_path
                    if platform:
                        existing["platform"] = platform
                    if duration > 0:
                        existing["duration"] = duration
                    if play_count > 0:
                        existing["play_count"] = play_count
                    if like_count > 0:
                        existing["like_count"] = like_count
                    if schedule_time is not None:
                        existing["scheduled_at"] = sched_ts
                        existing["schedule_time"] = (schedule_time or "").strip() or None
                        existing["status"] = "scheduled" if (sched_ts and sched_ts > now) else "queued"
                    existing["post_action"] = action
                    added.append(dict(existing))
                    continue

                entry = {
                    "id": uuid.uuid4().hex[:10],
                    "video_id": video_id,
                    "url": raw_url,
                    "title": title,
                    "channel": channel,
                    "mode": mode,
                    "config": cfg,
                    "cover_url": cover_url,
                    "thumbnail": cover_url,
                    "cover_path": cover_path,
                    "platform": platform,
                    "duration": duration,
                    "play_count": play_count,
                    "like_count": like_count,
                    "boost_level": boost,
                    "effective_boost_level": boost,
                    "throttled": False,
                    "scheduled_at": sched_ts,
                    "schedule_time": (schedule_time or "").strip() or None,
                    "post_action": action,
                    "status": "scheduled" if (sched_ts and sched_ts > now) else "queued",
                    "progress": 0,
                    "stage": "",
                    "note": "",
                    "error": "",
                    "created_at": now,
                    "started_at": None,
                    "finished_at": None,
                }
                self._items.append(entry)
                added.append(dict(entry))
            self._save_state_locked()
        self._wakeup.set()
        return added

    def update_item(
        self,
        item_id: str,
        *,
        mode: str | None = None,
        channel: str | None = None,
        boost_level: int | None = None,
        config: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        target_id = str(item_id or "").strip()
        with self._lock:
            for item in self._items:
                if item.get("id") != target_id:
                    continue
                if item.get("status") == "running":
                    break
                if mode:
                    item["mode"] = str(mode).strip()
                if channel:
                    item["channel"] = str(channel).strip()
                if isinstance(config, dict):
                    merged_cfg = {**dict(item.get("config") or {}), **config}
                    if boost_level is None and "gpu_boost_level" in merged_cfg:
                        boost_level = int(merged_cfg.get("gpu_boost_level") or 50)
                    item["config"] = merged_cfg
                if boost_level is not None:
                    b = max(0, min(100, int(boost_level)))
                    item["boost_level"] = b
                    item["effective_boost_level"] = b
                    cfg_obj = dict(item.get("config") or {})
                    cfg_obj["gpu_boost_level"] = b
                    cfg_obj["boost_gpu"] = b > 0
                    item["config"] = cfg_obj
                item["note"] = "Đã cập nhật cấu hình xử lý"
                break
            self._save_state_locked()
        return self.snapshot()

    def update_progress(self, item_id: str, *, progress: int | None = None, stage: str | None = None) -> None:
        target_id = str(item_id or "").strip()
        if not target_id:
            return
        with self._lock:
            for item in self._items:
                if item.get("id") == target_id and item.get("status") == "running":
                    if progress is not None:
                        item["progress"] = max(0, min(100, int(progress)))
                    if stage is not None:
                        item["stage"] = str(stage)[:120]
                    break

    def remove_by_video_id(self, video_id: str, *, skip_running: bool = True) -> int:
        """Remove queued/pending items for a video_id once processed externally."""
        vid = str(video_id or "").strip()
        if not vid:
            return 0
        removed = 0
        with self._lock:
            kept: list[dict[str, Any]] = []
            for item in self._items:
                if str(item.get("video_id") or "").strip() == vid:
                    if skip_running and item.get("status") == "running":
                        kept.append(item)
                    else:
                        removed += 1
                        continue
                else:
                    kept.append(item)
            if removed:
                self._items = kept
                self._save_state_locked()
        return removed

    def control(self, action: str, item_id: str | None = None, video_id: str | None = None) -> dict[str, Any]:
        running_to_stop: list[dict[str, Any]] = []
        cancel_handler: Callable[[dict[str, Any]], None] | None = None
        with self._lock:
            cancel_handler = self._cancel_handler
            if action == "pause":
                self._paused = True
            elif action == "resume":
                self._paused = False
            elif action == "stop_batch":
                self._paused = True
                for i in self._items:
                    if i.get("status") == "running":
                        i["cancel_requested"] = True
                        i["stage"] = "Đang dừng hàng loạt..."
                        running_to_stop.append(dict(i))
            elif action == "clear_done":
                self._items = [
                    i for i in self._items if i.get("status") not in {"completed", "failed", "cancelled"}
                ]
                self._recent_completed = []
            elif action == "clear_all":
                self._items = [i for i in self._items if i.get("status") == "running"]
            elif action == "wipe":
                for i in self._items:
                    if i.get("status") == "running":
                        i["cancel_requested"] = True
                        if i.get("id"):
                            self._wiped_ids.add(str(i["id"]))
                        running_to_stop.append(dict(i))
                self._items = []
                self._recent_completed = []
                self._throttle_note = ""
                self._paused = False
            elif action == "remove_video" and video_id:
                vid = str(video_id).strip()
                self._items = [
                    i for i in self._items if str(i.get("video_id") or "").strip() != vid or i.get("status") == "running"
                ]
            elif action in {"cancel", "remove"} and (item_id or video_id):
                vid_match = str(video_id or "").strip()
                if action == "remove":
                    self._items = [i for i in self._items if i.get("id") != item_id or i.get("status") == "running"]
                else:
                    for i in self._items:
                        matched = (item_id and i.get("id") == item_id) or (
                            vid_match and str(i.get("video_id") or "").strip() == vid_match
                        )
                        if not matched:
                            continue
                        if i.get("status") in {"queued", "scheduled"}:
                            i["status"] = "cancelled"
                            i["stage"] = "Đã dừng"
                        elif i.get("status") == "running":
                            i["cancel_requested"] = True
                            i["stage"] = "Đang dừng..."
                            running_to_stop.append(dict(i))
            elif action == "retry" and item_id:
                for i in self._items:
                    if i.get("id") == item_id and i.get("status") in {"failed", "cancelled"}:
                        i["status"] = "queued"
                        i["error"] = ""
                        i["progress"] = 0
                        i["stage"] = ""
                        i["note"] = "Đang thử lại từ checkpoint"
                        i["scheduled_at"] = None
                        i["cancel_requested"] = False
            elif action == "run_now" and item_id:
                for i in self._items:
                    if i.get("id") == item_id and i.get("status") in {"scheduled", "failed", "cancelled"}:
                        i["status"] = "queued"
                        i["error"] = ""
                        i["scheduled_at"] = None
                        i["schedule_time"] = None
                        i["cancel_requested"] = False
                self._paused = False
            self._save_state_locked()
        if running_to_stop and cancel_handler is not None:
            for item_copy in running_to_stop:
                try:
                    cancel_handler(item_copy)
                except Exception:
                    pass
        self._wakeup.set()
        return self.snapshot()

    def update_schedule(self, *, schedule_time: str | None = None, post_action: str = "none") -> dict[str, Any]:
        """Apply schedule time (HH:MM or empty to run now) and post-action to pending items."""
        sched_ts = resolve_schedule_timestamp(schedule_time)
        action = post_action if post_action in {"none", "sleep"} else "none"
        now = time.time()
        with self._lock:
            for i in self._items:
                if i.get("status") in {"queued", "scheduled"}:
                    i["scheduled_at"] = sched_ts
                    i["schedule_time"] = (schedule_time or "").strip() or None
                    i["post_action"] = action
                    i["status"] = "scheduled" if (sched_ts and sched_ts > now) else "queued"
            self._save_state_locked()
        self._wakeup.set()
        return self.snapshot()

    def snapshot(self) -> dict[str, Any]:
        with self._lock:
            counts = {"queued": 0, "scheduled": 0, "running": 0, "completed": len(self._recent_completed), "failed": 0, "cancelled": 0}
            for i in self._items:
                st = str(i.get("status") or "queued")
                if st in counts and st != "completed":
                    counts[st] += 1
            return {
                "ok": True,
                "paused": self._paused,
                "throttle_note": self._throttle_note,
                "recovered_count": self._recovered_count,
                "counts": counts,
                "items": [dict(i) for i in self._items[-100:]],
                "recent_completed": [
                    {k: v for k, v in i.items() if k != "config"}
                    for i in self._recent_completed[-20:]
                ],
            }

    def _pick_next_locked(self, now: float) -> dict[str, Any] | None:
        if self._paused:
            return None
        for item in self._items:
            if item.get("status") == "scheduled":
                sched = item.get("scheduled_at")
                if sched is None or now >= float(sched):
                    item["status"] = "queued"
        for item in self._items:
            if item.get("status") == "queued":
                return item
        return None

    def _loop(self) -> None:
        try:
            while not self._stop.is_set():
                self._sync_sleep_guard()
                self._wakeup.wait(timeout=3.0)
                self._wakeup.clear()
                if self._stop.is_set():
                    break

                while not self._stop.is_set():
                    self._sync_sleep_guard()
                    with self._lock:
                        nxt = self._pick_next_locked(time.time())
                        if nxt is None:
                            break
                        runner = self._runner
                        if runner is None:
                            break

                        # Hardware Auto-Throttle check before starting job
                        hw = get_hardware_snapshot(force=True)
                        requested = int(nxt.get("boost_level", 50))
                        effective = requested
                        if hw.get("should_throttle"):
                            rec = int(hw.get("recommended_boost_level", 25))
                            effective = min(requested, rec)
                            nxt["throttled"] = True
                            nxt["note"] = hw.get("throttle_reason") or "Tự hạ Boost GPU để bảo vệ máy."
                            self._throttle_note = nxt["note"]
                        else:
                            nxt["throttled"] = False
                            self._throttle_note = ""

                        nxt["effective_boost_level"] = effective
                        cfg = dict(nxt.get("config") or {})
                        cfg["gpu_boost_level"] = effective
                        cfg["boost_gpu"] = effective > 0

                        gpu_info = hw.get("gpu") if isinstance(hw.get("gpu"), dict) else {}
                        vram_total_mb: int | None = None
                        vram_percent: int | None = None
                        temperature_c: int | None = None
                        try:
                            raw_total = gpu_info.get("vram_total_mb")
                            if raw_total is not None and int(raw_total) > 0:
                                vram_total_mb = int(raw_total)
                        except (TypeError, ValueError):
                            vram_total_mb = None
                        try:
                            raw_vram_pct = gpu_info.get("vram_percent")
                            if raw_vram_pct is not None and (gpu_info.get("available") or vram_total_mb is not None):
                                vram_percent = max(0, min(100, int(raw_vram_pct)))
                        except (TypeError, ValueError):
                            vram_percent = None
                        try:
                            raw_temp = gpu_info.get("temperature_c")
                            if raw_temp is not None and (gpu_info.get("available") or vram_total_mb is not None):
                                temperature_c = int(raw_temp)
                        except (TypeError, ValueError):
                            temperature_c = None

                        for cfg_key, metric_val in (
                            ("_gpu_vram_total_mb", vram_total_mb),
                            ("_gpu_vram_percent", vram_percent),
                            ("_gpu_temperature_c", temperature_c),
                        ):
                            if metric_val is not None:
                                cfg[cfg_key] = metric_val
                            else:
                                cfg.pop(cfg_key, None)

                        prefs = load_desktop_prefs()
                        if prefs.get("offline_mode"):
                            cfg["offline_mode"] = True
                            apply_offline_env(True)
                        nxt["config"] = cfg
                        nxt["status"] = "running"
                        nxt["started_at"] = time.time()
                        nxt["error"] = ""
                        item_copy = dict(nxt)
                        self._save_state_locked()

                    self._sync_sleep_guard()
                    failed_err = ""
                    was_cancelled = False
                    _scoped_env_keys = (
                        "REUP_BOOST_GPU_LEVEL",
                        "REUP_BOOST_GPU",
                        "REUP_GPU_VRAM_TOTAL_MB",
                        "REUP_GPU_VRAM_PERCENT",
                        "REUP_GPU_TEMP_C",
                    )
                    _saved_env = {k: os.environ.get(k) for k in _scoped_env_keys}
                    try:
                        os.environ["REUP_BOOST_GPU_LEVEL"] = str(effective)
                        if effective > 0:
                            os.environ["REUP_BOOST_GPU"] = "1"
                        else:
                            os.environ.pop("REUP_BOOST_GPU", None)
                        if vram_total_mb is not None:
                            os.environ["REUP_GPU_VRAM_TOTAL_MB"] = str(vram_total_mb)
                        else:
                            os.environ.pop("REUP_GPU_VRAM_TOTAL_MB", None)
                        if vram_percent is not None:
                            os.environ["REUP_GPU_VRAM_PERCENT"] = str(vram_percent)
                        else:
                            os.environ.pop("REUP_GPU_VRAM_PERCENT", None)
                        if temperature_c is not None:
                            os.environ["REUP_GPU_TEMP_C"] = str(temperature_c)
                        else:
                            os.environ.pop("REUP_GPU_TEMP_C", None)
                        runner(item_copy)
                    except QueueItemCancelled:
                        was_cancelled = True
                    except Exception as exc:
                        failed_err = str(exc)[:300]
                    finally:
                        for k, old_val in _saved_env.items():
                            if old_val is None:
                                os.environ.pop(k, None)
                            else:
                                os.environ[k] = old_val
                        if _should_release_vram_after_inpaint(vram_total_mb):
                            _release_resident_gpu_models()

                    should_sleep_after = False
                    batch_finished = False
                    was_wiped = False
                    with self._lock:
                        if item_copy["id"] in self._wiped_ids:
                            self._wiped_ids.discard(item_copy["id"])
                            was_wiped = True
                            was_cancelled = True
                        finished_entry: dict[str, Any] | None = None
                        for it in self._items:
                            if it.get("id") == item_copy["id"]:
                                it["finished_at"] = time.time()
                                if was_cancelled or it.get("cancel_requested"):
                                    was_cancelled = True
                                    it["status"] = "cancelled"
                                    it["stage"] = "Đã dừng theo yêu cầu"
                                    it["error"] = ""
                                    it["cancel_requested"] = False
                                elif failed_err:
                                    it["status"] = "failed"
                                    it["error"] = failed_err
                                else:
                                    it["status"] = "completed"
                                    it["progress"] = 100
                                    it["stage"] = "Hoàn tất"
                                    finished_entry = dict(it)
                                break
                        if finished_entry is not None:
                            # Auto-remove completed videos from active queue once processed
                            self._items = [it for it in self._items if it.get("id") != item_copy["id"]]
                            self._recent_completed.append(finished_entry)
                            self._recent_completed = self._recent_completed[-25:]
                        remaining = [
                            i for i in self._items if i.get("status") in {"queued", "scheduled", "running"}
                        ]
                        if not remaining and not was_wiped:
                            batch_finished = True
                            if not failed_err and not was_cancelled and item_copy.get("post_action") == "sleep":
                                should_sleep_after = True
                        self._save_state_locked()

                    self._sync_sleep_guard()
                    if was_wiped:
                        pass
                    elif was_cancelled:
                        notify_desktop("ReupAI — Đã dừng xử lý", f"Đã dừng: {item_copy['title']}")
                    elif failed_err:
                        notify_desktop("ReupAI — Lỗi xử lý video", f"{item_copy['title']}: {failed_err}")
                    elif batch_finished:
                        notify_desktop(
                            "ReupAI — Hoàn tất hàng đợi",
                            f"Đã xử lý xong video cuối ({item_copy['title']}).",
                        )
                        if should_sleep_after:
                            set_windows_sleep_guard(False)
                            notify_desktop(
                                "ReupAI — Chuẩn bị đưa máy vào chế độ ngủ",
                                "Hàng đợi hẹn giờ đã xong. Máy sẽ tự Sleep sau 15 giây.",
                                force=True,
                            )
                            time.sleep(15.0)
                            with self._lock:
                                still_empty = not any(
                                    i.get("status") in {"queued", "scheduled", "running"} for i in self._items
                                )
                            if still_empty and not self._stop.is_set():
                                _trigger_windows_sleep()
                    else:
                        notify_desktop("ReupAI — Xong 1 video", f"Hoàn tất: {item_copy['title']}")
        finally:
            set_windows_sleep_guard(False)


desktop_batch_queue = DesktopBatchQueue()
