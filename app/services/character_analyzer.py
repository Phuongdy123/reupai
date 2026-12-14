"""Direct Video Character & Gender Analyzer (FFmpeg Contact-Sheet + Gemini Vision + YIN Pitch).

Produces a structured ``characters.json`` roster (name, gender, age_group,
appearance, avatar thumbnail, suggested TTS voice + pitch offset, and per-cue
character mapping) as the foundation for N-character AI dubbing.
"""

from __future__ import annotations

import base64
import io
import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Any

import requests

from services.assistant_service import _MODELS, _configured_gemini_api_key
from services.gemini_oauth import (
    authorized_request,
    get_credentials,
    get_project_id,
)
from services.thumbnail_generator import _find_ffmpeg, _load_bold_font

_CREATIONFLAGS = getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0

_MALE_VOICE_POOL: list[tuple[str, float]] = [
    ("Hải Đăng", 0.0),
    ("Nam Minh", -1.5),
    ("Hải Đăng", -3.0),
    ("Nam Minh", 1.5),
    ("Hải Đăng", 2.0),
]

_FEMALE_VOICE_POOL: list[tuple[str, float]] = [
    ("Trúc Ly", 0.0),
    ("Hoài My", 1.0),
    ("Trúc Ly", -1.5),
    ("Hoài My", 2.5),
    ("Trúc Ly", 2.0),
]


def _find_ffprobe() -> str | None:
    ff = _find_ffmpeg()
    if ff:
        cand = Path(ff).with_name("ffprobe.exe" if sys.platform == "win32" else "ffprobe")
        if cand.is_file():
            return str(cand)
    return shutil.which("ffprobe")


def _probe_duration(video_path: Path) -> float:
    ffprobe = _find_ffprobe()
    if not ffprobe:
        return 0.0
    try:
        res = subprocess.run(
            [
                ffprobe,
                "-v",
                "error",
                "-show_entries",
                "format=duration",
                "-of",
                "default=noprint_wrappers=1:nokey=1",
                str(video_path),
            ],
            capture_output=True,
            text=True,
            timeout=8,
            creationflags=_CREATIONFLAGS,
        )
        val = float((res.stdout or "").strip())
        return val if val > 0 else 0.0
    except Exception:
        return 0.0


def _fmt_ts(seconds: float) -> str:
    s = max(0, int(round(seconds)))
    return f"{s // 60}:{s % 60:02d}"


def _extract_frame_bytes(ffmpeg_bin: str, video_path: Path, timestamp: float, width: int = 426, height: int = 240) -> bytes:
    cmd = [
        ffmpeg_bin,
        "-hide_banner",
        "-loglevel",
        "error",
        "-ss",
        f"{max(0.0, timestamp):.2f}",
        "-i",
        str(video_path),
        "-frames:v",
        "1",
        "-vf",
        f"scale={width}:{height}:force_original_aspect_ratio=increase,crop={width}:{height}",
        "-q:v",
        "3",
        "-f",
        "image2pipe",
        "-vcodec",
        "mjpeg",
        "-",
    ]
    try:
        res = subprocess.run(cmd, capture_output=True, timeout=12, creationflags=_CREATIONFLAGS)
        return res.stdout if res.returncode == 0 and res.stdout else b""
    except Exception:
        return b""


def sample_video_contact_sheet(
    video_path: str | Path,
    cues: list[dict[str, Any]] | None = None,
    max_frames: int = 9,
) -> dict[str, Any]:
    """Extract up to 9 representative frames and stitch them into a single labeled 3x3 contact sheet."""
    from PIL import Image, ImageDraw

    path = Path(video_path)
    if not path.is_file():
        raise FileNotFoundError(f"Không tìm thấy file video: {path}")
    ffmpeg_bin = _find_ffmpeg()
    if not ffmpeg_bin:
        raise RuntimeError("Không tìm thấy FFmpeg trên máy.")

    duration = _probe_duration(path)
    n_slots = max(1, min(9, int(max_frames or 9)))
    samples: list[dict[str, Any]] = []

    if cues and len(cues) >= 2:
        step = max(1.0, len(cues) / float(n_slots))
        picked_indices = sorted({min(len(cues) - 1, int(round(i * step))) for i in range(n_slots)})
        for idx in picked_indices[:n_slots]:
            c = cues[idx]
            s_ms = int(c.get("start_ms") or 0)
            e_ms = int(c.get("end_ms") or s_ms + 1000)
            mid_sec = max(0.2, (s_ms + e_ms) / 2000.0)
            if duration > 0:
                mid_sec = min(mid_sec, max(0.2, duration - 0.2))
            samples.append(
                {
                    "frame_index": len(samples) + 1,
                    "t": round(mid_sec, 2),
                    "cue_id": int(c.get("id") or (idx + 1)),
                    "text": str(c.get("text") or "").strip()[:80],
                }
            )
    else:
        dur = duration if duration > 1.0 else 30.0
        for i in range(n_slots):
            frac = 0.08 + (0.84 * i / max(1, n_slots - 1)) if n_slots > 1 else 0.25
            t = round(min(max(0.3, dur * frac), max(0.3, dur - 0.3)), 2)
            samples.append({"frame_index": i + 1, "t": t, "cue_id": None, "text": ""})

    tile_w, tile_h = 426, 240
    cols = 3
    rows = max(1, (len(samples) + cols - 1) // cols)
    sheet = Image.new("RGB", (cols * tile_w, rows * tile_h), (12, 14, 20))
    draw = ImageDraw.Draw(sheet)
    font = _load_bold_font(18)

    valid_samples: list[dict[str, Any]] = []
    for idx, sp in enumerate(samples):
        raw = _extract_frame_bytes(ffmpeg_bin, path, sp["t"], width=tile_w, height=tile_h)
        if not raw and sp["t"] > 0.5:
            raw = _extract_frame_bytes(ffmpeg_bin, path, 0.5, width=tile_w, height=tile_h)
        if not raw:
            continue
        try:
            tile = Image.open(io.BytesIO(raw)).convert("RGB")
        except Exception:
            continue
        r_idx, c_idx = divmod(idx, cols)
        x0, y0 = c_idx * tile_w, r_idx * tile_h
        sheet.paste(tile, (x0, y0))
        label = f"F{sp['frame_index']} · {_fmt_ts(sp['t'])}"
        if sp["cue_id"]:
            label += f" · #{sp['cue_id']}"
        draw.rectangle([x0 + 6, y0 + 6, x0 + 195, y0 + 34], fill=(15, 18, 28))
        draw.text((x0 + 12, y0 + 10), label, fill=(250, 204, 21), font=font)

        # Save small avatar thumbnail for UI display
        thumb = tile.resize((160, 90), Image.Resampling.LANCZOS)
        tbuf = io.BytesIO()
        thumb.save(tbuf, format="JPEG", quality=78)
        sp["avatar_data_url"] = "data:image/jpeg;base64," + base64.b64encode(tbuf.getvalue()).decode("ascii")
        valid_samples.append(sp)

    buf = io.BytesIO()
    sheet.save(buf, format="JPEG", quality=82)
    sheet_b64 = base64.b64encode(buf.getvalue()).decode("ascii")
    return {
        "duration": round(duration, 2),
        "sheet_b64": sheet_b64,
        "samples": valid_samples,
    }


def _assign_distinct_voices(characters: list[dict[str, Any]]) -> list[dict[str, Any]]:
    male_idx = 0
    female_idx = 0
    out: list[dict[str, Any]] = []
    for i, raw in enumerate(characters):
        if not isinstance(raw, dict):
            continue
        gender = str(raw.get("gender") or "male").strip().lower()
        if gender not in {"male", "female"}:
            gender = "male"
        age = str(raw.get("age_group") or "young").strip().lower()
        if age not in {"child", "young", "adult", "elder"}:
            age = "young"
        if gender == "female":
            base_voice, base_pitch = _FEMALE_VOICE_POOL[female_idx % len(_FEMALE_VOICE_POOL)]
            female_idx += 1
        else:
            base_voice, base_pitch = _MALE_VOICE_POOL[male_idx % len(_MALE_VOICE_POOL)]
            male_idx += 1

        pitch = base_pitch
        if age == "child":
            pitch = min(5.0, base_pitch + 3.0)
        elif age == "elder":
            pitch = max(-5.0, base_pitch - 2.0)

        cid = str(raw.get("id") or f"char_{i + 1}").strip() or f"char_{i + 1}"
        name = str(raw.get("name") or ("Nhân vật nữ" if gender == "female" else "Nhân vật nam")).strip()[:48]
        out.append(
            {
                "id": cid,
                "name": name,
                "gender": gender,
                "age_group": age,
                "appearance": str(raw.get("appearance") or "").strip()[:120],
                "frame_index": int(raw.get("frame_index") or 1),
                "avatar_data_url": str(raw.get("avatar_data_url") or ""),
                "avg_pitch_hz": raw.get("avg_pitch_hz"),
                "suggested_voice": str(raw.get("suggested_voice") or base_voice),
                "suggested_pitch_st": round(float(raw.get("suggested_pitch_st") if raw.get("suggested_pitch_st") is not None else pitch), 1),
                "cue_ids": [int(x) for x in (raw.get("cue_ids") or []) if str(x).isdigit()],
            }
        )
    return out


def _call_gemini_vision_characters(
    sheet_b64: str,
    *,
    video_title: str = "",
    samples: list[dict[str, Any]] | None = None,
    cues: list[dict[str, Any]] | None = None,
    pitches: dict[int, float | None] | None = None,
) -> dict[str, Any] | None:
    credentials = get_credentials()
    project_id = get_project_id() if credentials else None
    api_key = _configured_gemini_api_key()
    if not ((credentials and credentials.token and project_id) or api_key):
        return None

    cue_lines: list[str] = []
    if cues:
        for c in cues[:80]:
            cid = int(c.get("id") or 0)
            txt = str(c.get("text") or "").replace("\n", " ").strip()[:90]
            hz = (pitches or {}).get(cid)
            hz_tag = f" [pitch={hz}Hz]" if hz else ""
            cue_lines.append(f"#{cid}{hz_tag}: {txt}")

    frame_notes = [
        f"F{s['frame_index']} ({_fmt_ts(s['t'])}" + (f", cue #{s['cue_id']}: {s['text']}" if s.get("cue_id") else "") + ")"
        for s in (samples or [])
    ]

    instruction = (
        "Bạn là chuyên gia phân tích phim/anime/video để tách danh sách NHÂN VẬT chuẩn bị cho hệ thống LỒNG TIẾNG ĐA NHÂN VẬT tiếng Việt.\n"
        "Hãy quan sát trực tiếp ảnh lưới khung hình video (F1..F9), kết hợp tiêu đề, bảng tên trên màn hình (nếu có), lời thoại và tần số pitch_hz (nam thường <170Hz, nữ/trẻ em thường >190Hz).\n"
        "Trả về DUY NHẤT JSON hợp lệ:\n"
        "{\n"
        '  "characters": [\n'
        "    {\n"
        '      "id": "char_1",\n'
        '      "name": "Tên nhân vật bằng tiếng Việt (hoặc vai ngắn gọn như: Nam chính, Nữ chính, Sư phụ, Cô bạn cùng bàn, Người dẫn chuyện)",\n'
        '      "gender": "male" hoặc "female",\n'
        '      "age_group": "child" | "young" | "adult" | "elder",\n'
        '      "appearance": "Mô tả ngoại hình ngắn gọn giúp người dùng nhận ra (VD: Tóc đen áo trắng)",\n'
        '      "frame_index": 1,\n'
        '      "cue_ids": [1, 4, 7]\n'
        "    }\n"
        "  ],\n"
        '  "cue_map": {"1": "char_1", "2": "char_2"}\n'
        "}\n"
        "Quy tắc: tối đa 6 nhân vật chính/phụ thực sự xuất hiện; tên nhân vật nhất quán, tự nhiên; nếu có thuyết minh ngôi thứ 3 hãy tách riêng 1 nhân vật id='narrator' name='Người dẫn chuyện'."
    )

    user_text = (
        f"Tiêu đề video: {video_title or '(Chưa rõ)'}\n"
        f"Các khung hình trong ảnh lưới:\n" + "\n".join(frame_notes)
    )
    if cue_lines:
        user_text += "\n\nDanh sách thoại & tần số giọng gốc:\n" + "\n".join(cue_lines)

    request_body = {
        "systemInstruction": {"parts": [{"text": instruction}]},
        "contents": [
            {
                "role": "user",
                "parts": [
                    {"text": user_text},
                    {"inlineData": {"mimeType": "image/jpeg", "data": sheet_b64}},
                ],
            }
        ],
        "generationConfig": {"temperature": 0.2, "responseMimeType": "application/json"},
    }

    for model in _MODELS:
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
        try:
            if credentials and credentials.token and project_id:
                resp = authorized_request(
                    "POST",
                    url,
                    project_id=project_id,
                    headers={"Content-Type": "application/json"},
                    json=request_body,
                    timeout=35,
                )
            else:
                resp = requests.post(
                    url,
                    headers={"Content-Type": "application/json", "x-goog-api-key": api_key},
                    json=request_body,
                    timeout=35,
                )
        except Exception:
            continue
        if resp.status_code in {404, 429}:
            continue
        if not resp.ok:
            continue
        try:
            parts = resp.json()["candidates"][0]["content"]["parts"]
            raw_txt = "".join(str(p.get("text") or "") for p in parts).strip()
            parsed = json.loads(raw_txt)
            if isinstance(parsed, dict) and isinstance(parsed.get("characters"), list):
                return parsed
        except Exception:
            continue
    return None


def analyze_video_characters(
    video_path: str | Path,
    *,
    cues: list[dict[str, Any]] | None = None,
    source_audio_path: str | Path | None = None,
    video_title: str = "",
    job_dir: str | Path | None = None,
    max_frames: int = 9,
) -> dict[str, Any]:
    """Analyze a video directly to extract character roster (name, gender, age, voice/pitch suggestion)."""
    sheet_info = sample_video_contact_sheet(video_path, cues=cues, max_frames=max_frames)
    samples = sheet_info["samples"]
    avatar_by_frame = {int(s["frame_index"]): s.get("avatar_data_url", "") for s in samples}

    pitches: dict[int, float | None] = {}
    if cues and source_audio_path and Path(source_audio_path).is_file():
        try:
            from services import tts as tts_mod

            pitches = tts_mod.estimate_subtitle_pitches(cues, source_audio_path)
        except Exception:
            pitches = {}

    ai_res = _call_gemini_vision_characters(
        sheet_info["sheet_b64"],
        video_title=video_title,
        samples=samples,
        cues=cues,
        pitches=pitches,
    )

    used_vision = bool(ai_res and ai_res.get("characters"))
    raw_chars = (ai_res or {}).get("characters") or []
    raw_cue_map = (ai_res or {}).get("cue_map") if isinstance((ai_res or {}).get("cue_map"), dict) else {}

    if not raw_chars:
        # Graceful offline/fallback roster using YIN pitch or default 2-character cast
        male_cues = [cid for cid, hz in pitches.items() if hz is not None and hz < 180.0]
        female_cues = [cid for cid, hz in pitches.items() if hz is not None and hz >= 180.0]
        raw_chars = [
            {
                "id": "char_1",
                "name": "Nhân vật Nam",
                "gender": "male",
                "age_group": "young",
                "appearance": "Tự động phân loại",
                "frame_index": 1,
                "cue_ids": male_cues,
            },
            {
                "id": "char_2",
                "name": "Nhân vật Nữ",
                "gender": "female",
                "age_group": "young",
                "appearance": "Tự động phân loại",
                "frame_index": min(2, len(samples)) if samples else 1,
                "cue_ids": female_cues,
            },
        ]
        for cid in male_cues:
            raw_cue_map[str(cid)] = "char_1"
        for cid in female_cues:
            raw_cue_map[str(cid)] = "char_2"

    characters = _assign_distinct_voices(raw_chars)
    # Attach real sampled thumbnails + average pitch
    for ch in characters:
        if not ch["avatar_data_url"]:
            ch["avatar_data_url"] = avatar_by_frame.get(ch["frame_index"]) or (samples[0]["avatar_data_url"] if samples else "")
        c_pitches = [pitches[cid] for cid in ch["cue_ids"] if cid in pitches and pitches[cid] is not None]
        if c_pitches:
            ch["avg_pitch_hz"] = round(sum(c_pitches) / len(c_pitches), 1)

    # Normalize cue_map
    valid_ids = {c["id"] for c in characters}
    cue_map: dict[str, str] = {}
    for k, v in raw_cue_map.items():
        if str(v) in valid_ids and str(k).isdigit():
            cue_map[str(k)] = str(v)
    for ch in characters:
        for cid in ch["cue_ids"]:
            cue_map.setdefault(str(cid), ch["id"])

    payload = {
        "ok": True,
        "used_vision": used_vision,
        "duration": sheet_info["duration"],
        "video_title": video_title,
        "characters": characters,
        "cue_map": cue_map,
    }

    if job_dir:
        save_character_roster(Path(job_dir), payload)
    return payload


def save_character_roster(job_dir: Path, roster: dict[str, Any]) -> None:
    """Persist characters.json and sync speaker_roles.json + speaker_names.json for TTS/SRT."""
    job_dir.mkdir(parents=True, exist_ok=True)
    # Strip heavy base64 avatars when writing compact job metadata if huge, keep small ones
    (job_dir / "characters.json").write_text(
        json.dumps(roster, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    chars_by_id = {str(c.get("id")): c for c in (roster.get("characters") or []) if isinstance(c, dict)}
    cue_map = roster.get("cue_map") if isinstance(roster.get("cue_map"), dict) else {}
    if cue_map and chars_by_id:
        roles_out: dict[str, str] = {}
        names_out: dict[str, str] = {}
        for cid, char_id in cue_map.items():
            ch = chars_by_id.get(str(char_id))
            if not ch:
                continue
            g = str(ch.get("gender") or "").lower()
            if g in {"male", "female"}:
                roles_out[str(cid)] = g
            name = str(ch.get("name") or "").strip()
            names_out[str(cid)] = "" if str(char_id) == "narrator" else name
        if roles_out:
            (job_dir / "speaker_roles.json").write_text(json.dumps(roles_out, ensure_ascii=False, indent=2), encoding="utf-8")
        if names_out:
            (job_dir / "speaker_names.json").write_text(json.dumps(names_out, ensure_ascii=False, indent=2), encoding="utf-8")
