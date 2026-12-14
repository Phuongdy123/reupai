"""Black-box acceptance & regression tests for /sources Bilibili handling, SQLite cache safety, and cross-page search."""

from __future__ import annotations

import atexit
import json
import os
import sys
import tempfile
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

_IMPORT_TMP = tempfile.TemporaryDirectory()
atexit.register(_IMPORT_TMP.cleanup)
(Path(_IMPORT_TMP.name) / ".migration-complete").write_text("test-isolated\n", encoding="utf-8")
os.environ.setdefault("REUP_DATA_DIR", _IMPORT_TMP.name)
os.environ.setdefault("REUP_LOCAL_ENGINE", "1")
os.environ.setdefault("REUP_DISABLE_BROWSER_COOKIES", "1")

APP_DIR = Path(__file__).resolve().parents[1] / "app"
if str(APP_DIR) not in sys.path:
    sys.path.insert(0, str(APP_DIR))

from fastapi.testclient import TestClient

import local_engine
import runtime_paths
from services import library_api, library_db, source_db
from services.sources import bilibili
from web import server


CHANNEL_URL = "https://space.bilibili.com/252935647"
CHANNEL_NAME = "果冻卡哇"


def _make_video(index: int, *, title: str | None = None, play_count: int | None = None) -> dict:
    # index 1 is newest (published_at largest), index 30 is oldest
    vid = f"BV1test{index:05d}"
    published = f"2026-12-{max(1, 31 - index):02d}T12:00:00"
    return {
        "video_id": vid,
        "platform": "bilibili",
        "url": f"https://www.bilibili.com/video/{vid}/",
        "title": title if title is not None else f"Video so {index:02d}",
        "cover_url": f"https://i0.hdslb.com/bfs/archive/{vid}.jpg",
        "published_at": published,
        "play_count": play_count if play_count is not None else (1000 + index * 100),
        "like_count": 50 + index,
        "comment_count": 10 + index,
        "share_count": 2 + index,
        "duration_seconds": 95.0,
        "video_width": 1920,
        "video_height": 1080,
    }


def _http_response(*, status_code: int = 200, payload: dict | None = None, text: str = ""):
    resp = MagicMock()
    resp.status_code = status_code
    resp.ok = 200 <= status_code < 300
    resp.text = text or (json.dumps(payload) if payload is not None else "")
    if status_code >= 400:
        import requests

        resp.raise_for_status.side_effect = requests.HTTPError(f"HTTP {status_code}", response=resp)
    else:
        resp.raise_for_status.return_value = None
    if payload is not None:
        resp.json.return_value = payload
    else:
        resp.json.side_effect = ValueError("No JSON object could be decoded")
    return resp


class BilibiliRiskControlAndCookieTests(unittest.TestCase):
    def setUp(self):
        bilibili._CHANNEL_NAME_CACHE.clear()
        bilibili._COOKIES_WARMED_AT = 0.0
        bilibili.session.cookies.clear()

    def test_archive_api_352_412_429_and_html_raise_structured_rate_limited(self):
        cases = [
            (
                "api_-352",
                _http_response(status_code=200, payload={"code": -352, "message": "风控校验失败"}),
                "BILIBILI_RISK_CONTROL",
                -352,
                True,
            ),
            (
                "api_-412",
                _http_response(status_code=200, payload={"code": -412, "message": "request intercepted"}),
                "BILIBILI_RISK_CONTROL",
                -412,
                True,
            ),
            (
                "http_412",
                _http_response(status_code=412, text="<html>Precondition Failed</html>"),
                "BILIBILI_RISK_CONTROL",
                412,
                True,
            ),
            (
                "http_429",
                _http_response(status_code=429, text="Too Many Requests"),
                "BILIBILI_RATE_LIMITED",
                429,
                False,
            ),
            (
                "html_antibot",
                _http_response(status_code=200, payload=None, text="<html><body>风控验证</body></html>"),
                "BILIBILI_RISK_CONTROL",
                None,
                True,
            ),
        ]

        for label, bad_response, expected_code, expected_upstream, expected_auth in cases:
            with self.subTest(case=label):
                with patch.object(bilibili, "_ensure_bilibili_cookies") as ensure_cookies, \
                     patch.object(bilibili.session, "get", return_value=bad_response):
                    with self.assertRaises(bilibili.BilibiliRateLimited) as ctx:
                        bilibili.request_archive_page(mid="252935647", page=1, limit=10)
                err = ctx.exception
                self.assertEqual(getattr(err, "error_code", None), expected_code)
                if expected_upstream is not None:
                    self.assertEqual(getattr(err, "upstream_code", None), expected_upstream)
                self.assertEqual(bool(getattr(err, "requires_auth", False)), expected_auth)
                self.assertTrue(any(call.kwargs.get("force") is True for call in ensure_cookies.call_args_list))

    def test_dynamic_api_429_and_html_antibot_raise_rate_limited(self):
        for label, bad_response, expected_code in [
            ("dynamic_429", _http_response(status_code=429, text="Too Many Requests"), "BILIBILI_RATE_LIMITED"),
            ("dynamic_html", _http_response(status_code=200, payload=None, text="<!doctype html>captcha</html>"), "BILIBILI_RISK_CONTROL"),
        ]:
            with self.subTest(case=label):
                with patch.object(bilibili, "_ensure_bilibili_cookies"), \
                     patch.object(bilibili.session, "get", return_value=bad_response):
                    with self.assertRaises(bilibili.BilibiliRateLimited) as ctx:
                        bilibili.fetch_latest_from_dynamic(CHANNEL_URL, limit=10)
                self.assertEqual(getattr(ctx.exception, "error_code", None), expected_code)

    def test_fetch_latest_meta_does_not_swallow_rate_limited_when_dynamic_returns_empty(self):
        err = bilibili.BilibiliRateLimited(
            "BILIBILI_API_-352",
            upstream_code=-352,
            error_code="BILIBILI_RISK_CONTROL",
            requires_auth=True,
        )
        with patch.object(bilibili, "fetch_page_meta", side_effect=err), \
             patch.object(bilibili, "fetch_latest_from_dynamic", return_value=[]):
            with self.assertRaises(bilibili.BilibiliRateLimited) as caught:
                bilibili.fetch_latest_meta(CHANNEL_URL, limit=10)
        self.assertEqual(caught.exception.upstream_code, -352)
        self.assertEqual(caught.exception.error_code, "BILIBILI_RISK_CONTROL")
        self.assertTrue(caught.exception.requires_auth)

    def test_cookie_hydration_uses_env_or_guarded_browser_helper_on_retry(self):
        captured_cookies = []

        def fake_get(url, **kwargs):
            if "www.bilibili.com" in url or "finger/spi" in url:
                return _http_response(status_code=200, payload={"data": {"b_3": "buv3", "b_4": "buv4"}})
            captured_cookies.append(dict(kwargs.get("cookies") or bilibili.session.cookies.get_dict()))
            if len(captured_cookies) == 1:
                return _http_response(status_code=200, payload={"code": -352, "message": "risk"})
            return _http_response(
                status_code=200,
                payload={
                    "code": 0,
                    "data": {
                        "archives": [],
                        "page": {"total": 104},
                    },
                },
            )

        with patch.dict(os.environ, {"REUP_BILIBILI_COOKIE": "SESSDATA=fixture_sess; bili_jct=fixture_jct", "REUP_DISABLE_BROWSER_COOKIES": "1"}), \
             patch.object(bilibili.session, "get", side_effect=fake_get), \
             patch("services.bilibili_browser._bilibili_cookies") as raw_browser_cookies:
            payload = bilibili.request_archive_page(mid="252935647", page=1, limit=10)

        self.assertEqual(payload["data"]["page"]["total"], 104)
        self.assertEqual(len(captured_cookies), 2)
        self.assertEqual(captured_cookies[1].get("SESSDATA"), "fixture_sess")
        raw_browser_cookies.assert_not_called()

        # When REUP_BILIBILI_COOKIE is unset and REUP_DISABLE_BROWSER_COOKIES=0,
        # retry path calls guarded _read_browser_bilibili_cookies() cleanly.
        bilibili.session.cookies.clear()
        bilibili._COOKIES_WARMED_AT = 0.0
        captured_cookies.clear()

        env_clean = os.environ.copy()
        env_clean.pop("REUP_BILIBILI_COOKIE", None)
        env_clean["REUP_DISABLE_BROWSER_COOKIES"] = "0"
        env_clean["REUP_COOKIE_BROWSER"] = "chrome"

        with patch.dict(os.environ, env_clean, clear=True), \
             patch.object(bilibili.session, "get", side_effect=fake_get), \
             patch.object(bilibili, "_read_browser_bilibili_cookies", return_value={"SESSDATA": "browser_sess"}) as browser_helper:
            payload2 = bilibili.request_archive_page(mid="252935647", page=1, limit=10)

        self.assertEqual(payload2["data"]["page"]["total"], 104)
        self.assertGreaterEqual(browser_helper.call_count, 1)
        self.assertEqual(captured_cookies[-1].get("SESSDATA"), "browser_sess")


class SourcesApiAndSearchTests(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.root = Path(self.temp_dir.name)
        self.db_path = self.root / "reup.db"
        self.downloads_dir = self.root / "downloads" / "demo"
        self.channels_dir = self.root / "channels"
        self.downloads_dir.mkdir(parents=True, exist_ok=True)
        self.channels_dir.mkdir(parents=True, exist_ok=True)

        self.addCleanup(patch.stopall)
        self.addCleanup(self.temp_dir.cleanup)

        patch.object(source_db, "DATA_DIR", self.root).start()
        patch.object(source_db, "DB_PATH", self.db_path).start()
        patch.object(source_db, "CHANNELS_DIR", self.channels_dir).start()
        patch.object(library_db, "DOWNLOAD_ROOT", self.downloads_dir).start()
        patch.object(library_db, "CHANNELS_ROOT", self.channels_dir).start()
        patch.object(server, "DOWNLOAD_ROOT", self.downloads_dir).start()
        patch.object(server, "get_channels_dir", return_value=self.channels_dir).start()
        patch.object(runtime_paths, "get_channels_dir", return_value=self.channels_dir).start()
        patch.object(
            local_engine,
            "get_update_manager",
            return_value=SimpleNamespace(enter_work=lambda: True, leave_work=lambda: None),
        ).start()

        source_db.init_db()
        server.invalidate_library_scan_cache()
        local_engine.app.dependency_overrides[local_engine.require_token] = lambda: True
        self.addCleanup(local_engine.app.dependency_overrides.clear)
        self.client = TestClient(local_engine.app)

    def _seed_registered_channel(self, *, profile_url: str = CHANNEL_URL, total_cached: int = 30, remote_total: int | None = 104):
        source_id = source_db.add_source(
            platform="bilibili",
            name=CHANNEL_NAME,
            profile_url=profile_url,
            channel_key="default",
        )
        videos = []
        for idx in range(1, total_cached + 1):
            title = f"Video so {idx:02d}"
            if idx in (1, 2, 25):
                title = f"Tap aa dac biet {idx:02d}"
            elif idx in (12, 28):
                title = f"Tuyệt Thế Tập {idx}"
            v = _make_video(idx, title=title, play_count=5000 - idx * 50)
            videos.append(v)
            source_db.save_video(
                source_id=source_id,
                platform_video_id=v["video_id"],
                url=v["url"],
                title=v["title"],
                cover_url=v["cover_url"],
                published_at=v["published_at"],
                play_count=v["play_count"],
                like_count=v["like_count"],
                comment_count=v["comment_count"],
                share_count=v["share_count"],
                duration_seconds=v["duration_seconds"],
                video_width=v["video_width"],
                video_height=v["video_height"],
            )
        server.save_source_sync_cache(
            CHANNEL_URL,
            "bilibili",
            videos,
            total=remote_total,
            total_is_exact=remote_total is not None,
            has_more=bool(remote_total and total_cached < remote_total),
            checked_at=time.time() - 3600,
        )
        return source_id, videos

    def test_normalize_profile_key_handles_locales_and_query_params(self):
        variants = [
            "https://space.bilibili.com/252935647",
            "https://space.bilibili.com/252935647/",
            "https://space.bilibili.com/zh-hans/252935647",
            "https://space.bilibili.com/zh-Hant/252935647/?from=search",
            "https://space.bilibili.com/vi/252935647?spm_id_from=333.337",
            "https://m.bilibili.com/space/252935647?tab=video",
        ]
        for variant in variants:
            with self.subTest(variant=variant):
                self.assertEqual(source_db.normalize_profile_key(variant), CHANNEL_URL)
                self.assertEqual(server.normalize_profile_url(variant), CHANNEL_URL)
                self.assertEqual(library_api.normalize_profile_url("bilibili", variant), CHANNEL_URL)

    def test_api_videos_352_preserves_30_cached_videos_and_exact_total_104(self):
        self._seed_registered_channel(total_cached=30, remote_total=104)
        err = bilibili.BilibiliRateLimited(
            "BILIBILI_API_-352",
            upstream_code=-352,
            error_code="BILIBILI_RISK_CONTROL",
            requires_auth=True,
        )

        with patch.object(server, "fetch_platform_latest_meta", side_effect=err):
            resp = self.client.post(
                "/api/videos",
                json={"url": CHANNEL_URL, "limit": 10, "refresh": True},
            )

        self.assertEqual(resp.status_code, 200)
        data = resp.json()
        self.assertEqual(len(data["videos"]), 10)
        self.assertEqual(data["cached_count"], 30)
        self.assertEqual(data["total"], 104)
        self.assertTrue(data["total_is_exact"])
        self.assertTrue(data["has_more"])
        self.assertFalse(data["checked_remote"])
        self.assertTrue(data["rate_limited"])
        self.assertTrue(data["cached_available"])
        self.assertEqual(data["error_code"], "BILIBILI_RISK_CONTROL")
        self.assertEqual(data["upstream_code"], -352)
        self.assertTrue(data["requires_auth"])
        self.assertTrue(data["action_hint"])
        self.assertTrue(data["warning"])

        # Verify SQLite cache still has all 30 videos and total=104
        sync_cache = server.load_source_sync_cache(CHANNEL_URL)
        self.assertEqual(len(sync_cache["videos"]), 30)
        self.assertEqual(sync_cache["total"], 104)
        self.assertTrue(sync_cache["total_is_exact"])
        self.assertGreater(sync_cache["rate_limited_until"], time.time())

    def test_api_videos_empty_cache_352_and_active_cooldown_return_429_structured_json(self):
        err = bilibili.BilibiliRateLimited(
            "BILIBILI_API_-352",
            upstream_code=-352,
            error_code="BILIBILI_RISK_CONTROL",
            requires_auth=True,
        )

        with patch.object(server, "fetch_platform_latest_meta", side_effect=err):
            resp = self.client.post(
                "/api/videos",
                json={"url": CHANNEL_URL, "limit": 10, "refresh": True},
            )

        self.assertEqual(resp.status_code, 429)
        data = resp.json()
        self.assertEqual(data["error_code"], "BILIBILI_RISK_CONTROL")
        self.assertEqual(data["upstream_code"], -352)
        self.assertTrue(data["requires_auth"])
        self.assertFalse(data["cached_available"])
        self.assertEqual(data["cached_count"], 0)
        self.assertGreater(data["retry_after_seconds"], 0)
        self.assertTrue(data["action_hint"])
        self.assertTrue(data["detail"])

        # Subsequent call during active cooldown should still return HTTP 429 without calling Bilibili
        with patch.object(server, "fetch_platform_latest_meta") as remote_call:
            resp2 = self.client.post(
                "/api/videos",
                json={"url": CHANNEL_URL, "limit": 10, "refresh": False},
            )
        remote_call.assert_not_called()
        self.assertEqual(resp2.status_code, 429)
        self.assertFalse(resp2.json()["cached_available"])

    def test_dynamic_fallback_with_total_none_does_not_overwrite_exact_total_104(self):
        self._seed_registered_channel(total_cached=30, remote_total=104)
        dynamic_live = [_make_video(99, title="Dynamic fallback item")]

        with patch.object(
            server,
            "fetch_platform_latest_meta",
            return_value={"videos": dynamic_live, "page": 1, "page_size": 10, "total": None, "has_more": True},
        ):
            resp = self.client.post(
                "/api/videos",
                json={"url": CHANNEL_URL, "limit": 10, "refresh": True},
            )

        self.assertEqual(resp.status_code, 200)
        data = resp.json()
        self.assertEqual(data["total"], 104)
        self.assertTrue(data["total_is_exact"])
        sync_cache = server.load_source_sync_cache(CHANNEL_URL)
        self.assertEqual(sync_cache["total"], 104)
        self.assertTrue(sync_cache["total_is_exact"])
        self.assertGreaterEqual(len(sync_cache["videos"]), 30)

    def test_api_videos_page_sync_cache_fallback_cooldown_and_reset(self):
        unregistered_url = "https://space.bilibili.com/999888777"
        page1_videos = [_make_video(i) for i in range(1, 11)]
        page2_videos = [_make_video(i) for i in range(11, 21)]

        # Page 1 remote fetch persists into source_sync_cache even for unregistered channel
        with patch.object(
            server,
            "fetch_platform_page_meta",
            return_value={"videos": page1_videos, "page": 1, "page_size": 10, "total": 45, "has_more": True},
        ):
            r1 = self.client.post("/api/videos/page", json={"url": unregistered_url, "page": 1, "page_size": 10})
        self.assertEqual(r1.status_code, 200)
        sync_cache = server.load_source_sync_cache(unregistered_url)
        self.assertIsNotNone(sync_cache)
        self.assertEqual(len(sync_cache["videos"]), 10)
        self.assertEqual(sync_cache["total"], 45)
        self.assertTrue(sync_cache["total_is_exact"])

        # Page 1 again reads from source_sync_cache without hitting remote Bilibili
        with patch.object(server, "fetch_platform_page_meta") as remote:
            r1_cached = self.client.post("/api/videos/page", json={"url": unregistered_url, "page": 1, "page_size": 10})
        remote.assert_not_called()
        self.assertEqual(r1_cached.status_code, 200)
        self.assertTrue(r1_cached.json()["from_cache"])
        self.assertEqual(len(r1_cached.json()["videos"]), 10)

        # Page 2 hits -352 -> persists cooldown and returns HTTP 429 structured JSON (no cached slice for page 2)
        err = bilibili.BilibiliRateLimited(
            "BILIBILI_API_-352",
            upstream_code=-352,
            error_code="BILIBILI_RISK_CONTROL",
            requires_auth=True,
        )
        with patch.object(server, "fetch_platform_page_meta", side_effect=err):
            r2_err = self.client.post("/api/videos/page", json={"url": unregistered_url, "page": 2, "page_size": 10})
        self.assertEqual(r2_err.status_code, 429)
        err_data = r2_err.json()
        self.assertEqual(err_data["error_code"], "BILIBILI_RISK_CONTROL")
        self.assertEqual(err_data["upstream_code"], -352)
        self.assertTrue(err_data["requires_auth"])
        self.assertTrue(err_data["cached_available"])
        self.assertEqual(err_data["cached_count"], 10)

        sync_after_err = server.load_source_sync_cache(unregistered_url)
        self.assertGreater(sync_after_err["rate_limited_until"], time.time())
        self.assertEqual(sync_after_err["rate_limit_failures"], 1)

        # Once cooldown expires, a successful remote fetch on page 2 resets rate_limit_failures and rate_limited_until
        server.save_source_sync_cache(
            unregistered_url,
            "bilibili",
            sync_after_err["videos"],
            total=sync_after_err["total"],
            total_is_exact=sync_after_err["total_is_exact"],
            has_more=sync_after_err["has_more"],
            checked_at=sync_after_err["checked_at"],
            rate_limited_until=time.time() - 1,
            rate_limit_failures=sync_after_err["rate_limit_failures"],
        )
        with patch.object(
            server,
            "fetch_platform_page_meta",
            return_value={"videos": page2_videos, "page": 2, "page_size": 10, "total": 45, "has_more": True},
        ):
            r2_ok = self.client.post("/api/videos/page", json={"url": unregistered_url, "page": 2, "page_size": 10, "refresh": True})
        self.assertEqual(r2_ok.status_code, 200)
        sync_after_ok = server.load_source_sync_cache(unregistered_url)
        self.assertEqual(sync_after_ok["rate_limit_failures"], 0)
        self.assertEqual(sync_after_ok["rate_limited_until"], 0.0)
        self.assertEqual(len(sync_after_ok["videos"]), 20)

    def test_api_videos_search_cross_page_clamping_filters_sort_and_empty(self):
        source_id, videos = self._seed_registered_channel(total_cached=30, remote_total=104)

        # Give specific videos local/library/DB states:
        # video 1: downloaded on disk + favorite
        v1 = videos[0]["video_id"]
        (self.downloads_dir / v1).mkdir(parents=True, exist_ok=True)
        (self.downloads_dir / v1 / "source.mp4").write_bytes(b"mp4")
        library_db.ensure_schema()
        conn = source_db.get_connection()
        try:
            conn.execute(
                "INSERT INTO favorites (user_id, platform_video_id, status, created_at, updated_at) VALUES (0, ?, 'favorite', '2026-01-01', '2026-01-01')",
                (v1,),
            )
            # video 2: subtitle result
            v2 = videos[1]["video_id"]
            sub_dir = self.channels_dir / "default" / "jobs" / v2
            sub_dir.mkdir(parents=True, exist_ok=True)
            (sub_dir / "final_sub.mp4").write_bytes(b"sub")
            # video 3: voiceover result
            v3 = videos[2]["video_id"]
            voice_dir = self.channels_dir / "default" / "jobs" / v3
            voice_dir.mkdir(parents=True, exist_ok=True)
            (voice_dir / "final_voice.mp4").write_bytes(b"voice")
            # video 4: failed in source_videos
            v4 = videos[3]["video_id"]
            conn.execute(
                "UPDATE source_videos SET status = 'failed' WHERE source_id = ? AND platform_video_id = ?",
                (source_id, v4),
            )
            # video 5: active job processing
            v5 = videos[4]["video_id"]
            conn.execute(
                "UPDATE source_videos SET status = 'processing' WHERE source_id = ? AND platform_video_id = ?",
                (source_id, v5),
            )
            conn.commit()
        finally:
            conn.close()

        # 1) Cross-page search "aa" from page=2 (matches are on page 1 [idx 1,2] and page 3 [idx 25])
        with patch.dict(server.PROCESS_STATE, {"job_v5": {"video_id": v5, "status": "processing", "mode": "voiceover"}}):
            res_aa = self.client.post(
                "/api/videos/search",
                json={"url": CHANNEL_URL, "q": "aa", "page": 2, "page_size": 10},
            )
        self.assertEqual(res_aa.status_code, 200)
        data_aa = res_aa.json()
        self.assertEqual(data_aa["page"], 1)
        self.assertEqual(data_aa["total_pages"], 1)
        self.assertEqual(data_aa["matched_total"], 3)
        self.assertEqual(data_aa["cached_count"], 30)
        self.assertEqual(data_aa["total"], 104)
        self.assertTrue(data_aa["total_is_exact"])
        self.assertEqual(data_aa["unfetched_count"], 74)
        self.assertEqual(data_aa["search_scope"], "cached")
        self.assertEqual(
            [v["video_id"] for v in data_aa["videos"]],
            [videos[0]["video_id"], videos[1]["video_id"], videos[24]["video_id"]],
        )

        # 2) Page clamping when requesting out-of-range page with multi-page matches
        res_clamp = self.client.post(
            "/api/videos/search",
            json={"url": CHANNEL_URL, "q": "Video so", "page": 99, "page_size": 10},
        )
        self.assertEqual(res_clamp.status_code, 200)
        clamp_data = res_clamp.json()
        self.assertEqual(clamp_data["matched_total"], 25)
        self.assertEqual(clamp_data["total_pages"], 3)
        self.assertEqual(clamp_data["page"], 3)
        self.assertEqual(len(clamp_data["videos"]), 5)

        # 2b) Series filter across pages (idx 12 on page 2 and idx 28 on page 3)
        res_series = self.client.post(
            "/api/videos/search",
            json={"url": CHANNEL_URL, "series_key": "tuyệt thế", "page": 3, "page_size": 10},
        )
        self.assertEqual(res_series.status_code, 200)
        series_data = res_series.json()
        self.assertEqual(series_data["page"], 1)
        self.assertEqual(series_data["matched_total"], 2)
        self.assertEqual(
            [v["video_id"] for v in series_data["videos"]],
            [videos[11]["video_id"], videos[27]["video_id"]],
        )

        # 3) Status filters
        with patch.dict(server.PROCESS_STATE, {"job_v5": {"video_id": v5, "status": "processing", "mode": "voiceover"}}):
            status_expectations = {
                "downloaded": {v1},
                "favorite": {v1},
                "subtitle": {v2},
                "voiceover": {v3},
                "failed": {v4},
                "processing": {v5},
            }
            for st, expected_ids in status_expectations.items():
                with self.subTest(status=st):
                    r = self.client.post(
                        "/api/videos/search",
                        json={"url": CHANNEL_URL, "status": st, "page": 1, "page_size": 10},
                    )
                    self.assertEqual(r.status_code, 200)
                    got_ids = {v["video_id"] for v in r.json()["videos"]}
                    self.assertEqual(got_ids, expected_ids)

            r_not_dl = self.client.post(
                "/api/videos/search",
                json={"url": CHANNEL_URL, "status": "not_downloaded", "page": 1, "page_size": 10},
            )
            self.assertEqual(r_not_dl.status_code, 200)
            self.assertEqual(r_not_dl.json()["matched_total"], 29)

        # 4) Sort "view" and "views" alias
        r_view = self.client.post("/api/videos/search", json={"url": CHANNEL_URL, "sort": "view", "page": 1, "page_size": 10})
        r_views = self.client.post("/api/videos/search", json={"url": CHANNEL_URL, "sort": "views", "page": 1, "page_size": 10})
        self.assertEqual(r_view.status_code, 200)
        self.assertEqual(r_views.status_code, 200)
        counts_view = [v["play_count"] for v in r_view.json()["videos"]]
        self.assertEqual(counts_view, sorted(counts_view, reverse=True))
        self.assertEqual([v["video_id"] for v in r_view.json()["videos"]], [v["video_id"] for v in r_views.json()["videos"]])

        # 5) Zero matches
        r_empty = self.client.post(
            "/api/videos/search",
            json={"url": CHANNEL_URL, "q": "zzz_no_match", "page": 3, "page_size": 10},
        )
        self.assertEqual(r_empty.status_code, 200)
        empty_data = r_empty.json()
        self.assertEqual(empty_data["videos"], [])
        self.assertEqual(empty_data["page"], 1)
        self.assertEqual(empty_data["total_pages"], 1)
        self.assertEqual(empty_data["matched_total"], 0)
        self.assertEqual(empty_data["unfetched_count"], 74)

    def test_library_sources_returns_consistent_cached_and_remote_totals_across_url_variants(self):
        self._seed_registered_channel(
            profile_url="https://space.bilibili.com/zh-hans/252935647?from=search",
            total_cached=30,
            remote_total=104,
        )

        resp = self.client.get("/api/library/sources")
        self.assertEqual(resp.status_code, 200)
        sources = resp.json()["sources"]
        self.assertEqual(len(sources), 1)
        item = sources[0]
        self.assertEqual(item["name"], CHANNEL_NAME)
        self.assertEqual(item["video_count"], 30)
        self.assertEqual(item["cached_count"], 30)
        self.assertEqual(item["remote_total"], 104)
        self.assertTrue(item["total_is_exact"])
        self.assertEqual(item["display_total"], 104)


if __name__ == "__main__":
    unittest.main()
