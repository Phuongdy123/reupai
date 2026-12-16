"""Standalone localhost adapter for the ReupAI Local Engine.

This process keeps the existing pipeline in place and exposes a small,
authenticated API for a future web frontend. It intentionally binds to
127.0.0.1 only.
"""

import secrets
import shutil
import sys
import html
import os
import re
import time
import hashlib
import json
import threading
from functools import lru_cache
from pathlib import Path
from urllib.parse import quote, urlsplit, parse_qs, unquote
from types import SimpleNamespace
from typing import Annotated, Any, Literal

APP_DIR = Path(__file__).resolve().parent
if str(APP_DIR) not in sys.path:
    sys.path.insert(0, str(APP_DIR))

# Importing the compatibility handlers from web.server must not bootstrap the
# legacy dashboard account database. Local Engine access is protected by its
# own origin-scoped browser authorization flow.
os.environ.setdefault("REUP_LOCAL_ENGINE", "1")

import uvicorn
from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, HTMLResponse, RedirectResponse, Response
from starlette.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from runtime_paths import (
    get_downloads_dir,
    get_local_token_path,
    get_output_dir,
    get_runtime_root,
    get_config_dir,
    ensure_runtime_dirs,
)
from services.job_db import ensure_job_schema, list_active_jobs, recover_interrupted_jobs
from services.engine_runtime import (
    acquire_instance_lock,
    release_instance_lock,
    runtime_diagnostics,
)
from web.server import (
    DownloadRequest,
    PageRequest,
    ProcessRequest,
    RenderEditRequest,
    SourceRequest,
    SourceSearchRequest,
    AutoGlossaryExtractRequest,
    api_auto_extract_glossary,
    api_download,
    api_process,
    api_output_edit,
    api_output_rerender,
    api_process_status,
    api_process_stop,
    api_videos,
    api_videos_page,
    api_videos_search,
    load_job_history,
    scan_downloaded_library,
    scan_outputs_library,
    invalidate_library_scan_cache,
    dashboard_data,
    api_cover,
    api_result,
    api_stream,
    preview_source_video,
    local_source_for_process,
    job_dir_for,
    find_result_file,
    validate_channel,
    validate_video_id,
    library_source,
    active_download_count,
)
from services.library_api import (
    CollectionCreateBody,
    CollectionVideoBody,
    CollectionVideosBody,
    DirectVideoBody,
    FavoriteBody,
    SavedSeriesBody,
    SavedSourceBody,
    SavedSourcePatchBody,
    UiStateBody,
    api_add_collection_video,
    api_add_collection_videos,
    api_collections,
    api_create_collection,
    api_delete_collection,
    api_delete_saved_series,
    api_delete_source,
    api_direct_video,
    api_get_ui_state,
    api_library_videos,
    api_list_saved_series,
    api_meta,
    api_patch_source,
    api_put_ui_state,
    api_remove_collection_video,
    api_save_series,
    api_save_source,
    api_saved_sources,
    api_series,
    api_toggle_favorite,
)


from services.windows_distribution import distribution_info


ENGINE_VERSION = "0.2.79"
ENGINE_CAPABILITIES = {
    "verified_updates": not distribution_info()["managedUpdates"],
    "store_updates": distribution_info()["channel"] == "msix",
    "google_oauth_browser_fallback": True,
    "gemini_project_discovery": True,
    "gemini_project_creation": True,
    "direct_authorization": True,
    "media_tickets": True,
    "runtime_readiness": True,
    "gemini_google_oauth": True,
    "gemini_api_enablement": True,
    "gemini_auto_repair": True,
    "google_gemini_login": True,
    "workspace_assistant": True,
    "billing_ledger": True,
    "source_language": True,
    "subtitle_ocr": True,
    "manual_subtitle_translation": True,
    "reviewed_translations": True,
    "output_subtitle_edit": True,
    "subtitle_srt_export": True,
    "youtube_publishing": True,
    "gemini_thumbnail_artwork": True,
    "thumbnail_shorts": True,
    "translation_model_selection": True,
    "social_publish": True,
    "subtitle_styles": True,
    "desktop_client": True,
    "social_connection_storage": True,
    "ultra_clean_inpainting": True,
    "desktop_power_suite": True,
    "discovery_suite": True,
    "auto_pipeline_studio": True,
    "recap_studio": True,
    "offline_studio": True,
    "background_runner": True,
}
LOCAL_TOKEN_PATH = get_local_token_path()
ensure_runtime_dirs()


def load_or_create_token() -> str:
    if LOCAL_TOKEN_PATH.exists():
        value = LOCAL_TOKEN_PATH.read_text(encoding="utf-8").strip()
        if value:
            return value
    value = secrets.token_urlsafe(48)
    LOCAL_TOKEN_PATH.parent.mkdir(parents=True, exist_ok=True)
    LOCAL_TOKEN_PATH.write_text(value, encoding="utf-8")
    return value


LOCAL_TOKEN = load_or_create_token()
AUTH_GRANTS_PATH = get_config_dir() / "authorization_grants.json"


def _allowed_origins() -> list[str]:
    configured = os.getenv("REUP_ENGINE_ALLOWED_ORIGINS")
    if configured:
        return [origin.strip().rstrip("/") for origin in configured.split(",") if origin.strip()]
    # Development defaults.  Production only needs this environment variable
    # changed to the deployed web origin.
    return [
        "https://www.reupai.cloud",
        "https://reupai.cloud",
        "http://localhost:3001",
        "http://127.0.0.1:3001",
        "http://localhost:3000",
        "http://127.0.0.1:3000",
        "http://localhost:3010",
        "http://127.0.0.1:3010",
        "http://localhost:8000",
        "http://127.0.0.1:8000",
    ]


ALLOWED_ORIGINS = _allowed_origins()
LOCAL_SELF_ORIGIN = "http://127.0.0.1:17888"
AUTH_CODE_TTL_SECONDS = 120
SESSION_TTL_SECONDS = 30 * 24 * 60 * 60
_authorization_codes: dict[str, dict[str, object]] = {}
_browser_sessions: dict[str, dict[str, object]] = {}
_media_tickets: dict[str, dict[str, object]] = {}
MEDIA_TICKET_TTL_SECONDS = 15 * 60


def _grant_fingerprint(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def _installation_fingerprint() -> str:
    # The master token never leaves the engine.  Its fingerprint binds grants
    # to this local installation without persisting another raw secret.
    return _grant_fingerprint(LOCAL_TOKEN)


def _load_authorization_grants() -> dict[str, dict[str, str]]:
    try:
        data = json.loads(AUTH_GRANTS_PATH.read_text(encoding="utf-8"))
    except (FileNotFoundError, OSError, ValueError, TypeError):
        return {}
    if not isinstance(data, dict):
        return {}
    return {
        str(origin): record
        for origin, record in data.items()
        if isinstance(record, dict) and isinstance(record.get("fingerprint"), str)
    }


def _save_authorization_grants(grants: dict[str, dict[str, str]]) -> None:
    AUTH_GRANTS_PATH.parent.mkdir(parents=True, exist_ok=True)
    temporary = AUTH_GRANTS_PATH.with_suffix(".tmp")
    temporary.write_text(json.dumps(grants, ensure_ascii=False, indent=2), encoding="utf-8")
    temporary.replace(AUTH_GRANTS_PATH)


def _mint_browser_session(origin: str) -> str:
    session_token = secrets.token_urlsafe(48)
    _browser_sessions[session_token] = {
        "expires_at": time.time() + SESSION_TTL_SECONDS,
        "client_origin": origin,
    }
    return session_token


def _issue_browser_authorization(origin: str) -> dict[str, object]:
    """Persist one origin grant and issue a session without exposing LOCAL_TOKEN."""
    grant = secrets.token_urlsafe(48)
    grants = _load_authorization_grants()
    grants[origin] = {
        "fingerprint": _grant_fingerprint(grant),
        "installation": _installation_fingerprint(),
        "created_at": str(int(time.time())),
    }
    _save_authorization_grants(grants)

    # Keep every unexpired browser session for this origin alive.  A user may
    # open ReupAI in several tabs (or sign in with another web account) while
    # all pages control the same Local Engine on this machine.  Older builds
    # revoked the first page as soon as a second page connected.

    return {
        "session_token": _mint_browser_session(origin),
        "grant": grant,
        "expires_in": SESSION_TTL_SECONDS,
        "engine": "ReupAI",
    }


_update_manager = None
_update_init_lock = threading.Lock()


def get_update_manager():
    global _update_manager
    with _update_init_lock:
        if _update_manager is None:
            from services.engine_updates import UpdateManager
            from services.engine_runtime import bundled_resource
            _update_manager = UpdateManager(
                ENGINE_VERSION, get_runtime_root() / "updates",
                lambda: bool(list_active_jobs(limit=1) or active_download_count()),
                install_dir=Path(sys.executable).resolve().parent if getattr(sys, "frozen", False) else None,
                helper=bundled_resource("app", "assets", "update-installer.ps1"),
            )
    return _update_manager


app = FastAPI(title="ReupAI Local Engine", version=ENGINE_VERSION)

@app.middleware("http")
async def update_work_gate(request: Request, call_next):
    path = request.url.path
    is_work = path.startswith("/api/") and not (
        path in {"/api/health", "/api/status"} or path.startswith("/api/updates")
    )
    if not is_work:
        return await call_next(request)
    updater = get_update_manager()
    if not updater.enter_work():
        return JSONResponse({"detail": "ReupAI đang cài bản cập nhật. Hãy chờ kết nối lại."}, status_code=503)
    try:
        return await call_next(request)
    finally:
        updater.leave_work()


app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=False,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "Range", "X-ReupAI-Account"],
    expose_headers=["Content-Disposition", "Content-Range", "Accept-Ranges", "Content-Length"],
    # HTTPS frontends (Vercel/custom domain) trigger the browser's Private
    # Network Access preflight when they call the loopback engine. This stays
    # restricted to ALLOWED_ORIGINS; it does not make the engine public.
    allow_private_network=True,
)


@app.on_event("startup")
def local_engine_startup():
    # Importing web.server reuses its pipeline functions, but FastAPI does not
    # run startup handlers registered on that other app. Recovery therefore
    # has to be registered on the Local Engine app itself.
    acquire_instance_lock()
    ensure_job_schema()
    threading.Thread(target=get_update_manager().check, daemon=True, name="reupai-release-check").start()
    interrupted = recover_interrupted_jobs()
    if interrupted:
        print(f"[Local Engine] marked interrupted jobs: {interrupted}")


@app.on_event("shutdown")
def local_engine_shutdown():
    if _update_manager is not None:
        _update_manager.cancelled.set()
    release_instance_lock()


@app.get("/", response_class=HTMLResponse)
def engine_root():
    return HTMLResponse(
        "<html><head><title>ReupAI Local Engine</title></head>"
        "<body><h1>ReupAI Local Engine</h1>"
        f"<p>status: running</p><p>version: {ENGINE_VERSION}</p><p>port: 17888</p>"
        "</body></html>"
    )


@app.get("/desktop", response_class=HTMLResponse)
def desktop_bootloader():
    from services.desktop_client import get_desktop_target_url, get_web_app_url

    target_url = get_desktop_target_url()
    web_url = get_web_app_url()
    safe_target = json.dumps(target_url)
    safe_web = json.dumps(web_url)
    safe_probe = json.dumps(f"{web_url}/api/engine/release")
    safe_version = html.escape(ENGINE_VERSION)
    return HTMLResponse(
        f"""<!doctype html>
<html lang="vi">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>ReupAI</title>
  <style>
    :root {{ color-scheme: dark; }}
    body {{
      margin: 0; min-height: 100vh; display: grid; place-items: center;
      font-family: "Segoe UI", system-ui, -apple-system, sans-serif;
      background: radial-gradient(circle at top, #171c28 0%, #0b0d13 65%);
      color: #f3f5f8;
    }}
    .card {{
      width: min(440px, calc(100vw - 32px)); padding: 28px; border-radius: 18px;
      background: rgba(18, 22, 32, 0.92); border: 1px solid rgba(255,255,255,0.1);
      box-shadow: 0 24px 60px rgba(0,0,0,0.45); text-align: center;
    }}
    .badge {{
      display: inline-block; padding: 4px 10px; border-radius: 999px; font-size: 12px;
      background: rgba(255,255,255,0.08); color: #cbd5e1; margin-bottom: 14px;
    }}
    h1 {{ margin: 0 0 8px; font-size: 22px; }}
    p {{ margin: 0 0 20px; font-size: 14px; line-height: 1.5; color: #94a3b8; }}
    .actions {{ display: none; gap: 10px; flex-wrap: wrap; justify-content: center; }}
    .actions.is-visible {{ display: flex; }}
    button, a.btn {{
      cursor: pointer; border-radius: 10px; padding: 10px 14px; font-size: 13px;
      font-weight: 600; text-decoration: none; border: 1px solid rgba(255,255,255,0.14);
      background: rgba(255,255,255,0.06); color: #f8fafc;
    }}
    button.primary {{ background: #f8fafc; color: #0b0d13; border-color: #f8fafc; }}
  </style>
</head>
<body>
  <main class="card">
    <span class="badge">ReupAI Desktop · Engine v{safe_version}</span>
    <h1 id="title">Đang mở ReupAI…</h1>
    <p id="message">Local Engine đã sẵn sàng. Đang kết nối vào không gian làm việc của bạn.</p>
    <div id="actions" class="actions">
      <a class="btn primary" id="offlineBtn" href="/offline">Vào Studio Offline ngay</a>
      <button type="button" id="retryBtn">Thử kết nối lại</button>
      <a class="btn" id="webBtn" href="{html.escape(web_url)}" target="_blank" rel="noopener noreferrer">Mở bản Web</a>
      <a class="btn" href="/">Trạng thái Engine</a>
    </div>
  </main>
  <script>
    const TARGET_URL = {safe_target};
    const PROBE_URL = {safe_probe};
    const titleEl = document.getElementById("title");
    const msgEl = document.getElementById("message");
    const actionsEl = document.getElementById("actions");
    const retryBtn = document.getElementById("retryBtn");
    let offlineRedirectTimer = null;
    async function boot() {{
      if (offlineRedirectTimer) {{ clearTimeout(offlineRedirectTimer); offlineRedirectTimer = null; }}
      actionsEl.classList.remove("is-visible");
      titleEl.textContent = "Đang mở ReupAI…";
      msgEl.textContent = "Local Engine đã sẵn sàng. Đang kết nối vào không gian làm việc của bạn.";
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 4500);
      try {{
        await fetch(PROBE_URL, {{ mode: "no-cors", cache: "no-store", signal: controller.signal }});
        clearTimeout(timer);
        window.location.replace(TARGET_URL);
      }} catch (_err) {{
        clearTimeout(timer);
        titleEl.textContent = "Đang chạy ở chế độ Offline";
        msgEl.textContent = "Không có kết nối Internet tới ReupAI Web. Đang tự chuyển sang Studio Offline cục bộ trên máy…";
        actionsEl.classList.add("is-visible");
        offlineRedirectTimer = setTimeout(() => {{
          window.location.replace("/offline");
        }}, 1200);
      }}
    }}
    retryBtn.addEventListener("click", boot);
    boot();
  </script>
</body>
</html>""",
        headers={"Cache-Control": "no-store"},
    )


@app.get("/offline", response_class=HTMLResponse)
def offline_studio_page():
    from services.desktop_client import get_desktop_target_url, get_web_app_url
    from services.offline_studio import render_offline_studio_html

    _cleanup_auth_state()
    session_token = _mint_browser_session(LOCAL_SELF_ORIGIN)
    return HTMLResponse(
        render_offline_studio_html(
            session_token=session_token,
            engine_version=ENGINE_VERSION,
            web_url=get_web_app_url(),
            desktop_target_url=get_desktop_target_url(),
        ),
        headers={"Cache-Control": "no-store"},
    )


@app.post("/api/desktop/focus")
def desktop_focus(
    authorization: Annotated[str | None, Header()] = None,
    origin: Annotated[str | None, Header()] = None,
):
    # Only the local desktop launcher (with LOCAL_TOKEN and no browser Origin)
    # may focus or launch the desktop window.
    if origin:
        raise HTTPException(status_code=403, detail="Chỉ tiến trình desktop nội bộ mới có quyền điều khiển cửa sổ.")
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Local Engine token không hợp lệ.")
    token = authorization.removeprefix("Bearer ").strip()
    if not secrets.compare_digest(token, LOCAL_TOKEN):
        raise HTTPException(status_code=401, detail="Local Engine token không hợp lệ.")
    from services.desktop_client import desktop_controller

    return desktop_controller.open_desktop()


def require_token(
    authorization: Annotated[str | None, Header()] = None,
    origin: Annotated[str | None, Header()] = None,
):
    clean_origin = origin.rstrip("/") if origin else ""
    is_local_self_origin = clean_origin == LOCAL_SELF_ORIGIN
    if clean_origin and clean_origin not in ALLOWED_ORIGINS and not is_local_self_origin:
        raise HTTPException(status_code=403, detail="Origin chưa được cho phép.")
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Local Engine token không hợp lệ.")
    token = authorization.removeprefix("Bearer ").strip()
    if not is_local_self_origin and secrets.compare_digest(token, LOCAL_TOKEN):
        return True
    session = _browser_sessions.get(token)
    if session is not None and float(session.get("expires_at", 0)) > time.time():
        session_origin = str(session.get("client_origin", ""))
        if is_local_self_origin and session_origin != LOCAL_SELF_ORIGIN:
            raise HTTPException(status_code=403, detail="Origin chưa được cho phép.")
        if clean_origin and clean_origin != session_origin:
            raise HTTPException(status_code=401, detail="Browser session không thuộc origin này.")
        return True
    if is_local_self_origin:
        raise HTTPException(status_code=403, detail="Origin chưa được cho phép.")
    if session is not None:
        _browser_sessions.pop(token, None)
    raise HTTPException(status_code=401, detail="Local Engine token không hợp lệ.")


def _validate_origin(origin: str) -> str:
    normalized = origin.strip().rstrip("/")
    if normalized not in ALLOWED_ORIGINS:
        raise HTTPException(status_code=400, detail="Origin chưa được cho phép trong Local Engine.")
    return normalized


def _cleanup_auth_state() -> None:
    now = time.time()
    for code, record in list(_authorization_codes.items()):
        if float(record["expires_at"]) <= now:
            _authorization_codes.pop(code, None)
    for token, session in list(_browser_sessions.items()):
        if float(session.get("expires_at", 0)) <= now:
            _browser_sessions.pop(token, None)
    for ticket, record in list(_media_tickets.items()):
        if float(record.get("expires_at", 0)) <= now or record.get("session") not in _browser_sessions:
            _media_tickets.pop(ticket, None)


@app.get("/authorize", response_class=HTMLResponse)
def authorize_page(client_origin: str, redirect_uri: str, state: str = ""):
    """Render the local one-click consent page without exposing local_token."""
    origin = _validate_origin(client_origin)
    if not redirect_uri.startswith(origin + "/"):
        raise HTTPException(status_code=400, detail="Callback phải thuộc client origin.")
    safe_origin = html.escape(origin, quote=True)
    safe_redirect = html.escape(redirect_uri, quote=True)
    safe_state = html.escape(state, quote=True)
    return f"""<!doctype html>
<html lang='vi'><head><meta charset='utf-8'><title>Kết nối ReupAI</title>
<style>body{{font-family:system-ui;background:#0b1120;color:#e5e7eb;display:grid;place-items:center;min-height:100vh;margin:0}}main{{max-width:460px;background:#111827;border:1px solid #334155;border-radius:16px;padding:32px;box-shadow:0 20px 60px #0006}}h1{{margin-top:0}}p{{color:#a5b4fc;line-height:1.5}}button{{width:100%;border:0;border-radius:10px;padding:13px;background:#7c5cff;color:white;font-weight:700;cursor:pointer}}small{{display:block;margin-top:18px;color:#94a3b8}}</style></head>
<body><main><h1>Cho phép kết nối ReupAI?</h1><p>Trang web <strong>{safe_origin}</strong> sẽ được phép điều khiển Local Engine trên máy này.</p>
<form method='post' action='/api/authorize/approve'><input type='hidden' name='client_origin' value='{safe_origin}'><input type='hidden' name='redirect_uri' value='{safe_redirect}'><input type='hidden' name='state' value='{safe_state}'><button type='submit'>Cho phép</button></form>
<small>local_token chỉ được giữ trong Local Engine và không được gửi cho trình duyệt.</small></main></body></html>"""


@app.post("/api/authorize/approve")
def approve_authorization(
    client_origin: str = Form(...),
    redirect_uri: str = Form(...),
    state: str = Form(""),
):
    _cleanup_auth_state()
    origin = _validate_origin(client_origin)
    if not redirect_uri.startswith(origin + "/"):
        raise HTTPException(status_code=400, detail="Callback phải thuộc client origin.")
    authorization = _issue_browser_authorization(origin)
    code = secrets.token_urlsafe(32)
    _authorization_codes[code] = {
        "client_origin": origin,
        "redirect_uri": redirect_uri,
        "expires_at": time.time() + AUTH_CODE_TTL_SECONDS,
        "grant": authorization["grant"],
    }
    separator = "&" if "?" in redirect_uri else "?"
    location = f"{redirect_uri}{separator}code={code}"
    if state:
        location += f"&state={state}"
    return RedirectResponse(url=location, status_code=303)


@app.post("/api/authorize/connect")
def connect_authorization(
    payload: dict[str, str],
    origin: Annotated[str | None, Header()] = None,
):
    """Authorize a user-initiated one-click connection from an allowed web origin."""
    _cleanup_auth_state()
    client_origin = _validate_origin(str(payload.get("client_origin", "")))
    if not origin or origin.rstrip("/") != client_origin:
        raise HTTPException(status_code=403, detail="Yêu cầu cấp quyền không thuộc trang ReupAI hợp lệ.")
    return _issue_browser_authorization(client_origin)


@app.post("/api/authorize/token")
def exchange_authorization_code(payload: dict[str, str], origin: Annotated[str | None, Header()] = None):
    _cleanup_auth_state()
    code = str(payload.get("code", ""))
    client_origin = _validate_origin(str(payload.get("client_origin", "")))
    if origin and origin.rstrip("/") != client_origin:
        raise HTTPException(status_code=403, detail="Authorization code không thuộc origin này.")
    origin = client_origin
    record = _authorization_codes.pop(code, None)
    if not record or record["client_origin"] != origin:
        raise HTTPException(status_code=400, detail="Authorization code không hợp lệ hoặc đã hết hạn.")
    grant = str(record.get("grant", ""))
    grants = _load_authorization_grants()
    saved = grants.get(origin)
    if not grant or not saved or saved.get("fingerprint") != _grant_fingerprint(grant):
        raise HTTPException(status_code=403, detail="Authorization grant không hợp lệ.")
    session_token = _mint_browser_session(origin)
    return {
        "session_token": session_token,
        "grant": grant,
        "expires_in": SESSION_TTL_SECONDS,
        "engine": "ReupAI",
    }


@app.post("/api/authorize/session")
def refresh_browser_session(payload: dict[str, str], origin: Annotated[str | None, Header()] = None):
    _cleanup_auth_state()
    client_origin = _validate_origin(str(payload.get("client_origin", "")))
    if origin and origin.rstrip("/") != client_origin:
        raise HTTPException(status_code=403, detail="Authorization grant không thuộc origin này.")
    origin = client_origin
    grant = str(payload.get("grant", ""))
    saved = _load_authorization_grants().get(origin)
    if (
        not grant
        or not saved
        or saved.get("fingerprint") != _grant_fingerprint(grant)
        or saved.get("installation") != _installation_fingerprint()
    ):
        raise HTTPException(status_code=401, detail="Authorization grant không hợp lệ hoặc đã bị thu hồi.")
    session_token = _mint_browser_session(origin)
    return {"session_token": session_token, "expires_in": SESSION_TTL_SECONDS, "engine": "ReupAI"}


@app.post("/api/authorize/revoke")
def revoke_session(
    payload: dict[str, str] | None = None,
    _: bool = Depends(require_token),
    authorization: Annotated[str | None, Header()] = None,
    origin: Annotated[str | None, Header()] = None,
):
    token = (authorization or "").removeprefix("Bearer ").strip()
    session = _browser_sessions.get(token)
    client_origin = _validate_origin(str(payload.get("client_origin", ""))) if payload else str((session or {}).get("client_origin", ""))
    if session and client_origin != session.get("client_origin"):
        raise HTTPException(status_code=403, detail="Chỉ có thể thu hồi quyền của origin hiện tại.")
    if origin and client_origin and origin.rstrip("/") != client_origin:
        raise HTTPException(status_code=403, detail="Không thể thu hồi quyền của origin khác.")
    _browser_sessions.pop(token, None)
    if client_origin:
        grants = _load_authorization_grants()
        if grants.pop(client_origin, None) is not None:
            _save_authorization_grants(grants)
        for token, session in list(_browser_sessions.items()):
            if session.get("client_origin") == client_origin:
                _browser_sessions.pop(token, None)
    return {"revoked": True}


@app.get("/api/health")
def health():
    return {
        "ok": True,
        "engine": "ReupAI",
        "version": ENGINE_VERSION,
        "status": "ready",
        "capabilities": ENGINE_CAPABILITIES,
        "distribution": get_update_manager().distribution,
    }


@app.get("/api/status")
def status(_: bool = Depends(require_token)):
    usage = shutil.disk_usage(get_runtime_root())
    return {
        "engine_running": True,
        "pid": os.getpid(),
        "version": ENGINE_VERSION,
        "capabilities": ENGINE_CAPABILITIES,
        "active_jobs": len(list_active_jobs(limit=20)),
        "distribution": get_update_manager().distribution,
        "active_downloads": active_download_count(),
        "storage": {
            "root": str(get_runtime_root()),
            "downloads": str(get_downloads_dir()),
            "output": str(get_output_dir()),
            "free_space": usage.free,
        },
    }


@app.get("/api/updates")
def update_status(_: bool = Depends(require_token)):
    return get_update_manager().snapshot()


@app.post("/api/updates/check")
def update_check(_: bool = Depends(require_token)):
    threading.Thread(target=get_update_manager().check, daemon=True).start()
    return get_update_manager().snapshot()


@app.post("/api/updates/start")
def update_start(_: bool = Depends(require_token)):
    try:
        return get_update_manager().start()
    except ValueError as error:
        raise HTTPException(status_code=409, detail=str(error)) from error


@app.post("/api/updates/cancel")
def update_cancel(_: bool = Depends(require_token)):
    try:
        return get_update_manager().cancel()
    except ValueError as error:
        raise HTTPException(status_code=409, detail=str(error)) from error


@app.get("/api/diagnostics")
def diagnostics(_: bool = Depends(require_token)):
    details = runtime_diagnostics()
    details.update({
        "engine": "ReupAI",
        "version": ENGINE_VERSION,
        "active_jobs": list_active_jobs(limit=50),
        "active_downloads": active_download_count(),
        "allowed_origins": ALLOWED_ORIGINS,
    })
    return details


@app.post("/api/diagnostics/whisper")
def diagnostics_whisper(_: bool = Depends(require_token)):
    """Probe the native speech stack in a child so a bad DLL cannot kill Engine."""
    from services.transcriber import _ensure_native_runtime

    try:
        _ensure_native_runtime()
    except Exception as error:
        return {"ready": False, "message": str(error)[:600]}
    return {"ready": True, "message": "Whisper và CTranslate2 đã nạp thành công."}


@app.post("/api/engine/groq-key")
async def save_groq_api_key(request: Request, _: bool = Depends(require_token)):
    """Save or clear optional free Groq API key in local engine.env for fallback translation."""
    try:
        raw_body = await request.body()
        payload = json.loads(raw_body.decode("utf-8")) if raw_body else {}
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise HTTPException(status_code=422, detail="Dữ liệu Groq API Key gửi lên không hợp lệ.") from error
    if not isinstance(payload, dict):
        raise HTTPException(status_code=422, detail="Dữ liệu Groq API Key phải là JSON object.")
    raw_key = str(payload.get("groq_api_key") or "").strip()
    if raw_key and (len(raw_key) < 12 or any(ch.isspace() for ch in raw_key)):
        raise HTTPException(status_code=422, detail="Groq API Key không hợp lệ (không chứa khoảng trắng, tối thiểu 12 ký tự).")
    env_path = get_config_dir() / "engine.env"
    env_path.parent.mkdir(parents=True, exist_ok=True)
    lines = env_path.read_text(encoding="utf-8").splitlines() if env_path.is_file() else []
    kept = [ln for ln in lines if not ln.lstrip().startswith("GROQ_API_KEY=")]
    if raw_key:
        kept.append(f"GROQ_API_KEY={raw_key}")
        os.environ["GROQ_API_KEY"] = raw_key
    else:
        os.environ.pop("GROQ_API_KEY", None)
    tmp = env_path.with_suffix(".env.tmp")
    tmp.write_text("\n".join(kept).rstrip() + ("\n" if kept else ""), encoding="utf-8")
    tmp.replace(env_path)
    return {"ok": True, "groq_api_key_configured": bool(raw_key)}


@app.get("/api/gemini/oauth")
def gemini_oauth_status(_: bool = Depends(require_token)):
    from services.gemini_oauth import status as oauth_status
    return oauth_status()


def youtube_owner(x_reupai_account: Annotated[str | None, Header()] = None, _: bool = Depends(require_token)):
    from services.social_identity import account_for_token
    try:
        return account_for_token(x_reupai_account or "")
    except PermissionError as error:
        raise HTTPException(status_code=403, detail=str(error)) from error
    except RuntimeError as error:
        raise HTTPException(status_code=503, detail=str(error)) from error


def _youtube_call(function, *args, **kwargs):
    try:
        return function(*args, **kwargs)
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    except PermissionError as error:
        raise HTTPException(status_code=409, detail=str(error)) from error
    except FileNotFoundError as error:
        raise HTTPException(status_code=404, detail=str(error)) from error
    except RuntimeError as error:
        raise HTTPException(status_code=503, detail=str(error)) from error
    except Exception as error:
        # Do not send Google credentials, response bodies or local paths to the browser.
        raise HTTPException(status_code=503, detail="YouTube chưa hoàn tất yêu cầu. Kiểm tra kết nối và thử lại.") from error


@app.get("/api/youtube/connection")
def youtube_connection(owner: str = Depends(youtube_owner)):
    from services.youtube_publishing import connection_status
    return _youtube_call(connection_status, owner)


@app.post("/api/youtube/connect")
def youtube_connect(owner: str = Depends(youtube_owner)):
    from services.youtube_publishing import start_connection
    return _youtube_call(start_connection, owner)


@app.delete("/api/youtube/connection")
def youtube_disconnect(owner: str = Depends(youtube_owner)):
    from services.youtube_publishing import disconnect
    _youtube_call(disconnect, owner)
    return {"ok": True}


def _youtube_video(payload, owner):
    if payload.get("account_id") != owner:
        raise HTTPException(status_code=403, detail="Tài khoản đã thay đổi. Hãy mở lại cửa sổ đăng YouTube.")
    video_id = validate_video_id(str(payload.get("video_id", "")))
    channel = validate_channel(str(payload.get("channel", "default")))
    mode = payload.get("mode", "subtitle")
    if mode not in {"subtitle", "voiceover"}:
        raise HTTPException(status_code=400, detail="Chỉ đăng video thành phẩm, không đăng file SRT.")
    video = find_result_file(channel, video_id, mode)
    if not video:
        raise HTTPException(status_code=404, detail="Không tìm thấy video thành phẩm. Làm mới thư viện rồi thử lại.")
    return video


@app.post("/api/youtube/thumbnails")
def youtube_thumbnails(payload: dict, owner: str = Depends(youtube_owner)):
    from services.youtube_publishing import thumbnail_choices
    return {"images": _youtube_call(thumbnail_choices, _youtube_video(payload, owner))}


@app.post("/api/youtube/thumbnail-artwork")
def youtube_thumbnail_artwork(payload: dict, owner: str = Depends(youtube_owner)):
    from services.youtube_publishing import generate_thumbnail_artwork
    _youtube_video(payload, owner)
    return _youtube_call(generate_thumbnail_artwork, payload.get("reference"), payload.get("prompt"))


@app.post("/api/youtube/suggest")
def youtube_suggest(payload: dict, owner: str = Depends(youtube_owner)):
    from services.youtube_publishing import suggest_metadata
    images = payload.get("images", [])
    if not isinstance(images, list) or len(images) > 3:
        raise HTTPException(status_code=400, detail="Chỉ chọn tối đa 3 ảnh để gợi ý nội dung.")
    return _youtube_call(suggest_metadata, _youtube_video(payload, owner), str(payload.get("title", "")),
                         str(payload.get("instructions", "")), images)


@app.get("/api/youtube/social/{provider}/connection")
def social_connection_get(
    provider: str,
    owner: str = Depends(youtube_owner),
    x_reupai_account: Annotated[str | None, Header()] = None,
):
    from services.social_publishing import connection_status
    return _youtube_call(connection_status, owner, provider, account_token=x_reupai_account)


@app.post("/api/youtube/social/{provider}/connection")
def social_connection_save(provider: str, payload: dict, owner: str = Depends(youtube_owner)):
    from services.social_publishing import save_connection
    return _youtube_call(save_connection, owner, provider, payload)


@app.patch("/api/youtube/social/{provider}/connection")
def social_connection_select_page(provider: str, payload: dict, owner: str = Depends(youtube_owner)):
    from services.social_publishing import select_page
    return _youtube_call(select_page, owner, provider, str(payload.get("page_id") or ""))


@app.delete("/api/youtube/social/{provider}/connection")
def social_connection_delete(provider: str, owner: str = Depends(youtube_owner)):
    from services.social_publishing import disconnect
    _youtube_call(disconnect, owner, provider)
    return {"ok": True}


@app.post("/api/youtube/social/{provider}/destination")
def social_destination(provider: str, payload: dict, owner: str = Depends(youtube_owner)):
    from services.social_publishing import destination
    target = _youtube_call(destination, provider, payload.get("token"))
    return {"id": target["id"], "name": target["name"]}


@app.post("/api/youtube/social/{provider}/publish")
def social_publish(
    provider: str,
    payload: dict,
    owner: str = Depends(youtube_owner),
    x_reupai_account: Annotated[str | None, Header()] = None,
):
    from services.social_publishing import start
    video = _youtube_video(payload, owner) if provider == "tiktok" or payload.get("include_video") is True else None
    return _youtube_call(start, owner, provider, payload, video, account_token=x_reupai_account)


@app.get("/api/youtube/social/{provider}/publish/{request_id}")
def social_publish_status(provider: str, request_id: str, owner: str = Depends(youtube_owner)):
    from services.social_publishing import status
    return _youtube_call(status, owner, provider, request_id)


@app.post("/api/youtube/uploads")
def youtube_upload(payload: dict, owner: str = Depends(youtube_owner)):
    from services.youtube_publishing import start_upload
    return _youtube_call(start_upload, owner, _youtube_video(payload, owner), payload)


@app.get("/api/youtube/uploads/{job_id}")
def youtube_upload_status(job_id: str, owner: str = Depends(youtube_owner)):
    from services.youtube_publishing import upload_status
    return _youtube_call(upload_status, owner, job_id)


@app.get("/api/youtube/videos/{youtube_video_id}/status")
def youtube_video_copyright_status(youtube_video_id: str, owner: str = Depends(youtube_owner)):
    from services.youtube_publishing import check_video_copyright_status
    return _youtube_call(check_video_copyright_status, owner, youtube_video_id)


@app.post("/api/assistant")
def workspace_assistant(payload: dict, _: bool = Depends(require_token)):
    from services.assistant_service import ask_assistant

    try:
        return ask_assistant(
            message=payload.get("message") if isinstance(payload.get("message"), str) else "",
            kind=payload.get("kind") if isinstance(payload.get("kind"), str) else "question",
            mode=payload.get("mode") if isinstance(payload.get("mode"), str) else "subtitle",
            image_data=payload.get("image_data") if isinstance(payload.get("image_data"), str) else None,
            target_image_data=payload.get("target_image_data") if isinstance(payload.get("target_image_data"), str) else None,
            video_context=payload.get("video_context") if isinstance(payload.get("video_context"), dict) else None,
        )
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    except RuntimeError as error:
        raise HTTPException(status_code=503, detail=str(error)) from error


@app.post("/api/copyright/check")
def copyright_check(payload: dict, _: bool = Depends(require_token)):
    from services.copyright_checker import check_video_copyright

    raw_video_id = str(payload.get("video_id") or "").strip()
    raw_channel = str(payload.get("channel") or "default").strip() or "default"
    mode = str(payload.get("mode") or "voiceover").strip() or "voiceover"
    video_path = None
    if raw_video_id:
        try:
            vid = validate_video_id(raw_video_id)
            ch = validate_channel(raw_channel)
            video_path = find_result_file(ch, vid, mode) or local_source_for_process(vid, ch)
        except Exception:
            video_path = None

    orig_vol = payload.get("original_volume")
    try:
        orig_vol_float = float(orig_vol) if orig_vol is not None else 1.0
    except (TypeError, ValueError):
        orig_vol_float = 1.0

    return check_video_copyright(
        video_path=video_path,
        title=str(payload.get("title") or ""),
        description=str(payload.get("description") or ""),
        url=str(payload.get("url") or ""),
        mode=mode,
        original_volume=orig_vol_float,
        music_url=str(payload.get("music_url") or ""),
        auto_brand_blur=bool(payload.get("auto_brand_blur")),
        has_blur_region=bool(payload.get("has_blur_region")),
        use_ai=bool(payload.get("use_ai", True)),
        audd_api_token=str(payload.get("audd_api_token") or ""),
        acrcloud_host=str(payload.get("acrcloud_host") or ""),
        acrcloud_access_key=str(payload.get("acrcloud_access_key") or ""),
        acrcloud_access_secret=str(payload.get("acrcloud_access_secret") or ""),
    )


@app.post("/api/shorts/highlights")
def shorts_highlights(payload: dict, _: bool = Depends(require_token)):
    from services.shorts_highlighter import cut_short_highlight_clip, suggest_viral_highlights

    raw_video_id = str(payload.get("video_id") or "").strip()
    raw_channel = str(payload.get("channel") or "default").strip() or "default"
    mode = str(payload.get("mode") or "voiceover").strip() or "voiceover"
    title = str(payload.get("title") or "")
    duration_seconds = float(payload.get("duration_seconds") or 0.0)
    cut = bool(payload.get("cut"))
    clip_index = payload.get("clip_index")

    if not raw_video_id:
        raise HTTPException(status_code=400, detail="Thiếu video_id.")
    vid = validate_video_id(raw_video_id)
    ch = validate_channel(raw_channel)
    jdir = job_dir_for(ch, vid)
    srt_path = next(
        (p for p in (jdir / "vietnamese.srt", jdir / "chinese.srt") if p.is_file()),
        None,
    )
    clips = payload.get("clips") if isinstance(payload.get("clips"), list) else None
    if not clips:
        clips = suggest_viral_highlights(
            srt_path=srt_path,
            title=title,
            duration_seconds=duration_seconds,
            max_clips=int(payload.get("max_clips") or 4),
        )

    if cut:
        source_video = find_result_file(ch, vid, mode) or local_source_for_process(vid, ch)
        if not source_video or not Path(source_video).is_file():
            raise HTTPException(status_code=404, detail="Không tìm thấy file video nguồn hoặc thành phẩm để cắt Shorts.")
        shorts_dir = jdir / "shorts"
        shorts_dir.mkdir(parents=True, exist_ok=True)
        for idx, clip in enumerate(clips):
            if clip_index is not None and idx != int(clip_index):
                continue
            out_name = f"{vid}_short_{idx + 1}.mp4"
            out_path = shorts_dir / out_name
            cut_short_highlight_clip(
                source_video=Path(source_video),
                output_path=out_path,
                start=float(clip.get("start") or 0.0),
                end=float(clip.get("end") or 30.0),
            )
            clip["file_path"] = str(out_path)
            clip["download_url"] = f"/api/shorts/file/{ch}/{vid}/{out_name}"

    return {"ok": True, "video_id": vid, "channel": ch, "clips": clips}


@app.get("/api/shorts/file/{channel}/{video_id}/{filename}")
def shorts_download(channel: str, video_id: str, filename: str, _: bool = Depends(require_token)):
    ch = validate_channel(channel)
    vid = validate_video_id(video_id)
    safe_name = Path(filename).name
    target = job_dir_for(ch, vid) / "shorts" / safe_name
    if not target.is_file():
        raise HTTPException(status_code=404, detail="Không tìm thấy file Short.")
    return FileResponse(str(target), filename=safe_name, media_type="video/mp4")


@app.post("/api/series/merge")
def series_merge(payload: dict, _: bool = Depends(require_token)):
    from services.series_merger import merge_series_videos

    items = payload.get("items") if isinstance(payload.get("items"), list) else []
    mode = str(payload.get("mode") or "voiceover").strip() or "voiceover"
    series_name = str(payload.get("series_name") or "full_bo").strip() or "full_bo"
    video_paths: list[Path] = []
    titles: list[str] = []
    first_ch = "default"
    for idx, item in enumerate(items, start=1):
        if not isinstance(item, dict) or not item.get("video_id"):
            continue
        vid = validate_video_id(str(item["video_id"]))
        ch = validate_channel(str(item.get("channel") or "default"))
        if idx == 1:
            first_ch = ch
        found = find_result_file(ch, vid, mode)
        if found and Path(found).is_file():
            video_paths.append(Path(found))
            titles.append(str(item.get("title") or f"Tập {idx}"))

    if len(video_paths) < 2:
        raise HTTPException(status_code=400, detail="Cần ít nhất 2 tập đã render thành phẩm để gộp Full Bộ.")

    safe_slug = "".join(c if c.isalnum() or c in "-_" else "_" for c in series_name)[:48].strip("_") or "full_bo"
    out_name = f"{safe_slug}_{mode}_full.mp4"
    first_vid = validate_video_id(str(items[0]["video_id"]))
    out_dir = job_dir_for(first_ch, first_vid).parent / "_series_merged"
    out_path = out_dir / out_name
    result = merge_series_videos(video_paths, titles, out_path)
    result["download_url"] = f"/api/series/file/{first_ch}/{out_name}"
    return {"ok": True, **result}


@app.get("/api/series/file/{channel}/{filename}")
def series_merged_download(channel: str, filename: str, _: bool = Depends(require_token)):
    return _serve_series_file(channel, filename)


def _serve_series_file(channel: str, filename: str):
    ch = validate_channel(channel)
    safe_name = Path(filename).name
    target = (get_runtime_root() / "channels" / ch / "jobs" / "_series_merged" / safe_name).resolve()
    if not target.is_file():
        raise HTTPException(status_code=404, detail="Không tìm thấy file Full Bộ đã gộp.")
    return FileResponse(str(target), filename=safe_name, media_type="video/mp4")


@app.post("/api/thumbnails/auto-hook")
def thumbnails_auto_hook(payload: dict, _: bool = Depends(require_token)):
    from services.thumbnail_generator import generate_hook_thumbnail

    raw_video_id = str(payload.get("video_id") or "").strip()
    raw_channel = str(payload.get("channel") or "default").strip() or "default"
    mode = str(payload.get("mode") or "voiceover").strip() or "voiceover"
    hook_text = str(payload.get("hook_text") or payload.get("title") or "")
    sub_text = str(payload.get("sub_text") or "")
    episode_badge = str(payload.get("episode_badge") or "")
    template = payload.get("template") if isinstance(payload.get("template"), dict) else None
    ts = float(payload.get("timestamp_seconds") or 12.0)
    if not raw_video_id:
        raise HTTPException(status_code=400, detail="Thiếu video_id.")
    vid = validate_video_id(raw_video_id)
    ch = validate_channel(raw_channel)
    source = find_result_file(ch, vid, mode) or local_source_for_process(ch, vid)
    if not source or not Path(source).is_file():
        raise HTTPException(status_code=404, detail="Không tìm thấy file video để tạo thumbnail.")
    data_url = generate_hook_thumbnail(
        Path(source),
        hook_text,
        timestamp_seconds=ts,
        template=template,
        sub_text=sub_text,
        episode_badge=episode_badge,
    )
    return {"ok": True, "thumbnail": data_url}


@app.post("/api/music/pixabay")
def music_pixabay_search(payload: dict, _: bool = Depends(require_token)):
    import urllib.parse
    import urllib.request

    api_key = str(payload.get("api_key") or "").strip()
    query = str(payload.get("query") or "epic cinematic").strip() or "epic cinematic"
    if not api_key:
        raise HTTPException(status_code=400, detail="Chưa cấu hình Pixabay API Key.")
    url = f"https://pixabay.com/api/videos/?key={urllib.parse.quote(api_key)}&q={urllib.parse.quote(query)}&per_page=5"
    # Note: Pixabay audio/music uses official partner endpoint or freesound; fallback cleanly
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "ReupAI/1.0"})
        with urllib.request.urlopen(req, timeout=15) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        return {"ok": True, "hits": data.get("hits", [])[:5]}
    except Exception as err:
        raise HTTPException(status_code=502, detail=f"Lỗi kết nối Pixabay: {err}") from err


@app.get("/api/music/presets")
def music_presets(_: bool = Depends(require_token)):
    from services.bgm_library import list_bgm_presets
    return {"ok": True, "presets": list_bgm_presets()}


@app.get("/api/music/preset/{mood}")
def music_preset_audio(mood: str, _: bool = Depends(require_token)):
    return _serve_bgm_preset(mood)


def _serve_bgm_preset(mood: str):
    from services.bgm_library import get_or_generate_bgm_preset
    cache_dir = get_runtime_root() / "channels" / "default" / "jobs" / "_bgm_cache"
    wav_path = get_or_generate_bgm_preset(mood, cache_dir)
    return FileResponse(str(wav_path), media_type="audio/wav", filename=wav_path.name)


@app.post("/api/youtube/seo-trends")
def youtube_seo_trends(
    payload: dict,
    x_reupai_account: Annotated[str | None, Header()] = None,
    _: bool = Depends(require_token),
):
    from services.youtube_seo import analyze_youtube_seo_trends
    owner = ""
    if x_reupai_account:
        try:
            from services.social_identity import account_for_token
            owner = account_for_token(x_reupai_account)
        except Exception:
            owner = ""
    try:
        return analyze_youtube_seo_trends(str(payload.get("query") or ""), owner=owner)
    except ValueError as err:
        raise HTTPException(status_code=400, detail=str(err)) from err


@app.post("/api/gemini/oauth/start")
def gemini_oauth_start(payload: dict[str, str] | None = None, _: bool = Depends(require_token)):
    from services.gemini_oauth import start_authorization
    try:
        values = payload or {}
        return start_authorization(nonce_hash=values.get("nonce_hash"), open_browser=values.get("browser") != "web", return_to=values.get("return_to"))
    except RuntimeError as error:
        raise HTTPException(status_code=409, detail=str(error)) from error
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error


@app.post("/api/gemini/oauth/login-result")
def gemini_oauth_login_result(payload: dict[str, str], _: bool = Depends(require_token)):
    from services.gemini_oauth import take_login_identity
    return take_login_identity(str(payload.get("login_request", "")))


@app.put("/api/gemini/project")
def gemini_project_set(payload: dict[str, str], _: bool = Depends(require_token)):
    from services.gemini_oauth import set_project_id
    try:
        return {"project_id": set_project_id(str(payload.get("project_id", "")))}
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error


@app.post("/api/gemini/projects/detect")
def gemini_projects_detect(payload: dict | None = None, _: bool = Depends(require_token)):
    from services.google_projects import detect_projects
    return detect_projects(force=(payload or {}).get("force") is True)


@app.get("/api/gemini/projects/setup")
def gemini_project_setup_status(_: bool = Depends(require_token)):
    from services.google_project_setup import project_setup
    return project_setup()


@app.post("/api/gemini/projects/setup")
def gemini_project_setup_create(payload: dict | None = None, _: bool = Depends(require_token)):
    if (payload or {}).get("confirmed") is not True:
        raise HTTPException(status_code=400, detail="Bấm Tự tạo project và kết nối để xác nhận tạo project trong tài khoản Google của bạn.")
    from services.google_project_setup import project_setup
    replacement = (payload or {}).get("replace_project")
    if replacement is not None and (not isinstance(replacement, str) or not replacement):
        raise HTTPException(status_code=400, detail="Project cần thay thế không hợp lệ.")
    return project_setup(create=True, replace_project=replacement)


@app.get("/api/gemini/oauth/verify")
def gemini_oauth_verify(_: bool = Depends(require_token)):
    from services.gemini_oauth import verify_gemini_access
    return verify_gemini_access()


@app.post("/api/gemini/oauth/enable")
def gemini_oauth_enable(_: bool = Depends(require_token)):
    from services.gemini_oauth import enable_gemini_api
    return enable_gemini_api()


@app.post("/api/gemini/oauth/repair")
def gemini_oauth_repair(_: bool = Depends(require_token)):
    from services.gemini_oauth import repair_gemini_access
    return repair_gemini_access()


@app.delete("/api/gemini/oauth")
def gemini_oauth_disconnect(_: bool = Depends(require_token)):
    from services.gemini_oauth import disconnect
    disconnect()
    return {"ok": True}


class DouyinCookiesBody(BaseModel):
    cookies: Any = ""
    browser: str = ""


class DouyinLoginBody(BaseModel):
    url: str = "https://www.douyin.com/"


@app.post("/api/videos")
def videos(body: SourceRequest, _: bool = Depends(require_token)):
    return api_videos(body)


@app.post("/api/videos/page")
def videos_page(body: PageRequest, _: bool = Depends(require_token)):
    return api_videos_page(body)


@app.post("/api/videos/search")
def videos_search(body: SourceSearchRequest, _: bool = Depends(require_token)):
    return api_videos_search(body, user_id=LOCAL_USER_ID)


@app.get("/api/douyin/status")
def douyin_status(_: bool = Depends(require_token)):
    from services.sources.douyin import douyin_session_status
    return douyin_session_status()


@app.post("/api/douyin/cookies")
def douyin_cookies(body: DouyinCookiesBody, _: bool = Depends(require_token)):
    from services.sources.douyin import save_douyin_cookies, try_import_browser_cookies
    if body.cookies:
        try:
            return save_douyin_cookies(body.cookies, source="user-paste")
        except ValueError as err:
            raise HTTPException(status_code=400, detail=str(err))
    return try_import_browser_cookies()


@app.post("/api/douyin/login")
def douyin_login(body: DouyinLoginBody | None = None, _: bool = Depends(require_token)):
    from services.sources.douyin import DouyinUnavailable, open_login_session
    target = body.url if body else "https://www.douyin.com/"
    try:
        return open_login_session(target)
    except DouyinUnavailable as err:
        raise HTTPException(status_code=503, detail=str(err))
    except Exception as err:
        raise HTTPException(status_code=500, detail=str(err))


@app.post("/api/library/direct/inspect")
def direct_video(body: DirectVideoBody, _: bool = Depends(require_token)):
    return api_direct_video(body)


@app.get("/api/library/sources")
def saved_sources(_: bool = Depends(require_token)):
    return api_saved_sources()


@app.post("/api/library/sources")
def save_source(body: SavedSourceBody, _: bool = Depends(require_token)):
    return api_save_source(body)


@app.patch("/api/library/sources/{source_id}")
def patch_source(source_id: int, body: SavedSourcePatchBody, _: bool = Depends(require_token)):
    return api_patch_source(source_id, body)


@app.delete("/api/library/sources/{source_id}")
def delete_source(source_id: int, _: bool = Depends(require_token)):
    return api_delete_source(source_id)


LOCAL_USER_ID = 0


def local_library_request() -> Request:
    request = SimpleNamespace()
    request.state = SimpleNamespace(user={"id": LOCAL_USER_ID, "role": "local"})
    return request  # type: ignore[return-value]


@app.get("/api/library/collections")
def collections(_: bool = Depends(require_token)):
    return api_collections(local_library_request())


@app.post("/api/library/collections")
def create_collection(body: CollectionCreateBody, _: bool = Depends(require_token)):
    return api_create_collection(body, local_library_request())


@app.delete("/api/library/collections/{collection_id}")
def delete_collection(collection_id: int, _: bool = Depends(require_token)):
    return api_delete_collection(collection_id, local_library_request())


@app.post("/api/library/collections/{collection_id}/videos")
def add_collection_video(collection_id: int, body: CollectionVideoBody, _: bool = Depends(require_token)):
    return api_add_collection_video(collection_id, body, local_library_request())


@app.post("/api/library/collections/{collection_id}/videos/batch")
def add_collection_videos(collection_id: int, body: CollectionVideosBody, _: bool = Depends(require_token)):
    return api_add_collection_videos(collection_id, body, local_library_request())


@app.delete("/api/library/collections/{collection_id}/videos/{video_id}")
def remove_collection_video(collection_id: int, video_id: str, _: bool = Depends(require_token)):
    return api_remove_collection_video(collection_id, video_id, local_library_request())


@app.post("/api/library/favorites/toggle")
def toggle_favorite(body: FavoriteBody, _: bool = Depends(require_token)):
    return api_toggle_favorite(body, local_library_request())


@app.get("/api/library/favorites")
def favorites(limit: int = 500, _: bool = Depends(require_token)):
    return api_library_videos(local_library_request(), favorite=True, limit=limit)


@app.get("/api/library/videos")
def library_videos(
    favorite: bool = False,
    collection_id: int | None = None,
    source_id: int | None = None,
    series: str | None = None,
    q: str | None = None,
    limit: int = 500,
    _: bool = Depends(require_token),
):
    return api_library_videos(
        local_library_request(),
        favorite=favorite,
        collection_id=collection_id,
        source_id=source_id,
        series=series,
        q=q,
        limit=limit,
    )


@app.get("/api/library/series")
def library_series(_: bool = Depends(require_token)):
    return api_series(local_library_request())


def _saved_series_file() -> Path:
    return get_config_dir() / "saved_series.json"


def _migrate_legacy_saved_series_once() -> None:
    path = _saved_series_file()
    if not path.is_file():
        return
    try:
        items = json.loads(path.read_text(encoding="utf-8"))
        if isinstance(items, list):
            req = local_library_request()
            for entry in reversed(items):
                if not isinstance(entry, dict) or not str(entry.get("series_key") or "").strip():
                    continue
                body = SavedSeriesBody(
                    series_key=str(entry.get("series_key") or "").strip(),
                    name=str(entry.get("name") or entry.get("series_key") or "").strip(),
                    source_key=str(entry.get("source_key") or ""),
                    source_label=str(entry.get("source_label") or ""),
                    sort_mode=str(entry.get("sort_mode") or "episode_asc"),
                    config=entry.get("config") if isinstance(entry.get("config"), dict) else {},
                    video_ids=[str(v) for v in (entry.get("video_ids") or []) if v],
                )
                api_save_series(body, req)
        path.replace(path.with_name("saved_series.json.migrated"))
    except Exception:
        pass


@app.get("/api/library/series/saved")
def list_saved_series(_: bool = Depends(require_token)):
    _migrate_legacy_saved_series_once()
    return api_list_saved_series(local_library_request())


@app.post("/api/library/series/saved")
def upsert_saved_series(body: SavedSeriesBody, _: bool = Depends(require_token)):
    return api_save_series(body, local_library_request())


@app.delete("/api/library/series/saved/{series_key}")
def remove_saved_series(series_key: str, _: bool = Depends(require_token)):
    return api_delete_saved_series(series_key, local_library_request())


_TTS_PREVIEW_LOCK = threading.Lock()


@app.post("/api/tts/preview")
def preview_tts_voice(payload: dict[str, Any], _: bool = Depends(require_token)):
    from services import tts

    voice = str(payload.get("voice") or "Trúc Ly").strip() or "Trúc Ly"
    text = str(payload.get("text") or "1 2 3, xin chào! Tôi là bình luận viên AI của bạn.").strip()[:240]
    if not text:
        raise HTTPException(status_code=400, detail="Thiếu nội dung đọc thử.")

    digest = hashlib.sha256(f"{voice}|{text}".encode("utf-8")).hexdigest()[:16]
    preview_dir = get_config_dir() / "voice_previews"
    preview_dir.mkdir(parents=True, exist_ok=True)
    out_wav = preview_dir / f"{digest}.wav"

    if not out_wav.is_file() or out_wav.stat().st_size == 0:
        with _TTS_PREVIEW_LOCK:
            if not out_wav.is_file() or out_wav.stat().st_size == 0:
                previous_voice = tts.VOICE
                try:
                    tts.set_voice(voice)
                    tts.generate_tts(text, str(out_wav))
                except Exception as error:
                    out_wav.unlink(missing_ok=True)
                    raise HTTPException(status_code=500, detail=f"Không tạo được giọng đọc thử: {error}") from error
                finally:
                    tts.set_voice(previous_voice)

    return Response(content=out_wav.read_bytes(), media_type="audio/wav")


_BUILTIN_VOICE_PACKS = ["vi", "en", "zh", "ja", "ko", "th"]


def _voice_packs_state_path() -> Path:
    return get_config_dir() / "voice_packs.json"


def _read_installed_voice_packs() -> list[str]:
    from services import tts

    installed = list(_BUILTIN_VOICE_PACKS)
    path = _voice_packs_state_path()
    if path.is_file():
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(data, list):
                for code in data:
                    norm = str(code or "").strip().lower()
                    if norm in tts.DEFAULT_VOICE_BY_LANGUAGE and norm not in installed:
                        installed.append(norm)
        except Exception:
            pass
    return installed


@app.get("/api/tts/language-packs")
def list_tts_language_packs(_: bool = Depends(require_token)):
    from services import tts

    installed = _read_installed_voice_packs()
    return {
        "installed": installed,
        "available": list(tts.DEFAULT_VOICE_BY_LANGUAGE.keys()),
    }


@app.post("/api/tts/language-packs/install")
def install_tts_language_pack(payload: dict[str, Any], _: bool = Depends(require_token)):
    from services import tts

    lang = str(payload.get("language") or payload.get("lang") or "").strip().lower()
    if lang not in tts.DEFAULT_VOICE_BY_LANGUAGE:
        raise HTTPException(status_code=400, detail=f"Ngôn ngữ không được hỗ trợ: {lang}")

    installed = _read_installed_voice_packs()
    if lang not in installed:
        installed.append(lang)
        path = _voice_packs_state_path()
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(installed, ensure_ascii=False, indent=2), encoding="utf-8")

    default_voice = tts.default_voice_for_language(lang)
    warmed = False
    try:
        preview_dir = get_config_dir() / "voice_previews"
        preview_dir.mkdir(parents=True, exist_ok=True)
        sample_wav = preview_dir / f"pack_{lang}.wav"
        if not sample_wav.is_file() or sample_wav.stat().st_size == 0:
            with _TTS_PREVIEW_LOCK:
                prev = tts.VOICE
                try:
                    tts.set_voice(default_voice)
                    tts.generate_tts(str(payload.get("sample_text") or "1 2 3"), str(sample_wav))
                    warmed = sample_wav.is_file() and sample_wav.stat().st_size > 0
                finally:
                    tts.set_voice(prev)
        else:
            warmed = True
    except Exception:
        warmed = False

    return {
        "ok": True,
        "language": lang,
        "default_voice": default_voice,
        "warmed": warmed,
        "installed": installed,
    }


@app.post("/api/bgm/preview")
def preview_bgm_mood(payload: dict[str, Any], _: bool = Depends(require_token)):
    from services.bgm_library import get_or_generate_bgm_preset

    mood = str(payload.get("mood") or "lofi").strip().lower()
    if mood not in {"lofi", "epic", "action", "funny"}:
        raise HTTPException(status_code=400, detail="Mood nhạc nền không hợp lệ.")
    preview_dir = get_config_dir() / "bgm_previews"
    preview_dir.mkdir(parents=True, exist_ok=True)
    wav_path = get_or_generate_bgm_preset(mood, preview_dir)
    if not wav_path or not wav_path.is_file():
        raise HTTPException(status_code=500, detail="Không tạo được nhạc nền nghe thử.")
    return Response(content=wav_path.read_bytes(), media_type="audio/wav")


@app.get("/api/library/meta")
def library_meta(ids: str = "", _: bool = Depends(require_token)):
    return api_meta(local_library_request(), ids=ids)


@app.get("/api/library/ui-state/{state_key}")
def get_ui_state(state_key: str, _: bool = Depends(require_token)):
    return api_get_ui_state(state_key, local_library_request())


@app.put("/api/library/ui-state/{state_key}")
def put_ui_state(state_key: str, body: UiStateBody, _: bool = Depends(require_token)):
    return api_put_ui_state(state_key, body, local_library_request())


@app.get("/api/library/history")
def library_history(limit: int = 100, _: bool = Depends(require_token)):
    return {"history": load_job_history(limit=max(1, min(int(limit), 1000)))}


@app.get("/api/library/downloads")
def library_downloads(refresh: bool = False, _: bool = Depends(require_token)):
    if refresh:
        invalidate_library_scan_cache("downloads")
    return {"videos": [_with_file_path(item) for item in scan_downloaded_library()]}


@app.get("/api/library/outputs")
def library_outputs(refresh: bool = False, _: bool = Depends(require_token)):
    if refresh:
        invalidate_library_scan_cache("outputs")
    return {"outputs": [_with_file_path(item) for item in scan_outputs_library()]}


def _with_file_path(item: dict) -> dict:
    result = dict(item)
    path = Path(str(item.get("path", ""))).resolve()
    try:
        result["file_path"] = path.relative_to(get_runtime_root().resolve()).as_posix()
    except ValueError:
        result["file_path"] = ""
    # Browser receives only the safe runtime-relative identifier used by the
    # authenticated file/ticket endpoints, never the machine's absolute path.
    result.pop("path", None)
    subtitle_path = str(item.get("subtitle_path", "") or "")
    if subtitle_path:
        try:
            result["srt_file_path"] = Path(subtitle_path).resolve().relative_to(
                get_runtime_root().resolve()
            ).as_posix()
        except ValueError:
            result["srt_file_path"] = ""
    else:
        result["srt_file_path"] = ""
    result.pop("subtitle_path", None)
    return result


@app.get("/api/library/dashboard")
def library_dashboard(_: bool = Depends(require_token)):
    return {"stats": dashboard_data(), "recent_jobs": load_job_history(limit=12)}


@app.get("/api/me")
def local_identity(_: bool = Depends(require_token)):
    # Engine consent grants access to this workspace, not web account/admin rights.
    return {"id": LOCAL_USER_ID, "username": "Máy của bạn", "role": "local", "enabled": True}


@app.get("/api/cover")
def cover(url: str, _: bool = Depends(require_token)):
    return api_cover(url=url)


@app.get("/api/preview/source/{video_id}")
def source_preview(video_id: str, channel: str = "default", _: bool = Depends(require_token)):
    return preview_source_video(video_id=video_id, channel=channel)


_subtitle_preview_lock = threading.Lock()


@lru_cache(maxsize=16)
def _detect_preview_subtitle_region(path: str, size: int, mtime_ns: int) -> dict:
    from services.subtitle_detector import SubtitleRegionNotFound, detect_subtitle_region

    with _subtitle_preview_lock:
        try:
            region, _ = detect_subtitle_region(path)
        except SubtitleRegionNotFound as error:
            raise HTTPException(
                status_code=422,
                detail="AI chưa xác định được phụ đề gốc. Hãy chọn vùng mờ thủ công trên video.",
            ) from error
    return {
        "blur": region["blur"],
        "video": region["video"],
        "preview_time_seconds": region.get("detected", {}).get("preview_time_seconds", 0),
        "confidence": region.get("detected", {}).get("confidence", 0),
    }


@app.get("/api/preview/subtitle-region/{video_id}")
async def subtitle_region_preview(
    video_id: str,
    channel: str = "default",
    _: bool = Depends(require_token),
):
    path = local_source_for_process(validate_channel(channel), validate_video_id(video_id))
    if not path:
        raise HTTPException(status_code=404, detail="Hãy tải video về máy trước khi xem thử vùng mờ.")
    source = Path(path)
    stat = source.stat()
    return await run_in_threadpool(
        _detect_preview_subtitle_region,
        str(source),
        stat.st_size,
        stat.st_mtime_ns,
    )


class SubtitleOcrPreviewRequest(BaseModel):
    channel: str = "default"
    region: dict = Field(default_factory=dict)
    language: str = "auto"
    fps: float = 2.0
    min_confidence: float = 0.45
    parallelism: int = 2
    use_gpu: bool = False


class AudioTranscriptPreviewRequest(BaseModel):
    channel: str = "default"
    source_language: str = "auto"


_transcript_preview_jobs: dict[str, dict] = {}
_transcript_preview_jobs_lock = threading.Lock()
_TRANSCRIPT_PREVIEW_TTL_SECONDS = 30 * 60


class ManualSubtitleTranslationLine(BaseModel):
    id: int
    text: str = Field(min_length=1, max_length=1000)


class ManualSubtitleTranslationRequest(BaseModel):
    lines: list[ManualSubtitleTranslationLine] = Field(min_length=1, max_length=20)
    source_language: str = "auto"
    target_language: Literal["vi", "en", "zh", "ja", "ko", "th", "id", "es", "pt", "fr", "de", "ru"] = "vi"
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
    video_title: str = ""
    glossary: str = ""
    previous_context: str = ""
    next_context: str = ""


@app.post("/api/preview/subtitles/{video_id}")
async def subtitle_lines_preview(video_id: str, body: SubtitleOcrPreviewRequest, _: str = Depends(require_token)):
    path = local_source_for_process(validate_channel(body.channel), validate_video_id(video_id))
    if not path:
        raise HTTPException(status_code=404, detail="Hãy tải video về máy trước khi quét phụ đề.")
    if not 0.5 <= body.fps <= 10:
        raise HTTPException(status_code=422, detail="FPS OCR phải nằm trong khoảng 0,5–10.")
    try:
        from services.subtitle_ocr import preview_subtitle_lines
        return await run_in_threadpool(
            preview_subtitle_lines, Path(path), region=body.region, language=body.language,
            fps=body.fps, min_confidence=body.min_confidence,
            parallelism=body.parallelism, use_gpu=body.use_gpu,
        )
    except RuntimeError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error


class _PreviewCancelled(Exception):
    """Raised internally when a background transcript preview is superseded or abandoned."""


def _transcribe_audio_preview(source_path: Path, audio_path: Path, language: str, task_id: str):
    from core.pipeline import extract_audio
    from services import transcriber as _tr_mod
    from services.transcriber import transcribe
    seen_segments: set[tuple] = set()

    def _check_alive():
        now = time.time()
        with _transcript_preview_jobs_lock:
            task = _transcript_preview_jobs.get(task_id)
            if not task:
                raise _PreviewCancelled()
            last_poll = float(task.get("last_polled_at", now) or now)
        # Stop burning CPU if user closed modal (>45s without poll) or started a real video job.
        if (now - last_poll) > 45.0 or bool(list_active_jobs()):
            raise _PreviewCancelled()

    def update(**values):
        with _transcript_preview_jobs_lock:
            task = _transcript_preview_jobs.get(task_id)
            if task:
                task.update(values)

    def on_progress(processed: float, total: float):
        _check_alive()
        total = max(0.0, float(total or 0))
        processed = max(0.0, min(float(processed or 0), total)) if total else 0.0
        update(progress=round(processed / total * 100) if total else 0,
               processed_seconds=round(processed, 2), total_seconds=round(total, 2))

    def on_segment(line: dict):
        _check_alive()
        text = str(line.get("text", "")).strip()
        start, end = float(line.get("start", 0)), float(line.get("end", 0))
        if not text or end <= start:
            return
        key = (round(start, 2), round(end, 2), text)
        with _transcript_preview_jobs_lock:
            task = _transcript_preview_jobs.get(task_id)
            if task and key not in seen_segments:
                seen_segments.add(key)
                task["lines"].append({"id": len(task["lines"]) + 1, "start": start, "end": end, "text": text})
                task["line_count"] = len(task["lines"])

    should_unlink = True
    try:
        audio_path.parent.mkdir(parents=True, exist_ok=True)
        # Fast reuse: if chinese.srt was already produced for this source video, return it in <20ms!
        existing_srt = audio_path.parent / "chinese.srt"
        try:
            if (
                existing_srt.is_file()
                and existing_srt.stat().st_size > 16
                and existing_srt.stat().st_mtime >= source_path.stat().st_mtime
            ):
                from services import translator as _srt_reader
                from services.tts import srt_time_to_ms
                parsed = _srt_reader.read_srt(str(existing_srt))
                if parsed:
                    for item in parsed:
                        s_sec = srt_time_to_ms(item["start"]) / 1000.0
                        e_sec = srt_time_to_ms(item["end"]) / 1000.0
                        txt = str(item.get("text") or "").strip()
                        if txt and e_sec > s_sec:
                            with _transcript_preview_jobs_lock:
                                task = _transcript_preview_jobs.get(task_id)
                                if task:
                                    task["lines"].append({"id": len(task["lines"]) + 1, "start": s_sec, "end": e_sec, "text": txt})
                                    task["line_count"] = len(task["lines"])
                    if _transcript_preview_jobs.get(task_id, {}).get("lines"):
                        update(status="complete", phase="complete", progress=100,
                               message="Đã tải lời thoại có sẵn.", line_count=len(_transcript_preview_jobs[task_id]["lines"]))
                        should_unlink = False
                        return
        except Exception:
            pass

        _check_alive()
        # Reclaim stale preview WAVs left behind by earlier cancelled/interrupted scans.
        stale_cutoff = time.time() - 600
        for stale in audio_path.parent.glob(".transcript-preview-*.wav"):
            if stale == audio_path:
                continue
            try:
                if stale.is_file() and stale.stat().st_mtime < stale_cutoff:
                    stale.unlink(missing_ok=True)
            except OSError:
                pass
        existing_audio = audio_path.parent / "source_16k.wav"
        try:
            if (
                existing_audio.is_file()
                and existing_audio.stat().st_size > 1024
                and existing_audio.stat().st_mtime >= source_path.stat().st_mtime
            ):
                audio_path = existing_audio
                should_unlink = False
        except OSError:
            pass
        if should_unlink:
            update(phase="extracting_audio", message="Đang tách âm thanh từ video…")
            extract_audio(source_path, audio_path, force=True)
        _check_alive()
        update(phase="recognizing", progress=0, message="Đang nhận diện lời thoại bằng Whisper…")
        lines = transcribe(
            str(audio_path),
            language=None if language == "auto" else language,
            on_progress=on_progress,
            on_segment=on_segment,
            initial_prompt=_tr_mod.build_whisper_initial_prompt(language=None if language == "auto" else language),
        )
        # Older/custom transcriber paths may not report segments incrementally.
        if not _transcript_preview_jobs.get(task_id, {}).get("lines"):
            for line in lines:
                on_segment(line)
        update(status="complete", phase="complete", progress=100,
               message="Đã nhận diện xong lời thoại.", line_count=len(_transcript_preview_jobs.get(task_id, {}).get("lines", [])))
    except _PreviewCancelled:
        with _transcript_preview_jobs_lock:
            _transcript_preview_jobs.pop(task_id, None)
    finally:
        if should_unlink:
            audio_path.unlink(missing_ok=True)
        try:
            _tr_mod.release_models()
        except Exception:
            pass


def _prune_transcript_preview_jobs():
    cutoff = time.time() - _TRANSCRIPT_PREVIEW_TTL_SECONDS
    with _transcript_preview_jobs_lock:
        expired = [key for key, value in _transcript_preview_jobs.items() if value.get("updated_at", 0) < cutoff]
        for key in expired:
            _transcript_preview_jobs.pop(key, None)


@app.post("/api/preview/transcript/{video_id}")
async def audio_transcript_preview(video_id: str, body: AudioTranscriptPreviewRequest, _: str = Depends(require_token)):
    """Start Whisper recognition; transcript segments and audio progress are polled live."""
    channel = validate_channel(body.channel)
    video_id = validate_video_id(video_id)
    if body.source_language not in {"auto", "zh", "en", "ja", "ko", "th", "id", "es", "pt", "fr", "de", "ru", "it", "hi", "ar", "tr", "ms", "vi"}:
        raise HTTPException(status_code=422, detail="Ngôn ngữ nguồn chưa được hỗ trợ.")
    source = local_source_for_process(channel, video_id)
    if not source or not Path(source).is_file():
        raise HTTPException(status_code=404, detail="Hãy tải video về máy trước khi quét lời thoại.")
    _prune_transcript_preview_jobs()
    task_id = secrets.token_urlsafe(24)
    now_ts = time.time()
    with _transcript_preview_jobs_lock:
        _transcript_preview_jobs[task_id] = {
            "task_id": task_id, "video_id": video_id, "status": "processing", "phase": "queued",
            "progress": 0, "processed_seconds": 0, "total_seconds": 0,
            "lines": [], "line_count": 0, "message": "Đang chuẩn bị nhận diện…",
            "updated_at": now_ts, "last_polled_at": now_ts,
        }
    audio_path = job_dir_for(channel, video_id) / f".transcript-preview-{secrets.token_hex(8)}.wav"
    def worker():
        try:
            _transcribe_audio_preview(Path(source), audio_path, body.source_language, task_id)
            with _transcript_preview_jobs_lock:
                task = _transcript_preview_jobs.get(task_id)
                if task and not task["lines"]:
                    task.update(status="error", phase="error", error="Whisper không tìm thấy lời thoại. Thử chọn ngôn ngữ nguồn cụ thể hoặc dùng OCR nếu video có phụ đề sẵn.")
        except Exception as error:
            with _transcript_preview_jobs_lock:
                task = _transcript_preview_jobs.get(task_id)
                if task:
                    task.update(status="error", phase="error", error=str(error) or "Không nhận diện được lời thoại.")
        finally:
            with _transcript_preview_jobs_lock:
                task = _transcript_preview_jobs.get(task_id)
                if task:
                    task["updated_at"] = time.time()

    threading.Thread(target=worker, name="reupai-transcript-preview", daemon=True).start()
    return {"task_id": task_id, "video_id": video_id, "status": "processing", "phase": "queued", "progress": 0, "lines": []}


@app.get("/api/preview/transcript/{video_id}/{task_id}")
async def audio_transcript_preview_status(video_id: str, task_id: str, _: str = Depends(require_token)):
    _prune_transcript_preview_jobs()
    with _transcript_preview_jobs_lock:
        task = _transcript_preview_jobs.get(task_id)
        if not task or task.get("video_id") != validate_video_id(video_id):
            raise HTTPException(status_code=404, detail="Phiên nhận diện đã hết hạn. Hãy quét lại lời thoại.")
        now_poll = time.time()
        task["updated_at"] = now_poll
        task["last_polled_at"] = now_poll
        return {key: value for key, value in task.items() if key not in {"updated_at", "last_polled_at"}}


@app.post("/api/glossary/auto-extract")
async def glossary_auto_extract(body: AutoGlossaryExtractRequest, _: str = Depends(require_token)):
    """Bridge auto character/glossary extraction on Local Engine so web UI never hits 404."""
    return await run_in_threadpool(api_auto_extract_glossary, body)


@app.post("/api/preview/subtitle-translation")
async def translate_manual_subtitle_lines(body: ManualSubtitleTranslationRequest, _: str = Depends(require_token)):
    """Translate one small editable OCR batch, keeping the local Gemini session private."""
    if body.source_language not in {"auto", "zh", "en", "ja", "ko", "th", "vi", "id", "es", "pt", "fr", "de", "ru", "it", "hi", "ar", "tr", "ms"}:
        raise HTTPException(status_code=422, detail="Ngôn ngữ nguồn chưa được hỗ trợ.")
    try:
        from services import translator
        batch = [{"id": line.id, "text": line.text.strip()} for line in body.lines]
        if any(not line["text"] for line in batch):
            raise HTTPException(status_code=422, detail="Có câu phụ đề đang để trống.")
        prev_title, prev_glossary, prev_tone = translator.VIDEO_TITLE, translator.GLOSSARY_TEXT, translator.TRANSLATION_TONE
        try:
            translator.VIDEO_TITLE = str(body.video_title or "").strip()
            translator.GLOSSARY_TEXT = str(body.glossary or "").strip()
            translator.TRANSLATION_TONE = str(body.translation_tone or "faithful").strip().lower()
            translations = await run_in_threadpool(
                translator.translate_batch,
                batch,
                body.previous_context or "",
                source_language=body.source_language,
                translation_model=body.translation_model,
                target_language=body.target_language,
                translation_tone=body.translation_tone,
                next_context=body.next_context or "",
            )
        finally:
            translator.VIDEO_TITLE = prev_title
            translator.GLOSSARY_TEXT = prev_glossary
            translator.TRANSLATION_TONE = prev_tone
        orig_by_id = {int(line.id): line.text.strip() for line in body.lines}
        translated_by_id = {
            int(item["id"]): {
                "text": translator._polish_translated_line(
                    str(item["text"]),
                    original_text=orig_by_id.get(int(item["id"]), ""),
                    target_language=body.target_language,
                ),
                "suspect_asr": bool(item.get("suspect_asr")),
            }
            for item in translations
        }
        return {
            "translations": [
                {
                    "id": line.id,
                    "text": translated_by_id[line.id]["text"],
                    "suspect_asr": translated_by_id[line.id]["suspect_asr"],
                }
                for line in body.lines
            ]
        }
    except HTTPException:
        raise
    except Exception as error:
        raise HTTPException(status_code=422, detail=str(error) or "Không dịch được phụ đề.") from error


class VideoCleanAllRequest(BaseModel):
    channel: str = "default"
    mode: Literal["inpaint", "delogo", "blur"] = "inpaint"
    scope: Literal["all", "subtitles"] = "all"
    sample_fps: float = Field(default=1.5, ge=0.5, le=3.0)
    inpaint_model: Literal["auto", "migan", "lama", "cloud_propainter"] = "lama"
    stroke_aware: bool = True
    boost_level: int = Field(default=50, ge=0, le=100)
    cloud_auth_token: str | None = None


_clean_video_jobs: dict[str, dict] = {}
_clean_video_jobs_lock = threading.Lock()


@app.post("/api/video/clean-all/{video_id}")
async def clean_all_video_ai(video_id: str, body: VideoCleanAllRequest, _: str = Depends(require_token)):
    """Start AI Multi-Region Video Cleaner to erase all subtitles, captions & watermarks across the video."""
    channel = validate_channel(body.channel)
    vid = validate_video_id(video_id)
    source = local_source_for_process(channel, vid)
    if not source or not Path(source).is_file():
        raise HTTPException(status_code=404, detail="Hãy bấm 'Tải video để xem trước' trước khi chạy Làm sạch tất cả bằng AI.")
    job_key = f"{channel}:{vid}"
    with _clean_video_jobs_lock:
        existing = _clean_video_jobs.get(job_key)
        if existing and existing.get("status") == "processing":
            return existing
        state = {
            "job_key": job_key,
            "video_id": vid,
            "channel": channel,
            "status": "processing",
            "progress": 5,
            "message": "Đang khởi tạo AI quét toàn bộ vùng phụ đề & watermark…",
            "zones_count": 0,
            "detections_count": 0,
            "updated_at": time.time(),
        }
        _clean_video_jobs[job_key] = state

    target_job_dir = job_dir_for(channel, vid)
    source_path = Path(source)

    def _worker():
        from services.video_cleaner import clean_video_all_text_ai

        def _on_prog(pct: int, msg: str):
            with _clean_video_jobs_lock:
                st = _clean_video_jobs.get(job_key)
                if st:
                    st["progress"] = int(pct)
                    st["message"] = str(msg)
                    st["updated_at"] = time.time()

        try:
            res = clean_video_all_text_ai(
                source_path,
                target_job_dir,
                mode=body.mode,
                scope=body.scope,
                sample_fps=body.sample_fps,
                inpaint_model=body.inpaint_model,
                stroke_aware=body.stroke_aware,
                boost_level=body.boost_level,
                cloud_auth_token=body.cloud_auth_token,
                on_progress=_on_prog,
            )
            with _clean_video_jobs_lock:
                st = _clean_video_jobs.get(job_key)
                if st:
                    st.update(
                        status="completed",
                        cleaned=True,
                        progress=100,
                        zones_count=int(res.get("zones_count", 0)),
                        detections_count=int(res.get("detections_count", 0)),
                        message=str(res.get("message") or "Đã làm sạch video bằng AI."),
                        updated_at=time.time(),
                    )
            notify_desktop(
                "ReupAI — Làm sạch AI hoàn tất",
                str(res.get("message") or f"Đã tái tạo nền sạch cho video {video_id}."),
            )
        except Exception as err:
            with _clean_video_jobs_lock:
                st = _clean_video_jobs.get(job_key)
                if st:
                    st.update(
                        status="error",
                        error=str(err) or "Không làm sạch được video bằng AI.",
                        message=str(err) or "Không làm sạch được video bằng AI.",
                        updated_at=time.time(),
                    )

    threading.Thread(target=_worker, name=f"reupai-clean-{vid}", daemon=True).start()
    return state


@app.get("/api/video/clean-status/{video_id}")
async def get_clean_all_video_status(video_id: str, channel: str = "default", _: str = Depends(require_token)):
    from services.video_cleaner import get_clean_video_status

    ch = validate_channel(channel)
    vid = validate_video_id(video_id)
    job_key = f"{ch}:{vid}"
    with _clean_video_jobs_lock:
        active = _clean_video_jobs.get(job_key)
        if active and active.get("status") == "processing":
            return dict(active)
    disk_status = get_clean_video_status(job_dir_for(ch, vid))
    with _clean_video_jobs_lock:
        active = _clean_video_jobs.get(job_key)
        if active and active.get("status") == "error" and not disk_status.get("cleaned"):
            return dict(active)
    return {
        "video_id": vid,
        "channel": ch,
        "status": "completed" if disk_status.get("cleaned") else "idle",
        "progress": 100 if disk_status.get("cleaned") else 0,
        **disk_status,
    }


@app.post("/api/video/restore-raw/{video_id}")
async def restore_raw_video_endpoint(video_id: str, payload: dict[str, Any] | None = None, _: str = Depends(require_token)):
    from services.video_cleaner import restore_raw_source_video

    ch = validate_channel((payload or {}).get("channel") or "default")
    vid = validate_video_id(video_id)
    source = local_source_for_process(ch, vid)
    if not source:
        raise HTTPException(status_code=404, detail="Chưa có video nguồn trên máy.")
    job_key = f"{ch}:{vid}"
    with _clean_video_jobs_lock:
        _clean_video_jobs.pop(job_key, None)
    return await run_in_threadpool(restore_raw_source_video, Path(source), job_dir_for(ch, vid))


@app.get("/library/source/{video_id}")
def source_file(video_id: str, _: bool = Depends(require_token)):
    return library_source(video_id=video_id)


@app.get("/api/result/{video_id}")
def result_file(video_id: str, channel: str = "default", mode: str = "subtitle", output_format: str = "video", _: bool = Depends(require_token)):
    return api_result(video_id=video_id, channel=channel, mode=mode, output_format=output_format)


@app.get("/api/stream/{video_id}")
def result_stream(video_id: str, channel: str = "default", mode: str = "subtitle", _: bool = Depends(require_token)):
    return api_stream(video_id=video_id, channel=channel, mode=mode)


@app.post("/api/download")
def download(body: DownloadRequest, local_only: bool = False, _: bool = Depends(require_token)):
    return api_download(body, local_only=local_only)


def local_request() -> Request:
    request = SimpleNamespace()
    # A Local Engine consent session is not a cloud/local dashboard account.
    # Keep created_by NULL instead of assuming that users.id=1 exists on a
    # fresh installation (foreign key checks are enabled for data integrity).
    request.state = SimpleNamespace(user={"id": None, "role": "local"})
    return request  # type: ignore[return-value]


@app.post("/api/process")
def process(body: ProcessRequest, _: bool = Depends(require_token)):
    from services.billing import BillingUnavailable, billing_enabled, claim, finish

    try:
        enabled = billing_enabled()
        if enabled:
            claim(body.billing_token or "", body.video_id, body.mode)
    except BillingUnavailable as error:
        raise HTTPException(status_code=503, detail=str(error)) from error
    try:
        if load_desktop_prefs().get("offline_mode"):
            body.offline_mode = True
        res = api_process(body, local_request())
        try:
            desktop_batch_queue.remove_by_video_id(body.video_id, skip_running=True)
        except Exception:
            pass
        return res
    except Exception:
        if enabled:
            finish(body.billing_token or "", "failed")
        raise


@app.get("/api/outputs/{video_id}/edit")
def output_edit(video_id: str, channel: str = "default", mode: str = "subtitle", _: bool = Depends(require_token)):
    return api_output_edit(video_id=video_id, channel=channel, mode=mode)


@app.post("/api/outputs/{video_id}/rerender")
def output_rerender(video_id: str, body: RenderEditRequest, _: bool = Depends(require_token)):
    return api_output_rerender(video_id=video_id, body=body, request=local_request())


@app.get("/api/jobs")
def jobs(_: bool = Depends(require_token)):
    return {"jobs": list_active_jobs(limit=50)}


@app.get("/api/jobs/{video_id}")
def job_status(video_id: str, channel: str = "default", mode: str = "subtitle", _: bool = Depends(require_token)):
    return api_process_status(video_id=video_id, channel=channel, mode=mode)


@app.post("/api/jobs/{video_id}/stop")
def stop_job(video_id: str, channel: str = "default", mode: str = "subtitle", _: bool = Depends(require_token)):
    return api_process_stop(video_id=video_id, channel=channel, mode=mode)


@app.get("/api/files/{file_path:path}")
def file_download(file_path: str, _: bool = Depends(require_token)):
    return _serve_local_file(file_path)


def _serve_local_file(file_path: str):
    requested = (get_runtime_root() / file_path).resolve()
    root = get_runtime_root().resolve()
    allowed_dirs = {"downloads", "channels", "jobs", "output", "projects"}
    allowed_suffixes = {".mp4", ".webm", ".mkv", ".mov", ".avi", ".wav", ".mp3", ".aac", ".m4a", ".ogg", ".flac", ".srt", ".vtt", ".ass", ".png", ".jpg", ".jpeg", ".webp", ".gif"}
    try:
        relative = requested.relative_to(root)
    except ValueError:
        raise HTTPException(status_code=404, detail="Không tìm thấy file local.")
    if not relative.parts or relative.parts[0] not in allowed_dirs or requested.suffix.lower() not in allowed_suffixes or not requested.is_file():
        raise HTTPException(status_code=404, detail="Không tìm thấy file local.")
    return FileResponse(str(requested), headers={"Cache-Control": "private, no-store"})


@app.post("/api/media/tickets")
def create_media_ticket(payload: dict[str, str], authorization: Annotated[str | None, Header()] = None, origin: Annotated[str | None, Header()] = None, _: bool = Depends(require_token)):
    _cleanup_auth_state()
    token = (authorization or "").removeprefix("Bearer ").strip()
    session = _browser_sessions.get(token)
    if not session or not origin or session.get("client_origin") != origin.rstrip("/"):
        raise HTTPException(status_code=403, detail="Media yêu cầu browser session đúng origin.")
    path = str(payload.get("path", ""))
    parsed = urlsplit(path)
    if parsed.scheme or parsed.netloc or not path.startswith(("/api/files/", "/api/cover?", "/api/preview/source/", "/api/stream/", "/api/result/", "/library/source/", "/api/shorts/file/", "/api/series/file/", "/api/music/preset/", "/api/studio/manual-edit/file/")):
        raise HTTPException(status_code=400, detail="Media path không hợp lệ.")
    download = str(payload.get("download", "")).lower() in {"1", "true", "yes"}
    requested_name = str(payload.get("filename", "")).replace("\\", "/").rsplit("/", 1)[-1].replace("\r", "").replace("\n", "").strip()
    filename = requested_name or "reupai-media"
    ticket = secrets.token_urlsafe(32)
    _media_tickets[ticket] = {"session": token, "origin": origin.rstrip("/"), "path": path, "download": download, "filename": filename, "expires_at": time.time() + MEDIA_TICKET_TTL_SECONDS}
    return {"url": f"/api/media/{ticket}", "expires_in": MEDIA_TICKET_TTL_SECONDS, "download": download}


@app.get("/api/media/{ticket}")
def ticket_media(
    ticket: str,
    origin: Annotated[str | None, Header()] = None,
    sec_fetch_site: Annotated[str | None, Header(alias="Sec-Fetch-Site")] = None,
    referer: Annotated[str | None, Header()] = None,
):
    _cleanup_auth_state()
    record = _media_tickets.get(ticket)
    clean_origin = origin.rstrip("/") if origin else ""
    origin_is_valid = bool(clean_origin and record and clean_origin == record.get("origin") and clean_origin in ALLOWED_ORIGINS)
    local_same_origin = bool(
        record
        and record.get("origin") == LOCAL_SELF_ORIGIN
        and (sec_fetch_site == "same-origin" or (referer or "").startswith(LOCAL_SELF_ORIGIN + "/"))
    )
    # Downloads are browser navigations, which do not always include Origin.
    # Same-origin <video> tags inside /offline are verified via Sec-Fetch-Site / Referer.
    if not record or (not origin_is_valid and not local_same_origin and not record.get("download")):
        raise HTTPException(status_code=401, detail="Media ticket không hợp lệ hoặc đã hết hạn.")
    if record.get("download"):
        _media_tickets.pop(ticket, None)
    parsed = urlsplit(str(record["path"]))
    path = unquote(parsed.path)
    query = parse_qs(parsed.query)
    if path.startswith("/api/files/"):
        response = _serve_local_file(path[len("/api/files/"):])
    elif path == "/api/cover":
        response = api_cover(url=query.get("url", [""])[0])
    elif path.startswith("/api/preview/source/"):
        response = preview_source_video(
            video_id=path.rsplit("/", 1)[-1],
            channel=query.get("channel", ["default"])[0],
        )
    elif path.startswith("/library/source/"):
        response = library_source(video_id=path.rsplit("/", 1)[-1])
    elif path.startswith(("/api/stream/", "/api/result/")):
        handler = api_stream if path.startswith("/api/stream/") else api_result
        options = {"output_format": query.get("output_format", ["video"])[0]} if handler is api_result else {}
        response = handler(video_id=path.rsplit("/", 1)[-1], channel=query.get("channel", ["default"])[0], mode=query.get("mode", ["subtitle"])[0], **options)
    elif path.startswith("/api/shorts/file/"):
        parts = path[len("/api/shorts/file/"):].split("/", 2)
        if len(parts) != 3:
            raise HTTPException(status_code=400, detail="Đường dẫn Short không hợp lệ.")
        ch = validate_channel(parts[0])
        vid = validate_video_id(parts[1])
        safe_name = Path(parts[2]).name
        target = job_dir_for(ch, vid) / "shorts" / safe_name
        if not target.is_file():
            raise HTTPException(status_code=404, detail="Không tìm thấy file Short.")
        response = FileResponse(str(target), filename=safe_name, media_type="video/mp4")
    elif path.startswith("/api/series/file/"):
        parts = path[len("/api/series/file/"):].split("/", 1)
        if len(parts) != 2:
            raise HTTPException(status_code=400, detail="Đường dẫn Full Bộ không hợp lệ.")
        response = _serve_series_file(parts[0], parts[1])
    elif path.startswith("/api/music/preset/"):
        response = _serve_bgm_preset(path[len("/api/music/preset/"):].strip("/"))
    elif path.startswith("/api/studio/manual-edit/file/"):
        response = _serve_manual_edit_file(path[len("/api/studio/manual-edit/file/"):].strip("/"))
    else:
        raise HTTPException(status_code=400, detail="Media path không hợp lệ.")
    response.headers["Cache-Control"] = "private, no-store"
    if record.get("download"):
        response.headers["Content-Disposition"] = "attachment; filename*=UTF-8''" + quote(str(record.get("filename") or "reupai-media"), safe="")
    return response


# ---------------------------------------------------------------------------
# Desktop Power Suite: Hardware Telemetry, Batch Queue, Storage & Notifications
# ---------------------------------------------------------------------------
from services.batch_queue import QueueItemCancelled, desktop_batch_queue
from services.desktop_notifications import (
    load_desktop_prefs,
    notify_desktop,
)
from services.desktop_telemetry import get_hardware_snapshot, open_local_folder
from services.storage_manager import (
    cleanup_storage,
    get_storage_summary,
    run_startup_cleanup,
    save_storage_policy,
)


def _normalize_process_modes(raw_mode: str) -> list[str]:
    m = str(raw_mode or "subtitle").strip().lower()
    if m == "both":
        return ["subtitle", "voiceover"]
    if m in {"voice", "voiceover"}:
        return ["voiceover"]
    return ["subtitle"]


def _ensure_source_ready(video_id: str, channel: str, raw_url: str = "") -> str:
    url = str(raw_url or "").strip()
    if url.startswith(("http://", "https://")) and local_source_for_process(channel, video_id) is None:
        try:
            api_download(DownloadRequest(video_id=video_id, url=url), local_only=True)
        except Exception:
            # Allow pipeline_worker to attempt direct URL download if api_download rejects platform
            pass
    return url


def _run_queued_batch_item(item: dict[str, Any]) -> None:
    item_id = str(item.get("id") or "")
    if desktop_batch_queue.is_cancel_requested(item_id):
        raise QueueItemCancelled("Đã dừng xử lý theo yêu cầu.")
    video_id = str(item.get("video_id") or "").strip()
    channel = str(item.get("channel") or "default")
    cfg = dict(item.get("config") or {})
    if load_desktop_prefs().get("offline_mode"):
        cfg["offline_mode"] = True
    raw_url = str(item.get("url") or cfg.get("url") or "").strip()
    resolved_url = _ensure_source_ready(video_id, channel, raw_url)
    if desktop_batch_queue.is_cancel_requested(item_id):
        raise QueueItemCancelled("Đã dừng xử lý theo yêu cầu.")
    modes = _normalize_process_modes(str(item.get("mode") or "subtitle"))
    proc_kwargs = {k: v for k, v in cfg.items() if k in ProcessRequest.model_fields and k not in {"video_id", "channel", "mode", "url"}}
    for mode_idx, mode in enumerate(modes):
        if desktop_batch_queue.is_cancel_requested(item_id):
            raise QueueItemCancelled("Đã dừng xử lý theo yêu cầu.")
        body = ProcessRequest(
            url=resolved_url,
            video_id=video_id,
            channel=channel,
            mode=mode,
            **proc_kwargs,
        )
        desktop_batch_queue.update_progress(item_id, progress=1, stage=f"Khởi động ({mode})")
        api_process(body, local_request())
        deadline = time.time() + 6 * 3600
        finished = False
        while time.time() < deadline:
            time.sleep(0.75)
            if desktop_batch_queue.is_cancel_requested(item_id):
                _cancel_queued_batch_item(item)
                raise QueueItemCancelled("Đã dừng xử lý theo yêu cầu.")
            st = api_process_status(video_id=video_id, channel=channel, mode=mode)
            status = str((st or {}).get("status") or "").lower()
            raw_pct = int((st or {}).get("percent") or (st or {}).get("progress") or 0)
            scaled_pct = int(((mode_idx * 100) + raw_pct) / max(1, len(modes)))
            stage_txt = str((st or {}).get("message") or (st or {}).get("stage") or "").strip()
            desktop_batch_queue.update_progress(item_id, progress=scaled_pct, stage=stage_txt or f"Đang xử lý ({mode})")
            if status in {"completed", "done"}:
                finished = True
                break
            if status in {"stopped", "cancelled"}:
                raise QueueItemCancelled("Đã dừng xử lý theo yêu cầu.")
            if status in {"failed", "error"}:
                detail = str((st or {}).get("error") or (st or {}).get("message") or f"Job {status}")
                raise RuntimeError(detail)
        if not finished:
            raise RuntimeError("Quá thời gian chờ xử lý video trong hàng đợi.")


def _cancel_queued_batch_item(item: dict[str, Any]) -> None:
    video_id = str(item.get("video_id") or "").strip()
    channel = str(item.get("channel") or "default")
    mode = str(item.get("mode") or "auto")
    if not video_id:
        return
    try:
        api_process_stop(video_id=video_id, channel=channel, mode=mode)
    except HTTPException:
        pass


@app.on_event("startup")
def _start_desktop_power_suite() -> None:
    from services.desktop_background import apply_saved_desktop_environment

    apply_saved_desktop_environment()
    desktop_batch_queue.start(_run_queued_batch_item, cancel_handler=_cancel_queued_batch_item)
    threading.Thread(target=run_startup_cleanup, name="reupai-storage-sweep", daemon=True).start()


@app.get("/api/desktop/telemetry")
def desktop_telemetry(force: bool = False, _: bool = Depends(require_token)):
    return get_hardware_snapshot(force=force)


@app.post("/api/desktop/open-folder")
def desktop_open_folder(payload: dict[str, Any] | None = None, _: bool = Depends(require_token)):
    target = str((payload or {}).get("target") or "output")
    try:
        return open_local_folder(target)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.get("/api/desktop/storage")
def desktop_storage_summary(_: bool = Depends(require_token)):
    return get_storage_summary()


@app.post("/api/desktop/storage/cleanup")
def desktop_storage_cleanup(payload: dict[str, Any] | None = None, _: bool = Depends(require_token)):
    body = payload or {}
    scope = str(body.get("scope") or "temp").strip().lower()
    if scope not in {"temp", "old_cache", "done_sources", "all"}:
        raise HTTPException(status_code=400, detail="Phạm vi dọn dẹp không hợp lệ.")
    retention_days = body.get("retention_days")
    active_ids = desktop_batch_queue.active_video_ids()
    for job in list_active_jobs(limit=50):
        vid = str((job or {}).get("video_id") or "")
        if vid:
            active_ids.add(vid)
    result = cleanup_storage(scope=scope, retention_days=retention_days, active_video_ids=active_ids)
    result["summary"] = get_storage_summary()
    return result


@app.post("/api/desktop/storage/policy")
def desktop_storage_policy(payload: dict[str, Any] | None = None, _: bool = Depends(require_token)):
    body = payload or {}
    policy = save_storage_policy(
        auto_clean_days=body.get("auto_clean_days"),
        auto_clean_on_startup=body.get("auto_clean_on_startup"),
    )
    return {"ok": True, "policy": policy}


@app.get("/api/desktop/queue")
def desktop_queue_status(_: bool = Depends(require_token)):
    return desktop_batch_queue.snapshot()


@app.post("/api/desktop/queue/enqueue")
def desktop_queue_enqueue(payload: dict[str, Any], _: bool = Depends(require_token)):
    items = payload.get("items")
    if not isinstance(items, list):
        items = [payload] if payload.get("video_id") else []
    if not items:
        raise HTTPException(status_code=400, detail="Cần ít nhất 1 video để thêm vào hàng đợi.")
    added = desktop_batch_queue.enqueue(
        items,
        schedule_time=payload.get("schedule_time"),
        post_action=str(payload.get("post_action") or "none"),
    )
    return {"ok": True, "added": len(added), "items": added, "queue": desktop_batch_queue.snapshot()}


@app.post("/api/desktop/queue/control")
def desktop_queue_control(payload: dict[str, Any], _: bool = Depends(require_token)):
    action = str(payload.get("action") or "").strip().lower()
    if action not in {"pause", "resume", "stop_batch", "wipe", "clear_done", "clear_all", "cancel", "remove", "remove_video", "retry", "run_now"}:
        raise HTTPException(status_code=400, detail="Thao tác hàng đợi không hợp lệ.")
    return desktop_batch_queue.control(
        action,
        item_id=payload.get("item_id"),
        video_id=payload.get("video_id"),
    )


@app.post("/api/desktop/queue/update")
def desktop_queue_update(payload: dict[str, Any], _: bool = Depends(require_token)):
    item_id = str(payload.get("item_id") or "").strip()
    if not item_id:
        raise HTTPException(status_code=400, detail="Thiếu item_id để cập nhật hàng đợi.")
    return desktop_batch_queue.update_item(
        item_id,
        mode=payload.get("mode"),
        channel=payload.get("channel"),
        boost_level=payload.get("boost_level"),
        config=payload.get("config") if isinstance(payload.get("config"), dict) else None,
    )


@app.post("/api/desktop/queue/schedule")
def desktop_queue_schedule(payload: dict[str, Any] | None = None, _: bool = Depends(require_token)):
    body = payload or {}
    return desktop_batch_queue.update_schedule(
        schedule_time=body.get("schedule_time"),
        post_action=str(body.get("post_action") or "none"),
    )


@app.get("/api/desktop/preferences")
def desktop_preferences_get(force: bool = False, _: bool = Depends(require_token)):
    from services.desktop_background import get_desktop_preferences_snapshot

    return {"ok": True, **get_desktop_preferences_snapshot(force=force)}


@app.post("/api/desktop/preferences")
def desktop_preferences_update(payload: dict[str, Any] | None = None, _: bool = Depends(require_token)):
    from services.desktop_background import update_desktop_preferences

    try:
        updated = update_desktop_preferences(payload)
        desktop_batch_queue._sync_sleep_guard()
        return {"ok": True, **updated}
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.get("/api/desktop/notifications")
def desktop_notifications_get(_: bool = Depends(require_token)):
    from services.desktop_background import get_desktop_preferences_snapshot

    return {"ok": True, **get_desktop_preferences_snapshot()}


@app.post("/api/desktop/notifications")
def desktop_notifications_update(payload: dict[str, Any] | None = None, _: bool = Depends(require_token)):
    from services.desktop_background import get_desktop_preferences_snapshot, update_desktop_preferences

    body = payload or {}
    update_desktop_preferences(body)
    if body.get("test"):
        notify_desktop(
            "ReupAI Desktop",
            "Thông báo Windows đang hoạt động! Bạn sẽ nhận tin ngay khi video xuất xong.",
            force=True,
        )
    return {"ok": True, **get_desktop_preferences_snapshot()}


@app.post("/api/discovery/search")
def discovery_youtube_search(payload: dict[str, Any], _: bool = Depends(require_token)):
    from services.youtube_discovery import (
        search_archive_public_domain,
        search_bilibili_series,
        search_chinese_platforms,
        search_wikimedia_free_videos,
        search_youtube_videos,
        translate_discovery_query,
    )

    raw_query = str(payload.get("query") or "").strip()
    if not raw_query:
        raise HTTPException(status_code=400, detail="Vui lòng nhập từ khóa tìm kiếm.")
    source = str(payload.get("source") or "cn").strip().lower()
    search_lang = str(payload.get("search_lang") or "vi").strip().lower()
    prefer_series = bool(payload.get("prefer_series", True))
    cn_platforms = payload.get("cn_platforms")
    req_page = max(1, min(20, int(payload.get("page") or 1)))
    req_limit = max(12, min(100, int(payload.get("limit") or 48)))
    try:
        if source == "cn_series":
            return search_bilibili_series(
                raw_query,
                min_episodes=int(payload.get("min_episodes") or 3),
                sort=str(payload.get("sort") or "newest"),
                limit=req_limit,
                page=req_page,
            )
        if source in {"cn", "bilibili", "douyin", "rednote"}:
            plats = cn_platforms if isinstance(cn_platforms, list) and cn_platforms else (
                ["bilibili", "douyin", "rednote"] if source == "cn" else [source]
            )
            return search_chinese_platforms(
                raw_query,
                platforms=plats,
                prefer_series=prefer_series,
                sort=str(payload.get("sort") or "newest"),
                limit=req_limit,
                page=req_page,
            )
        if source == "all_platforms":
            from concurrent.futures import ThreadPoolExecutor

            req_sort = str(payload.get("sort") or "newest").strip().lower()
            cn_limit = max(24, min(60, int(req_limit * 0.65)))
            yt_limit = max(16, min(40, int(req_limit * 0.45)))
            yt_q = translate_discovery_query(raw_query, search_lang)
            yt_vids: list[dict[str, Any]] = []
            yt_has_more = False
            with ThreadPoolExecutor(max_workers=2) as pool:
                cn_fut = pool.submit(
                    search_chinese_platforms,
                    raw_query,
                    platforms=["bilibili", "douyin", "rednote"],
                    prefer_series=prefer_series,
                    sort=req_sort,
                    limit=cn_limit,
                    page=req_page,
                )
                yt_fut = pool.submit(
                    search_youtube_videos,
                    yt_q,
                    sort=req_sort,
                    time_filter=str(payload.get("time_filter") or "all"),
                    license_filter=str(payload.get("license_filter") or "all"),
                    limit=yt_limit,
                    page=req_page,
                )
                cn_res = cn_fut.result()
                try:
                    yt_res = yt_fut.result()
                    yt_vids = yt_res.get("videos") or []
                    yt_has_more = bool(yt_res.get("has_more"))
                except Exception:
                    yt_vids = []
            seen_merged: set[str] = set()
            merged: list[dict[str, Any]] = []
            for item in list(cn_res.get("videos") or []) + yt_vids:
                vid = str(item.get("video_id") or "")
                if vid and vid not in seen_merged:
                    seen_merged.add(vid)
                    merged.append(item)
            if prefer_series:
                if req_sort in {"newest", "date"}:
                    merged.sort(key=lambda x: (1 if x.get("is_series") else 0, str(x.get("upload_date") or ""), int(x.get("pubdate") or 0)), reverse=True)
                elif req_sort in {"likes", "most_liked"}:
                    merged.sort(key=lambda x: (1 if x.get("is_series") else 0, max(int(x.get("like_count") or 0), int(x.get("favorite_count") or 0)), int(x.get("view_count") or 0)), reverse=True)
                elif req_sort in {"comments", "engagement"}:
                    merged.sort(key=lambda x: (1 if x.get("is_series") else 0, int(x.get("comment_count") or 0), int(x.get("view_count") or 0)), reverse=True)
                elif req_sort in {"hot", "trending", "relevance", "totalrank"}:
                    merged.sort(key=lambda x: (1 if x.get("is_series") else 0, int(x.get("like_count") or 0) * 8 + int(x.get("comment_count") or 0) * 5 + int(x.get("view_count") or 0)), reverse=True)
                else:
                    merged.sort(key=lambda x: (1 if x.get("is_series") else 0, int(x.get("view_count") or 0)), reverse=True)
            cn_res["source"] = "all_platforms"
            cn_res["videos"] = merged
            cn_res["count"] = len(merged)
            cn_res["page"] = req_page
            cn_res["has_more"] = bool(cn_res.get("has_more") or yt_has_more)
            return cn_res
        if source == "archive":
            arch_q = translate_discovery_query(raw_query, "en") if search_lang == "vi" else translate_discovery_query(raw_query, search_lang)
            res = search_archive_public_domain(arch_q, limit=req_limit, page=req_page)
            res["original_query"] = raw_query
            res["translated_query"] = arch_q if arch_q.lower() != raw_query.lower() else ""
            return res
        if source == "wikimedia":
            wiki_q = translate_discovery_query(raw_query, "en") if search_lang == "vi" else translate_discovery_query(raw_query, search_lang)
            res = search_wikimedia_free_videos(wiki_q, limit=req_limit, page=req_page)
            res["original_query"] = raw_query
            res["translated_query"] = wiki_q if wiki_q.lower() != raw_query.lower() else ""
            return res
        effective_query = translate_discovery_query(raw_query, search_lang)
        res = search_youtube_videos(
            effective_query,
            sort=str(payload.get("sort") or "relevance"),
            time_filter=str(payload.get("time_filter") or "all"),
            license_filter=str(payload.get("license_filter") or "all"),
            duration_filter=str(payload.get("duration_filter") or "all"),
            min_duration_sec=int(payload.get("min_duration_sec") or 0),
            limit=req_limit,
            page=req_page,
        )
        res["source"] = "youtube"
        res["original_query"] = raw_query
        res["translated_query"] = effective_query if effective_query.lower() != raw_query.lower() else ""
        return res
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc) or "Không tìm kiếm được nguồn video.") from exc


@app.post("/api/discovery/verify-license")
def discovery_verify_license(payload: dict[str, Any], _: bool = Depends(require_token)):
    from services.youtube_discovery import verify_youtube_copyright_safety

    video_id = str(payload.get("video_id") or "").strip()
    if not video_id:
        raise HTTPException(status_code=400, detail="Thiếu video_id để kiểm tra bản quyền.")
    try:
        return verify_youtube_copyright_safety(video_id)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc) or "Không xác minh được giấy phép video.") from exc


@app.get("/api/studio/recap/sources")
def studio_recap_sources(_: bool = Depends(require_token)):
    """List completed output videos available on disk for AI script rewriting."""
    outputs_res = api_library_outputs(local_library_request(), limit=300)
    lib = api_library_videos(local_library_request(), limit=300)
    raw_outputs = outputs_res.get("outputs") if isinstance(outputs_res, dict) else []
    raw_videos = lib.get("videos") if isinstance(lib, dict) else []
    lib_by_id = {
        str(v.get("video_id") or "").strip(): v
        for v in (raw_videos or [])
        if isinstance(v, dict) and v.get("video_id")
    }
    results: list[dict[str, Any]] = []
    seen: set[str] = set()

    # 1. All rendered outputs first (newest first)
    for out in raw_outputs or []:
        if not isinstance(out, dict):
            continue
        vid = str(out.get("video_id") or "").strip()
        if not vid or vid in seen:
            continue
        seen.add(vid)
        vmeta = lib_by_id.get(vid) or {}
        raw_thumb = str(out.get("thumbnail") or vmeta.get("thumbnail") or vmeta.get("cover") or vmeta.get("poster") or "").strip()
        cover_path = f"/api/cover?url={quote(raw_thumb, safe='')}" if raw_thumb.startswith(("http://", "https://")) else ""
        results.append(
            {
                "video_id": vid,
                "channel": str(out.get("channel") or vmeta.get("active_channel") or vmeta.get("channel") or "default"),
                "mode": str(out.get("mode") or "voiceover"),
                "title": str(out.get("title") or vmeta.get("title") or vid),
                "is_output": True,
                "thumbnail": raw_thumb,
                "cover_path": cover_path,
            }
        )

    # 2. Additional downloaded/library videos
    for v in raw_videos or []:
        if not isinstance(v, dict):
            continue
        vid = str(v.get("video_id") or "").strip()
        if not vid or vid in seen:
            continue
        channel = str(v.get("active_channel") or v.get("channel") or "default")
        has_voice = bool(v.get("voice_done") or v.get("voice_url"))
        has_sub = bool(v.get("subtitle_done") or v.get("subtitle_url"))
        if not (has_voice or has_sub or v.get("downloaded")):
            continue
        preferred_mode = "voiceover" if has_voice else "subtitle"
        raw_thumb = str(v.get("thumbnail") or v.get("cover") or v.get("poster") or "").strip()
        cover_path = f"/api/cover?url={quote(raw_thumb, safe='')}" if raw_thumb.startswith(("http://", "https://")) else ""
        seen.add(vid)
        results.append(
            {
                "video_id": vid,
                "channel": channel,
                "mode": preferred_mode,
                "title": str(v.get("title") or vid),
                "is_output": bool(has_voice or has_sub),
                "thumbnail": raw_thumb,
                "cover_path": cover_path,
            }
        )
    return {"ok": True, "videos": results[:200]}


@app.get("/api/studio/recap/source-script")
def studio_recap_source_script(
    video_id: str,
    channel: str = "default",
    mode: str = "voice",
    _: bool = Depends(require_token),
):
    """Load real SRT/subtitle transcript of an existing output video for rewriting."""
    vid = validate_video_id(video_id)
    ch = validate_channel(channel)
    norm_mode = "voiceover" if str(mode or "").strip().lower() in {"voice", "voiceover"} else "subtitle"
    lines_out: list[str] = []
    try:
        edit_data = api_output_edit(video_id=vid, channel=ch, mode=norm_mode)
        sub_lines = (edit_data or {}).get("lines") or []
        for ln in sub_lines:
            txt = str(ln.get("translated_text") or ln.get("text") or "").strip()
            if not txt:
                continue
            s = float(ln.get("start") or 0)
            e = float(ln.get("end") or s)
            lines_out.append(f"[{int(s)//60:02d}:{int(s)%60:02d} - {int(e)//60:02d}:{int(e)%60:02d}] {txt}")
    except Exception:
        pass

    if not lines_out:
        jdir = job_dir_for(ch, vid)
        if jdir.is_dir():
            preferred_srts = [
                jdir / "vietnamese.srt",
                jdir / "final_sub.srt",
                jdir / "chinese.srt",
                *[p for p in sorted(jdir.rglob("*.srt")) if p.name not in {"vietnamese.srt", "final_sub.srt", "chinese.srt"}],
            ]
            for srt_file in preferred_srts:
                if not srt_file.is_file():
                    continue
                try:
                    raw_srt = srt_file.read_text(encoding="utf-8-sig", errors="replace").strip()
                    if raw_srt:
                        return {"ok": True, "video_id": vid, "lines_count": raw_srt.count("-->"), "script_text": raw_srt[:12000]}
                except OSError:
                    continue

    return {
        "ok": True,
        "video_id": vid,
        "lines_count": len(lines_out),
        "script_text": "\n".join(lines_out)[:12000],
    }


@app.post("/api/studio/recap/generate")
def studio_recap_generate(payload: dict[str, Any], _: bool = Depends(require_token)):
    from services.ai_recap_studio import generate_recap_script

    try:
        return generate_recap_script(
            title=str(payload.get("title") or ""),
            source_text=str(payload.get("source_text") or ""),
            style=str(payload.get("style") or "dramatic"),
            target_minutes=int(payload.get("target_minutes") or 3),
            language=str(payload.get("language") or "vi"),
            character_lock=str(payload.get("character_lock") or ""),
            custom_instructions=str(payload.get("custom_instructions") or ""),
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc) or "Không tạo được kịch bản Review AI.") from exc


@app.post("/api/studio/recap/rewrite-scene")
def studio_recap_rewrite_scene(payload: dict[str, Any], _: bool = Depends(require_token)):
    from services.ai_recap_studio import rewrite_single_scene

    try:
        return rewrite_single_scene(
            narration=str(payload.get("narration") or ""),
            direction=str(payload.get("direction") or "dramatic"),
            title=str(payload.get("title") or ""),
            style=str(payload.get("style") or "dramatic"),
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc) or "Không viết lại được phân đoạn.") from exc


@app.post("/api/studio/recap/calendar")
def studio_recap_calendar(payload: dict[str, Any], _: bool = Depends(require_token)):
    from services.ai_recap_studio import generate_content_calendar_ai

    try:
        return generate_content_calendar_ai(
            niche=str(payload.get("niche") or "Review Phim / Anime"),
            days=int(payload.get("days") or 14),
            channel_goal=str(payload.get("channel_goal") or ""),
        )
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc) or "Không lập được lịch nội dung AI.") from exc


def _parse_time_range_seconds(time_range: str, fallback_start: float, default_len: float = 18.0) -> tuple[float, float]:
    import re as _re

    matches = _re.findall(r"(\d{1,2}):(\d{2})(?::(\d{2}))?", str(time_range or ""))
    vals: list[float] = []
    for m in matches[:2]:
        if m[2]:
            vals.append(int(m[0]) * 3600 + int(m[1]) * 60 + int(m[2]))
        else:
            vals.append(int(m[0]) * 60 + int(m[1]))
    if len(vals) == 2 and vals[1] > vals[0]:
        s = max(fallback_start, float(vals[0]))
        e = max(s + 3.0, float(vals[1]))
        return s, e
    return fallback_start, fallback_start + default_len


@app.post("/api/studio/recap/apply")
def studio_recap_apply(payload: dict[str, Any], _: bool = Depends(require_token)):
    """Re-process the selected video using the newly rewritten AI Review script."""
    vid = validate_video_id(str(payload.get("video_id") or "").strip())
    ch = validate_channel(str(payload.get("channel") or "default"))
    raw_mode = str(payload.get("mode") or "voiceover").strip().lower()
    mode = "voiceover" if raw_mode in {"voice", "voiceover"} else "subtitle"
    raw_url = str(payload.get("url") or "").strip()
    if not raw_url:
        try:
            job_meta = read_json_file(job_dir_for(ch, vid) / "job.json") or {}
            raw_url = str(job_meta.get("url") or "").strip()
        except Exception:
            raw_url = ""
    if not raw_url:
        if vid.upper().startswith("BV"):
            raw_url = f"https://www.bilibili.com/video/{vid}/"
        elif vid.isdigit():
            raw_url = f"https://www.douyin.com/video/{vid}"
        else:
            raw_url = f"https://www.youtube.com/watch?v={vid}"
    voice = str(payload.get("voice") or "Trúc Ly")
    boost_level = max(0, min(100, int(payload.get("gpu_boost_level", 50))))
    scenes = payload.get("scenes")
    if not isinstance(scenes, list) or not scenes:
        raise HTTPException(status_code=400, detail="Chưa có kịch bản mới để xử lý lại video.")

    transcript_lines: list[dict[str, Any]] = []
    cursor = 0.0
    for sc in scenes:
        if not isinstance(sc, dict):
            continue
        narration = str(sc.get("narration") or "").strip()
        if not narration:
            continue
        s, e = _parse_time_range_seconds(str(sc.get("time_range") or ""), cursor)
        cursor = e + 0.2
        transcript_lines.append(
            {
                "start": round(s, 2),
                "end": round(e, 2),
                "text": narration,
                "translated_text": narration,
            }
        )
    if not transcript_lines:
        raise HTTPException(status_code=400, detail="Kịch bản mới không có lời đọc hợp lệ.")

    # Fit rewritten scene timings inside actual source video duration if shorter than target minutes
    try:
        src_path = local_source_for_process(ch, vid)
        if src_path:
            from services.final_renderer import _probe_media_duration
            vid_dur = float(_probe_media_duration(Path(src_path)) or 0.0)
            last_end = float(transcript_lines[-1]["end"])
            if vid_dur > 4.0 and last_end > vid_dur:
                scale = (vid_dur - 0.3) / last_end
                prev_e = 0.0
                for ln in transcript_lines:
                    ns = max(prev_e, round(float(ln["start"]) * scale, 2))
                    ne = max(ns + 0.5, min(vid_dur - 0.1, round(float(ln["end"]) * scale, 2)))
                    ln["start"], ln["end"] = ns, ne
                    prev_e = ne
    except Exception:
        pass

    req_kwargs: dict[str, Any] = {
        "manual_transcript": transcript_lines,
        "voice": voice,
        "gpu_boost_level": boost_level,
        "boost_gpu": boost_level > 0,
        "regenerate_voice": True,
        "audio_ducking": bool(payload.get("audio_ducking", True)),
        "voice_enhance": str(payload.get("voice_enhance") or "studio"),
        "subtitle_animation": str(payload.get("subtitle_animation") or "none"),
    }
    filtered_kwargs = {k: v for k, v in req_kwargs.items() if k in ProcessRequest.model_fields and k not in {"url", "video_id", "channel", "mode"}}
    body = ProcessRequest(url=raw_url, video_id=vid, channel=ch, mode=mode, **filtered_kwargs)
    api_process(body, local_request())
    return {
        "ok": True,
        "video_id": vid,
        "channel": ch,
        "mode": mode,
        "lines_count": len(transcript_lines),
        "message": f"Đang xử lý lại video theo kịch bản mới ({len(transcript_lines)} phân đoạn)…",
    }


_recap_render_jobs: dict[str, dict[str, Any]] = {}
_recap_render_lock = threading.Lock()


@app.post("/api/studio/recap/render")
def studio_recap_render(payload: dict[str, Any], _: bool = Depends(require_token)):
    from runtime_paths import get_output_dir
    from services.ai_recap_studio import render_recap_video

    scenes = payload.get("scenes")
    if not isinstance(scenes, list) or not scenes:
        raise HTTPException(status_code=400, detail="Kịch bản chưa có cảnh nào để xuất video AI.")
    title = str(payload.get("title") or "AI Review Video").strip()
    aspect_ratio = str(payload.get("aspect_ratio") or "9:16")
    voice = str(payload.get("voice") or "Trúc Ly")
    visual_mode = str(payload.get("visual_mode") or "ai_image")
    job_id = secrets.token_hex(6)

    with _recap_render_lock:
        _recap_render_jobs[job_id] = {
            "ok": True,
            "job_id": job_id,
            "status": "processing",
            "progress": 2,
            "message": "Đang khởi động trình dựng Video AI…",
            "filename": "",
            "relative_path": "",
            "error": "",
        }

    def _run():
        def _prog(pct: int, msg: str):
            with _recap_render_lock:
                st = _recap_render_jobs.get(job_id)
                if st:
                    st["progress"] = int(pct)
                    st["message"] = str(msg)

        try:
            res = render_recap_video(
                title=title,
                scenes=scenes,
                output_dir=get_output_dir() / "recap",
                aspect_ratio=aspect_ratio,
                voice=voice,
                visual_mode=visual_mode,
                on_progress=_prog,
            )
            with _recap_render_lock:
                st = _recap_render_jobs.get(job_id)
                if st:
                    st.update(
                        status="completed",
                        progress=100,
                        filename=res["filename"],
                        relative_path=res["relative_path"],
                        encoder=res["encoder"],
                        message=f"Đã xuất xong Video AI: {res['filename']}",
                    )
            notify_desktop("ReupAI — Xuất Video AI hoàn tất", f"Video {res['filename']} đã sẵn sàng trong thư mục thành phẩm!")
        except Exception as exc:
            with _recap_render_lock:
                st = _recap_render_jobs.get(job_id)
                if st:
                    st.update(
                        status="error",
                        error=str(exc) or "Xuất Video AI thất bại.",
                        message=f"Lỗi: {str(exc)[:180]}",
                    )

    threading.Thread(target=_run, name=f"reupai-recap-{job_id}", daemon=True).start()
    return {"ok": True, "job_id": job_id, "status": "processing"}


@app.get("/api/studio/recap/render/{job_id}")
def studio_recap_render_status(job_id: str, _: bool = Depends(require_token)):
    with _recap_render_lock:
        st = _recap_render_jobs.get(job_id)
        if not st:
            raise HTTPException(status_code=404, detail="Không tìm thấy tiến trình dựng Video AI.")
        return dict(st)


# ---------------------------------------------------------------------------
# 1-Click Auto-Pipeline Studio (Saved Sources & Series) & 10s Voice Cloning
# ---------------------------------------------------------------------------
@app.get("/api/studio/auto-pipeline/targets")
def studio_auto_pipeline_targets(_: bool = Depends(require_token)):
    """Return user's real Saved Sources, Saved Series, and Single Videos for 1-Click Auto-Pipeline."""
    sources_raw = api_saved_sources()
    series_raw = api_list_saved_series(local_library_request())
    videos_raw = api_library_videos(local_library_request(), limit=60)
    sources = sources_raw.get("sources") if isinstance(sources_raw, dict) else (sources_raw if isinstance(sources_raw, list) else [])
    series = series_raw.get("series") if isinstance(series_raw, dict) else (series_raw if isinstance(series_raw, list) else [])
    videos = videos_raw.get("videos") if isinstance(videos_raw, dict) else (videos_raw if isinstance(videos_raw, list) else [])
    return {
        "ok": True,
        "sources": [
            {
                "id": s.get("id"),
                "name": str(s.get("name") or s.get("title") or s.get("url") or f"Nguồn #{s.get('id')}"),
                "url": str(s.get("url") or ""),
                "platform": str(s.get("platform") or ""),
                "video_count": int(s.get("video_count") or 0),
                "cover_path": str(s.get("cover_path") or s.get("thumbnail") or ""),
            }
            for s in (sources or [])
            if isinstance(s, dict) and s.get("id") is not None
        ],
        "series": [
            {
                "name": str(sr.get("name") or sr.get("series") or ""),
                "video_count": int(sr.get("video_count") or sr.get("count") or 0),
                "cover_path": str(sr.get("cover_path") or sr.get("thumbnail") or ""),
            }
            for sr in (series or [])
            if isinstance(sr, dict) and (sr.get("name") or sr.get("series"))
        ],
        "videos": [
            {
                "video_id": str(v.get("video_id") or ""),
                "title": str(v.get("title") or v.get("video_id") or ""),
                "channel": str(v.get("active_channel") or v.get("channel") or "default"),
                "url": str(v.get("url") or ""),
                "thumbnail": str(v.get("thumbnail") or ""),
                "cover_path": str(v.get("cover_path") or (f"/api/cover?url={quote(str(v.get('thumbnail') or ''), safe='')}" if str(v.get("thumbnail") or "").startswith(("http://", "https://")) else "")),
                "duration": int(v.get("duration") or 0),
                "voice_done": bool(v.get("voice_done")),
                "subtitle_done": bool(v.get("subtitle_done")),
            }
            for v in (videos or [])
            if isinstance(v, dict) and v.get("video_id")
        ],
    }


@app.post("/api/studio/auto-pipeline/run")
def studio_auto_pipeline_run(payload: dict[str, Any], _: bool = Depends(require_token)):
    from services.auto_pipeline import start_auto_pipeline_run

    def _resolve_videos(cfg: dict[str, Any]) -> list[dict[str, Any]]:
        kind = str(cfg.get("target_kind") or "source").strip().lower()
        only_unprocessed = bool(cfg.get("only_unprocessed", True))
        if kind == "video":
            vid_id = str(cfg.get("video_id") or "").strip()
            vid_url = str(cfg.get("video_url") or cfg.get("url") or "").strip()
            vid_channel = str(cfg.get("channel") or "default").strip() or "default"
            vid_title = str(cfg.get("target_label") or cfg.get("title") or "").strip()
            if vid_id:
                lib = api_library_videos(local_library_request(), limit=200)
                all_vids = (lib.get("videos") if isinstance(lib, dict) else []) or []
                match = next((v for v in all_vids if str(v.get("video_id") or "") == vid_id), None)
                if match:
                    return [match]
                return [{
                    "video_id": vid_id,
                    "channel": vid_channel,
                    "url": vid_url,
                    "title": vid_title or vid_id,
                    "thumbnail": str(cfg.get("thumbnail") or ""),
                    "cover_path": str(cfg.get("cover_path") or ""),
                }]
            if vid_url:
                import hashlib
                gen_id = f"single_{hashlib.sha1(vid_url.encode('utf-8')).hexdigest()[:10]}"
                return [{
                    "video_id": gen_id,
                    "channel": "auto_single",
                    "url": vid_url,
                    "title": vid_title or vid_url[:64],
                    "thumbnail": str(cfg.get("thumbnail") or ""),
                    "cover_path": str(cfg.get("cover_path") or ""),
                }]
            return []
        if kind == "series" and cfg.get("series_name"):
            lib = api_library_videos(local_library_request(), series=str(cfg["series_name"]), limit=100)
        elif kind == "source" and cfg.get("source_id"):
            lib = api_library_videos(local_library_request(), source_id=int(cfg["source_id"]), limit=100)
        else:
            lib = api_library_videos(local_library_request(), limit=100)
        vids = (lib.get("videos") if isinstance(lib, dict) else []) or []
        if only_unprocessed:
            unproc = [v for v in vids if not (v.get("voice_done") or v.get("subtitle_done"))]
            if unproc:
                vids = unproc
        return vids

    def _run_one_video(video: dict[str, Any], pcfg: dict[str, Any], on_prog) -> dict[str, Any]:
        vid = str(video.get("video_id") or "").strip()
        channel = str(video.get("active_channel") or video.get("channel") or "default")
        mode = _normalize_process_modes(str(pcfg.get("mode") or "voiceover"))[-1]
        title = str(video.get("title") or vid)
        raw_url = str(video.get("url") or pcfg.get("url") or "").strip()
        resolved_url = _ensure_source_ready(vid, channel, raw_url)
        req_fields = {k: v for k, v in pcfg.items() if k in ProcessRequest.model_fields and k not in {"video_id", "channel", "mode", "url"}}
        body = ProcessRequest(url=resolved_url, video_id=vid, channel=channel, mode=mode, **req_fields)
        api_process(body, local_request())
        deadline = time.time() + 4 * 3600
        while time.time() < deadline:
            time.sleep(2.0)
            st = api_process_status(video_id=vid, channel=channel, mode=mode) or {}
            status = str(st.get("status") or "").lower()
            raw_pct = st.get("percent")
            pct = int(raw_pct if raw_pct is not None else (st.get("progress") or 0))
            msg = str(st.get("message") or st.get("stage") or "Đang xử lý…")
            on_prog(pct, msg)
            if status in {"completed", "done"}:
                res_file = find_result_file(channel, vid, mode)
                out_path = str(res_file) if res_file else str(st.get("output_path") or "")
                rel_path = ""
                if out_path:
                    try:
                        rel_path = Path(out_path).resolve().relative_to(get_runtime_root().resolve()).as_posix()
                    except Exception:
                        rel_path = ""
                return {
                    "video_id": vid,
                    "channel": channel,
                    "mode": mode,
                    "title": title,
                    "output_path": out_path,
                    "relative_path": rel_path,
                    "filename": Path(out_path).name if out_path else f"{vid}.mp4",
                }
            if status in {"failed", "error", "stopped", "cancelled"}:
                raise RuntimeError(str(st.get("error") or st.get("message") or f"Job {status}"))
        raise RuntimeError("Quá thời gian xử lý video trong Auto-Pipeline.")

    try:
        return start_auto_pipeline_run(payload, resolve_videos_fn=_resolve_videos, run_video_fn=_run_one_video)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc) or "Không khởi động được Auto-Pipeline.") from exc


@app.get("/api/studio/auto-pipeline/status/{run_id}")
def studio_auto_pipeline_status(run_id: str, _: bool = Depends(require_token)):
    from services.auto_pipeline import get_auto_pipeline_run

    run = get_auto_pipeline_run(run_id)
    if not run:
        raise HTTPException(status_code=404, detail="Không tìm thấy tiến trình Auto-Pipeline.")
    return run


@app.post("/api/studio/auto-pipeline/stop/{run_id}")
def studio_auto_pipeline_stop(run_id: str, _: bool = Depends(require_token)):
    from services.auto_pipeline import stop_auto_pipeline_run

    run = stop_auto_pipeline_run(run_id)
    if not run:
        raise HTTPException(status_code=404, detail="Không tìm thấy tiến trình Auto-Pipeline.")
    cur_vid = run.get("current_video") or {}
    vid_id = str(cur_vid.get("video_id") or "").strip()
    if vid_id:
        ch = str(cur_vid.get("channel") or "default")
        m = _normalize_process_modes(str(run.get("mode") or "voiceover"))[-1]
        try:
            api_stop_job(video_id=vid_id, channel=ch, mode=m)
        except Exception:
            pass
    return {"ok": True, "run": run}


@app.get("/api/studio/auto-pipeline/list")
def studio_auto_pipeline_list(_: bool = Depends(require_token)):
    from services.auto_pipeline import list_auto_pipeline_runs

    return {"ok": True, "runs": list_auto_pipeline_runs()}


@app.post("/api/outputs/auto-thumbnail")
def api_auto_generate_output_thumbnail(payload: dict[str, Any], _: bool = Depends(require_token)):
    """Generate a 1280x720 CTR Thumbnail from a rendered output video using a Thumbnail Studio layout."""
    from services.thumbnail_generator import generate_hook_thumbnail, save_output_thumbnail_from_data_url

    vid = str(payload.get("video_id") or "").strip()
    channel = str(payload.get("channel") or "default").strip() or "default"
    mode = str(payload.get("mode") or "voiceover").strip() or "voiceover"
    hook_text = str(payload.get("hook_text") or payload.get("title") or "").strip()
    sub_text = str(payload.get("sub_text") or "").strip()
    template = payload.get("template") if isinstance(payload.get("template"), dict) else None
    if not vid:
        raise HTTPException(status_code=400, detail="Thiếu video_id.")
    res_file = find_result_file(channel, vid, mode) or find_result_file(channel, vid, "subtitle") or find_result_file(channel, vid, "voiceover")
    if not res_file or not Path(res_file).is_file():
        raise HTTPException(status_code=404, detail="Không tìm thấy video thành phẩm để cắt khung hình.")
    data_url = generate_hook_thumbnail(
        Path(res_file),
        hook_text[:44],
        timestamp_seconds=float(payload.get("timestamp_seconds") or 8.0),
        template=template,
        sub_text=sub_text[:48],
    )
    try:
        save_output_thumbnail_from_data_url(Path(res_file), data_url)
    except Exception:
        pass
    return {"ok": True, "data_url": data_url}


@app.post("/api/outputs/thumbnail")
def api_save_output_thumbnail(payload: dict[str, Any], _: bool = Depends(require_token)):
    """Attach & save a 1280x720 Thumbnail Studio JPG directly alongside a rendered output video."""
    from services.thumbnail_generator import save_output_thumbnail_from_data_url

    vid = str(payload.get("video_id") or "").strip()
    channel = str(payload.get("channel") or "default").strip() or "default"
    mode = str(payload.get("mode") or "voiceover").strip() or "voiceover"
    data_url = str(payload.get("image_data_url") or "").strip()
    if not vid or not data_url:
        raise HTTPException(status_code=400, detail="Thiếu video_id hoặc ảnh thumbnail.")
    res_file = find_result_file(channel, vid, mode) or find_result_file(channel, vid, "subtitle") or find_result_file(channel, vid, "voiceover")
    if not res_file or not Path(res_file).is_file():
        raise HTTPException(status_code=404, detail="Không tìm thấy file video thành phẩm trên máy.")
    thumb_path = save_output_thumbnail_from_data_url(Path(res_file), data_url)
    try:
        rel_path = thumb_path.resolve().relative_to(get_runtime_root().resolve()).as_posix()
    except Exception:
        rel_path = ""
    return {"ok": True, "path": str(thumb_path), "relative_path": rel_path, "filename": thumb_path.name}


def _trim_at_word(text: str, max_len: int) -> str:
    """Trim text cleanly at a word boundary without ever cutting a Vietnamese word in half."""
    clean = re.sub(r"\s+", " ", str(text or "")).strip()
    if len(clean) <= max_len:
        return clean
    cut = clean[: max_len + 1]
    sp = cut.rfind(" ")
    if sp >= max(8, int(max_len * 0.55)):
        return cut[:sp].rstrip(" ,;:-–—/")
    return clean[:max_len].rstrip(" ,;:-–—/")


def _extract_episode_badge(title: str) -> str:
    """Extract episode / multi-part badge (e.g. TẬP 1-5, TẬP 3, FULL TẬP) from source title."""
    t = str(title or "").strip()
    if not t:
        return ""
    m = re.search(r"第\s*(\d{1,4})\s*[-~—到至]\s*(\d{1,4})\s*[集话話回期部]", t)
    if m:
        return f"TẬP {m.group(1)}-{m.group(2)}"
    m = re.search(r"第\s*(\d{1,4})\s*[集话話回期部]", t)
    if m:
        return f"TẬP {m.group(1)}"
    m = re.search(r"(?:TẬP|TAP|EP\.?|E|PHẦN|PHAN|PART|P)\s*(\d{1,4})\s*[-~–]\s*(\d{1,4})", t, flags=re.IGNORECASE)
    if m:
        return f"TẬP {m.group(1)}-{m.group(2)}"
    m = re.search(r"\b(?:TẬP|TAP|EP\.?|PHẦN|PHAN|PART)\s*(\d{1,4})\b", t, flags=re.IGNORECASE)
    if m:
        return f"TẬP {m.group(1)}"
    if re.search(r"全集|合集|一口气看完|FULL\s*(?:TẬP|BỘ|EP)", t, flags=re.IGNORECASE):
        return "FULL TẬP"
    return ""


def _is_bare_video_id(text: str) -> bool:
    s = str(text or "").strip()
    if not s:
        return True
    if re.match(r"^(?:Bilibili\s+)?BV[0-9A-Za-z]{8,16}$", s, flags=re.IGNORECASE):
        return True
    if re.match(r"^[0-9A-Za-z_-]{6,20}$", s) and " " not in s:
        return True
    return False


_bili_title_cache: dict[str, str] = {}


def _resolve_real_source_title(video_id: str = "", fallback_title: str = "") -> str:
    """Look up the real original source title from library DB or Bilibili page metadata."""
    vid = str(video_id or "").strip()
    candidate = str(fallback_title or "").strip()
    if vid:
        try:
            lib = api_library_videos(local_library_request(), limit=500)
            for v in (lib.get("videos") or []):
                if str(v.get("video_id") or "").strip() == vid:
                    db_title = str(v.get("title") or "").strip()
                    if db_title and not _is_bare_video_id(db_title):
                        return db_title
        except Exception:
            pass
    if candidate and not _is_bare_video_id(candidate):
        return candidate
    bvid_match = re.search(r"(BV[0-9A-Za-z]{10,14})", vid or candidate)
    if bvid_match:
        bvid = bvid_match.group(1)
        if bvid in _bili_title_cache:
            return _bili_title_cache[bvid]
        try:
            import requests as _req

            resp = _req.get(
                f"https://www.bilibili.com/video/{bvid}/",
                headers={
                    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
                    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
                    "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
                },
                timeout=5.0,
            )
            if resp.status_code == 200:
                m = re.search(r"<title[^>]*>(.*?)</title>", resp.text, flags=re.DOTALL | re.IGNORECASE)
                if m:
                    raw_t = html.unescape(m.group(1)).strip()
                    raw_t = re.sub(r"[_-]\s*哔哩哔哩\s*[_-]\s*bilibili\s*$", "", raw_t, flags=re.IGNORECASE).strip()
                    if raw_t and "出错啦" not in raw_t and not _is_bare_video_id(raw_t):
                        _bili_title_cache[bvid] = raw_t
                        return raw_t
        except Exception:
            pass
    return candidate or vid or "Video ReupAI"


def _probe_video_duration(video_path: Path) -> float:
    from services.thumbnail_generator import _find_ffmpeg
    import subprocess as _sp

    ffmpeg_bin = _find_ffmpeg()
    ffprobe_bin = None
    if ffmpeg_bin:
        cand = Path(ffmpeg_bin).with_name("ffprobe.exe" if sys.platform == "win32" else "ffprobe")
        if cand.is_file():
            ffprobe_bin = str(cand)
    ffprobe_bin = ffprobe_bin or shutil.which("ffprobe")
    creationflags = 0x08000000 if sys.platform == "win32" else 0
    if ffprobe_bin:
        try:
            out = _sp.run(
                [ffprobe_bin, "-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", str(video_path)],
                capture_output=True,
                text=True,
                timeout=8,
                creationflags=creationflags,
            )
            val = float((out.stdout or "").strip())
            if val > 0:
                return val
        except Exception:
            pass
    return 0.0


@app.get("/api/studio/thumbnail/frame")
def api_studio_thumbnail_frame(
    video_id: str,
    channel: str = "default",
    mode: str = "voiceover",
    source: str = "output",
    t: float = -1.0,
    slot_height: int = 0,
    fit: bool = False,
    include_metadata: bool = True,
    thumb: bool = False,
    _: bool = Depends(require_token),
):
    """Extract a YouTube or Shorts preview frame directly from a local video."""
    import base64
    import subprocess as _sp
    from services.thumbnail_generator import _find_ffmpeg

    vid = validate_video_id(video_id)
    ch = validate_channel(channel)
    src_kind = str(source or "output").strip().lower()
    target = _thumbnail_source(src_kind, ch, vid, mode)
    video_path = Path(target)
    if thumb and not slot_height:
        saved_thumb = video_path.with_suffix(".thumbnail.jpg")
        if saved_thumb.is_file():
            try:
                raw_saved = saved_thumb.read_bytes()
                if raw_saved:
                    return {
                        "ok": True,
                        "image_data_url": f"data:image/jpeg;base64,{base64.b64encode(raw_saved).decode('ascii')}",
                        "duration": 0.0,
                        "t": 0.0,
                        "source_title": "",
                        "episode_badge": "",
                    }
            except OSError:
                pass
    frame_filter = (
        "scale=320:180:force_original_aspect_ratio=increase,crop=320:180"
        if thumb
        else "scale=1280:720:force_original_aspect_ratio=increase,crop=1280:720"
    )
    jpeg_q = "6" if thumb else "2"
    if slot_height:
        from services.manual_editor import shorts_slot_filter
        try:
            frame_filter = shorts_slot_filter(slot_height, fit)
        except ValueError as err:
            raise HTTPException(status_code=400, detail=str(err)) from err

    ffmpeg_bin = _find_ffmpeg()
    if not ffmpeg_bin:
        raise HTTPException(status_code=500, detail="Không tìm thấy FFmpeg để cắt khung hình.")

    duration = _probe_video_duration(video_path)
    if t < 0:
        used_t = min(max(1.5, duration * 0.25), max(0.2, duration - 0.5)) if duration > 0 else 2.0
    else:
        used_t = max(0.0, min(float(t), max(0.0, duration - 0.1))) if duration > 0 else max(0.0, float(t))

    creationflags = 0x08000000 if sys.platform == "win32" else 0

    def _grab(sec: float) -> bytes:
        cmd = [
            ffmpeg_bin,
            "-hide_banner",
            "-loglevel",
            "error",
            "-ss",
            f"{max(0.0, sec):.2f}",
            "-i",
            str(video_path),
            "-frames:v",
            "1",
            "-vf",
            frame_filter,
            "-q:v",
            jpeg_q,
            "-f",
            "image2pipe",
            "-vcodec",
            "mjpeg",
            "-",
        ]
        res = _sp.run(cmd, capture_output=True, timeout=15, creationflags=creationflags)
        return res.stdout if res.returncode == 0 and res.stdout else b""

    raw = _grab(used_t)
    if not raw and used_t > 0.5:
        used_t = 0.5
        raw = _grab(used_t)
    if not raw:
        used_t = 0.0
        raw = _grab(0.0)
    if not raw:
        raise HTTPException(status_code=500, detail="FFmpeg không giải mã được khung hình từ video này.")

    real_title = _resolve_real_source_title(vid) if include_metadata else ""
    b64 = base64.b64encode(raw).decode("ascii")
    return {
        "ok": True,
        "image_data_url": f"data:image/jpeg;base64,{b64}",
        "duration": round(duration, 2),
        "t": round(used_t, 2),
        "source_title": real_title,
        "episode_badge": _extract_episode_badge(real_title),
    }


def _thumbnail_source(source: str, channel: str, video_id: str, mode: str) -> Path:
    if source == "download":
        path = local_source_for_process(channel, video_id)
    elif source == "output" and mode in {"subtitle", "voiceover"}:
        path = find_result_file(channel, video_id, mode)
    else:
        raise HTTPException(status_code=400, detail="Hãy chọn video đã tải hoặc video thành phẩm.")
    if not path or not Path(path).is_file():
        raise HTTPException(status_code=404, detail="Không tìm thấy video đã chọn. Hãy làm mới thư viện.")
    return Path(path)


@app.post("/api/studio/thumbnail/shorts")
def render_thumbnail_shorts(
    panels: UploadFile = File(...),
    source: Literal["download", "output", "local"] = Form(...),
    slot_height: int = Form(608),
    fit: bool = Form(False),
    video_id: str = Form(""),
    channel: str = Form("default"),
    mode: str = Form("subtitle"),
    title: str = Form(""),
    trim_start: float = Form(0.0),
    trim_end: float = Form(0.0),
    video: UploadFile | None = File(None),
    _: bool = Depends(require_token),
):
    """Make a new library item. Publishing still requires the normal account confirmation."""
    import io
    import tempfile
    from PIL import Image
    from runtime_paths import get_temp_dir
    from services.manual_editor import SHORTS_SLOTS, manual_edit_manager

    if slot_height not in SHORTS_SLOTS:
        raise HTTPException(status_code=400, detail="Chiều cao khung video không hợp lệ.")
    try:
        if not panels.size or panels.size > 8 * 1024 * 1024:
            raise ValueError()
        with Image.open(panels.file, formats=["PNG"]) as img:
            if img.size != (1080, 1920):
                raise ValueError()
            overlay = img.convert("RGBA")
            y = (1920 - slot_height) // 2
            overlay.paste((0, 0, 0, 0), (0, y, 1080, y + slot_height))
            buffer = io.BytesIO()
            overlay.save(buffer, format="PNG")
    except (ValueError, OSError, Image.DecompressionBombError) as err:
        raise HTTPException(status_code=400, detail="Cần nền PNG 1080×1920 hợp lệ.") from err

    if source == "local":
        if not video or not video.size or video.size > 2 * 1024**3:
            raise HTTPException(status_code=400, detail="Chọn video từ máy có dung lượng tối đa 2 GB.")
        header = video.file.read(12)
        video.file.seek(0)
        if header[4:8] not in (b"ftyp", b"moov", b"mdat", b"wide") and not header.startswith(b"\x1aE\xdf\xa3"):
            raise HTTPException(status_code=400, detail="Chọn video MP4, MOV hoặc WebM.")
    else:
        input_path = _thumbnail_source(source, validate_channel(channel), validate_video_id(video_id), mode)

    short_id = "short_" + secrets.token_hex(10)
    out_dir = job_dir_for("shorts", short_id)
    out_dir.mkdir(parents=True, exist_ok=False)
    upload = None
    short_title = " ".join(title.split())[:160] or "Shorts 9:16"
    try:
        if source == "local":
            with tempfile.NamedTemporaryFile(dir=get_temp_dir(), suffix=".video", delete=False) as tmp:
                upload = input_path = Path(tmp.name)
                shutil.copyfileobj(video.file, tmp, length=1024 * 1024)
        (out_dir / "shorts.json").write_text(json.dumps({"title": short_title}, ensure_ascii=False), encoding="utf-8")
        project_cfg = {
            "aspect_ratio": "9:16",
            "resolution": "1080p",
            "bg_mode": "shorts_panels",
            "slot_height": slot_height,
            "fit": fit,
            "panel_png": buffer.getvalue(),
        }
        if float(trim_end or 0) > max(0.0, float(trim_start or 0)) + 0.5:
            project_cfg["segments"] = [{
                "start": max(0.0, float(trim_start or 0)),
                "end": float(trim_end),
                "speed": 1.0,
            }]
        task = manual_edit_manager.start_render(
            input_path=input_path, video_id=short_id, channel="shorts", mode="subtitle",
            project=project_cfg,
            shorts_dir=out_dir, remove_upload=upload is not None,
        )
    except Exception:
        if upload:
            upload.unlink(missing_ok=True)
        (out_dir / "shorts.json").unlink(missing_ok=True)
        out_dir.rmdir()
        raise
    return {"task_id": task["task_id"], "item": {"video_id": short_id, "channel": "shorts",
            "mode": "subtitle", "title": short_title, "mode_label": "Shorts 9:16", "asset_type": "video"}}


@app.get("/api/studio/thumbnail/keyframes")
def api_studio_thumbnail_keyframes(
    video_id: str,
    channel: str = "default",
    mode: str = "voiceover",
    source: str = "output",
    _: bool = Depends(require_token),
):
    """Extract 4 representative 640x360 keyframes (15%, 38%, 62%, 85%) for 1-click Thumbnail background picking."""
    import base64
    import subprocess as _sp
    from services.thumbnail_generator import _find_ffmpeg

    vid = validate_video_id(video_id)
    ch = validate_channel(channel)
    src_kind = str(source or "output").strip().lower()
    if src_kind == "download":
        target = local_source_for_process(ch, vid) or find_result_file(ch, vid, mode) or find_result_file(ch, vid, "voiceover") or find_result_file(ch, vid, "subtitle")
    else:
        target = find_result_file(ch, vid, mode) or find_result_file(ch, vid, "subtitle") or find_result_file(ch, vid, "voiceover") or local_source_for_process(ch, vid)
    if not target or not Path(target).is_file():
        raise HTTPException(status_code=404, detail="Không tìm thấy file video trên máy để cắt khung hình.")

    ffmpeg_bin = _find_ffmpeg()
    if not ffmpeg_bin:
        raise HTTPException(status_code=500, detail="Không tìm thấy FFmpeg.")

    video_path = Path(target)
    duration = _probe_video_duration(video_path)
    if duration <= 0.5:
        duration = 8.0
    creationflags = 0x08000000 if sys.platform == "win32" else 0
    pcts = [15, 38, 62, 85]
    frames = []
    for pct in pcts:
        sec = max(0.1, min(duration - 0.15, round(duration * (pct / 100.0), 2)))
        cmd = [
            ffmpeg_bin, "-hide_banner", "-loglevel", "error",
            "-ss", f"{sec:.2f}", "-i", str(video_path),
            "-frames:v", "1",
            "-vf", "scale=640:360:force_original_aspect_ratio=increase,crop=640:360",
            "-q:v", "4", "-f", "image2pipe", "-vcodec", "mjpeg", "-",
        ]
        res = _sp.run(cmd, capture_output=True, timeout=12, creationflags=creationflags)
        if res.returncode == 0 and res.stdout:
            frames.append({
                "t": sec,
                "pct": pct,
                "image_data_url": f"data:image/jpeg;base64,{base64.b64encode(res.stdout).decode('ascii')}",
            })
    if not frames:
        raise HTTPException(status_code=500, detail="Không trích xuất được khung hình gợi ý.")
    return {"ok": True, "duration": round(duration, 2), "frames": frames}


@app.post("/api/studio/thumbnail/clean-bg")
def api_studio_thumbnail_clean_bg(payload: dict[str, Any], _: bool = Depends(require_token)):
    """Clean text/watermarks/logos from a Thumbnail background image using MI-GAN, LaMa HD, or Cloud ProPainter."""
    import base64
    import io
    import subprocess as _sp
    import tempfile
    import numpy as np
    from PIL import Image
    from services.thumbnail_generator import _find_ffmpeg

    data_url = str(payload.get("image_data_url") or "").strip()
    if not data_url.startswith("data:image/") or "," not in data_url:
        raise HTTPException(status_code=400, detail="Thiếu ảnh nền hợp lệ để làm sạch.")
    model = str(payload.get("model") or "migan").strip().lower()
    if model not in {"migan", "lama", "propainter", "blur"}:
        model = "migan"
    raw_boxes = payload.get("boxes") if isinstance(payload.get("boxes"), list) else []
    auto_detect = bool(payload.get("auto_detect", not raw_boxes))

    try:
        img_bytes = base64.b64decode(data_url.split(",", 1)[1])
        with Image.open(io.BytesIO(img_bytes)) as pil_img:
            rgb_img = pil_img.convert("RGB")
            frame_rgb = np.array(rgb_img, dtype=np.uint8)
    except Exception as err:
        raise HTTPException(status_code=400, detail="Không đọc được ảnh nền.") from err

    h, w = frame_rgb.shape[:2]
    mask = np.zeros((h, w), dtype=np.uint8)
    zone_rects: list[tuple[int, int, int, int]] = []

    for b in raw_boxes:
        if not isinstance(b, dict):
            continue
        try:
            bx = float(b.get("x", 0))
            by = float(b.get("y", 0))
            bw = float(b.get("width", 0))
            bh = float(b.get("height", 0))
        except (TypeError, ValueError):
            continue
        if bw <= 0.005 or bh <= 0.005:
            continue
        x1 = max(0, min(w - 1, int(round(bx * w))))
        y1 = max(0, min(h - 1, int(round(by * h))))
        x2 = max(x1 + 2, min(w, int(round((bx + bw) * w))))
        y2 = max(y1 + 2, min(h, int(round((by + bh) * h))))
        mask[y1:y2, x1:x2] = 255
        zone_rects.append((x1, y1, x2 - x1, y2 - y1))

    if auto_detect and not zone_rects:
        # Auto-mask standard burned-in subtitle bottom band + top-left / top-right watermark corners
        auto_boxes = [
            (0.06, 0.78, 0.88, 0.19),  # bottom subtitle band
            (0.01, 0.01, 0.24, 0.13),  # top-left watermark/logo
            (0.75, 0.01, 0.24, 0.13),  # top-right watermark/logo
        ]
        for bx, by, bw, bh in auto_boxes:
            x1 = max(0, int(round(bx * w)))
            y1 = max(0, int(round(by * h)))
            x2 = min(w, int(round((bx + bw) * w)))
            y2 = min(h, int(round((by + bh) * h)))
            mask[y1:y2, x1:x2] = 255
            zone_rects.append((x1, y1, x2 - x1, y2 - y1))

    if not np.any(mask):
        raise HTTPException(status_code=400, detail="Hãy khoanh ít nhất 1 vùng cần xóa hoặc bật Tự động xóa chữ/logo.")

    used_model = model
    note = ""
    cleaned_rgb: np.ndarray | None = None

    if model == "blur":
        from PIL import ImageFilter

        base_pil = Image.fromarray(frame_rgb)
        blurred_pil = base_pil.filter(ImageFilter.GaussianBlur(radius=18))
        mask_pil = Image.fromarray(mask, mode="L").filter(ImageFilter.GaussianBlur(radius=4))
        merged = Image.composite(blurred_pil, base_pil, mask_pil)
        cleaned_rgb = np.array(merged, dtype=np.uint8)
        used_model = "blur"

    if cleaned_rgb is None and model == "propainter":
        try:
            from services import cloud_inpainter

            avail, _reason = cloud_inpainter.check_cloud_proxy_available(timeout=4.0)
            if avail:
                ffmpeg_bin = _find_ffmpeg()
                if ffmpeg_bin:
                    with tempfile.TemporaryDirectory(prefix="reup_thumb_pp_") as tmp_dir:
                        tmp_p = Path(tmp_dir)
                        src_img = tmp_p / "in.png"
                        clip_mp4 = tmp_p / "clip.mp4"
                        out_mp4 = tmp_p / "out.mp4"
                        Image.fromarray(frame_rgb).save(src_img)
                        creationflags = 0x08000000 if sys.platform == "win32" else 0
                        # Create a tiny 5-frame clip for ProPainter temporal inpainting
                        _sp.run(
                            [
                                ffmpeg_bin, "-hide_banner", "-loglevel", "error", "-y",
                                "-loop", "1", "-i", str(src_img), "-t", "0.25", "-r", "20",
                                "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2",
                                "-c:v", "libx264", "-pix_fmt", "yuv420p", str(clip_mp4),
                            ],
                            check=True, capture_output=True, timeout=15, creationflags=creationflags,
                        )
                        pp_zones = [
                            {"x": rx, "y": ry, "width": rw, "height": rh, "start": 0.0, "end": 0.3}
                            for (rx, ry, rw, rh) in zone_rects
                        ]
                        ok_pp = cloud_inpainter.render_cloud_propainter_video(
                            clip_mp4, out_mp4, pp_zones,
                        )
                        if ok_pp and out_mp4.is_file():
                            grab = _sp.run(
                                [
                                    ffmpeg_bin, "-hide_banner", "-loglevel", "error",
                                    "-i", str(out_mp4), "-frames:v", "1",
                                    "-f", "image2pipe", "-vcodec", "png", "-",
                                ],
                                capture_output=True, timeout=12, creationflags=creationflags,
                            )
                            if grab.returncode == 0 and grab.stdout:
                                with Image.open(io.BytesIO(grab.stdout)) as out_pil:
                                    cleaned_rgb = np.array(out_pil.convert("RGB").resize((w, h)), dtype=np.uint8)
                                used_model = "propainter"
            if cleaned_rgb is None:
                note = "Cloud ProPainter chưa khả dụng — tự chuyển sang LaMa HD cục bộ."
                model = "lama"
        except Exception:
            note = "Cloud ProPainter tạm bận — tự chuyển sang LaMa HD cục bộ."
            model = "lama"

    if cleaned_rgb is None and model == "lama":
        try:
            from services import lama_inpainter

            sess = lama_inpainter.load_lama_model()
            cleaned_rgb = lama_inpainter.reconstruct_rgb_lama(sess, frame_rgb, mask)
            used_model = "lama"
        except Exception:
            note = (note + " " if note else "") + "LaMa HD chưa tải — tự chuyển sang MI-GAN."
            model = "migan"

    if cleaned_rgb is None:
        try:
            from services import migan

            sess = migan.load_inpainting_model()
            cleaned_rgb = migan.reconstruct_rgb(sess, frame_rgb, mask)
            used_model = "migan"
        except Exception as err:
            raise HTTPException(status_code=500, detail=f"Không thể chạy MI-GAN làm sạch nền: {err}") from err

    out_buf = io.BytesIO()
    Image.fromarray(cleaned_rgb).save(out_buf, format="JPEG", quality=93)
    out_b64 = base64.b64encode(out_buf.getvalue()).decode("ascii")
    return {
        "ok": True,
        "image_data_url": f"data:image/jpeg;base64,{out_b64}",
        "used_model": used_model,
        "note": note.strip(),
    }


@app.post("/api/studio/analyze-characters")
def api_studio_analyze_characters(payload: dict[str, Any], _: bool = Depends(require_token)):
    """Analyze a video directly (FFmpeg contact-sheet + Gemini Vision + YIN pitch) to extract character gender & names."""
    from services.character_analyzer import analyze_video_characters
    from services import tts as tts_mod

    vid = validate_video_id(str(payload.get("video_id") or ""))
    ch = validate_channel(str(payload.get("channel") or "default"))
    mode = str(payload.get("mode") or "voiceover").strip() or "voiceover"
    target = (
        local_source_for_process(ch, vid)
        or find_result_file(ch, vid, mode)
        or find_result_file(ch, vid, "voiceover")
        or find_result_file(ch, vid, "subtitle")
    )
    if not target or not Path(target).is_file():
        raise HTTPException(
            status_code=404,
            detail="Hãy tải video về máy trước khi quét nhân vật trực tiếp từ video.",
        )

    real_title = _resolve_real_source_title(vid, str(payload.get("title") or ""))
    # Optionally load existing cues/audio from job dir if video was already transcribed
    job_dir = get_output_dir() / ch / vid
    cues = None
    source_wav = None
    for srt_name in ("vietnamese.srt", "chinese.srt"):
        cand_srt = job_dir / srt_name
        if cand_srt.is_file():
            try:
                cues = tts_mod.read_srt(str(cand_srt))
                if cues:
                    break
            except Exception:
                pass
    cand_wav = job_dir / "source_16k.wav"
    if cand_wav.is_file():
        source_wav = cand_wav

    return analyze_video_characters(
        Path(target),
        cues=cues,
        source_audio_path=source_wav,
        video_title=real_title,
        job_dir=job_dir if job_dir.is_dir() else None,
        max_frames=int(payload.get("max_frames") or 9),
    )


@app.post("/api/studio/ctr-titles")
def studio_generate_ctr_titles(payload: dict[str, Any], _: bool = Depends(require_token)):
    """Generate natural, source-grounded Vietnamese CTR thumbnail copy + titles + episode badge."""
    from concurrent.futures import ThreadPoolExecutor, TimeoutError as _FutureTimeout
    from services.ai_recap_studio import _extract_json_block, generate_recap_script

    video_id = str(payload.get("video_id") or "").strip()
    raw_title = str(payload.get("source_title") or payload.get("title") or "").strip()
    episode_hint = str(payload.get("episode_hint") or "").strip()
    real_title = _resolve_real_source_title(video_id, raw_title)
    detected_ep = episode_hint or _extract_episode_badge(real_title)

    # Fast dedicated AI call grounded strictly in the real source title
    ai_data: dict[str, Any] | None = None
    prompt = (
        "Bạn là biên tập viên YouTube Việt Nam chuyên đặt tiêu đề & chữ Thumbnail CTR cực cuốn, tự nhiên như người Việt nói (TUYỆT ĐỐI không dịch word-by-word kiểu máy móc/ngố, TUYỆT ĐỐI không bịa nội dung khác với tên gốc).\n"
        f"Tên gốc của video nguồn: {real_title}\n"
        + (f"Gợi ý số tập: {detected_ep}\n" if detected_ep else "")
        + "Nhiệm vụ: Tham chiếu CHÍNH XÁC ý nghĩa từ tên gốc trên rồi biên tập lại thành chữ Thumbnail tiếng Việt hấp dẫn, gọn gàng, đúng ngữ cảnh:\n"
        "Trả về DUY NHẤT 1 JSON hợp lệ (không markdown, không giải thích):\n"
        "{\n"
        '  "line1": "DÒNG CHỮ CHÍNH IN HOA, 4-6 từ tiếng Việt cực bắt mắt, tối đa 32 ký tự, nguyên từ không bị cắt nửa chữ",\n'
        '  "line2": "Dòng phụ tiếng Việt tự nhiên bổ nghĩa cho dòng chính, 5-9 từ, tối đa 44 ký tự, nguyên từ",\n'
        '  "badge": "Nhãn góc trên trái 1-2 từ (VD: REVIEW, ANIME, PHIM HAY, DRAMA, TỔNG HỢP)",\n'
        '  "episode_badge": "Nhãn số tập góc trên phải nếu tên gốc có số tập/phần/full (VD: TẬP 1, TẬP 1-5, FULL TẬP), nếu video lẻ không có số tập thì để chuỗi rỗng",\n'
        '  "titles": ["3 tiêu đề YouTube tiếng Việt tự nhiên sát tên gốc, mỗi tiêu đề <= 75 ký tự"],\n'
        '  "hook_3s": "1 câu hook mở đầu tự nhiên <= 44 ký tự"\n'
        "}"
    )

    def _call_fast_ctr_ai() -> dict[str, Any] | None:
        from services import translator

        # 1) Try Groq first (ultra-fast ~1s) if configured
        if translator._get_groq_api_key():
            try:
                txt = translator._groq_generate_content(prompt)
                parsed = _extract_json_block(txt)
                if parsed and (parsed.get("line1") or parsed.get("titles")):
                    return parsed
            except Exception:
                pass
        # 2) Try Gemini OAuth or API Key
        if translator.OAUTH_CREDENTIALS or translator.client is not None:
            candidates = ["gemini-2.5-flash-lite", "gemini-2.5-flash", *getattr(translator, "GEMINI_MODELS", [])]
            for model_name in dict.fromkeys(candidates):
                if not model_name or translator._is_model_exhausted(model_name):
                    continue
                try:
                    txt = (
                        translator._oauth_generate_content(model_name, prompt)
                        if translator.OAUTH_CREDENTIALS
                        else translator.client.models.generate_content(
                            model=model_name,
                            contents=prompt,
                            config=translator.types.GenerateContentConfig(
                                temperature=0.55,
                                response_mime_type="application/json",
                            ),
                        ).text
                    )
                    parsed = _extract_json_block(str(txt or ""))
                    if parsed and (parsed.get("line1") or parsed.get("titles")):
                        return parsed
                except Exception:
                    continue
        return None

    try:
        with ThreadPoolExecutor(max_workers=1) as pool:
            fut = pool.submit(_call_fast_ctr_ai)
            ai_data = fut.result(timeout=14.0)
    except (_FutureTimeout, Exception):
        ai_data = None

    if ai_data:
        line1 = _trim_at_word(str(ai_data.get("line1") or "").upper(), 34)
        line2 = _trim_at_word(str(ai_data.get("line2") or ""), 46)
        badge = _trim_at_word(str(ai_data.get("badge") or "").upper(), 14)
        ep_badge = _trim_at_word(str(ai_data.get("episode_badge") or detected_ep).upper(), 16)
        titles = [str(t).strip() for t in (ai_data.get("titles") or []) if str(t).strip()][:3]
        if not titles and line1:
            titles = [f"{line1} — {line2}".strip(" —")]
        return {
            "ok": True,
            "source_title": real_title,
            "line1": line1 or _trim_at_word(real_title.upper(), 34),
            "line2": line2 or _trim_at_word(str(ai_data.get("hook_3s") or ""), 46),
            "badge": badge,
            "episode_badge": ep_badge,
            "titles": titles or [_trim_at_word(real_title, 75)],
            "hook_3s": line2 or _trim_at_word(str(ai_data.get("hook_3s") or ""), 46),
            "seo_description": f"{real_title} — {line1} {line2}".strip(),
            "hashtags": ["#reviewphim", "#phimhay", "#tomtatphim", "#reupai"],
        }

    # Graceful fallback if offline / no AI key
    source_text = str(payload.get("source_text") or payload.get("instructions") or real_title).strip()
    style = str(payload.get("style") or "dramatic").strip()
    res = generate_recap_script(
        title=real_title,
        source_text=source_text,
        style=style,
        target_minutes=2,
        language="vi",
    )
    titles = [str(t).strip() for t in (res.get("titles") or []) if str(t).strip()][:3] or [_trim_at_word(real_title, 75)]
    line1 = _trim_at_word(titles[0].upper(), 34)
    line2 = _trim_at_word(str(res.get("hook_3s") or (titles[1] if len(titles) > 1 else "")), 46)
    return {
        "ok": True,
        "source_title": real_title,
        "line1": line1,
        "line2": line2,
        "badge": "",
        "episode_badge": detected_ep,
        "titles": titles,
        "hook_3s": line2,
        "seo_description": str(res.get("seo_description") or ""),
        "hashtags": [str(h) for h in (res.get("hashtags") or []) if str(h).strip()],
    }


@app.post("/api/studio/shorts-theme/ai-generate")
def studio_shorts_theme_ai_generate(payload: dict[str, Any], _: bool = Depends(require_token)):
    """Generate a reusable 9:16 Shorts Theme (colors, title, caption, stylized top/bottom artwork)."""
    from services.shorts_theme_renderer import generate_ai_shorts_theme

    theme = generate_ai_shorts_theme(
        prompt=str(payload.get("prompt") or ""),
        video_title=str(payload.get("video_title") or ""),
    )
    return {"ok": True, "theme": theme}


@app.get("/api/voices/custom")
def voices_custom_list(_: bool = Depends(require_token)):
    from services.voice_cloning import list_custom_voices

    return {"ok": True, "voices": list_custom_voices()}


@app.post("/api/voices/custom/upload")
def voices_custom_upload(payload: dict[str, Any], _: bool = Depends(require_token)):
    from services.voice_cloning import create_custom_voice

    try:
        return create_custom_voice(
            name=str(payload.get("name") or ""),
            audio_base64=str(payload.get("audio_base64") or ""),
            ref_text=str(payload.get("ref_text") or ""),
            filename=str(payload.get("filename") or "sample.wav"),
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc) or "Không lưu được giọng nói mẫu.") from exc


@app.delete("/api/voices/custom/{voice_id}")
def voices_custom_delete(voice_id: str, _: bool = Depends(require_token)):
    from services.voice_cloning import delete_custom_voice

    return delete_custom_voice(voice_id)


@app.get("/api/discovery/suggest")
def discovery_youtube_suggest(q: str = "", lang: str = "vi", _: bool = Depends(require_token)):
    from services.youtube_discovery import fetch_youtube_suggestions

    return {"ok": True, "query": q, "suggestions": fetch_youtube_suggestions(q, lang=lang)}


@app.post("/api/discovery/series-episodes")
def discovery_series_episodes(payload: dict[str, Any], _: bool = Depends(require_token)):
    from services.youtube_discovery import get_bilibili_series_episodes

    try:
        return get_bilibili_series_episodes(
            video_id=str(payload.get("video_id") or ""),
            url=str(payload.get("url") or ""),
            mid=int(payload.get("mid") or 0),
            series_id=str(payload.get("series_id") or ""),
            kind=str(payload.get("series_kind") or payload.get("kind") or ""),
            title=str(payload.get("title") or ""),
            channel=str(payload.get("channel") or ""),
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc) or "Không tải được danh sách tập Series.") from exc


def _serve_manual_edit_file(task_id: str):
    from services.manual_editor import manual_edit_manager

    task = manual_edit_manager.get_task(task_id)
    if not task or task.get("status") != "done":
        raise HTTPException(status_code=404, detail="Không tìm thấy file video chỉnh sửa thủ công.")
    target = Path(str(task.get("output_path") or ""))
    if not target.is_file():
        raise HTTPException(status_code=404, detail="File video đã xuất không còn trên máy.")
    return FileResponse(str(target), filename=target.name, media_type="video/mp4")


@app.post("/api/studio/manual-edit/inspect")
def studio_manual_edit_inspect(payload: dict[str, Any], _: bool = Depends(require_token)):
    from services.bgm_library import list_bgm_presets
    from services.manual_editor import probe_video_info

    vid = validate_video_id(str(payload.get("video_id") or "").strip())
    ch = validate_channel(str(payload.get("channel") or "default").strip() or "default")
    raw_mode = str(payload.get("mode") or "voiceover").strip().lower()
    norm_mode = "voiceover" if raw_mode in {"voiceover", "voice"} else "subtitle"
    alt_mode = "subtitle" if norm_mode == "voiceover" else "voiceover"

    result_path = find_result_file(ch, vid, norm_mode)
    resolved_mode = norm_mode
    if not result_path:
        alt_path = find_result_file(ch, vid, alt_mode)
        if alt_path:
            result_path = alt_path
            resolved_mode = alt_mode
    source_path = local_source_for_process(ch, vid)
    active_file = Path(result_path) if (result_path and Path(result_path).is_file()) else (
        Path(source_path) if (source_path and Path(source_path).is_file()) else None
    )
    if active_file is None:
        raise HTTPException(status_code=404, detail="Không tìm thấy file thành phẩm hoặc video gốc trên máy để chỉnh sửa.")

    probe = probe_video_info(active_file)
    source_probe = probe_video_info(Path(source_path)) if (source_path and Path(source_path).is_file() and str(source_path) != str(active_file)) else probe

    subtitles: list[dict[str, Any]] = []
    try:
        edit_info = api_output_edit(video_id=vid, channel=ch, mode=resolved_mode)
        for line in (edit_info or {}).get("subtitles") or []:
            txt = str(line.get("text") or "").strip()
            if txt:
                subtitles.append({
                    "start": round(float(line.get("start") or 0.0), 2),
                    "end": round(float(line.get("end") or 0.0), 2),
                    "text": txt,
                })
    except Exception:
        subtitles = []

    has_output = bool(result_path and Path(result_path).is_file())
    has_source = bool(source_path and Path(source_path).is_file())
    q_ch = quote(ch, safe="")
    q_vid = quote(vid, safe="")
    return {
        "ok": True,
        "video_id": vid,
        "channel": ch,
        "mode": resolved_mode,
        "has_output": has_output,
        "has_source": has_source,
        "output_stream_path": f"/api/stream/{q_vid}?channel={q_ch}&mode={resolved_mode}" if has_output else "",
        "source_stream_path": f"/api/preview/source/{q_vid}?channel={q_ch}" if has_source else "",
        "probe": probe,
        "source_probe": source_probe,
        "subtitles": subtitles,
        "bgm_presets": list_bgm_presets(),
    }


@app.post("/api/studio/manual-edit/media-strip")
def studio_manual_edit_media_strip(payload: dict[str, Any], _: bool = Depends(require_token)):
    from services.manual_editor import extract_media_strip

    vid = validate_video_id(str(payload.get("video_id") or "").strip())
    ch = validate_channel(str(payload.get("channel") or "default").strip() or "default")
    raw_mode = str(payload.get("mode") or "voiceover").strip().lower()
    norm_mode = "voiceover" if raw_mode in {"voiceover", "voice"} else "subtitle"
    use_source = bool(payload.get("use_source", False))

    result_path = find_result_file(ch, vid, norm_mode) or find_result_file(ch, vid, "subtitle" if norm_mode == "voiceover" else "voiceover")
    source_path = local_source_for_process(ch, vid)

    chosen = Path(source_path) if (use_source and source_path and Path(source_path).is_file()) else (
        Path(result_path) if (result_path and Path(result_path).is_file()) else (
            Path(source_path) if (source_path and Path(source_path).is_file()) else None
        )
    )
    if chosen is None:
        return {"ok": True, "duration": 0.0, "frames": [], "peaks": [], "has_audio": False, "cached": False}

    return extract_media_strip(chosen)


@app.post("/api/studio/manual-edit/render")
def studio_manual_edit_render(payload: dict[str, Any], _: bool = Depends(require_token)):
    from services.manual_editor import manual_edit_manager

    vid = validate_video_id(str(payload.get("video_id") or "").strip())
    ch = validate_channel(str(payload.get("channel") or "default").strip() or "default")
    raw_mode = str(payload.get("mode") or "voiceover").strip().lower()
    norm_mode = "voiceover" if raw_mode in {"voiceover", "voice"} else "subtitle"
    use_source = bool(payload.get("use_source", False))
    replace_output = bool(payload.get("replace_output", False))
    project = payload.get("project") if isinstance(payload.get("project"), dict) else {}

    result_path = find_result_file(ch, vid, norm_mode) or find_result_file(ch, vid, "subtitle" if norm_mode == "voiceover" else "voiceover")
    source_path = local_source_for_process(ch, vid)

    chosen = Path(source_path) if (use_source and source_path and Path(source_path).is_file()) else (
        Path(result_path) if (result_path and Path(result_path).is_file()) else (
            Path(source_path) if (source_path and Path(source_path).is_file()) else None
        )
    )
    if chosen is None:
        raise HTTPException(status_code=404, detail="Không tìm thấy file video trên máy để xuất.")

    replace_target = Path(result_path) if (replace_output and result_path and Path(result_path).is_file()) else None
    task = manual_edit_manager.start_render(
        input_path=chosen,
        video_id=vid,
        channel=ch,
        mode=norm_mode,
        project=project,
        replace_target=replace_target,
    )
    return {"ok": True, **task}


@app.get("/api/studio/manual-edit/status/{task_id}")
def studio_manual_edit_status(task_id: str, _: bool = Depends(require_token)):
    from services.manual_editor import manual_edit_manager

    task = manual_edit_manager.get_task(task_id)
    if not task:
        raise HTTPException(status_code=404, detail="Không tìm thấy tác vụ xuất video thủ công.")
    if task.get("status") == "done" and (task.get("replaced_output") or task.get("channel") == "shorts"):
        try:
            invalidate_library_scan_cache()
        except Exception:
            pass
    return {"ok": True, **task}


@app.get("/api/studio/manual-edit/file/{task_id}")
def studio_manual_edit_file(task_id: str, _: bool = Depends(require_token)):
    return _serve_manual_edit_file(task_id)


def main():
    uvicorn.run(app, host="127.0.0.1", port=17888, log_level="info")


if __name__ == "__main__":
    main()


