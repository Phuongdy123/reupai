"""Find persistent corner text without blanketing an assumed corner rectangle."""
import math
from functools import lru_cache
from pathlib import Path

import cv2
import numpy as np


def _iou(left, right):
    width = max(0, min(left[2], right[2]) - max(left[0], right[0]))
    height = max(0, min(left[3], right[3]) - max(left[1], right[1]))
    overlap = width * height
    union = (left[2] - left[0]) * (left[3] - left[1]) + (right[2] - right[0]) * (right[3] - right[1]) - overlap
    return overlap / max(1, union)


def _is_corner_watermark_candidate(box: tuple[float, float, float, float], width: int, height: int) -> bool:
    x1, y1, x2, y2 = box
    bw, bh = x2 - x1, y2 - y1
    center = (x1 + x2) / 2.0
    if not (0 <= x1 < x2 <= width and 0 <= y1 < y2 <= height):
        return False
    in_top_corner_band = y2 <= height * .24
    in_bottom_corner_band = y1 >= height * .88
    if in_top_corner_band:
        if not (width * .018 <= bw <= width * .48 and 4 <= bh <= height * .095):
            return False
        # Accept anchor corner box OR adjacent companion badge in the top edge row (e.g. name + bilibili logo).
        left_side = x1 <= width * .36 and center <= width * .40
        right_side = x2 >= width * .64 and center >= width * .60
        return left_side or right_side
    if in_bottom_corner_band:
        if not (width * .018 <= bw <= width * .28 and 4 <= bh <= height * .08):
            return False
        left_corner = center <= width * .24 and x1 <= width * .14
        right_corner = center >= width * .76 and x2 >= width * .86
        return left_corner or right_corner
    return False


def _merge_same_row_corner_regions(regions: list[dict], width: int) -> list[dict]:
    """Merge horizontally adjacent badges on the same row (e.g. uploader name + bilibili TV logo)."""
    ordered = sorted(regions, key=lambda b: (b['y'], b['x']))
    merged: list[dict] = []
    max_gap = max(28, width * .05)
    for box in ordered:
        bx1, by1 = box['x'], box['y']
        bx2, by2 = bx1 + box['width'], by1 + box['height']
        placed = False
        for cur in merged:
            cx1, cy1 = cur['x'], cur['y']
            cx2, cy2 = cx1 + cur['width'], cy1 + cur['height']
            v_overlap = min(by2, cy2) - max(by1, cy1)
            min_h = max(1, min(box['height'], cur['height']))
            h_gap = max(0, max(bx1, cx1) - min(bx2, cx2))
            if v_overlap >= min_h * .35 and h_gap <= max_gap:
                nx1, ny1 = min(bx1, cx1), min(by1, cy1)
                nx2, ny2 = max(bx2, cx2), max(by2, cy2)
                cur['x'] = nx1
                cur['y'] = ny1
                cur['width'] = nx2 - nx1
                cur['height'] = ny2 - ny1
                cur['hits'] = max(cur['hits'], box['hits'])
                cur['confidence'] = max(cur['confidence'], box['confidence'])
                placed = True
                break
        if not placed:
            merged.append(dict(box))
    return sorted(merged, key=lambda box: (box['y'], box['x']))


def persistent_corner_regions(observations, sample_count, width, height):
    """Require repeated OCR evidence and retain compact, separate text rows."""
    clusters = []
    for frame_index, boxes in observations:
        for box in boxes:
            rect = tuple(float(box[key]) for key in ('x1', 'y1', 'x2', 'y2'))
            if not _is_corner_watermark_candidate(rect, width, height):
                continue
            matching = []
            for cluster in clusters:
                if frame_index in cluster['frames']:
                    continue
                median = np.median(cluster['rects'], axis=0)
                overlap = _iou(rect, median)
                if overlap >= .45:
                    matching.append((overlap, cluster))
            if matching:
                cluster = max(matching, key=lambda item: item[0])[1]
                cluster['rects'].append(rect)
                cluster['frames'].add(frame_index)
            else:
                clusters.append({'rects': [rect], 'frames': {frame_index}})

    required = max(3, math.ceil(sample_count * .5))
    regions = []
    for cluster in clusters:
        if len(cluster['frames']) < required:
            continue
        rects = np.asarray(cluster['rects'])
        x1, y1 = np.percentile(rects[:, :2], 10, axis=0)
        x2, y2 = np.percentile(rects[:, 2:], 90, axis=0)
        pad = max(2, min((y2 - y1) * .18, width * .004))
        left, top = max(0, math.floor(x1 - pad)), max(0, math.floor(y1 - pad))
        right, bottom = min(width, math.ceil(x2 + pad)), min(height, math.ceil(y2 + pad))
        regions.append({'x': left, 'y': top, 'width': right - left, 'height': bottom - top,
                        'hits': len(cluster['frames']), 'confidence': len(cluster['frames']) / sample_count})
    merged = _merge_same_row_corner_regions(regions, width)
    # Keep top-corner regions ONLY if the merged box is genuinely corner-anchored (reject isolated near-center text).
    final_regions = []
    for box in merged:
        cx = box['x'] + box['width'] / 2.0
        bx2 = box['x'] + box['width']
        if box['y'] + box['height'] <= height * .25:
            anchored = (box['x'] <= width * .18 and cx <= width * .38) or (bx2 >= width * .82 and cx >= width * .62)
            if not anchored:
                continue
        final_regions.append(box)
    return final_regions


def detect_watermark_regions(video_path):
    path = Path(video_path).resolve()
    stat = path.stat()
    return _detect_cached(str(path), stat.st_size, stat.st_mtime_ns)


def _corner_text_boxes(frame):
    # Do not reuse subtitle-size filters: on this short top crop, a valid small
    # watermark can exceed the subtitle detector's maximum relative box height.
    from services.subtitle_detector import get_detector, parse_result, resize_for_ocr
    resized, scale = resize_for_ocr(frame, 1280)
    boxes = []
    for result in get_detector().predict(resized):
        polygons, scores = parse_result(result)
        for index, polygon in enumerate(polygons):
            if index < len(scores) and float(scores[index]) < .52:
                continue
            points = np.asarray(polygon, dtype=np.float32).reshape(-1, 2) / scale
            left, top = points.min(axis=0)
            right, bottom = points.max(axis=0)
            boxes.append({'x1': float(left), 'y1': float(top), 'x2': float(right), 'y2': float(bottom)})
    return boxes


def _boxes_from_det_result(result, scale: float, y_offset: float = 0.0) -> list[dict]:
    from services.subtitle_detector import parse_result

    boxes = []
    polygons, scores = parse_result(result)
    for index, polygon in enumerate(polygons):
        if index < len(scores) and float(scores[index]) < .52:
            continue
        points = np.asarray(polygon, dtype=np.float32).reshape(-1, 2) / scale
        left, top = points.min(axis=0)
        right, bottom = points.max(axis=0)
        boxes.append({
            'x1': float(left),
            'y1': float(top) + y_offset,
            'x2': float(right),
            'y2': float(bottom) + y_offset,
        })
    return boxes


@lru_cache(maxsize=8)
def _detect_cached(video_path, _size, _mtime):
    from services.subtitle_detector import get_detector, resize_for_ocr

    cap = cv2.VideoCapture(video_path)
    if not cap.isOpened():
        raise RuntimeError('Cannot open video for watermark detection.')
    try:
        fps = float(cap.get(cv2.CAP_PROP_FPS) or 0)
        frames = float(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
        duration = frames / fps if fps > 0 else 0
        if duration <= 0:
            raise RuntimeError('Cannot read video duration for watermark detection.')

        supports_grab = callable(getattr(cap, 'grab', None)) and callable(getattr(cap, 'retrieve', None))
        use_grab = supports_grab and fps > 0
        max_grab_step = int(fps * 2.5) if use_grab else 0
        current_frame = -1
        prev_frame = None

        sampled_items = []
        width = height = 0
        sample_times = sorted((idx, float(fraction) * duration) for idx, fraction in enumerate((.04, .20, .36, .52, .68, .84)))
        for index, ts in sample_times:
            if use_grab:
                target_frame = max(0, int(round(ts * fps)))
                step_frames = target_frame - current_frame
                if current_frame >= 0 and 0 <= step_frames <= max_grab_step:
                    if step_frames == 0 and prev_frame is not None:
                        ok, frame = True, prev_frame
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
                current_frame = target_frame if ok else -1
            else:
                cap.set(cv2.CAP_PROP_POS_MSEC, ts * 1000.0)
                ok, frame = cap.read()
            if not ok or frame is None:
                continue
            prev_frame = frame
            height, width = frame.shape[:2]
            top = frame[:max(1, round(height * .24)), :]
            bottom_offset = max(0, round(height * .85))
            bottom = frame[bottom_offset:, :]
            top_resized, top_scale = resize_for_ocr(top, 1280)
            bot_resized, bot_scale = resize_for_ocr(bottom, 1280)
            sampled_items.append((index, top, top_resized, top_scale, bottom, bot_resized, bot_scale, bottom_offset))

        if not sampled_items:
            raise RuntimeError('Cannot sample frames for watermark detection.')

        detector = get_detector()
        top_results = None
        bot_results = None
        if len(sampled_items) > 1:
            try:
                if len({item[2].shape for item in sampled_items}) == 1:
                    candidate = list(detector.predict([item[2] for item in sampled_items]))
                    if len(candidate) == len(sampled_items):
                        top_results = candidate
            except Exception:
                top_results = None
            try:
                if len({item[5].shape for item in sampled_items}) == 1:
                    candidate = list(detector.predict([item[5] for item in sampled_items]))
                    if len(candidate) == len(sampled_items):
                        bot_results = candidate
            except Exception:
                bot_results = None

        observations = []
        for idx, (sample_idx, top, _top_r, top_scale, bottom, _bot_r, bot_scale, bottom_offset) in enumerate(sampled_items):
            if top_results is not None:
                boxes = _boxes_from_det_result(top_results[idx], top_scale, 0.0)
            else:
                boxes = _corner_text_boxes(top)
            if bot_results is not None:
                boxes.extend(_boxes_from_det_result(bot_results[idx], bot_scale, float(bottom_offset)))
            else:
                for bot_box in _corner_text_boxes(bottom):
                    boxes.append({
                        'x1': bot_box['x1'],
                        'y1': bot_box['y1'] + bottom_offset,
                        'x2': bot_box['x2'],
                        'y2': bot_box['y2'] + bottom_offset,
                    })
            # Subtitle line merging intentionally drops text at the extreme edge;
            # watermark detection must keep those small edge boxes instead.
            observations.append((sample_idx, boxes))

        return {'video': {'width': width, 'height': height},
                'boxes': persistent_corner_regions(observations, len(observations), width, height),
                'method': 'persistent_corner_text_v1', 'samples': len(observations)}
    finally:
        cap.release()
