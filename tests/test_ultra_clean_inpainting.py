import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

import cv2
import numpy as np


APP_ROOT = Path(__file__).resolve().parents[1] / "app"
if str(APP_ROOT) not in sys.path:
    sys.path.insert(0, str(APP_ROOT))


class UltraCleanInpaintingTests(unittest.TestCase):
    def test_refine_stroke_aware_mask_preserves_clean_gaps_and_fallbacks(self):
        from services.video_inpainter import refine_stroke_aware_mask

        h, w = 160, 320
        frame = np.full((h, w, 3), 85, dtype=np.uint8)
        # Render crisp white subtitle text inside a generous bounding zone
        zone_dyn = {"x": 30, "y": 100, "width": 260, "height": 42, "static": False, "intervals": [[0.0, 2.0]]}
        zone_static = {"x": 10, "y": 10, "width": 80, "height": 24, "static": True, "intervals": []}
        cv2.putText(frame, "TEST SUB", (55, 130), cv2.FONT_HERSHEY_SIMPLEX, 0.9, (255, 255, 255), 2, cv2.LINE_AA)

        rect_mask = np.zeros((h, w), dtype=np.uint8)
        rect_mask[zone_dyn["y"]:zone_dyn["y"] + zone_dyn["height"], zone_dyn["x"]:zone_dyn["x"] + zone_dyn["width"]] = 255
        rect_mask[zone_static["y"]:zone_static["y"] + zone_static["height"], zone_static["x"]:zone_static["x"] + zone_static["width"]] = 255

        refined = refine_stroke_aware_mask(frame, rect_mask, [zone_dyn, zone_static], (0, 1))
        # Outside zone bounds must stay zero
        self.assertEqual(int(np.count_nonzero(refined[rect_mask == 0])), 0)
        # Static watermark keeps full box
        self.assertTrue(np.all(refined[10:34, 10:90] == 255))
        # Dynamic subtitle box keeps clean gaps (<100% fill) while covering all white strokes
        dyn_patch = refined[100:142, 30:290]
        dyn_coverage = float(np.count_nonzero(dyn_patch)) / float(dyn_patch.size)
        self.assertGreater(dyn_coverage, 0.08)
        self.assertLess(dyn_coverage, 0.85)
        white_stroke_pixels = frame[100:142, 30:290, 0] > 200
        self.assertTrue(np.all(dyn_patch[white_stroke_pixels] > 0))

        # Solid/flat patch falls back safely to full rectangle
        flat = np.full((h, w, 3), 120, dtype=np.uint8)
        flat_refined = refine_stroke_aware_mask(flat, rect_mask, [zone_dyn], (0,))
        self.assertTrue(np.all(flat_refined[100:142, 30:290] == 255))

    def test_single_char_box_and_stroke_aware_caption_switch_invalidates_cache(self):
        from services import video_cleaner
        from services.video_inpainter import _VideoInpaintFrames

        # Single-character Chinese subtitle (e.g. "云") with moderate OCR score must not be dropped
        single_char = {"x1": 160, "y1": 480, "x2": 196, "y2": 518, "score": 0.72}
        self.assertTrue(video_cleaner._is_compact_text_box(single_char, 360, 640))

        # Switching caption text inside the same zone with static background must invalidate stroke_aware cache
        h, w = 160, 320
        zone = {"x": 30, "y": 100, "width": 260, "height": 42, "static": False, "intervals": [[0.0, 2.0]]}
        frame1 = np.full((h, w, 3), 85, dtype=np.uint8)
        cv2.putText(frame1, "AAA", (40, 130), cv2.FONT_HERSHEY_SIMPLEX, 0.9, (255, 255, 255), 2, cv2.LINE_AA)
        frame2 = np.full((h, w, 3), 85, dtype=np.uint8)
        cv2.putText(frame2, "ZZZ", (200, 130), cv2.FONT_HERSHEY_SIMPLEX, 0.9, (255, 255, 255), 2, cv2.LINE_AA)

        session = Mock()
        session.run.return_value = [np.full((1, 3, h, w), 85, dtype=np.uint8)]
        engine = _VideoInpaintFrames(session, [zone], w, h, model_name="migan", stroke_aware=True)
        engine.process(frame1, 0.2)
        self.assertEqual(session.run.call_count, 1)
        # Same zone, static background, but new text at right side -> must re-inpaint instead of flashing old mask
        engine.process(frame2, 0.25)
        self.assertEqual(session.run.call_count, 2)

    def test_bidirectional_future_donor_recovers_without_calling_model(self):
        from services.video_inpainter import _VideoInpaintFrames

        y, x = np.indices((128, 192))
        clean_bg = np.repeat(((3 * x + 5 * y) % 190).astype(np.uint8)[:, :, None], 3, axis=2)
        captioned = clean_bg.copy()
        captioned[88:110, 40:152] = 248
        zone = {"x": 40, "y": 88, "width": 112, "height": 22, "static": False, "intervals": [[0.2, 1.0]]}

        session = Mock()
        engine = _VideoInpaintFrames(session, [zone], 192, 128, model_name="lama", stroke_aware=False)
        # Clean donor comes from FUTURE timestamp t=1.6s
        engine.preload_donors([(1.6, clean_bg.copy(), np.zeros((128, 192), dtype=np.uint8))])

        repaired = engine.process(captioned, 0.5)
        session.run.assert_not_called()
        np.testing.assert_array_equal(repaired[98, 90], clean_bg[98, 90])

    def test_dis_optical_flow_aligns_shifted_donor_and_rejects_scene_cut(self):
        from services.video_inpainter import _recover_visible_background_with_unfilled

        h, w = 96, 160
        yy, xx = np.indices((h, w), dtype=np.float32)
        base = (128.0 + 60.0 * np.sin(xx * 0.14) * np.cos(yy * 0.12)).astype(np.uint8)
        donor = np.repeat(base[:, :, None], 3, axis=2)

        # Shift background right by 3px via warpAffine so known borders have realistic translation diff
        mat = np.array([[1.0, 0.0, 3.0], [0.0, 1.0, 0.0]], dtype=np.float32)
        shifted_bg = cv2.warpAffine(donor, mat, (w, h), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
        frame = shifted_bg.copy()
        mask = np.zeros((h, w), dtype=np.uint8)
        mask[38:56, 48:112] = 255
        frame[mask != 0] = 250
        covered = np.zeros((h, w), dtype=np.uint8)

        pred_zero = np.zeros_like(frame)
        repaired, unfilled = _recover_visible_background_with_unfilled(
            frame, mask, pred_zero.copy(), [(donor, covered)], use_optical_flow=True,
        )
        # Most of the shifted interior should be recovered close to true shifted background
        recovered_pixels = (mask != 0) & (~unfilled)
        self.assertGreater(int(np.count_nonzero(recovered_pixels)), int(np.count_nonzero(mask)) * 0.7)
        mae = float(np.abs(repaired[recovered_pixels].astype(np.float32) - shifted_bg[recovered_pixels].astype(np.float32)).mean())
        self.assertLess(mae, 10.0)

        # Completely different scene cut must still be rejected
        cut_donor = np.full_like(donor, 15)
        repaired_cut, unfilled_cut = _recover_visible_background_with_unfilled(
            frame, mask, pred_zero.copy(), [(cut_donor, covered)], use_optical_flow=True,
        )
        np.testing.assert_array_equal(repaired_cut, pred_zero)
        self.assertEqual(int(np.count_nonzero(unfilled_cut)), int(np.count_nonzero(mask)))

    def test_lama_inpainter_polarity_reflect_pad_and_large_tiling(self):
        from services.lama_inpainter import reconstruct_rgb_lama

        # Case 1: Portrait 360x640 (tests height > 512 tiling & width < 512 reflect padding + [0,1] output scaling)
        frame_tall = np.full((640, 360, 3), 42, dtype=np.uint8)
        mask_tall = np.zeros((640, 360), dtype=np.uint8)
        mask_tall[520:560, 40:300] = 255

        calls = []

        def fake_lama_unit_scale(_output_names, feeds):
            calls.append((feeds["image"].copy(), feeds["mask"].copy()))
            out = np.full((1, 3, 512, 512), 0.75, dtype=np.float32)
            return [out]

        session = Mock()
        session.run.side_effect = fake_lama_unit_scale

        repaired = reconstruct_rgb_lama(session, frame_tall, mask_tall)
        self.assertEqual(len(calls), 1)
        img_tensor, mask_tensor = calls[0]
        self.assertEqual(img_tensor.shape, (1, 3, 512, 512))
        self.assertEqual(mask_tensor.shape, (1, 1, 512, 512))
        self.assertEqual(img_tensor.dtype, np.float32)
        self.assertEqual(mask_tensor.dtype, np.float32)
        # Known pixels have mask == 0.0 and normalized image value ~ 42/255
        self.assertAlmostEqual(float(img_tensor[0, 0, 0, 0]), 42.0 / 255.0, places=4)
        self.assertEqual(float(mask_tensor[0, 0, 0, 0]), 0.0)
        # Missing pixels have mask == 1.0
        # Window wy1 starts at 640 - 512 = 128, so row 540 maps to 540 - 128 = 412
        self.assertEqual(float(mask_tensor[0, 0, 412, 120]), 1.0)
        # Outside mask stays bit-exact, inside becomes 191 (round(0.75 * 255))
        np.testing.assert_array_equal(repaired[10, 10], [42, 42, 42])
        np.testing.assert_array_equal(repaired[540, 120], [191, 191, 191])

        # Case 2: Wide 1280x720 subtitle > 512px wide triggers overlapping tiles + [0,255] output scaling
        wide_frame = np.full((720, 1280, 3), 25, dtype=np.uint8)
        wide_mask = np.zeros((720, 1280), dtype=np.uint8)
        wide_mask[600:650, 120:1080] = 255  # width = 960 > 512

        wide_session = Mock()
        wide_session.run.return_value = [np.full((1, 3, 512, 512), 200.0, dtype=np.float32)]
        repaired_wide = reconstruct_rgb_lama(wide_session, wide_frame, wide_mask)
        self.assertGreaterEqual(wide_session.run.call_count, 2)
        np.testing.assert_array_equal(repaired_wide[625, 200], [200, 200, 200])
        np.testing.assert_array_equal(repaired_wide[625, 950], [200, 200, 200])
        np.testing.assert_array_equal(repaired_wide[100, 100], [25, 25, 25])

    def test_lama_ort_session_skips_directml_and_uses_cpu_or_cuda(self):
        from services.lama_inpainter import _create_lama_ort_session

        dummy_path = Path("fake_lama.onnx")
        with (
            patch("onnxruntime.get_available_providers", return_value=["DmlExecutionProvider", "CPUExecutionProvider"]),
            patch("onnxruntime.InferenceSession", return_value=Mock()) as session_cls,
        ):
            _create_lama_ort_session(dummy_path)
            providers_dml = session_cls.call_args.kwargs["providers"]
            self.assertEqual(providers_dml, ["CPUExecutionProvider"])
            self.assertNotIn("DmlExecutionProvider", providers_dml)

        with (
            patch("onnxruntime.get_available_providers", return_value=["CUDAExecutionProvider", "DmlExecutionProvider", "CPUExecutionProvider"]),
            patch("onnxruntime.InferenceSession", return_value=Mock()) as session_cls,
        ):
            _create_lama_ort_session(dummy_path)
            providers_cuda = session_cls.call_args.kwargs["providers"]
            provider_names = [p[0] if isinstance(p, tuple) else p for p in providers_cuda]
            self.assertEqual(provider_names, ["CUDAExecutionProvider", "CPUExecutionProvider"])
            self.assertNotIn("DmlExecutionProvider", provider_names)

    def test_resolve_local_inpaint_model_auto_prefers_lama_on_cuda_and_migan_on_dml(self):
        from services.video_inpainter import resolve_local_inpaint_model

        with patch("services.lama_inpainter.has_cuda_provider", return_value=True):
            self.assertEqual(resolve_local_inpaint_model("auto"), "lama")
        with patch("services.lama_inpainter.has_cuda_provider", return_value=False):
            self.assertEqual(resolve_local_inpaint_model("auto"), "migan")
        self.assertEqual(resolve_local_inpaint_model("lama"), "lama")
        self.assertEqual(resolve_local_inpaint_model("migan"), "migan")

    def test_cloud_strip_box_auth_validation_and_manifest_secret_hygiene(self):
        from services.cloud_inpainter import compute_strip_box, render_cloud_propainter_video
        from services import video_cleaner

        box = compute_strip_box(
            [{"x": 41, "y": 503, "width": 277, "height": 55}, {"x": 20, "y": 25, "width": 70, "height": 22}],
            360,
            640,
            pad=24,
        )
        sx, sy, sw, sh = box
        self.assertEqual(sx % 2, 0)
        self.assertEqual(sy % 2, 0)
        self.assertEqual(sw % 2, 0)
        self.assertEqual(sh % 2, 0)
        self.assertLessEqual(sx + sw, 360)
        self.assertLessEqual(sy + sh, 640)

        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            src = tmp_dir / "source.mp4"
            out = tmp_dir / "out.mp4"
            src.write_bytes(b"fake-video-bytes" * 200)

            with patch.dict("os.environ", {"REPLICATE_API_TOKEN": "", "RUNPOD_API_KEY": "", "RUNPOD_PROPAINTER_ENDPOINT_ID": ""}):
                with self.assertRaisesRegex(RuntimeError, "LaMa AI HD"):
                    render_cloud_propainter_video(
                        src, out, [{"x": 10, "y": 10, "width": 40, "height": 20}],
                        width=360, height=640, duration=2.0, cloud_auth_token=None,
                    )

            # Verify video_cleaner dispatches cloud_propainter and NEVER writes cloud_auth_token to manifest
            secret_token = "super-secret-supabase-jwt-token"
            with (
                patch("cv2.VideoCapture") as cap_cls,
                patch("services.video_cleaner._scan_neural_zones", return_value=([{"x": 20, "y": 500, "width": 200, "height": 40, "static": False, "intervals": [[0.0, 1.5]]}], 1)),
                patch("services.watermark_detector.detect_watermark_regions", return_value={"boxes": []}),
                patch("services.cloud_inpainter.render_cloud_propainter_video") as cloud_mock,
            ):
                cap = cap_cls.return_value
                cap.isOpened.return_value = True
                cap.get.side_effect = [25.0, 50.0, 360.0, 640.0]

                def _write_fake_out(_src, dst, *_args, **_kwargs):
                    Path(dst).write_bytes(b"clean" * 400)
                    return Path(dst)

                cloud_mock.side_effect = _write_fake_out
                manifest = video_cleaner.clean_video_all_text_ai(
                    src,
                    tmp_dir,
                    mode="inpaint",
                    scope="all",
                    inpaint_model="cloud_propainter",
                    stroke_aware=True,
                    cloud_auth_token=secret_token,
                )

            self.assertEqual(manifest["inpaint_model"], "cloud_propainter")
            self.assertEqual(manifest["method"], "cloud_propainter")
            self.assertTrue(manifest["stroke_aware"])
            manifest_raw = (tmp_dir / "video_clean_manifest.json").read_text(encoding="utf-8")
            self.assertNotIn(secret_token, manifest_raw)
            self.assertNotIn("cloud_auth_token", manifest_raw)

    def test_segmented_inpaint_checkpoint_saves_and_resumes_after_interruption(self):
        import av
        from services.video_inpainter import render_ai_inpaint_video

        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            src = tmp_dir / "source.mp4"
            out = tmp_dir / "cleaned.mp4"
            ckpt_dir = tmp_dir / ".clean_checkpoint"

            # Create a 12-second 10fps synthetic MP4 (120 frames, 128x96)
            w, h, fps, total_frames = 128, 96, 10, 120
            with av.open(str(src), mode="w") as container:
                stream = container.add_stream("libx264", rate=fps)
                stream.width = w
                stream.height = h
                stream.pix_fmt = "yuv420p"
                for idx in range(total_frames):
                    # Distinct shot colors so donor-first bypass does not skip neural inference in this test
                    bg_val = 20 if idx < 10 else (80 if idx < 70 else 140)
                    img = np.full((h, w, 3), bg_val, dtype=np.uint8)
                    if 10 <= idx < 40 or 70 <= idx < 100:
                        img[60:80, 20:108] = 240
                    frame = av.VideoFrame.from_ndarray(img, format="rgb24")
                    frame.pts = idx
                    for pkt in stream.encode(frame):
                        container.mux(pkt)
                for pkt in stream.encode(None):
                    container.mux(pkt)

            zones = [
                {"x": 20, "y": 60, "width": 88, "height": 20, "static": False, "intervals": [[1.0, 4.0], [7.0, 10.0]]},
            ]

            call_count = {"n": 0}

            def flaky_run(_out_names, _feeds):
                call_count["n"] += 1
                if call_count["n"] >= 2:
                    raise RuntimeError("simulated interruption on segment 2")
                return [np.full((1, 3, h, w), 60, dtype=np.uint8)]

            flaky_session = Mock()
            flaky_session.run.side_effect = flaky_run

            with patch("services.migan.load_inpainting_model", return_value=flaky_session):
                with self.assertRaisesRegex(RuntimeError, "simulated interruption"):
                    render_ai_inpaint_video(
                        src,
                        out,
                        zones,
                        width=w,
                        height=h,
                        duration=12.0,
                        use_nvenc=False,
                        model_name="migan",
                        stroke_aware=False,
                        bidirectional_donors=False,
                        checkpoint_dir=ckpt_dir,
                        checkpoint_segment_seconds=5.0,
                    )

            # Segment 0 (0..5s) must be persisted cleanly on disk
            self.assertTrue((ckpt_dir / "inpaint_ckpt.json").is_file())
            self.assertTrue((ckpt_dir / "seg_0000.mp4").is_file())

            # Resume run: segment 0 must be skipped, only segment 1+ calls session.run
            resume_session = Mock()
            resume_session.run.return_value = [np.full((1, 3, h, w), 60, dtype=np.uint8)]
            progress_msgs: list[str] = []
            with patch("services.migan.load_inpainting_model", return_value=resume_session):
                render_ai_inpaint_video(
                    src,
                    out,
                    zones,
                    width=w,
                    height=h,
                    duration=12.0,
                    use_nvenc=False,
                    model_name="migan",
                    stroke_aware=False,
                    bidirectional_donors=False,
                    checkpoint_dir=ckpt_dir,
                    checkpoint_segment_seconds=5.0,
                    on_progress=lambda _pct, msg: progress_msgs.append(msg),
                )

            self.assertTrue(out.is_file() and out.stat().st_size > 1024)
            # Only the 7..10s interval should have triggered neural inference on resume (1 call, not 2)
            self.assertEqual(resume_session.run.call_count, 1)
            self.assertTrue(any("Khôi phục checkpoint" in m for m in progress_msgs))
            with av.open(str(out)) as verified:
                decoded_count = sum(1 for _ in verified.decode(video=0))
            self.assertEqual(decoded_count, total_frames)

    def test_clean_video_scan_checkpoint_skips_rescan_and_clears_on_completion_and_restore(self):
        from services import video_cleaner

        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            src = tmp_dir / "source.mp4"
            src.write_bytes(b"fake-video-bytes" * 300)
            zones = [{"x": 20, "y": 500, "width": 200, "height": 40, "static": False, "intervals": [[0.0, 2.0]]}]

            # Run 1: fails during render AFTER scan checkpoint is saved
            with (
                patch("cv2.VideoCapture") as cap_cls,
                patch("services.video_cleaner._scan_neural_zones", return_value=(zones, 3)) as scan_mock,
                patch("services.watermark_detector.detect_watermark_regions", return_value={"boxes": []}),
                patch("services.video_inpainter.render_ai_inpaint_video", side_effect=RuntimeError("render interrupted")),
            ):
                cap = cap_cls.return_value
                cap.isOpened.return_value = True
                cap.get.side_effect = [25.0, 100.0, 360.0, 640.0]
                with self.assertRaisesRegex(RuntimeError, "render interrupted"):
                    video_cleaner.clean_video_all_text_ai(src, tmp_dir, mode="inpaint", inpaint_model="migan")
                self.assertEqual(scan_mock.call_count, 1)

            ckpt_dir = tmp_dir / ".clean_checkpoint"
            self.assertTrue((ckpt_dir / "scan_zones.json").is_file())

            # Run 2: resumes directly from scan_zones.json without calling _scan_neural_zones again
            with (
                patch("cv2.VideoCapture") as cap_cls,
                patch("services.video_cleaner._scan_neural_zones", side_effect=AssertionError("must not rescan")),
                patch("services.watermark_detector.detect_watermark_regions", side_effect=AssertionError("must not rescan wm")),
                patch("services.video_inpainter.render_ai_inpaint_video") as render_mock,
            ):
                cap = cap_cls.return_value
                cap.isOpened.return_value = True
                cap.get.side_effect = [25.0, 100.0, 360.0, 640.0]

                def _write_clean(_s, dst, *_args, **kwargs):
                    self.assertEqual(kwargs.get("checkpoint_dir"), ckpt_dir)
                    Path(dst).write_bytes(b"cleaned" * 400)

                render_mock.side_effect = _write_clean
                manifest = video_cleaner.clean_video_all_text_ai(src, tmp_dir, mode="inpaint", inpaint_model="migan")

            self.assertTrue(manifest["cleaned"])
            # Checkpoint directory is cleaned up automatically after successful completion
            self.assertFalse(ckpt_dir.exists())

            # restore_raw_source_video also clears any leftover checkpoint directory
            ckpt_dir.mkdir(parents=True, exist_ok=True)
            (ckpt_dir / "inpaint_ckpt.json").write_text('{"segments_count": 1, "resume_seconds": 15.0}', encoding="utf-8")
            st = video_cleaner.get_clean_video_status(tmp_dir)
            self.assertTrue(st["has_checkpoint"])
            self.assertEqual(st["checkpoint_resume_seconds"], 15.0)
            video_cleaner.restore_raw_source_video(src, tmp_dir)
            self.assertFalse(ckpt_dir.exists())

    def test_per_cluster_cache_skips_unchanged_static_watermark_when_subtitle_changes(self):
        from services.video_inpainter import _VideoInpaintFrames

        h, w = 640, 360
        zones = [
            {"x": 236, "y": 4, "width": 120, "height": 36, "static": True, "intervals": []},
            {"x": 80, "y": 480, "width": 180, "height": 44, "static": False, "intervals": [[0.0, 1.0]]},
            {"x": 30, "y": 480, "width": 290, "height": 44, "static": False, "intervals": [[1.0, 2.0]]},
        ]
        frame = np.full((h, w, 3), 90, dtype=np.uint8)
        session = Mock()
        session.run.return_value = [np.full((1, 3, 512, 512), 90.0, dtype=np.float32)]

        engine = _VideoInpaintFrames(session, zones, w, h, model_name="lama", stroke_aware=False)
        # First caption: 2 distant clusters (top watermark + bottom sub) -> 2 LaMa calls
        engine.process(frame.copy(), 0.2)
        self.assertEqual(session.run.call_count, 2)
        # Second caption at t=1.2 with unchanged top-right corner -> top watermark hits cache, only 1 new call!
        engine.process(frame.copy(), 1.2)
        self.assertEqual(session.run.call_count, 3)

    def test_boost_level_clamps_and_scales_motion_cadence(self):
        from services.video_inpainter import _VideoInpaintFrames

        h, w = 360, 360
        zones = [{"x": 40, "y": 260, "width": 200, "height": 40, "static": False, "intervals": [[0.0, 4.0]]}]
        session_low = Mock()
        session_low.run.return_value = [np.full((1, 3, h, w), 80, dtype=np.uint8)]
        session_high = Mock()
        session_high.run.return_value = [np.full((1, 3, h, w), 80, dtype=np.uint8)]

        eng_low = _VideoInpaintFrames(session_low, zones, w, h, model_name="migan", stroke_aware=False, boost_level=-25)
        eng_high = _VideoInpaintFrames(session_high, zones, w, h, model_name="migan", stroke_aware=False, boost_level=150)
        self.assertEqual(eng_low.boost_level, 0)
        self.assertEqual(eng_high.boost_level, 100)

        # Feed frames with moderate background motion (+10 brightness every 0.25s)
        for step in range(8):
            val = 60 + (step % 2) * 10
            frame = np.full((h, w, 3), val, dtype=np.uint8)
            eng_low.process(frame.copy(), step * 0.25)
            eng_high.process(frame.copy(), step * 0.25)

        # High boost skips moderate mid-caption motion refreshes compared to 0% stability mode
        self.assertGreater(session_low.run.call_count, session_high.run.call_count)
        self.assertGreaterEqual(session_high.run.call_count, 1)

    def test_cloud_propainter_splits_chunk_on_http_413_and_falls_back_when_unconfigured(self):
        import io
        import shutil
        from urllib.error import HTTPError
        import av
        from services import video_cleaner
        from services import cloud_inpainter as ci
        from services.cloud_inpainter import (
            CloudInpaintUnavailableError,
            render_cloud_propainter_video,
        )

        # Verify _json_request maps HTTP 413 -> _PayloadTooLargeError and oversize guard -> _PayloadTooLargeError
        err_413 = HTTPError(
            "https://www.reupai.cloud/api/inpaint/cloud",
            413,
            "Content Too Large",
            hdrs=None,
            fp=io.BytesIO(b"Request Entity Too Large"),
        )
        with patch("services.cloud_inpainter.urlopen", side_effect=err_413):
            with self.assertRaises(ci._PayloadTooLargeError):
                ci._json_request("https://www.reupai.cloud/api/inpaint/cloud", payload={"action": "submit"})
        with self.assertRaises(ci._PayloadTooLargeError):
            ci._json_request("https://www.reupai.cloud/api/inpaint/cloud", payload={"x": "a" * 500}, max_body_bytes=100)

        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            src = tmp_dir / "source.mp4"
            out = tmp_dir / "out.mp4"
            ckpt_dir = tmp_dir / ".clean_checkpoint"

            w, h, fps, total_frames = 128, 96, 10, 60
            with av.open(str(src), mode="w") as container:
                stream = container.add_stream("libx264", rate=fps)
                stream.width = w
                stream.height = h
                stream.pix_fmt = "yuv420p"
                for idx in range(total_frames):
                    img = np.full((h, w, 3), 50, dtype=np.uint8)
                    img[60:84, 16:112] = 235
                    frame = av.VideoFrame.from_ndarray(img, format="rgb24")
                    frame.pts = idx
                    for pkt in stream.encode(frame):
                        container.mux(pkt)
                for pkt in stream.encode(None):
                    container.mux(pkt)

            zones = [{"x": 16, "y": 60, "width": 96, "height": 24, "static": False, "intervals": [[0.0, 6.0]]}]
            submit_attempts = {"n": 0}

            def mock_json_req(_url, *, payload=None, **_kw):
                if payload is None:
                    return {"configured": True, "provider": "replicate"}
                if payload.get("action") == "submit":
                    submit_attempts["n"] += 1
                    if submit_attempts["n"] == 1:
                        raise ci._PayloadTooLargeError("HTTP 413 split test")
                    return {"status": "succeeded", "output_url": "https://cdn.example/clean.mp4"}
                return {"status": "succeeded", "output_url": "https://cdn.example/clean.mp4"}

            with (
                patch.dict("os.environ", {"REPLICATE_API_TOKEN": "", "RUNPOD_API_KEY": "", "RUNPOD_PROPAINTER_ENDPOINT_ID": ""}),
                patch("services.cloud_inpainter._json_request", side_effect=mock_json_req),
                patch("services.cloud_inpainter._download_clean_strip", side_effect=lambda _u, dst: shutil.copy2(src, dst) or Path(dst)),
                patch("services.cloud_inpainter.composite_clean_strip", side_effect=lambda _s, _c, _b, out_p, **_kw: shutil.copy2(src, out_p) or Path(out_p)),
            ):
                res = render_cloud_propainter_video(
                    src,
                    out,
                    zones,
                    width=w,
                    height=h,
                    duration=6.0,
                    cloud_auth_token="tok-pro",
                    checkpoint_dir=ckpt_dir,
                )
            self.assertTrue(res.is_file())
            self.assertGreaterEqual(submit_attempts["n"], 3)

            # Part B: When Cloud API returns configured=False (503/unconfigured), video_cleaner falls back seamlessly to LaMa
            with (
                patch.dict("os.environ", {"REPLICATE_API_TOKEN": "", "RUNPOD_API_KEY": "", "RUNPOD_PROPAINTER_ENDPOINT_ID": ""}),
                patch("services.cloud_inpainter.check_cloud_proxy_available", return_value=(False, None)),
            ):
                with self.assertRaises(CloudInpaintUnavailableError):
                    render_cloud_propainter_video(
                        src, out, zones, width=w, height=h, duration=2.0, cloud_auth_token="tok-pro",
                    )

            clean_dir = tmp_dir / "job_fallback"
            clean_dir.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, clean_dir / "source.mp4")
            with (
                patch("cv2.VideoCapture") as cap_cls,
                patch("services.video_cleaner._scan_neural_zones", return_value=(zones, 1)),
                patch("services.watermark_detector.detect_watermark_regions", return_value={"boxes": []}),
                patch("services.cloud_inpainter.render_cloud_propainter_video", side_effect=CloudInpaintUnavailableError("503")),
                patch("services.video_inpainter.render_ai_inpaint_video", side_effect=lambda _s, dst, *_a, **_k: Path(dst).write_bytes(b"lama" * 400)) as lama_mock,
            ):
                cap = cap_cls.return_value
                cap.isOpened.return_value = True
                cap.get.side_effect = [float(fps), float(total_frames), float(w), float(h)]
                manifest = video_cleaner.clean_video_all_text_ai(
                    clean_dir / "source.mp4",
                    clean_dir,
                    mode="inpaint",
                    inpaint_model="cloud_propainter",
                    cloud_auth_token="tok-pro",
                )
            self.assertEqual(manifest["inpaint_model"], "lama")
            self.assertEqual(lama_mock.call_count, 1)


if __name__ == "__main__":
    unittest.main()
