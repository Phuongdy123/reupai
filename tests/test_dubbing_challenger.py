from __future__ import annotations

import json
import sys
import tempfile
import unittest
import wave
from pathlib import Path
from unittest.mock import patch

import numpy as np

ROOT_DIR = Path(__file__).resolve().parents[1]
APP_DIR = ROOT_DIR / "app"
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))
if str(APP_DIR) not in sys.path:
    sys.path.insert(0, str(APP_DIR))

from core import pipeline
from services import dubbing_context, transcriber, translator, tts


def _write_pcm_tone(path: Path, duration_sec: float, freq: float = 440.0, sr: int = 44100) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    nframes = max(1, int(round(duration_sec * sr)))
    t = np.arange(nframes, dtype=np.float32) / sr
    wave_f = 0.25 * np.sin(2.0 * np.pi * freq * t)
    stereo = np.column_stack((wave_f, wave_f))
    pcm = np.clip(stereo * 32767.0, -32768, 32767).astype("<i2")
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        wf.writeframes(pcm.tobytes())


class DubbingChallengerRegressionTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)

    # ------------------------------------------------------------------
    # Reproducible bugs uncovered in Gate 2 adversarial probing
    # ------------------------------------------------------------------

    def test_parenthesized_spoken_dialogue_not_silenced_by_tts(self):
        """dubbing_context treats parenthesized speech as dialogue; tts must not silence it."""
        dialogue = "(Tôi đi trước đây, lát quay lại nhé)"
        self.assertFalse(dubbing_context.is_non_speech_sfx_cue(dialogue))
        spoken = tts.prepare_tts_spoken_text(dialogue)
        self.assertTrue(
            bool(spoken),
            f"tts.prepare_tts_spoken_text unexpectedly silenced spoken dialogue: {dialogue!r}",
        )
        # True bracketed SFX must still become empty
        self.assertEqual(tts.prepare_tts_spoken_text("[Tiếng động]"), "")
        self.assertEqual(tts.prepare_tts_spoken_text("(SFX)"), "")

    def test_sfx_cue_overwrites_stale_fitted_wav_when_reuse_fitted_true(self):
        """When a cue becomes SFX, create_tts_clips(..., reuse_fitted=True) must not keep stale speech in fitted_wav."""
        job_dir = self.root / "stale_sfx_job"
        tts_dir = job_dir / "tts"
        tts_dir.mkdir(parents=True)
        stale_fit = tts_dir / "0001.wav"
        _write_pcm_tone(stale_fit, 1.5, freq=440.0)

        subtitles = [
            {
                "id": 1,
                "start": "00:00:00,000",
                "end": "00:00:01,500",
                "start_ms": 0,
                "end_ms": 1500,
                "duration_ms": 1500,
                "text": "[Tiếng động]",
            }
        ]
        saved = {
            k: getattr(tts, k)
            for k in ("TTS_FOLDER", "MANIFEST_FILE", "OUTPUT_AUDIO", "VOICE", "SECONDARY_VOICE", "TTS_PROVIDER")
        }
        try:
            tts.TTS_FOLDER = str(tts_dir)
            tts.MANIFEST_FILE = str(job_dir / "manifest.json")
            tts.OUTPUT_AUDIO = str(job_dir / "voice.wav")
            tts.VOICE = "Trúc Ly"
            tts.SECONDARY_VOICE = None
            tts.TTS_PROVIDER = "vieneu"
            with patch.object(tts, "_parallel_onnx_enabled", return_value=False), \
                 patch.object(tts, "_effective_tts_provider", return_value="vieneu"):
                manifest = tts.create_tts_clips(subtitles, reuse_fitted=True)
        finally:
            for k, v in saved.items():
                setattr(tts, k, v)

        self.assertAlmostEqual(manifest[0]["final_audio_duration"], 0.1, places=2)
        with wave.open(str(stale_fit), "rb") as wf:
            pcm = np.frombuffer(wf.readframes(wf.getnframes()), dtype="<i2")
        self.assertEqual(
            int(np.max(np.abs(pcm))),
            0,
            "Stale non-silent fitted WAV survived create_tts_clips(reuse_fitted=True) for SFX cue",
        )

    # ------------------------------------------------------------------
    # Boundary, generalizability & failure-handling checks
    # ------------------------------------------------------------------

    def test_boundary_empty_single_malformed_and_long_split_cues(self):
        self.assertEqual(dubbing_context.analyze_and_group_cues([]), [])

        single = dubbing_context.analyze_and_group_cues(
            [{"id": 1, "start": "00:00:01,000", "end": "00:00:02,000", "text": "你却让我输的"}]
        )
        self.assertEqual(len(single), 1)
        self.assertEqual(single[0]["group_role"], "solo")

        weird = [
            {"id": 1, "start": None, "end": None, "text": None},
            {"id": 2, "start": "99:99:99,000", "end": "00:00:01,000", "text": "好的"},
            {"id": 3, "start": "00:00:05,000", "end": "00:00:02,000", "text": "去炒菜"},
            {"id": 4, "start": float("nan"), "end": float("inf"), "text": "   "},
            {"id": 5, "start": True, "end": False, "text": "Number白菜"},
            {"id": 6},
        ]
        res_weird = dubbing_context.analyze_and_group_cues(weird)
        self.assertEqual(len(res_weird), 6)
        self.assertTrue(all(r["duration_sec"] is None and r["target_syllables"] is None for r in res_weird))
        self.assertIn("mixed_script_artifact", res_weird[4]["asr_signals"])

        six_part = [
            {"id": i, "start": f"00:00:0{i - 1},000", "end": f"00:00:0{i - 1},900", "text": txt}
            for i, txt in enumerate(["如果", "你真的", "这么想的", "话那就", "按照你的", "意思办吧。"], start=1)
        ]
        res_six = dubbing_context.analyze_and_group_cues(six_part)
        self.assertEqual([r["group_role"] for r in res_six], ["start", "cont", "cont", "end", "start", "end"])

    def test_non_cjk_short_words_and_numbers_never_misgrouped_or_flagged(self):
        non_cjk = [
            {"id": 1, "start": "00:00:00,000", "end": "00:00:00,800", "text": "Wait for"},
            {"id": 2, "start": "00:00:00,850", "end": "00:00:01,500", "text": "7:10"},
            {"id": 3, "start": "00:00:01,550", "end": "00:00:02,200", "text": "C'est 20%"},
            {"id": 4, "start": "00:00:02,250", "end": "00:00:03,000", "text": "Tôi đi"},
            {"id": 5, "start": "00:00:03,050", "end": "00:00:03,800", "text": "5 giờ rồi"},
            {"id": 6, "start": "00:00:03,850", "end": "00:00:04,500", "text": "OK 7"},
        ]
        res = dubbing_context.analyze_and_group_cues(non_cjk)
        self.assertTrue(all(r["group_role"] == "solo" for r in res))
        self.assertTrue(all(r["asr_signals"] == [] for r in res))

    def test_transcriber_read_srt_crlf_bom_multiline_missing_index_and_sanitizer(self):
        srt_text = (
            "\ufeff00:00:04,660 --> 00:00:05,940\r\n"
            "这些菜太客气了吧\r\n"
            "  \r\n"
            "2\r\n"
            "00:00:05,940 --> 00:00:07,100\r\n"
            "去给我炒\r\n"
            "两个菜\r\n\r\n"
            "3\r\n"
            "00:00:10,000 --> 00:01:30,000\r\n"
            "哦\r\n"
        )
        srt_path = self.root / "crlf_bom.srt"
        srt_path.write_bytes(srt_text.encode("utf-8"))
        segs = transcriber.read_srt(srt_path)
        self.assertEqual(len(segs), 3)
        self.assertEqual(segs[0]["id"], 1)
        self.assertEqual(segs[1]["text"], "去给我炒 两个菜")
        cleaned, removed = pipeline._sanitize_whisper_hallucinations(segs)
        self.assertTrue(removed)
        self.assertEqual(len(cleaned), 2)

    def test_unseen_synthetic_noisy_chinese_generalization(self):
        unseen = [
            {"id": 1, "start": "00:00:00,000", "end": "00:00:01,200", "text": "Apple苹果好不好吃"},
            {"id": 2, "start": "00:00:02,000", "end": "00:00:02,800", "text": "8点半"},
            {"id": 3, "start": "00:00:03,500", "end": "00:00:04,400", "text": "如果他真的不想"},
            {"id": 4, "start": "00:00:04,450", "end": "00:00:05,500", "text": "参加这个比赛"},
            {"id": 5, "start": "00:00:06,000", "end": "00:00:17,000", "text": "总共你拿东西"},
        ]
        analyzed = dubbing_context.analyze_and_group_cues(unseen)
        self.assertIn("mixed_script_artifact", analyzed[0]["asr_signals"])
        self.assertIn("numeric_homophone_candidate", analyzed[1]["asr_signals"])
        self.assertEqual(analyzed[2]["group_id"], analyzed[3]["group_id"])
        self.assertEqual(analyzed[2]["full_utterance"], "如果他真的不想参加这个比赛")
        self.assertIn("abnormal_duration_span", analyzed[4]["asr_signals"])
        self.assertIn("broken_syntax_candidate", analyzed[4]["asr_signals"])
        prompt = translator.build_prompt(analyzed, source_language="zh", target_language="vi")
        self.assertIn("mixed_script_artifact", prompt)
        self.assertIn("numeric_homophone_candidate", prompt)
        self.assertIn("如果他真的不想参加这个比赛", prompt)

    def test_auto_context_exception_safety_and_offline_failure_fallback(self):
        subs4 = [
            {"id": 1, "start": "00:00:00,000", "end": "00:00:01,000", "text": "你好"},
            {"id": 2, "start": "00:00:01,000", "end": "00:00:02,000", "text": "去炒菜"},
            {"id": 3, "start": "00:00:02,000", "end": "00:00:03,000", "text": "快点来"},
            {"id": 4, "start": "00:00:03,000", "end": "00:00:04,000", "text": "好的"},
        ]

        def boom_extract(*args, **kwargs):
            translator.LAST_STORY_BRIEF = "MUTATED"
            translator.LAST_DETECTED_GENRE = "xianxia"
            raise RuntimeError("API explode")

        with patch.object(translator, "CHECKPOINT_FILE", str(self.root / "ckpt.json")), \
             patch.object(translator, "OUTPUT_SRT", str(self.root / "out.srt")), \
             patch.object(translator, "STORY_BRIEF", ""), \
             patch.object(translator, "LAST_STORY_BRIEF", "orig_last"), \
             patch.object(translator, "DETECTED_GENRE", ""), \
             patch.object(translator, "LAST_DETECTED_GENRE", "orig_genre"), \
             patch.object(translator, "GLOSSARY_TEXT", "orig_gloss"), \
             patch.object(translator, "_is_offline_mode", return_value=False), \
             patch.object(translator, "OAUTH_CREDENTIALS", object()), \
             patch.object(translator, "extract_auto_glossary", side_effect=boom_extract), \
             patch.object(translator, "translate_batch", side_effect=RuntimeError("batch fail")):
            with self.assertRaises(RuntimeError):
                translator.translate_all(subs4, source_hash="boom", auto_context=True)
            self.assertEqual(translator.STORY_BRIEF, "")
            self.assertEqual(translator.LAST_STORY_BRIEF, "orig_last")
            self.assertEqual(translator.DETECTED_GENRE, "")
            self.assertEqual(translator.LAST_DETECTED_GENRE, "orig_genre")
            self.assertEqual(translator.GLOSSARY_TEXT, "orig_gloss")

        with patch.object(translator, "CHECKPOINT_FILE", str(self.root / "ckpt_off.json")), \
             patch.object(translator, "OUTPUT_SRT", str(self.root / "out_off.srt")), \
             patch.object(translator, "_is_offline_mode", return_value=True), \
             patch.object(translator, "OAUTH_CREDENTIALS", None), \
             patch.object(translator, "client", None), \
             patch.object(translator, "_get_groq_api_key", return_value=""), \
             patch.object(translator, "translate_batch_local", side_effect=RuntimeError("NLLB missing")):
            with self.assertRaisesRegex(RuntimeError, "NLLB missing"):
                translator.translate_all(subs4, source_hash="offline_fail")

    def test_checkpoint_smart_recovery_handles_timestampless_subtitles(self):
        """Smart partial recovery in load_checkpoint must treat start/end as optional like translate_all."""
        ckpt_path = self.root / "smart_no_ts.json"
        with patch.object(translator, "CHECKPOINT_FILE", str(ckpt_path)):
            translator.save_checkpoint(
                [
                    {
                        "id": 1,
                        "start": "00:00:00,000",
                        "end": "00:00:01,000",
                        "original_text": "你好",
                        "translated_text": "Xin chào",
                    }
                ],
                source_hash="old_hash",
                target_language="vi",
            )
            subs_no_ts = [
                {"id": 1, "text": "你好"},
                {"id": 2, "text": "去炒菜"},
            ]
            recovered = translator.load_checkpoint("new_hash", subtitles=subs_no_ts, target_language="vi")
        self.assertEqual(len(recovered), 1)
        self.assertEqual(recovered[0]["id"], 1)
        self.assertEqual(recovered[0]["translated_text"], "Xin chào")
        self.assertEqual(recovered[0].get("start", ""), "")

    def test_parenthesized_vietnamese_dialogue_with_common_words_not_silenced(self):
        """Parenthesized multi-word spoken dialogue mentioning 'tiếng' or 'cười' must not be silenced as SFX."""
        for dialogue in (
            "(Anh nói tiếng Việt giỏi quá)",
            "(Đừng cười nữa mà)",
            "(Đợi hai tiếng nữa nhé)",
        ):
            self.assertFalse(
                dubbing_context.is_non_speech_sfx_cue(dialogue),
                f"Misclassified spoken dialogue as SFX: {dialogue!r}",
            )
            self.assertTrue(
                bool(tts.prepare_tts_spoken_text(dialogue)),
                f"tts.prepare_tts_spoken_text unexpectedly silenced: {dialogue!r}",
            )
        for sfx in ("(SFX)", "(tiếng động)", "(cười)", "[music]", "【音效】"):
            self.assertTrue(dubbing_context.is_non_speech_sfx_cue(sfx))
            self.assertEqual(tts.prepare_tts_spoken_text(sfx), "")

    def test_parallel_130_line_dispatch_preserves_group_boundaries(self):
        long_subs = []
        for i in range(1, 131):
            if i == 40:
                txt = "你却让我输的"
            elif i == 41:
                txt = "这么彻底"
            else:
                txt = f"今天天气不错第{i}句。"
            long_subs.append(
                {
                    "id": i,
                    "start": f"00:{i // 60:02d}:{i % 60:02d},000",
                    "end": f"00:{i // 60:02d}:{i % 60:02d},800",
                    "text": txt,
                }
            )
        seen_batches: list[list[int]] = []

        def fake_batch(batch, *args, **kwargs):
            seen_batches.append([int(x["id"]) for x in batch])
            return [{"id": int(x["id"]), "text": f"Dịch {x['id']}"} for x in batch]

        with patch.object(translator, "CHECKPOINT_FILE", str(self.root / "ckpt_long.json")), \
             patch.object(translator, "OUTPUT_SRT", str(self.root / "out_long.srt")), \
             patch.object(translator, "BATCH_SIZE", 40), \
             patch.object(translator, "STORY_BRIEF", "Test brief"), \
             patch.object(translator, "_is_offline_mode", return_value=False), \
             patch.object(translator, "OAUTH_CREDENTIALS", object()), \
             patch.object(translator, "translate_batch", side_effect=fake_batch), \
             patch.object(translator, "_qa_polish_suspect_lines", return_value=0):
            res = translator.translate_all(long_subs, source_hash="h_long", target_language="vi")

        self.assertEqual(len(res), 130)
        batch_with_40 = next(b for b in seen_batches if 40 in b)
        self.assertIn(41, batch_with_40)

    def test_tts_multi_voice_coalescing_and_stale_coalesced_silent_overwrite(self):
        job_dir = self.root / "job_mv"
        tts_dir = job_dir / "tts"
        tts_dir.mkdir(parents=True)
        subs = [
            {"id": 1, "start": "00:00:00,000", "end": "00:00:01,000", "start_ms": 0, "end_ms": 1000, "duration_ms": 1000, "text": "Mà cậu lại khiến tôi thua"},
            {"id": 2, "start": "00:00:01,050", "end": "00:00:02,000", "start_ms": 1050, "end_ms": 2000, "duration_ms": 950, "text": "thảm hại thế này."},
            {"id": 3, "start": "00:00:02,100", "end": "00:00:03,000", "start_ms": 2100, "end_ms": 3000, "duration_ms": 900, "text": "Cậu làm sao thế?"},
        ]
        debug_data = [
            {"id": 1, "translated_text": "Mà cậu lại khiến tôi thua", "group_id": 1, "group_role": "start", "is_sfx": False},
            {"id": 2, "translated_text": "thảm hại thế này.", "group_id": 1, "group_role": "end", "is_sfx": False},
            {"id": 3, "translated_text": "Cậu làm sao thế?", "group_id": 2, "group_role": "solo", "is_sfx": False},
        ]
        (job_dir / "translation_debug.json").write_text(json.dumps(debug_data, ensure_ascii=False), encoding="utf-8")
        (job_dir / "speaker_roles.json").write_text(json.dumps({"1": "male", "2": "male", "3": "female"}), encoding="utf-8")

        saved = {
            k: getattr(tts, k)
            for k in ("TTS_FOLDER", "MANIFEST_FILE", "OUTPUT_AUDIO", "VOICE", "SECONDARY_VOICE", "TTS_PROVIDER")
        }
        try:
            tts.TTS_FOLDER = str(tts_dir)
            tts.MANIFEST_FILE = str(job_dir / "manifest.json")
            tts.OUTPUT_AUDIO = str(job_dir / "voice.wav")
            tts.VOICE = "Trúc Ly"
            tts.SECONDARY_VOICE = "Hải Đăng"
            tts.TTS_PROVIDER = "vieneu"

            synth_calls: list[tuple[str, str | None]] = []

            def fake_gen(text, out_path, engine=None, voice_override=None):
                synth_calls.append((text, voice_override))
                _write_pcm_tone(Path(out_path), 1.4 if "thảm hại" in text else 0.7, freq=440.0)

            with patch.object(tts, "_parallel_onnx_enabled", return_value=False), \
                 patch.object(tts, "_effective_tts_provider", return_value="vieneu"), \
                 patch.object(tts, "generate_tts", side_effect=fake_gen):
                manifest1 = tts.create_tts_clips(subs, reuse_fitted=False)

            self.assertEqual(
                synth_calls,
                [
                    ("Mà cậu lại khiến tôi thua thảm hại thế này.", "Hải Đăng"),
                    ("Cậu làm sao thế?", "Trúc Ly"),
                ],
            )
            self.assertTrue(manifest1[1].get("coalesced_silent"))

            stale_fit_2 = tts_dir / "0002.wav"
            _write_pcm_tone(stale_fit_2, 1.5, freq=440.0)
            with patch.object(tts, "_parallel_onnx_enabled", return_value=False), \
                 patch.object(tts, "_effective_tts_provider", return_value="vieneu"), \
                 patch.object(tts, "generate_tts", side_effect=fake_gen):
                manifest2 = tts.create_tts_clips(subs, reuse_fitted=True)
            with wave.open(str(stale_fit_2), "rb") as wf:
                pcm = np.frombuffer(wf.readframes(wf.getnframes()), dtype="<i2")
            self.assertEqual(int(np.max(np.abs(pcm))), 0)
            self.assertAlmostEqual(manifest2[1]["final_audio_duration"], 0.02, places=3)
        finally:
            for k, v in saved.items():
                setattr(tts, k, v)

    def test_continuity_polish_diacritics_three_part_group_and_identical_overlap(self):
        entries = [
            {"id": 1, "group_id": 1, "group_role": "start", "translated_text": "Vì tối hôm qua."},
            {"id": 2, "group_id": 1, "group_role": "cont", "translated_text": "Đột nhiên anh ấy?"},
            {"id": 3, "group_id": 1, "group_role": "end", "translated_text": "Ở lại nhà."},
            {"id": 4, "group_id": 2, "group_role": "start", "translated_text": "Thua cuộc."},
            {"id": 5, "group_id": 2, "group_role": "end", "translated_text": "Thua cuộc."},
        ]
        changed = dubbing_context.polish_split_group_continuity(entries)
        self.assertEqual(changed, 5)
        self.assertEqual(entries[0]["translated_text"], "Vì tối hôm qua")
        self.assertEqual(entries[1]["translated_text"], "đột nhiên anh ấy")
        self.assertEqual(entries[2]["translated_text"], "ở lại nhà.")
        self.assertEqual(entries[3]["translated_text"], "Thua cuộc")
        self.assertEqual(entries[4]["translated_text"], "thua cuộc.")


if __name__ == "__main__":
    unittest.main()
