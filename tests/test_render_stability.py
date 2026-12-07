"""Automated tests for FFmpeg render stability, fallbacks, edge-case media, and recovery."""

from __future__ import annotations

import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "app"))

from services import final_renderer, job_db, source_db


HAS_FFMPEG = bool(shutil.which("ffmpeg") and shutil.which("ffprobe"))

_RENDERER_GLOBALS = (
    "VIDEO_PATH",
    "VOICE_PATH",
    "SRT_PATH",
    "ASS_PATH",
    "OUTPUT_PATH",
    "MUSIC_PATH",
    "ORIGINAL_AUDIO_PATH",
    "LOGO_PATH",
    "RENDER_MODE",
    "BLUR_INTERVALS",
    "ORIGINAL_VOLUME",
    "VOICE_VOLUME",
    "MUSIC_VOLUME",
    "PREVIEW_SECONDS",
    "SUBTITLE_TEXT_ONLY",
    "SKIP_AUTO_SUBTITLE_BLUR",
    "OUTPUT_ASPECT_RATIO",
    "WATERMARK_REGIONS",
    "WATERMARK_BLUR_MODE",
    "ERASE_REGIONS",
    "ANTI_REUSE_ENABLED",
)


def _make_synthetic_video(path: Path, *, width: int = 320, height: int = 240, duration: float = 1.2, with_audio: bool = True) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    cmd = [
        "ffmpeg", "-y", "-nostdin", "-hide_banner", "-loglevel", "error",
        "-f", "lavfi", "-i", f"testsrc2=size={width}x{height}:rate=24:duration={duration:.2f}",
    ]
    if with_audio:
        cmd.extend(["-f", "lavfi", "-i", f"sine=frequency=440:sample_rate=44100:duration={duration:.2f}"])
    cmd.extend(["-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p"])
    if with_audio:
        cmd.extend(["-c:a", "aac", "-shortest"])
    cmd.append(str(path))
    result = subprocess.run(cmd, capture_output=True, text=True, check=False)
    if result.returncode != 0 or not path.is_file():
        raise AssertionError(f"Failed to create synthetic video: {result.stderr}")


def _make_synthetic_wav(path: Path, *, duration: float = 1.2) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    cmd = [
        "ffmpeg", "-y", "-nostdin", "-hide_banner", "-loglevel", "error",
        "-f", "lavfi", "-i", f"sine=frequency=520:sample_rate=44100:duration={duration:.2f}",
        "-ac", "2", str(path),
    ]
    result = subprocess.run(cmd, capture_output=True, text=True, check=False)
    if result.returncode != 0 or not path.is_file():
        raise AssertionError(f"Failed to create synthetic wav: {result.stderr}")


def _probe_media(path: Path) -> dict:
    cmd = [
        "ffprobe", "-v", "error",
        "-show_streams", "-show_format",
        "-of", "json", str(path),
    ]
    result = subprocess.run(cmd, capture_output=True, text=True, check=False)
    if result.returncode != 0:
        raise AssertionError(f"ffprobe failed on {path}: {result.stderr}")
    return json.loads(result.stdout)


def _write_basic_srt(path: Path, text: str = "Xin chào ReupAI kiểm tra render ổn định.") -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        f"1\n00:00:00,050 --> 00:00:00,900\n{text}\n",
        encoding="utf-8-sig",
    )


class RenderStabilityTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.saved = {name: getattr(final_renderer, name) for name in _RENDERER_GLOBALS if hasattr(final_renderer, name)}
        self.addCleanup(self._restore_globals)

    def _restore_globals(self):
        for name, value in self.saved.items():
            setattr(final_renderer, name, value)

    def _configure_defaults(self, *, video: Path, srt: Path, ass: Path, output: Path, mode: str = "subtitle", voice: Path | None = None):
        final_renderer.VIDEO_PATH = str(video)
        final_renderer.SRT_PATH = str(srt)
        final_renderer.ASS_PATH = str(ass)
        final_renderer.OUTPUT_PATH = str(output)
        final_renderer.VOICE_PATH = str(voice or (self.root / "missing_voice.wav"))
        final_renderer.MUSIC_PATH = None
        final_renderer.ORIGINAL_AUDIO_PATH = None
        final_renderer.LOGO_PATH = None
        final_renderer.RENDER_MODE = mode
        final_renderer.BLUR_INTERVALS = []
        final_renderer.ORIGINAL_VOLUME = 1.0
        final_renderer.VOICE_VOLUME = 1.0
        final_renderer.MUSIC_VOLUME = 0.25
        final_renderer.PREVIEW_SECONDS = None
        final_renderer.SUBTITLE_TEXT_ONLY = False
        final_renderer.SKIP_AUTO_SUBTITLE_BLUR = False
        final_renderer.OUTPUT_ASPECT_RATIO = "original"
        final_renderer.WATERMARK_REGIONS = []
        final_renderer.ERASE_REGIONS = []
        if hasattr(final_renderer, "ANTI_REUSE_ENABLED"):
            final_renderer.ANTI_REUSE_ENABLED = False

    def test_tc_r01_nvenc_failure_falls_back_to_cpu_libx264(self):
        attempts = []

        def fake_run(cmd, **kwargs):
            attempts.append(list(cmd))
            if "h264_nvenc" in cmd:
                return type("R", (), {"returncode": 1, "stderr": "No NVENC capable devices found"})()
            return type("R", (), {"returncode": 0, "stderr": ""})()

        cmd = ["ffmpeg", "-y", "-i", "in.mp4", "-c:v", "h264_nvenc", "-preset", "p1", "-c:a", "aac", "out.mp4"]
        with patch.object(final_renderer.subprocess, "run", side_effect=fake_run):
            final_renderer.run_ffmpeg_with_fallback(cmd, use_voice=True)

        self.assertGreaterEqual(len(attempts), 2)
        self.assertIn("h264_nvenc", attempts[0])
        self.assertIn("libx264", attempts[-1])
        self.assertNotIn("h264_nvenc", attempts[-1])

    def test_tc_r02_cuda_hwaccel_decode_failure_strips_hwaccel_before_cpu(self):
        attempts = []

        def fake_run(cmd, **kwargs):
            attempts.append(list(cmd))
            if "-hwaccel" in cmd:
                return type("R", (), {"returncode": 1, "stderr": "Impossible to convert between the formats supported by the filter"})()
            return type("R", (), {"returncode": 0, "stderr": ""})()

        cmd = ["ffmpeg", "-y", "-hwaccel", "cuda", "-i", "in.mp4", "-c:v", "h264_nvenc", "-c:a", "aac", "out.mp4"]
        with patch.object(final_renderer.subprocess, "run", side_effect=fake_run):
            final_renderer.run_ffmpeg_with_fallback(cmd, use_voice=True)

        self.assertEqual(len(attempts), 2)
        self.assertIn("-hwaccel", attempts[0])
        self.assertNotIn("-hwaccel", attempts[1])
        self.assertIn("h264_nvenc", attempts[1])

    def test_tc_r03_audio_copy_failure_falls_back_to_aac(self):
        attempts = []

        def fake_run(cmd, **kwargs):
            attempts.append(list(cmd))
            if "-c:a" in cmd and cmd[cmd.index("-c:a") + 1] == "copy":
                return type("R", (), {"returncode": 1, "stderr": "Could not find tag for codec opus in stream #1"})()
            return type("R", (), {"returncode": 0, "stderr": ""})()

        cmd = ["ffmpeg", "-y", "-i", "in.mp4", "-c:v", "libx264", "-c:a", "copy", "out.mp4"]
        with patch.object(final_renderer.subprocess, "run", side_effect=fake_run):
            final_renderer.run_ffmpeg_with_fallback(cmd, use_voice=False)

        self.assertEqual(len(attempts), 2)
        self.assertEqual(attempts[1][attempts[1].index("-c:a") + 1], "aac")

    def test_tc_r05_corrupt_checkpoint_segment_reencodes_only_corrupt_segment(self):
        video = self.root / "source.mp4"
        ass = self.root / "final.ass"
        output = self.root / "final_sub.mp4"
        video.write_bytes(b"v" * 4096)
        ass.write_text("[Script Info]\nTitle: T\n\n[Events]\n", encoding="utf-8-sig")
        region = {"video": {"width": 1280, "height": 720}, "blur": {"x": 0, "y": 500, "width": 1280, "height": 100}}
        self._configure_defaults(video=video, srt=self.root / "s.srt", ass=ass, output=output)

        sig = final_renderer._render_checkpoint_signature(region, "subtitle", False, False, False)
        chunk_dir = output.with_name(f"{output.stem}.render_chunks")
        chunk_dir.mkdir(parents=True)
        (chunk_dir / "checkpoint.json").write_text(
            json.dumps({"signature": sig, "chunk_seconds": 600, "duration": 1200.0}),
            encoding="utf-8",
        )
        (chunk_dir / "seg_00000.mp4").write_bytes(b"VALID_SEG" * 300)
        (chunk_dir / "seg_00001.mp4").write_bytes(b"")  # corrupt 0-byte file

        rendered_cmds = []

        def fake_run_ffmpeg(cmd, use_voice=False):
            rendered_cmds.append(list(cmd))
            Path(cmd[-1]).write_bytes(b"VALID_SEG" * 300)

        def fake_concat(cmd, **kwargs):
            Path(cmd[-1]).write_bytes(b"FINAL_MP4" * 300)
            return type("R", (), {"returncode": 0, "stderr": ""})()

        with patch.object(final_renderer, "_probe_has_audio", return_value=False), \
             patch.object(final_renderer, "_segment_video_ok", side_effect=lambda p: Path(p).is_file() and Path(p).stat().st_size >= 1024), \
             patch.object(final_renderer, "ffmpeg_has_nvenc", return_value=False), \
             patch.object(final_renderer, "run_ffmpeg_with_fallback", side_effect=fake_run_ffmpeg), \
             patch.object(final_renderer.subprocess, "run", side_effect=fake_concat):
            final_renderer._render_segmented_long_video(
                region,
                mode="subtitle",
                duration_sec=1200.0,
                chunk_seconds=600,
                use_voice=False,
                use_music=False,
                use_logo=False,
                logo_path=None,
                logo_is_prepared=False,
                output_path=output,
            )

        self.assertEqual(len(rendered_cmds), 1)
        self.assertIn("600.000", rendered_cmds[0])
        self.assertTrue(output.is_file())
        self.assertFalse(chunk_dir.exists())

    def test_tc_r07_concat_failure_preserves_existing_output_and_segments(self):
        video = self.root / "source.mp4"
        ass = self.root / "final.ass"
        output = self.root / "final_sub.mp4"
        video.write_bytes(b"v" * 4096)
        ass.write_text("[Script Info]\nTitle: T\n\n[Events]\n", encoding="utf-8-sig")
        output.write_bytes(b"existing-good-output")
        region = {"video": {"width": 1280, "height": 720}, "blur": {"x": 0, "y": 500, "width": 1280, "height": 100}}
        self._configure_defaults(video=video, srt=self.root / "s.srt", ass=ass, output=output)

        def fake_run_ffmpeg(cmd, use_voice=False):
            Path(cmd[-1]).write_bytes(b"VALID_SEG" * 300)

        def fail_concat(cmd, **kwargs):
            Path(cmd[-1]).write_bytes(b"partial-broken")
            return type("R", (), {"returncode": 1, "stderr": "Invalid data found when processing input\nconcat error detail"})()

        with patch.object(final_renderer, "_probe_has_audio", return_value=False), \
             patch.object(final_renderer, "_segment_video_ok", side_effect=lambda p: Path(p).is_file() and Path(p).stat().st_size >= 1024), \
             patch.object(final_renderer, "ffmpeg_has_nvenc", return_value=False), \
             patch.object(final_renderer, "run_ffmpeg_with_fallback", side_effect=fake_run_ffmpeg), \
             patch.object(final_renderer.subprocess, "run", side_effect=fail_concat):
            with self.assertRaises(RuntimeError) as ctx:
                final_renderer._render_segmented_long_video(
                    region,
                    mode="subtitle",
                    duration_sec=1200.0,
                    chunk_seconds=600,
                    use_voice=False,
                    use_music=False,
                    use_logo=False,
                    logo_path=None,
                    logo_is_prepared=False,
                    output_path=output,
                )

        self.assertIn("concat error detail", str(ctx.exception))
        self.assertEqual(output.read_bytes(), b"existing-good-output")
        self.assertFalse(output.with_name(f"{output.stem}.concat.tmp{output.suffix}").exists())
        chunk_dir = output.with_name(f"{output.stem}.render_chunks")
        self.assertTrue((chunk_dir / "seg_00000.mp4").is_file())
        self.assertTrue((chunk_dir / "seg_00001.mp4").is_file())

    @unittest.skipUnless(HAS_FFMPEG, "ffmpeg and ffprobe are required")
    def test_tc_r08_odd_dimensions_and_tiny_boxblur_render_cleanly_with_real_ffmpeg(self):
        self.assertEqual(final_renderer.even_int(321), 320)
        self.assertEqual(final_renderer._safe_boxblur_filter(8, 6, 20), "boxblur=2:3:0:3")

        video = self.root / "src_odd_region.mp4"
        srt = self.root / "sub.srt"
        ass = self.root / "sub.ass"
        output = self.root / "out_odd.mp4"
        _make_synthetic_video(video, width=320, height=240, duration=1.2, with_audio=True)
        _write_basic_srt(srt)
        self._configure_defaults(video=video, srt=srt, ass=ass, output=output)

        region = {
            "video": {"width": 320, "height": 240},
            "blur": {"x": 1, "y": 181, "width": 319, "height": 59},
        }
        with patch.object(final_renderer, "ffmpeg_has_nvenc", return_value=False), \
             patch.object(final_renderer, "get_bilibili_logo_path", return_value=None):
            final_renderer.render_final(region)

        info = _probe_media(output)
        v_streams = [s for s in info["streams"] if s["codec_type"] == "video"]
        self.assertEqual(len(v_streams), 1)
        self.assertGreater(float(info["format"]["duration"]), 0.9)

    @unittest.skipUnless(HAS_FFMPEG, "ffmpeg and ffprobe are required")
    def test_tc_r09_silent_video_without_audio_renders_subtitle_and_voiceover(self):
        video = self.root / "silent.mp4"
        srt = self.root / "sub.srt"
        ass = self.root / "sub.ass"
        out_sub = self.root / "out_silent_sub.mp4"
        out_voice = self.root / "out_silent_voice.mp4"
        voice_wav = self.root / "voice.wav"

        _make_synthetic_video(video, width=320, height=240, duration=1.2, with_audio=False)
        _make_synthetic_wav(voice_wav, duration=1.2)
        _write_basic_srt(srt)

        region = {"video": {"width": 320, "height": 240}, "blur": {"x": 0, "y": 180, "width": 320, "height": 60}}

        with patch.object(final_renderer, "ffmpeg_has_nvenc", return_value=False), \
             patch.object(final_renderer, "get_bilibili_logo_path", return_value=None):
            self._configure_defaults(video=video, srt=srt, ass=ass, output=out_sub, mode="subtitle")
            final_renderer.render_final(region)
            sub_info = _probe_media(out_sub)
            self.assertEqual([s["codec_type"] for s in sub_info["streams"]], ["video"])

            self._configure_defaults(video=video, srt=srt, ass=ass, output=out_voice, mode="voiceover", voice=voice_wav)
            final_renderer.render_final(region)
            voice_info = _probe_media(out_voice)
            self.assertEqual(sorted(s["codec_type"] for s in voice_info["streams"]), ["audio", "video"])

    @unittest.skipUnless(HAS_FFMPEG, "ffmpeg and ffprobe are required")
    def test_tc_r10_unicode_spaces_brackets_commas_and_concat_apostrophe(self):
        special_dir = self.root / "Tập 1 (bản mới), [hd]"
        video = special_dir / "nguồn video.mp4"
        srt = special_dir / "phụ đề.srt"
        ass = special_dir / "final.ass"
        output = special_dir / "thành phẩm.mp4"

        _make_synthetic_video(video, width=320, height=240, duration=1.1, with_audio=True)
        _write_basic_srt(srt, "Phụ đề tiếng Việt có dấu, [ngoặc]!")
        self._configure_defaults(video=video, srt=srt, ass=ass, output=output, mode="subtitle")

        region = {"video": {"width": 320, "height": 240}, "blur": {"x": 0, "y": 180, "width": 320, "height": 60}}
        with patch.object(final_renderer, "ffmpeg_has_nvenc", return_value=False), \
             patch.object(final_renderer, "get_bilibili_logo_path", return_value=None):
            final_renderer.render_final(region)

        info = _probe_media(output)
        self.assertGreater(float(info["format"]["duration"]), 0.8)

        # Verify concat.txt escapes apostrophes properly in segmented render
        apos_dir = self.root / "O'Brien"
        apos_dir.mkdir(parents=True)
        apos_out = apos_dir / "out.mp4"
        captured_concat = {}

        def fake_run_ffmpeg(cmd, use_voice=False):
            Path(cmd[-1]).write_bytes(b"VALID_SEG" * 300)

        def spy_concat(cmd, **kwargs):
            concat_path = Path(cmd[cmd.index("-i") + 1])
            captured_concat["text"] = concat_path.read_text(encoding="utf-8")
            Path(cmd[-1]).write_bytes(b"FINAL_MP4" * 300)
            return type("R", (), {"returncode": 0, "stderr": ""})()

        self._configure_defaults(video=video, srt=srt, ass=ass, output=apos_out)
        with patch.object(final_renderer, "_probe_has_audio", return_value=False), \
             patch.object(final_renderer, "_segment_video_ok", return_value=True), \
             patch.object(final_renderer, "ffmpeg_has_nvenc", return_value=False), \
             patch.object(final_renderer, "run_ffmpeg_with_fallback", side_effect=fake_run_ffmpeg), \
             patch.object(final_renderer.subprocess, "run", side_effect=spy_concat):
            final_renderer._render_segmented_long_video(
                region,
                mode="subtitle",
                duration_sec=1200.0,
                chunk_seconds=600,
                use_voice=False,
                use_music=False,
                use_logo=False,
                logo_path=None,
                logo_is_prepared=False,
                output_path=apos_out,
            )
        self.assertIn(r"O'\''Brien", captured_concat["text"])

    @unittest.skipUnless(HAS_FFMPEG, "ffmpeg and ffprobe are required")
    def test_tc_r11_very_short_video_renders_cleanly(self):
        video = self.root / "short.mp4"
        srt = self.root / "short.srt"
        ass = self.root / "short.ass"
        output = self.root / "short_out.mp4"
        _make_synthetic_video(video, width=320, height=240, duration=0.45, with_audio=True)
        _write_basic_srt(srt, "Ngắn")
        self._configure_defaults(video=video, srt=srt, ass=ass, output=output, mode="subtitle")

        region = {"video": {"width": 320, "height": 240}, "blur": {"x": 0, "y": 180, "width": 320, "height": 60}}
        with patch.object(final_renderer, "ffmpeg_has_nvenc", return_value=False), \
             patch.object(final_renderer, "get_bilibili_logo_path", return_value=None):
            final_renderer.render_final(region)

        info = _probe_media(output)
        self.assertGreater(float(info["format"]["duration"]), 0.2)

    def test_tc_r14_recover_interrupted_jobs_clears_active_queue(self):
        db_path = self.root / "reup.db"
        prev_ready = job_db._schema_ready
        self.addCleanup(setattr, job_db, "_schema_ready", prev_ready)

        with patch.object(source_db, "DATA_DIR", self.root), \
             patch.object(source_db, "DB_PATH", db_path):
            job_db._schema_ready = False
            source_db.init_db()
            job_db.ensure_job_schema()

            conn = source_db.get_connection()
            try:
                for idx, status in enumerate(("queued", "processing", "stopping", "completed"), start=1):
                    conn.execute(
                        """
                        INSERT INTO jobs (job_key, platform_video_id, channel_key, mode, status, stage, progress)
                        VALUES (?, ?, 'default', 'subtitle', ?, ?, 50)
                        """,
                        (f"job-{idx}", f"vid-{idx}", status, status),
                    )
                conn.commit()
            finally:
                conn.close()

            recovered = job_db.recover_interrupted_jobs()
            self.assertEqual(recovered, 3)
            self.assertEqual(job_db.list_active_jobs(), [])

            conn = source_db.get_connection()
            try:
                rows = {
                    row["platform_video_id"]: row["status"]
                    for row in conn.execute("SELECT platform_video_id, status FROM jobs").fetchall()
                }
            finally:
                conn.close()
            self.assertEqual(rows["vid-1"], "interrupted")
            self.assertEqual(rows["vid-2"], "interrupted")
            self.assertEqual(rows["vid-3"], "interrupted")
            self.assertEqual(rows["vid-4"], "completed")


if __name__ == "__main__":
    unittest.main()
