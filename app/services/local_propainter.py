"""Local ProPainter GPU runner using a standalone Python CUDA environment.

Runs ProPainter only on cropped subtitle/watermark strips (15s checkpointed
segments) so 4 GB VRAM GPUs (e.g. RTX 3050) can execute ProPainter locally
without bundling PyTorch into the customer ReupAI installer.
"""
from __future__ import annotations

import os
import shutil
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Callable

from runtime_paths import get_models_dir, get_runtime_root


def resolve_local_propainter_paths() -> tuple[Path | None, Path | None]:
    """Return (python_exe, propainter_repo_dir) if configured/installed locally."""
    runtime_root = get_runtime_root()
    repo_candidates: list[Path] = []
    env_repo = (os.getenv("PROPAINTER_LOCAL_DIR") or os.getenv("REUP_PROPAINTER_DIR") or "").strip()
    if env_repo:
        repo_candidates.append(Path(env_repo).expanduser())
    repo_candidates.extend([
        get_models_dir() / "ProPainter",
        runtime_root / "ProPainter",
        Path(r"D:\ReupAI-Data\models\ProPainter"),
    ])

    repo_dir = next(
        (p for p in repo_candidates if (p / "inference_propainter.py").is_file()),
        None,
    )

    py_candidates: list[Path] = []
    env_py = (os.getenv("PROPAINTER_PYTHON") or "").strip()
    if env_py:
        py_candidates.append(Path(env_py).expanduser())
    py_candidates.extend([
        runtime_root / "propainter-venv" / "Scripts" / "python.exe",
        runtime_root / "propainter-venv" / "bin" / "python",
        Path(r"D:\ReupAI-Data\propainter-venv\Scripts\python.exe"),
    ])
    if not getattr(sys, "frozen", False):
        py_candidates.append(Path(sys.executable))

    py_exe = next((p for p in py_candidates if p.is_file()), None)
    return py_exe, repo_dir


def is_local_propainter_available() -> tuple[bool, str]:
    """Return (available, detail) for local ProPainter GPU execution."""
    py_exe, repo_dir = resolve_local_propainter_paths()
    if repo_dir is None:
        return False, "Chưa cài mã nguồn/weights ProPainter cục bộ."
    if py_exe is None:
        return False, "Chưa cài môi trường Python PyTorch CUDA cho ProPainter."
    weights_dir = repo_dir / "weights"
    required_weights = ("ProPainter.pth", "raft-things.pth", "recurrent_flow_completion.pth")
    missing = [w for w in required_weights if not (weights_dir / w).is_file()]
    if missing:
        return False, f"Thiếu weights ProPainter: {', '.join(missing)}."
    return True, f"ProPainter Local GPU ({py_exe.parent.parent.name})"


def _run_propainter_strip_inference(
    py_exe: Path,
    repo_dir: Path,
    strip_video: Path,
    strip_mask: Path,
    output_mp4: Path,
    *,
    width: int,
    height: int,
    fp16: bool = True,
) -> Path:
    """Invoke inference_propainter.py on a single cropped strip + mask video."""
    creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0
    with TemporaryDirectory(prefix="reup_pp_local_") as run_tmp:
        out_root = Path(run_tmp) / "results"
        cmd = [
            str(py_exe),
            str(repo_dir / "inference_propainter.py"),
            "--video", str(strip_video),
            "--mask", str(strip_mask),
            "--output", str(out_root),
            "--width", str(max(16, int(width) & ~7)),
            "--height", str(max(16, int(height) & ~7)),
            "--subvideo_length", "40",
            "--neighbor_length", "8",
            "--ref_stride", "10",
            "--raft_iter", "12",
            "--save_fps", "30",
        ]
        if fp16:
            cmd.append("--fp16")

        proc = subprocess.run(
            cmd,
            cwd=str(repo_dir),
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=600,
            creationflags=creationflags,
        )
        if proc.returncode != 0:
            err_tail = (proc.stderr or proc.stdout or "").strip()[-400:]
            raise RuntimeError(f"ProPainter Local thất bại (exit {proc.returncode}): {err_tail}")

        candidates = sorted(out_root.rglob("inpaint_out.mp4"))
        if not candidates or not candidates[0].is_file():
            candidates = sorted(out_root.rglob("*.mp4"))
        if not candidates or not candidates[0].is_file():
            raise RuntimeError("ProPainter Local không tạo ra file inpaint_out.mp4.")
        output_mp4.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(candidates[0], output_mp4)
        return output_mp4


def render_local_propainter_video(
    source_video: Path,
    output_video: Path,
    zones: list[dict],
    *,
    width: int,
    height: int,
    duration: float,
    use_nvenc: bool = False,
    stroke_aware: bool = True,
    checkpoint_dir: Path | None = None,
    segment_seconds: float = 15.0,
    on_progress: Callable[[int, str], None] | None = None,
) -> Path:
    """Inpaint subtitle/watermark strips locally on GPU with 15s segment checkpoints."""
    from services.cloud_inpainter import (
        _concat_strip_segments,
        _load_inpaint_checkpoint,
        _save_inpaint_checkpoint,
        composite_clean_strip,
        compute_strip_box,
        extract_inpaint_strip_and_mask,
    )

    ok, detail = is_local_propainter_available()
    if not ok:
        raise RuntimeError(detail)
    py_exe, repo_dir = resolve_local_propainter_paths()
    assert py_exe is not None and repo_dir is not None

    strip_box = compute_strip_box(zones, width, height)
    sx, sy, sw, sh = strip_box
    total_dur = max(0.1, float(duration or 0.1))
    seg_len = max(4.0, float(segment_seconds or 15.0))
    ckpt_dir = Path(checkpoint_dir) if checkpoint_dir is not None else output_video.with_name(".propainter_local_ckpt")
    ckpt_dir.mkdir(parents=True, exist_ok=True)

    signature = f"local_pp_v1|{source_video.name}|{width}x{height}|{sx},{sy},{sw},{sh}|{bool(stroke_aware)}"
    segments, resume_ts = _load_inpaint_checkpoint(ckpt_dir, signature)
    if resume_ts > 0.0 and on_progress:
        pct = min(90, 66 + int(24 * resume_ts / total_dur))
        on_progress(pct, f"Khôi phục checkpoint ProPainter Local (RTX CUDA) từ {resume_ts:.0f}/{total_dur:.0f}s…")

    pending_spans: list[tuple[float, float]] = []
    cur_t = float(resume_ts)
    while cur_t < total_dur - 0.05:
        end_t = min(total_dur, round(cur_t + seg_len, 3))
        if end_t - cur_t < 0.15 and pending_spans:
            prev_s, _ = pending_spans.pop()
            pending_spans.append((prev_s, total_dur))
            break
        pending_spans.append((cur_t, end_t))
        cur_t = end_t

    with TemporaryDirectory(prefix="reup_local_pp_work_") as tmp_root:
        scratch = Path(tmp_root)
        while pending_spans:
            seg_start, seg_end = pending_spans.pop(0)
            seg_idx = len(segments)
            seg_work = scratch / f"seg_{seg_idx:04d}"
            seg_work.mkdir(parents=True, exist_ok=True)
            extracted = extract_inpaint_strip_and_mask(
                source_video,
                zones,
                width,
                height,
                seg_work,
                stroke_aware=stroke_aware,
                start_sec=seg_start,
                end_sec=seg_end,
            )
            seg_name = f"local_pp_seg_{seg_idx:04d}.mp4"
            seg_tmp = ckpt_dir / f"local_pp_seg_{seg_idx:04d}.tmp.mp4"
            seg_final = ckpt_dir / seg_name

            if not extracted.get("has_mask", True):
                shutil.copy2(extracted["strip_video"], seg_tmp)
            else:
                if on_progress:
                    pct = min(90, 66 + int(24 * seg_start / total_dur))
                    on_progress(pct, f"ProPainter Local (RTX CUDA) · {seg_start:.0f}–{seg_end:.0f}/{total_dur:.0f}s…")
                _run_propainter_strip_inference(
                    py_exe,
                    repo_dir,
                    extracted["strip_video"],
                    extracted["strip_mask"],
                    seg_tmp,
                    width=sw,
                    height=sh,
                    fp16=True,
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
                pct = min(91, 66 + int(25 * seg_end / total_dur))
                on_progress(pct, f"Đã lưu checkpoint ProPainter Local đến {seg_end:.0f}/{total_dur:.0f} giây…")

        segment_paths = [ckpt_dir / str(seg["file"]) for seg in segments if (ckpt_dir / str(seg["file"])).is_file()]
        if not segment_paths:
            raise RuntimeError("ProPainter Local không tạo được đoạn nền sạch nào.")
        full_strip = scratch / "local_clean_strip_full.mp4"
        if len(segment_paths) == 1:
            clean_strip = segment_paths[0]
        else:
            if on_progress:
                on_progress(92, f"Đang ghép {len(segment_paths)} đoạn nền sạch ProPainter Local…")
            _concat_strip_segments(segment_paths, full_strip)
            clean_strip = full_strip

        if on_progress:
            on_progress(95, "Đang ghép dải nền sạch vào video gốc…")
        composite_clean_strip(source_video, clean_strip, strip_box, output_video, use_nvenc=use_nvenc)
    return output_video
