"""Text-aware video subtitle/logo inpainter (runs alongside classic boxblur)."""
from __future__ import annotations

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
        ["-c:v", "h264_nvenc", "-preset", "p1", "-rc", "constqp", "-qp", "21", "-pix_fmt", "yuv420p"]
        if use_nvenc
        else ["-c:v", "libx264", "-preset", "superfast", "-crf", "18", "-pix_fmt", "yuv420p"]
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


def _recover_visible_background_with_unfilled(frame, mask, prediction, donors):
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


class _VideoInpaintFrames:
    """Reuse a neural or donor reconstruction across frames within a shot and align gentle pan."""

    def __init__(self, session, zones: list[dict], width: int, height: int):
        self.session = session
        self.zones = zones
        self.width = width
        self.height = height
        scale = min(1.0, 192 / max(width, height))
        self.analysis_size = (max(8, round(width * scale)), max(8, round(height * scale)))
        self.active: tuple[int, ...] = ()
        self.reference = None
        self.donors: list[tuple[np.ndarray, np.ndarray]] = []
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
            self.mask = np.zeros((self.height, self.width), np.uint8)
            for index in active:
                z = self.zones[index]
                self.mask[z["y"]:z["y"] + z["height"], z["x"]:z["x"] + z["width"]] = 255
            self.rows, self.cols = np.nonzero(self.mask)
            if self.rows.size == 0:
                return frame
            # Compact ROI with adaptive context padding around masked regions
            max_thick = max(min(self.zones[idx]["width"], self.zones[idx]["height"]) for idx in active)
            pad = max(24, min(96, int(max_thick * 0.65)))
            self.ry1 = max(0, int(self.rows.min()) - pad)
            self.ry2 = min(self.height, int(self.rows.max()) + 1 + pad)
            self.rx1 = max(0, int(self.cols.min()) - pad)
            self.rx2 = min(self.width, int(self.cols.max()) + 1 + pad)
            self.roi_bounds = (self.ry1, self.ry2, self.rx1, self.rx2)
            self.roi_mask = self.mask[self.ry1:self.ry2, self.rx1:self.rx2]
            self.roi_rows = self.rows - self.ry1
            self.roi_cols = self.cols - self.rx1
            self.total_missing = int(self.rows.size)
            # Soften the inside edge only; pixels outside the mask stay bit-exact.
            distance = cv2.distanceTransform(self.roi_mask, cv2.DIST_L2, 3)
            self.alpha = np.minimum(distance[self.roi_rows, self.roi_cols] / 2.5, 1.0)[:, None]
            self.small_mask = cv2.resize(self.mask, self.analysis_size, interpolation=cv2.INTER_AREA) > 0
            nearby = cv2.dilate(self.small_mask.astype(np.uint8), _CONFLICT_KERNEL)
            self.context = nearby.astype(bool) & ~self.small_mask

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
        if self.reference is not None:
            reference_small, ref_roi_gray, roi_prediction, reference_time, *_ = self.reference
            difference = np.max(cv2.absdiff(small, reference_small), axis=2)
            surrounding = difference[self.context]
            motion = float(surrounding.mean()) if surrounding.size else float(difference.mean())
            non_mask = difference[~self.small_mask]
            cut = float((non_mask > 30).mean()) > 0.35 if non_mask.size else False
            local_peak = float(np.percentile(surrounding, 95)) if surrounding.size else motion
            dt = timestamp - reference_time
            # Refresh immediately on scene cuts; throttle same-shot motion refreshes to ~2.5 Hz.
            if (
                cut
                or (dt >= 0.40 and (local_peak > 40.0 or motion > 11.0))
                or (dt >= 0.90 and motion > 5.2)
            ):
                self.reference = None

        roi_frame = frame[self.ry1:self.ry2, self.rx1:self.rx2]
        cur_roi_gray = cv2.cvtColor(roi_frame, cv2.COLOR_RGB2GRAY)

        if self.reference is None:
            roi_donors = [
                (d[self.ry1:self.ry2, self.rx1:self.rx2], c[self.ry1:self.ry2, self.rx1:self.rx2])
                for d, c in self.donors
            ]
            roi_prediction = None
            if roi_donors:
                candidate = roi_frame.copy()
                candidate, unfilled = _recover_visible_background_with_unfilled(
                    roi_frame, self.roi_mask, candidate, roi_donors,
                )
                unfilled_count = int(np.count_nonzero(unfilled))
                if unfilled_count <= self.total_missing * 0.06:
                    if unfilled_count > 0:
                        candidate = cv2.inpaint(candidate, unfilled.astype(np.uint8) * 255, 3, cv2.INPAINT_TELEA)
                    roi_prediction = candidate

            if roi_prediction is None:
                full_pred = reconstruct_rgb(self.session, frame, self.mask)
                roi_prediction = full_pred[self.ry1:self.ry2, self.rx1:self.rx2].copy()
                if roi_donors:
                    roi_prediction = _recover_visible_background(
                        roi_frame, self.roi_mask, roi_prediction, roi_donors,
                    )

            ref_roi_gray = cur_roi_gray
            self.reference = (small, ref_roi_gray, roi_prediction, timestamp, self.mask.copy(), self.roi_bounds)
            motion = 0.0
            local_peak = 0.0

        if timestamp - self.last_donor >= 0.75:
            self.donors = self.donors[-2:] + [(frame.copy(), self.mask)]
            self.last_donor = timestamp

        _, ref_roi_gray, roi_prediction, _, *_ = self.reference
        if local_peak > 42.0 or motion > 12.0:
            # Fast spatial border fill when an object moves rapidly across the mask between neural keyframes
            telea = cv2.inpaint(roi_frame, self.roi_mask, 3, cv2.INPAINT_TELEA)
            blend_w = min(0.85, max(0.25, (local_peak - 35.0) / 55.0))
            fill = np.rint(
                roi_prediction[self.roi_rows, self.roi_cols] * (1.0 - blend_w)
                + telea[self.roi_rows, self.roi_cols] * blend_w
            ).astype(np.uint8)
        elif motion > 3.4 and ref_roi_gray.shape[0] >= 16 and ref_roi_gray.shape[1] >= 16:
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


def render_ai_inpaint_video(
    source_video: Path,
    output_video: Path,
    zones: list[dict],
    *,
    width: int,
    height: int,
    duration: float,
    use_nvenc: bool,
    on_progress: Callable[[int, str], None] | None = None,
) -> None:
    """Reconstruct masked regions while preserving source frame PTS and audio packets."""
    import av

    from services.migan import load_inpainting_model

    fast_static = [z for z in zones if z.get("fast_static")]
    neural_zones = [z for z in zones if not z.get("fast_static")]
    if not neural_zones and fast_static:
        inpaint_video_regions(
            source_video, output_video, fast_static, video_width=width, video_height=height,
        )
        return

    if on_progress:
        on_progress(65, "Đang nạp mô hình tái tạo nền MI-GAN (GPU)…")
    session = load_inpainting_model()
    engine = _VideoInpaintFrames(session, neural_zones, width, height)
    static_kernels = _prepare_delogo_kernels(fast_static, width, height) if fast_static else []

    def render(codec: str) -> None:
        with av.open(str(source_video)) as source, av.open(
            str(output_video), mode="w", options={"movflags": "+faststart"},
        ) as destination:
            video = source.streams.video[0]
            video.thread_type = "AUTO"
            rate = video.average_rate or video.guessed_rate or 30
            output = destination.add_stream(codec, rate=rate)
            output.width = video.width
            output.height = video.height
            output.pix_fmt = "yuv420p"
            output.time_base = video.time_base
            output.codec_context.time_base = video.time_base
            output.codec_context.max_b_frames = 0
            if video.sample_aspect_ratio:
                output.codec_context.sample_aspect_ratio = video.sample_aspect_ratio
            output.options = (
                {"preset": "p1", "tune": "ll", "rc": "constqp", "qp": "21", "bf": "0"}
                if codec == "h264_nvenc"
                else {"preset": "veryfast", "crf": "18"}
            )
            # Test NVENC before encoding the first frame.
            output.codec_context.open()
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
                    is_active = engine.is_active_at(timestamp)
                    if not is_active and not engine.needs_donor_at(timestamp):
                        if static_kernels and rotation == 0 and decoded.format.name == "yuv420p":
                            yuv = decoded.to_ndarray(format="yuv420p")
                            _apply_delogo_yuv420p(yuv, decoded.height, decoded.width, static_kernels)
                            frame = av.VideoFrame.from_ndarray(yuv, format="yuv420p")
                            frame.pts, frame.time_base = decoded.pts, decoded.time_base
                            frame.duration = decoded.duration
                        elif static_kernels:
                            pixels = decoded.to_ndarray(format="rgb24")
                            visual = np.rot90(pixels, rotation).copy() if rotation else pixels
                            _apply_delogo_rgb(visual, static_kernels)
                            native = np.rot90(visual, -rotation) if rotation else visual
                            frame = av.VideoFrame.from_ndarray(np.ascontiguousarray(native), format="rgb24")
                            frame.pts, frame.time_base = decoded.pts, decoded.time_base
                            frame.duration = decoded.duration
                        else:
                            frame = decoded
                    else:
                        pixels = decoded.to_ndarray(format="rgb24")
                        visual_frame = np.rot90(pixels, rotation).copy() if rotation else pixels
                        if not is_active:
                            if static_kernels:
                                visual_frame = visual_frame.copy()
                                _apply_delogo_rgb(visual_frame, static_kernels)
                            engine.record_clean_donor(visual_frame, timestamp)
                            if static_kernels:
                                native = np.rot90(visual_frame, -rotation) if rotation else visual_frame
                                frame = av.VideoFrame.from_ndarray(np.ascontiguousarray(native), format="rgb24")
                                frame.pts, frame.time_base = decoded.pts, decoded.time_base
                                frame.duration = decoded.duration
                            else:
                                frame = decoded
                        else:
                            repaired = engine.process(visual_frame, timestamp)
                            if static_kernels:
                                if repaired is visual_frame:
                                    repaired = visual_frame.copy()
                                _apply_delogo_rgb(repaired, static_kernels)
                            if repaired is not visual_frame:
                                native = np.rot90(repaired, -rotation) if rotation else repaired
                                frame = av.VideoFrame.from_ndarray(np.ascontiguousarray(native), format="rgb24")
                                frame.pts, frame.time_base = decoded.pts, decoded.time_base
                                frame.duration = decoded.duration
                            else:
                                frame = decoded
                    destination.mux(output.encode(frame))
                    frame_count += 1
                    now = time.monotonic()
                    if on_progress and now >= report_at:
                        progress = min(98, 66 + int(32 * timestamp / max(0.1, duration)))
                        on_progress(progress, f"Đang tái tạo nền bằng MI-GAN · {timestamp:.0f}/{duration:.0f} giây")
                        report_at = now + 1.5
            finally:
                packets.close()
            if frame_count == 0:
                raise RuntimeError("Không đọc được khung hình để tái tạo nền.")
            destination.mux(output.encode(None))

    if use_nvenc:
        try:
            render("h264_nvenc")
            return
        except av.error.FFmpegError:
            output_video.unlink(missing_ok=True)
            engine = _VideoInpaintFrames(session, neural_zones, width, height)
    render("libx264")
