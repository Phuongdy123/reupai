"""Text-aware video subtitle/logo inpainter (runs alongside classic boxblur)."""
from __future__ import annotations

import hashlib
import json
import os
import shutil
from bisect import bisect_right
import queue
import struct
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Any, Callable

import cv2
import numpy as np


def _find_ffmpeg() -> str | None:
    bundle = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parents[2]))
    binary = bundle / "bin" / "ffmpeg.exe"
    if binary.is_file():
        return str(binary)
    return shutil.which("ffmpeg")


def _clamp_delogo_box(box: dict[str, Any], width: int, height: int) -> tuple[int, int, int, int] | None:
    try:
        x = int(round(float(box.get("x", 0))))
        y = int(round(float(box.get("y", 0))))
        w = int(round(float(box.get("width", 0))))
        h = int(round(float(box.get("height", 0))))
    except (TypeError, ValueError):
        return None
    if w <= 2 or h <= 2 or width <= 4 or height <= 4:
        return None
    # FFmpeg delogo requires at least 1px margin from frame borders
    x = max(1, min(x, width - 3))
    y = max(1, min(y, height - 3))
    w = max(2, min(w, width - x - 1))
    h = max(2, min(h, height - y - 1))
    if w <= 2 or h <= 2:
        return None
    return x, y, w, h


def build_delogo_filter_chain(
    boxes: list[dict[str, Any]],
    video_width: int,
    video_height: int,
) -> str:
    """Build chained FFmpeg delogo filters for non-blur border-interpolated removal."""
    ops: list[str] = []
    for box in boxes:
        clamped = _clamp_delogo_box(box, video_width, video_height)
        if not clamped:
            continue
        x, y, w, h = clamped
        ops.append(f"delogo=x={x}:y={y}:w={w}:h={h}")
    return ",".join(ops)


def inpaint_video_regions(
    source_video: Path,
    output_video: Path,
    boxes: list[dict[str, Any]],
    *,
    video_width: int,
    video_height: int,
    text_aware: bool = True,
    preview_seconds: float | None = None,
) -> Path:
    """Remove subtitles/logos cleanly without boxblur.

    Uses FFmpeg delogo 4-edge interpolation + subtle unsharp detail recovery
    so even long HD videos finish in a few seconds with zero text residue.
    """
    valid_boxes = [b for b in (boxes or []) if _clamp_delogo_box(b, video_width, video_height)]
    if not valid_boxes:
        return source_video

    ffmpeg = _find_ffmpeg()
    chain = build_delogo_filter_chain(valid_boxes, video_width, video_height)
    if not ffmpeg or not chain:
        return source_video

    use_nvenc = False
    try:
        from services.final_renderer import ffmpeg_has_nvenc
        use_nvenc = bool(ffmpeg_has_nvenc())
    except Exception:
        use_nvenc = False
    video_codec_args = (
        ["-c:v", "h264_nvenc", "-preset", "p1", "-tune", "ll", "-rc", "constqp", "-qp", "21", "-bf", "0", "-pix_fmt", "yuv420p", "-movflags", "+faststart"]
        if use_nvenc
        else ["-c:v", "libx264", "-preset", "superfast", "-crf", "18", "-threads", "0", "-pix_fmt", "yuv420p", "-movflags", "+faststart"]
    )

    cmd = [ffmpeg, "-nostdin", "-y"]
    if preview_seconds and float(preview_seconds) > 0:
        cmd.extend(["-t", str(float(preview_seconds))])
    cmd.extend([
        "-i", str(source_video),
        "-vf", f"{chain},unsharp=3:3:0.35:3:3:0.0",
        *video_codec_args,
        "-c:a", "copy",
        str(output_video),
    ])
    subprocess.run(
        cmd,
        check=True,
        capture_output=True,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    return output_video


_CONFLICT_KERNEL = np.ones((13, 13), np.uint8)
_STROKE_MORPH_KERNEL = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (9, 9))
_STROKE_OPEN_KERNEL = np.ones((2, 2), np.uint8)
_STROKE_CLOSE_KERNEL = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7))
_DIS_TLS = threading.local()


def _get_dis_flow():
    dis = getattr(_DIS_TLS, "dis", None)
    if dis is None:
        dis = cv2.DISOpticalFlow_create(cv2.DISOPTICAL_FLOW_PRESET_ULTRAFAST)
        _DIS_TLS.dis = dis
    return dis


def refine_stroke_aware_mask(
    frame_rgb: np.ndarray,
    rect_mask: np.ndarray,
    zones: list[dict],
    active: tuple[int, ...],
) -> np.ndarray:
    """Narrow dynamic subtitle boxes tightly around strokes + outlines while leaving clean gaps untouched."""
    height, width = rect_mask.shape[:2]
    refined = np.zeros((height, width), dtype=np.uint8)
    for idx in active:
        z = zones[idx]
        x1 = max(0, int(z.get("x", 0)))
        y1 = max(0, int(z.get("y", 0)))
        x2 = min(width, x1 + max(0, int(z.get("width", 0))))
        y2 = min(height, y1 + max(0, int(z.get("height", 0))))
        bw = x2 - x1
        bh = y2 - y1
        if bw <= 0 or bh <= 0:
            continue
        if z.get("static") or bw < 32 or bh < 16:
            refined[y1:y2, x1:x2] = 255
            continue

        patch = frame_rgb[y1:y2, x1:x2]
        gray = cv2.cvtColor(patch, cv2.COLOR_RGB2GRAY) if patch.ndim == 3 else patch
        tophat = cv2.morphologyEx(gray, cv2.MORPH_TOPHAT, _STROKE_MORPH_KERNEL)
        blackhat = cv2.morphologyEx(gray, cv2.MORPH_BLACKHAT, _STROKE_MORPH_KERNEL)
        edges = cv2.Canny(gray, 38, 110)
        core = ((tophat > 18) | (blackhat > 18) | (edges > 0)).astype(np.uint8) * 255
        core = cv2.morphologyEx(core, cv2.MORPH_OPEN, _STROKE_OPEN_KERNEL)
        radius = max(5, min(9, int(round(bh * 0.20))))
        dilate_k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * radius + 1, 2 * radius + 1))
        dilated = cv2.dilate(core, dilate_k)
        dilated = cv2.morphologyEx(dilated, cv2.MORPH_CLOSE, _STROKE_CLOSE_KERNEL)
        coverage = float(np.count_nonzero(dilated)) / float(dilated.size)
        if coverage < 0.08 or coverage > 0.62:
            refined[y1:y2, x1:x2] = 255
        else:
            refined[y1:y2, x1:x2] = np.maximum(refined[y1:y2, x1:x2], dilated)
    return cv2.bitwise_and(refined, rect_mask)


def _align_donor_dis(
    frame_roi: np.ndarray,
    donor_roi: np.ndarray,
    mask_roi: np.ndarray,
    covered_roi: np.ndarray,
) -> tuple[np.ndarray, np.ndarray]:
    """Align a donor ROI to the current ROI using ultrafast DIS optical flow on gentle camera motion."""
    h, w = frame_roi.shape[:2]
    if h < 24 or w < 24:
        return donor_roi, covered_roi
    known = (mask_roi == 0) & (covered_roi == 0)
    if not np.any(known):
        return donor_roi, covered_roi

    diff_raw = cv2.absdiff(frame_roi, donor_roi).max(axis=2)
    mean_diff = float(diff_raw[known].mean())
    if mean_diff <= 4.0 or mean_diff >= 42.0:
        return donor_roi, covered_roi

    cur_gray = cv2.cvtColor(frame_roi, cv2.COLOR_RGB2GRAY) if frame_roi.ndim == 3 else frame_roi
    donor_gray = cv2.cvtColor(donor_roi, cv2.COLOR_RGB2GRAY) if donor_roi.ndim == 3 else donor_roi
    flow = _get_dis_flow().calc(cur_gray, donor_gray, None)
    grid_x, grid_y = np.meshgrid(np.arange(w, dtype=np.float32), np.arange(h, dtype=np.float32))
    map_x = grid_x + flow[:, :, 0]
    map_y = grid_y + flow[:, :, 1]

    warped_donor = cv2.remap(
        donor_roi, map_x, map_y, interpolation=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE,
    )
    warped_covered = cv2.remap(
        covered_roi, map_x, map_y, interpolation=cv2.INTER_NEAREST, borderMode=cv2.BORDER_CONSTANT, borderValue=255,
    )
    raw_agree = int(np.count_nonzero(known & (diff_raw <= 9)))
    warped_known = (mask_roi == 0) & (warped_covered == 0)
    diff_warped = cv2.absdiff(frame_roi, warped_donor).max(axis=2)
    warped_agree = int(np.count_nonzero(warped_known & (diff_warped <= 9)))
    if warped_agree > raw_agree * 1.05:
        return warped_donor, warped_covered
    return donor_roi, covered_roi


def _recover_visible_background_with_unfilled(
    frame, mask, prediction, donors, *, use_optical_flow: bool = False,
):
    """Copy a previously visible surface where nearby known pixels agree, returning (prediction, missing)."""
    missing = mask != 0
    if not missing.any():
        return prediction, missing
    max_radius = float(cv2.distanceTransform(missing.astype(np.uint8), cv2.DIST_L2, 3).max())
    thickness = int(np.ceil(max_radius * 2.0))
    k = max(19, min(161, int(thickness * 1.8) | 1))
    conflict_k = max(13, min(161, (thickness + 7) | 1))
    for donor, covered in reversed(donors):
        if not missing.any():
            break
        if use_optical_flow:
            donor, covered = _align_donor_dis(frame, donor, mask, covered)
        known = (mask == 0) & (covered == 0)
        difference = cv2.absdiff(frame, donor).max(axis=2)
        agreement = known & (difference <= 9)
        mismatch = known & (difference > 20)
        # A cut, moving subject or shifted edge rejects the nearby donor pixels in O(1) per pixel.
        support = cv2.boxFilter(agreement.astype(np.float32), -1, (k, k))
        conflict = cv2.boxFilter(
            mismatch.astype(np.float32), -1, (conflict_k, conflict_k),
            normalize=False, borderType=cv2.BORDER_REPLICATE,
        ) > 0.5
        take = missing & (covered == 0) & (support > 0.24) & (~conflict)
        prediction[take] = donor[take]
        missing[take] = False
    return prediction, missing


def _recover_visible_background(frame, mask, prediction, donors):
    """Copy a previously visible surface only where nearby known pixels still agree."""
    prediction, _ = _recover_visible_background_with_unfilled(frame, mask, prediction, donors)
    return prediction


def resolve_local_inpaint_model(model_name: str | None) -> str:
    """Resolve 'auto' GPU-first inpainting model: LaMa on CUDA, MI-GAN on DirectML/CPU."""
    from services.lama_inpainter import has_cuda_provider

    normalized = str(model_name or "auto").strip().lower()
    if normalized == "auto":
        return "lama" if has_cuda_provider() else "migan"
    if normalized == "lama":
        return "lama"
    return "migan"


def _sharpen_neural_roi(roi_prediction: np.ndarray, roi_mask: np.ndarray) -> np.ndarray:
    """Subtle detail restoration applied strictly on neural-generated pixels."""
    if roi_prediction.size == 0:
        return roi_prediction
    blurred = cv2.GaussianBlur(roi_prediction, (0, 0), 1.0)
    sharpened = cv2.addWeighted(roi_prediction, 1.32, blurred, -0.32, 0)
    out = roi_prediction.copy()
    mask_bool = roi_mask > 0
    out[mask_bool] = sharpened[mask_bool]
    return out


def collect_bidirectional_donors(
    source_video: Path,
    engine: "_VideoInpaintFrames",
    width: int,
    height: int,
    duration: float,
    *,
    max_donors: int = 24,
) -> list[tuple[float, np.ndarray, np.ndarray]]:
    """Sample clean or minimally-occluded frames across the timeline for past + future donor recovery."""
    if duration <= 0 or width <= 0 or height <= 0:
        return []
    frame_bytes = max(1, int(width) * int(height) * 3)
    mem_cap = max(4, (64 * 1024 * 1024) // frame_bytes)
    limit = min(int(max_donors), mem_cap)
    max_ts = max(0.0, float(duration) - 0.05)

    bounds = [0.0, *engine.times, float(duration)]
    candidates: list[tuple[int, float]] = []
    for idx, group in enumerate(engine.groups):
        a = bounds[idx]
        b = bounds[idx + 1]
        if b <= a:
            continue
        mid = min(max_ts, max(0.0, (a + b) * 0.5))
        candidates.append((len(group), mid))
        if len(group) == 0 and (b - a) >= 0.45:
            candidates.append((0, min(max_ts, max(0.0, a + 0.12))))
            candidates.append((0, min(max_ts, max(0.0, b - 0.12))))

    step = max(0.75, duration / 20.0)
    t = 0.25
    while t <= max_ts:
        grp = engine.groups[bisect_right(engine.times, t)]
        candidates.append((len(grp), t))
        t += step

    # Prefer zero-zone intervals first, then deduplicate within 0.6s while preserving coverage
    candidates.sort(key=lambda item: (item[0], item[1]))
    chosen_ts: list[float] = []
    for active_count, ts in candidates:
        if len(chosen_ts) >= limit:
            break
        if any(abs(ts - existing) < 0.60 for existing in chosen_ts):
            continue
        chosen_ts.append(ts)
    chosen_ts.sort()
    if not chosen_ts:
        return []

    cap = cv2.VideoCapture(str(source_video))
    if not cap.isOpened():
        return []
    donors: list[tuple[float, np.ndarray, np.ndarray]] = []
    try:
        for ts in chosen_ts:
            cap.set(cv2.CAP_PROP_POS_MSEC, ts * 1000.0)
            ok, bgr = cap.read()
            if not ok or bgr is None:
                continue
            if bgr.shape[1] != width or bgr.shape[0] != height:
                bgr = cv2.resize(bgr, (width, height), interpolation=cv2.INTER_AREA)
            rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
            covered = np.zeros((height, width), dtype=np.uint8)
            for z_idx in engine.groups[bisect_right(engine.times, ts)]:
                z = engine.zones[z_idx]
                x1 = max(0, int(z["x"]))
                y1 = max(0, int(z["y"]))
                x2 = min(width, x1 + int(z["width"]))
                y2 = min(height, y1 + int(z["height"]))
                if x2 > x1 and y2 > y1:
                    covered[y1:y2, x1:x2] = 255
            donors.append((ts, rgb, covered))
    finally:
        cap.release()
    engine.preload_donors(donors)
    return donors


class _VideoInpaintFrames:
    """Reuse a neural or donor reconstruction across frames within a shot and align gentle pan."""

    def __init__(
        self,
        session,
        zones: list[dict],
        width: int,
        height: int,
        *,
        model_name: str = "migan",
        stroke_aware: bool = False,
        use_optical_flow: bool = False,
        boost_level: int = 50,
    ):
        self.session = session
        self.zones = zones
        self.width = width
        self.height = height
        self.model_name = str(model_name or "migan").strip().lower()
        self.stroke_aware = bool(stroke_aware)
        self.use_optical_flow = bool(use_optical_flow)
        self.boost_level = max(0, min(100, int(boost_level if boost_level is not None else 50)))
        is_real_ort = type(session).__module__.startswith("onnxruntime")
        providers = session.get_providers() if (is_real_ort and hasattr(session, "get_providers")) else []
        self.is_slow_cpu_model = bool(
            self.model_name == "lama" and is_real_ort and ("CUDAExecutionProvider" not in providers)
        )
        scale = min(1.0, 192 / max(width, height))
        self.analysis_size = (max(8, round(width * scale)), max(8, round(height * scale)))
        self.active: tuple[int, ...] = ()
        self.reference = None
        self.donors: list[tuple[np.ndarray, np.ndarray]] = []
        self.preloaded_donors: list[tuple[float, np.ndarray, np.ndarray]] = []
        self._cluster_cache: dict[tuple[int, int, int, int], tuple[np.ndarray, np.ndarray, np.ndarray]] = {}
        self.mask_is_full_rect = False
        self.last_donor = -2.0
        # Only visit the few visible regions per frame, even on a feature-length scan.
        events: dict[float, list[tuple[int, bool]]] = {}
        visible = {i for i, z in enumerate(zones) if z["static"]}
        self.times: list[float] = []
        self.groups: list[tuple[int, ...]] = [tuple(sorted(visible))]
        for i, zone in enumerate(zones):
            for start, end in zone["intervals"]:
                if end > start:
                    events.setdefault(start, []).append((i, True))
                    events.setdefault(end, []).append((i, False))
        for ts, changes in sorted(events.items()):
            for i, present in sorted(changes, key=lambda change: change[1]):
                if present:
                    visible.add(i)
                else:
                    visible.discard(i)
            self.times.append(ts)
            self.groups.append(tuple(sorted(visible)))

    def preload_donors(self, donors: list[tuple[float, np.ndarray, np.ndarray]]) -> None:
        self.preloaded_donors = sorted(donors, key=lambda item: item[0])

    def _select_donors_for(self, timestamp: float) -> list[tuple[np.ndarray, np.ndarray]]:
        rolling = list(self.donors)
        if not self.preloaded_donors:
            return rolling
        nearby = [
            (abs(ts - timestamp), d, c)
            for ts, d, c in self.preloaded_donors
            if abs(ts - timestamp) <= 6.0
        ]
        if not nearby:
            return rolling
        nearby.sort(key=lambda item: item[0])
        top = [(d, c) for _, d, c in nearby[:6]]
        # _recover_visible_background iterates reversed(), so nearest bidirectional donors go at the end.
        return rolling + list(reversed(top))

    def _apply_effective_mask(self, effective_mask: np.ndarray) -> bool:
        self.mask = effective_mask
        self.rows, self.cols = np.nonzero(self.mask)
        if self.rows.size == 0:
            return False
        self.roi_mask = self.mask[self.ry1:self.ry2, self.rx1:self.rx2]
        self.roi_rows = self.rows - self.ry1
        self.roi_cols = self.cols - self.rx1
        self.total_missing = int(self.rows.size)
        distance = cv2.distanceTransform(self.roi_mask, cv2.DIST_L2, 3)
        self.alpha = np.minimum(distance[self.roi_rows, self.roi_cols] / 2.2, 1.0)[:, None]
        rect_mask = getattr(self, "rect_mask", None)
        self.mask_is_full_rect = bool(rect_mask is not None and np.array_equal(self.mask, rect_mask))
        return True

    def _reconstruct_neural(self, frame: np.ndarray, mask: np.ndarray) -> np.ndarray:
        """Run neural inpainting while reusing cached predictions for unchanged distant clusters."""
        from services.migan import _split_mask_clusters, reconstruct_rgb

        def _run_model(target_mask: np.ndarray) -> np.ndarray:
            if self.model_name == "lama":
                from services.lama_inpainter import reconstruct_rgb_lama

                return reconstruct_rgb_lama(self.session, frame, target_mask)
            return reconstruct_rgb(self.session, frame, target_mask)

        clusters = _split_mask_clusters(mask)
        if len(clusters) < 2:
            return _run_model(mask)

        result = frame.copy()
        remaining = np.zeros_like(mask)
        missed: list[tuple[int, int, int, int]] = []
        pad = 12
        for box in clusters:
            x1, y1, x2, y2 = box
            cx1, cy1 = max(0, x1 - pad), max(0, y1 - pad)
            cx2, cy2 = min(self.width, x2 + pad), min(self.height, y2 + pad)
            ctx_frame = frame[cy1:cy2, cx1:cx2]
            ctx_mask = mask[cy1:cy2, cx1:cx2]
            cached = self._cluster_cache.get(box)
            hit = False
            if cached is not None:
                c_frame, c_mask, c_pred = cached
                if c_frame.shape == ctx_frame.shape and not np.any((ctx_mask > 0) & (c_mask == 0)):
                    known = (ctx_mask == 0) & (c_mask == 0)
                    if np.any(known):
                        diff = np.max(cv2.absdiff(ctx_frame, c_frame), axis=2)[known]
                        if float(diff.mean()) < 7.0 and float(np.percentile(diff, 95)) < 22.0:
                            sub_missing = ctx_mask > 0
                            result[cy1:cy2, cx1:cx2][sub_missing] = c_pred[sub_missing]
                            hit = True
            if not hit:
                remaining[y1:y2, x1:x2] = mask[y1:y2, x1:x2]
                missed.append(box)

        if missed and np.any(remaining):
            fresh_pred = _run_model(remaining)
            rem_missing = remaining > 0
            result[rem_missing] = fresh_pred[rem_missing]
            if len(self._cluster_cache) > 16:
                self._cluster_cache.clear()
            for box in missed:
                x1, y1, x2, y2 = box
                cx1, cy1 = max(0, x1 - pad), max(0, y1 - pad)
                cx2, cy2 = min(self.width, x2 + pad), min(self.height, y2 + pad)
                self._cluster_cache[box] = (
                    frame[cy1:cy2, cx1:cx2].copy(),
                    mask[cy1:cy2, cx1:cx2].copy(),
                    fresh_pred[cy1:cy2, cx1:cx2].copy(),
                )
        return result

    def is_active_at(self, timestamp: float) -> bool:
        return bool(self.groups[bisect_right(self.times, timestamp)])

    def needs_donor_at(self, timestamp: float) -> bool:
        return (timestamp - self.last_donor) >= 0.75

    def record_clean_donor(self, frame: np.ndarray, timestamp: float) -> None:
        self.active = ()
        self.donors = self.donors[-2:] + [(frame.copy(), np.zeros(frame.shape[:2], np.uint8))]
        self.last_donor = timestamp

    def process(self, frame: np.ndarray, timestamp: float) -> np.ndarray:
        from services.migan import reconstruct_rgb

        active = self.groups[bisect_right(self.times, timestamp)]
        if not active:
            self.active = ()
            if timestamp - self.last_donor >= 0.75:
                self.donors = self.donors[-2:] + [(frame.copy(), np.zeros(frame.shape[:2], np.uint8))]
                self.last_donor = timestamp
            return frame

        if active != self.active:
            previous_reference = self.reference
            previous_mask = getattr(self, "mask", None)
            previous_bounds = getattr(self, "roi_bounds", None)
            self.active = active
            self.rect_mask = np.zeros((self.height, self.width), np.uint8)
            for index in active:
                z = self.zones[index]
                self.rect_mask[z["y"]:z["y"] + z["height"], z["x"]:z["x"] + z["width"]] = 255
            rect_rows, rect_cols = np.nonzero(self.rect_mask)
            if rect_rows.size == 0:
                self.rows = rect_rows
                self.cols = rect_cols
                return frame
            # Compact ROI with adaptive context padding around masked regions
            max_thick = max(min(self.zones[idx]["width"], self.zones[idx]["height"]) for idx in active)
            pad = max(24, min(96, int(max_thick * 0.65)))
            self.ry1 = max(0, int(rect_rows.min()) - pad)
            self.ry2 = min(self.height, int(rect_rows.max()) + 1 + pad)
            self.rx1 = max(0, int(rect_cols.min()) - pad)
            self.rx2 = min(self.width, int(rect_cols.max()) + 1 + pad)
            self.roi_bounds = (self.ry1, self.ry2, self.rx1, self.rx2)
            self.small_mask = cv2.resize(self.rect_mask, self.analysis_size, interpolation=cv2.INTER_AREA) > 0
            nearby = cv2.dilate(self.small_mask.astype(np.uint8), _CONFLICT_KERNEL)
            self.context = nearby.astype(bool) & ~self.small_mask

            effective_mask = (
                refine_stroke_aware_mask(frame, self.rect_mask, self.zones, self.active)
                if self.stroke_aware
                else self.rect_mask
            )
            if not self._apply_effective_mask(effective_mask):
                return frame

            # A changed subtitle box often shrinks within the previous box. Reuse the
            # same-shot prediction only when every newly erased pixel was already
            # reconstructed and the new ROI is fully inside its cached ROI.
            self.reference = None
            if previous_reference is not None and previous_mask is not None and previous_bounds is not None:
                covered = not np.any((self.mask > 0) & (previous_mask == 0))
                py1, py2, px1, px2 = previous_bounds
                contained = py1 <= self.ry1 and py2 >= self.ry2 and px1 <= self.rx1 and px2 >= self.rx2
                if covered and contained:
                    old_small, old_gray, old_prediction, old_time, *_ = previous_reference
                    ys = slice(self.ry1 - py1, self.ry2 - py1)
                    xs = slice(self.rx1 - px1, self.rx2 - px1)
                    self.reference = (
                        old_small,
                        old_gray[ys, xs],
                        old_prediction[ys, xs],
                        old_time,
                        self.mask.copy(),
                        self.roi_bounds,
                    )

        if self.rows.size == 0:
            return frame

        small = cv2.resize(frame, self.analysis_size, interpolation=cv2.INTER_AREA)
        motion = 0.0
        local_peak = 0.0
        inside_motion = 999.0
        if self.reference is not None:
            reference_small, ref_roi_gray, roi_prediction, reference_time, *_ = self.reference
            difference = np.max(cv2.absdiff(small, reference_small), axis=2)
            surrounding = difference[self.context]
            motion = float(surrounding.mean()) if surrounding.size else float(difference.mean())
            inside = difference[self.small_mask]
            inside_motion = float(inside.mean()) if inside.size else motion
            non_mask = difference[~self.small_mask]
            cut = float((non_mask > 30).mean()) > 0.35 if non_mask.size else False
            local_peak = float(np.percentile(surrounding, 95)) if surrounding.size else motion
            dt = timestamp - reference_time
            sf = float(self.boost_level) / 100.0
            if self.is_slow_cpu_model:
                # Keyframe/cut cadence for slower CPU-only LaMa (~2.6s/call); scale smoothly with boost_level.
                needs_refresh = (
                    cut
                    or local_peak > (52.0 + 18.0 * sf)
                    or motion > (22.0 + 14.0 * sf)
                    or (dt >= (0.85 + 1.15 * sf) and motion > (11.0 + 7.0 * sf))
                )
            elif self.model_name == "lama":
                # Balanced GPU cadence for CUDA LaMa (~306ms/call): instant on cuts/caption switches, scaled by 0..100% boost.
                needs_refresh = (
                    cut
                    or local_peak > (44.0 + 20.0 * sf)
                    or motion > (14.0 + 14.0 * sf)
                    or (dt >= (0.30 + 0.70 * sf) and (local_peak > (30.0 + 14.0 * sf) or motion > (8.0 + 6.5 * sf)))
                    or (dt >= (0.60 + 1.20 * sf) and motion > (5.0 + 4.5 * sf))
                )
            else:
                # Fast GPU cadence for DirectML/CUDA MI-GAN; scale smoothly with boost_level.
                needs_refresh = (
                    cut
                    or local_peak > (38.0 + 14.0 * sf)
                    or motion > (10.0 + 8.0 * sf)
                    or (dt >= (0.14 + 0.36 * sf) and (local_peak > (26.0 + 12.0 * sf) or motion > (7.0 + 5.0 * sf)))
                    or (dt >= (0.30 + 0.60 * sf) and motion > (4.0 + 3.5 * sf))
                )
            if needs_refresh:
                self.reference = None

        cached_fresh_mask = None
        static_frame_fast_reuse = (
            self.reference is not None
            and motion < 2.2
            and inside_motion < 2.5
        )
        if self.stroke_aware and self.reference is not None and not self.mask_is_full_rect and not static_frame_fast_reuse:
            # A new or fading caption can change inside the same zone with zero background motion.
            # Strokes appearing outside the cached mask mean the cached coverage is stale.
            fresh_mask = refine_stroke_aware_mask(frame, self.rect_mask, self.zones, self.active)
            covered_mask = cv2.dilate(self.mask, np.ones((3, 3), np.uint8))
            if int(np.count_nonzero((fresh_mask > 0) & (covered_mask == 0))) > 3:
                self.reference = None
                cached_fresh_mask = fresh_mask

        roi_frame = frame[self.ry1:self.ry2, self.rx1:self.rx2]
        cur_roi_gray = None if static_frame_fast_reuse else cv2.cvtColor(roi_frame, cv2.COLOR_RGB2GRAY)

        if self.reference is None:
            if self.stroke_aware:
                effective_mask = (
                    cached_fresh_mask
                    if cached_fresh_mask is not None
                    else refine_stroke_aware_mask(frame, self.rect_mask, self.zones, self.active)
                )
                if not self._apply_effective_mask(effective_mask):
                    return frame
            selected_donors = self._select_donors_for(timestamp)
            roi_donors = [
                (d[self.ry1:self.ry2, self.rx1:self.rx2], c[self.ry1:self.ry2, self.rx1:self.rx2])
                for d, c in selected_donors
            ]
            roi_prediction = None
            if roi_donors:
                candidate = roi_frame.copy()
                candidate, unfilled = _recover_visible_background_with_unfilled(
                    roi_frame,
                    self.roi_mask,
                    candidate,
                    roi_donors,
                    use_optical_flow=self.use_optical_flow,
                )
                unfilled_count = int(np.count_nonzero(unfilled))
                if unfilled_count <= self.total_missing * 0.06:
                    if unfilled_count > 0:
                        candidate = cv2.inpaint(candidate, unfilled.astype(np.uint8) * 255, 3, cv2.INPAINT_TELEA)
                    roi_prediction = candidate

            if roi_prediction is None:
                full_pred = self._reconstruct_neural(frame, self.mask)
                roi_prediction = full_pred[self.ry1:self.ry2, self.rx1:self.rx2].copy()
                if self.stroke_aware and type(self.session).__module__.startswith("onnxruntime"):
                    roi_prediction = _sharpen_neural_roi(roi_prediction, self.roi_mask)
                if roi_donors:
                    roi_prediction, _ = _recover_visible_background_with_unfilled(
                        roi_frame,
                        self.roi_mask,
                        roi_prediction,
                        roi_donors,
                        use_optical_flow=self.use_optical_flow,
                    )

            ref_roi_gray = cur_roi_gray
            self.reference = (small, ref_roi_gray, roi_prediction, timestamp, self.mask.copy(), self.roi_bounds)
            motion = 0.0
            local_peak = 0.0

        if timestamp - self.last_donor >= 0.75:
            self.donors = self.donors[-2:] + [(frame.copy(), self.rect_mask)]
            self.last_donor = timestamp

        _, ref_roi_gray, roi_prediction, _, *_ = self.reference
        if not static_frame_fast_reuse and cur_roi_gray is not None and motion > 3.4 and ref_roi_gray.shape[0] >= 16 and ref_roi_gray.shape[1] >= 16:
            # Fast sub-millisecond translational alignment on visible ROI context instead of full-HD Farneback
            vis = self.roi_mask == 0
            if np.any(vis):
                a_f = ref_roi_gray.astype(np.float32)
                b_f = cur_roi_gray.astype(np.float32)
                mean_a = float(a_f[vis].mean())
                mean_b = float(b_f[vis].mean())
                a_w = np.where(vis, a_f - mean_a, 0.0)
                b_w = np.where(vis, b_f - mean_b, 0.0)
                (dx, dy), response = cv2.phaseCorrelate(a_w, b_w)
                if response > 0.08 and (abs(dx) >= 0.35 or abs(dy) >= 0.35) and abs(dx) <= 18.0 and abs(dy) <= 14.0:
                    mat = np.array([[1.0, 0.0, float(dx)], [0.0, 1.0, float(dy)]], dtype=np.float32)
                    warped = cv2.warpAffine(
                        roi_prediction,
                        mat,
                        (roi_prediction.shape[1], roi_prediction.shape[0]),
                        flags=cv2.INTER_LINEAR,
                        borderMode=cv2.BORDER_REFLECT_101,
                    )
                    fill = warped[self.roi_rows, self.roi_cols]
                else:
                    fill = roi_prediction[self.roi_rows, self.roi_cols]
            else:
                fill = roi_prediction[self.roi_rows, self.roi_cols]
        else:
            fill = roi_prediction[self.roi_rows, self.roi_cols]

        result = frame.copy()
        original = roi_frame[self.roi_rows, self.roi_cols]
        result[self.rows, self.cols] = np.rint(
            original + self.alpha * (fill.astype(np.float32) - original),
        ).astype(np.uint8)
        return result


def _prepare_delogo_kernels(boxes: list[dict], width: int, height: int) -> list[tuple]:
    """Precompute exact FFmpeg-style 4-border inverse-distance delogo weights."""
    kernels = []
    for box in boxes:
        clamped = _clamp_delogo_box(box, width, height)
        if not clamped:
            continue
        x, y, w, h = clamped
        dy_t = np.arange(1, h + 1, dtype=np.float32)[:, None]
        dy_b = np.arange(h, 0, -1, dtype=np.float32)[:, None]
        dx_l = np.arange(1, w + 1, dtype=np.float32)[None, :]
        dx_r = np.arange(w, 0, -1, dtype=np.float32)[None, :]
        wt, wb, wl, wr = 1.0 / dy_t, 1.0 / dy_b, 1.0 / dx_l, 1.0 / dx_r
        inv_sum = 1.0 / (wt + wb + wl + wr)
        wt, wb, wl, wr = wt * inv_sum, wb * inv_sum, wl * inv_sum, wr * inv_sum
        # Also prepare half-res UV weights for zero-swscale yuv420p patching
        ux, uy = max(1, x // 2), max(1, y // 2)
        uw = max(2, min((width // 2) - ux - 1, (w + 1) // 2))
        uh = max(2, min((height // 2) - uy - 1, (h + 1) // 2))
        udy_t = np.arange(1, uh + 1, dtype=np.float32)[:, None]
        udy_b = np.arange(uh, 0, -1, dtype=np.float32)[:, None]
        udx_l = np.arange(1, uw + 1, dtype=np.float32)[None, :]
        udx_r = np.arange(uw, 0, -1, dtype=np.float32)[None, :]
        uwt, uwb, uwl, uwr = 1.0 / udy_t, 1.0 / udy_b, 1.0 / udx_l, 1.0 / udx_r
        uinv = 1.0 / (uwt + uwb + uwl + uwr)
        uwt, uwb, uwl, uwr = uwt * uinv, uwb * uinv, uwl * uinv, uwr * uinv
        kernels.append((x, y, w, h, wt, wb, wl, wr, ux, uy, uw, uh, uwt, uwb, uwl, uwr))
    return kernels


def _apply_delogo_rgb(img: np.ndarray, kernels: list[tuple]) -> None:
    for x, y, w, h, wt, wb, wl, wr, *_ in kernels:
        top = img[y - 1:y, x:x + w].astype(np.float32)
        bot = img[y + h:y + h + 1, x:x + w].astype(np.float32)
        left = img[y:y + h, x - 1:x].astype(np.float32)
        right = img[y:y + h, x + w:x + w + 1].astype(np.float32)
        img[y:y + h, x:x + w] = np.rint(
            wt[:, :, None] * top + wb[:, :, None] * bot + wl[:, :, None] * left + wr[:, :, None] * right
        ).astype(np.uint8)


def _apply_delogo_2d(plane: np.ndarray, x: int, y: int, w: int, h: int, wt, wb, wl, wr) -> None:
    top = plane[y - 1:y, x:x + w].astype(np.float32)
    bot = plane[y + h:y + h + 1, x:x + w].astype(np.float32)
    left = plane[y:y + h, x - 1:x].astype(np.float32)
    right = plane[y:y + h, x + w:x + w + 1].astype(np.float32)
    plane[y:y + h, x:x + w] = np.rint(wt * top + wb * bot + wl * left + wr * right).astype(np.uint8)


def _apply_delogo_yuv420p(yuv: np.ndarray, height: int, width: int, kernels: list[tuple]) -> None:
    y_plane = yuv[:height, :width]
    uv_rows = yuv[height:, :width].reshape(2, height // 2, width // 2)
    u_plane, v_plane = uv_rows[0], uv_rows[1]
    for x, y, w, h, wt, wb, wl, wr, ux, uy, uw, uh, uwt, uwb, uwl, uwr in kernels:
        _apply_delogo_2d(y_plane, x, y, w, h, wt, wb, wl, wr)
        _apply_delogo_2d(u_plane, ux, uy, uw, uh, uwt, uwb, uwl, uwr)
        _apply_delogo_2d(v_plane, ux, uy, uw, uh, uwt, uwb, uwl, uwr)


class _DecodedFramePacket:
    """Small adapter so the ordered render loop can consume prefetched decoded frames."""

    class _Stream:
        type = "video"

    stream = _Stream()

    def __init__(self, frame):
        self.frame = frame

    def decode(self):
        return (self.frame,)


def _iter_prefetched_packets(source, video, audio_streams, *, max_buffer: int = 8):
    """Decode ahead on a bounded worker queue while the caller inpaints/encodes."""
    items: queue.Queue = queue.Queue(maxsize=max(2, int(max_buffer)))
    stop = threading.Event()
    end = object()

    def put(item) -> bool:
        while not stop.is_set():
            try:
                items.put(item, timeout=0.1)
                return True
            except queue.Full:
                continue
        return False

    def decode_ahead() -> None:
        try:
            for packet in source.demux(video, *audio_streams):
                if packet.stream.type == "audio":
                    if packet.dts is not None and not put(packet):
                        return
                    continue
                for frame in packet.decode():
                    if not put(_DecodedFramePacket(frame)):
                        return
        except BaseException as error:
            put(("__decode_error__", error))
        finally:
            put(end)

    worker = threading.Thread(target=decode_ahead, name="reupai-video-decode", daemon=True)
    worker.start()
    try:
        while True:
            item = items.get()
            if item is end:
                break
            if isinstance(item, tuple) and len(item) == 2 and item[0] == "__decode_error__":
                raise item[1]
            yield item
    finally:
        stop.set()
        worker.join(timeout=2.0)


def _inpaint_checkpoint_signature(
    source_video: Path,
    zones: list[dict],
    model_name: str,
    stroke_aware: bool,
    codec: str,
) -> str:
    st = source_video.stat()
    payload = {
        "source_size": int(st.st_size),
        "source_mtime": int(st.st_mtime),
        "model": str(model_name),
        "stroke_aware": bool(stroke_aware),
        "codec": str(codec),
        "zones": zones,
    }
    raw = json.dumps(payload, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


def _load_inpaint_checkpoint(ckpt_dir: Path, signature: str) -> tuple[list[dict], int, float]:
    ckpt_path = ckpt_dir / "inpaint_ckpt.json"
    if not ckpt_path.is_file():
        return [], 0, 0.0
    try:
        data = json.loads(ckpt_path.read_text(encoding="utf-8"))
    except Exception:
        data = None
    if not isinstance(data, dict) or data.get("signature") != signature:
        for stale in ckpt_dir.glob("seg_*.mp4"):
            stale.unlink(missing_ok=True)
        for stale in ckpt_dir.glob("seg_*.tmp.mp4"):
            stale.unlink(missing_ok=True)
        ckpt_path.unlink(missing_ok=True)
        return [], 0, 0.0

    for stale_tmp in ckpt_dir.glob("seg_*.tmp.mp4"):
        stale_tmp.unlink(missing_ok=True)

    valid: list[dict] = []
    expected_frame = 0
    resume_ts = 0.0
    for idx, seg in enumerate(data.get("segments") or []):
        if not isinstance(seg, dict):
            break
        seg_name = str(seg.get("file") or "")
        seg_path = ckpt_dir / seg_name
        start_frame = int(seg.get("start_frame", -1))
        end_frame = int(seg.get("end_frame", -1))
        if (
            int(seg.get("index", -1)) != idx
            or start_frame != expected_frame
            or end_frame <= start_frame
            or not seg_name
            or not seg_path.is_file()
            or seg_path.stat().st_size < 1024
        ):
            break
        try:
            with seg_path.open("rb") as fh:
                head = fh.read(32)
            if b"ftyp" not in head:
                break
        except OSError:
            break
        valid.append(seg)
        expected_frame = end_frame
        resume_ts = float(seg.get("end_ts") or resume_ts)
    return valid, expected_frame, resume_ts


def _save_inpaint_checkpoint(
    ckpt_dir: Path,
    signature: str,
    codec: str,
    segments: list[dict],
    duration: float,
) -> None:
    ckpt_dir.mkdir(parents=True, exist_ok=True)
    ckpt_path = ckpt_dir / "inpaint_ckpt.json"
    tmp_path = ckpt_dir / "inpaint_ckpt.json.tmp"
    payload = {
        "signature": signature,
        "codec": codec,
        "duration": round(float(duration), 3),
        "segments_count": len(segments),
        "resume_seconds": round(float(segments[-1]["end_ts"]), 3) if segments else 0.0,
        "segments": segments,
        "updated_at": time.time(),
    }
    with tmp_path.open("w", encoding="utf-8") as fh:
        json.dump(payload, fh, ensure_ascii=False, indent=2)
        fh.flush()
        try:
            os.fsync(fh.fileno())
        except OSError:
            pass
    os.replace(tmp_path, ckpt_path)


def _concat_inpaint_segments(segment_paths: list[Path], source_video: Path, output_video: Path) -> None:
    ffmpeg = _find_ffmpeg()
    if not ffmpeg:
        raise RuntimeError("Không tìm thấy FFmpeg để ghép các đoạn checkpoint tái tạo nền.")
    concat_file = segment_paths[0].parent / "concat_inpaint.txt"
    lines = []
    for seg in segment_paths:
        escaped = str(seg.resolve()).replace("\\", "/").replace("'", "'\\''")
        lines.append(f"file '{escaped}'")
    concat_file.write_text("\n".join(lines) + "\n", encoding="utf-8")
    cmd = [
        ffmpeg, "-nostdin", "-y", "-hide_banner", "-loglevel", "warning",
        "-f", "concat", "-safe", "0", "-i", str(concat_file),
        "-i", str(source_video),
        "-map", "0:v", "-map", "1:a?",
        "-c:v", "copy", "-c:a", "copy",
        "-movflags", "+faststart",
        str(output_video),
    ]
    subprocess.run(
        cmd,
        check=True,
        capture_output=True,
        text=True,
        timeout=1800,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )


def _process_inpaint_decoded_frame(decoded, timestamp: float, rotation: int, engine, static_kernels, av_mod):
    """Apply neural/donor reconstruction + static delogo to a single decoded PyAV frame."""
    is_active = engine.is_active_at(timestamp)
    if not is_active and not engine.needs_donor_at(timestamp):
        if static_kernels and rotation == 0 and decoded.format.name == "yuv420p":
            yuv = decoded.to_ndarray(format="yuv420p")
            _apply_delogo_yuv420p(yuv, decoded.height, decoded.width, static_kernels)
            frame = av_mod.VideoFrame.from_ndarray(yuv, format="yuv420p")
            frame.pts, frame.time_base = decoded.pts, decoded.time_base
            frame.duration = decoded.duration
            return frame
        if static_kernels:
            pixels = decoded.to_ndarray(format="rgb24")
            visual = np.rot90(pixels, rotation).copy() if rotation else pixels
            _apply_delogo_rgb(visual, static_kernels)
            native = np.rot90(visual, -rotation) if rotation else visual
            frame = av_mod.VideoFrame.from_ndarray(np.ascontiguousarray(native), format="rgb24")
            frame.pts, frame.time_base = decoded.pts, decoded.time_base
            frame.duration = decoded.duration
            return frame
        return decoded

    pixels = decoded.to_ndarray(format="rgb24")
    visual_frame = np.rot90(pixels, rotation).copy() if rotation else pixels
    if not is_active:
        if static_kernels:
            visual_frame = visual_frame.copy()
            _apply_delogo_rgb(visual_frame, static_kernels)
        engine.record_clean_donor(visual_frame, timestamp)
        if static_kernels:
            native = np.rot90(visual_frame, -rotation) if rotation else visual_frame
            frame = av_mod.VideoFrame.from_ndarray(np.ascontiguousarray(native), format="rgb24")
            frame.pts, frame.time_base = decoded.pts, decoded.time_base
            frame.duration = decoded.duration
            return frame
        return decoded

    repaired = engine.process(visual_frame, timestamp)
    if static_kernels:
        if repaired is visual_frame:
            repaired = visual_frame.copy()
        _apply_delogo_rgb(repaired, static_kernels)
    if repaired is not visual_frame:
        native = np.rot90(repaired, -rotation) if rotation else repaired
        frame = av_mod.VideoFrame.from_ndarray(np.ascontiguousarray(native), format="rgb24")
        frame.pts, frame.time_base = decoded.pts, decoded.time_base
        frame.duration = decoded.duration
        return frame
    return decoded


def render_ai_inpaint_video(
    source_video: Path,
    output_video: Path,
    zones: list[dict],
    *,
    width: int,
    height: int,
    duration: float,
    use_nvenc: bool,
    model_name: str = "auto",
    stroke_aware: bool = True,
    bidirectional_donors: bool = True,
    boost_level: int = 50,
    checkpoint_dir: Path | None = None,
    checkpoint_segment_seconds: float = 15.0,
    on_progress: Callable[[int, str], None] | None = None,
) -> None:
    """Reconstruct masked regions while preserving source frame PTS and audio packets."""
    import av

    selected_model = resolve_local_inpaint_model(model_name)
    clamped_boost = max(0, min(100, int(boost_level if boost_level is not None else 50)))

    fast_static = [z for z in zones if z.get("fast_static")]
    neural_zones = [z for z in zones if not z.get("fast_static")]
    if not neural_zones and fast_static:
        inpaint_video_regions(
            source_video, output_video, fast_static, video_width=width, video_height=height,
        )
        return

    if selected_model == "lama":
        from services.lama_inpainter import has_cuda_provider, load_lama_model

        model_label = "LaMa AI HD (CUDA)" if has_cuda_provider() else "LaMa AI HD (CPU)"
        if on_progress:
            on_progress(63, f"Đang nạp mô hình {model_label}…")
        session = load_lama_model(on_progress=on_progress)
    else:
        from services.migan import load_inpainting_model

        model_label = "MI-GAN Ultra-Clean (GPU)"
        if on_progress:
            on_progress(65, f"Đang nạp mô hình tái tạo nền {model_label}…")
        session = load_inpainting_model()

    engine = _VideoInpaintFrames(
        session,
        neural_zones,
        width,
        height,
        model_name=selected_model,
        stroke_aware=stroke_aware,
        use_optical_flow=True,
        boost_level=clamped_boost,
    )
    if bidirectional_donors and neural_zones:
        if on_progress:
            on_progress(65, "Đang thu thập khung hình nền sạch hai chiều…")
        collect_bidirectional_donors(source_video, engine, width, height, duration)
    static_kernels = _prepare_delogo_kernels(fast_static, width, height) if fast_static else []

    def _configure_video_stream(destination, video, codec: str, rate, display_matrix_vals):
        output = destination.add_stream(codec, rate=rate)
        output.width = video.width
        output.height = video.height
        output.pix_fmt = "yuv420p"
        output.time_base = video.time_base
        output.codec_context.time_base = video.time_base
        output.codec_context.max_b_frames = 0
        if video.sample_aspect_ratio:
            output.codec_context.sample_aspect_ratio = video.sample_aspect_ratio
        nvenc_preset = "p3" if clamped_boost < 25 else "p1"
        x264_preset = "faster" if clamped_boost < 25 else ("superfast" if clamped_boost >= 80 else "veryfast")
        output.options = (
            {"preset": nvenc_preset, "tune": "ll", "rc": "constqp", "qp": "21", "bf": "0"}
            if codec == "h264_nvenc"
            else {"preset": x264_preset, "crf": "18"}
        )
        if display_matrix_vals is not None:
            output.set_display_matrix(display_matrix_vals)
        output.codec_context.open()
        return output

    def render_segmented(codec: str) -> None:
        ckpt_dir = Path(checkpoint_dir)
        ckpt_dir.mkdir(parents=True, exist_ok=True)
        seg_len = max(5.0, float(checkpoint_segment_seconds or 15.0))
        signature = _inpaint_checkpoint_signature(source_video, zones, selected_model, stroke_aware, codec)
        completed_segments, resume_frame, resume_ts = _load_inpaint_checkpoint(ckpt_dir, signature)
        if resume_frame > 0 and on_progress:
            pct = min(97, 66 + int(32 * resume_ts / max(0.1, duration)))
            on_progress(pct, f"Khôi phục checkpoint tái tạo nền ({model_label}) từ {resume_ts:.0f}/{duration:.0f} giây…")

        seg_idx = len(completed_segments)
        with av.open(str(source_video)) as source:
            video = source.streams.video[0]
            video.thread_type = "AUTO"
            rate = video.average_rate or video.guessed_rate or 30
            presentation_start = 0.0
            rotation = 0
            display_matrix_vals = None
            frame_count = 0
            report_at = 0.0

            seg_dest = None
            seg_out = None
            seg_tmp: Path | None = None
            seg_final: Path | None = None
            seg_start_frame = 0
            seg_start_ts = 0.0
            seg_first_pts: int | None = None
            seg_local_idx = 0
            last_ts = resume_ts

            def _open_segment(start_frame: int, start_ts: float, first_pts: int | None) -> None:
                nonlocal seg_dest, seg_out, seg_tmp, seg_final, seg_start_frame, seg_start_ts, seg_first_pts, seg_local_idx
                seg_final = ckpt_dir / f"seg_{seg_idx:04d}.mp4"
                seg_tmp = ckpt_dir / f"seg_{seg_idx:04d}.tmp.mp4"
                seg_tmp.unlink(missing_ok=True)
                seg_dest = av.open(str(seg_tmp), mode="w", options={"movflags": "+faststart"})
                seg_out = _configure_video_stream(seg_dest, video, codec, rate, display_matrix_vals)
                seg_start_frame = start_frame
                seg_start_ts = start_ts
                seg_first_pts = first_pts
                seg_local_idx = 0

            def _close_segment(end_frame: int, end_ts: float) -> None:
                nonlocal seg_dest, seg_out, seg_tmp, seg_final, seg_idx
                if seg_dest is None or seg_out is None or seg_tmp is None or seg_final is None:
                    return
                try:
                    seg_dest.mux(seg_out.encode(None))
                finally:
                    seg_dest.close()
                os.replace(seg_tmp, seg_final)
                completed_segments.append({
                    "index": seg_idx,
                    "file": seg_final.name,
                    "start_frame": seg_start_frame,
                    "end_frame": end_frame,
                    "start_ts": round(seg_start_ts, 3),
                    "end_ts": round(end_ts, 3),
                })
                _save_inpaint_checkpoint(ckpt_dir, signature, codec, completed_segments, duration)
                seg_idx += 1
                seg_dest = None
                seg_out = None
                seg_tmp = None
                seg_final = None

            packets = _iter_prefetched_packets(source, video, ())
            try:
                for packet in packets:
                    for decoded in packet.decode():
                        if frame_count == 0:
                            presentation_start = decoded.time or 0.0
                            rotation = round(decoded.rotation / 90) % 4
                            matrix = next((side for side in decoded.side_data if side.type.name == "DISPLAYMATRIX"), None)
                            if matrix is not None:
                                display_matrix_vals = struct.unpack("=9i", bytes(matrix))
                        timestamp = max(
                            0.0,
                            (decoded.time - presentation_start) if decoded.time is not None else frame_count / float(rate),
                        )
                        if frame_count < resume_frame:
                            frame_count += 1
                            continue

                        if seg_dest is None:
                            _open_segment(frame_count, timestamp, decoded.pts)

                        frame = _process_inpaint_decoded_frame(decoded, timestamp, rotation, engine, static_kernels, av)
                        if frame is decoded:
                            # Copy PTS safely without mutating shared decoded metadata unexpectedly
                            if seg_first_pts is not None and decoded.pts is not None:
                                frame.pts = max(0, int(decoded.pts - seg_first_pts))
                            else:
                                frame.pts = seg_local_idx
                        else:
                            if seg_first_pts is not None and decoded.pts is not None:
                                frame.pts = max(0, int(decoded.pts - seg_first_pts))
                            else:
                                frame.pts = seg_local_idx
                        frame.time_base = video.time_base
                        seg_dest.mux(seg_out.encode(frame))
                        frame_count += 1
                        seg_local_idx += 1
                        last_ts = timestamp

                        now = time.monotonic()
                        if on_progress and now >= report_at:
                            progress = min(97, 66 + int(31 * timestamp / max(0.1, duration)))
                            on_progress(
                                progress,
                                f"Đang tái tạo nền bằng {model_label} · {timestamp:.0f}/{duration:.0f} giây (đã lưu {len(completed_segments)} checkpoint)",
                            )
                            report_at = now + 1.5

                        if (timestamp - seg_start_ts) >= seg_len:
                            _close_segment(frame_count, timestamp)
            except BaseException:
                if seg_dest is not None:
                    try:
                        seg_dest.close()
                    except Exception:
                        pass
                if seg_tmp is not None:
                    seg_tmp.unlink(missing_ok=True)
                raise
            finally:
                packets.close()

            if seg_dest is not None:
                _close_segment(frame_count, last_ts)

        if frame_count == 0 or not completed_segments:
            raise RuntimeError("Không đọc được khung hình để tái tạo nền.")
        if on_progress:
            on_progress(98, f"Đang ghép {len(completed_segments)} đoạn checkpoint tái tạo nền…")
        _concat_inpaint_segments([ckpt_dir / s["file"] for s in completed_segments], source_video, output_video)

    def render(codec: str) -> None:
        with av.open(str(source_video)) as source, av.open(
            str(output_video), mode="w", options={"movflags": "+faststart"},
        ) as destination:
            video = source.streams.video[0]
            video.thread_type = "AUTO"
            rate = video.average_rate or video.guessed_rate or 30
            output = _configure_video_stream(destination, video, codec, rate, None)
            audio = {s.index: destination.add_stream_from_template(s) for s in source.streams.audio}
            pending_audio = []
            presentation_start = 0.0
            rotation = 0
            frame_count = 0
            report_at = 0.0
            packets = _iter_prefetched_packets(source, video, source.streams.audio)
            try:
              for packet in packets:
                if packet.stream.type == "audio":
                    if packet.dts is not None:
                        packet.stream = audio[packet.stream.index]
                        if frame_count:
                            destination.mux(packet)
                        else:
                            pending_audio.append(packet)
                    continue
                for decoded in packet.decode():
                    if frame_count == 0:
                        presentation_start = decoded.time or 0.0
                        rotation = round(decoded.rotation / 90) % 4
                        matrix = next((side for side in decoded.side_data if side.type.name == "DISPLAYMATRIX"), None)
                        if matrix is not None:
                            output.set_display_matrix(struct.unpack("=9i", bytes(matrix)))
                        destination.mux(pending_audio)
                        pending_audio.clear()
                    timestamp = max(0.0, (decoded.time - presentation_start) if decoded.time is not None else frame_count / float(rate))
                    frame = _process_inpaint_decoded_frame(decoded, timestamp, rotation, engine, static_kernels, av)
                    destination.mux(output.encode(frame))
                    frame_count += 1
                    now = time.monotonic()
                    if on_progress and now >= report_at:
                        progress = min(98, 66 + int(32 * timestamp / max(0.1, duration)))
                        on_progress(progress, f"Đang tái tạo nền bằng {model_label} · {timestamp:.0f}/{duration:.0f} giây")
                        report_at = now + 1.5
            finally:
                packets.close()
            if frame_count == 0:
                raise RuntimeError("Không đọc được khung hình để tái tạo nền.")
            destination.mux(output.encode(None))

    use_segmented = bool(checkpoint_dir is not None and duration > max(5.0, float(checkpoint_segment_seconds or 15.0)) * 1.2)
    runner = render_segmented if use_segmented else render

    if use_nvenc:
        try:
            runner("h264_nvenc")
            return
        except av.error.FFmpegError:
            output_video.unlink(missing_ok=True)
            preloaded = engine.preloaded_donors
            engine = _VideoInpaintFrames(
                session,
                neural_zones,
                width,
                height,
                model_name=selected_model,
                stroke_aware=stroke_aware,
                use_optical_flow=True,
                boost_level=clamped_boost,
            )
            if preloaded:
                engine.preload_donors(preloaded)
    runner("libx264")
