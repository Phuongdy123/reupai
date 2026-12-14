"""Read hardcoded subtitles from video frames and write a timed source SRT."""

from __future__ import annotations

import gc
import hashlib
import json
import math
import os
import re
import statistics
import time
from collections import Counter
from difflib import SequenceMatcher
from pathlib import Path

import cv2
import numpy as np


_OCR = None
_OCR_KEY = None


def _preload_cuda_dlls_safe() -> None:
    try:
        from services.lama_inpainter import _preload_cuda_dlls

        _preload_cuda_dlls()
    except Exception:
        pass


class _RapidOcrResult:
    __slots__ = ("json",)

    def __init__(self, payload: dict):
        self.json = payload


class _RapidOcrAdapter:
    """Expose PaddleOCR-compatible .predict(crop) over RapidOCR on CUDA."""

    def __init__(self, engine):
        self._engine = engine

    def predict(self, crop):
        if crop is None or getattr(crop, "size", 0) == 0:
            return []
        raw_items, _elapse = self._engine(crop)
        if not raw_items:
            return []
        rec_texts: list[str] = []
        rec_scores: list[float] = []
        rec_boxes: list[list[float]] = []
        rec_polys: list[list[list[float]]] = []
        for entry in raw_items:
            if not isinstance(entry, (list, tuple)) or len(entry) < 3:
                continue
            box_pts, text, score = entry[0], entry[1], entry[2]
            rec_texts.append(str(text or ""))
            try:
                rec_scores.append(float(score))
            except (TypeError, ValueError):
                rec_scores.append(0.0)
            try:
                pts = [[float(p[0]), float(p[1])] for p in box_pts]
                xs = [p[0] for p in pts]
                ys = [p[1] for p in pts]
                rec_boxes.append([min(xs), min(ys), max(xs), max(ys)])
                rec_polys.append(pts)
            except (TypeError, ValueError, IndexError):
                rec_boxes.append([0.0, 0.0, 0.0, 0.0])
                rec_polys.append([])
        if not rec_texts:
            return []
        return [
            _RapidOcrResult(
                {
                    "res": {
                        "rec_texts": rec_texts,
                        "rec_scores": rec_scores,
                        "rec_boxes": rec_boxes,
                        "rec_polys": rec_polys,
                    }
                }
            )
        ]


def _extract_ort_providers(obj) -> list[str]:
    cur = obj
    for _ in range(4):
        if cur is None:
            return []
        getter = getattr(cur, "get_providers", None)
        if callable(getter):
            try:
                providers = getter()
                return list(providers) if providers else []
            except Exception:
                return []
        if hasattr(cur, "infer"):
            cur = getattr(cur, "infer")
        elif hasattr(cur, "session"):
            cur = getattr(cur, "session")
        else:
            return []
    return []


def _try_init_rapidocr_cuda():
    _preload_cuda_dlls_safe()
    try:
        import rapidocr_onnxruntime as rocr
        from rapidocr_onnxruntime import RapidOCR

        try:
            engine = RapidOCR(
                det_use_cuda=True,
                det_model_path=None,
                rec_use_cuda=True,
                rec_model_path=None,
                use_angle_cls=False,
                text_score=0.05,
            )
        except (KeyError, TypeError):
            engine = RapidOCR(det_use_cuda=True, rec_use_cuda=True, use_cls=False)

        det_providers = _extract_ort_providers(
            getattr(engine, "det_session", None) or getattr(engine, "text_detector", None)
        )
        rec_providers = _extract_ort_providers(
            getattr(engine, "rec_session", None) or getattr(engine, "text_recognizer", None)
        )

        # rapidocr-onnxruntime 1.2.3 ignores rec_use_cuda in UpdateParameters; upgrade rec session to CUDA directly.
        if "CUDAExecutionProvider" not in rec_providers and hasattr(engine, "text_recognizer"):
            try:
                from rapidocr_onnxruntime.ch_ppocr_v3_rec import TextRecognizer
                from rapidocr_onnxruntime.utils import concat_model_path, read_yaml

                cfg_path = Path(rocr.__file__).resolve().parent / "config.yaml"
                if cfg_path.is_file():
                    cfg = concat_model_path(read_yaml(str(cfg_path)))
                    rec_cfg = dict(cfg["Rec"])
                    rec_cfg["use_cuda"] = True
                    engine.text_recognizer = TextRecognizer(rec_cfg)
                    rec_providers = _extract_ort_providers(engine.text_recognizer)
            except Exception:
                pass

        if "CUDAExecutionProvider" not in det_providers or "CUDAExecutionProvider" not in rec_providers:
            return None
        return _RapidOcrAdapter(engine)
    except Exception:
        return None


def release_ocr_models() -> None:
    """Free cached RapidOCR / PaddleOCR instances and reclaim memory."""
    global _OCR, _OCR_KEY
    _OCR = None
    _OCR_KEY = None
    gc.collect()


def _paddle_language(language: str) -> str:
    # PaddleOCR's multilingual Chinese model also recognizes Latin text and is
    # the safest default for mixed Chinese/English Bilibili subtitles.
    return {
        "auto": "ch",
        "zh": "ch",
        "en": "en",
        "ja": "japan",
        "ko": "korean",
        "vi": "vi",
        "th": "th",
    }.get(str(language or "auto").lower(), "ch")


def _get_ocr(language: str, threads: int, use_gpu: bool):
    global _OCR, _OCR_KEY

    os.environ.setdefault("PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK", "True")
    lang_norm = str(language or "auto").lower()
    cuda_ready = False
    try:
        import paddle

        try:
            paddle.set_num_threads(max(1, min(int(threads), 8)))
        except (AttributeError, TypeError, ValueError):
            pass
        try:
            cuda_ready = bool(paddle.device.is_compiled_with_cuda())
        except (AttributeError, RuntimeError):
            try:
                cuda_ready = bool(paddle.is_compiled_with_cuda())
            except (AttributeError, RuntimeError):
                cuda_ready = False
    except Exception:
        cuda_ready = False

    if use_gpu and not cuda_ready and lang_norm in {"auto", "zh", "en"}:
        rapid_key = ("rapidocr", _paddle_language(language), "cuda:0")
        if _OCR is not None and _OCR_KEY == rapid_key:
            return _OCR, "gpu:0"
        rapid_ocr = _try_init_rapidocr_cuda()
        if rapid_ocr is not None:
            print(f"[subtitle-ocr] Đang khởi tạo RapidOCR CUDA ({rapid_key[1]}, CUDAExecutionProvider).")
            _OCR = rapid_ocr
            _OCR_KEY = rapid_key
            return _OCR, "gpu:0"

    from paddleocr import PaddleOCR

    device = "gpu:0" if use_gpu and cuda_ready else "cpu"
    key = (_paddle_language(language), device, max(1, min(int(threads), 8)))
    if _OCR is not None and _OCR_KEY == key:
        return _OCR, device

    print(f"[subtitle-ocr] Đang khởi tạo PaddleOCR ({key[0]}, {device}).")
    kwargs = {
        "lang": key[0],
        "device": device,
        "use_doc_orientation_classify": False,
        "use_doc_unwarping": False,
        "use_textline_orientation": False,
    }
    try:
        _OCR = PaddleOCR(**kwargs)
    except Exception:
        if device == "cpu":
            raise
        print("[subtitle-ocr] GPU không khởi tạo được; chuyển sang CPU.")
        kwargs["device"] = "cpu"
        _OCR = PaddleOCR(**kwargs)
        device = "cpu"
        key = (key[0], device, key[2])
    _OCR_KEY = key
    return _OCR, device


def _json_result(item):
    value = getattr(item, "json", None)
    if callable(value):
        value = value()
    if value is None and isinstance(item, dict):
        value = item
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except (TypeError, ValueError):
            return {}
    if not isinstance(value, dict):
        return {}
    nested = value.get("res")
    return nested if isinstance(nested, dict) else value


def _box_center_y(box):
    try:
        values = [float(part) for part in box]
    except (TypeError, ValueError):
        return None
    if len(values) == 4:
        return (values[1] + values[3]) / 2
    if len(values) >= 6 and len(values) % 2 == 0:
        return sum(values[1::2]) / (len(values) / 2)
    try:
        points = list(box)
        return sum(float(point[1]) for point in points) / len(points)
    except (TypeError, ValueError, IndexError, ZeroDivisionError):
        return None


def _normalize_text(value: str) -> str:
    return re.sub(r"\s+", " ", str(value or "")).strip()


def _frame_text(ocr, frame, confidence: float, *, pre_cropped=False):
    height = frame.shape[0]
    # Hardcoded subtitles most commonly sit in the lower part of the picture.
    # Start above the usual subtitle baseline so two-line bilingual captions
    # are retained, while avoiding OCR on most scenery and title cards.
    crop_y = 0 if pre_cropped else int(height * 0.25)
    crop = frame[crop_y:, :]
    crop_h, crop_w = crop.shape[:2]
    if crop_w > 960:
        scale = 960.0 / float(crop_w)
        crop = cv2.resize(
            crop,
            (960, max(16, int(round(crop_h * scale)))),
            interpolation=cv2.INTER_AREA,
        )
    predictions = ocr.predict(crop)
    candidates = []
    for item in predictions or []:
        data = _json_result(item)
        texts = data.get("rec_texts") or []
        scores = data.get("rec_scores") or []
        boxes = data.get("rec_boxes") or data.get("rec_polys") or []
        for index, raw_text in enumerate(texts):
            text = _normalize_text(raw_text)
            if not text:
                continue
            try:
                score = float(scores[index]) if index < len(scores) else 1.0
            except (TypeError, ValueError):
                score = 0.0
            if score < confidence:
                continue
            center_y = None
            if index < len(boxes):
                center_y = _box_center_y(boxes[index])
                if not pre_cropped and center_y is not None and center_y < crop.shape[0] * 0.10:
                    continue
            candidates.append((text, score, center_y or 0))

    candidates.sort(key=lambda item: (item[2], item[0]))
    texts = []
    for text, _score, _y in candidates:
        if not any(SequenceMatcher(None, text.casefold(), old.casefold()).ratio() >= 0.94 for old in texts):
            texts.append(text)
    return " ".join(texts), statistics.mean(item[1] for item in candidates) if candidates else 0.0


def _timestamp(seconds: float) -> str:
    milliseconds = max(0, int(round(float(seconds) * 1000)))
    hours, remainder = divmod(milliseconds, 3_600_000)
    minutes, remainder = divmod(remainder, 60_000)
    whole_seconds, millis = divmod(remainder, 1000)
    return f"{hours:02}:{minutes:02}:{whole_seconds:02},{millis:03}"


def _similarity(left: str, right: str) -> float:
    left = re.sub(r"\s+", "", left).casefold()
    right = re.sub(r"\s+", "", right).casefold()
    return SequenceMatcher(None, left, right).ratio()


def _merge_ocr_detections(detections, duration: float, sample_interval: float, merge: bool, threshold: float):
    """Merge consecutive identical or similar OCR detections into time-ranged cues."""
    if not detections:
        return []

    groups = []
    current = [detections[0]]
    max_gap = max(1.25, sample_interval * 2.5)
    for detected in detections[1:]:
        previous = current[-1]
        same_text = _similarity(previous["text"], detected["text"]) >= threshold if merge else previous["text"] == detected["text"]
        if same_text and detected["time"] - previous["time"] <= max_gap:
            current.append(detected)
        else:
            groups.append(current)
            current = [detected]
    groups.append(current)

    cues = []
    for group in groups:
        start = group[0]["time"]
        end = min(duration, group[-1]["time"] + sample_interval)
        if end - start < 0.30:
            end = min(duration, start + 0.30)
        if end <= start:
            continue
        # Choose the most repeatedly recognized caption; use mean confidence
        # only as a tie-breaker to avoid forwarding a single OCR flicker.
        ranked = Counter(item["text"] for item in group)
        best_count = max(ranked.values())
        choices = [text for text, count in ranked.items() if count == best_count]
        best = max(choices, key=lambda text: statistics.mean(
            item["confidence"] for item in group if item["text"] == text
        ))
        avg_conf = statistics.mean(item["confidence"] for item in group if item["text"] == best)
        cues.append({
            "id": len(cues) + 1,
            "start": round(start, 3),
            "end": round(end, 3),
            "text": best,
            "confidence": round(avg_conf, 3),
        })
    return cues


def _write_srt(detections, duration: float, sample_interval: float, output_path: Path, merge: bool, threshold: float):
    cues = _merge_ocr_detections(detections, duration, sample_interval, merge, threshold)
    blocks = [
        f"{cue['id']}\n{_timestamp(cue['start'])} --> {_timestamp(cue['end'])}\n{cue['text']}"
        for cue in cues
    ]
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text("\n\n".join(blocks) + ("\n" if blocks else ""), encoding="utf-8-sig")
    return len(blocks)


def _resolve_ocr_pixel_box(region: dict | None, frame_w: int, frame_h: int) -> tuple[int, int, int, int] | None:
    if not isinstance(region, dict) or frame_w <= 0 or frame_h <= 0:
        return None
    try:
        rx = float(region.get("x", 0) or 0)
        ry = float(region.get("y", 0) or 0)
        rw = float(region.get("width", region.get("w", 0)) or 0)
        rh = float(region.get("height", region.get("h", 0)) or 0)
    except (TypeError, ValueError):
        return None
    if rw <= 0 or rh <= 0:
        return None
    if rw <= 1.0 and rh <= 1.0 and rx <= 1.0 and ry <= 1.0:
        px = int(round(rx * frame_w))
        py = int(round(ry * frame_h))
        pw = int(round(rw * frame_w))
        ph = int(round(rh * frame_h))
    else:
        px = int(round(rx))
        py = int(round(ry))
        pw = int(round(rw))
        ph = int(round(rh))
    pad_x = max(8, int(round(pw * 0.04)))
    pad_y = max(8, int(round(ph * 0.12)))
    x1 = max(0, px - pad_x)
    y1 = max(0, py - pad_y)
    x2 = min(frame_w, px + pw + pad_x)
    y2 = min(frame_h, py + ph + pad_y)
    if (x2 - x1) < 24 or (y2 - y1) < 16:
        return None
    return (x1, y1, x2 - x1, y2 - y1)


def extract_subtitle_srt(
    video_path: Path,
    output_path: Path,
    *,
    language: str = "auto",
    fps: float = 2.0,
    min_confidence: float = 0.45,
    parallelism: int = 2,
    use_gpu: bool = False,
    merge_similar: bool = True,
    similarity_threshold: float = 0.82,
    region: dict | None = None,
    on_progress=None,
):
    """OCR embedded subtitle text from sampled frames into a source SRT."""
    fps = min(10.0, max(0.25, float(fps or 2.0)))
    confidence = min(0.99, max(0.05, float(min_confidence or 0.45)))
    threshold = min(0.99, max(0.50, float(similarity_threshold or 0.82)))
    video_path = Path(video_path)
    output_path = Path(output_path)
    cap = cv2.VideoCapture(str(video_path))
    if not cap.isOpened():
        raise RuntimeError("Không mở được video để đọc phụ đề bằng OCR.")

    duration = float(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0) / max(float(cap.get(cv2.CAP_PROP_FPS) or 0), 0.001)
    if not math.isfinite(duration) or duration <= 0:
        cap.release()
        raise RuntimeError("Không xác định được thời lượng video để tạo mốc SRT.")

    try:
        ocr, device = _get_ocr(language, parallelism, use_gpu)
    except Exception as error:
        cap.release()
        raise RuntimeError(
            "Không khởi tạo được OCR phụ đề. Lần đầu cần tải model OCR; hãy kiểm tra mạng và dung lượng trống rồi thử lại. "
            f"Chi tiết: {error}"
        ) from error

    if use_gpu and device == "cpu":
        print("[subtitle-ocr] Engine hiện không có Paddle GPU; tiếp tục bằng CPU.")

    total = max(1, int(math.ceil(duration * fps)))
    interval = 1.0 / fps
    checkpoint_path = output_path.with_name(f"{output_path.stem}.ocr.partial.json")
    try:
        stat = video_path.stat()
        signature = hashlib.sha256(
            f"1|{stat.st_size}|{stat.st_mtime_ns}|{language}|{fps:.3f}|{confidence:.3f}".encode("utf-8")
        ).hexdigest()
    except OSError:
        signature = ""

    detections = []
    start_index = 0
    if signature and checkpoint_path.is_file():
        try:
            saved = json.loads(checkpoint_path.read_text(encoding="utf-8"))
            if (
                isinstance(saved, dict)
                and saved.get("signature") == signature
                and isinstance(saved.get("detections"), list)
                and 0 < int(saved.get("next_index", 0)) < total
            ):
                start_index = int(saved["next_index"])
                detections = [
                    {
                        "time": float(item["time"]),
                        "text": str(item["text"]),
                        "confidence": float(item["confidence"]),
                    }
                    for item in saved["detections"]
                    if isinstance(item, dict)
                ]
                print(
                    f"[subtitle-ocr] Tiep tuc tu checkpoint khung hinh {start_index}/{total} "
                    f"({len(detections)} dong)."
                )
        except (OSError, ValueError, KeyError, TypeError):
            detections = []
            start_index = 0

    def persist_ocr_checkpoint(next_index: int) -> None:
        if not signature:
            return
        try:
            tmp = checkpoint_path.with_name(checkpoint_path.name + ".tmp")
            tmp.write_text(
                json.dumps(
                    {
                        "signature": signature,
                        "next_index": next_index,
                        "detections": detections,
                    },
                    ensure_ascii=False,
                    separators=(",", ":"),
                ),
                encoding="utf-8",
            )
            os.replace(tmp, checkpoint_path)
        except OSError:
            pass

    video_fps = max(1.0, float(cap.get(cv2.CAP_PROP_FPS) or 25.0))
    started = time.monotonic()
    last_report = started
    last_saved = start_index
    prev_thumb = None
    prev_result = None
    current_video_frame = -1
    try:
        for index in range(start_index, total):
            timestamp = min(index * interval, max(0, duration - 0.01))
            target_frame = max(0, int(round(timestamp * video_fps)))
            step_frames = target_frame - current_video_frame
            if current_video_frame >= 0 and 0 <= step_frames <= int(video_fps * 3.0):
                ok = True
                frame = None
                if step_frames == 0:
                    ok = prev_result is not None
                else:
                    for _ in range(step_frames - 1):
                        if not cap.grab():
                            ok = False
                            break
                    if ok:
                        ok, frame = cap.read()
                current_video_frame = target_frame if ok else -1
            else:
                cap.set(cv2.CAP_PROP_POS_MSEC, timestamp * 1000)
                ok, frame = cap.read()
                current_video_frame = target_frame if ok else -1
            if ok and frame is None and prev_result is not None:
                text, score = prev_result
                if text:
                    detections.append({"time": timestamp, "text": text, "confidence": score})
            elif ok and frame is not None:
                ocr_box = _resolve_ocr_pixel_box(region, frame.shape[1], frame.shape[0])
                if ocr_box is not None:
                    bx, by, bw, bh = ocr_box
                    crop = frame[by:by + bh, bx:bx + bw]
                else:
                    crop = frame[int(frame.shape[0] * 0.25):, :]
                thumb = cv2.resize(cv2.cvtColor(crop, cv2.COLOR_BGR2GRAY), (96, 36), interpolation=cv2.INTER_AREA)
                if prev_thumb is not None and float(cv2.absdiff(thumb, prev_thumb).mean()) < 1.1:
                    text, score = prev_result
                else:
                    text, score = _frame_text(ocr, crop if ocr_box is not None else frame, confidence, pre_cropped=(ocr_box is not None))
                    prev_thumb = thumb
                    prev_result = (text, score)
                if text:
                    detections.append({"time": timestamp, "text": text, "confidence": score})
            now = time.monotonic()
            if on_progress and (now - last_report >= 0.75 or index + 1 == total):
                on_progress(timestamp, duration)
                last_report = now
            if index + 1 - last_saved >= 240:
                persist_ocr_checkpoint(index + 1)
                last_saved = index + 1
            if index > 0 and index % 1000 == 0:
                gc.collect()
    finally:
        cap.release()

    count = _write_srt(detections, duration, interval, output_path, bool(merge_similar), threshold)
    if count == 0:
        checkpoint_path.unlink(missing_ok=True)
        output_path.unlink(missing_ok=True)
        raise RuntimeError(
            "OCR chưa đọc được phụ đề trên video. Thử tăng tốc độ lấy mẫu, giảm ngưỡng tin cậy, "
            "chọn đúng ngôn ngữ OCR hoặc chuyển sang lấy lời thoại từ âm thanh."
        )
    checkpoint_path.unlink(missing_ok=True)
    elapsed = time.monotonic() - started
    print(f"[subtitle-ocr] Đã tạo {count} dòng SRT từ {len(detections)} lần nhận diện trong {elapsed:.1f}s.")
    return count


def preview_subtitle_lines(
    video_path: Path, *, region: dict, language="auto", fps=2.0,
    min_confidence=0.45, parallelism=2, use_gpu=False,
):
    """Scan a selected normalized video region and return editable OCR samples."""
    video_path = Path(video_path)
    cap = cv2.VideoCapture(str(video_path))
    if not cap.isOpened():
        raise RuntimeError("Không mở được video để quét phụ đề.")
    fps = min(10.0, max(0.5, float(fps or 2)))
    try:
        duration = float(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0) / max(float(cap.get(cv2.CAP_PROP_FPS) or 0), .001)
        width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH) or 0)
        height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or 0)
        if duration <= 0 or width <= 0 or height <= 0:
            raise RuntimeError("Không đọc được thời lượng hoặc kích thước video.")
        x = max(0, min(width - 1, int(float(region.get("x", 0)) * width)))
        y = max(0, min(height - 1, int(float(region.get("y", .65)) * height)))
        w = max(1, min(width - x, int(float(region.get("width", 1)) * width)))
        h = max(1, min(height - y, int(float(region.get("height", .25)) * height)))
        ocr, device = _get_ocr(language, parallelism, use_gpu)
        detections = []
        # Keep interactive review responsive; users can scan subsequent ranges later.
        scan_duration = min(duration, 300.0)
        count = max(1, int(math.ceil(scan_duration * fps)))
        supports_grab = callable(getattr(cap, "grab", None)) and callable(getattr(cap, "retrieve", None))
        video_fps = max(1.0, float(cap.get(cv2.CAP_PROP_FPS) or 25.0))
        prev_thumb = None
        prev_result = None
        current_video_frame = -1
        for index in range(count):
            at = min(index / fps, scan_duration - .01)
            if supports_grab:
                target_frame = max(0, int(round(at * video_fps)))
                step_frames = target_frame - current_video_frame
                if current_video_frame >= 0 and 0 <= step_frames <= int(video_fps * 3.0):
                    ok = True
                    frame = None
                    if step_frames == 0:
                        ok = prev_result is not None
                    else:
                        for _ in range(step_frames - 1):
                            if not cap.grab():
                                ok = False
                                break
                        if ok and cap.grab():
                            ok, frame = cap.retrieve()
                        else:
                            ok = False
                    current_video_frame = target_frame if ok else -1
                else:
                    if at > 0.0:
                        cap.set(cv2.CAP_PROP_POS_MSEC, at * 1000)
                    ok, frame = cap.read()
                    current_video_frame = target_frame if ok else -1
                if ok and frame is None and prev_result is not None:
                    text, score = prev_result
                    if text:
                        detections.append({"time": at, "text": text, "confidence": score})
                    continue
            else:
                cap.set(cv2.CAP_PROP_POS_MSEC, at * 1000)
                ok, frame = cap.read()
            if not ok or frame is None:
                continue
            crop = frame[y:y + h, x:x + w]
            if supports_grab:
                thumb = cv2.resize(cv2.cvtColor(crop, cv2.COLOR_BGR2GRAY), (96, 36), interpolation=cv2.INTER_AREA)
                if prev_thumb is not None and np.any(thumb) and float(cv2.absdiff(thumb, prev_thumb).mean()) < 1.1:
                    text, score = prev_result
                else:
                    text, score = _frame_text(ocr, crop, min_confidence, pre_cropped=True)
                    prev_thumb = thumb
                    prev_result = (text, score)
            else:
                text, score = _frame_text(ocr, crop, min_confidence, pre_cropped=True)
            if text:
                detections.append({"time": at, "text": text, "confidence": score})
        lines = _merge_ocr_detections(detections, scan_duration, 1.0 / fps, merge=True, threshold=0.82)
        return {"duration": duration, "scanned_duration": scan_duration, "device": device, "lines": lines}
    finally:
        cap.release()
