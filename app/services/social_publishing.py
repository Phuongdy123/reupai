"""Publish finished videos using explicitly supplied or DPAPI-stored provider credentials."""
import base64
import json
import os
from pathlib import Path
import re
import threading
import time
from urllib.parse import urlsplit
import uuid

import httpx

from runtime_paths import get_config_dir
from services.gemini_oauth import _dpapi_decrypt, _dpapi_encrypt
from services.social_identity import SOCIAL_BASE_URL

FACEBOOK = "https://graph.facebook.com/v22.0"
TIKTOK = "https://open.tiktokapis.com/v2"
PROVIDERS = {"facebook", "tiktok"}
_REFRESH_WINDOW_SECONDS = 120
_jobs = {}
_lock = threading.Lock()
_storage_lock = threading.RLock()


def _headers(token):
    if not isinstance(token, str) or not 10 <= len(token) <= 4096 or not re.fullmatch(r"[\x21-\x7e]+", token):
        raise ValueError("Access token không hợp lệ.")
    return {"Authorization": f"Bearer {token}"}


def _result(response, platform):
    try:
        body = response.json()
    except Exception:
        body = {}
    err_obj = body.get("error") if isinstance(body, dict) and isinstance(body.get("error"), dict) else {}
    err_msg = str(err_obj.get("message") or "").strip()
    if platform == "Facebook" and str(err_obj.get("code")) == "190":
        raise PermissionError("Facebook Access Token đã hết hạn hoặc không hợp lệ. Hãy kết nối lại.")
    if platform == "Facebook" and str(err_obj.get("code")) in {"10", "200"}:
        detail = f" ({err_msg[:140]})" if err_msg else ""
        raise PermissionError(f"Facebook chưa cấp quyền truy cập Fanpage.{detail}")
    if response.status_code in {401, 403}:
        detail = f" ({err_msg[:140]})" if err_msg else ""
        raise PermissionError(f"{platform} từ chối token hoặc quyền đăng.{detail}")
    if not response.is_success:
        detail = f": {err_msg[:160]}" if err_msg else f" (HTTP {response.status_code})"
        raise RuntimeError(f"{platform} chưa xử lý được yêu cầu{detail}.")
    result = body if isinstance(body, dict) else {}
    error = result.get("error", {}) if isinstance(result.get("error"), dict) else {}
    if error.get("code") not in {None, "ok"}:
        code = str(error["code"])
        if not re.fullmatch(r"[A-Za-z0-9_]{1,64}", code):
            code = "unknown"
        detail = f" — {err_msg[:140]}" if err_msg else ""
        raise RuntimeError(f"{platform} từ chối yêu cầu ({code}){detail}.")
    return result


def _facebook_get(path: str, headers: dict, **params):
    try:
        return httpx.get(f"{FACEBOOK}{path}", headers=headers, params=params, timeout=15)
    except httpx.RequestError as error:
        raise RuntimeError("Không kết nối được Facebook Graph API. Kiểm tra mạng rồi thử lại.") from error


def _resolve_facebook_pages_from_user_token(headers: dict) -> list[dict]:
    response = _facebook_get("/me/accounts", headers, fields="id,name,access_token", limit="50")
    data = _result(response, "Facebook")
    pages = []
    for item in (data.get("data") or []):
        if not isinstance(item, dict):
            continue
        pid = str(item.get("id") or "").strip()
        ptok = str(item.get("access_token") or "").strip()
        if pid and ptok and re.fullmatch(r"\d+", pid):
            pages.append({"id": pid, "name": str(item.get("name") or pid), "token": ptok})
    return pages


def destination(provider, token):
    headers = _headers(token)
    if provider == "facebook":
        response = _facebook_get("/me", headers, fields="id,name,category,category_list")
        if response.is_success:
            result = _result(response, "Facebook")
            is_page = bool(result.get("category")) or "category_list" in result
            if is_page and re.fullmatch(r"\d+", str(result.get("id", ""))):
                return {"id": str(result["id"]), "name": str(result.get("name") or "Facebook Page")}
        else:
            # A valid User Token can return code 100 for a Page-only field.
            try:
                graph_error = response.json().get("error", {})
            except (ValueError, AttributeError):
                graph_error = {}
            if not (response.status_code == 400 and isinstance(graph_error, dict) and str(graph_error.get("code")) == "100"):
                _result(response, "Facebook")
        pages = _resolve_facebook_pages_from_user_token(headers)
        if pages:
            first = pages[0]
            return {"id": first["id"], "name": first["name"], "_resolved_token": first["token"], "_resolved_pages": pages}
        raise PermissionError("Facebook không trả về Fanpage nào. Hãy chọn Trang khi cấp quyền hoặc dùng Page Access Token. User Token cần quyền pages_show_list.")
    if provider == "tiktok":
        result = _result(httpx.get(f"{TIKTOK}/user/info/", headers=headers,
                                  params={"fields": "open_id,display_name"}, timeout=15), "TikTok")
        user = result.get("data", {}).get("user", {})
        if user.get("open_id") and user.get("display_name"):
            return {"id": user["open_id"], "name": user["display_name"]}
        raise PermissionError("TikTok cần quyền user.info.basic để xác nhận tài khoản.")
    raise ValueError("Nền tảng không hợp lệ.")


def _facebook(token, page_id, message, video):
    headers = _headers(token)
    if video is None:
        response = httpx.post(f"{FACEBOOK}/{page_id}/feed", headers=headers,
                              data={"message": message}, timeout=30)
    else:
        with video.open("rb") as source:
            response = httpx.post(f"https://graph-video.facebook.com/v22.0/{page_id}/videos",
                                  headers=headers, data={"description": message, "published": "true"},
                                  files={"source": ("video.mp4", source, "video/mp4")}, timeout=120)
    identifier = _result(response, "Facebook").get("id")
    if not identifier or not re.fullmatch(r"\d+(?:_\d+)?", str(identifier)):
        raise RuntimeError("Facebook chưa trả mã bài đăng hoặc video.")
    return {"state": "complete", "url": f"https://www.facebook.com/{identifier}"}


def _tiktok(token, video, progress):
    size = video.stat().st_size
    if not 0 < size <= 4 * 1024 ** 3:
        raise ValueError("Video TikTok phải có kích thước lớn hơn 0 và không quá 4 GB.")
    chunk_size = min(size, 16 * 1024 ** 2)
    count = size // chunk_size
    headers = _headers(token)
    response = httpx.post(f"{TIKTOK}/post/publish/inbox/video/init/", headers=headers, timeout=30,
                          json={"source_info": {"source": "FILE_UPLOAD", "video_size": size,
                                                "chunk_size": chunk_size, "total_chunk_count": count}})
    target = _result(response, "TikTok").get("data", {})
    url = urlsplit(target.get("upload_url", ""))
    if url.scheme != "https" or not (url.hostname or "").endswith(".tiktokapis.com") or url.username or url.password:
        raise RuntimeError("TikTok chưa cung cấp địa chỉ tải video hợp lệ.")
    with video.open("rb") as source, httpx.Client(timeout=90) as client:
        for index in range(count):
            start = index * chunk_size
            length = size - start if index == count - 1 else chunk_size
            data = source.read(length)
            if len(data) != length:
                raise RuntimeError("Video đã thay đổi trong lúc tải.")
            sent = client.put(url.geturl(), content=data, headers={"Content-Type": "video/mp4",
                              "Content-Range": f"bytes {start}-{start + length - 1}/{size}"})
            if sent.status_code != (201 if index == count - 1 else 206):
                raise RuntimeError(f"TikTok chưa nhận được video (HTTP {sent.status_code}).")
            progress(round(95 * (start + length) / size))
    publish_id = target.get("publish_id")
    if not publish_id:
        raise RuntimeError("TikTok chưa trả mã theo dõi video.")
    return {"state": "sent", "publish_id": publish_id}


def _validate_provider(provider: str) -> str:
    value = str(provider or "").strip().lower()
    if value not in PROVIDERS:
        raise ValueError("Nền tảng không hợp lệ.")
    return value


def _storage_root(owner: str, provider: str) -> Path:
    return get_config_dir() / "social" / str(uuid.UUID(str(owner))) / _validate_provider(provider)


def _save_connection(owner: str, provider: str, record: dict) -> None:
    path = _storage_root(owner, provider) / "connection.dat"
    path.parent.mkdir(parents=True, exist_ok=True)
    payload = json.dumps(record, ensure_ascii=False).encode("utf-8")
    encrypted = b"DPAPI:" + base64.b64encode(_dpapi_encrypt(payload)) if os.name == "nt" else payload
    temporary = path.with_name(path.name + "." + uuid.uuid4().hex + ".tmp")
    temporary.write_bytes(encrypted)
    temporary.replace(path)


def _load_connection(owner: str, provider: str) -> dict | None:
    try:
        path = _storage_root(owner, provider) / "connection.dat"
        payload = path.read_bytes()
        if payload.startswith(b"DPAPI:"):
            payload = _dpapi_decrypt(base64.b64decode(payload[6:]))
        data = json.loads(payload)
        return data if isinstance(data, dict) else None
    except (OSError, ValueError, TypeError):
        return None


def _safe_pages(pages) -> list[dict]:
    if not isinstance(pages, list):
        return []
    safe = []
    for page in pages:
        if not isinstance(page, dict):
            continue
        page_id = str(page.get("id") or "").strip()
        if not page_id:
            continue
        safe.append({"id": page_id, "name": str(page.get("name") or page_id)})
    return safe


def _safe_status(owner: str, provider: str, data: dict | None, *, needs_reauthorization: bool = False, error: str = "") -> dict:
    connected = bool(data and data.get("token")) and not needs_reauthorization
    return {
        "account_id": str(owner),
        "provider": provider,
        "connected": connected,
        "needs_reauthorization": bool(needs_reauthorization),
        "target": data.get("target") if data else None,
        "pages": _safe_pages(data.get("pages")) if data and provider == "facebook" else [],
        "has_refresh_token": bool(data and data.get("refresh_token")),
        "expires_at": data.get("expires_at") if data else None,
        "error": error,
    }


def _refresh_tiktok_token(owner: str, data: dict, account_token: str | None) -> dict:
    refresh_token = str(data.get("refresh_token") or "").strip()
    if not refresh_token or not account_token:
        raise PermissionError("Quyền TikTok đã hết hạn. Hãy kết nối lại TikTok.")
    try:
        response = httpx.post(
            f"{SOCIAL_BASE_URL}/api/social/oauth/refresh",
            headers={"Authorization": f"Bearer {account_token}"},
            json={"provider": "tiktok", "refresh_token": refresh_token},
            timeout=20,
        )
    except httpx.HTTPError as error:
        raise RuntimeError("Không thể làm mới kết nối TikTok. Kiểm tra mạng rồi thử lại.") from error
    if response.status_code in {401, 403}:
        raise PermissionError("Quyền TikTok đã hết hạn hoặc bị thu hồi. Hãy kết nối lại TikTok.")
    if not response.is_success:
        raise RuntimeError(f"Chưa làm mới được kết nối TikTok (HTTP {response.status_code}).")
    refreshed = response.json()
    new_token = str(refreshed.get("access_token") or "").strip()
    if not new_token:
        raise PermissionError("TikTok không cấp lại access token. Hãy kết nối lại TikTok.")
    expires_in = refreshed.get("expires_in")
    expires_at = time.time() + int(expires_in) if isinstance(expires_in, (int, float)) and expires_in > 0 else data.get("expires_at")
    updated = {
        **data,
        "token": new_token,
        "refresh_token": str(refreshed.get("refresh_token") or refresh_token).strip(),
        "expires_at": expires_at,
        "updated_at": time.time(),
    }
    _save_connection(owner, "tiktok", updated)
    return updated


def save_connection(owner: str, provider: str, payload: dict) -> dict:
    prov = _validate_provider(provider)
    if not isinstance(payload, dict):
        raise ValueError("Dữ liệu kết nối không hợp lệ.")
    token = str(payload.get("token") or "").strip()
    _headers(token)
    target_raw = destination(prov, token)
    resolved_pages = target_raw.pop("_resolved_pages", None) if isinstance(target_raw, dict) else None
    resolved_token = target_raw.pop("_resolved_token", None) if isinstance(target_raw, dict) else None
    if prov == "facebook" and resolved_token:
        token = str(resolved_token)
    target = target_raw
    now = time.time()
    record: dict[str, object] = {
        "token": token,
        "target": target,
        "updated_at": now,
    }
    if prov == "facebook":
        cleaned_pages = []
        raw_pages = resolved_pages or payload.get("pages") or []
        for page in raw_pages:
            if not isinstance(page, dict):
                continue
            pid = str(page.get("id") or "").strip()
            ptoken = str(page.get("token") or "").strip()
            if re.fullmatch(r"\d+", pid) and pid != target["id"] and ptoken:
                cleaned_pages.append({"id": pid, "name": str(page.get("name") or pid), "token": ptoken})
        cleaned_pages.insert(0, {"id": target["id"], "name": target["name"], "token": token})
        record["pages"] = cleaned_pages
    else:
        refresh_token = str(payload.get("refresh_token") or "").strip()
        expires_in = payload.get("expires_in")
        if refresh_token:
            record["refresh_token"] = refresh_token
        if isinstance(expires_in, (int, float)) and expires_in > 0:
            record["expires_at"] = now + float(expires_in)
    with _storage_lock:
        _save_connection(owner, prov, record)
    return _safe_status(owner, prov, record)


def select_page(owner: str, provider: str, page_id: str) -> dict:
    prov = _validate_provider(provider)
    if prov != "facebook":
        raise ValueError("Chỉ Facebook Fanpage hỗ trợ chọn trang.")
    pid = str(page_id or "").strip()
    if not pid:
        raise ValueError("Hãy chọn Fanpage hợp lệ.")
    with _storage_lock:
        data = _load_connection(owner, prov)
        if not data:
            raise PermissionError("Hãy kết nối Facebook Page trước.")
        pages = data.get("pages") if isinstance(data.get("pages"), list) else []
        chosen = next((p for p in pages if isinstance(p, dict) and str(p.get("id") or "") == pid and p.get("token")), None)
        if not chosen:
            raise FileNotFoundError("Không tìm thấy Fanpage đã lưu.")
        target = destination("facebook", str(chosen["token"]))
        if target["id"] != pid or "_resolved_token" in target:
            raise PermissionError("Token không thuộc Fanpage đã chọn. Hãy kết nối lại Facebook.")
        updated = {
            **data,
            "token": str(chosen["token"]),
            "target": target,
            "updated_at": time.time(),
        }
        _save_connection(owner, prov, updated)
    return _safe_status(owner, prov, updated)


def disconnect(owner: str, provider: str) -> None:
    prov = _validate_provider(provider)
    with _storage_lock:
        path = _storage_root(owner, prov) / "connection.dat"
        try:
            path.unlink(missing_ok=True)
        except OSError:
            pass


def resolve_token(owner: str, provider: str, explicit_token: str | None = None, *, account_token: str | None = None) -> tuple[str, dict | None]:
    prov = _validate_provider(provider)
    explicit = str(explicit_token or "").strip() if explicit_token else ""
    if explicit:
        _headers(explicit)
        return explicit, None
    with _storage_lock:
        data = _load_connection(owner, prov)
        if not data or not data.get("token"):
            label = "Facebook Page" if prov == "facebook" else "TikTok"
            raise PermissionError(f"Hãy kết nối {label} trước khi đăng video.")
        if prov == "tiktok":
            expires_at = data.get("expires_at")
            if expires_at is not None and time.time() >= float(expires_at) - _REFRESH_WINDOW_SECONDS:
                data = _refresh_tiktok_token(owner, data, account_token)
        token = str(data["token"])
        _headers(token)
        return token, data


def connection_status(owner: str, provider: str, *, account_token: str | None = None) -> dict:
    prov = _validate_provider(provider)
    with _storage_lock:
        data = _load_connection(owner, prov)
        if not data:
            return _safe_status(owner, prov, None)
        if prov == "tiktok":
            expires_at = data.get("expires_at")
            if expires_at is not None and time.time() >= float(expires_at) - _REFRESH_WINDOW_SECONDS:
                if data.get("refresh_token") and account_token:
                    try:
                        data = _refresh_tiktok_token(owner, data, account_token)
                    except PermissionError as error:
                        return _safe_status(owner, prov, data, needs_reauthorization=True, error=str(error))
                    except RuntimeError as error:
                        return _safe_status(owner, prov, data, needs_reauthorization=False, error=str(error))
                else:
                    return _safe_status(owner, prov, data, needs_reauthorization=True, error="Quyền TikTok đã hết hạn. Hãy kết nối lại TikTok.")
        return _safe_status(owner, prov, data)


def start(owner, provider, payload, video: Path | None, *, account_token: str | None = None):
    if payload.get("confirmed") is not True:
        raise ValueError("Hãy xác nhận trước khi gửi bài.")
    request_id = str(uuid.UUID(str(payload.get("request_id", ""))))
    message = str(payload.get("message") or "").strip()
    if len(message) > 5000 or (provider == "facebook" and not message and video is None):
        raise ValueError("Hãy nhập nội dung tối đa 5.000 ký tự.")
    if provider == "tiktok" and video is None:
        raise ValueError("Hãy chọn video thành phẩm.")
    token, _ = resolve_token(owner, provider, payload.get("token"), account_token=account_token)
    target = destination(provider, token)
    if target["id"] != payload.get("target_id"):
        raise PermissionError("Tài khoản đích đã thay đổi. Hãy kiểm tra lại trước khi gửi.")
    if provider == "facebook":
        token = target.get("_resolved_token", token)
    key = (owner, provider, request_id)
    with _lock:
        for old_key, job in list(_jobs.items()):
            if job["state"] != "uploading" and time.monotonic() - job["started"] > 86400:
                del _jobs[old_key]
        if key in _jobs:
            return status(owner, provider, request_id, locked=True)
        _jobs[key] = {"state": "uploading", "percent": 0, "started": time.monotonic()}

    def update(**values):
        with _lock:
            _jobs[key].update(values)

    def run():
        try:
            result = _facebook(token, target["id"], message, video) if provider == "facebook" else _tiktok(token, video, lambda percent: update(percent=percent))
            update(**result, percent=100)
        except (ValueError, RuntimeError, PermissionError) as error:
            update(state="failed", error=str(error))
        except Exception:
            update(state="failed", error="Chưa xác nhận được kết quả. Kiểm tra trên nền tảng trước khi thử lại.")

    threading.Thread(target=run, daemon=True, name=f"reupai-{provider}-publish").start()
    return status(owner, provider, request_id)


def status(owner, provider, request_id, *, locked=False):
    if not locked:
        with _lock:
            return status(owner, provider, request_id, locked=True)
    job = _jobs.get((owner, provider, request_id))
    if not job:
        raise FileNotFoundError("Không tìm thấy lượt gửi này.")
    return {"id": request_id, **{key: value for key, value in job.items() if key != "started"}}
