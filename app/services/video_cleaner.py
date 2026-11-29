"""AI Multi-Region Video Cleaner for videos with multiple subtitle bands, floating captions, and watermarks."""
from __future__ import annotations

import json
import math
import os
import shutil
import subprocess
from pathlib import Path
from typing import Callable

import cv2
import numpy as np


def _find_binary(name: str) -> str:
    from services.silence_trimmer import _find_binary as _fb
    found = _fb(name)
    return found or name


def get_clean_video_status(job_dir: Path) -> dict:
    """Return current AI video cleaner status for a job directory."""
    job_dir = Path(job_dir)
    manifest_path = job_dir / "video_clean_manifest.json"
    raw_path = job_dir / "source_raw.mp4"
    source_path = job_dir / "source.mp4"
    if manifest_path.is_file():
        try:
            data = json.loads(manifest_path.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                data["has_raw_backup"] = raw_path.is_file()
                data["has_cleaned_source"] = source_path.is_file()
                return data
        except Exception:
            pass
    return {
        "cleaned": False,
        "has_raw_backup": raw_path.is_file(),
        "has_cleaned_source": source_path.is_file(),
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
    return {
        "ok": True,
        "cleaned": False,
        "restored": True,
        "video_path": str(video_path),
    }


def _detect_frame_text_boxes(frame: np.ndarray, width: int, height: int, *, min_score: float = 0.44) -> list[dict]:
    """Detect all text boxes on a full video frame using PaddleOCR mobile detector."""
    from services.subtitle_detector import get_detector, parse_result, resize_for_ocr

    resized, scale = resize_for_ocr(frame, 768)
    raw_boxes: list[dict] = []
    pad_x = max(8, int(round(width * 0.015)))
    pad_y = max(6, int(round(height * 0.014)))

    for result in get_detector().predict(resized):
        polygons, scores = parse_result(result)
        for index, polygon in enumerate(polygons):
            score = float(scores[index]) if index < len(scores) else 1.0
            if score < min_score:
                continue
            points = np.asarray(polygon, dtype=np.float32).reshape(-1, 2) / max(scale, 1e-4)
            left, top = points.min(axis=0)
            right, bottom = points.max(axis=0)
            bw = float(right - left)
            bh = float(bottom - top)
            if bw < max(12.0, width * 0.015) or bh < max(8.0, height * 0.012):
                continue
            if bh > height * 0.28 or (bw * bh) > (width * height * 0.32):
                continue
            x1 = max(0, int(math.floor(left - pad_x)))
            y1 = max(0, int(math.floor(top - pad_y)))
            x2 = min(width, int(math.ceil(right + pad_x)))
            y2 = min(height, int(math.ceil(bottom + pad_y)))
            if x2 - x1 >= 12 and y2 - y1 >= 8:
                raw_boxes.append({"x1": x1, "y1": y1, "x2": x2, "y2": y2, "score": score})

    # Merge same-row horizontally adjacent or overlapping boxes on the same frame
    raw_boxes.sort(key=lambda b: (b["y1"], b["x1"]))
    merged: list[dict] = []
    max_h_gap = max(24, int(round(width * 0.08)))
    for box in raw_boxes:
        placed = False
        for cur in merged:
            v_overlap = min(box["y2"], cur["y2"]) - max(box["y1"], cur["y1"])
            min_h = max(1, min(box["y2"] - box["y1"], cur["y2"] - cur["y1"]))
            h_gap = max(0, max(box["x1"], cur["x1"]) - min(box["x2"], cur["x2"]))
            if v_overlap >= min_h * 0.35 and h_gap <= max_h_gap:
                cur["x1"] = min(cur["x1"], box["x1"])
                cur["y1"] = min(cur["y1"], box["y1"])
                cur["x2"] = max(cur["x2"], box["x2"])
                cur["y2"] = max(cur["y2"], box["y2"])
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


def _consolidate_clean_zones(
    frame_observations: list[tuple[float, list[dict]]],
    static_watermarks: list[dict],
    width: int,
    height: int,
    duration: float,
    step_sec: float,
    max_zones: int = 10,
) -> list[dict]:
    """Consolidate per-frame text boxes into compact spatial zones with merged time intervals."""
    zones: list[dict] = []

    for wm in static_watermarks:
        wx = max(0, int(wm.get("x", 0)) - 4)
        wy = max(0, int(wm.get("y", 0)) - 4)
        ww = min(width - wx, int(wm.get("width", 0)) + 8)
        wh = min(height - wy, int(wm.get("height", 0)) + 8)
        if ww >= 12 and wh >= 8:
            zones.append({
                "x1": wx,
                "y1": wy,
                "x2": wx + ww,
                "y2": wy + wh,
                "times": [],
                "static": True,
            })

    time_pad = max(0.30, step_sec * 0.65)
    for ts, boxes in frame_observations:
        for box in boxes:
            bx1, by1, bx2, by2 = box["x1"], box["y1"], box["x2"], box["y2"]
            # Check if covered by an existing static zone
            covered_static = False
            for z in zones:
                if z["static"]:
                    if bx1 >= z["x1"] - 8 and by1 >= z["y1"] - 8 and bx2 <= z["x2"] + 8 and by2 <= z["y2"] + 8:
                        covered_static = True
                        break
            if covered_static:
                continue

            best_zone = None
            best_score = -1.0
            bh = max(1, by2 - by1)
            by_center = (by1 + by2) / 2.0
            for z in zones:
                if z["static"]:
                    continue
                zh = max(1, z["y2"] - z["y1"])
                zy_center = (z["y1"] + z["y2"]) / 2.0
                v_overlap = min(by2, z["y2"]) - max(by1, z["y1"])
                h_overlap = min(bx2, z["x2"]) - max(bx1, z["x1"])
                # Same vertical band & overlapping or nearby horizontally
                if (v_overlap >= min(bh, zh) * 0.30 or abs(by_center - zy_center) <= max(24, height * 0.045)) and h_overlap >= -width * 0.15:
                    new_y1 = min(z["y1"], by1)
                    new_y2 = max(z["y2"], by2)
                    if (new_y2 - new_y1) <= height * 0.24:
                        score = v_overlap + max(0, h_overlap) * 0.25
                        if score > best_score:
                            best_score = score
                            best_zone = z

            if best_zone is not None:
                best_zone["x1"] = min(best_zone["x1"], bx1)
                best_zone["y1"] = min(best_zone["y1"], by1)
                best_zone["x2"] = max(best_zone["x2"], bx2)
                best_zone["y2"] = max(best_zone["y2"], by2)
                best_zone["times"].append(ts)
            else:
                zones.append({
                    "x1": bx1,
                    "y1": by1,
                    "x2": bx2,
                    "y2": by2,
                    "times": [ts],
                    "static": False,
                })

    # If dynamic zones exceed max_zones, merge closest vertical neighbors
    dynamic_zones = [z for z in zones if not z["static"]]
    static_zones = [z for z in zones if z["static"]]
    while len(static_zones) + len(dynamic_zones) > max_zones and len(dynamic_zones) >= 2:
        dynamic_zones.sort(key=lambda z: (z["y1"] + z["y2"]) / 2.0)
        best_idx = min(
            range(len(dynamic_zones) - 1),
            key=lambda i: max(dynamic_zones[i + 1]["y2"], dynamic_zones[i]["y2"]) - min(dynamic_zones[i + 1]["y1"], dynamic_zones[i]["y1"]),
        )
        a = dynamic_zones[best_idx]
        b = dynamic_zones[best_idx + 1]
        a["x1"] = min(a["x1"], b["x1"])
        a["y1"] = min(a["y1"], b["y1"])
        a["x2"] = max(a["x2"], b["x2"])
        a["y2"] = max(a["y2"], b["y2"])
        a["times"].extend(b["times"])
        del dynamic_zones[best_idx + 1]

    final_zones: list[dict] = []
    merge_gap = max(1.35, step_sec * 1.85)
    for z in static_zones + dynamic_zones:
        x = max(0, int(z["x1"]) & ~1)
        y = max(0, int(z["y1"]) & ~1)
        w = max(4, min(width - x, (int(z["x2"] - x) + 1) & ~1))
        h = max(4, min(height - y, (int(z["y2"] - y) + 1) & ~1))
        if z["static"]:
            final_zones.append({
                "x": x,
                "y": y,
                "width": w,
                "height": h,
                "static": True,
                "intervals": [],
                "enable_expr": None,
            })
            continue

        times = sorted(set(float(t) for t in z["times"]))
        if not times:
            continue
        intervals: list[list[float]] = []
        for t in times:
            s = max(0.0, round(t - time_pad, 2))
            e = min(max(duration, t + time_pad), round(t + time_pad, 2))
            if intervals and s - intervals[-1][1] <= merge_gap:
                intervals[-1][1] = max(intervals[-1][1], e)
            else:
                intervals.append([s, e])

        covered_dur = sum(e - s for s, e in intervals)
        if duration > 0 and covered_dur >= duration * 0.52:
            final_zones.append({
                "x": x,
                "y": y,
                "width": w,
                "height": h,
                "static": True,
                "intervals": [],
                "enable_expr": None,
            })
            continue

        while len(intervals) > 24:
            idx = min(
                range(len(intervals) - 1),
                key=lambda i: intervals[i + 1][0] - intervals[i][1],
            )
            intervals[idx][1] = intervals[idx + 1][1]
            del intervals[idx + 1]

        enable_expr = "+".join(f"between(t,{s:.2f},{e:.2f})" for s, e in intervals)
        final_zones.append({
            "x": x,
            "y": y,
            "width": w,
            "height": h,
            "static": False,
            "intervals": [[round(s, 2), round(e, 2)] for s, e in intervals],
            "enable_expr": enable_expr,
        })

    return final_zones


def clean_video_all_text_ai(
    video_path: Path,
    job_dir: Path,
    *,
    mode: str = "inpaint",
    scope: str = "all",
    sample_fps: float = 1.5,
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

        frame_observations: list[tuple[float, list[dict]]] = []
        total_detections = 0
        for idx in range(total_samples):
            ts = min(duration - 0.05, max(0.0, (idx + 0.5) * step_sec))
            cap.set(cv2.CAP_PROP_POS_MSEC, ts * 1000.0)
            ok, frame = cap.read()
            if not ok or frame is None:
                continue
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

    static_watermarks: list[dict] = []
    if clean_scope != "subtitles":
        try:
            wm_res = detect_watermark_regions(scan_source)
            static_watermarks = list(wm_res.get("boxes") or [])
        except Exception:
            static_watermarks = []

    zones = _consolidate_clean_zones(
        frame_observations,
        static_watermarks,
        width,
        height,
        duration,
        step_sec,
    )

    manifest_path = job_dir / "video_clean_manifest.json"
    if not zones:
        manifest = {
            "ok": True,
            "cleaned": True,
            "mode": erase_mode,
            "scope": clean_scope,
            "zones_count": 0,
            "detections_count": total_detections,
            "zones": [],
            "message": "AI đã quét toàn bộ video nhưng không phát hiện vùng chữ/watermark cố định cần xóa.",
        }
        manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
        if on_progress:
            on_progress(100, manifest["message"])
        return manifest

    if on_progress:
        on_progress(65, f"Đang làm sạch {len(zones)} vùng sub & watermark trên toàn video bằng AI ({erase_mode.upper()})…")

    parts: list[str] = []
    current = "0:v"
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
        )
    parts.append(f"[{current}]null[vout]")
    filter_complex = ";".join(parts)

    ffmpeg_bin = _find_binary("ffmpeg")
    cleaned_tmp = job_dir / ".source_cleaned.tmp.mp4"
    cleaned_tmp.unlink(missing_ok=True)

    use_nvenc = False
    try:
        use_nvenc = bool(fr.ffmpeg_has_nvenc())
    except Exception:
        use_nvenc = False

    def _build_cmd(nvenc: bool) -> list[str]:
        v_args = (
            ["-c:v", "h264_nvenc", "-preset", "p1", "-tune", "ll", "-rc", "constqp", "-qp", "21", "-bf", "0", "-pix_fmt", "yuv420p"]
            if nvenc
            else ["-c:v", "libx264", "-preset", "superfast", "-crf", "20", "-pix_fmt", "yuv420p"]
        )
        return [
            ffmpeg_bin, "-nostdin", "-y", "-hide_banner", "-loglevel", "warning",
            "-i", str(scan_source),
            "-filter_threads", "0",
            "-filter_complex", filter_complex,
            "-map", "[vout]",
            "-map", "0:a?",
            *v_args,
            "-c:a", "copy",
            "-movflags", "+faststart",
            str(cleaned_tmp),
        ]

    try:
        subprocess.run(
            _build_cmd(use_nvenc),
            check=True,
            capture_output=True,
            text=True,
            timeout=1800,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
    except Exception:
        if not use_nvenc:
            raise
        cleaned_tmp.unlink(missing_ok=True)
        subprocess.run(
            _build_cmd(False),
            check=True,
            capture_output=True,
            text=True,
            timeout=1800,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )

    if not cleaned_tmp.is_file() or cleaned_tmp.stat().st_size < 1024:
        raise RuntimeError("AI Video Cleaner không tạo được tệp video đã làm sạch.")

    os.replace(cleaned_tmp, video_path)
    # Remove stale probe cache so downstream readers inspect the cleaned file
    job_dir.joinpath(".source.mp4.probe.json").unlink(missing_ok=True)

    manifest = {
        "ok": True,
        "cleaned": True,
        "mode": erase_mode,
        "scope": clean_scope,
        "zones_count": len(zones),
        "detections_count": total_detections,
        "zones": zones,
        "source_raw": str(raw_backup),
        "video_path": str(video_path),
        "message": f"Đã làm sạch {len(zones)} vùng phụ đề/chữ bay & watermark ({total_detections} cụm chữ) bằng AI.",
    }
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    if on_progress:
        on_progress(100, manifest["message"])
    return manifest
