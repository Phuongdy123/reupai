"""Cloud ProPainter API adapter using cropped text-band strips to minimize bandwidth & GPU cost."""
from __future__ import annotations

import base64
from bisect import bisect_right
import json
import os
import subprocess
import time
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Callable
from urllib.error import HTTPError, URLError
from urllib.parse import urlparse
from urllib.request import Request, urlopen

import numpy as np


_MAX_RAW_UPLOAD_BYTES = 13_500_000  # ~18 MB base64 combined payload limit
_POLL_INTERVAL_SECONDS = 3.0
_POLL_TIMEOUT_SECONDS = 600.0


def compute_strip_box(
    zones: list[dict],
    width: int,
    height: int,
    *,
    pad: int = 24,
) -> tuple[int, int, int, int]:
    """Compute an even-aligned padded bounding box covering all active text/watermark zones."""
    if not zones or width <= 0 or height <= 0:
        return 0, 0, max(2, width & ~1), max(2, height & ~1)

    xs1: list[int] = []
    ys1: list[int] = []
    xs2: list[int] = []
    ys2: list[int] = []
    for z in zones:
        zx = max(0, int(z.get("x", 0)))
        zy = max(0, int(z.get("y", 0)))
        zw = max(0, int(z.get("width", 0)))
        zh = max(0, int(z.get("height", 0)))
        if zw <= 0 or zh <= 0:
            continue
        xs1.append(max(0, zx - pad))
        ys1.append(max(0, zy - pad))
        xs2.append(min(width, zx + zw + pad))
        ys2.append(min(height, zy + zh + pad))

    if not xs1:
        return 0, 0, max(2, width & ~1), max(2, height & ~1)

    x1 = max(0, min(xs1) & ~1)
    y1 = max(0, min(ys1) & ~1)
    x2 = min(width, (max(xs2) + 1) & ~1)
    y2 = min(height, (max(ys2) + 1) & ~1)
    sw = max(2, x2 - x1)
    sh = max(2, y2 - y1)
    if x1 + sw > width:
        sw = max(2, (width - x1) & ~1)
    if y1 + sh > height:
        sh = max(2, (height - y1) & ~1)
    return x1, y1, sw, sh


def _build_zone_timeline(zones: list[dict]) -> tuple[list[float], list[tuple[int, ...]]]:
    events: dict[float, list[tuple[int, bool]]] = {}
    visible = {i for i, z in enumerate(zones) if z.get("static")}
    times: list[float] = []
    groups: list[tuple[int, ...]] = [tuple(sorted(visible))]
    for i, zone in enumerate(zones):
        for start, end in zone.get("intervals") or []:
            if end > start:
                events.setdefault(float(start), []).append((i, True))
                events.setdefault(float(end), []).append((i, False))
    for ts, changes in sorted(events.items()):
        for i, present in sorted(changes, key=lambda change: change[1]):
            if present:
                visible.add(i)
            else:
                visible.discard(i)
        times.append(ts)
        groups.append(tuple(sorted(visible)))
    return times, groups


def extract_inpaint_strip_and_mask(
    source_video: Path,
    zones: list[dict],
    width: int,
    height: int,
    work_dir: Path,
    *,
    stroke_aware: bool = True,
) -> dict:
    """Export cropped H.264 strip video + synchronized mask video for cloud ProPainter."""
    import av

    from services.video_inpainter import refine_stroke_aware_mask

    work_dir = Path(work_dir)
    work_dir.mkdir(parents=True, exist_ok=True)
    sx, sy, sw, sh = compute_strip_box(zones, width, height)
    strip_path = work_dir / "strip_video.mp4"
    mask_path = work_dir / "strip_mask.mp4"
    times, groups = _build_zone_timeline(zones)

    frame_count = 0
    fps_val = 25.0
    last_active: tuple[int, ...] = ()
    cached_strip_mask = np.zeros((sh, sw), dtype=np.uint8)

    with (
        av.open(str(source_video)) as src,
        av.open(str(strip_path), mode="w", options={"movflags": "+faststart"}) as v_dst,
        av.open(str(mask_path), mode="w", options={"movflags": "+faststart"}) as m_dst,
    ):
        video = src.streams.video[0]
        video.thread_type = "AUTO"
        rate = video.average_rate or video.guessed_rate or 25
        fps_val = float(rate)

        v_out = v_dst.add_stream("libx264", rate=rate)
        v_out.width = sw
        v_out.height = sh
        v_out.pix_fmt = "yuv420p"
        v_out.options = {"preset": "veryfast", "crf": "18"}

        m_out = m_dst.add_stream("libx264", rate=rate)
        m_out.width = sw
        m_out.height = sh
        m_out.pix_fmt = "yuv420p"
        m_out.options = {"preset": "veryfast", "crf": "12"}

        presentation_start = 0.0
        rotation = 0
        for frame in src.decode(video):
            if frame_count == 0:
                presentation_start = frame.time or 0.0
                rotation = round(frame.rotation / 90) % 4
            timestamp = max(
                0.0,
                (frame.time - presentation_start) if frame.time is not None else frame_count / max(1.0, fps_val),
            )
            pixels = frame.to_ndarray(format="rgb24")
            visual = np.rot90(pixels, rotation).copy() if rotation else pixels
            strip_rgb = np.ascontiguousarray(visual[sy:sy + sh, sx:sx + sw])

            active = groups[bisect_right(times, timestamp)]
            if active != last_active:
                last_active = active
                if not active:
                    cached_strip_mask = np.zeros((sh, sw), dtype=np.uint8)
                else:
                    rect_mask = np.zeros((height, width), dtype=np.uint8)
                    for idx in active:
                        z = zones[idx]
                        zx1 = max(0, int(z["x"]))
                        zy1 = max(0, int(z["y"]))
                        zx2 = min(width, zx1 + int(z["width"]))
                        zy2 = min(height, zy1 + int(z["height"]))
                        rect_mask[zy1:zy2, zx1:zx2] = 255
                    if stroke_aware:
                        full_mask = refine_stroke_aware_mask(visual, rect_mask, zones, active)
                    else:
                        full_mask = rect_mask
                    cached_strip_mask = np.ascontiguousarray(full_mask[sy:sy + sh, sx:sx + sw])

            mask_rgb = np.repeat(cached_strip_mask[:, :, None], 3, axis=2)
            vf = av.VideoFrame.from_ndarray(strip_rgb, format="rgb24")
            vf.pts = frame_count
            mf = av.VideoFrame.from_ndarray(mask_rgb, format="rgb24")
            mf.pts = frame_count
            for pkt in v_out.encode(vf):
                v_dst.mux(pkt)
            for pkt in m_out.encode(mf):
                m_dst.mux(pkt)
            frame_count += 1

        for pkt in v_out.encode(None):
            v_dst.mux(pkt)
        for pkt in m_out.encode(None):
            m_dst.mux(pkt)

    return {
        "strip_video": strip_path,
        "strip_mask": mask_path,
        "strip_box": (sx, sy, sw, sh),
        "fps": fps_val,
        "frame_count": frame_count,
    }


def composite_clean_strip(
    source_video: Path,
    clean_strip_video: Path,
    strip_box: tuple[int, int, int, int],
    output_video: Path,
    *,
    use_nvenc: bool = False,
) -> Path:
    """Overlay the cloud-cleaned text strip back onto the full-resolution source video."""
    from services.video_cleaner import _find_binary

    sx, sy, _sw, _sh = strip_box
    ffmpeg_bin = _find_binary("ffmpeg")
    filter_expr = f"[0:v][1:v]overlay=x={int(sx)}:y={int(sy)}:shortest=1[vout]"

    def _run(nvenc: bool) -> None:
        v_args = (
            ["-c:v", "h264_nvenc", "-preset", "p1", "-tune", "ll", "-rc", "constqp", "-qp", "20", "-bf", "0", "-pix_fmt", "yuv420p"]
            if nvenc
            else ["-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p"]
        )
        cmd = [
            ffmpeg_bin, "-nostdin", "-y", "-hide_banner", "-loglevel", "warning",
            "-i", str(source_video),
            "-i", str(clean_strip_video),
            "-filter_complex", filter_expr,
            "-map", "[vout]",
            "-map", "0:a?",
            *v_args,
            "-c:a", "copy",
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

    try:
        _run(use_nvenc)
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired):
        if not use_nvenc:
            raise
        output_video.unlink(missing_ok=True)
        _run(False)
    return output_video


def _to_mp4_data_url(path: Path) -> str:
    encoded = base64.b64encode(path.read_bytes()).decode("ascii")
    return f"data:video/mp4;base64,{encoded}"


def _json_request(
    url: str,
    *,
    payload: dict | None = None,
    headers: dict[str, str] | None = None,
    timeout: float = 35.0,
) -> dict:
    req_headers = {"Content-Type": "application/json", "User-Agent": "ReupAI-Local-Engine"}
    if headers:
        req_headers.update(headers)
    body = json.dumps(payload).encode("utf-8") if payload is not None else None
    request = Request(url, data=body, headers=req_headers, method="POST" if body is not None else "GET")
    try:
        with urlopen(request, timeout=timeout) as response:
            return json.loads(response.read().decode("utf-8"))
    except HTTPError as error:
        detail = ""
        try:
            err_json = json.loads(error.read().decode("utf-8"))
            detail = str(err_json.get("error") or err_json.get("detail") or "")
        except Exception:
            detail = ""
        raise RuntimeError(detail or f"Cloud Inpaint HTTP {error.code}") from error
    except URLError as error:
        raise RuntimeError(f"Không kết nối được tới máy chủ Cloud Inpaint: {error.reason}") from error


def _validate_https_url(url: str) -> str:
    parsed = urlparse(str(url or "").strip())
    if parsed.scheme != "https" or not parsed.netloc:
        raise RuntimeError("Cloud Inpaint trả về đường dẫn video không hợp lệ.")
    return parsed.geturl()


def _download_clean_strip(output_url: str, destination: Path) -> Path:
    safe_url = _validate_https_url(output_url)
    request = Request(safe_url, headers={"User-Agent": "ReupAI-Local-Engine"})
    with urlopen(request, timeout=120) as response, destination.open("wb") as out_file:
        while chunk := response.read(1024 * 512):
            out_file.write(chunk)
    if not destination.is_file() or destination.stat().st_size < 256:
        raise RuntimeError("Không tải được dải video sạch từ Cloud ProPainter.")
    return destination


def _call_replicate_direct(
    token: str,
    video_data_url: str,
    mask_data_url: str,
    fps: float,
    on_progress: Callable[[int, str], None] | None,
) -> str:
    version = (os.environ.get("REPLICATE_PROPAINTER_VERSION") or "").strip()
    if not version:
        raise RuntimeError("Thiếu REPLICATE_PROPAINTER_VERSION để gọi trực tiếp Replicate ProPainter.")
    headers = {"Authorization": f"Bearer {token}"}
    created = _json_request(
        "https://api.replicate.com/v1/predictions",
        payload={
            "version": version,
            "input": {
                "video": video_data_url,
                "mask": mask_data_url,
                "fp16": True,
                "save_fps": max(1, min(60, int(round(fps)))),
            },
        },
        headers=headers,
    )
    poll_url = created.get("urls", {}).get("get") or f"https://api.replicate.com/v1/predictions/{created['id']}"
    deadline = time.monotonic() + _POLL_TIMEOUT_SECONDS
    poll_attempt = 0
    while time.monotonic() < deadline:
        status = str(created.get("status") or "").lower()
        if status == "succeeded":
            out = created.get("output")
            if isinstance(out, list) and out:
                return str(out[-1])
            if isinstance(out, str) and out:
                return out
            raise RuntimeError("Replicate ProPainter không trả về video kết quả.")
        if status in {"failed", "canceled"}:
            raise RuntimeError(str(created.get("error") or "Replicate ProPainter xử lý thất bại."))
        if on_progress:
            on_progress(80, "ProPainter Cloud GPU đang tái tạo nền theo chuyển động…")
        time.sleep(min(3.5, 1.2 + poll_attempt * 0.4))
        poll_attempt += 1
        created = _json_request(poll_url, headers=headers)
    raise RuntimeError("ProPainter Cloud quá thời gian chờ.")


def _call_runpod_direct(
    api_key: str,
    endpoint_id: str,
    video_data_url: str,
    mask_data_url: str,
    fps: float,
    on_progress: Callable[[int, str], None] | None,
) -> str:
    headers = {"Authorization": f"Bearer {api_key}"}
    base = f"https://api.runpod.ai/v2/{endpoint_id}"
    created = _json_request(
        f"{base}/run",
        payload={
            "input": {
                "video": video_data_url,
                "mask": mask_data_url,
                "fps": max(1, min(60, int(round(fps)))),
            },
        },
        headers=headers,
    )
    job_id = str(created.get("id") or "")
    if not job_id:
        raise RuntimeError("RunPod ProPainter không trả về mã tác vụ.")
    deadline = time.monotonic() + _POLL_TIMEOUT_SECONDS
    poll_attempt = 0
    while time.monotonic() < deadline:
        status = str(created.get("status") or "").upper()
        if status == "COMPLETED":
            out = created.get("output") or {}
            url = out.get("video_url") or out.get("output_url") or (out if isinstance(out, str) else None)
            if not url:
                raise RuntimeError("RunPod ProPainter không trả về URL video kết quả.")
            return str(url)
        if status in {"FAILED", "CANCELLED", "TIMED_OUT"}:
            raise RuntimeError(str(created.get("error") or "RunPod ProPainter xử lý thất bại."))
        if on_progress:
            on_progress(80, "ProPainter Cloud GPU đang xử lý dải chữ…")
        time.sleep(min(3.5, 1.2 + poll_attempt * 0.4))
        poll_attempt += 1
        created = _json_request(f"{base}/status/{job_id}", headers=headers)
    raise RuntimeError("RunPod ProPainter quá thời gian chờ.")


def _call_reup_cloud_proxy(
    cloud_auth_token: str,
    video_data_url: str,
    mask_data_url: str,
    strip_box: tuple[int, int, int, int],
    fps: float,
    on_progress: Callable[[int, str], None] | None,
) -> str:
    base_url = (os.environ.get("REUP_CLOUD_API_BASE") or "https://www.reupai.cloud").strip().rstrip("/")
    endpoint = f"{base_url}/api/inpaint/cloud"
    headers = {"Authorization": f"Bearer {cloud_auth_token}"}
    _, _, sw, sh = strip_box
    res = _json_request(
        endpoint,
        payload={
            "action": "submit",
            "video_data_url": video_data_url,
            "mask_data_url": mask_data_url,
            "width": sw,
            "height": sh,
            "fps": max(1, min(60, int(round(fps)))),
        },
        headers=headers,
    )
    job_id = str(res.get("job_id") or "")
    provider = str(res.get("provider") or "")
    if res.get("status") == "succeeded" and res.get("output_url"):
        return str(res["output_url"])
    if not job_id:
        raise RuntimeError(str(res.get("error") or "Cloud ProPainter chưa tạo được tác vụ."))

    deadline = time.monotonic() + _POLL_TIMEOUT_SECONDS
    poll_attempt = 0
    while time.monotonic() < deadline:
        status = str(res.get("status") or "").lower()
        if status == "succeeded" and res.get("output_url"):
            return str(res["output_url"])
        if status in {"failed", "canceled"}:
            raise RuntimeError(str(res.get("error") or "ProPainter Cloud xử lý thất bại."))
        if on_progress:
            on_progress(82, "ProPainter Cloud API đang tái tạo nền siêu sạch…")
        time.sleep(min(3.5, 1.2 + poll_attempt * 0.4))
        poll_attempt += 1
        res = _json_request(
            endpoint,
            payload={"action": "poll", "provider": provider, "job_id": job_id},
            headers=headers,
        )
    raise RuntimeError("ProPainter Cloud API quá thời gian chờ.")


def render_cloud_propainter_video(
    source_video: Path,
    output_video: Path,
    zones: list[dict],
    *,
    width: int,
    height: int,
    duration: float,
    use_nvenc: bool = False,
    stroke_aware: bool = True,
    cloud_auth_token: str | None = None,
    on_progress: Callable[[int, str], None] | None = None,
) -> Path:
    """Extract cropped text-band strip, inpaint via ProPainter Cloud API, and composite cleanly."""
    replicate_token = (os.environ.get("REPLICATE_API_TOKEN") or "").strip()
    runpod_key = (os.environ.get("RUNPOD_API_KEY") or "").strip()
    runpod_endpoint = (os.environ.get("RUNPOD_PROPAINTER_ENDPOINT_ID") or "").strip()
    has_direct = bool(replicate_token or (runpod_key and runpod_endpoint))
    if not has_direct and not (cloud_auth_token and cloud_auth_token.strip()):
        raise RuntimeError(
            "Hãy đăng nhập tài khoản ReupAI Pro để dùng ProPainter Cloud API (hoặc dùng LaMa AI HD miễn phí trên máy)."
        )

    with TemporaryDirectory(prefix=".cloud-inpaint-", dir=output_video.parent) as scratch:
        scratch_dir = Path(scratch)
        if on_progress:
            on_progress(68, "Đang trích xuất dải chữ tối ưu để gửi ProPainter Cloud…")
        extracted = extract_inpaint_strip_and_mask(
            source_video, zones, width, height, scratch_dir, stroke_aware=stroke_aware,
        )
        strip_video: Path = extracted["strip_video"]
        strip_mask: Path = extracted["strip_mask"]
        total_raw = strip_video.stat().st_size + strip_mask.stat().st_size
        if total_raw > _MAX_RAW_UPLOAD_BYTES:
            raise RuntimeError(
                "Dải video vượt quá giới hạn 18 MB của ProPainter Cloud. Vui lòng chọn LaMa AI HD trên máy hoặc video ngắn hơn."
            )

        video_data_url = _to_mp4_data_url(strip_video)
        mask_data_url = _to_mp4_data_url(strip_mask)
        if on_progress:
            on_progress(74, "Đang gửi dải video lên ProPainter Cloud API…")

        if replicate_token:
            output_url = _call_replicate_direct(
                replicate_token, video_data_url, mask_data_url, extracted["fps"], on_progress,
            )
        elif runpod_key and runpod_endpoint:
            output_url = _call_runpod_direct(
                runpod_key, runpod_endpoint, video_data_url, mask_data_url, extracted["fps"], on_progress,
            )
        else:
            output_url = _call_reup_cloud_proxy(
                cloud_auth_token.strip(),
                video_data_url,
                mask_data_url,
                extracted["strip_box"],
                extracted["fps"],
                on_progress,
            )

        if on_progress:
            on_progress(92, "Đang tải dải nền sạch từ Cloud và ghép lại vào video…")
        clean_strip = _download_clean_strip(output_url, scratch_dir / "clean_strip.mp4")
        composite_clean_strip(
            source_video, clean_strip, extracted["strip_box"], output_video, use_nvenc=use_nvenc,
        )
    return output_video
