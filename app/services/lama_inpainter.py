"""Local LaMa ONNX inpainting engine (Fourier convolutions, 512x512 FFT tiles)."""
from __future__ import annotations

import hashlib
import os
import site
import sys
import threading
import time
from pathlib import Path
from tempfile import NamedTemporaryFile
from typing import Callable
from urllib.request import Request, urlopen

import cv2
import numpy as np

from runtime_paths import get_models_dir


_MODEL_NAME = "lama_fp32.onnx"
_MODEL_COMMIT = "c3c0c9e468934d62e79c329e35d82dd09ff8c444"
_MODEL_URL = f"https://huggingface.co/Carve/LaMa-ONNX/resolve/{_MODEL_COMMIT}/{_MODEL_NAME}?download=true"
_MODEL_BYTES = 208_044_816
_MODEL_SHA256 = "1faef5301d78db7dda502fe59966957ec4b79dd64e16f03ed96913c7a4eb68d6"
_TILE_SIZE = 512
_TILE_STRIDE = 416
_SESSION_LOCK = threading.Lock()
_SESSION = None
_DLLS_PRELOADED = False
_DLL_HANDLES: list[object] = []


def _preload_cuda_dlls() -> None:
    """Register nvidia-* wheel bin folders on Windows and preload CUDA/cuDNN DLLs for ONNX Runtime."""
    global _DLLS_PRELOADED
    if _DLLS_PRELOADED:
        return
    _DLLS_PRELOADED = True
    try:
        if os.name == "nt":
            roots: list[Path] = []
            meipass = getattr(sys, "_MEIPASS", None)
            if meipass:
                roots.append(Path(meipass))
            try:
                roots.extend(Path(p) for p in site.getsitepackages())
            except Exception:
                pass
            roots.append(Path(sys.prefix) / "Lib" / "site-packages")
            seen_bins: set[str] = set()
            extra_bins: list[str] = []
            for sp in roots:
                nvidia_dir = sp / "nvidia"
                if not nvidia_dir.is_dir():
                    continue
                for bin_dir in sorted(nvidia_dir.glob("*/bin")):
                    if not bin_dir.is_dir():
                        continue
                    resolved = str(bin_dir.resolve())
                    if resolved in seen_bins:
                        continue
                    seen_bins.add(resolved)
                    extra_bins.append(resolved)
                    add_dll_dir = getattr(os, "add_dll_directory", None)
                    if add_dll_dir is not None:
                        try:
                            _DLL_HANDLES.append(add_dll_dir(resolved))
                        except OSError:
                            pass
            if extra_bins:
                cur_path = os.environ.get("PATH", "")
                os.environ["PATH"] = os.pathsep.join(extra_bins) + (os.pathsep + cur_path if cur_path else "")

        import onnxruntime as ort

        preload = getattr(ort, "preload_dlls", None)
        if callable(preload):
            preload(cuda=True, cudnn=True)
    except Exception:
        pass


def get_lama_model_path() -> Path:
    return get_models_dir() / "inpainting" / _MODEL_NAME


def _matches_weights(path: Path) -> bool:
    if not path.is_file() or path.stat().st_size != _MODEL_BYTES:
        return False
    with path.open("rb") as model:
        return hashlib.file_digest(model, "sha256").hexdigest() == _MODEL_SHA256


def is_lama_model_downloaded() -> bool:
    path = get_lama_model_path()
    return path.is_file() and path.stat().st_size == _MODEL_BYTES


def _download_weights(path: Path, on_progress: Callable[[int, str], None] | None = None) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    request = Request(_MODEL_URL, headers={"User-Agent": "ReupAI-Local-Engine"})
    total_mb = _MODEL_BYTES / (1024.0 * 1024.0)
    with NamedTemporaryFile(dir=path.parent, suffix=".part", delete=False) as destination:
        temporary = Path(destination.name)
        try:
            downloaded = 0
            last_report = 0.0
            with urlopen(request, timeout=90) as response:
                while data := response.read(1024 * 1024):
                    if downloaded + len(data) > _MODEL_BYTES:
                        raise ValueError("Unexpected LaMa model size")
                    destination.write(data)
                    downloaded += len(data)
                    now = time.monotonic()
                    if on_progress and (now - last_report >= 0.4 or downloaded == _MODEL_BYTES):
                        pct = int(round((downloaded / _MODEL_BYTES) * 100))
                        dl_mb = downloaded / (1024.0 * 1024.0)
                        prog = 62 + int(round(3 * (downloaded / _MODEL_BYTES)))
                        on_progress(prog, f"Đang tải mô hình LaMa AI HD ({pct}% · {dl_mb:.0f}/{total_mb:.0f} MB)…")
                        last_report = now
            destination.close()
            if not _matches_weights(temporary):
                raise ValueError("LaMa model checksum mismatch")
            temporary.replace(path)
        finally:
            destination.close()
            temporary.unlink(missing_ok=True)


def has_cuda_provider() -> bool:
    """Return True when ONNX Runtime exposes CUDAExecutionProvider (safe for LaMa FFC)."""
    try:
        _preload_cuda_dlls()
        import onnxruntime as ort

        return "CUDAExecutionProvider" in set(ort.get_available_providers())
    except Exception:
        return False


def _create_lama_ort_session(path: Path, *, allow_gpu: bool = True):
    """Create an ONNX Runtime session for LaMa, skipping DirectML (unstable on FFC MatMul)."""
    _preload_cuda_dlls()
    import onnxruntime as ort

    available = set(ort.get_available_providers())
    if allow_gpu and "CUDAExecutionProvider" in available:
        cuda_opts = {
            "arena_extend_strategy": "kSameAsRequested",
            "cudnn_conv_algo_search": "HEURISTIC",
            "do_copy_in_default_stream": 1,
        }
        for cuda_entry in (("CUDAExecutionProvider", cuda_opts), "CUDAExecutionProvider"):
            try:
                gpu_opts = ort.SessionOptions()
                gpu_opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
                gpu_opts.intra_op_num_threads = max(1, min(4, os.cpu_count() or 2))
                gpu_opts.inter_op_num_threads = 1
                return ort.InferenceSession(
                    str(path),
                    sess_options=gpu_opts,
                    providers=[cuda_entry, "CPUExecutionProvider"],
                )
            except Exception:
                continue

    cpu_opts = ort.SessionOptions()
    cpu_opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
    cpu_opts.intra_op_num_threads = max(2, min(8, os.cpu_count() or 4))
    cpu_opts.inter_op_num_threads = 1
    return ort.InferenceSession(str(path), sess_options=cpu_opts, providers=["CPUExecutionProvider"])


def load_lama_model(on_progress: Callable[[int, str], None] | None = None):
    global _SESSION

    with _SESSION_LOCK:
        if _SESSION is not None:
            return _SESSION
        try:
            path = get_lama_model_path()
            if not _matches_weights(path):
                if on_progress:
                    on_progress(62, "Đang tải mô hình LaMa AI HD (198 MB, chỉ tải 1 lần)…")
                _download_weights(path, on_progress=on_progress)
            if on_progress:
                on_progress(65, "Đang nạp mô hình LaMa AI HD…")
            _SESSION = _create_lama_ort_session(path)
        except Exception as error:
            raise RuntimeError(
                "Không nạp được mô hình LaMa AI HD. Kiểm tra kết nối mạng để tải mô hình rồi thử lại."
            ) from error
        return _SESSION


def _run_lama_512(session, patch_rgb: np.ndarray, patch_mask: np.ndarray) -> np.ndarray:
    """Run LaMa ONNX on an arbitrary patch by reflect-padding <=512 or resizing >512."""
    h, w = patch_rgb.shape[:2]
    if h <= _TILE_SIZE and w <= _TILE_SIZE:
        pad_h = _TILE_SIZE - h
        pad_w = _TILE_SIZE - w
        if pad_h > 0 or pad_w > 0:
            border_mode = cv2.BORDER_REFLECT_101 if min(h, w) >= 2 else cv2.BORDER_REPLICATE
            work_rgb = cv2.copyMakeBorder(patch_rgb, 0, pad_h, 0, pad_w, border_mode)
            work_mask = cv2.copyMakeBorder(patch_mask, 0, pad_h, 0, pad_w, cv2.BORDER_CONSTANT, value=0)
        else:
            work_rgb = patch_rgb
            work_mask = patch_mask
        resized = False
    else:
        work_rgb = cv2.resize(patch_rgb, (_TILE_SIZE, _TILE_SIZE), interpolation=cv2.INTER_AREA)
        work_mask = cv2.resize(patch_mask, (_TILE_SIZE, _TILE_SIZE), interpolation=cv2.INTER_NEAREST)
        resized = True

    image_tensor = np.ascontiguousarray(
        (work_rgb.astype(np.float32) / 255.0).transpose(2, 0, 1)[None],
        dtype=np.float32,
    )
    mask_tensor = np.ascontiguousarray(
        (work_mask > 0).astype(np.float32)[None, None],
        dtype=np.float32,
    )
    global _SESSION
    feeds = {"image": image_tensor, "mask": mask_tensor}
    is_real_ort = type(session).__module__.startswith("onnxruntime")
    active_session = session
    if is_real_ort and _SESSION is not None and _SESSION is not session:
        if _SESSION.get_providers() == ["CPUExecutionProvider"]:
            active_session = _SESSION

    try:
        outputs = active_session.run(None, feeds)
    except Exception:
        if is_real_ort and active_session.get_providers() != ["CPUExecutionProvider"]:
            with _SESSION_LOCK:
                if _SESSION is None or _SESSION.get_providers() != ["CPUExecutionProvider"]:
                    _SESSION = _create_lama_ort_session(get_lama_model_path(), allow_gpu=False)
                active_session = _SESSION
            outputs = active_session.run(None, feeds)
        else:
            raise
    raw = outputs[0]
    if raw.ndim == 4:
        raw = raw[0]
    out_hwc = np.ascontiguousarray(raw.transpose(1, 2, 0), dtype=np.float32)
    finite_vals = out_hwc[np.isfinite(out_hwc)]
    max_val = float(finite_vals.max()) if finite_vals.size else 0.0
    if max_val <= 1.5:
        out_hwc = out_hwc * 255.0
    out_u8 = np.clip(np.rint(np.nan_to_num(out_hwc, nan=0.0)), 0, 255).astype(np.uint8)
    if resized:
        return cv2.resize(out_u8, (w, h), interpolation=cv2.INTER_LINEAR)
    return np.ascontiguousarray(out_u8[:h, :w])


def _tile_starts(start: int, end: int, limit: int, tile: int = _TILE_SIZE, stride: int = _TILE_STRIDE) -> list[int]:
    """Compute tile start coordinates covering [start, end) without exceeding [0, limit]."""
    span = end - start
    if limit <= tile or span <= tile:
        win = min(tile, limit)
        center = (start + end) // 2
        tx = max(0, min(limit - win, center - win // 2))
        if start < tx:
            tx = max(0, start)
        elif end > tx + win:
            tx = min(limit - win, end - win)
        return [max(0, tx)]

    positions: list[int] = []
    pos = max(0, min(limit - tile, start))
    while True:
        positions.append(pos)
        if pos + tile >= end or pos + tile >= limit:
            break
        nxt = min(pos + stride, limit - tile)
        if nxt <= pos:
            break
        pos = nxt
    return positions


def _tile_blend_weights(h: int, w: int, overlap: int = _TILE_SIZE - _TILE_STRIDE) -> np.ndarray:
    """Create smooth 2D blending weights for overlapping 512x512 LaMa tiles."""
    ramp = max(1, min(overlap // 2, min(h, w) // 4))
    wy = np.ones((h,), dtype=np.float32)
    wx = np.ones((w,), dtype=np.float32)
    if ramp > 1:
        edge = np.linspace(0.1, 1.0, ramp, dtype=np.float32)
        wy[:ramp] = np.minimum(wy[:ramp], edge)
        wy[-ramp:] = np.minimum(wy[-ramp:], edge[::-1])
        wx[:ramp] = np.minimum(wx[:ramp], edge)
        wx[-ramp:] = np.minimum(wx[-ramp:], edge[::-1])
    return wy[:, None] * wx[None, :]


def reconstruct_rgb_lama(session, frame: np.ndarray, erase_mask: np.ndarray) -> np.ndarray:
    """Return an RGB reconstruction using LaMa ONNX (1.0=erase, 0.0=known)."""
    from services.migan import _split_mask_clusters

    height, width = frame.shape[:2]
    clusters = _split_mask_clusters(erase_mask)
    if not clusters:
        return frame.copy()

    result = frame.copy()
    for x1, y1, x2, y2 in clusters:
        bw = x2 - x1
        bh = y2 - y1
        if bw <= _TILE_SIZE and bh <= _TILE_SIZE:
            win_w = min(_TILE_SIZE, width)
            win_h = min(_TILE_SIZE, height)
            wx1 = max(0, min(width - win_w, (x1 + x2) // 2 - win_w // 2))
            wy1 = max(0, min(height - win_h, (y1 + y2) // 2 - win_h // 2))
            if x1 < wx1:
                wx1 = max(0, x1)
            elif x2 > wx1 + win_w:
                wx1 = max(0, x2 - win_w)
            if y1 < wy1:
                wy1 = max(0, y1)
            elif y2 > wy1 + win_h:
                wy1 = max(0, y2 - win_h)
            wx2 = wx1 + win_w
            wy2 = wy1 + win_h
            sub_frame = frame[wy1:wy2, wx1:wx2]
            sub_mask = erase_mask[wy1:wy2, wx1:wx2]
            repaired_patch = _run_lama_512(session, sub_frame, sub_mask)
            missing = sub_mask > 0
            result[wy1:wy2, wx1:wx2][missing] = repaired_patch[missing]
            continue

        # Large cluster (>512px wide/tall): tile with smooth 96px overlap across context box
        ctx_pad = 48
        bx1 = max(0, x1 - ctx_pad)
        by1 = max(0, y1 - ctx_pad)
        bx2 = min(width, x2 + ctx_pad)
        by2 = min(height, y2 + ctx_pad)
        xs = _tile_starts(bx1, bx2, width)
        ys = _tile_starts(by1, by2, height)

        acc = np.zeros((height, width, 3), dtype=np.float32)
        w_acc = np.zeros((height, width, 1), dtype=np.float32)
        win_w = min(_TILE_SIZE, width)
        win_h = min(_TILE_SIZE, height)
        for ty in ys:
            for tx in xs:
                ty2 = ty + win_h
                tx2 = tx + win_w
                sub_frame = frame[ty:ty2, tx:tx2]
                sub_mask = erase_mask[ty:ty2, tx:tx2]
                if not np.any(sub_mask):
                    continue
                pred_tile = _run_lama_512(session, sub_frame, sub_mask).astype(np.float32)
                weights = _tile_blend_weights(win_h, win_w)[:, :, None]
                acc[ty:ty2, tx:tx2] += pred_tile * weights
                w_acc[ty:ty2, tx:tx2] += weights

        cluster_mask = np.zeros((height, width), dtype=bool)
        cluster_mask[y1:y2, x1:x2] = erase_mask[y1:y2, x1:x2] > 0
        valid = cluster_mask & (w_acc[:, :, 0] > 0)
        if np.any(valid):
            blended = np.clip(np.rint(acc[valid] / w_acc[valid]), 0, 255).astype(np.uint8)
            result[valid] = blended
    return result
