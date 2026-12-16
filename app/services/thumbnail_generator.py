"""Automatic YouTube Hook Thumbnail generator using FFmpeg + Pillow.

Supports reusable Thumbnail Studio layouts (badge, colors, font size, vertical
position, bottom scrim) while automatically swapping in AI-generated CTR text.
"""
from __future__ import annotations

import base64
import io
import shutil
import subprocess
import sys
import textwrap
from pathlib import Path
from typing import Any

THUMB_LAYOUT_PRESETS: dict[str, dict[str, Any]] = {
    "review": {
        "label": "Review phim",
        "badge": "REVIEW",
        "badgeBg": "#dc2626",
        "line1Color": "#facc15",
        "line2Color": "#ffffff",
        "fontSize": 90,
        "textY": 74,
        "vignette": 65,
    },
    "shock": {
        "label": "Sốc / Drama",
        "badge": "SỐC",
        "badgeBg": "#ea580c",
        "line1Color": "#fde047",
        "line2Color": "#fca5a5",
        "fontSize": 92,
        "textY": 74,
        "vignette": 68,
    },
    "top": {
        "label": "Top danh sách",
        "badge": "TOP 10",
        "badgeBg": "#2563eb",
        "line1Color": "#ffffff",
        "line2Color": "#93c5fd",
        "fontSize": 88,
        "textY": 74,
        "vignette": 62,
    },
    "mystery": {
        "label": "Bí ẩn",
        "badge": "BÍ ẨN",
        "badgeBg": "#7c3aed",
        "line1Color": "#e9d5ff",
        "line2Color": "#facc15",
        "fontSize": 88,
        "textY": 74,
        "vignette": 70,
    },
    "breaking": {
        "label": "Tin nóng",
        "badge": "TIN NÓNG",
        "badgeBg": "#b91c1c",
        "line1Color": "#ffffff",
        "line2Color": "#fde047",
        "fontSize": 90,
        "textY": 74,
        "vignette": 66,
    },
    "minimal": {
        "label": "Tối giản",
        "badge": "",
        "badgeBg": "#dc2626",
        "line1Color": "#f8fafc",
        "line2Color": "#fca5a5",
        "fontSize": 84,
        "textY": 75,
        "vignette": 55,
    },
}


def _hex_to_rgb(hex_color: str, fallback: tuple[int, int, int]) -> tuple[int, int, int]:
    raw = str(hex_color or "").strip().lstrip("#")
    if len(raw) == 3:
        raw = "".join(c * 2 for c in raw)
    if len(raw) != 6:
        return fallback
    try:
        return (int(raw[0:2], 16), int(raw[2:4], 16), int(raw[4:6], 16))
    except ValueError:
        return fallback


def _find_ffmpeg() -> str | None:
    bundle = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parents[2]))
    binary = bundle / "bin" / "ffmpeg.exe"
    if binary.is_file():
        return str(binary)
    return shutil.which("ffmpeg")


def _load_bold_font(size: int):
    from PIL import ImageFont

    candidates = [
        "C:/Windows/Fonts/segoeuib.ttf",
        "C:/Windows/Fonts/arialbd.ttf",
        "C:/Windows/Fonts/calibrib.ttf",
        "C:/Windows/Fonts/segoeui.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    ]
    for fp in candidates:
        if Path(fp).is_file():
            try:
                return ImageFont.truetype(fp, size=size)
            except OSError:
                continue
    return ImageFont.load_default()


def save_output_thumbnail_from_data_url(output_video: Path, data_url: str) -> Path:
    """Save a JPEG/PNG data URL right next to a rendered output video."""
    raw = str(data_url or "").strip()
    if not raw:
        raise ValueError("Dữ liệu ảnh thumbnail trống.")
    b64_part = raw.split(",", 1)[1] if "," in raw else raw
    img_bytes = base64.b64decode(b64_part)
    thumb_path = output_video.with_suffix(".thumbnail.jpg")
    thumb_path.parent.mkdir(parents=True, exist_ok=True)
    thumb_path.write_bytes(img_bytes)
    return thumb_path


def generate_hook_thumbnail(
    source_video: Path,
    hook_text: str = "",
    *,
    timestamp_seconds: float = 12.0,
    template: dict[str, Any] | None = None,
    sub_text: str = "",
    episode_badge: str = "",
) -> str:
    """Extract a crisp 1280x720 frame and overlay bold Vietnamese Hook text using a Thumbnail Studio layout."""
    from PIL import Image, ImageDraw

    ffmpeg = _find_ffmpeg()
    if not ffmpeg or not source_video.is_file():
        raise RuntimeError("Không tìm thấy video nguồn hoặc FFmpeg để tạo thumbnail.")

    tpl_in = template if isinstance(template, dict) else {}
    preset_key = str(tpl_in.get("preset") or tpl_in.get("presetKey") or "review").strip().lower()
    base_tpl = THUMB_LAYOUT_PRESETS.get(preset_key, THUMB_LAYOUT_PRESETS["review"])

    badge_text = str(tpl_in.get("badge") if tpl_in.get("badge") is not None else base_tpl["badge"]).strip()
    badge_bg = _hex_to_rgb(str(tpl_in.get("badgeBg") or base_tpl["badgeBg"]), (220, 38, 38))
    ep_text = str(episode_badge or tpl_in.get("episodeBadge") or "").strip().upper()
    ep_bg = _hex_to_rgb(str(tpl_in.get("episodeBg") or "#f59e0b"), (245, 158, 11))
    line1_rgb = _hex_to_rgb(str(tpl_in.get("line1Color") or base_tpl["line1Color"]), (250, 204, 21))
    line2_rgb = _hex_to_rgb(str(tpl_in.get("line2Color") or base_tpl["line2Color"]), (255, 255, 255))
    vignette_pct = max(0, min(95, int(tpl_in.get("vignette") if tpl_in.get("vignette") is not None else base_tpl["vignette"])))
    text_y_pct = max(45, min(88, int(tpl_in.get("textY") if tpl_in.get("textY") is not None else base_tpl["textY"])))
    base_font_size = max(56, min(124, int(tpl_in.get("fontSize") or base_tpl["fontSize"])))

    temp_jpg = source_video.with_suffix(".hook_thumb_tmp.jpg")
    try:
        subprocess.run(
            [
                ffmpeg,
                "-y",
                "-ss",
                str(max(1.0, float(timestamp_seconds))),
                "-i",
                str(source_video),
                "-frames:v",
                "1",
                "-vf",
                "scale=1280:720:force_original_aspect_ratio=increase,crop=1280:720",
                "-q:v",
                "2",
                str(temp_jpg),
            ],
            check=True,
            capture_output=True,
            timeout=30,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        with Image.open(temp_jpg) as img:
            canvas = img.convert("RGBA")
            w, h = canvas.size

            # Smooth bottom gradient scrim for readability
            if vignette_pct > 0:
                scrim = Image.new("RGBA", (1, h), (0, 0, 0, 0))
                px = scrim.load()
                max_alpha = int(255 * (vignette_pct / 100.0))
                start_y = int(h * 0.32)
                for y in range(start_y, h):
                    t = (y - start_y) / max(1, h - start_y)
                    px[0, y] = (8, 10, 18, int(max_alpha * (t ** 1.35)))
                canvas = Image.alpha_composite(canvas, scrim.resize((w, h), Image.Resampling.BILINEAR))

            draw = ImageDraw.Draw(canvas)

            # Top-left badge pill (Thumbnail Studio style)
            if badge_text:
                badge_font = _load_bold_font(34)
                bb = draw.textbbox((0, 0), badge_text, font=badge_font)
                bw = (bb[2] - bb[0]) + 44
                bh = (bb[3] - bb[1]) + 22
                badge_luma = (badge_bg[0] * 299 + badge_bg[1] * 587 + badge_bg[2] * 114) / 1000
                badge_fg = (9, 9, 11, 255) if badge_luma > 150 else (255, 255, 255, 255)
                draw.rounded_rectangle((46, 42, 46 + bw, 42 + bh), radius=10, fill=(*badge_bg, 242))
                draw.text((68, 50), badge_text, font=badge_font, fill=badge_fg)

            # Top-right episode pill (matching Thumbnail Studio)
            if ep_text:
                ep_font = _load_bold_font(34)
                ebb = draw.textbbox((0, 0), ep_text, font=ep_font)
                ebw = (ebb[2] - ebb[0]) + 44
                ebh = (ebb[3] - ebb[1]) + 22
                ex = w - 46 - ebw
                ep_luma = (ep_bg[0] * 299 + ep_bg[1] * 587 + ep_bg[2] * 114) / 1000
                ep_fg = (9, 9, 11, 255) if ep_luma > 150 else (255, 255, 255, 255)
                draw.rounded_rectangle((ex, 42, ex + ebw, 42 + ebh), radius=10, fill=(*ep_bg, 245), outline=(255, 255, 255, 115), width=2)
                draw.text((ex + 22, 50), ep_text, font=ep_font, fill=ep_fg)

            clean_hook = " ".join(str(hook_text or "").strip().split()).upper()
            clean_sub = " ".join(str(sub_text or "").strip().split())
            if clean_hook:
                font_size = min(base_font_size, 84 if len(clean_hook) <= 22 else 68)
                font = _load_bold_font(font_size)
                wrapped = textwrap.wrap(clean_hook, width=22)[:2]
                y_pos = int(h * (text_y_pct / 100.0)) - (len(wrapped) * (font_size + 10)) // 2
                y_pos = max(140, min(h - 170, y_pos))
                for line in wrapped:
                    draw.text(
                        (56, y_pos),
                        line,
                        font=font,
                        fill=(*line1_rgb, 255),
                        stroke_width=6,
                        stroke_fill=(10, 12, 20, 245),
                    )
                    y_pos += font_size + 12

                if clean_sub:
                    sub_font = _load_bold_font(42)
                    sub_line = textwrap.wrap(clean_sub, width=38)[0]
                    draw.text(
                        (58, min(h - 72, y_pos + 4)),
                        sub_line,
                        font=sub_font,
                        fill=(*line2_rgb, 255),
                        stroke_width=4,
                        stroke_fill=(10, 12, 20, 235),
                    )

            buf = io.BytesIO()
            canvas.convert("RGB").save(buf, format="JPEG", quality=90)
            b64 = base64.b64encode(buf.getvalue()).decode("ascii")
            return f"data:image/jpeg;base64,{b64}"
    finally:
        try:
            temp_jpg.unlink(missing_ok=True)
        except OSError:
            pass
