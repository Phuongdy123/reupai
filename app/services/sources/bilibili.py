import json
import os
import re
import threading
import time
from datetime import datetime, timezone
from urllib.parse import urlparse

import requests


# =========================================================
# CONFIG
# =========================================================

ARCHIVE_API = (
    "https://api.bilibili.com/"
    "x/series/recArchivesByKeywords"
)

DYNAMIC_SPACE_API = (
    "https://api.bilibili.com/"
    "x/polymer/web-dynamic/v1/feed/space"
)

FINGER_SPI_API = "https://api.bilibili.com/x/frontend/finger/spi"

DEFAULT_LIMIT = 10
MAX_LIMIT = 50
TIMEOUT = 12
_COOKIE_TTL_SECONDS = 1800

USER_AGENT = (
    "Mozilla/5.0 "
    "(Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 "
    "(KHTML, like Gecko) "
    "Chrome/131.0.0.0 Safari/537.36"
)

session = requests.Session()

session.headers.update({
    "User-Agent": USER_AGENT,
    "Accept": "application/json,text/plain,*/*",
})

_BILIBILI_CARD_API = "https://api.bilibili.com/x/web-interface/card"
_CHANNEL_NAME_CACHE = {}
_COOKIE_LOCK = threading.Lock()
_COOKIES_WARMED_AT = 0.0
_BILIBILI_COOKIE_MAP: dict[str, str] = {}


def _parse_env_bilibili_cookies() -> dict[str, str]:
    raw = os.getenv("REUP_BILIBILI_COOKIE", "").strip()
    if not raw:
        return {}
    cookies: dict[str, str] = {}
    if raw.startswith("[") or raw.startswith("{"):
        try:
            loaded = json.loads(raw)
            if isinstance(loaded, dict):
                for k, v in loaded.items():
                    name = str(k or "").strip()
                    if name and v is not None:
                        cookies[name] = str(v)
                return cookies
            if isinstance(loaded, list):
                for item in loaded:
                    if not isinstance(item, dict):
                        continue
                    domain = str(item.get("domain") or "").lstrip(".").lower()
                    if domain and domain != "bilibili.com" and not domain.endswith(".bilibili.com"):
                        continue
                    name = str(item.get("name") or "").strip()
                    val = item.get("value")
                    if name and val is not None:
                        cookies[name] = str(val)
                return cookies
        except Exception:
            pass
    for part in raw.split(";"):
        name, sep, val = part.strip().partition("=")
        name = name.strip()
        if sep and name:
            cookies[name] = val.strip()
    return cookies


def _read_browser_bilibili_cookies() -> dict[str, str]:
    if os.getenv("REUP_DISABLE_BROWSER_COOKIES", "").strip() == "1":
        return {}
    if not os.getenv("REUP_COOKIE_BROWSER", "").strip():
        return {}
    try:
        from services.bilibili_browser import _bilibili_cookies

        items, _state = _bilibili_cookies()
        cookies: dict[str, str] = {}
        for item in items or []:
            if not isinstance(item, dict):
                continue
            name = str(item.get("name") or "").strip()
            val = item.get("value")
            if name and val is not None:
                cookies[name] = str(val)
        return cookies
    except Exception:
        return {}


def _ensure_bilibili_cookies(*, force: bool = False) -> dict[str, str]:
    """Warm Bilibili cookies in a locked, thread-safe snapshot for per-request use."""
    global _COOKIES_WARMED_AT
    now = time.monotonic()
    if (
        not force
        and _COOKIES_WARMED_AT
        and now - _COOKIES_WARMED_AT < _COOKIE_TTL_SECONDS
        and _BILIBILI_COOKIE_MAP.get("buvid3")
    ):
        with _COOKIE_LOCK:
            return dict(_BILIBILI_COOKIE_MAP)

    with _COOKIE_LOCK:
        now = time.monotonic()
        if (
            not force
            and _COOKIES_WARMED_AT
            and now - _COOKIES_WARMED_AT < _COOKIE_TTL_SECONDS
            and _BILIBILI_COOKIE_MAP.get("buvid3")
        ):
            return dict(_BILIBILI_COOKIE_MAP)

        hydrated: dict[str, str] = dict(_BILIBILI_COOKIE_MAP)
        try:
            home_resp = session.get("https://www.bilibili.com/", timeout=8)
            if getattr(home_resp, "cookies", None):
                for cookie in home_resp.cookies:
                    if getattr(cookie, "name", None) and getattr(cookie, "value", None) is not None:
                        hydrated[str(cookie.name)] = str(cookie.value)
        except Exception:
            pass
        try:
            spi = session.get(
                FINGER_SPI_API,
                headers={"Referer": "https://www.bilibili.com/"},
                timeout=8,
            )
            if spi.ok:
                data = (spi.json() or {}).get("data") or {}
                if data.get("b_3"):
                    b3 = str(data["b_3"])
                    hydrated["buvid3"] = b3
                    session.cookies.set("buvid3", b3, domain=".bilibili.com")
                if data.get("b_4"):
                    b4 = str(data["b_4"])
                    hydrated["buvid4"] = b4
                    session.cookies.set("buvid4", b4, domain=".bilibili.com")
        except Exception:
            pass

        if force:
            browser_cookies = _read_browser_bilibili_cookies()
            for name, val in browser_cookies.items():
                hydrated[name] = val
                session.cookies.set(name, val, domain=".bilibili.com")

            env_cookies = _parse_env_bilibili_cookies()
            for name, val in env_cookies.items():
                hydrated[name] = val
                session.cookies.set(name, val, domain=".bilibili.com")

        _BILIBILI_COOKIE_MAP.clear()
        _BILIBILI_COOKIE_MAP.update(hydrated)
        _COOKIES_WARMED_AT = time.monotonic()
        return dict(_BILIBILI_COOKIE_MAP)


def fetch_bilibili_channel_name(mid):
    key = str(mid or "").strip()
    if not key:
        return ""
    if key in _CHANNEL_NAME_CACHE:
        return _CHANNEL_NAME_CACHE[key]
    try:
        res = session.get(
            _BILIBILI_CARD_API,
            params={"mid": key},
            headers={"Referer": f"https://space.bilibili.com/{key}/"},
            timeout=4,
        )
        if res.ok:
            name = str(((res.json().get("data") or {}).get("card") or {}).get("name") or "").strip()
            if name:
                _CHANNEL_NAME_CACHE[key] = name
                return name
    except Exception:
        pass
    return ""


def _attach_channel_author(mid, videos):
    if not videos:
        return videos
    known = next((v.get("author_name") for v in videos if v.get("author_name")), "") or fetch_bilibili_channel_name(mid)
    if known:
        for v in videos:
            if not v.get("author_name"):
                v["author_name"] = known
            if not v.get("uploader"):
                v["uploader"] = known
    return videos


# =========================================================
# ERRORS
# =========================================================

class BilibiliRateLimited(RuntimeError):
    def __init__(
        self,
        message: str = "BILIBILI_RATE_LIMITED",
        *,
        upstream_code: int | None = None,
        error_code: str | None = None,
        requires_auth: bool | None = None,
    ) -> None:
        super().__init__(message)
        msg = str(message or "")
        if upstream_code is None:
            if "-352" in msg:
                upstream_code = -352
            elif "-412" in msg:
                upstream_code = -412
            elif "412" in msg:
                upstream_code = 412
            elif "429" in msg:
                upstream_code = 429
        self.upstream_code = upstream_code
        if error_code is None:
            error_code = (
                "BILIBILI_RATE_LIMITED"
                if upstream_code == 429
                else "BILIBILI_RISK_CONTROL"
            )
        self.error_code = error_code
        if requires_auth is None:
            requires_auth = bool(
                upstream_code in (-352, -412, 412)
                or error_code == "BILIBILI_RISK_CONTROL"
            )
        self.requires_auth = bool(requires_auth)


# =========================================================
# HELPERS
# =========================================================

def safe_int(value):
    if value is None:
        return 0

    if isinstance(value, bool):
        return int(value)

    if isinstance(value, (int, float)):
        return int(value)

    text = str(value).strip()

    if not text:
        return 0

    try:
        if text.endswith("万"):
            return int(
                float(text[:-1])
                * 10_000
            )

        if text.endswith("亿"):
            return int(
                float(text[:-1])
                * 100_000_000
            )

        return int(
            float(text)
        )

    except Exception:
        return 0


def format_timestamp(value):
    if value in (
        None,
        "",
        0,
        "0",
    ):
        return None

    try:
        timestamp = int(
            float(value)
        )

        return (
            datetime
            .fromtimestamp(
                timestamp,
                tz=timezone.utc,
            )
            .astimezone()
            .isoformat(
                timespec="seconds"
            )
        )

    except Exception:
        return None


def extract_mid(profile_url):
    value = str(
        profile_url
    ).strip()

    try:
        parsed_host = (urlparse(value).hostname or "").lower()
    except ValueError:
        parsed_host = ""
    if parsed_host in {"b23.tv", "www.b23.tv"}:
        from services.video_urls import resolve_short_url
        value = resolve_short_url(value)

    match = re.search(
        r"(?:space\.bilibili\.com/(?:[a-z]{2}(?:-[a-z]{2,4})?/)?|m\.bilibili\.com/(?:[a-z]{2}(?:-[a-z]{2,4})?/)?space/)(\d+)",
        value,
        flags=re.IGNORECASE,
    )

    if match:
        return match.group(1)

    parsed = urlparse(
        value
    )

    parts = [
        item
        for item
        in parsed.path.split("/")
        if item
    ]

    for item in parts:
        if item.isdigit():
            return item

    if value.isdigit():
        return value

    raise ValueError(
        "Không lấy được Bilibili MID "
        f"từ URL: {profile_url}"
    )


def normalize_video(item):
    if not isinstance(
        item,
        dict,
    ):
        return None

    bvid = (
        item.get("bvid")
        or item.get("bv_id")
    )

    if not bvid:
        return None

    stat = (
        item.get("stat")
        or {}
    )

    cover = (
        item.get("pic")
        or item.get("cover")
        or ""
    )

    if cover.startswith("//"):
        cover = (
            "https:"
            + cover
        )

    elif cover.startswith(
        "http://"
    ):
        cover = (
            "https://"
            + cover[
                len("http://"):
            ]
        )

    published = (
        item.get("pubdate")
        or item.get("ctime")
        or item.get("created")
    )

    dimension = item.get("dimension") or {}

    def duration_seconds(value):
        if isinstance(value, str) and ":" in value:
            try:
                total = 0
                for unit in value.split(":"):
                    total = total * 60 + int(unit)
                return total
            except ValueError:
                return None
        try:
            return int(float(value))
        except (TypeError, ValueError):
            return None

    author_name = str(
        item.get("author")
        or (item.get("owner") or {}).get("name")
        or item.get("uname")
        or ""
    ).strip()

    return {
        "platform":
            "bilibili",

        "video_id":
            bvid,

        "url":
            (
                "https://www.bilibili.com/"
                f"video/{bvid}/"
            ),

        "title":
            item.get("title")
            or "",

        "author_name":
            author_name,

        "uploader":
            author_name,

        "cover_url":
            cover,

        "duration_seconds": duration_seconds(item.get("duration")),

        "video_width": safe_int(
            dimension.get("width")
            if isinstance(dimension, dict)
            else item.get("width")
        ) or None,

        "video_height": safe_int(
            dimension.get("height")
            if isinstance(dimension, dict)
            else item.get("height")
        ) or None,

        "published_at":
            format_timestamp(
                published
            ),

        "play_count":
            safe_int(
                stat.get("view")
                if isinstance(
                    stat,
                    dict,
                )
                else 0
            ),

        "like_count":
            safe_int(
                stat.get("like")
                if isinstance(
                    stat,
                    dict,
                )
                else 0
            ),

        "comment_count":
            safe_int(
                (
                    stat.get("reply")
                    or stat.get("danmaku")
                    or 0
                )
                if isinstance(
                    stat,
                    dict,
                )
                else 0
            ),

        "share_count":
            safe_int(
                stat.get("share")
                if isinstance(
                    stat,
                    dict,
                )
                else 0
            ),
    }


# =========================================================
# PAGED ARCHIVE API
# =========================================================

def request_archive_page(
    *,
    mid,
    page,
    limit,
):
    params = {
        "mid":
            str(mid),

        "keywords":
            "",

        "ps":
            int(limit),

        "pn":
            int(page),

        "orderby":
            "pubdate",
    }

    headers = {
        "Referer":
            (
                "https://space.bilibili.com/"
                f"{mid}/video"
            ),
        "Origin": "https://space.bilibili.com",
    }

    req_cookies = _ensure_bilibili_cookies()

    for attempt in range(2):
        req_headers = dict(headers)
        if req_cookies:
            req_headers["Cookie"] = "; ".join(
                f"{k}={v}" for k, v in req_cookies.items()
            )
        response = session.get(
            ARCHIVE_API,
            params=params,
            headers=req_headers,
            timeout=TIMEOUT,
        )

        if response.status_code == 412:
            if attempt == 0:
                req_cookies = _ensure_bilibili_cookies(force=True)
                continue
            raise BilibiliRateLimited(
                "BILIBILI_HTTP_412",
                upstream_code=412,
                error_code="BILIBILI_RISK_CONTROL",
                requires_auth=True,
            )

        if response.status_code == 429:
            if attempt == 0:
                req_cookies = _ensure_bilibili_cookies(force=True)
                continue
            raise BilibiliRateLimited(
                "BILIBILI_HTTP_429",
                upstream_code=429,
                error_code="BILIBILI_RATE_LIMITED",
                requires_auth=False,
            )

        response.raise_for_status()

        try:
            payload = response.json()
        except ValueError as exc:
            if attempt == 0:
                req_cookies = _ensure_bilibili_cookies(force=True)
                continue
            raise BilibiliRateLimited(
                "BILIBILI_HTML_ANTIBOT",
                upstream_code=-352,
                error_code="BILIBILI_RISK_CONTROL",
                requires_auth=True,
            ) from exc

        if not isinstance(payload, dict):
            if attempt == 0:
                req_cookies = _ensure_bilibili_cookies(force=True)
                continue
            raise BilibiliRateLimited(
                "BILIBILI_INVALID_PAYLOAD",
                upstream_code=-352,
                error_code="BILIBILI_RISK_CONTROL",
                requires_auth=True,
            )

        code = payload.get(
            "code"
        )

        if code in (
            -352,
            -412,
        ):
            if attempt == 0:
                req_cookies = _ensure_bilibili_cookies(force=True)
                continue
            raise BilibiliRateLimited(
                f"BILIBILI_API_{code}",
                upstream_code=int(code),
                error_code="BILIBILI_RISK_CONTROL",
                requires_auth=True,
            )

        if code != 0:
            raise RuntimeError(
                "Bilibili archive API error: "
                f"code={code}, "
                f"message={payload.get('message')}"
            )

        return payload


def fetch_page(
    profile_url,
    *,
    page=1,
    limit=DEFAULT_LIMIT,
):
    page = max(
        1,
        int(page),
    )

    limit = max(
        1,
        min(
            int(limit),
            MAX_LIMIT,
        ),
    )

    mid = extract_mid(
        profile_url
    )

    payload = request_archive_page(
        mid=mid,
        page=page,
        limit=limit,
    )

    data = (
        payload.get("data")
        or {}
    )

    archives = (
        data.get("archives")
        or []
    )

    videos = []

    for item in archives:
        video = normalize_video(
            item
        )

        if video:
            videos.append(
                video
            )

    videos.sort(
        key=lambda item:
            item.get(
                "published_at"
            )
            or "",
        reverse=True,
    )

    _attach_channel_author(mid, videos)

    return videos[:limit]



def fetch_page_meta(
    profile_url,
    *,
    page=1,
    limit=DEFAULT_LIMIT,
):
    page = max(
        1,
        int(page),
    )

    limit = max(
        1,
        min(
            int(limit),
            MAX_LIMIT,
        ),
    )

    mid = extract_mid(
        profile_url
    )

    payload = request_archive_page(
        mid=mid,
        page=page,
        limit=limit,
    )

    data = (
        payload.get("data")
        or {}
    )

    archives = (
        data.get("archives")
        or []
    )

    page_info = (
        data.get("page")
        or {}
    )

    total_raw = (
        page_info.get("total")
    )

    try:
        total = (
            int(total_raw)
            if total_raw is not None
            else None
        )
    except Exception:
        total = None

    videos = []

    for item in archives:
        video = normalize_video(
            item
        )

        if video:
            videos.append(
                video
            )

    videos.sort(
        key=lambda item:
            item.get(
                "published_at"
            )
            or "",
        reverse=True,
    )

    videos = videos[:limit]
    _attach_channel_author(mid, videos)

    if total is not None:
        has_more = (
            page
            * limit
            < total
        )
    else:
        has_more = (
            len(videos)
            == limit
        )

    return {
        "videos":
            videos,

        "page":
            page,

        "page_size":
            limit,

        "total":
            total,

        "has_more":
            has_more,
    }


def fetch_latest_meta(
    profile_url,
    limit=DEFAULT_LIMIT,
):
    limit = max(
        1,
        min(
            int(limit),
            MAX_LIMIT,
        ),
    )

    try:
        return fetch_page_meta(
            profile_url,
            page=1,
            limit=limit,
        )

    except BilibiliRateLimited as primary_error:

        print(
            "[PRIMARY] Rate-limited -> "
            "thử dynamic fallback."
        )

        try:
            videos = (
                fetch_latest_from_dynamic(
                    profile_url,
                    limit=limit,
                )
            )
        except BilibiliRateLimited:
            raise
        except Exception as exc:
            raise primary_error from exc

        if not videos:
            raise primary_error

        return {
            "videos":
                videos,

            "page":
                1,

            "page_size":
                limit,

            # Dynamic fallback does not reliably expose
            # the creator's total number of uploads.
            "total":
                None,

            "has_more":
                (
                    len(videos)
                    == limit
                ),
        }


# =========================================================
# PAGE 1 FALLBACK
# =========================================================

def fetch_latest_from_dynamic(
    profile_url,
    limit=DEFAULT_LIMIT,
):
    mid = extract_mid(
        profile_url
    )

    params = {
        "host_mid":
            mid,

        "timezone_offset":
            -480,

        "features":
            "itemOpusStyle",
    }

    headers = {
        "Referer":
            (
                "https://space.bilibili.com/"
                f"{mid}/dynamic"
            ),
        "Origin": "https://space.bilibili.com",
    }

    req_cookies = _ensure_bilibili_cookies()

    for attempt in range(2):
        req_headers = dict(headers)
        if req_cookies:
            req_headers["Cookie"] = "; ".join(
                f"{k}={v}" for k, v in req_cookies.items()
            )
        response = session.get(
            DYNAMIC_SPACE_API,
            params=params,
            headers=req_headers,
            timeout=TIMEOUT,
        )

        if response.status_code == 412:
            if attempt == 0:
                req_cookies = _ensure_bilibili_cookies(force=True)
                continue
            raise BilibiliRateLimited(
                "BILIBILI_DYNAMIC_HTTP_412",
                upstream_code=412,
                error_code="BILIBILI_RISK_CONTROL",
                requires_auth=True,
            )

        if response.status_code == 429:
            if attempt == 0:
                req_cookies = _ensure_bilibili_cookies(force=True)
                continue
            raise BilibiliRateLimited(
                "BILIBILI_DYNAMIC_HTTP_429",
                upstream_code=429,
                error_code="BILIBILI_RATE_LIMITED",
                requires_auth=False,
            )

        response.raise_for_status()

        try:
            payload = response.json()
        except ValueError as exc:
            if attempt == 0:
                req_cookies = _ensure_bilibili_cookies(force=True)
                continue
            raise BilibiliRateLimited(
                "BILIBILI_DYNAMIC_HTML_ANTIBOT",
                upstream_code=-352,
                error_code="BILIBILI_RISK_CONTROL",
                requires_auth=True,
            ) from exc

        if not isinstance(payload, dict):
            if attempt == 0:
                req_cookies = _ensure_bilibili_cookies(force=True)
                continue
            raise BilibiliRateLimited(
                "BILIBILI_DYNAMIC_INVALID_PAYLOAD",
                upstream_code=-352,
                error_code="BILIBILI_RISK_CONTROL",
                requires_auth=True,
            )

        code = payload.get(
            "code"
        )

        if code in (
            -352,
            -412,
        ):
            if attempt == 0:
                req_cookies = _ensure_bilibili_cookies(force=True)
                continue
            raise BilibiliRateLimited(
                f"BILIBILI_DYNAMIC_API_{code}",
                upstream_code=int(code),
                error_code="BILIBILI_RISK_CONTROL",
                requires_auth=True,
            )

        if code != 0:
            raise RuntimeError(
                "Bilibili dynamic API error: "
                f"code={code}, "
                f"message={payload.get('message')}"
            )
        break

    data = (
        payload.get("data")
        or {}
    )

    items = (
        data.get("items")
        or []
    )

    videos = []
    seen = set()

    for item in items:
        modules = (
            item.get("modules")
            or {}
        )

        dynamic = (
            modules.get(
                "module_dynamic"
            )
            or {}
        )

        major = (
            dynamic.get("major")
            or {}
        )

        archive = (
            major.get("archive")
            or {}
        )

        bvid = archive.get(
            "bvid"
        )

        if not bvid:
            continue

        if bvid in seen:
            continue

        seen.add(
            bvid
        )

        author = (
            modules.get(
                "module_author"
            )
            or {}
        )

        module_stat = (
            modules.get(
                "module_stat"
            )
            or {}
        )

        archive_stat = (
            archive.get("stat")
            or {}
        )

        cover = (
            archive.get("cover")
            or ""
        )

        if cover.startswith("//"):
            cover = (
                "https:"
                + cover
            )

        elif cover.startswith(
            "http://"
        ):
            cover = (
                "https://"
                + cover[
                    len("http://"):
                ]
            )

        videos.append({
            "platform":
                "bilibili",

            "video_id":
                bvid,

            "url":
                (
                    "https://www.bilibili.com/"
                    f"video/{bvid}/"
                ),

            "title":
                archive.get(
                    "title"
                )
                or "",

            "author_name":
                str(author.get("name") or "").strip(),

            "uploader":
                str(author.get("name") or "").strip(),

            "cover_url":
                cover,

            "published_at":
                format_timestamp(
                    author.get(
                        "pub_ts"
                    )
                ),

            "play_count":
                safe_int(
                    archive_stat.get(
                        "play"
                    )
                ),

            "like_count":
                safe_int(
                    (
                        module_stat.get(
                            "like"
                        )
                        or {}
                    ).get(
                        "count"
                    )
                ),

            "comment_count":
                safe_int(
                    (
                        module_stat.get(
                            "comment"
                        )
                        or {}
                    ).get(
                        "count"
                    )
                ),

            "share_count":
                safe_int(
                    (
                        module_stat.get(
                            "forward"
                        )
                        or {}
                    ).get(
                        "count"
                    )
                ),
        })

        if len(
            videos
        ) >= limit:
            break

    videos.sort(
        key=lambda item:
            item.get(
                "published_at"
            )
            or "",
        reverse=True,
    )

    return videos


# =========================================================
# PUBLIC API
# =========================================================

def fetch_latest(
    profile_url,
    limit=DEFAULT_LIMIT,
):
    return (
        fetch_latest_meta(
            profile_url,
            limit=limit,
        )
        .get(
            "videos",
            [],
        )
    )


def sort_popular(
    videos,
):
    return sorted(
        videos,
        key=lambda item:
            int(
                item.get(
                    "play_count",
                    0,
                )
                or 0
            ),
        reverse=True,
    )
