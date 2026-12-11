"""The assistant can suggest settings, but only supported values may reach the UI."""

import base64
import json
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "app"))
from services import assistant_service


class AssistantServiceTests(unittest.TestCase):
    def test_settings_reject_unsupported_fields_and_out_of_range_values(self):
        settings = assistant_service._safe_settings({
            "aspect_ratio": "shorts",
            "tts_speed": 8,
            "original_volume": 0.2,
            "voice": "untrusted voice",
            "logo_path": "D:/somewhere/secret.txt",
        }, "voiceover")
        self.assertEqual(settings, {"aspect_ratio": "shorts", "original_volume": 0.2})

    def test_image_input_accepts_only_small_supported_data_urls(self):
        valid = "data:image/png;base64," + base64.b64encode(b"image").decode("ascii")
        self.assertEqual(assistant_service._image_part(valid)["inlineData"]["mimeType"], "image/png")
        with self.assertRaises(ValueError):
            assistant_service._image_part("data:image/svg+xml;base64,PHN2Zz4=")

    @patch.object(assistant_service, "get_credentials", return_value=SimpleNamespace(token="test-token"))
    @patch.object(assistant_service, "get_project_id", return_value="my-project")
    @patch.object(assistant_service, "authorized_request")
    def test_question_never_returns_model_supplied_actions(self, post, _project, _credentials):
        post.return_value = SimpleNamespace(
            ok=True, status_code=200,
            json=lambda: {"candidates": [{"content": {"parts": [{"text": json.dumps({
                "answer": "Hãy kiểm tra nguồn video.",
                "settings": {"aspect_ratio": "shorts"},
            })}]}}]},
        )
        result = assistant_service.ask_assistant(message="Lỗi tải video là gì?")
        self.assertEqual(result, {"answer": "Hãy kiểm tra nguồn video.", "settings": {}})
        self.assertEqual(post.call_args.kwargs["project_id"], "my-project")

    @patch.object(assistant_service, "get_credentials", return_value=SimpleNamespace(token="test-token"))
    @patch.object(assistant_service, "get_project_id", return_value="my-project")
    @patch.object(assistant_service, "authorized_request")
    def test_config_suggestion_is_bounded_before_it_reaches_browser(self, post, _project, _credentials):
        post.return_value = SimpleNamespace(
            ok=True, status_code=200,
            json=lambda: {"candidates": [{"content": {"parts": [{"text": json.dumps({
                "answer": "Nên giữ bố cục dọc.",
                "settings": {"aspect_ratio": "shorts", "original_volume": 0.1,
                             "tts_speed": 99, "logo_path": "C:/private.png"},
            })}]}}]},
        )
        result = assistant_service.ask_assistant(message="Làm video dọc", kind="config", mode="voiceover")
        self.assertEqual(result["settings"], {"aspect_ratio": "shorts", "original_volume": 0.1})

    @patch.object(assistant_service, "get_credentials", return_value=SimpleNamespace(token="test-token"))
    @patch.object(assistant_service, "get_project_id", return_value="my-project")
    @patch.object(assistant_service, "authorized_request")
    def test_retired_model_falls_back_without_reconnecting_google(self, post, _project, _credentials):
        post.side_effect = [
            SimpleNamespace(ok=False, status_code=404),
            SimpleNamespace(ok=True, status_code=200,
                            json=lambda: {"candidates": [{"content": {"parts": [{"text": json.dumps({
                                "answer": "Xin chào!", "settings": {},
                            })}]}}]}),
        ]
        result = assistant_service.ask_assistant(message="hi")
        self.assertEqual(result["answer"], "Xin chào!")
        self.assertIn("gemini-3.5-flash-lite", post.call_args_list[0].args[1])
        self.assertIn("gemini-3.6-flash", post.call_args_list[1].args[1])

    @patch.object(assistant_service, "get_credentials", return_value=SimpleNamespace(token="test-token"))
    @patch.object(assistant_service, "get_project_id", return_value="my-project")
    @patch.object(assistant_service, "authorized_request")
    def test_auth_failure_does_not_try_other_models(self, post, _project, _credentials):
        post.return_value = SimpleNamespace(ok=False, status_code=401)
        with self.assertRaisesRegex(RuntimeError, "kết nối lại Google"):
            assistant_service.ask_assistant(message="hi")
        self.assertEqual(post.call_count, 1)

    def test_blur_sample_settings_validates_percentage_boxes_and_mode(self):
        parsed = assistant_service._safe_settings(
            {
                "blur_mode": "delogo",
                "auto_brand_blur": True,
                "blur_region_pct": {"x": 8, "y": 80, "width": 84, "height": 14},
                "custom_blur_region_pct": {"x": 78, "y": 4, "width": 30, "height": 10},
            },
            "voiceover",
        )
        self.assertEqual(parsed["blur_mode"], "delogo")
        self.assertTrue(parsed["auto_brand_blur"])
        self.assertEqual(parsed["blur_region_pct"], {"x": 8.0, "y": 80.0, "width": 84.0, "height": 14.0})
        # Width 30 starting at x=78 clamps cleanly to 22.0
        self.assertEqual(parsed["custom_blur_region_pct"], {"x": 78.0, "y": 4.0, "width": 22.0, "height": 10.0})

        invalid = assistant_service._safe_settings(
            {
                "blur_mode": "invalid",
                "blur_region_pct": {"x": -10, "y": 120, "width": 2, "height": 1},
            },
            "subtitle",
        )
        self.assertNotIn("blur_mode", invalid)
        self.assertNotIn("blur_region_pct", invalid)

    @patch.object(assistant_service, "get_credentials", return_value=None)
    @patch.object(assistant_service, "oauth_status", return_value={"temporary_error": False})
    def test_api_key_fallback_allows_assistant_without_oauth_and_requires_key_when_empty(self, _status, _creds):
        with patch.object(assistant_service, "_configured_gemini_api_key", return_value=""):
            with self.assertRaisesRegex(RuntimeError, "Cần kết nối lại Google"):
                assistant_service.ask_assistant(message="Xin chào")

        with (
            patch.object(assistant_service, "_configured_gemini_api_key", return_value="AIza-test-key"),
            patch("services.assistant_service.requests.post") as post,
        ):
            post.return_value = SimpleNamespace(
                ok=True, status_code=200,
                json=lambda: {"candidates": [{"content": {"parts": [{"text": json.dumps({
                    "answer": "Đã nhận API key.", "settings": {},
                })}]}}]},
            )
            result = assistant_service.ask_assistant(message="Xin chào")
        self.assertEqual(result["answer"], "Đã nhận API key.")
        self.assertEqual(post.call_args.kwargs["headers"]["x-goog-api-key"], "AIza-test-key")

    def test_sample_layout_settings_accepts_box_color_subtitle_y_and_logo_region(self):
        parsed = assistant_service._safe_settings(
            {
                "subtitle_style": "box",
                "subtitle_box_color": "#7C3AED",
                "subtitle_y_pct": 82.5,
                "logo_region_pct": {"x": 68, "y": 78, "width": 22, "height": 16},
                "blur_region_pct": {"x": 15, "y": 74, "width": 70, "height": 14},
            },
            "subtitle",
        )
        self.assertEqual(parsed["subtitle_style"], "box")
        self.assertEqual(parsed["subtitle_box_color"], "#7c3aed")
        self.assertEqual(parsed["subtitle_y_pct"], 82.5)
        self.assertEqual(parsed["logo_region_pct"], {"x": 68.0, "y": 78.0, "width": 22.0, "height": 16.0})
        self.assertEqual(parsed["blur_region_pct"], {"x": 15.0, "y": 74.0, "width": 70.0, "height": 14.0})

        invalid = assistant_service._safe_settings(
            {
                "subtitle_style": "unknown",
                "subtitle_box_color": "purple",
                "subtitle_y_pct": 120,
            },
            "voiceover",
        )
        self.assertNotIn("subtitle_style", invalid)
        self.assertNotIn("subtitle_box_color", invalid)
        self.assertNotIn("subtitle_y_pct", invalid)

    def test_renderer_purple_box_style_output_logo_scaling_and_independent_subtitle_y(self):
        import tempfile
        from core import pipeline
        from services import final_renderer

        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            srt = tmp_dir / "vi.srt"
            ass = tmp_dir / "vi.ass"
            srt.write_text("1\n00:00:00,000 --> 00:00:02,000\nXin chào.\n", encoding="utf-8")

            saved = (
                final_renderer.SRT_PATH,
                final_renderer.ASS_PATH,
                final_renderer.SUBTITLE_STYLE,
                final_renderer.SUBTITLE_BOX_COLOR,
                final_renderer.OUTPUT_ASPECT_RATIO,
                final_renderer.LOGO_MODE,
                final_renderer.LOGO_SHAPE,
                final_renderer.LOGO_X_OVERRIDE,
                final_renderer.LOGO_Y_OVERRIDE,
                final_renderer.LOGO_WIDTH_OVERRIDE,
                final_renderer.LOGO_HEIGHT_OVERRIDE,
            )
            try:
                final_renderer.SRT_PATH = str(srt)
                final_renderer.ASS_PATH = str(ass)
                final_renderer.SUBTITLE_STYLE = "box"
                final_renderer.SUBTITLE_BOX_COLOR = "#7c3aed"
                final_renderer.create_ass({
                    "video": {"width": 720, "height": 1280},
                    "blur": {"x": 80, "y": 240, "width": 560, "height": 100},
                    "subtitle": {"x": 360, "y": 1050, "independent": True},
                })
                ass_text = ass.read_text(encoding="utf-8")
                self.assertIn("&H14ED3A7C", ass_text)
                self.assertIn("Style: PillBg,", ass_text)
                self.assertIn("&H0AED3A7C", ass_text)
                self.assertIn(r"\p1}", ass_text)
                self.assertIn(r"\pos(360,1050)", ass_text)

                final_renderer.OUTPUT_ASPECT_RATIO = "shorts"
                final_renderer.LOGO_MODE = "custom"
                final_renderer.LOGO_SHAPE = "rect"
                final_renderer.LOGO_X_OVERRIDE = 960
                final_renderer.LOGO_Y_OVERRIDE = 576
                final_renderer.LOGO_WIDTH_OVERRIDE = 180
                final_renderer.LOGO_HEIGHT_OVERRIDE = 90
                out_geom = final_renderer._resolve_output_target_geometry(1280, 720)
                logo_layout = final_renderer._get_output_logo_layout(1280, 720, out_geom, logo_path=None)
                # 960/1280 = 75% of width -> stays in right quarter of 1080; 576/720 = 80% -> bottom quarter of 1920
                self.assertGreater(logo_layout["x"], 700)
                self.assertGreater(logo_layout["y"], 1400)
            finally:
                (
                    final_renderer.SRT_PATH,
                    final_renderer.ASS_PATH,
                    final_renderer.SUBTITLE_STYLE,
                    final_renderer.SUBTITLE_BOX_COLOR,
                    final_renderer.OUTPUT_ASPECT_RATIO,
                    final_renderer.LOGO_MODE,
                    final_renderer.LOGO_SHAPE,
                    final_renderer.LOGO_X_OVERRIDE,
                    final_renderer.LOGO_Y_OVERRIDE,
                    final_renderer.LOGO_WIDTH_OVERRIDE,
                    final_renderer.LOGO_HEIGHT_OVERRIDE,
                ) = saved

            # Independent subtitle_y_pct keeps bottom subtitle placement even when blur_region is near top
            src_video = tmp_dir / "vid.mp4"
            src_video.write_bytes(b"0")
            reg_path = tmp_dir / "region.json"
            prev_img = tmp_dir / "prev.jpg"
            with patch.object(pipeline, "default_region_without_subtitle", return_value={
                "video": {"width": 720, "height": 1280},
                "blur_enabled": False,
                "blur": {"x": 0, "y": 1024, "width": 720, "height": 128},
                "subtitle": {"x": 360, "y": 1088, "position_percent": 85.0},
            }):
                resolved = pipeline.resolve_subtitle_region(
                    src_video,
                    reg_path,
                    prev_img,
                    config={
                        "blur_region": {"x": 80, "y": 240, "width": 560, "height": 100},
                        "subtitle_y_pct": 82,
                    },
                )
            self.assertEqual(resolved["blur"]["y"], 240.0)
            self.assertGreater(resolved["subtitle"]["y"], 1000)

    @patch.object(assistant_service, "get_credentials", return_value=SimpleNamespace(token="test-token"))
    @patch.object(assistant_service, "get_project_id", return_value="my-project")
    @patch.object(assistant_service, "authorized_request")
    def test_dual_image_cross_reference_labels_both_images_and_drops_blur_when_target_has_no_sub(self, post, _project, _credentials):
        sample = "data:image/png;base64," + base64.b64encode(b"sample-img").decode("ascii")
        target = "data:image/jpeg;base64," + base64.b64encode(b"target-frame").decode("ascii")
        post.return_value = SimpleNamespace(
            ok=True,
            status_code=200,
            json=lambda: {"candidates": [{"content": {"parts": [{"text": json.dumps({
                "answer": "Video gốc sạch, không có CTR hay sub gốc cần làm mờ.",
                "settings": {
                    "subtitle_style": "box",
                    "subtitle_box_color": "#7c3aed",
                    "subtitle_y_pct": 82,
                    "logo_region_pct": {"x": 70, "y": 80, "width": 22, "height": 12},
                    "source_subtitle_mode": "none",
                    "blur_region_pct": {"x": 10, "y": 75, "width": 80, "height": 12},
                },
            })}]}}]},
        )
        result = assistant_service.ask_assistant(
            message="Làm giống ảnh mẫu",
            kind="blur_sample",
            mode="voiceover",
            image_data=sample,
            target_image_data=target,
            video_context={"title": "Clean anime clip", "width": 1080, "height": 1920},
        )
        sent_parts = post.call_args.kwargs["json"]["contents"][0]["parts"]
        inline_images = [p for p in sent_parts if "inlineData" in p]
        text_joined = " ".join(p["text"] for p in sent_parts if "text" in p)
        self.assertEqual(len(inline_images), 2)
        self.assertIn("ẢNH 1 - ẢNH MẪU", text_joined)
        self.assertIn("ẢNH 2 - KHUNG HÌNH VIDEO GỐC", text_joined)
        self.assertIn('"has_target_frame": true', text_joined)
        # source_subtitle_mode == "none" must suppress blur_region_pct while keeping style/logo
        self.assertNotIn("blur_region_pct", result["settings"])
        self.assertEqual(result["settings"]["source_subtitle_mode"], "none")
        self.assertEqual(result["settings"]["subtitle_box_color"], "#7c3aed")
        self.assertEqual(result["settings"]["subtitle_y_pct"], 82.0)
        self.assertEqual(result["settings"]["logo_region_pct"], {"x": 70.0, "y": 80.0, "width": 22.0, "height": 12.0})


if __name__ == "__main__":
    unittest.main()
