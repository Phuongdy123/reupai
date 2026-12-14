"""AI Viral Shorts Highlight Suggester & 9:16 Cutter for ReupAI."""
from __future__ import annotations

import json
import re
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Any


def _find_ffmpeg() -> str | None:
    bundle = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parents[2]))
    binary = bundle / "bin" / "ffmpeg.exe"
    if binary.is_file():
        return str(binary)
    return shutil.which("ffmpeg")


def _parse_srt_blocks(srt_text: str) -> list[dict[str, Any]]:
    blocks: list[dict[str, Any]] = []
    for raw in re.split(r"\r?\n\r?\n+", str(srt_text or "").strip()):
        lines = [line.strip() for line in raw.splitlines() if line.strip()]
        if len(lines) < 2:
            continue
        ts_line = lines[1] if "-->" in lines[1] else (lines[0] if "-->" in lines[0] else "")
        match = re.search(
            r"(\d{2}):(\d{2}):(\d{2})[,.](\d{3})\s*-->\s*(\d{2}):(\d{2}):(\d{2})[,.](\d{3})",
            ts_line,
        )
        if not match:
            continue
        h1, m1, s1, ms1, h2, m2, s2, ms2 = map(int, match.groups())
        start = h1 * 3600 + m1 * 60 + s1 + ms1 / 1000.0
        end = h2 * 3600 + m2 * 60 + s2 + ms2 / 1000.0
        text_start = 2 if "-->" in lines[1] else 1
        text = " ".join(lines[text_start:]).strip()
        if text and end > start:
            blocks.append({"start": round(start, 2), "end": round(end, 2), "text": text})
    return blocks


def suggest_viral_highlights(
    *,
    srt_path: Path | None = None,
    title: str = "",
    duration_seconds: float = 0.0,
    max_clips: int = 4,
) -> list[dict[str, Any]]:
    """Use Gemini AI to pick 3-5 viral highlight segments (15-58s) from a video transcript."""
    blocks = _parse_srt_blocks(srt_path.read_text(encoding="utf-8", errors="replace")) if srt_path and srt_path.is_file() else []

    if blocks:
        try:
            from services.gemini_oauth import authorized_request, get_project_id
            from services.assistant_service import _MODELS, is_model_exhausted, mark_model_exhausted

            project = get_project_id()
            if project:
                compact_lines = [f"[{b['start']}s-{b['end']}s] {b['text'][:120]}" for b in blocks[:160]]
                prompt = (
                    f"Video: {title[:180]}\n"
                    f"Chọn {max(1, min(10, max_clips))} đoạn cao trào, hài hước hoặc kịch tính nhất để cắt làm YouTube Shorts / TikTok (mỗi đoạn dài 15–55 giây).\n"
                    "Trả về JSON array các object: [{start: number, end: number, hook_title: string (tiếng Việt ngắn giật tít <= 60 ký tự), reason: string}].\n\n"
                    + "\n".join(compact_lines)
                )
                body = {
                    "contents": [{"role": "user", "parts": [{"text": prompt}]}],
                    "generationConfig": {"temperature": 0.3, "responseMimeType": "application/json"},
                }
                for model in _MODELS:
                    if is_model_exhausted(model):
                        continue
                    resp = authorized_request(
                        "POST",
                        f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent",
                        project_id=project,
                        json=body,
                        timeout=35,
                    )
                    if resp.status_code == 404:
                        mark_model_exhausted(model)
                        continue
                    if resp.status_code == 429:
                        continue
                    if resp.ok:
                        raw_txt = "".join(p.get("text", "") for p in resp.json()["candidates"][0]["content"]["parts"])
                        parsed = json.loads(raw_txt)
                        if isinstance(parsed, list) and parsed:
                            cleaned: list[dict[str, Any]] = []
                            for rank, item in enumerate(parsed[:max_clips]):
                                if not isinstance(item, dict):
                                    continue
                                s = max(0.0, float(item.get("start") or 0.0))
                                e = max(s + 10.0, float(item.get("end") or (s + 30.0)))
                                if e - s > 59.0:
                                    e = s + 55.0
                                raw_score = item.get("score")
                                score = int(raw_score) if isinstance(raw_score, (int, float)) and 50 <= raw_score <= 100 else max(78, 95 - rank * 4)
                                cleaned.append({
                                    "start": round(s, 2),
                                    "end": round(e, 2),
                                    "score": score,
                                    "hook_title": str(item.get("hook_title") or "Đoạn cao trào cực cuốn").strip()[:80],
                                    "reason": str(item.get("reason") or "Nhịp nhanh, giữ chân người xem tốt").strip()[:180],
                                })
                            if cleaned:
                                return cleaned
        except Exception:
            pass

    # Deterministic fallback if transcript is short/unavailable
    target_n = max(1, min(10, int(max_clips or 5)))
    total = max(30.0, float(duration_seconds or (blocks[-1]["end"] if blocks else 90.0)))
    clip_len = min(45.0, max(15.0, total / target_n))
    results: list[dict[str, Any]] = []
    step = max(clip_len * 0.85, total / target_n)
    for i in range(target_n):
        s = round(min(max(0.0, total - clip_len), i * step), 2)
        e = round(min(total, s + clip_len), 2)
        if e - s < 8:
            break
        results.append({
            "start": s,
            "end": e,
            "score": max(76, 94 - i * 2),
            "hook_title": f"Highlight #{i + 1}: {title[:36] or 'Khoảnh khắc đắt giá'}",
            "reason": "Phân đoạn tự động tối ưu thời lượng Shorts (9:16) + Auto-Reframe.",
        })
    return results


def detect_face_crop_center_ratio(source_video: Path, start: float, end: float) -> float:
    """Detect median horizontal face center (0.0..1.0) across clip for Smart 9:16 Auto-Reframe."""
    try:
        import cv2
        import statistics

        cascade_path = Path(cv2.data.haarcascades) / "haarcascade_frontalface_default.xml"
        if not cascade_path.is_file():
            return 0.5
        detector = cv2.CascadeClassifier(str(cascade_path))
        cap = cv2.VideoCapture(str(source_video))
        if not cap.isOpened():
            return 0.5
        centers: list[float] = []
        try:
            dur = max(1.0, float(end) - float(start))
            for k in range(5):
                t_ms = (float(start) + dur * (k + 0.5) / 5.0) * 1000.0
                cap.set(cv2.CAP_PROP_POS_MSEC, t_ms)
                ok, frame = cap.read()
                if not ok or frame is None:
                    continue
                h, w = frame.shape[:2]
                if w <= h:
                    return 0.5
                gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
                faces = detector.detectMultiScale(gray, scaleFactor=1.15, minNeighbors=4, minSize=(40, 40))
                if len(faces) > 0:
                    # Pick largest detected face
                    fx, _fy, fw, _fh = max(faces, key=lambda b: b[2] * b[3])
                    centers.append((fx + fw / 2.0) / float(w))
        finally:
            cap.release()
        if centers:
            return max(0.18, min(0.82, float(statistics.median(centers))))
    except Exception:
        pass
    return 0.5


def cut_short_highlight_clip(
    *,
    source_video: Path,
    output_path: Path,
    start: float,
    end: float,
    auto_reframe: bool = True,
) -> Path:
    """Cut [start, end] into crisp 1080x1920 (9:16) Shorts with Face Auto-Reframe."""
    ffmpeg = _find_ffmpeg()
    if not ffmpeg:
        raise RuntimeError("Thiếu ffmpeg để cắt video Shorts.")
    if not source_video.is_file():
        raise FileNotFoundError("Không tìm thấy video nguồn/thành phẩm để cắt Shorts.")
    output_path.parent.mkdir(parents=True, exist_ok=True)
    dur = max(5.0, min(59.0, float(end) - float(start)))

    if auto_reframe:
        cx = detect_face_crop_center_ratio(source_video, start, end)
        vf = (
            f"crop='min(iw,ih*9/16)':'ih':"
            f"'max(0,min(iw-min(iw,ih*9/16),iw*{cx:.3f}-min(iw,ih*9/16)/2))':0,"
            "scale=1080:1920:flags=lanczos,format=yuv420p"
        )
    else:
        vf = (
            "split=2[bg][fg];"
            "[bg]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=28:2[bgb];"
            "[fg]scale=1080:1920:force_original_aspect_ratio=decrease[fgs];"
            "[bgb][fgs]overlay=(W-w)/2:(H-h)/2,format=yuv420p"
        )
    selected_encoder = "libx264"
    try:
        from services.final_renderer import select_best_h264_encoder

        selected_encoder = select_best_h264_encoder()
    except Exception:
        try:
            from services.gpu_boost import select_h264_encoder

            selected_encoder = select_h264_encoder()
        except Exception:
            selected_encoder = "libx264"

    try:
        from services.gpu_boost import resolve_gpu_execution_profile

        gpu_profile = resolve_gpu_execution_profile()
        decode_threads = str(gpu_profile["ffmpeg_decode_threads"])
        filter_threads = str(gpu_profile["ffmpeg_filter_threads"])
    except Exception:
        decode_threads = "0"
        filter_threads = "0"

    def _shorts_vcodec_args(enc: str) -> list[str]:
        if enc == "h264_nvenc":
            return ["-c:v", "h264_nvenc", "-preset", "p2", "-rc", "constqp", "-qp", "21", "-pix_fmt", "yuv420p"]
        if enc == "h264_qsv":
            return ["-c:v", "h264_qsv", "-preset", "veryfast", "-global_quality", "22", "-pix_fmt", "yuv420p"]
        if enc == "h264_amf":
            return ["-c:v", "h264_amf", "-quality", "speed", "-rc", "cqp", "-qp_i", "21", "-qp_p", "22", "-pix_fmt", "yuv420p"]
        return ["-c:v", "libx264", "-preset", "veryfast", "-crf", "19", "-threads", "0"]

    encoders_to_try = [selected_encoder, "libx264"] if selected_encoder != "libx264" else ["libx264"]
    res = None
    for idx, enc in enumerate(encoders_to_try):
        res = subprocess.run(
            [
                ffmpeg, "-y",
                "-threads", decode_threads,
                "-ss", f"{max(0.0, float(start)):.2f}",
                "-t", f"{dur:.2f}",
                "-i", str(source_video),
                "-filter_threads", filter_threads,
                "-vf", vf,
                *_shorts_vcodec_args(enc),
                "-c:a", "aac", "-b:a", "160k",
                "-movflags", "+faststart",
                str(output_path),
            ],
            capture_output=True,
            text=True,
            timeout=180,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        if res.returncode == 0 and output_path.is_file() and output_path.stat().st_size >= 1024:
            break
        output_path.unlink(missing_ok=True)
        if idx + 1 >= len(encoders_to_try):
            raise RuntimeError("Không cắt được video Shorts: " + (res.stderr or "")[-400:])
    return output_path
