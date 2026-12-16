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


def _trim_at_word(text: str, limit: int) -> str:
    clean = " ".join(str(text or "").split()).strip()
    if len(clean) <= limit:
        return clean
    clipped = clean[:limit].rsplit(" ", 1)[0].strip()
    return clipped or clean[:limit].strip()


def generate_ctr_copy(
    source_title: str,
    *,
    episode_hint: str = "",
    instructions: str = "",
    style: str = "dramatic",
    timeout_seconds: float = 14.0,
) -> dict[str, Any]:
    """Generate source-grounded Vietnamese CTR thumbnail copy, titles, badge & SEO tags."""
    from concurrent.futures import ThreadPoolExecutor, TimeoutError as _FutureTimeout
    from services.ai_recap_studio import _extract_json_block, generate_recap_script

    real_title = " ".join(str(source_title or "").split()).strip() or "Video ReupAI"
    detected_ep = str(episode_hint or "").strip()
    extra_note = str(instructions or "").strip()

    prompt = (
        "Bạn là biên tập viên YouTube Việt Nam chuyên đặt tiêu đề & chữ Thumbnail CTR cực cuốn, tự nhiên như người Việt nói (TUYỆT ĐỐI không dịch word-by-word kiểu máy móc/ngố, TUYỆT ĐỐI không bịa nội dung khác với tên gốc).\n"
        f"Tên gốc của video nguồn: {real_title}\n"
        + (f"Gợi ý số tập: {detected_ep}\n" if detected_ep else "")
        + (f"Yêu cầu thêm từ người dùng: {extra_note}\n" if extra_note else "")
        + "Nhiệm vụ: Tham chiếu CHÍNH XÁC ý nghĩa từ tên gốc trên rồi biên tập lại thành chữ Thumbnail tiếng Việt hấp dẫn, gọn gàng, đúng ngữ cảnh:\n"
        "Trả về DUY NHẤT 1 JSON hợp lệ (không markdown, không giải thích):\n"
        "{\n"
        '  "line1": "DÒNG CHỮ CHÍNH IN HOA, 4-6 từ tiếng Việt cực bắt mắt, tối đa 32 ký tự, nguyên từ không bị cắt nửa chữ",\n'
        '  "line2": "Dòng phụ tiếng Việt tự nhiên bổ nghĩa cho dòng chính, 5-9 từ, tối đa 44 ký tự, nguyên từ",\n'
        '  "badge": "Nhãn góc trên trái 1-2 từ (VD: REVIEW, ANIME, PHIM HAY, DRAMA, TỔNG HỢP)",\n'
        '  "episode_badge": "Nhãn số tập góc trên phải nếu tên gốc có số tập/phần/full (VD: TẬP 1, TẬP 1-5, FULL TẬP), nếu video lẻ không có số tập thì để chuỗi rỗng",\n'
        '  "titles": ["3 tiêu đề YouTube tiếng Việt tự nhiên sát tên gốc, mỗi tiêu đề <= 75 ký tự"],\n'
        '  "hook_3s": "1 câu hook mở đầu tự nhiên <= 44 ký tự"\n'
        "}"
    )

    def _call_fast_ctr_ai() -> dict[str, Any] | None:
        from services import translator

        if translator._get_groq_api_key():
            try:
                txt = translator._groq_generate_content(prompt)
                parsed = _extract_json_block(txt)
                if parsed and (parsed.get("line1") or parsed.get("titles")):
                    return parsed
            except Exception:
                pass
        if translator.OAUTH_CREDENTIALS or translator.client is not None:
            candidates = ["gemini-2.5-flash-lite", "gemini-2.5-flash", *getattr(translator, "GEMINI_MODELS", [])]
            for model_name in dict.fromkeys(candidates):
                if not model_name or translator._is_model_exhausted(model_name):
                    continue
                try:
                    txt = (
                        translator._oauth_generate_content(model_name, prompt)
                        if translator.OAUTH_CREDENTIALS
                        else translator.client.models.generate_content(
                            model=model_name,
                            contents=prompt,
                            config=translator.types.GenerateContentConfig(
                                temperature=0.55,
                                response_mime_type="application/json",
                            ),
                        ).text
                    )
                    parsed = _extract_json_block(str(txt or ""))
                    if parsed and (parsed.get("line1") or parsed.get("titles")):
                        return parsed
                except Exception:
                    continue
        return None

    ai_data: dict[str, Any] | None = None
    try:
        with ThreadPoolExecutor(max_workers=1) as pool:
            fut = pool.submit(_call_fast_ctr_ai)
            ai_data = fut.result(timeout=max(4.0, float(timeout_seconds)))
    except (_FutureTimeout, Exception):
        ai_data = None

    if ai_data:
        line1 = _trim_at_word(str(ai_data.get("line1") or "").upper(), 34)
        line2 = _trim_at_word(str(ai_data.get("line2") or ""), 46)
        badge = _trim_at_word(str(ai_data.get("badge") or "").upper(), 14)
        ep_badge = _trim_at_word(str(ai_data.get("episode_badge") or detected_ep).upper(), 16)
        titles = [str(t).strip() for t in (ai_data.get("titles") or []) if str(t).strip()][:3]
        if not titles and line1:
            titles = [f"{line1} — {line2}".strip(" —")]
        return {
            "ok": True,
            "source_title": real_title,
            "line1": line1 or _trim_at_word(real_title.upper(), 34),
            "line2": line2 or _trim_at_word(str(ai_data.get("hook_3s") or ""), 46),
            "badge": badge,
            "episode_badge": ep_badge,
            "titles": titles or [_trim_at_word(real_title, 75)],
            "hook_3s": line2 or _trim_at_word(str(ai_data.get("hook_3s") or ""), 46),
            "seo_description": f"{real_title} — {line1} {line2}".strip(),
            "hashtags": ["#reviewphim", "#phimhay", "#tomtatphim", "#reupai"],
        }

    # Graceful fallback if offline / no AI key
    source_text = extra_note or real_title
    res = generate_recap_script(
        title=real_title,
        source_text=source_text,
        style=style or "dramatic",
        target_minutes=2,
        language="vi",
    )
    titles = [str(t).strip() for t in (res.get("titles") or []) if str(t).strip()][:3] or [_trim_at_word(real_title, 75)]
    line1 = _trim_at_word(titles[0].upper(), 34)
    line2 = _trim_at_word(str(res.get("hook_3s") or (titles[1] if len(titles) > 1 else "")), 46)
    return {
        "ok": True,
        "source_title": real_title,
        "line1": line1,
        "line2": line2,
        "badge": "",
        "episode_badge": detected_ep,
        "titles": titles,
        "hook_3s": line2,
        "seo_description": str(res.get("seo_description") or ""),
        "hashtags": [str(h) for h in (res.get("hashtags") or []) if str(h).strip()],
    }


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
