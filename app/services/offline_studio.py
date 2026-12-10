"""Self-contained Offline & Background Control Hub served at http://127.0.0.1:17888/offline."""

from __future__ import annotations

import html
import json


def render_offline_studio_html(
    *,
    session_token: str,
    engine_version: str,
    web_url: str,
    desktop_target_url: str,
) -> str:
    """Render the dark red-black ReupAI Offline Studio HTML shell."""
    safe_token = json.dumps(session_token)
    safe_target = json.dumps(desktop_target_url)
    safe_web = json.dumps(web_url)
    safe_probe = json.dumps(f"{web_url}/api/engine/release")
    safe_ver = html.escape(engine_version)
    return f"""<!doctype html>
<html lang="vi">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>ReupAI Offline Studio · Engine v{safe_ver}</title>
  <style>
    :root {{
      color-scheme: dark;
      --bg: #09090b;
      --surface: #111114;
      --surface-2: #17171c;
      --border: rgba(255,255,255,0.10);
      --border-red: rgba(239,68,68,0.42);
      --red: #ef4444;
      --red-deep: #b91c1c;
      --red-soft: rgba(220,38,38,0.14);
      --text: #f4f4f5;
      --muted: #a1a1aa;
    }}
    * {{ box-sizing: border-box; }}
    body {{
      margin: 0;
      min-height: 100vh;
      background: radial-gradient(circle at top right, rgba(220,38,38,0.12), transparent 40%), var(--bg);
      color: var(--text);
      font-family: "Segoe UI", Inter, system-ui, -apple-system, sans-serif;
      font-size: 13px;
    }}
    .wrap {{
      width: min(1320px, calc(100vw - 28px));
      margin: 18px auto 34px;
      display: grid;
      gap: 14px;
    }}
    .topbar {{
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      flex-wrap: wrap;
      padding: 14px 18px;
      border-radius: 13px 4px 13px 4px;
      border: 1px solid var(--border-red);
      background: linear-gradient(135deg, rgba(220,38,38,0.14), var(--surface) 55%);
    }}
    .brand {{
      display: flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
    }}
    .badge {{
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 4px 10px;
      border-radius: 7px 2px 7px 2px;
      font-size: 11px;
      font-weight: 700;
      border: 1px solid var(--border-red);
      background: var(--red-soft);
      color: #fecaca;
    }}
    .badge.ok {{
      border-color: rgba(74,222,128,0.45);
      background: rgba(22,163,74,0.15);
      color: #bbf7d0;
    }}
    .badge.warn {{
      border-color: rgba(251,191,36,0.45);
      background: rgba(245,158,11,0.14);
      color: #fde68a;
    }}
    h1 {{ margin: 0; font-size: 18px; font-weight: 700; letter-spacing: -0.02em; }}
    .sub {{ color: var(--muted); font-size: 12px; margin-top: 2px; }}
    .actions {{ display: flex; gap: 8px; flex-wrap: wrap; }}
    button, a.btn {{
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      min-height: 34px;
      padding: 6px 12px;
      border-radius: 9px 2px 9px 2px;
      border: 1px solid var(--border);
      background: var(--surface-2);
      color: var(--text);
      font: inherit;
      font-size: 12px;
      font-weight: 600;
      text-decoration: none;
      transition: border-color .15s ease, background .15s ease;
    }}
    button:hover:not(:disabled), a.btn:hover {{
      border-color: var(--border-red);
      background: rgba(220,38,38,0.12);
    }}
    button:disabled {{ opacity: 0.55; cursor: not-allowed; }}
    button.primary, a.btn.primary {{
      border-color: var(--red);
      background: linear-gradient(120deg, var(--red), var(--red-deep));
      color: #ffffff;
    }}
    button.primary:hover:not(:disabled), a.btn.primary:hover {{
      border-color: #f87171;
      background: linear-gradient(120deg, #f87171, #dc2626);
    }}
    .grid {{
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(340px, 1fr));
      gap: 14px;
    }}
    .card {{
      border: 1px solid var(--border);
      border-radius: 11px 3px 11px 3px;
      background: var(--surface);
      padding: 14px 16px;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }}
    .card-head {{
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }}
    .card-head strong {{ font-size: 14px; }}
    .row {{
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 10px;
      padding: 6px 0;
      border-bottom: 1px solid rgba(255,255,255,0.05);
      font-size: 12.5px;
    }}
    .row:last-child {{ border-bottom: 0; }}
    .toggle-row {{
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 10px;
      padding: 8px 10px;
      border-radius: 8px 2px 8px 2px;
      background: rgba(255,255,255,0.03);
      border: 1px solid rgba(255,255,255,0.07);
      cursor: pointer;
    }}
    .toggle-row strong {{ display: block; font-size: 12.5px; }}
    .toggle-row small {{ display: block; font-size: 11px; color: var(--muted); }}
    input[type="checkbox"] {{ accent-color: var(--red); width: 16px; height: 16px; cursor: pointer; }}
    .pills {{ display: flex; flex-wrap: wrap; gap: 6px; }}
    .pill {{
      padding: 3px 8px;
      border-radius: 6px 2px 6px 2px;
      font-size: 11px;
      font-weight: 600;
      border: 1px solid rgba(255,255,255,0.12);
      background: rgba(255,255,255,0.04);
      color: var(--muted);
    }}
    .pill.ready {{
      border-color: var(--border-red);
      background: var(--red-soft);
      color: #fecaca;
    }}
    .list {{
      display: flex;
      flex-direction: column;
      gap: 8px;
      max-height: 320px;
      overflow-y: auto;
    }}
    .item {{
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 10px;
      padding: 9px 10px;
      border-radius: 8px 2px 8px 2px;
      border: 1px solid rgba(255,255,255,0.08);
      background: var(--surface-2);
    }}
    .item-meta {{ min-width: 0; flex: 1; }}
    .item-title {{
      font-weight: 650;
      font-size: 12.5px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }}
    .item-sub {{ color: var(--muted); font-size: 11px; margin-top: 2px; }}
    .notice {{
      padding: 8px 12px;
      border-radius: 8px 2px 8px 2px;
      border: 1px solid var(--border-red);
      background: var(--red-soft);
      color: #fecaca;
      font-size: 12px;
      display: none;
    }}
    .notice.show {{ display: block; }}
    .player-modal {{
      position: fixed;
      inset: 0;
      background: rgba(0,0,0,0.78);
      display: none;
      place-items: center;
      padding: 20px;
      z-index: 50;
    }}
    .player-modal.open {{ display: grid; }}
    .player-box {{
      width: min(860px, 100%);
      border-radius: 14px 4px 14px 4px;
      border: 1px solid var(--border-red);
      background: var(--surface);
      padding: 14px;
      display: grid;
      gap: 10px;
    }}
    video {{
      width: 100%;
      max-height: 70vh;
      border-radius: 9px 2px 9px 2px;
      background: #000;
    }}
  </style>
</head>
<body>
  <div class="wrap">
    <header class="topbar">
      <div>
        <div class="brand">
          <span class="badge">REUPAI OFFLINE HUB · v{safe_ver}</span>
          <span id="netBadge" class="badge warn">Đang kiểm tra mạng…</span>
          <span id="sleepBadge" class="badge">Khay hệ thống đang chạy nền</span>
        </div>
        <h1 style="margin-top:6px">Studio Cục Bộ &amp; Điều Khiển Chạy Nền</h1>
        <div class="sub">Mọi AI trên máy (Whisper, OCR, LaMa/MI-GAN, VieNeu-TTS, FFmpeg) &amp; Hàng đợi vẫn chạy bình thường ngay cả khi mất Internet hoặc đóng cửa sổ này.</div>
      </div>
      <div class="actions">
        <button type="button" class="primary" id="reconnectBtn">Kết nối lại Web Studio →</button>
        <button type="button" id="openOutBtn">Mở thư mục Thành phẩm</button>
        <button type="button" id="openDlBtn">Mở thư mục Video tải</button>
        <button type="button" id="refreshAllBtn">Làm mới</button>
      </div>
    </header>

    <div id="noticeBox" class="notice"></div>

    <div class="grid">
      <section class="card">
        <div class="card-head">
          <strong>Chế độ Offline &amp; Chạy nền Windows</strong>
          <span id="hwSummary" class="badge">Đang đọc phần cứng…</span>
        </div>
        <label class="toggle-row">
          <div>
            <strong>Chế độ Offline (100% AI cục bộ)</strong>
            <small>Ép dùng Whisper + VieNeu-TTS ONNX + dịch cục bộ, không gọi cloud khi xử lý.</small>
          </div>
          <input type="checkbox" id="prefOffline" />
        </label>
        <label class="toggle-row">
          <div>
            <strong>Giữ chạy nền dưới khay đồng hồ</strong>
            <small>Đóng cửa sổ vẫn giữ Local Engine và Hàng đợi chạy ngầm ở góc màn hình.</small>
          </div>
          <input type="checkbox" id="prefBg" />
        </label>
        <label class="toggle-row">
          <div>
            <strong>Tự chạy ngầm khi mở Windows</strong>
            <small>Khởi động Engine ẩn dưới khay ngay khi bật máy để chạy lịch hẹn tự động.</small>
          </div>
          <input type="checkbox" id="prefAutostart" />
        </label>
        <label class="toggle-row">
          <div>
            <strong>Chống Windows ngủ khi đang xử lý</strong>
            <small>Giữ máy thức suốt lúc hàng đợi chạy hoặc đang chờ giờ hẹn tự động.</small>
          </div>
          <input type="checkbox" id="prefSleepGuard" />
        </label>
        <label class="toggle-row">
          <div>
            <strong>Thông báo Windows khi xuất xong</strong>
            <small>Báo ngay ở góc màn hình Windows dù đang thu nhỏ chạy nền.</small>
          </div>
          <input type="checkbox" id="prefNotify" />
        </label>
        <div>
          <div class="sub" style="margin-bottom:6px">Thành phần AI Offline sẵn sàng trên máy:</div>
          <div id="offlineCaps" class="pills"></div>
        </div>
        <div class="actions">
          <button type="button" id="cleanTempBtn">Dọn file tạm (<span id="tempSize">—</span>)</button>
          <span id="diskFree" class="sub" style="align-self:center"></span>
        </div>
      </section>

      <section class="card">
        <div class="card-head">
          <strong>Hàng đợi xử lý tự động</strong>
          <div class="actions">
            <button type="button" id="queuePauseBtn">Tạm dừng / Tiếp tục</button>
            <button type="button" id="queueClearBtn">Dọn mục xong/lỗi</button>
          </div>
        </div>
        <div id="queueStats" class="pills"></div>
        <div id="queueList" class="list"></div>
      </section>
    </div>

    <div class="grid">
      <section class="card">
        <div class="card-head">
          <strong>Video Thành phẩm trên máy (<span id="outCount">0</span>)</strong>
          <button type="button" id="refreshOutBtn">Quét lại</button>
        </div>
        <div id="outList" class="list"></div>
      </section>

      <section class="card">
        <div class="card-head">
          <strong>Video nguồn đã tải sẵn (<span id="dlCount">0</span>)</strong>
          <button type="button" id="refreshDlBtn">Quét lại</button>
        </div>
        <div id="dlList" class="list"></div>
      </section>
    </div>
  </div>

  <div id="playerModal" class="player-modal">
    <div class="player-box">
      <div class="card-head">
        <strong id="playerTitle">Xem video</strong>
        <button type="button" id="closePlayerBtn">Đóng</button>
      </div>
      <video id="videoEl" controls autoplay playsinline></video>
    </div>
  </div>

  <script>
    const SESSION = {safe_token};
    const TARGET_URL = {safe_target};
    const PROBE_URL = {safe_probe};
    const WEB_URL = {safe_web};

    const noticeBox = document.getElementById("noticeBox");
    function showNotice(msg) {{
      noticeBox.textContent = msg;
      noticeBox.classList.toggle("show", Boolean(msg));
    }}

    async function api(path, opts = {{}}) {{
      const headers = new Headers(opts.headers || {{}});
      headers.set("Authorization", "Bearer " + SESSION);
      if (opts.body && !headers.has("Content-Type")) {{
        headers.set("Content-Type", "application/json");
      }}
      const res = await fetch(path, {{ ...opts, headers }});
      const text = await res.text();
      let data = {{}};
      try {{ data = text ? JSON.parse(text) : {{}}; }} catch {{ data = {{ detail: text }}; }}
      if (!res.ok) throw new Error(data.detail || ("HTTP " + res.status));
      return data;
    }}

    function fmtBytes(n) {{
      const num = Number(n || 0);
      if (num >= 1024 ** 3) return (num / 1024 ** 3).toFixed(2) + " GB";
      if (num >= 1024 ** 2) return (num / 1024 ** 2).toFixed(1) + " MB";
      if (num >= 1024) return Math.round(num / 1024) + " KB";
      return num + " B";
    }}

    function esc(s) {{
      const d = document.createElement("div");
      d.textContent = String(s ?? "");
      return d.innerHTML;
    }}

    async function probeInternetAndRedirect(redirectIfOnline) {{
      const netBadge = document.getElementById("netBadge");
      try {{
        const c = new AbortController();
        const t = setTimeout(() => c.abort(), 3000);
        await fetch(PROBE_URL, {{ mode: "no-cors", cache: "no-store", signal: c.signal }});
        clearTimeout(t);
        netBadge.textContent = "Internet đã có lại";
        netBadge.className = "badge ok";
        if (redirectIfOnline) {{
          window.location.replace(TARGET_URL);
        }}
        return true;
      }} catch {{
        netBadge.textContent = "Mất mạng · Đang chạy Offline trên máy";
        netBadge.className = "badge warn";
        if (redirectIfOnline) {{
          showNotice("Vẫn chưa kết nối được Internet tới " + WEB_URL + ". Engine cục bộ vẫn đang hoạt động bình thường.");
        }}
        return false;
      }}
    }}

    async function loadPrefsAndHw() {{
      const [prefs, hw, st] = await Promise.all([
        api("/api/desktop/preferences"),
        api("/api/desktop/telemetry"),
        api("/api/desktop/storage"),
      ]);
      document.getElementById("prefOffline").checked = Boolean(prefs.offline_mode);
      document.getElementById("prefBg").checked = prefs.keep_running_in_background !== false;
      document.getElementById("prefAutostart").checked = Boolean(prefs.autostart_background);
      document.getElementById("prefSleepGuard").checked = prefs.prevent_sleep_while_busy !== false;
      document.getElementById("prefNotify").checked = prefs.notifications_enabled !== false;

      const sb = document.getElementById("sleepBadge");
      sb.textContent = prefs.sleep_guard_active
        ? "Đang giữ máy thức để xử lý"
        : (prefs.keep_running_in_background !== false ? "Đang giữ chạy nền dưới khay" : "Đóng khi thoát");

      const caps = prefs.offline_capabilities || {{}};
      const capLabels = [
        ["Whisper STT", caps.whisper_stt],
        ["OCR Sub cứng", caps.ocr],
        ["VieNeu-TTS ONNX", caps.vietnamese_tts],
        ["LaMa / MI-GAN", caps.inpainting],
        ["FFmpeg Render", caps.ffmpeg],
        ["NLLB Dịch Offline", caps.nllb_cached],
      ];
      document.getElementById("offlineCaps").innerHTML = capLabels
        .map(([k, ok]) => `<span class="pill ${{ok ? "ready" : ""}}">${{ok ? "✓" : "•"}} ${{esc(k)}}</span>`)
        .join("");

      const gpu = hw.gpu || {{}};
      const ram = hw.memory || {{}};
      const hwTxt = gpu.available
        ? `${{gpu.name || "GPU"}} · VRAM ${{gpu.vram_percent || 0}}% · ${{hw.readiness?.active_encoder || "libx264"}}`
        : `CPU · RAM ${{ram.percent || 0}}%`;
      document.getElementById("hwSummary").textContent = hwTxt;
      document.getElementById("tempSize").textContent = fmtBytes(st.temp?.bytes || 0);
      document.getElementById("diskFree").textContent = "Ổ đĩa còn trống: " + fmtBytes(st.disk?.free_bytes || 0);
    }}

    async function updatePref(patch) {{
      try {{
        await api("/api/desktop/preferences", {{ method: "POST", body: JSON.stringify(patch) }});
        await loadPrefsAndHw();
        showNotice("");
      }} catch (err) {{
        showNotice(err.message);
      }}
    }}

    async function loadQueue() {{
      const q = await api("/api/desktop/queue");
      const c = q.counts || {{}};
      const pauseBtn = document.getElementById("queuePauseBtn");
      pauseBtn.textContent = q.paused ? "▶ Tiếp tục Hàng đợi" : "⏸ Tạm dừng Hàng đợi";
      pauseBtn.dataset.next = q.paused ? "resume" : "pause";

      document.getElementById("queueStats").innerHTML = [
        `Chạy: ${{c.running || 0}}`,
        `Chờ: ${{c.queued || 0}}`,
        `Hẹn giờ: ${{c.scheduled || 0}}`,
        `Lỗi/Hủy: ${{(c.failed || 0) + (c.cancelled || 0)}}`,
        `Xong gần đây: ${{q.recent_completed?.length || 0}}`,
      ].map((t) => `<span class="pill ready">${{esc(t)}}</span>`).join("");

      const items = q.items || [];
      const listEl = document.getElementById("queueList");
      if (!items.length) {{
        listEl.innerHTML = `<div class="sub">Chưa có video nào trong hàng đợi.</div>`;
        return;
      }}
      listEl.innerHTML = items.slice().reverse().map((it) => {{
        const st = it.status;
        const btns = [];
        if (st === "running") {{
          btns.push(`<button type="button" onclick="queueAct('cancel','${{esc(it.id)}}','${{esc(it.video_id)}}')">■ Dừng</button>`);
        }} else if (st === "failed" || st === "cancelled") {{
          btns.push(`<button type="button" class="primary" onclick="queueAct('retry','${{esc(it.id)}}')">Thử lại</button>`);
        }} else if (st === "scheduled") {{
          btns.push(`<button type="button" class="primary" onclick="queueAct('run_now','${{esc(it.id)}}')">Chạy ngay</button>`);
        }}
        if (st !== "running") {{
          btns.push(`<button type="button" onclick="queueAct('remove','${{esc(it.id)}}')">Xóa</button>`);
        }}
        return `<div class="item">
          <div class="item-meta">
            <div class="item-title">${{esc(it.title || it.video_id)}}</div>
            <div class="item-sub">${{esc(st)}} · ${{it.progress || 0}}% ${{it.stage ? "· " + esc(it.stage) : ""}} ${{it.error ? "· " + esc(it.error) : ""}}</div>
          </div>
          <div class="actions">${{btns.join("")}}</div>
        </div>`;
      }}).join("");
    }}

    window.queueAct = async (action, itemId, videoId) => {{
      try {{
        await api("/api/desktop/queue/control", {{
          method: "POST",
          body: JSON.stringify({{ action, item_id: itemId || null, video_id: videoId || null }}),
        }});
        await loadQueue();
      }} catch (err) {{
        showNotice(err.message);
      }}
    }};

    window.playMedia = async (filePath, title) => {{
      try {{
        const ticket = await api("/api/media/tickets", {{
          method: "POST",
          body: JSON.stringify({{ path: "/api/files/" + filePath, download: "0" }}),
        }});
        document.getElementById("playerTitle").textContent = title || "Xem video";
        const videoEl = document.getElementById("videoEl");
        videoEl.src = ticket.url;
        document.getElementById("playerModal").classList.add("open");
      }} catch (err) {{
        showNotice(err.message);
      }}
    }};

    async function loadOutputs(refresh = false) {{
      const res = await api("/api/library/outputs?refresh=" + (refresh ? "true" : "false"));
      const items = res.outputs || [];
      document.getElementById("outCount").textContent = items.length;
      const el = document.getElementById("outList");
      if (!items.length) {{
        el.innerHTML = `<div class="sub">Chưa có video thành phẩm trên máy.</div>`;
        return;
      }}
      el.innerHTML = items.slice(0, 40).map((it) => {{
        const fp = it.file_path || "";
        const title = it.title || it.video_id || it.filename || "Video";
        return `<div class="item">
          <div class="item-meta">
            <div class="item-title">${{esc(title)}}</div>
            <div class="item-sub">${{esc(it.mode || "")}} · ${{fmtBytes(it.size || 0)}}</div>
          </div>
          ${{fp ? `<button type="button" class="primary" onclick="playMedia('${{esc(fp)}}','${{esc(title)}}')">▶ Xem</button>` : ""}}
        </div>`;
      }}).join("");
    }}

    async function loadDownloads(refresh = false) {{
      const res = await api("/api/library/downloads?refresh=" + (refresh ? "true" : "false"));
      const items = res.videos || [];
      document.getElementById("dlCount").textContent = items.length;
      const el = document.getElementById("dlList");
      if (!items.length) {{
        el.innerHTML = `<div class="sub">Chưa có video nguồn tải sẵn trên máy.</div>`;
        return;
      }}
      el.innerHTML = items.slice(0, 40).map((it) => {{
        const fp = it.file_path || "";
        const title = it.title || it.video_id || it.filename || "Video nguồn";
        return `<div class="item">
          <div class="item-meta">
            <div class="item-title">${{esc(title)}}</div>
            <div class="item-sub">${{esc(it.channel || "default")}} · ${{fmtBytes(it.size || 0)}}</div>
          </div>
          ${{fp ? `<button type="button" onclick="playMedia('${{esc(fp)}}','${{esc(title)}}')">▶ Xem gốc</button>` : ""}}
        </div>`;
      }}).join("");
    }}

    document.getElementById("prefOffline").addEventListener("change", (e) => updatePref({{ offline_mode: e.target.checked }}));
    document.getElementById("prefBg").addEventListener("change", (e) => updatePref({{ keep_running_in_background: e.target.checked }}));
    document.getElementById("prefAutostart").addEventListener("change", (e) => updatePref({{ autostart_background: e.target.checked }}));
    document.getElementById("prefSleepGuard").addEventListener("change", (e) => updatePref({{ prevent_sleep_while_busy: e.target.checked }}));
    document.getElementById("prefNotify").addEventListener("change", (e) => updatePref({{ notifications_enabled: e.target.checked }}));

    document.getElementById("queuePauseBtn").addEventListener("click", (e) => {{
      const act = e.currentTarget.dataset.next || "pause";
      window.queueAct(act);
    }});
    document.getElementById("queueClearBtn").addEventListener("click", () => window.queueAct("clear_done"));
    document.getElementById("cleanTempBtn").addEventListener("click", async () => {{
      try {{
        const res = await api("/api/desktop/storage/cleanup", {{ method: "POST", body: JSON.stringify({{ scope: "temp" }}) }});
        showNotice(`Đã dọn ${{res.deleted_files || 0}} tệp tạm · giải phóng ${{fmtBytes(res.reclaimed_bytes || 0)}}.`);
        await loadPrefsAndHw();
      }} catch (err) {{ showNotice(err.message); }}
    }});
    document.getElementById("openOutBtn").addEventListener("click", () => api("/api/desktop/open-folder", {{ method: "POST", body: JSON.stringify({{ target: "output" }}) }}).catch((e) => showNotice(e.message)));
    document.getElementById("openDlBtn").addEventListener("click", () => api("/api/desktop/open-folder", {{ method: "POST", body: JSON.stringify({{ target: "downloads" }}) }}).catch((e) => showNotice(e.message)));
    document.getElementById("reconnectBtn").addEventListener("click", () => probeInternetAndRedirect(true));
    document.getElementById("refreshAllBtn").addEventListener("click", () => refreshAll(true));
    document.getElementById("refreshOutBtn").addEventListener("click", () => loadOutputs(true));
    document.getElementById("refreshDlBtn").addEventListener("click", () => loadDownloads(true));
    document.getElementById("closePlayerBtn").addEventListener("click", () => {{
      const v = document.getElementById("videoEl");
      v.pause();
      v.removeAttribute("src");
      document.getElementById("playerModal").classList.remove("open");
    }});

    async function refreshAll(force = false) {{
      await Promise.allSettled([
        probeInternetAndRedirect(false),
        loadPrefsAndHw(),
        loadQueue(),
        loadOutputs(force),
        loadDownloads(force),
      ]);
    }}

    refreshAll(false);
    setInterval(() => {{
      probeInternetAndRedirect(false);
      loadPrefsAndHw().catch(() => {{}});
      loadQueue().catch(() => {{}});
    }}, 5000);
  </script>
</body>
</html>
"""
