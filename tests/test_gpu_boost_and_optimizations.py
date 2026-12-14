"""Regression tests for R1 & R2 GPU boost contracts, encoder probing, ORT caching, OCR CUDA adapter, and env isolation."""

from __future__ import annotations

import os
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np

APP_DIR = Path(__file__).resolve().parents[1] / "app"
if str(APP_DIR) not in sys.path:
    sys.path.insert(0, str(APP_DIR))


class GpuBoostAndOptimizationsTests(unittest.TestCase):
    def test_resolve_gpu_execution_profile_scaling_and_vram_guard(self):
        from services import gpu_boost

        p0 = gpu_boost.resolve_gpu_execution_profile(0, vram_total_mb=4096)
        self.assertEqual(p0["boost_level"], 0)
        self.assertEqual(p0["nvenc_parallel_workers"], 1)
        self.assertEqual(p0["ffmpeg_decode_threads"], "0")
        self.assertEqual(p0["ffmpeg_filter_threads"], "2")
        self.assertEqual(p0["whisper_cuda_workers"], 1)
        self.assertTrue(p0["release_vram_after_inpaint"])

        p50 = gpu_boost.resolve_gpu_execution_profile(50, vram_total_mb=8192)
        self.assertEqual(p50["boost_level"], 50)
        self.assertEqual(p50["nvenc_parallel_workers"], 2)
        self.assertEqual(p50["ffmpeg_decode_threads"], "0")
        self.assertEqual(p50["ffmpeg_filter_threads"], "4")
        self.assertEqual(p50["whisper_cuda_workers"], 2)
        self.assertFalse(p50["release_vram_after_inpaint"])

        p100 = gpu_boost.resolve_gpu_execution_profile(100, vram_total_mb=4096, vram_percent=30, temperature_c=60)
        self.assertEqual(p100["boost_level"], 100)
        self.assertEqual(p100["nvenc_parallel_workers"], 3)
        self.assertEqual(p100["ffmpeg_decode_threads"], "0")
        self.assertEqual(p100["ffmpeg_filter_threads"], "0")
        self.assertEqual(p100["whisper_cuda_workers"], 2)
        self.assertTrue(p100["release_vram_after_inpaint"])

        # Stability mode, thermal >= 84C, VRAM >= 88% all clamp workers/threads safely
        p_stab = gpu_boost.resolve_gpu_execution_profile(100, stability_mode=True)
        self.assertEqual(p_stab["nvenc_parallel_workers"], 1)
        self.assertEqual(p_stab["ffmpeg_decode_threads"], "4")
        self.assertEqual(p_stab["ffmpeg_filter_threads"], "2")
        self.assertEqual(p_stab["whisper_cuda_workers"], 1)

        p_hot = gpu_boost.resolve_gpu_execution_profile(100, temperature_c=84, vram_percent=40)
        self.assertEqual(p_hot["nvenc_parallel_workers"], 1)

        p_vram = gpu_boost.resolve_gpu_execution_profile(100, temperature_c=60, vram_percent=88)
        self.assertEqual(p_vram["nvenc_parallel_workers"], 1)

        # should_release_vram_after_inpaint boundary around 4608 MiB + env fallback (REUP_GPU_VRAM_* and REUP_VRAM_*)
        with patch.dict(os.environ, {}, clear=False):
            os.environ.pop("REUP_RELEASE_INPAINT_VRAM", None)
            os.environ.pop("REUP_GPU_VRAM_TOTAL_MB", None)
            os.environ.pop("REUP_VRAM_TOTAL_MB", None)
            os.environ.pop("REUP_GPU_VRAM_PERCENT", None)
            os.environ.pop("REUP_VRAM_PERCENT", None)
            self.assertTrue(gpu_boost.should_release_vram_after_inpaint(4096))
            self.assertTrue(gpu_boost.should_release_vram_after_inpaint(4608))
            self.assertFalse(gpu_boost.should_release_vram_after_inpaint(4609))
            self.assertFalse(gpu_boost.should_release_vram_after_inpaint(8192))

            os.environ["REUP_GPU_VRAM_TOTAL_MB"] = "4096"
            os.environ["REUP_GPU_VRAM_PERCENT"] = "90"
            p_env_primary = gpu_boost.resolve_gpu_execution_profile(100)
            self.assertTrue(p_env_primary["release_vram_after_inpaint"])
            self.assertEqual(p_env_primary["nvenc_parallel_workers"], 1)

            os.environ.pop("REUP_GPU_VRAM_TOTAL_MB", None)
            os.environ.pop("REUP_GPU_VRAM_PERCENT", None)
            os.environ["REUP_VRAM_TOTAL_MB"] = "4096"
            os.environ["REUP_VRAM_PERCENT"] = "90"
            p_env_legacy = gpu_boost.resolve_gpu_execution_profile(100)
            self.assertTrue(p_env_legacy["release_vram_after_inpaint"])
            self.assertEqual(p_env_legacy["nvenc_parallel_workers"], 1)

    def test_probe_h264_encoder_runtime_verification_and_mock_isolation(self):
        from services import final_renderer, gpu_boost

        gpu_boost._ffmpeg_encoders_text.cache_clear()
        gpu_boost.probe_h264_encoder.cache_clear()
        calls: list[list[str]] = []

        def fake_gpu_run(cmd, **_kwargs):
            calls.append(list(cmd))
            if "-encoders" in cmd:
                return SimpleNamespace(
                    returncode=0,
                    stdout=" V..... h264_nvenc\n V..... h264_qsv\n V..... h264_amf\n",
                    stderr="",
                )
            enc = cmd[cmd.index("-c:v") + 1]
            # Simulate AMF compiled into ffmpeg -encoders but failing runtime DLL load
            if enc == "h264_amf":
                return SimpleNamespace(returncode=1, stdout="", stderr="DLL amfrt64.dll failed to open")
            return SimpleNamespace(returncode=0, stdout="", stderr="")

        def poisoned_final_renderer_run(*_args, **_kwargs):
            raise AssertionError("final_renderer.subprocess.run must NOT intercept gpu_boost probes")

        import subprocess as _real_subprocess

        try:
            with (
                patch.object(gpu_boost.shutil, "which", return_value="ffmpeg"),
                patch.object(gpu_boost, "subprocess", SimpleNamespace(run=fake_gpu_run, DEVNULL=_real_subprocess.DEVNULL)),
                patch.object(final_renderer, "subprocess", SimpleNamespace(run=poisoned_final_renderer_run, DEVNULL=_real_subprocess.DEVNULL)),
            ):
                avail = gpu_boost.available_h264_encoders()
                self.assertEqual(avail, {"h264_nvenc": True, "h264_qsv": True, "h264_amf": False})
                # Calling twice uses lru_cache without re-spawning subprocesses
                self.assertFalse(gpu_boost.probe_h264_encoder("h264_amf"))
                self.assertEqual(len(calls), 4)  # 1x -encoders + 3x live lavfi probes
        finally:
            gpu_boost._ffmpeg_encoders_text.cache_clear()
            gpu_boost.probe_h264_encoder.cache_clear()

    def test_build_video_filter_unconditional_yuv420p_and_split_overlap_guard(self):
        from services import final_renderer

        with tempfile.TemporaryDirectory() as tmp:
            ass_file = Path(tmp) / "sub.ass"
            ass_file.write_text("[Script Info]\nTitle: t\n", encoding="utf-8")

            # 1) blur_enabled=False + SECONDARY_SUB_REGION only: still normalizes [0:v]format=yuv420p once at entry
            region_sec_only = {
                "video": {"width": 1280, "height": 720},
                "blur": {"x": 0, "y": 580, "width": 1280, "height": 80},
                "subtitle": {"x": 640, "y": 620},
                "blur_enabled": False,
            }
            with (
                patch.object(final_renderer, "ASS_PATH", str(ass_file)),
                patch.object(final_renderer, "BLUR_MODE", "blur"),
                patch.object(final_renderer, "LOGO_MODE", "none"),
                patch.object(final_renderer, "SECONDARY_SUB_BLUR", True),
                patch.object(final_renderer, "SECONDARY_SUB_REGION", {"x": 100, "y": 40, "width": 800, "height": 60}),
                patch.object(final_renderer, "BLUR_INTERVALS", []),
                patch.object(final_renderer, "ANTI_REUSE_ENABLED", False),
                patch.object(final_renderer, "OUTPUT_ASPECT_RATIO", None),
            ):
                vf_sec = final_renderer.build_video_filter(region_sec_only)
                self.assertTrue(vf_sec.startswith("[0:v]format=yuv420p[src_420]"))

            # 2) Non-overlapping boxes (bottom subtitle + top secondary) use parallel split=3
            region_non_overlap = {
                "video": {"width": 1280, "height": 720},
                "blur": {"x": 0, "y": 600, "width": 1280, "height": 80},
                "subtitle": {"x": 640, "y": 640},
                "blur_enabled": True,
            }
            with (
                patch.object(final_renderer, "ASS_PATH", str(ass_file)),
                patch.object(final_renderer, "BLUR_MODE", "blur"),
                patch.object(final_renderer, "LOGO_MODE", "none"),
                patch.object(final_renderer, "SECONDARY_SUB_BLUR", True),
                patch.object(final_renderer, "SECONDARY_SUB_REGION", {"x": 100, "y": 30, "width": 800, "height": 60}),
                patch.object(final_renderer, "BLUR_INTERVALS", []),
                patch.object(final_renderer, "ANTI_REUSE_ENABLED", False),
                patch.object(final_renderer, "OUTPUT_ASPECT_RATIO", None),
            ):
                vf_non_ov = final_renderer.build_video_filter(region_non_overlap)
                self.assertIn("split=3[erase_base][erase_patch_in_0][erase_patch_in_1]", vf_non_ov)

            # 3) Overlapping boxes must NOT use split=3 (must fall back to sequential ops)
            with (
                patch.object(final_renderer, "ASS_PATH", str(ass_file)),
                patch.object(final_renderer, "BLUR_MODE", "blur"),
                patch.object(final_renderer, "LOGO_MODE", "none"),
                patch.object(final_renderer, "SECONDARY_SUB_BLUR", True),
                patch.object(final_renderer, "SECONDARY_SUB_REGION", {"x": 100, "y": 610, "width": 800, "height": 60}),
                patch.object(final_renderer, "BLUR_INTERVALS", []),
                patch.object(final_renderer, "ANTI_REUSE_ENABLED", False),
                patch.object(final_renderer, "OUTPUT_ASPECT_RATIO", None),
            ):
                vf_ov = final_renderer.build_video_filter(region_non_overlap)
                self.assertNotIn("split=3", vf_ov)
                self.assertIn("split=2", vf_ov)

    def test_lama_ort_cache_separation_corrupt_unlink_and_vram_release(self):
        from services import lama_inpainter, migan, subtitle_ocr

        with tempfile.TemporaryDirectory() as tmp:
            models_dir = Path(tmp) / "models"
            inpaint_dir = models_dir / "inpainting"
            inpaint_dir.mkdir(parents=True)
            model_file = inpaint_dir / "lama_fp32.onnx"
            model_file.write_bytes(b"fake-onnx-model-bytes")

            with patch.object(lama_inpainter, "get_models_dir", return_value=models_dir):
                cuda_cache = lama_inpainter._get_ort_cache_path(model_file, "1.24.4", "cuda")
                cpu_cache = lama_inpainter._get_ort_cache_path(model_file, "1.24.4", "cpu")
                self.assertIsNotNone(cuda_cache)
                self.assertIsNotNone(cpu_cache)
                self.assertNotEqual(cuda_cache, cpu_cache)
                self.assertIn(".cuda.opt.onnx", cuda_cache.name)
                self.assertIn(".cpu.opt.onnx", cpu_cache.name)

                # Seed a corrupt cached file and verify _create_session_with_cache unlinks it and falls back cleanly
                cuda_cache.parent.mkdir(parents=True, exist_ok=True)
                cuda_cache.write_bytes(b"corrupt")

                class FakeSessionOptions:
                    def __init__(self):
                        self.graph_optimization_level = None
                        self.intra_op_num_threads = 1
                        self.inter_op_num_threads = 1
                        self.optimized_model_filepath = None

                class FakeSession:
                    def __init__(self, provs):
                        self._provs = provs

                    def get_providers(self):
                        return self._provs

                seen_calls: list[tuple[str, str | None]] = []

                def fake_inference_session(path_str, sess_options=None, providers=None):
                    opt_fp = getattr(sess_options, "optimized_model_filepath", None)
                    seen_calls.append((path_str, opt_fp))
                    if path_str == str(cuda_cache):
                        raise RuntimeError("corrupt cached graph")
                    if opt_fp:
                        Path(opt_fp).write_bytes(b"fresh-optimized-graph")
                    return FakeSession(["CUDAExecutionProvider", "CPUExecutionProvider"])

                fake_ort = SimpleNamespace(
                    __version__="1.24.4",
                    SessionOptions=FakeSessionOptions,
                    GraphOptimizationLevel=SimpleNamespace(ORT_DISABLE_ALL=0, ORT_ENABLE_ALL=99),
                    InferenceSession=fake_inference_session,
                )

                sess = lama_inpainter._create_session_with_cache(
                    fake_ort,
                    model_file,
                    providers=["CUDAExecutionProvider", "CPUExecutionProvider"],
                    ep_tag="cuda",
                    intra_threads=2,
                )
                self.assertEqual(sess.get_providers(), ["CUDAExecutionProvider", "CPUExecutionProvider"])
                self.assertEqual(seen_calls[0][0], str(cuda_cache))
                self.assertEqual(seen_calls[1][0], str(model_file))
                self.assertTrue(cuda_cache.is_file())
                self.assertEqual(cuda_cache.read_bytes(), b"fresh-optimized-graph")

        # Test VRAM release hooks
        lama_inpainter._SESSION = object()
        migan._SESSION = object()
        subtitle_ocr._OCR = object()
        subtitle_ocr._OCR_KEY = ("k",)
        lama_inpainter.release_lama_model()
        migan.release_inpainting_model()
        subtitle_ocr.release_ocr_models()
        self.assertIsNone(lama_inpainter._SESSION)
        self.assertIsNone(migan._SESSION)
        self.assertIsNone(subtitle_ocr._OCR)
        self.assertIsNone(subtitle_ocr._OCR_KEY)

    def test_subtitle_ocr_rapidocr_adapter_cpu_fallback_and_fakecap_preview(self):
        from services import subtitle_ocr

        # 1) _RapidOcrAdapter output compatibility with _json_result and _frame_text
        def fake_rapid_engine(crop):
            return (
                [
                    [[[10, 20], [110, 20], [110, 50], [10, 50]], "Xin chao", 0.96],
                    [[[10, 60], [110, 60], [110, 90], [10, 90]], "ReupAI", 0.92],
                ],
                0.01,
            )

        adapter = subtitle_ocr._RapidOcrAdapter(fake_rapid_engine)
        frame = np.zeros((120, 200, 3), dtype=np.uint8)
        text, score = subtitle_ocr._frame_text(adapter, frame, 0.45, pre_cropped=True)
        self.assertEqual(text, "Xin chao ReupAI")
        self.assertAlmostEqual(score, 0.94, places=3)

        # 2) When RapidOCR CUDA is unavailable and Paddle has no CUDA, _get_ocr falls back cleanly to CPU PaddleOCR
        subtitle_ocr.release_ocr_models()
        fake_paddle = SimpleNamespace(
            set_num_threads=lambda _n: None,
            device=SimpleNamespace(is_compiled_with_cuda=lambda: False),
        )
        fake_paddle_ocr_cls = lambda **kwargs: SimpleNamespace(kwargs=kwargs)
        with (
            patch.dict(sys.modules, {"paddle": fake_paddle, "paddleocr": SimpleNamespace(PaddleOCR=fake_paddle_ocr_cls)}),
            patch.object(subtitle_ocr, "_try_init_rapidocr_cuda", return_value=None),
        ):
            ocr_obj, dev = subtitle_ocr._get_ocr("zh", 2, True)
            self.assertEqual(dev, "cpu")
            self.assertEqual(ocr_obj.kwargs["device"], "cpu")
        subtitle_ocr.release_ocr_models()

        # 3) preview_subtitle_lines compatibility with FakeCap lacking grab()/retrieve()
        class FakeCap:
            def isOpened(self):
                return True

            def get(self, prop):
                import cv2
                if prop == cv2.CAP_PROP_FRAME_COUNT:
                    return 20.0
                if prop == cv2.CAP_PROP_FPS:
                    return 10.0
                if prop == cv2.CAP_PROP_FRAME_WIDTH:
                    return 320.0
                if prop == cv2.CAP_PROP_FRAME_HEIGHT:
                    return 240.0
                return 0.0

            def set(self, _prop, _val):
                return True

            def read(self):
                return True, np.full((240, 320, 3), 255, dtype=np.uint8)

            def release(self):
                return None

        with (
            patch.object(subtitle_ocr.cv2, "VideoCapture", return_value=FakeCap()),
            patch.object(subtitle_ocr, "_get_ocr", return_value=(adapter, "gpu:0")),
        ):
            out = subtitle_ocr.preview_subtitle_lines(
                Path("dummy.mp4"),
                region={"x": 0.0, "y": 0.5, "width": 1.0, "height": 0.4},
                language="zh",
                fps=1.0,
                use_gpu=True,
            )
            self.assertEqual(out["device"], "gpu:0")
            self.assertGreaterEqual(len(out["lines"]), 1)
            self.assertIn("Xin chao", out["lines"][0]["text"])

    def test_pipeline_restores_boost_env_on_exception_and_batch_queue_propagates_metrics(self):
        from core import pipeline as pipe_mod
        from services.batch_queue import DesktopBatchQueue

        # 1) pipeline.py _saved_env restores REUP_BOOST_GPU* and REUP_GPU_VRAM_* even on exception
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            prev_env = {
                "REUP_BOOST_GPU_LEVEL": os.environ.get("REUP_BOOST_GPU_LEVEL"),
                "REUP_BOOST_GPU": os.environ.get("REUP_BOOST_GPU"),
                "REUP_GPU_VRAM_TOTAL_MB": os.environ.get("REUP_GPU_VRAM_TOTAL_MB"),
                "REUP_GPU_VRAM_PERCENT": os.environ.get("REUP_GPU_VRAM_PERCENT"),
            }
            os.environ["REUP_BOOST_GPU_LEVEL"] = "15"
            os.environ.pop("REUP_BOOST_GPU", None)
            os.environ.pop("REUP_GPU_VRAM_TOTAL_MB", None)
            os.environ.pop("REUP_GPU_VRAM_PERCENT", None)
            try:
                def explode(**_kwargs):
                    self.assertEqual(os.environ.get("REUP_BOOST_GPU_LEVEL"), "100")
                    self.assertEqual(os.environ.get("REUP_BOOST_GPU"), "1")
                    self.assertEqual(os.environ.get("REUP_GPU_VRAM_TOTAL_MB"), "4096")
                    self.assertEqual(os.environ.get("REUP_GPU_VRAM_PERCENT"), "55")
                    raise RuntimeError("forced render_only failure")

                with (
                    patch.object(pipe_mod, "require_command", return_value=None),
                    patch.object(pipe_mod, "get_jobs_dir", return_value=tmp_path / "jobs"),
                    patch.object(pipe_mod, "rerender_existing_output", side_effect=explode),
                ):
                    with self.assertRaises(RuntimeError):
                        pipe_mod.pipeline(
                            "https://www.bilibili.com/video/BV1testenv99",
                            mode="subtitle",
                            config={
                                "gpu_boost_level": 100,
                                "render_only": True,
                                "_gpu_vram_total_mb": 4096,
                                "_gpu_vram_percent": 55,
                            },
                        )
                self.assertEqual(os.environ.get("REUP_BOOST_GPU_LEVEL"), "15")
                self.assertIsNone(os.environ.get("REUP_BOOST_GPU"))
                self.assertIsNone(os.environ.get("REUP_GPU_VRAM_TOTAL_MB"))
                self.assertIsNone(os.environ.get("REUP_GPU_VRAM_PERCENT"))
            finally:
                for k, v in prev_env.items():
                    if v is None:
                        os.environ.pop(k, None)
                    else:
                        os.environ[k] = v

        # 2) batch_queue propagates REUP_GPU_VRAM_* & temperature metrics into item["config"]/env and releases VRAM
        with tempfile.TemporaryDirectory() as tmp:
            state_file = Path(tmp) / "batch_queue.json"
            seen_items: list[dict] = []
            seen_env: list[dict] = []
            seen_profile: list[dict] = []
            done_evt = threading.Event()

            def _runner(item: dict) -> None:
                from services import gpu_boost
                seen_items.append(item)
                seen_env.append({
                    "REUP_BOOST_GPU_LEVEL": os.environ.get("REUP_BOOST_GPU_LEVEL"),
                    "REUP_GPU_VRAM_TOTAL_MB": os.environ.get("REUP_GPU_VRAM_TOTAL_MB"),
                    "REUP_GPU_VRAM_PERCENT": os.environ.get("REUP_GPU_VRAM_PERCENT"),
                    "REUP_GPU_TEMP_C": os.environ.get("REUP_GPU_TEMP_C"),
                })
                seen_profile.append(gpu_boost.resolve_gpu_execution_profile())
                done_evt.set()

            hw_snap = {
                "should_throttle": False,
                "gpu": {
                    "available": True,
                    "vram_total_mb": 4096,
                    "vram_percent": 42,
                    "temperature_c": 61,
                },
            }
            with (
                patch("services.batch_queue.get_hardware_snapshot", return_value=hw_snap),
                patch("services.batch_queue.notify_desktop", return_value=True),
                patch("services.batch_queue._release_resident_gpu_models") as release_mock,
            ):
                q = DesktopBatchQueue(state_path=state_file)
                q.start(_runner)
                q.enqueue([{"video_id": "vid_metrics", "title": "Metrics Check", "boost_level": 80}])
                self.assertTrue(done_evt.wait(timeout=5.0))
                q.stop()

            self.assertEqual(len(seen_items), 1)
            cfg = seen_items[0]["config"]
            self.assertEqual(cfg["_gpu_vram_total_mb"], 4096)
            self.assertEqual(cfg["_gpu_vram_percent"], 42)
            self.assertEqual(cfg["_gpu_temperature_c"], 61)
            self.assertEqual(seen_env[0]["REUP_BOOST_GPU_LEVEL"], "80")
            self.assertEqual(seen_env[0]["REUP_GPU_VRAM_TOTAL_MB"], "4096")
            self.assertEqual(seen_env[0]["REUP_GPU_VRAM_PERCENT"], "42")
            self.assertEqual(seen_env[0]["REUP_GPU_TEMP_C"], "61")
            self.assertTrue(seen_profile[0]["release_vram_after_inpaint"])
            release_mock.assert_called_once()

    def test_video_inpainter_preserves_source_bt709_colorspace_metadata(self):
        import subprocess
        import av
        from services import migan, video_inpainter

        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            src_mp4 = tmp_dir / "src_bt709.mp4"
            out_mp4 = tmp_dir / "out_bt709.mp4"
            subprocess.run(
                [
                    "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
                    "-f", "lavfi", "-i", "testsrc2=s=320x240:r=30:d=0.2",
                    "-vf", "format=yuv420p,setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv",
                    "-c:v", "libx264", "-preset", "ultrafast",
                    "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv",
                    str(src_mp4),
                ],
                check=True,
            )

            class FakeMiganSession:
                def run(self, _outputs, feeds):
                    img = feeds["image"]
                    return [img.copy()]

            with (
                patch.object(migan, "load_inpainting_model", return_value=FakeMiganSession()),
                patch.object(video_inpainter, "collect_bidirectional_donors", return_value=None),
            ):
                video_inpainter.render_ai_inpaint_video(
                    src_mp4,
                    out_mp4,
                    [{"x": 40, "y": 180, "width": 240, "height": 40, "static": False, "intervals": [[0.0, 0.2]]}],
                    width=320,
                    height=240,
                    duration=0.2,
                    use_nvenc=False,
                    model_name="migan",
                    boost_level=50,
                )

            with av.open(str(out_mp4)) as container:
                vcc = container.streams.video[0].codec_context
                self.assertEqual(int(vcc.colorspace), 1)       # AVCOL_SPC_BT709
                self.assertEqual(int(vcc.color_primaries), 1)  # AVCOL_PRI_BT709
                self.assertEqual(int(vcc.color_trc), 1)        # AVCOL_TRC_BT709
                self.assertEqual(int(vcc.color_range), 1)      # AVCOL_RANGE_MPEG (tv)


if __name__ == "__main__":
    unittest.main()
