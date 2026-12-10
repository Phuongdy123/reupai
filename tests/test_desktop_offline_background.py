"""Unit tests for Desktop Offline Mode, Background Runner, Keep-Awake & /offline Studio."""

from __future__ import annotations

import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi import HTTPException

APP_DIR = Path(__file__).resolve().parents[1] / "app"
if str(APP_DIR) not in sys.path:
    sys.path.insert(0, str(APP_DIR))


class DesktopOfflineAndBackgroundTests(unittest.TestCase):
    def test_desktop_prefs_persistence_and_offline_env_sync(self):
        from services import desktop_background, desktop_notifications

        with tempfile.TemporaryDirectory() as tmp:
            cfg_dir = Path(tmp) / "config"
            cfg_dir.mkdir(parents=True, exist_ok=True)
            with (
                patch.object(desktop_notifications, "get_config_dir", return_value=cfg_dir),
                patch.object(desktop_background, "get_windows_autostart_enabled", return_value=False),
                patch.object(desktop_background, "check_internet_online", return_value=True),
                patch.object(
                    desktop_background,
                    "get_offline_capabilities",
                    return_value={"whisper_stt": True, "vietnamese_tts": True},
                ),
            ):
                defaults = desktop_notifications.load_desktop_prefs()
                self.assertTrue(defaults["notifications_enabled"])
                self.assertFalse(defaults["offline_mode"])
                self.assertTrue(defaults["keep_running_in_background"])
                self.assertTrue(defaults["prevent_sleep_while_busy"])

                saved_env = {k: os.environ.get(k) for k in ("REUP_OFFLINE_MODE", "REUP_TTS_EDGE_FALLBACK")}
                try:
                    updated = desktop_background.update_desktop_preferences(
                        {"offline_mode": True, "keep_running_in_background": True, "prevent_sleep_while_busy": False}
                    )
                    self.assertTrue(updated["offline_mode"])
                    self.assertFalse(updated["prevent_sleep_while_busy"])
                    self.assertEqual(os.environ.get("REUP_OFFLINE_MODE"), "1")
                    self.assertEqual(os.environ.get("REUP_TTS_EDGE_FALLBACK"), "0")

                    reverted = desktop_background.update_desktop_preferences({"offline_mode": False})
                    self.assertFalse(reverted["offline_mode"])
                    self.assertIsNone(os.environ.get("REUP_OFFLINE_MODE"))
                finally:
                    for key, val in saved_env.items():
                        if val is None:
                            os.environ.pop(key, None)
                        else:
                            os.environ[key] = val

    def test_offline_studio_never_leaks_local_token_and_enforces_origin_isolation(self):
        import local_engine

        sessions_before = dict(local_engine._browser_sessions)
        local_engine._browser_sessions.clear()
        try:
            bootloader = local_engine.desktop_bootloader()
            bootloader_html = bootloader.body.decode("utf-8")
            self.assertIn("/offline", bootloader_html)
            self.assertNotIn(local_engine.LOCAL_TOKEN, bootloader_html)

            offline_resp = local_engine.offline_studio_page()
            offline_html = offline_resp.body.decode("utf-8")
            self.assertEqual(offline_resp.status_code, 200)
            self.assertNotIn(local_engine.LOCAL_TOKEN, offline_html)
            self.assertIn("/api/desktop/preferences", offline_html)

            self.assertEqual(len(local_engine._browser_sessions), 1)
            session_token = next(iter(local_engine._browser_sessions.keys()))
            self.assertTrue(
                local_engine.require_token(
                    authorization=f"Bearer {session_token}",
                    origin=local_engine.LOCAL_SELF_ORIGIN,
                )
            )
            with self.assertRaises(HTTPException) as bad_origin:
                local_engine.require_token(
                    authorization=f"Bearer {session_token}",
                    origin="https://evil.example.com",
                )
            self.assertEqual(bad_origin.exception.status_code, 403)

            with self.assertRaises(HTTPException) as raw_master_from_self:
                local_engine.require_token(
                    authorization=f"Bearer {local_engine.LOCAL_TOKEN}",
                    origin=local_engine.LOCAL_SELF_ORIGIN,
                )
            self.assertEqual(raw_master_from_self.exception.status_code, 403)
        finally:
            local_engine._browser_sessions.clear()
            local_engine._browser_sessions.update(sessions_before)

    def test_batch_queue_sleep_guard_tracks_pending_items(self):
        from services import batch_queue

        with tempfile.TemporaryDirectory() as tmp:
            state_path = Path(tmp) / "batch_queue.json"
            q = batch_queue.DesktopBatchQueue(state_path=state_path)
            calls: list[bool] = []
            with (
                patch.object(batch_queue, "load_desktop_prefs", return_value={"prevent_sleep_while_busy": True}),
                patch.object(batch_queue, "set_windows_sleep_guard", side_effect=lambda v: calls.append(bool(v)) or True),
            ):
                q._sync_sleep_guard()
                self.assertEqual(calls[-1], False)

                q.enqueue([{"video_id": "v1", "title": "Test", "mode": "subtitle"}])
                q._sync_sleep_guard()
                self.assertEqual(calls[-1], True)

                q.control("pause")
                q._sync_sleep_guard()
                self.assertEqual(calls[-1], False)


if __name__ == "__main__":
    unittest.main()
