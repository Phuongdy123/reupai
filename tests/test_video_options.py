"""Smoke tests for language selection and rendered subtitle themes."""

from pathlib import Path
from types import SimpleNamespace
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "app"))
from services import final_renderer, transcriber


class VideoOptionsTests(unittest.TestCase):
    def test_whisper_receives_selected_language(self):
        with patch.object(transcriber, "_chunkable_wav_duration", return_value=None), patch.object(
            transcriber, "_transcribe_once", return_value=([], SimpleNamespace(language="ja", language_probability=1, duration=1))
        ) as run:
            transcriber.transcribe("unused.wav", language="ja")
            self.assertEqual(run.call_args.args, ("unused.wav", "ja"))

    def test_auto_language_leaves_detection_to_whisper(self):
        with patch.object(transcriber, "_chunkable_wav_duration", return_value=None), patch.object(
            transcriber, "_transcribe_once", return_value=([], SimpleNamespace(language="vi", language_probability=1, duration=1))
        ) as run:
            transcriber.transcribe("unused.wav", language=None)
            self.assertEqual(run.call_args.args, ("unused.wav", None))

    def test_subtitle_theme_changes_ass_style(self):
        region = {"video": {"width": 1080, "height": 1920}, "blur": {"x": 50, "y": 1500, "width": 980, "height": 180}, "subtitle": {"x": 540, "y": 1580}, "blur_enabled": True}
        with tempfile.TemporaryDirectory() as folder:
            source = Path(folder) / "sub.srt"
            output = Path(folder) / "sub.ass"
            source.write_text("1\n00:00:00,000 --> 00:00:02,000\nXin chào\n", encoding="utf-8")
            with patch.object(final_renderer, "SRT_PATH", str(source)), patch.object(final_renderer, "ASS_PATH", str(output)), patch.object(final_renderer, "SUBTITLE_STYLE", "box"):
                final_renderer.create_ass(region)
            self.assertIn("&H99101010", output.read_text(encoding="utf-8-sig"))
            self.assertIn("Dialogue: 0", output.read_text(encoding="utf-8-sig"))

    def test_long_cue_keeps_fixed_font_size_and_paginates_sequentially(self):
        region = {
            "video": {"width": 1920, "height": 1080},
            "blur": {"x": 0, "y": 820, "width": 1920, "height": 140},
            "subtitle": {"x": 960, "y": 895},
            "blur_enabled": True,
        }
        long_text = (
            "Nhưng đó là sai lầm. Giữa những người yêu nhau luôn tồn tại một cán cân "
            "quyền lực rõ rệt. Kẻ phục tùng và người được phục tùng, kẻ bị thao túng "
            "và người thao túng, đó là cuộc chiến giữa kẻ thắng và người thua."
        )
        with tempfile.TemporaryDirectory() as folder:
            source = Path(folder) / "sub.srt"
            output = Path(folder) / "sub.ass"
            source.write_text(
                f"1\n00:00:01,000 --> 00:00:07,000\n{long_text}\n",
                encoding="utf-8",
            )
            with patch.object(final_renderer, "SRT_PATH", str(source)), \
                 patch.object(final_renderer, "ASS_PATH", str(output)), \
                 patch.object(final_renderer, "FONT_SIZE_OVERRIDE", None):
                final_renderer.create_ass(region)
            ass_text = output.read_text(encoding="utf-8-sig")
            dialogues = [line for line in ass_text.splitlines() if line.startswith("Dialogue:")]
            self.assertGreaterEqual(len(dialogues), 3)
            # Fixed base font size across every chunk (no shrinking down to fit).
            expected_fs = f"\\fs{final_renderer.base_font_size(1920, 1080, 1920, 140)}"
            for row in dialogues:
                self.assertIn(expected_fs, row)
            # Contiguous timestamps from 0:00:01.00 to 0:00:07.00 with zero gap/overlap.
            times = [row.split(",")[1:3] for row in dialogues]
            self.assertEqual(times[0][0], "0:00:01.00")
            self.assertEqual(times[-1][1], "0:00:07.00")
            for idx in range(len(times) - 1):
                self.assertEqual(times[idx][1], times[idx + 1][0])

    def test_tight_cue_speeds_up_pages_without_dropping_words(self):
        chunks = final_renderer.paginate_subtitle_cue(
            "Một câu dịch rất dài với rất nhiều từ cần hiển thị nhanh trong khoảng thời gian ngắn để không bị chậm nhịp thoại tiếp theo",
            1.0,
            3.0,
            font_size=54,
            max_width=900.0,
            blur_height=180.0,
        )
        self.assertGreaterEqual(len(chunks), 2)
        self.assertAlmostEqual(chunks[0]["start"], 1.0, places=2)
        self.assertAlmostEqual(chunks[-1]["end"], 3.0, places=2)
        for chunk in chunks:
            self.assertLess(chunk["start"], chunk["end"])
            self.assertLessEqual(len(chunk["lines"]), 2)
        reconstructed = " ".join(" ".join(chunk["lines"]) for chunk in chunks)
        self.assertIn("tiếp theo", reconstructed)

    def test_video_settings_request_preserves_boost_level_aspect_erase_and_clean_ai(self):
        from pydantic import ValidationError
        from web.server import ProcessRequest

        req = ProcessRequest(
            video_id="BV1i1dZBAEdE",
            url="https://www.bilibili.com/video/BV1i1dZBAEdE/",
            preview_seconds=30,
            aspect_ratio="shorts",
            blur_mode="delogo",
            auto_brand_blur=True,
            boost_gpu=True,
            gpu_boost_level=100,
            clean_video_ai=False,
            clean_video_mode="delogo",
            clean_video_scope="subtitles",
            clean_video_model="migan",
        )
        dumped = req.model_dump(exclude_none=True)
        self.assertEqual(dumped["preview_seconds"], 30.0)
        self.assertEqual(dumped["aspect_ratio"], "shorts")
        self.assertEqual(dumped["blur_mode"], "delogo")
        self.assertTrue(dumped["auto_brand_blur"])
        self.assertTrue(dumped["boost_gpu"])
        self.assertEqual(dumped["gpu_boost_level"], 100)
        self.assertFalse(dumped["clean_video_ai"])
        self.assertEqual(dumped["clean_video_mode"], "delogo")
        self.assertEqual(dumped["clean_video_scope"], "subtitles")
        self.assertEqual(dumped["clean_video_model"], "migan")

        with self.assertRaises(ValidationError):
            ProcessRequest(video_id="BV1i1dZBAEdE", url="https://www.bilibili.com/video/BV1i1dZBAEdE/", gpu_boost_level=101)
        with self.assertRaises(ValidationError):
            ProcessRequest(video_id="BV1i1dZBAEdE", url="https://www.bilibili.com/video/BV1i1dZBAEdE/", blur_mode="invalid_mode")

    def test_boost_gpu_level_scaling_and_legacy_fallback(self):
        from core.pipeline import resolve_boost_gpu_settings

        turbo = resolve_boost_gpu_settings({"gpu_boost_level": 100, "boost_gpu": True, "ocr_parallelism": 2})
        self.assertEqual(turbo, {"gpu_boost_level": 100, "boost_gpu": True, "ocr_use_gpu": True, "ocr_parallelism": 6})

        balanced = resolve_boost_gpu_settings({"gpu_boost_level": 50, "boost_gpu": True, "ocr_parallelism": 2})
        self.assertEqual(balanced, {"gpu_boost_level": 50, "boost_gpu": True, "ocr_use_gpu": True, "ocr_parallelism": 4})

        stable = resolve_boost_gpu_settings({"gpu_boost_level": 0, "boost_gpu": False, "ocr_use_gpu": False, "ocr_parallelism": 2})
        self.assertEqual(stable, {"gpu_boost_level": 0, "boost_gpu": False, "ocr_use_gpu": False, "ocr_parallelism": 2})

        legacy = resolve_boost_gpu_settings({"boost_gpu": True, "ocr_parallelism": 2})
        self.assertEqual(legacy["gpu_boost_level"], 75)
        self.assertEqual(legacy["ocr_parallelism"], 4)

    def test_aspect_ratio_and_erase_mode_build_expected_filters(self):
        with patch.object(final_renderer, "OUTPUT_ASPECT_RATIO", None):
            self.assertIsNone(final_renderer._resolve_output_target_geometry(1920, 1080))
        with patch.object(final_renderer, "OUTPUT_ASPECT_RATIO", "shorts"):
            geom = final_renderer._resolve_output_target_geometry(1920, 1080)
            self.assertEqual((geom["target_w"], geom["target_h"]), (1080, 1920))
            self.assertEqual(geom["crop_w"] % 2, 0)
        with patch.object(final_renderer, "OUTPUT_ASPECT_RATIO", "facebook"):
            geom_fb = final_renderer._resolve_output_target_geometry(1920, 1080)
            self.assertEqual((geom_fb["target_w"], geom_fb["target_h"]), (1080, 1350))

        region = {
            "video": {"width": 1920, "height": 1080},
            "blur": {"x": 200, "y": 900, "width": 1520, "height": 120},
            "subtitle": {"x": 960, "y": 960},
            "blur_enabled": True,
        }
        with tempfile.TemporaryDirectory() as folder:
            ass_file = Path(folder) / "sub.ass"
            ass_file.write_text("[Script Info]\nTitle: test\n", encoding="utf-8")
            with patch.object(final_renderer, "BLUR_MODE", "delogo"), \
                 patch.object(final_renderer, "AUTO_BRAND_BLUR_ENABLED", False), \
                 patch.object(final_renderer, "OUTPUT_ASPECT_RATIO", "shorts"):
                flt_delogo = final_renderer.build_video_filter(region, ass_path_override=str(ass_file))
            self.assertIn("delogo=", flt_delogo)
            self.assertIn("scale=1080:1920", flt_delogo)

            with patch.object(final_renderer, "BLUR_MODE", "blur"), \
                 patch.object(final_renderer, "AUTO_BRAND_BLUR_ENABLED", True), \
                 patch.object(final_renderer, "OUTPUT_ASPECT_RATIO", None), \
                 patch("services.watermark_detector.detect_watermark_regions", return_value={"video": {"width": 1920, "height": 1080}, "boxes": [{"x": 40, "y": 30, "width": 220, "height": 48}]}):
                flt_blur = final_renderer.build_video_filter(region, ass_path_override=str(ass_file))
            self.assertIn("boxblur=", flt_blur)
            self.assertIn("wm_out_1", flt_blur)

    def test_expanded_multilingual_voice_packs_and_target_languages(self):
        from services import translator, tts
        from web.server import ProcessRequest

        for code in ("vi", "en", "zh", "ja", "ko", "th", "id", "ms", "fil", "hi", "km", "my", "lo", "fr", "es", "de", "pt", "ru", "it", "tr", "ar", "pl", "nl"):
            self.assertIn(code, tts.DEFAULT_VOICE_BY_LANGUAGE)
            self.assertIn(code, translator.TARGET_LANGUAGE_NAMES)
            req = ProcessRequest(video_id="BV1i1dZBAEdE", url="https://www.bilibili.com/video/BV1i1dZBAEdE/", target_language=code)
            self.assertEqual(req.target_language, code)
            if code != "vi":
                self.assertIn(tts.DEFAULT_VOICE_BY_LANGUAGE[code], tts.EDGE_VOICE_PROFILES)


if __name__ == "__main__":
    unittest.main()
