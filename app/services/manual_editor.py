"""CapCut-style Manual Video Editor FFmpeg render engine and async job manager."""

from __future__ import annotations

import base64
import hashlib
import json
import math
import os
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import threading
import time
import uuid
from pathlib import Path
from typing import Any

from runtime_paths import get_temp_dir


def _find_binary(name: str) -> str:
    if getattr(sys, "frozen", False):
        exe_name = f"{name}.exe" if os.name == "nt" else name
        bundled = Path(getattr(sys, "_MEIPASS", Path(sys.executable).parent)) / "bin" / exe_name
        if bundled.is_file():
            return str(bundled)
    found = shutil.which(name)
    return found or name


def probe_video_info(video_path: Path) -> dict[str, Any]:
    """Probe width, height, duration, fps, and audio stream presence with ffprobe."""
    ffprobe = _find_binary("ffprobe")
    cmd = [
        ffprobe,
        "-v", "error",
        "-print_format", "json",
        "-show_format",
        "-show_streams",
        str(video_path),
    ]
    proc = subprocess.run(
        cmd,
        capture_output=True,
        text=True,
        timeout=15,
        check=False,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    width, height, duration, fps = 1280, 720, 0.0, 30.0
    has_audio = False
    if proc.returncode == 0 and proc.stdout.strip():
        try:
            data = json.loads(proc.stdout)
            fmt = data.get("format") or {}
            duration = float(fmt.get("duration") or 0.0)
            for st in data.get("streams") or []:
                codec_type = st.get("codec_type")
                if codec_type == "video":
                    width = int(st.get("width") or width)
                    height = int(st.get("height") or height)
                    if duration <= 0:
                        duration = float(st.get("duration") or 0.0)
                    r_fps = str(st.get("avg_frame_rate") or st.get("r_frame_rate") or "30/1")
                    if "/" in r_fps:
                        num, den = r_fps.split("/", 1)
                        if float(den or 0) > 0:
                            parsed_fps = float(num) / float(den)
                            if 5 <= parsed_fps <= 120:
                                fps = round(parsed_fps, 3)
                elif codec_type == "audio":
                    has_audio = True
        except Exception:
            pass
    return {
        "width": max(2, width - (width % 2)),
        "height": max(2, height - (height % 2)),
        "duration": max(0.0, round(duration, 3)),
        "fps": fps,
        "has_audio": has_audio,
    }


def _even(n: float, minimum: int = 2) -> int:
    val = max(minimum, int(round(n)))
    return val if val % 2 == 0 else val + 1


SHORTS_SLOTS = (608, 1080, 1352)


def shorts_slot_filter(height: int, fit: bool = False) -> str:
    """Use the same crop for a Studio still and the moving video in the centre."""
    if height not in SHORTS_SLOTS:
        raise ValueError("Chiều cao khung video không hợp lệ.")
    if fit:
        return (f"scale=1080:{height}:force_original_aspect_ratio=decrease:force_divisible_by=2,"
                f"pad=1080:{height}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1")
    return f"scale=1080:{height}:force_original_aspect_ratio=increase,crop=1080:{height},setsar=1"


def _resolve_target_dimensions(src_w: int, src_h: int, aspect_ratio: str, resolution: str) -> tuple[int, int]:
    ratio = str(aspect_ratio or "original").strip().lower()
    res = str(resolution or "original").strip().lower()

    base_short = 720 if res == "720p" else 1080 if res == "1080p" else 2160 if res == "4k" else 0
    if ratio == "16:9":
        h = base_short or (1080 if max(src_w, src_h) >= 1080 else 720)
        return _even(h * 16 / 9), _even(h)
    if ratio == "9:16":
        w = base_short or (1080 if max(src_w, src_h) >= 1080 else 720)
        return _even(w), _even(w * 16 / 9)
    if ratio == "1:1":
        side = base_short or min(1080, max(720, min(src_w, src_h)))
        return _even(side), _even(side)
    if ratio == "4:5":
        w = base_short or 1080
        return _even(w), _even(w * 5 / 4)

    # original aspect ratio
    if base_short > 0 and min(src_w, src_h) > 0:
        scale = base_short / float(min(src_w, src_h))
        return _even(src_w * scale), _even(src_h * scale)
    return _even(src_w), _even(src_h)


def _build_atempo_chain(speed: float) -> str:
    s = max(0.25, min(4.0, float(speed)))
    if abs(s - 1.0) < 0.005:
        return "anull"
    parts: list[str] = []
    cur = s
    while cur > 2.0 + 1e-6:
        parts.append("atempo=2.0")
        cur /= 2.0
    while cur < 0.5 - 1e-6:
        parts.append("atempo=0.5")
        cur /= 0.5
    parts.append(f"atempo={cur:.4f}")
    return ",".join(parts)


def _css_hex_to_ass_bgr(hex_color: str, alpha: float = 1.0) -> str:
    raw = str(hex_color or "#ffffff").strip().lstrip("#")
    if len(raw) == 3:
        raw = "".join(ch * 2 for ch in raw)
    if not re.fullmatch(r"[0-9a-fA-F]{6}", raw):
        raw = "ffffff"
    r, g, b = raw[0:2], raw[2:4], raw[4:6]
    # ASS alpha: 00 = opaque, FF = fully transparent
    a_val = max(0, min(255, int(round((1.0 - max(0.0, min(1.0, float(alpha)))) * 255))))
    return f"&H{a_val:02X}{b.upper()}{g.upper()}{r.upper()}"


def _format_ass_time(sec: float) -> str:
    s = max(0.0, float(sec))
    h = int(s // 3600)
    m = int((s % 3600) // 60)
    rem = s % 60.0
    cs = int(round((rem - int(rem)) * 100))
    sec_i = int(rem)
    if cs >= 100:
        cs = 0
        sec_i += 1
    if sec_i >= 60:
        sec_i = 0
        m += 1
    if m >= 60:
        m = 0
        h += 1
    return f"{h}:{m:02d}:{sec_i:02d}.{cs:02d}"


def _escape_ass_text(text: str) -> str:
    cleaned = str(text or "").replace("\r\n", "\n").replace("\r", "\n")
    cleaned = cleaned.replace("{", r"\{").replace("}", r"\}")
    return cleaned.replace("\n", r"\N")


def write_ass_overlays(text_items: list[dict[str, Any]], width: int, height: int, ass_path: Path) -> bool:
    """Write CapCut-style styled text/subtitle overlays into a single fast ASS file."""
    valid = [t for t in (text_items or []) if isinstance(t, dict) and str(t.get("text") or "").strip()]
    if not valid:
        return False

    header = [
        "[Script Info]",
        "ScriptType: v4.00+",
        f"PlayResX: {width}",
        f"PlayResY: {height}",
        "WrapStyle: 2",
        "ScaledBorderAndShadow: yes",
        "",
        "[V4+ Styles]",
        "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
        "Style: OutlineText,Arial,44,&H00FFFFFF,&H00FFFFFF,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,3,1.5,5,24,24,24,1",
        "Style: BoxText,Arial,44,&H00FFFFFF,&H00FFFFFF,&HAA000000,&HAA000000,-1,0,0,0,100,100,0,0,3,8,0,5,24,24,24,1",
        "",
        "[Events]",
        "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    ]
    lines = list(header)
    ref_scale = min(width, height) / 720.0
    for idx, item in enumerate(valid):
        start = max(0.0, float(item.get("start") or 0.0))
        end = max(start + 0.1, float(item.get("end") or (start + 3.0)))
        x_pct = max(0.0, min(100.0, float(item.get("x", 50.0))))
        y_pct = max(0.0, min(100.0, float(item.get("y", 85.0))))
        x_px = int(round(width * x_pct / 100.0))
        y_px = int(round(height * y_pct / 100.0))
        fs = max(14, min(220, int(round(float(item.get("font_size") or 36) * max(0.65, ref_scale)))))
        color = _css_hex_to_ass_bgr(str(item.get("color") or "#ffffff"), 1.0)
        bg_opacity = float(item.get("bg_opacity") or 0.0)
        bold = 1 if item.get("bold", True) else 0
        italic = 1 if item.get("italic", False) else 0
        font_name = re.sub(r"[^A-Za-z0-9 \-]", "", str(item.get("font_family") or "Arial"))[:40] or "Arial"
        anim = str(item.get("animation") or "none").strip().lower()
        dur_ms = max(100, int(round((end - start) * 1000)))

        pos_tag = f"\\pos({x_px},{y_px})"
        anim_tags = ""
        if anim == "fade":
            fade_ms = max(60, min(260, int(round(dur_ms * 0.35))))
            anim_tags = f"\\fad({fade_ms},{fade_ms})"
        elif anim == "pop":
            t1 = min(180, max(60, dur_ms // 4))
            t2 = min(280, max(t1 + 40, dur_ms // 3))
            anim_tags = f"\\fscx60\\fscy60\\t(0,{t1},\\fscx108\\fscy108)\\t({t1},{t2},\\fscx100\\fscy100)"
        elif anim == "slide_up":
            y_offset = max(24, int(round(height * 0.045)))
            y_start = min(height, y_px + y_offset)
            move_ms = min(260, max(80, dur_ms // 3))
            fade_in_ms = min(180, move_ms)
            fade_out_ms = min(150, max(60, dur_ms // 4))
            pos_tag = f"\\move({x_px},{y_start},{x_px},{y_px},0,{move_ms})"
            anim_tags = f"\\fad({fade_in_ms},{fade_out_ms})"

        if bg_opacity > 0.05:
            style = "BoxText"
            box_color = _css_hex_to_ass_bgr(str(item.get("bg_color") or "#000000"), bg_opacity)
            pad = max(4, min(20, int(round(float(item.get("outline_width") or 6) + 4))))
            tags = f"{{\\an5{pos_tag}\\fn{font_name}\\fs{fs}\\b{bold}\\i{italic}\\1c{color}\\3c{box_color}\\4c{box_color}\\bord{pad}\\shad0{anim_tags}}}"
        else:
            style = "OutlineText"
            outline_color = _css_hex_to_ass_bgr(str(item.get("outline_color") or "#000000"), 1.0)
            bord = max(0.0, min(12.0, float(item.get("outline_width") if item.get("outline_width") is not None else 2.5)))
            tags = f"{{\\an5{pos_tag}\\fn{font_name}\\fs{fs}\\b{bold}\\i{italic}\\1c{color}\\3c{outline_color}\\bord{bord:.1f}\\shad1.2{anim_tags}}}"

        txt = _escape_ass_text(str(item.get("text") or ""))
        lines.append(
            f"Dialogue: {idx % 5},{_format_ass_time(start)},{_format_ass_time(end)},{style},,0,0,0,,{tags}{txt}"
        )

    ass_path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return True


def _decode_data_url(data_url: str, dest_dir: Path, stem: str, default_ext: str) -> Path | None:
    raw = str(data_url or "").strip()
    if not raw:
        return None
    ext = default_ext
    b64_part = raw
    m = re.match(r"^data:([^;]+);base64,(.+)$", raw, flags=re.DOTALL)
    if m:
        mime = m.group(1).lower().strip()
        b64_part = m.group(2)
        if "png" in mime:
            ext = ".png"
        elif "jpeg" in mime or "jpg" in mime:
            ext = ".jpg"
        elif "webp" in mime:
            ext = ".webp"
        elif "mpeg" in mime or "mp3" in mime:
            ext = ".mp3"
        elif "wav" in mime:
            ext = ".wav"
        elif "mp4" in mime or "m4a" in mime or "aac" in mime:
            ext = ".m4a"
        elif "ogg" in mime:
            ext = ".ogg"
    try:
        blob = base64.b64decode(b64_part, validate=False)
        if len(blob) < 32 or len(blob) > 40 * 1024 * 1024:
            return None
        out = dest_dir / f"{stem}{ext}"
        out.write_bytes(blob)
        return out
    except Exception:
        return None


def _color_preset_filter(preset: str) -> list[str]:
    key = str(preset or "none").strip().lower()
    if key == "cinematic":
        return ["eq=contrast=1.14:saturation=0.92:brightness=-0.02", "colorbalance=rs=0.04:bs=0.06:rm=-0.02:bm=0.03"]
    if key == "warm":
        return ["colorbalance=rs=0.09:gs=0.03:bs=-0.07:rm=0.06:bm=-0.05", "eq=saturation=1.12"]
    if key == "cool":
        return ["colorbalance=rs=-0.07:gs=0.01:bs=0.10:rm=-0.04:bm=0.07", "eq=contrast=1.05"]
    if key == "vivid":
        return ["eq=contrast=1.15:saturation=1.35:brightness=0.02"]
    if key == "bw":
        return ["hue=s=0", "eq=contrast=1.18"]
    if key == "vintage":
        return ["colorchannelmixer=.393:.769:.189:0:.349:.686:.168:0:.272:.534:.131", "eq=contrast=0.95:brightness=0.02"]
    if key == "anime":
        return ["eq=contrast=1.12:saturation=1.28", "unsharp=5:5:0.9:5:5:0.0"]
    return []


ALLOWED_XFADE_TRANSITIONS = frozenset({"fade", "dissolve", "wipeleft", "wiperight", "slideleft"})


def extract_media_strip(
    video_path: Path,
    *,
    max_frames: int = 14,
    peak_count: int = 160,
    timeout_sec: float = 5.0,
) -> dict[str, Any]:
    """Extract lightweight JPEG filmstrip thumbnails and normalized RMS audio peaks with disk cache."""
    path = Path(video_path)
    if not path.is_file():
        return {"ok": False, "duration": 0.0, "frames": [], "peaks": [], "has_audio": False, "cached": False}

    frame_target = max(6, min(20, int(max_frames or 14)))
    peak_target = max(32, min(320, int(peak_count or 160)))
    timeout_val = max(1.0, min(15.0, float(timeout_sec or 5.0)))

    stat = path.stat()
    cache_key = hashlib.sha256(
        f"{path.resolve()}|{stat.st_mtime_ns}|{stat.st_size}|{frame_target}|{peak_target}".encode("utf-8", errors="ignore")
    ).hexdigest()[:24]
    cache_dir = get_temp_dir() / "manual_edit_strips"
    cache_file = cache_dir / f"{cache_key}.json"
    if cache_file.is_file():
        try:
            cached_data = json.loads(cache_file.read_text(encoding="utf-8"))
            if isinstance(cached_data, dict) and isinstance(cached_data.get("frames"), list):
                return {**cached_data, "ok": True, "cached": True}
        except Exception:
            pass

    probe = probe_video_info(path)
    duration = max(0.1, float(probe.get("duration") or 0.0))
    has_audio = bool(probe.get("has_audio", False))
    ffmpeg = _find_binary("ffmpeg")
    creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)

    # 1. Extract filmstrip JPEGs (120px wide)
    frames: list[str] = []
    work_dir = Path(tempfile.mkdtemp(prefix="reup_strip_"))
    try:
        fps_rate = max(0.02, min(10.0, frame_target / duration))
        out_pattern = str(work_dir / "f_%03d.jpg")
        cmd_frames = [
            ffmpeg,
            "-y",
            "-hide_banner",
            "-loglevel", "error",
            "-i", str(path),
            "-vf", f"fps={fps_rate:.6f},scale=120:-2",
            "-frames:v", str(frame_target),
            "-q:v", "6",
            out_pattern,
        ]
        subprocess.run(
            cmd_frames,
            capture_output=True,
            timeout=timeout_val,
            check=False,
            creationflags=creationflags,
        )
        for img_file in sorted(work_dir.glob("f_*.jpg"))[:frame_target]:
            try:
                blob = img_file.read_bytes()
                if blob:
                    b64 = base64.b64encode(blob).decode("ascii")
                    frames.append(f"data:image/jpeg;base64,{b64}")
            except Exception:
                pass
    except Exception:
        frames = []
    finally:
        shutil.rmtree(work_dir, ignore_errors=True)

    # 2. Extract normalized RMS audio peaks (0..1)
    peaks: list[float] = []
    if has_audio:
        try:
            cmd_audio = [
                ffmpeg,
                "-hide_banner",
                "-loglevel", "error",
                "-i", str(path),
                "-vn",
                "-ac", "1",
                "-ar", "8000",
                "-f", "s16le",
                "pipe:1",
            ]
            proc = subprocess.run(
                cmd_audio,
                capture_output=True,
                timeout=timeout_val,
                check=False,
                creationflags=creationflags,
            )
            pcm = proc.stdout or b""
            sample_count = len(pcm) // 2
            if sample_count > 0:
                bucket_size = max(1, sample_count // peak_target)
                raw_rms: list[float] = []
                # Downsample stride within large buckets so long videos stay ultra-fast
                stride = max(1, bucket_size // 128)
                for b_idx in range(peak_target):
                    start_s = b_idx * bucket_size
                    end_s = sample_count if b_idx == peak_target - 1 else min(sample_count, start_s + bucket_size)
                    if start_s >= sample_count:
                        raw_rms.append(0.0)
                        continue
                    acc = 0.0
                    cnt = 0
                    for s_i in range(start_s, end_s, stride):
                        (val,) = struct.unpack_from("<h", pcm, s_i * 2)
                        acc += float(val * val)
                        cnt += 1
                    rms = math.sqrt(acc / cnt) / 32768.0 if cnt > 0 else 0.0
                    raw_rms.append(rms)
                max_rms = max(raw_rms) if raw_rms else 0.0
                if max_rms > 1e-5:
                    scale = 1.0 / max(max_rms, 0.12)
                    peaks = [round(max(0.0, min(1.0, v * scale)), 3) for v in raw_rms]
                else:
                    peaks = [0.0] * len(raw_rms)
        except Exception:
            peaks = []

    result = {
        "ok": True,
        "duration": round(duration, 3),
        "frames": frames,
        "peaks": peaks,
        "has_audio": has_audio,
        "cached": False,
    }
    if frames or peaks:
        try:
            cache_dir.mkdir(parents=True, exist_ok=True)
            tmp_cache = cache_file.with_suffix(".tmp")
            tmp_cache.write_text(json.dumps(result, ensure_ascii=False), encoding="utf-8")
            os.replace(tmp_cache, cache_file)
        except Exception:
            pass
    return result


def build_manual_edit_ffmpeg_cmd(
    input_path: Path,
    output_path: Path,
    project: dict[str, Any],
    probe_info: dict[str, Any],
    work_dir: Path,
    *,
    video_encoder: str = "libx264",
) -> tuple[list[str], float]:
    """Build complete FFmpeg command and return (cmd, expected_output_duration_sec)."""
    from services.final_renderer import ffmpeg_filter_path

    ffmpeg = _find_binary("ffmpeg")
    src_w = int(probe_info.get("width") or 1280)
    src_h = int(probe_info.get("height") or 720)
    src_dur = max(0.1, float(probe_info.get("duration") or 10.0))
    has_audio = bool(probe_info.get("has_audio", True))

    # 1. Normalize kept timeline segments
    raw_segments = project.get("segments") or []
    segments: list[dict[str, Any]] = []
    for seg in raw_segments:
        if not isinstance(seg, dict) or seg.get("deleted"):
            continue
        st = max(0.0, min(src_dur, float(seg.get("start") or 0.0)))
        en = max(0.0, min(src_dur, float(seg.get("end") or src_dur)))
        sp = max(0.25, min(4.0, float(seg.get("speed") or 1.0)))
        raw_trans = str(seg.get("transition") or "none").strip().lower()
        trans = raw_trans if raw_trans in ALLOWED_XFADE_TRANSITIONS else "none"
        trans_dur = max(0.2, min(1.5, float(seg.get("transition_duration") or 0.5)))
        if en - st >= 0.08:
            segments.append({
                "start": st,
                "end": en,
                "speed": sp,
                "transition": trans,
                "transition_duration": trans_dur,
            })
    if not segments:
        segments = [{"start": 0.0, "end": src_dur, "speed": 1.0, "transition": "none", "transition_duration": 0.5}]

    total_out_dur = sum((s["end"] - s["start"]) / s["speed"] for s in segments)
    total_out_dur = max(0.1, round(total_out_dur, 3))

    out_w, out_h = _resolve_target_dimensions(
        src_w,
        src_h,
        str(project.get("aspect_ratio") or "original"),
        str(project.get("resolution") or "original"),
    )

    try:
        from services.gpu_boost import resolve_gpu_execution_profile

        gpu_profile = resolve_gpu_execution_profile()
        decode_threads = str(gpu_profile["ffmpeg_decode_threads"])
        filter_threads = str(gpu_profile["ffmpeg_filter_threads"])
    except Exception:
        decode_threads = "0"
        filter_threads = "0"

    inputs: list[str] = ["-threads", decode_threads, "-i", str(input_path)]
    extra_input_idx = 1

    # Sticker inputs
    sticker_specs: list[dict[str, Any]] = []
    for idx, st_item in enumerate(project.get("stickers") or []):
        if not isinstance(st_item, dict):
            continue
        decoded = _decode_data_url(str(st_item.get("data_url") or ""), work_dir, f"sticker_{idx}", ".png")
        if decoded is None:
            continue
        inputs.extend(["-i", str(decoded)])
        sticker_specs.append({**st_item, "_input_idx": extra_input_idx})
        extra_input_idx += 1

    # BGM / extra audio input
    bgm_cfg = project.get("bgm") if isinstance(project.get("bgm"), dict) else None
    bgm_input_idx: int | None = None
    if bgm_cfg and bgm_cfg.get("enabled"):
        bgm_path: Path | None = None
        if bgm_cfg.get("data_url"):
            bgm_path = _decode_data_url(str(bgm_cfg.get("data_url") or ""), work_dir, "bgm_custom", ".mp3")
        elif bgm_cfg.get("preset"):
            try:
                from services.bgm_library import get_or_generate_bgm_preset
                bgm_path = get_or_generate_bgm_preset(str(bgm_cfg["preset"]), get_temp_dir() / "bgm_presets")
            except Exception:
                bgm_path = None
        if bgm_path and bgm_path.is_file():
            if bgm_cfg.get("loop", True):
                inputs.extend(["-stream_loop", "-1"])
            inputs.extend(["-i", str(bgm_path)])
            bgm_input_idx = extra_input_idx
            extra_input_idx += 1

    fc: list[str] = []

    # Step A: Segment trim / speed / concat (or xfade/acrossfade when transitions are set)
    has_transitions = len(segments) > 1 and any(
        seg.get("transition") in ALLOWED_XFADE_TRANSITIONS for seg in segments[:-1]
    )
    is_full_untouched = (
        len(segments) == 1
        and segments[0]["start"] <= 0.05
        and segments[0]["end"] >= src_dur - 0.1
        and abs(segments[0]["speed"] - 1.0) < 0.005
    )
    if is_full_untouched:
        v_cur = "[0:v]"
        if has_audio:
            a_cur = "[0:a]"
        else:
            fc.append(f"anullsrc=channel_layout=stereo:sample_rate=44100,atrim=0:{total_out_dur:.3f}[asilent]")
            a_cur = "[asilent]"
    elif has_transitions:
        req_fps = int(project.get("fps") or 0)
        xfade_fps = max(15, min(60, req_fps if req_fps > 0 else int(round(float(probe_info.get("fps") or 30.0)))))
        seg_durs: list[float] = []
        for idx, seg in enumerate(segments):
            st, en, sp = seg["start"], seg["end"], seg["speed"]
            seg_out_dur = max(0.05, (en - st) / sp)
            seg_durs.append(seg_out_dur)
            fc.append(
                f"[0:v]trim=start={st:.3f}:end={en:.3f},setpts=(PTS-STARTPTS)/{sp:.4f},"
                f"fps={xfade_fps},settb=AVTB,format=yuv420p,setsar=1[vseg{idx}]"
            )
            if has_audio:
                atempo = _build_atempo_chain(sp)
                fc.append(
                    f"[0:a]atrim=start={st:.3f}:end={en:.3f},asetpts=PTS-STARTPTS,{atempo},"
                    f"aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo[aseg{idx}]"
                )
            else:
                fc.append(
                    f"anullsrc=channel_layout=stereo:sample_rate=44100,atrim=0:{seg_out_dur:.3f},"
                    f"asetpts=PTS-STARTPTS,aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo[aseg{idx}]"
                )
        v_chain = "[vseg0]"
        a_chain = "[aseg0]"
        running_dur = seg_durs[0]
        for idx in range(1, len(segments)):
            prev_seg = segments[idx - 1]
            trans = prev_seg.get("transition") or "none"
            req_d = float(prev_seg.get("transition_duration") or 0.5)
            max_safe_d = min(seg_durs[idx - 1], seg_durs[idx]) * 0.5
            max_safe_d = min(max_safe_d, running_dur * 0.45)
            d = min(req_d, max_safe_d)
            if trans in ALLOWED_XFADE_TRANSITIONS and d >= 0.08:
                offset = max(0.0, running_dur - d)
                fc.append(
                    f"{v_chain}[vseg{idx}]xfade=transition={trans}:duration={d:.3f}:offset={offset:.3f},settb=AVTB[vxf{idx}]"
                )
                fc.append(
                    f"{a_chain}[aseg{idx}]acrossfade=d={d:.3f}:c1=tri:c2=tri[axf{idx}]"
                )
                running_dur = running_dur + seg_durs[idx] - d
            else:
                fc.append(
                    f"{v_chain}[vseg{idx}]concat=n=2:v=1:a=0,settb=AVTB[vxf{idx}]"
                )
                fc.append(
                    f"{a_chain}[aseg{idx}]concat=n=2:v=0:a=1,asetpts=PTS-STARTPTS[axf{idx}]"
                )
                running_dur = running_dur + seg_durs[idx]
            v_chain = f"[vxf{idx}]"
            a_chain = f"[axf{idx}]"
        v_cur = v_chain
        a_cur = a_chain
        total_out_dur = max(0.1, round(running_dur, 3))
    else:
        concat_inputs: list[str] = []
        for idx, seg in enumerate(segments):
            st, en, sp = seg["start"], seg["end"], seg["speed"]
            seg_out_dur = max(0.05, (en - st) / sp)
            fc.append(f"[0:v]trim=start={st:.3f}:end={en:.3f},setpts=(PTS-STARTPTS)/{sp:.4f}[vseg{idx}]")
            if has_audio:
                atempo = _build_atempo_chain(sp)
                fc.append(f"[0:a]atrim=start={st:.3f}:end={en:.3f},asetpts=PTS-STARTPTS,{atempo}[aseg{idx}]")
            else:
                fc.append(f"anullsrc=channel_layout=stereo:sample_rate=44100,atrim=0:{seg_out_dur:.3f},asetpts=PTS-STARTPTS[aseg{idx}]")
            concat_inputs.append(f"[vseg{idx}][aseg{idx}]")
        if len(segments) == 1:
            v_cur = "[vseg0]"
            a_cur = "[aseg0]"
        else:
            fc.append(f"{''.join(concat_inputs)}concat=n={len(segments)}:v=1:a=1[vcat][acat]")
            v_cur = "[vcat]"
            a_cur = "[acat]"

    # Step B: Transform (rotate/flip) before aspect fit
    transform = project.get("transform") if isinstance(project.get("transform"), dict) else {}
    tf_filters: list[str] = []
    rotate = int(transform.get("rotate") or 0) % 360
    if rotate == 90:
        tf_filters.append("transpose=1")
    elif rotate == 180:
        tf_filters.append("hflip,vflip")
    elif rotate == 270:
        tf_filters.append("transpose=2")
    if transform.get("flip_h"):
        tf_filters.append("hflip")
    if transform.get("flip_v"):
        tf_filters.append("vflip")
    if tf_filters:
        fc.append(f"{v_cur}{','.join(tf_filters)}[vtf]")
        v_cur = "[vtf]"

    # Step C: Canvas Aspect Ratio & Background Fill
    bg_mode = str(project.get("bg_mode") or "blur_bg").strip().lower()
    if bg_mode == "shorts_panels":
        # The Studio endpoint passes validated PNG bytes, never a browser-supplied path.
        panel = project.get("panel_png")
        if not isinstance(panel, bytes) or (out_w, out_h) != (1080, 1920):
            raise ValueError("Thiếu nền Shorts 1080×1920.")
        panel_path = work_dir / "panels.png"
        panel_path.write_bytes(panel)
        inputs.extend(["-i", str(panel_path)])
        height = project["slot_height"]
        scale = shorts_slot_filter(height, project["fit"])
        fc.append(f"{v_cur}{scale},pad=1080:1920:0:{(1920 - height) // 2}[slot]")
        fc.append(f"[slot][{extra_input_idx}:v]overlay=0:0:repeatlast=1[vcan]")
        v_cur = "[vcan]"
    elif bg_mode == "crop":
        fc.append(f"{v_cur}scale={out_w}:{out_h}:force_original_aspect_ratio=increase,crop={out_w}:{out_h},setsar=1[vcan]")
        v_cur = "[vcan]"
    elif bg_mode == "black":
        fc.append(f"{v_cur}scale={out_w}:{out_h}:force_original_aspect_ratio=decrease,pad={out_w}:{out_h}:(ow-iw)/2:(oh-ih)/2:black,setsar=1[vcan]")
        v_cur = "[vcan]"
    else:
        # blur_bg only needs dual stream if aspect changed; otherwise simple scale
        need_blur_bg = abs((src_w / max(1, src_h)) - (out_w / max(1, out_h))) > 0.03 or rotate in (90, 270)
        if need_blur_bg:
            fc.append(f"{v_cur}split=2[vbg_in][vfg_in]")
            fc.append(f"[vbg_in]scale={out_w}:{out_h}:force_original_aspect_ratio=increase,crop={out_w}:{out_h},boxblur=24:4[vbg]")
            fc.append(f"[vfg_in]scale={out_w}:{out_h}:force_original_aspect_ratio=decrease[vfg]")
            fc.append("[vbg][vfg]overlay=(W-w)/2:(H-h)/2,setsar=1[vcan]")
            v_cur = "[vcan]"
        else:
            fc.append(f"{v_cur}scale={out_w}:{out_h},setsar=1[vcan]")
            v_cur = "[vcan]"

    # Zoom & Pan
    zoom = max(0.5, min(2.5, float(transform.get("zoom") or 1.0)))
    pan_x = max(-50.0, min(50.0, float(transform.get("pan_x") or 0.0)))
    pan_y = max(-50.0, min(50.0, float(transform.get("pan_y") or 0.0)))
    if abs(zoom - 1.0) > 0.01 or abs(pan_x) > 0.5 or abs(pan_y) > 0.5:
        zw = _even(out_w * zoom)
        zh = _even(out_h * zoom)
        if zoom >= 1.0:
            max_dx = max(0, zw - out_w)
            max_dy = max(0, zh - out_h)
            cx = int(round((max_dx / 2.0) - (pan_x / 50.0) * (max_dx / 2.0)))
            cy = int(round((max_dy / 2.0) - (pan_y / 50.0) * (max_dy / 2.0)))
            cx = max(0, min(max_dx, cx))
            cy = max(0, min(max_dy, cy))
            fc.append(f"{v_cur}scale={zw}:{zh},crop={out_w}:{out_h}:{cx}:{cy}[vzoom]")
        else:
            px = max(0, min(out_w - zw, int(round((out_w - zw) / 2.0 + (pan_x / 100.0) * out_w))))
            py = max(0, min(out_h - zh, int(round((out_h - zh) / 2.0 + (pan_y / 100.0) * out_h))))
            fc.append(f"{v_cur}scale={zw}:{zh},pad={out_w}:{out_h}:{px}:{py}:black[vzoom]")
        v_cur = "[vzoom]"

    # Step D: Color Preset & Adjustments + Video Fades
    color_cfg = project.get("color") if isinstance(project.get("color"), dict) else {}
    c_filters = _color_preset_filter(str(color_cfg.get("preset") or "none"))
    bright = max(-0.5, min(0.5, float(color_cfg.get("brightness") or 0.0)))
    contrast = max(0.5, min(2.0, float(color_cfg.get("contrast") if color_cfg.get("contrast") is not None else 1.0)))
    sat = max(0.0, min(2.5, float(color_cfg.get("saturation") if color_cfg.get("saturation") is not None else 1.0)))
    if abs(bright) > 0.005 or abs(contrast - 1.0) > 0.005 or abs(sat - 1.0) > 0.005:
        c_filters.append(f"eq=brightness={bright:.3f}:contrast={contrast:.3f}:saturation={sat:.3f}")
    sharpen = max(0.0, min(2.0, float(color_cfg.get("sharpen") or 0.0)))
    if sharpen > 0.05:
        c_filters.append(f"unsharp=5:5:{sharpen:.2f}:5:5:0.0")
    vignette = max(0.0, min(1.0, float(color_cfg.get("vignette") or 0.0)))
    if vignette > 0.05:
        angle = round(0.25 + vignette * 0.9, 3)
        c_filters.append(f"vignette=angle={angle}")

    fade_in = max(0.0, min(5.0, float(project.get("fade_in") or 0.0)))
    fade_out = max(0.0, min(5.0, float(project.get("fade_out") or 0.0)))
    if fade_in > 0.05:
        c_filters.append(f"fade=t=in:st=0:d={fade_in:.2f}")
    if fade_out > 0.05 and total_out_dur > fade_out + 0.1:
        c_filters.append(f"fade=t=out:st={max(0.0, total_out_dur - fade_out):.2f}:d={fade_out:.2f}")
    if c_filters:
        fc.append(f"{v_cur}{','.join(c_filters)}[vcol]")
        v_cur = "[vcol]"

    # Step E: Blur / Mosaic / Solid mask regions
    for idx, br in enumerate(project.get("blurs") or []):
        if not isinstance(br, dict):
            continue
        bw = _even(out_w * max(2.0, min(100.0, float(br.get("w") or 20.0))) / 100.0, 4)
        bh = _even(out_h * max(2.0, min(100.0, float(br.get("h") or 12.0))) / 100.0, 4)
        bx = max(0, min(out_w - bw, int(round(out_w * max(0.0, min(100.0, float(br.get("x") or 0.0))) / 100.0))))
        by = max(0, min(out_h - bh, int(round(out_h * max(0.0, min(100.0, float(br.get("y") or 0.0))) / 100.0))))
        bst = max(0.0, float(br.get("start") or 0.0))
        ben = max(bst + 0.1, float(br.get("end") or total_out_dur))
        kind = str(br.get("kind") or "blur").lower()
        strength = max(4, min(40, int(br.get("strength") or 16)))
        if kind == "solid":
            fc.append(f"{v_cur}drawbox=x={bx}:y={by}:w={bw}:h={bh}:color=black@0.96:t=fill:enable='between(t,{bst:.3f},{ben:.3f})'[vbl{idx}]")
        elif kind == "mosaic":
            mw = max(4, bw // max(6, strength // 2))
            mh = max(4, bh // max(6, strength // 2))
            fc.append(f"{v_cur}split=2[vbl_base{idx}][vbl_src{idx}]")
            fc.append(f"[vbl_src{idx}]crop={bw}:{bh}:{bx}:{by},scale={mw}:{mh}:flags=neighbor,scale={bw}:{bh}:flags=neighbor[vbl_patch{idx}]")
            fc.append(f"[vbl_base{idx}][vbl_patch{idx}]overlay={bx}:{by}:enable='between(t,{bst:.3f},{ben:.3f})'[vbl{idx}]")
        else:
            rad = max(2, min(strength, min(bw, bh) // 4))
            fc.append(f"{v_cur}split=2[vbl_base{idx}][vbl_src{idx}]")
            fc.append(f"[vbl_src{idx}]crop={bw}:{bh}:{bx}:{by},boxblur={rad}:2[vbl_patch{idx}]")
            fc.append(f"[vbl_base{idx}][vbl_patch{idx}]overlay={bx}:{by}:enable='between(t,{bst:.3f},{ben:.3f})'[vbl{idx}]")
        v_cur = f"[vbl{idx}]"

    # Step F: Image Stickers / Logos
    for idx, st_spec in enumerate(sticker_specs):
        in_i = st_spec["_input_idx"]
        sw = _even(out_w * max(3.0, min(90.0, float(st_spec.get("w") or 18.0))) / 100.0, 8)
        sx = int(round(out_w * max(0.0, min(100.0, float(st_spec.get("x") or 80.0))) / 100.0))
        sy = int(round(out_h * max(0.0, min(100.0, float(st_spec.get("y") or 12.0))) / 100.0))
        sst = max(0.0, float(st_spec.get("start") or 0.0))
        sen = max(sst + 0.1, float(st_spec.get("end") or total_out_dur))
        opacity = max(0.05, min(1.0, float(st_spec.get("opacity") if st_spec.get("opacity") is not None else 1.0)))
        fc.append(f"[{in_i}:v]format=rgba,scale={sw}:-2,colorchannelmixer=aa={opacity:.2f}[stk{idx}]")
        fc.append(f"{v_cur}[stk{idx}]overlay=x={sx}-w/2:y={sy}-h/2:enable='between(t,{sst:.3f},{sen:.3f})'[vstk{idx}]")
        v_cur = f"[vstk{idx}]"

    # Step G: Text & Subtitle Track via single ASS filter
    ass_file = work_dir / "overlays.ass"
    if write_ass_overlays(project.get("texts") or [], out_w, out_h, ass_file):
        escaped_ass = ffmpeg_filter_path(str(ass_file))
        fc.append(f"{v_cur}ass='{escaped_ass}'[vtxt]")
        v_cur = "[vtxt]"

    # Ensure yuv420p output format
    fc.append(f"{v_cur}format=yuv420p[vout]")
    v_cur = "[vout]"

    # Step H: Audio Volume / Mute / Fade / BGM Mixing
    audio_cfg = project.get("audio") if isinstance(project.get("audio"), dict) else {}
    orig_vol = 0.0 if audio_cfg.get("muted") else max(0.0, min(2.0, float(audio_cfg.get("original_volume") if audio_cfg.get("original_volume") is not None else 1.0)))
    a_filters = [f"volume={orig_vol:.3f}"]
    a_fade_in = max(0.0, min(5.0, float(audio_cfg.get("fade_in") or fade_in or 0.0)))
    a_fade_out = max(0.0, min(5.0, float(audio_cfg.get("fade_out") or fade_out or 0.0)))
    if a_fade_in > 0.05:
        a_filters.append(f"afade=t=in:st=0:d={a_fade_in:.2f}")
    if a_fade_out > 0.05 and total_out_dur > a_fade_out + 0.1:
        a_filters.append(f"afade=t=out:st={max(0.0, total_out_dur - a_fade_out):.2f}:d={a_fade_out:.2f}")
    fc.append(f"{a_cur}{','.join(a_filters)}[amain]")
    a_cur = "[amain]"

    if bgm_input_idx is not None and bgm_cfg:
        bgm_vol = max(0.0, min(1.5, float(bgm_cfg.get("volume") if bgm_cfg.get("volume") is not None else 0.28)))
        bgm_start = max(0.0, float(bgm_cfg.get("start") or 0.0))
        bgm_delay_ms = int(round(bgm_start * 1000))
        bgm_chain = [f"atrim=0:{max(0.1, total_out_dur - bgm_start):.3f}", f"volume={bgm_vol:.3f}"]
        if bgm_delay_ms > 0:
            bgm_chain.append(f"adelay={bgm_delay_ms}|{bgm_delay_ms}")
        if a_fade_out > 0.05 and total_out_dur > a_fade_out + 0.2:
            bgm_chain.append(f"afade=t=out:st={max(0.0, total_out_dur - a_fade_out):.2f}:d={a_fade_out:.2f}")
        fc.append(f"[{bgm_input_idx}:a]{','.join(bgm_chain)}[abgm]")
        fc.append(f"{a_cur}[abgm]amix=inputs=2:duration=first:dropout_transition=2:normalize=0[aout]")
        a_cur = "[aout]"

    fps_val = int(project.get("fps") or 0)
    enc_args: list[str]
    if video_encoder == "h264_nvenc":
        enc_args = ["-c:v", "h264_nvenc", "-preset", "p4", "-cq", "21", "-b:v", "0"]
    elif video_encoder == "h264_qsv":
        enc_args = ["-c:v", "h264_qsv", "-preset", "veryfast", "-global_quality", "22", "-pix_fmt", "yuv420p"]
    elif video_encoder == "h264_amf":
        enc_args = ["-c:v", "h264_amf", "-quality", "speed", "-rc", "cqp", "-qp_i", "21", "-qp_p", "22", "-pix_fmt", "yuv420p"]
    else:
        enc_args = ["-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-threads", "0"]

    cmd = [
        ffmpeg,
        "-y",
        "-hide_banner",
        "-loglevel", "error",
        "-progress", "pipe:1",
        *inputs,
        "-filter_threads", filter_threads,
        "-filter_complex_threads", filter_threads,
        "-filter_complex", ";".join(fc),
        "-map", v_cur,
        "-map", a_cur,
        *enc_args,
        *(["-r", str(max(15, min(60, fps_val)))] if fps_val > 0 else []),
        "-c:a", "aac",
        "-b:a", "192k",
        "-movflags", "+faststart",
        "-shortest",
        str(output_path),
    ]
    return cmd, total_out_dur


def _pick_encoder() -> str:
    try:
        from services.final_renderer import select_best_h264_encoder

        return select_best_h264_encoder()
    except Exception:
        try:
            from services.gpu_boost import select_h264_encoder

            return select_h264_encoder()
        except Exception:
            pass
    return "libx264"


class ManualEditJobManager:
    """Thread-safe async FFmpeg render manager for CapCut-style manual edits."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._tasks: dict[str, dict[str, Any]] = {}

    def output_root(self) -> Path:
        root = get_temp_dir() / "manual_edits"
        root.mkdir(parents=True, exist_ok=True)
        return root

    def get_task(self, task_id: str) -> dict[str, Any] | None:
        with self._lock:
            t = self._tasks.get(str(task_id or "").strip())
            return dict(t) if t else None

    def start_render(
        self,
        *,
        input_path: Path,
        video_id: str,
        channel: str,
        mode: str,
        project: dict[str, Any],
        replace_target: Path | None = None,
        shorts_dir: Path | None = None,
        remove_upload: bool = False,
    ) -> dict[str, Any]:
        task_id = uuid.uuid4().hex[:12]
        out_dir = shorts_dir if shorts_dir is not None else self.output_root()
        out_path = out_dir / f"{task_id}_{re.sub(r'[^A-Za-z0-9_-]+', '_', video_id)[:40]}.mp4"
        record = {
            "task_id": task_id,
            "video_id": video_id,
            "channel": channel,
            "mode": mode,
            "status": "running",
            "progress": 1,
            "stage": "Đang phân tích video & dựng timeline FFmpeg…",
            "error": "",
            "output_path": str(out_path),
            "replaced_output": False,
            "stream_url": "",
            "download_url": "",
            "created_at": time.time(),
            "finished_at": None,
        }
        with self._lock:
            self._tasks[task_id] = record
            # Prune old tasks beyond 40
            if len(self._tasks) > 40:
                oldest = sorted(self._tasks.values(), key=lambda x: x["created_at"])[:-40]
                for old in oldest:
                    self._tasks.pop(old["task_id"], None)

        thread = threading.Thread(
            target=self._run_worker,
            args=(task_id, input_path, out_path, project, replace_target, shorts_dir, remove_upload),
            name=f"manual-edit-{task_id}",
            daemon=True,
        )
        thread.start()
        return dict(record)

    def _update(self, task_id: str, **fields: Any) -> None:
        with self._lock:
            if task_id in self._tasks:
                self._tasks[task_id].update(fields)

    def _run_worker(
        self,
        task_id: str,
        input_path: Path,
        out_path: Path,
        project: dict[str, Any],
        replace_target: Path | None,
        shorts_dir: Path | None = None,
        remove_upload: bool = False,
    ) -> None:
        work_dir = Path(tempfile.mkdtemp(prefix=f"reup_medit_{task_id}_"))
        try:
            probe = probe_video_info(input_path)
            preferred_enc = _pick_encoder()
            encoders = [preferred_enc, "libx264"] if preferred_enc != "libx264" else ["libx264"]
            last_err = ""
            ok = False

            for idx, enc in enumerate(encoders):
                self._update(
                    task_id,
                    progress=5,
                    stage=f"Đang xuất video ({'GPU ' + enc if enc != 'libx264' else 'CPU libx264'})…",
                )
                cmd, expected_dur = build_manual_edit_ffmpeg_cmd(
                    input_path,
                    out_path,
                    project,
                    probe,
                    work_dir,
                    video_encoder=enc,
                )
                proc = subprocess.Popen(
                    cmd,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE,
                    text=True,
                    encoding="utf-8",
                    errors="replace",
                    creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
                )
                assert proc.stdout is not None
                for raw_line in proc.stdout:
                    line = raw_line.strip()
                    if line.startswith("out_time_us="):
                        try:
                            out_sec = float(line.split("=", 1)[1]) / 1_000_000.0
                            pct = max(5, min(97, int(round((out_sec / max(0.2, expected_dur)) * 95)) + 3))
                            self._update(task_id, progress=pct, stage=f"Đang render FFmpeg… {pct}%")
                        except Exception:
                            pass
                stderr_txt = proc.stderr.read() if proc.stderr else ""
                rc = proc.wait()
                if rc == 0 and out_path.is_file() and out_path.stat().st_size > 1024:
                    ok = True
                    break
                last_err = (stderr_txt or f"FFmpeg thoát với mã {rc}").strip()[-400:]
                if idx + 1 < len(encoders):
                    self._update(task_id, stage="Đang chuyển sang bộ mã hóa CPU ổn định…")

            if not ok:
                raise RuntimeError(last_err or "Không xuất được video.")

            replaced = False
            if shorts_dir is not None:
                # The output scanner and publishers must never see a partial MP4.
                final = shorts_dir / "final_sub.mp4"
                out_path.replace(final)
                out_path = final
            if replace_target is not None:
                try:
                    replace_target.parent.mkdir(parents=True, exist_ok=True)
                    tmp_dst = replace_target.with_suffix(".manual.tmp.mp4")
                    shutil.copy2(out_path, tmp_dst)
                    os.replace(tmp_dst, replace_target)
                    replaced = True
                except Exception:
                    replaced = False

            self._update(
                task_id,
                status="done",
                output_path=str(out_path),
                progress=100,
                stage="Hoàn tất xuất video!",
                replaced_output=replaced,
                stream_url=f"/api/studio/manual-edit/file/{task_id}",
                download_url=f"/api/studio/manual-edit/file/{task_id}",
                finished_at=time.time(),
            )
        except Exception as exc:
            self._update(
                task_id,
                status="error",
                error=str(exc)[:400],
                stage="Xuất video thất bại",
                finished_at=time.time(),
            )
        finally:
            shutil.rmtree(work_dir, ignore_errors=True)
            if remove_upload:
                input_path.unlink(missing_ok=True)
            if shorts_dir is not None and out_path.name != "final_sub.mp4":
                out_path.unlink(missing_ok=True)
                (shorts_dir / "shorts.json").unlink(missing_ok=True)
                shorts_dir.rmdir()


manual_edit_manager = ManualEditJobManager()
