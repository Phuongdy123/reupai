import json
import math
import os
import re
import secrets
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import urllib.parse
import urllib.request
from contextlib import contextmanager
from pathlib import Path
from datetime import datetime
from typing import Any, Literal, Optional

from fastapi import FastAPI, Form, HTTPException, Query, Request
from fastapi.responses import (
    FileResponse,
    HTMLResponse,
    JSONResponse,
    RedirectResponse,
    Response,
)
from pydantic import BaseModel, Field
from runtime_paths import (
    get_channels_dir,
    get_config_dir,
    get_data_dir,
    get_downloads_dir,
    get_runtime_root,
)

_LOCAL_ENGINE_MODE = os.getenv("REUP_LOCAL_ENGINE", "").strip() == "1"


def _build_child_environment() -> dict[str, str]:
    """Load current local settings for every packaged worker process."""
    from dotenv import dotenv_values

    env = os.environ.copy()
    config_paths = [get_config_dir() / "engine.env"]
    local_app_data = env.get("LOCALAPPDATA", "").strip()
    if local_app_data:
        config_paths.append(Path(local_app_data) / "ReupAI" / "config" / "engine.env")

    for config_path in config_paths:
        if not config_path.is_file():
            continue
        env["REUP_ENGINE_CONFIG_PATH"] = str(config_path.resolve())
        for key, value in dotenv_values(config_path).items():
            if value is not None:
                env[key] = value
        if (env.get("GEMINI_API_KEY") or "").strip():
            break
    env["PYTHONIOENCODING"] = "utf-8"
    env["PYTHONUTF8"] = "1"
    return env


# =========================================================
# WINDOWS UTF-8
# =========================================================

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(
        encoding="utf-8",
        errors="replace",
    )

if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(
        encoding="utf-8",
        errors="replace",
    )


# =========================================================
# PATHS
# =========================================================

APP_DIR = Path(__file__).resolve().parent.parent
PROJECT_ROOT = APP_DIR.parent

if str(APP_DIR) not in sys.path:
    sys.path.insert(0, str(APP_DIR))

DOWNLOAD_ROOT = get_downloads_dir() / "demo"
PIPELINE_FILE = APP_DIR / "pipeline.py"

WEB_DIR = APP_DIR / "web"
TEMPLATE_DIR = WEB_DIR / "templates"
STATIC_DIR = WEB_DIR / "static"

DOWNLOAD_ROOT.mkdir(
    parents=True,
    exist_ok=True,
)


# =========================================================
# SERVICES
# =========================================================

from services.sources.bilibili import (
    fetch_latest_meta as bilibili_fetch_latest_meta,
    fetch_page_meta as bilibili_fetch_page_meta,
    BilibiliRateLimited,
)

from services.sources.douyin import (
    fetch_latest_meta as douyin_fetch_latest_meta,
    fetch_page_meta as douyin_fetch_page_meta,
    download_video as douyin_download_video,
    DouyinUnavailable,
)

from services.source_db import (
    get_connection,
    init_db,
    normalize_profile_key,
    save_video,
)

from services.library_db import (
    detect_series,
)

from services.job_db import (
    ActiveJobExists,
    complete_job,
    create_job,
    fail_job,
    file_stats,
    latest_completed_job,
    list_active_jobs,
    mark_job_started,
    recover_interrupted_jobs,
    register_video_file,
    update_job_progress,
    update_source_video_state,
)

if not _LOCAL_ENGINE_MODE:
    from services.auth_service import (
        authenticate_user,
        create_user,
        ensure_default_admin,
        get_user_by_id,
        get_user_by_email,
        get_user_by_username,
        issue_email_code,
        send_verification_email,
        verify_email_code,
    )

from services.download_config import (
    max_parallel_downloads,
    max_parallel_pipelines,
    ytdlp_performance_args,
)
from services.download_space import (
    DownloadStorageError,
    ensure_download_space,
    is_disk_full_error,
)
from services.engine_runtime import pipeline_command, python_module_command

init_db()
if not _LOCAL_ENGINE_MODE:
    ensure_default_admin()


# =========================================================
# APP
# =========================================================

def get_session_secret():
    env_secret = (
        os.getenv(
            "REUP_SESSION_SECRET",
            "",
        )
        .strip()
    )

    if env_secret:
        return env_secret

    secret_file = (
        get_data_dir()
        / ".session_secret"
    )

    secret_file.parent.mkdir(
        parents=True,
        exist_ok=True,
    )

    if secret_file.exists():

        value = (
            secret_file
            .read_text(
                encoding="utf-8",
            )
            .strip()
        )

        if value:
            return value

    value = secrets.token_urlsafe(
        48
    )

    secret_file.write_text(
        value,
        encoding="utf-8",
    )

    return value


SESSION_SECRET = (
    "" if _LOCAL_ENGINE_MODE else get_session_secret()
)

SESSION_HTTPS_ONLY = (
    os.getenv(
        "REUP_HTTPS_ONLY",
        "0",
    )
    .strip()
    .lower()
    in {
        "1",
        "true",
        "yes",
        "on",
    }
)


app = FastAPI(
    title="Reup AI Dashboard",
    version="0.13.3",
)


# =========================================================
# V13 LIBRARY ROUTER
# =========================================================

from services.library_api import (
    router as library_router,
)

app.include_router(
    library_router
)


PUBLIC_PATHS = {
    "/login",
    "/register",
    "/verify-email",
    "/verify-email/resend",
    "/favicon.ico",
}


@app.middleware(
    "http"
)
async def auth_guard(
    request: Request,
    call_next,
):

    path = (
        request.url.path
    )

    if (
        path in PUBLIC_PATHS
        or path.startswith("/static/")
    ):

        return await call_next(
            request
        )

    user_id = (
        request.session.get(
            "user_id"
        )
    )

    if not user_id:

        if path.startswith(
            "/api/"
        ):

            return JSONResponse(
                status_code=401,
                content={
                    "detail":
                        (
                            "Chưa đăng nhập "
                            "hoặc phiên đã hết hạn."
                        )
                },
            )

        return RedirectResponse(
            url="/login",
            status_code=303,
        )

    try:

        user = get_user_by_id(
            int(
                user_id
            )
        )

    except Exception:

        user = None

    if (
        not user
        or not bool(
            user.get(
                "enabled",
                0,
            )
        )
    ):

        request.session.clear()

        if path.startswith(
            "/api/"
        ):

            return JSONResponse(
                status_code=401,
                content={
                    "detail":
                        "Tài khoản không hợp lệ."
                },
            )

        return RedirectResponse(
            url="/login",
            status_code=303,
        )

    request.state.user = user

    return await call_next(
        request
    )


if not _LOCAL_ENGINE_MODE:
    from starlette.middleware.sessions import SessionMiddleware
    from fastapi.staticfiles import StaticFiles
    from fastapi.templating import Jinja2Templates

    # IMPORTANT:
    # SessionMiddleware is added AFTER auth_guard registration so it
    # wraps the auth middleware and request.session is available there.
    app.add_middleware(
        SessionMiddleware,
        secret_key=
            SESSION_SECRET,
        session_cookie=
            "reup_session",
        max_age=
            60 * 60 * 24 * 7,
        same_site=
            "lax",
        https_only=
            SESSION_HTTPS_ONLY,
    )

    templates = Jinja2Templates(
        directory=str(
            TEMPLATE_DIR
        )
    )

    app.mount(
        "/static",
        StaticFiles(
            directory=str(
                STATIC_DIR
            )
        ),
        name="static",
    )
else:
    templates = None


# =========================================================
# PROCESS STATE
# =========================================================

PROCESS_STATE = {}
PROCESS_LOCK = threading.Lock()
SOURCE_SYNC_LOCK = threading.Lock()
DOWNLOAD_VIDEO_LOCKS = {}
DOWNLOAD_VIDEO_LOCKS_LOCK = threading.Lock()
ACTIVE_DOWNLOADS = 0
ACTIVE_DOWNLOADS_LOCK = threading.Lock()
LIBRARY_SCAN_CACHE = {}
LIBRARY_SCAN_CACHE_LOCK = threading.Lock()
LIBRARY_SCAN_CACHE_TTL_SECONDS = 3
SOURCE_SYNC_CACHE_TTL_SECONDS = 60
SOURCE_SYNC_RATE_LIMIT_BASE_SECONDS = 30
SOURCE_SYNC_RATE_LIMIT_MAX_SECONDS = 300
DOWNLOAD_SLOTS = threading.BoundedSemaphore(
    max_parallel_downloads()
)
PIPELINE_SLOTS = threading.BoundedSemaphore(
    max_parallel_pipelines()
)


def active_download_count() -> int:
    with ACTIVE_DOWNLOADS_LOCK:
        return ACTIVE_DOWNLOADS


@contextmanager
def tracked_download():
    global ACTIVE_DOWNLOADS
    with ACTIVE_DOWNLOADS_LOCK:
        ACTIVE_DOWNLOADS += 1
    try:
        yield
    finally:
        with ACTIVE_DOWNLOADS_LOCK:
            ACTIVE_DOWNLOADS -= 1


@contextmanager
def download_video_lock(video_id: str):
    """Serialize duplicate requests for one source without blocking other downloads."""
    with DOWNLOAD_VIDEO_LOCKS_LOCK:
        lock, waiters = DOWNLOAD_VIDEO_LOCKS.get(video_id, (threading.Lock(), 0))
        DOWNLOAD_VIDEO_LOCKS[video_id] = (lock, waiters + 1)

    lock.acquire()
    try:
        yield
    finally:
        lock.release()
        with DOWNLOAD_VIDEO_LOCKS_LOCK:
            current = DOWNLOAD_VIDEO_LOCKS.get(video_id)
            if current and current[0] is lock:
                if current[1] <= 1:
                    DOWNLOAD_VIDEO_LOCKS.pop(video_id, None)
                else:
                    DOWNLOAD_VIDEO_LOCKS[video_id] = (lock, current[1] - 1)


# =========================================================
# REQUEST MODELS
# =========================================================

class SourceRequest(BaseModel):
    url: str
    limit: int = 10
    refresh: bool = False
    known_videos: list[dict[str, Any]] = []


class PageRequest(BaseModel):
    url: str
    page: int = 1
    page_size: int = 10
    refresh: bool = False


class SourceSearchRequest(BaseModel):
    url: str
    q: str = ""
    status: str = "all"
    sort: str = "new"
    series_key: str = ""
    page: int = 1
    page_size: int = 10
    known_videos: list[dict[str, Any]] = []


class DownloadRequest(BaseModel):
    url: str
    video_id: str


class ManualTranscriptLine(BaseModel):
    start: float = Field(ge=0)
    end: float = Field(gt=0)
    text: str = Field(min_length=1, max_length=2000)
    translated_text: Optional[str] = Field(default=None, min_length=1, max_length=2000)


class ProcessRequest(BaseModel):
    url: str
    video_id: str
    billing_token: Optional[str] = None
    channel: str = "default"
    mode: Literal[
        "subtitle",
        "voiceover",
    ] = "subtitle"
    preview_seconds: Optional[float] = None
    source_subtitle_mode: Literal["auto", "none"] = "auto"
    translation_model: Literal[
        "gemini-3.6-flash",
        "gemini-3.5-flash",
        "gemini-3.8-flash",
        "gemini-3.1-pro-preview",
        "gemini-3.1-flash-lite",
        "gemini-3.5-flash-lite",
        "groq:llama-3.3-70b-versatile",
        "groq:qwen/qwen3-32b",
    ] = "gemini-3.6-flash"
    translation_tone: Literal["faithful", "auto", "comedy", "drama", "xianxia", "review"] = "faithful"
    source_language: Literal[
        "auto", "zh", "en", "ja", "ko", "th", "id", "es", "pt", "fr", "de",
        "ru", "it", "hi", "ar", "tr", "ms", "vi",
    ] = "auto"
    target_language: Literal[
        "vi", "en", "zh", "ja", "ko", "th", "id", "ms", "fil", "hi", "km", "my", "lo",
        "fr", "es", "de", "pt", "ru", "it", "tr", "ar", "pl", "nl",
    ] = "vi"
    transcript_source: Literal["audio", "video_subtitles"] = "audio"
    # Optional Whisper/OCR transcript reviewed in the web editor. When present,
    # the pipeline uses it as the source SRT and skips a second recognition pass.
    manual_transcript: Optional[list[ManualTranscriptLine]] = Field(default=None, max_length=100000)
    output_format: Literal["video", "srt"] = "video"
    srt_language_mode: Literal["bilingual", "script", "bilingual_script", "vi", "source"] = "bilingual"
    ocr_region: Optional[dict[str, float]] = None
    ocr_language: Literal["auto", "zh", "en", "ja", "ko", "vi", "th"] = "auto"
    ocr_fps: float = Field(default=2.0, ge=0.5, le=10.0)
    ocr_min_confidence: float = Field(default=0.45, ge=0.05, le=0.99)
    ocr_parallelism: int = Field(default=2, ge=1, le=8)
    ocr_use_gpu: bool = False
    boost_gpu: bool = False
    gpu_boost_level: Optional[int] = Field(default=None, ge=0, le=100)
    ocr_merge_similar: bool = True
    ocr_similarity_threshold: float = Field(default=0.82, ge=0.5, le=0.99)
    subtitle_style: Literal["minimal", "bold", "cinema", "neon", "box"] = "minimal"
    subtitle_box_color: Optional[str] = None
    subtitle_y_pct: Optional[float] = Field(default=None, ge=5.0, le=95.0)
    subtitle_position: Optional[Literal["", "bottom", "top", "center"]] = None
    original_volume: float = Field(default=1.0, ge=0.0, le=2.0)
    voice_volume: float = 1.0
    voice: Optional[str] = None
    tts_speed: float = 1.00
    subtitle_font_size: Optional[int] = None
    blur_region: Optional[dict[str, float]] = None
    blur_preset: Optional[str] = None
    disable_main_blur: bool = False
    blur_intervals: list[dict[str, Any]] = []
    custom_blur_region: Optional[dict[str, float]] = None
    secondary_sub_region: Optional[dict[str, float]] = None
    secondary_sub_blur: bool = True
    secondary_sub_style: Literal["minimal", "bold", "cinema", "neon", "box"] = "box"
    secondary_sub_font_size: Optional[int] = None
    secondary_subtitles: Optional[list[ManualTranscriptLine]] = Field(default=None, max_length=100000)
    auto_brand_blur: bool = False
    blur_mode: Literal["blur", "delogo", "inpaint"] = "blur"
    glossary: Optional[Any] = None
    auto_glossary: bool = True
    vocal_separation: bool = False
    trim_silence: bool = False
    multi_voice: bool = False
    secondary_voice: Optional[str] = None
    outro_cta_enabled: bool = False
    outro_cta_text: Optional[str] = None
    floating_tag_enabled: bool = False
    floating_tag_text: Optional[str] = None
    clean_video_ai: bool = False
    clean_video_mode: Literal["inpaint", "delogo", "blur"] = "inpaint"
    clean_video_scope: Literal["all", "subtitles"] = "all"
    clean_video_model: Literal["lama", "auto", "migan", "cloud_propainter"] = "lama"
    bgm_mood: Optional[str] = None
    anti_reuse: bool = False
    anti_reuse_zoom: float = 1.04
    anti_reuse_speed: float = 1.03
    anti_reuse_mirror: bool = False
    anti_reuse_color: bool = False
    logo_mode: str = "none"
    logo_shape: Literal["rect", "circle"] = "rect"
    logo_text: Optional[str] = None
    logo_data: Optional[str] = None
    logo_filename: Optional[str] = None
    shorts_theme: Optional[dict[str, Any]] = None
    thumbnail_template: Optional[dict[str, Any]] = None
    music_url: Optional[str] = None
    music_data: Optional[str] = None
    music_filename: Optional[str] = None
    music_volume: float = 0.25
    audio_ducking: bool = True
    ducking_level: float = Field(default=0.65, ge=0.15, le=0.95)
    voice_enhance: Literal["none", "studio", "warm", "crisp"] = "none"
    voice_loudnorm: bool = False
    dubbing_length_sync: bool = True
    voice_pitch: float = Field(default=0.0, ge=-6.0, le=6.0)
    tts_pronunciation_dict: Optional[str] = None
    auto_character_vision: bool = False
    character_voice_map: Optional[dict[str, Any]] = None
    subtitle_animation: Literal["none", "karaoke", "pop", "fade"] = "none"
    subtitle_highlight_color: Optional[str] = "#facc15"
    subtitle_keyword_highlight: bool = False
    bilingual_burn_in: bool = False
    logo_path: Optional[str] = None
    aspect_ratio: Optional[str] = None
    logo_size: Optional[float] = None
    logo_width: Optional[float] = None
    logo_height: Optional[float] = None
    logo_x: Optional[float] = None
    logo_y: Optional[float] = None
    # A render revision reuses the already downloaded source, translated SRT
    # and generated voice. It is only produced by the authenticated editor.
    render_only: bool = False
    regenerate_voice: bool = False
    revised_subtitles: Optional[list[ManualTranscriptLine]] = Field(default=None, max_length=100000)
    rerender_music_path: Optional[str] = None
    stability_mode: bool = True
    offline_mode: bool = False


class RenderEditRequest(BaseModel):
    channel: str = "default"
    mode: Literal["subtitle", "voiceover"] = "subtitle"
    blur_region: Optional[dict[str, float]] = None
    # `kind` is UI metadata (logo versus a timed detail) retained with the
    # local job config.  The renderer only reads numeric geometry/timing keys.
    blur_intervals: list[dict[str, Any]] = []
    # Voice changes are available only for an existing voiceover.  The worker
    # regenerates local TTS clips, then renders from the saved source/SRT.
    voice: Optional[str] = None
    tts_speed: Optional[float] = None
    subtitles: Optional[list[ManualTranscriptLine]] = Field(default=None, max_length=10000)


# =========================================================
# BASIC HELPERS
# =========================================================

def detect_platform(
    url: str,
) -> str:
    from services.video_urls import detected_platform
    return detected_platform(url)


def validate_video_id(
    video_id: str,
) -> str:

    value = (
        video_id.strip()
    )

    if re.fullmatch(
        r"[A-Za-z0-9_-]{4,80}",
        value,
    ):
        return value

    raise HTTPException(
        status_code=400,
        detail=(
            "Video ID không hợp lệ."
        ),
    )


def validate_channel(
    channel: str,
) -> str:

    value = channel.strip()

    if not re.fullmatch(
        r"[A-Za-z0-9_-]+",
        value,
    ):
        raise HTTPException(
            status_code=400,
            detail=(
                "Channel key "
                "không hợp lệ."
            ),
        )

    return value


def normalize_profile_url(
    url: str,
) -> str:
    return normalize_profile_key(url)


def local_source_for_process(
    channel: str,
    video_id: str,
) -> Path | None:
    candidates = [
        DOWNLOAD_ROOT / video_id,
        job_dir_for(channel, video_id),
    ]

    for folder in candidates:
        source = find_valid_downloaded_video(folder)

        if source:
            return source

    return None


def job_dir_for(
    channel: str,
    video_id: str,
) -> Path:

    return (
        get_channels_dir()
        / channel
        / "jobs"
        / video_id
    )


def process_key(
    channel: str,
    video_id: str,
    mode: str,
) -> str:

    return (
        f"{channel}:"
        f"{video_id}:"
        f"{mode}"
    )


def file_ok(
    path: Path,
) -> bool:

    return (
        path.exists()
        and path.is_file()
        and path.stat().st_size > 0
    )


def read_json_file(
    path: Path,
):

    try:

        if not file_ok(
            path
        ):
            return None

        with open(
            path,
            "r",
            encoding="utf-8",
        ) as file:

            return json.load(
                file
            )

    except Exception:
        return None


def read_log_tail(
    path: Path,
    line_count: int = 12,
) -> list[str]:

    try:

        if not file_ok(
            path
        ):
            return []

        with open(
            path,
            "r",
            encoding="utf-8",
            errors="replace",
        ) as file:

            lines = (
                file.readlines()
            )

        return [
            line.rstrip()
            for line
            in lines[
                -line_count:
            ]
            if line.strip()
        ]

    except Exception:
        return []


def find_downloaded_video(
    folder: Path,
) -> Path | None:

    preferred = (
        folder
        / "source.mp4"
    )

    if file_ok(preferred):
        return preferred

    for ext in (
        "mp4",
        "mkv",
        "webm",
        "mov",
    ):

        path = (
            folder
            / f"source.{ext}"
        )

        if file_ok(path):
            return path

    return None


def find_valid_downloaded_video(folder: Path) -> Path | None:
    candidate = find_downloaded_video(folder)
    return candidate if candidate and media_file_ok(candidate) else None


def media_file_ok(path: Path) -> bool:
    """Validate a downloaded source once and cache the ffprobe result."""
    if not file_ok(path):
        return False
    try:
        stat = path.stat()
        marker = path.with_name(f".{path.name}.probe.json")
        cached = read_json_file(marker)
        if (
            isinstance(cached, dict)
            and cached.get("size") == stat.st_size
            and cached.get("mtime_ns") == stat.st_mtime_ns
        ):
            return bool(cached.get("valid"))

        result = subprocess.run(
            [
                "ffprobe",
                "-v", "error",
                "-select_streams", "v:0",
                "-show_entries", "stream=codec_type:format=duration",
                "-of", "json",
                str(path),
            ],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            errors="replace",
            check=False,
            timeout=30,
        )
        payload = json.loads(result.stdout or "{}") if result.returncode == 0 else {}
        streams = payload.get("streams") or []
        duration = float((payload.get("format") or {}).get("duration") or 0)
        valid = duration > 0 and any(item.get("codec_type") == "video" for item in streams)
        temporary = marker.with_suffix(marker.suffix + ".tmp")
        temporary.write_text(
            json.dumps(
                {
                    "size": stat.st_size,
                    "mtime_ns": stat.st_mtime_ns,
                    "duration": duration,
                    "valid": valid,
                },
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )
        temporary.replace(marker)
        return valid
    except (OSError, ValueError, TypeError, subprocess.SubprocessError, json.JSONDecodeError):
        return False


def finalize_staged_download(folder: Path) -> Path:
    candidates = [
        folder / f"source.pending.{extension}"
        for extension in ("mp4", "mkv", "webm", "mov")
        if (folder / f"source.pending.{extension}").is_file()
    ]
    for candidate in candidates:
        if not media_file_ok(candidate):
            continue
        destination = folder / f"source{candidate.suffix.lower()}"
        candidate.replace(destination)
        probe_marker = candidate.with_name(f".{candidate.name}.probe.json")
        probe_marker.unlink(missing_ok=True)
        if not media_file_ok(destination):
            destination.unlink(missing_ok=True)
            break
        return destination
    raise RuntimeError("File tải về không có video stream hợp lệ hoặc bị hỏng.")


def find_result_file(
    channel: str,
    video_id: str,
    mode: str,
) -> Path | None:

    job_dir = job_dir_for(
        channel,
        video_id,
    )

    filename = (
        "final_sub.mp4"
        if mode == "subtitle"
        else "final_voice.mp4"
    )

    path = (
        job_dir
        / filename
    )

    if file_ok(
        path
    ):
        return path

    job_info = read_json_file(
        job_dir
        / "job.json"
    )

    if not job_info:
        return None

    final_video = (
        job_info.get(
            "final_video"
        )
    )

    if not final_video:
        return None

    candidate = Path(
        final_video
    )

    if not candidate.is_absolute():
        candidate = (
            PROJECT_ROOT
            / candidate
        )

    candidate = (
        candidate.resolve()
    )

    try:

        candidate.relative_to(
            PROJECT_ROOT.resolve()
        )

    except ValueError:
        return None

    if file_ok(
        candidate
    ):
        return candidate

    return None


# =========================================================
# SQLITE CACHE
# =========================================================

def find_source_by_profile(
    profile_url: str,
):

    target = normalize_profile_url(
        profile_url
    )

    conn = get_connection()

    try:

        rows = conn.execute(
            """
            SELECT *
            FROM sources
            WHERE enabled = 1
            ORDER BY id DESC
            """
        ).fetchall()

        for row in rows:

            current = (
                normalize_profile_url(
                    row["profile_url"]
                )
            )

            if current == target:
                return dict(row)

    finally:
        conn.close()

    return None


def load_cached_videos(
    source_id: int,
    *,
    limit: int = 250,
    offset: int = 0,
):

    conn = get_connection()

    try:

        source_row = conn.execute(
            """
            SELECT platform
            FROM sources
            WHERE id = ?
            LIMIT 1
            """,
            (
                source_id,
            ),
        ).fetchone()

        platform = (
            source_row["platform"]
            if source_row
            else "unknown"
        )

        rows = conn.execute(
            """
            SELECT *
            FROM source_videos
            WHERE source_id = ?
            ORDER BY
                published_at DESC,
                id DESC
            LIMIT ?
            OFFSET ?
            """,
            (
                source_id,
                max(1, int(limit)),
                max(0, int(offset)),
            ),
        ).fetchall()

    finally:
        conn.close()

    return [
        {
            "platform":
                platform,

            "video_id":
                row["platform_video_id"],

            "url":
                row["url"],

            "title":
                row["title"]
                or "",

            "cover_url":
                row["cover_url"]
                or "",

            "published_at":
                row["published_at"],

            "play_count":
                row["play_count"]
                or 0,

            "like_count":
                row["like_count"]
                or 0,

            "comment_count":
                row["comment_count"]
                or 0,

            "share_count":
                row["share_count"]
                or 0,

            "duration_seconds": row["duration_seconds"],

            "video_width": row["video_width"],

            "video_height": row["video_height"],

            "db_status":
                row["status"]
                or "new",

            "db_job_id":
                row["job_id"],
        }
        for row in rows
    ]


def count_cached_videos(source_id: int) -> int:

    conn = get_connection()

    try:
        row = conn.execute(
            """
            SELECT COUNT(*) AS total
            FROM source_videos
            WHERE source_id = ?
            """,
            (source_id,),
        ).fetchone()
    finally:
        conn.close()

    return int(row["total"] if row else 0)


def cache_live_videos(
    source_id: int,
    videos,
):

    for video in videos:

        try:

            save_video(
                source_id=
                    source_id,

                platform_video_id=
                    video["video_id"],

                url=
                    video["url"],

                title=
                    video.get(
                        "title",
                        "",
                    ),

                cover_url=
                    video.get(
                        "cover_url",
                        "",
                    ),

                published_at=
                    video.get(
                        "published_at"
                    ),

                play_count=
                    int(
                        video.get(
                            "play_count",
                            0,
                        )
                        or 0
                    ),

                like_count=
                    int(
                        video.get(
                            "like_count",
                            0,
                        )
                        or 0
                    ),

                comment_count=
                    int(
                        video.get(
                            "comment_count",
                            0,
                        )
                        or 0
                    ),

                share_count=
                    int(
                        video.get(
                            "share_count",
                            0,
                        )
                        or 0
                    ),

                duration_seconds=
                    video.get(
                        "duration_seconds"
                    ),

                video_width=
                    video.get(
                        "video_width"
                    ),

                video_height=
                    video.get(
                        "video_height"
                    ),
            )

        except Exception as error:

            print(
                "[CACHE WARN]",
                video.get(
                    "video_id"
                ),
                error,
            )


def merge_videos(
    live_videos,
    cached_videos,
):

    merged = {}
    order = []

    for video in (
        list(live_videos)
        + list(cached_videos)
    ):

        video_id = (
            video.get(
                "video_id"
            )
        )

        if not video_id:
            continue

        if video_id not in merged:

            merged[
                video_id
            ] = dict(
                video
            )

            order.append(
                video_id
            )

        else:

            old = merged[
                video_id
            ]

            new = dict(
                old
            )

            for key, value in (
                video.items()
            ):

                if (
                    value is not None
                    and value != ""
                ):
                    new[key] = value

            merged[
                video_id
            ] = new

    return [
        merged[
            video_id
        ]
        for video_id in order
    ]


def get_processing_state(
    video_id: str,
):

    with PROCESS_LOCK:

        for state in (
            PROCESS_STATE.values()
        ):

            if (
                state.get(
                    "video_id"
                )
                == video_id
                and state.get(
                    "status"
                )
                in {
                    "queued",
                    "processing",
                    "stopping",
                }
            ):
                return dict(
                    state
                )

    return None


def enrich_video(
    video: dict,
    *,
    default_channel: str,
):

    result = dict(
        video
    )

    # Expose series metadata for fresh and cached source results alike.
    result.update(
        detect_series(
            result.get(
                "title"
            )
        )
    )

    video_id = (
        result[
            "video_id"
        ]
    )

    channel = (
        result.get(
            "channel_key"
        )
        or default_channel
        or "default"
    )

    download_file = (
        find_downloaded_video(
            DOWNLOAD_ROOT
            / video_id
        )
    )

    subtitle_file = (
        find_result_file(
            channel,
            video_id,
            "subtitle",
        )
    )

    voice_file = (
        find_result_file(
            channel,
            video_id,
            "voiceover",
        )
    )

    processing = (
        get_processing_state(
            video_id
        )
    )

    result[
        "channel_key"
    ] = channel

    result[
        "downloaded"
    ] = (
        download_file
        is not None
    )

    jdir_status = job_dir_for(channel, video_id)
    srt_result_exists = any(file_ok(jdir_status / name) for name in ("final_sub.srt", "final_sub.txt", "vietnamese.srt"))

    result[
        "has_subtitle_result"
    ] = (
        subtitle_file
        is not None
    )

    result[
        "has_srt_result"
    ] = srt_result_exists

    result[
        "has_voice_result"
    ] = (
        voice_file
        is not None
    )

    result[
        "processing"
    ] = (
        processing
        is not None
    )

    if processing:

        result[
            "processing_mode"
        ] = processing.get(
            "mode"
        )

    else:

        result[
            "processing_mode"
        ] = None

    return result


# =========================================================
# V12.2 DB FILE SYNC
# =========================================================

def register_downloaded_source(
    video_id: str,
    path,
):
    try:
        register_video_file(
            platform_video_id=
                video_id,
            file_type=
                "source",
            path=
                path,
            job_id=
                None,
        )
    except Exception as error:
        print(
            "[DB WARN] source file:",
            error,
        )


def sync_job_files(
    *,
    video_id: str,
    channel: str,
    job_id=None,
):
    job_dir = job_dir_for(
        channel,
        video_id,
    )

    source_path = (
        find_downloaded_video(
            DOWNLOAD_ROOT
            / video_id
        )
    )

    files = []

    if source_path:
        files.append(
            (
                "source",
                source_path,
            )
        )

    candidates = [
        (
            "source_audio",
            job_dir
            / "source_16k.wav",
        ),
        (
            "chinese_srt",
            job_dir
            / "chinese.srt",
        ),
        (
            "vietnamese_srt",
            job_dir
            / "vietnamese.srt",
        ),
        (
            "voice",
            (job_dir / "voice.flac") if (job_dir / "voice.flac").is_file() else (job_dir / "voice.wav"),
        ),
        (
            "subtitle_region",
            job_dir
            / "subtitle_region.json",
        ),
        (
            "final_ass",
            job_dir
            / "final.ass",
        ),
        (
            "final_sub",
            job_dir
            / "final_sub.mp4",
        ),
        (
            "final_voice",
            job_dir
            / "final_voice.mp4",
        ),
    ]

    files.extend(
        candidates
    )

    for (
        file_type,
        path,
    ) in files:

        try:
            register_video_file(
                platform_video_id=
                    video_id,
                file_type=
                    file_type,
                path=
                    path,
                job_id=
                    job_id,
            )

        except Exception as error:
            print(
                "[DB WARN] register file",
                file_type,
                error,
            )


def sync_existing_files_to_db():
    if DOWNLOAD_ROOT.exists():

        for folder in (
            DOWNLOAD_ROOT
            .iterdir()
        ):

            if not folder.is_dir():
                continue

            source = (
                find_downloaded_video(
                    folder
                )
            )

            if source:

                register_downloaded_source(
                    folder.name,
                    source,
                )

    channels_dir = (
        get_channels_dir()
    )

    if not channels_dir.exists():
        return

    for channel_dir in (
        channels_dir
        .iterdir()
    ):

        jobs_dir = (
            channel_dir
            / "jobs"
        )

        if not jobs_dir.exists():
            continue

        for job_dir in (
            jobs_dir
            .iterdir()
        ):

            if not job_dir.is_dir():
                continue

            sync_job_files(
                video_id=
                    job_dir.name,
                channel=
                    channel_dir.name,
                job_id=
                    None,
            )


# =========================================================
# PROCESS CONTROL
# =========================================================

def terminate_process_tree(
    process=None,
    pid=None,
):
    target_pid = pid
    if process is not None:
        try:
            if process.poll() is not None:
                return
        except Exception:
            pass
        if target_pid is None:
            target_pid = getattr(process, "pid", None)

    if target_pid is None:
        return

    try:
        if os.name == "nt":
            creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
            subprocess.run(
                [
                    "taskkill",
                    "/PID",
                    str(int(target_pid)),
                    "/T",
                    "/F",
                ],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                creationflags=creationflags,
                check=False,
                timeout=10,
            )
            if process is not None:
                try:
                    if process.poll() is None:
                        process.kill()
                except Exception:
                    pass
        else:
            try:
                import signal

                os.killpg(
                    os.getpgid(int(target_pid)),
                    signal.SIGTERM,
                )
            except Exception:
                if process is not None:
                    process.terminate()
    except Exception:
        if process is not None:
            try:
                process.kill()
            except Exception:
                pass


def _write_cancelled_job_files(
    channel: str,
    video_id: str,
    mode: str,
    percent: int | float = 0,
    message: str = "Đã dừng xử lý theo yêu cầu.",
) -> None:
    """Persist cancelled state into progress.json & job.json so restarts/polls never see stale running status."""
    try:
        jdir = job_dir_for(channel, video_id)
        if not jdir.exists():
            return
        now_iso = datetime.now().isoformat(timespec="seconds")
        progress_path = jdir / "progress.json"
        payload = {
            "stage": "cancelled",
            "percent": int(float(percent or 0)),
            "status": "cancelled",
            "message": message,
            "mode": mode,
            "updated_at": now_iso,
        }
        tmp_p = progress_path.with_suffix(".json.tmp")
        tmp_p.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(tmp_p, progress_path)

        job_json_path = jdir / "job.json"
        if job_json_path.is_file():
            existing = read_json_file(job_json_path) or {}
            if isinstance(existing, dict):
                existing["status"] = "cancelled"
                existing["updated_at"] = now_iso
                tmp_j = job_json_path.with_suffix(".json.tmp")
                tmp_j.write_text(json.dumps(existing, ensure_ascii=False, indent=2), encoding="utf-8")
                os.replace(tmp_j, job_json_path)
    except Exception:
        pass


def process_cancel_requested(
    key,
):
    with PROCESS_LOCK:

        state = (
            PROCESS_STATE.get(
                key,
                {}
            )
        )

        return bool(
            state.get(
                "cancel_requested",
                False,
            )
        )


def mark_process_cancelled(
    *,
    key,
    video_id,
    channel,
    mode,
    db_job_id,
    log_path,
    percent=0,
):

    message = (
        "Đã dừng xử lý theo yêu cầu."
    )

    try:
        update_job_progress(
            db_job_id,
            status=
                "cancelled",
            stage=
                "cancelled",
            progress=
                percent,
        )
    except Exception:
        try:
            fail_job(
                db_job_id,
                message=
                    message,
                stage=
                    "cancelled",
            )
        except Exception:
            pass

    try:
        update_source_video_state(
            platform_video_id=
                video_id,
            status=
                "cancelled",
            job_id=
                db_job_id,
        )
    except Exception:
        pass

    _write_cancelled_job_files(
        channel=channel,
        video_id=video_id,
        mode=mode,
        percent=percent,
        message=message,
    )

    with PROCESS_LOCK:

        PROCESS_STATE[
            key
        ] = {
            "status":
                "cancelled",

            "stage":
                "cancelled",

            "percent":
                percent,

            "message":
                message,

            "mode":
                mode,

            "channel":
                channel,

            "video_id":
                video_id,

            "db_job_id":
                db_job_id,

            "log_path":
                str(
                    log_path
                ),

            "cancel_requested":
                True,
        }


# =========================================================
# BACKGROUND PIPELINE
# =========================================================

def _pipeline_failure_message(return_code: int | None, log_path: Path) -> str:
    """Turn common child-process failures into an action a customer can take.

    The complete child log stays on the local machine.  The job card only gets
    a short explanation so a failed render does not look like a generic exit
    code or a Python traceback.
    """
    try:
        tail = log_path.read_text(encoding="utf-8", errors="replace")[-16000:]
    except OSError:
        tail = ""
    normalized = tail.lower()

    if "gemini_api_key" in normalized:
        return "Chưa cấu hình Gemini API key. Mở Cài đặt Local Engine và thêm key vào engine.env rồi chạy lại job."
    if "no space left" in normalized or "not enough space" in normalized or "disk full" in normalized:
        return "Ổ đĩa không còn đủ chỗ trống để xử lý video. Hãy giải phóng dung lượng rồi chạy lại job."
    if "0x800700e8" in normalized or "2147942632" in normalized or "not enough memory" in normalized:
        return "Windows đang thiếu tài nguyên để chạy FFmpeg. Hãy đóng bớt ứng dụng nặng, chờ job khác hoàn tất rồi chạy lại."
    if "0xc000013a" in normalized or "3221225786" in normalized:
        return "Job đã bị dừng giữa chừng. Hãy kiểm tra nút Dừng, phần mềm bảo mật hoặc khởi động lại Local Engine rồi chạy lại."
    if "ffmpeg" in normalized and ("not found" in normalized or "cannot find" in normalized or "winerror 2" in normalized):
        return "Không tìm thấy FFmpeg trong Local Engine. Mở Cài đặt để kiểm tra môi trường, rồi cài lại bản Local Engine mới nhất."
    if "sea_g2p" in normalized or "vieneu" in normalized:
        return "Thiếu thành phần giọng đọc tiếng Việt của Local Engine. Hãy cài lại bản Local Engine mới nhất rồi chạy lại Voice."
    if "paddle" in normalized or "paddlex" in normalized or "paddleocr" in normalized:
        return "Thiếu hoặc hỏng thành phần nhận diện phụ đề. Hãy cài lại bản Local Engine mới nhất rồi thử lại."
    if "access is denied" in normalized or "permission denied" in normalized:
        return "Local Engine không có quyền đọc hoặc ghi một tệp cần thiết. Hãy đóng ứng dụng đang giữ tệp rồi chạy lại job."
    if return_code is not None:
        return f"Pipeline dừng với mã {return_code}. Mở Chi tiết của job để xem nhật ký xử lý trên máy này."
    return "Pipeline dừng trước khi hoàn tất. Mở Chi tiết của job để xem nhật ký xử lý trên máy này."

def _pipeline_worker_once(
    *,
    video_url: str,
    video_id: str,
    channel: str,
    mode: str,
    db_job_id: int,
    settings: Optional[dict[str, Any]] = None,
):

    key = process_key(
        channel,
        video_id,
        mode,
    )

    job_dir = job_dir_for(
        channel,
        video_id,
    )

    job_dir.mkdir(
        parents=True,
        exist_ok=True,
    )

    progress_path = (
        job_dir
        / "progress.json"
    )

    log_path = (
        job_dir
        / f"web_{mode}.log"
    )

    # A retried job reuses its directory.  It must never read a completed or
    # failed progress file from the earlier attempt and report the wrong state.
    try:
        progress_path.unlink()
    except FileNotFoundError:
        pass
    except OSError:
        # The new child still writes fresh progress.  Do not block a job only
        # because antivirus briefly has the old status file open.
        pass

    command = pipeline_command(
        video_url,
        "--channel",
        channel,
        "--mode",
        mode,
    )

    # A job must always render from the exact settings submitted for that job.
    # A per-job file prevents a later click/preset from replacing the config
    # while the current worker is queued or already running.
    config_path = job_dir / f"process_config.{db_job_id}.json"
    if settings:
        temporary_config = config_path.with_suffix(config_path.suffix + ".tmp")
        temporary_config.write_text(
            json.dumps(settings, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
        temporary_config.replace(config_path)
        command.extend(["--config", str(config_path)])

    source_path = (
        local_source_for_process(
            channel,
            video_id,
        )
    )

    if (
        source_path
        and file_ok(
            source_path
        )
    ):

        command.extend([
            "--source-file",
            str(
                source_path
            ),
        ])

    mark_job_started(
        db_job_id
    )

    update_source_video_state(
        platform_video_id=
            video_id,
        status=
            "processing",
        job_id=
            db_job_id,
    )

    with PROCESS_LOCK:
        prev_state = PROCESS_STATE.get(key) or {}
        if prev_state.get("cancel_requested", False):
            already_cancelled = True
        else:
            already_cancelled = False
            PROCESS_STATE[
                key
            ] = {
                "status":
                    "processing",

                "stage":
                    "starting",

                "percent":
                    1,

                "message":
                    (
                        "Pipeline "
                        "đang khởi động..."
                    ),

                "mode":
                    mode,

                "channel":
                    channel,

                "video_id":
                    video_id,

                "db_job_id":
                    db_job_id,

                "log_path":
                    str(
                        log_path
                    ),
            }

    if already_cancelled:
        mark_process_cancelled(
            key=key,
            video_id=video_id,
            channel=channel,
            mode=mode,
            db_job_id=db_job_id,
            log_path=log_path,
            percent=0,
        )
        return

    try:

        with open(
            log_path,
            "w",
            encoding="utf-8",
            errors="replace",
        ) as log_file:

            log_file.write(
                "COMMAND:\n"
                + " ".join(
                    command
                )
                + "\n\n"
            )

            log_file.flush()

            env = _build_child_environment()

            popen_extra = {}

            if os.name == "nt":
                popen_extra[
                    "creationflags"
                ] = (
                    subprocess
                    .CREATE_NEW_PROCESS_GROUP
                )
            else:
                popen_extra[
                    "start_new_session"
                ] = True

            process = subprocess.Popen(
                command,
                cwd=str(
                    PROJECT_ROOT
                ),
                stdin=subprocess.DEVNULL,
                stdout=log_file,
                stderr=
                    subprocess.STDOUT,
                text=True,
                encoding="utf-8",
                errors="replace",
                env=env,
                **popen_extra,
            )

            with PROCESS_LOCK:

                state = (
                    PROCESS_STATE
                    .setdefault(
                        key,
                        {},
                    )
                )

                state[
                    "process"
                ] = process

                state[
                    "pid"
                ] = process.pid

                cancel_now = bool(
                    state.get(
                        "cancel_requested",
                        False,
                    )
                )

            if cancel_now:
                terminate_process_tree(
                    process
                )

            last_signature = None

            while True:

                if (
                    process_cancel_requested(
                        key
                    )
                    and process.poll()
                    is None
                ):
                    terminate_process_tree(
                        process
                    )

                return_code = (
                    process.poll()
                )

                progress = (
                    read_json_file(
                        progress_path
                    )
                )

                if progress:

                    status = (
                        progress.get(
                            "status"
                        )
                        or "processing"
                    )

                    stage = (
                        progress.get(
                            "stage"
                        )
                        or "processing"
                    )

                    percent = (
                        progress.get(
                            "percent",
                            0,
                        )
                    )

                    message = (
                        progress.get(
                            "message"
                        )
                        or stage
                    )

                    signature = (
                        str(
                            status
                        ),
                        str(
                            stage
                        ),
                        int(
                            float(
                                percent
                                or 0
                            )
                        ),
                        str(
                            message
                        ),
                    )

                    if (
                        signature
                        != last_signature
                    ):

                        db_status = (
                            "processing"
                            if status not in {
                                "completed",
                                "failed",
                            }
                            else status
                        )

                        update_job_progress(
                            db_job_id,
                            status=
                                db_status,
                            stage=
                                stage,
                            progress=
                                percent,
                        )

                        with PROCESS_LOCK:

                            state = (
                                PROCESS_STATE
                                .setdefault(
                                    key,
                                    {},
                                )
                            )

                            if not state.get(
                                "cancel_requested",
                                False,
                            ):

                                state.update({
                                    "status":
                                        db_status,

                                    "stage":
                                        stage,

                                    "percent":
                                        percent,

                                    "message":
                                        message,

                                    "mode":
                                        mode,

                                    "channel":
                                        channel,

                                    "video_id":
                                        video_id,

                                    "db_job_id":
                                        db_job_id,

                                    "log_path":
                                        str(
                                            log_path
                                        ),
                                })

                        sync_job_files(
                            video_id=
                                video_id,
                            channel=
                                channel,
                            job_id=
                                db_job_id,
                        )

                        last_signature = (
                            signature
                        )

                if (
                    return_code
                    is not None
                ):
                    break

                time.sleep(
                    0.35
                )

        progress = (
            read_json_file(
                progress_path
            )
        )

        if process_cancel_requested(
            key
        ):

            cancel_percent = (
                progress.get(
                    "percent",
                    0,
                )
                if progress
                else 0
            )

            mark_process_cancelled(
                key=
                    key,
                video_id=
                    video_id,
                channel=
                    channel,
                mode=
                    mode,
                db_job_id=
                    db_job_id,
                log_path=
                    log_path,
                percent=
                    cancel_percent,
            )

            return

        if (
            return_code
            == 0
        ):

            result_file = (
                find_result_file(
                    channel,
                    video_id,
                    mode,
                )
            )
            if (settings or {}).get("output_format") == "srt":
                result_file = job_dir_for(channel, video_id) / "final_sub.srt"
            if result_file is None or not file_ok(result_file):
                raise RuntimeError("Pipeline kết thúc nhưng chưa tạo được thành phẩm.")

            sync_job_files(
                video_id=
                    video_id,
                channel=
                    channel,
                job_id=
                    db_job_id,
            )

            complete_job(
                db_job_id,
                output_path=
                    result_file,
            )

            update_source_video_state(
                platform_video_id=
                    video_id,
                status=
                    "processed",
                job_id=
                    db_job_id,
            )

            with PROCESS_LOCK:

                PROCESS_STATE[
                    key
                ] = {
                    "status":
                        "completed",

                    "stage":
                        "completed",

                    "percent":
                        100,

                    "message":
                        (
                            progress.get("message")
                            or "Xử lý AI hoàn tất."
                        ),

                    "mode":
                        mode,

                    "channel":
                        channel,

                    "video_id":
                        video_id,

                    "db_job_id":
                        db_job_id,

                    "result_ready":
                        (
                            result_file
                            is not None
                        ),

                    "log_path":
                        str(
                            log_path
                        ),
                }

        else:

            message = (
                progress.get("message")
                if progress and str(progress.get("status", "")).lower() == "failed"
                else _pipeline_failure_message(return_code, log_path)
            )

            fail_job(
                db_job_id,
                message=
                    message,
                stage=
                    (
                        progress.get(
                            "stage",
                            "failed",
                        )
                        if progress
                        else "failed"
                    ),
            )

            update_source_video_state(
                platform_video_id=
                    video_id,
                status=
                    "failed",
                job_id=
                    db_job_id,
            )

            with PROCESS_LOCK:

                PROCESS_STATE[
                    key
                ] = {
                    "status":
                        "failed",

                    "stage":
                        "failed",

                    "percent":
                        (
                            progress.get(
                                "percent",
                                0,
                            )
                            if progress
                            else 0
                        ),

                    "message":
                        message,

                    "mode":
                        mode,

                    "channel":
                        channel,

                    "video_id":
                        video_id,

                    "db_job_id":
                        db_job_id,

                    "log_path":
                        str(
                            log_path
                        ),
                }

    except Exception as error:

        if process_cancel_requested(
            key
        ):

            mark_process_cancelled(
                key=
                    key,
                video_id=
                    video_id,
                channel=
                    channel,
                mode=
                    mode,
                db_job_id=
                    db_job_id,
                log_path=
                    log_path,
                percent=
                    0,
            )

            return

        message = (
            type(error).__name__
            + ": "
            + str(error)
        )

        try:
            fail_job(
                db_job_id,
                message=
                    message,
                stage=
                    "exception",
            )

            update_source_video_state(
                platform_video_id=
                    video_id,
                status=
                    "failed",
                job_id=
                    db_job_id,
            )

        except Exception as db_error:

            print(
                "[DB ERROR]",
                db_error,
            )

        with PROCESS_LOCK:

            PROCESS_STATE[
                key
            ] = {
                "status":
                    "failed",

                "stage":
                    "exception",

                "percent":
                    0,

                "message":
                    message,

                "mode":
                    mode,

                "channel":
                    channel,

                "video_id":
                    video_id,

                "db_job_id":
                    db_job_id,

                "log_path":
                    str(
                        log_path
                    ),
            }


# =========================================================
# COVER PROXY
# =========================================================

def pipeline_worker(
    *,
    video_url: str,
    video_id: str,
    channel: str,
    mode: str,
    db_job_id: int,
    settings: Optional[dict[str, Any]] = None,
    billing_token: Optional[str] = None,
):
    key = process_key(channel, video_id, mode)
    log_path = job_dir_for(channel, video_id) / f"web_{mode}.log"

    # Keep the expensive model/FFmpeg subprocess count bounded. Requests stay
    # queued in the existing UI state and can still be cancelled while waiting.
    while True:
        if process_cancel_requested(key):
            mark_process_cancelled(
                key=key,
                video_id=video_id,
                channel=channel,
                mode=mode,
                db_job_id=db_job_id,
                log_path=log_path,
            )
            if billing_token:
                from services.billing import finish
                finish(billing_token, "cancelled")
            return

        if PIPELINE_SLOTS.acquire(timeout=0.5):
            break

    try:
        if process_cancel_requested(key):
            mark_process_cancelled(
                key=key,
                video_id=video_id,
                channel=channel,
                mode=mode,
                db_job_id=db_job_id,
                log_path=log_path,
            )
            return

        _pipeline_worker_once(
            video_url=video_url,
            video_id=video_id,
            channel=channel,
            mode=mode,
            db_job_id=db_job_id,
            settings=settings,
        )
    finally:
        PIPELINE_SLOTS.release()
        if billing_token:
            from services.billing import finish
            with PROCESS_LOCK:
                final_status = PROCESS_STATE.get(key, {}).get("status", "failed")
            if not finish(billing_token, final_status if final_status in {"completed", "cancelled"} else "failed"):
                print("[BILLING] Could not report final job status; server reservation will expire.")


def cover_host_allowed(
    hostname: str,
) -> bool:

    hostname = (
        hostname.lower()
        .strip(".")
    )

    allowed_suffixes = (
        # Bilibili
        "hdslb.com",
        "biliimg.com",

        # Douyin / ByteDance
        "douyinpic.com",
        "douyincdn.com",
        "byteimg.com",
        "byteimg.cn",
        "ibytedtos.com",
        "pstatp.com",
    )

    return any(
        hostname == suffix
        or hostname.endswith(
            "." + suffix
        )
        for suffix
        in allowed_suffixes
    )



# =========================================================
# V12.1 WEB HELPERS
# =========================================================

def current_user(
    request: Request,
):
    return getattr(
        request.state,
        "user",
        None,
    )


def template_context(
    request: Request,
    *,
    title: str,
    active: str,
    **extra,
):
    context = {
        "request":
            request,

        "title":
            title,

        "active":
            active,

        "user":
            current_user(
                request
            ),
    }

    context.update(
        extra
    )

    return context


def human_size(
    size_bytes: int,
):
    value = float(
        size_bytes
        or 0
    )

    units = [
        "B",
        "KB",
        "MB",
        "GB",
        "TB",
    ]

    for unit in units:

        if (
            value < 1024
            or unit == units[-1]
        ):

            if unit == "B":
                return f"{int(value)} {unit}"

            return (
                f"{value:.1f} {unit}"
            )

        value /= 1024

    return (
        f"{value:.1f} TB"
    )


def file_mtime_text(
    path: Path,
):
    try:

        return (
            datetime
            .fromtimestamp(
                path.stat().st_mtime
            )
            .strftime(
                "%d/%m/%Y %H:%M"
            )
        )

    except Exception:
        return ""


def video_metadata_map():
    conn = get_connection()

    try:

        rows = conn.execute(
            """
            SELECT
                platform_video_id,
                title,
                cover_url,
                url,
                published_at,
                play_count
            FROM source_videos
            ORDER BY id DESC
            """
        ).fetchall()

    except Exception:
        rows = []

    finally:
        conn.close()

    result = {}

    for row in rows:

        key = (
            row[
                "platform_video_id"
            ]
        )

        if key not in result:
            result[key] = dict(
                row
            )

    return result


def _scan_downloaded_library():
    metadata = (
        video_metadata_map()
    )

    items = []
    seen_video_ids = set()

    download_folders = sorted(
        DOWNLOAD_ROOT.iterdir(),
        key=lambda path: path.stat().st_mtime,
        reverse=True,
    ) if DOWNLOAD_ROOT.exists() else []

    for folder in download_folders:

        if not folder.is_dir():
            continue

        video_id = (
            folder.name
        )

        source_file = (
            find_downloaded_video(
                folder
            )
        )

        if not source_file:
            continue

        meta = (
            metadata.get(
                video_id,
                {},
            )
        )

        items.append({
            "video_id":
                video_id,

            "title":
                meta.get(
                    "title"
                )
                or video_id,

            "cover_url":
                meta.get(
                    "cover_url"
                )
                or "",

            "source_url":
                meta.get(
                    "url"
                )
                or "",

            "play_count":
                meta.get(
                    "play_count"
                )
                or 0,

            "path":
                str(
                    source_file
                ),

            "size_bytes":
                source_file
                .stat()
                .st_size,

            "size_text":
                human_size(
                    source_file
                    .stat()
                    .st_size
                ),

            "updated_ts":
                source_file.stat().st_mtime,

            "updated_at":
                file_mtime_text(
                    source_file
                ),
        })

        seen_video_ids.add(video_id)

    # Pipeline jobs keep their source beside the rendered output. Older builds
    # only indexed DOWNLOAD_ROOT, so a completed video could disappear from
    # "Video đã tải" after switching website accounts even though source.mp4
    # was still present on this machine. Local artifacts belong to the Local
    # Engine workspace; include those physical job sources and deduplicate them.
    channels_dir = get_channels_dir()
    if channels_dir.exists():
        for channel_dir in channels_dir.iterdir():
            jobs_dir = channel_dir / "jobs"
            if not channel_dir.is_dir() or not jobs_dir.exists():
                continue
            for job_dir in jobs_dir.iterdir():
                if not job_dir.is_dir():
                    continue
                video_id = job_dir.name
                source_file = job_dir / "source.mp4"
                if video_id in seen_video_ids or not file_ok(source_file):
                    continue

                meta = metadata.get(video_id, {})
                job_meta = {}
                job_file = job_dir / "job.json"
                if job_file.is_file():
                    try:
                        loaded = json.loads(job_file.read_text(encoding="utf-8"))
                        if isinstance(loaded, dict):
                            job_meta = loaded
                    except (OSError, ValueError, TypeError):
                        job_meta = {}

                stat = source_file.stat()
                size = stat.st_size
                items.append({
                    "video_id": video_id,
                    "title": meta.get("title") or job_meta.get("title") or video_id,
                    "cover_url": meta.get("cover_url") or job_meta.get("cover_url") or "",
                    "source_url": meta.get("url") or job_meta.get("url") or "",
                    "play_count": meta.get("play_count") or 0,
                    "channel": channel_dir.name,
                    "path": str(source_file),
                    "size_bytes": size,
                    "size_text": human_size(size),
                    "updated_ts": stat.st_mtime,
                    "updated_at": file_mtime_text(source_file),
                })
                seen_video_ids.add(video_id)

    items.sort(key=lambda item: float(item.get("updated_ts") or 0.0), reverse=True)

    return items


def _scan_outputs_library():
    metadata = (
        video_metadata_map()
    )

    items = []

    channels_dir = get_channels_dir()

    if not channels_dir.exists():
        return items

    for channel_dir in (
        channels_dir.iterdir()
    ):

        jobs_dir = (
            channel_dir
            / "jobs"
        )

        if (
            not channel_dir.is_dir()
            or not jobs_dir.exists()
        ):
            continue

        for job_dir in (
            jobs_dir.iterdir()
        ):

            if not job_dir.is_dir():
                continue

            video_id = (
                job_dir.name
            )

            meta = (
                metadata.get(
                    video_id,
                    {},
                )
            )

            short = {}
            if channel_dir.name == "shorts" and video_id.startswith("short_"):
                short = read_json_file(job_dir / "shorts.json") or {}
            candidates = [
                ("srt", "SRT Song ngữ (Trung + Việt)", job_dir / "final_sub.srt"),
                (
                    "subtitle",
                    "Vietsub",
                    job_dir
                    / "final_sub.mp4",
                ),
                (
                    "voiceover",
                    "Vietsub + Voice",
                    job_dir
                    / "final_voice.mp4",
                ),
            ]

            for (
                mode,
                mode_label,
                path,
            ) in candidates:

                if not file_ok(
                    path
                ):
                    continue

                stat = path.stat()
                size = stat.st_size

                items.append({
                    "asset_type": "subtitle" if mode == "srt" else "video",
                    "video_id":
                        video_id,

                    "title":
                        short.get("title") or meta.get(
                            "title"
                        )
                        or video_id,

                    "cover_url":
                        meta.get(
                            "cover_url"
                        )
                        or "",

                    "channel":
                        channel_dir.name,

                    "mode":
                        mode,

                    "mode_label":
                        "Shorts 9:16" if short else mode_label,

                    "size_bytes":
                        size,

                    "size_text":
                        human_size(
                            size
                        ),

                    "updated_ts":
                        stat.st_mtime,

                    "updated_at":
                        file_mtime_text(
                            path
                        ),

                    # Local Engine converts this absolute runtime path into a
                    # safe runtime-relative file_path before returning it to
                    # the browser. The legacy FastAPI UI ignores this field.
                    "path":
                        str(path),

                    # Keep the translated subtitle beside the rendered video
                    # so users can download it independently as an SRT file.
                    "subtitle_path":
                        str(job_dir / "vietnamese.srt")
                        if file_ok(job_dir / "vietnamese.srt")
                        else "",
                })

    items.sort(
        key=lambda item: float(item.get("updated_ts") or 0.0),
        reverse=True,
    )

    return items


def _cached_library_scan(name: str, loader):
    """Avoid repeated full filesystem walks from simultaneous page requests."""
    now = time.monotonic()
    with LIBRARY_SCAN_CACHE_LOCK:
        cached = LIBRARY_SCAN_CACHE.get(name)
        if cached and cached[0] > now:
            return [dict(item) for item in cached[1]]
        items = loader()
        snapshot = [dict(item) for item in items]
        LIBRARY_SCAN_CACHE[name] = (
            now + LIBRARY_SCAN_CACHE_TTL_SECONDS,
            snapshot,
        )
        return [dict(item) for item in snapshot]


def invalidate_library_scan_cache(*names: str):
    with LIBRARY_SCAN_CACHE_LOCK:
        if names:
            for name in names:
                LIBRARY_SCAN_CACHE.pop(name, None)
        else:
            LIBRARY_SCAN_CACHE.clear()


def scan_downloaded_library():
    return _cached_library_scan("downloads", _scan_downloaded_library)


def scan_outputs_library():
    return _cached_library_scan("outputs", _scan_outputs_library)


def load_job_history(
    limit: int = 100,
):
    conn = get_connection()

    try:

        rows = conn.execute(
            """
            SELECT
                id,
                job_key,
                platform_video_id,
                channel_key,
                mode,
                status,
                stage,
                progress,
                error_message,
                created_at,
                started_at,
                completed_at,
                updated_at
            FROM jobs
            ORDER BY id DESC
            LIMIT ?
            """,
            (
                int(
                    limit
                ),
            ),
        ).fetchall()

        return [
            dict(
                row
            )
            for row in rows
        ]

    except Exception:
        return []

    finally:
        conn.close()


def dashboard_data():
    conn = get_connection()

    try:

        def count(
            sql,
            params=(),
        ):
            row = conn.execute(
                sql,
                params,
            ).fetchone()

            if not row:
                return 0

            return int(
                row[0]
                or 0
            )

        total_videos = count(
            """
            SELECT COUNT(*)
            FROM source_videos
            """
        )

        total_sources = count(
            """
            SELECT COUNT(*)
            FROM sources
            WHERE enabled = 1
            """
        )

        completed_jobs = count(
            """
            SELECT COUNT(*)
            FROM jobs
            WHERE status = 'completed'
            """
        )

        failed_jobs = count(
            """
            SELECT COUNT(*)
            FROM jobs
            WHERE status = 'failed'
            """
        )

        processing_jobs = count(
            """
            SELECT COUNT(*)
            FROM jobs
            WHERE status IN (
                'queued',
                'processing'
            )
            """
        )

    except Exception:

        total_videos = 0
        total_sources = 0
        completed_jobs = 0
        failed_jobs = 0
        processing_jobs = 0

    finally:
        conn.close()

    files = (
        file_stats()
    )

    return {
        "total_videos":
            total_videos,

        "total_sources":
            total_sources,

        "downloaded":
            files[
                "downloaded"
            ],

        "outputs":
            files[
                "outputs"
            ],

        "completed_jobs":
            completed_jobs,

        "failed_jobs":
            failed_jobs,

        "processing_jobs":
            processing_jobs,

        "storage":
            human_size(
                files[
                    "storage_bytes"
                ]
            ),
    }


# =========================================================
# AUTH ROUTES
# =========================================================

def _auth_template(request: Request, name: str, **context):
    return templates.TemplateResponse(request=request, name=name, context=context)


def _valid_registration(username: str, email: str, password: str):
    if not re.fullmatch(r"[A-Za-z0-9_.-]{3,32}", username):
        return "Tên đăng nhập dài 3-32 ký tự, chỉ dùng chữ, số, ., _, -"
    if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", email):
        return "Email không hợp lệ."
    if len(password) < 8:
        return "Mật khẩu phải có ít nhất 8 ký tự."
    return ""


@app.get("/register", response_class=HTMLResponse)
def register_page(request: Request):
    if request.session.get("user_id"):
        return RedirectResponse(url="/", status_code=303)
    return _auth_template(request, "register.html", error="", username="", email="")


@app.post("/register", response_class=HTMLResponse)
def register_submit(request: Request, username: str = Form(...), email: str = Form(...), password: str = Form(...), password_confirm: str = Form(...)):
    username, email = username.strip(), email.strip().lower()
    error = _valid_registration(username, email, password)
    if not error and password != password_confirm:
        error = "Mật khẩu xác nhận không khớp."
    if not error and (get_user_by_username(username) or get_user_by_email(email)):
        error = "Tên đăng nhập hoặc email đã được sử dụng."
    if error:
        return _auth_template(request, "register.html", error=error, username=username, email=email)
    try:
        user = create_user(username, email, password)
        code = issue_email_code(user["id"])
        delivery = send_verification_email(email, code)
    except Exception as exc:
        return _auth_template(request, "register.html", error=f"Không thể tạo tài khoản: {exc}", username=username, email=email)
    request.session["pending_verification_user_id"] = int(user["id"])
    request.session["pending_verification_email"] = email
    notice = "Mã đã được gửi qua email." if delivery == "smtp" else "SMTP chưa cấu hình; mã xác minh đã được ghi trong cửa sổ chạy web."
    return _auth_template(request, "verify_email.html", error="", email=email, notice=notice)


@app.get("/verify-email", response_class=HTMLResponse)
def verify_email_page(request: Request):
    email = request.session.get("pending_verification_email", "")
    if not email:
        return RedirectResponse(url="/register", status_code=303)
    return _auth_template(request, "verify_email.html", error="", email=email, notice="")


@app.post("/verify-email", response_class=HTMLResponse)
def verify_email_submit(request: Request, code: str = Form(...)):
    user_id = request.session.get("pending_verification_user_id")
    email = request.session.get("pending_verification_email", "")
    if not user_id:
        return RedirectResponse(url="/register", status_code=303)
    if not verify_email_code(int(user_id), code):
        return _auth_template(request, "verify_email.html", error="Mã không đúng, đã hết hạn hoặc nhập quá số lần.", email=email, notice="")
    request.session.pop("pending_verification_user_id", None)
    request.session.pop("pending_verification_email", None)
    request.session["user_id"] = int(user_id)
    return RedirectResponse(url="/", status_code=303)


@app.post("/verify-email/resend", response_class=HTMLResponse)
def resend_verification_email(request: Request):
    user_id = request.session.get("pending_verification_user_id")
    email = request.session.get("pending_verification_email", "")
    if not user_id or not email:
        return RedirectResponse(url="/register", status_code=303)
    code = issue_email_code(int(user_id))
    try:
        delivery = send_verification_email(email, code)
        notice = "Mã mới đã được gửi." if delivery == "smtp" else "Mã mới đã được ghi trong cửa sổ chạy web."
        error = ""
    except Exception as exc:
        notice, error = "", f"Không thể gửi lại mã: {exc}"
    return _auth_template(request, "verify_email.html", error=error, email=email, notice=notice)


def require_admin(request: Request):
    user = getattr(request.state, "user", None)
    if not user or user.get("role") != "admin":
        raise HTTPException(status_code=403, detail="Chỉ admin mới được phép.")
    return user


@app.get("/admin/users", response_class=HTMLResponse)
def admin_users_page(request: Request):
    user = require_admin(request)
    conn = get_connection()
    try:
        users = [dict(row) for row in conn.execute("SELECT id, username, email, role, enabled, email_verified, created_at, last_login_at FROM users ORDER BY id").fetchall()]
    finally:
        conn.close()
    return _auth_template(request, "admin_users.html", users=users, error="", user=user)


@app.post("/admin/users/{user_id}/toggle")
def admin_toggle_user(request: Request, user_id: int):
    require_admin(request)
    if int(user_id) == int(request.state.user["id"]):
        raise HTTPException(status_code=400, detail="Không thể tự khóa tài khoản admin đang đăng nhập.")
    conn = get_connection()
    try:
        conn.execute("UPDATE users SET enabled = CASE enabled WHEN 1 THEN 0 ELSE 1 END WHERE id = ?", (int(user_id),))
        conn.commit()
    finally:
        conn.close()
    return RedirectResponse(url="/admin/users", status_code=303)

@app.get(
    "/login",
    response_class=HTMLResponse,
)
def login_page(
    request: Request,
):

    current_user_id = (
        request.session.get(
            "user_id"
        )
    )

    if current_user_id:

        try:

            user = get_user_by_id(
                int(
                    current_user_id
                )
            )

        except Exception:

            user = None

        if (
            user
            and bool(
                user.get(
                    "enabled",
                    0,
                )
            )
        ):

            return RedirectResponse(
                url="/",
                status_code=303,
            )

    return templates.TemplateResponse(
        request=request,
        name="login.html",
        context={
            "error":
                "",
            "username":
                "",
        },
    )


@app.post(
    "/login",
    response_class=HTMLResponse,
)
def login_submit(
    request: Request,
    username: str = Form(...),
    password: str = Form(...),
):

    username = (
        username.strip()
    )

    user = authenticate_user(
        username,
        password,
    )

    if not user:

        return templates.TemplateResponse(
            request=request,
            name="login.html",
            context={
                "error":
                    (
                        "Sai tài khoản "
                        "hoặc mật khẩu."
                    ),
                "username":
                    username,
            },
            status_code=401,
        )

    request.session.clear()

    request.session[
        "user_id"
    ] = int(
        user["id"]
    )

    return RedirectResponse(
        url="/",
        status_code=303,
    )


@app.get(
    "/logout",
)
def logout(
    request: Request,
):

    request.session.clear()

    return RedirectResponse(
        url="/login",
        status_code=303,
    )


# =========================================================
# WEB PAGES
# =========================================================

@app.get(
    "/",
    response_class=HTMLResponse,
)
def dashboard_page(
    request: Request,
):

    return templates.TemplateResponse(
        request=request,
        name="dashboard.html",
        context=
            template_context(
                request,
                title=
                    "Dashboard",
                active=
                    "dashboard",
                stats=
                    dashboard_data(),
                recent_jobs=
                    load_job_history(
                        8
                    ),
            ),
    )


@app.get(
    "/sources",
    response_class=HTMLResponse,
)
def sources_page(
    request: Request,
):

    return templates.TemplateResponse(
        request=request,
        name="sources.html",
        context=
            template_context(
                request,
                title=
                    "Nguồn video",
                active=
                    "sources",
            ),
    )


@app.get(
    "/downloads",
    response_class=HTMLResponse,
)
def downloads_page(
    request: Request,
):

    return templates.TemplateResponse(
        request=request,
        name="downloads.html",
        context=
            template_context(
                request,
                title=
                    "Video đã tải",
                active=
                    "downloads",
                videos=
                    scan_downloaded_library(),
            ),
    )


@app.get(
    "/outputs",
    response_class=HTMLResponse,
)
def outputs_page(
    request: Request,
):

    return templates.TemplateResponse(
        request=request,
        name="outputs.html",
        context=
            template_context(
                request,
                title=
                    "Thành phẩm",
                active=
                    "outputs",
                videos=
                    scan_outputs_library(),
            ),
    )


@app.get(
    "/history",
    response_class=HTMLResponse,
)
def history_page(
    request: Request,
):

    return templates.TemplateResponse(
        request=request,
        name="history.html",
        context=
            template_context(
                request,
                title=
                    "Lịch sử",
                active=
                    "history",
                jobs=
                    load_job_history(
                        200
                    ),
            ),
    )


@app.get(
    "/settings",
    response_class=HTMLResponse,
)
def settings_page(
    request: Request,
):

    return templates.TemplateResponse(
        request=request,
        name="settings.html",
        context=
            template_context(
                request,
                title=
                    "Cài đặt",
                active=
                    "settings",
                session_https=
                    SESSION_HTTPS_ONLY,
            ),
    )


@app.get(
    "/library/source/{video_id}",
)
def library_source(
    video_id: str,
):

    video_id = (
        validate_video_id(
            video_id
        )
    )

    path = (
        find_downloaded_video(
            DOWNLOAD_ROOT
            / video_id
        )
    )

    if not path:

        raise HTTPException(
            status_code=404,
            detail=
                "Không tìm thấy source video.",
        )

    return FileResponse(
        path=str(
            path
        ),
        media_type=
            "video/mp4",
        filename=
            f"{video_id}_source.mp4",
    )


@app.get(
    "/api/preview/source/{video_id}",
)
def preview_source_video(
    video_id: str,
    channel: str = "default",
):
    """Serve a downloaded source inline for lightweight library previews."""

    video_id = (
        validate_video_id(
            video_id
        )
    )

    # Prefer the source that belongs to this channel's local job.  The
    # compatibility fallback inside local_source_for_process preserves older
    # downloads that still live in DOWNLOAD_ROOT.
    path = local_source_for_process(
        validate_channel(channel),
        video_id,
    )

    if not path:
        raise HTTPException(
            status_code=404,
            detail="Không tìm thấy source video.",
        )

    return FileResponse(
        path=str(path),
        media_type="video/mp4",
        headers={
            "Content-Disposition": "inline",
        },
    )


@app.get(
    "/api/me",
)
def api_me(
    request: Request,
):

    user = dict(
        request.state.user
    )

    return {
        "id":
            user.get(
                "id"
            ),

        "username":
            user.get(
                "username"
            ),

        "role":
            user.get(
                "role"
            ),

        "enabled":
            bool(
                user.get(
                    "enabled",
                    0,
                )
            ),

        "last_login_at":
            user.get(
                "last_login_at"
            ),
    }


@app.get(
    "/api/jobs/active",
)
def api_active_jobs(request: Request):

    user = request.state.user
    owner_id = None if user.get("role") == "admin" else user.get("id")

    jobs = (
        list_active_jobs(
            limit=20,
            created_by=owner_id,
        )
    )

    return {
        "count":
            len(
                jobs
            ),

        "jobs":
            jobs,
    }


# =========================================================
# COVER PROXY
# =========================================================

@app.get(
    "/api/cover",
)
def api_cover(
    url: str = Query(...),
):

    try:

        parsed = (
            urllib.parse
            .urlsplit(
                url
            )
        )

        if (
            parsed.scheme
            not in {
                "http",
                "https",
            }
        ):

            raise HTTPException(
                status_code=400,
                detail=(
                    "Cover URL "
                    "không hợp lệ."
                ),
            )

        hostname = (
            parsed.hostname
            or ""
        )

        if not cover_host_allowed(
            hostname
        ):

            raise HTTPException(
                status_code=403,
                detail=(
                    "Cover host "
                    "không được phép."
                ),
            )

        request = (
            urllib.request.Request(
                url,
                headers={
                    "User-Agent":
                        (
                            "Mozilla/5.0 "
                            "(Windows NT 10.0; "
                            "Win64; x64)"
                        ),

                    "Referer":
                        (
                            "https://www."
                            "bilibili.com/"
                        ),
                },
            )
        )

        with urllib.request.urlopen(
            request,
            timeout=12,
        ) as response:

            content_type = (
                response.headers.get(
                    "Content-Type",
                    "image/jpeg",
                )
            )

            if not content_type.startswith(
                "image/"
            ):

                raise HTTPException(
                    status_code=502,
                    detail=(
                        "Bilibili không "
                        "trả về ảnh."
                    ),
                )

            data = response.read(
                10 * 1024 * 1024
                + 1
            )

            if (
                len(data)
                > 10 * 1024 * 1024
            ):

                raise HTTPException(
                    status_code=413,
                    detail=(
                        "Ảnh quá lớn."
                    ),
                )

        return Response(
            content=data,
            media_type=content_type,
            headers={
                "Cache-Control":
                    (
                        "public, "
                        "max-age=3600"
                    )
            },
        )

    except HTTPException:
        raise

    except Exception as error:

        raise HTTPException(
            status_code=502,
            detail=(
                "Không tải được "
                "thumbnail: "
                + str(error)
            ),
        )


def _ytdlp_list_target_url(url: str, platform: str) -> str:
    parsed = urllib.parse.urlsplit(url)
    host = (parsed.hostname or "").lower()
    if platform == "youtube" and (host == "youtube.com" or host.endswith(".youtube.com")):
        path = (parsed.path or "").rstrip("/")
        if re.fullmatch(r"/@[^/]+|/channel/[^/]+|/c/[^/]+|/user/[^/]+", path, re.IGNORECASE):
            return urllib.parse.urlunsplit((parsed.scheme or "https", parsed.netloc, path + "/videos", parsed.query, ""))
    return url


def _ytdlp_entry_cover(entry: dict) -> str:
    thumb = str(entry.get("thumbnail") or "").strip()
    if thumb:
        return thumb
    thumbs = entry.get("thumbnails") or []
    if isinstance(thumbs, list):
        for item in reversed(thumbs):
            if isinstance(item, dict) and item.get("url"):
                return str(item["url"]).strip()
    return ""


def _ytdlp_entry_published_at(entry: dict):
    ts = entry.get("timestamp")
    if isinstance(ts, (int, float)) and ts > 0:
        return int(ts)
    upload_date = str(entry.get("upload_date") or "").strip()
    if re.fullmatch(r"\d{8}", upload_date):
        try:
            from datetime import timezone
            return int(datetime.strptime(upload_date, "%Y%m%d").replace(tzinfo=timezone.utc).timestamp())
        except ValueError:
            return None
    return None


def _ytdlp_flatten_entries(raw_entries: list) -> list[dict]:
    items: list[dict] = []
    for entry in raw_entries or []:
        if not isinstance(entry, dict):
            continue
        nested = entry.get("entries")
        if isinstance(nested, list):
            items.extend(_ytdlp_flatten_entries(nested))
            continue
        items.append(entry)
    return items


def ytdlp_fetch_page_meta(
    url: str,
    *,
    platform: str,
    page: int,
    limit: int,
):
    from services.video_urls import is_safe_public_url, platform_label, video_identity

    if not is_safe_public_url(url):
        raise ValueError("Link nguồn không hợp lệ hoặc không phải địa chỉ công khai.")

    target_url = _ytdlp_list_target_url(url, platform)
    start = max(1, (page - 1) * limit + 1)
    end = start + limit
    env = _build_child_environment()
    errors: list[str] = []
    data = None

    for use_cookies in (False, True):
        command = python_module_command(
            "yt_dlp",
            "--flat-playlist",
            "--dump-single-json",
            "--skip-download",
            "--no-warnings",
            "--ignore-errors",
            "--playlist-items",
            f"{start}:{end}",
        )
        if use_cookies:
            command.extend([
                "--cookies-from-browser",
                os.getenv("REUP_COOKIE_BROWSER", "chrome"),
            ])
        command.append(target_url)

        result = subprocess.run(
            command,
            cwd=str(PROJECT_ROOT),
            env=env,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            check=False,
            timeout=45,
        )
        stdout = (result.stdout or "").strip()
        if result.returncode == 0 and stdout:
            try:
                data = json.loads(stdout.splitlines()[-1])
                break
            except Exception:
                pass
        errors.append((result.stderr or stdout or f"exit {result.returncode}")[-800:])

    if not isinstance(data, dict):
        site = platform_label(platform)
        raise RuntimeError(
            f"Không lấy được danh sách video từ {site}. "
            "Hãy kiểm tra lại link hoặc mở link trên trình duyệt để chắc chắn vẫn truy cập được."
        )

    raw_entries = _ytdlp_flatten_entries(data.get("entries") or [])
    if not raw_entries and (data.get("id") or data.get("title")):
        raw_entries = [data]

    videos: list[dict] = []
    for entry in raw_entries[:limit]:
        raw_url = str(entry.get("webpage_url") or entry.get("original_url") or entry.get("url") or "").strip()
        if not raw_url.startswith(("http://", "https://")):
            if platform == "youtube" and entry.get("id"):
                raw_url = f"https://www.youtube.com/watch?v={entry['id']}"
            else:
                raw_url = url
        if not is_safe_public_url(raw_url):
            continue
        video_id = video_identity(raw_url, allow_generic=True)
        if not video_id:
            continue
        videos.append({
            "video_id": video_id,
            "platform": platform,
            "url": raw_url,
            "title": str(entry.get("title") or entry.get("fulltitle") or video_id),
            "cover_url": _ytdlp_entry_cover(entry),
            "duration_seconds": entry.get("duration"),
            "video_width": entry.get("width"),
            "video_height": entry.get("height"),
            "published_at": _ytdlp_entry_published_at(entry),
            "play_count": int(entry.get("view_count") or 0),
            "like_count": int(entry.get("like_count") or 0),
            "comment_count": int(entry.get("comment_count") or 0),
            "share_count": int(entry.get("repost_count") or 0),
        })

    total = data.get("playlist_count")
    total_int = int(total) if isinstance(total, (int, float)) and total > 0 else None
    has_more = (
        (start - 1 + len(videos)) < total_int
        if total_int is not None
        else len(raw_entries) > limit
    )
    return {
        "videos": videos,
        "total": total_int,
        "has_more": bool(has_more),
    }


def fetch_platform_latest_meta(
    platform: str,
    url: str,
    limit: int,
):
    if platform == "bilibili":
        return bilibili_fetch_latest_meta(
            url,
            limit=limit,
        )

    if platform == "douyin":
        return douyin_fetch_latest_meta(
            url,
            limit=limit,
        )

    if platform and platform != "unknown":
        return ytdlp_fetch_page_meta(
            url,
            platform=platform,
            page=1,
            limit=limit,
        )

    raise ValueError(
        "Link chưa hỗ trợ: "
        + str(platform)
    )


def fetch_platform_page_meta(
    platform: str,
    url: str,
    *,
    page: int,
    limit: int,
):
    if platform == "bilibili":
        return bilibili_fetch_page_meta(
            url,
            page=page,
            limit=limit,
        )

    if platform == "douyin":
        return douyin_fetch_page_meta(
            url,
            page=page,
            limit=limit,
        )

    if platform and platform != "unknown":
        return ytdlp_fetch_page_meta(
            url,
            platform=platform,
            page=page,
            limit=limit,
        )

    raise ValueError(
        "Link chưa hỗ trợ: "
        + str(platform)
    )


def build_ytdlp_download_command(
    url: str,
    output_template: str,
    platform: str,
    *,
    use_browser_cookies: bool,
):
    command = python_module_command(
        "yt_dlp",
        "--continue",
        "--retries",
        "30",
        "--fragment-retries",
        "30",
        "--socket-timeout",
        "45",
    )

    if platform == "bilibili":
        command.extend(["--concurrent-fragments", "1"])
        for token in ytdlp_performance_args():
            if token in {"--concurrent-fragments", "8"}:
                continue
            command.append(token)
    else:
        command.extend(ytdlp_performance_args())

    if use_browser_cookies:
        command.extend([
            "--cookies-from-browser",
            os.getenv(
                "REUP_COOKIE_BROWSER",
                "chrome",
            ),
        ])

    format_selector = "bv*[height<=720]+ba/b/bv*+ba/b" if platform == "bilibili" else "bv*+ba/b"
    command.extend([
        "-f",
        format_selector,
        "--merge-output-format",
        "mp4",
        "--no-playlist",
        "-o",
        output_template,
        url,
    ])

    return command


class SourceDownloadError(RuntimeError):
    """A source-site failure with a safe, actionable message for the UI."""

    def __init__(self, message: str, *, status_code: int = 502) -> None:
        super().__init__(message)
        self.status_code = status_code


def describe_source_download_error(
    platform: str,
    *diagnostics: str,
    exit_code: int | None = None,
) -> SourceDownloadError:
    """Classify upstream failures without exposing signed media URLs or cookies."""
    from services.video_urls import platform_label
    detail = " ".join(str(item or "") for item in diagnostics).lower()
    site = platform_label(platform)
    prefix = f"Không tải được video từ {site}. "

    if any(marker in detail for marker in (
        "http error 429", "http 429", "status 429", "error 429",
        "http error 412", "http 412", "status 412", "error 412",
        "too many requests", "rate limit", "rate-limit", "请求过于频繁",
        "请求频繁", "bị giới hạn yêu cầu",
    )):
        return SourceDownloadError(
            prefix + "Nguồn đang giới hạn yêu cầu (429/412). "
            "Hãy đợi vài phút rồi thử lại; nếu lặp lại, mở video trên trình duyệt để kiểm tra.",
            status_code=429,
        )

    if any(marker in detail for marker in (
        "không đủ dung lượng", "no space left on device", "disk is full",
        "not enough space on the disk",
    )):
        return SourceDownloadError(
            "Ổ lưu dữ liệu hoặc ổ tạm đã đầy khi tải video. "
            "Hãy giải phóng dung lượng rồi thử lại.",
            status_code=507,
        )

    if "khong tao duoc source co ca video va audio" in detail:
        return SourceDownloadError(
            prefix + "Nguồn không trả đủ luồng hình và tiếng để tạo video. "
            "Hãy kiểm tra video gốc hoặc chọn video khác.",
        )

    if any(marker in detail for marker in (
        "not available in your country", "not available in your region",
        "geo-restricted", "geo restricted", "geographic restriction",
        "region restriction", "地区限制", "地区不可用",
    )):
        return SourceDownloadError(
            prefix + "Video có thể bị giới hạn khu vực. "
            "Hãy mở link gốc trên cùng máy để kiểm tra quyền xem.",
        )

    if any(marker in detail for marker in (
        "could not copy chrome cookie", "could not copy edge cookie",
        "failed to decrypt", "cookie database", "cookies database",
        "could not find chrome cookies", "could not find edge cookies",
    )):
        return SourceDownloadError(
            prefix + "Không đọc được cookie trình duyệt. "
            "Hãy đóng Chrome/Edge hoàn toàn, mở lại video gốc và thử tải lại.",
        )

    if any(marker in detail for marker in (
        "không tìm thấy chrome hoặc edge", "khong tim thay chrome hoac edge",
        "thiếu playwright", "thieu playwright", "browser executable",
    )):
        return SourceDownloadError(
            prefix + "Local Engine không mở được trình duyệt tải nguồn. "
            "Hãy kiểm tra Chrome/Edge và cài lại bộ cài Local Engine đầy đủ.",
        )

    if any(marker in detail for marker in (
        "http error 401", "http 401", "status 401",
        "http error 403", "http 403", "status 403",
        "sign in", "log in", "login required", "requires login",
        "authentication required", "private video", "video is private",
        "premium", "会员", "登录", "验证码", "captcha",
    )):
        return SourceDownloadError(
            prefix + "Nguồn từ chối quyền xem hoặc yêu cầu đăng nhập/xác minh. "
            "Hãy mở link trong Chrome/Edge bằng tài khoản có quyền xem rồi thử lại.",
        )

    if any(marker in detail for marker in (
        "http error 404", "http 404", "status 404",
        "video is unavailable", "video unavailable", "video not found",
        "video has been deleted", "does not exist", "稿件不存在",
    )):
        return SourceDownloadError(
            prefix + "Video không còn khả dụng. Hãy mở link gốc để kiểm tra.",
        )

    if any(marker in detail for marker in (
        "timed out", "timeout", "connection reset", "connection aborted",
        "connection refused", "connection closed", "remote disconnected",
        "remotedisconnected", "could not resolve", "name resolution",
        "network is unreachable", "temporary failure in name resolution",
        "ssl certificate", "http error 502", "http error 503", "http error 504",
        "remote end closed", "incompleteread", "gửi thiếu dữ liệu",
    )):
        return SourceDownloadError(
            prefix + "Kết nối tới nguồn bị gián đoạn. "
            "Hãy kiểm tra mạng, mở thử link gốc và tải lại sau ít phút.",
        )

    suffix = f" (mã {exit_code})" if exit_code is not None else ""
    return SourceDownloadError(
        prefix + f"Các cách tải đều thất bại{suffix}. "
        "Hãy mở link gốc để kiểm tra video còn xem được rồi thử lại.",
    )


def run_platform_download(
    url: str,
    output_template: str,
    platform: str,
):
    env = _build_child_environment()

    # Douyin: bo qua yt-dlp extractor.
    # Lay media URL bang Playwright session roi tai bang ffmpeg.
    if platform == "douyin":

        output_path = (
            output_template
            .replace(
                "%(ext)s",
                "mp4",
            )
        )

        try:
            douyin_download_video(
                url,
                output_path,
            )
        except Exception as error:
            if is_disk_full_error(error):
                raise
            raise describe_source_download_error("douyin", str(error)) from error

        return

    browser_error = None
    if platform == "bilibili":
        # Source downloads use a separate route from pipeline rendering.
        # Use the same browser fallback here before yt-dlp, whose Bilibili
        # extractor currently fails even for publicly playable videos.
        from services.bilibili_browser import download_video as bilibili_browser_download

        output_path = Path(output_template.replace("%(ext)s", "mp4"))
        try:
            bilibili_browser_download(url, output_path)
            print("[DOWNLOAD] Bilibili browser stream ready:", output_path, flush=True)
            return
        except Exception as error:
            if is_disk_full_error(error):
                raise
            browser_error = error
            print("[DOWNLOAD] Bilibili browser failed:", type(error).__name__, flush=True)

    # Try yt-dlp if the browser could not produce a stream.
    attempts = (
        [True, False]
        if platform == "douyin"
        else [False, True]
    )

    last_code = 1
    ytdlp_errors: list[str] = []

    for use_cookies in attempts:
        ensure_download_space(Path(output_template).parent)
        command = build_ytdlp_download_command(
            url,
            output_template,
            platform,
            use_browser_cookies=use_cookies,
        )

        print(
            "\\n[DOWNLOAD]",
            platform,
            "| cookies:",
            use_cookies,
        )

        result = subprocess.run(
            command,
            cwd=str(
                PROJECT_ROOT
            ),
            env=env,
            check=False,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            errors="replace",
        )

        last_code = (
            result.returncode
        )

        if last_code == 0:
            return

        ytdlp_errors.append((result.stderr or "")[-4000:])

        # yt-dlp can return code 1 for many causes. If the destination is
        # now low on space, report that actionable cause before retrying.
        ensure_download_space(Path(output_template).parent)

        print(
            "[DOWNLOAD RETRY] "
            "yt-dlp exit code:",
            last_code,
        )

    raise describe_source_download_error(
        platform,
        str(browser_error or ""),
        *ytdlp_errors,
        exit_code=last_code,
    )


# =========================================================
# VIDEOS + CACHE
# =========================================================

def _build_source_error_payload(
    *,
    detail: str,
    error_code: str,
    upstream_code: int | None = None,
    requires_auth: bool = False,
    retry_after_seconds: int = 0,
    action_hint: str = "",
    cached_available: bool = False,
    cached_count: int = 0,
) -> dict[str, Any]:
    return {
        "detail": detail,
        "error_code": error_code,
        "upstream_code": upstream_code,
        "requires_auth": bool(requires_auth),
        "retry_after_seconds": max(0, int(retry_after_seconds or 0)),
        "action_hint": action_hint,
        "cached_available": bool(cached_available),
        "cached_count": max(0, int(cached_count or 0)),
    }


def _classify_bilibili_rate_limit(
    error: BilibiliRateLimited,
    *,
    retry_after_seconds: int,
    has_cache: bool,
) -> dict[str, Any]:
    upstream_code = getattr(error, "upstream_code", None)
    error_code = getattr(error, "error_code", None) or (
        "BILIBILI_RATE_LIMITED"
        if upstream_code == 429
        else "BILIBILI_RISK_CONTROL"
    )
    requires_auth = bool(
        getattr(
            error,
            "requires_auth",
            upstream_code in (-352, -412, 412)
            or error_code == "BILIBILI_RISK_CONTROL",
        )
    )
    if error_code == "BILIBILI_RISK_CONTROL" or requires_auth:
        code_label = str(upstream_code if upstream_code is not None else -352)
        if has_cache:
            detail = (
                f"Bilibili yêu cầu xác thực chống bot ({code_label}); "
                f"đang hiển thị dữ liệu đã cache. Thử đồng bộ lại sau {retry_after_seconds} giây."
            )
        else:
            detail = (
                f"Bilibili yêu cầu xác thực chống bot ({code_label}). "
                "Hãy mở Bilibili trên trình duyệt (Chrome/Edge) hoặc thử đồng bộ lại sau."
            )
        action_hint = (
            "Đăng nhập/mở space.bilibili.com trong trình duyệt đang cấu hình "
            "hoặc đợi hết thời gian chờ rồi bấm Đồng bộ lại."
        )
    else:
        if has_cache:
            detail = (
                "Bilibili đang tạm giới hạn yêu cầu (429); "
                f"đang hiển thị dữ liệu đã cache. Thử đồng bộ lại sau khoảng {retry_after_seconds} giây."
            )
        else:
            detail = (
                "Bilibili đang tạm giới hạn yêu cầu (429). "
                f"Vui lòng thử lại sau khoảng {retry_after_seconds} giây."
            )
        action_hint = "Đợi hết thời gian chờ rồi bấm Đồng bộ lại."
    return {
        "detail": detail,
        "error_code": error_code,
        "upstream_code": upstream_code,
        "requires_auth": requires_auth,
        "retry_after_seconds": max(0, int(retry_after_seconds or 0)),
        "action_hint": action_hint,
    }


def _normalize_known_videos(
    raw_videos: list[dict[str, Any]],
    *,
    platform: str,
    default_channel: str,
    limit: int = 2000,
) -> list[dict[str, Any]]:
    result = []
    for item in (raw_videos or [])[:limit]:
        if not isinstance(item, dict):
            continue
        video_id = str(item.get("video_id") or "").strip()
        if not video_id:
            continue
        video = dict(item)
        video["video_id"] = video_id
        video.setdefault("platform", platform)
        video.setdefault("channel_key", default_channel)
        result.append(video)
    return result


def load_source_sync_cache(profile_url: str):

    profile_key = normalize_profile_key(profile_url)
    conn = get_connection()

    try:
        row = conn.execute(
            """
            SELECT platform, profile_url, videos_json, total, total_is_exact, has_more, checked_at,
                   rate_limited_until, rate_limit_failures
            FROM source_sync_cache
            WHERE profile_key = ?
            LIMIT 1
            """,
            (profile_key,),
        ).fetchone()
        if not row and profile_key:
            candidates = conn.execute(
                """
                SELECT profile_key, platform, profile_url, videos_json, total, total_is_exact,
                       has_more, checked_at, rate_limited_until, rate_limit_failures
                FROM source_sync_cache
                ORDER BY checked_at DESC
                """
            ).fetchall()
            for candidate in candidates:
                cand_key = normalize_profile_key(
                    candidate["profile_url"] or candidate["profile_key"] or ""
                )
                if cand_key == profile_key:
                    row = candidate
                    break
    finally:
        conn.close()

    if not row:
        return None

    try:
        videos = json.loads(row["videos_json"] or "[]")
    except (TypeError, ValueError):
        videos = []

    return {
        "platform": row["platform"],
        "profile_url": row["profile_url"],
        "videos": [video for video in videos if isinstance(video, dict)],
        "total": row["total"],
        "total_is_exact": bool(row["total_is_exact"]),
        "has_more": bool(row["has_more"]),
        "checked_at": float(row["checked_at"] or 0),
        "rate_limited_until": float(row["rate_limited_until"] or 0),
        "rate_limit_failures": int(row["rate_limit_failures"] or 0),
    }


def save_source_sync_cache(
    profile_url: str,
    platform: str,
    videos,
    *,
    total=None,
    total_is_exact=False,
    has_more=True,
    checked_at=None,
    rate_limited_until=0,
    rate_limit_failures=0,
):

    profile_key = normalize_profile_key(profile_url)
    payload = json.dumps(
        list(videos or [])[:2000],
        ensure_ascii=False,
    )
    conn = get_connection()

    try:
        conn.execute(
            """
            INSERT INTO source_sync_cache (
                profile_key, platform, profile_url, videos_json,
                total, total_is_exact, has_more, checked_at, rate_limited_until,
                rate_limit_failures
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(profile_key) DO UPDATE SET
                platform = excluded.platform,
                profile_url = excluded.profile_url,
                videos_json = excluded.videos_json,
                total = excluded.total,
                total_is_exact = excluded.total_is_exact,
                has_more = excluded.has_more,
                checked_at = excluded.checked_at,
                rate_limited_until = excluded.rate_limited_until,
                rate_limit_failures = excluded.rate_limit_failures
            """,
            (
                profile_key,
                platform,
                profile_url,
                payload,
                total,
                int(bool(total_is_exact and total is not None)),
                int(bool(has_more)),
                float(checked_at if checked_at is not None else time.time()),
                float(rate_limited_until or 0),
                max(0, int(rate_limit_failures or 0)),
            ),
        )
        conn.commit()
    finally:
        conn.close()


@app.post(
    "/api/videos",
)
def api_videos(
    body: SourceRequest,
):

    from services.video_urls import is_safe_public_url
    url = body.url.strip()
    limit = max(1, min(int(body.limit), 10))
    platform = detect_platform(url)

    if platform == "unknown" or not is_safe_public_url(url):
        return JSONResponse(
            status_code=400,
            content=_build_source_error_payload(
                detail="Link chưa hợp lệ hoặc không phải địa chỉ công khai.",
                error_code="INVALID_SOURCE_URL",
                action_hint="Kiểm tra lại đường dẫn kênh công khai rồi thử lại.",
                cached_available=False,
                cached_count=0,
            ),
        )

    source = find_source_by_profile(url)
    default_channel = source["channel_key"] if source else "default"

    def read_cache_state():
        sync_cache = load_source_sync_cache(url)
        client_videos = _normalize_known_videos(
            body.known_videos,
            platform=platform,
            default_channel=default_channel,
            limit=500,
        )

        source_videos = (
            load_cached_videos(source["id"], limit=5000)
            if source
            else []
        )
        cached_videos = merge_videos(
            (sync_cache or {}).get("videos", []) + client_videos,
            source_videos,
        )
        for video in cached_videos:
            video["channel_key"] = default_channel
            video.setdefault("platform", platform)

        total_is_exact = bool(
            (sync_cache or {}).get("total_is_exact")
            and (sync_cache or {}).get("total") is not None
        )
        raw_total = (sync_cache or {}).get("total") if total_is_exact else None
        try:
            total = int(raw_total) if raw_total is not None else None
        except (TypeError, ValueError):
            total = None
            total_is_exact = False
        has_more = bool((sync_cache or {}).get("has_more", False))
        if total_is_exact and total is not None and len(cached_videos) < total:
            has_more = True
        elif not total_is_exact and len(cached_videos) >= limit:
            has_more = True

        return sync_cache, cached_videos, total, has_more

    def cache_response(
        sync_cache,
        cached_videos,
        total,
        has_more,
        message,
        *,
        error_code: str | None = None,
        upstream_code: int | None = None,
        requires_auth: bool = False,
        action_hint: str | None = None,
        force_rate_limited: bool = False,
    ):
        page_videos = cached_videos[:limit]
        enriched = [
            enrich_video(video, default_channel=default_channel)
            for video in page_videos
        ]
        rate_limited_until = float(
            (sync_cache or {}).get("rate_limited_until") or 0
        )
        retry_after_seconds = max(
            0,
            int(math.ceil(rate_limited_until - time.time())),
        )
        is_exact = total is not None
        return {
            "platform": platform,
            "videos": enriched,
            "live_count": 0,
            "cached_count": len(cached_videos),
            "remote_total": total if is_exact else None,
            "warning": message,
            "registered_source": bool(source),
            "channel": default_channel,
            "total": total,
            "total_is_exact": is_exact,
            "has_more": has_more,
            "checked_remote": False,
            "new_count": 0,
            "rate_limited": bool(force_rate_limited or retry_after_seconds > 0),
            "retry_after_seconds": retry_after_seconds,
            "error_code": error_code,
            "upstream_code": upstream_code,
            "requires_auth": bool(requires_auth),
            "action_hint": action_hint,
            "cached_available": bool(cached_videos),
        }

    def persist_cache_if_needed(sync_cache, cached_videos, total, has_more):
        if cached_videos and not (sync_cache or {}).get("videos"):
            save_source_sync_cache(
                url,
                platform,
                cached_videos,
                total=total,
                total_is_exact=bool(
                    (sync_cache or {}).get("total_is_exact")
                    and total is not None
                ),
                has_more=has_more,
                checked_at=(sync_cache or {}).get("checked_at") or time.time(),
                rate_limited_until=(sync_cache or {}).get(
                    "rate_limited_until", 0
                ),
                rate_limit_failures=(sync_cache or {}).get(
                    "rate_limit_failures", 0
                ),
            )

    # Serialize syncs so simultaneous clicks share the result of one network fetch.
    with SOURCE_SYNC_LOCK:
        sync_cache, cached, cached_total, cached_has_more = read_cache_state()
        now = time.time()

        if cached and not body.refresh:
            persist_cache_if_needed(
                sync_cache,
                cached,
                cached_total,
                cached_has_more,
            )
            return cache_response(
                sync_cache,
                cached,
                cached_total,
                cached_has_more,
                "Đang hiển thị dữ liệu đã lưu. Bấm Đồng bộ để kiểm tra video mới.",
            )

        rate_limited_until = float(
            (sync_cache or {}).get("rate_limited_until") or 0
        )
        if rate_limited_until > now:
            persist_cache_if_needed(
                sync_cache,
                cached,
                cached_total,
                cached_has_more,
            )
            retry_after_seconds = max(
                1,
                int(math.ceil(rate_limited_until - now)),
            )
            if not cached:
                return JSONResponse(
                    status_code=429,
                    content=_build_source_error_payload(
                        detail=(
                            "Bilibili đang tạm giới hạn yêu cầu. "
                            f"ReupAI sẽ thử lại sau khoảng {retry_after_seconds} giây."
                        ),
                        error_code="BILIBILI_RATE_LIMITED",
                        upstream_code=429,
                        requires_auth=False,
                        retry_after_seconds=retry_after_seconds,
                        action_hint="Đợi hết thời gian chờ rồi bấm Đồng bộ lại.",
                        cached_available=False,
                        cached_count=0,
                    ),
                )
            return cache_response(
                sync_cache,
                cached,
                cached_total,
                cached_has_more,
                (
                    "Bilibili đang tạm giới hạn yêu cầu; đang hiển thị dữ liệu đã lưu. "
                    f"ReupAI sẽ thử lại sau khoảng {retry_after_seconds} giây."
                ),
                error_code="BILIBILI_RATE_LIMITED",
                upstream_code=429,
                requires_auth=False,
                action_hint="Đợi hết thời gian chờ rồi bấm Đồng bộ lại.",
                force_rate_limited=True,
            )

        if (
            sync_cache
            and (cached or not body.refresh)
            and now - sync_cache["checked_at"] < SOURCE_SYNC_CACHE_TTL_SECONDS
        ):
            persist_cache_if_needed(
                sync_cache,
                cached,
                cached_total,
                cached_has_more,
            )
            return cache_response(
                sync_cache,
                cached,
                cached_total,
                cached_has_more,
                (
                    "Nguồn vừa được kiểm tra; đang dùng dữ liệu đã lưu để tránh gọi Bilibili liên tục."
                    if cached
                    else "Bilibili vừa giới hạn yêu cầu. Đợi một chút rồi thử đồng bộ lại."
                ),
            )

        import requests

        try:
            live_meta = fetch_platform_latest_meta(
                platform,
                url,
                limit=limit,
            )
        except BilibiliRateLimited as error:
            previous_failures = int(
                (sync_cache or {}).get("rate_limit_failures") or 0
            )
            failures = min(previous_failures + 1, 4)
            cooldown_seconds = min(
                SOURCE_SYNC_RATE_LIMIT_BASE_SECONDS * (2 ** (failures - 1)),
                SOURCE_SYNC_RATE_LIMIT_MAX_SECONDS,
            )
            rate_limited_until = time.time() + cooldown_seconds
            save_source_sync_cache(
                url,
                platform,
                cached,
                total=cached_total,
                total_is_exact=bool(
                    (sync_cache or {}).get("total_is_exact")
                    and cached_total is not None
                ),
                has_more=cached_has_more if cached else True,
                checked_at=time.time(),
                rate_limited_until=rate_limited_until,
                rate_limit_failures=failures,
            )
            err_info = _classify_bilibili_rate_limit(
                error,
                retry_after_seconds=cooldown_seconds,
                has_cache=bool(cached),
            )
            if not cached:
                return JSONResponse(
                    status_code=429,
                    content=_build_source_error_payload(
                        **err_info,
                        cached_available=False,
                        cached_count=0,
                    ),
                )
            return cache_response(
                {
                    "rate_limited_until": rate_limited_until,
                    "rate_limit_failures": failures,
                    "total_is_exact": bool(
                        (sync_cache or {}).get("total_is_exact")
                        and cached_total is not None
                    ),
                },
                cached,
                cached_total,
                cached_has_more,
                err_info["detail"],
                error_code=err_info["error_code"],
                upstream_code=err_info["upstream_code"],
                requires_auth=err_info["requires_auth"],
                action_hint=err_info["action_hint"],
                force_rate_limited=True,
            )
        except DouyinUnavailable as error:
            if not cached:
                return JSONResponse(
                    status_code=503,
                    content=_build_source_error_payload(
                        detail="Douyin không lấy được danh sách video: " + str(error),
                        error_code="SOURCE_AUTH_REQUIRED",
                        requires_auth=True,
                        action_hint="Mở Douyin trong trình duyệt hoặc nhập cookie hợp lệ rồi thử lại.",
                        cached_available=False,
                        cached_count=0,
                    ),
                )
            save_source_sync_cache(
                url,
                platform,
                cached,
                total=cached_total,
                total_is_exact=bool(
                    (sync_cache or {}).get("total_is_exact")
                    and cached_total is not None
                ),
                has_more=cached_has_more,
                checked_at=time.time(),
                rate_limited_until=(sync_cache or {}).get("rate_limited_until", 0),
                rate_limit_failures=(sync_cache or {}).get("rate_limit_failures", 0),
            )
            return cache_response(
                sync_cache,
                cached,
                cached_total,
                cached_has_more,
                "Chưa thể cập nhật nguồn; đang hiển thị dữ liệu đã lưu.",
                error_code="SOURCE_AUTH_REQUIRED",
                requires_auth=True,
                action_hint="Kiểm tra phiên đăng nhập Douyin nếu cần cập nhật video mới.",
            )
        except requests.RequestException as error:
            save_source_sync_cache(
                url,
                platform,
                cached,
                total=cached_total,
                total_is_exact=bool(
                    (sync_cache or {}).get("total_is_exact")
                    and cached_total is not None
                ),
                has_more=cached_has_more,
                checked_at=time.time(),
                rate_limited_until=(sync_cache or {}).get("rate_limited_until", 0),
                rate_limit_failures=(sync_cache or {}).get("rate_limit_failures", 0),
            )
            if not cached:
                return JSONResponse(
                    status_code=503,
                    content=_build_source_error_payload(
                        detail=f"Không kết nối được tới {platform}: {error}",
                        error_code="SOURCE_NETWORK_ERROR",
                        action_hint="Kiểm tra kết nối mạng và thử đồng bộ lại.",
                        cached_available=False,
                        cached_count=0,
                    ),
                )
            return cache_response(
                sync_cache,
                cached,
                cached_total,
                cached_has_more,
                "Lỗi kết nối mạng; đang hiển thị dữ liệu đã lưu.",
                error_code="SOURCE_NETWORK_ERROR",
                action_hint="Kiểm tra kết nối mạng rồi bấm Đồng bộ lại.",
            )
        except Exception as error:
            if not cached:
                return JSONResponse(
                    status_code=500,
                    content=_build_source_error_payload(
                        detail=type(error).__name__ + ": " + str(error),
                        error_code="SOURCE_FETCH_ERROR",
                        action_hint="Kiểm tra lại URL kênh và thử lại.",
                        cached_available=False,
                        cached_count=0,
                    ),
                )
            save_source_sync_cache(
                url,
                platform,
                cached,
                total=cached_total,
                total_is_exact=bool(
                    (sync_cache or {}).get("total_is_exact")
                    and cached_total is not None
                ),
                has_more=cached_has_more,
                checked_at=time.time(),
                rate_limited_until=(sync_cache or {}).get("rate_limited_until", 0),
                rate_limit_failures=(sync_cache or {}).get("rate_limit_failures", 0),
            )
            return cache_response(
                sync_cache,
                cached,
                cached_total,
                cached_has_more,
                "Chưa thể cập nhật nguồn; đang hiển thị dữ liệu đã lưu.",
                error_code="SOURCE_FETCH_ERROR",
                action_hint="Thử đồng bộ lại sau.",
            )

        live = live_meta.get("videos", []) or []
        remote_total_raw = live_meta.get("total")
        remote_has_more = bool(live_meta.get("has_more", True))
        cached_ids = {video.get("video_id") for video in cached}
        new_count = sum(
            1
            for video in live
            if video.get("video_id") and video.get("video_id") not in cached_ids
        )

        for video in live:
            video["channel_key"] = default_channel
            video.setdefault("platform", platform)

        if source and live:
            cache_live_videos(source["id"], live)
            source_videos = load_cached_videos(source["id"], limit=5000)
        else:
            source_videos = cached

        merged = merge_videos(live, source_videos)
        for video in merged:
            video["channel_key"] = default_channel
            video.setdefault("platform", platform)

        remote_total = None
        if remote_total_raw is not None:
            try:
                remote_total = int(remote_total_raw)
            except (TypeError, ValueError):
                remote_total = None

        if remote_total is not None:
            total = remote_total
            total_is_exact = True
        else:
            total = cached_total
            total_is_exact = bool(
                (sync_cache or {}).get("total_is_exact")
                and cached_total is not None
            )

        has_more = bool(remote_has_more)
        if total_is_exact and total is not None and len(merged) < total:
            has_more = True
        save_source_sync_cache(
            url,
            platform,
            merged,
            total=total,
            total_is_exact=total_is_exact,
            has_more=has_more,
            checked_at=now,
            rate_limited_until=0,
            rate_limit_failures=0,
        )

        return {
            "platform": platform,
            "videos": [
                enrich_video(video, default_channel=default_channel)
                for video in merged[:limit]
            ],
            "live_count": len(live),
            "cached_count": len(merged),
            "remote_total": remote_total,
            "warning": (
                "Đã kiểm tra nguồn, chưa có video mới."
                if new_count == 0 and cached
                else None
            ),
            "registered_source": bool(source),
            "channel": default_channel,
            "total": total,
            "total_is_exact": total_is_exact,
            "has_more": has_more,
            "checked_remote": True,
            "new_count": new_count,
            "rate_limited": False,
            "retry_after_seconds": 0,
            "error_code": None,
            "upstream_code": None,
            "requires_auth": False,
            "action_hint": None,
            "cached_available": bool(merged),
        }


# =========================================================
# LAZY REMOTE PAGINATION
# =========================================================

@app.post(
    "/api/videos/page",
)
def api_videos_page(
    body: PageRequest,
):

    from services.video_urls import is_safe_public_url
    url = body.url.strip()

    platform = (
        detect_platform(
            url
        )
    )

    if platform == "unknown" or not is_safe_public_url(url):
        return JSONResponse(
            status_code=400,
            content=_build_source_error_payload(
                detail="Link phân trang không hợp lệ hoặc không phải địa chỉ công khai.",
                error_code="INVALID_SOURCE_URL",
                action_hint="Kiểm tra lại đường dẫn kênh công khai rồi thử lại.",
                cached_available=False,
                cached_count=0,
            ),
        )

    page = max(
        1,
        int(
            body.page
        ),
    )

    page_size = max(
        1,
        min(
            int(
                body.page_size
            ),
            10,
        ),
    )

    source = (
        find_source_by_profile(
            url
        )
    )

    default_channel = (
        source[
            "channel_key"
        ]
        if source
        else "default"
    )

    start = (
        (page - 1)
        * page_size
    )

    sync_cache = load_source_sync_cache(url)
    sv_all = (
        load_cached_videos(source["id"], limit=5000)
        if source
        else []
    )
    sync_videos = list((sync_cache or {}).get("videos", []))
    all_cached = (
        merge_videos(sync_videos, sv_all)
        if len(sync_videos) >= len(sv_all)
        else merge_videos(sv_all, sync_videos)
    )
    for video in all_cached:
        video["channel_key"] = default_channel
        video.setdefault("platform", platform)

    cached_count = max(
        count_cached_videos(source["id"]) if source else 0,
        len(all_cached),
    )

    remote_total_is_exact = bool(
        isinstance(sync_cache, dict)
        and sync_cache.get("total_is_exact")
        and sync_cache.get("total") is not None
    )
    try:
        remote_total = (
            int(sync_cache.get("total"))
            if remote_total_is_exact
            else None
        )
    except (TypeError, ValueError):
        remote_total = None
        remote_total_is_exact = False

    sv_page = (
        load_cached_videos(
            source["id"],
            limit=page_size,
            offset=start,
        )
        if source
        else []
    )
    sync_slice = all_cached[start : start + page_size]
    candidate_slice = sv_page if len(sv_page) >= len(sync_slice) else sync_slice

    cache_has_more = bool(
        (sync_cache or {}).get("has_more", False)
    ) or (start + len(candidate_slice) < cached_count)
    is_known_last_cache_page = (
        remote_total_is_exact
        and remote_total is not None
        and start + len(candidate_slice) >= remote_total
    ) or (
        not cache_has_more
        and 0 < len(candidate_slice) < page_size
    )

    if (
        not body.refresh
        and candidate_slice
        and (len(candidate_slice) == page_size or is_known_last_cache_page)
    ):
        total = remote_total if remote_total_is_exact else None
        has_more = (
            start + len(candidate_slice) < remote_total
            if remote_total_is_exact and remote_total is not None
            else cache_has_more
        )
        for video in candidate_slice:
            video["channel_key"] = default_channel
            video.setdefault("platform", platform)

        enriched = [
            enrich_video(
                video,
                default_channel=default_channel,
            )
            for video in candidate_slice
        ]

        return {
            "page": page,
            "page_size": page_size,
            "videos": enriched,
            "from_cache": True,
            "total": total,
            "total_is_exact": total is not None,
            "has_more": bool(has_more),
            "cached_count": cached_count,
            "warning": None,
            "error_code": None,
            "retry_after_seconds": 0,
            "action_hint": None,
        }

    def _page_stale_fallback(
        *,
        warning: str,
        error_code: str,
        upstream_code: int | None = None,
        requires_auth: bool = False,
        retry_after_seconds: int = 0,
        action_hint: str = "",
        rate_limited: bool = False,
    ):
        if candidate_slice:
            for video in candidate_slice:
                video["channel_key"] = default_channel
                video.setdefault("platform", platform)
            enriched_stale = [
                enrich_video(video, default_channel=default_channel)
                for video in candidate_slice
            ]
            total_val = remote_total if remote_total_is_exact else None
            has_more_val = (
                start + len(candidate_slice) < remote_total
                if remote_total_is_exact and remote_total is not None
                else cache_has_more
            )
            return {
                "page": page,
                "page_size": page_size,
                "videos": enriched_stale,
                "from_cache": True,
                "total": total_val,
                "total_is_exact": total_val is not None,
                "has_more": bool(has_more_val),
                "cached_count": cached_count,
                "warning": warning,
                "error_code": error_code,
                "upstream_code": upstream_code,
                "requires_auth": bool(requires_auth),
                "rate_limited": bool(rate_limited),
                "retry_after_seconds": max(0, int(retry_after_seconds or 0)),
                "action_hint": action_hint,
            }
        return None

    now = time.time()
    rate_limited_until = float((sync_cache or {}).get("rate_limited_until") or 0)
    if rate_limited_until > now:
        retry_after_seconds = max(1, int(math.ceil(rate_limited_until - now)))
        stale_resp = _page_stale_fallback(
            warning=(
                "Bilibili đang tạm giới hạn yêu cầu; đang hiển thị dữ liệu đã cache. "
                f"Thử lại sau khoảng {retry_after_seconds} giây."
            ),
            error_code="BILIBILI_RATE_LIMITED",
            upstream_code=429,
            requires_auth=False,
            retry_after_seconds=retry_after_seconds,
            action_hint="Đợi hết thời gian chờ rồi thử lại.",
            rate_limited=True,
        )
        if stale_resp is not None:
            return stale_resp
        return JSONResponse(
            status_code=429,
            content=_build_source_error_payload(
                detail=(
                    "Bilibili đang tạm giới hạn yêu cầu. "
                    f"Vui lòng thử lại sau khoảng {retry_after_seconds} giây."
                ),
                error_code="BILIBILI_RATE_LIMITED",
                upstream_code=429,
                requires_auth=False,
                retry_after_seconds=retry_after_seconds,
                action_hint="Đợi hết thời gian chờ rồi thử lại.",
                cached_available=bool(all_cached),
                cached_count=cached_count,
            ),
        )

    import requests

    try:

        live_meta = (
            fetch_platform_page_meta(
                platform,
                url,
                page=page,
                limit=page_size,
            )
        )

        live = (
            live_meta.get(
                "videos",
                [],
            )
            or []
        )

        raw_live_total = live_meta.get("total")
        try:
            live_total = int(raw_live_total) if raw_live_total is not None else None
        except (TypeError, ValueError):
            live_total = None

        has_more = (
            live_meta.get(
                "has_more",
                len(live)
                == page_size,
            )
        )

    except BilibiliRateLimited as error:
        previous_failures = int(
            (sync_cache or {}).get("rate_limit_failures") or 0
        )
        failures = min(previous_failures + 1, 4)
        cooldown_seconds = min(
            SOURCE_SYNC_RATE_LIMIT_BASE_SECONDS * (2 ** (failures - 1)),
            SOURCE_SYNC_RATE_LIMIT_MAX_SECONDS,
        )
        rate_limited_until = time.time() + cooldown_seconds
        save_source_sync_cache(
            url,
            platform,
            all_cached,
            total=remote_total if remote_total_is_exact else None,
            total_is_exact=remote_total_is_exact,
            has_more=bool((sync_cache or {}).get("has_more", True)),
            checked_at=time.time(),
            rate_limited_until=rate_limited_until,
            rate_limit_failures=failures,
        )
        err_info = _classify_bilibili_rate_limit(
            error,
            retry_after_seconds=cooldown_seconds,
            has_cache=bool(candidate_slice),
        )
        stale_resp = _page_stale_fallback(
            warning=err_info["detail"],
            error_code=err_info["error_code"],
            upstream_code=err_info["upstream_code"],
            requires_auth=err_info["requires_auth"],
            retry_after_seconds=cooldown_seconds,
            action_hint=err_info["action_hint"],
            rate_limited=True,
        )
        if stale_resp is not None:
            return stale_resp
        return JSONResponse(
            status_code=429,
            content=_build_source_error_payload(
                **err_info,
                cached_available=bool(all_cached),
                cached_count=cached_count,
            ),
        )

    except DouyinUnavailable as error:
        stale_resp = _page_stale_fallback(
            warning="Douyin chưa tải được trang mới; đang hiển thị dữ liệu đã cache.",
            error_code="SOURCE_AUTH_REQUIRED",
            requires_auth=True,
            action_hint="Kiểm tra phiên đăng nhập Douyin rồi thử lại.",
        )
        if stale_resp is not None:
            return stale_resp
        return JSONResponse(
            status_code=503,
            content=_build_source_error_payload(
                detail="Douyin fetch lỗi: " + str(error),
                error_code="SOURCE_AUTH_REQUIRED",
                requires_auth=True,
                action_hint="Kiểm tra phiên đăng nhập Douyin rồi thử lại.",
                cached_available=bool(all_cached),
                cached_count=cached_count,
            ),
        )

    except requests.RequestException as error:
        stale_resp = _page_stale_fallback(
            warning="Lỗi kết nối mạng; đang hiển thị dữ liệu đã cache.",
            error_code="SOURCE_NETWORK_ERROR",
            action_hint="Kiểm tra kết nối Internet rồi thử lại.",
        )
        if stale_resp is not None:
            return stale_resp
        return JSONResponse(
            status_code=503,
            content=_build_source_error_payload(
                detail=f"Không kết nối được tới {platform}: {error}",
                error_code="SOURCE_NETWORK_ERROR",
                action_hint="Kiểm tra kết nối Internet rồi thử lại.",
                cached_available=bool(all_cached),
                cached_count=cached_count,
            ),
        )

    except Exception as error:
        stale_resp = _page_stale_fallback(
            warning="Chưa tải được trang mới; đang hiển thị dữ liệu đã cache.",
            error_code="SOURCE_FETCH_ERROR",
            action_hint="Thử tải lại trang sau.",
        )
        if stale_resp is not None:
            return stale_resp
        return JSONResponse(
            status_code=500,
            content=_build_source_error_payload(
                detail=type(error).__name__ + ": " + str(error),
                error_code="SOURCE_FETCH_ERROR",
                action_hint="Thử tải lại trang sau.",
                cached_available=bool(all_cached),
                cached_count=cached_count,
            ),
        )

    for video in live:
        video["channel_key"] = default_channel
        video.setdefault("platform", platform)

    if source and live:
        cache_live_videos(
            source["id"],
            live,
        )

    merged_sync = (
        merge_videos(live, all_cached)
        if page == 1
        else merge_videos(all_cached, live)
    )
    if live_total is not None:
        eff_total = live_total
        eff_total_is_exact = True
    else:
        eff_total = remote_total
        eff_total_is_exact = remote_total_is_exact

    eff_has_more = bool(has_more)
    if eff_total_is_exact and eff_total is not None:
        eff_has_more = bool(live) and (start + len(live) < eff_total)

    save_source_sync_cache(
        url,
        platform,
        merged_sync,
        total=eff_total,
        total_is_exact=eff_total_is_exact,
        has_more=eff_has_more,
        checked_at=time.time(),
        rate_limited_until=0,
        rate_limit_failures=0,
    )

    new_cached_count = max(
        count_cached_videos(source["id"]) if source else 0,
        len(merged_sync),
    )

    enriched = [
        enrich_video(
            video,
            default_channel=default_channel,
        )
        for video in live
    ]

    return {
        "page": page,
        "page_size": page_size,
        "videos": enriched,
        "from_cache": False,
        "total": eff_total,
        "total_is_exact": eff_total_is_exact,
        "has_more": eff_has_more,
        "cached_count": new_cached_count,
        "warning": None,
        "error_code": None,
        "retry_after_seconds": 0,
        "action_hint": None,
    }


def api_videos_search(
    body: SourceSearchRequest,
    *,
    user_id: int = 0,
):
    from services.library_db import library_meta, local_video_states
    from services.video_urls import is_safe_public_url

    url = body.url.strip()
    platform = detect_platform(url)

    if platform == "unknown" or not is_safe_public_url(url):
        return JSONResponse(
            status_code=400,
            content=_build_source_error_payload(
                detail="Link tìm kiếm không hợp lệ hoặc không phải địa chỉ công khai.",
                error_code="INVALID_SOURCE_URL",
                action_hint="Kiểm tra lại đường dẫn kênh công khai rồi thử lại.",
                cached_available=False,
                cached_count=0,
            ),
        )

    source = find_source_by_profile(url)
    default_channel = source["channel_key"] if source else "default"
    sync_cache = load_source_sync_cache(url)
    sv_all = load_cached_videos(source["id"], limit=5000) if source else []
    sync_videos = list((sync_cache or {}).get("videos", []))
    client_videos = _normalize_known_videos(
        body.known_videos,
        platform=platform,
        default_channel=default_channel,
        limit=2000,
    )

    merged = merge_videos(
        sv_all,
        merge_videos(sync_videos, client_videos),
    )
    for video in merged:
        video["channel_key"] = default_channel
        video.setdefault("platform", platform)

    enriched = [
        enrich_video(video, default_channel=default_channel)
        for video in merged
    ]

    if enriched:
        specs = [
            (item["video_id"], item.get("channel_key") or default_channel)
            for item in enriched
        ]
        try:
            states = local_video_states(specs)
        except Exception:
            states = {}
        try:
            meta_map = library_meta(
                user_id,
                [item["video_id"] for item in enriched],
            )
        except Exception:
            meta_map = {}

        for item in enriched:
            vid = item["video_id"]
            st = states.get(vid, {})
            item["downloaded"] = bool(
                item.get("downloaded") or st.get("downloaded")
            )
            item["has_subtitle_result"] = bool(
                item.get("has_subtitle_result") or st.get("has_subtitle_result")
            )
            item["has_voice_result"] = bool(
                item.get("has_voice_result") or st.get("has_voice_result")
            )
            item["processing"] = bool(
                item.get("processing") or st.get("processing")
            )
            if st.get("db_status"):
                item["db_status"] = st["db_status"]
            else:
                item.setdefault("db_status", "new")
            meta = meta_map.get(vid, {})
            item["favorite"] = bool(
                meta.get("favorite") or item.get("favorite")
            )
            if "collection_ids" in meta:
                item["collection_ids"] = meta["collection_ids"]

    series_key = str(body.series_key or "").strip()
    query_text = str(body.q or "").strip().casefold()
    status_filter = str(body.status or "all").strip().lower()

    indexed_matches: list[tuple[int, dict[str, Any]]] = []
    for idx, item in enumerate(enriched):
        if series_key and item.get("series_key") != series_key:
            continue
        if query_text:
            haystack = " ".join(
                str(val or "")
                for val in (
                    item.get("title"),
                    item.get("video_id"),
                    item.get("series_label"),
                    item.get("series_name"),
                    item.get("author_name"),
                    item.get("uploader"),
                    item.get("author"),
                    item.get("channel"),
                    item.get("channel_key"),
                )
            ).casefold()
            if query_text not in haystack:
                continue

        if status_filter != "all":
            if status_filter == "not_downloaded" and item.get("downloaded"):
                continue
            elif status_filter == "downloaded" and not item.get("downloaded"):
                continue
            elif status_filter == "processing" and not item.get("processing"):
                continue
            elif status_filter == "subtitle" and not item.get("has_subtitle_result"):
                continue
            elif status_filter == "voiceover" and not item.get("has_voice_result"):
                continue
            elif (
                status_filter == "failed"
                and str(item.get("db_status") or "").lower() != "failed"
            ):
                continue
            elif status_filter == "favorite" and not item.get("favorite"):
                continue

        indexed_matches.append((idx, item))

    sort_mode = str(body.sort or "new").strip().lower()
    if sort_mode in {"view", "views"}:
        indexed_matches.sort(
            key=lambda pair: (-int(pair[1].get("play_count") or 0), pair[0])
        )
    else:
        indexed_matches.sort(
            key=lambda pair: str(pair[1].get("published_at") or ""),
            reverse=True,
        )

    page_size = max(1, min(int(body.page_size or 10), 50))
    matched_total = len(indexed_matches)
    total_pages = max(1, math.ceil(matched_total / page_size))
    requested_page = max(1, int(body.page or 1))
    clamped_page = max(1, min(requested_page, total_pages))
    start = (clamped_page - 1) * page_size
    page_videos = [
        pair[1] for pair in indexed_matches[start : start + page_size]
    ]

    cached_count = len(enriched)
    total_is_exact = bool(
        isinstance(sync_cache, dict)
        and sync_cache.get("total_is_exact")
        and sync_cache.get("total") is not None
    )
    try:
        total = (
            int(sync_cache["total"])
            if total_is_exact
            else None
        )
    except (TypeError, ValueError):
        total = None
        total_is_exact = False

    has_more = bool((sync_cache or {}).get("has_more", False))
    if total_is_exact and total is not None and cached_count < total:
        has_more = True
    unfetched_count = (
        max(0, total - cached_count)
        if (total_is_exact and total is not None)
        else 0
    )

    return {
        "platform": platform,
        "videos": page_videos,
        "page": clamped_page,
        "page_size": page_size,
        "matched_total": matched_total,
        "total_pages": total_pages,
        "cached_count": cached_count,
        "total": total,
        "total_is_exact": total_is_exact,
        "has_more": has_more,
        "search_scope": "cached",
        "unfetched_count": unfetched_count,
    }


@app.post(
    "/api/videos/search",
)
def api_videos_search_route(
    body: SourceSearchRequest,
    request: Request,
):
    user = getattr(getattr(request, "state", None), "user", None)
    user_id = (
        int(user["id"])
        if isinstance(user, dict) and user.get("id") is not None
        else 0
    )
    return api_videos_search(body, user_id=user_id)


# =========================================================
# DOWNLOAD ORIGINAL
# =========================================================

@app.post(
    "/api/download",
)
def api_download(
    body: DownloadRequest,
    local_only: bool = False,
):

    video_id = (
        validate_video_id(
            body.video_id
        )
    )

    from services.video_urls import is_safe_public_url
    platform = (
        detect_platform(
            body.url
        )
    )

    if platform == "unknown" or not is_safe_public_url(body.url):
        raise HTTPException(
            status_code=400,
            detail=(
                "Link download không hợp lệ hoặc không phải địa chỉ công khai."
            ),
        )

    folder = (
        DOWNLOAD_ROOT
        / video_id
    )

    try:
        folder.mkdir(
            parents=True,
            exist_ok=True,
        )
    except OSError as error:
        if is_disk_full_error(error):
            raise HTTPException(
                status_code=507,
                detail="Ổ lưu dữ liệu đã đầy. Hãy giải phóng dung lượng rồi tải lại.",
            ) from error
        raise

    def download_response(path: Path, downloaded: bool):
        if local_only:
            return {
                "ok": True,
                "video_id": video_id,
                "downloaded": downloaded,
                "already_downloaded": not downloaded,
            }
        return FileResponse(
            path=str(path),
            media_type="video/mp4",
            filename=f"{video_id}_source.mp4",
        )

    existing = (
        find_valid_downloaded_video(
            folder
        )
    )

    if existing:

        register_downloaded_source(
            video_id,
            existing,
        )
        invalidate_library_scan_cache("downloads")

        return download_response(existing, downloaded=False)

    output_template = str(folder / "source.pending.%(ext)s")
    downloaded_now = False

    try:
        with tracked_download(), download_video_lock(video_id):
            # A per-video lock covers the check and the staging file. Other
            # videos still use the configured DOWNLOAD_SLOTS concurrency.
            existing = find_valid_downloaded_video(folder)
            if not existing:
                with DOWNLOAD_SLOTS:
                    # Recheck after waiting for a global slot. This also
                    # handles a source completed by an older engine request.
                    existing = find_valid_downloaded_video(folder)
                    if not existing:
                        # Remove corrupt finalized/empty stubs while keeping .part/.ytdl
                        # download sessions intact so multi-hour downloads resume cleanly.
                        for stale in folder.glob("source.pending.*"):
                            if not stale.is_file():
                                continue
                            if stale.name.endswith((".part", ".ytdl")) and stale.stat().st_size > 0:
                                continue
                            if stale.suffix.lower() in {".mp4", ".mkv", ".webm", ".mov"} and media_file_ok(stale):
                                finalize_staged_download(folder)
                                existing = find_valid_downloaded_video(folder)
                                break
                            stale.unlink(missing_ok=True)
                            stale.with_name(f".{stale.name}.probe.json").unlink(missing_ok=True)
                    if not existing:
                        for suffix in (".mp4", ".mkv", ".webm", ".mov"):
                            invalid = folder / f"source{suffix}"
                            if invalid.exists() and not media_file_ok(invalid):
                                invalid.unlink(missing_ok=True)
                                invalid.with_name(f".{invalid.name}.probe.json").unlink(missing_ok=True)
                        ensure_download_space(folder)
                        if platform == "bilibili":
                            ensure_download_space(Path(tempfile.gettempdir()))
                        try:
                            run_platform_download(
                                body.url,
                                output_template,
                                platform,
                            )
                            finalize_staged_download(folder)
                            downloaded_now = True
                        finally:
                            # Remove staging files once finalized or empty; keep non-empty
                            # .part/.ytdl artifacts so an interrupted download session resumes.
                            for staged in folder.glob("source.pending.*"):
                                if not staged.is_file():
                                    continue
                                keep_partial = (
                                    not downloaded_now
                                    and staged.name.endswith((".part", ".ytdl"))
                                    and staged.stat().st_size > 0
                                )
                                if keep_partial:
                                    continue
                                try:
                                    staged.unlink(missing_ok=True)
                                    staged.with_name(
                                        f".{staged.name}.probe.json"
                                    ).unlink(missing_ok=True)
                                except OSError:
                                    pass

    except Exception as error:

        if is_disk_full_error(error):
            detail = (
                str(error)
                if isinstance(error, DownloadStorageError)
                else (
                    "Ổ đĩa đã đầy khi tải video. Hãy giải phóng dung lượng "
                    "trên ổ lưu dữ liệu và ổ tạm của Windows rồi thử lại."
                )
            )
            raise HTTPException(status_code=507, detail=detail) from error

        if isinstance(error, SourceDownloadError):
            raise HTTPException(status_code=error.status_code, detail=str(error)) from error

        raise HTTPException(
            status_code=500,
            detail=(
                type(error).__name__
                + ": "
                + str(error)
            ),
        )

    video_path = (
        find_valid_downloaded_video(
            folder
        )
    )

    if not video_path:

        raise HTTPException(
            status_code=500,
            detail=(
                "Download xong "
                "nhung khong tim thay "
                "source video."
            ),
        )

    register_downloaded_source(
        video_id,
        video_path,
    )
    invalidate_library_scan_cache("downloads")

    return download_response(video_path, downloaded=downloaded_now)


# =========================================================
# PROCESS
# =========================================================

@app.post(
    "/api/process",
)
def api_process(
    body: ProcessRequest,
    request: Request,
):

    if not getattr(sys, "frozen", False) and not PIPELINE_FILE.exists():

        raise HTTPException(
            status_code=500,
            detail=(
                "Không tìm thấy "
                "app/pipeline.py"
            ),
        )

    video_id = (
        validate_video_id(
            body.video_id
        )
    )

    channel = (
        validate_channel(
            body.channel
        )
    )

    mode = (
        body.mode
    )

    try:
        minimum_free = max(
            256 * 1024 * 1024,
            int(os.getenv("REUP_MIN_FREE_DISK_BYTES", str(2 * 1024**3))),
        )
    except (TypeError, ValueError):
        minimum_free = 2 * 1024**3
    free_space = shutil.disk_usage(get_runtime_root()).free
    if free_space < minimum_free:
        raise HTTPException(
            status_code=507,
            detail=(
                "Không đủ dung lượng trống để xử lý video. "
                f"Cần tối thiểu {minimum_free // (1024**2)} MB."
            ),
        )

    with PROCESS_LOCK:

        for state in (
            PROCESS_STATE.values()
        ):

            if (
                state.get(
                    "video_id"
                )
                == video_id
                and state.get(
                    "status"
                )
                in {
                    "queued",
                    "processing",
                }
            ):

                raise HTTPException(
                    status_code=409,
                    detail=(
                        "Video này đang "
                        "được xử lý."
                    ),
                )

    key = (
        process_key(
            channel,
            video_id,
            mode,
        )
    )

    source_path = (
        local_source_for_process(
            channel,
            video_id,
        )
    )

    job_settings = body.model_dump(exclude_none=True, exclude={"billing_token"})
    try:
        db_job = create_job(
            platform_video_id=video_id,
            channel_key=channel,
            mode=mode,
            created_by=request.state.user["id"],
            source_path=(
                source_path
                if source_path and file_ok(source_path)
                else None
            ),
            config=job_settings,
            request_url=body.url,
        )
    except ActiveJobExists as error:
        raise HTTPException(
            status_code=409,
            detail={
                "message": "Video này đang được xử lý.",
                "job": error.job,
            },
        ) from error

    db_job_id = (
        db_job[
            "id"
        ]
    )

    # progress.json belongs to the previous execution of this video. Leaving
    # it in place makes a freshly queued job briefly report 100%/completed.
    stale_progress = job_dir_for(channel, video_id) / "progress.json"
    try:
        stale_progress.unlink(missing_ok=True)
    except OSError:
        pass

    update_source_video_state(
        platform_video_id=
            video_id,
        status=
            "queued",
        job_id=
            db_job_id,
    )

    with PROCESS_LOCK:

        PROCESS_STATE[
            key
        ] = {
            "status":
                "queued",

            "stage":
                "queued",

            "percent":
                0,

            "message":
                "Đã vào hàng đợi.",

            "mode":
                mode,

            "channel":
                channel,

            "video_id":
                video_id,

            "db_job_id":
                db_job_id,
        }

    thread = (
        threading.Thread(
            target=
                pipeline_worker,

            kwargs={
                "video_url":
                    body.url,

                "video_id":
                    video_id,

                "channel":
                    channel,

                "mode":
                    mode,

                "db_job_id":
                    db_job_id,

                "settings":
                    job_settings,
                "billing_token":
                    body.billing_token,
            },

            daemon=True,
        )
    )

    thread.start()

    return {
        "ok":
            True,

        "status":
            "queued",

        "video_id":
            video_id,

        "channel":
            channel,

        "mode":
            mode,

        "job_id":
            db_job_id,

        "uses_downloaded_source":
            (
                local_source_for_process(
                    channel,
                    video_id,
                )
                is not None
            ),
    }


def _output_edit_snapshot(video_id: str, channel: str, mode: str) -> dict:
    """Read only the local artifacts required to revise a finished output."""
    video_id = validate_video_id(video_id)
    channel = validate_channel(channel)
    if mode not in {"subtitle", "voiceover"}:
        raise HTTPException(status_code=400, detail="Mode không hợp lệ.")

    output = find_result_file(channel, video_id, mode)
    if not output:
        raise HTTPException(status_code=404, detail="Chưa có thành phẩm để chỉnh sửa.")

    previous = latest_completed_job(
        platform_video_id=video_id,
        channel_key=channel,
        mode=mode,
    ) or {}
    region_data = read_json_file(job_dir_for(channel, video_id) / "subtitle_region.json") or {}
    blur = (
        region_data.get("blur")
        if isinstance(region_data, dict) and region_data.get("blur_enabled") is not False
        else None
    )
    config = previous.get("config") if isinstance(previous, dict) else {}
    config = config if isinstance(config, dict) else {}
    from services.output_subtitles import read_cues
    try:
        subtitles = read_cues(job_dir_for(channel, video_id) / "vietnamese.srt")
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    return {
        "video_id": video_id,
        "channel": channel,
        "mode": mode,
        "blur_region": blur if isinstance(blur, dict) else None,
        "blur_intervals": [
            item for item in (config.get("blur_intervals") or []) if isinstance(item, dict)
        ],
        "voice": config.get("voice") or "Trúc Ly",
        "tts_speed": float(config.get("tts_speed") or 1.00),
        "source_ready": bool(local_source_for_process(channel, video_id)),
        "can_rerender": bool(previous),
        "subtitles": subtitles,
        "subtitle_edit_supported": True,
    }


@app.get("/api/outputs/{video_id}/edit")
def api_output_edit(video_id: str, channel: str = "default", mode: str = "subtitle"):
    return _output_edit_snapshot(video_id, channel, mode)


@app.post("/api/outputs/{video_id}/rerender")
def api_output_rerender(video_id: str, body: RenderEditRequest, request: Request):
    """Queue an output-only revision without download, AI, or TTS stages."""
    snapshot = _output_edit_snapshot(video_id, body.channel, body.mode)
    if not snapshot["source_ready"]:
        raise HTTPException(status_code=409, detail="Không tìm thấy video nguồn local để xuất lại.")
    if not snapshot["can_rerender"]:
        raise HTTPException(status_code=409, detail="Thiếu cấu hình của lần xuất trước; hãy xử lý lại video từ Nguồn video.")

    previous = latest_completed_job(
        platform_video_id=snapshot["video_id"],
        channel_key=snapshot["channel"],
        mode=snapshot["mode"],
    )
    previous_config = dict((previous or {}).get("config") or {})
    previous_config.pop("revised_subtitles", None)
    previous_config.pop("regenerate_voice", None)
    # Never carry browser uploads into a revision request. Existing local
    # assets are retained by the renderer; no file content goes through web.
    previous_config.pop("logo_data", None)
    previous_config.pop("music_data", None)
    previous_config.pop("music_url", None)
    # Reuse an already-downloaded local music track if the previous render
    # had one. Its path is derived locally rather than supplied by the browser.
    previous_music = next(
        (path for path in job_dir_for(snapshot["channel"], snapshot["video_id"]).glob("background_*") if file_ok(path)),
        None,
    )
    if previous_music:
        previous_config["rerender_music_path"] = str(previous_music)
    previous_config.update({
        "url": (previous or {}).get("request_url") or (
            f"https://www.bilibili.com/video/{snapshot['video_id']}/"
            if snapshot["video_id"].startswith("BV")
            else f"https://www.douyin.com/video/{snapshot['video_id']}"
        ),
        "video_id": snapshot["video_id"],
        "channel": snapshot["channel"],
        "mode": snapshot["mode"],
        "render_only": True,
        "preview_seconds": None,
    })
    # A missing main region deliberately means no main blur; empty intervals
    # deliberately remove prior custom regions. This makes revisions precise.
    if "blur_region" in body.model_fields_set:
        previous_config["blur_region"] = body.blur_region
        previous_config["blur_preset"] = None
        previous_config["disable_main_blur"] = body.blur_region is None
    if "blur_intervals" in body.model_fields_set:
        previous_config["blur_intervals"] = body.blur_intervals
        previous_config["custom_blur_region"] = None
    voice_changed = False
    if body.subtitles is not None:
        from services.output_subtitles import validate_cues
        try:
            subtitles = validate_cues([line.model_dump(exclude_none=True) for line in body.subtitles])
        except ValueError as error:
            raise HTTPException(status_code=422, detail=str(error)) from error
        if subtitles != snapshot["subtitles"]:
            previous_config["revised_subtitles"] = subtitles
            voice_changed = snapshot["mode"] == "voiceover"
    if "voice" in body.model_fields_set:
        if snapshot["mode"] != "voiceover":
            previous_config["mode"] = "voiceover"
            previous_config.setdefault("original_volume", 1.0)
            previous_config.setdefault("voice_volume", 1.0)
        previous_config["voice"] = (body.voice or "Trúc Ly").strip() or "Trúc Ly"
        voice_changed = True
    if "tts_speed" in body.model_fields_set:
        if snapshot["mode"] != "voiceover":
            previous_config["mode"] = "voiceover"
            previous_config.setdefault("original_volume", 1.0)
            previous_config.setdefault("voice_volume", 1.0)
        speed = float(body.tts_speed or 0)
        if not 0.5 <= speed <= 1.6:
            raise HTTPException(status_code=400, detail="Tốc độ giọng phải từ 0.50x đến 1.60x.")
        previous_config["tts_speed"] = speed
        voice_changed = True
    if voice_changed:
        previous_config["regenerate_voice"] = True

    return api_process(ProcessRequest(**previous_config), request)


@app.post(
    "/api/process/{video_id}/stop",
)
def api_process_stop(
    video_id: str,
    channel: str =
        "default",
    mode: str =
        "subtitle",
):

    video_id = (
        validate_video_id(
            video_id
        )
    )

    channel = (
        validate_channel(
            channel
        )
    )

    raw_mode = str(mode or "").strip().lower()
    if raw_mode in {"", "auto", "both"}:
        preferred_modes = {"subtitle", "voiceover"}
    elif raw_mode in {"subtitle", "voiceover"}:
        preferred_modes = {raw_mode}
    else:
        raise HTTPException(
            status_code=400,
            detail="Mode không hợp lệ.",
        )

    terminal_statuses = {"completed", "failed", "cancelled"}
    exact_key = process_key(channel, video_id, raw_mode) if raw_mode in {"subtitle", "voiceover"} else None

    targets: list[tuple[str, dict]] = []
    finished_match: tuple[str, dict] | None = None

    with PROCESS_LOCK:
        exact_state = PROCESS_STATE.get(exact_key) if exact_key else None
        if exact_state and exact_state.get("status") not in terminal_statuses:
            targets.append((exact_key, exact_state))
        else:
            # Fallback: find ANY active job for this video_id (handles channel/mode mismatch from queue/cards)
            scored: list[tuple[int, str, dict]] = []
            for k, st in PROCESS_STATE.items():
                if not isinstance(st, dict):
                    continue
                if str(st.get("video_id") or "") != video_id:
                    continue
                st_status = str(st.get("status") or "")
                if st_status in terminal_statuses:
                    if finished_match is None or k == exact_key:
                        finished_match = (k, st)
                    continue
                score = 0
                if str(st.get("channel") or "") == channel:
                    score += 2
                if str(st.get("mode") or "") in preferred_modes:
                    score += 3
                scored.append((score, k, st))
            scored.sort(key=lambda item: item[0], reverse=True)
            if raw_mode in {"", "auto", "both"}:
                targets = [(k, st) for _, k, st in scored]
            elif scored:
                targets = [(scored[0][1], scored[0][2])]

        if not targets:
            if exact_state and exact_state.get("status") in terminal_statuses:
                return {
                    "ok": True,
                    "status": exact_state.get("status"),
                    "already_finished": True,
                    "video_id": video_id,
                    "channel": exact_state.get("channel", channel),
                    "mode": exact_state.get("mode", raw_mode or "subtitle"),
                }
            if finished_match is not None:
                _, f_st = finished_match
                return {
                    "ok": True,
                    "status": f_st.get("status"),
                    "already_finished": True,
                    "video_id": video_id,
                    "channel": f_st.get("channel", channel),
                    "mode": f_st.get("mode", raw_mode or "subtitle"),
                }

        stop_actions: list[tuple[str, str, str, object, object, object, int]] = []
        for t_key, st in targets:
            st["cancel_requested"] = True
            st["status"] = "stopping"
            st["stage"] = "stopping"
            st["message"] = "Đang dừng tiến trình..."
            stop_actions.append((
                t_key,
                str(st.get("channel") or channel),
                str(st.get("mode") or (raw_mode if raw_mode in {"subtitle", "voiceover"} else "subtitle")),
                st.get("process"),
                st.get("pid"),
                st.get("db_job_id"),
                int(float(st.get("percent") or 0)),
            ))

    if not stop_actions:
        # Check for stale running progress.json on disk (e.g. orphaned job after crash)
        candidate_channels = [channel]
        channels_root = get_channels_dir()
        if channels_root.is_dir():
            for ch_dir in channels_root.iterdir():
                if ch_dir.is_dir() and ch_dir.name not in candidate_channels:
                    if (ch_dir / "jobs" / video_id / "progress.json").is_file():
                        candidate_channels.append(ch_dir.name)
        for ch_name in candidate_channels:
            prog = read_json_file(job_dir_for(ch_name, video_id) / "progress.json")
            if isinstance(prog, dict) and str(prog.get("status") or "").lower() in {
                "running", "processing", "starting", "queued", "stopping"
            }:
                stale_mode = str(prog.get("mode") or (raw_mode if raw_mode in {"subtitle", "voiceover"} else "subtitle"))
                _write_cancelled_job_files(
                    channel=ch_name,
                    video_id=video_id,
                    mode=stale_mode,
                    percent=prog.get("percent", 0),
                )
                return {
                    "ok": True,
                    "status": "cancelled",
                    "already_finished": True,
                    "video_id": video_id,
                    "channel": ch_name,
                    "mode": stale_mode,
                }
        raise HTTPException(
            status_code=404,
            detail="Không tìm thấy tiến trình đang chạy.",
        )

    for t_key, t_channel, t_mode, process, pid, db_job_id, pct in stop_actions:
        if db_job_id:
            try:
                update_job_progress(
                    int(db_job_id),
                    status="stopping",
                    stage="stopping",
                    progress=pct,
                )
            except Exception:
                pass
        terminate_process_tree(process=process, pid=pid)
        _write_cancelled_job_files(
            channel=t_channel,
            video_id=video_id,
            mode=t_mode,
            percent=pct,
        )

    _, primary_channel, primary_mode, _, _, _, _ = stop_actions[0]
    return {
        "ok": True,
        "status": "stopping",
        "video_id": video_id,
        "channel": primary_channel,
        "mode": primary_mode,
    }


@app.get(
    "/api/process/{video_id}",
)
def api_process_status(
    video_id: str,
    channel: str =
        "default",
    mode: str =
        "subtitle",
):

    video_id = (
        validate_video_id(
            video_id
        )
    )

    channel = (
        validate_channel(
            channel
        )
    )

    if (
        mode
        not in {
            "subtitle",
            "voiceover",
        }
    ):

        raise HTTPException(
            status_code=400,
            detail=(
                "Mode không hợp lệ."
            ),
        )

    key = (
        process_key(
            channel,
            video_id,
            mode,
        )
    )

    job_dir = (
        job_dir_for(
            channel,
            video_id,
        )
    )

    progress = (
        read_json_file(
            job_dir
            / "progress.json"
        )
    )

    with PROCESS_LOCK:

        memory = dict(
            PROCESS_STATE.get(
                key,
                {},
            )
        )

    if progress:

        status = (
            progress.get(
                "status",
                memory.get(
                    "status",
                    "processing",
                ),
            )
        )

        stage = (
            progress.get(
                "stage",
                memory.get(
                    "stage",
                    "processing",
                ),
            )
        )

        percent = (
            progress.get(
                "percent",
                memory.get(
                    "percent",
                    0,
                ),
            )
        )

        message = (
            progress.get(
                "message",
                memory.get(
                    "message",
                    "",
                ),
            )
        )

    else:

        status = (
            memory.get(
                "status",
                "idle",
            )
        )

        stage = (
            memory.get(
                "stage",
                "idle",
            )
        )

        percent = (
            memory.get(
                "percent",
                0,
            )
        )

        message = (
            memory.get(
                "message",
                (
                    "Chưa có "
                    "tiến trình."
                ),
            )
        )

    if (
        memory.get(
            "status"
        )
        in {
            "completed",
            "failed",
            "stopping",
            "cancelled",
        }
    ):

        status = (
            memory[
                "status"
            ]
        )

        stage = (
            memory.get(
                "stage",
                stage,
            )
        )

        percent = (
            memory.get(
                "percent",
                percent,
            )
        )

        message = (
            memory.get(
                "message",
                message,
            )
        )

    log_path = (
        job_dir
        / f"web_{mode}.log"
    )

    result_file = (
        find_result_file(
            channel,
            video_id,
            mode,
        )
    )

    artifact_info = read_json_file(job_dir / "job.json") or {}
    output_format = "srt" if artifact_info.get("output_format") == "srt" and mode == "subtitle" else "video"
    if output_format == "srt":
        subtitle_result = job_dir / "final_sub.srt"
        result_file = subtitle_result if file_ok(subtitle_result) else None

    return {
        "output_format": output_format,
        "video_id":
            video_id,

        "channel":
            channel,

        "mode":
            mode,

        "status":
            status,

        "stage":
            stage,

        "percent":
            percent,

        "message":
            message,

        "result_ready":
            (
                result_file
                is not None
            ),

        "log_tail":
            read_log_tail(
                log_path,
                line_count=10,
            ),
    }


# =========================================================
# RESULT DOWNLOAD + STREAM
# =========================================================

@app.get(
    "/api/result/{video_id}",
)
def api_result(
    video_id: str,
    channel: str =
        "default",
    mode: str =
        "subtitle",
    output_format: str = "video",
):

    video_id = (
        validate_video_id(
            video_id
        )
    )

    channel = (
        validate_channel(
            channel
        )
    )

    if (
        mode
        not in {
            "subtitle",
            "voiceover",
        }
    ):

        raise HTTPException(
            status_code=400,
            detail=(
                "Mode không hợp lệ."
            ),
        )

    result_file = (
        find_result_file(
            channel,
            video_id,
            mode,
        )
    )

    if output_format not in {"video", "srt", "txt", "script"}:
        raise HTTPException(status_code=400, detail="Định dạng kết quả không hợp lệ.")
    if output_format in {"srt", "txt", "script"}:
        jdir = job_dir_for(channel, video_id)
        srt_file = jdir / "final_sub.srt"
        txt_file = jdir / "final_sub.txt"
        script_file = jdir / "final_sub_script.srt"
        vi_p = jdir / "vietnamese.srt"
        zh_p = jdir / "chinese.srt"
        job_meta = read_json_file(jdir / "job.json") or {}
        srt_mode = str(job_meta.get("srt_language_mode") or "bilingual").strip().lower()
        video_title_meta = str(job_meta.get("title") or "")
        if output_format == "script":
            if file_ok(vi_p) or file_ok(zh_p):
                try:
                    from services.subtitle_export import export_subtitle_file
                    src_p = vi_p if file_ok(vi_p) else zh_p
                    export_subtitle_file(
                        src_p,
                        jdir,
                        bilingual_source=zh_p if file_ok(zh_p) else None,
                        srt_mode="script",
                        video_title=video_title_meta,
                        output_stem="final_sub_script",
                    )
                except Exception:
                    pass
            result_file = script_file if file_ok(script_file) else (srt_file if file_ok(srt_file) else (vi_p if file_ok(vi_p) else None))
        else:
            needs_export = (not file_ok(srt_file)) or (not file_ok(txt_file))
            if not needs_export and srt_mode == "bilingual" and file_ok(zh_p) and file_ok(vi_p):
                try:
                    from services.subtitle_export import _parse_srt_blocks
                    zh_blocks = _parse_srt_blocks(zh_p.read_text(encoding="utf-8-sig"))
                    cur_blocks = _parse_srt_blocks(srt_file.read_text(encoding="utf-8-sig"))
                    if zh_blocks and cur_blocks and zh_blocks[0]["text"] not in cur_blocks[0]["text"]:
                        needs_export = True
                except Exception:
                    needs_export = True
            if needs_export and (file_ok(vi_p) or file_ok(zh_p)):
                try:
                    from services.subtitle_export import export_subtitle_file
                    src_p = vi_p if file_ok(vi_p) else zh_p
                    export_subtitle_file(
                        src_p,
                        jdir,
                        bilingual_source=zh_p if file_ok(zh_p) else None,
                        srt_mode=srt_mode,
                        video_title=video_title_meta,
                    )
                except Exception:
                    pass
            result_file = (
                (srt_file if file_ok(srt_file) else (vi_p if file_ok(vi_p) else (zh_p if file_ok(zh_p) else None)))
                if output_format == "srt"
                else (txt_file if file_ok(txt_file) else None)
            )

    if not result_file:

        raise HTTPException(
            status_code=404,
            detail=(
                "Chưa có video "
                "kết quả."
            ),
        )

    filename = (
        f"{video_id}_vietsub.mp4"
        if mode == "subtitle"
        else (
            f"{video_id}"
            "_vietsub_voice.mp4"
        )
    )

    if output_format == "srt":
        filename = f"{video_id}_vi.srt"
    elif output_format == "script":
        filename = f"{video_id}_chu_ngu.srt"
    elif output_format == "txt":
        filename = f"{video_id}_text.txt"

    return FileResponse(
        path=str(
            result_file
        ),
        media_type=
            "text/plain; charset=utf-8" if output_format in {"srt", "txt", "script"} else "video/mp4",
        filename=
            filename,
        headers={
            "Cache-Control": "no-store, no-cache, must-revalidate",
        },
    )


@app.get(
    "/api/stream/{video_id}",
)
def api_stream(
    video_id: str,
    channel: str =
        "default",
    mode: str =
        "subtitle",
):

    video_id = (
        validate_video_id(
            video_id
        )
    )

    channel = (
        validate_channel(
            channel
        )
    )

    if (
        mode
        not in {
            "subtitle",
            "voiceover",
        }
    ):

        raise HTTPException(
            status_code=400,
            detail=(
                "Mode không hợp lệ."
            ),
        )

    result_file = (
        find_result_file(
            channel,
            video_id,
            mode,
        )
    )

    if not result_file:

        raise HTTPException(
            status_code=404,
            detail=(
                "Chưa có video "
                "kết quả."
            ),
        )

    return FileResponse(
        path=str(
            result_file
        ),
        media_type=
            "video/mp4",
        headers={
            "Content-Disposition":
                "inline",
            "Cache-Control":
                "no-store, no-cache, must-revalidate",
        },
    )


class AutoGlossaryExtractRequest(BaseModel):
    video_id: Optional[str] = None
    channel: Optional[str] = "default"
    title: Optional[str] = ""
    transcript_text: Optional[str] = None
    source_language: Optional[str] = "auto"
    target_language: Optional[str] = "vi"
    translation_model: Optional[str] = None
    existing_glossary: Optional[str] = ""


@app.post("/api/glossary/auto-extract")
def api_auto_extract_glossary(req: AutoGlossaryExtractRequest):
    """Auto-detect character names & series terms from dialogue/title and assign Hán Việt names."""
    from services import translator

    subtitles: list[dict[str, Any]] = []
    detected_source = "title"

    if req.transcript_text and req.transcript_text.strip():
        subtitles = [
            {"text": line.strip()}
            for line in req.transcript_text.splitlines()
            if line.strip()
        ]
        detected_source = "transcript"
    elif req.video_id:
        try:
            safe_vid = validate_video_id(req.video_id)
            safe_ch = validate_channel(req.channel or "default")
        except Exception:
            safe_vid = ""
            safe_ch = "default"

        if safe_vid:
            for srt_candidate in (
                job_dir_for(safe_ch, safe_vid) / "chinese.srt",
                JOBS_ROOT / safe_ch / safe_vid / "chinese.srt",
                JOBS_ROOT / safe_vid / "chinese.srt",
            ):
                if srt_candidate.is_file():
                    try:
                        subtitles = translator.read_srt(str(srt_candidate))
                        if subtitles:
                            detected_source = "transcript"
                            break
                    except Exception:
                        pass

            if not subtitles:
                local_video = local_source_for_process(safe_ch, safe_vid)
                if local_video and Path(local_video).is_file():
                    import subprocess
                    import tempfile
                    tmp_wav = Path(tempfile.gettempdir()) / f"reup_glossary_{safe_vid}.wav"
                    try:
                        cmd = [
                            "ffmpeg", "-y", "-i", str(local_video),
                            "-t", "60", "-vn", "-ac", "1", "-ar", "16000",
                            str(tmp_wav),
                        ]
                        res = subprocess.run(cmd, capture_output=True, timeout=45)
                        if res.returncode == 0 and tmp_wav.is_file() and tmp_wav.stat().st_size > 1000:
                            from services import transcriber
                            lang_arg = None if (not req.source_language or req.source_language == "auto") else req.source_language
                            segs = transcriber.transcribe(str(tmp_wav), language=lang_arg)
                            if segs:
                                subtitles = [
                                    {"text": str(s.get("text") or "").strip()}
                                    for s in segs
                                    if isinstance(s, dict) and str(s.get("text") or "").strip()
                                ]
                                if subtitles:
                                    detected_source = "audio_sample"
                    except Exception as exc:
                        print(f"[AUTO GLOSSARY] Quick audio sample skipped: {exc}")
                    finally:
                        try:
                            if tmp_wav.is_file():
                                tmp_wav.unlink()
                        except OSError:
                            pass

    entries = translator.extract_auto_glossary(
        subtitles,
        source_language=req.source_language or "auto",
        target_language=req.target_language or "vi",
        translation_model=req.translation_model,
        title=req.title or "",
        existing_glossary=req.existing_glossary or "",
    )
    merged_text = translator.merge_glossary_entries(req.existing_glossary or "", entries)

    if entries:
        if detected_source == "transcript":
            msg = f"Đã tự nhận diện {len(entries)} tên nhân vật / thuật ngữ Hán Việt từ lời thoại."
        elif detected_source == "audio_sample":
            msg = f"Đã nghe mẫu 60s đầu và nhận diện {len(entries)} tên Hán Việt. Khi chạy xử lý, AI sẽ quét toàn bộ tập."
        else:
            msg = f"Đã nhận diện {len(entries)} tên Hán Việt từ tiêu đề. Khi bấm Xử lý video, AI sẽ tự quét toàn bộ lời thoại."
    else:
        msg = "Chưa tìm thấy tên riêng mới trong mẫu hiện tại — khi bấm Xử lý video, AI vẫn sẽ tự quét toàn bộ lời thoại để đặt tên Hán Việt."

    return {
        "entries": entries,
        "glossary_text": merged_text,
        "count": len(entries),
        "source": detected_source,
        "message": msg,
    }


# =========================================================
# V12.2 STARTUP RECOVERY + FILE INDEX
# =========================================================

@app.on_event(
    "startup"
)
def v12_2_startup():

    try:
        interrupted = (
            recover_interrupted_jobs()
        )

        if interrupted:
            print(
                "[V12.2] recovered interrupted jobs:",
                interrupted,
            )

    except Exception as error:
        print(
            "[V12.2] recover warning:",
            error,
        )

    try:
        sync_existing_files_to_db()

        print(
            "[V12.2] video_files sync: OK"
        )

    except Exception as error:
        print(
            "[V12.2] file sync warning:",
            error,
        )


# =========================================================
# RUN
# =========================================================

if __name__ == "__main__":

    import uvicorn

    print()
    print(
        "=================================="
    )
    print(
        "REUP AI DASHBOARD V12.2"
    )
    print(
        "=================================="
    )
    print(
        "http://127.0.0.1:8000"
    )
    print(
        "=================================="
    )
    print()

    uvicorn.run(
        app,
        host="127.0.0.1",
        port=8000,
        log_level="info",
    )
