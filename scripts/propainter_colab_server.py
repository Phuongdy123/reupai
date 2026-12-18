"""Free Google Colab / Kaggle ProPainter GPU Server + Cloudflare Tunnel for ReupAI.

Run inside a Colab/Kaggle GPU notebook cell:
    !python propainter_colab_server.py

Copy the printed PROPAINTER_CUSTOM_URL into D:\\ReupAI-Data\\config\\engine.env
and restart ReupAI Local Engine.
"""
from __future__ import annotations

import base64
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path


WORK_ROOT = Path("/content/propainter_srv") if Path("/content").exists() else Path.cwd() / "propainter_srv"
REPO_DIR = WORK_ROOT / "ProPainter"
WEIGHTS_URL = "https://github.com/sczhou/ProPainter/releases/download/v0.1.0"
WEIGHT_FILES = ("ProPainter.pth", "raft-things.pth", "recurrent_flow_completion.pth")


def _run(cmd: list[str], cwd: Path | None = None) -> None:
    subprocess.run(cmd, cwd=str(cwd) if cwd else None, check=True)


def ensure_propainter_installed() -> None:
    WORK_ROOT.mkdir(parents=True, exist_ok=True)
    if not (REPO_DIR / "inference_propainter.py").is_file():
        _run(["git", "clone", "--depth", "1", "https://github.com/sczhou/ProPainter.git", str(REPO_DIR)])
    _run([sys.executable, "-m", "pip", "install", "-q", "fastapi", "uvicorn", "einops", "scipy", "imageio", "imageio-ffmpeg", "av"])
    weights_dir = REPO_DIR / "weights"
    weights_dir.mkdir(parents=True, exist_ok=True)
    for wf in WEIGHT_FILES:
        dst = weights_dir / wf
        if not dst.is_file():
            _run(["curl", "-L", "-o", str(dst), f"{WEIGHTS_URL}/{wf}"])


def ensure_cloudflared() -> Path:
    cf_bin = WORK_ROOT / "cloudflared"
    if not cf_bin.is_file():
        _run([
            "curl", "-L", "-o", str(cf_bin),
            "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64",
        ])
        cf_bin.chmod(0o755)
    return cf_bin


def create_app():
    from fastapi import FastAPI, Header, HTTPException
    from pydantic import BaseModel

    app = FastAPI(title="ReupAI Free ProPainter GPU")
    expected_token = (os.getenv("PROPAINTER_CUSTOM_TOKEN") or "").strip()

    class InpaintBody(BaseModel):
        video: str
        mask: str
        strip_box: list[int] | None = None
        fps: float = 30.0

    @app.get("/health")
    def health():
        return {"ok": True, "service": "propainter-custom"}

    @app.post("/inpaint")
    def inpaint(body: InpaintBody, authorization: str | None = Header(default=None)):
        if expected_token and (authorization or "").strip() != f"Bearer {expected_token}":
            raise HTTPException(status_code=401, detail="Unauthorized")
        if "," not in body.video or "," not in body.mask:
            raise HTTPException(status_code=400, detail="Invalid data URL")

        with tempfile.TemporaryDirectory(prefix="reup_pp_colab_") as td:
            tmp = Path(td)
            vid_path = tmp / "strip.mp4"
            msk_path = tmp / "mask.mp4"
            out_dir = tmp / "out"
            vid_path.write_bytes(base64.b64decode(body.video.split(",", 1)[1]))
            msk_path.write_bytes(base64.b64decode(body.mask.split(",", 1)[1]))

            cmd = [
                sys.executable,
                str(REPO_DIR / "inference_propainter.py"),
                "--video", str(vid_path),
                "--mask", str(msk_path),
                "--output", str(out_dir),
                "--subvideo_length", "80",
                "--neighbor_length", "10",
                "--ref_stride", "10",
                "--fp16",
            ]
            if body.strip_box and len(body.strip_box) == 4:
                w = max(16, int(body.strip_box[2]) & ~7)
                h = max(16, int(body.strip_box[3]) & ~7)
                cmd.extend(["--width", str(w), "--height", str(h)])

            subprocess.run(cmd, cwd=str(REPO_DIR), check=True)
            candidates = sorted(out_dir.rglob("inpaint_out.mp4")) or sorted(out_dir.rglob("*.mp4"))
            if not candidates:
                raise HTTPException(status_code=500, detail="ProPainter did not produce output video")
            b64 = base64.b64encode(candidates[0].read_bytes()).decode("ascii")
            return {"ok": True, "video_data_url": f"data:video/mp4;base64,{b64}"}

    return app


def main() -> None:
    ensure_propainter_installed()
    cf_bin = ensure_cloudflared()
    import uvicorn

    app = create_app()
    threading.Thread(
        target=lambda: uvicorn.run(app, host="127.0.0.1", port=8765, log_level="warning"),
        daemon=True,
    ).start()
    time.sleep(2.0)

    proc = subprocess.Popen(
        [str(cf_bin), "tunnel", "--url", "http://127.0.0.1:8765", "--no-autoupdate"],
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
    )
    assert proc.stdout is not None
    for line in proc.stdout:
        print(line, end="")
        m = re.search(r"https://[a-z0-9-]+\.trycloudflare\.com", line)
        if m:
            url = m.group(0)
            print("\n" + "=" * 64)
            print("DAN DONG SAU VAO D:\\ReupAI-Data\\config\\engine.env:")
            print(f"PROPAINTER_CUSTOM_URL={url}")
            print("=" * 64 + "\n")
    proc.wait()


if __name__ == "__main__":
    main()
