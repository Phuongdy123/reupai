"""Local LaMa ONNX inpainting engine (Fourier convolutions, 512x512 FFT tiles)."""
from __future__ import annotations

import gc
import hashlib
import os
import re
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
_LAMA_MAX_BATCH = 4
_SESSION_LOCK = threading.Lock()
_SESSION = None
_DLLS_PRELOADED = False
_DLL_HANDLES: list[object] = []
_DIGEST_CACHE: dict[tuple[str, int, int], str] = {}
_BATCH_UNSUPPORTED_SESSIONS: set[int] = set()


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


def _file_sha256_prefix(path: Path) -> str | None:
    if not path.is_file():
        return None
    st = path.stat()
    key = (os.fspath(path), int(st.st_size), int(st.st_mtime_ns))
    cached = _DIGEST_CACHE.get(key)
    if cached is not None:
        return cached
    with path.open("rb") as fh:
        digest = hashlib.file_digest(fh, "sha256").hexdigest()[:16]
    _DIGEST_CACHE[key] = digest
    return digest


def _get_ort_cache_path(path: Path, ort_version: str, ep_tag: str) -> Path | None:
    try:
        sha16 = _file_sha256_prefix(path)
        if not sha16:
            return None
        safe_ver = re.sub(r"[^A-Za-z0-9._-]+", "_", str(ort_version or "unknown")).strip("._") or "unknown"
        return get_models_dir() / "inpainting" / ".ort_cache" / f"{sha16}.{safe_ver}.{ep_tag}.opt.onnx"
    except Exception:
        return None


def _session_has_cuda(session) -> bool:
    if not hasattr(session, "get_providers"):
        return False
    try:
        provs = session.get_providers()
    except Exception:
        return False
    if not isinstance(provs, (list, tuple, set)):
        # Mock sessions in unit tests do not return concrete provider sequences.
        return True
    return "CUDAExecutionProvider" in provs


def _create_session_with_cache(
    ort,
    path: Path,
    *,
    providers: list,
    ep_tag: str,
    intra_threads: int,
):
    ort_version = getattr(ort, "__version__", "unknown")
    cache_path = _get_ort_cache_path(path, ort_version, ep_tag)

    def _build_opts(level, opt_file: Path | None = None):
        opts = ort.SessionOptions()
        opts.graph_optimization_level = level
        opts.intra_op_num_threads = intra_threads
        opts.inter_op_num_threads = 1
        if opt_file is not None:
            opts.optimized_model_filepath = str(opt_file)
        return opts

    if cache_path is not None:
        try:
            if cache_path.is_file() and cache_path.stat().st_size > 0:
                cached_opts = _build_opts(ort.GraphOptimizationLevel.ORT_DISABLE_ALL)
                session = ort.InferenceSession(str(cache_path), sess_options=cached_opts, providers=providers)
                if ep_tag != "cuda" or _session_has_cuda(session):
                    return session
                # Cached CUDA graph silently fell back to CPU; do not use it as a CUDA session.
                raise RuntimeError("Cached CUDA graph fell back to CPU")
        except Exception:
            try:
                cache_path.unlink(missing_ok=True)
            except OSError:
                pass

        tmp_opt: Path | None = None
        try:
            cache_path.parent.mkdir(parents=True, exist_ok=True)
            tmp_opt = cache_path.parent / f".{cache_path.name}.{os.getpid()}.{threading.get_ident()}.tmp.onnx"
            tmp_opt.unlink(missing_ok=True)
            opt_opts = _build_opts(ort.GraphOptimizationLevel.ORT_ENABLE_ALL, opt_file=tmp_opt)
            session = ort.InferenceSession(str(path), sess_options=opt_opts, providers=providers)
            if ep_tag == "cuda" and not _session_has_cuda(session):
                raise RuntimeError("CUDAExecutionProvider inactive for CUDA session")
            if tmp_opt.is_file() and tmp_opt.stat().st_size > 0:
                os.replace(tmp_opt, cache_path)
            return session
        except Exception as err:
            if ep_tag == "cuda" and "CUDAExecutionProvider" in str(err):
                raise
            # Fall back cleanly to direct uncached session load if cache save/load fails.
        finally:
            if tmp_opt is not None:
                try:
                    tmp_opt.unlink(missing_ok=True)
                except OSError:
                    pass

    direct_opts = _build_opts(ort.GraphOptimizationLevel.ORT_ENABLE_ALL)
    session = ort.InferenceSession(str(path), sess_options=direct_opts, providers=providers)
    if ep_tag == "cuda" and not _session_has_cuda(session):
        raise RuntimeError("CUDAExecutionProvider inactive")
    return session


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
        gpu_threads = max(1, min(4, os.cpu_count() or 2))
        for cuda_entry in (("CUDAExecutionProvider", cuda_opts), "CUDAExecutionProvider"):
            try:
                return _create_session_with_cache(
                    ort,
                    path,
                    providers=[cuda_entry, "CPUExecutionProvider"],
                    ep_tag="cuda",
                    intra_threads=gpu_threads,
                )
            except Exception:
                continue

    cpu_threads = max(2, min(8, os.cpu_count() or 4))
    return _create_session_with_cache(
        ort,
        path,
        providers=["CPUExecutionProvider"],
        ep_tag="cpu",
        intra_threads=cpu_threads,
    )


def release_lama_model() -> None:
    """Release the cached LaMa ONNX session so CUDA/CPU memory can be reclaimed."""
    global _SESSION
    with _SESSION_LOCK:
        sess = _SESSION
        _SESSION = None
        if sess is not None:
            _BATCH_UNSUPPORTED_SESSIONS.discard(id(sess))
    if sess is not None:
        del sess
        gc.collect()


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


def _prepare_lama_512_inputs(
    patch_rgb: np.ndarray, patch_mask: np.ndarray,
) -> tuple[np.ndarray, np.ndarray, int, int, bool]:
    """Prepare normalized (3, 512, 512) image and (1, 512, 512) mask tensors for LaMa."""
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

    image_chw = np.ascontiguousarray(
        (work_rgb.astype(np.float32) / 255.0).transpose(2, 0, 1),
        dtype=np.float32,
    )
    mask_chw = np.ascontiguousarray(
        (work_mask > 0).astype(np.float32)[None],
        dtype=np.float32,
    )
    return image_chw, mask_chw, h, w, resized


def _decode_lama_512_output(raw: np.ndarray, h: int, w: int, resized: bool) -> np.ndarray:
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


def _run_lama_512(session, patch_rgb: np.ndarray, patch_mask: np.ndarray) -> np.ndarray:
    """Run LaMa ONNX on an arbitrary patch by reflect-padding <=512 or resizing >512."""
    image_chw, mask_chw, h, w, resized = _prepare_lama_512_inputs(patch_rgb, patch_mask)
    image_tensor = np.ascontiguousarray(image_chw[None], dtype=np.float32)
    mask_tensor = np.ascontiguousarray(mask_chw[None], dtype=np.float32)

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
    return _decode_lama_512_output(outputs[0], h, w, resized)


def _run_lama_512_batch(
    session,
    patches: list[tuple[np.ndarray, np.ndarray]],
    *,
    max_batch: int = _LAMA_MAX_BATCH,
) -> list[np.ndarray]:
    """Micro-batch 512x512 LaMa tiles on real ORT CUDA sessions, keeping single calls on CPU/mock."""
    if not patches:
        return []
    is_real_ort = type(session).__module__.startswith("onnxruntime")
    is_cuda = (
        is_real_ort
        and hasattr(session, "get_providers")
        and ("CUDAExecutionProvider" in session.get_providers())
    )
    if not is_cuda or len(patches) <= 1:
        return [_run_lama_512(session, rgb, msk) for rgb, msk in patches]

    global _SESSION
    active_session = session
    if _SESSION is not None and _SESSION is not session:
        if _SESSION.get_providers() == ["CPUExecutionProvider"]:
            active_session = _SESSION
            return [_run_lama_512(active_session, rgb, msk) for rgb, msk in patches]

    if id(active_session) in _BATCH_UNSUPPORTED_SESSIONS:
        return [_run_lama_512(active_session, rgb, msk) for rgb, msk in patches]

    results: list[np.ndarray] = []
    batch_limit = max(1, int(max_batch))
    for start in range(0, len(patches), batch_limit):
        chunk = patches[start:start + batch_limit]
        if len(chunk) == 1 or id(active_session) in _BATCH_UNSUPPORTED_SESSIONS:
            for rgb, msk in chunk:
                results.append(_run_lama_512(active_session, rgb, msk))
            continue
        prepared = [_prepare_lama_512_inputs(rgb, msk) for rgb, msk in chunk]
        image_batch = np.ascontiguousarray(np.stack([p[0] for p in prepared], axis=0), dtype=np.float32)
        mask_batch = np.ascontiguousarray(np.stack([p[1] for p in prepared], axis=0), dtype=np.float32)
        try:
            outputs = active_session.run(None, {"image": image_batch, "mask": mask_batch})
            raw_batch = outputs[0]
            if raw_batch.ndim != 4 or raw_batch.shape[0] != len(chunk):
                raise RuntimeError("Unexpected batched LaMa output shape")
            for idx, (_img, _msk, h, w, resized) in enumerate(prepared):
                results.append(_decode_lama_512_output(raw_batch[idx], h, w, resized))
        except Exception:
            # Remember if this model graph lacks dynamic-batch support so we avoid retrying batch>1.
            _BATCH_UNSUPPORTED_SESSIONS.add(id(active_session))
            for rgb, msk in chunk:
                results.append(_run_lama_512(active_session, rgb, msk))
    return results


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


def reconstruct_rgb_lama(
    session,
    frame: np.ndarray,
    erase_mask: np.ndarray,
    *,
    clusters: list[tuple[int, int, int, int]] | None = None,
) -> np.ndarray:
    """Return an RGB reconstruction using LaMa ONNX (1.0=erase, 0.0=known)."""
    from services.migan import _split_mask_clusters

    height, width = frame.shape[:2]
    if clusters is None:
        clusters = _split_mask_clusters(erase_mask)
    if not clusters:
        return frame.copy()

    result = frame.copy()
    small_jobs: list[tuple[int, int, int, int, np.ndarray, np.ndarray]] = []
    large_clusters: list[tuple[int, int, int, int]] = []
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
            small_jobs.append((wx1, wy1, wx2, wy2, sub_frame, sub_mask))
        else:
            large_clusters.append((x1, y1, x2, y2))

    if small_jobs:
        small_preds = _run_lama_512_batch(
            session,
            [(sf, sm) for _wx1, _wy1, _wx2, _wy2, sf, sm in small_jobs],
        )
        for (wx1, wy1, wx2, wy2, _sf, sub_mask), repaired_patch in zip(small_jobs, small_preds):
            missing = sub_mask > 0
            result[wy1:wy2, wx1:wx2][missing] = repaired_patch[missing]

    for x1, y1, x2, y2 in large_clusters:
        # Large cluster (>512px wide/tall): tile with smooth 96px overlap across context box
        ctx_pad = 48
        bx1 = max(0, x1 - ctx_pad)
        by1 = max(0, y1 - ctx_pad)
        bx2 = min(width, x2 + ctx_pad)
        by2 = min(height, y2 + ctx_pad)
        xs = _tile_starts(bx1, bx2, width)
        ys = _tile_starts(by1, by2, height)

        win_w = min(_TILE_SIZE, width)
        win_h = min(_TILE_SIZE, height)
        tile_jobs: list[tuple[int, int, int, int, np.ndarray, np.ndarray]] = []
        for ty in ys:
            for tx in xs:
                ty2 = ty + win_h
                tx2 = tx + win_w
                sub_frame = frame[ty:ty2, tx:tx2]
                sub_mask = erase_mask[ty:ty2, tx:tx2]
                if not np.any(sub_mask):
                    continue
                tile_jobs.append((ty, ty2, tx, tx2, sub_frame, sub_mask))

        if not tile_jobs:
            continue
        tile_preds = _run_lama_512_batch(
            session,
            [(sf, sm) for _ty, _ty2, _tx, _tx2, sf, sm in tile_jobs],
        )
        oy1 = min(y1, min(t[0] for t in tile_jobs))
        oy2 = max(y2, max(t[1] for t in tile_jobs))
        ox1 = min(x1, min(t[2] for t in tile_jobs))
        ox2 = max(x2, max(t[3] for t in tile_jobs))
        acc = np.zeros((oy2 - oy1, ox2 - ox1, 3), dtype=np.float32)
        w_acc = np.zeros((oy2 - oy1, ox2 - ox1, 1), dtype=np.float32)
        weights = _tile_blend_weights(win_h, win_w)[:, :, None]
        for (ty, ty2, tx, tx2, _sf, _sm), pred_u8 in zip(tile_jobs, tile_preds):
            acc[ty - oy1:ty2 - oy1, tx - ox1:tx2 - ox1] += pred_u8.astype(np.float32) * weights
            w_acc[ty - oy1:ty2 - oy1, tx - ox1:tx2 - ox1] += weights

        cluster_sub_mask = erase_mask[y1:y2, x1:x2] > 0
        acc_sub = acc[y1 - oy1:y2 - oy1, x1 - ox1:x2 - ox1]
        w_sub = w_acc[y1 - oy1:y2 - oy1, x1 - ox1:x2 - ox1]
        valid = cluster_sub_mask & (w_sub[:, :, 0] > 0)
        if np.any(valid):
            blended = np.clip(np.rint(acc_sub[valid] / w_sub[valid]), 0, 255).astype(np.uint8)
            result[y1:y2, x1:x2][valid] = blended
    return result
