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


def generate_recap_script(
    *,
    title: str,
    source_text: str = "",
    style: str = "dramatic",
    target_minutes: int = 3,
    language: str = "vi",
) -> dict[str, Any]:
    """Generate an original, monetization-safe movie recap / review script via Gemini."""
    clean_title = (title or "").strip()
    if not clean_title and not (source_text or "").strip():
        raise ValueError("Vui lòng nhập tên phim/chủ đề hoặc dán nội dung/SRT nguồn.")
    style_key = style if style in RECAP_STYLES else "dramatic"
    style_desc = RECAP_STYLES[style_key]
    mins = max(1, min(15, int(target_minutes or 3)))
    excerpt = _strip_srt_metadata(source_text).strip()[:10000]

    prompt = (
        "Bạn là biên kịch Review Phim & Tóm tắt video triệu view trên YouTube/TikTok.\n"
        f"Chủ đề / Tên video: {clean_title or 'Video nguồn'}\n"
        f"Phong cách kể chuyện: {style_desc}\n"
        f"Thời lượng mục tiêu: khoảng {mins} phút (ngôn ngữ đầu ra: {language}).\n"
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
            return {
                "ok": True,
                "used_ai": True,
                "model": model_label,
                "style": style_key,
                "hook_3s": str(parsed.get("hook_3s") or ""),
                "titles": [str(t) for t in (parsed.get("titles") or [])[:5]],
                "thumbnail_text": parsed.get("thumbnail_text") or {"line1": clean_title[:24].upper(), "line2": "xem ngay"},
                "scenes": parsed["scenes"][:12],
                "seo_description": str(parsed.get("seo_description") or ""),
                "hashtags": [str(h) for h in (parsed.get("hashtags") or [])[:10]],
            }
        return None

    try:
        from services import translator
        from google.genai import types as genai_types

        if translator._is_offline_mode():
            return _fallback_recap(clean_title, excerpt, style_key, mins)

        from concurrent.futures import ThreadPoolExecutor, TimeoutError as _FutureTimeout

        def _invoke_model(m_name: str) -> str:
            if translator.OAUTH_CREDENTIALS:
                return translator._oauth_generate_content(m_name, prompt)
            resp = translator.client.models.generate_content(
                model=m_name,
                contents=prompt,
                config=genai_types.GenerateContentConfig(
                    temperature=0.65,
                    response_mime_type="application/json",
                ),
            )
            return resp.text or ""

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
                result = _parse_recap_payload(text_out, model)
                if result:
                    return result
            except Exception as err:
                err_low = str(err).lower()
                if "429" in err_low or "quota" in err_low or "resource_exhausted" in err_low:
                    translator._mark_model_exhausted(model, ttl=45, permanent=False)
                elif "503" in err_low or "unavailable" in err_low or "high demand" in err_low:
                    translator._mark_model_exhausted(model, ttl=90, permanent=False)
                elif "404" in err_low or "not_found" in err_low:
                    translator._mark_model_exhausted(model, permanent=True)
                continue

        if translator._get_groq_api_key():
            try:
                groq_out = translator._groq_generate_content(prompt)
                result = _parse_recap_payload(groq_out, "groq")
                if result:
                    return result
            except Exception:
                pass
    except Exception:
        pass

    return _fallback_recap(clean_title, excerpt, style_key, mins)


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
        proc = subprocess.run(
            [ffmpeg, "-hide_banner", "-encoders"],
            capture_output=True,
            text=True,
            timeout=3,
            check=False,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        return "h264_nvenc" in (proc.stdout or "")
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
    use_nvenc = _has_nvenc(ffmpeg)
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
            vcodec_args = (
                ["-c:v", "h264_nvenc", "-preset", "p2", "-cq", "23"]
                if use_nvenc
                else ["-c:v", "libx264", "-preset", "veryfast", "-crf", "23"]
            )
            cmd = [
                ffmpeg, "-y", "-hide_banner", "-loglevel", "error",
                "-loop", "1", "-i", str(framed_img),
                "-i", str(wav_path),
                "-vf", zoom_filter,
                *vcodec_args,
                "-c:a", "aac", "-b:a", "160k", "-ar", "44100", "-ac", "2",
                "-t", f"{dur:.2f}",
                "-shortest",
                str(seg_mp4),
            ]
            subprocess.run(
                cmd,
                check=True,
                capture_output=True,
                timeout=180,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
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
        "encoder": "h264_nvenc" if use_nvenc else "libx264",
    }
