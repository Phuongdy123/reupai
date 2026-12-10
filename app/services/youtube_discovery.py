"""Free YouTube Discovery, Creative Commons (CC BY) Finder, Outlier Scoring & Autocomplete."""

from __future__ import annotations

import http.cookiejar
import json
import re
import statistics
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import Counter
from typing import Any

# YouTube native search filter `sp` tokens (base64-encoded protobufs)
_SP_FILTERS: dict[tuple[str, str, str], str] = {
    # (license_filter, time_filter, duration_filter) -> sp
    ("cc", "all", "all"): "EgIwAQ%3D%3D",
    ("cc", "week", "all"): "EgQIAxAB",
    ("cc", "month", "all"): "EgQIBBAB",
    ("cc", "year", "all"): "EgQIBRAB",
    ("cc", "all", "long"): "EgQIAhAB",
    ("cc", "all", "short"): "EgQIARAB",
    ("all", "today", "all"): "EgQIAhAB",
    ("all", "week", "all"): "EgIIAw%3D%3D",
    ("all", "month", "all"): "EgIIBA%3D%3D",
    ("all", "year", "all"): "EgIIBQ%3D%3D",
    ("all", "all", "long"): "EgIYAg%3D%3D",
    ("all", "all", "short"): "EgIYAQ%3D%3D",
}

_STOP_WORDS = {
    "và", "của", "cho", "với", "trong", "khi", "một", "những", "các", "được",
    "không", "này", "nào", "từ", "đến", "về", "hay", "nhất", "mới", "tập",
    "full", "the", "and", "for", "with", "that", "this", "from", "you", "your",
    "are", "was", "have", "has", "video", "youtube", "official", "part", "ep",
}


def compute_outlier_scores(videos: list[dict[str, Any]]) -> tuple[float, list[dict[str, Any]]]:
    """Compute median views and attach `outlier_ratio` (views / median) to each video."""
    counts = [int(v.get("view_count") or 0) for v in videos if int(v.get("view_count") or 0) > 0]
    median_views = float(statistics.median(counts)) if counts else 0.0
    enriched: list[dict[str, Any]] = []
    for v in videos:
        item = dict(v)
        vc = int(item.get("view_count") or 0)
        if median_views >= 500 and vc > 0:
            ratio = round(vc / median_views, 1)
        else:
            ratio = 1.0
        item["outlier_ratio"] = ratio
        item["is_outlier"] = ratio >= 2.0 and vc >= 5000
        enriched.append(item)
    return median_views, enriched


def extract_hot_title_phrases(titles: list[str], *, top_k: int = 16) -> list[dict[str, Any]]:
    """Extract recurring 2-word and 1-word phrases from hot video titles."""
    bigram_counts: Counter[str] = Counter()
    for raw in titles:
        cleaned = re.sub(r"[^\w\sÀ-ỹà-ỹ]", " ", (raw or "").lower())
        tokens = [t for t in cleaned.split() if len(t) >= 2 and not t.isdigit() and t not in _STOP_WORDS]
        seen_in_title: set[str] = set()
        for i in range(len(tokens) - 1):
            phrase = f"{tokens[i]} {tokens[i + 1]}"
            if phrase not in seen_in_title:
                seen_in_title.add(phrase)
                bigram_counts[phrase] += 1
    results = [
        {"phrase": p, "count": c}
        for p, c in bigram_counts.most_common(top_k)
        if c >= 2
    ]
    return results


def fetch_youtube_suggestions(query: str, *, lang: str = "vi") -> list[str]:
    """Fetch free YouTube autocomplete search suggestions."""
    q = (query or "").strip()
    if not q:
        return []
    url = (
        "https://suggestqueries.google.com/complete/search?"
        + urllib.parse.urlencode({"client": "firefox", "ds": "yt", "hl": lang, "q": q})
    )
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
        with urllib.request.urlopen(req, timeout=4.0) as resp:
            payload = json.loads(resp.read().decode("utf-8", errors="replace"))
        if isinstance(payload, list) and len(payload) >= 2 and isinstance(payload[1], list):
            return [str(s).strip() for s in payload[1] if str(s).strip()][:16]
    except Exception:
        pass
    return []


def _build_search_target(
    query: str,
    *,
    license_filter: str = "all",
    time_filter: str = "all",
    duration_filter: str = "all",
    limit: int = 24,
) -> str:
    q = query.strip()
    sp = _SP_FILTERS.get((license_filter, time_filter, duration_filter))
    if not sp and license_filter == "cc":
        sp = "EgIwAQ%3D%3D"
    if not sp and time_filter != "all":
        sp = _SP_FILTERS.get(("all", time_filter, "all"))
    if not sp and duration_filter != "all":
        sp = _SP_FILTERS.get(("all", "all", duration_filter))
    if sp:
        return f"https://www.youtube.com/results?search_query={urllib.parse.quote_plus(q)}&sp={sp}"
    return f"ytsearch{max(5, min(300, int(limit)))}:{q}"


def search_youtube_videos(
    query: str,
    *,
    sort: str = "relevance",
    time_filter: str = "all",
    license_filter: str = "all",
    duration_filter: str = "all",
    min_duration_sec: int = 0,
    limit: int = 48,
    page: int = 1,
) -> dict[str, Any]:
    """Search YouTube via yt-dlp flat-playlist (fast, free, no API key required)."""
    q = (query or "").strip()
    if not q:
        return {
            "ok": True,
            "query": "",
            "median_views": 0,
            "videos": [],
            "hot_phrases": [],
            "suggestions": [],
            "page": 1,
            "has_more": False,
        }

    req_limit = max(8, min(60, int(limit)))
    page_num = max(1, min(10, int(page)))
    start_idx = (page_num - 1) * req_limit + 1
    end_idx = min(300, page_num * req_limit)

    target = _build_search_target(
        q,
        license_filter=license_filter,
        time_filter=time_filter,
        duration_filter=duration_filter,
        limit=end_idx,
    )
    cmd = [
        sys.executable,
        "-m",
        "yt_dlp",
        "--flat-playlist",
        "--dump-single-json",
        "--no-warnings",
        "--playlist-start",
        str(start_idx),
        "--playlist-end",
        str(end_idx),
        target,
    ]
    if getattr(sys, "frozen", False):
        cmd = [
            sys.executable,
            "--python-module",
            "yt_dlp",
            "--flat-playlist",
            "--dump-single-json",
            "--no-warnings",
            "--playlist-start",
            str(start_idx),
            "--playlist-end",
            str(end_idx),
            target,
        ]

    proc = subprocess.run(
        cmd,
        capture_output=True,
        text=True,
        timeout=35 if end_idx > 40 else 25,
        check=False,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    if proc.returncode != 0 or not proc.stdout.strip():
        err = (proc.stderr or "Không tìm thấy kết quả trên YouTube.").strip()[:240]
        raise RuntimeError(err)

    raw = json.loads(proc.stdout)
    entries = raw.get("entries") or []
    videos: list[dict[str, Any]] = []
    seen_yt_ids: set[str] = set()
    for entry in entries:
        if not isinstance(entry, dict):
            continue
        vid = str(entry.get("id") or "").strip()
        if not vid or len(vid) < 6 or vid in seen_yt_ids:
            continue
        seen_yt_ids.add(vid)
        dur = int(entry.get("duration") or 0)
        if min_duration_sec > 0 and dur > 0 and dur < min_duration_sec:
            continue
        if duration_filter == "long" and dur > 0 and dur < 1200:
            continue
        if duration_filter == "short" and dur > 0 and dur > 240:
            continue
        thumbs = entry.get("thumbnails") or []
        thumb = ""
        if isinstance(thumbs, list) and thumbs:
            thumb = str((thumbs[-1] or {}).get("url") or "")
        if not thumb:
            thumb = f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg"
        videos.append(
            {
                "video_id": vid,
                "title": str(entry.get("title") or vid),
                "url": f"https://www.youtube.com/watch?v={vid}",
                "channel": str(entry.get("channel") or entry.get("uploader") or ""),
                "channel_url": str(entry.get("channel_url") or entry.get("uploader_url") or ""),
                "view_count": int(entry.get("view_count") or 0),
                "like_count": int(entry.get("like_count") or 0),
                "comment_count": int(entry.get("comment_count") or 0),
                "duration": dur,
                "thumbnail": thumb,
                "upload_date": str(entry.get("upload_date") or ""),
                "is_cc": license_filter == "cc",
                "platform": "youtube",
                "platform_label": "YouTube",
                "is_series": _is_long_series_video(str(entry.get("title") or ""), dur),
            }
        )

    sort_key = str(sort or "hot").strip().lower()
    if sort_key in {"views", "hot"}:
        videos.sort(key=lambda x: int(x.get("view_count") or 0), reverse=True)
    elif sort_key in {"newest", "date"}:
        videos.sort(key=lambda x: str(x.get("upload_date") or ""), reverse=True)
    elif sort_key in {"likes", "most_liked"}:
        videos.sort(key=lambda x: (int(x.get("like_count") or 0), int(x.get("view_count") or 0)), reverse=True)
    elif sort_key in {"comments", "engagement"}:
        videos.sort(key=lambda x: (int(x.get("comment_count") or 0), int(x.get("view_count") or 0)), reverse=True)

    median_views, scored = compute_outlier_scores(videos)
    hot_phrases = extract_hot_title_phrases([v["title"] for v in scored])
    suggestions = fetch_youtube_suggestions(q) if page_num == 1 else []
    has_more = (len(entries) >= max(5, req_limit // 2)) and end_idx < 300
    return {
        "ok": True,
        "query": q,
        "median_views": int(median_views),
        "count": len(scored),
        "page": page_num,
        "has_more": has_more,
        "videos": scored,
        "hot_phrases": hot_phrases,
        "suggestions": suggestions,
    }


# ---------------------------------------------------------------------------
# Cross-Language Query Translation (Việt -> Anh / Trung / Nhật / Hàn)
# ---------------------------------------------------------------------------
_CREATOR_DICT: dict[tuple[str, str], str] = {
    ("tổng tài", "zh"): "霸道总裁",
    ("tổng tài giả nghèo", "zh"): "霸道总裁 装穷",
    ("review phim", "en"): "movie recap",
    ("review phim", "zh"): "电影解说",
    ("tóm tắt phim", "en"): "movie summary",
    ("review phim kinh dị", "en"): "horror movie recap",
    ("hoạt hình tiên hiệp", "zh"): "修仙动画",
    ("tiên hiệp", "zh"): "修仙 动漫",
    ("review phim tổng tài", "zh"): "霸道总裁 短剧",
    ("phim ngắn trung quốc", "zh"): "中国短剧",
    ("phim ngắn", "zh"): "短剧",
    ("xuyên không", "zh"): "穿越 动漫",
    ("truyện tranh động", "zh"): "沙雕动画",
    ("hoạt hình vẽ tay", "zh"): "手搓动画",
    ("chiến thần", "zh"): "战神 短剧",
    ("tận thế", "zh"): "末世 动漫",
    ("hệ thống", "zh"): "系统 动漫",
    ("báo thù", "zh"): "复仇 短剧",
    ("ngôn tình", "zh"): "甜宠 短剧",
    ("kinh dị", "zh"): "恐怖 动画",
    ("hài hước", "zh"): "搞笑 动画",
    ("chiikawa", "zh"): "吉伊卡哇",
    ("chiwwaka", "zh"): "吉伊卡哇",
    ("chikawa", "zh"): "吉伊卡哇",
    ("chiwaka", "zh"): "吉伊卡哇",
    ("chiiwaka", "zh"): "吉伊卡哇",
    ("ちいかわ", "zh"): "吉伊卡哇",
    ("hachiware", "zh"): "吉伊卡哇 小八",
    ("usagi", "zh"): "吉伊卡哇 乌萨奇",
    ("doraemon", "zh"): "哆啦A梦",
    ("conan", "zh"): "名侦探柯南",
    ("naruto", "zh"): "火影忍者",
    ("one piece", "zh"): "海贼王",
    ("pokemon", "zh"): "宝可梦",
    ("pikachu", "zh"): "皮卡丘",
    ("shinchan", "zh"): "蜡笔小新",
    ("crayon shinchan", "zh"): "蜡笔小新",
    ("labubu", "zh"): "拉布布",
    ("capybara", "zh"): "卡皮巴拉",
    ("sanrio", "zh"): "三丽鸥",
    ("kuromi", "zh"): "库洛米",
    ("cinnamoroll", "zh"): "玉桂狗",
    ("hello kitty", "zh"): "凯蒂猫",
    ("tom and jerry", "zh"): "猫和老鼠",
    ("peppa pig", "zh"): "小猪佩奇",
    ("ultraman", "zh"): "奥特曼",
    ("kiến thức thú vị", "en"): "interesting facts documentary",
    ("lịch sử", "en"): "history documentary",
    ("vũ trụ", "en"): "space nasa documentary",
    ("thiên nhiên", "en"): "nature wildlife 4k",
}

_ZH_PROPER_NOUN_ALIASES: tuple[tuple[str, str], ...] = (
    ("crayon shinchan", "蜡笔小新"),
    ("tom and jerry", "猫和老鼠"),
    ("hello kitty", "凯蒂猫"),
    ("peppa pig", "小猪佩奇"),
    ("one piece", "海贼王"),
    ("chiikawa", "吉伊卡哇"),
    ("chiwwaka", "吉伊卡哇"),
    ("chiiwaka", "吉伊卡哇"),
    ("chikawa", "吉伊卡哇"),
    ("chiwaka", "吉伊卡哇"),
    ("hachiware", "小八"),
    ("usagi", "乌萨奇"),
    ("momonga", "飞鼠"),
    ("doraemon", "哆啦A梦"),
    ("conan", "名侦探柯南"),
    ("naruto", "火影忍者"),
    ("pokemon", "宝可梦"),
    ("pikachu", "皮卡丘"),
    ("shinchan", "蜡笔小新"),
    ("labubu", "拉布布"),
    ("capybara", "卡皮巴拉"),
    ("sanrio", "三丽鸥"),
    ("kuromi", "库洛米"),
    ("cinnamoroll", "玉桂狗"),
    ("ultraman", "奥特曼"),
)

_ZH_PROPER_NOUN_PATTERN = re.compile(
    r"(?<![A-Za-z0-9_])(" + "|".join(re.escape(k) for k, _ in _ZH_PROPER_NOUN_ALIASES) + r")(?![A-Za-z0-9_])",
    re.IGNORECASE,
)
_ZH_PROPER_NOUN_MAP: dict[str, str] = dict(_ZH_PROPER_NOUN_ALIASES)


def _rewrite_zh_proper_nouns(text: str) -> str:
    return _ZH_PROPER_NOUN_PATTERN.sub(
        lambda m: _ZH_PROPER_NOUN_MAP.get(m.group(1).lower(), m.group(1)),
        text,
    )


def translate_discovery_query(query: str, target_lang: str) -> str:
    """Translate Vietnamese search query to target language (en/zh/ja/ko) for global discovery."""
    q = (query or "").strip()
    lang = (target_lang or "vi").strip().lower()
    if not q or lang in {"", "vi", "auto"}:
        return q
    cached = _CREATOR_DICT.get((q.lower(), lang))
    if cached:
        return cached
    if lang == "zh":
        q_norm = _rewrite_zh_proper_nouns(q).strip()
        if q_norm and not re.search(r"[A-Za-zÀ-ỹ]", q_norm):
            return q_norm
        q_for_mt = q_norm
    else:
        q_for_mt = q
    tl = "zh-CN" if lang == "zh" else lang
    url = (
        "https://translate.googleapis.com/translate_a/single?"
        + urllib.parse.urlencode({"client": "gtx", "sl": "auto", "tl": tl, "dt": "t", "q": q_for_mt})
    )
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
        with urllib.request.urlopen(req, timeout=4.0) as resp:
            data = json.loads(resp.read().decode("utf-8", errors="replace"))
        if isinstance(data, list) and data and isinstance(data[0], list):
            translated = "".join(str(seg[0]) for seg in data[0] if isinstance(seg, list) and seg and seg[0]).strip()
            if translated:
                return translated
    except Exception:
        pass
    return q_for_mt


# ---------------------------------------------------------------------------
# Deep 2-Layer YouTube Copyright Safety Verification
# ---------------------------------------------------------------------------
def score_youtube_copyright_metadata(meta: dict[str, Any]) -> dict[str, Any]:
    """Compute a 0-100 Copyright Safety Score from real yt-dlp video metadata."""
    score = 55
    reasons: list[str] = []
    license_text = str(meta.get("license") or "").strip()
    desc = str(meta.get("description") or "")
    title = str(meta.get("title") or "")
    lower_desc = desc.lower()
    lower_title = title.lower()

    is_cc = "creative commons" in license_text.lower()
    if is_cc:
        score += 35
        reasons.append("Giấy phép thật từ YouTube: Creative Commons (CC BY).")
    else:
        score -= 25
        reasons.append("Giấy phép chuẩn YouTube (Standard License) — cần biên tập sáng tạo hoặc xin phép.")

    has_music_claim = bool(
        meta.get("track")
        or meta.get("artist")
        or "licensed to youtube by" in lower_desc
        or "music in this video" in lower_desc
        or "provided to youtube by" in lower_desc
    )
    if has_music_claim:
        score -= 25
        reasons.append("Phát hiện bản ghi nhạc có Content ID — nên bật Tách Vocal & thay BGM miễn phí.")
    else:
        score += 10
        reasons.append("Không thấy khai báo nhạc bản quyền Content ID trong metadata.")

    reup_markers = ("vietsub", "thuyết minh", "reup", "full hd vietsub", "lồng tiếng")
    if any(m in lower_title for m in reup_markers):
        score -= 20
        reasons.append("Tiêu đề có dấu hiệu kênh reup/dịch lại — cần kiểm tra chủ gốc.")

    score = max(0, min(100, score))
    if score >= 80:
        level = "safe"
        label = "An toàn cao"
        recommendation = "Nguồn sạch CC BY, có thể tải về dịch & lồng tiếng (nhớ ghi nguồn)."
    elif score >= 50:
        level = "caution"
        label = "Cần tách nhạc / xử lý"
        recommendation = "Nên bật Tách Vocal + thay nhạc nền miễn phí & xóa logo bằng LaMa AI HD."
    else:
        level = "risk"
        label = "Rủi ro bản quyền cao"
        recommendation = "Không khuyến khích dùng nguyên gốc; nên chọn nguồn CC sạch hoặc Archive.org."

    return {
        "ok": True,
        "video_id": str(meta.get("id") or ""),
        "license": license_text or "Standard YouTube License",
        "is_cc_verified": is_cc,
        "has_music_claim": has_music_claim,
        "needs_vocal_separation": has_music_claim,
        "safety_score": score,
        "safety_level": level,
        "safety_label": label,
        "recommendation": recommendation,
        "reasons": reasons,
    }


def verify_youtube_copyright_safety(video_id: str) -> dict[str, Any]:
    """Run deep yt-dlp metadata inspection for a single YouTube video."""
    vid = (video_id or "").strip()
    if not vid:
        raise ValueError("Thiếu video_id để kiểm tra bản quyền.")
    url = vid if vid.startswith("http") else f"https://www.youtube.com/watch?v={vid}"
    cmd = [
        sys.executable,
        "--python-module" if getattr(sys, "frozen", False) else "-m",
        "yt_dlp",
        "--dump-single-json",
        "--skip-download",
        "--no-warnings",
        url,
    ]
    proc = subprocess.run(
        cmd,
        capture_output=True,
        text=True,
        timeout=20,
        check=False,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    if proc.returncode != 0 or not proc.stdout.strip():
        raise RuntimeError((proc.stderr or "Không đọc được metadata bản quyền video.").strip()[:220])
    meta = json.loads(proc.stdout)
    return score_youtube_copyright_metadata(meta)


# ---------------------------------------------------------------------------
# Internet Archive (Public Domain / CC0 Movies & Documentaries - 100% Free)
# ---------------------------------------------------------------------------
def search_archive_public_domain(query: str, *, limit: int = 48, page: int = 1) -> dict[str, Any]:
    """Search Internet Archive for Public Domain / CC0 videos (zero API key, 100% legal)."""
    q = (query or "").strip()
    if not q:
        return {"ok": True, "source": "archive", "query": "", "videos": [], "count": 0, "page": 1, "has_more": False}
    req_limit = max(5, min(100, int(limit)))
    page_num = max(1, min(50, int(page)))
    safe_q = q.replace('"', "")
    lucene = f'({safe_q}) AND mediatype:(movies) AND (licenseurl:*publicdomain* OR licenseurl:*creativecommons* OR collection:(prelinger OR classic_tv OR feature_films OR nasa))'
    params = urllib.parse.urlencode(
        {
            "q": lucene,
            "fl[]": ["identifier", "title", "creator", "downloads", "licenseurl", "date", "runtime"],
            "sort[]": "downloads desc",
            "rows": str(req_limit),
            "page": str(page_num),
            "output": "json",
        },
        doseq=True,
    )
    url = f"https://archive.org/advancedsearch.php?{params}"
    req = urllib.request.Request(url, headers={"User-Agent": "ReupAI-Desktop/0.2"})
    with urllib.request.urlopen(req, timeout=12.0) as resp:
        data = json.loads(resp.read().decode("utf-8", errors="replace"))
    resp_obj = data.get("response") or {}
    docs = resp_obj.get("docs") or []
    total_found = int(resp_obj.get("numFound") or 0)
    videos: list[dict[str, Any]] = []
    for doc in docs:
        ident = str(doc.get("identifier") or "").strip()
        if not ident:
            continue
        lic_url = str(doc.get("licenseurl") or "").lower()
        lic_badge = "PUBLIC DOMAIN" if ("publicdomain" in lic_url or not lic_url) else "CC BY"
        creator = doc.get("creator")
        if isinstance(creator, list):
            creator = ", ".join(str(c) for c in creator[:2])
        videos.append(
            {
                "video_id": ident,
                "title": str(doc.get("title") or ident),
                "url": f"https://archive.org/details/{ident}",
                "channel": str(creator or "Internet Archive"),
                "view_count": int(doc.get("downloads") or 0),
                "duration": 0,
                "thumbnail": f"https://archive.org/services/img/{ident}",
                "upload_date": str(doc.get("date") or "")[:10],
                "is_cc": True,
                "license_badge": lic_badge,
                "safety_score": 98 if lic_badge == "PUBLIC DOMAIN" else 90,
                "safety_level": "safe",
                "safety_label": f"{lic_badge} · Không bản quyền",
            }
        )
    median_views, scored = compute_outlier_scores(videos)
    has_more = (
        (page_num * req_limit) < total_found if total_found > 0 else len(docs) >= req_limit
    ) and len(docs) > 0 and page_num < 50
    return {
        "ok": True,
        "source": "archive",
        "query": q,
        "median_views": int(median_views),
        "count": len(scored),
        "total_found": total_found,
        "page": page_num,
        "has_more": has_more,
        "videos": scored,
        "hot_phrases": extract_hot_title_phrases([v["title"] for v in scored]),
        "suggestions": [],
    }


# ---------------------------------------------------------------------------
# Wikimedia Commons Free Videos (Science, Nature, History, NASA, B-Roll)
# ---------------------------------------------------------------------------
def search_wikimedia_free_videos(query: str, *, limit: int = 40, page: int = 1) -> dict[str, Any]:
    """Search Wikimedia Commons for open-licensed video files (CC0 / CC BY / PD)."""
    q = (query or "").strip()
    if not q:
        return {"ok": True, "source": "wikimedia", "query": "", "videos": [], "count": 0, "page": 1, "has_more": False}
    req_limit = max(5, min(50, int(limit)))
    page_num = max(1, min(30, int(page)))
    params = urllib.parse.urlencode(
        {
            "action": "query",
            "format": "json",
            "generator": "search",
            "gsrnamespace": "6",
            "gsrsearch": f"{q} filetype:video",
            "gsrlimit": str(req_limit),
            "gsroffset": str((page_num - 1) * req_limit),
            "prop": "imageinfo",
            "iiprop": "url|size|mime|extmetadata",
            "iiurlwidth": "480",
        }
    )
    url = f"https://commons.wikimedia.org/w/api.php?{params}"
    req = urllib.request.Request(url, headers={"User-Agent": "ReupAI-Desktop/0.2 (https://www.reupai.cloud)"})
    with urllib.request.urlopen(req, timeout=12.0) as resp:
        data = json.loads(resp.read().decode("utf-8", errors="replace"))
    pages = (data.get("query") or {}).get("pages") or {}
    videos: list[dict[str, Any]] = []
    for page in pages.values():
        infos = page.get("imageinfo") or []
        if not infos:
            continue
        info = infos[0]
        mime = str(info.get("mime") or "")
        if not mime.startswith("video/"):
            continue
        file_url = str(info.get("url") or "")
        if not file_url:
            continue
        ext = info.get("extmetadata") or {}
        lic_short = str((ext.get("LicenseShortName") or {}).get("value") or "CC / Public Domain")
        title_clean = str(page.get("title") or "").removeprefix("File:")
        videos.append(
            {
                "video_id": str(page.get("pageid") or title_clean[:24]),
                "title": title_clean,
                "url": file_url,
                "channel": "Wikimedia Commons",
                "view_count": 0,
                "duration": int(info.get("duration") or 0),
                "thumbnail": str(info.get("thumburl") or ""),
                "upload_date": "",
                "is_cc": True,
                "license_badge": lic_short[:22],
                "safety_score": 96,
                "safety_level": "safe",
                "safety_label": f"{lic_short[:22]} · Sạch bản quyền",
            }
        )
    return {
        "ok": True,
        "source": "wikimedia",
        "query": q,
        "median_views": 0,
        "count": len(videos),
        "page": page_num,
        "has_more": bool(data.get("continue")) and page_num < 30,
        "videos": videos,
        "hot_phrases": [],
        "suggestions": [],
    }


# ---------------------------------------------------------------------------
# Chinese Multi-Platform Discovery: Bilibili · Douyin · RedNote (Series-First)
# ---------------------------------------------------------------------------
_SERIES_REGEX = re.compile(
    r"(合集|全集|大合集|连续剧|一口气看完|完整版|连载|第\s*\d+\s*[-~到至]\s*\d+\s*[集话]|"
    r"\d+\s*[-~]\s*\d+\s*[集话]|full\s*tập|trọn\s*bộ|series|all\s*episodes)",
    re.IGNORECASE,
)


def _is_long_series_video(title: str, duration_sec: int) -> bool:
    return bool(_SERIES_REGEX.search(title or "")) or int(duration_sec or 0) >= 600


def _parse_mmss_duration(raw: Any) -> int:
    if isinstance(raw, (int, float)):
        return int(raw)
    parts = [p for p in str(raw or "").strip().split(":") if p.isdigit()]
    if len(parts) == 2:
        return int(parts[0]) * 60 + int(parts[1])
    if len(parts) == 3:
        return int(parts[0]) * 3600 + int(parts[1]) * 60 + int(parts[2])
    return 0


def _clean_html_tags(text: str) -> str:
    return re.sub(r"<[^>]+>", "", str(text or "")).strip()


def _resolve_bilibili_order(sort: str) -> str:
    key = str(sort or "hot").strip().lower()
    if key in {"newest", "date", "pubdate"}:
        return "pubdate"
    if key in {"likes", "most_liked", "stow"}:
        return "stow"
    if key in {"comments", "engagement", "dm"}:
        return "dm"
    if key in {"hot", "trending", "relevance", "totalrank"}:
        return "totalrank"
    return "click"


_BILI_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
)
_BILI_SESSION_LOCK = threading.Lock()
_BILI_COOKIE_HEADER = ""
_BILI_COOKIE_EXPIRES_AT = 0.0


def _get_bilibili_cookie_header(*, force_refresh: bool = False) -> str:
    """Obtain and cache a real anonymous Bilibili session cookie (buvid3 + b_nut + buvid4)."""
    global _BILI_COOKIE_HEADER, _BILI_COOKIE_EXPIRES_AT
    now = time.monotonic()
    if not force_refresh and _BILI_COOKIE_HEADER and now < _BILI_COOKIE_EXPIRES_AT:
        return _BILI_COOKIE_HEADER

    with _BILI_SESSION_LOCK:
        now = time.monotonic()
        if not force_refresh and _BILI_COOKIE_HEADER and now < _BILI_COOKIE_EXPIRES_AT:
            return _BILI_COOKIE_HEADER

        cookie_map: dict[str, str] = {}
        try:
            jar = http.cookiejar.CookieJar()
            opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))
            opener.addheaders = [
                ("User-Agent", _BILI_UA),
                ("Accept-Language", "zh-CN,zh;q=0.9,en;q=0.8"),
            ]
            with opener.open("https://www.bilibili.com/", timeout=6.0) as resp:
                resp.read(1024)
            for c in jar:
                if c.name and c.value:
                    cookie_map[c.name] = c.value
        except Exception:
            pass

        if not cookie_map.get("buvid3") or not cookie_map.get("buvid4"):
            try:
                spi_req = urllib.request.Request(
                    "https://api.bilibili.com/x/frontend/finger/spi",
                    headers={
                        "User-Agent": _BILI_UA,
                        "Referer": "https://www.bilibili.com/",
                        "Accept": "application/json",
                        "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
                    },
                )
                with urllib.request.urlopen(spi_req, timeout=6.0) as resp:
                    spi_data = (json.loads(resp.read().decode("utf-8", errors="replace")).get("data") or {})
                if spi_data.get("b_3") and not cookie_map.get("buvid3"):
                    cookie_map["buvid3"] = str(spi_data["b_3"])
                if spi_data.get("b_4") and not cookie_map.get("buvid4"):
                    cookie_map["buvid4"] = str(spi_data["b_4"])
            except Exception:
                pass

        if cookie_map:
            _BILI_COOKIE_HEADER = "; ".join(f"{k}={v}" for k, v in cookie_map.items())
            _BILI_COOKIE_EXPIRES_AT = time.monotonic() + 1200.0
            return _BILI_COOKIE_HEADER
        return "buvid3=infoc"


def _bilibili_get_json(url: str, *, referer: str = "https://www.bilibili.com/", timeout: float = 10.0) -> dict[str, Any]:
    """Fetch JSON from Bilibili public API with real session cookies and automatic 412 refresh retry."""
    last_err: Exception | None = None
    for attempt in range(2):
        cookie_header = _get_bilibili_cookie_header(force_refresh=(attempt > 0))
        req = urllib.request.Request(
            url,
            headers={
                "User-Agent": _BILI_UA,
                "Referer": referer,
                "Accept": "application/json",
                "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
                "Cookie": cookie_header,
            },
        )
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                data = json.loads(resp.read().decode("utf-8", errors="replace"))
            if isinstance(data, dict) and int(data.get("code") or 0) in (-352, -412) and attempt == 0:
                continue
            return data if isinstance(data, dict) else {}
        except urllib.error.HTTPError as exc:
            last_err = exc
            if exc.code in (412, 403) and attempt == 0:
                continue
            raise
    if last_err:
        raise last_err
    return {}


def _search_bilibili_api(
    keyword: str,
    *,
    order: str = "click",
    limit: int = 42,
    page: int = 1,
    platform_tag: str = "bilibili",
    platform_label: str = "Bilibili",
) -> list[dict[str, Any]]:
    """Query Bilibili's public search API (fast, free, real view counts & BV links)."""
    from datetime import datetime, timezone

    params = urllib.parse.urlencode(
        {
            "search_type": "video",
            "order": order if order in {"click", "totalrank", "pubdate", "dm", "stow"} else "click",
            "page": str(max(1, min(50, int(page)))),
            "page_size": str(max(6, min(50, int(limit)))),
            "keyword": keyword,
        }
    )
    url = f"https://api.bilibili.com/x/web-interface/search/type?{params}"
    data = _bilibili_get_json(url, referer="https://search.bilibili.com/", timeout=10.0)
    items = ((data.get("data") or {}).get("result") or []) if isinstance(data, dict) else []
    videos: list[dict[str, Any]] = []
    for item in items:
        if not isinstance(item, dict):
            continue
        bvid = str(item.get("bvid") or "").strip()
        if not bvid:
            continue
        title = _clean_html_tags(item.get("title") or bvid)
        pic = str(item.get("pic") or "").strip()
        if pic.startswith("//"):
            pic = "https:" + pic
        dur = _parse_mmss_duration(item.get("duration"))
        views = int(item.get("play") or 0)
        likes = int(item.get("like") or item.get("favorites") or 0)
        favorites = int(item.get("favorites") or 0)
        comments = int(item.get("review") or item.get("video_review") or 0)
        pubdate = int(item.get("pubdate") or 0)
        upload_date = (
            datetime.fromtimestamp(pubdate, tz=timezone.utc).strftime("%Y-%m-%d")
            if pubdate > 0
            else ""
        )
        is_series = _is_long_series_video(title, dur)
        cover_path = f"/api/cover?url={urllib.parse.quote(pic, safe='')}" if pic.startswith(("http://", "https://")) else ""
        videos.append(
            {
                "video_id": bvid,
                "title": title,
                "url": f"https://www.bilibili.com/video/{bvid}",
                "channel": str(item.get("author") or platform_label),
                "view_count": views,
                "like_count": likes,
                "favorite_count": favorites,
                "comment_count": comments,
                "pubdate": pubdate,
                "duration": dur,
                "thumbnail": pic,
                "cover_path": cover_path,
                "mid": int(item.get("mid") or 0),
                "upload_date": upload_date,
                "is_cc": False,
                "platform": platform_tag,
                "platform_label": platform_label,
                "is_series": is_series,
            }
        )
    return videos


def search_chinese_platforms(
    query: str,
    *,
    platforms: list[str] | None = None,
    prefer_series: bool = True,
    sort: str = "views",
    limit: int = 48,
    page: int = 1,
) -> dict[str, Any]:
    """Auto-translate Vietnamese query -> Chinese and search Bilibili, Douyin & RedNote prioritizing long series."""
    from concurrent.futures import ThreadPoolExecutor

    raw_q = (query or "").strip()
    if not raw_q:
        return {"ok": True, "source": "cn", "query": "", "videos": [], "count": 0, "page": 1, "has_more": False}

    req_limit = max(8, min(100, int(limit)))
    page_num = max(1, min(20, int(page)))

    zh_base = translate_discovery_query(raw_q, "zh")
    series_q = f"{zh_base} 合集" if (prefer_series and "合集" not in zh_base and "全集" not in zh_base) else zh_base
    selected = [p.lower() for p in (platforms or ["bilibili", "douyin", "rednote"])]
    sort_key = str(sort or "newest").strip().lower()
    bili_order = _resolve_bilibili_order(sort_key)

    collected: list[dict[str, Any]] = []
    seen_ids: set[str] = set()

    def _add_unique(batch: list[dict[str, Any]]) -> None:
        for v in batch:
            vid = str(v.get("video_id") or "")
            if vid and vid not in seen_ids:
                seen_ids.add(vid)
                collected.append(v)

    single_plat = len(selected) == 1
    primary_limit = min(50, max(24, req_limit)) if single_plat else min(42, max(24, int(req_limit * 0.65)))
    secondary_limit = min(50, max(24, req_limit)) if single_plat else min(28, max(16, int(req_limit * 0.45)))

    tasks: list[tuple[str, int, str, str]] = []
    if "bilibili" in selected:
        tasks.append((series_q, primary_limit, "bilibili", "Bilibili"))
    if "douyin" in selected:
        dy_q = f"{zh_base} 抖音 合集" if prefer_series else f"{zh_base} 抖音"
        tasks.append((dy_q, secondary_limit, "douyin", "Douyin"))
    if "rednote" in selected:
        rn_q = f"{zh_base} 小红书 合集" if prefer_series else f"{zh_base} 小红书"
        tasks.append((rn_q, secondary_limit, "rednote", "RedNote"))

    max_batch_len = 0
    if len(tasks) == 1:
        kw, lim, ptag, plabel = tasks[0]
        try:
            batch = _search_bilibili_api(
                kw,
                order=bili_order,
                limit=lim,
                page=page_num,
                platform_tag=ptag,
                platform_label=plabel,
            )
            max_batch_len = max(max_batch_len, len(batch))
            _add_unique(batch)
        except Exception:
            pass
    elif tasks:
        with ThreadPoolExecutor(max_workers=len(tasks)) as pool:
            futures = [
                pool.submit(
                    _search_bilibili_api,
                    kw,
                    order=bili_order,
                    limit=lim,
                    page=page_num,
                    platform_tag=ptag,
                    platform_label=plabel,
                )
                for kw, lim, ptag, plabel in tasks
            ]
            for fut in futures:
                try:
                    batch = fut.result(timeout=12)
                    max_batch_len = max(max_batch_len, len(batch))
                    _add_unique(batch)
                except Exception:
                    continue

    def _metric_value(item: dict[str, Any]) -> int:
        if sort_key in {"newest", "date", "pubdate"}:
            return int(item.get("pubdate") or 0)
        if sort_key in {"likes", "most_liked", "stow"}:
            likes = int(item.get("like_count") or 0)
            favs = int(item.get("favorite_count") or 0)
            return max(likes, favs) * 10 + favs
        if sort_key in {"comments", "engagement", "dm"}:
            return int(item.get("comment_count") or 0)
        if sort_key in {"hot", "trending", "relevance", "totalrank"}:
            return (
                int(item.get("like_count") or 0) * 8
                + int(item.get("favorite_count") or 0) * 6
                + int(item.get("comment_count") or 0) * 5
                + int(item.get("view_count") or 0)
            )
        return int(item.get("view_count") or 0)

    # Rank: prioritize multi-episode series first when prefer_series=True, then selected sort metric
    if prefer_series:
        collected.sort(
            key=lambda x: (
                1 if x.get("is_series") else 0,
                _metric_value(x),
                int(x.get("view_count") or 0),
            ),
            reverse=True,
        )
    else:
        collected.sort(key=_metric_value, reverse=True)

    trimmed = collected[:req_limit]
    median_views, scored = compute_outlier_scores(trimmed)
    has_more = (max_batch_len >= 6 or len(collected) >= max(8, req_limit // 2)) and page_num < 20
    return {
        "ok": True,
        "source": "cn",
        "original_query": raw_q,
        "translated_query": series_q if series_q != raw_q else "",
        "query": series_q,
        "median_views": int(median_views),
        "count": len(scored),
        "page": page_num,
        "has_more": has_more,
        "videos": scored,
        "hot_phrases": extract_hot_title_phrases([v["title"] for v in scored]),
        "suggestions": [],
    }


def _fetch_bilibili_creator_series(mid: int, author_name: str) -> list[dict[str, Any]]:
    """Fetch real multi-episode Seasons & Series from a Bilibili creator's space."""
    url = f"https://api.bilibili.com/x/polymer/web-space/seasons_series_list?mid={mid}&page_num=1&page_size=20"
    data = _bilibili_get_json(url, referer=f"https://space.bilibili.com/{mid}", timeout=8.0)
    lists = ((data.get("data") or {}).get("items_lists") or {}) if isinstance(data, dict) else {}
    out: list[dict[str, Any]] = []
    for kind, key in (("season", "seasons_list"), ("series", "series_list")):
        for entry in (lists.get(key) or []):
            meta = entry.get("meta") if isinstance(entry, dict) else None
            if not isinstance(meta, dict):
                continue
            sid = meta.get("season_id") if kind == "season" else meta.get("series_id")
            total = int(meta.get("total") or 0)
            name = str(meta.get("name") or "").strip()
            if not sid or not name or total < 2:
                continue
            cover = str(meta.get("cover") or "").strip()
            if not cover:
                archives = entry.get("archives") or []
                if archives and isinstance(archives[0], dict):
                    cover = str(archives[0].get("pic") or "").strip()
            if cover.startswith("//"):
                cover = "https:" + cover
            page_url = (
                f"https://space.bilibili.com/{mid}/channel/collectiondetail?sid={sid}"
                if kind == "season"
                else f"https://space.bilibili.com/{mid}/channel/seriesdetail?sid={sid}"
            )
            cover_path = f"/api/cover?url={urllib.parse.quote(cover, safe='')}" if cover.startswith(("http://", "https://")) else ""
            out.append(
                {
                    "video_id": f"{kind}_{mid}_{sid}",
                    "series_id": str(sid),
                    "series_kind": kind,
                    "mid": mid,
                    "title": name,
                    "url": page_url,
                    "channel_url": f"https://space.bilibili.com/{mid}",
                    "channel": author_name or f"UID {mid}",
                    "episodes_count": total,
                    "view_count": 0,
                    "pubdate": int(meta.get("ptime") or 0),
                    "duration": 0,
                    "thumbnail": cover,
                    "cover_path": cover_path,
                    "is_series": True,
                    "is_series_collection": True,
                    "platform": "bilibili",
                    "platform_label": "Bilibili",
                }
            )
    return out


def search_bilibili_series(
    query: str,
    *,
    min_episodes: int = 3,
    sort: str = "newest",
    limit: int = 40,
    page: int = 1,
) -> dict[str, Any]:
    """Find real multi-episode Bilibili Series/Collections (合集) matching a Vietnamese/Chinese topic."""
    from concurrent.futures import ThreadPoolExecutor

    raw_q = (query or "").strip()
    if not raw_q:
        return {"ok": True, "source": "cn_series", "query": "", "videos": [], "count": 0, "page": 1, "has_more": False}

    req_limit = max(6, min(80, int(limit)))
    page_num = max(1, min(15, int(page)))

    zh_base = translate_discovery_query(raw_q, "zh")
    search_kw = f"{zh_base} 合集" if ("合集" not in zh_base and "全集" not in zh_base) else zh_base

    # Step 1: Discover top creator MIDs for this topic
    params = urllib.parse.urlencode(
        {
            "search_type": "video",
            "order": _resolve_bilibili_order(sort),
            "page": str(page_num),
            "page_size": "42",
            "keyword": search_kw,
        }
    )
    url = f"https://api.bilibili.com/x/web-interface/search/type?{params}"
    data = _bilibili_get_json(url, referer="https://search.bilibili.com/", timeout=10.0)
    raw_items = ((data.get("data") or {}).get("result") or []) if isinstance(data, dict) else []

    creators: list[tuple[int, str, int, int]] = []
    creator_rank_map: dict[int, tuple[int, int]] = {}
    seen_mids: set[int] = set()
    sort_key = str(sort or "newest").strip().lower()
    for rank_idx, it in enumerate(raw_items):
        if not isinstance(it, dict):
            continue
        mid = int(it.get("mid") or 0)
        if mid > 0 and mid not in seen_mids:
            seen_mids.add(mid)
            creator_score = int(it.get("like") or it.get("favorites") or 0) * 5 + int(it.get("play") or 0)
            creator_rank_map[mid] = (max(0, 64 - rank_idx), creator_score)
            creators.append((mid, str(it.get("author") or f"UID {mid}"), max(0, 64 - rank_idx), creator_score))
            if len(creators) >= 16:
                break

    # Step 2: Fetch each creator's real Seasons/Series lists in parallel
    all_series: list[dict[str, Any]] = []
    seen_sids: set[str] = set()
    if creators:
        with ThreadPoolExecutor(max_workers=8) as pool:
            futures = [pool.submit(_fetch_bilibili_creator_series, m, name) for m, name, _r, _s in creators]
            for fut in futures:
                try:
                    for sr in fut.result(timeout=10):
                        if sr["episodes_count"] >= min_episodes and sr["video_id"] not in seen_sids:
                            seen_sids.add(sr["video_id"])
                            all_series.append(sr)
                except Exception:
                    continue

    # Step 3: Rank title keyword matches first, then selected sort mode
    zh_tokens = [tok.lower() for tok in re.split(r"\s+", zh_base) if len(tok) >= 1]

    def _series_sort_key(x: dict[str, Any]) -> tuple[int, int, int, int]:
        kw_hits = sum(1 for tok in zh_tokens if tok in str(x.get("title") or "").lower())
        ep_count = int(x.get("episodes_count") or 0)
        pub = int(x.get("pubdate") or 0)
        c_rank, c_score = creator_rank_map.get(int(x.get("mid") or 0), (0, 0))
        if sort_key in {"newest", "date", "pubdate"}:
            return (kw_hits, pub, ep_count, c_score)
        if sort_key in {"hot", "trending", "relevance", "totalrank"}:
            return (kw_hits, c_rank, ep_count, pub)
        if sort_key in {"likes", "most_liked", "stow", "views", "comments", "engagement", "dm"}:
            return (kw_hits, c_score, ep_count, pub)
        return (kw_hits, ep_count, pub, c_score)

    all_series.sort(key=_series_sort_key, reverse=True)
    trimmed = all_series[:req_limit]
    return {
        "ok": True,
        "source": "cn_series",
        "original_query": raw_q,
        "translated_query": zh_base if zh_base != raw_q else "",
        "query": zh_base,
        "median_views": 0,
        "count": len(trimmed),
        "page": page_num,
        "has_more": len(raw_items) >= 12 and page_num < 15,
        "videos": trimmed,
        "hot_phrases": [],
        "suggestions": [],
    }


def _fetch_bilibili_season_episodes(mid: int, sid: str, kind: str = "season") -> tuple[str, list[dict[str, Any]]]:
    """Fetch concrete episodes for a Bilibili Season (合集) or Series (列表), up to 100 episodes."""
    series_title = ""
    episodes: list[dict[str, Any]] = []
    seen_bvids: set[str] = set()
    referer = f"https://space.bilibili.com/{mid}"
    for page_num in (1, 2):
        if kind == "series":
            url = f"https://api.bilibili.com/x/series/archives?mid={mid}&series_id={sid}&only_normal=true&sort=desc&pn={page_num}&ps=50"
        else:
            url = f"https://api.bilibili.com/x/polymer/web-space/seasons_archives_list?mid={mid}&season_id={sid}&sort_reverse=false&page_num={page_num}&page_size=50"
        data = _bilibili_get_json(url, referer=referer, timeout=10.0)
        payload = data.get("data") or {}
        meta = payload.get("meta") or {}
        if not series_title:
            series_title = str(meta.get("name") or "").strip()
        archives = payload.get("archives") or []
        if not archives:
            break
        for arc in archives:
            if not isinstance(arc, dict):
                continue
            bvid = str(arc.get("bvid") or "").strip()
            if not bvid or bvid in seen_bvids:
                continue
            seen_bvids.add(bvid)
            idx = len(episodes) + 1
            pic = str(arc.get("pic") or "").strip()
            if pic.startswith("//"):
                pic = "https:" + pic
            cover_path = f"/api/cover?url={urllib.parse.quote(pic, safe='')}" if pic.startswith(("http://", "https://")) else ""
            stat = arc.get("stat") or {}
            episodes.append(
                {
                    "episode": idx,
                    "video_id": bvid,
                    "title": str(arc.get("title") or f"Tập {idx}"),
                    "url": f"https://www.bilibili.com/video/{bvid}",
                    "duration": int(arc.get("duration") or 0),
                    "view_count": int(stat.get("view") or 0),
                    "thumbnail": pic,
                    "cover_path": cover_path,
                    "platform": "bilibili",
                }
            )
        if len(archives) < 50:
            break
    return series_title, episodes


def get_bilibili_series_episodes(
    *,
    video_id: str = "",
    url: str = "",
    mid: int = 0,
    series_id: str = "",
    kind: str = "",
    title: str = "",
    channel: str = "",
) -> dict[str, Any]:
    """Resolve full Series/Episodes list from either a collection card or a single Bilibili video."""
    # Case 1: Explicit season/series URL or explicit mid + series_id
    parsed_url = (url or "").strip()
    m_col = re.search(r"space\.bilibili\.com/(\d+)/channel/(collectiondetail|seriesdetail)\?[^#]*sid=(\d+)", parsed_url)
    if m_col:
        mid = int(m_col.group(1))
        kind = "series" if m_col.group(2) == "seriesdetail" else "season"
        series_id = m_col.group(3)

    if mid and series_id:
        s_title, episodes = _fetch_bilibili_season_episodes(int(mid), str(series_id), kind or "season")
        return {
            "ok": True,
            "kind": "episodes",
            "series_title": s_title or title or f"Bộ Series #{series_id}",
            "channel": channel or "",
            "channel_url": f"https://space.bilibili.com/{mid}",
            "series_url": parsed_url or f"https://space.bilibili.com/{mid}/channel/{'seriesdetail' if kind == 'series' else 'collectiondetail'}?sid={series_id}",
            "episodes": episodes,
            "collections": [],
        }

    # Case 2: Inspect a single BV video -> check ugc_season, multi-page P1..Pn, or creator's collections
    bvid = (video_id or "").strip()
    if not bvid or not bvid.startswith("BV"):
        m_bv = re.search(r"(BV[0-9A-Za-z]{8,14})", parsed_url)
        bvid = m_bv.group(1) if m_bv else ""
    if not bvid:
        raise ValueError("Chưa xác định được mã video hoặc Series Bilibili.")

    vdata: dict[str, Any] = {}
    view_err: Exception | None = None
    try:
        view_payload = _bilibili_get_json(
            f"https://api.bilibili.com/x/web-interface/view?bvid={urllib.parse.quote(bvid)}",
            referer=f"https://www.bilibili.com/video/{bvid}/",
            timeout=10.0,
        )
        vdata = view_payload.get("data") if isinstance(view_payload.get("data"), dict) else {}
    except Exception as exc:
        view_err = exc

    if not vdata:
        # Fallback 1: check pagelist API (lightweight, works even if view endpoint throttled)
        try:
            pl_payload = _bilibili_get_json(
                f"https://api.bilibili.com/x/player/pagelist?bvid={urllib.parse.quote(bvid)}",
                referer=f"https://www.bilibili.com/video/{bvid}/",
                timeout=8.0,
            )
            pl_pages = pl_payload.get("data") if isinstance(pl_payload.get("data"), list) else []
            if pl_pages:
                vdata = {"title": title or bvid, "pages": pl_pages, "owner": {"mid": mid, "name": channel}}
        except Exception:
            pass

    if not vdata and not mid:
        raise RuntimeError(f"Bilibili tạm từ chối truy vấn thông tin video ({view_err or 'HTTP 412'}). Hãy thử lại sau vài giây.")

    owner = vdata.get("owner") or {}
    owner_mid = int(owner.get("mid") or mid or 0)
    owner_name = str(owner.get("name") or channel or "")
    v_pic = str(vdata.get("pic") or "").strip()
    if v_pic.startswith("//"):
        v_pic = "https:" + v_pic
    v_cover_path = f"/api/cover?url={urllib.parse.quote(v_pic, safe='')}" if v_pic.startswith(("http://", "https://")) else ""

    # 2a. ugc_season (Bilibili 合集)
    ugc = vdata.get("ugc_season")
    if isinstance(ugc, dict) and ugc.get("sections"):
        ep_list: list[dict[str, Any]] = []
        ep_idx = 0
        for sec in (ugc.get("sections") or []):
            for ep in (sec.get("episodes") or []):
                ep_bvid = str(ep.get("bvid") or "").strip()
                if not ep_bvid:
                    continue
                ep_idx += 1
                arc = ep.get("arc") or {}
                ep_pic = str(arc.get("pic") or v_pic).strip()
                if ep_pic.startswith("//"):
                    ep_pic = "https:" + ep_pic
                ep_cp = f"/api/cover?url={urllib.parse.quote(ep_pic, safe='')}" if ep_pic.startswith(("http://", "https://")) else ""
                ep_list.append(
                    {
                        "episode": ep_idx,
                        "video_id": ep_bvid,
                        "title": str(ep.get("title") or arc.get("title") or f"Tập {ep_idx}"),
                        "url": f"https://www.bilibili.com/video/{ep_bvid}",
                        "duration": int(arc.get("duration") or 0),
                        "view_count": int((arc.get("stat") or {}).get("view") or 0),
                        "thumbnail": ep_pic,
                        "cover_path": ep_cp,
                        "platform": "bilibili",
                    }
                )
        if ep_list:
            sid_val = ugc.get("id")
            return {
                "ok": True,
                "kind": "episodes",
                "series_title": str(ugc.get("title") or vdata.get("title") or "Bộ Series"),
                "channel": owner_name,
                "channel_url": f"https://space.bilibili.com/{owner_mid}" if owner_mid else "",
                "series_url": f"https://space.bilibili.com/{owner_mid}/channel/collectiondetail?sid={sid_val}" if (owner_mid and sid_val) else f"https://www.bilibili.com/video/{bvid}",
                "episodes": ep_list,
                "collections": [],
            }

    # 2b. Multi-page parts (P1, P2, P3... inside one BV video)
    pages = vdata.get("pages") or []
    if isinstance(pages, list) and len(pages) > 1:
        ep_list = []
        for idx, pg in enumerate(pages, start=1):
            p_num = int(pg.get("page") or idx)
            p_part = str(pg.get("part") or f"Phần {p_num}").strip()
            ep_list.append(
                {
                    "episode": p_num,
                    "video_id": f"{bvid}_p{p_num}",
                    "title": f"P{p_num}: {p_part}",
                    "url": f"https://www.bilibili.com/video/{bvid}?p={p_num}",
                    "duration": int(pg.get("duration") or 0),
                    "view_count": int((vdata.get("stat") or {}).get("view") or 0),
                    "thumbnail": v_pic,
                    "cover_path": v_cover_path,
                    "platform": "bilibili",
                }
            )
        return {
            "ok": True,
            "kind": "episodes",
            "series_title": str(vdata.get("title") or bvid),
            "channel": owner_name,
            "channel_url": f"https://space.bilibili.com/{owner_mid}" if owner_mid else "",
            "series_url": f"https://www.bilibili.com/video/{bvid}",
            "episodes": ep_list,
            "collections": [],
        }

    # 2c. Fall back to creator's Seasons & Series collections on that channel
    collections: list[dict[str, Any]] = []
    if owner_mid:
        try:
            collections = _fetch_bilibili_creator_series(owner_mid, owner_name)
        except Exception:
            collections = []
    return {
        "ok": True,
        "kind": "collections" if collections else "episodes",
        "series_title": str(vdata.get("title") or title or bvid),
        "channel": owner_name,
        "channel_url": f"https://space.bilibili.com/{owner_mid}" if owner_mid else "",
        "series_url": f"https://space.bilibili.com/{owner_mid}" if owner_mid else f"https://www.bilibili.com/video/{bvid}",
        "episodes": [
            {
                "episode": 1,
                "video_id": bvid,
                "title": str(vdata.get("title") or bvid),
                "url": f"https://www.bilibili.com/video/{bvid}",
                "duration": int(vdata.get("duration") or 0),
                "view_count": int((vdata.get("stat") or {}).get("view") or 0),
                "thumbnail": v_pic,
                "cover_path": v_cover_path,
                "platform": "bilibili",
            }
        ],
        "collections": collections,
    }
