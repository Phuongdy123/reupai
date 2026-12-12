"""Shorts 9:16 Theme Designer & Pillow Canvas Renderer (1080x1920).

Renders branded Top & Bottom cover panels (custom uploaded images OR stylized
AI-generated artwork + bold Vietnamese Unicode title/caption) around the center
video window, so FFmpeg composites the main video right into the middle slot.
"""

from __future__ import annotations

import base64
import io
import json
import os
import re
from pathlib import Path
from typing import Any

from PIL import Image, ImageDraw, ImageFilter, ImageFont, ImageOps

CANVAS_W = 1080
CANVAS_H = 1920

THEME_PALETTES: dict[str, dict[str, str]] = {
    "cinema_red": {
        "name": "Đỏ Đen Cinema",
        "top_bg_start": "#1a070b",
        "top_bg_end": "#0c0a0f",
        "bottom_bg_start": "#0c0a0f",
        "bottom_bg_end": "#1e090e",
        "accent_color": "#ef4444",
        "title_color": "#ffffff",
        "caption_color": "#fde68a",
    },
    "gaming_gold": {
        "name": "Gaming Vàng Neon",
        "top_bg_start": "#0b1938",
        "top_bg_end": "#130f26",
        "bottom_bg_start": "#130f26",
        "bottom_bg_end": "#1c1230",
        "accent_color": "#f59e0b",
        "title_color": "#fef08a",
        "caption_color": "#ffffff",
    },
    "xianxia_jade": {
        "name": "Tiên Hiệp Huyền Ảo",
        "top_bg_start": "#062126",
        "top_bg_end": "#0a1019",
        "bottom_bg_start": "#0a1019",
        "bottom_bg_end": "#09232c",
        "accent_color": "#14b8a6",
        "title_color": "#ecfeff",
        "caption_color": "#99f6e4",
    },
    "boss_luxury": {
        "name": "Tổng Tài Sang Trọng",
        "top_bg_start": "#1b130a",
        "top_bg_end": "#0a0a0d",
        "bottom_bg_start": "#0a0a0d",
        "bottom_bg_end": "#1c1309",
        "accent_color": "#eab308",
        "title_color": "#fef9c3",
        "caption_color": "#f8fafc",
    },
    "anime_pop": {
        "name": "Anime Tím Hồng",
        "top_bg_start": "#260a2e",
        "top_bg_end": "#0f0a1a",
        "bottom_bg_start": "#0f0a1a",
        "bottom_bg_end": "#2b0b26",
        "accent_color": "#ec4899",
        "title_color": "#ffffff",
        "caption_color": "#fbcfe8",
    },
}


def _hex_to_rgb(hex_color: str, fallback: tuple[int, int, int] = (20, 20, 26)) -> tuple[int, int, int]:
    raw = str(hex_color or "").strip().lstrip("#")
    if len(raw) == 3:
        raw = "".join(c * 2 for c in raw)
    if len(raw) != 6:
        return fallback
    try:
        return (int(raw[0:2], 16), int(raw[2:4], 16), int(raw[4:6], 16))
    except ValueError:
        return fallback


def _load_font(size: int, bold: bool = True) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    candidates = [
        "C:/Windows/Fonts/segoeuib.ttf" if bold else "C:/Windows/Fonts/segoeui.ttf",
        "C:/Windows/Fonts/arialbd.ttf" if bold else "C:/Windows/Fonts/arial.ttf",
        "C:/Windows/Fonts/tahomabd.ttf" if bold else "C:/Windows/Fonts/tahoma.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    ]
    for path in candidates:
        if os.path.isfile(path):
            try:
                return ImageFont.truetype(path, size=size)
            except OSError:
                continue
    return ImageFont.load_default()


def _decode_data_url(data_url: str | None) -> Image.Image | None:
    raw = str(data_url or "").strip()
    if not raw:
        return None
    if "," in raw and raw.startswith("data:"):
        raw = raw.split(",", 1)[1]
    try:
        img_bytes = base64.b64decode(raw)
        img = Image.open(io.BytesIO(img_bytes))
        return img.convert("RGBA")
    except Exception:
        return None


def _draw_gradient_box(width: int, height: int, start_hex: str, end_hex: str, accent_hex: str, flip_glow: bool = False) -> Image.Image:
    c1 = _hex_to_rgb(start_hex, (18, 12, 22))
    c2 = _hex_to_rgb(end_hex, (10, 10, 14))
    acc = _hex_to_rgb(accent_hex, (239, 68, 68))

    # Fast 1px wide vertical gradient scaled to full width
    strip = Image.new("RGBA", (1, max(2, height)))
    px = strip.load()
    for y in range(height):
        t = y / max(1, height - 1)
        r = int(c1[0] + (c2[0] - c1[0]) * t)
        g = int(c1[1] + (c2[1] - c1[1]) * t)
        b = int(c1[2] + (c2[2] - c1[2]) * t)
        px[0, y] = (r, g, b, 255)
    base = strip.resize((width, height), Image.Resampling.BILINEAR)

    # Subtle accent spotlight glow
    glow = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    gdraw = ImageDraw.Draw(glow)
    gy = int(height * (0.82 if flip_glow else 0.22))
    gdraw.ellipse(
        (int(width * 0.12), gy - int(height * 0.45), int(width * 0.88), gy + int(height * 0.45)),
        fill=(acc[0], acc[1], acc[2], 62),
    )
    glow = glow.filter(ImageFilter.GaussianBlur(radius=90))
    return Image.alpha_composite(base, glow)


def _wrap_text(draw: ImageDraw.ImageDraw, text: str, font: Any, max_width: int, max_lines: int = 3) -> list[str]:
    words = str(text or "").strip().split()
    if not words:
        return []
    lines: list[str] = []
    cur = words[0]
    for word in words[1:]:
        cand = f"{cur} {word}"
        bbox = draw.textbbox((0, 0), cand, font=font)
        if (bbox[2] - bbox[0]) <= max_width:
            cur = cand
        else:
            lines.append(cur)
            cur = word
            if len(lines) >= max_lines - 1:
                break
    remaining_idx = sum(len(l.split()) for l in lines)
    tail = " ".join(words[remaining_idx:]) if remaining_idx < len(words) else ""
    if tail:
        lines.append(tail)
    return lines[:max_lines]


def _draw_outlined_centered_lines(
    draw: ImageDraw.ImageDraw,
    lines: list[str],
    font: Any,
    center_x: int,
    start_y: int,
    fill_rgb: tuple[int, int, int],
    line_gap: int = 12,
    stroke_w: int = 5,
) -> int:
    y = start_y
    for line in lines:
        bbox = draw.textbbox((0, 0), line, font=font, stroke_width=stroke_w)
        tw = bbox[2] - bbox[0]
        th = bbox[3] - bbox[1]
        tx = int(center_x - tw / 2)
        # Drop shadow
        draw.text((tx + 3, y + 4), line, font=font, fill=(0, 0, 0, 170))
        # Crisp outlined text
        draw.text(
            (tx, y),
            line,
            font=font,
            fill=(*fill_rgb, 255),
            stroke_width=stroke_w,
            stroke_fill=(8, 8, 12, 245),
        )
        y += th + line_gap
    return y


def render_shorts_theme_canvas(theme: dict[str, Any], out_path: Path | str) -> dict[str, Any]:
    """Render a 1080x1920 PNG theme canvas with top/bottom artwork & text and return slot geometry."""
    cfg = dict(theme or {})
    preset_id = str(cfg.get("preset_id") or "cinema_red")
    pal = THEME_PALETTES.get(preset_id, THEME_PALETTES["cinema_red"])

    top_bg_start = str(cfg.get("top_bg_start") or pal["top_bg_start"])
    top_bg_end = str(cfg.get("top_bg_end") or pal["top_bg_end"])
    bottom_bg_start = str(cfg.get("bottom_bg_start") or pal["bottom_bg_start"])
    bottom_bg_end = str(cfg.get("bottom_bg_end") or pal["bottom_bg_end"])
    accent_hex = str(cfg.get("accent_color") or pal["accent_color"])
    title_rgb = _hex_to_rgb(str(cfg.get("title_color") or pal["title_color"]), (255, 255, 255))
    caption_rgb = _hex_to_rgb(str(cfg.get("caption_color") or pal["caption_color"]), (253, 230, 138))
    acc_rgb = _hex_to_rgb(accent_hex, (239, 68, 68))

    # Middle video slot height (default 700px -> ~610px top & ~610px bottom, like TikTok/Shorts split-cover layout)
    video_h = max(560, min(920, int(cfg.get("video_height") or 700)))
    video_h = (video_h // 2) * 2
    top_h = ((CANVAS_H - video_h) // 2 // 2) * 2
    bottom_y = top_h + video_h
    bottom_h = CANVAS_H - bottom_y

    canvas = Image.new("RGBA", (CANVAS_W, CANVAS_H), (8, 8, 12, 255))

    # --- TOP PANEL ---
    top_img = _decode_data_url(cfg.get("top_image_data"))
    if top_img is not None:
        top_panel = ImageOps.fit(top_img, (CANVAS_W, top_h), method=Image.Resampling.LANCZOS)
        # Subtle dark readability scrim over bottom half of top banner
        scrim = Image.new("RGBA", (CANVAS_W, top_h), (0, 0, 0, 72))
        top_panel = Image.alpha_composite(top_panel, scrim)
    else:
        top_panel = _draw_gradient_box(CANVAS_W, top_h, top_bg_start, top_bg_end, accent_hex, flip_glow=False)
    canvas.paste(top_panel, (0, 0))

    # --- BOTTOM PANEL ---
    bottom_img = _decode_data_url(cfg.get("bottom_image_data"))
    if bottom_img is not None:
        bottom_panel = ImageOps.fit(bottom_img, (CANVAS_W, bottom_h), method=Image.Resampling.LANCZOS)
        scrim_b = Image.new("RGBA", (CANVAS_W, bottom_h), (0, 0, 0, 78))
        bottom_panel = Image.alpha_composite(bottom_panel, scrim_b)
    else:
        bottom_panel = _draw_gradient_box(CANVAS_W, bottom_h, bottom_bg_start, bottom_bg_end, accent_hex, flip_glow=True)
    canvas.paste(bottom_panel, (0, bottom_y))

    draw = ImageDraw.Draw(canvas)

    # Accent divider lines framing the center video cleanly
    draw.rectangle((0, top_h - 6, CANVAS_W, top_h), fill=(*acc_rgb, 240))
    draw.rectangle((0, bottom_y, CANVAS_W, bottom_y + 6), fill=(*acc_rgb, 240))

    # --- TOP BADGE & TITLE ---
    top_badge = str(cfg.get("top_badge") or "").strip()
    top_title = str(cfg.get("top_title") or "").strip()
    title_font = _load_font(66, bold=True)
    badge_font = _load_font(34, bold=True)

    title_lines = _wrap_text(draw, top_title, title_font, max_width=940, max_lines=3)
    block_h = 0
    if top_badge:
        block_h += 74
    if title_lines:
        block_h += len(title_lines) * 80
    cur_y = max(90, int((top_h - block_h) / 2))

    if top_badge:
        bb = draw.textbbox((0, 0), top_badge, font=badge_font)
        bw = (bb[2] - bb[0]) + 46
        bh = (bb[3] - bb[1]) + 22
        bx = int((CANVAS_W - bw) / 2)
        draw.rounded_rectangle((bx, cur_y, bx + bw, cur_y + bh), radius=14, fill=(*acc_rgb, 238))
        draw.text((bx + 23, cur_y + 8), top_badge, font=badge_font, fill=(255, 255, 255, 255))
        cur_y += bh + 26

    if title_lines:
        _draw_outlined_centered_lines(
            draw,
            title_lines,
            title_font,
            CANVAS_W // 2,
            cur_y,
            title_rgb,
            line_gap=14,
            stroke_w=6,
        )

    # --- BOTTOM CAPTION & SUB ---
    bottom_caption = str(cfg.get("bottom_caption") or "").strip()
    bottom_sub = str(cfg.get("bottom_sub") or "").strip()
    cap_font = _load_font(48, bold=True)
    sub_font = _load_font(32, bold=False)

    cap_lines = _wrap_text(draw, bottom_caption, cap_font, max_width=940, max_lines=3)
    b_block_h = (len(cap_lines) * 62) + (56 if bottom_sub else 0)
    b_cur_y = bottom_y + max(64, int((bottom_h - b_block_h) / 2) - 20)

    if cap_lines:
        b_cur_y = _draw_outlined_centered_lines(
            draw,
            cap_lines,
            cap_font,
            CANVAS_W // 2,
            b_cur_y,
            caption_rgb,
            line_gap=12,
            stroke_w=5,
        )
        b_cur_y += 18

    if bottom_sub:
        sb = draw.textbbox((0, 0), bottom_sub, font=sub_font)
        sw = (sb[2] - sb[0]) + 40
        sh = (sb[3] - sb[1]) + 20
        sx = int((CANVAS_W - sw) / 2)
        draw.rounded_rectangle(
            (sx, b_cur_y, sx + sw, b_cur_y + sh),
            radius=12,
            fill=(15, 15, 22, 210),
            outline=(*acc_rgb, 210),
            width=3,
        )
        draw.text((sx + 20, b_cur_y + 8), bottom_sub, font=sub_font, fill=(248, 250, 252, 255))

    out = Path(out_path)
    out.parent.mkdir(parents=True, exist_ok=True)
    canvas.save(out, format="PNG")
    return {
        "canvas_path": str(out),
        "canvas_w": CANVAS_W,
        "canvas_h": CANVAS_H,
        "video_x": 0,
        "video_y": top_h,
        "video_w": CANVAS_W,
        "video_h": video_h,
    }


def _generate_stylized_banner_data_url(
    start_hex: str,
    end_hex: str,
    accent_hex: str,
    *,
    width: int = 720,
    height: int = 405,
    flip_glow: bool = False,
) -> str:
    """Create a rich stylized geometric/neon artwork banner PNG as a lightweight data URL."""
    img = _draw_gradient_box(width, height, start_hex, end_hex, accent_hex, flip_glow=flip_glow)
    draw = ImageDraw.Draw(img)
    acc = _hex_to_rgb(accent_hex, (239, 68, 68))

    # Diagonal energy rays & cinematic frame accents
    for offset in range(-height, width + height, 90):
        draw.line(
            [(offset, 0), (offset - int(height * 0.65), height)],
            fill=(acc[0], acc[1], acc[2], 24),
            width=18,
        )
    # Corner tech brackets
    m = 22
    L = 56
    for (x1, y1, x2, y2) in [
        (m, m, m + L, m), (m, m, m, m + L),
        (width - m, m, width - m - L, m), (width - m, m, width - m, m + L),
        (m, height - m, m + L, height - m), (m, height - m, m, height - m - L),
        (width - m, height - m, width - m - L, height - m), (width - m, height - m, width - m, height - m - L),
    ]:
        draw.line([(x1, y1), (x2, y2)], fill=(acc[0], acc[1], acc[2], 190), width=4)

    buf = io.BytesIO()
    img.convert("RGB").save(buf, format="JPEG", quality=86)
    b64 = base64.b64encode(buf.getvalue()).decode("ascii")
    return f"data:image/jpeg;base64,{b64}"


def generate_ai_shorts_theme(prompt: str = "", video_title: str = "") -> dict[str, Any]:
    """Generate a ready-to-use Shorts 9:16 Theme (copy + palette + stylized top/bottom banners)."""
    raw_prompt = str(prompt or "").strip()
    raw_title = str(video_title or "").strip()
    lower = f"{raw_prompt} {raw_title}".lower()

    # Choose best matching palette by niche keyword
    preset_id = "cinema_red"
    if any(k in lower for k in ("game", "tft", "liên minh", "lol", "đấu trường", "esport", "highlight")):
        preset_id = "gaming_gold"
    elif any(k in lower for k in ("tiên hiệp", "tu tiên", "kiếm hiệp", "hoạt hình 3d", "đấu phá")):
        preset_id = "xianxia_jade"
    elif any(k in lower for k in ("tổng tài", "chủ tịch", "ngôn tình", "báo thù", "hào môn")):
        preset_id = "boss_luxury"
    elif any(k in lower for k in ("anime", "manga", "chibi", "truyện tranh")):
        preset_id = "anime_pop"

    pal = THEME_PALETTES[preset_id]
    result: dict[str, Any] = {
        "enabled": True,
        "preset_id": preset_id,
        "name": f"AI · {pal['name']}",
        "top_bg_start": pal["top_bg_start"],
        "top_bg_end": pal["top_bg_end"],
        "bottom_bg_start": pal["bottom_bg_start"],
        "bottom_bg_end": pal["bottom_bg_end"],
        "accent_color": pal["accent_color"],
        "title_color": pal["title_color"],
        "caption_color": pal["caption_color"],
        "top_badge": "HOT TRENDING",
        "top_title": (raw_title or raw_prompt or "CỰC PHẨM KHÔNG THỂ BỎ LỠ").upper()[:54],
        "bottom_caption": "Theo dõi kênh để xem trọn bộ & phần tiếp theo!",
        "bottom_sub": "@ReupAI.Studio",
        "video_height": 700,
    }

    # Try fast AI (Groq first if configured -> fast Gemini lite -> fallback) with strict timeout
    try:
        from concurrent.futures import ThreadPoolExecutor, TimeoutError as FuturesTimeoutError
        from services import translator

        ai_prompt = f"""Bạn là chuyên gia thiết kế bìa Shorts/TikTok 9:16 triệu view.
Ý tưởng người dùng: {raw_prompt or "Review phim / Shorts nổi bật"}
Tiêu đề video: {raw_title or "(Chưa có)"}

Hãy trả về JSON gồm:
- "top_badge": nhãn ngắn 2-4 chữ in hoa (vd: "REVIEW PHIM HOT", "GAME HIGHLIGHT", "TỔNG TÀI BÁ ĐẠO")
- "top_title": tiêu đề lớn giật tít cực cuốn (tối đa 48 ký tự, in hoa)
- "bottom_caption": câu kêu gọi/nội dung ngắn phía dưới (tối đa 55 ký tự)
- "bottom_sub": tên thương hiệu ngắn (vd: "@KenhReviewHot")
- "preset_id": chọn 1 trong ["cinema_red", "gaming_gold", "xianxia_jade", "boss_luxury", "anime_pop"]
Chỉ trả JSON hợp lệ, không Markdown."""

        def _call_fast_ai() -> str:
            if translator._get_groq_api_key():
                try:
                    return translator._groq_generate_content(ai_prompt)
                except Exception:
                    pass
            if translator.OAUTH_CREDENTIALS or translator.client is not None:
                candidates = ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite", *translator.GEMINI_MODELS]
                for model_name in dict.fromkeys(candidates):
                    if not model_name or translator._is_model_exhausted(model_name):
                        continue
                    try:
                        text = (
                            translator._oauth_generate_content(model_name, ai_prompt)
                            if translator.OAUTH_CREDENTIALS
                            else translator.client.models.generate_content(
                                model=model_name,
                                contents=ai_prompt,
                                config=translator.types.GenerateContentConfig(
                                    temperature=0.5,
                                    response_mime_type="application/json",
                                ),
                            ).text
                        )
                        if text and str(text).strip():
                            return str(text)
                    except Exception:
                        continue
            return ""

        resp_text = ""
        if not translator._is_offline_mode():
            with ThreadPoolExecutor(max_workers=1) as pool:
                fut = pool.submit(_call_fast_ai)
                try:
                    resp_text = fut.result(timeout=14)
                except FuturesTimeoutError:
                    resp_text = ""

        if resp_text:
            cleaned = resp_text.strip()
            if cleaned.startswith("```"):
                cleaned = re.sub(r"^```(?:json)?\s*", "", cleaned)
                cleaned = re.sub(r"\s*```$", "", cleaned)
            parsed = json.loads(cleaned)
            if isinstance(parsed, dict):
                if parsed.get("preset_id") in THEME_PALETTES:
                    preset_id = parsed["preset_id"]
                    pal = THEME_PALETTES[preset_id]
                    result.update(
                        {
                            "preset_id": preset_id,
                            "top_bg_start": pal["top_bg_start"],
                            "top_bg_end": pal["top_bg_end"],
                            "bottom_bg_start": pal["bottom_bg_start"],
                            "bottom_bg_end": pal["bottom_bg_end"],
                            "accent_color": pal["accent_color"],
                            "title_color": pal["title_color"],
                            "caption_color": pal["caption_color"],
                        }
                    )
                for field, limit in (("top_badge", 28), ("top_title", 64), ("bottom_caption", 72), ("bottom_sub", 36)):
                    val = str(parsed.get(field) or "").strip()
                    if val:
                        result[field] = val[:limit]
    except Exception:
        pass

    result["top_image_data"] = _generate_stylized_banner_data_url(
        result["top_bg_start"], result["top_bg_end"], result["accent_color"], flip_glow=False
    )
    result["bottom_image_data"] = _generate_stylized_banner_data_url(
        result["bottom_bg_start"], result["bottom_bg_end"], result["accent_color"], flip_glow=True
    )
    return result
