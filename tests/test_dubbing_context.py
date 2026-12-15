import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT_DIR = Path(__file__).resolve().parents[1]
APP_DIR = ROOT_DIR / "app"
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))
if str(APP_DIR) not in sys.path:
    sys.path.insert(0, str(APP_DIR))

from app.services import dubbing_context as app_dubbing_context
from core import pipeline
from services import dubbing_context, transcriber


class DubbingContextUnitTests(unittest.TestCase):
    def test_both_import_paths_resolve_same_api(self):
        for fn_name in (
            "is_non_speech_sfx_cue",
            "detect_asr_suspect_signals",
            "analyze_and_group_cues",
            "slice_batches_preserving_groups",
            "polish_split_group_continuity",
        ):
            self.assertTrue(callable(getattr(dubbing_context, fn_name)))
            self.assertTrue(callable(getattr(app_dubbing_context, fn_name)))

    def test_is_non_speech_sfx_cue(self):
        # Beat loops / repeated non-laughter CJK
        self.assertTrue(dubbing_context.is_non_speech_sfx_cue("东东东东东"))
        self.assertTrue(dubbing_context.is_non_speech_sfx_cue("咚咚咚咚"))
        self.assertTrue(dubbing_context.is_non_speech_sfx_cue("咚嚓咚嚓咚嚓"))
        # Music / symbols / bracketed SFX markers
        self.assertTrue(dubbing_context.is_non_speech_sfx_cue("♪"))
        self.assertTrue(dubbing_context.is_non_speech_sfx_cue("♫ BGM ♫"))
        self.assertTrue(dubbing_context.is_non_speech_sfx_cue("[music]"))
        self.assertTrue(dubbing_context.is_non_speech_sfx_cue("[âm thanh]"))
        self.assertTrue(dubbing_context.is_non_speech_sfx_cue("(SFX)"))
        self.assertTrue(dubbing_context.is_non_speech_sfx_cue("(tiếng động)"))
        self.assertTrue(dubbing_context.is_non_speech_sfx_cue("(tiếng cười nhẹ)"))
        self.assertTrue(dubbing_context.is_non_speech_sfx_cue("(cười)"))
        self.assertTrue(dubbing_context.is_non_speech_sfx_cue("(nhạc nền)"))
        self.assertTrue(dubbing_context.is_non_speech_sfx_cue("（笑声）"))
        self.assertTrue(dubbing_context.is_non_speech_sfx_cue("【音效】"))
        self.assertTrue(dubbing_context.is_non_speech_sfx_cue("..."))
        # Real laughter / exclamations / normal dialogue must NOT be marked SFX
        self.assertFalse(dubbing_context.is_non_speech_sfx_cue("哈哈哈哈哈"))
        self.assertFalse(dubbing_context.is_non_speech_sfx_cue("嘻嘻嘻嘻"))
        self.assertFalse(dubbing_context.is_non_speech_sfx_cue("呜呜呜呜"))
        self.assertFalse(dubbing_context.is_non_speech_sfx_cue("今天天气真好"))
        self.assertFalse(dubbing_context.is_non_speech_sfx_cue("(Tôi đi trước đây, lát quay lại nhé)"))
        self.assertFalse(dubbing_context.is_non_speech_sfx_cue("(Anh nói tiếng Việt giỏi quá)"))
        self.assertFalse(dubbing_context.is_non_speech_sfx_cue("(Đừng cười nữa mà)"))
        self.assertFalse(dubbing_context.is_non_speech_sfx_cue("(Đợi hai tiếng nữa nhé)"))
        self.assertFalse(dubbing_context.is_non_speech_sfx_cue("（我先走了，等会回来）"))
        self.assertFalse(dubbing_context.is_non_speech_sfx_cue(""))

    def test_detect_asr_suspect_signals_mixed_script_and_allowlist(self):
        self.assertIn(
            "mixed_script_artifact",
            dubbing_context.detect_asr_suspect_signals({"text": "Number白菜"}),
        )
        self.assertIn(
            "mixed_script_artifact",
            dubbing_context.detect_asr_suspect_signals({"text": "菜谱test一下"}),
        )
        # Common abbreviations must be allowed
        for ok_text in ("VIP会员", "OK了", "BGM好听", "AI助手", "3D打印"):
            self.assertNotIn(
                "mixed_script_artifact",
                dubbing_context.detect_asr_suspect_signals({"text": ok_text}),
                msg=f"Unexpected mixed_script_artifact for {ok_text}",
            )
        # Pure Latin text must never be flagged
        self.assertEqual(
            dubbing_context.detect_asr_suspect_signals({"text": "Number one cabbage"}),
            [],
        )

    def test_detect_asr_suspect_signals_numeric_homophone_context_gating(self):
        # Non-clock neighbors -> suspect numeric homophone
        sigs = dubbing_context.detect_asr_suspect_signals(
            {"text": "7点10"},
            prev_cue={"text": "生瓜蛋呢"},
            next_cue={"text": "一共你订东西"},
        )
        self.assertIn("numeric_homophone_candidate", sigs)

        # Clock/schedule neighbor -> legitimate time talk, not suspect
        sigs_clock = dubbing_context.detect_asr_suspect_signals(
            {"text": "7点10"},
            prev_cue={"text": "明天几点集合"},
            next_cue={"text": "别迟到了"},
        )
        self.assertNotIn("numeric_homophone_candidate", sigs_clock)

        # Pure English digits without CJK dialogue context -> not flagged
        self.assertEqual(
            dubbing_context.detect_asr_suspect_signals(
                {"text": "7:10"},
                prev_cue={"text": "See you"},
                next_cue={"text": "Good morning"},
            ),
            [],
        )

    def test_detect_asr_suspect_signals_duration_clause_tail_and_syntax(self):
        long_cue = {
            "start": "00:00:30,940",
            "end": "00:00:47,570",
            "text": "一共你订东西",
        }
        sigs = dubbing_context.detect_asr_suspect_signals(long_cue)
        self.assertIn("abnormal_duration_span", sigs)
        self.assertIn("broken_syntax_candidate", sigs)

        tail_sigs = dubbing_context.detect_asr_suspect_signals({"text": "你却让我输的"})
        self.assertIn("incomplete_clause_tail", tail_sigs)

        # Complete sentence with terminal punctuation is not an incomplete tail
        self.assertNotIn(
            "incomplete_clause_tail",
            dubbing_context.detect_asr_suspect_signals({"text": "这是我的。"}),
        )
        # English lines never get CJK-only signals
        self.assertEqual(
            dubbing_context.detect_asr_suspect_signals({"text": "You made me lose so"}),
            [],
        )

    def test_analyze_and_group_cues_with_and_without_timestamps(self):
        # 1. Timestamp-less cues (e.g. Local Engine preview)
        no_ts = [
            {"id": 1, "text": "你却让我输的"},
            {"id": 2, "text": "这么彻底"},
            {"id": 3, "text": "我好不容易炒一次菜。"},
        ]
        grouped_no_ts = dubbing_context.analyze_and_group_cues(no_ts, target_language="vi")
        self.assertIsNone(grouped_no_ts[0]["duration_sec"])
        self.assertIsNone(grouped_no_ts[0]["target_syllables"])
        self.assertEqual(grouped_no_ts[0]["group_id"], grouped_no_ts[1]["group_id"])
        self.assertEqual(grouped_no_ts[0]["group_role"], "start")
        self.assertEqual(grouped_no_ts[1]["group_role"], "end")
        self.assertEqual(grouped_no_ts[0]["full_utterance"], "你却让我输的这么彻底")
        self.assertEqual(grouped_no_ts[2]["group_role"], "solo")
        # Original input dicts must not be mutated
        self.assertNotIn("group_id", no_ts[0])

        # 2. Unparseable timestamps behave cleanly like missing timestamps
        bad_ts = [{"id": 1, "start": "bad", "end": "time", "text": "你却让我输的", "pitch_hz": 180.0}]
        grouped_bad = dubbing_context.analyze_and_group_cues(bad_ts)
        self.assertIsNone(grouped_bad[0]["duration_sec"])
        self.assertIsNone(grouped_bad[0]["target_syllables"])
        self.assertEqual(grouped_bad[0]["pitch_hz"], 180.0)

        # 3. Valid SRT timestamps compute duration, syllable budget, max-4 group cap, and SFX split
        cues = [
            {"id": 1, "start": "00:00:00,000", "end": "00:00:01,000", "text": "今天我去"},
            {"id": 2, "start": "00:00:01,100", "end": "00:00:02,000", "text": "超市买"},
            {"id": 3, "start": "00:00:02,050", "end": "00:00:03,000", "text": "新鲜蔬菜"},
            {"id": 4, "start": "00:00:03,050", "end": "00:00:04,000", "text": "和水果"},
            {"id": 5, "start": "00:00:04,050", "end": "00:00:05,000", "text": "回家做饭"},
            {"id": 6, "start": "00:00:05,100", "end": "00:00:06,000", "text": "东东东东东"},
        ]
        res = dubbing_context.analyze_and_group_cues(cues, target_language="vi")
        self.assertAlmostEqual(res[0]["duration_sec"], 1.0, places=3)
        self.assertEqual(res[0]["target_syllables"], 4)
        # Capped at 4 cues (ids 1..4), id 5 starts new group, id 6 is SFX solo
        self.assertEqual([r["group_role"] for r in res], ["start", "cont", "cont", "end", "solo", "solo"])
        self.assertEqual(len({r["group_id"] for r in res[:4]}), 1)
        self.assertNotEqual(res[4]["group_id"], res[0]["group_id"])
        self.assertTrue(res[5]["is_sfx"])

    def test_analyze_and_group_cues_non_cjk_stays_solo(self):
        english = [
            {"id": 1, "start": "00:00:00,000", "end": "00:00:01,000", "text": "You made me"},
            {"id": 2, "start": "00:00:01,050", "end": "00:00:02,000", "text": "lose so badly"},
        ]
        res = dubbing_context.analyze_and_group_cues(english, target_language="vi")
        self.assertEqual([r["group_role"] for r in res], ["solo", "solo"])
        self.assertNotEqual(res[0]["group_id"], res[1]["group_id"])

    def test_analyze_and_group_cues_prevents_over_grouping_while_keeping_genuine_splits(self):
        cues = [
            # 1. Longer complete clause (9 CJK chars) before short mixed-script cue -> must NOT merge
            {"id": 3, "start": "00:00:07,570", "end": "00:00:09,210", "text": "菜喝点都是自己兄弟"},
            {"id": 4, "start": "00:00:09,210", "end": "00:00:10,650", "text": "Number白菜"},
            # 2. Long-duration cue (>= 5s / abnormal_duration_span) before short cue -> must NOT merge
            {"id": 8, "start": "00:00:30,940", "end": "00:00:47,570", "text": "一共你订东西"},
            {"id": 9, "start": "00:00:47,570", "end": "00:00:48,970", "text": "谁来给我还费多少"},
            {"id": 10, "start": "00:00:50,000", "end": "00:00:56,000", "text": "他一直没来"},
            {"id": 11, "start": "00:00:56,100", "end": "00:00:57,000", "text": "算了"},
            # 3. Complete clause before contrasting starter ("你却...") must NOT merge,
            #    while incomplete tail ("你却让我输的" -> "这么彻底") MUST still merge as start+end.
            {"id": 12, "start": "00:00:52,170", "end": "00:00:54,250", "text": "我好不容易炒一次菜"},
            {"id": 13, "start": "00:00:54,250", "end": "00:00:55,770", "text": "你却让我输的"},
            {"id": 14, "start": "00:00:55,770", "end": "00:00:57,490", "text": "这么彻底"},
            # 4. Short clause (<=7 chars) before contrasting starter ("但是...") must NOT merge
            {"id": 15, "start": "00:01:00,000", "end": "00:01:01,000", "text": "我本来想去"},
            {"id": 16, "start": "00:01:01,050", "end": "00:01:02,000", "text": "但是下雨"},
            # 5. Genuine incomplete tail -> still groups
            {"id": 17, "start": "00:01:03,000", "end": "00:01:04,000", "text": "按照你的"},
            {"id": 18, "start": "00:01:04,100", "end": "00:01:05,000", "text": "意思办吧。"},
        ]
        res = dubbing_context.analyze_and_group_cues(cues, target_language="vi")
        by_id = {item["id"]: item for item in res}

        # Non-over-grouping assertions
        self.assertEqual(by_id[3]["group_role"], "solo")
        self.assertEqual(by_id[4]["group_role"], "solo")
        self.assertNotEqual(by_id[3]["group_id"], by_id[4]["group_id"])

        self.assertEqual(by_id[8]["group_role"], "solo")
        self.assertEqual(by_id[9]["group_role"], "solo")
        self.assertNotEqual(by_id[8]["group_id"], by_id[9]["group_id"])

        self.assertEqual(by_id[10]["group_role"], "solo")
        self.assertEqual(by_id[11]["group_role"], "solo")
        self.assertNotEqual(by_id[10]["group_id"], by_id[11]["group_id"])

        self.assertEqual(by_id[12]["group_role"], "solo")
        self.assertEqual(by_id[13]["group_role"], "start")
        self.assertEqual(by_id[14]["group_role"], "end")
        self.assertEqual(by_id[13]["group_id"], by_id[14]["group_id"])
        self.assertNotEqual(by_id[12]["group_id"], by_id[13]["group_id"])
        self.assertEqual(by_id[13]["full_utterance"], "你却让我输的这么彻底")

        self.assertEqual(by_id[15]["group_role"], "solo")
        self.assertEqual(by_id[16]["group_role"], "solo")
        self.assertNotEqual(by_id[15]["group_id"], by_id[16]["group_id"])

        # Genuine incomplete tail still merges
        self.assertEqual(by_id[17]["group_role"], "start")
        self.assertEqual(by_id[18]["group_role"], "end")
        self.assertEqual(by_id[17]["group_id"], by_id[18]["group_id"])
        self.assertEqual(by_id[17]["full_utterance"], "按照你的意思办吧。")

    def test_slice_batches_preserving_groups(self):
        items = [
            {"id": 1, "group_id": 1, "group_role": "solo"},
            {"id": 2, "group_id": 2, "group_role": "solo"},
            {"id": 3, "group_id": 3, "group_role": "start"},
            {"id": 4, "group_id": 3, "group_role": "cont"},
            {"id": 5, "group_id": 3, "group_role": "end"},
            {"id": 6, "group_id": 4, "group_role": "solo"},
        ]
        batches = dubbing_context.slice_batches_preserving_groups(items, batch_size=3)
        # Group 3 (ids 3,4,5) must not split across batch boundary after id 2
        self.assertEqual([[x["id"] for x in b] for b in batches], [[1, 2], [3, 4, 5], [6]])
        self.assertEqual(dubbing_context.slice_batches_preserving_groups([], 5), [])

    def test_polish_split_group_continuity(self):
        entries = [
            {
                "id": 1,
                "group_id": 1,
                "group_role": "start",
                "translated_text": "Mà cậu lại khiến tôi thua cuộc.",
            },
            {
                "id": 2,
                "group_id": 1,
                "group_role": "end",
                "translated_text": "Thua cuộc thảm hại thế này.",
            },
            {
                "id": 3,
                "group_id": 2,
                "group_role": "start",
                "translated_text": "Hôm qua tôi vừa gặp.",
            },
            {
                "id": 4,
                "group_id": 2,
                "group_role": "end",
                "translated_text": "Tiêu Viêm ở cổng.",
            },
            {
                "id": 5,
                "group_id": 3,
                "group_role": "solo",
                "translated_text": "Tôi mới khó khăn lắm mới nấu ăn một lần, đi từ từ thôi.",
            },
        ]
        changed = dubbing_context.polish_split_group_continuity(entries)
        self.assertEqual(changed, 4)
        self.assertEqual(entries[0]["translated_text"], "Mà cậu lại khiến tôi thua cuộc")
        self.assertEqual(entries[1]["translated_text"], "thảm hại thế này.")
        self.assertEqual(entries[2]["translated_text"], "Hôm qua tôi vừa gặp")
        # Proper noun stays capitalized
        self.assertEqual(entries[3]["translated_text"], "Tiêu Viêm ở cổng.")
        # Stutter stripped while legitimate reduplicative "từ từ" stays intact
        self.assertEqual(entries[4]["translated_text"], "Tôi khó khăn lắm mới nấu ăn một lần, đi từ từ thôi.")

    def test_transcriber_read_srt_returns_float_seconds_and_integrates_with_sanitizer(self):
        srt_content = (
            "\ufeff1\n"
            "00:00:04,660 --> 00:00:05,940\n"
            "这些菜太客气了吧\n\n"
            "00:00:05.940 --> 00:00:07.100\n"
            "去给我炒\n"
            "两个菜\n"
        )
        with tempfile.TemporaryDirectory() as tmp:
            srt_path = Path(tmp) / "test.srt"
            srt_path.write_text(srt_content, encoding="utf-8")
            segs = transcriber.read_srt(str(srt_path))
            self.assertEqual(len(segs), 2)
            self.assertIsInstance(segs[0]["start"], float)
            self.assertIsInstance(segs[0]["end"], float)
            self.assertAlmostEqual(segs[0]["start"], 4.66, places=3)
            self.assertAlmostEqual(segs[0]["end"], 5.94, places=3)
            self.assertEqual(segs[1]["id"], 2)
            self.assertEqual(segs[1]["text"], "去给我炒 两个菜")

            cleaned, removed = pipeline._sanitize_whisper_hallucinations(segs)
            self.assertFalse(removed)
            self.assertEqual(len(cleaned), 2)

            out_path = Path(tmp) / "roundtrip.srt"
            transcriber.save_srt(cleaned, str(out_path))
            segs2 = transcriber.read_srt(str(out_path))
            self.assertEqual(len(segs2), 2)
            self.assertAlmostEqual(segs2[0]["start"], 4.66, places=3)

    def test_pipeline_translate_srt_lowers_auto_glossary_gate_to_four_cues(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            src_srt = tmp_dir / "chinese.srt"
            out_srt = tmp_dir / "vietnamese.srt"
            ckpt = tmp_dir / "ckpt.json"
            dbg = tmp_dir / "debug.json"
            transcriber.save_srt(
                [
                    {"start": 0.0, "end": 1.0, "text": "你好"},
                    {"start": 1.0, "end": 2.0, "text": "去炒菜"},
                    {"start": 2.0, "end": 3.0, "text": "快点来"},
                    {"start": 3.0, "end": 4.0, "text": "好的"},
                ],
                str(src_srt),
            )

            from services import translator

            called_glossary = []

            def fake_extract(subtitles, **kwargs):
                called_glossary.append(len(subtitles))
                return []

            def fake_translate_all(subtitles, *args, **kwargs):
                return [
                    {
                        "id": s["id"],
                        "start": s["start"],
                        "end": s["end"],
                        "original_text": s["text"],
                        "translated_text": f"Dịch {s['id']}",
                    }
                    for s in subtitles
                ]

            with patch.object(translator, "extract_auto_glossary", side_effect=fake_extract), \
                 patch.object(translator, "translate_all", side_effect=fake_translate_all):
                pipeline.translate_srt(
                    "job_gate_test",
                    src_srt,
                    out_srt,
                    ckpt,
                    dbg,
                    force=True,
                    auto_glossary=True,
                )
            self.assertEqual(called_glossary, [4])

            called_glossary.clear()
            with patch.object(translator, "extract_auto_glossary", side_effect=fake_extract), \
                 patch.object(translator, "translate_all", side_effect=fake_translate_all):
                pipeline.translate_srt(
                    "job_gate_test_off",
                    src_srt,
                    out_srt,
                    ckpt,
                    dbg,
                    force=True,
                    auto_glossary=False,
                )
            self.assertEqual(called_glossary, [])


if __name__ == "__main__":
    unittest.main()
