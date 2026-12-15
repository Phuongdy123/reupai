import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

APP_DIR = Path(__file__).resolve().parents[1] / "app"
if str(APP_DIR) not in sys.path:
    sys.path.insert(0, str(APP_DIR))


def _make_sample_mp4(dest: Path, duration: float = 3.0) -> None:
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        raise unittest.SkipTest("ffmpeg not available")
    cmd = [
        ffmpeg,
        "-y",
        "-hide_banner",
        "-loglevel", "error",
        "-f", "lavfi", "-i", f"testsrc2=size=320x180:rate=25:duration={duration}",
        "-f", "lavfi", "-i", f"sine=frequency=440:sample_rate=44100:duration={duration}",
        "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-b:a", "96k",
        str(dest),
    ]
    res = subprocess.run(cmd, capture_output=True, text=True, timeout=20, check=False)
    if res.returncode != 0 or not dest.is_file():
        raise RuntimeError(f"Failed to generate test clip: {res.stderr}")


class ManualEditorProTests(unittest.TestCase):
    def test_write_ass_overlays_animations(self):
        from services.manual_editor import write_ass_overlays

        with tempfile.TemporaryDirectory() as td:
            ass_path = Path(td) / "anim.ass"
            ok = write_ass_overlays(
                [
                    {"text": "Plain", "start": 0.0, "end": 1.5, "x": 50, "y": 80, "animation": "none"},
                    {"text": "FadeIn", "start": 1.5, "end": 3.0, "x": 50, "y": 80, "animation": "fade"},
                    {"text": "PopText", "start": 3.0, "end": 4.5, "x": 50, "y": 50, "animation": "pop"},
                    {"text": "SlideUp", "start": 4.5, "end": 6.0, "x": 50, "y": 85, "animation": "slide_up", "italic": True, "font_family": "Segoe UI"},
                ],
                1280,
                720,
                ass_path,
            )
            self.assertTrue(ok)
            content = ass_path.read_text(encoding="utf-8")
            self.assertIn("\\pos(640,576)", content)
            self.assertIn("\\fad(", content)
            self.assertIn("\\fscx60\\fscy60\\t(", content)
            self.assertIn("\\move(640,", content)
            self.assertIn("\\fnSegoe UI", content)
            self.assertIn("\\i1", content)

    def test_extract_media_strip_frames_peaks_and_cache(self):
        from services.manual_editor import extract_media_strip

        with tempfile.TemporaryDirectory() as td:
            src = Path(td) / "sample.mp4"
            _make_sample_mp4(src, duration=2.4)

            first = extract_media_strip(src, max_frames=8, peak_count=64, timeout_sec=10.0)
            self.assertTrue(first["ok"])
            self.assertFalse(first["cached"])
            self.assertTrue(first["has_audio"])
            self.assertGreaterEqual(len(first["frames"]), 4)
            self.assertTrue(all(f.startswith("data:image/jpeg;base64,") for f in first["frames"]))
            self.assertEqual(len(first["peaks"]), 64)
            self.assertTrue(all(0.0 <= p <= 1.0 for p in first["peaks"]))
            self.assertGreater(max(first["peaks"]), 0.2)

            second = extract_media_strip(src, max_frames=8, peak_count=64, timeout_sec=10.0)
            self.assertTrue(second["ok"])
            self.assertTrue(second["cached"])
            self.assertEqual(len(second["frames"]), len(first["frames"]))
            self.assertEqual(second["peaks"], first["peaks"])

            missing = extract_media_strip(Path(td) / "does_not_exist.mp4")
            self.assertFalse(missing["ok"])
            self.assertEqual(missing["frames"], [])
            self.assertEqual(missing["peaks"], [])

    def test_xfade_transitions_and_concat_preservation(self):
        from services.manual_editor import build_manual_edit_ffmpeg_cmd, probe_video_info

        with tempfile.TemporaryDirectory() as td:
            work = Path(td)
            src = work / "src.mp4"
            _make_sample_mp4(src, duration=3.6)
            probe = probe_video_info(src)

            # 1. Hard-cut project (no transitions) must keep concat path untouched
            hard_project = {
                "segments": [
                    {"start": 0.0, "end": 1.2, "speed": 1.0, "transition": "none"},
                    {"start": 1.2, "end": 2.4, "speed": 1.0, "transition": "none"},
                ]
            }
            hard_cmd, hard_dur = build_manual_edit_ffmpeg_cmd(
                src, work / "hard.mp4", hard_project, probe, work, video_encoder="libx264"
            )
            fc_hard = hard_cmd[hard_cmd.index("-filter_complex") + 1]
            self.assertIn("concat=n=2:v=1:a=1[vcat][acat]", fc_hard)
            self.assertNotIn("xfade=", fc_hard)
            self.assertAlmostEqual(hard_dur, 2.4, delta=0.05)

            # 2. Mixed 3-segment xfade project (fade + none + oversized duration clamped safely)
            xfade_out = work / "xfade_out.mp4"
            xfade_project = {
                "fade_in": 0.2,
                "fade_out": 0.3,
                "segments": [
                    {"start": 0.0, "end": 1.2, "speed": 1.0, "transition": "fade", "transition_duration": 0.4},
                    {"start": 1.2, "end": 2.4, "speed": 1.0, "transition": "none", "transition_duration": 0.5},
                    {"start": 2.4, "end": 3.4, "speed": 1.0, "transition": "wipeleft", "transition_duration": 1.5},
                ],
                "texts": [
                    {"text": "Xin chào CapCut", "start": 0.2, "end": 1.8, "x": 50, "y": 82, "animation": "pop"}
                ],
            }
            xf_cmd, xf_dur = build_manual_edit_ffmpeg_cmd(
                src, xfade_out, xfade_project, probe, work, video_encoder="libx264"
            )
            fc_xf = xf_cmd[xf_cmd.index("-filter_complex") + 1]
            self.assertIn("xfade=transition=fade:duration=0.400", fc_xf)
            self.assertIn("acrossfade=d=0.400", fc_xf)
            self.assertIn("settb=AVTB", fc_xf)
            # Total duration should be 1.2 + 1.2 + 1.0 - 0.4 = 3.0s
            self.assertAlmostEqual(xf_dur, 3.0, delta=0.08)

            proc = subprocess.run(xf_cmd, capture_output=True, text=True, timeout=30, check=False)
            self.assertEqual(proc.returncode, 0, msg=proc.stderr[-500:])
            self.assertTrue(xfade_out.is_file())
            out_info = probe_video_info(xfade_out)
            self.assertTrue(out_info["has_audio"])
            self.assertAlmostEqual(out_info["duration"], xf_dur, delta=0.35)

    def test_silent_video_mixed_xfade_and_media_strip_endpoint(self):
        from fastapi.testclient import TestClient
        import local_engine
        from services.manual_editor import build_manual_edit_ffmpeg_cmd, probe_video_info

        ffmpeg = shutil.which("ffmpeg")
        if not ffmpeg:
            raise unittest.SkipTest("ffmpeg not available")

        with tempfile.TemporaryDirectory() as td:
            work = Path(td)
            silent_src = work / "silent.mp4"
            subprocess.run(
                [
                    ffmpeg, "-y", "-hide_banner", "-loglevel", "error",
                    "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=24:duration=3.2",
                    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
                    str(silent_src),
                ],
                check=True,
                capture_output=True,
                timeout=20,
            )
            probe = probe_video_info(silent_src)
            self.assertFalse(probe["has_audio"])
            out_path = work / "silent_xfade.mp4"
            cmd, dur = build_manual_edit_ffmpeg_cmd(
                silent_src,
                out_path,
                {
                    "fade_in": 0.2,
                    "fade_out": 0.2,
                    "segments": [
                        {"start": 0.0, "end": 1.1, "speed": 1.0, "transition": "fade", "transition_duration": 0.3},
                        {"start": 1.1, "end": 2.1, "speed": 1.0, "transition": "none", "transition_duration": 0.3},
                        {"start": 2.1, "end": 3.1, "speed": 1.25, "transition": "none", "transition_duration": 0.3},
                    ],
                },
                probe,
                work,
                video_encoder="libx264",
            )
            proc = subprocess.run(cmd, capture_output=True, text=True, timeout=30, check=False)
            self.assertEqual(proc.returncode, 0, msg=proc.stderr[-500:])
            self.assertTrue(out_path.is_file())
            self.assertAlmostEqual(probe_video_info(out_path)["duration"], dur, delta=0.35)

            # FastAPI TestClient integration test for POST /api/studio/manual-edit/media-strip
            client = TestClient(local_engine.app)
            headers = {"Authorization": "Bearer " + local_engine.LOCAL_TOKEN}

            # Missing video returns graceful empty strip
            resp_missing = client.post(
                "/api/studio/manual-edit/media-strip",
                json={"video_id": "nonexistent_vid_999", "channel": "default", "mode": "voiceover"},
                headers=headers,
            )
            self.assertEqual(resp_missing.status_code, 200)
            body_missing = resp_missing.json()
            self.assertTrue(body_missing["ok"])
            self.assertEqual(body_missing["frames"], [])
            self.assertEqual(body_missing["peaks"], [])

            # Real video path via patched resolver
            orig_find = local_engine.find_result_file
            orig_src = local_engine.local_source_for_process
            try:
                local_engine.find_result_file = lambda ch, vid, mode: str(silent_src) if vid == "strip_test_vid" else None
                local_engine.local_source_for_process = lambda ch, vid: None
                resp_ok = client.post(
                    "/api/studio/manual-edit/media-strip",
                    json={"video_id": "strip_test_vid", "channel": "default", "mode": "voiceover"},
                    headers=headers,
                )
            finally:
                local_engine.find_result_file = orig_find
                local_engine.local_source_for_process = orig_src

            self.assertEqual(resp_ok.status_code, 200)
            body_ok = resp_ok.json()
            self.assertTrue(body_ok["ok"])
            self.assertGreaterEqual(len(body_ok["frames"]), 4)
            self.assertFalse(body_ok["has_audio"])


if __name__ == "__main__":
    unittest.main()
