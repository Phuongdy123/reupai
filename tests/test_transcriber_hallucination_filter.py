import sys
import unittest
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "app"))

from services import transcriber, translator


class TranscriberHallucinationAndTranslatorTests(unittest.TestCase):
    def test_filters_music_markers_and_low_confidence_hallucinations(self):
        self.assertTrue(
            transcriber._is_hallucinated_or_music_segment(
                SimpleNamespace(start=0.0, end=2.0, text="♪ Cotton Eye Joe ♪")
            )
        )
        self.assertTrue(
            transcriber._is_hallucinated_or_music_segment(
                SimpleNamespace(start=0.0, end=2.0, text="Thank you for watching.")
            )
        )
        self.assertTrue(
            transcriber._is_hallucinated_or_music_segment(
                SimpleNamespace(start=1.0, end=2.0, text="随机噪音", no_speech_prob=0.82, avg_logprob=-1.1)
            )
        )
        self.assertTrue(
            transcriber._is_hallucinated_or_music_segment(
                SimpleNamespace(start=25.64, end=26.16, text="排", no_speech_prob=0.62, avg_logprob=-0.92)
            )
        )
        # Real high-confidence single-character exclamation must be preserved
        self.assertFalse(
            transcriber._is_hallucinated_or_music_segment(
                SimpleNamespace(start=10.0, end=10.4, text="哇", no_speech_prob=0.08, avg_logprob=-0.25)
            )
        )
        # Mock segments without probability fields must still pass
        self.assertFalse(
            transcriber._is_hallucinated_or_music_segment(
                SimpleNamespace(start=1.0, end=3.0, text="仙女下凡")
            )
        )

    def test_filters_cotton_eye_joe_bgm_drift_inside_chinese_video(self):
        raw = [
            {"start": 2.71, "end": 3.93, "text": "Long time ago"},
            {"start": 3.93, "end": 9.47, "text": "But it you come from"},
            {"start": 9.47, "end": 10.23, "text": "But it you go"},
            {"start": 10.23, "end": 11.27, "text": "But it you come from"},
            {"start": 11.27, "end": 12.05, "text": "Cutting a dough"},
            {"start": 19.61, "end": 22.53, "text": "生女下班"},
            {"start": 45.77, "end": 49.45, "text": "早辦你在幹嘛"},
            {"start": 58.31, "end": 58.93, "text": "金色"},
        ]
        filtered = transcriber._filter_bgm_language_drift_segments(raw, detected_language="zh")
        texts = [item["text"] for item in filtered]
        self.assertEqual(texts, ["生女下班", "早辦你在幹嘛", "金色"])

    def test_preserves_pure_english_video_segments(self):
        raw = [
            {"start": 1.0, "end": 3.0, "text": "Long time ago"},
            {"start": 3.0, "end": 6.0, "text": "Where did you come from"},
            {"start": 6.0, "end": 9.0, "text": "Welcome to the documentary"},
        ]
        filtered = transcriber._filter_bgm_language_drift_segments(raw, detected_language="en")
        self.assertEqual(filtered, raw)

    def test_translator_prompt_includes_meme_homophone_and_bgm_rules(self):
        prompt = translator.build_prompt(
            [{"id": 1, "text": "生女下班"}],
            source_language="zh",
            target_language="vi",
        )
        self.assertIn("仙女下凡", prompt)
        self.assertIn("Cutting a dough", prompt)


if __name__ == "__main__":
    unittest.main()
