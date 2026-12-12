"""Verify the Studio API with isolated data and real FFmpeg, without contacting publishers."""
import base64
import io
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch


@unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "Requires FFmpeg")
class ThumbnailShortsTest(unittest.TestCase):
    def test_studio_export(self):
        # runtime_paths and the library initialise globals on import. Never point the
        # current test runner at a disposable workspace shared with unrelated tests.
        with tempfile.TemporaryDirectory() as tmp:
            (Path(tmp) / ".migration-complete").touch()
            subprocess.run(
                [sys.executable, __file__, "--isolated"],
                env={**os.environ, "REUP_DATA_DIR": tmp, "REUP_LOCAL_ENGINE": "1"},
                timeout=90, check=True,
            )


def check_export():
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "app"))
    from fastapi.testclient import TestClient
    from PIL import Image
    import local_engine as engine
    from services import manual_editor

    root = Path(os.environ["REUP_DATA_DIR"])
    assert engine.get_runtime_root().resolve() == root.resolve()
    path = root / "source.mp4"
    subprocess.run([
        "ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=c=lime:s=320x180:r=12:d=1.25",
        "-f", "lavfi", "-i", "sine=f=440:d=1.25", "-c:v", "libx264", "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-shortest", str(path)
    ], check=True)
    original = path.read_bytes()
    png = Image.new("RGB", (1080, 1920), "red")
    png.paste("blue", (0, 960, 1080, 1920))
    buffer = io.BytesIO()
    png.save(buffer, format="PNG")
    files = {"panels": ("panels.png", buffer.getvalue(), "image/png"),
             "video": ("source.mp4", original, "video/mp4")}
    route = "/api/studio/thumbnail/shorts"
    data = {"source": "local", "title": "Phim thử số 1", "slot_height": "608"}
    client = TestClient(engine.app)
    assert client.post(route, data=data, files=files).status_code == 401
    client.headers.update({"Authorization": "Bearer " + engine.LOCAL_TOKEN})
    assert client.post(route, data={**data, "slot_height": "1920"}, files=files).status_code == 400
    assert client.post(route, data=data, files={**files, "panels": ("bad.png", b"bad")}).status_code == 400
    assert client.post(route, data={"source": "output", "video_id": "missing"}, files=files).status_code == 404
    assert client.post(route, data={"source": "output", "video_id": "../evil"}, files=files).status_code == 400

    with patch.object(manual_editor, "_pick_encoder", return_value="libx264"):
        response = client.post(route, data=data, files=files)
        assert response.status_code == 200, response.text
        job = response.json()
        end = time.monotonic() + 45
        while time.monotonic() < end:
            status = client.get("/api/studio/manual-edit/status/" + job["task_id"]).json()
            if status["status"] != "running":
                break
            time.sleep(0.15)
        assert status["status"] == "done" and status["progress"] == 100, status
    item = job["item"]
    video = engine._youtube_video({**item, "account_id": "test"}, "test")
    assert video != path and path.read_bytes() == original
    info = manual_editor.probe_video_info(video)
    assert (info["width"], info["height"]) == (1080, 1920), info
    assert info["has_audio"] and abs(info["duration"] - 1.25) < 0.2, info
    outputs = client.get("/api/library/outputs").json()["outputs"]
    output = next(row for row in outputs if row["video_id"] == item["video_id"])
    assert output["title"] == data["title"] and output["mode_label"] == "Shorts 9:16", output
    assert client.get(status["stream_url"]).content == video.read_bytes()
    # Sample the end as well as the beginning to check the overlay stays present.
    for t in ("0", "1"):
        raw = subprocess.check_output([
            "ffmpeg", "-v", "error", "-ss", t, "-i", str(video), "-frames:v", "1",
            "-f", "image2pipe", "-vcodec", "png", "-",
        ])
        with Image.open(io.BytesIO(raw)) as frame:
            for y, component in [(200, 0), (960, 1), (1600, 2)]:
                assert frame.getpixel((540, y))[component] > 220
    for height, fit in [(608, False), (1080, True), (1352, False)]:
        params = {"source": "output", "video_id": item["video_id"], "channel": item["channel"],
                  "mode": item["mode"], "t": 0.3, "slot_height": height, "fit": fit}
        frame = client.get("/api/studio/thumbnail/frame", params=params)
        assert frame.status_code == 200, frame.text[:200]
        raw = base64.b64decode(frame.json()["image_data_url"].split(",")[1])
        with Image.open(io.BytesIO(raw)) as still:
            assert still.size == (1080, height)
            assert still.getpixel((540, height // 2))[1] > 220
    client.close()


if __name__ == "__main__":
    if sys.argv[1:] == ["--isolated"]:
        check_export()
    else:
        unittest.main()
