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


if __name__ == "__main__":
    unittest.main()
