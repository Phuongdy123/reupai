"""Tests for Desktop Power Suite: telemetry, storage manager, batch queue, notifications."""

from __future__ import annotations

import json
import os
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import patch

APP_DIR = Path(__file__).resolve().parents[1] / "app"
if str(APP_DIR) not in sys.path:
    sys.path.insert(0, str(APP_DIR))


class DesktopPowerSuiteTests(unittest.TestCase):
    def test_safe_boost_advice_handles_optimal_warm_and_thermal_vram_throttle(self):
        from services.desktop_telemetry import compute_safe_boost_advice

        optimal = compute_safe_boost_advice(
            {"available": True, "temperature_c": 58, "vram_percent": 35},
            {"percent": 45},
            {"cuda_ort": True},
        )
        self.assertFalse(optimal["should_throttle"])
        self.assertEqual(optimal["recommended_boost_level"], 75)
        self.assertEqual(optimal["thermal_status"], "optimal")

        hot = compute_safe_boost_advice(
            {"available": True, "temperature_c": 88, "vram_percent": 50},
            {"percent": 50},
            {"cuda_ort": True},
        )
        self.assertTrue(hot["should_throttle"])
        self.assertEqual(hot["recommended_boost_level"], 25)
        self.assertEqual(hot["thermal_status"], "throttle")

        vram_full = compute_safe_boost_advice(
            {"available": True, "temperature_c": 65, "vram_percent": 93},
            {"percent": 50},
            {"cuda_ort": True},
        )
        self.assertTrue(vram_full["should_throttle"])
        self.assertEqual(vram_full["recommended_boost_level"], 35)

    def test_storage_manager_summary_cleanup_and_active_job_protection(self):
        from services import storage_manager

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            dl = root / "downloads"
            out = root / "output"
            tmp_dir = root / "temp"
            logs = root / "logs"
            jobs = root / "jobs"
            cfg = root / "config"
            for d in (dl, out, tmp_dir, logs, jobs, cfg):
                d.mkdir(parents=True, exist_ok=True)

            old_temp = tmp_dir / "stale.tmp"
            old_temp.write_bytes(b"x" * 2048)
            os.utime(old_temp, (time.time() - 7200, time.time() - 7200))

            done_src = dl / "BV1done123.mp4"
            done_src.write_bytes(b"a" * 20000)
            active_src = dl / "BV1active99.mp4"
            active_src.write_bytes(b"b" * 20000)
            (out / "BV1done123_vietsub.mp4").write_bytes(b"o" * 20000)
            (out / "BV1active99_vietsub.mp4").write_bytes(b"o" * 20000)

            with (
                patch.object(storage_manager, "get_downloads_dir", return_value=dl),
                patch.object(storage_manager, "get_output_dir", return_value=out),
                patch.object(storage_manager, "get_temp_dir", return_value=tmp_dir),
                patch.object(storage_manager, "get_logs_dir", return_value=logs),
                patch.object(storage_manager, "get_jobs_dir", return_value=jobs),
                patch.object(storage_manager, "get_projects_dir", return_value=root / "projects"),
                patch.object(storage_manager, "get_config_dir", return_value=cfg),
                patch.object(storage_manager, "get_runtime_root", return_value=root),
            ):
                summary = storage_manager.get_storage_summary()
                self.assertEqual(summary["downloads"]["files"], 2)
                self.assertEqual(summary["temp"]["files"], 1)

                res_temp = storage_manager.cleanup_storage(scope="temp")
                self.assertEqual(res_temp["deleted_files"], 1)
                self.assertFalse(old_temp.exists())

                res_done = storage_manager.cleanup_storage(
                    scope="done_sources",
                    active_video_ids={"BV1active99"},
                )
                self.assertEqual(res_done["deleted_files"], 1)
                self.assertFalse(done_src.exists())
                # Active video source MUST be protected
                self.assertTrue(active_src.exists())

                policy = storage_manager.save_storage_policy(auto_clean_days=14, auto_clean_on_startup=True)
                self.assertEqual(policy["auto_clean_days"], 14)

    def test_batch_queue_auto_throttle_execution_and_crash_recovery(self):
        from services.batch_queue import DesktopBatchQueue, resolve_schedule_timestamp

        sched = resolve_schedule_timestamp("23:30")
        self.assertIsNotNone(sched)
        self.assertGreater(sched, time.time())

        with tempfile.TemporaryDirectory() as tmp:
            state_file = Path(tmp) / "batch_queue.json"
            # Simulate crash leaving one item in 'running' state
            state_file.write_text(
                json.dumps({
                    "paused": False,
                    "items": [
                        {
                            "id": "crash1",
                            "video_id": "vid_crash",
                            "title": "Recovered Video",
                            "channel": "default",
                            "mode": "both",
                            "config": {"gpu_boost_level": 100},
                            "boost_level": 100,
                            "status": "running",
                        }
                    ],
                }),
                encoding="utf-8",
            )

            seen: list[dict] = []
            done_evt = threading.Event()

            def _runner(item: dict) -> None:
                seen.append(item)
                if len(seen) >= 2:
                    done_evt.set()

            throttled_hw = {
                "should_throttle": True,
                "recommended_boost_level": 25,
                "throttle_reason": "GPU 88°C",
            }
            with (
                patch("services.batch_queue.get_hardware_snapshot", return_value=throttled_hw),
                patch("services.batch_queue.notify_desktop", return_value=True),
            ):
                q = DesktopBatchQueue(state_path=state_file)
                self.assertEqual(q._recovered_count, 1)
                q.start(_runner)
                q.enqueue([{"video_id": "vid_new", "title": "New Video", "boost_level": 90}])
                self.assertTrue(done_evt.wait(timeout=5.0))
                q.stop()

            self.assertEqual(len(seen), 2)
            self.assertEqual(seen[0]["video_id"], "vid_crash")
            # Auto-throttle must have capped requested 100%/90% down to 25%
            self.assertEqual(seen[0]["effective_boost_level"], 25)
            self.assertEqual(seen[1]["effective_boost_level"], 25)

    def test_desktop_notifications_tray_callback_and_prefs(self):
        from services import desktop_notifications

        with tempfile.TemporaryDirectory() as tmp:
            cfg = Path(tmp)
            received: list[tuple[str, str]] = []
            evt = threading.Event()

            def _cb(msg: str, title: str) -> None:
                received.append((title, msg))
                evt.set()

            with patch.object(desktop_notifications, "get_config_dir", return_value=cfg):
                desktop_notifications.register_tray_notifier(_cb)
                try:
                    desktop_notifications.save_desktop_prefs(notifications_enabled=False)
                    self.assertFalse(desktop_notifications.notify_desktop("T", "M"))
                    self.assertTrue(desktop_notifications.notify_desktop("T", "M", force=True))
                    self.assertTrue(evt.wait(timeout=2.0))
                    self.assertEqual(received, [("T", "M")])
                finally:
                    desktop_notifications.register_tray_notifier(None)

    def test_youtube_discovery_outlier_scoring_and_hot_phrases(self):
        from services.youtube_discovery import (
            _build_search_target,
            compute_outlier_scores,
            extract_hot_title_phrases,
        )

        videos = [
            {"video_id": "v1", "title": "Review phim tổng tài giả nghèo", "view_count": 10000},
            {"video_id": "v2", "title": "Review phim tổng tài bị đuổi", "view_count": 12000},
            {"video_id": "v3", "title": "Review phim tổng tài tỷ phú", "view_count": 60000},
        ]
        median, scored = compute_outlier_scores(videos)
        self.assertEqual(median, 12000.0)
        self.assertTrue(scored[2]["is_outlier"])
        self.assertEqual(scored[2]["outlier_ratio"], 5.0)
        self.assertFalse(scored[0]["is_outlier"])

        phrases = extract_hot_title_phrases([v["title"] for v in videos])
        self.assertTrue(any(p["phrase"] == "review phim" and p["count"] == 3 for p in phrases))

        cc_url = _build_search_target("review phim", license_filter="cc")
        self.assertIn("sp=EgIwAQ%3D%3D", cc_url)

    def test_deep_copyright_metadata_scoring_and_cross_language_dict(self):
        from services.youtube_discovery import (
            score_youtube_copyright_metadata,
            translate_discovery_query,
        )

        clean_cc = score_youtube_copyright_metadata({
            "id": "abc123",
            "title": "Documentary about Space",
            "license": "Creative Commons Attribution license (reuse allowed)",
            "description": "Original footage recorded by NASA.",
        })
        self.assertTrue(clean_cc["is_cc_verified"])
        self.assertFalse(clean_cc["has_music_claim"])
        self.assertGreaterEqual(clean_cc["safety_score"], 90)
        self.assertEqual(clean_cc["safety_level"], "safe")

        cc_with_music = score_youtube_copyright_metadata({
            "id": "mus123",
            "title": "Travel Vlog",
            "license": "Creative Commons Attribution license (reuse allowed)",
            "track": "Pop Hit",
            "description": "Licensed to YouTube by UMG",
        })
        self.assertTrue(cc_with_music["needs_vocal_separation"])
        self.assertEqual(cc_with_music["safety_level"], "caution")

        risky = score_youtube_copyright_metadata({
            "id": "bad123",
            "title": "Phim hay Full HD Vietsub",
            "license": "Standard YouTube License",
            "description": "Music in this video: Sony Music",
        })
        self.assertEqual(risky["safety_level"], "risk")
        self.assertLess(risky["safety_score"], 50)

        self.assertEqual(translate_discovery_query("hoạt hình tiên hiệp", "zh"), "修仙动画")
        self.assertEqual(translate_discovery_query("review phim", "en"), "movie recap")
        self.assertEqual(translate_discovery_query("chiikawa", "zh"), "吉伊卡哇")
        self.assertEqual(translate_discovery_query("chiwwaka", "zh"), "吉伊卡哇")
        self.assertEqual(translate_discovery_query("chiikawa usagi", "zh"), "吉伊卡哇 乌萨奇")

    def test_ai_recap_studio_generates_structured_script_and_validates_input(self):
        from services.ai_recap_studio import generate_recap_script

        with self.assertRaises(ValueError):
            generate_recap_script(title="", source_text="")

        with patch("services.gemini_oauth.get_project_id", return_value=""):
            res = generate_recap_script(
                title="Nữ tỷ phú giả nghèo",
                source_text="Cô gái mặc đồ cũ về quê ăn tiệc gia đình nhưng mọi người đều khinh thường.",
                style="ceo_drama",
                target_minutes=3,
            )
        self.assertTrue(res["ok"])
        self.assertGreaterEqual(len(res["titles"]), 3)
        self.assertGreaterEqual(len(res["scenes"]), 3)
        self.assertIn("hook_3s", res)
        self.assertIn("seo_description", res)

    def test_render_recap_video_produces_valid_mp4(self):
        import wave
        from services.ai_recap_studio import render_recap_video

        def _fake_tts(_text, out_path, **_kwargs):
            with wave.open(str(out_path), "wb") as wf:
                wf.setnchannels(1)
                wf.setsampwidth(2)
                wf.setframerate(22050)
                wf.writeframes(b"\x00\x00" * 22050 * 2)

        with tempfile.TemporaryDirectory() as tmp:
            out_dir = Path(tmp) / "recap"
            with (
                patch("services.tts.generate_tts", side_effect=_fake_tts),
                patch("services.tts.get_audio_duration", return_value=2.0),
                patch("services.ai_recap_studio._has_nvenc", return_value=False),
            ):
                res = render_recap_video(
                    title="Test AI Recap",
                    scenes=[{"index": 1, "narration": "Cảnh mở đầu đầy kịch tính.", "visual_cue": "Căn phòng tối"}],
                    output_dir=out_dir,
                    aspect_ratio="9:16",
                    visual_mode="cinematic_card",
                )
            self.assertTrue(res["ok"])
            mp4 = Path(res["output_path"])
            self.assertTrue(mp4.is_file() and mp4.stat().st_size > 2048)

    def test_voice_cloning_create_list_delete_and_auto_clip_up_to_10(self):
        import base64
        import io
        import wave
        from services import voice_cloning
        from services.shorts_highlighter import suggest_viral_highlights

        # 5-10 clips support in Shorts Auto-Clip
        clips = suggest_viral_highlights(title="Long Video", duration_seconds=600.0, max_clips=8)
        self.assertEqual(len(clips), 8)

        # Voice cloning 10s WAV normalization & CRUD
        buf = io.BytesIO()
        with wave.open(buf, "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(24000)
            wf.writeframes(b"\x10\x00" * 24000 * 3)
        b64_wav = base64.b64encode(buf.getvalue()).decode("ascii")

        with tempfile.TemporaryDirectory() as tmp:
            with patch.object(voice_cloning, "get_data_dir", return_value=Path(tmp)):
                created = voice_cloning.create_custom_voice(name="Giọng Kênh A", audio_base64=b64_wav, ref_text="Xin chào")
                self.assertTrue(created["ok"])
                vid = created["voice"]["id"]
                listed = voice_cloning.list_custom_voices()
                self.assertEqual(len(listed), 1)
                self.assertEqual(listed[0]["name"], "Giọng Kênh A")
                deleted = voice_cloning.delete_custom_voice(vid)
                self.assertEqual(deleted["deleted"], 1)
                self.assertEqual(len(voice_cloning.list_custom_voices()), 0)

    def test_get_bilibili_series_episodes_resolves_season_and_multipage(self):
        from services.youtube_discovery import get_bilibili_series_episodes

        season_json = json.dumps({
            "code": 0,
            "data": {
                "meta": {"name": "Tổng Tài Series"},
                "archives": [
                    {"bvid": "BV1ep1111111", "title": "Tập 1", "pic": "//i0.hdslb.com/a.jpg", "duration": 180, "stat": {"view": 50000}},
                    {"bvid": "BV1ep2222222", "title": "Tập 2", "pic": "//i0.hdslb.com/b.jpg", "duration": 210, "stat": {"view": 60000}},
                ],
            },
        }).encode("utf-8")

        class _FakeResp:
            def __init__(self, body: bytes):
                self._body = body

            def read(self):
                return self._body

            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

        with patch("urllib.request.urlopen", return_value=_FakeResp(season_json)):
            res = get_bilibili_series_episodes(url="https://space.bilibili.com/3629946/channel/collectiondetail?sid=6634214")
        self.assertTrue(res["ok"])
        self.assertEqual(res["series_title"], "Tổng Tài Series")
        self.assertEqual(len(res["episodes"]), 2)
        self.assertEqual(res["episodes"][0]["video_id"], "BV1ep1111111")
        self.assertIn("/api/cover?url=", res["episodes"][0]["cover_path"])

    def test_batch_queue_runner_and_recap_apply_normalize_mode_and_url(self):
        import local_engine

        self.assertEqual(local_engine._normalize_process_modes("voice"), ["voiceover"])
        self.assertEqual(local_engine._normalize_process_modes("voiceover"), ["voiceover"])
        self.assertEqual(local_engine._normalize_process_modes("subtitle"), ["subtitle"])
        self.assertEqual(local_engine._normalize_process_modes("both"), ["subtitle", "voiceover"])

        captured_bodies = []

        def _fake_api_process(body, _req):
            captured_bodies.append(body)
            return {"ok": True}

        with (
            patch.object(local_engine, "api_process", side_effect=_fake_api_process),
            patch.object(local_engine, "api_process_status", return_value={"status": "completed", "percent": 100}),
            patch.object(local_engine, "local_source_for_process", return_value=Path("dummy.mp4")),
            patch.object(local_engine.time, "sleep", return_value=None),
        ):
            local_engine._run_queued_batch_item({
                "video_id": "BV1test999",
                "url": "https://www.bilibili.com/video/BV1test999",
                "channel": "bilibili_discover",
                "mode": "voice",
                "config": {"gpu_boost_level": 50, "boost_gpu": True},
            })
            applied = local_engine.studio_recap_apply(
                {
                    "video_id": "BV1test999",
                    "channel": "default",
                    "mode": "voice",
                    "voice": "Trúc Ly",
                    "scenes": [{"time_range": "00:00 - 00:10", "narration": "Lời bình mới"}],
                },
                True,
            )

        self.assertEqual(len(captured_bodies), 2)
        self.assertEqual(captured_bodies[0].mode, "voiceover")
        self.assertEqual(captured_bodies[0].url, "https://www.bilibili.com/video/BV1test999")
        self.assertEqual(captured_bodies[1].mode, "voiceover")
        self.assertEqual(applied["mode"], "voiceover")


if __name__ == "__main__":
    unittest.main()
