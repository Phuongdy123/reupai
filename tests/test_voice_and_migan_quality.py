"""Regression tests for multi-voice speaker assignment, translator speaker roles, and MI-GAN quality."""

from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch
import wave

import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "app"))

from services import translator, tts, video_cleaner, video_inpainter


def _write_tone_wav(path: Path, segments: list[tuple[float, float, float]], sr: int = 16000) -> None:
    total_sec = max(e for _, e, _ in segments)
    samples = np.zeros(int(round(total_sec * sr)), dtype=np.float32)
    t_all = np.arange(len(samples), dtype=np.float32) / sr
    for s, e, freq in segments:
        i0, i1 = int(round(s * sr)), int(round(e * sr))
        t = t_all[i0:i1] - s
        # Harmonic-rich tone simulates human vocal formants cleanly for YIN pitch tests
        sig = 0.45 * np.sin(2 * np.pi * freq * t) + 0.25 * np.sin(2 * np.pi * 2 * freq * t)
        samples[i0:i1] = sig
    pcm = np.clip(samples * 32767.0, -32768, 32767).astype("<i2")
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        wf.writeframes(pcm.tobytes())


class VoiceAndMiganQualityTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)

    def test_multi_voice_follows_speaker_roles_without_ping_pong(self):
        subtitles = [
            {"id": 1, "start_ms": 0, "end_ms": 1000, "duration_ms": 1000, "text": "Chú ơi cho con hỏi."},
            {"id": 2, "start_ms": 1000, "end_ms": 2000, "duration_ms": 1000, "text": "Hỏi gì thế cháu?"},
            {"id": 3, "start_ms": 2000, "end_ms": 3000, "duration_ms": 1000, "text": "Tăng ca đến nửa đêm,"},
            {"id": 4, "start_ms": 3000, "end_ms": 4000, "duration_ms": 1000, "text": "vừa định chợp mắt đã bị gọi,"},
            {"id": 5, "start_ms": 4000, "end_ms": 5000, "duration_ms": 1000, "text": "ăn uống thất thường,"},
            {"id": 6, "start_ms": 5000, "end_ms": 6000, "duration_ms": 1000, "text": "đau dạ dày tự chịu,"},
            {"id": 7, "start_ms": 6000, "end_ms": 7000, "duration_ms": 1000, "text": "nằm nhìn trần nhà,"},
            {"id": 8, "start_ms": 7000, "end_ms": 8000, "duration_ms": 1000, "text": "lặng lẽ rơi nước mắt."},
        ]
        # 6 consecutive female lines (3..8) must NEVER alternate male/female!
        roles = {1: "female", 2: "male", 3: "female", 4: "female", 5: "female", 6: "female", 7: "female", 8: "female"}

        job_dir = self.root / "job1"
        tts_dir = job_dir / "tts"
        tts_dir.mkdir(parents=True)
        (job_dir / "speaker_roles.json").write_text(json.dumps({str(k): v for k, v in roles.items()}), encoding="utf-8")

        manifest_path = job_dir / "tts_manifest.json"
        saved = {
            "TTS_FOLDER": tts.TTS_FOLDER,
            "MANIFEST_FILE": tts.MANIFEST_FILE,
            "VOICE": tts.VOICE,
            "SECONDARY_VOICE": tts.SECONDARY_VOICE,
            "TTS_PROVIDER": tts.TTS_PROVIDER,
        }
        recorded_voices = []

        def fake_generate_tts(text, out_path, voice_override=None):
            recorded_voices.append(voice_override)
            with wave.open(out_path, "wb") as wf:
                wf.setnchannels(1)
                wf.setsampwidth(2)
                wf.setframerate(24000)
                wf.writeframes(b"\x00" * 4800)

        try:
            tts.TTS_FOLDER = str(tts_dir)
            tts.MANIFEST_FILE = str(manifest_path)
            tts.VOICE = "vi-VN-HoaiMyNeural"
            tts.SECONDARY_VOICE = "Nam Minh"
            tts.TTS_PROVIDER = "edge"

            with patch.object(tts, "_parallel_onnx_enabled", return_value=False), \
                 patch.object(tts, "_effective_tts_provider", return_value="edge"), \
                 patch.object(tts, "generate_tts", side_effect=fake_generate_tts), \
                 patch.object(tts, "fit_audio", return_value={"original_duration": 0.8, "final_duration": 0.8, "speed": 1.1, "overflow_seconds": 0.0}):
                manifest = tts.create_tts_clips(subtitles)

            expected = ["vi-VN-HoaiMyNeural", "Hải Đăng"] + ["vi-VN-HoaiMyNeural"] * 6
            self.assertEqual([item["tts_voice"] for item in manifest], expected)
        finally:
            for k, v in saved.items():
                setattr(tts, k, v)

    def test_multi_voice_acoustic_yin_separates_male_and_female_and_single_speaker(self):
        # Mixed male (130Hz) + female (290Hz) lines
        mixed_wav = self.root / "mixed.wav"
        _write_tone_wav(mixed_wav, [
            (0.0, 0.8, 290.0),
            (0.8, 1.6, 130.0),
            (1.6, 2.4, 290.0),
            (2.4, 3.2, 290.0),
            (3.2, 4.0, 290.0),
        ])
        subs = [
            {"id": 1, "start_ms": 0, "end_ms": 800, "text": "Nữ 1"},
            {"id": 2, "start_ms": 800, "end_ms": 1600, "text": "Nam 1"},
            {"id": 3, "start_ms": 1600, "end_ms": 2400, "text": "Nữ 2"},
            {"id": 4, "start_ms": 2400, "end_ms": 3200, "text": "Nữ 3"},
            {"id": 5, "start_ms": 3200, "end_ms": 4000, "text": "Nữ 4"},
        ]
        assigned = tts._assign_multi_voice_speakers(
            subs, "vi-VN-HoaiMyNeural", "Nam Minh", source_audio_path=mixed_wav,
        )
        self.assertEqual(
            [v for _, v in assigned],
            ["vi-VN-HoaiMyNeural", "Nam Minh", "vi-VN-HoaiMyNeural", "vi-VN-HoaiMyNeural", "vi-VN-HoaiMyNeural"],
        )

        # Single-speaker video must keep 100% consistent voice
        solo_wav = self.root / "solo_female.wav"
        _write_tone_wav(solo_wav, [(i * 0.8, (i + 1) * 0.8, 260.0) for i in range(5)])
        assigned_solo = tts._assign_multi_voice_speakers(
            subs, "Nam Minh", "vi-VN-HoaiMyNeural", source_audio_path=solo_wav,
        )
        self.assertEqual([v for _, v in assigned_solo], ["vi-VN-HoaiMyNeural"] * 5)

    def test_translator_prompt_includes_speaker_and_validate_keeps_compat(self):
        prompt = translator.build_prompt(
            [{"id": 1, "text": "喂", "pitch_hz": 270.0}],
            previous_context="0 [male]: Alo",
            source_language="zh",
            target_language="vi",
        )
        self.assertIn('"speaker"', prompt)
        self.assertIn("270.0", prompt)
        self.assertIn("xưng hô", prompt.lower())

        # Backward compatibility: responses with or without "speaker" must pass
        translator.validate_translations([{"id": 1, "text": "Alo"}], [{"id": 1, "text": "喂"}])
        translator.validate_translations([{"id": 1, "text": "Alo", "speaker": "female"}], [{"id": 1, "text": "喂"}])

    def test_migan_motion_refreshes_neural_instead_of_telea_blur(self):
        zone = {"x": 12, "y": 8, "width": 24, "height": 12, "static": False, "intervals": [[0.0, 5.0]]}
        frame1 = np.full((32, 48, 3), 30, dtype=np.uint8)
        frame2 = np.full((32, 48, 3), 120, dtype=np.uint8)
        session = Mock()
        session.run.return_value = [np.full((1, 3, 32, 48), 180, dtype=np.uint8)]

        processor = video_inpainter._VideoInpaintFrames(session, [zone], 48, 32)
        with patch.object(video_inpainter.cv2, "inpaint", side_effect=AssertionError("TELEA blur must not run")) as telea:
            processor.process(frame1, 0.0)
            processor.process(frame1, 0.05)  # static frame reuses neural cache
            self.assertEqual(session.run.call_count, 1)

            processor.process(frame2, 0.16)  # fast motion triggers fresh MI-GAN run instead of TELEA blur
            self.assertEqual(session.run.call_count, 2)
            telea.assert_not_called()

    def test_video_cleaner_padding_and_migan_static_watermarks(self):
        # Verify tighter mask padding (>=7px x, >=6px y) and lower corner badge score threshold
        fake_detector = Mock()
        fake_detector.predict.return_value = ["dummy"]
        # One bottom subtitle (score 0.7) and one semi-transparent top-left corner badge (score 0.48)
        sub_poly = np.array([[100, 500], [260, 500], [260, 526], [100, 526]], dtype=np.float32)
        badge_poly = np.array([[10, 10], [80, 10], [80, 34], [10, 34]], dtype=np.float32)
        with patch("services.subtitle_detector.get_detector", return_value=fake_detector), \
             patch("services.subtitle_detector.resize_for_ocr", side_effect=lambda f, _s: (f, 1.0)), \
             patch("services.subtitle_detector.parse_result", return_value=([sub_poly, badge_poly], [0.70, 0.48])):
            boxes = video_cleaner._detect_frame_text_boxes(np.zeros((640, 360, 3), dtype=np.uint8), 360, 640)

        self.assertEqual(len(boxes), 2)
        sub_box = next(b for b in boxes if b["y1"] > 400)
        self.assertLessEqual(sub_box["x1"], 93)
        self.assertGreaterEqual(sub_box["x2"], 267)
        self.assertLessEqual(sub_box["y1"], 491)
        self.assertGreaterEqual(sub_box["y2"], 535)

        # Verify persistent corner watermarks in inpaint mode use neural MI-GAN (fast_static=False)
        video = self.root / "src.mp4"
        video.write_bytes(b"v" * 2048)
        job_dir = self.root / "job"
        job_dir.mkdir()
        fake_cap = Mock()
        fake_cap.isOpened.return_value = True
        fake_cap.get.side_effect = [25.0, 25.0, 360.0, 640.0]

        captured_zones = {}

        def fake_inpaint(src, dst, zones, **kwargs):
            captured_zones["zones"] = zones
            Path(dst).write_bytes(b"cleaned" * 300)

        with patch.object(video_cleaner.cv2, "VideoCapture", return_value=fake_cap), \
             patch.object(video_cleaner, "_scan_neural_zones", return_value=([], 0)), \
             patch("services.watermark_detector.detect_watermark_regions", return_value={"boxes": [{"x": 12, "y": 10, "width": 70, "height": 28}]}), \
             patch("services.video_inpainter.render_ai_inpaint_video", side_effect=fake_inpaint):
            video_cleaner.clean_video_all_text_ai(video, job_dir, mode="inpaint", scope="all")

        self.assertEqual(len(captured_zones["zones"]), 1)
        self.assertFalse(captured_zones["zones"][0]["fast_static"])


if __name__ == "__main__":
    unittest.main()
