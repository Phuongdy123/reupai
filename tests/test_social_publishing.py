import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch
import uuid
import httpx

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "app"))
from services import social_publishing as social


class SocialPublishingTests(unittest.TestCase):
    def test_facebook_user_token_falls_back_to_managed_pages(self):
        own_page = {"id": "123", "name": "Fanpage thử", "access_token": "fixture-page-token"}
        responses = [
            httpx.Response(400, json={"error": {"code": 100, "message": "Unknown field on node type User"}}),
            httpx.Response(200, json={"data": [own_page]}),
        ]
        with patch.object(social.httpx, "get", side_effect=responses) as graph, \
                patch.object(social, "_save_connection") as save:
            status = social.save_connection("owner", "facebook", {"token": "fixture-user-token"})
        self.assertEqual([call.args[0] for call in graph.call_args_list],
                         [f"{social.FACEBOOK}/me", f"{social.FACEBOOK}/me/accounts"])
        self.assertEqual(save.call_args.args[2]["token"], own_page["access_token"])
        self.assertEqual(status["target"], {"id": "123", "name": "Fanpage thử"})
        self.assertEqual(status["pages"], [status["target"]])
        self.assertNotIn(own_page["access_token"], str(status))

    def test_facebook_page_with_empty_categories_does_not_query_user_accounts(self):
        response = httpx.Response(200, json={"id": "123", "name": "Fanpage mới", "category_list": []})
        with patch.object(social.httpx, "get", return_value=response) as graph:
            target = social.destination("facebook", "fixture-page-token")
        graph.assert_called_once()
        self.assertEqual(target, {"id": "123", "name": "Fanpage mới"})

    def test_facebook_reports_expiry_before_trying_managed_pages(self):
        response = httpx.Response(400, json={"error": {"code": 190}})
        with patch.object(social.httpx, "get", return_value=response) as graph:
            with self.assertRaisesRegex(PermissionError, "hết hạn"):
                social.destination("facebook", "fixture-expired-token")
        graph.assert_called_once()

    def test_facebook_reports_permission_error_from_managed_pages(self):
        responses = [
            httpx.Response(400, json={"error": {"code": 100}}),
            httpx.Response(400, json={"error": {"code": 200, "message": "Requires pages_show_list"}}),
        ]
        with patch.object(social.httpx, "get", side_effect=responses):
            with self.assertRaisesRegex(PermissionError, "pages_show_list"):
                social.destination("facebook", "fixture-user-token")

    def test_legacy_facebook_publish_uses_resolved_page_token(self):
        target = {"id": "123", "name": "Fanpage thử", "_resolved_token": "fixture-page-token"}
        with patch.object(social, "destination", return_value=target), \
                patch.object(social.threading, "Thread") as thread, \
                patch.object(social, "_facebook", return_value={"state": "complete"}) as publish:
            request_id = str(uuid.uuid4())
            thread.side_effect = lambda *, target, **kwargs: Mock(start=target)
            try:
                result = social.start("owner", "facebook", {
                    "confirmed": True, "request_id": request_id, "message": "Bài thử",
                    "target_id": "123", "token": "fixture-user-token",
                }, None)
                self.assertEqual(result["state"], "complete")
                publish.assert_called_once_with("fixture-page-token", "123", "Bài thử", None)
            finally:
                social._jobs.pop(("owner", "facebook", request_id), None)

    def test_publish_requires_confirmation_and_matching_destination(self):
        with patch.object(social, "destination", return_value={"id": "verified", "name": "Page"}) as target, \
                patch.object(social.threading, "Thread") as thread:
            with self.assertRaises(ValueError):
                social.start("owner", "facebook", {}, None)
            target.assert_not_called()
            with self.assertRaises(PermissionError):
                social.start("owner", "facebook", {"confirmed": True, "request_id": str(uuid.uuid4()),
                    "message": "Bài thử", "target_id": "other", "token": "test-token"}, None)
            thread.assert_not_called()

    def test_facebook_text_post_uses_page_feed(self):
        response = Mock(is_success=True, status_code=200)
        response.json.return_value = {"id": "123_456"}
        with patch.object(social.httpx, "post", return_value=response) as send:
            result = social._facebook("fixture-token", "123", "Nội dung thử", None)
        self.assertEqual(send.call_args.args[0], f"{social.FACEBOOK}/123/feed")
        self.assertEqual(send.call_args.kwargs["data"], {"message": "Nội dung thử"})
        self.assertEqual(result["url"], "https://www.facebook.com/123_456")

    def test_tiktok_uploads_final_remainder_and_returns_draft_status(self):
        chunk = 16 * 1024 ** 2
        response = Mock(is_success=True, status_code=200)
        response.json.return_value = {"data": {"upload_url": "https://upload.us.tiktokapis.com/video/?upload_id=demo",
                                                "publish_id": "draft-id"}, "error": {"code": "ok"}}
        with tempfile.TemporaryDirectory() as path, patch.object(social.httpx, "post", return_value=response) as init, \
                patch.object(social.httpx, "Client") as client:
            video = Path(path) / "sample.mp4"
            size = 2 * chunk + 23
            with video.open("wb") as source:
                source.truncate(size)
            put = client.return_value.__enter__.return_value.put
            put.side_effect = [Mock(status_code=206), Mock(status_code=201)]
            result = social._tiktok("fixture-token", video, lambda _value: None)
        self.assertEqual(init.call_args.kwargs["json"]["source_info"]["total_chunk_count"], 2)
        self.assertEqual(put.call_args.kwargs["headers"]["Content-Range"], f"bytes {chunk}-{size - 1}/{size}")
        self.assertEqual(result, {"state": "sent", "publish_id": "draft-id"})


if __name__ == "__main__":
    unittest.main()
