"""Cloud ProPainter API adapter using cropped text-band strips to minimize bandwidth & GPU cost."""
from __future__ import annotations

import base64
from bisect import bisect_right
import json
import os
import shutil
import subprocess
import time
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Callable
from urllib.error import HTTPError, URLError
from urllib.parse import urlparse
from urllib.request import Request, urlopen

import numpy as np


# Vercel Serverless Functions reject JSON request bodies above ~4.5 MB with HTTP 413.
_MAX_RAW_UPLOAD_BYTES = 2_550_000  # ~3.4 MB base64 combined payload limit (Vercel proxy-safe)
_MAX_PROXY_JSON_BYTES = 3_500_000
_MAX_DIRECT_JSON_BYTES = 8_500_000
_CLOUD_CHUNK_SECONDS = 45.0
_CLOUD_PROXY_CHUNK_SECONDS = 18.0
_MIN_CLOUD_SPLIT_SECONDS = 2.0
_POLL_INTERVAL_SECONDS = 3.0
_POLL_TIMEOUT_SECONDS = 600.0


class _PayloadTooLargeError(RuntimeError):
    """Raised when uploaded chunk exceeds remote endpoint body size limits (HTTP 413)."""


class CloudInpaintUnavailableError(RuntimeError):
    """Raised when Cloud ProPainter API is unconfigured or unavailable (HTTP 503)."""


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
    start_sec: float = 0.0,
    end_sec: float | None = None,
    video_crf: int = 20,
    mask_crf: int = 22,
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
    has_mask = False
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
        v_out.options = {"preset": "veryfast", "crf": str(int(video_crf))}

        m_out = m_dst.add_stream("libx264", rate=rate)
        m_out.width = sw
        m_out.height = sh
        m_out.pix_fmt = "yuv420p"
        m_out.options = {"preset": "veryfast", "crf": str(int(mask_crf))}

        stream_start = (
            float(video.start_time) * float(video.time_base)
            if (video.start_time is not None and video.time_base)
            else 0.0
        )
        if start_sec > 0.0:
            try:
                src.seek(int(max(0.0, start_sec - 0.5) * 1_000_000), any_frame=False, backward=True)
            except Exception:
                pass

        presentation_start = stream_start
        first_seen = False
        decoded_idx = 0
        rotation = 0
        for frame in src.decode(video):
            if not first_seen:
                first_seen = True
                rotation = round(frame.rotation / 90) % 4
                if start_sec <= 0.0 and frame.time is not None:
                    presentation_start = frame.time
            timestamp = max(
                0.0,
                (frame.time - presentation_start) if frame.time is not None else decoded_idx / max(1.0, fps_val),
            )
            decoded_idx += 1
            if start_sec > 0.0 and timestamp < (start_sec - 1e-4):
                continue
            if end_sec is not None and timestamp >= (end_sec - 1e-4):
                break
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
            if not has_mask and np.any(cached_strip_mask):
                has_mask = True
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
        "has_mask": has_mask,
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


def _estimate_proxy_json_bytes(strip_video: Path, strip_mask: Path) -> int:
    v_b64 = ((strip_video.stat().st_size + 2) // 3) * 4
    m_b64 = ((strip_mask.stat().st_size + 2) // 3) * 4
    return v_b64 + m_b64 + 256


def _to_mp4_data_url(path: Path) -> str:
    encoded = base64.b64encode(path.read_bytes()).decode("ascii")
    return f"data:video/mp4;base64,{encoded}"


def _json_request(
    url: str,
    *,
    payload: dict | None = None,
    headers: dict[str, str] | None = None,
    timeout: float = 35.0,
    max_body_bytes: int | None = None,
) -> dict:
    req_headers = {"Content-Type": "application/json", "User-Agent": "ReupAI-Local-Engine"}
    if headers:
        req_headers.update(headers)
    body = json.dumps(payload).encode("utf-8") if payload is not None else None
    if body is not None and max_body_bytes is not None and len(body) > max_body_bytes:
        raise _PayloadTooLargeError(
            f"Gói dữ liệu gửi Cloud ProPainter ({len(body) / 1_000_000:.2f} MB) vượt ngưỡng {max_body_bytes / 1_000_000:.2f} MB."
        )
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
        msg = detail or f"Cloud Inpaint HTTP {error.code}"
        if int(error.code) == 413:
            raise _PayloadTooLargeError(msg) from error
        if int(error.code) == 503:
            raise CloudInpaintUnavailableError(msg) from error
        raise RuntimeError(msg) from error
    except URLError as error:
        raise RuntimeError(f"Không kết nối được tới máy chủ Cloud Inpaint: {error.reason}") from error


def check_cloud_proxy_available(timeout: float = 5.0) -> tuple[bool, str | None]:
    """Preflight check for custom free ProPainter URL or ReupAI Cloud Proxy."""
    custom_url = (os.environ.get("PROPAINTER_CUSTOM_URL") or "").strip().rstrip("/")
    if custom_url:
        return True, "custom"
    base_url = (os.environ.get("REUP_CLOUD_API_BASE") or "https://www.reupai.cloud").strip().rstrip("/")
    try:
        data = _json_request(f"{base_url}/api/inpaint/cloud", timeout=timeout)
    except Exception:
        return True, None
    if isinstance(data, dict) and data.get("configured") is False:
        return False, None
    return True, str(data.get("provider") or "") or None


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
    *,
    max_body_bytes: int = _MAX_PROXY_JSON_BYTES,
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
        max_body_bytes=max_body_bytes,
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


def _call_custom_propainter_server(
    custom_url: str,
    custom_token: str,
    video_data_url: str,
    mask_data_url: str,
    strip_box: tuple[int, int, int, int],
    fps: float,
    dst_path: Path,
    on_progress: Callable[[int, str], None] | None,
) -> Path:
    """Call a free self-hosted Colab/Kaggle ProPainter FastAPI endpoint."""
    endpoint = f"{custom_url.rstrip('/')}/inpaint"
    headers: dict[str, str] = {}
    if custom_token:
        headers["Authorization"] = f"Bearer {custom_token}"
    if on_progress:
        on_progress(76, "Đang gửi dải video lên ProPainter Colab/Kaggle GPU…")
    res = _json_request(
        endpoint,
        payload={
            "video": video_data_url,
            "mask": mask_data_url,
            "strip_box": list(strip_box),
            "fps": round(float(fps or 30.0), 3),
        },
        headers=headers,
        timeout=300.0,
    )
    out_data_url = str(res.get("video_data_url") or "").strip()
    if out_data_url.startswith("data:") and "," in out_data_url:
        raw = base64.b64decode(out_data_url.split(",", 1)[1])
        dst_path.parent.mkdir(parents=True, exist_ok=True)
        dst_path.write_bytes(raw)
        if dst_path.stat().st_size < 256:
            raise RuntimeError("ProPainter Colab/Kaggle trả về video rỗng.")
        return dst_path
    out_url = str(res.get("output_url") or "").strip()
    if out_url:
        return _download_clean_strip(out_url, dst_path)
    raise RuntimeError("ProPainter Colab/Kaggle không trả về video kết quả.")


def _submit_cloud_strip_job(
    strip_video: Path,
    strip_mask: Path,
    strip_box: tuple[int, int, int, int],
    fps: float,
    dst_path: Path,
    *,
    replicate_token: str,
    runpod_key: str,
    runpod_endpoint: str,
    cloud_auth_token: str | None,
    on_progress: Callable[[int, str], None] | None,
    custom_url: str = "",
    custom_token: str = "",
) -> Path:
    video_data_url = _to_mp4_data_url(strip_video)
    mask_data_url = _to_mp4_data_url(strip_mask)
    if custom_url:
        return _call_custom_propainter_server(
            custom_url, custom_token, video_data_url, mask_data_url, strip_box, fps, dst_path, on_progress,
        )
    if replicate_token:
        output_url = _call_replicate_direct(
            replicate_token, video_data_url, mask_data_url, fps, on_progress,
        )
    elif runpod_key and runpod_endpoint:
        output_url = _call_runpod_direct(
            runpod_key, runpod_endpoint, video_data_url, mask_data_url, fps, on_progress,
        )
    else:
        output_url = _call_reup_cloud_proxy(
            str(cloud_auth_token or "").strip(),
            video_data_url,
            mask_data_url,
            strip_box,
            fps,
            on_progress,
        )
    return _download_clean_strip(output_url, dst_path)


def _load_cloud_segments_checkpoint(ckpt_dir: Path, signature: str) -> tuple[list[dict], float]:
    ckpt_path = ckpt_dir / "inpaint_ckpt.json"
    if not ckpt_path.is_file():
        return [], 0.0
    try:
        data = json.loads(ckpt_path.read_text(encoding="utf-8"))
    except Exception:
        data = None
    if not isinstance(data, dict) or data.get("signature") != signature:
        for stale in ckpt_dir.glob("cloud_seg_*.mp4"):
            stale.unlink(missing_ok=True)
        for stale in ckpt_dir.glob("cloud_seg_*.tmp.mp4"):
            stale.unlink(missing_ok=True)
        return [], 0.0

    valid: list[dict] = []
    resume_ts = 0.0
    for idx, seg in enumerate(data.get("segments") or []):
        if not isinstance(seg, dict):
            break
        seg_name = str(seg.get("file") or "")
        seg_path = ckpt_dir / seg_name
        start_ts = float(seg.get("start_ts", -1.0))
        end_ts = float(seg.get("end_ts", -1.0))
        if (
            int(seg.get("index", -1)) != idx
            or start_ts < 0.0
            or end_ts <= start_ts
            or not seg_name
            or not seg_path.is_file()
            or seg_path.stat().st_size < 256
        ):
            break
        try:
            with seg_path.open("rb") as fh:
                if b"ftyp" not in fh.read(32):
                    break
        except OSError:
            break
        valid.append(seg)
        resume_ts = end_ts
    return valid, resume_ts


def _concat_strip_segments(segment_paths: list[Path], output_video: Path) -> None:
    from services.video_cleaner import _find_binary

    ffmpeg_bin = _find_binary("ffmpeg")
    concat_file = output_video.parent / "concat_cloud_strip.txt"
    lines = ["file '{}'".format(str(p.resolve()).replace("'", "'\\''")) for p in segment_paths]
    concat_file.write_text("\n".join(lines) + "\n", encoding="utf-8")
    subprocess.run(
        [
            ffmpeg_bin, "-nostdin", "-y", "-hide_banner", "-loglevel", "warning",
            "-f", "concat", "-safe", "0", "-i", str(concat_file),
            "-c:v", "libx264", "-preset", "veryfast", "-crf", "16", "-pix_fmt", "yuv420p",
            "-movflags", "+faststart", str(output_video),
        ],
        check=True,
        capture_output=True,
        text=True,
        timeout=1800,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )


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
    checkpoint_dir: Path | None = None,
    on_progress: Callable[[int, str], None] | None = None,
) -> Path:
    """Extract cropped text-band strips (chunked + checkpointed for long videos), inpaint via Cloud ProPainter, and composite."""
    from services.video_inpainter import _inpaint_checkpoint_signature, _save_inpaint_checkpoint

    custom_url = (os.environ.get("PROPAINTER_CUSTOM_URL") or "").strip().rstrip("/")
    custom_token = (os.environ.get("PROPAINTER_CUSTOM_TOKEN") or "").strip()
    replicate_token = (os.environ.get("REPLICATE_API_TOKEN") or "").strip()
    runpod_key = (os.environ.get("RUNPOD_API_KEY") or "").strip()
    runpod_endpoint = (os.environ.get("RUNPOD_PROPAINTER_ENDPOINT_ID") or "").strip()
    has_direct = bool(custom_url or replicate_token or (runpod_key and runpod_endpoint))
    if not has_direct and not (cloud_auth_token and cloud_auth_token.strip()):
        raise RuntimeError(
            "Hãy đăng nhập tài khoản ReupAI Pro để dùng ProPainter Cloud API (hoặc dùng LaMa AI HD miễn phí trên máy)."
        )

    if not has_direct:
        configured, _provider = check_cloud_proxy_available()
        if not configured:
            raise CloudInpaintUnavailableError(
                "ProPainter Cloud API chưa được bật khóa GPU trên máy chủ (REPLICATE_API_TOKEN/RUNPOD_API_KEY). Vui lòng dùng LaMa AI HD trên máy."
            )

    initial_chunk_secs = _CLOUD_CHUNK_SECONDS if has_direct else _CLOUD_PROXY_CHUNK_SECONDS
    effective_chunk_secs = initial_chunk_secs
    max_json_bytes = _MAX_DIRECT_JSON_BYTES if has_direct else _MAX_PROXY_JSON_BYTES
    total_dur = max(0.1, float(duration or 0.1))

    with TemporaryDirectory(prefix=".cloud-inpaint-", dir=output_video.parent) as scratch:
        scratch_dir = Path(scratch)
        if total_dur <= initial_chunk_secs:
            if on_progress:
                on_progress(68, "Đang trích xuất dải chữ tối ưu để gửi ProPainter Cloud…")
            extracted = extract_inpaint_strip_and_mask(
                source_video, zones, width, height, scratch_dir, stroke_aware=stroke_aware,
            )
            strip_video: Path = extracted["strip_video"]
            strip_mask: Path = extracted["strip_mask"]
            if not extracted.get("has_mask", True):
                shutil.copy2(source_video, output_video)
                return output_video
            if _estimate_proxy_json_bytes(strip_video, strip_mask) <= max_json_bytes:
                try:
                    if on_progress:
                        on_progress(74, "Đang gửi dải video lên ProPainter Cloud API…")
                    clean_strip = _submit_cloud_strip_job(
                        strip_video,
                        strip_mask,
                        extracted["strip_box"],
                        extracted["fps"],
                        scratch_dir / "clean_strip.mp4",
                        replicate_token=replicate_token,
                        runpod_key=runpod_key,
                        runpod_endpoint=runpod_endpoint,
                        cloud_auth_token=cloud_auth_token,
                        on_progress=on_progress,
                        custom_url=custom_url,
                        custom_token=custom_token,
                    )
                    if on_progress:
                        on_progress(92, "Đang tải dải nền sạch từ Cloud và ghép lại vào video…")
                    composite_clean_strip(
                        source_video, clean_strip, extracted["strip_box"], output_video, use_nvenc=use_nvenc,
                    )
                    return output_video
                except _PayloadTooLargeError:
                    if on_progress:
                        on_progress(70, "Dải video hơi lớn, tự động chia nhỏ đoạn để tránh lỗi HTTP 413…")
            if total_dur > _MIN_CLOUD_SPLIT_SECONDS * 1.2:
                effective_chunk_secs = max(_MIN_CLOUD_SPLIT_SECONDS, round(total_dur * 0.5, 2))

        ckpt_dir = Path(checkpoint_dir) if checkpoint_dir is not None else (output_video.parent / ".clean_checkpoint")
        ckpt_dir.mkdir(parents=True, exist_ok=True)
        signature = _inpaint_checkpoint_signature(
            source_video, zones, "cloud_propainter", bool(stroke_aware), "h264",
        )
        segments, resume_ts = _load_cloud_segments_checkpoint(ckpt_dir, signature)
        if resume_ts > 0.5 and on_progress:
            on_progress(
                min(90, 68 + int(22 * resume_ts / total_dur)),
                f"Khôi phục checkpoint ProPainter Cloud từ {resume_ts:.0f}/{total_dur:.0f} giây…",
            )

        strip_box = compute_strip_box(zones, width, height)
        pending_spans: list[tuple[float, float, int]] = []
        cursor = max(0.0, resume_ts)
        while cursor < total_dur - 1e-3:
            end_s = min(total_dur, cursor + effective_chunk_secs)
            pending_spans.append((cursor, end_s, 20))
            cursor = end_s

        while pending_spans:
            seg_start, seg_end, video_crf = pending_spans.pop(0)
            seg_idx = len(segments)
            chunk_work = scratch_dir / f"chunk_{seg_idx:04d}_{int(round(seg_start * 10))}"
            shutil.rmtree(chunk_work, ignore_errors=True)
            if on_progress:
                pct = min(90, 68 + int(22 * seg_start / total_dur))
                on_progress(pct, f"ProPainter Cloud · đang tách dải chữ ({seg_start:.0f}–{seg_end:.0f}/{total_dur:.0f}s)…")
            extracted = extract_inpaint_strip_and_mask(
                source_video,
                zones,
                width,
                height,
                chunk_work,
                stroke_aware=stroke_aware,
                start_sec=seg_start,
                end_sec=seg_end,
                video_crf=video_crf,
                mask_crf=22,
            )
            if extracted["frame_count"] <= 0:
                continue
            strip_video = extracted["strip_video"]
            strip_mask = extracted["strip_mask"]

            seg_name = f"cloud_seg_{seg_idx:04d}.mp4"
            seg_tmp = ckpt_dir / f"cloud_seg_{seg_idx:04d}.tmp.mp4"
            seg_final = ckpt_dir / seg_name

            if not extracted.get("has_mask", True):
                shutil.copy2(strip_video, seg_tmp)
            else:
                try:
                    if _estimate_proxy_json_bytes(strip_video, strip_mask) > max_json_bytes:
                        raise _PayloadTooLargeError("Đoạn dải video vượt ngưỡng tải lên Cloud Proxy.")
                    if on_progress:
                        pct = min(90, 68 + int(22 * seg_start / total_dur))
                        on_progress(pct, f"ProPainter Cloud · đang xử lý đoạn {seg_start:.0f}–{seg_end:.0f}/{total_dur:.0f}s…")
                    _submit_cloud_strip_job(
                        strip_video,
                        strip_mask,
                        extracted["strip_box"],
                        extracted["fps"],
                        seg_tmp,
                        replicate_token=replicate_token,
                        runpod_key=runpod_key,
                        runpod_endpoint=runpod_endpoint,
                        cloud_auth_token=cloud_auth_token,
                        on_progress=on_progress,
                        custom_url=custom_url,
                        custom_token=custom_token,
                    )
                except _PayloadTooLargeError:
                    seg_tmp.unlink(missing_ok=True)
                    span_dur = seg_end - seg_start
                    if span_dur > _MIN_CLOUD_SPLIT_SECONDS:
                        mid = round((seg_start + seg_end) * 0.5, 2)
                        pending_spans.insert(0, (mid, seg_end, video_crf))
                        pending_spans.insert(0, (seg_start, mid, video_crf))
                        if on_progress:
                            pct = min(90, 68 + int(22 * seg_start / total_dur))
                            on_progress(pct, f"Đoạn {seg_start:.0f}–{seg_end:.0f}s lớn — tự chia đôi để tránh HTTP 413…")
                        continue
                    if video_crf < 24:
                        pending_spans.insert(0, (seg_start, seg_end, 24))
                        continue
                    raise RuntimeError(
                        "Đoạn dải video vượt quá giới hạn tải lên của ProPainter Cloud. Vui lòng dùng LaMa AI HD trên máy."
                    )

            os.replace(seg_tmp, seg_final)
            segments.append({
                "index": seg_idx,
                "file": seg_name,
                "start_ts": round(float(seg_start), 3),
                "end_ts": round(float(seg_end), 3),
                "frame_count": int(extracted["frame_count"]),
            })
            _save_inpaint_checkpoint(ckpt_dir, signature, "h264", segments, total_dur)
            if on_progress:
                pct = min(91, 68 + int(23 * seg_end / total_dur))
                on_progress(pct, f"Đã lưu checkpoint ProPainter Cloud đến {seg_end:.0f}/{total_dur:.0f} giây…")

        segment_paths = [ckpt_dir / str(seg["file"]) for seg in segments if (ckpt_dir / str(seg["file"])).is_file()]
        if not segment_paths:
            raise RuntimeError("ProPainter Cloud không tạo được đoạn dải nền sạch nào.")
        full_clean_strip = scratch_dir / "clean_strip_full.mp4"
        if len(segment_paths) == 1:
            clean_strip = segment_paths[0]
        else:
            if on_progress:
                on_progress(92, f"Đang ghép {len(segment_paths)} đoạn nền sạch ProPainter Cloud…")
            _concat_strip_segments(segment_paths, full_clean_strip)
            clean_strip = full_clean_strip
        if on_progress:
            on_progress(95, "Đang ghép dải nền sạch vào toàn bộ video…")
        composite_clean_strip(
            source_video, clean_strip, strip_box, output_video, use_nvenc=use_nvenc,
        )
    return output_video
