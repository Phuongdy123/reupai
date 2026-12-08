"""Persistent Desktop Batch Queue with Auto-Throttle, Scheduler & Crash Recovery."""

from __future__ import annotations

import ctypes
import json
import os
import threading
import time
import uuid
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, Callable

from runtime_paths import get_data_dir
from services.desktop_notifications import notify_desktop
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


class DesktopBatchQueue:
    """Background sequential batch processor with thermal/VRAM auto-throttle."""

    def __init__(self, state_path: Path | None = None) -> None:
        self._state_path = state_path or (get_data_dir() / "batch_queue.json")
        self._lock = threading.Lock()
        self._wakeup = threading.Event()
        self._stop = threading.Event()
        self._paused = False
        self._items: list[dict[str, Any]] = []
        self._runner: Callable[[dict[str, Any]], None] | None = None
        self._worker: threading.Thread | None = None
        self._throttle_note: str = ""
        self._recovered_count: int = 0
        self._load_state()

    def _load_state(self) -> None:
        try:
            if not self._state_path.is_file():
                return
            data = json.loads(self._state_path.read_text(encoding="utf-8"))
            items = data.get("items") if isinstance(data, dict) else []
            if not isinstance(items, list):
                items = []
            recovered = 0
            for item in items:
                if isinstance(item, dict) and item.get("status") == "running":
                    item["status"] = "queued"
                    item["note"] = "Tự phục hồi sau sự cố — tiếp tục từ checkpoint"
                    recovered += 1
            self._items = [i for i in items if isinstance(i, dict) and i.get("id")]
            self._paused = bool(data.get("paused", False)) if isinstance(data, dict) else False
            self._recovered_count = recovered
            if recovered:
                self._save_state_locked()
        except Exception:
            self._items = []

    def _save_state_locked(self) -> None:
        try:
            self._state_path.parent.mkdir(parents=True, exist_ok=True)
            tmp = self._state_path.with_suffix(".tmp")
            payload = {
                "paused": self._paused,
                "updated_at": time.time(),
                "items": self._items[-200:],
            }
            tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
            os.replace(tmp, self._state_path)
        except OSError:
            pass

    def start(self, runner: Callable[[dict[str, Any]], None]) -> None:
        with self._lock:
            self._runner = runner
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

    def active_video_ids(self) -> set[str]:
        with self._lock:
            return {
                str(i.get("video_id") or "")
                for i in self._items
                if i.get("status") in {"queued", "scheduled", "running"} and i.get("video_id")
            }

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
                entry = {
                    "id": uuid.uuid4().hex[:10],
                    "video_id": video_id,
                    "url": str(raw.get("url") or cfg.get("url") or "").strip(),
                    "title": str(raw.get("title") or video_id)[:140],
                    "channel": str(raw.get("channel") or "default"),
                    "mode": str(raw.get("mode") or "both"),
                    "config": cfg,
                    "boost_level": boost,
                    "effective_boost_level": boost,
                    "throttled": False,
                    "scheduled_at": sched_ts,
                    "schedule_time": (schedule_time or "").strip() or None,
                    "post_action": action,
                    "status": "scheduled" if (sched_ts and sched_ts > now) else "queued",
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

    def control(self, action: str, item_id: str | None = None) -> dict[str, Any]:
        with self._lock:
            if action == "pause":
                self._paused = True
            elif action == "resume":
                self._paused = False
            elif action == "clear_done":
                self._items = [
                    i for i in self._items if i.get("status") not in {"completed", "failed", "cancelled"}
                ]
            elif action in {"cancel", "remove"} and item_id:
                if action == "remove":
                    self._items = [i for i in self._items if i.get("id") != item_id or i.get("status") == "running"]
                else:
                    for i in self._items:
                        if i.get("id") == item_id and i.get("status") in {"queued", "scheduled"}:
                            i["status"] = "cancelled"
            elif action == "retry" and item_id:
                for i in self._items:
                    if i.get("id") == item_id and i.get("status") in {"failed", "cancelled"}:
                        i["status"] = "queued"
                        i["error"] = ""
                        i["note"] = "Đang thử lại từ checkpoint"
                        i["scheduled_at"] = None
            elif action == "run_now" and item_id:
                for i in self._items:
                    if i.get("id") == item_id and i.get("status") == "scheduled":
                        i["status"] = "queued"
                        i["scheduled_at"] = None
                        i["schedule_time"] = None
            self._save_state_locked()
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
            counts = {"queued": 0, "scheduled": 0, "running": 0, "completed": 0, "failed": 0, "cancelled": 0}
            for i in self._items:
                st = str(i.get("status") or "queued")
                if st in counts:
                    counts[st] += 1
            return {
                "ok": True,
                "paused": self._paused,
                "throttle_note": self._throttle_note,
                "recovered_count": self._recovered_count,
                "counts": counts,
                "items": [
                    {k: v for k, v in i.items() if k != "config"}
                    for i in self._items[-60:]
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
        while not self._stop.is_set():
            self._wakeup.wait(timeout=3.0)
            self._wakeup.clear()
            if self._stop.is_set():
                break

            while not self._stop.is_set():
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
                    nxt["config"] = cfg
                    nxt["status"] = "running"
                    nxt["started_at"] = time.time()
                    nxt["error"] = ""
                    item_copy = dict(nxt)
                    self._save_state_locked()

                failed_err = ""
                try:
                    runner(item_copy)
                except Exception as exc:
                    failed_err = str(exc)[:300]

                should_sleep_after = False
                batch_finished = False
                with self._lock:
                    for it in self._items:
                        if it.get("id") == item_copy["id"]:
                            it["finished_at"] = time.time()
                            if failed_err:
                                it["status"] = "failed"
                                it["error"] = failed_err
                            else:
                                it["status"] = "completed"
                            break
                    remaining = [
                        i for i in self._items if i.get("status") in {"queued", "scheduled", "running"}
                    ]
                    if not remaining:
                        batch_finished = True
                        if not failed_err and item_copy.get("post_action") == "sleep":
                            should_sleep_after = True
                    self._save_state_locked()

                if failed_err:
                    notify_desktop("ReupAI — Lỗi xử lý video", f"{item_copy['title']}: {failed_err}")
                elif batch_finished:
                    notify_desktop(
                        "ReupAI — Hoàn tất hàng đợi",
                        f"Đã xử lý xong video cuối ({item_copy['title']}).",
                    )
                    if should_sleep_after:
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


desktop_batch_queue = DesktopBatchQueue()
