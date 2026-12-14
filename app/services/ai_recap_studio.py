"""AI Movie Recap / Script Rewriter & SEO Pack Generator (Anti-Reuse Monetization)."""

from __future__ import annotations

import json
import re
from typing import Any

RECAP_STYLES: dict[str, str] = {
    "dramatic": "Kịch tính, hồi hộp, nhịp nhanh, nhấn mạnh plot twist và cảm xúc nhân vật",
    "funny": "Hài hước, cà khịa thông minh, ngôn ngữ trẻ trung cuốn hút kiểu review phim triệu view",
    "ceo_drama": "Drama tổng tài, vả mặt cực đã, tạo cao trào nghẹt thở ngay 3 giây đầu",
    "horror": "Kinh dị, rùng rợn, kể chậm rãi gây tò mò và ám ảnh",
    "knowledge": "Tóm tắt kiến thức súc tích, logic, dễ hiểu, có bài học đắt giá ở cuối",
}


def _strip_srt_metadata(text: str) -> str:
    """Remove SRT cue numbers and timestamp arrows so fallback narration stays clean readable text."""
    raw = str(text or "").replace("\r\n", "\n").replace("\r", "\n")
    lines = []
    for line in raw.splitlines():
        s = line.strip()
        if not s:
            continue
        if s.isdigit():
            continue
        if re.match(r"^\d{2}:\d{2}:\d{2}[,.]\d{3}\s*-->\s*\d{2}:\d{2}:\d{2}[,.]\d{3}$", s):
            continue
        s = re.sub(r"^\[\d{2}:\d{2}\s*-\s*\d{2}:\d{2}\]\s*", "", s).strip()
        if s:
            lines.append(s)
    return "\n".join(lines)


def _fallback_recap(title: str, source_text: str, style_key: str, target_minutes: int) -> dict[str, Any]:
    clean_title = (title or "Video Review").strip()
    snippet = re.sub(r"\s+", " ", _strip_srt_metadata(source_text).strip())
    words = snippet.split()
    chunk_count = max(3, min(6, target_minutes + 2))
    per_chunk = max(12, len(words) // chunk_count) if words else 0

    scenes: list[dict[str, Any]] = []
    sec_step = max(12, int((target_minutes * 60) / chunk_count))
    for i in range(chunk_count):
        start_s = i * sec_step
        end_s = (i + 1) * sec_step
        part = " ".join(words[i * per_chunk : (i + 1) * per_chunk]) if per_chunk else ""
        if i == 0:
            narration = f"Chỉ trong vài phút tới, bạn sẽ không tin nổi điều xảy ra trong {clean_title}. {part[:180]}"
        elif i == chunk_count - 1:
            narration = f"Cái kết khiến tất cả phải sững sờ: {part[:180] or 'mọi bí mật cuối cùng đã được phơi bày.'} Bạn nghĩ sao về cái kết này? Bình luận bên dưới nhé!"
        else:
            narration = f"Cao trào nối tiếp cao trào: {part[:220] or f'tình tiết bước ngoặt thứ {i} thay đổi hoàn toàn cục diện câu chuyện.'}"
        scenes.append(
            {
                "index": i + 1,
                "time_range": f"{start_s // 60:02d}:{start_s % 60:02d} - {end_s // 60:02d}:{end_s % 60:02d}",
                "narration": narration.strip(),
                "visual_cue": f"Cảnh #{i + 1}: cắt nhanh cận cảnh nhân vật / tình tiết chính",
            }
        )

    short_head = clean_title[:28].upper()
    return {
        "ok": True,
        "used_ai": False,
        "style": style_key,
        "hook_3s": f"Đừng chớp mắt! Điều sắp xảy ra trong {clean_title} sẽ khiến bạn nổi da gà.",
        "titles": [
            f"[Review Phim] {clean_title} — Cái Kết Khiến Ai Cũng Sững Sờ",
            f"Tóm Tắt {clean_title} Trong {target_minutes} Phút · Quá Đỉnh!",
            f"{clean_title}: Bí Mật Không Ai Ngờ Tới Ở Phút Cuối",
        ],
        "thumbnail_text": {"line1": short_head, "line2": "cái kết không ai ngờ tới"},
        "scenes": scenes,
        "seo_description": f"Review và tóm tắt nhanh {clean_title} bằng góc nhìn mới mẻ, dễ hiểu. Hãy đăng ký kênh để đón xem các tập tiếp theo!",
        "hashtags": ["#reviewphim", "#tomtatphim", "#phimhay", "#reupai", "#shorts"],
    }


def _extract_json_block(text: str) -> dict[str, Any] | None:
    raw = (text or "").strip()
    if not raw:
        return None
    fenced = re.search(r"```(?:json)?\s*(\{.*?\})\s*```", raw, flags=re.DOTALL)
    candidate = fenced.group(1) if fenced else raw
    start = candidate.find("{")
    end = candidate.rfind("}")
    if start == -1 or end <= start:
        return None
    try:
        parsed = json.loads(candidate[start : end + 1])
        return parsed if isinstance(parsed, dict) else None
    except Exception:
        return None


def compute_anti_reuse_score(source_text: str, scenes: list[dict[str, Any]]) -> int:
    """Estimate Anti-Reuse uniqueness percentage (0..100) comparing rewritten scenes vs source SRT."""
    rewritten = " ".join(str(s.get("narration") or "") for s in (scenes or []) if isinstance(s, dict)).strip()
    if not rewritten:
        return 0
    src_clean = re.sub(r"[^\w\s]+", " ", _strip_srt_metadata(source_text).lower()).split()
    new_clean = re.sub(r"[^\w\s]+", " ", rewritten.lower()).split()
    if len(src_clean) < 6 or len(new_clean) < 6:
        return 92
    src_3 = {tuple(src_clean[i : i + 3]) for i in range(len(src_clean) - 2)}
    new_3 = [tuple(new_clean[i : i + 3]) for i in range(len(new_clean) - 2)]
    if not new_3:
        return 90
    overlap = sum(1 for g in new_3 if g in src_3)
    uniqueness = 1.0 - (overlap / len(new_3))
    return max(15, min(99, int(round(uniqueness * 100))))


def _call_fast_recap_llm(prompt: str, *, temperature: float = 0.65) -> tuple[str, str]:
    """Call Groq or Gemini with short timeouts and return (raw_text, model_label)."""
    from concurrent.futures import ThreadPoolExecutor, TimeoutError as _FutureTimeout
    from services import translator
    from google.genai import types as genai_types

    if translator._is_offline_mode():
        return "", ""

    def _invoke_model(m_name: str) -> str:
        if translator.OAUTH_CREDENTIALS:
            return translator._oauth_generate_content(m_name, prompt)
        resp = translator.client.models.generate_content(
            model=m_name,
            contents=prompt,
            config=genai_types.GenerateContentConfig(
                temperature=temperature,
                response_mime_type="application/json",
            ),
        )
        return resp.text or ""

    if translator._get_groq_api_key():
        try:
            _pool = ThreadPoolExecutor(max_workers=1)
            fut = _pool.submit(translator._groq_generate_content, prompt)
            try:
                groq_out = fut.result(timeout=12.0)
            except _FutureTimeout:
                _pool.shutdown(wait=False, cancel_futures=True)
                groq_out = ""
            else:
                _pool.shutdown(wait=False)
            if groq_out and str(groq_out).strip():
                return str(groq_out), "groq"
        except Exception:
            pass

    for model in translator.GEMINI_MODELS:
        if not model or translator._is_model_exhausted(model):
            continue
        if not translator.OAUTH_CREDENTIALS and translator.client is None:
            break
        try:
            _pool = ThreadPoolExecutor(max_workers=1)
            fut = _pool.submit(_invoke_model, model)
            try:
                text_out = fut.result(timeout=14.0)
            except _FutureTimeout:
                _pool.shutdown(wait=False, cancel_futures=True)
                translator._mark_model_exhausted(model, ttl=90, permanent=False)
                continue
            else:
                _pool.shutdown(wait=False)
            if text_out and str(text_out).strip():
                return str(text_out), model
        except Exception as err:
            err_low = str(err).lower()
            if "429" in err_low or "quota" in err_low or "resource_exhausted" in err_low:
                translator._mark_model_exhausted(model, ttl=45, permanent=False)
            elif "503" in err_low or "unavailable" in err_low or "high demand" in err_low:
                translator._mark_model_exhausted(model, ttl=90, permanent=False)
            elif "404" in err_low or "not_found" in err_low:
                translator._mark_model_exhausted(model, permanent=True)
            continue
    return "", ""


def generate_recap_script(
    *,
    title: str,
    source_text: str = "",
    style: str = "dramatic",
    target_minutes: int = 3,
    language: str = "vi",
    character_lock: str = "",
    custom_instructions: str = "",
) -> dict[str, Any]:
    """Generate an original, monetization-safe movie recap / review script via Gemini/Groq."""
    clean_title = (title or "").strip()
    if not clean_title and not (source_text or "").strip():
        raise ValueError("Vui lòng nhập tên phim/chủ đề hoặc dán nội dung/SRT nguồn.")
    style_key = style if style in RECAP_STYLES else "dramatic"
    style_desc = RECAP_STYLES[style_key]
    mins = max(1, min(15, int(target_minutes or 3)))
    excerpt = _strip_srt_metadata(source_text).strip()[:10000]
    char_block = f"TÊN NHÂN VẬT / THUẬT NGỮ BẮT BUỘC GIỮ ĐÚNG: {character_lock.strip()}\n" if str(character_lock or "").strip() else ""
    instr_block = f"CHỈ THỊ RIÊNG CỦA NGƯỜI DÙNG: {custom_instructions.strip()}\n" if str(custom_instructions or "").strip() else ""

    prompt = (
        "Bạn là biên kịch Review Phim & Tóm tắt video triệu view trên YouTube/TikTok.\n"
        f"Chủ đề / Tên video: {clean_title or 'Video nguồn'}\n"
        f"Phong cách kể chuyện: {style_desc}\n"
        f"Thời lượng mục tiêu: khoảng {mins} phút (ngôn ngữ đầu ra: {language}).\n"
        f"{char_block}{instr_block}"
        "Yêu cầu BẮT BUỘC: Viết lại 100% bằng lời văn kể chuyện sáng tạo mới (không dịch nguyên văn từng câu) để tránh lỗi Reused Content YouTube.\n"
        f"Nội dung / Phụ đề gốc tham khảo:\n{excerpt or '(Chưa có phụ đề gốc — hãy xây dựng khung kịch bản cuốn hút theo tên phim/chủ đề)'}\n\n"
        "Trả về DUY NHẤT một JSON object hợp lệ với cấu trúc:\n"
        "{\n"
        '  "hook_3s": "Câu mở đầu gây sốc 3 giây đầu",\n'
        '  "titles": ["Tiêu đề CTR cao 1", "Tiêu đề 2", "Tiêu đề 3"],\n'
        '  "thumbnail_text": {"line1": "CHỮ IN HOA NGẮN 3-5 TỪ", "line2": "dòng phụ 4-6 từ"},\n'
        '  "scenes": [{"index": 1, "time_range": "00:00 - 00:25", "narration": "Lời đọc voice tự nhiên", "visual_cue": "Gợi ý cảnh cắt ghép"}],\n'
        '  "seo_description": "Mô tả YouTube chuẩn SEO 2-3 câu",\n'
        '  "hashtags": ["#reviewphim", "#tomtatphim"]\n'
        "}"
    )

    def _parse_recap_payload(raw_text: str, model_label: str) -> dict[str, Any] | None:
        parsed = _extract_json_block(raw_text)
        if parsed and isinstance(parsed.get("scenes"), list) and parsed["scenes"]:
            scenes = parsed["scenes"][:12]
            return {
                "ok": True,
                "used_ai": True,
                "model": model_label,
                "style": style_key,
                "anti_reuse_score": compute_anti_reuse_score(excerpt, scenes),
                "hook_3s": str(parsed.get("hook_3s") or ""),
                "titles": [str(t) for t in (parsed.get("titles") or [])[:5]],
                "thumbnail_text": parsed.get("thumbnail_text") or {"line1": clean_title[:24].upper(), "line2": "xem ngay"},
                "scenes": scenes,
                "seo_description": str(parsed.get("seo_description") or ""),
                "hashtags": [str(h) for h in (parsed.get("hashtags") or [])[:10]],
            }
        return None

    try:
        raw_out, model_label = _call_fast_recap_llm(prompt, temperature=0.65)
        if raw_out:
            result = _parse_recap_payload(raw_out, model_label)
            if result:
                return result
    except Exception:
        pass
    fb = _fallback_recap(clean_title, excerpt, style_key, mins)
    fb["anti_reuse_score"] = compute_anti_reuse_score(excerpt, fb.get("scenes") or [])
    return fb


SCENE_REWRITE_DIRECTIONS: dict[str, str] = {
    "shorter": "Rút gọn thật súc tích (giảm ~35% số từ) để giọng AI đọc nhanh gọn, giữ nguyên ý chính.",
    "dramatic": "Viết lại kịch tính, gay cấn, tạo cao trào nghẹt thở và gây tò mò mạnh.",
    "funny": "Viết lại hài hước, cà khịa thông minh, ngôn ngữ trẻ trung cuốn hút kiểu review triệu view.",
    "curious": "Viết lại theo kiểu bỏ lửng gây tò mò (cliffhanger), kéo người xem muốn xem tiếp ngay.",
}


def rewrite_single_scene(
    *,
    narration: str,
    direction: str = "dramatic",
    title: str = "",
    style: str = "dramatic",
) -> dict[str, Any]:
    """Rewrite a single recap scene narration according to a quick creator direction."""
    text = str(narration or "").strip()
    if not text:
        raise ValueError("Phân đoạn chưa có lời đọc để viết lại.")
    dir_key = direction if direction in SCENE_REWRITE_DIRECTIONS else "dramatic"
    prompt = (
        "Bạn là biên kịch Review Phim tiếng Việt chuyên nghiệp.\n"
        f"Phim / Chủ đề: {title or 'Video Review'}\n"
        f"Yêu cầu chỉnh sửa phân đoạn: {SCENE_REWRITE_DIRECTIONS[dir_key]}\n"
        f"Lời đọc hiện tại:\n{text}\n\n"
        'Trả về DUY NHẤT 1 JSON hợp lệ: {"narration": "Lời đọc tiếng Việt mới tự nhiên, không markdown, không giải thích"}'
    )
    raw_out, model_label = _call_fast_recap_llm(prompt, temperature=0.7)
    parsed = _extract_json_block(raw_out) if raw_out else None
    new_text = str((parsed or {}).get("narration") or "").strip()
    if not new_text:
        if dir_key == "shorter":
            words = text.split()
            new_text = " ".join(words[: max(8, int(len(words) * 0.65))]) + ("." if len(words) > 10 else "")
        else:
            new_text = text
    return {"ok": True, "narration": new_text, "model": model_label or "local"}


def generate_content_calendar_ai(
    *,
    niche: str = "Review Phim / Anime",
    days: int = 14,
    channel_goal: str = "",
) -> dict[str, Any]:
    """Generate a real AI 7-14 day content calendar with best posting times, formats (16:9 / Shorts), and hooks."""
    from datetime import datetime, timedelta

    total = 7 if int(days or 14) <= 7 else 14
    clean_niche = str(niche or "").strip() or "Review Phim / Anime"
    now = datetime.now()
    weekdays = ["Th 2", "Th 3", "Th 4", "Th 5", "Th 6", "Th 7", "CN"]
    best_times = ["11:30", "18:00", "20:30"]

    prompt = (
        "Bạn là chuyên gia chiến lược kênh YouTube/TikTok/Facebook Reels tại Việt Nam.\n"
        f"Ngách / Chủ đề kênh: {clean_niche}\n"
        + (f"Mục tiêu kênh: {channel_goal.strip()}\n" if str(channel_goal or "").strip() else "")
        + f"Hãy lập kế hoạch nội dung {total} ngày liên tiếp (xen kẽ hợp lý giữa Video dài 16:9 và Shorts 9:16 hút đề xuất).\n"
        "Trả về DUY NHẤT 1 JSON hợp lệ:\n"
        '{"days": [{"day": 1, "format": "Video 16:9", "platform": "youtube", "best_time": "18:00", "topic": "Tiêu đề ý tưởng CTR hấp dẫn bằng tiếng Việt", "hook_3s": "Câu mở đầu 3 giây"}]}'
    )
    raw_out, model_label = _call_fast_recap_llm(prompt, temperature=0.72)
    parsed = _extract_json_block(raw_out) if raw_out else None
    ai_days = parsed.get("days") if isinstance(parsed, dict) and isinstance(parsed.get("days"), list) else []

    fallback_topics = [
        f"{clean_niche}: Tập mở màn gây bão với cú twist phút cuối",
        f"Shorts 45s: Khoảnh khắc đỉnh cao nhất của {clean_niche}",
        f"Tóm tắt nhanh {clean_niche} — Bí mật không ai ngờ tới",
        f"Top 3 tình tiết vả mặt cực đã trong {clean_niche}",
        f"Shorts: 30 giây giải mã nhân vật bí ẩn nhất",
        f"Review trọn bộ {clean_niche} — Cái kết khiến người xem sững sờ",
        f"Hậu trường & chi tiết ẩn 99% người xem bỏ lỡ",
    ]
    items = []
    for idx in range(total):
        dt = now + timedelta(days=idx)
        date_label = f"{weekdays[dt.weekday()]}, {dt.day:02d}/{dt.month:02d}"
        src = ai_days[idx] if idx < len(ai_days) and isinstance(ai_days[idx], dict) else {}
        fmt = str(src.get("format") or ("Shorts 9:16" if idx % 2 == 1 else "Video 16:9"))
        plat = str(src.get("platform") or ("tiktok" if "Shorts" in fmt and idx % 4 == 3 else "youtube")).lower()
        if plat not in {"youtube", "facebook", "tiktok"}:
            plat = "youtube"
        items.append({
            "id": f"day-{idx + 1}-{int(dt.timestamp())}",
            "dateLabel": date_label,
            "bestTime": str(src.get("best_time") or best_times[idx % len(best_times)]),
            "format": fmt,
            "platform": plat,
            "topic": str(src.get("topic") or fallback_topics[idx % len(fallback_topics)]).strip(),
            "hook_3s": str(src.get("hook_3s") or "").strip(),
            "videoKey": "",
            "done": False,
        })
    return {"ok": True, "used_ai": bool(ai_days), "model": model_label or "template", "days": items}


# ---------------------------------------------------------------------------
# AI Script-to-Video Renderer (TTS + Gemini AI Scene Art + Ken Burns + NVENC)
# ---------------------------------------------------------------------------
import base64
import shutil
import subprocess
import sys
import tempfile
import textwrap
import time
from pathlib import Path
from typing import Callable


def _find_ffmpeg() -> str | None:
    bundle = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parents[2]))
    binary = bundle / "bin" / "ffmpeg.exe"
    if binary.is_file():
        return str(binary)
    return shutil.which("ffmpeg")


def _has_nvenc(ffmpeg: str) -> bool:
    try:
        from services.gpu_boost import probe_h264_encoder

        return probe_h264_encoder("h264_nvenc")
    except Exception:
        return False


def _generate_gemini_scene_image(prompt: str, dest: Path, aspect_ratio: str) -> bool:
    """Attempt to generate a cinematic scene frame using user's connected Gemini OAuth."""
    try:
        from services.gemini_oauth import authorized_request, get_project_id

        if not get_project_id():
            return False
        orient = "vertical 9:16 portrait cinematic frame" if aspect_ratio == "9:16" else "widescreen 16:9 cinematic movie still"
        full_prompt = (
            f"Create a dramatic, photorealistic {orient}, moody film lighting, ultra sharp, NO text, NO watermark, NO subtitles. "
            f"Scene description: {prompt[:420]}"
        )
        for model in ("gemini-2.5-flash-image", "gemini-2.0-flash-exp-image-generation"):
            url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
            resp = authorized_request(
                "POST",
                url,
                json={
                    "contents": [{"role": "user", "parts": [{"text": full_prompt}]}],
                    "generationConfig": {"responseModalities": ["IMAGE"]},
                },
                timeout=35,
            )
            if resp.status_code != 200:
                continue
            data = resp.json()
            for cand in data.get("candidates") or []:
                for part in (cand.get("content") or {}).get("parts") or []:
                    inline = part.get("inlineData") or part.get("inline_data")
                    if inline and inline.get("data"):
                        raw = base64.b64decode(inline["data"])
                        if len(raw) > 2048:
                            dest.write_bytes(raw)
                            return True
    except Exception:
        pass
    return False


def _render_cinematic_card_image(
    dest: Path,
    *,
    width: int,
    height: int,
    scene_index: int,
    title: str,
    visual_cue: str,
) -> None:
    """Fallback cinematic dark-film artwork frame using Pillow (never fails)."""
    from PIL import Image, ImageDraw, ImageFont

    palettes = [
        ((18, 22, 38), (9, 11, 18), (16, 185, 129)),
        ((34, 16, 28), (10, 11, 18), (245, 158, 11)),
        ((16, 30, 38), (8, 11, 17), (56, 189, 248)),
        ((30, 18, 44), (10, 10, 18), (168, 85, 247)),
    ]
    c_top, c_bot, accent = palettes[(scene_index - 1) % len(palettes)]
    img = Image.new("RGB", (width, height), c_bot)
    draw = ImageDraw.Draw(img)
    for y in range(0, height, 4):
        t = y / max(1, height)
        r = int(c_top[0] * (1 - t) + c_bot[0] * t)
        g = int(c_top[1] * (1 - t) + c_bot[1] * t)
        b = int(c_top[2] * (1 - t) + c_bot[2] * t)
        draw.rectangle((0, y, width, y + 4), fill=(r, g, b))

    # Subtle cinematic accent bar & frame
    margin = int(min(width, height) * 0.06)
    draw.rectangle((margin, margin, width - margin, height - margin), outline=(255, 255, 255), width=1)
    draw.rectangle((margin, margin, margin + 120, margin + 6), fill=accent)

    def _font(sz: int):
        for fp in ("C:/Windows/Fonts/segoeuib.ttf", "C:/Windows/Fonts/arialbd.ttf", "C:/Windows/Fonts/segoeui.ttf"):
            if Path(fp).is_file():
                try:
                    return ImageFont.truetype(fp, size=sz)
                except OSError:
                    pass
        return ImageFont.load_default()

    f_badge = _font(max(22, int(width * 0.028)))
    f_title = _font(max(32, int(width * 0.044)))
    f_sub = _font(max(22, int(width * 0.026)))

    draw.text((margin + 24, margin + 28), f"CẢNH #{scene_index}", fill=accent, font=f_badge)
    wrap_w = 22 if width < height else 34
    y_cur = int(height * 0.34)
    for line in textwrap.wrap(title or "ReupAI Review", width=wrap_w)[:3]:
        draw.text((margin + 24, y_cur), line, fill=(248, 250, 252), font=f_title)
        y_cur += int(f_title.size * 1.3)
    y_cur += 16
    for line in textwrap.wrap(visual_cue or "", width=wrap_w + 8)[:3]:
        draw.text((margin + 24, y_cur), line, fill=(148, 163, 184), font=f_sub)
        y_cur += int(f_sub.size * 1.35)

    img.save(dest, format="JPEG", quality=92)


def _overlay_caption_on_frame(src: Path, dest: Path, *, width: int, height: int, caption: str) -> None:
    """Scale/crop scene artwork to exact output size and burn crisp bottom caption box."""
    from PIL import Image, ImageDraw, ImageFont

    with Image.open(src) as raw:
        im = raw.convert("RGB")
        src_ratio = im.width / max(1, im.height)
        dst_ratio = width / max(1, height)
        if src_ratio > dst_ratio:
            new_h = height
            new_w = int(height * src_ratio)
        else:
            new_w = width
            new_h = int(width / src_ratio)
        im = im.resize((max(width, new_w), max(height, new_h)), Image.Resampling.LANCZOS)
        left = max(0, (im.width - width) // 2)
        top = max(0, (im.height - height) // 2)
        im = im.crop((left, top, left + width, top + height)).convert("RGBA")

    if caption.strip():
        overlay = Image.new("RGBA", (width, height), (0, 0, 0, 0))
        odraw = ImageDraw.Draw(overlay)
        box_h = int(height * 0.24)
        odraw.rectangle((0, height - box_h, width, height), fill=(7, 9, 15, 185))
        im = Image.alpha_composite(im, overlay).convert("RGB")
        draw = ImageDraw.Draw(im)
        font_sz = max(26, int(min(width, height) * 0.042))
        font = None
        for fp in ("C:/Windows/Fonts/segoeuib.ttf", "C:/Windows/Fonts/arialbd.ttf", "C:/Windows/Fonts/segoeui.ttf"):
            if Path(fp).is_file():
                try:
                    font = ImageFont.truetype(fp, size=font_sz)
                    break
                except OSError:
                    pass
        font = font or ImageFont.load_default()
        wrap_chars = 28 if width < height else 46
        lines = textwrap.wrap(" ".join(caption.split()), width=wrap_chars)[:3]
        total_h = len(lines) * int(font_sz * 1.28)
        y_start = height - box_h + max(14, (box_h - total_h) // 2)
        for line in lines:
            bbox = draw.textbbox((0, 0), line, font=font)
            tw = bbox[2] - bbox[0]
            tx = max(24, (width - tw) // 2)
            draw.text((tx + 2, y_start + 2), line, fill=(0, 0, 0), font=font)
            draw.text((tx, y_start), line, fill=(255, 255, 255), font=font)
            y_start += int(font_sz * 1.28)
    else:
        im = im.convert("RGB")

    im.save(dest, format="JPEG", quality=92)


def render_recap_video(
    *,
    title: str,
    scenes: list[dict[str, Any]],
    output_dir: Path,
    aspect_ratio: str = "9:16",
    voice: str = "Trúc Ly",
    visual_mode: str = "ai_image",
    on_progress: Callable[[int, str], None] | None = None,
) -> dict[str, Any]:
    """Render an AI Review script directly into a complete voiced & subtitled MP4 video."""
    ffmpeg = _find_ffmpeg()
    if not ffmpeg:
        raise RuntimeError("Không tìm thấy FFmpeg để xuất video AI.")
    valid_scenes = [s for s in (scenes or []) if isinstance(s, dict) and str(s.get("narration") or "").strip()]
    if not valid_scenes:
        raise ValueError("Kịch bản chưa có cảnh nào để xuất video.")

    from services.tts import generate_tts, get_audio_duration

    w, h = (720, 1280) if aspect_ratio == "9:16" else (1280, 720)
    if _has_nvenc(ffmpeg):
        selected_encoder = "h264_nvenc"
    else:
        try:
            from services.final_renderer import select_best_h264_encoder

            selected_encoder = select_best_h264_encoder()
            if selected_encoder == "h264_nvenc":
                selected_encoder = "libx264"
        except Exception:
            try:
                from services.gpu_boost import select_h264_encoder

                selected_encoder = select_h264_encoder()
                if selected_encoder == "h264_nvenc":
                    selected_encoder = "libx264"
            except Exception:
                selected_encoder = "libx264"
    output_dir.mkdir(parents=True, exist_ok=True)
    slug = re.sub(r"[^a-zA-Z0-9_-]+", "_", (title or "ai_recap").strip())[:40].strip("_") or "ai_recap"
    final_path = output_dir / f"{slug}_{int(time.time())}.mp4"

    total = len(valid_scenes)
    with tempfile.TemporaryDirectory(prefix="reupai_recap_") as tmp:
        tmp_dir = Path(tmp)
        segment_paths: list[Path] = []

        for idx, sc in enumerate(valid_scenes, start=1):
            narration = str(sc.get("narration") or "").strip()
            visual_cue = str(sc.get("visual_cue") or narration[:120]).strip()
            base_pct = int(((idx - 1) / total) * 85)
            if on_progress:
                on_progress(base_pct + 2, f"Cảnh {idx}/{total}: Đang tạo giọng đọc AI ({voice})…")

            wav_path = tmp_dir / f"scene_{idx:02d}.wav"
            used_clone = False
            try:
                from services.voice_cloning import get_custom_voice_by_name_or_id, synthesize_with_custom_voice

                custom_rec = get_custom_voice_by_name_or_id(voice)
                if custom_rec is not None:
                    used_clone = synthesize_with_custom_voice(narration, wav_path, custom_rec)
            except Exception:
                used_clone = False
            if not used_clone:
                fallback_voice = "Trúc Ly" if str(voice).startswith("clone:") else voice
                generate_tts(narration, str(wav_path), voice_override=fallback_voice)
            dur = max(2.5, float(get_audio_duration(str(wav_path)) or 3.5) + 0.35)

            if on_progress:
                on_progress(base_pct + int(35 / total), f"Cảnh {idx}/{total}: Đang tạo hình ảnh cảnh…")

            raw_img = tmp_dir / f"scene_{idx:02d}_raw.jpg"
            used_ai_img = False
            if visual_mode == "ai_image":
                used_ai_img = _generate_gemini_scene_image(f"{title}. {visual_cue}", raw_img, aspect_ratio)
            if not used_ai_img:
                _render_cinematic_card_image(
                    raw_img,
                    width=w,
                    height=h,
                    scene_index=idx,
                    title=title,
                    visual_cue=visual_cue,
                )

            framed_img = tmp_dir / f"scene_{idx:02d}_framed.jpg"
            _overlay_caption_on_frame(raw_img, framed_img, width=w, height=h, caption=narration)

            if on_progress:
                on_progress(base_pct + int(60 / total), f"Cảnh {idx}/{total}: Đang dựng video chuyển động Ken Burns…")

            seg_mp4 = tmp_dir / f"seg_{idx:02d}.mp4"
            fps = 25
            frames = max(50, int(round(dur * fps)))
            zoom_filter = (
                f"zoompan=z='min(zoom+0.0008,1.10)':d={frames}:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s={w}x{h}:fps={fps},"
                "format=yuv420p"
            )
            def _recap_vcodec_args(enc: str) -> list[str]:
                if enc == "h264_nvenc":
                    return ["-c:v", "h264_nvenc", "-preset", "p2", "-cq", "23", "-pix_fmt", "yuv420p"]
                if enc == "h264_qsv":
                    return ["-c:v", "h264_qsv", "-preset", "veryfast", "-global_quality", "22", "-pix_fmt", "yuv420p"]
                if enc == "h264_amf":
                    return ["-c:v", "h264_amf", "-quality", "speed", "-rc", "cqp", "-qp_i", "21", "-qp_p", "22", "-pix_fmt", "yuv420p"]
                return ["-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-threads", "0", "-pix_fmt", "yuv420p"]

            encoders_to_try = [selected_encoder, "libx264"] if selected_encoder != "libx264" else ["libx264"]
            for enc_idx, enc in enumerate(encoders_to_try):
                cmd = [
                    ffmpeg, "-y", "-hide_banner", "-loglevel", "error",
                    "-loop", "1", "-i", str(framed_img),
                    "-i", str(wav_path),
                    "-vf", zoom_filter,
                    *_recap_vcodec_args(enc),
                    "-c:a", "aac", "-b:a", "160k", "-ar", "44100", "-ac", "2",
                    "-t", f"{dur:.2f}",
                    "-shortest",
                    str(seg_mp4),
                ]
                try:
                    subprocess.run(
                        cmd,
                        check=True,
                        capture_output=True,
                        timeout=180,
                        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
                    )
                    selected_encoder = enc
                    break
                except subprocess.CalledProcessError:
                    seg_mp4.unlink(missing_ok=True)
                    if enc_idx + 1 >= len(encoders_to_try):
                        raise
            segment_paths.append(seg_mp4)

        if on_progress:
            on_progress(92, "Đang ghép hoàn chỉnh các cảnh thành file MP4…")

        concat_list = tmp_dir / "concat.txt"
        concat_list.write_text(
            "\n".join(f"file '{p.as_posix()}'" for p in segment_paths),
            encoding="utf-8",
        )
        subprocess.run(
            [
                ffmpeg, "-y", "-hide_banner", "-loglevel", "error",
                "-f", "concat", "-safe", "0", "-i", str(concat_list),
                "-c", "copy", "-movflags", "+faststart",
                str(final_path),
            ],
            check=True,
            capture_output=True,
            timeout=120,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )

    if on_progress:
        on_progress(100, f"Hoàn tất! Đã xuất video AI ({final_path.name}).")
    return {
        "ok": True,
        "filename": final_path.name,
        "output_path": str(final_path.resolve()),
        "relative_path": f"output/recap/{final_path.name}",
        "scenes_count": total,
        "aspect_ratio": aspect_ratio,
        "encoder": selected_encoder,
    }
