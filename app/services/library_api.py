import json
import re
import subprocess
import sys
import urllib.parse
from pathlib import Path
from typing import Any, Optional

from fastapi import (
    APIRouter,
    HTTPException,
    Query,
    Request,
)
from pydantic import BaseModel

from services.source_db import (
    add_source,
    get_connection,
    init_db,
    normalize_profile_key,
)

from services.library_db import (
    add_video_to_collection,
    add_videos_to_collection,
    create_collection,
    delete_collection,
    delete_saved_series,
    library_meta,
    list_collections,
    list_library_videos,
    list_saved_series,
    list_series,
    load_ui_state,
    remove_video_from_collection,
    save_series_entry,
    save_ui_state,
    toggle_favorite,
    upsert_video_dict,
    detect_series,
)


router = APIRouter(
    prefix="/api/library",
    tags=[
        "library",
    ],
)


# =========================================================
# MODELS
# =========================================================

class VideoBody(BaseModel):
    video_id: str
    platform: str = "unknown"
    url: str = ""
    title: str = ""
    cover_url: str = ""
    source_id: Optional[int] = None
    source_name: Optional[str] = None
    channel_key: Optional[str] = None
    published_at: Optional[Any] = None
    play_count: int = 0
    like_count: int = 0
    comment_count: int = 0
    share_count: int = 0
    series_key: Optional[str] = None
    series_name: Optional[str] = None
    episode_number: Optional[int] = None


class FavoriteBody(VideoBody):
    pass


class CollectionCreateBody(BaseModel):
    name: str
    description: str = ""


class CollectionVideoBody(VideoBody):
    pass


class CollectionVideosBody(BaseModel):
    videos: list[CollectionVideoBody]


class SavedSourceBody(BaseModel):
    platform: str
    name: str
    url: str
    channel: str = "default"
    auto_process: bool = False
    min_views: int = 0
    cover_url: str = ""


class SavedSourcePatchBody(BaseModel):
    name: Optional[str] = None
    channel: Optional[str] = None
    auto_process: Optional[bool] = None
    min_views: Optional[int] = None
    enabled: Optional[bool] = None
    cover_url: Optional[str] = None


class DirectVideoBody(BaseModel):
    url: str
    channel: str = "default"


# Keep older databases compatible with saved source thumbnails.
init_db()


class UiStateBody(BaseModel):
    value: dict


# =========================================================
# HELPERS
# =========================================================

def user_id_from_request(
    request: Request,
):
    user = getattr(
        request.state,
        "user",
        None,
    )

    if not user:
        raise HTTPException(
            status_code=401,
            detail="Chưa đăng nhập.",
        )

    return int(
        user[
            "id"
        ]
    )


def detect_platform(url):
    from services.video_urls import detected_platform
    return detected_platform(url)


def normalize_profile_url(
    platform,
    url,
):
    platform = str(
        platform
    ).strip().lower()

    value = str(
        url
    ).strip()

    if platform == "douyin":

        try:
            from services.sources.douyin import (
                normalize_profile_url
                as normalize_douyin_profile,
            )

            return (
                normalize_douyin_profile(
                    value
                )
            )

        except Exception as error:
            raise HTTPException(
                status_code=400,
                detail=str(
                    error
                ),
            )

    if platform == "bilibili":

        normalized_bili = normalize_profile_key(value)
        parsed = urllib.parse.urlsplit(normalized_bili or value)
        host = (parsed.netloc or "").lower()

        if (
            "bilibili.com" not in host
            and "b23.tv" not in host
        ):
            try:
                from services.sources.bilibili import extract_mid
                mid = extract_mid(value)
                return f"https://space.bilibili.com/{mid}"
            except Exception:
                raise HTTPException(
                    status_code=400,
                    detail="Link Bilibili không hợp lệ.",
                )

        if normalized_bili.startswith("https://space.bilibili.com/"):
            return normalized_bili

        try:
            from services.sources.bilibili import extract_mid
            mid = extract_mid(value)
            return f"https://space.bilibili.com/{mid}"
        except Exception:
            pass

        return (
            urllib.parse
            .urlunsplit(
                (
                    parsed.scheme
                    or "https",
                    host,
                    parsed.path.rstrip(
                        "/"
                    )
                    or "/",
                    "",
                    "",
                )
            )
        )

    from services.video_urls import is_safe_public_url

    if not is_safe_public_url(value):
        raise HTTPException(
            status_code=400,
            detail="Link nguồn không hợp lệ hoặc không phải địa chỉ công khai.",
        )

    parsed = urllib.parse.urlsplit(value)
    return urllib.parse.urlunsplit(
        (
            parsed.scheme.lower() or "https",
            parsed.netloc.lower(),
            parsed.path.rstrip("/") or "/",
            parsed.query,
            "",
        )
    )


def parse_video_id(platform, url):
    from services.video_urls import normalize_source_url, video_identity
    try:
        return video_identity(normalize_source_url(url, allow_generic=True), allow_generic=True)
    except ValueError:
        return None


def canonical_video_url(
    platform,
    video_id,
    original_url,
):
    from services.video_urls import normalize_source_url
    try:
        normalized = normalize_source_url(original_url, allow_generic=True)
        if parse_video_id(platform, normalized) == video_id:
            return normalized
    except ValueError:
        pass

    if platform == "bilibili":

        return (
            "https://www.bilibili.com/video/"
            + video_id.split('_p', 1)[0]
            + ('/?p=' + video_id.split('_p', 1)[1] if '_p' in video_id else '')
        )

    if platform == "douyin":

        return (
            "https://www.douyin.com/video/"
            + video_id
        )

    return original_url


def ytdlp_metadata(
    url,
):

    from services.engine_runtime import python_module_command
    command = python_module_command(
        "yt_dlp",
        "--dump-single-json",
        "--skip-download",
        "--no-warnings",
        "--no-playlist",
        url,
    )

    result = subprocess.run(
        command,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=False,
        timeout=45,
    )

    if result.returncode != 0:
        return {}

    text = (
        result.stdout
        .strip()
    )

    if not text:
        return {}

    try:
        return json.loads(
            text.splitlines()[-1]
        )

    except Exception:
        return {}


def source_row(
    source_id,
):

    conn = get_connection()

    try:

        row = (
            conn.execute(
                """
                SELECT
                    s.*,
                    (
                        SELECT COUNT(*)
                        FROM source_videos sv
                        WHERE sv.source_id = s.id
                    ) AS video_count
                FROM sources s
                WHERE s.id = ?
                """,
                (
                    int(
                        source_id
                    ),
                ),
            )
            .fetchone()
        )

        return (
            dict(
                row
            )
            if row
            else None
        )

    finally:
        conn.close()


# =========================================================
# SAVED SOURCES
# =========================================================

@router.get(
    "/sources",
)
def api_saved_sources():

    conn = get_connection()

    try:

        rows = (
            conn.execute(
                """
                SELECT
                    s.*,
                    (
                        SELECT COUNT(*)
                        FROM source_videos sv
                        WHERE sv.source_id = s.id
                    ) AS video_count
                FROM sources s
                WHERE s.enabled = 1
                ORDER BY
                    s.platform,
                    s.name COLLATE NOCASE
                """
            )
            .fetchall()
        )

        cache_rows = []
        try:
            cache_rows = conn.execute(
                """
                SELECT
                    profile_key,
                    profile_url,
                    videos_json,
                    total,
                    total_is_exact,
                    has_more
                FROM source_sync_cache
                """
            ).fetchall()
        except Exception:
            cache_rows = []

        cache_by_key: dict[str, dict[str, Any]] = {}
        for crow in cache_rows:
            raw_url = crow["profile_url"] or crow["profile_key"] or ""
            key = normalize_profile_key(raw_url)
            if not key:
                continue
            try:
                parsed_videos = json.loads(crow["videos_json"] or "[]")
                sync_len = (
                    sum(1 for item in parsed_videos if isinstance(item, dict))
                    if isinstance(parsed_videos, list)
                    else 0
                )
            except (TypeError, ValueError):
                sync_len = 0

            raw_total = crow["total"]
            try:
                parsed_total = int(raw_total) if raw_total is not None else None
            except (TypeError, ValueError):
                parsed_total = None
            is_exact = bool(crow["total_is_exact"] and parsed_total is not None)
            remote_total = parsed_total if is_exact else None

            existing_cache = cache_by_key.get(key)
            if existing_cache is None:
                cache_by_key[key] = {
                    "cached_videos_len": sync_len,
                    "remote_total": remote_total,
                    "total_is_exact": is_exact,
                }
            else:
                existing_cache["cached_videos_len"] = max(
                    existing_cache["cached_videos_len"],
                    sync_len,
                )
                if is_exact and not existing_cache["total_is_exact"]:
                    existing_cache["remote_total"] = remote_total
                    existing_cache["total_is_exact"] = True

        sources = []
        for row in rows:
            item = dict(row)
            sv_count = int(item.get("video_count") or 0)
            cache_entry = cache_by_key.get(
                normalize_profile_key(item.get("profile_url") or "")
            )
            sync_count = cache_entry["cached_videos_len"] if cache_entry else 0
            cached_count = max(sv_count, sync_count)
            total_is_exact = bool(
                cache_entry
                and cache_entry["total_is_exact"]
                and cache_entry["remote_total"] is not None
            )
            remote_total = (
                int(cache_entry["remote_total"])
                if total_is_exact
                else None
            )
            display_total = (
                remote_total
                if (total_is_exact and remote_total is not None)
                else cached_count
            )
            item["video_count"] = sv_count
            item["cached_count"] = cached_count
            item["remote_total"] = remote_total
            item["total_is_exact"] = total_is_exact
            item["display_total"] = display_total
            sources.append(item)

        return {
            "sources": sources,
        }

    finally:
        conn.close()


@router.post(
    "/sources",
)
def api_save_source(
    body: SavedSourceBody,
):

    platform = (
        body.platform
        .strip()
        .lower()
    )

    url = normalize_profile_url(
        platform,
        body.url,
    )

    name = (
        body.name.strip()
        or platform.upper()
    )

    channel = (
        body.channel.strip()
        or "default"
    )

    conn = get_connection()

    try:

        existing = (
            conn.execute(
                """
                SELECT *
                FROM sources
                WHERE platform = ?
                AND profile_url = ?
                AND channel_key = ?
                LIMIT 1
                """,
                (
                    platform,
                    url,
                    channel,
                ),
            )
            .fetchone()
        )

        if existing:

            conn.execute(
                """
                UPDATE sources
                SET
                    name = ?,
                    enabled = 1,
                    auto_process = ?,
                    min_views = ?,
                    cover_url = ?
                WHERE id = ?
                """,
                (
                    name,
                    int(
                        body.auto_process
                    ),
                    int(
                        body.min_views
                    ),
                    body.cover_url.strip()
                    or existing["cover_url"]
                    or "",
                    existing[
                        "id"
                    ],
                ),
            )

            conn.commit()

            return {
                "ok":
                    True,

                "source":
                    source_row(
                        existing[
                            "id"
                        ]
                    ),

                "existing":
                    True,
            }

    finally:
        conn.close()

    try:

        source_id = add_source(
            platform=
                platform,

            name=
                name,

            profile_url=
                url,

            channel_key=
                channel,

            auto_process=
                bool(
                    body.auto_process
                ),

            min_views=
                int(
                    body.min_views
                ),

            cover_url=
                body.cover_url.strip(),
        )

    except Exception as error:

        raise HTTPException(
            status_code=400,
            detail=str(
                error
            ),
        )

    return {
        "ok":
            True,

        "source":
            source_row(
                source_id
            ),

        "existing":
            False,
    }


@router.patch(
    "/sources/{source_id}",
)
def api_patch_source(
    source_id: int,
    body: SavedSourcePatchBody,
):

    conn = get_connection()

    try:

        row = (
            conn.execute(
                """
                SELECT *
                FROM sources
                WHERE id = ?
                """,
                (
                    int(
                        source_id
                    ),
                ),
            )
            .fetchone()
        )

        if not row:
            raise HTTPException(
                status_code=404,
                detail="Nguồn không tồn tại.",
            )

        current = dict(
            row
        )

        conn.execute(
            """
            UPDATE sources
            SET
                name = ?,
                channel_key = ?,
                auto_process = ?,
                min_views = ?,
                cover_url = ?,
                enabled = ?
            WHERE id = ?
            """,
            (
                (
                    body.name.strip()
                    if body.name
                    is not None
                    else current[
                        "name"
                    ]
                ),

                (
                    body.channel.strip()
                    if body.channel
                    is not None
                    else current[
                        "channel_key"
                    ]
                ),

                (
                    int(
                        body.auto_process
                    )
                    if body.auto_process
                    is not None
                    else current[
                        "auto_process"
                    ]
                ),

                (
                    int(
                        body.min_views
                    )
                    if body.min_views
                    is not None
                    else current[
                        "min_views"
                    ]
                ),

                (
                    body.cover_url.strip()
                    if body.cover_url is not None
                    else current.get(
                        "cover_url",
                        "",
                    )
                ),

                (
                    int(
                        body.enabled
                    )
                    if body.enabled
                    is not None
                    else current[
                        "enabled"
                    ]
                ),

                int(
                    source_id
                ),
            ),
        )

        conn.commit()

    finally:
        conn.close()

    return {
        "ok":
            True,

        "source":
            source_row(
                source_id
            ),
    }


@router.delete(
    "/sources/{source_id}",
)
def api_delete_source(
    source_id: int,
):

    conn = get_connection()

    try:

        conn.execute(
            """
            UPDATE sources
            SET enabled = 0
            WHERE id = ?
            """,
            (
                int(
                    source_id
                ),
            ),
        )

        conn.commit()

    finally:
        conn.close()

    return {
        "ok":
            True,
    }


# =========================================================
# DIRECT VIDEO
# =========================================================

@router.post(
    "/direct/inspect",
)
def api_direct_video(
    body: DirectVideoBody,
):

    from services.video_urls import normalize_source_url, platform_label
    try:
        url = normalize_source_url(body.url, resolve_short=True, allow_generic=True)
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error

    platform = (
        detect_platform(
            url
        )
    )

    if platform == "unknown":
        raise HTTPException(
            status_code=400,
            detail=(
                "Link video không hợp lệ hoặc không phải địa chỉ công khai."
            ),
        )

    video_id = (
        parse_video_id(
            platform,
            url,
        )
    )

    if not video_id:
        raise HTTPException(
            status_code=400,
            detail=(
                "Không tìm thấy video ID "
                "trong link."
            ),
        )

    metadata = {}

    try:
        metadata = (
            ytdlp_metadata(
                url
            )
        )

    except Exception:
        metadata = {}

    fallback_site = platform_label(platform)
    if fallback_site == "nguồn":
        fallback_site = "Video"
    title = (
        metadata.get(
            "title"
        )
        or (
            f"{fallback_site} {video_id}"
        )
    )

    cover = (
        metadata.get(
            "thumbnail"
        )
        or ""
    )

    video = {
        "video_id":
            video_id,

        "platform":
            platform,

        "url":
            canonical_video_url(
                platform,
                video_id,
                url,
            ),

        "title":
            title,

        "cover_url":
            cover,

        "duration_seconds": metadata.get("duration"),

        "video_width": metadata.get("width"),

        "video_height": metadata.get("height"),

        "source_type":
            "direct",

        "channel_key":
            body.channel
            or "default",

        "published_at":
            None,

        "play_count":
            int(
                metadata.get(
                    "view_count"
                )
                or 0
            ),

        "like_count":
            int(
                metadata.get(
                    "like_count"
                )
                or 0
            ),

        "comment_count":
            int(
                metadata.get(
                    "comment_count"
                )
                or 0
            ),

        "share_count":
            0,
    }

    video.update(
        detect_series(
            title
        )
    )

    upsert_video_dict(
        video,
        source_type=
            "direct",
        channel_key=
            video[
                "channel_key"
            ],
    )

    # Lay lai tu library de co local state.
    rows = (
        list_library_videos(
            user_id=0,
            query=
                video_id,
            limit=20,
        )
    )

    match = next(
        (
            item
            for item in rows
            if item[
                "video_id"
            ]
            == video_id
        ),
        None,
    )

    if match:
        # user_id=0 chi dung de lay local state,
        # favorite se duoc client hydrate rieng.
        video.update(
            {
                key:
                    value
                for key, value
                in match.items()
                if key
                not in {
                    "favorite",
                }
            }
        )

    return {
        "ok":
            True,

        "video":
            video,
    }


# =========================================================
# FAVORITES
# =========================================================

@router.post(
    "/favorites/toggle",
)
def api_toggle_favorite(
    body: FavoriteBody,
    request: Request,
):

    user_id = (
        user_id_from_request(
            request
        )
    )

    upsert_video_dict(
        body.model_dump(),
        source_type=
            (
                "source"
                if body.source_id
                else "direct"
            ),
    )

    favorite = (
        toggle_favorite(
            user_id,
            body.video_id,
        )
    )

    return {
        "ok":
            True,

        "favorite":
            favorite,
    }


# =========================================================
# COLLECTIONS
# =========================================================

@router.get(
    "/collections",
)
def api_collections(
    request: Request,
):

    user_id = (
        user_id_from_request(
            request
        )
    )

    return {
        "collections":
            list_collections(
                user_id
            )
    }


@router.post(
    "/collections",
)
def api_create_collection(
    body: CollectionCreateBody,
    request: Request,
):

    user_id = (
        user_id_from_request(
            request
        )
    )

    try:

        item = (
            create_collection(
                user_id,
                body.name,
                body.description,
            )
        )

    except ValueError as error:

        raise HTTPException(
            status_code=400,
            detail=str(
                error
            ),
        )

    return {
        "ok":
            True,

        "collection":
            item,
    }


@router.delete(
    "/collections/{collection_id}",
)
def api_delete_collection(
    collection_id: int,
    request: Request,
):

    user_id = (
        user_id_from_request(
            request
        )
    )

    ok = (
        delete_collection(
            user_id,
            collection_id,
        )
    )

    if not ok:
        raise HTTPException(
            status_code=404,
            detail="Danh mục không tồn tại.",
        )

    return {
        "ok":
            True,
    }


@router.post(
    "/collections/{collection_id}/videos",
)
def api_add_collection_video(
    collection_id: int,
    body: CollectionVideoBody,
    request: Request,
):

    user_id = (
        user_id_from_request(
            request
        )
    )

    upsert_video_dict(
        body.model_dump(),
        source_type=
            (
                "source"
                if body.source_id
                else "direct"
            ),
    )

    try:

        add_video_to_collection(
            user_id,
            collection_id,
            body.video_id,
        )

    except ValueError as error:

        raise HTTPException(
            status_code=400,
            detail=str(
                error
            ),
        )

    return {
        "ok":
            True,
    }


@router.post(
    "/collections/{collection_id}/videos/batch",
)
def api_add_collection_videos(
    collection_id: int,
    body: CollectionVideosBody,
    request: Request,
):

    videos = body.videos
    if not videos:
        raise HTTPException(
            status_code=400,
            detail="Chọn ít nhất một video.",
        )
    if len(videos) > 200:
        raise HTTPException(
            status_code=400,
            detail="Mỗi lần chỉ thêm tối đa 200 video.",
        )

    user_id = (
        user_id_from_request(
            request
        )
    )

    for video in videos:
        upsert_video_dict(
            video.model_dump(),
            source_type=(
                "source"
                if video.source_id
                else "direct"
            ),
        )

    try:
        accepted = add_videos_to_collection(
            user_id,
            collection_id,
            [video.video_id for video in videos],
        )
    except ValueError as error:
        raise HTTPException(
            status_code=400,
            detail=str(error),
        )

    return {
        "ok": True,
        "accepted": accepted,
    }


@router.delete(
    "/collections/{collection_id}/videos/{video_id}",
)
def api_remove_collection_video(
    collection_id: int,
    video_id: str,
    request: Request,
):

    user_id = (
        user_id_from_request(
            request
        )
    )

    ok = (
        remove_video_from_collection(
            user_id,
            collection_id,
            video_id,
        )
    )

    return {
        "ok":
            bool(
                ok
            ),
    }


# =========================================================
# LIBRARY / SERIES
# =========================================================

@router.get(
    "/videos",
)
def api_library_videos(
    request: Request,
    favorite: bool = False,
    collection_id: Optional[int] = None,
    source_id: Optional[int] = None,
    series: Optional[str] = None,
    q: Optional[str] = None,
    limit: int = Query(
        default=500,
        ge=1,
        le=2000,
    ),
):

    user_id = (
        user_id_from_request(
            request
        )
    )

    videos = (
        list_library_videos(
            user_id,
            favorite=
                favorite,
            collection_id=
                collection_id,
            source_id=
                source_id,
            series_key=
                series,
            query=
                q,
            limit=
                limit,
        )
    )

    return {
        "count":
            len(
                videos
            ),

        "videos":
            videos,
    }


@router.get(
    "/series",
)
def api_series(
    request: Request,
):

    user_id = (
        user_id_from_request(
            request
        )
    )

    series = (
        list_series(
            user_id
        )
    )

    return {
        "count":
            len(
                series
            ),

        "series":
            series,
    }


@router.get(
    "/meta",
)
def api_meta(
    request: Request,
    ids: str = "",
):

    user_id = (
        user_id_from_request(
            request
        )
    )

    values = [
        value.strip()
        for value
        in ids.split(",")
        if value.strip()
    ]

    return {
        "meta":
            library_meta(
                user_id,
                values,
            )
    }


# =========================================================
# UI STATE DB BACKUP
# =========================================================

@router.get(
    "/ui-state/{state_key}",
)
def api_get_ui_state(
    state_key: str,
    request: Request,
):

    user_id = (
        user_id_from_request(
            request
        )
    )

    return {
        "value":
            load_ui_state(
                user_id,
                state_key,
            )
    }


@router.put(
    "/ui-state/{state_key}",
)
def api_put_ui_state(
    state_key: str,
    body: UiStateBody,
    request: Request,
):

    user_id = (
        user_id_from_request(
            request
        )
    )

    save_ui_state(
        user_id,
        state_key,
        body.value,
    )

    return {
        "ok":
            True,
    }


class SavedSeriesBody(BaseModel):
    series_key: str
    name: str
    source_key: Optional[str] = ""
    source_label: Optional[str] = ""
    sort_mode: Optional[str] = "episode_asc"
    config: Optional[dict] = None
    video_ids: Optional[list[str]] = None
    videos: Optional[list[VideoBody]] = None


@router.get("/series/saved")
def api_list_saved_series(request: Request):
    user_id = user_id_from_request(request)
    items = list_saved_series(user_id)
    return {"count": len(items), "series": items}


@router.post("/series/saved")
def api_save_series(body: SavedSeriesBody, request: Request):
    user_id = user_id_from_request(request)
    ordered_ids = list(body.video_ids or [])
    if body.videos:
        seen_ids = set(ordered_ids)
        for video in body.videos[:500]:
            payload = video.model_dump()
            if payload.get("published_at") is not None:
                payload["published_at"] = str(payload["published_at"])
            upsert_video_dict(
                payload,
                source_type="source" if video.source_id else "direct",
            )
            if video.video_id and video.video_id not in seen_ids:
                seen_ids.add(video.video_id)
                ordered_ids.append(video.video_id)
    item = save_series_entry(
        user_id=user_id,
        series_key=body.series_key,
        name=body.name,
        source_key=body.source_key or "",
        source_label=body.source_label or "",
        sort_mode=body.sort_mode or "episode_asc",
        config=body.config or {},
        video_ids=ordered_ids,
    )
    return {"ok": True, "series": item}


@router.delete("/series/saved/{series_key}")
def api_delete_saved_series(series_key: str, request: Request):
    user_id = user_id_from_request(request)
    deleted = delete_saved_series(user_id, series_key)
    return {"ok": True, "deleted": deleted}
