"""Regression tests for v0.2.59/v0.2.60 audit fixes."""

from __future__ import annotations

import json
import os
import sys
import tempfile
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "app"))

from core import pipeline
from services import final_renderer as renderer
from services import translator, tts
from services.video_urls import normalize_source_url


class V060RegressionTests(unittest.TestCase):
    def test_bilibili_zh_hans_and_zh_hant_urls_are_accepted_and_stripped_for_ytdlp(self):
        url_hans = "https://www.bilibili.com/zh-Hans/video/BV1fwwJz6Ewg/?spm_id_from=333.337.search-card.all.click"
        url_hant = "https://www.bilibili.com/zh-Hant/video/BV1YM4w6fEnd/?p=2&trackid=x"
        self.assertEqual(
            normalize_source_url(url_hans),
            "https://www.bilibili.com/zh-Hans/video/BV1fwwJz6Ewg/",
        )
        self.assertEqual(
            normalize_source_url(url_hant),
            "https://www.bilibili.com/zh-Hant/video/BV1YM4w6fEnd/?p=2",
        )
        cmd_hans = pipeline.build_ytdlp_command(
            "https://www.bilibili.com/zh-Hans/video/BV1fwwJz6Ewg/",
            "out.%(ext)s",
        )
        self.assertEqual(cmd_hans[-1], "https://www.bilibili.com/video/BV1fwwJz6Ewg/")
        cmd_vi = pipeline.build_ytdlp_command(
            "https://www.bilibili.com/vi/video/BV1S7446fEFw/?p=2",
            "out.%(ext)s",
        )
        self.assertEqual(cmd_vi[-1], "https://www.bilibili.com/video/BV1S7446fEFw/?p=2")

    def test_translator_429_cooldown_is_temporary_while_404_is_permanent(self):
        temp_model = "gemini-temp-429-fixture"
        perm_model = "gemini-perm-404-fixture"
        try:
            translator._mark_model_exhausted(temp_model, ttl=45, permanent=False)
            self.assertNotIn(temp_model, translator.DISABLED_MODELS)
            self.assertTrue(translator._is_model_exhausted(temp_model))

            translator._mark_model_exhausted(perm_model, ttl=900, permanent=True)
            self.assertIn(perm_model, translator.DISABLED_MODELS)
            self.assertTrue(translator._is_model_exhausted(perm_model))
        finally:
            translator.DISABLED_MODELS.discard(temp_model)
            translator.DISABLED_MODELS.discard(perm_model)
            with translator._MODEL_COOLDOWN_LOCK:
                translator._MODEL_COOLDOWN_UNTIL.pop(temp_model, None)
                translator._MODEL_COOLDOWN_UNTIL.pop(perm_model, None)

    def test_translator_checkpoint_recovers_from_backup_when_primary_corrupt(self):
        with tempfile.TemporaryDirectory() as tmp:
            ckpt = Path(tmp) / "translation_checkpoint.json"
            bak = Path(tmp) / "translation_checkpoint.json.bak"
            ckpt.write_text("{broken-json", encoding="utf-8")
            bak.write_text(
                json.dumps(
                    {
                        "source_hash": "hash123",
                        "target_language": "vi",
                        "translations": [
                            {
                                "id": 1,
                                "start": "00:00:00,000",
                                "end": "00:00:01,000",
                                "original_text": "你好",
                                "translated_text": "Xin chào từ bản sao lưu",
                            }
                        ],
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            orig = translator.CHECKPOINT_FILE
            try:
                translator.CHECKPOINT_FILE = str(ckpt)
                recovered = translator.load_checkpoint("hash123", target_language="vi")
                self.assertEqual(len(recovered), 1)
                self.assertEqual(recovered[0]["translated_text"], "Xin chào từ bản sao lưu")
            finally:
                translator.CHECKPOINT_FILE = orig

    def test_renderer_filter_order_delogo_before_hflip_and_outro_cta_after_9_16_crop(self):
        with tempfile.TemporaryDirectory() as tmp:
            ass = Path(tmp) / "sub.ass"
            ass.write_text("[Events]\n", encoding="utf-8")
            region = {
                "video": {"width": 1920, "height": 1080},
                "blur": {"x": 100, "y": 900, "width": 1720, "height": 120},
                "blur_enabled": True,
                "subtitle": {"x": 960, "y": 950, "max_width": 1600},
            }
            saved = {
                "ASS_PATH": renderer.ASS_PATH,
                "BLUR_MODE": renderer.BLUR_MODE,
                "ANTI_REUSE_ENABLED": renderer.ANTI_REUSE_ENABLED,
                "ANTI_REUSE_SPEED": renderer.ANTI_REUSE_SPEED,
                "ANTI_REUSE_MIRROR": renderer.ANTI_REUSE_MIRROR,
                "ANTI_REUSE_COLOR": renderer.ANTI_REUSE_COLOR,
                "OUTPUT_ASPECT_RATIO": renderer.OUTPUT_ASPECT_RATIO,
                "OUTRO_CTA_ENABLED": renderer.OUTRO_CTA_ENABLED,
                "OUTRO_CTA_TEXT": renderer.OUTRO_CTA_TEXT,
                "OUTRO_CTA_START": renderer.OUTRO_CTA_START,
                "SECONDARY_SUB_REGION": renderer.SECONDARY_SUB_REGION,
                "SECONDARY_SUB_BLUR": renderer.SECONDARY_SUB_BLUR,
                "BLUR_INTERVALS": renderer.BLUR_INTERVALS,
            }
            try:
                renderer.ASS_PATH = str(ass)
                renderer.BLUR_MODE = "delogo"
                renderer.ANTI_REUSE_ENABLED = True
                renderer.ANTI_REUSE_SPEED = 1.03
                renderer.ANTI_REUSE_MIRROR = True
                renderer.ANTI_REUSE_COLOR = True
                renderer.OUTPUT_ASPECT_RATIO = "shorts"
                renderer.OUTRO_CTA_ENABLED = True
                renderer.OUTRO_CTA_TEXT = "Đăng ký kênh!"
                renderer.OUTRO_CTA_START = 120.0
                renderer.SECONDARY_SUB_REGION = {"x": 0.1, "y": 0.05, "width": 0.8, "height": 0.08}
                renderer.SECONDARY_SUB_BLUR = True
                renderer.BLUR_INTERVALS = []

                vf = renderer.build_video_filter(region)
                delogo_pos = vf.find("delogo=")
                sec_pos = vf.find("[sec_sub_out]")
                hflip_pos = vf.find("hflip")
                resize_pos = vf.find("[resized]")
                cta_pos = vf.find("drawbox=")
                setpts_pos = vf.find("setpts=PTS/")

                self.assertGreater(delogo_pos, -1)
                self.assertGreater(sec_pos, delogo_pos)
                self.assertGreater(hflip_pos, sec_pos)
                self.assertGreater(resize_pos, hflip_pos)
                self.assertGreater(cta_pos, resize_pos)
                self.assertGreater(setpts_pos, cta_pos)
            finally:
                for key, value in saved.items():
                    setattr(renderer, key, value)

    def test_checkpoint_signature_changes_when_blur_mode_or_anti_reuse_changes(self):
        with tempfile.TemporaryDirectory() as tmp:
            vid = Path(tmp) / "source.mp4"
            ass = Path(tmp) / "sub.ass"
            vid.write_bytes(b"0" * 2048)
            ass.write_text("[Events]\n", encoding="utf-8")
            region = {"video": {"width": 1280, "height": 720}, "blur": {"x": 0, "y": 600, "width": 1280, "height": 100}}
            saved = {
                "VIDEO_PATH": renderer.VIDEO_PATH,
                "ASS_PATH": renderer.ASS_PATH,
                "BLUR_MODE": renderer.BLUR_MODE,
                "ANTI_REUSE_ENABLED": renderer.ANTI_REUSE_ENABLED,
                "OUTRO_CTA_ENABLED": renderer.OUTRO_CTA_ENABLED,
            }
            try:
                renderer.VIDEO_PATH = str(vid)
                renderer.ASS_PATH = str(ass)
                renderer.BLUR_MODE = "blur"
                renderer.ANTI_REUSE_ENABLED = False
                renderer.OUTRO_CTA_ENABLED = False
                sig_base = renderer._render_checkpoint_signature(region, "subtitle", False, False, False)

                renderer.BLUR_MODE = "delogo"
                sig_delogo = renderer._render_checkpoint_signature(region, "subtitle", False, False, False)
                self.assertNotEqual(sig_base, sig_delogo)

                renderer.ANTI_REUSE_ENABLED = True
                sig_ar = renderer._render_checkpoint_signature(region, "subtitle", False, False, False)
                self.assertNotEqual(sig_delogo, sig_ar)
            finally:
                for key, value in saved.items():
                    setattr(renderer, key, value)

    def test_storage_check_reclaims_stale_preview_wavs_and_supports_long_flac_videos(self):
        with tempfile.TemporaryDirectory() as tmp:
            job_dir = Path(tmp) / "job"
            job_dir.mkdir()
            source = job_dir / "source.mp4"
            source.write_bytes(b"x" * (280 * 1024))
            audio = job_dir / "source_16k.wav"
            audio.write_bytes(b"a" * 2048)
            stale_preview = job_dir / ".transcript-preview-deadbeef.wav"
            stale_preview.write_bytes(b"p" * 4096)
            old_ts = time.time() - 600
            os.utime(stale_preview, (old_ts, old_ts))

            # 8-hour video (28800s) must NOT raise the old 6-hour WAV limit when
            # disk space is sufficient for FLAC voice timeline + render.
            probe = SimpleNamespace(stdout="28800.0\n", returncode=0)
            fake_usage = SimpleNamespace(total=100 * 1024**3, used=50 * 1024**3, free=50 * 1024**3)
            with patch.object(pipeline.subprocess, "run", return_value=probe), \
                 patch.object(pipeline.shutil, "disk_usage", return_value=fake_usage):
                pipeline.check_processing_storage(
                    source,
                    job_dir,
                    audio,
                    "voiceover",
                    voice_path=job_dir / "voice.flac",
                )
            self.assertFalse(stale_preview.exists())

    def test_pipeline_resets_global_translator_and_tts_state_on_error(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            src_srt = root / "chinese.srt"
            src_srt.write_text("1\n00:00:00,000 --> 00:00:01,000\n你好\n", encoding="utf-8")
            out_srt = root / "vietnamese.srt"
            with patch.object(translator, "translate_all", side_effect=RuntimeError("boom")):
                with self.assertRaisesRegex(RuntimeError, "boom"):
                    pipeline.translate_srt(
                        "job1",
                        src_srt,
                        out_srt,
                        root / "ckpt.json",
                        root / "debug.json",
                        glossary="林凡 => Lâm Phàm",
                        on_progress=lambda d, t: None,
                    )
            self.assertIsNone(translator.PROGRESS_CALLBACK)
            self.assertEqual(translator.GLOSSARY_TEXT, "")

            vi_srt = root / "vi.srt"
            vi_srt.write_text("1\n00:00:00,000 --> 00:00:01,000\nXin chào\n", encoding="utf-8")
            src_vid = root / "source.mp4"
            src_vid.write_bytes(b"v" * 2048)
            with patch.object(tts, "create_tts_clips", side_effect=RuntimeError("tts-boom")):
                with self.assertRaisesRegex(RuntimeError, "tts-boom"):
                    pipeline.create_voice(
                        src_vid,
                        vi_srt,
                        root / "voice.wav",
                        root / "tts",
                        root / "manifest.json",
                        speed=1.35,
                        secondary_voice="Nam Minh",
                    )
            self.assertIsNone(tts.SECONDARY_VOICE)
            self.assertEqual(tts.BASE_TTS_SPEED, 1.0)

    def test_local_engine_media_ticket_prefixes_and_seo_trends_without_account(self):
        import local_engine
        from fastapi.testclient import TestClient

        with tempfile.TemporaryDirectory() as tmp:
            grants_path = Path(tmp) / "grants.json"
            sessions_before = dict(local_engine._browser_sessions)
            try:
                with patch.object(local_engine, "AUTH_GRANTS_PATH", grants_path):
                    origin = "https://www.reupai.cloud"
                    auth = local_engine.connect_authorization({"client_origin": origin}, origin=origin)
                    headers = {
                        "Authorization": f"Bearer {auth['session_token']}",
                        "Origin": origin,
                    }
                    client = TestClient(local_engine.app)
                    for path in (
                        "/api/shorts/file/default/BV123/short_1.mp4",
                        "/api/series/file/default/ep1.mp4",
                        "/api/music/preset/chill",
                    ):
                        resp = client.post("/api/media/tickets", json={"path": path}, headers=headers)
                        self.assertEqual(resp.status_code, 200, f"Rejected valid media path {path}: {resp.text}")
                        self.assertTrue(str(resp.json().get("url", "")).startswith("/api/media/"))

                    with patch("services.youtube_seo.analyze_youtube_seo_trends", return_value={"ok": True, "keywords": ["câu cá"]}):
                        resp = client.post("/api/youtube/seo-trends", json={"query": "câu cá"}, headers=headers)
                        self.assertEqual(resp.status_code, 200, resp.text)
                        self.assertEqual(resp.json().get("keywords"), ["câu cá"])
            finally:
                local_engine._browser_sessions.clear()
                local_engine._browser_sessions.update(sessions_before)

    def test_edge_tts_uses_v2_sec_ms_gec_drm_and_falls_back_to_local_vieneu_on_403(self):
        import edge_tts.constants as edge_constants

        self.assertTrue(
            str(edge_constants.SEC_MS_GEC_VERSION).startswith("2-"),
            f"Expected edge-tts >= 7.3.1 with v2 DRM, got {edge_constants.SEC_MS_GEC_VERSION}",
        )

        with tempfile.TemporaryDirectory() as tmp:
            out_wav = Path(tmp) / "clip.wav"
            used_voices = []

            def fake_vieneu(text, output_path, engine=None, voice_override=None):
                used_voices.append(voice_override)
                Path(output_path).write_bytes(b"RIFF" + b"\x00" * 100)

            orig_voice = tts.VOICE
            try:
                tts._DEAD_EDGE_VOICES.clear()
                tts.set_voice("vi-VN-NamMinhNeural")
                with patch.object(tts, "generate_edge_fallback", side_effect=RuntimeError("WSServerHandshakeError: 403")), \
                     patch.object(tts, "generate_vieneu_tts", side_effect=fake_vieneu), \
                     patch.object(tts, "_get_parallel_vieneu_engine", return_value="dummy-engine"):
                    tts.generate_tts("Xin chào các bạn", str(out_wav))
                self.assertTrue(out_wav.is_file())
                self.assertEqual(used_voices, ["Hải Đăng"])
                self.assertIn("vi-VN-NamMinhNeural", tts._DEAD_EDGE_VOICES)
            finally:
                tts._DEAD_EDGE_VOICES.clear()
                tts.VOICE = orig_voice

    def test_nam_minh_alias_routes_to_local_hai_dang_without_edge_retry_loop(self):
        self.assertEqual(tts.normalize_voice_name("Nam Minh"), "Hải Đăng")
        self.assertEqual(tts.normalize_voice_name("nam_minh"), "Hải Đăng")
        with tempfile.TemporaryDirectory() as tmp:
            out_wav = Path(tmp) / "sec.wav"
            called = []

            def fake_vieneu(text, output_path, engine=None, voice_override=None):
                called.append(voice_override)
                Path(output_path).write_bytes(b"RIFF" + b"\x00" * 100)

            with patch.object(tts, "generate_vieneu_tts", side_effect=fake_vieneu), \
                 patch.object(tts, "generate_edge_fallback") as edge_mock:
                tts.generate_tts("Chào bạn", str(out_wav), voice_override="Nam Minh")
            self.assertEqual(called, ["Hải Đăng"])
            edge_mock.assert_not_called()

    def test_auto_voice_uses_online_edge_when_online_and_local_vieneu_when_offline(self):
        with patch.object(tts, "_edge_tts_online_available", return_value=True):
            self.assertEqual(tts.resolve_auto_voice("auto"), "vi-VN-HoaiMyNeural")
        with patch.object(tts, "_edge_tts_online_available", return_value=False):
            self.assertEqual(tts.resolve_auto_voice("auto"), "Trúc Ly")

    def test_fit_audio_fast_pcm_bypass_skips_ffmpeg_for_1x_mono_and_stereo_wavs(self):
        import wave
        import numpy as np

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            mono_24k = root / "vieneu_raw.wav"
            out_from_mono = root / "0001.wav"
            tone_24k = (np.sin(np.linspace(0, 50, 24000)) * 12000).astype("<i2")
            with wave.open(str(mono_24k), "wb") as w:
                w.setnchannels(1)
                w.setsampwidth(2)
                w.setframerate(24000)
                w.writeframes(tone_24k.tobytes())

            stereo_44k = root / "edge_raw.wav"
            out_from_stereo = root / "0002.wav"
            tone_44k = np.column_stack((tone_24k[:22050], tone_24k[:22050])).astype("<i2")
            with wave.open(str(stereo_44k), "wb") as w:
                w.setnchannels(2)
                w.setsampwidth(2)
                w.setframerate(44100)
                w.writeframes(tone_44k.tobytes())

            prev_speed = tts.BASE_TTS_SPEED
            try:
                tts.BASE_TTS_SPEED = 1.0
                with patch.object(tts.subprocess, "run", side_effect=AssertionError("ffmpeg should not spawn at 1.0x")):
                    info_mono = tts.fit_audio(str(mono_24k), str(out_from_mono), 1.5)
                    info_stereo = tts.fit_audio(str(stereo_44k), str(out_from_stereo), 1.0)
                self.assertAlmostEqual(info_mono["final_duration"], 1.0, delta=0.02)
                self.assertAlmostEqual(info_stereo["final_duration"], 0.5, delta=0.01)
                with wave.open(str(out_from_mono), "rb") as chk:
                    self.assertEqual((chk.getnchannels(), chk.getsampwidth(), chk.getframerate()), (2, 2, 44100))
            finally:
                tts.BASE_TTS_SPEED = prev_speed

    def test_vectorized_voice_timeline_mixes_pcm_clips_accurately(self):
        import wave
        import numpy as np

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            clip1 = root / "c1.wav"
            clip2 = root / "c2.wav"
            samples = np.full((22050, 2), 4000, dtype="<i2")  # 0.5s constant amplitude
            for p in (clip1, clip2):
                with wave.open(str(p), "wb") as w:
                    w.setnchannels(2)
                    w.setsampwidth(2)
                    w.setframerate(44100)
                    w.writeframes(samples.tobytes())

            out_wav = root / "timeline.wav"
            prev_out = tts.OUTPUT_AUDIO
            try:
                tts.OUTPUT_AUDIO = str(out_wav)
                manifest = [
                    {"audio_file": str(clip1), "start_ms": 200, "final_audio_duration": 0.5},
                    {"audio_file": str(clip2), "start_ms": 400, "final_audio_duration": 0.5},
                ]
                built = Path(tts.build_voice_timeline(manifest, 2000))
                self.assertTrue(built.is_file())
                with wave.open(str(built), "rb") as w:
                    self.assertEqual((w.getnchannels(), w.getsampwidth(), w.getframerate()), (2, 2, 44100))
                    pcm = np.frombuffer(w.readframes(w.getnframes()), dtype="<i2").reshape(-1, 2)
                # Overlap region around 0.5s (frame ~22050) should sum clip1 + clip2 = 8000
                mid_frame = int(0.5 * 44100)
                self.assertEqual(int(pcm[mid_frame, 0]), 8000)
            finally:
                tts.OUTPUT_AUDIO = prev_out

    def test_single_pass_inpaint_filter_and_non_bilibili_parallel_fragments(self):
        with tempfile.TemporaryDirectory() as tmp:
            ass = Path(tmp) / "sub.ass"
            ass.write_text("[Events]\n", encoding="utf-8")
            region = {
                "video": {"width": 1280, "height": 720},
                "blur": {"x": 80, "y": 600, "width": 1120, "height": 90},
                "blur_enabled": True,
                "subtitle": {"x": 640, "y": 645, "max_width": 1000},
            }
            saved_ass = renderer.ASS_PATH
            saved_mode = renderer.BLUR_MODE
            try:
                renderer.ASS_PATH = str(ass)
                renderer.BLUR_MODE = "inpaint"
                vf = renderer.build_video_filter(region)
                self.assertIn("delogo=", vf)
                self.assertNotIn("unsharp=", vf)
            finally:
                renderer.ASS_PATH = saved_ass
                renderer.BLUR_MODE = saved_mode

        yt_cmd = pipeline.build_ytdlp_command("https://www.youtube.com/watch?v=dQw4w9WgXcQ", "out.%(ext)s")
        bili_cmd = pipeline.build_ytdlp_command("https://www.bilibili.com/video/BV1fwwJz6Ewg/", "out.%(ext)s")
        yt_idx = yt_cmd.index("--concurrent-fragments")
        bili_idx = bili_cmd.index("--concurrent-fragments")
        self.assertEqual(bili_cmd[bili_idx + 1], "1")
        self.assertGreaterEqual(int(yt_cmd[yt_idx + 1]), 2)

    def test_parallel_nvenc_segmented_render_seeks_vocal_stem_and_skips_muted_source_audio(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            video = root / "source.mp4"
            voice = root / "voice.wav"
            stem = root / "source_no_vocals.wav"
            ass = root / "final.ass"
            output = root / "final_voice.mp4"
            for f in (video, voice, stem):
                f.write_bytes(b"m" * 4096)
            ass.write_text("[Script Info]\nTitle: T\n\n[Events]\n", encoding="utf-8-sig")
            region = {"video": {"width": 1280, "height": 720}, "blur": {"x": 0, "y": 580, "width": 1280, "height": 80}}

            saved = {
                "VIDEO_PATH": renderer.VIDEO_PATH,
                "VOICE_PATH": renderer.VOICE_PATH,
                "MUSIC_PATH": renderer.MUSIC_PATH,
                "ORIGINAL_VOLUME": renderer.ORIGINAL_VOLUME,
                "ASS_PATH": renderer.ASS_PATH,
                "OUTPUT_PATH": renderer.OUTPUT_PATH,
            }
            try:
                renderer.VIDEO_PATH = str(video)
                renderer.VOICE_PATH = str(voice)
                renderer.MUSIC_PATH = str(stem)
                renderer.ORIGINAL_VOLUME = 0.0
                renderer.ASS_PATH = str(ass)
                renderer.OUTPUT_PATH = str(output)

                rendered_cmds = []

                def fake_ffmpeg(cmd, use_voice=False):
                    rendered_cmds.append(list(cmd))
                    Path(cmd[-1]).write_bytes(b"seg-data" * 300)

                def fake_concat(cmd, **kwargs):
                    Path(cmd[-1]).write_bytes(b"merged-data" * 300)
                    return SimpleNamespace(returncode=0, stderr="")

                with patch.object(renderer, "_probe_has_audio", return_value=True), \
                     patch.object(renderer, "_segment_video_ok", side_effect=lambda p: Path(p).is_file()), \
                     patch.object(renderer, "ffmpeg_has_nvenc", return_value=True), \
                     patch.object(renderer, "run_ffmpeg_with_fallback", side_effect=fake_ffmpeg), \
                     patch.object(renderer.subprocess, "run", side_effect=fake_concat):
                    renderer._render_segmented_long_video(
                        region,
                        mode="voiceover",
                        duration_sec=1200.0,
                        chunk_seconds=600,
                        use_voice=True,
                        use_music=True,
                        use_logo=False,
                        logo_path=None,
                        logo_is_prepared=False,
                        output_path=output,
                    )

                self.assertEqual(len(rendered_cmds), 2)
                seg1_cmd = next(c for c in rendered_cmds if "600.000" in c)
                # Vocal stem must seek to 600s rather than looping from 0s, and muted [0:a] must be skipped
                self.assertNotIn("-stream_loop", seg1_cmd)
                fc = seg1_cmd[seg1_cmd.index("-filter_complex") + 1]
                self.assertNotIn("[0:a]", fc)
                self.assertIn("amix=inputs=2", fc)
            finally:
                for k, v in saved.items():
                    setattr(renderer, k, v)

    def test_transcript_preview_reuses_existing_chinese_srt_instantly(self):
        import local_engine

        with tempfile.TemporaryDirectory() as tmp:
            job_dir = Path(tmp)
            src = job_dir / "source.mp4"
            src.write_bytes(b"v" * 2048)
            srt = job_dir / "chinese.srt"
            srt.write_text("1\n00:00:01,000 --> 00:00:03,500\n林凡穿越海洋求生\n", encoding="utf-8")
            task_id = "preview-fast-reuse"
            now = time.time()
            with local_engine._transcript_preview_jobs_lock:
                local_engine._transcript_preview_jobs[task_id] = {
                    "task_id": task_id,
                    "video_id": "BV1test",
                    "status": "processing",
                    "phase": "queued",
                    "progress": 0,
                    "lines": [],
                    "line_count": 0,
                    "updated_at": now,
                    "last_polled_at": now,
                }
            try:
                with patch("services.transcriber.transcribe", side_effect=AssertionError("Should reuse chinese.srt")):
                    local_engine._transcribe_audio_preview(src, job_dir / ".transcript-preview-1.wav", "auto", task_id)
                task = local_engine._transcript_preview_jobs[task_id]
                self.assertEqual(task["status"], "complete")
                self.assertEqual(task["line_count"], 1)
                self.assertEqual(task["lines"][0]["text"], "林凡穿越海洋求生")
            finally:
                with local_engine._transcript_preview_jobs_lock:
                    local_engine._transcript_preview_jobs.pop(task_id, None)

    def test_online_edge_fallback_switches_to_google_online_tts_when_bing_returns_no_audio(self):
        with tempfile.TemporaryDirectory() as tmp:
            out_wav = Path(tmp) / "online_preview.wav"

            def fake_google_mp3(text, out_mp3, lang="vi"):
                # Generate a tiny valid silent WAV/MP3 via ffmpeg or copy fixture
                tts.subprocess.run(
                    ["ffmpeg", "-nostdin", "-y", "-f", "lavfi", "-i", "anullsrc=r=24000:cl=mono", "-t", "0.2", str(out_mp3)],
                    check=True,
                    stdout=tts.subprocess.DEVNULL,
                    stderr=tts.subprocess.DEVNULL,
                )

            tts._DEAD_BING_VOICES.clear()
            try:
                with patch.object(tts, "_run_edge_coro", side_effect=RuntimeError("NoAudioReceived")), \
                     patch.object(tts, "_generate_google_online_mp3", side_effect=fake_google_mp3) as g_mock:
                    tts.generate_edge_fallback("1 2 3, xin chào!", str(out_wav), voice_override="vi-VN-HoaiMyNeural")
                g_mock.assert_called_once()
                self.assertTrue(out_wav.is_file())
                self.assertGreater(out_wav.stat().st_size, 100)
                self.assertIn("vi-VN-HoaiMyNeural", tts._DEAD_BING_VOICES)
            finally:
                tts._DEAD_BING_VOICES.clear()

    def test_original_volume_gain_curve_and_mute(self):
        self.assertEqual(renderer._original_volume_gain(0), 0.0)
        self.assertEqual(renderer._original_volume_gain(0.0005), 0.0)
        self.assertAlmostEqual(renderer._original_volume_gain(0.15), 0.0799, places=4)
        self.assertAlmostEqual(renderer._original_volume_gain(0.5), 0.3625, places=4)
        self.assertAlmostEqual(renderer._original_volume_gain(0.8), 0.712, places=4)
        self.assertEqual(renderer._original_volume_gain(1.0), 1.0)
        self.assertEqual(renderer._original_volume_gain(1.2), 1.2)

    def test_vocal_separation_skips_at_zero_and_scales_without_35_clamp(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            src = root / "source.mp4"
            src.write_bytes(b"v" * 1024)
            accomp = root / "source_no_vocals.wav"
            accomp.write_bytes(b"w" * 1024)
            bgm = root / "bgm.mp3"
            bgm.write_bytes(b"m" * 1024)

            with patch("services.vocal_separator.separate_vocals_preserve_sfx", return_value=accomp) as sep_mock:
                vol0, orig0, mus0, mvol0 = pipeline._resolve_render_audio_sources(
                    src, root, "voiceover", False, {"vocal_separation": True}, 0.0,
                )
                sep_mock.assert_not_called()
                self.assertEqual((vol0, orig0, mus0, mvol0), (0.0, None, None, 0.25))

                vol50, orig50, mus50, mvol50 = pipeline._resolve_render_audio_sources(
                    src, root, "voiceover", False,
                    {"vocal_separation": True, "music_path": str(bgm), "music_volume": 0.2},
                    0.5,
                )
                sep_mock.assert_called_once()
                self.assertEqual(vol50, 0.5)
                self.assertEqual(orig50, str(accomp))
                self.assertEqual(mus50, str(bgm))
                self.assertEqual(mvol50, 0.2)

    def test_render_subtitle_only_honors_0_50_80_100_percent_volume(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            video = root / "source.mp4"
            video.write_bytes(b"v" * 4096)
            ass = root / "sub.ass"
            ass.write_text("[Script Info]\nTitle: T\n\n[Events]\n", encoding="utf-8-sig")
            out = root / "out.mp4"
            region = {"video": {"width": 1280, "height": 720}, "blur": {"x": 0, "y": 580, "width": 1280, "height": 80}}

            saved = {
                "VIDEO_PATH": renderer.VIDEO_PATH,
                "VOICE_PATH": renderer.VOICE_PATH,
                "MUSIC_PATH": renderer.MUSIC_PATH,
                "ORIGINAL_AUDIO_PATH": renderer.ORIGINAL_AUDIO_PATH,
                "ORIGINAL_VOLUME": renderer.ORIGINAL_VOLUME,
                "ASS_PATH": renderer.ASS_PATH,
                "OUTPUT_PATH": renderer.OUTPUT_PATH,
                "RENDER_MODE": renderer.RENDER_MODE,
                "PREVIEW_SECONDS": renderer.PREVIEW_SECONDS,
            }
            captured_cmds = []

            def fake_run(cmd, use_voice=False):
                captured_cmds.append(list(cmd))
                Path(cmd[-1]).write_bytes(b"out" * 1024)

            try:
                renderer.VIDEO_PATH = str(video)
                renderer.VOICE_PATH = str(root / "missing_voice.wav")
                renderer.MUSIC_PATH = None
                renderer.ORIGINAL_AUDIO_PATH = None
                renderer.ASS_PATH = str(ass)
                renderer.OUTPUT_PATH = str(out)
                renderer.RENDER_MODE = "subtitle"
                renderer.PREVIEW_SECONDS = None

                with patch.object(renderer, "_probe_has_audio", return_value=True), \
                     patch.object(renderer, "_probe_media_duration", return_value=60.0), \
                     patch.object(renderer, "create_ass", return_value=None), \
                     patch.object(renderer, "ffmpeg_has_nvenc", return_value=False), \
                     patch.object(renderer, "get_bilibili_logo_path", return_value=None), \
                     patch.object(renderer, "run_ffmpeg_with_fallback", side_effect=fake_run):
                    for vol in (0.0, 0.5, 0.8, 1.0):
                        renderer.ORIGINAL_VOLUME = vol
                        out.unlink(missing_ok=True)
                        renderer.render_final(region)

                cmd0, cmd50, cmd80, cmd100 = captured_cmds
                self.assertIn("-an", cmd0)
                self.assertNotIn("0:a?", cmd0)
                self.assertIn("-af", cmd50)
                self.assertEqual(cmd50[cmd50.index("-af") + 1], "volume=0.3625")
                self.assertIn("aac", cmd50)
                self.assertEqual(cmd80[cmd80.index("-af") + 1], "volume=0.7120")
                self.assertNotIn("-af", cmd100)
                self.assertEqual(cmd100[cmd100.index("-c:a") + 1], "copy")
            finally:
                for k, v in saved.items():
                    setattr(renderer, k, v)

    def test_render_voiceover_with_separated_stem_bgm_and_logo_slots(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            video = root / "source.mp4"
            voice = root / "voice.wav"
            stem = root / "source_no_vocals.wav"
            bgm = root / "bgm.mp3"
            logo = root / "logo.png"
            for p in (video, voice, stem, bgm, logo):
                p.write_bytes(b"x" * 2048)
            ass = root / "sub.ass"
            ass.write_text("[Script Info]\nTitle: T\n\n[Events]\n", encoding="utf-8-sig")
            out = root / "out.mp4"
            region = {"video": {"width": 1280, "height": 720}, "blur": {"x": 0, "y": 580, "width": 1280, "height": 80}}

            saved = {
                "VIDEO_PATH": renderer.VIDEO_PATH,
                "VOICE_PATH": renderer.VOICE_PATH,
                "MUSIC_PATH": renderer.MUSIC_PATH,
                "ORIGINAL_AUDIO_PATH": renderer.ORIGINAL_AUDIO_PATH,
                "ORIGINAL_VOLUME": renderer.ORIGINAL_VOLUME,
                "VOICE_VOLUME": renderer.VOICE_VOLUME,
                "MUSIC_VOLUME": renderer.MUSIC_VOLUME,
                "ASS_PATH": renderer.ASS_PATH,
                "OUTPUT_PATH": renderer.OUTPUT_PATH,
                "RENDER_MODE": renderer.RENDER_MODE,
                "PREVIEW_SECONDS": renderer.PREVIEW_SECONDS,
            }
            seen_logo_slots = []
            captured = []

            def spy_video_filter(*args, logo_input_index=None, **kwargs):
                seen_logo_slots.append(logo_input_index)
                return "[0:v]null[vout]"

            def fake_run(cmd, use_voice=False):
                captured.append(list(cmd))
                Path(cmd[-1]).write_bytes(b"out" * 1024)

            try:
                renderer.VIDEO_PATH = str(video)
                renderer.VOICE_PATH = str(voice)
                renderer.ORIGINAL_AUDIO_PATH = str(stem)
                renderer.MUSIC_PATH = str(bgm)
                renderer.ORIGINAL_VOLUME = 0.5
                renderer.VOICE_VOLUME = 1.0
                renderer.MUSIC_VOLUME = 0.25
                renderer.ASS_PATH = str(ass)
                renderer.OUTPUT_PATH = str(out)
                renderer.RENDER_MODE = "voiceover"
                renderer.PREVIEW_SECONDS = None

                with patch.object(renderer, "_probe_has_audio", return_value=True), \
                     patch.object(renderer, "_probe_media_duration", return_value=60.0), \
                     patch.object(renderer, "create_ass", return_value=None), \
                     patch.object(renderer, "ffmpeg_has_nvenc", return_value=False), \
                     patch.object(renderer, "get_bilibili_logo_path", return_value=logo), \
                     patch.object(renderer, "prepare_round_logo", return_value=logo), \
                     patch.object(renderer, "build_video_filter", side_effect=spy_video_filter), \
                     patch.object(renderer, "run_ffmpeg_with_fallback", side_effect=fake_run):
                    renderer.render_final(region)

                self.assertEqual(seen_logo_slots, [4])
                fc = captured[0][captured[0].index("-filter_complex") + 1]
                self.assertIn("[2:a]volume=0.3625[original]", fc)
                self.assertIn("[1:a]volume=1.0000[voice]", fc)
                self.assertIn("[3:a]volume=0.2500[music]", fc)
                self.assertIn("amix=inputs=3", fc)
            finally:
                for k, v in saved.items():
                    setattr(renderer, k, v)

    def test_rerender_api_preserves_zero_original_volume(self):
        import web.server as server

        req = server.ProcessRequest(url="https://www.bilibili.com/video/BV1test", video_id="BV1test", mode="voiceover", original_volume=0.0)
        self.assertEqual(req.original_volume, 0.0)

        with tempfile.TemporaryDirectory() as tmp:
            job_dir = Path(tmp)
            captured_reqs = []

            def fake_api_process(proc_req, request):
                captured_reqs.append(proc_req)
                return {"ok": True}

            body = server.RenderEditRequest(channel="default", mode="subtitle", voice="Hoài My")
            snapshot = {
                "video_id": "BV1test",
                "channel": "default",
                "mode": "subtitle",
                "source_ready": True,
                "can_rerender": True,
                "subtitles": [],
            }
            previous = {
                "request_url": "https://www.bilibili.com/video/BV1test/",
                "config": {
                    "original_volume": 0.0,
                    "voice_volume": 1.0,
                },
            }
            with patch.object(server, "_output_edit_snapshot", return_value=snapshot), \
                 patch.object(server, "latest_completed_job", return_value=previous), \
                 patch.object(server, "job_dir_for", return_value=job_dir), \
                 patch.object(server, "api_process", side_effect=fake_api_process):
                server.api_output_rerender("BV1test", body, None)

            self.assertEqual(len(captured_reqs), 1)
            self.assertEqual(captured_reqs[0].original_volume, 0.0)
            self.assertEqual(captured_reqs[0].mode, "voiceover")

    def test_corner_watermark_does_not_outrank_centered_subtitle(self):
        import services.subtitle_detector as sd

        corner_cluster = [
            {"sample_type": "positive", "sample_index": i, "time": float(i * 10), "x1": 36.0, "x2": 105.0, "width": 69.0, "height": 26.0, "center_x": 70.5, "center_y": 704.0, "score": 0.94}
            for i in range(10)
        ] + [
            {"sample_type": "negative", "sample_index": 10 + i, "time": float(100 + i), "x1": 36.0, "x2": 105.0, "width": 69.0, "height": 26.0, "center_x": 70.5, "center_y": 704.0, "score": 0.94}
            for i in range(2)
        ]
        sub_cluster = [
            {"sample_type": "positive", "sample_index": i, "time": float(i * 10), "x1": 340.0, "x2": 620.0, "width": 280.0, "height": 42.0, "center_x": 480.0, "center_y": 662.0, "score": 0.91}
            for i in range(7)
        ]
        m_corner = sd.score_cluster(corner_cluster, 10, 3, 960, 720, 120.0)
        m_sub = sd.score_cluster(sub_cluster, 10, 3, 960, 720, 120.0)
        self.assertGreater(m_sub["score"], m_corner["score"])

    def test_erase_modes_and_timed_intervals_build_expected_filters(self):
        with tempfile.TemporaryDirectory() as tmp:
            ass = Path(tmp) / "sub.ass"
            ass.write_text("[Events]\n", encoding="utf-8")
            region = {
                "video": {"width": 960, "height": 720},
                "blur": {"x": 0, "y": 650, "width": 960, "height": 70},
                "blur_enabled": True,
                "subtitle": {"x": 480, "y": 685, "max_width": 880},
            }
            saved = {
                "ASS_PATH": renderer.ASS_PATH,
                "BLUR_MODE": renderer.BLUR_MODE,
                "BLUR_INTERVALS": renderer.BLUR_INTERVALS,
                "AUTO_BRAND_BLUR_ENABLED": renderer.AUTO_BRAND_BLUR_ENABLED,
            }
            try:
                renderer.ASS_PATH = str(ass)
                renderer.AUTO_BRAND_BLUR_ENABLED = False
                renderer.BLUR_INTERVALS = [{"x": 100, "y": 100, "width": 200, "height": 80, "start": 2.0, "end": 8.0}]

                renderer.BLUR_MODE = "blur"
                vf_blur = renderer.build_video_filter(region)
                self.assertIn("boxblur=", vf_blur)
                self.assertIn("enable='between(t,2.0,8.0)'", vf_blur)

                renderer.BLUR_MODE = "delogo"
                vf_delogo = renderer.build_video_filter(region)
                self.assertIn("delogo=", vf_delogo)
                self.assertIn("enable='between(t,2.0,8.0)'", vf_delogo)

                renderer.BLUR_MODE = "inpaint"
                vf_inpaint = renderer.build_video_filter(region)
                self.assertIn("delogo=", vf_inpaint)
                self.assertIn("gblur=sigma=", vf_inpaint)
                self.assertNotIn("unsharp=", vf_inpaint)
                self.assertIn("enable='between(t,2.0,8.0)'", vf_inpaint)
            finally:
                for k, v in saved.items():
                    setattr(renderer, k, v)

    def test_preview_subtitle_lines_merges_detections_with_integer_ids(self):
        import numpy as np
        import services.subtitle_ocr as subtitle_ocr

        frame = np.zeros((72, 128, 3), dtype=np.uint8)

        class FakeCap:
            def __init__(self, *_args, **_kwargs):
                self._pos_ms = 0.0

            def isOpened(self):
                return True

            def get(self, prop):
                if prop == subtitle_ocr.cv2.CAP_PROP_FRAME_COUNT:
                    return 50.0
                if prop == subtitle_ocr.cv2.CAP_PROP_FPS:
                    return 10.0
                if prop == subtitle_ocr.cv2.CAP_PROP_FRAME_WIDTH:
                    return 128.0
                if prop == subtitle_ocr.cv2.CAP_PROP_FRAME_HEIGHT:
                    return 72.0
                return 0.0

            def set(self, _prop, value):
                self._pos_ms = float(value)

            def read(self):
                return True, frame

            def release(self):
                return None

        ocr_seq = iter([
            ("Câu một", 0.95),
            ("Câu một", 0.92),
            ("Câu hai", 0.96),
            ("Câu hai", 0.94),
            ("", 0.0),
        ])
        with patch.object(subtitle_ocr.cv2, "VideoCapture", side_effect=lambda *_a, **_kw: FakeCap()), \
             patch.object(subtitle_ocr, "_get_ocr", return_value=(object(), "cpu")), \
             patch.object(subtitle_ocr, "_frame_text", side_effect=lambda *_a, **_kw: next(ocr_seq)):
            result = subtitle_ocr.preview_subtitle_lines(
                Path("dummy.mp4"),
                region={"x": 0.1, "y": 0.1, "width": 0.8, "height": 0.3},
                fps=1.0,
            )

        self.assertEqual(len(result["lines"]), 2)
        self.assertEqual([line["id"] for line in result["lines"]], [1, 2])
        self.assertEqual(result["lines"][0]["text"], "Câu một")
        self.assertEqual(result["lines"][1]["text"], "Câu hai")
        self.assertIsInstance(result["lines"][0]["id"], int)

    def test_resolve_subtitle_region_aligns_subtitle_y_and_invalidates_v3_cache(self):
        import json
        import core.pipeline as pipeline

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            video_path = root / "src.mp4"
            video_path.write_bytes(b"fake")
            region_path = root / "subtitle_region.json"
            auto_path = root / "subtitle_region_auto.json"
            preview_path = root / "preview.jpg"

            base_default = {
                "video": {"width": 960, "height": 720},
                "blur": {"x": 0, "y": 648, "width": 960, "height": 72},
                "blur_enabled": False,
                "subtitle": {"x": 480, "y": 656, "position_percent": 91.11},
            }
            with patch.object(pipeline, "default_region_without_subtitle", side_effect=lambda _p: json.loads(json.dumps(base_default))):
                res_top = pipeline.resolve_subtitle_region(
                    video_path,
                    region_path,
                    preview_path,
                    config={"blur_preset": "top"},
                )
            self.assertEqual(res_top["blur"]["y"], 0)
            self.assertEqual(res_top["subtitle"]["y"], 79)

            auto_path.write_text(
                json.dumps({
                    "video": {"width": 960, "height": 720},
                    "blur": {"x": 0, "y": 600, "width": 960, "height": 80},
                    "blur_enabled": True,
                    "subtitle": {"x": 480, "y": 640},
                    "detected": {"method": "ocr", "algorithm_version": 3},
                }),
                encoding="utf-8",
            )
            fresh_auto = {
                "video": {"width": 960, "height": 720},
                "blur": {"x": 0, "y": 580, "width": 960, "height": 90},
                "blur_enabled": True,
                "subtitle": {"x": 480, "y": 625},
                "detected": {"method": "ocr"},
            }
            seen_force = []

            def fake_detect(_src, _auto, _prev, force=False):
                seen_force.append(force)
                return json.loads(json.dumps(fresh_auto))

            with patch.object(pipeline, "detect_subtitle_region", side_effect=fake_detect), \
                 patch.object(pipeline, "protect_auto_subtitle_from_top_watermark", side_effect=lambda r: r):
                res_auto = pipeline.resolve_subtitle_region(video_path, region_path, preview_path, config={})

            self.assertEqual(seen_force, [True])
            self.assertEqual(res_auto["detected"]["algorithm_version"], 4)
            saved_auto = json.loads(auto_path.read_text(encoding="utf-8"))
            self.assertEqual(saved_auto["detected"]["algorithm_version"], 4)

    def test_create_ass_aspect_ratio_secondary_sub_and_mirror_mapping(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            srt = root / "sub.srt"
            srt.write_text("1\n00:00:01,000 --> 00:00:05,000\nXin chào mọi người\n", encoding="utf-8-sig")
            ass_fb = root / "fb.ass"
            ass_yt = root / "yt.ass"

            saved = {
                key: getattr(renderer, key)
                for key in (
                    "SRT_PATH", "ASS_PATH", "OUTPUT_ASPECT_RATIO",
                    "SECONDARY_SUB_REGION", "SECONDARY_SUBTITLES",
                    "ANTI_REUSE_MIRROR", "ANTI_REUSE_ENABLED",
                )
            }
            try:
                renderer.SRT_PATH = str(srt)
                renderer.ANTI_REUSE_ENABLED = False
                renderer.SECONDARY_SUBTITLES = [{"id": 1, "start": 1.0, "end": 4.0, "translated_text": "Chú thích phụ"}]

                # Case 1: Facebook 4:5 (960x720 -> crop 576x720 at x=192 -> scale 1080x1350)
                renderer.ASS_PATH = str(ass_fb)
                renderer.OUTPUT_ASPECT_RATIO = "facebook"
                renderer.ANTI_REUSE_MIRROR = False
                renderer.SECONDARY_SUB_REGION = {"x": 0.25, "y": 0.80, "width": 0.50, "height": 0.10}
                renderer.create_ass({
                    "video": {"width": 960, "height": 720},
                    "blur": {"x": 0, "y": 0, "width": 960, "height": 158},
                    "blur_enabled": True,
                    "subtitle": {"x": 480, "y": 79},
                })
                fb_text = ass_fb.read_text(encoding="utf-8")
                self.assertIn("PlayResX: 1080", fb_text)
                self.assertIn("PlayResY: 1350", fb_text)
                self.assertIn("{\\pos(540,1148)}Chú thích phụ", fb_text)

                # Case 2: YouTube 16:9 + mirror + bottom subtitle clamped safely inside 1080p
                renderer.ASS_PATH = str(ass_yt)
                renderer.OUTPUT_ASPECT_RATIO = "youtube"
                renderer.ANTI_REUSE_MIRROR = True
                renderer.SECONDARY_SUB_REGION = {"x": 0.05, "y": 0.16, "width": 0.45, "height": 0.10}
                renderer.create_ass({
                    "video": {"width": 960, "height": 720},
                    "blur": {"x": 0, "y": 590, "width": 960, "height": 130},
                    "blur_enabled": True,
                    "subtitle": {"x": 480, "y": 656},
                })
                yt_text = ass_yt.read_text(encoding="utf-8")
                self.assertIn("PlayResX: 1920", yt_text)
                self.assertIn("PlayResY: 1080", yt_text)
                self.assertIn("{\\pos(1392,122)}Chú thích phụ", yt_text)
                self.assertIn("\\pos(960,1012)", yt_text)
            finally:
                for key, value in saved.items():
                    setattr(renderer, key, value)

    def test_build_video_filter_resizes_before_text_logo_and_includes_fontfile(self):
        with tempfile.TemporaryDirectory() as tmp:
            ass = Path(tmp) / "sub.ass"
            ass.write_text("[Events]\n", encoding="utf-8")
            saved = {
                key: getattr(renderer, key)
                for key in (
                    "ASS_PATH", "OUTPUT_ASPECT_RATIO", "LOGO_MODE",
                    "LOGO_TEXT", "AUTO_BRAND_BLUR_ENABLED", "BLUR_INTERVALS",
                )
            }
            try:
                renderer.ASS_PATH = str(ass)
                renderer.OUTPUT_ASPECT_RATIO = "youtube"
                renderer.LOGO_MODE = "text"
                renderer.LOGO_TEXT = "ReupAI"
                renderer.AUTO_BRAND_BLUR_ENABLED = False
                renderer.BLUR_INTERVALS = []

                vf = renderer.build_video_filter({
                    "video": {"width": 960, "height": 720},
                    "blur": {"x": 0, "y": 590, "width": 960, "height": 130},
                    "blur_enabled": True,
                    "subtitle": {"x": 480, "y": 656},
                })
                self.assertIn("[resized]", vf)
                self.assertIn("drawtext=", vf)
                self.assertIn("subtitles=", vf)
                self.assertLess(vf.index("[resized]"), vf.index("drawtext="))
                self.assertLess(vf.index("drawtext="), vf.index("subtitles="))
                if renderer._drawtext_font_arg():
                    self.assertIn("fontfile=", vf)
            finally:
                for key, value in saved.items():
                    setattr(renderer, key, value)
    def test_whisper_hallucination_sanitizer_and_default_original_volume_is_100(self):
        import core.pipeline as pipeline

        segs = [
            {"start": 0.17, "end": 3.17, "text": "Xin chào mọi người"},
            {"start": 30.1, "end": 71.0, "text": "Уп!"},
            {"start": 168.9, "end": 274.7, "text": "Ай-ай-ай-ай-ай-ай-ай-ай-ай-ай-ай-ай"},
            {"start": 305.0, "end": 413.0, "text": "Та-та-тюн, та-та-тюн, та-та-тюн, та-та-тюн, та-та-тюн"},
        ]
        cleaned, removed = pipeline._sanitize_whisper_hallucinations(segs)
        self.assertTrue(removed)
        self.assertEqual([s["text"] for s in cleaned], ["Xin chào mọi người"])
        self.assertEqual(renderer.ORIGINAL_VOLUME, 1.0)
        self.assertEqual(renderer._original_volume_gain(None), 1.0)

    def test_floating_tag_and_timed_zone_expr_filters(self):
        with tempfile.TemporaryDirectory() as tmp:
            ass = Path(tmp) / "sub.ass"
            ass.write_text("[Events]\n", encoding="utf-8")
            saved = {k: getattr(renderer, k) for k in ("ASS_PATH", "FLOATING_TAG_ENABLED", "FLOATING_TAG_TEXT", "AUTO_BRAND_BLUR_ENABLED", "BLUR_INTERVALS", "OUTPUT_ASPECT_RATIO")}
            try:
                renderer.ASS_PATH = str(ass)
                renderer.AUTO_BRAND_BLUR_ENABLED = False
                renderer.BLUR_INTERVALS = []
                renderer.OUTPUT_ASPECT_RATIO = None
                renderer.FLOATING_TAG_ENABLED = True
                renderer.FLOATING_TAG_TEXT = "@ReupAI"
                vf = renderer.build_video_filter({
                    "video": {"width": 960, "height": 720},
                    "blur": {"x": 0, "y": 650, "width": 960, "height": 70},
                    "blur_enabled": True,
                    "subtitle": {"x": 480, "y": 685},
                })
                self.assertIn("with_floating_tag", vf)
                self.assertIn("sin(", vf)
                self.assertLess(vf.index("subtitles="), vf.index("with_floating_tag"))
                parts = []
                renderer._append_erase_region_ops(
                    parts, "0:v", erase_mode="delogo", bx=10, by=10, bw=100, bh=40,
                    video_width=960, video_height=720, blur_radius=20, blur_power=3,
                    prefix="z", out_label="zout", enable_expr="between(t,1,2)+between(t,5,6)",
                )
                self.assertIn("enable='between(t,1,2)+between(t,5,6)'", parts[0])
            finally:
                for k, v in saved.items():
                    setattr(renderer, k, v)

    def test_video_cleaner_consolidates_zones_into_timed_and_static(self):
        from services import video_cleaner

        corner = {"x": 20, "y": 30, "width": 160, "height": 32}
        subtitle = {"x1": 100, "y1": 600, "x2": 800, "y2": 650, "score": 0.9}
        obs = [(float(t), [subtitle]) for t in (*range(2, 45), *range(48, 59))]
        zones = video_cleaner._consolidate_clean_zones(obs, [corner], 960, 720, 60.0, 1.0)
        static_zones = [z for z in zones if z["static"]]
        timed_zones = [z for z in zones if not z["static"]]
        self.assertEqual(len(static_zones), 1)
        self.assertEqual(len(timed_zones), 1)
        self.assertEqual(timed_zones[0]["intervals"], [[1.5, 44.5], [47.5, 58.5]])

    def test_video_cleaner_drops_unconfirmed_and_excess_regions_without_spreading(self):
        from services.video_cleaner import _consolidate_clean_zones

        left = {"x1": 38, "y1": 100, "x2": 178, "y2": 130, "score": 0.9}
        nearby = {**left, "x1": 42, "x2": 182}
        right = {**left, "x1": 222, "x2": 362}
        large = {**left, "x1": 0, "x2": 640, "y2": 220}
        one_frame = {**right, "y1": 250, "y2": 280}
        observations = [(1, [left, large]), (2, [nearby]), (7, [right, one_frame]), (8, [right])]
        zones = _consolidate_clean_zones(observations, [], 640, 480, 10.0, 1.0)
        self.assertEqual([(zone["x"], zone["width"], zone["height"]) for zone in zones], [(38, 144, 30), (222, 140, 30)])
        limited = _consolidate_clean_zones(observations, [], 640, 480, 10.0, 1.0, max_zones=1)
        self.assertEqual(limited, zones[:1])

    def test_video_cleaner_limits_coverage_from_simultaneous_regions(self):
        from services.video_cleaner import _consolidate_clean_zones

        boxes = [
            {"x1": 20, "x2": 620, "y1": y, "y2": y + 44, "score": 0.95}
            for y in (32, 160, 300)
        ]
        zones = _consolidate_clean_zones([(1.0, boxes), (2.0, boxes)], [], 640, 480, 10.0, 1.0)
        self.assertEqual(len(zones), 2)
        self.assertLessEqual(sum(z["width"] * z["height"] for z in zones), 640 * 480 * 0.22)

    def test_neural_inpaint_preserves_pixels_outside_mask_and_respects_timing(self):
        import numpy as np
        from unittest.mock import Mock
        from services.video_inpainter import _VideoInpaintFrames

        zone = {"x": 12, "y": 8, "width": 24, "height": 12, "static": False, "intervals": [[1.0, 2.0]]}
        original = np.full((32, 48, 3), 30, dtype=np.uint8)
        session = Mock()
        session.run.return_value = [np.full((1, 3, 32, 48), 180, dtype=np.uint8)]
        processor = _VideoInpaintFrames(session, [zone], 48, 32)

        preceding_shot = np.full_like(original, 220)
        self.assertIs(processor.process(preceding_shot, 0.9), preceding_shot)
        repaired = processor.process(original, 1.0)
        np.testing.assert_array_equal(repaired[14, 20], [180, 180, 180])
        outside = np.ones(original.shape[:2], dtype=bool)
        outside[8:20, 12:36] = False
        np.testing.assert_array_equal(repaired[outside], original[outside])
        input_mask = session.run.call_args.args[1]["mask"]
        self.assertEqual(input_mask[0, 0, 14, 20], 0)
        self.assertEqual(input_mask[0, 0, 4, 4], 255)
        np.testing.assert_array_equal(processor.process(original, 1.2), repaired)
        session.run.assert_called_once()
        self.assertIs(processor.process(original, 2.0), original)

    def test_background_recovery_rejects_changed_shots_and_covered_donors(self):
        import numpy as np
        from services.video_inpainter import _recover_visible_background

        y, x = np.indices((32, 48))
        donor = np.repeat(((2*x + y) % 140).astype(np.uint8)[:, :, None], 3, axis=2)
        mask = np.zeros(donor.shape[:2], np.uint8)
        mask[12:18, 12:30] = 255
        covered = np.zeros_like(mask)
        covered[:, 24:] = 255
        frame = donor.copy()
        frame[mask != 0] = 250
        prediction = np.zeros_like(frame)
        repaired = _recover_visible_background(frame, mask, prediction.copy(), [(donor, covered)])
        np.testing.assert_array_equal(repaired[14, 16], donor[14, 16])
        np.testing.assert_array_equal(repaired[14, 26], prediction[14, 26])
        cut = np.full_like(frame, 244)
        repaired = _recover_visible_background(cut, mask, prediction.copy(), [(donor, covered)])
        np.testing.assert_array_equal(repaired, prediction)

    def test_neural_scan_keeps_first_short_caption_and_single_character(self):
        import cv2
        import numpy as np
        from unittest.mock import Mock, patch
        from services import video_cleaner

        single = dict(x1=40, y1=60, x2=58, y2=82, score=.96)
        self.assertTrue(video_cleaner._is_compact_text_box(single, 400, 240))
        frames = [np.zeros((240, 400, 3), np.uint8) for _ in range(2)]
        cv2.putText(frames[0], "A", (50, 100), cv2.FONT_HERSHEY_SIMPLEX, 2, (255, 255, 255), 4)
        cap = Mock()
        cap.read.side_effect = [(True, f) for f in frames] + [(False, None)]
        cap.get.side_effect = [0, 200]
        with patch.object(video_cleaner, "_detect_frame_text_boxes", side_effect=[[single], []]):
            zones, hits = video_cleaner._scan_neural_zones(cap, 400, 240, 1., 5, "all", 1.5, None)
        self.assertEqual(hits, 1)
        self.assertEqual(zones[0]["intervals"], [[0., .2]])

    def test_migan_splits_distant_masks_into_bucketed_crops(self):
        import numpy as np
        from services import migan

        mask = np.zeros((1080, 1440), dtype=np.uint8)
        mask[30:70, 40:220] = 255       # top-left watermark
        mask[940:1000, 320:1120] = 255  # bottom subtitle
        clusters = migan._split_mask_clusters(mask)
        self.assertEqual(len(clusters), 2)
        wx1, wy1, wx2, wy2 = migan._fixed_crop_window(*clusters[0], 1440, 1080)
        self.assertEqual((wx2 - wx1, wy2 - wy1), (384, 128))
        sx1, sy1, sx2, sy2 = migan._fixed_crop_window(*clusters[1], 1440, 1080)
        self.assertEqual((sx2 - sx1, sy2 - sy1), (1280, 192))

    def test_migan_uses_compact_bucket_for_small_text(self):
        from services.migan import _fixed_crop_window

        x1, y1, x2, y2 = _fixed_crop_window(240, 620, 340, 660, 1280, 720)
        self.assertEqual((x2 - x1, y2 - y1), (256, 128))
        self.assertLessEqual(x1, 240)
        self.assertGreaterEqual(x2, 340)
        self.assertLessEqual(y1, 620)
        self.assertGreaterEqual(y2, 660)

    def test_neural_inpaint_reuses_reference_when_next_caption_is_a_subset(self):
        import numpy as np
        from unittest.mock import Mock
        from services.video_inpainter import _VideoInpaintFrames

        zones = [
            {"x": 12, "y": 8, "width": 24, "height": 12, "static": False, "intervals": [[1.0, 1.5]]},
            {"x": 16, "y": 10, "width": 16, "height": 8, "static": False, "intervals": [[1.5, 2.0]]},
        ]
        frame = np.full((48, 64, 3), 40, np.uint8)
        session = Mock()
        session.run.return_value = [np.full((1, 3, 48, 64), 160, dtype=np.uint8)]
        processor = _VideoInpaintFrames(session, zones, 64, 48)

        processor.process(frame.copy(), 1.0)
        processor.process(frame.copy(), 1.5)
        session.run.assert_called_once()

    def test_prefetched_decode_preserves_audio_video_order_and_propagates_errors(self):
        from types import SimpleNamespace
        from unittest.mock import Mock
        from services.video_inpainter import _iter_prefetched_packets

        class Packet:
            def __init__(self, kind, dts=0, frames=()):
                self.stream = SimpleNamespace(type=kind, index=0)
                self.dts = dts
                self._frames = frames

            def decode(self):
                return self._frames

        video_frame = object()
        audio_packet = Packet("audio")
        video_packet = Packet("video", frames=(video_frame,))
        source = Mock()
        source.demux.return_value = iter((audio_packet, video_packet))
        items = list(_iter_prefetched_packets(source, object(), ()))
        self.assertEqual([item.stream.type for item in items], ["audio", "video"])
        self.assertIs(items[1].decode()[0], video_frame)

        def fail_demux(*_args):
            raise RuntimeError("decode failed")

        source.demux.side_effect = fail_demux
        with self.assertRaisesRegex(RuntimeError, "decode failed"):
            list(_iter_prefetched_packets(source, object(), ()))

    def test_donor_first_bypass_skips_migan_when_same_shot_background_is_clean(self):
        import numpy as np
        from unittest.mock import Mock
        from services.video_inpainter import _VideoInpaintFrames

        y, x = np.indices((128, 192))
        clean_bg = np.repeat(((3 * x + 2 * y) % 180).astype(np.uint8)[:, :, None], 3, axis=2)
        captioned = clean_bg.copy()
        captioned[88:108, 40:152] = 250
        zone = {"x": 40, "y": 88, "width": 112, "height": 20, "static": False, "intervals": [[1.0, 2.0]]}

        session = Mock()
        processor = _VideoInpaintFrames(session, [zone], 192, 128)
        processor.record_clean_donor(clean_bg, 0.8)
        repaired = processor.process(captioned, 1.0)
        session.run.assert_not_called()
        np.testing.assert_array_equal(repaired[96, 80], clean_bg[96, 80])

    def test_fast_neural_scan_skips_frames_via_grab_and_reuses_static_caption_without_ocr(self):
        import cv2
        import numpy as np
        from unittest.mock import Mock, patch
        from services import video_cleaner

        box = {"x1": 110, "y1": 280, "x2": 310, "y2": 320, "score": 0.96}
        caption_frame = np.zeros((360, 480, 3), dtype=np.uint8)
        cv2.putText(caption_frame, "HELLO WORLD", (115, 312), cv2.FONT_HERSHEY_SIMPLEX, 0.9, (255, 255, 255), 3)
        blank_frame = np.zeros((360, 480, 3), dtype=np.uint8)

        # 30 fps -> step_frames = 9; simulate 36 frames (27 with identical caption, 9 blank)
        raw_frames = [caption_frame.copy() for _ in range(27)] + [blank_frame.copy() for _ in range(9)]
        idx = {"pos": -1}

        def fake_grab():
            if idx["pos"] + 1 >= len(raw_frames):
                return False
            idx["pos"] += 1
            return True

        def fake_retrieve():
            return True, raw_frames[idx["pos"]]

        def fake_read():
            if not fake_grab():
                return False, None
            return fake_retrieve()

        def fake_get(_prop):
            return (max(0, idx["pos"]) / 30.0) * 1000.0

        cap = Mock()
        cap.grab.side_effect = fake_grab
        cap.retrieve.side_effect = fake_retrieve
        cap.read.side_effect = fake_read
        cap.get.side_effect = fake_get

        with patch.object(video_cleaner, "_detect_frame_text_boxes", side_effect=[[box], []]) as ocr_mock:
            zones, hits = video_cleaner._scan_neural_zones(cap, 480, 360, 1.2, 30.0, "all", 1.5, None)
        # Sampled frames: 0 (OCR->box), 9 (reused!), 18 (reused!), 27 (stroke gone -> OCR->[])
        self.assertEqual(ocr_mock.call_count, 2)
        self.assertEqual(hits, 1)
        self.assertEqual(len(zones), 1)
        self.assertEqual(zones[0]["intervals"], [[0.0, 0.9]])
        self.assertGreater(cap.grab.call_count, 20)


if __name__ == "__main__":
    unittest.main()
