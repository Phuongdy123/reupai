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


class DubbingTranslationPipelineTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)

    def test_faithful_tone_and_build_prompt_with_and_without_timestamps(self):
        self.assertNotIn("NHƯ GOOGLE DỊCH", translator.TONE_PRESET_PROMPTS["faithful"])

        # 1. With timestamps via analyze_and_group_cues
        raw_cues = [
            {
                "id": 1,
                "start": "00:00:01,000",
                "end": "00:00:02,000",
                "text": "你却让我输的",
            },
            {
                "id": 2,
                "start": "00:00:02,050",
                "end": "00:00:03,550",
                "text": "这么彻底",
            },
            {
                "id": 3,
                "start": "00:00:04,000",
                "end": "00:00:05,000",
                "text": "Number白菜",
            },
        ]
        analyzed = dubbing_context.analyze_and_group_cues(raw_cues, target_language="vi")
        prompt_ts = translator.build_prompt(analyzed, source_language="zh", target_language="vi")

        for anchor in (
            "SÁT NGHĨA CHUẨN 100%",
            "KHÔNG phóng tác",
            "仙女下凡",
            "Cutting a dough",
            "白菜=cải thảo",
            "生瓜蛋/生瓜蛋子=dưa non/dưa sống",
            '"speaker"',
            "xưng hô",
        ):
            self.assertIn(anchor, prompt_ts)

        self.assertIn('"duration_sec"', prompt_ts)
        self.assertIn('"target_syllables"', prompt_ts)
        self.assertIn('"full_utterance"', prompt_ts)
        self.assertIn('"mixed_script_artifact"', prompt_ts)

        # 2. Without timestamps (e.g. Local Engine preview)
        no_ts_cues = [
            {"id": 1, "text": "你却让我输的"},
            {"id": 2, "text": "这么彻底"},
        ]
        analyzed_no_ts = dubbing_context.analyze_and_group_cues(no_ts_cues, target_language="vi")
        prompt_no_ts = translator.build_prompt(analyzed_no_ts, source_language="zh", target_language="vi")
        self.assertNotIn('"duration_sec"', prompt_no_ts)
        self.assertNotIn('"target_syllables"', prompt_no_ts)
        self.assertIn('"full_utterance"', prompt_no_ts)

    def test_validate_translations_allows_optional_repaired_source(self):
        batch = [{"id": 1, "text": "Number白菜"}]
        translator.validate_translations(
            [
                {
                    "id": 1,
                    "text": "Cải thảo đây.",
                    "speaker": "male",
                    "speaker_name": "Tôi",
                    "suspect_asr": True,
                    "repaired_source": "拿盘白菜",
                }
            ],
            batch,
        )

    def test_translate_all_sfx_isolation_group_batching_qa_and_metadata(self):
        subtitles = [
            {"id": 1, "start": "00:00:01,000", "end": "00:00:02,000", "text": "这些菜太客气了吧"},
            {"id": 2, "start": "00:00:02,100", "end": "00:00:03,000", "text": "东东东东东"},
            {"id": 3, "start": "00:00:03,100", "end": "00:00:04,100", "text": "你却让我输的"},
            {"id": 4, "start": "00:00:04,120", "end": "00:00:05,200", "text": "这么彻底"},
            {"id": 5, "start": "00:00:05,800", "end": "00:00:07,000", "text": "Number白菜"},
        ]
        ckpt_path = self.root / "ckpt.json"
        out_srt = self.root / "vietnamese.srt"
        seen_batches: list[list[int]] = []
        qa_calls: list[list[dict]] = []

        def fake_translate_batch(batch, *args, **kwargs):
            seen_batches.append([int(x["id"]) for x in batch])
            mapping = {
                1: {"id": 1, "text": "Mấy món này khách sáo quá.", "speaker": "male", "speaker_name": "Anh bạn"},
                3: {"id": 3, "text": "Mà cậu lại khiến tôi thua cuộc.", "speaker": "male", "speaker_name": "Tôi"},
                4: {"id": 4, "text": "Thua cuộc thảm hại thế này.", "speaker": "male", "speaker_name": "Tôi"},
                5: {
                    "id": 5,
                    "text": "Cải thảo đây.",
                    "speaker": "male",
                    "speaker_name": "Tôi",
                    "suspect_asr": True,
                    "repaired_source": "拿盘白菜",
                },
            }
            return [mapping[int(x["id"])] for x in batch]

        def fake_qa_llm(qa_prompt, translation_model=None):
            marker = "DỮ LIỆU:\n"
            tail = qa_prompt.split(marker, 1)[1].split("\n\nOUTPUT JSON:", 1)[0]
            rows = json.loads(tail)
            qa_calls.append(rows)
            return json.dumps(
                {
                    "polished": [
                        {"id": 1, "text": "Làm nhiều món thế, khách sáo quá."},
                        {"id": 3, "text": "Mà cậu lại khiến tôi thua"},
                        {"id": 4, "text": "thảm hại thế này."},
                        {"id": 5, "text": "Cải thảo đây nè."},
                    ]
                },
                ensure_ascii=False,
            )

        with patch.object(translator, "CHECKPOINT_FILE", str(ckpt_path)), \
             patch.object(translator, "OUTPUT_SRT", str(out_srt)), \
             patch.object(translator, "BATCH_SIZE", 2), \
             patch.object(translator, "_is_offline_mode", return_value=False), \
             patch.object(translator, "OAUTH_CREDENTIALS", object()), \
             patch.object(translator, "translate_batch", side_effect=fake_translate_batch), \
             patch.object(translator, "_call_qa_llm", side_effect=fake_qa_llm):
            res_vi = translator.translate_all(subtitles, source_hash="h_vi", target_language="vi")

        self.assertEqual(len(res_vi), 5)
        # SFX cue 2 was isolated deterministically and never sent to translate_batch
        all_sent = [cid for b in seen_batches for cid in b]
        self.assertNotIn(2, all_sent)
        self.assertEqual(res_vi[1]["translated_text"], "[Tiếng động]")
        self.assertTrue(res_vi[1]["is_sfx"])
        self.assertEqual(res_vi[1]["speaker"], "")
        self.assertEqual(res_vi[1]["speaker_name"], "")

        # With BATCH_SIZE=2 and dialogue IDs [1, 3, 4, 5] where [3,4] share group_id:
        # Batch 1 cannot append [3,4] (1+2 > 2), so batches must be [[1], [3, 4], [5]]!
        self.assertEqual(seen_batches, [[1], [3, 4], [5]])

        # Short dialogue (<= 50 non-SFX cues) sent all 4 non-SFX cues to QA
        self.assertEqual(len(qa_calls), 1)
        self.assertEqual([r["id"] for r in qa_calls[0]], [1, 3, 4, 5])

        # Metadata persisted cleanly
        self.assertEqual(res_vi[2]["group_id"], res_vi[3]["group_id"])
        self.assertEqual(res_vi[2]["group_role"], "start")
        self.assertEqual(res_vi[3]["group_role"], "end")
        self.assertIn("mixed_script_artifact", res_vi[4]["asr_signals"])
        self.assertEqual(res_vi[4]["repaired_source"], "拿盘白菜")
        self.assertEqual(res_vi[2]["translated_text"], "Mà cậu lại khiến tôi thua")
        self.assertEqual(res_vi[3]["translated_text"], "thảm hại thế này.")

        # Non-vi target emits "[SFX]"
        with patch.object(translator, "CHECKPOINT_FILE", str(self.root / "ckpt_en.json")), \
             patch.object(translator, "OUTPUT_SRT", str(out_srt)), \
             patch.object(translator, "_is_offline_mode", return_value=True), \
             patch.object(translator, "translate_batch", side_effect=fake_translate_batch):
            res_en = translator.translate_all(subtitles, source_hash="h_en", target_language="en")
        self.assertEqual(res_en[1]["translated_text"], "[SFX]")

    def test_translate_all_auto_context_guard_and_restores_globals(self):
        subtitles = [
            {"id": 1, "start": "00:00:00,000", "end": "00:00:01,000", "text": "师父好"},
            {"id": 2, "start": "00:00:01,000", "end": "00:00:02,000", "text": "去炒菜"},
            {"id": 3, "start": "00:00:02,000", "end": "00:00:03,000", "text": "快点来"},
            {"id": 4, "start": "00:00:03,000", "end": "00:00:04,000", "text": "好的"},
        ]
        captured_briefs: list[str] = []

        def fake_extract(*args, **kwargs):
            translator.LAST_STORY_BRIEF = "Ngôi 1 tôi - cậu."
            translator.LAST_DETECTED_GENRE = "campus_daily"
            return [{"source": "师父", "target": "Sư phụ", "type": "title"}]

        def fake_batch(batch, *args, **kwargs):
            captured_briefs.append(translator.STORY_BRIEF)
            return [{"id": x["id"], "text": f"Dịch {x['id']}"} for x in batch]

        with patch.object(translator, "CHECKPOINT_FILE", str(self.root / "ckpt_ctx.json")), \
             patch.object(translator, "OUTPUT_SRT", str(self.root / "out_ctx.srt")), \
             patch.object(translator, "STORY_BRIEF", ""), \
             patch.object(translator, "LAST_STORY_BRIEF", "orig_last"), \
             patch.object(translator, "DETECTED_GENRE", ""), \
             patch.object(translator, "LAST_DETECTED_GENRE", "orig_genre"), \
             patch.object(translator, "GLOSSARY_TEXT", "user = giữ nguyên"), \
             patch.object(translator, "_is_offline_mode", return_value=False), \
             patch.object(translator, "OAUTH_CREDENTIALS", object()), \
             patch.object(translator, "extract_auto_glossary", side_effect=fake_extract) as mock_ext, \
             patch.object(translator, "translate_batch", side_effect=fake_batch), \
             patch.object(translator, "_qa_polish_suspect_lines", return_value=0):
            translator.translate_all(subtitles, source_hash="ctx_off", auto_context=False)
            self.assertEqual(mock_ext.call_count, 0)
            self.assertEqual(captured_briefs[-1], "")

            with patch.object(translator, "CHECKPOINT_FILE", str(self.root / "ckpt_ctx_on.json")):
                translator.translate_all(subtitles, source_hash="ctx_on", auto_context=True)
            self.assertEqual(mock_ext.call_count, 1)
            self.assertEqual(captured_briefs[-1], "Ngôi 1 tôi - cậu.")

            # Globals must be cleanly restored after translate_all returns
            self.assertEqual(translator.STORY_BRIEF, "")
            self.assertEqual(translator.LAST_STORY_BRIEF, "orig_last")
            self.assertEqual(translator.DETECTED_GENRE, "")
            self.assertEqual(translator.LAST_DETECTED_GENRE, "orig_genre")
            self.assertEqual(translator.GLOSSARY_TEXT, "user = giữ nguyên")

    def test_checkpoint_resume_preserves_full_list_grouping(self):
        subtitles = [
            {"id": 1, "start": "00:00:00,000", "end": "00:00:01,000", "text": "你好。"},
            {"id": 2, "start": "00:00:01,100", "end": "00:00:02,000", "text": "你却让我输的"},
            {"id": 3, "start": "00:00:02,050", "end": "00:00:03,000", "text": "这么彻底"},
        ]
        ckpt_path = self.root / "resume_ckpt.json"
        with patch.object(translator, "CHECKPOINT_FILE", str(ckpt_path)):
            translator.save_checkpoint(
                [
                    {
                        "id": 1,
                        "start": subtitles[0]["start"],
                        "end": subtitles[0]["end"],
                        "original_text": subtitles[0]["text"],
                        "translated_text": "Xin chào.",
                    },
                    {
                        "id": 2,
                        "start": subtitles[1]["start"],
                        "end": subtitles[1]["end"],
                        "original_text": subtitles[1]["text"],
                        "translated_text": "Mà cậu lại khiến tôi thua.",
                    },
                ],
                "h_resume",
                target_language="vi",
            )

            seen_remaining: list[dict] = []

            def fake_batch(batch, *args, **kwargs):
                seen_remaining.extend(batch)
                return [{"id": 3, "text": "Thảm hại thế này."}]

            with patch.object(translator, "OUTPUT_SRT", str(self.root / "res.srt")), \
                 patch.object(translator, "_is_offline_mode", return_value=True), \
                 patch.object(translator, "translate_batch", side_effect=fake_batch):
                res = translator.translate_all(subtitles, source_hash="h_resume", target_language="vi")

        self.assertEqual([c["id"] for c in seen_remaining], [3])
        # Even though cue 2 was from checkpoint, cue 3 still received group_role="end" and same group_id!
        self.assertEqual(res[1]["group_id"], res[2]["group_id"])
        self.assertEqual(res[1]["group_role"], "start")
        self.assertEqual(res[2]["group_role"], "end")
        # Continuity polish removed premature period on cue 2 and lowercased cue 3
        self.assertEqual(res[1]["translated_text"], "Mà cậu lại khiến tôi thua")
        self.assertEqual(res[2]["translated_text"], "thảm hại thế này.")

    def test_checkpoint_smart_partial_recovery_without_timestamps(self):
        ckpt_path = self.root / "smart_no_ts_ckpt.json"
        out_srt = self.root / "smart_no_ts.srt"
        with patch.object(translator, "CHECKPOINT_FILE", str(ckpt_path)):
            translator.save_checkpoint(
                [
                    {
                        "id": 1,
                        "start": "00:00:00,000",
                        "end": "00:00:01,000",
                        "original_text": "你好。",
                        "translated_text": "Xin chào.",
                    }
                ],
                "old_hash_no_ts",
                target_language="vi",
            )
            subs_no_ts = [
                {"id": 1, "text": "你好。"},
                {"id": 2, "text": "你却让我输的"},
                {"id": 3, "text": "这么彻底"},
            ]
            seen_batches: list[list[int]] = []

            def fake_batch(batch, *args, **kwargs):
                seen_batches.append([int(x["id"]) for x in batch])
                return [
                    {"id": 2, "text": "Mà cậu lại khiến tôi thua"},
                    {"id": 3, "text": "thảm hại thế này."},
                ]

            with patch.object(translator, "OUTPUT_SRT", str(out_srt)), \
                 patch.object(translator, "_is_offline_mode", return_value=True), \
                 patch.object(translator, "translate_batch", side_effect=fake_batch):
                res = translator.translate_all(subs_no_ts, source_hash="new_hash_no_ts", target_language="vi")

            translator.save_srt(res, str(out_srt))

        self.assertEqual(seen_batches, [[2, 3]])
        self.assertEqual(len(res), 3)
        self.assertEqual(res[0]["translated_text"], "Xin chào.")
        self.assertEqual(res[0]["start"], "")
        self.assertEqual(res[0]["end"], "")
        self.assertTrue(out_srt.is_file())

    def test_qa_chunks_long_dialogue_without_splitting_group_id(self):
        # 55 cues (> 50), with 45 cues flagged as split groups / suspect_asr so QA chunks near 40
        translated = []
        gid = 1
        cid = 1
        for pair_idx in range(22):  # 22 * 2 = 44 split cues
            translated.append({
                "id": cid,
                "original_text": "你却让我输的",
                "translated_text": f"Mà cậu khiến tôi thua {pair_idx}",
                "group_id": gid,
                "group_role": "start",
                "is_sfx": False,
                "asr_signals": ["incomplete_clause_tail"],
            })
            cid += 1
            translated.append({
                "id": cid,
                "original_text": "这么彻底",
                "translated_text": f"thảm hại thế này {pair_idx}.",
                "group_id": gid,
                "group_role": "end",
                "is_sfx": False,
                "asr_signals": [],
            })
            cid += 1
            gid += 1
        for _ in range(11):  # +11 clean solo cues -> total 55 (> 50)
            translated.append({
                "id": cid,
                "original_text": "好的。",
                "translated_text": "Được thôi.",
                "group_id": gid,
                "group_role": "solo",
                "is_sfx": False,
                "asr_signals": [],
            })
            cid += 1
            gid += 1

        qa_chunks_seen: list[list[int]] = []

        def fake_qa_llm(qa_prompt, translation_model=None):
            marker = "DỮ LIỆU:\n"
            tail = qa_prompt.split(marker, 1)[1].split("\n\nOUTPUT JSON:", 1)[0]
            rows = json.loads(tail)
            qa_chunks_seen.append([r["group_id"] for r in rows])
            return json.dumps({"polished": []}, ensure_ascii=False)

        with patch.object(translator, "_is_offline_mode", return_value=False), \
             patch.object(translator, "OAUTH_CREDENTIALS", object()), \
             patch.object(translator, "_call_qa_llm", side_effect=fake_qa_llm):
            translator._qa_polish_suspect_lines(translated, target_language="vi")

        self.assertEqual(len(qa_chunks_seen), 2)
        self.assertEqual(len(qa_chunks_seen[0]), 40)
        self.assertEqual(len(qa_chunks_seen[1]), 4)
        # No group_id spans both chunks
        self.assertTrue(set(qa_chunks_seen[0]).isdisjoint(set(qa_chunks_seen[1])))

    def test_pipeline_translate_srt_writes_debug_json_metadata(self):
        src_srt = self.root / "chinese.srt"
        out_srt = self.root / "vietnamese.srt"
        ckpt = self.root / "ckpt.json"
        dbg = self.root / "translation_debug.json"
        transcriber.save_srt(
            [
                {"start": 0.0, "end": 1.0, "text": "东东东东东"},
                {"start": 1.1, "end": 2.0, "text": "你却让我输的"},
                {"start": 2.05, "end": 3.0, "text": "这么彻底"},
                {"start": 3.6, "end": 4.6, "text": "Number白菜"},
            ],
            str(src_srt),
        )

        def fake_batch(batch, *args, **kwargs):
            out = {
                2: {"id": 2, "text": "Mà cậu lại khiến tôi thua"},
                3: {"id": 3, "text": "thảm hại thế này."},
                4: {"id": 4, "text": "Cải thảo đây.", "suspect_asr": True, "repaired_source": "拿盘白菜"},
            }
            return [out[int(x["id"])] for x in batch]

        with patch.object(translator, "_is_offline_mode", return_value=True), \
             patch.object(translator, "translate_batch", side_effect=fake_batch):
            pipeline.translate_srt(
                "job_m2_integ",
                src_srt,
                out_srt,
                ckpt,
                dbg,
                force=True,
                auto_glossary=False,
            )

        self.assertTrue(out_srt.is_file())
        self.assertTrue(dbg.is_file())
        debug_rows = json.loads(dbg.read_text(encoding="utf-8"))
        self.assertEqual(len(debug_rows), 4)
        self.assertTrue(debug_rows[0]["is_sfx"])
        self.assertEqual(debug_rows[0]["translated_text"], "[Tiếng động]")
        self.assertEqual(debug_rows[1]["group_id"], debug_rows[2]["group_id"])
        self.assertEqual(debug_rows[1]["group_role"], "start")
        self.assertEqual(debug_rows[2]["group_role"], "end")
        self.assertIn("mixed_script_artifact", debug_rows[3]["asr_signals"])
        self.assertEqual(debug_rows[3]["repaired_source"], "拿盘白菜")

    def test_tts_prepare_spoken_text_and_sfx_plus_group_coalescing_and_timeline(self):
        self.assertEqual(tts.prepare_tts_spoken_text("[Tiếng động]"), "")
        self.assertEqual(tts.prepare_tts_spoken_text("(SFX)"), "")
        self.assertEqual(tts.prepare_tts_spoken_text("【音效】"), "")
        self.assertEqual(tts.prepare_tts_spoken_text("[music]"), "")
        self.assertEqual(
            tts.prepare_tts_spoken_text("(Tôi đi trước đây, lát quay lại nhé)"),
            "(Tôi đi trước đây, lát quay lại nhé)",
        )
        self.assertEqual(tts.prepare_tts_spoken_text("Xin chào 50%"), "Xin chào 50 phần trăm")

        job_dir = self.root / "tts_job"
        tts_dir = job_dir / "tts"
        tts_dir.mkdir(parents=True)
        manifest_path = job_dir / "tts_manifest.json"
        voice_wav = job_dir / "voice.wav"

        subtitles = [
            {"id": 1, "start": "00:00:00,000", "end": "00:00:00,800", "start_ms": 0, "end_ms": 800, "duration_ms": 800, "text": "[Tiếng động]"},
            {"id": 2, "start": "00:00:01,000", "end": "00:00:02,000", "start_ms": 1000, "end_ms": 2000, "duration_ms": 1000, "text": "Mà cậu lại khiến tôi thua"},
            {"id": 3, "start": "00:00:02,050", "end": "00:00:03,000", "start_ms": 2050, "end_ms": 3000, "duration_ms": 950, "text": "thảm hại thế này."},
            {"id": 4, "start": "00:00:03,500", "end": "00:00:04,500", "start_ms": 3500, "end_ms": 4500, "duration_ms": 1000, "text": "Được thôi."},
        ]
        debug_data = [
            {"id": 1, "translated_text": "[Tiếng động]", "group_id": 1, "group_role": "solo", "is_sfx": True},
            {"id": 2, "translated_text": "Mà cậu lại khiến tôi thua", "group_id": 2, "group_role": "start", "is_sfx": False},
            {"id": 3, "translated_text": "thảm hại thế này.", "group_id": 2, "group_role": "end", "is_sfx": False},
            {"id": 4, "translated_text": "Được thôi.", "group_id": 3, "group_role": "solo", "is_sfx": False},
        ]
        (job_dir / "translation_debug.json").write_text(json.dumps(debug_data, ensure_ascii=False), encoding="utf-8")

        # Seed stale fitted_wav for cue 1 (now SFX) and cue 2 (coalesced head) to prove reuse_fitted=True
        # overwrites stale speech on SFX cues and does NOT reuse stale fitted audio for coalesced head
        stale_raw_1 = tts_dir / "0001_raw_vieneu_truc_ly.wav"
        stale_fit_1 = tts_dir / "0001.wav"
        _write_pcm_tone(stale_raw_1, 1.2, freq=440.0)
        _write_pcm_tone(stale_fit_1, 1.2, freq=440.0)
        stale_raw_2 = tts_dir / "0002_raw_vieneu_truc_ly.wav"
        stale_fit_2 = tts_dir / "0002.wav"
        _write_pcm_tone(stale_raw_2, 1.8, freq=320.0)
        _write_pcm_tone(stale_fit_2, 0.5, freq=220.0)

        synthesized: list[tuple[str, str]] = []
        fit_calls: list[dict] = []

        def fake_generate_tts(text, output_path, engine=None, voice_override=None):
            synthesized.append((str(text), Path(output_path).name))
            # Cue 2+3 combined audio ~1.8s long
            dur = 1.8 if "thảm hại" in str(text) else 0.7
            _write_pcm_tone(Path(output_path), dur, freq=440.0)

        def fake_fit_audio(input_file, output_file, target_duration_seconds, max_slot_seconds=None, pitch_override=None):
            fit_calls.append({
                "in": Path(input_file).name,
                "out": Path(output_file).name,
                "tgt": target_duration_seconds,
                "max_slot": max_slot_seconds,
            })
            dur = tts.get_audio_duration(input_file)
            _write_pcm_tone(Path(output_file), dur, freq=440.0)
            return {
                "original_duration": dur,
                "final_duration": dur,
                "speed": 1.0,
                "overflow_seconds": max(0.0, dur - target_duration_seconds),
            }

        saved = {
            "TTS_FOLDER": tts.TTS_FOLDER,
            "MANIFEST_FILE": tts.MANIFEST_FILE,
            "OUTPUT_AUDIO": tts.OUTPUT_AUDIO,
            "VOICE": tts.VOICE,
            "SECONDARY_VOICE": tts.SECONDARY_VOICE,
            "TTS_PROVIDER": tts.TTS_PROVIDER,
        }
        try:
            tts.TTS_FOLDER = str(tts_dir)
            tts.MANIFEST_FILE = str(manifest_path)
            tts.OUTPUT_AUDIO = str(voice_wav)
            tts.VOICE = "Trúc Ly"
            tts.SECONDARY_VOICE = None
            tts.TTS_PROVIDER = "vieneu"

            # First verify stale reuse_fitted=True still re-fits coalesced head cue 2 with combined max_slot_seconds
            with patch.object(tts, "_parallel_onnx_enabled", return_value=False), \
                 patch.object(tts, "_effective_tts_provider", return_value="vieneu"), \
                 patch.object(tts, "generate_tts", side_effect=fake_generate_tts), \
                 patch.object(tts, "fit_audio", side_effect=fake_fit_audio):
                manifest_reuse = tts.create_tts_clips(subtitles, reuse_fitted=True)
            self.assertTrue(any(fc["out"] == "0002.wav" for fc in fit_calls))
            self.assertAlmostEqual(
                next(fc["max_slot"] for fc in fit_calls if fc["out"] == "0002.wav"),
                (3500 - 1000 - 40) / 1000.0,
                places=3,
            )
            self.assertTrue(manifest_reuse[2].get("coalesced_silent"))
            self.assertAlmostEqual(manifest_reuse[0]["final_audio_duration"], 0.1, places=2)
            for sfx_wav in (stale_raw_1, stale_fit_1):
                with wave.open(str(sfx_wav), "rb") as wf:
                    sfx_pcm = np.frombuffer(wf.readframes(wf.getnframes()), dtype="<i2")
                    self.assertEqual(int(np.max(np.abs(sfx_pcm))), 0)
                    self.assertAlmostEqual(wf.getnframes() / wf.getframerate(), 0.1, places=2)

            # Clean raw/fitted files and test full synthesis path
            for f in tts_dir.glob("*.wav"):
                f.unlink()
            synthesized.clear()
            fit_calls.clear()

            with patch.object(tts, "_parallel_onnx_enabled", return_value=False), \
                 patch.object(tts, "_effective_tts_provider", return_value="vieneu"), \
                 patch.object(tts, "generate_tts", side_effect=fake_generate_tts), \
                 patch.object(tts, "fit_audio", side_effect=fake_fit_audio):
                manifest = tts.create_tts_clips(subtitles, reuse_fitted=False)

            self.assertEqual(len(manifest), 4)
            # Only cue 2 (joined) and cue 4 were synthesized; cue 1 (SFX) and cue 3 (coalesced_silent) bypassed TTS
            self.assertEqual(
                synthesized,
                [
                    ("Mà cậu lại khiến tôi thua thảm hại thế này.", "0002_raw_vieneu_truc_ly.wav"),
                    ("Được thôi.", "0004_raw_vieneu_truc_ly.wav"),
                ],
            )
            self.assertAlmostEqual(manifest[0]["final_audio_duration"], 0.1, places=2)
            self.assertTrue(manifest[2].get("coalesced_silent"))
            self.assertAlmostEqual(manifest[2]["final_audio_duration"], 0.02, places=2)
            self.assertEqual(manifest[2]["tts_voice"], "Trúc Ly")

            # build_voice_timeline must NOT clamp cue 2 (at 1000ms..2800ms) at cue 3's start_ms (2050ms)!
            built_wav = Path(tts.build_voice_timeline(manifest, 5000))
            self.assertTrue(built_wav.is_file())
            with wave.open(str(built_wav), "rb") as wf:
                sr = wf.getframerate()
                pcm = np.frombuffer(wf.readframes(wf.getnframes()), dtype="<i2").reshape(-1, 2)
            # Check audio energy at 2.4s (after cue 3 start_ms=2.05s, inside coalesced 1.8s clip ending at 2.8s)
            slice_after_cue3_start = pcm[int(2.3 * sr) : int(2.6 * sr)]
            rms = float(np.sqrt(np.mean((slice_after_cue3_start.astype(np.float32) / 32768.0) ** 2)))
            self.assertGreater(rms, 0.05)

            # Fallback when translation_debug.json text differs from sub["text"] (edited subtitle)
            for f in tts_dir.glob("*.wav"):
                f.unlink()
            synthesized.clear()
            edited_subs = [dict(s) for s in subtitles]
            edited_subs[1]["text"] = "Mà cậu đã làm tôi thua"  # differs from debug_data[1]
            with patch.object(tts, "_parallel_onnx_enabled", return_value=False), \
                 patch.object(tts, "_effective_tts_provider", return_value="vieneu"), \
                 patch.object(tts, "generate_tts", side_effect=fake_generate_tts), \
                 patch.object(tts, "fit_audio", side_effect=fake_fit_audio):
                manifest_fallback = tts.create_tts_clips(edited_subs, reuse_fitted=False)
            # All 3 non-SFX lines synthesized individually
            self.assertEqual(len(synthesized), 3)
            self.assertFalse(any(item.get("coalesced_silent") for item in manifest_fallback))
        finally:
            for k, v in saved.items():
                setattr(tts, k, v)


if __name__ == "__main__":
    unittest.main()
