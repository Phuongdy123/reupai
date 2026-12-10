import json
import os
from pathlib import Path
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

APP_DIR = Path(__file__).resolve().parents[1] / "app"
if str(APP_DIR) not in sys.path:
    sys.path.insert(0, str(APP_DIR))


class PerformanceOptimizationsTests(unittest.TestCase):
    def test_shared_model_cooldown_persists_across_in_memory_reset(self):
        from services import translator

        with tempfile.TemporaryDirectory() as tmp:
            ckpt_file = Path(tmp) / "model_cooldown.json"
            with patch.object(translator, "_shared_cooldown_path", return_value=ckpt_file):
                with translator._MODEL_COOLDOWN_LOCK:
                    translator._MODEL_COOLDOWN_UNTIL.clear()
                    translator._SHARED_COOLDOWN_CACHE_MTIME = 0.0
                translator._mark_model_exhausted("gemini-3.6-flash", ttl=90, permanent=False)
                self.assertTrue(ckpt_file.is_file())

                # Simulate fresh subprocess with empty in-memory dict
                with translator._MODEL_COOLDOWN_LOCK:
                    translator._MODEL_COOLDOWN_UNTIL.clear()
                    translator._SHARED_COOLDOWN_CACHE_MTIME = 0.0
                self.assertTrue(translator._is_model_exhausted("gemini-3.6-flash"))

    def test_ytdlp_download_config_uses_multithreaded_fragments_and_10m_chunks(self):
        from services import download_config

        with patch.dict(os.environ, {"REUP_STABILITY_MODE": "1"}, clear=False):
            os.environ.pop("REUP_YTDLP_CONCURRENT_FRAGMENTS", None)
            os.environ.pop("REUP_HTTP_CHUNK_SIZE", None)
            args = download_config.ytdlp_performance_args()
            self.assertEqual(args[args.index("--concurrent-fragments") + 1], "4")
            self.assertEqual(args[args.index("--http-chunk-size") + 1], "10M")
            self.assertIn("--retries", args)
            self.assertIn("--fragment-retries", args)

        with patch.dict(os.environ, {"REUP_STABILITY_MODE": "0"}, clear=False):
            args_fast = download_config.ytdlp_performance_args()
            self.assertEqual(args_fast[args_fast.index("--concurrent-fragments") + 1], "6")

    def test_final_renderer_encoder_priority_and_cpu_fallback_threads(self):
        from services import final_renderer

        with patch.object(final_renderer, "ffmpeg_has_nvenc", return_value=False), \
             patch.object(final_renderer, "ffmpeg_has_qsv", return_value=True), \
             patch.object(final_renderer, "ffmpeg_has_amf", return_value=True):
            self.assertEqual(final_renderer.select_best_h264_encoder(), "h264_qsv")

        with patch.object(final_renderer, "ffmpeg_has_nvenc", return_value=False), \
             patch.object(final_renderer, "ffmpeg_has_qsv", return_value=False), \
             patch.object(final_renderer, "ffmpeg_has_amf", return_value=True):
            self.assertEqual(final_renderer.select_best_h264_encoder(), "h264_amf")

        cmd = ["ffmpeg", "-i", "in.mp4", "-c:v", "h264_qsv", "-preset", "veryfast", "-an", "out.mp4"]
        cpu_cmd = final_renderer._replace_video_encoder_with_cpu(cmd)
        self.assertIn("libx264", cpu_cmd)
        self.assertIn("-threads", cpu_cmd)
        self.assertEqual(cpu_cmd[cpu_cmd.index("-threads") + 1], "0")

    def test_atomic_save_json_and_inpaint_checkpoint_integrity(self):
        from core.pipeline import save_json
        from services.video_inpainter import _load_inpaint_checkpoint, _save_inpaint_checkpoint

        with tempfile.TemporaryDirectory() as tmp:
            tdir = Path(tmp)
            p = tdir / "progress.json"
            save_json(p, {"stage": "translate", "percent": 50})
            self.assertEqual(json.loads(p.read_text(encoding="utf-8"))["percent"], 50)

            ckpt_dir = tdir / "ckpt"
            ckpt_dir.mkdir()
            # Valid MP4 header + >1024 bytes
            seg0 = ckpt_dir / "seg_0000.mp4"
            seg0.write_bytes(b"\x00\x00\x00\x18ftypisom" + b"\x00" * 2048)
            # Corrupted segment (missing ftyp)
            seg1 = ckpt_dir / "seg_0001.mp4"
            seg1.write_bytes(b"corrupted" * 200)
            stale_tmp = ckpt_dir / "seg_0002.tmp.mp4"
            stale_tmp.write_bytes(b"partial")

            _save_inpaint_checkpoint(
                ckpt_dir,
                signature="sig123",
                codec="h264_nvenc",
                segments=[
                    {"index": 0, "file": "seg_0000.mp4", "start_frame": 0, "end_frame": 300, "end_ts": 10.0},
                    {"index": 1, "file": "seg_0001.mp4", "start_frame": 300, "end_frame": 600, "end_ts": 20.0},
                ],
                duration=60.0,
            )
            valid, next_frame, resume_ts = _load_inpaint_checkpoint(ckpt_dir, "sig123")
            self.assertEqual(len(valid), 1)
            self.assertEqual(next_frame, 300)
            self.assertEqual(resume_ts, 10.0)
            self.assertFalse(stale_tmp.exists())

    def test_static_frame_fast_reuse_skips_stroke_mask_recompute(self):
        import numpy as np
        from services.video_inpainter import _VideoInpaintFrames

        zones = [{"x": 10, "y": 40, "width": 60, "height": 16, "static": True, "intervals": []}]
        frame = np.full((64, 80, 3), 120, dtype=np.uint8)

        class DummySession:
            pass

        cleaner = _VideoInpaintFrames(
            DummySession(), zones, 80, 64, model_name="lama", stroke_aware=True, boost_level=50,
        )
        with patch.object(cleaner, "_reconstruct_neural", return_value=frame.copy()) as mock_neural, \
             patch("services.video_inpainter.refine_stroke_aware_mask", side_effect=lambda f, rm, z, a: rm) as mock_stroke:
            out1 = cleaner.process(frame, 0.0)
            self.assertEqual(out1.shape, frame.shape)
            calls_after_first = mock_stroke.call_count
            self.assertEqual(mock_neural.call_count, 1)

            # Identical frame 0.033s later should hit static_frame_fast_reuse and skip both neural and stroke mask recompute
            out2 = cleaner.process(frame.copy(), 0.033)
            self.assertEqual(out2.shape, frame.shape)
            self.assertEqual(mock_neural.call_count, 1)
            self.assertEqual(mock_stroke.call_count, calls_after_first)

    def test_recap_strips_srt_timecodes_and_recap_apply_resolves_missing_url(self):
        from services.ai_recap_studio import _fallback_recap, _strip_srt_metadata
        import local_engine as le

        cleaned = _strip_srt_metadata("1\n00:00:12,780 --> 00:00:14,780\nXin chào\n\n2\n00:00:14,780 --> 00:00:15,780\nThế giới")
        self.assertNotIn("-->", cleaned)
        self.assertIn("Xin chào", cleaned)
        fb = _fallback_recap("BV1R8UsBUEgj", "1\n00:00:12,780 --> 00:00:14,780\nXin chào", "dramatic", 3)
        self.assertNotIn("-->", fb["scenes"][0]["narration"])

        captured = {}
        with patch.object(le, "api_process", side_effect=lambda body, req: captured.update(url=body.url, vid=body.video_id)), \
             patch.object(le, "local_source_for_process", return_value=None):
            res = le.studio_recap_apply(
                {
                    "video_id": "BV1R8UsBUEgj",
                    "channel": "default",
                    "mode": "voiceover",
                    "url": "",
                    "scenes": [{"time_range": "00:00 - 00:15", "narration": "Kịch bản review mới."}],
                },
                True,
            )
            self.assertTrue(res["ok"])
            self.assertEqual(captured["url"], "https://www.bilibili.com/video/BV1R8UsBUEgj/")

    def test_discovery_pagination_forwards_page_and_lifts_24_cap(self):
        import json as _json
        import local_engine as le
        from services import youtube_discovery as yd

        seen_calls = []

        def fake_bili(keyword, *, order="click", limit=42, page=1, platform_tag="bilibili", platform_label="Bilibili"):
            seen_calls.append((platform_tag, page, limit))
            return [
                {
                    "video_id": f"{platform_tag}_p{page}_{idx}",
                    "title": f"{keyword} #{idx}",
                    "url": f"https://www.bilibili.com/video/BV{idx}",
                    "channel": platform_label,
                    "view_count": 1000 + idx,
                    "like_count": 50 + idx,
                    "pubdate": 1700000000 + idx,
                    "duration": 180,
                    "thumbnail": "",
                    "cover_path": "",
                    "platform": platform_tag,
                    "platform_label": platform_label,
                    "is_series": False,
                }
                for idx in range(20)
            ]

        with patch.object(yd, "_search_bilibili_api", side_effect=fake_bili), \
             patch.object(yd, "translate_discovery_query", return_value="霸道总裁"):
            res = yd.search_chinese_platforms(
                "tổng tài",
                platforms=["bilibili", "douyin", "rednote"],
                limit=48,
                page=2,
            )
            self.assertEqual(res["page"], 2)
            self.assertTrue(res["has_more"])
            self.assertEqual(len(res["videos"]), 48)
            self.assertTrue(all(call_page == 2 for _, call_page, _ in seen_calls))

            # local_engine endpoint defaults to limit=48 and forwards page
            api_res = le.discovery_youtube_search(
                {"source": "cn", "query": "tổng tài", "page": 3},
                True,
            )
            self.assertEqual(api_res["page"], 3)
            self.assertEqual(api_res["count"], 48)

        # YouTube pagination passes --playlist-start / --playlist-end
        captured_cmd = []

        class DummyProc:
            returncode = 0
            stderr = ""
            stdout = _json.dumps(
                {
                    "entries": [
                        {"id": f"ytvid{idx:05d}", "title": f"YT {idx}", "view_count": 100 + idx, "duration": 120}
                        for idx in range(25)
                    ]
                }
            )

        def fake_run(cmd, **kwargs):
            captured_cmd.extend(cmd)
            return DummyProc()

        with patch.object(yd.subprocess, "run", side_effect=fake_run):
            yt_res = yd.search_youtube_videos("anime recap", limit=30, page=2)
            self.assertEqual(yt_res["page"], 2)
            self.assertTrue(yt_res["has_more"])
            self.assertEqual(yt_res["count"], 25)
            self.assertIn("--playlist-start", captured_cmd)
            self.assertEqual(captured_cmd[captured_cmd.index("--playlist-start") + 1], "31")
            self.assertEqual(captured_cmd[captured_cmd.index("--playlist-end") + 1], "60")
            self.assertTrue(any(str(a).startswith("ytsearch60:") for a in captured_cmd))

    def test_bilibili_412_retries_with_refreshed_session_cookie_and_pagelist_fallback(self):
        import io
        import json as _json
        import urllib.error
        from services import youtube_discovery as yd

        cookie_calls = []

        def fake_cookie(*, force_refresh=False):
            cookie_calls.append(force_refresh)
            return "buvid3=fresh; b_nut=123456" if force_refresh else "buvid3=stale"

        attempts = {"count": 0}

        class FakeResp:
            def __init__(self, payload):
                self._bytes = _json.dumps(payload).encode("utf-8")

            def read(self):
                return self._bytes

            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

        def fake_urlopen(req, timeout=10.0):
            attempts["count"] += 1
            if attempts["count"] == 1:
                raise urllib.error.HTTPError(req.full_url, 412, "Precondition Failed", {}, io.BytesIO(b""))
            return FakeResp({"code": 0, "data": {"bvid": "BV1TEST12345"}})

        with patch.object(yd, "_get_bilibili_cookie_header", side_effect=fake_cookie), \
             patch.object(yd.urllib.request, "urlopen", side_effect=fake_urlopen):
            res = yd._bilibili_get_json("https://api.bilibili.com/x/web-interface/view?bvid=BV1TEST12345")
            self.assertEqual(res.get("code"), 0)
            self.assertEqual(cookie_calls, [False, True])

        # Fallback to pagelist when web-interface/view raises HTTP 412
        def fake_bili_json(url, **kwargs):
            if "web-interface/view" in url:
                raise RuntimeError("412")
            if "player/pagelist" in url:
                return {"code": 0, "data": [{"page": 1, "part": "Tap 1", "duration": 60}, {"page": 2, "part": "Tap 2", "duration": 65}]}
            return {"code": 0, "data": {}}

        with patch.object(yd, "_bilibili_get_json", side_effect=fake_bili_json):
            ep_res = yd.get_bilibili_series_episodes(
                video_id="BV1TEST12345",
                mid=999,
                title="Bo phim test",
                channel="TestChannel",
            )
            self.assertTrue(ep_res["ok"])
            self.assertEqual(len(ep_res["episodes"]), 2)
            self.assertEqual(ep_res["episodes"][0]["video_id"], "BV1TEST12345_p1")

    def test_batch_queue_metadata_update_and_auto_remove_on_process(self):
        import local_engine as le
        from services.batch_queue import DesktopBatchQueue

        with tempfile.TemporaryDirectory() as tmp:
            q = DesktopBatchQueue(state_path=Path(tmp) / "batch_queue.json")
            added = q.enqueue(
                [
                    {
                        "video_id": "BV1QUEUE0001",
                        "url": "https://www.bilibili.com/video/BV1QUEUE0001",
                        "title": "Video test queue",
                        "channel": "bilibili_discover",
                        "cover_url": "https://i0.hdslb.com/test.jpg",
                        "duration": 185,
                        "play_count": 12000,
                        "platform": "bilibili",
                        "mode": "voiceover",
                        "boost_level": 60,
                        "config": {"voice": "Trúc Ly", "subtitle_style": "minimal"},
                    }
                ]
            )
            self.assertEqual(len(added), 1)
            item_id = added[0]["id"]

            # Re-enqueuing same video_id deduplicates & updates metadata/config
            q.enqueue(
                [
                    {
                        "video_id": "BV1QUEUE0001",
                        "title": "Video test queue updated",
                        "mode": "subtitle",
                        "boost_level": 80,
                        "config": {"voice": "Nam Minh"},
                    }
                ]
            )
            snap = q.snapshot()
            self.assertEqual(len(snap["items"]), 1)
            self.assertEqual(snap["items"][0]["title"], "Video test queue updated")
            self.assertEqual(snap["items"][0]["cover_url"], "https://i0.hdslb.com/test.jpg")
            self.assertEqual(snap["items"][0]["config"]["subtitle_style"], "minimal")
            self.assertEqual(snap["items"][0]["config"]["voice"], "Nam Minh")

            # update_item updates config cleanly
            snap2 = q.update_item(item_id, mode="voiceover", boost_level=75, config={"anti_reuse": True})
            self.assertEqual(snap2["items"][0]["mode"], "voiceover")
            self.assertEqual(snap2["items"][0]["boost_level"], 75)
            self.assertTrue(snap2["items"][0]["config"]["anti_reuse"])

            # Processing a queued video via /api/process automatically removes it from the queue
            body = le.ProcessRequest(
                url="https://www.bilibili.com/video/BV1QUEUE0001",
                video_id="BV1QUEUE0001",
                channel="bilibili_discover",
                mode="voiceover",
            )
            with patch.object(le, "desktop_batch_queue", q), \
                 patch.object(le, "api_process", return_value={"status": "started"}), \
                 patch("services.billing.billing_enabled", return_value=False):
                out = le.process(body, True)
                self.assertEqual(out["status"], "started")
            self.assertEqual(len(q.snapshot()["items"]), 0)

            # Auto-runner removes completed item from active items & logs to recent_completed
            q.enqueue([{"video_id": "BV1AUTO00002", "title": "Auto video", "mode": "subtitle"}])
            done_evt = __import__("threading").Event()

            def fake_runner(item):
                q.update_progress(item["id"], progress=65, stage="Đang dịch")
                done_evt.set()

            with patch("services.batch_queue.get_hardware_snapshot", return_value={"should_throttle": False, "recommended_boost_level": 50}), \
                 patch("services.batch_queue.notify_desktop"):
                q.start(fake_runner)
                self.assertTrue(done_evt.wait(timeout=5.0))
                # Wait briefly for loop to finish state transition
                deadline = __import__("time").time() + 3.0
                while __import__("time").time() < deadline and q.snapshot()["items"]:
                    __import__("time").sleep(0.05)
                q.stop()

            final_snap = q.snapshot()
            self.assertEqual(len(final_snap["items"]), 0)
            self.assertEqual(len(final_snap["recent_completed"]), 1)
            self.assertEqual(final_snap["recent_completed"][0]["video_id"], "BV1AUTO00002")

    def test_manual_editor_ffmpeg_filter_graph_and_real_render(self):
        import shutil
        import subprocess
        from services.manual_editor import (
            _build_atempo_chain,
            build_manual_edit_ffmpeg_cmd,
            probe_video_info,
            write_ass_overlays,
        )

        self.assertEqual(_build_atempo_chain(1.0), "anull")
        self.assertIn("atempo=0.5,atempo=0.5", _build_atempo_chain(0.25))
        self.assertIn("atempo=2.0,atempo=2.0", _build_atempo_chain(4.0))

        with tempfile.TemporaryDirectory() as tmp:
            work = Path(tmp)
            ass_path = work / "test.ass"
            ok_ass = write_ass_overlays(
                [
                    {"text": "Xin chào Tiếng Việt!", "start": 0.1, "end": 1.2, "x": 50, "y": 82, "font_size": 36, "color": "#fde047", "outline_color": "#000000", "outline_width": 3, "bg_opacity": 0, "bold": True},
                    {"text": "Hộp chữ CapCut", "start": 0.5, "end": 1.5, "x": 50, "y": 20, "font_size": 32, "color": "#ffffff", "bg_color": "#000000", "bg_opacity": 0.75, "bold": True},
                ],
                720,
                1280,
                ass_path,
            )
            self.assertTrue(ok_ass)
            ass_text = ass_path.read_text(encoding="utf-8")
            self.assertIn("Xin chào Tiếng Việt!", ass_text)
            self.assertIn("PlayResX: 720", ass_text)

            ffmpeg = shutil.which("ffmpeg")
            if ffmpeg:
                src_mp4 = work / "src.mp4"
                out_mp4 = work / "out.mp4"
                gen = subprocess.run(
                    [
                        ffmpeg, "-y", "-hide_banner", "-loglevel", "error",
                        "-f", "lavfi", "-i", "color=c=navy:s=320x180:d=2.0",
                        "-f", "lavfi", "-i", "sine=frequency=440:duration=2.0",
                        "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac",
                        str(src_mp4),
                    ],
                    capture_output=True,
                    text=True,
                    timeout=20,
                    check=False,
                )
                self.assertEqual(gen.returncode, 0, gen.stderr)
                probe = probe_video_info(src_mp4)
                self.assertEqual(probe["width"], 320)
                self.assertTrue(probe["has_audio"])

                project = {
                    "aspect_ratio": "9:16",
                    "bg_mode": "blur_bg",
                    "resolution": "720p",
                    "fade_in": 0.2,
                    "fade_out": 0.2,
                    "segments": [
                        {"id": "s1", "start": 0.0, "end": 0.9, "speed": 1.0, "deleted": False},
                        {"id": "s2", "start": 1.1, "end": 2.0, "speed": 1.25, "deleted": False},
                    ],
                    "transform": {"zoom": 1.1, "pan_x": 0, "pan_y": 0, "rotate": 0, "flip_h": True, "flip_v": False},
                    "color": {"preset": "cinematic", "brightness": 0.02, "contrast": 1.05, "saturation": 1.1, "sharpen": 0.4, "vignette": 0.2},
                    "texts": [
                        {"id": "t1", "text": "Tiêu đề CapCut Việt", "start": 0.1, "end": 1.4, "x": 50, "y": 80, "font_size": 36, "color": "#ffffff", "outline_color": "#000000", "outline_width": 3, "bg_opacity": 0, "bold": True},
                    ],
                    "blurs": [
                        {"id": "b1", "x": 10, "y": 10, "w": 30, "h": 15, "start": 0.0, "end": 1.4, "kind": "mosaic", "strength": 12},
                    ],
                    "stickers": [],
                    "audio": {"original_volume": 0.8, "muted": False},
                    "bgm": {"enabled": False},
                }
                cmd, exp_dur = build_manual_edit_ffmpeg_cmd(src_mp4, out_mp4, project, probe, work, video_encoder="libx264")
                self.assertGreater(exp_dur, 1.3)
                run_res = subprocess.run(cmd, capture_output=True, text=True, timeout=30, check=False)
                self.assertEqual(run_res.returncode, 0, run_res.stderr)
                self.assertTrue(out_mp4.is_file() and out_mp4.stat().st_size > 2048)
                out_probe = probe_video_info(out_mp4)
                self.assertEqual(out_probe["width"], 720)
                self.assertEqual(out_probe["height"], 1280)

    def test_script_srt_export_with_speaker_subjects_and_narration(self):
        import json as _json
        from services.subtitle_export import export_subtitle_file, format_script_cue
        from web.server import ProcessRequest

        self.assertEqual(format_script_cue("Nhiều năm sau", ""), "Nhiều năm sau")
        self.assertEqual(format_script_cue("Nhiều năm sau", "Người dẫn chuyện"), "Nhiều năm sau")
        self.assertEqual(
            format_script_cue("Đi thôi, đi tảo mộ cho ông nội nào", "Tôi"),
            'Tôi: "Đi thôi, đi tảo mộ cho ông nội nào"',
        )
        self.assertEqual(format_script_cue('Tôi: "Dạ"', "Tôi"), 'Tôi: "Dạ"')

        req = ProcessRequest(url="https://www.bilibili.com/video/BV1TEST", video_id="BV1TEST", srt_language_mode="script")
        self.assertEqual(req.srt_language_mode, "script")

        with tempfile.TemporaryDirectory() as tmp:
            jdir = Path(tmp)
            vi_srt = jdir / "vietnamese.srt"
            vi_srt.write_text(
                "1\n00:00:16,800 --> 00:00:18,800\nCho đến khi người từng dẫn tôi đi tảo mộ năm xưa\n\n"
                "2\n00:00:18,800 --> 00:00:21,000\nĐi thôi, đi tảo mộ cho ông nội nào\n\n"
                "3\n00:00:21,000 --> 00:00:22,500\nDạ\n",
                encoding="utf-8",
            )
            (jdir / "speaker_names.json").write_text(
                _json.dumps({"1": "", "2": "Tôi", "3": "Con trai"}, ensure_ascii=False),
                encoding="utf-8",
            )
            out_path = export_subtitle_file(vi_srt, jdir, srt_mode="script", output_stem="final_sub_script")
            content = out_path.read_text(encoding="utf-8-sig")
            self.assertIn("Cho đến khi người từng dẫn tôi đi tảo mộ năm xưa", content)
            self.assertIn('Tôi: "Đi thôi, đi tảo mộ cho ông nội nào"', content)
            self.assertIn('Con trai: "Dạ"', content)

    def test_api_process_stop_fallback_matching_and_queue_cancel(self):
        import json as _json
        import threading as _threading
        import time as _time
        from unittest.mock import MagicMock, patch
        import web.server as srv
        from services.batch_queue import DesktopBatchQueue, QueueItemCancelled

        with tempfile.TemporaryDirectory() as tmp:
            fake_channels = Path(tmp) / "channels"
            jdir = fake_channels / "bilibili_discover" / "jobs" / "BV1STOPTEST1"
            jdir.mkdir(parents=True, exist_ok=True)
            prog_file = jdir / "progress.json"
            prog_file.write_text(
                _json.dumps({"stage": "tts", "percent": 69, "status": "running", "mode": "voiceover"}),
                encoding="utf-8",
            )
            fake_proc = MagicMock()
            fake_proc.pid = 999999
            fake_proc.poll.return_value = None

            key = srv.process_key("bilibili_discover", "BV1STOPTEST1", "voiceover")
            with patch.object(srv, "get_channels_dir", return_value=fake_channels), \
                 patch.object(srv, "terminate_process_tree") as mock_term, \
                 patch.object(srv, "update_job_progress"):
                with srv.PROCESS_LOCK:
                    srv.PROCESS_STATE[key] = {
                        "status": "processing",
                        "stage": "tts",
                        "percent": 69,
                        "message": "Đang tạo giọng nói",
                        "mode": "voiceover",
                        "channel": "bilibili_discover",
                        "video_id": "BV1STOPTEST1",
                        "db_job_id": None,
                        "process": fake_proc,
                        "pid": 999999,
                    }
                try:
                    # Call stop with DIFFERENT channel="default" & mode="auto" (mirrors stale card/queue banner)
                    res = srv.api_process_stop(video_id="BV1STOPTEST1", channel="default", mode="auto")
                    self.assertTrue(res["ok"])
                    self.assertEqual(res["status"], "stopping")
                    self.assertEqual(res["channel"], "bilibili_discover")
                    self.assertEqual(res["mode"], "voiceover")
                    mock_term.assert_called_once()
                    with srv.PROCESS_LOCK:
                        self.assertTrue(srv.PROCESS_STATE[key]["cancel_requested"])
                    disk_prog = _json.loads(prog_file.read_text(encoding="utf-8"))
                    self.assertEqual(disk_prog["status"], "cancelled")
                finally:
                    with srv.PROCESS_LOCK:
                        srv.PROCESS_STATE.pop(key, None)

                # Stale running progress.json on disk without PROCESS_STATE entry should also cancel cleanly
                prog_file.write_text(
                    _json.dumps({"stage": "tts", "percent": 40, "status": "running", "mode": "voiceover"}),
                    encoding="utf-8",
                )
                stale_res = srv.api_process_stop(video_id="BV1STOPTEST1", channel="default", mode="subtitle")
                self.assertTrue(stale_res["ok"])
                self.assertEqual(stale_res["status"], "cancelled")
                self.assertTrue(stale_res["already_finished"])
                self.assertEqual(_json.loads(prog_file.read_text(encoding="utf-8"))["status"], "cancelled")

            # Batch queue cancelling a running item invokes cancel_handler and marks status 'cancelled' (not 'failed')
            q_state = Path(tmp) / "batch_queue.json"
            q = DesktopBatchQueue(state_path=q_state)
            started_evt = _threading.Event()
            cancel_evt = _threading.Event()
            cancelled_items: list[dict] = []

            def fake_runner(item):
                started_evt.set()
                cancel_evt.wait(timeout=5.0)
                raise QueueItemCancelled("stopped by user")

            def fake_cancel(item):
                cancelled_items.append(item)
                cancel_evt.set()

            with patch("services.batch_queue.get_hardware_snapshot", return_value={"should_throttle": False, "recommended_boost_level": 50}), \
                 patch("services.batch_queue.notify_desktop"):
                added = q.enqueue([{"video_id": "BV1QSTOP001", "title": "Queue Stop Test", "mode": "voiceover"}])
                item_id = added[0]["id"]
                q.start(fake_runner, cancel_handler=fake_cancel)
                self.assertTrue(started_evt.wait(timeout=5.0))
                q.control("cancel", item_id=item_id, video_id="BV1QSTOP001")
                deadline = _time.time() + 4.0
                while _time.time() < deadline:
                    snap = q.snapshot()
                    if snap["items"] and snap["items"][0]["status"] == "cancelled":
                        break
                    _time.sleep(0.05)
                q.stop()

            self.assertEqual(len(cancelled_items), 1)
            self.assertEqual(cancelled_items[0]["video_id"], "BV1QSTOP001")
            snap = q.snapshot()
            self.assertEqual(snap["items"][0]["status"], "cancelled")
            self.assertEqual(snap["items"][0]["error"], "")


if __name__ == "__main__":
    unittest.main()
