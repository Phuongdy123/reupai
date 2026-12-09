"""Resource-conscious settings shared by the web and CLI download paths."""

import os
from pathlib import Path

from dotenv import load_dotenv


PROJECT_ROOT = Path(__file__).resolve().parent.parent.parent
load_dotenv(PROJECT_ROOT / ".env")


def _bounded_int(name: str, default: int, *, minimum: int, maximum: int) -> int:
    try:
        value = int(os.getenv(name, str(default)).strip())
    except (TypeError, ValueError):
        value = default
    return max(minimum, min(value, maximum))


def is_stability_mode() -> bool:
    return os.getenv("REUP_STABILITY_MODE", "").strip().lower() in {"1", "true", "yes", "on"}


def ytdlp_performance_args() -> list[str]:
    """Return fast yt-dlp fragment options with an optional chunk override."""
    fragments = (
        _bounded_int("REUP_YTDLP_CONCURRENT_FRAGMENTS", 4, minimum=1, maximum=4)
        if is_stability_mode()
        else _bounded_int(
            "REUP_YTDLP_CONCURRENT_FRAGMENTS",
            6,
            minimum=1,
            maximum=8,
        )
    )
    args = [
        "--concurrent-fragments",
        str(fragments),
        "--retries",
        "6",
        "--fragment-retries",
        "6",
        "--file-access-retries",
        "10",
        "--retry-sleep",
        "http:exp=1:30",
        "--retry-sleep",
        "fragment:exp=1:30",
    ]

    # 10M HTTP chunk size avoids YouTube/Bilibili CDN throttling while keeping resume granular.
    chunk_size = os.getenv("REUP_HTTP_CHUNK_SIZE", "10M").strip()
    if chunk_size.lower() not in {"", "off", "false", "none", "0"}:
        args.extend(["--http-chunk-size", chunk_size])

    return args


def max_parallel_downloads() -> int:
    return _bounded_int(
        "REUP_MAX_PARALLEL_DOWNLOADS",
        1,
        minimum=1,
        maximum=4,
    )


def max_parallel_pipelines() -> int:
    return _bounded_int(
        "REUP_MAX_PARALLEL_PIPELINES",
        1,
        minimum=1,
        maximum=4,
    )
