"""Tests for ReupAI Desktop Client shell, Local Engine endpoints, and DPAPI social storage."""

from __future__ import annotations

import json
import os
from pathlib import Path
import sys
import tempfile
import time
import unittest
from unittest.mock import Mock, patch
import uuid

from fastapi import HTTPException

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "app"))

import local_engine
import runtime_paths
from services import desktop_client
from services import social_publishing as social


class DesktopClientShellTests(unittest.TestCase):
    def test_tc_a01_browser_discovery_priority_order(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            override = root / "custom-browser.exe"
            edge = root / "msedge.exe"
            chrome = root / "chrome.exe"
            pw_dir = root / "browser" / "chromium-1200" / "chrome-win64"
            pw_dir.mkdir(parents=True)
            pw_chrome = pw_dir / "chrome.exe"
            for exe in (override, edge, chrome, pw_chrome):
                exe.write_bytes(b"exe")

            with patch.dict(os.environ, {"REUP_DESKTOP_BROWSER_PATH": str(override)}):
                self.assertEqual(desktop_client.find_chromium_binary(), override)

            with patch.dict(os.environ, {"REUP_DESKTOP_BROWSER_PATH": ""}), \
                    patch.object(desktop_client, "_windows_browser_candidates", return_value=[edge, chrome]), \
                    patch.object(desktop_client, "get_browser_dir", return_value=root / "browser"):
                self.assertEqual(desktop_client.find_chromium_binary(), edge)

                edge.unlink()
                self.assertEqual(desktop_client.find_chromium_binary(), chrome)

                chrome.unlink()
                self.assertEqual(desktop_client.find_chromium_binary(), pw_chrome)

                pw_chrome.unlink()
                self.assertIsNone(desktop_client.find_chromium_binary())

    def test_tc_a02_isolated_profile_and_anti_throttling_flags(self):
        args = desktop_client.build_desktop_launch_args(
            Path(r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"),
            "http://127.0.0.1:17888/desktop",
            Path(r"C:\Users\demo\AppData\Local\ReupAI\desktop_profile"),
        )
        self.assertIn("--app=http://127.0.0.1:17888/desktop", args)
        self.assertIn(r"--user-data-dir=C:\Users\demo\AppData\Local\ReupAI\desktop_profile", args)
        for required_flag in (
            "--no-first-run",
            "--no-default-browser-check",
            "--disable-extensions",
            "--disable-sync",
            "--disable-features=LocalNetworkAccessChecks,LocalNetworkAccessChecksSplitPermissions",
            "--disable-background-timer-throttling",
            "--disable-renderer-backgrounding",
            "--disable-backgrounding-occluded-windows",
            "--window-size=1380,880",
        ):
            self.assertIn(required_flag, args)

    def test_tc_a03_single_instance_focus_reuses_existing_window(self):
        controller = desktop_client.DesktopWindowController()
        fake_proc = Mock(pid=4242)
        fake_proc.poll.return_value = None
        with tempfile.TemporaryDirectory() as tmp, \
                patch.object(desktop_client, "find_chromium_binary", return_value=Path(tmp) / "msedge.exe"), \
                patch.object(desktop_client, "get_desktop_profile_dir", return_value=Path(tmp) / "profile"), \
                patch.object(desktop_client.subprocess, "Popen", return_value=fake_proc) as popen, \
                patch.object(desktop_client, "_focus_windows_by_pid_or_title", return_value=True) as focus_win:
            first = controller.open_desktop()
            self.assertTrue(first["launched"])
            self.assertFalse(first["focused"])
            self.assertEqual(popen.call_count, 1)

            second = controller.open_desktop()
            self.assertFalse(second["launched"])
            self.assertTrue(second["focused"])
            self.assertEqual(popen.call_count, 1)
            focus_win.assert_called_once()

    def test_tc_a04_web_secondary_platform_override_and_fallback(self):
        controller = desktop_client.DesktopWindowController()
        with patch.dict(os.environ, {"REUP_UI_MODE": "web", "REUP_WEB_URL": "https://www.reupai.cloud"}), \
                patch.object(desktop_client.webbrowser, "open") as wb_open:
            res = controller.open_desktop()
            self.assertEqual(res["mode"], "web")
            wb_open.assert_called_once_with("https://www.reupai.cloud")

        with patch.dict(os.environ, {"REUP_UI_MODE": "desktop"}), \
                patch.object(desktop_client, "find_chromium_binary", return_value=None), \
                patch.object(desktop_client.webbrowser, "open") as wb_open:
            res = controller.open_desktop()
            self.assertEqual(res["mode"], "web_fallback")
            wb_open.assert_called_once()

        with patch.object(desktop_client.webbrowser, "open") as wb_open:
            web_res = controller.open_web("https://www.reupai.cloud/sources")
            self.assertEqual(web_res["mode"], "web")
            wb_open.assert_called_once_with("https://www.reupai.cloud/sources")

    def test_tc_a07_desktop_profile_pregrants_loopback_and_clears_embargo(self):
        with tempfile.TemporaryDirectory() as tmp:
            profile_dir = Path(tmp) / "desktop_profile"
            default_dir = profile_dir / "Default"
            default_dir.mkdir(parents=True)
            prefs_path = default_dir / "Preferences"
            prefs_path.write_text(
                json.dumps({
                    "profile": {
                        "content_settings": {
                            "exceptions": {
                                "permission_autoblocking_data": {
                                    "https://www.reupai.cloud:443,*": {
                                        "last_modified": "13441095004631128",
                                        "setting": {
                                            "LoopbackNetwork": {"dismiss_count": 3, "dismissal_embargo_days": 1.0}
                                        },
                                    }
                                }
                            }
                        }
                    }
                }),
                encoding="utf-8-sig",
            )

            desktop_client.ensure_desktop_profile_permissions(profile_dir, "https://www.reupai.cloud")
            updated = json.loads(prefs_path.read_text(encoding="utf-8"))
            exceptions = updated["profile"]["content_settings"]["exceptions"]
            for key in ("local_network_access", "loopback_network", "local_network", "insecure_private_network"):
                for pattern in ("https://www.reupai.cloud:443,*", "https://reupai.cloud:443,*"):
                    self.assertEqual(exceptions[key][pattern]["setting"], 1)
            self.assertNotIn("https://www.reupai.cloud:443,*", exceptions["permission_autoblocking_data"])

    def test_tc_a08_frozen_runtime_uses_production_root_without_reup_env(self):
        saved_env = os.environ.pop("REUP_ENV", None)
        try:
            with patch.object(sys, "frozen", True, create=True), \
                    patch.dict(os.environ, {"LOCALAPPDATA": r"C:\Users\demo\AppData\Local"}, clear=False):
                self.assertTrue(runtime_paths.is_production())
                self.assertEqual(runtime_paths.get_runtime_root(), Path(r"C:\Users\demo\AppData\Local\ReupAI"))
        finally:
            if saved_env is not None:
                os.environ["REUP_ENV"] = saved_env


class LocalEngineDesktopEndpointTests(unittest.TestCase):
    def test_tc_a05_tc_b01_tc_b04_desktop_bootloader_and_capabilities(self):
        health = local_engine.health()
        self.assertTrue(health["capabilities"]["desktop_client"])
        self.assertTrue(health["capabilities"]["social_connection_storage"])

        response = local_engine.desktop_bootloader()
        body = response.body.decode("utf-8")
        self.assertEqual(response.status_code, 200)
        self.assertIn("/app?client=desktop", body)
        self.assertIn("Thử kết nối lại", body)
        self.assertIn("Mở bản Web", body)
        self.assertNotIn(local_engine.LOCAL_TOKEN, body)

    def test_tc_b02_desktop_focus_requires_internal_local_token(self):
        with self.assertRaises(HTTPException) as unauth:
            local_engine.desktop_focus(authorization=None, origin=None)
        self.assertEqual(unauth.exception.status_code, 401)

        with self.assertRaises(HTTPException) as bad_origin:
            local_engine.desktop_focus(
                authorization=f"Bearer {local_engine.LOCAL_TOKEN}",
                origin="https://www.reupai.cloud",
            )
        self.assertEqual(bad_origin.exception.status_code, 403)

        local_engine._browser_sessions["browser-sess"] = {
            "expires_at": time.time() + 60,
            "client_origin": "https://www.reupai.cloud",
        }
        try:
            with self.assertRaises(HTTPException) as browser_tok:
                local_engine.desktop_focus(authorization="Bearer browser-sess", origin=None)
            self.assertEqual(browser_tok.exception.status_code, 401)
        finally:
            local_engine._browser_sessions.pop("browser-sess", None)

        with patch.object(desktop_client.desktop_controller, "open_desktop", return_value={"mode": "desktop", "focused": True}) as focus:
            ok = local_engine.desktop_focus(
                authorization=f"Bearer {local_engine.LOCAL_TOKEN}",
                origin=None,
            )
        self.assertTrue(ok["focused"])
        focus.assert_called_once()


class SocialDPAPIStorageTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.config_patch = patch.object(social, "get_config_dir", return_value=Path(self.temp.name))
        self.config_patch.start()
        self.addCleanup(self.config_patch.stop)
        self.owner_a = str(uuid.uuid4())
        self.owner_b = str(uuid.uuid4())

    def test_tc_d02_tiktok_dpapi_persistence_and_redaction(self):
        with patch.object(social, "destination", return_value={"id": "tt-open-1", "name": "Creator VN"}):
            saved = social.save_connection(
                self.owner_a,
                "tiktok",
                {
                    "token": "tt-access-secret-123",
                    "refresh_token": "tt-refresh-secret-456",
                    "expires_in": 86400,
                },
            )
        self.assertTrue(saved["connected"])
        self.assertTrue(saved["has_refresh_token"])
        self.assertEqual(saved["target"], {"id": "tt-open-1", "name": "Creator VN"})
        self.assertNotIn("tt-access-secret-123", str(saved))
        self.assertNotIn("tt-refresh-secret-456", str(saved))

        dat_file = Path(self.temp.name) / "social" / self.owner_a / "tiktok" / "connection.dat"
        self.assertTrue(dat_file.is_file())
        if os.name == "nt":
            self.assertTrue(dat_file.read_bytes().startswith(b"DPAPI:"))
            self.assertNotIn(b"tt-access-secret-123", dat_file.read_bytes())

        status = social.connection_status(self.owner_a, "tiktok")
        self.assertTrue(status["connected"])
        self.assertNotIn("tt-access-secret-123", str(status))

    def test_tc_d03_facebook_multi_page_and_select_page(self):
        pages = [
            {"id": "1001", "name": "Page Mot", "token": "fb-page-token-111"},
            {"id": "1002", "name": "Page Hai", "token": "fb-page-token-222"},
        ]
        with patch.object(social, "destination", side_effect=[
            {"id": "1001", "name": "Page Mot"},
            {"id": "1002", "name": "Page Hai"},
        ]):
            saved = social.save_connection(
                self.owner_a,
                "facebook",
                {"token": "fb-page-token-111", "pages": pages},
            )
            self.assertEqual(saved["target"]["id"], "1001")
            self.assertEqual(saved["pages"], [{"id": "1001", "name": "Page Mot"}, {"id": "1002", "name": "Page Hai"}])
            self.assertNotIn("fb-page-token", str(saved))

            switched = social.select_page(self.owner_a, "facebook", "1002")
            self.assertEqual(switched["target"], {"id": "1002", "name": "Page Hai"})
            self.assertNotIn("fb-page-token", str(switched))

    def test_tc_d04_cross_account_isolation(self):
        with patch.object(social, "destination", return_value={"id": "tt-open-1", "name": "Creator A"}):
            social.save_connection(self.owner_a, "tiktok", {"token": "tt-access-secret-123"})

        status_b = social.connection_status(self.owner_b, "tiktok")
        self.assertFalse(status_b["connected"])
        self.assertIsNone(status_b["target"])

        with self.assertRaises(PermissionError):
            social.resolve_token(self.owner_b, "tiktok")

    def test_tc_d05_publish_without_payload_token_uses_dpapi(self):
        with patch.object(social, "destination", return_value={"id": "1001", "name": "Page Mot"}):
            social.save_connection(self.owner_a, "facebook", {"token": "fb-page-token-111"})

        with patch.object(social, "destination", return_value={"id": "1001", "name": "Page Mot"}) as dest, \
                patch.object(social.threading, "Thread") as thread:
            job = social.start(
                self.owner_a,
                "facebook",
                {
                    "confirmed": True,
                    "request_id": str(uuid.uuid4()),
                    "target_id": "1001",
                    "message": "Dang tu Desktop App",
                },
                None,
            )
        self.assertEqual(job["state"], "uploading")
        dest.assert_called_once_with("facebook", "fb-page-token-111")
        thread.assert_called_once()

    def test_tc_d06_tiktok_auto_refresh_on_expired_token(self):
        with patch.object(social, "destination", return_value={"id": "tt-open-1", "name": "Creator VN"}):
            social.save_connection(
                self.owner_a,
                "tiktok",
                {
                    "token": "tt-old-access-token",
                    "refresh_token": "tt-refresh-token-1",
                    "expires_in": 10,
                },
            )
        # Force expiration in stored record
        record = social._load_connection(self.owner_a, "tiktok")
        record["expires_at"] = time.time() - 60
        social._save_connection(self.owner_a, "tiktok", record)

        refresh_resp = Mock(is_success=True, status_code=200)
        refresh_resp.json.return_value = {
            "access_token": "tt-fresh-access-token",
            "refresh_token": "tt-refresh-token-2",
            "expires_in": 86400,
        }
        with patch.object(social.httpx, "post", return_value=refresh_resp) as refresh_post:
            status = social.connection_status(self.owner_a, "tiktok", account_token="supabase-jwt")
            token, _ = social.resolve_token(self.owner_a, "tiktok", account_token="supabase-jwt")

        refresh_post.assert_called_once()
        self.assertTrue(status["connected"])
        self.assertFalse(status["needs_reauthorization"])
        self.assertEqual(token, "tt-fresh-access-token")

        # Expired refresh token marks needs_reauthorization=True cleanly
        record2 = social._load_connection(self.owner_a, "tiktok")
        record2["expires_at"] = time.time() - 60
        social._save_connection(self.owner_a, "tiktok", record2)
        expired_resp = Mock(is_success=False, status_code=401)
        with patch.object(social.httpx, "post", return_value=expired_resp):
            expired_status = social.connection_status(self.owner_a, "tiktok", account_token="supabase-jwt")
        self.assertFalse(expired_status["connected"])
        self.assertTrue(expired_status["needs_reauthorization"])

    def test_tc_d07_disconnect_deletes_dpapi_file(self):
        with patch.object(social, "destination", return_value={"id": "tt-open-1", "name": "Creator VN"}):
            social.save_connection(self.owner_a, "tiktok", {"token": "tt-access-secret-123"})
        social.disconnect(self.owner_a, "tiktok")
        self.assertFalse(social.connection_status(self.owner_a, "tiktok")["connected"])
        dat_file = Path(self.temp.name) / "social" / self.owner_a / "tiktok" / "connection.dat"
        self.assertFalse(dat_file.exists())


if __name__ == "__main__":
    unittest.main()
