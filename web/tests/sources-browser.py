"""Playwright E2E tests for /sources and /queue against built Next.js assets and a mocked Local Engine."""
import asyncio
import json
import mimetypes
import re
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlparse
from playwright.async_api import async_playwright, expect

WEB = Path(__file__).resolve().parents[1]
ROOT = WEB.parent
OUT = ROOT / "artifacts" / "sources-review"

SUPABASE_STUB = """
export function createClient() {
  return {
    auth: {
      async getSession() {
        return { data: { session: { access_token: 'fixture-token', user: { id: 'fixture-user' } } }, error: null };
      },
      onAuthStateChange() {
        return { data: { subscription: { unsubscribe() {} } } };
      },
    },
  };
}
"""


def _make_videos(count: int, prefix: str = "Video") -> list[dict]:
    items = []
    for idx in range(1, count + 1):
        title = f"{prefix} {idx:02d}"
        if idx in (1, 2, 25):
            title = f"Tap aa dac biet {idx:02d}"
        items.append({
            "video_id": f"BV1e2e{prefix[:2]}{idx:04d}",
            "platform": "bilibili",
            "url": f"https://www.bilibili.com/video/BV1e2e{prefix[:2]}{idx:04d}/",
            "title": title,
            "cover_url": "",
            "published_at": f"2026-12-{max(1, 31 - idx):02d}T10:00:00",
            "play_count": 5000 - idx * 60,
            "like_count": 100 + idx,
            "comment_count": 10 + idx,
            "share_count": 5,
            "downloaded": False,
            "channel_key": "default",
        })
    return items


class MockEngineState:
    def __init__(self):
        self.ch1_url = "https://space.bilibili.com/252935647"
        self.ch2_url = "https://space.bilibili.com/88776655"
        self.ch1_videos = _make_videos(30, "Guodong")
        self.ch2_videos = _make_videos(8, "KenHai")
        self.ch1_remote_total = 104
        self.search_calls = []
        self.sources_calls_in_queue = 0
        self.trigger_352_on_page4 = True
        self.trigger_352_on_refresh = False
        self.ui_state = None
        self.presets = None

    def handle_api(self, method: str, path: str, body: dict | None, *, from_queue: bool = False):
        if path == "/api/health":
            return 200, {
                "ok": True,
                "engine": "ReupAI",
                "version": "0.2.78",
                "status": "ready",
                "capabilities": {"direct_authorization": True},
            }
        if path == "/api/status":
            return 200, {"engine_running": True, "version": "0.2.78", "active_jobs": 0, "active_downloads": 0}
        if path == "/api/authorize/connect":
            return 200, {"session_token": "fixture-session", "grant": "fixture-grant", "expires_in": 86400}
        if path == "/api/diagnostics":
            return 200, {"readiness": {"translation": True}, "configuration": {"gemini_api_key_configured": True}}
        if path.startswith("/api/library/ui-state/"):
            key = path.rsplit("/", 1)[-1]
            if method == "PUT":
                if key == "sources_v13":
                    self.ui_state = (body or {}).get("value")
                elif key == "process_presets_v2":
                    self.presets = (body or {}).get("value")
                return 200, {"ok": True}
            return 200, {"value": self.ui_state if key == "sources_v13" else self.presets}
        if path == "/api/library/sources":
            if from_queue:
                self.sources_calls_in_queue += 1
            return 200, {
                "sources": [
                    {
                        "id": 2,
                        "name": "果冻卡哇",
                        "platform": "bilibili",
                        "profile_url": self.ch1_url,
                        "channel_key": "default",
                        "auto_process": 0,
                        "video_count": len(self.ch1_videos),
                        "cached_count": len(self.ch1_videos),
                        "remote_total": self.ch1_remote_total,
                        "total_is_exact": True,
                        "display_total": self.ch1_remote_total,
                    },
                    {
                        "id": 3,
                        "name": "Kênh Thứ Hai",
                        "platform": "bilibili",
                        "profile_url": self.ch2_url,
                        "channel_key": "default",
                        "auto_process": 0,
                        "video_count": len(self.ch2_videos),
                        "cached_count": len(self.ch2_videos),
                        "remote_total": len(self.ch2_videos),
                        "total_is_exact": True,
                        "display_total": len(self.ch2_videos),
                    },
                ]
            }
        if path == "/api/library/collections":
            return 200, {"collections": []}
        if path == "/api/library/series":
            return 200, {"series": []}
        if path == "/api/library/downloads":
            return 200, {"videos": []}
        if path == "/api/desktop/queue":
            return 200, {
                "paused": False,
                "items": [
                    {
                        "id": 10,
                        "video_id": "BV1queue0001",
                        "title": "Queue Alpha Video",
                        "status": "queued",
                        "mode": "voiceover",
                        "channel": "default",
                    },
                    {
                        "id": 11,
                        "video_id": "BV1queue0002",
                        "title": "Queue Beta Video",
                        "status": "queued",
                        "mode": "subtitle",
                        "channel": "default",
                    },
                ],
                "counts": {"queued": 2, "running": 0, "scheduled": 0},
            }
        if path == "/api/videos":
            url = str((body or {}).get("url") or "")
            refresh = bool((body or {}).get("refresh"))
            if "88776655" in url:
                return 200, {
                    "platform": "bilibili",
                    "videos": self.ch2_videos,
                    "live_count": 0,
                    "cached_count": len(self.ch2_videos),
                    "remote_total": len(self.ch2_videos),
                    "total": len(self.ch2_videos),
                    "total_is_exact": True,
                    "has_more": False,
                    "checked_remote": False,
                    "new_count": 0,
                    "warning": None,
                }
            if refresh and self.trigger_352_on_refresh:
                return 200, {
                    "platform": "bilibili",
                    "videos": self.ch1_videos[:10],
                    "live_count": 0,
                    "cached_count": len(self.ch1_videos),
                    "remote_total": self.ch1_remote_total,
                    "total": self.ch1_remote_total,
                    "total_is_exact": True,
                    "has_more": True,
                    "checked_remote": False,
                    "new_count": 0,
                    "rate_limited": True,
                    "retry_after_seconds": 60,
                    "error_code": "BILIBILI_RISK_CONTROL",
                    "upstream_code": -352,
                    "requires_auth": True,
                    "cached_available": True,
                    "action_hint": "Đăng nhập/mở space.bilibili.com trong trình duyệt đang cấu hình hoặc đợi hết thời gian chờ rồi bấm Đồng bộ lại.",
                    "warning": "Bilibili yêu cầu xác thực chống bot (-352); đang hiển thị dữ liệu đã cache.",
                }
            return 200, {
                "platform": "bilibili",
                "videos": self.ch1_videos[:10],
                "live_count": 0,
                "cached_count": len(self.ch1_videos),
                "remote_total": self.ch1_remote_total,
                "total": self.ch1_remote_total,
                "total_is_exact": True,
                "has_more": True,
                "checked_remote": False,
                "new_count": 0,
                "warning": "Đang hiển thị dữ liệu đã lưu.",
            }
        if path == "/api/videos/page":
            page = int((body or {}).get("page") or 1)
            page_size = int((body or {}).get("page_size") or 10)
            url = str((body or {}).get("url") or "")
            if "88776655" in url:
                return 200, {
                    "page": 1,
                    "page_size": page_size,
                    "videos": self.ch2_videos,
                    "from_cache": True,
                    "total": len(self.ch2_videos),
                    "total_is_exact": True,
                    "has_more": False,
                    "cached_count": len(self.ch2_videos),
                }
            start = (page - 1) * page_size
            if start >= len(self.ch1_videos):
                if self.trigger_352_on_page4:
                    return 429, {
                        "detail": "Bilibili yêu cầu xác thực chống bot (-352). Hãy mở Bilibili trên trình duyệt (Chrome/Edge) hoặc thử đồng bộ lại sau.",
                        "error_code": "BILIBILI_RISK_CONTROL",
                        "upstream_code": -352,
                        "requires_auth": True,
                        "retry_after_seconds": 60,
                        "action_hint": "Đăng nhập/mở space.bilibili.com trong trình duyệt đang cấu hình hoặc đợi hết thời gian chờ rồi bấm Đồng bộ lại.",
                        "cached_available": False,
                        "cached_count": len(self.ch1_videos),
                    }
                extra = _make_videos(40, "Extra")
                return 200, {
                    "page": page,
                    "page_size": page_size,
                    "videos": extra[start - 30:start - 30 + page_size],
                    "from_cache": False,
                    "total": self.ch1_remote_total,
                    "total_is_exact": True,
                    "has_more": True,
                    "cached_count": len(self.ch1_videos) + page_size,
                }
            return 200, {
                "page": page,
                "page_size": page_size,
                "videos": self.ch1_videos[start:start + page_size],
                "from_cache": True,
                "total": self.ch1_remote_total,
                "total_is_exact": True,
                "has_more": start + page_size < self.ch1_remote_total,
                "cached_count": len(self.ch1_videos),
            }
        if path == "/api/videos/search":
            self.search_calls.append(dict(body or {}))
            url = str((body or {}).get("url") or "")
            q = str((body or {}).get("q") or "").strip().lower()
            req_page = int((body or {}).get("page") or 1)
            page_size = int((body or {}).get("page_size") or 10)
            pool = self.ch2_videos if "88776655" in url else self.ch1_videos
            remote_total = len(self.ch2_videos) if "88776655" in url else self.ch1_remote_total
            matches = [
                v for v in pool
                if not q or q in v["title"].lower() or q in v["video_id"].lower()
            ]
            total_pages = max(1, (len(matches) + page_size - 1) // page_size)
            page = max(1, min(req_page, total_pages))
            start = (page - 1) * page_size
            return 200, {
                "platform": "bilibili",
                "videos": matches[start:start + page_size],
                "page": page,
                "page_size": page_size,
                "matched_total": len(matches),
                "total_pages": total_pages,
                "cached_count": len(pool),
                "total": remote_total,
                "total_is_exact": True,
                "has_more": len(pool) < remote_total,
                "search_scope": "cached",
                "unfetched_count": max(0, remote_total - len(pool)),
            }
        return 200, {}


def _build_sources_html(engine_base: str) -> bytes:
    queue_html_path = WEB / ".next/server/app/queue.html"
    queue_html = queue_html_path.read_text(encoding="utf-8")
    css_links = "".join(
        f'<link rel="stylesheet" href="{href}">'
        for href in re.findall(r'<link rel="stylesheet" href="(/_next/static/css/[^"]+)"', queue_html)
    )
    sprite_match = re.search(r'<svg class="icon-sprite"[\s\S]*?</svg>', queue_html)
    sprite_svg = sprite_match.group(0) if sprite_match else ""
    return f"""<!doctype html>
<html lang="vi">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Nguồn video | ReupAI E2E</title>
  {css_links}
  <script>window.process = window.process || {{ env: {{}} }};</script>
</head>
<body class="theme-xports">
  <div aria-hidden="true" style="display:none">{sprite_svg}</div>
  <div class="app-shell">
    <aside id="workspace-sidebar" class="sidebar">
      <nav>
        <a class="nav-item active" href="/sources">Nguồn video</a>
        <a id="sidebarQueue" class="nav-item" href="/queue">Hàng đợi</a>
      </nav>
    </aside>
    <main class="app-main">
      <div class="native-sources-product">
        <div id="sourcesHost" class="source-runtime-host" data-product-runtime="sources"></div>
      </div>
    </main>
  </div>
  <script type="module">
    try {{
      const [
        {{ LocalEngineClient }},
        {{ mountProductRuntime }},
        {{ sourcesMarkup }},
        {{ startSourcesRuntime }},
      ] = await Promise.all([
        import('/src/lib/local-engine-client.js'),
        import('/src/lib/product-runtime.js'),
        import('/src/legacy/sources-markup.js'),
        import('/src/legacy/sources-runtime.js'),
      ]);

      const host = document.getElementById('sourcesHost');
      const client = new LocalEngineClient({json.dumps(engine_base)});
      window.reupEngineClient = client;
      await client.check();
      host.innerHTML = sourcesMarkup;
      await mountProductRuntime(host, client, startSourcesRuntime);
      window.__sourcesMounted = true;
    }} catch (err) {{
      window.__sourcesMountError = String(err?.stack || err);
      console.error('Sources mount failed:', err);
    }}
  </script>
</body>
</html>""".encode("utf-8")


def _make_handler(engine_state: MockEngineState, engine_base_holder: dict):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def _cors_headers(self):
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type, Range, X-ReupAI-Account")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS")

        def do_OPTIONS(self):
            self.send_response(204)
            self._cors_headers()
            self.end_headers()

        def do_GET(self):
            path = unquote(urlparse(self.path).path)
            if path == "/sources":
                return self.send(_build_sources_html(engine_base_holder["url"]), "text/html; charset=utf-8")
            if path == "/api/billing/me":
                return self.send_json(200, {"configured": True, "authenticated": True, "plan": "admin", "unlimited": True})
            if path == "/api/engine/release":
                return self.send_json(200, {"available": False})
            if path.startswith("/api/"):
                referer = self.headers.get("Referer") or ""
                status, payload = engine_state.handle_api("GET", path, None, from_queue=referer.endswith("/queue"))
                return self.send_json(status, payload)
            if path in ("/src/lib/supabase/client", "/src/lib/supabase/client.js"):
                return self.send(SUPABASE_STUB.encode("utf-8"), "text/javascript; charset=utf-8")
            if path.startswith("/_next/static/"):
                target = WEB / ".next" / path.removeprefix("/_next/")
            elif path.startswith("/src/"):
                candidate = WEB / path.lstrip("/")
                if not candidate.is_file() and not candidate.suffix and candidate.with_suffix(".js").is_file():
                    candidate = candidate.with_suffix(".js")
                target = candidate
            elif (WEB / "public" / path.lstrip("/")).is_file():
                target = WEB / "public" / path.lstrip("/")
            else:
                route = path.strip("/") or "index"
                is_rsc = self.headers.get("RSC") == "1" or "_rsc=" in self.path
                ext = ".rsc" if is_rsc else ".html"
                target = WEB / ".next/server/app" / (route + ext)
                if is_rsc and not target.is_file():
                    target = WEB / ".next/server/app/queue.rsc"
            if not target.is_file():
                self.send_error(404)
                return
            mime = (
                "text/x-component"
                if target.suffix == ".rsc"
                else "text/javascript; charset=utf-8"
                if target.suffix in (".js", ".mjs")
                else mimetypes.guess_type(str(target))[0] or "application/octet-stream"
            )
            self.send(target.read_bytes(), mime)

        def do_POST(self):
            self._handle_write("POST")

        def do_PUT(self):
            self._handle_write("PUT")

        def _handle_write(self, method: str):
            path = urlparse(self.path).path
            length = int(self.headers.get("Content-Length") or 0)
            raw = self.rfile.read(length) if length > 0 else b"{}"
            try:
                body = json.loads(raw.decode("utf-8") or "{}")
            except Exception:
                body = {}
            referer = self.headers.get("Referer") or ""
            status, payload = engine_state.handle_api(method, path, body, from_queue=referer.endswith("/queue"))
            return self.send_json(status, payload)

        def send_json(self, status: int, payload: dict):
            self.send(json.dumps(payload, ensure_ascii=False).encode("utf-8"), "application/json; charset=utf-8", status)

        def send(self, data: bytes, mime: str, status: int = 200):
            self.send_response(status)
            self.send_header("Content-Type", mime)
            self._cors_headers()
            self.end_headers()
            try:
                self.wfile.write(data)
            except (ConnectionAbortedError, BrokenPipeError, ConnectionResetError):
                pass

    return Handler


async def main():
    assert (WEB / ".next/server/app/queue.html").is_file(), "Run `npm run build` in web/ before running sources-browser.py"
    OUT.mkdir(parents=True, exist_ok=True)
    state = MockEngineState()
    engine_base_holder = {"url": ""}
    handler_cls = _make_handler(state, engine_base_holder)

    web_server = ThreadingHTTPServer(("127.0.0.1", 0), handler_cls)
    engine_server = ThreadingHTTPServer(("127.0.0.1", 0), handler_cls)
    web_base = f"http://127.0.0.1:{web_server.server_port}"
    engine_base = f"http://127.0.0.1:{engine_server.server_port}"
    engine_base_holder["url"] = engine_base

    threading.Thread(target=web_server.serve_forever, daemon=True).start()
    threading.Thread(target=engine_server.serve_forever, daemon=True).start()

    checks = []
    page_errors = []
    console_errors = []
    server_5xx = []
    allow_429_console = False

    try:
        async with async_playwright() as p:
            browser = await p.chromium.launch(channel="chrome", headless=True)
            context = await browser.new_context(viewport={"width": 1440, "height": 1000})

            async def route_requests(route):
                url = route.request.url
                parsed = urlparse(url)
                if parsed.hostname in ("127.0.0.1", "localhost") and parsed.port == 17888:
                    target_url = f"{engine_base}{parsed.path}" + (f"?{parsed.query}" if parsed.query else "")
                    return await route.continue_(url=target_url)
                if url.startswith((web_base + "/", engine_base + "/")):
                    return await route.continue_()
                return await route.abort()

            await context.route("**/*", route_requests)
            page = await context.new_page()

            page.on("pageerror", lambda err: page_errors.append(str(err)))

            def on_console(msg):
                if msg.type == "error":
                    text = msg.text
                    if allow_429_console and "429" in text:
                        return
                    console_errors.append(text)

            page.on("console", on_console)
            page.on("response", lambda resp: server_5xx.append(f"{resp.status} {resp.url}") if resp.status >= 500 else None)

            # 1) Load /sources and load channel 252935647
            await page.goto(f"{web_base}/sources", wait_until="networkidle")
            await page.wait_for_function("window.__sourcesMounted === true || Boolean(window.__sourcesMountError)")
            mount_err = await page.evaluate("window.__sourcesMountError || ''")
            assert not mount_err, f"Sources mount error: {mount_err}"
            await expect(page.locator("#savedSourceSelect")).to_contain_text("果冻卡哇 · bilibili · 104 video (đã cache 30)")

            await page.locator("#sourceUrl").fill(state.ch1_url)
            await page.locator("#syncSourceBtn").click()
            await expect(page.locator("#videos [data-video-id]")).to_have_count(10)
            await expect(page.locator("#pageInfo")).to_contain_text("Trang 1 / 11 · video 1-10 / 104")
            await expect(page.locator("#savedSourceSelect")).to_have_value("2")
            checks.append("loaded 252935647: 10 cards, Trang 1 / 11, dropdown shows 104 video (đã cache 30)")

            # 2) Navigate to Page 2
            await page.locator('#bottomPages button[data-page="2"]').click()
            await expect(page.locator("#pageInfo")).to_contain_text("Trang 2 / 11 · video 11-20 / 104")
            checks.append("navigated to Page 2 cleanly")

            # 3) Cross-page search "aa" from Page 2 -> finds 3 matches across full cache & resets to Page 1
            await page.locator("#searchInput").fill("aa")
            await expect(page.locator("#videos [data-video-id]")).to_have_count(3)
            await expect(page.locator("#videos")).not_to_contain_text("Không có video phù hợp ở trang này.")
            await expect(page.locator("#pageInfo")).to_contain_text("Trang 1 / 1")
            assert len(state.search_calls) >= 1 and state.search_calls[-1]["q"] == "aa"
            checks.append("cross-page search 'aa' from Page 2 finds 3 matches across cache and resets to Page 1")

            # 4) Zero-match search -> distinct empty state with clear-filter & load-more-cache buttons
            await page.locator("#searchInput").fill("zzz_no_match")
            await expect(page.locator("#videos")).not_to_contain_text("Không có video phù hợp ở trang này.")
            clear_btn = page.locator("#videos button", has_text="Xóa bộ lọc")
            await expect(clear_btn).to_be_visible()
            await expect(page.locator("#videos button", has_text="Tải thêm trang vào cache")).to_be_visible()
            checks.append("zero-match search displays distinct empty state with Xóa bộ lọc & Tải thêm trang vào cache")

            # 5) Click Xóa bộ lọc -> restores unfiltered list, Page 1, 104 video, Trang 1 / 11
            await clear_btn.click()
            await expect(page.locator("#searchInput")).to_have_value("")
            await expect(page.locator("#videos [data-video-id]")).to_have_count(10)
            await expect(page.locator("#pageInfo")).to_contain_text("Trang 1 / 11 · video 1-10 / 104")
            await expect(page.locator("#info")).to_contain_text("104 video")
            checks.append("Xóa bộ lọc restores full unfiltered Page 1 list and 104 total")

            # 6) Switch channel via #savedSourceSelect -> resets page 1, filters, and counts cleanly
            await page.locator("#savedSourceSelect").select_option("3")
            await expect(page.locator("#videos [data-video-id]")).to_have_count(8)
            await expect(page.locator("#pageInfo")).to_contain_text("Trang 1 / 1 · video 1-8 / 8")
            checks.append("switching channel via #savedSourceSelect auto-loads channel 2 and resets counts/page")

            # 7) Switch back to channel 1, go to cached Page 3, then trigger -352 on uncached Page 4 & on refresh
            await page.locator("#savedSourceSelect").select_option("2")
            await expect(page.locator("#videos [data-video-id]")).to_have_count(10)
            await page.locator('#bottomPages button[data-page="3"]').click()
            await expect(page.locator("#pageInfo")).to_contain_text("Trang 3 / 11 · video 21-30 / 104")
            allow_429_console = True
            await page.locator('#bottomPages button[data-page="4"]').click()
            await expect(page.locator("#videos [data-video-id]")).to_have_count(10)
            await expect(page.locator("body")).to_contain_text("space.bilibili.com")
            retry_banner_btn = page.get_by_role("button", name="Thử đồng bộ lại")
            await expect(retry_banner_btn).to_be_visible()

            state.trigger_352_on_refresh = True
            await retry_banner_btn.click()
            await expect(page.locator("#videos [data-video-id]")).to_have_count(10)
            await expect(page.locator("body")).to_contain_text("-352")
            allow_429_console = False
            checks.append("-352 risk-control renders actionable banner + retry button and preserves cached videos")

            # 8) Verify /queue loads cleanly with zero console/runtime errors & synchronous filtering
            await page.goto(f"{web_base}/queue", wait_until="networkidle")
            await expect(page.locator("#videos [data-video-id]")).to_have_count(2)
            state.search_calls.clear()
            state.sources_calls_in_queue = 0
            # On /queue, .source-panel is intentionally hidden via CSS; exercise synchronous in-memory filter directly
            await page.evaluate("""() => {
                const input = document.getElementById('searchInput');
                if (input) {
                    input.value = 'Alpha';
                    input.dispatchEvent(new Event('input', { bubbles: true }));
                }
            }""")
            await expect(page.locator("#videos [data-video-id]")).to_have_count(1)
            assert state.search_calls == [], f"/queue must not call /api/videos/search: {state.search_calls}"
            assert state.sources_calls_in_queue == 0, f"/queue must not call /api/library/sources: {state.sources_calls_in_queue}"
            checks.append("/queue renders and filters synchronously without /api/videos/search or /api/library/sources")

            await browser.close()
    finally:
        web_server.shutdown()
        engine_server.shutdown()

    assert not page_errors, f"Page errors: {page_errors}"
    assert not console_errors, f"Console errors: {console_errors}"
    assert not server_5xx, f"5xx responses: {server_5xx}"

    result = {"passed": len(checks), "checks": checks, "pageErrors": page_errors, "consoleErrors": console_errors}
    (OUT / "checks.json").write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(result, ensure_ascii=True, indent=2))


if __name__ == "__main__":
    asyncio.run(main())
