"""AI Multi-Region Video Cleaner for videos with multiple subtitle bands, floating captions, and watermarks."""
from __future__ import annotations

import hashlib
import json
import math
import os
import queue
import shutil
import subprocess
import threading
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Callable

import cv2
import numpy as np


CLEAN_PLAN_VERSION = 6


def _find_binary(name: str) -> str:
    from services.silence_trimmer import _find_binary as _fb
    found = _fb(name)
    return found or name


def _clean_checkpoint_dir(job_dir: Path) -> Path:
    return Path(job_dir) / ".clean_checkpoint"


def _clear_clean_checkpoint(job_dir: Path) -> None:
    shutil.rmtree(_clean_checkpoint_dir(job_dir), ignore_errors=True)


def _read_inpaint_checkpoint_summary(job_dir: Path) -> tuple[bool, float]:
    ckpt_dir = _clean_checkpoint_dir(job_dir)
    ckpt_path = ckpt_dir / "inpaint_ckpt.json"
    if ckpt_path.is_file():
        try:
            data = json.loads(ckpt_path.read_text(encoding="utf-8"))
            if isinstance(data, dict) and int(data.get("segments_count") or 0) > 0:
                return True, float(data.get("resume_seconds") or 0.0)
        except Exception:
            pass
    scan_ckpt = ckpt_dir / "scan_progress.json"
    if scan_ckpt.is_file():
        try:
            sdata = json.loads(scan_ckpt.read_text(encoding="utf-8"))
            if isinstance(sdata, dict) and float(sdata.get("last_ts") or 0.0) > 0.0:
                return True, float(sdata.get("last_ts") or 0.0)
        except Exception:
            pass
    scan_done = ckpt_dir / "scan_zones.json"
    if scan_done.is_file():
        return True, 0.0
    return False, 0.0


def _save_scan_progress_checkpoint(
    ckpt_dir: Path,
    *,
    signature: str,
    last_ts: float,
    first_pts: float | None,
    frame_number: int,
    detections: int,
    zones: list[dict],
    previous: list[dict],
) -> None:
    try:
        ckpt_dir.mkdir(parents=True, exist_ok=True)
        zone_id_to_idx = {id(z): idx for idx, z in enumerate(zones)}
        active_indices = [zone_id_to_idx[id(z)] for z in previous if id(z) in zone_id_to_idx]
        payload = {
            "signature": signature,
            "last_ts": round(float(last_ts), 3),
            "first_pts": round(float(first_pts), 4) if first_pts is not None else None,
            "frame_number": int(frame_number),
            "detections": int(detections),
            "active_indices": active_indices,
            "zones": zones,
        }
        ckpt_path = ckpt_dir / "scan_progress.json"
        tmp_path = ckpt_dir / "scan_progress.json.tmp"
        tmp_path.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
        os.replace(tmp_path, ckpt_path)
    except OSError:
        pass


def _load_scan_progress_checkpoint(ckpt_dir: Path | None, signature: str) -> dict | None:
    if ckpt_dir is None or not signature:
        return None
    ckpt_path = Path(ckpt_dir) / "scan_progress.json"
    if not ckpt_path.is_file():
        return None
    try:
        data = json.loads(ckpt_path.read_text(encoding="utf-8"))
        if (
            isinstance(data, dict)
            and data.get("signature") == signature
            and isinstance(data.get("zones"), list)
            and float(data.get("last_ts") or 0.0) > 0.5
        ):
            return data
    except Exception:
        pass
    return None


def _clean_scan_signature(scan_source: Path, erase_mode: str, clean_scope: str, eff_fps: float) -> str:
    st = scan_source.stat()
    payload = {
        "plan_version": CLEAN_PLAN_VERSION,
        "source_size": int(st.st_size),
        "source_mtime": int(st.st_mtime),
        "mode": erase_mode,
        "scope": clean_scope,
        "sample_fps": round(float(eff_fps), 2),
    }
    raw = json.dumps(payload, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


def get_clean_video_status(job_dir: Path) -> dict:
    """Return current AI video cleaner status for a job directory."""
    job_dir = Path(job_dir)
    manifest_path = job_dir / "video_clean_manifest.json"
    raw_path = job_dir / "source_raw.mp4"
    source_path = job_dir / "source.mp4"
    has_ckpt, ckpt_sec = _read_inpaint_checkpoint_summary(job_dir)
    if manifest_path.is_file():
        try:
            data = json.loads(manifest_path.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                data["has_raw_backup"] = raw_path.is_file()
                data["has_cleaned_source"] = source_path.is_file()
                data["has_checkpoint"] = has_ckpt
                data["checkpoint_resume_seconds"] = round(ckpt_sec, 2)
                return data
        except Exception:
            pass
    return {
        "cleaned": False,
        "has_raw_backup": raw_path.is_file(),
        "has_cleaned_source": source_path.is_file(),
        "has_checkpoint": has_ckpt,
        "checkpoint_resume_seconds": round(ckpt_sec, 2),
        "zones_count": 0,
        "detections_count": 0,
    }


def restore_raw_source_video(video_path: Path, job_dir: Path) -> dict:
    """Restore original uncleaned source_raw.mp4 back to source.mp4."""
    job_dir = Path(job_dir)
    video_path = Path(video_path)
    raw_path = job_dir / "source_raw.mp4"
    manifest_path = job_dir / "video_clean_manifest.json"
    if raw_path.is_file() and raw_path.stat().st_size > 1024:
        tmp_restore = video_path.with_name(".source.restoring.mp4")
        shutil.copy2(raw_path, tmp_restore)
        os.replace(tmp_restore, video_path)
    manifest_path.unlink(missing_ok=True)
    _clear_clean_checkpoint(job_dir)
    return {
        "ok": True,
        "cleaned": False,
        "restored": True,
        "video_path": str(video_path),
    }


def _is_compact_text_box(box: dict, width: int, height: int) -> bool:
    bw = box["x2"] - box["x1"]
    bh = box["y2"] - box["y1"]
    return (
        12 <= bw <= width * 0.94
        and 8 <= bh <= height * 0.12
        and (bw >= bh * 1.35 or (box.get("score", 0) >= 0.62 and bw >= bh * 0.70))
        and bw * bh <= width * height * 0.09
    )


def _union_box(left: dict, right: dict) -> dict:
    return {
        "x1": min(left["x1"], right["x1"]),
        "y1": min(left["y1"], right["y1"]),
        "x2": max(left["x2"], right["x2"]),
        "y2": max(left["y2"], right["y2"]),
    }


def _box_area(box: dict) -> int:
    return (box["x2"] - box["x1"]) * (box["y2"] - box["y1"])


def _detect_frame_text_boxes(frame: np.ndarray, width: int, height: int, *, min_score: float = 0.58) -> list[dict]:
    """Detect all text boxes on a full video frame using PaddleOCR mobile detector."""
    from services.subtitle_detector import get_detector, parse_result, resize_for_ocr

    resized, scale = resize_for_ocr(frame, 640)
    raw_boxes: list[dict] = []
    pad_x = max(7, int(round(width * 0.018)))
    pad_y = max(6, int(round(height * 0.014)))
    badge_floor = min(float(min_score), 0.44)

    for result in get_detector().predict(resized):
        polygons, scores = parse_result(result)
        for index, polygon in enumerate(polygons):
            score = float(scores[index]) if index < len(scores) else 1.0
            if score < badge_floor:
                continue
            points = np.asarray(polygon, dtype=np.float32).reshape(-1, 2) / max(scale, 1e-4)
            left, top = points.min(axis=0)
            right, bottom = points.max(axis=0)
            bw = float(right - left)
            bh = float(bottom - top)
            if bw < max(12.0, width * 0.015) or bh < max(8.0, height * 0.012):
                continue
            x1 = max(0, int(math.floor(left - pad_x)))
            y1 = max(0, int(math.floor(top - pad_y)))
            x2 = min(width, int(math.ceil(right + pad_x)))
            y2 = min(height, int(math.ceil(bottom + pad_y)))
            box = {"x1": x1, "y1": y1, "x2": x2, "y2": y2, "score": score}
            if score < min_score and not _is_corner_badge(box, width, height):
                continue
            if _is_compact_text_box(box, width, height):
                raw_boxes.append(box)

    # Merge same-row horizontally adjacent or overlapping boxes on the same frame
    raw_boxes.sort(key=lambda b: (b["y1"], b["x1"]))
    merged: list[dict] = []
    max_h_gap = max(6, int(round(width * 0.02)))
    for box in raw_boxes:
        placed = False
        for cur in merged:
            v_overlap = min(box["y2"], cur["y2"]) - max(box["y1"], cur["y1"])
            min_h = max(1, min(box["y2"] - box["y1"], cur["y2"] - cur["y1"]))
            h_gap = max(0, max(box["x1"], cur["x1"]) - min(box["x2"], cur["x2"]))
            combined = _union_box(cur, box)
            if v_overlap >= min_h * 0.65 and h_gap <= max_h_gap and _is_compact_text_box(combined, width, height):
                cur.update(combined)
                cur["score"] = max(cur["score"], box["score"])
                placed = True
                break
        if not placed:
            merged.append(dict(box))
    return merged


def _is_corner_badge(box: dict, width: int, height: int) -> bool:
    bw = box["x2"] - box["x1"]
    bh = box["y2"] - box["y1"]
    if bw > width * 0.42 or bh > height * 0.14:
        return False
    in_top = box["y2"] <= height * 0.22
    in_bot = box["y1"] >= height * 0.84
    in_left = box["x2"] <= width * 0.40
    in_right = box["x1"] >= width * 0.60
    return (in_top or in_bot) and (in_left or in_right)


def _same_text_position(box: dict, anchor: dict) -> float:
    """Compare to the first observation so a chain of nearby boxes cannot drift."""
    bw, bh = box["x2"] - box["x1"], box["y2"] - box["y1"]
    aw, ah = anchor["x2"] - anchor["x1"], anchor["y2"] - anchor["y1"]
    x_overlap = min(box["x2"], anchor["x2"]) - max(box["x1"], anchor["x1"])
    y_overlap = min(box["y2"], anchor["y2"]) - max(box["y1"], anchor["y1"])
    if x_overlap < 0.72 * max(bw, aw) or y_overlap < 0.62 * max(bh, ah):
        return 0.0
    intersection = x_overlap * y_overlap
    return intersection / (bw * bh + aw * ah - intersection)


def _covered_by_watermark(box: dict, watermark: dict) -> bool:
    # A watermark can be detected as separate words or rows in the full frame.
    return (
        box["x1"] >= watermark["x1"] - 2
        and box["y1"] >= watermark["y1"] - 2
        and box["x2"] <= watermark["x2"] + 2
        and box["y2"] <= watermark["y2"] + 2
    )


def _observed_intervals(times: list[float], duration: float, step_sec: float) -> list[list[float]]:
    """Keep only runs with evidence in successive samples and leave gaps intact."""
    runs: list[list[float]] = []
    for timestamp in times:
        if runs and timestamp - runs[-1][-1] <= step_sec * 1.05:
            runs[-1].append(timestamp)
        else:
            runs.append([timestamp])
    return [
        [round(max(0.0, run[0] - step_sec / 2), 3), round(min(duration, run[-1] + step_sec / 2), 3)]
        for run in runs
        if len(run) >= 2
    ]


def _consolidate_clean_zones(
    frame_observations: list[tuple[float, list[dict]]],
    static_watermarks: list[dict],
    width: int,
    height: int,
    duration: float,
    step_sec: float,
    max_zones: int = 40,
) -> list[dict]:
    """Consolidate per-frame text boxes into compact spatial zones with merged time intervals."""
    static_zones: list[dict] = []

    for wm in static_watermarks:
        wx = max(0, int(wm.get("x", 0)) - 4)
        wy = max(0, int(wm.get("y", 0)) - 4)
        ww = min(width - wx, int(wm.get("width", 0)) + 8)
        wh = min(height - wy, int(wm.get("height", 0)) + 8)
        box = {"x1": wx, "y1": wy, "x2": wx + ww, "y2": wy + wh}
        if _is_compact_text_box(box, width, height) and _is_corner_badge(box, width, height):
            static_zones.append(box)

    tracks: list[dict] = []
    for ts, boxes in frame_observations:
        for box in sorted(boxes, key=lambda item: item["score"], reverse=True):
            if not _is_compact_text_box(box, width, height):
                continue
            if any(_covered_by_watermark(box, corner) for corner in static_zones):
                continue
            matched = None
            best_overlap = 0.46
            for track in tracks:
                if track["times"][-1] == ts:
                    continue
                anchor = track["anchor"]
                overlap = _same_text_position(box, anchor)
                if overlap <= best_overlap:
                    continue
                bounds = _union_box(track["box"], box)
                if (
                    _is_compact_text_box(bounds, width, height)
                    and bounds["x2"] - bounds["x1"] <= 1.28 * (anchor["x2"] - anchor["x1"])
                    and bounds["y2"] - bounds["y1"] <= 1.30 * (anchor["y2"] - anchor["y1"])
                ):
                    matched = track
                    best_overlap = overlap

            if matched is not None:
                matched["box"] = _union_box(matched["box"], box)
                matched["times"].append(ts)
            else:
                tracks.append({"anchor": box, "box": box, "times": [ts]})

    timed_zones = []
    for track in tracks:
        intervals = _observed_intervals(track["times"], duration, step_sec)
        if intervals:
            supported_duration = sum(end - start for start, end in intervals)
            timed_zones.append((supported_duration, track))
    timed_zones.sort(key=lambda item: item[0], reverse=True)

    # Bound the combined area too: even individually small text hits should not
    # cover most of a shot when OCR finds lots of unrelated details.
    available_area = width * height * 0.22
    selected: list[tuple[dict, list[list[float]]]] = []
    for box in static_zones[:max_zones]:
        area = _box_area(box)
        if area <= available_area:
            selected.append((box, []))
            available_area -= area

    area_by_sample: dict[float, int] = {}
    for _, track in timed_zones:
        if len(selected) >= max_zones:
            break
        box = track["box"]
        area = _box_area(box)
        times = [t for t in track["times"] if area_by_sample.get(t, 0) + area <= available_area]
        intervals = _observed_intervals(times, duration, step_sec)
        if not intervals:
            continue
        for timestamp in times:
            if any(start <= timestamp < end for start, end in intervals):
                area_by_sample[timestamp] = area_by_sample.get(timestamp, 0) + area
        selected.append((box, intervals))

    final_zones: list[dict] = []
    for z, intervals in selected:
        x = max(0, int(z["x1"]) & ~1)
        y = max(0, int(z["y1"]) & ~1)
        w = max(4, min(width - x, (int(z["x2"] - x) + 1) & ~1))
        h = max(4, min(height - y, (int(z["y2"] - y) + 1) & ~1))
        final_zones.append({
            "x": x,
            "y": y,
            "width": w,
            "height": h,
            "static": not intervals,
            "intervals": intervals,
            "enable_expr": "+".join(f"between(t,{s:.3f},{e:.3f})" for s, e in intervals) or None,
        })

    return final_zones


def _scan_neural_zones(
    cap,
    width,
    height,
    duration,
    fps,
    scope,
    sample_fps,
    on_progress,
    *,
    ckpt_dir: Path | None = None,
    scan_sig: str = "",
):
    """Locate overlay changes quickly using C++ frame skipping, stroke gating, and incremental checkpoints."""
    zones = []
    previous = []
    signature = None
    last_scan = -1.0
    first_pts = None
    frame_number = 0
    detections = 0
    report = -1
    resume_ts = -1.0
    last_ckpt_ts = 0.0
    eff_fps = max(0.5, float(sample_fps or 1.5))
    # Decode at ~3.5 fps instead of all 30-60 fps; keep step=1 on low-fps streams / synthetic unit tests.
    step_frames = max(1, int(round(fps / 3.5))) if fps > 6.0 else 1
    lead_in = ((step_frames - 1) / max(1.0, float(fps))) if step_frames > 1 else 0.0
    min_ocr_gap = 0.0 if (duration <= 2.5 and fps <= 6.0) else max(0.32, 0.50 / eff_fps)
    max_idle_gap = max(1.10, 1.50 / eff_fps)
    jitter_tol = max(8, int(round(min(width, height) * 0.015)))

    saved_prog = _load_scan_progress_checkpoint(ckpt_dir, scan_sig)
    if saved_prog is not None:
        zones = list(saved_prog["zones"])
        detections = int(saved_prog.get("detections") or 0)
        resume_ts = float(saved_prog.get("last_ts") or 0.0)
        last_scan = resume_ts
        last_ckpt_ts = resume_ts
        saved_first_pts = saved_prog.get("first_pts")
        if saved_first_pts is not None:
            first_pts = float(saved_first_pts)
        frame_number = int(saved_prog.get("frame_number") or round(resume_ts * max(1.0, float(fps))))
        previous = [
            zones[idx]
            for idx in (saved_prog.get("active_indices") or [])
            if isinstance(idx, int) and 0 <= idx < len(zones)
        ]
        if resume_ts + 0.1 >= duration:
            if on_progress:
                on_progress(60, f"Khôi phục hoàn tất quét chữ · {duration:.0f}/{duration:.0f} giây")
            return zones, detections
        seek_ms = max(0.0, ((first_pts or 0.0) + resume_ts) * 1000.0)
        try:
            cap.set(cv2.CAP_PROP_POS_MSEC, seek_ms)
        except Exception:
            pass
        if on_progress:
            pct = min(60, 8 + int(52 * resume_ts / max(0.1, duration)))
            on_progress(pct, f"Khôi phục checkpoint quét chữ · {resume_ts:.0f}/{duration:.0f} giây…")
            report = pct

    scale = min(1.0, 320.0 / max(width, height))
    size = (max(1, round(width * scale)), max(1, round(height * scale)))
    neighborhood = np.ones((5, 5), np.uint8)

    frame_queue: queue.Queue = queue.Queue(maxsize=4)
    stop_event = threading.Event()
    worker_errors: list[BaseException] = []

    def _decode_worker() -> None:
        local_first_read = True
        local_first_pts = first_pts
        local_frame_number = frame_number
        try:
            while not stop_event.is_set():
                if not local_first_read and step_frames > 1:
                    grabbed_ok = True
                    for _ in range(step_frames - 1):
                        if stop_event.is_set() or not cap.grab():
                            grabbed_ok = False
                            break
                        local_frame_number += 1
                    if not grabbed_ok:
                        break
                local_first_read = False

                ok, frame = cap.read()
                if not ok or frame is None:
                    break
                pts = cap.get(cv2.CAP_PROP_POS_MSEC) / 1000.0
                if local_first_pts is None:
                    local_first_pts = pts
                ts = (
                    pts - local_first_pts
                    if pts > local_first_pts
                    else local_frame_number / max(1.0, float(fps))
                )
                local_frame_number += 1
                if resume_ts > 0.0 and ts <= resume_ts + 0.02:
                    continue

                small = cv2.resize(frame, size, interpolation=cv2.INTER_AREA)
                gray = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
                item = (frame, ts, local_first_pts, local_frame_number, gray)
                while not stop_event.is_set():
                    try:
                        frame_queue.put(item, timeout=0.1)
                        break
                    except queue.Full:
                        continue
        except BaseException as exc:
            worker_errors.append(exc)
        finally:
            while not stop_event.is_set():
                try:
                    frame_queue.put(None, timeout=0.1)
                    break
                except queue.Full:
                    try:
                        frame_queue.get_nowait()
                    except queue.Empty:
                        break

    worker = threading.Thread(target=_decode_worker, daemon=True, name="cleaner-decode")
    worker.start()
    try:
        while True:
            item = frame_queue.get()
            if item is None:
                break
            frame, ts, first_pts, frame_number, gray = item

            dark = cv2.erode(gray, neighborhood)
            strokes = ((gray >= 150) & (dark < 76) & (cv2.subtract(gray, dark) > 88)).astype(np.uint8) * 255

            if signature is not None and (ts - last_scan) < max_idle_gap:
                change = cv2.absdiff(signature, strokes)
                # Check if strokes inside active boxes changed (text disappeared or switched line)
                prev_changed = False
                for z in previous:
                    sx1 = max(0, int(z["x"] * scale))
                    sy1 = max(0, int(z["y"] * scale))
                    sx2 = min(size[0], max(sx1 + 1, int(math.ceil((z["x"] + z["width"]) * scale))))
                    sy2 = min(size[1], max(sy1 + 1, int(math.ceil((z["y"] + z["height"]) * scale))))
                    if float(change[sy1:sy2, sx1:sx2].mean()) > 6.0:
                        prev_changed = True
                        break
                # Measure newly appearing horizontal text-row strokes (or disappearing strokes while a zone is active)
                relevant = change if previous else cv2.subtract(strokes, signature)
                band_score = float(cv2.boxFilter(relevant, -1, (22, 8) if previous else (28, 6)).max())
                if (ts - last_scan) < min_ocr_gap:
                    if not prev_changed and band_score < (60.0 if previous else 92.0):
                        continue
                elif not prev_changed and band_score < (52.0 if previous else 76.0):
                    continue

            last_scan, signature = ts, strokes
            boxes = _detect_frame_text_boxes(frame, width, height)
            detections += len(boxes)
            current = []
            area = 0
            for box in sorted(boxes, key=lambda b: b["score"], reverse=True):
                if scope == "subtitles" and _is_corner_badge(box, width, height):
                    continue
                if area + _box_area(box) > width * height * 0.22:
                    continue
                area += _box_area(box)
                x, y = box["x1"], box["y1"]
                w, h = box["x2"] - x, box["y2"] - y
                # Match active zone with OCR jitter tolerance, or reopen a zone that blinked < 0.45s ago.
                reuse = next(
                    (
                        z for z in previous
                        if max(abs(z["x"] - x), abs(z["y"] - y), abs(z["width"] - w), abs(z["height"] - h)) <= jitter_tol
                    ),
                    None,
                )
                if reuse is not None:
                    nx1 = min(reuse["x"], x)
                    ny1 = min(reuse["y"], y)
                    nx2 = max(reuse["x"] + reuse["width"], x + w)
                    ny2 = max(reuse["y"] + reuse["height"], y + h)
                    reuse["x"], reuse["y"] = nx1, ny1
                    reuse["width"], reuse["height"] = nx2 - nx1, ny2 - ny1
                else:
                    reopen = next(
                        (
                            z for z in reversed(zones)
                            if z not in previous
                            and z["intervals"]
                            and 0.0 <= (ts - z["intervals"][-1][1]) <= 0.45
                            and max(abs(z["x"] - x), abs(z["y"] - y), abs(z["width"] - w), abs(z["height"] - h)) <= jitter_tol
                        ),
                        None,
                    )
                    if reopen is not None:
                        reopen["intervals"][-1][1] = duration
                        reuse = reopen
                    else:
                        start_ts = max(0.0, ts - lead_in) if ts > 0.0 else 0.0
                        reuse = dict(x=x, y=y, width=w, height=h, static=False, intervals=[[start_ts, duration]])
                        zones.append(reuse)
                if reuse not in current:
                    current.append(reuse)
            for z in previous:
                if z not in current:
                    z["intervals"][-1][1] = ts
            previous = current
            if ckpt_dir is not None and scan_sig and (ts - last_ckpt_ts) >= 15.0:
                last_ckpt_ts = ts
                _save_scan_progress_checkpoint(
                    ckpt_dir,
                    signature=scan_sig,
                    last_ts=ts,
                    first_pts=first_pts,
                    frame_number=frame_number,
                    detections=detections,
                    zones=zones,
                    previous=previous,
                )
            percent = min(60, 8 + int(52 * ts / max(0.1, duration)))
            if on_progress and percent != report:
                on_progress(percent, f"Đang quét nhanh vùng chữ · {ts:.0f}/{duration:.0f} giây")
                report = percent
        if worker_errors:
            raise worker_errors[0]
    finally:
        stop_event.set()
        while True:
            try:
                frame_queue.get_nowait()
            except queue.Empty:
                break
        worker.join(timeout=5.0)
    return zones, detections


def clean_video_all_text_ai(
    video_path: Path,
    job_dir: Path,
    *,
    mode: str = "inpaint",
    scope: str = "all",
    sample_fps: float = 1.5,
    inpaint_model: str = "lama",
    stroke_aware: bool = True,
    boost_level: int = 50,
    cloud_auth_token: str | None = None,
    on_progress: Callable[[int, str], None] | None = None,
) -> dict:
    """Scan all frames of a video for multiple subtitle bands, captions & watermarks and clean them with AI."""
    from services import final_renderer as fr
    from services.watermark_detector import detect_watermark_regions

    video_path = Path(video_path)
    job_dir = Path(job_dir)
    job_dir.mkdir(parents=True, exist_ok=True)
    if not video_path.is_file():
        raise FileNotFoundError(f"Không tìm thấy video nguồn để làm sạch: {video_path}")

    erase_mode = str(mode or "inpaint").strip().lower()
    if erase_mode not in {"inpaint", "delogo", "blur"}:
        erase_mode = "inpaint"
    selected_model = str(inpaint_model or "lama").strip().lower()
    if selected_model not in {"auto", "migan", "lama", "cloud_propainter"}:
        selected_model = "lama"
    clean_scope = str(scope or "all").strip().lower()

    raw_backup = job_dir / "source_raw.mp4"
    if not raw_backup.is_file() or raw_backup.stat().st_size < 1024:
        shutil.copy2(video_path, raw_backup)

    scan_source = raw_backup if raw_backup.is_file() else video_path
    if on_progress:
        on_progress(5, "Đang khởi tạo AI quét toàn bộ vùng phụ đề & watermark trên video…")

    cap = cv2.VideoCapture(str(scan_source))
    if not cap.isOpened():
        raise RuntimeError("Không mở được video nguồn để quét vùng chữ.")

    try:
        fps = float(cap.get(cv2.CAP_PROP_FPS) or 25.0)
        frame_count = float(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0.0)
        width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH) or 0)
        height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or 0)
        duration = (frame_count / fps) if fps > 0 and frame_count > 0 else 0.0
        if width <= 0 or height <= 0 or duration <= 0:
            raise RuntimeError("Không đọc được kích thước hoặc thời lượng video nguồn.")

        eff_fps = max(0.5, min(3.0, float(sample_fps or 1.5)))
        total_samples = min(220, max(8, int(math.ceil(duration * eff_fps))))
        step_sec = duration / max(1, total_samples)

        ckpt_dir = _clean_checkpoint_dir(job_dir)
        scan_sig = _clean_scan_signature(scan_source, erase_mode, clean_scope, eff_fps)
        scan_ckpt_path = ckpt_dir / "scan_zones.json"
        cached_scan = None
        if scan_ckpt_path.is_file():
            try:
                loaded_scan = json.loads(scan_ckpt_path.read_text(encoding="utf-8"))
                if (
                    isinstance(loaded_scan, dict)
                    and loaded_scan.get("signature") == scan_sig
                    and isinstance(loaded_scan.get("zones"), list)
                ):
                    cached_scan = loaded_scan
            except Exception:
                cached_scan = None

        frame_observations: list[tuple[float, list[dict]]] = []
        total_detections = 0
        neural_zones = None
        if cached_scan is not None:
            zones = cached_scan["zones"]
            total_detections = int(cached_scan.get("detections_count") or 0)
            if on_progress:
                on_progress(62, f"Đã khôi phục checkpoint quét chữ ({len(zones)} vùng) — đang tiếp tục tái tạo nền…")
        else:
            if erase_mode == "inpaint":
                neural_zones, total_detections = _scan_neural_zones(
                    cap, width, height, duration, fps, clean_scope, eff_fps, on_progress,
                    ckpt_dir=ckpt_dir, scan_sig=scan_sig,
                )
            classic_count = total_samples if neural_zones is None else 0
            supports_grab = callable(getattr(cap, "grab", None)) and callable(getattr(cap, "retrieve", None))
            use_grab = supports_grab and fps > 0.0
            max_grab_step = int(fps * 2.5) if use_grab else 0
            current_video_frame = -1
            prev_classic_frame = None
            for idx in range(classic_count):
                ts = min(duration - 0.05, max(0.0, (idx + 0.5) * step_sec))
                if use_grab:
                    target_frame = max(0, int(round(ts * fps)))
                    step_frames = target_frame - current_video_frame
                    if current_video_frame >= 0 and 0 <= step_frames <= max_grab_step:
                        if step_frames == 0 and prev_classic_frame is not None:
                            ok, frame = True, prev_classic_frame
                        else:
                            ok = True
                            for _ in range(max(0, step_frames - 1)):
                                if not cap.grab():
                                    ok = False
                                    break
                            if ok and cap.grab():
                                ok, frame = cap.retrieve()
                            else:
                                ok, frame = False, None
                    else:
                        cap.set(cv2.CAP_PROP_POS_MSEC, ts * 1000.0)
                        ok, frame = cap.read()
                    current_video_frame = target_frame if ok else -1
                else:
                    cap.set(cv2.CAP_PROP_POS_MSEC, ts * 1000.0)
                    ok, frame = cap.read()
                if not ok or frame is None:
                    continue
                prev_classic_frame = frame
                boxes = _detect_frame_text_boxes(frame, width, height)
                if clean_scope == "subtitles":
                    boxes = [b for b in boxes if not _is_corner_badge(b, width, height)]
                if boxes:
                    frame_observations.append((ts, boxes))
                    total_detections += len(boxes)
                if on_progress and (idx % max(1, total_samples // 10) == 0 or idx + 1 == total_samples):
                    pct = 8 + int(52 * (idx + 1) / total_samples)
                    on_progress(pct, f"Đang quét AI đa vùng chữ ({idx + 1}/{total_samples} mốc · phát hiện {total_detections} cụm chữ)…")
    finally:
        cap.release()

    if cached_scan is None:
        static_watermarks: list[dict] = []
        if clean_scope != "subtitles":
            try:
                wm_res = detect_watermark_regions(scan_source)
                static_watermarks = list(wm_res.get("boxes") or [])
            except Exception:
                static_watermarks = []

        if neural_zones is not None:
            # Ensure persistent semi-transparent corner watermarks are included cleanly as static zones.
            for wm in static_watermarks:
                wx = max(0, int(wm.get("x", 0)) - 4)
                wy = max(0, int(wm.get("y", 0)) - 4)
                ww = min(width - wx, int(wm.get("width", 0)) + 8)
                wh = min(height - wy, int(wm.get("height", 0)) + 8)
                wbox = {"x1": wx, "y1": wy, "x2": wx + ww, "y2": wy + wh}
                if not (_is_compact_text_box(wbox, width, height) and _is_corner_badge(wbox, width, height)):
                    continue
                # Remove timed neural sub-boxes fully inside this persistent corner watermark
                neural_zones = [
                    z for z in neural_zones
                    if not _covered_by_watermark(
                        {"x1": z["x"], "y1": z["y"], "x2": z["x"] + z["width"], "y2": z["y"] + z["height"]},
                        wbox,
                    )
                ]
                neural_zones.insert(0, {
                    "x": wx & ~1,
                    "y": wy & ~1,
                    "width": max(4, (ww + 1) & ~1),
                    "height": max(4, (wh + 1) & ~1),
                    "static": True,
                    "fast_static": erase_mode != "inpaint",
                    "intervals": [],
                    "enable_expr": None,
                })
            zones = neural_zones
            # Pad each timed span by +-0.18s and bridge short gaps (<=0.45s) in the same subtitle band
            # so fade-in/out frames and caption transitions never flash residual old text.
            for zone in zones:
                for span in zone.get("intervals") or []:
                    span[0] = round(max(0.0, float(span[0]) - 0.18), 3)
                    span[1] = round(min(float(duration), float(span[1]) + 0.18), 3)
            timed_entries: list[tuple[float, float, dict, list[float]]] = []
            for zone in zones:
                if zone.get("static"):
                    continue
                for span in zone.get("intervals") or []:
                    if len(span) >= 2 and span[1] > span[0]:
                        timed_entries.append((float(span[0]), float(span[1]), zone, span))
            timed_entries.sort(key=lambda item: item[0])
            for idx_e, (_s1, e1, z1, sp1) in enumerate(timed_entries):
                y1a, y1b = int(z1["y"]), int(z1["y"]) + int(z1["height"])
                h1 = max(1, y1b - y1a)
                for s2, _e2, z2, sp2 in timed_entries[idx_e + 1:]:
                    gap = s2 - e1
                    if gap > 0.45:
                        break
                    if gap <= 0.0:
                        continue
                    y2a, y2b = int(z2["y"]), int(z2["y"]) + int(z2["height"])
                    h2 = max(1, y2b - y2a)
                    v_ov = min(y1b, y2b) - max(y1a, y2a)
                    if v_ov >= 0.50 * min(h1, h2):
                        mid = round((e1 + s2) * 0.5, 3)
                        sp1[1] = round(min(float(duration), max(float(sp1[1]), mid + 0.04)), 3)
                        sp2[0] = round(max(0.0, min(float(sp2[0]), mid - 0.04)), 3)
                        break
        else:
            zones = _consolidate_clean_zones(
                frame_observations,
                static_watermarks,
                width,
                height,
                duration,
                step_sec,
            )

        try:
            ckpt_dir.mkdir(parents=True, exist_ok=True)
            tmp_scan = scan_ckpt_path.with_suffix(".json.tmp")
            tmp_scan.write_text(
                json.dumps(
                    {
                        "signature": scan_sig,
                        "detections_count": total_detections,
                        "zones": zones,
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            os.replace(tmp_scan, scan_ckpt_path)
            (ckpt_dir / "scan_progress.json").unlink(missing_ok=True)
        except OSError:
            pass

    manifest_path = job_dir / "video_clean_manifest.json"
    if not zones:
        if get_clean_video_status(job_dir).get("zones_count", 0):
            restore_raw_source_video(video_path, job_dir)
        manifest = {
            "ok": True,
            "cleaned": True,
            "plan_version": CLEAN_PLAN_VERSION,
            "mode": erase_mode,
            "scope": clean_scope,
            "zones_count": 0,
            "detections_count": total_detections,
            "zones": [],
            "message": "AI đã quét toàn bộ video nhưng không phát hiện vùng chữ/watermark cố định cần xóa.",
        }
        manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
        _clear_clean_checkpoint(job_dir)
        if on_progress:
            on_progress(100, manifest["message"])
        return manifest

    if on_progress:
        on_progress(65, f"Đã tìm thấy {len(zones)} vùng chữ cần xử lý…")
    cleaned_tmp = job_dir / ".source_cleaned.tmp.mp4"
    cleaned_tmp.unlink(missing_ok=True)
    try:
        selected_encoder = fr.select_best_h264_encoder()
    except Exception:
        try:
            selected_encoder = "h264_nvenc" if fr.ffmpeg_has_nvenc() else "libx264"
        except Exception:
            selected_encoder = "libx264"
    use_nvenc = selected_encoder == "h264_nvenc"

    try:
        if erase_mode == "inpaint":
            if selected_model == "cloud_propainter":
                from services.local_propainter import is_local_propainter_available, render_local_propainter_video

                local_pp_ok, _local_pp_detail = is_local_propainter_available()
                used_local_pp = False
                if local_pp_ok:
                    try:
                        if on_progress:
                            on_progress(66, "Đang chạy ProPainter Local (RTX GPU trên máy)…")
                        render_local_propainter_video(
                            scan_source,
                            cleaned_tmp,
                            zones,
                            width=width,
                            height=height,
                            duration=duration,
                            use_nvenc=use_nvenc,
                            stroke_aware=bool(stroke_aware),
                            checkpoint_dir=ckpt_dir,
                            on_progress=on_progress,
                        )
                        used_local_pp = True
                    except Exception as local_pp_err:
                        print(f"[PROPAINTER LOCAL] Fallback sang Cloud/LaMa: {local_pp_err}")
                        cleaned_tmp.unlink(missing_ok=True)

                if not used_local_pp:
                    from services.cloud_inpainter import CloudInpaintUnavailableError, render_cloud_propainter_video

                    try:
                        render_cloud_propainter_video(
                            scan_source,
                            cleaned_tmp,
                            zones,
                            width=width,
                            height=height,
                            duration=duration,
                            use_nvenc=use_nvenc,
                            stroke_aware=bool(stroke_aware),
                            cloud_auth_token=cloud_auth_token,
                            checkpoint_dir=ckpt_dir,
                            on_progress=on_progress,
                        )
                    except CloudInpaintUnavailableError:
                        from services.video_inpainter import render_ai_inpaint_video

                        if on_progress:
                            on_progress(
                                66,
                                "ProPainter chưa sẵn sàng trên máy/Cloud — tự động dùng LaMa AI HD (giữ nguyên checkpoint)…",
                            )
                        selected_model = "lama"
                        cleaned_tmp.unlink(missing_ok=True)
                        render_ai_inpaint_video(
                            scan_source,
                            cleaned_tmp,
                            zones,
                            width=width,
                            height=height,
                            duration=duration,
                            use_nvenc=use_nvenc,
                            model_name="lama",
                            stroke_aware=bool(stroke_aware),
                            bidirectional_donors=True,
                            boost_level=max(0, min(100, int(boost_level if boost_level is not None else 50))),
                            checkpoint_dir=ckpt_dir,
                            on_progress=on_progress,
                        )
            else:
                from services.video_inpainter import render_ai_inpaint_video

                render_ai_inpaint_video(
                    scan_source,
                    cleaned_tmp,
                    zones,
                    width=width,
                    height=height,
                    duration=duration,
                    use_nvenc=use_nvenc,
                    model_name=selected_model,
                    stroke_aware=bool(stroke_aware),
                    bidirectional_donors=True,
                    boost_level=max(0, min(100, int(boost_level if boost_level is not None else 50))),
                    checkpoint_dir=ckpt_dir,
                    on_progress=on_progress,
                )
        else:
            _render_classic_cleanup(
                scan_source,
                cleaned_tmp,
                zones,
                erase_mode,
                width,
                height,
                use_nvenc,
                boost_level=boost_level,
                encoder=selected_encoder,
            )
        if not cleaned_tmp.is_file() or cleaned_tmp.stat().st_size < 1024:
            raise RuntimeError("AI Video Cleaner không tạo được tệp video đã làm sạch.")
        os.replace(cleaned_tmp, video_path)
        _clear_clean_checkpoint(job_dir)
    finally:
        cleaned_tmp.unlink(missing_ok=True)
        if erase_mode == "inpaint" and selected_model != "cloud_propainter":
            try:
                from services import gpu_boost

                should_release = bool(gpu_boost.should_release_vram_after_inpaint())
            except Exception:
                should_release = os.getenv("REUP_RELEASE_INPAINT_VRAM", "").strip() == "1"
            if should_release:
                try:
                    from services.lama_inpainter import release_lama_model

                    release_lama_model()
                except Exception:
                    pass
                try:
                    from services.migan import release_inpainting_model

                    release_inpainting_model()
                except Exception:
                    pass
    # Remove stale probe cache so downstream readers inspect the cleaned file.
    job_dir.joinpath(".source.mp4.probe.json").unlink(missing_ok=True)

    if erase_mode == "inpaint" and selected_model != "cloud_propainter":
        from services.video_inpainter import resolve_local_inpaint_model

        resolved_model = resolve_local_inpaint_model(selected_model)
    else:
        resolved_model = selected_model

    method = resolved_model if erase_mode == "inpaint" else erase_mode
    model_labels = {
        "lama": "LaMa AI HD",
        "migan": "MI-GAN Ultra-Clean (GPU)",
        "cloud_propainter": "ProPainter Cloud API",
    }
    message = (
        f"Đã tái tạo nền cho {len(zones)} vùng chữ bằng {model_labels.get(resolved_model, 'MI-GAN Ultra-Clean (GPU)')}."
        if erase_mode == "inpaint"
        else f"Đã xử lý {len(zones)} vùng phụ đề/chữ bay & watermark."
    )
    manifest = {
        "ok": True,
        "cleaned": True,
        "plan_version": CLEAN_PLAN_VERSION,
        "mode": erase_mode,
        "method": method,
        "inpaint_model": selected_model,
        "resolved_inpaint_model": resolved_model,
        "stroke_aware": bool(stroke_aware),
        "boost_level": max(0, min(100, int(boost_level if boost_level is not None else 50))),
        "scope": clean_scope,
        "zones_count": len(zones),
        "detections_count": total_detections,
        "zones": zones,
        "source_raw": str(raw_backup),
        "video_path": str(video_path),
        "message": message,
    }
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    if on_progress:
        on_progress(100, manifest["message"])
    return manifest


def _render_classic_cleanup(
    scan_source: Path,
    cleaned_tmp: Path,
    zones: list[dict],
    erase_mode: str,
    width: int,
    height: int,
    use_nvenc: bool,
    *,
    boost_level: int | None = None,
    encoder: str | None = None,
) -> None:
    from services import final_renderer as fr

    try:
        from services import gpu_boost

        profile = gpu_boost.resolve_gpu_execution_profile(boost_level)
        decode_threads = str(profile.get("ffmpeg_decode_threads") or "0")
        filter_threads = str(profile.get("ffmpeg_filter_threads") or "2")
    except Exception:
        lvl = max(0, min(100, int(boost_level if boost_level is not None else 50)))
        decode_threads = "0"
        filter_threads = "0" if lvl >= 75 else ("4" if lvl >= 25 else "2")

    if encoder is None:
        if use_nvenc:
            try:
                encoder = fr.select_best_h264_encoder()
            except Exception:
                encoder = "h264_nvenc"
        else:
            encoder = "libx264"

    parts: list[str] = []
    current = "0:v"
    share_patches = erase_mode == "blur"
    if share_patches:
        # Create each patch from the same source frame instead of nesting splits
        # under every overlay. FFmpeg can request each input frame independently.
        current = "clean_base"
        labels = "".join(f"[clean_patch_{index}]" for index in range(1, len(zones) + 1))
        parts.append(f"[0:v]format=yuv420p,split={len(zones) + 1}[{current}]{labels}")
    for z_idx, zone in enumerate(zones, start=1):
        current = fr._append_erase_region_ops(
            parts,
            current,
            erase_mode=erase_mode,
            bx=int(zone["x"]),
            by=int(zone["y"]),
            bw=int(zone["width"]),
            bh=int(zone["height"]),
            video_width=width,
            video_height=height,
            blur_radius=fr.BLUR_RADIUS,
            blur_power=fr.BLUR_POWER,
            prefix=f"ai_clean_{z_idx}",
            out_label=f"ai_clean_out_{z_idx}",
            format_first_input=(z_idx == 1),
            enable_expr=zone.get("enable_expr"),
            patch_input=f"clean_patch_{z_idx}" if share_patches else None,
        )
    parts.append(f"[{current}]null[vout]")
    filter_complex = ";".join(parts)

    ffmpeg_bin = _find_binary("ffmpeg")

    def _encoder_args(enc_name: str) -> list[str]:
        if enc_name == "h264_nvenc":
            return ["-c:v", "h264_nvenc", "-preset", "p1", "-tune", "ll", "-rc", "constqp", "-qp", "21", "-bf", "0", "-pix_fmt", "yuv420p"]
        if enc_name == "h264_qsv":
            return ["-c:v", "h264_qsv", "-preset", "veryfast", "-global_quality", "22", "-pix_fmt", "yuv420p"]
        if enc_name == "h264_amf":
            return ["-c:v", "h264_amf", "-quality", "speed", "-rc", "cqp", "-qp_i", "21", "-qp_p", "22", "-pix_fmt", "yuv420p"]
        return ["-c:v", "libx264", "-preset", "superfast", "-crf", "20", "-pix_fmt", "yuv420p"]

    def _build_cmd(enc_name: str, filter_path: Path) -> list[str]:
        return [
            ffmpeg_bin, "-nostdin", "-y", "-hide_banner", "-loglevel", "warning",
            "-threads", decode_threads,
            "-i", str(scan_source),
            "-filter_complex_threads", filter_threads,
            "-/filter_complex", str(filter_path),
            "-map", "[vout]",
            "-map", "0:a?",
            *_encoder_args(enc_name),
            "-c:a", "copy",
            "-movflags", "+faststart",
            str(cleaned_tmp),
        ]

    with TemporaryDirectory(prefix=".video-clean-", dir=cleaned_tmp.parent) as scratch:
        filter_path = Path(scratch) / "filters.txt"
        filter_path.write_text(filter_complex, encoding="utf-8")

        def render(enc_name: str) -> None:
            subprocess.run(
                _build_cmd(enc_name, filter_path),
                check=True,
                capture_output=True,
                text=True,
                timeout=1800,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )

        try:
            render(encoder)
        except (subprocess.CalledProcessError, subprocess.TimeoutExpired):
            if encoder == "libx264":
                raise
            cleaned_tmp.unlink(missing_ok=True)
            render("libx264")
