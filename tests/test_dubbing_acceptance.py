"""Offline black-box acceptance tests for the upgraded dubbing pipeline."""

from __future__ import annotations

import asyncio
import json
import sys
import tempfile
import unittest
import wave
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np

ROOT_DIR = Path(__file__).resolve().parents[1]
APP_DIR = ROOT_DIR / "app"
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))
if str(APP_DIR) not in sys.path:
    sys.path.insert(0, str(APP_DIR))

import local_engine
from core import pipeline
from services import dubbing_context, translator, tts


SAMPLE_CHINESE_SRT = """\
00:00:04,660 --> 00:00:05,940
这些菜太客气了吧

2
00:00:05,940 --> 00:00:07,100
去给我炒两个菜

3
00:00:07,570 --> 00:00:09,210
菜喝点都是自己兄弟

4
00:00:09,210 --> 00:00:10,650
Number白菜

5
00:00:27,500 --> 00:00:28,420
我还没吃辣

6
00:00:29,020 --> 00:00:29,860
生瓜蛋呢

7
00:00:29,860 --> 00:00:30,540
7点10

8
00:00:30,940 --> 00:00:47,570
一共你订东西

9
00:00:47,570 --> 00:00:48,970
谁来给我还费多少

10
00:00:48,970 --> 00:00:50,010
东东东东东

11
00:00:51,010 --> 00:00:52,170
这些菜有问题啊

12
00:00:52,170 --> 00:00:54,250
我好不容易炒一次菜

13
00:00:54,250 --> 00:00:55,770
你却让我输的

14
00:00:55,770 --> 00:00:57,490
这么彻底
"""

# Natural Vietnamese lines keyed by cue ID for deterministic mocked LLM responses.
MOCK_VI_TRANSLATIONS: dict[int, str] = {
    1: "Làm nhiều món thế, khách sáo quá rồi đấy.",
    2: "Vào xào cho tôi thêm hai món nữa đi.",
    3: "Uống đi nào, toàn anh em với nhau cả mà.",
    4: "Cải thảo đây.",
    5: "Tôi còn chưa ăn được cơ mà.",
    6: "Dưa non đâu rồi?",
    7: "Ăn một miếng đi.",
    8: "Tổng cộng cậu hết bao nhiêu tiền?",
    9: "Ai trả hộ tôi hết từng này thế?",
    11: "Mấy món này có vấn đề rồi à?",
    12: "Khó khăn lắm tôi mới nấu một bữa.",
    13: "Mà cậu lại khiến tôi thua",
    14: "thảm hại thế này.",
}


def _extract_json_payload_after_data_marker(prompt: str) -> list[dict]:
    marker = "DỮ LIỆU:"
    idx = prompt.find(marker)
    if idx < 0:
        return []
    tail = prompt[idx + len(marker):].strip()
    start = tail.find("[")
    if start < 0:
        return []
    depth = 0
    in_str = False
    esc = False
    for pos in range(start, len(tail)):
        ch = tail[pos]
        if in_str:
            if esc:
                esc = False
            elif ch == "\\":
                esc = True
            elif ch == '"':
                in_str = False
        else:
            if ch == '"':
                in_str = True
            elif ch == "[":
                depth += 1
            elif ch == "]":
                depth -= 1
                if depth == 0:
                    return json.loads(tail[start : pos + 1])
    return []


def _write_stereo_44k_wav(path: Path, duration_sec: float, amplitude: int = 8000) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    frames = max(1, int(round(duration_sec * 44100)))
    if amplitude == 0:
        pcm = np.zeros((frames, 2), dtype="<i2")
    else:
        t = np.arange(frames, dtype=np.float32) / 44100.0
        tone = (amplitude * np.sin(2.0 * np.pi * 440.0 * t)).astype("<i2")
        pcm = np.column_stack([tone, tone])
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(44100)
        wf.writeframes(pcm.tobytes())


class DubbingAcceptanceTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)

        self._saved_translator = {
            name: getattr(translator, name)
            for name in (
                "API_KEY",
                "OAUTH_CREDENTIALS",
                "client",
                "SOURCE_LANGUAGE",
                "TARGET_LANGUAGE",
                "TRANSLATION_TONE",
                "DUBBING_LENGTH_SYNC",
                "GLOSSARY_TEXT",
                "STORY_BRIEF",
                "LAST_STORY_BRIEF",
                "DETECTED_GENRE",
                "LAST_DETECTED_GENRE",
                "VIDEO_TITLE",
                "PROGRESS_CALLBACK",
                "JOB_NAME",
                "INPUT_SRT",
                "OUTPUT_SRT",
                "CHECKPOINT_FILE",
                "DEBUG_FILE",
            )
            if hasattr(translator, name)
        }
        self._saved_disabled_models = set(translator.DISABLED_MODELS)
        self._saved_tts = {
            name: getattr(tts, name)
            for name in (
                "INPUT_SRT",
                "VIDEO_FILE",
                "TTS_FOLDER",
                "OUTPUT_AUDIO",
                "MANIFEST_FILE",
                "VOICE",
                "SECONDARY_VOICE",
                "TTS_PROVIDER",
                "BASE_TTS_SPEED",
                "VOICE_PITCH_SEMITONES",
                "TTS_PRONUNCIATION_DICT",
                "CHARACTER_VOICE_MAP",
            )
            if hasattr(tts, name)
        }
        self.addCleanup(self._restore_module_globals)

    def _restore_module_globals(self):
        for name, val in self._saved_translator.items():
            setattr(translator, name, val)
        translator.DISABLED_MODELS.clear()
        translator.DISABLED_MODELS.update(self._saved_disabled_models)
        for name, val in self._saved_tts.items():
            setattr(tts, name, val)

    def _make_fake_gemini_client(self, *, glossary_calls: list, translation_batches: list, qa_calls: list):
        def fake_generate_content(*, model, contents, config=None):
            del model, config
            prompt = str(contents)
            if '"story_brief"' in prompt and '"entries"' in prompt:
                glossary_calls.append(prompt)
                payload = {
                    "genre": "comedy",
                    "story_brief": "Hai anh em ăn uống, nấu nướng và trêu chọc nhau.",
                    "entries": [{"source": "白菜", "target": "cải thảo", "type": "term"}],
                }
                return SimpleNamespace(text=json.dumps(payload, ensure_ascii=False))

            if '"polished"' in prompt:
                rows = _extract_json_payload_after_data_marker(prompt)
                qa_calls.append(rows)
                # Simulate QA keeping natural lines and refining premature period if present
                polished = []
                for row in rows:
                    sid = int(row["id"])
                    txt = MOCK_VI_TRANSLATIONS.get(sid, str(row.get("draft") or ""))
                    polished.append({"id": sid, "text": txt})
                return SimpleNamespace(text=json.dumps({"polished": polished}, ensure_ascii=False))

            rows = _extract_json_payload_after_data_marker(prompt)
            translation_batches.append(rows)
            translations = []
            for row in rows:
                sid = int(row["id"])
                # Deliberately inject a premature period on split start cue 13 if QA/continuity runs
                txt = MOCK_VI_TRANSLATIONS.get(sid, f"Câu {sid}")
                if sid == 13:
                    txt = "Mà cậu lại khiến tôi thua."
                if sid == 14:
                    txt = "Thua thảm hại thế này."
                translations.append({
                    "id": sid,
                    "text": txt,
                    "speaker": "male",
                    "speaker_name": "Tôi",
                })
            return SimpleNamespace(text=json.dumps({"translations": translations}, ensure_ascii=False))

        return SimpleNamespace(models=SimpleNamespace(generate_content=fake_generate_content))

    def test_pipeline_translate_srt_14_line_sample_and_auto_glossary_gate(self):
        job_dir = self.root / "job_accept"
        job_dir.mkdir(parents=True, exist_ok=True)
        chinese_srt = job_dir / "chinese.srt"
        vietnamese_srt = job_dir / "vietnamese.srt"
        checkpoint_path = job_dir / "translation_checkpoint.json"
        debug_path = job_dir / "translation_debug.json"
        chinese_srt.write_text(SAMPLE_CHINESE_SRT, encoding="utf-8")

        glossary_calls: list[str] = []
        translation_batches: list[list[dict]] = []
        qa_calls: list[list[dict]] = []
        fake_client = self._make_fake_gemini_client(
            glossary_calls=glossary_calls,
            translation_batches=translation_batches,
            qa_calls=qa_calls,
        )

        translator.API_KEY = "test-api-key"
        translator.OAUTH_CREDENTIALS = None
        translator.DISABLED_MODELS.clear()

        with patch.object(translator, "client", fake_client), \
             patch.object(translator, "_is_offline_mode", return_value=False), \
             patch.object(translator, "_is_model_exhausted", return_value=False), \
             patch.object(translator, "_get_groq_api_key", return_value=""):
            pipeline.translate_srt(
                "job_accept",
                chinese_srt,
                vietnamese_srt,
                checkpoint_path,
                debug_path,
                force=True,
                source_language="zh",
                target_language="vi",
                translation_tone="faithful",
                auto_glossary=True,
                dubbing_length_sync=True,
            )

        self.assertEqual(len(glossary_calls), 1, "auto_glossary=True on 14 cues must invoke extract_auto_glossary")
        self.assertTrue(vietnamese_srt.is_file())
        self.assertTrue(debug_path.is_file())

        vi_cues = translator.read_srt(str(vietnamese_srt))
        self.assertEqual(len(vi_cues), 14)
        self.assertEqual([c["id"] for c in vi_cues], list(range(1, 15)))

        # SFX cue 10 must be resolved deterministically without sending it to LLM batch
        sent_ids = {int(item["id"]) for batch in translation_batches for item in batch}
        self.assertNotIn(10, sent_ids)
        self.assertEqual(vi_cues[9]["text"], "[Tiếng động]")

        # Split cues 13-14 must flow continuously without premature period or duplicate word
        self.assertFalse(vi_cues[12]["text"].endswith("."))
        self.assertFalse(vi_cues[13]["text"].lower().startswith("thua "))

        debug_entries = json.loads(debug_path.read_text(encoding="utf-8"))
        self.assertEqual(len(debug_entries), 14)
        for entry in debug_entries:
            self.assertIn("group_id", entry)
            self.assertIn("is_sfx", entry)
            self.assertIn("asr_signals", entry)

        by_id = {int(e["id"]): e for e in debug_entries}
        self.assertTrue(by_id[10]["is_sfx"])
        self.assertIn("mixed_script_artifact", by_id[4]["asr_signals"])
        self.assertIn("numeric_homophone_candidate", by_id[7]["asr_signals"])
        self.assertIn("abnormal_duration_span", by_id[8]["asr_signals"])
        self.assertIn("incomplete_clause_tail", by_id[13]["asr_signals"])
        self.assertEqual(by_id[13]["group_id"], by_id[14]["group_id"])
        self.assertEqual(by_id[13]["group_role"], "start")
        self.assertEqual(by_id[14]["group_role"], "end")

        # Now verify auto_glossary=False skips glossary extraction
        glossary_calls.clear()
        translation_batches.clear()
        qa_calls.clear()
        with patch.object(translator, "client", fake_client), \
             patch.object(translator, "_is_offline_mode", return_value=False), \
             patch.object(translator, "_is_model_exhausted", return_value=False), \
             patch.object(translator, "_get_groq_api_key", return_value=""):
            pipeline.translate_srt(
                "job_accept_no_glossary",
                chinese_srt,
                vietnamese_srt,
                checkpoint_path,
                debug_path,
                force=True,
                source_language="zh",
                target_language="vi",
                translation_tone="faithful",
                auto_glossary=False,
                dubbing_length_sync=True,
            )
        self.assertEqual(glossary_calls, [], "auto_glossary=False must NOT invoke extract_auto_glossary")

    def test_local_engine_timestampless_subtitle_translation_executes_cleanly(self):
        body = local_engine.ManualSubtitleTranslationRequest(
            lines=[
                local_engine.ManualSubtitleTranslationLine(id=1, text="你却让我输的"),
                local_engine.ManualSubtitleTranslationLine(id=2, text="这么彻底"),
                local_engine.ManualSubtitleTranslationLine(id=3, text="Number白菜"),
            ],
            source_language="zh",
            target_language="vi",
            translation_tone="faithful",
        )
        glossary_calls: list[str] = []
        translation_batches: list[list[dict]] = []
        qa_calls: list[list[dict]] = []
        fake_client = self._make_fake_gemini_client(
            glossary_calls=glossary_calls,
            translation_batches=translation_batches,
            qa_calls=qa_calls,
        )

        # Verify dubbing_context + build_prompt handle timestamp-less items directly
        raw_items = [{"id": line.id, "text": line.text} for line in body.lines]
        grouped = dubbing_context.analyze_and_group_cues(raw_items, target_language="vi")
        self.assertIsNone(grouped[0]["duration_sec"])
        self.assertIsNone(grouped[0]["target_syllables"])
        self.assertEqual(grouped[0]["group_id"], grouped[1]["group_id"])
        prompt = translator.build_prompt(grouped, "", source_language="zh", target_language="vi")
        self.assertIn("你却让我输的", prompt)

        translator.API_KEY = "test-api-key"
        translator.OAUTH_CREDENTIALS = None
        translator.DISABLED_MODELS.clear()

        with patch.object(translator, "client", fake_client), \
             patch.object(translator, "_is_offline_mode", return_value=False), \
             patch.object(translator, "_is_model_exhausted", return_value=False), \
             patch.object(translator, "_get_groq_api_key", return_value=""):
            resp = asyncio.run(local_engine.translate_manual_subtitle_lines(body, _="ok"))

        self.assertEqual(len(resp["translations"]), 3)
        self.assertEqual([item["id"] for item in resp["translations"]], [1, 2, 3])
        self.assertTrue(all(str(item["text"]).strip() for item in resp["translations"]))

    def test_tts_silent_sfx_and_coalesced_split_sentence_timeline(self):
        job_dir = self.root / "job_tts"
        tts_dir = job_dir / "tts"
        tts_dir.mkdir(parents=True, exist_ok=True)
        chinese_srt = job_dir / "chinese.srt"
        vietnamese_srt = job_dir / "vietnamese.srt"
        checkpoint_path = job_dir / "translation_checkpoint.json"
        debug_path = job_dir / "translation_debug.json"
        manifest_path = job_dir / "tts_manifest.json"
        voice_path = job_dir / "voice.wav"
        chinese_srt.write_text(SAMPLE_CHINESE_SRT, encoding="utf-8")

        glossary_calls: list[str] = []
        translation_batches: list[list[dict]] = []
        qa_calls: list[list[dict]] = []
        fake_client = self._make_fake_gemini_client(
            glossary_calls=glossary_calls,
            translation_batches=translation_batches,
            qa_calls=qa_calls,
        )

        translator.API_KEY = "test-api-key"
        translator.OAUTH_CREDENTIALS = None
        translator.DISABLED_MODELS.clear()

        with patch.object(translator, "client", fake_client), \
             patch.object(translator, "_is_offline_mode", return_value=False), \
             patch.object(translator, "_is_model_exhausted", return_value=False), \
             patch.object(translator, "_get_groq_api_key", return_value=""):
            pipeline.translate_srt(
                "job_tts",
                chinese_srt,
                vietnamese_srt,
                checkpoint_path,
                debug_path,
                force=True,
                source_language="zh",
                target_language="vi",
                translation_tone="faithful",
                auto_glossary=True,
                dubbing_length_sync=True,
            )

        subtitles = tts.read_srt(str(vietnamese_srt))
        synthesized_calls: list[str] = []

        def fake_generate_tts(text, out_path, voice_override=None):
            del voice_override
            synthesized_calls.append(text)
            # Longer audio when coalesced cues 13+14 are joined together (> 1.52s cue-13 slot)
            dur = 2.5 if "thảm hại" in text.lower() and "khiến tôi thua" in text.lower() else 0.75
            _write_stereo_44k_wav(Path(out_path), dur, amplitude=9000)

        def fake_fit_audio(raw_wav, fitted_wav, target_seconds, max_slot_seconds=None, pitch_override=None):
            del target_seconds, pitch_override
            with wave.open(str(raw_wav), "rb") as wf:
                raw_dur = wf.getnframes() / float(wf.getframerate())
            final_dur = min(raw_dur, max_slot_seconds) if max_slot_seconds is not None else raw_dur
            amp = 0 if raw_dur <= 0.15 else 9000
            _write_stereo_44k_wav(Path(fitted_wav), final_dur, amplitude=amp)
            return {
                "original_duration": raw_dur,
                "final_duration": final_dur,
                "speed": 1.0,
                "overflow_seconds": 0.0,
            }

        tts.INPUT_SRT = str(vietnamese_srt)
        tts.VIDEO_FILE = ""
        tts.TTS_FOLDER = str(tts_dir)
        tts.OUTPUT_AUDIO = str(voice_path)
        tts.MANIFEST_FILE = str(manifest_path)
        tts.VOICE = "vi-VN-NamMinhNeural"
        tts.SECONDARY_VOICE = None
        tts.TTS_PROVIDER = "edge"
        tts.BASE_TTS_SPEED = 1.0
        tts.VOICE_PITCH_SEMITONES = 0.0
        tts.TTS_PRONUNCIATION_DICT = ""
        tts.CHARACTER_VOICE_MAP = None

        with patch.object(tts, "_parallel_onnx_enabled", return_value=False), \
             patch.object(tts, "_effective_tts_provider", return_value="edge"), \
             patch.object(tts, "generate_tts", side_effect=fake_generate_tts), \
             patch.object(tts, "fit_audio", side_effect=fake_fit_audio):
            manifest = tts.create_tts_clips(subtitles, reuse_fitted=False)

        self.assertEqual(len(manifest), 14)
        # Cue 10 ("[Tiếng động]") and coalesced cue 14 must NOT be sent to generate_tts
        self.assertFalse(any("Tiếng động" in t for t in synthesized_calls))
        self.assertEqual(len(synthesized_calls), 12)
        self.assertTrue(manifest[13].get("coalesced_silent"))
        self.assertGreater(manifest[12]["final_audio_duration"], 2.0)

        out_path = tts.build_voice_timeline(manifest, total_duration_ms=59000)
        self.assertTrue(Path(out_path).is_file())

        with wave.open(str(out_path), "rb") as wf:
            self.assertEqual(wf.getnchannels(), 2)
            self.assertEqual(wf.getframerate(), 44100)
            pcm = np.frombuffer(wf.readframes(wf.getnframes()), dtype="<i2").reshape(-1, 2)

        # SFX window (cue 10: 48.97s -> 50.01s) must be silent
        sfx_slice = pcm[int(49.00 * 44100) : int(49.95 * 44100)]
        self.assertEqual(int(np.max(np.abs(sfx_slice))), 0)

        # Coalesced split sentence (cues 13-14: 54.25s -> 57.49s) must remain unclipped past cue 13's 55.77s end
        cont_slice = pcm[int(55.90 * 44100) : int(56.40 * 44100)]
        self.assertGreater(int(np.max(np.abs(cont_slice))), 1000)


if __name__ == "__main__":
    unittest.main()
