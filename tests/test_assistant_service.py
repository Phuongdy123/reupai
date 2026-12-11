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


if __name__ == "__main__":
    unittest.main()
