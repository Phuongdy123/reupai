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


if __name__ == "__main__":
    unittest.main()
