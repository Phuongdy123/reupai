"""Unit tests for Tab 'Ghi lại' (UI state presets) and all Tab 'Nâng cao' features."""

from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "app"))

from services import final_renderer, silence_trimmer, translator, vocal_separator


class AdvancedAndPresetsTests(unittest.TestCase):
    def test_process_request_preserves_all_advanced_fields(self):
        from web.server import ProcessRequest

        req = ProcessRequest(
            video_id="BV1i1dZBAEdE",
            url="https://www.bilibili.com/video/BV1i1dZBAEdE/",
            mode="voiceover",
            anti_reuse=True,
            anti_reuse_zoom=1.06,
            anti_reuse_speed=1.05,
            anti_reuse_mirror=True,
            anti_reuse_color=True,
            trim_silence=True,
            vocal_separation=True,
            multi_voice=True,
            secondary_voice="Nam Minh",
            floating_tag_enabled=True,
            floating_tag_text="@ReupAI_Official",
            outro_cta_enabled=True,
            outro_cta_text="Đăng ký kênh để xem tập tiếp theo!",
            glossary="萧炎 = Tiêu Viêm\n斗气 = Đấu Khí",
        )
        dumped = req.model_dump(exclude_none=True)
        self.assertTrue(dumped["anti_reuse"])
        self.assertEqual(dumped["anti_reuse_zoom"], 1.06)
        self.assertEqual(dumped["anti_reuse_speed"], 1.05)
        self.assertTrue(dumped["anti_reuse_mirror"])
        self.assertTrue(dumped["anti_reuse_color"])
        self.assertTrue(dumped["trim_silence"])
        self.assertTrue(dumped["vocal_separation"])
        self.assertTrue(dumped["multi_voice"])
        self.assertEqual(dumped["secondary_voice"], "Nam Minh")
        self.assertTrue(dumped["floating_tag_enabled"])
        self.assertEqual(dumped["floating_tag_text"], "@ReupAI_Official")
        self.assertTrue(dumped["outro_cta_enabled"])
        self.assertEqual(dumped["outro_cta_text"], "Đăng ký kênh để xem tập tiếp theo!")
        self.assertIn("Tiêu Viêm", dumped["glossary"])

    def test_anti_reuse_zoom_mirror_color_and_speed_filters(self):
        region = {
            "video": {"width": 1920, "height": 1080},
            "blur": {"x": 200, "y": 900, "width": 1520, "height": 120},
            "subtitle": {"x": 960, "y": 960},
            "blur_enabled": True,
        }
        with tempfile.TemporaryDirectory() as folder:
            ass_file = Path(folder) / "sub.ass"
            ass_file.write_text("[Script Info]\nTitle: test\n", encoding="utf-8")

            with patch.object(final_renderer, "ANTI_REUSE_ENABLED", True), \
                 patch.object(final_renderer, "ANTI_REUSE_ZOOM", 1.04), \
                 patch.object(final_renderer, "ANTI_REUSE_SPEED", 1.03), \
                 patch.object(final_renderer, "ANTI_REUSE_MIRROR", True), \
                 patch.object(final_renderer, "ANTI_REUSE_COLOR", True), \
                 patch.object(final_renderer, "AUTO_BRAND_BLUR_ENABLED", False), \
                 patch.object(final_renderer, "OUTPUT_ASPECT_RATIO", None):
                flt = final_renderer.build_video_filter(region, ass_path_override=str(ass_file))
                atempo = final_renderer._anti_reuse_atempo_filter()

            self.assertIn("hflip", flt)
            self.assertIn("eq=contrast=", flt)
            self.assertIn("setpts=PTS/1.0300", flt)
            self.assertEqual(atempo, "atempo=1.0300")
            # Mirror must happen BEFORE subtitles so Vietnamese subtitles remain un-mirrored.
            self.assertLess(flt.index("hflip"), flt.index("subtitles=filename="))

            with patch.object(final_renderer, "ANTI_REUSE_ENABLED", False), \
                 patch.object(final_renderer, "ANTI_REUSE_MIRROR", False), \
                 patch.object(final_renderer, "ANTI_REUSE_COLOR", False), \
                 patch.object(final_renderer, "AUTO_BRAND_BLUR_ENABLED", False), \
                 patch.object(final_renderer, "OUTPUT_ASPECT_RATIO", None):
                flt_off = final_renderer.build_video_filter(region, ass_path_override=str(ass_file))
                atempo_off = final_renderer._anti_reuse_atempo_filter()

            self.assertNotIn("hflip", flt_off)
            self.assertNotIn("eq=contrast=", flt_off)
            self.assertNotIn("setpts=PTS/", flt_off)
            self.assertEqual(atempo_off, "")

    def test_floating_anti_reup_tag_and_outro_cta_filters(self):
        region = {
            "video": {"width": 1280, "height": 720},
            "blur": {"x": 100, "y": 580, "width": 1080, "height": 90},
            "subtitle": {"x": 640, "y": 625},
            "blur_enabled": True,
        }
        with tempfile.TemporaryDirectory() as folder:
            ass_file = Path(folder) / "sub.ass"
            ass_file.write_text("[Script Info]\nTitle: test\n", encoding="utf-8")

            with patch.object(final_renderer, "FLOATING_TAG_ENABLED", True), \
                 patch.object(final_renderer, "FLOATING_TAG_TEXT", "@ReupAI.cloud"), \
                 patch.object(final_renderer, "OUTRO_CTA_ENABLED", True), \
                 patch.object(final_renderer, "OUTRO_CTA_TEXT", "Đăng ký kênh ngay!"), \
                 patch.object(final_renderer, "AUTO_BRAND_BLUR_ENABLED", False), \
                 patch.object(final_renderer, "OUTPUT_ASPECT_RATIO", None):
                flt = final_renderer.build_video_filter(
                    region,
                    ass_path_override=str(ass_file),
                    outro_cta_start_override=55.0,
                )

            self.assertIn("with_floating_tag", flt)
            self.assertIn("@ReupAI.cloud", flt)
            self.assertIn("sin(", flt)
            self.assertIn("cos(", flt)
            self.assertIn("with_cta", flt)
            self.assertIn("Đăng ký kênh ngay!", flt)
            self.assertIn("enable='gte(t,55.00)'", flt)

            with patch.object(final_renderer, "FLOATING_TAG_ENABLED", False), \
                 patch.object(final_renderer, "FLOATING_TAG_TEXT", ""), \
                 patch.object(final_renderer, "OUTRO_CTA_ENABLED", False), \
                 patch.object(final_renderer, "AUTO_BRAND_BLUR_ENABLED", False):
                flt_plain = final_renderer.build_video_filter(
                    region,
                    ass_path_override=str(ass_file),
                    outro_cta_start_override=55.0,
                )
            self.assertNotIn("with_floating_tag", flt_plain)
            self.assertNotIn("with_cta", flt_plain)

    def test_series_glossary_is_injected_into_translation_prompt(self):
        batch = [{"id": 1, "start": "00:00:01,000", "end": "00:00:03,000", "text": "萧炎修炼斗气"}]
        with patch.object(translator, "GLOSSARY_TEXT", "萧炎 = Tiêu Viêm\n斗气 = Đấu Khí"):
            prompt_with = translator.build_prompt(batch, target_language="vi")
        self.assertIn("TỪ ĐIỂN THUẬT NGỮ", prompt_with)
        self.assertIn("萧炎 = Tiêu Viêm", prompt_with)
        self.assertIn("斗气 = Đấu Khí", prompt_with)

        with patch.object(translator, "GLOSSARY_TEXT", ""):
            prompt_without = translator.build_prompt(batch, target_language="vi")
        self.assertNotIn("TỪ ĐIỂN THUẬT NGỮ", prompt_without)

    def test_trim_silence_and_vocal_separation_handle_missing_binaries_safely(self):
        with tempfile.TemporaryDirectory() as folder:
            missing_file = Path(folder) / "missing.mp4"
            out_dir = Path(folder) / "out"
            out_dir.mkdir(exist_ok=True)

            with patch.object(vocal_separator, "_find_ffmpeg", return_value=None):
                self.assertIsNone(vocal_separator.separate_vocals_preserve_sfx(missing_file, out_dir))

            with patch.object(silence_trimmer, "_find_binary", return_value=None):
                res = silence_trimmer.trim_video_silence(missing_file, out_dir / "trimmed.mp4")
                self.assertFalse(bool(res and Path(res).is_file()))

    def test_saved_presets_and_last_config_persist_in_library_db(self):
        from services import library_db, source_db

        with tempfile.TemporaryDirectory() as folder:
            db_path = Path(folder) / "test_reup.db"
            with patch.object(source_db, "DB_PATH", db_path):
                source_db.init_db()
                library_db.ensure_schema()
                presets = {
                    "Review Phim Pro": {
                        "processVoice": "Hải Đăng",
                        "anti_reuse": True,
                        "anti_reuse_mirror": False,
                        "processFloatingTagText": "@KenhPhimHay",
                    }
                }
                library_db.save_ui_state(1, "process_presets_v2", presets)
                restored = library_db.load_ui_state(1, "process_presets_v2")
                self.assertEqual(restored["Review Phim Pro"]["processVoice"], "Hải Đăng")
                self.assertTrue(restored["Review Phim Pro"]["anti_reuse"])
                self.assertEqual(restored["Review Phim Pro"]["processFloatingTagText"], "@KenhPhimHay")

                last_cfg = {"config": {"processVoice": "Trúc Ly", "trim_silence": True}, "savedAt": 123456, "presetName": "Review Phim Pro"}
                library_db.save_ui_state(1, "process_last_config_v2", last_cfg)
                restored_last = library_db.load_ui_state(1, "process_last_config_v2")
                self.assertEqual(restored_last["presetName"], "Review Phim Pro")
                self.assertTrue(restored_last["config"]["trim_silence"])

    def test_auto_glossary_detects_dialogue_characters_and_han_viet_names(self):
        from services import translator
        from web.server import ProcessRequest

        # ProcessRequest defaults auto_glossary to True and accepts explicit False
        req_default = ProcessRequest(url="https://example.com/demo", video_id="demo_auto_gloss", channel="default")
        self.assertTrue(req_default.auto_glossary)
        req_off = ProcessRequest(url="https://example.com/demo", video_id="demo_auto_gloss_off", channel="default", auto_glossary=False)
        self.assertFalse(req_off.auto_glossary)

        # merge_glossary_entries keeps user overrides first and appends new AI Hán Việt entries
        merged = translator.merge_glossary_entries(
            "萧炎 = Tiêu Viêm (Tùy chỉnh)\n斗气 => Đấu Khí",
            [
                {"source": "萧炎", "target": "Tiêu Viêm", "type": "character"},
                {"source": "顾总", "target": "Cố Tổng", "type": "character"},
                {"source": "林凡", "target": "Lâm Phàm", "type": "character"},
            ],
        )
        self.assertIn("萧炎 = Tiêu Viêm (Tùy chỉnh)", merged)
        self.assertIn("斗气 = Đấu Khí", merged)
        self.assertIn("顾总 = Cố Tổng", merged)
        self.assertIn("林凡 = Lâm Phàm", merged)
        self.assertEqual(merged.count("萧炎 ="), 1)

        # extract_auto_glossary parses Gemini JSON response cleanly
        fake_json = (
            '{"entries": ['
            '{"source": "林凡", "target": "Lâm Phàm", "type": "character"}, '
            '{"source": "顾总", "target": "Cố Tổng", "type": "character"}, '
            '{"source": "萧炎", "target": "Tiêu Viêm", "type": "character"}'
            ']}'
        )
        with patch.object(translator, "_is_offline_mode", return_value=False), \
             patch.object(translator, "OAUTH_CREDENTIALS", object()), \
             patch.object(translator, "_oauth_generate_content", return_value=fake_json):
            entries = translator.extract_auto_glossary(
                [{"text": "林凡，你敢得罪顾总吗？"}, {"text": "萧炎师兄回来了！"}],
                source_language="zh",
                target_language="vi",
                title="霸道顾总与林凡",
                existing_glossary="萧炎 = Tiêu Viêm",
            )
        sources = [e["source"] for e in entries]
        self.assertIn("林凡", sources)
        self.assertIn("顾总", sources)
        self.assertNotIn("萧炎", sources)  # already in existing_glossary
        self.assertEqual(entries[0]["target"], "Lâm Phàm")

    def test_discover_sort_tags_map_to_bilibili_orders(self):
        from services.youtube_discovery import _resolve_bilibili_order

        self.assertEqual(_resolve_bilibili_order("newest"), "pubdate")
        self.assertEqual(_resolve_bilibili_order("likes"), "stow")
        self.assertEqual(_resolve_bilibili_order("hot"), "totalrank")
        self.assertEqual(_resolve_bilibili_order("views"), "click")
        self.assertEqual(_resolve_bilibili_order("comments"), "dm")

    def test_auto_pipeline_respects_selective_platforms_and_single_video_cover(self):
        import os as _os
        import time as _time
        from unittest.mock import patch
        from services.auto_pipeline import get_auto_pipeline_run, start_auto_pipeline_run

        with patch.dict(_os.environ, {"REUP_OFFLINE_MODE": "1"}):
            run = start_auto_pipeline_run(
                {
                    "target_kind": "video",
                    "target_label": "Demo Single Video",
                    "video_id": "vid_single_1",
                    "cover_path": "/api/cover?url=https%3A%2F%2Fexample.com%2Fthumb.jpg",
                    "platforms": [],
                },
                resolve_videos_fn=lambda cfg: [{"video_id": "vid_single_1", "title": "Demo Single Video", "cover_path": cfg["cover_path"]}],
                run_video_fn=lambda v, pcfg, on_prog: (
                    on_prog(50, "Đang dịch…"),
                    {"video_id": v["video_id"], "title": v["title"], "output_path": "", "relative_path": "", "filename": "demo.mp4"},
                )[1],
            )
            self.assertEqual(run["platforms"], [])
            self.assertEqual(run["schedule_time"], "Chỉ xuất máy")
            self.assertEqual(run["current_video"]["cover_path"], "/api/cover?url=https%3A%2F%2Fexample.com%2Fthumb.jpg")
            for _ in range(30):
                cur = get_auto_pipeline_run(run["run_id"])
                if cur and cur.get("status") in {"completed", "error"}:
                    break
                _time.sleep(0.05)
            done = get_auto_pipeline_run(run["run_id"])
            self.assertEqual(done["status"], "completed")
            self.assertEqual(done["platforms"], [])

    def test_shorts_theme_canvas_ai_generator_and_ffmpeg_filter(self):
        from PIL import Image
        from services import final_renderer, translator
        from services.shorts_theme_renderer import generate_ai_shorts_theme, render_shorts_theme_canvas

        with patch.object(translator, "_is_offline_mode", return_value=True):
            ai_theme = generate_ai_shorts_theme("Game TFT vàng neon highlight", "Teamfight Tactics")
        self.assertTrue(ai_theme["enabled"])
        self.assertEqual(ai_theme["preset_id"], "gaming_gold")
        self.assertTrue(ai_theme["top_image_data"].startswith("data:image/jpeg;base64,"))
        self.assertTrue(ai_theme["bottom_image_data"].startswith("data:image/jpeg;base64,"))

        with tempfile.TemporaryDirectory() as tmp:
            canvas_file = Path(tmp) / "theme.png"
            geom = render_shorts_theme_canvas(ai_theme, canvas_file)
            self.assertTrue(canvas_file.is_file())
            with Image.open(canvas_file) as im:
                self.assertEqual(im.size, (1080, 1920))
            self.assertEqual(geom["video_w"], 1080)
            self.assertEqual(geom["video_h"], 700)

        region = {
            "video": {"width": 1920, "height": 1080},
            "subtitle_blur": {"x": 200, "y": 900, "width": 1520, "height": 120},
            "watermark_blurs": [],
        }
        with patch.object(final_renderer, "OUTPUT_ASPECT_RATIO", "shorts"), \
             patch.object(final_renderer, "SHORTS_THEME", ai_theme), \
             patch.object(final_renderer, "ANTI_REUSE_ENABLED", False), \
             patch.object(final_renderer, "ANTI_REUSE_MIRROR", False), \
             patch.object(final_renderer, "ANTI_REUSE_COLOR", False), \
             patch.object(final_renderer, "FLOATING_TAG_ENABLED", False), \
             patch.object(final_renderer, "OUTRO_CTA_ENABLED", False), \
             patch.object(final_renderer, "LOGO_MODE", "none"):
            vf = final_renderer.build_video_filter(region)
        self.assertIn("[shorts_theme_bg]", vf)
        self.assertIn("[shorts_mid]", vf)
        self.assertIn("overlay=x=0:y=610", vf)

    def test_translator_prompt_includes_video_title_and_homophone_repair_rules(self):
        from services import translator

        batch = [
            {"id": 1, "text": "豆角的味道"},
            {"id": 2, "text": "拉鸡的味道"},
            {"id": 3, "text": "我有足足神夫妻"},
        ]
        with patch.object(translator, "VIDEO_TITLE", "宿舍不洗澡哥"):
            prompt = translator.build_prompt(batch, source_language="zh", target_language="vi")
        self.assertIn("宿舍不洗澡哥", prompt)
        self.assertIn("TIÊU ĐỀ / NGỮ CẢNH VIDEO", prompt)
        self.assertIn("SỬA LỖI NGHE NHẦM ĐỒNG ÂM", prompt)

    def test_transcriber_preserves_silent_intro_instead_of_pulling_first_cue_to_zero(self):
        from services.transcriber import _tighten_segment_timestamps

        # Case 1: Whisper stretched 5-char line from 0.08s -> 11.75s across silent intro
        s1, e1 = _tighten_segment_timestamps(0.08, 11.75, "豆角的味道", words=None, prev_end=0.0)
        self.assertGreaterEqual(s1, 8.0)
        self.assertAlmostEqual(e1, 11.75, places=2)

        # Case 2: Word-level timestamps show actual speech starts at 9.8s
        class _Word:
            def __init__(self, start, end, word):
                self.start = start
                self.end = end
                self.word = word

        s2, e2 = _tighten_segment_timestamps(
            0.08,
            11.75,
            "臭脚的味道",
            words=[_Word(9.8, 10.6, "臭脚"), _Word(10.6, 11.5, "的味道")],
            prev_end=0.0,
        )
        self.assertGreaterEqual(s2, 9.5)
        self.assertLessEqual(e2, 11.75)

    def test_bilingual_srt_export_and_ocr_region_resolution(self):
        from services.subtitle_export import export_subtitle_file
        from services.subtitle_ocr import _resolve_ocr_pixel_box

        with tempfile.TemporaryDirectory() as tmp:
            tdir = Path(tmp)
            zh_srt = tdir / "chinese.srt"
            vi_srt = tdir / "vietnamese.srt"
            zh_srt.write_text("1\n00:00:01,000 --> 00:00:03,000\n你好世界\n\n2\n00:00:04,000 --> 00:00:06,000\n救大命\n", encoding="utf-8")
            vi_srt.write_text("1\n00:00:01,000 --> 00:00:03,000\nXin chào thế giới\n\n2\n00:00:04,000 --> 00:00:06,000\nTrời ơi cứu mạng\n", encoding="utf-8")

            out = export_subtitle_file(vi_srt, tdir, bilingual_source=zh_srt, srt_mode="bilingual")
            raw_bytes = out.read_bytes()
            self.assertTrue(raw_bytes.startswith(b"\xef\xbb\xbf"))  # UTF-8 BOM for Windows apps
            content = out.read_text(encoding="utf-8-sig")
            self.assertIn("你好世界", content)
            self.assertIn("Xin chào thế giới", content)
            self.assertIn("救大命", content)
            self.assertIn("Trời ơi cứu mạng", content)

            txt_out = tdir / "final_sub.txt"
            self.assertTrue(txt_out.exists())
            txt_bytes = txt_out.read_bytes()
            self.assertTrue(txt_bytes.startswith(b"\xef\xbb\xbf"))
            txt_content = txt_out.read_text(encoding="utf-8-sig")
            self.assertIn("你好世界", txt_content)
            self.assertIn("Xin chào thế giới", txt_content)
            self.assertIn("-->", txt_content)

        # Verify api_result upgrades monolingual/missing final_sub.srt to bilingual when chinese.srt exists
        import web.server as srv
        orig_job_dir_for = srv.job_dir_for
        with tempfile.TemporaryDirectory() as tmp2:
            jdir = Path(tmp2)
            (jdir / "chinese.srt").write_text("1\n00:00:01,000 --> 00:00:03,000\n禁止你!\n", encoding="utf-8")
            (jdir / "vietnamese.srt").write_text("1\n00:00:01,000 --> 00:00:03,000\nCấm ông đấy!\n", encoding="utf-8")
            (jdir / "final_sub.srt").write_text("1\n00:00:01,000 --> 00:00:03,000\nCấm ông đấy!\n", encoding="utf-8")
            srv.job_dir_for = lambda ch, vid: jdir
            try:
                resp_srt = srv.api_result("vid1", channel="default", mode="subtitle", output_format="srt")
                resp_txt = srv.api_result("vid1", channel="default", mode="subtitle", output_format="txt")
                srt_body = Path(resp_srt.path).read_text(encoding="utf-8-sig")
                txt_body = Path(resp_txt.path).read_text(encoding="utf-8-sig")
                self.assertIn("禁止你!", srt_body)
                self.assertIn("Cấm ông đấy!", srt_body)
                self.assertIn("禁止你!", txt_body)
                self.assertIn("Cấm ông đấy!", txt_body)
            finally:
                srv.job_dir_for = orig_job_dir_for

        box = _resolve_ocr_pixel_box({"x": 0.1, "y": 0.75, "width": 0.8, "height": 0.15}, 1280, 720)
        self.assertIsNotNone(box)
        self.assertEqual(len(box), 4)
        self.assertGreater(box[2], 900)

    def test_standardized_translation_models_tone_context_and_prefilter(self):
        from services import translator
        from services.transcriber import _prepare_speech_clarity_audio
        from web.server import ProcessRequest

        # Full Flash models should be prioritized ahead of Flash Lite in fallback order
        self.assertLess(
            translator.GEMINI_MODELS.index("gemini-3.6-flash"),
            translator.GEMINI_MODELS.index("gemini-3.1-flash-lite"),
        )
        prompt = translator.build_prompt(
            [{"id": 1, "text": "火鸡面不成了"}],
            previous_context="0: 宿舍半夜偷吃",
            target_language="vi",
            translation_tone="comedy",
            next_context="2: 救大命啊",
        )
        self.assertIn("火鸡面=mì cay", prompt)
        self.assertIn("VĂN PHONG HÀI HƯỚC", prompt)
        self.assertIn("NGỮ CẢNH CÁC CÂU SẮP TỚI", prompt)
        self.assertIn("救大命啊", prompt)

        path_out, tmp_out = _prepare_speech_clarity_audio("non_existent_dummy.wav")
        self.assertEqual(path_out, "non_existent_dummy.wav")
        self.assertIsNone(tmp_out)

        req = ProcessRequest(
            url="https://www.bilibili.com/video/BV1test123",
            video_id="BV1test123",
            translation_model="gemini-3.1-pro-preview",
            translation_tone="drama",
        )
        self.assertEqual(req.translation_model, "gemini-3.1-pro-preview")
        self.assertEqual(req.translation_tone, "drama")

        # Exercise translate_all loop directly (ensures upcoming context slicing has no NameError)
        orig_translate_batch = translator.translate_batch
        orig_save_ckpt = translator.save_checkpoint
        orig_load_ckpt = translator.load_checkpoint
        orig_save_roles = translator._save_speaker_roles
        try:
            translator.load_checkpoint = lambda *a, **kw: []
            translator.save_checkpoint = lambda *a, **kw: None
            translator._save_speaker_roles = lambda *a, **kw: None
            translator.translate_batch = lambda b, *a, **kw: [{"id": x["id"], "text": f"VI:{x['text']}"} for x in b]
            out_all = translator.translate_all([{"id": 1, "start": "00:00:00,000", "end": "00:00:01,000", "text": "你好"}], source_hash="testhash")
            self.assertEqual(out_all[0]["translated_text"], "VI:你好")
        finally:
            translator.translate_batch = orig_translate_batch
            translator.save_checkpoint = orig_save_ckpt
            translator.load_checkpoint = orig_load_ckpt
            translator._save_speaker_roles = orig_save_roles

    def test_whisper_initial_prompt_story_brief_and_post_qa_polish(self):
        from services import translator
        from services.transcriber import build_whisper_initial_prompt

        zh_prompt = build_whisper_initial_prompt(language=None, video_title="苗疆少女龙小满", glossary="龙小满 = Long Tiểu Mãn")
        self.assertIsNotNone(zh_prompt)
        self.assertIn("简体中文", zh_prompt)
        self.assertIn("龙小满", zh_prompt)

        en_prompt = build_whisper_initial_prompt(language="en", video_title="Funny Cat Review")
        self.assertIsNotNone(en_prompt)
        self.assertNotIn("简体中文", en_prompt)
        self.assertIn("Funny Cat Review", en_prompt)

        orig_brief = translator.STORY_BRIEF
        try:
            translator.STORY_BRIEF = "Long Tiểu Mãn là NỮ (cô ấy); xưng tôi - cậu."
            prompt = translator.build_prompt([{"id": 1, "text": "龙小满来了"}], target_language="vi")
            self.assertIn("HỒ SƠ CỐT TRUYỆN", prompt)
            self.assertIn("Long Tiểu Mãn là NỮ", prompt)
            self.assertIn("SÁT NGHĨA CHUẨN 100%", prompt)
            self.assertIn("KHÔNG phóng tác", prompt)
        finally:
            translator.STORY_BRIEF = orig_brief

        self.assertEqual(
            translator._polish_translated_line("47: Long Tiểu Mãn liếc nhìn cậu cả đêm.", original_text="龙小曼撇了你一夜", target_language="vi"),
            "Long Tiểu Mãn liếc nhìn cậu một cái.",
        )
        self.assertEqual(
            translator._polish_translated_line("Mì gà cay ngon quá!", original_text="火鸡面太好吃了", target_language="vi"),
            "Mì cay ngon quá!",
        )

        # Auto genre detection should inject domain vocabulary (e.g. xianxia: sư phụ, cơ duyên, tiểu đệ)
        g_key, g_prof = translator.detect_video_genre_profile("修仙第一天，师父带小弟去秘境抢机缘")
        self.assertEqual(g_key, "xianxia")
        self.assertIsNotNone(g_prof)
        xianxia_prompt = translator.build_prompt(
            [{"id": 1, "text": "师父，这处秘境里的机缘归小弟了吗"}],
            target_language="vi",
            translation_tone="faithful",
        )
        self.assertIn("Tu tiên", xianxia_prompt)
        self.assertIn("sư phụ", xianxia_prompt)
        self.assertIn("cơ duyên", xianxia_prompt)
        self.assertIn("tiểu đệ", xianxia_prompt)
        self.assertIn("SÁT NGHĨA CHUẨN 100%", xianxia_prompt)

        d_key, _ = translator.detect_video_genre_profile("霸总离婚后，少爷才知道夫人是豪门千金")
        self.assertEqual(d_key, "drama")

        # Verify adjacent overlap deduplication & 琴鼓 -> Tình Cổ fix
        self.assertEqual(
            translator._polish_translated_line("Một con Tứ Chuyển Mê Cầm Cổ.", original_text="一只四转迷琴骨", target_language="vi"),
            "Một con Tứ Chuyển Mê Tình Cổ.",
        )
        overlap_rows = [
            {"id": 11, "translated_text": "mình sẽ nhét con Tình Cổ này vào trong miệng của Đinh Đông Cơ."},
            {"id": 12, "translated_text": "vào trong miệng của Đinh Đông Cơ."},
        ]
        self.assertEqual(translator._dedupe_adjacent_overlap(overlap_rows), 1)
        self.assertEqual(overlap_rows[0]["translated_text"], "mình sẽ nhét con Tình Cổ này,")
        self.assertEqual(overlap_rows[1]["translated_text"], "vào trong miệng của Đinh Đông Cơ.")


if __name__ == "__main__":
    unittest.main()
