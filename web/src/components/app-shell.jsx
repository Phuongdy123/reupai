"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useEngine } from "./engine-provider";
import { QUEUE_EVENT_NAME } from "../lib/queue-events";
import { CAPCUT_EDITOR_EVENT } from "../lib/capcut-events";
import { useBilling } from "./billing-provider";
import { Icon } from "./icon";
import { EngineUpdateNotice } from "./engine-update-notice";
import { GeminiSetupRedirect } from "./gemini-setup-redirect";
import { IconSprite } from "./icon-sprite";
import { createClient } from "../lib/supabase/client";
import { isSupabaseConfigured } from "../lib/supabase/config";
import { useGuestAccess } from "./guest-access";
import { PublicStarfield } from "./public-starfield";
import { PublicFooter } from "./public-footer";
import { useWorkspaceTheme } from "./workspace-theme";

const CapCutManualEditor = dynamic(() => import("./capcut-manual-editor").then((m) => m.CapCutManualEditor), { ssr: false });

function LazyCapCutEditorHost({ client }) {
  const [target, setTarget] = useState(null);

  useEffect(() => {
    const onOpen = (event) => {
      const detail = event?.detail;
      if (detail?.video_id) setTarget(detail);
    };
    window.addEventListener(CAPCUT_EDITOR_EVENT, onOpen);
    return () => window.removeEventListener(CAPCUT_EDITOR_EVENT, onOpen);
  }, []);

  if (!target || !client) return null;
  return <CapCutManualEditor client={client} item={target} onClose={() => setTarget(null)} />;
}

const groups = [
  ["WORKSPACE", [["/app", "home", "Trang chủ"], ["/sources", "video", "Nguồn video"], ["/queue", "clock", "Hàng đợi", "sidebarQueue"], ["/discover", "radio", "Khám phá & CC"]]],
  ["STUDIO CHUYÊN NGHIỆP", [["/studio/auto-pipeline", "sparkles", "Tự động hóa 1 Chạm"], ["/studio/templates", "sparkles", "Mẫu Video AI"], ["/studio/youtube", "play", "YouTube Studio"], ["/studio/shorts", "sparkles", "Shorts Studio"], ["/studio/recap", "captions", "AI Review & Lịch"], ["/studio/thumbnail", "sparkles", "Thumbnail Studio"]]],
  ["THƯ VIỆN", [["/downloads", "download", "Video đã tải"], ["/outputs", "sparkles", "Thành phẩm"], ["/favorites", "heart", "Video yêu thích", "sidebarFavorites"], ["/collections", "folder", "Collections"], ["/series", "folder", "Series"], ["/history", "history", "Lịch sử"], ["/sources?view=tracked", "radio", "Nguồn theo dõi", "trackedSourcesNav"]]],
  ["TÀI KHOẢN", [["/profile", "user", "Hồ sơ"], ["/plans", "sparkles", "Gói dịch vụ"], ["/settings", "settings", "Cài đặt"], ["/help", "check", "Trợ giúp"], ["/feedback", "mail", "Gửi phản hồi"]]],
];
const pages = {
  "/app": ["Trang chủ", "Trò chuyện với trợ lý và theo dõi công việc xử lý video"],
  "/sources": ["Nguồn video", "Tìm video nguồn, tải xuống và chạy Vietsub / Voice AI"],
  "/queue": ["Hàng đợi xử lý", "Tự động xử lý lần lượt hoặc tùy chỉnh đầy đủ Vietsub / Voice / AI cho từng video đang chờ"],
  "/discover": ["Khám phá & Nguồn CC", "Tìm video YouTube hot, lọc nguồn Creative Commons (CC BY) & phát hiện video đột biến"],
  "/studio/auto-pipeline": ["Tự động hóa trọn gói 1 Chạm", "Tìm nguồn sạch → Dựng Video AI → Thumbnail 1280×720 → SEO → Hẹn lịch đa nền tảng"],
  "/studio/templates": ["Mẫu Video AI", "Phân tích ảnh/video mẫu, lưu cấu hình tái sử dụng, xem trước trực tiếp & xử lý theo mẫu"],
  "/studio/youtube": ["YouTube Studio", "Chọn lọc video ngang (16:9) & dài phù hợp để reup chuẩn YouTube"],
  "/studio/shorts": ["Shorts Studio", "Chọn lọc video ngắn & khung dọc (9:16) phù hợp làm YouTube Shorts"],
  "/studio/recap": ["AI Review Phim & Lịch Nội Dung", "Viết lại kịch bản Review 100% mới (Anti-Reuse) & lập kế hoạch đăng 14 ngày"],
  "/studio/thumbnail": ["Thumbnail Studio", "Thiết kế ảnh bìa YouTube, xuất Shorts 9:16 và đăng lên kênh liên kết"],
  "/downloads": ["Video đã tải", "Quản lý video nguồn đã tải và tiếp tục xử lý"],
  "/outputs": ["Thành phẩm", "Xem lại và tải video Vietsub / Voice đã hoàn tất"],
  "/favorites": ["Video yêu thích", "Những video đã đánh dấu trong thư viện local"],
  "/collections": ["Collections", "Sắp xếp video theo bộ sưu tập trên máy của bạn"],
  "/series": ["Series", "Các series và danh sách tập từ nguồn video"],
  "/history": ["Lịch sử", "Theo dõi lịch sử xử lý và kết quả của từng job"],
  "/settings": ["Cài đặt", "Thông tin cấu hình hiện tại của ReupAI"],
  "/profile": ["Hồ sơ", "Quản lý thông tin tài khoản và gói đang dùng"],
  "/help": ["Trợ giúp", "Hướng dẫn nhanh và xử lý sự cố thường gặp"],
  "/feedback": ["Gửi phản hồi", "Báo lỗi và góp ý trực tiếp cho đội ngũ ReupAI"],
  "/admin/feedback": ["Phản hồi khách hàng", "Đọc và quản lý phản hồi từ người dùng"],
};
const labels = { checking: "Đang kiểm tra", connected: "Đã kết nối", disconnected: "Chưa kết nối", authorization_required: "Cần kết nối", authorizing: "Đang kết nối", permission_denied: "Cần cấp quyền", update_required: "Cần cập nhật", error: "Lỗi kết nối" };

function StatusControl() {
  const { status, error, check, connect, client, preview, isDesktop } = useEngine();
  if (preview) return null;
  const busy = status === "checking" || status === "authorizing";
  const visual = status === "checking" && client.hasPersistentGrant ? "reconnecting" : status;
  const modeLabel = isDesktop ? "Desktop App" : "Web";
  return <div className="topbar-user engine-status-control">
    <span className="local-engine-indicator" id="localEngineIndicator" data-state={visual} data-client={isDesktop ? "desktop" : "web"} title={`${modeLabel} · ${client.baseUrl}`}>
      <span className="local-engine-dot" /><span id="localEngineLabel">{visual === "reconnecting" ? "Đang kết nối lại" : labels[status]}</span>
    </span>
    {status !== "connected" && <button id="localEngineConnect" className="local-engine-action" disabled={busy} onClick={status === "authorization_required" || status === "permission_denied" ? connect : check}>{busy ? "Đang kết nối…" : status === "authorization_required" || status === "permission_denied" ? "Kết nối ReupAI" : "Thử lại"}</button>}
    {status === "connected" && <button id="localEngineRetry" className="local-engine-action engine-retry" title="Kiểm tra kết nối" aria-label="Kiểm tra kết nối" onClick={check}><Icon name="refresh" size={15} /></button>}
    {error && <span className="sr-only">{error.message}</span>}
  </div>;
}

function AccountAvatar({ identity, className = "" }) {
  const initial = (identity?.name || identity?.email || "R").slice(0, 1).toUpperCase();
  return <span className={`account-avatar ${className}`.trim()} aria-hidden="true">
    <span>{initial}</span>
    {identity?.avatarUrl && <img src={identity.avatarUrl} alt="" referrerPolicy="no-referrer" onError={(event) => { event.currentTarget.style.display = "none"; }} />}
  </span>;
}

function AccountSignOut({ menu = false }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function signOut() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      if (isSupabaseConfigured()) {
        const { error: authError } = await createClient().auth.signOut({ scope: "local" });
        if (authError) throw authError;
      }
      window.sessionStorage.removeItem("reupai:assistant-chat-v1");
      window.sessionStorage.removeItem("reupai:assistant-pending-source");
      window.location.replace("/app");
    } catch {
      setError("Không thể đăng xuất. Vui lòng thử lại.");
      setBusy(false);
    }
  }

  return <div className={`account-signout-wrap${menu ? " is-menu" : ""}`}>
    <button type="button" className={`account-signout${menu ? " account-menu-signout" : ""}`} onClick={signOut} disabled={busy} title="Đăng xuất tài khoản ReupAI">
      <Icon name="logout" size={17} /> {busy ? "Đang đăng xuất…" : "Đăng xuất"}
    </button>
    {error && <span className="account-signout-error" role="alert">{error}</span>}
  </div>;
}

function DesktopStatusPill({ collapsed }) {
  const { status, client, capabilities } = useEngine();
  const [info, setInfo] = useState(null);
  const supported = status === "connected" && Boolean(capabilities?.desktop_power_suite);

  useEffect(() => {
    if (!supported || !client) return;
    let active = true;
    const poll = async () => {
      try {
        const [hw, q] = await Promise.all([
          client.json("/api/desktop/telemetry", { cache: "no-store" }),
          client.json("/api/desktop/queue", { cache: "no-store" }),
        ]);
        if (!active) return;
        const gpu = hw?.gpu || {};
        const cpu = hw?.cpu || {};
        const mem = hw?.memory || {};
        const enc = hw?.readiness?.active_encoder || (hw?.readiness?.nvenc ? "h264_nvenc" : "libx264");
        const pending = (q?.counts?.running || 0) + (q?.counts?.queued || 0) + (q?.counts?.scheduled || 0);
        const shortGpu = gpu.name
          ? gpu.name.replace(/^NVIDIA\s+GeForce\s+/i, "").replace(/^AMD\s+Radeon\s+/i, "Radeon ").replace(/\s+Laptop\s+GPU$/i, "")
          : "";
        const shortCpu = cpu.short_name || `CPU ${hw?.cpu_cores || ""} nhân`;
        const topLabel = gpu.available
          ? `${shortGpu}${gpu.temperature_c > 0 ? ` · ${gpu.temperature_c}°C` : ""}`
          : `${shortCpu}`;
        const subParts = [];
        if (pending > 0) subParts.push(`Chờ ${pending}`);
        if (cpu.utilization_percent !== undefined) subParts.push(`CPU ${cpu.utilization_percent}%`);
        if (gpu.available && gpu.vram_total_mb > 0 && gpu.vram_used_mb > 0) {
          subParts.push(`VRAM ${(gpu.vram_used_mb / 1024).toFixed(1)}/${(gpu.vram_total_mb / 1024).toFixed(0)}GB`);
        } else if (mem.percent > 0) {
          subParts.push(`RAM ${mem.percent}%`);
        }
        subParts.push(enc === "h264_nvenc" ? "NVENC" : enc === "h264_qsv" ? "Intel QSV" : enc === "h264_amf" ? "AMD AMF" : "CPU");
        setInfo({
          label: topLabel,
          sub: subParts.join(" · "),
          hot: hw?.thermal_status === "throttle",
        });
      } catch {
        // ignore transient errors
      }
    };
    poll();
    const timer = setInterval(poll, 10000);
    return () => { active = false; clearInterval(timer); };
  }, [supported, client]);

  if (!supported || !info || collapsed) return null;
  return (
    <Link
      href="/settings"
      title="Mở Trung tâm điều khiển Desktop (GPU, Hàng đợi, Bộ nhớ)"
      style={{
        display: "flex",
        alignItems: "center",
        gap: "8px",
        margin: "4px 10px 6px",
        padding: "7px 10px",
        borderRadius: "8px 2px 8px 2px",
        border: `1px solid ${info.hot ? "rgb(251 191 36 / 40%)" : "rgb(239 68 68 / 34%)"}`,
        background: info.hot ? "rgb(251 191 36 / 10%)" : "linear-gradient(135deg, rgb(220 38 38 / 12%), rgb(17 17 20 / 90%))",
        color: "#f1f5f9",
        textDecoration: "none",
        fontSize: "11px",
        lineHeight: 1.3,
      }}
    >
      <span style={{ width: "7px", height: "7px", borderRadius: "999px", flexShrink: 0, background: info.hot ? "#fbbf24" : "#ef4444" }} />
      <span style={{ minWidth: 0, overflow: "hidden" }}>
        <strong style={{ display: "block", fontSize: "11px", fontWeight: 700, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", color: info.hot ? "#fde68a" : "#fecaca" }}>{info.label}</strong>
        <small style={{ display: "block", fontSize: "10px", color: "#94a3b8", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{info.sub}</small>
      </span>
    </Link>
  );
}

function DesktopStatusBar() {
  const { status, client, capabilities, version } = useEngine();
  const [snap, setSnap] = useState(null);
  const supported = status === "connected" && Boolean(capabilities?.desktop_power_suite);

  useEffect(() => {
    if (!supported || !client) return;
    let active = true;
    const poll = async () => {
      try {
        const [hw, q] = await Promise.all([
          client.json("/api/desktop/telemetry", { cache: "no-store" }),
          client.json("/api/desktop/queue", { cache: "no-store" }),
        ]);
        if (active) setSnap({ hw, q });
      } catch {}
    };
    poll();
    const timer = setInterval(poll, 8000);
    return () => { active = false; clearInterval(timer); };
  }, [supported, client]);

  if (!supported || !snap) return null;
  const gpu = snap.hw?.gpu || {};
  const cpu = snap.hw?.cpu || {};
  const mem = snap.hw?.memory || {};
  const counts = snap.q?.counts || {};
  const running = counts.running || 0;
  const queued = (counts.queued || 0) + (counts.scheduled || 0);
  const bgLabel = running > 0 ? `Đang chạy ${running}${queued ? ` · Chờ ${queued}` : ""}` : (queued > 0 ? `Chờ ${queued} video` : "Rảnh");
  const encLabel = snap.hw?.readiness?.active_encoder || (snap.hw?.readiness?.nvenc ? "h264_nvenc" : "libx264");
  const cpuShort = `${cpu.short_name || "CPU"} (${cpu.utilization_percent ?? 0}%)`;
  const gpuShort = gpu.available
    ? `${gpu.name.replace(/^NVIDIA\s+GeForce\s+/i, "").replace(/^AMD\s+Radeon\s+/i, "Radeon ").replace(/\s+Laptop\s+GPU$/i, "")}${gpu.temperature_c > 0 ? ` ${gpu.temperature_c}°C` : ""}${gpu.vram_total_mb > 0 && gpu.vram_used_mb > 0 ? ` · VRAM ${(gpu.vram_used_mb / 1024).toFixed(1)}/${(gpu.vram_total_mb / 1024).toFixed(0)}GB` : ""}`
    : "Chưa phát hiện GPU rời";

  return (
    <Link
      href={running > 0 || queued > 0 ? "/queue" : "/settings"}
      title={running > 0 || queued > 0 ? "Mở trang Hàng đợi xử lý" : "Mở Trung tâm điều khiển Desktop"}
      style={{
        position: "fixed",
        left: 0,
        right: 0,
        bottom: 0,
        zIndex: 40,
        height: "24px",
        padding: "0 14px",
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: "12px",
        background: "rgba(10, 10, 12, 0.94)",
        borderTop: "1px solid rgb(239 68 68 / 18%)",
        color: "#94a3b8",
        fontSize: "10.5px",
        fontVariantNumeric: "tabular-nums",
        textDecoration: "none",
        backdropFilter: "blur(8px)",
      }}
    >
      <span style={{ display: "inline-flex", alignItems: "center", gap: "10px", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
        <span style={{ display: "inline-flex", alignItems: "center", gap: "5px", color: running > 0 ? "#fcd34d" : "#fca5a5" }}>
          <i style={{ width: "6px", height: "6px", borderRadius: "999px", background: running > 0 ? "#fbbf24" : "#ef4444", display: "inline-block" }} />
          Việc nền: {bgLabel}
        </span>
        <span>Bộ mã hóa: <strong style={{ color: "#cbd5e1", fontWeight: 600 }}>{encLabel}</strong></span>
        <span>CPU: <strong style={{ color: "#cbd5e1", fontWeight: 600 }}>{cpuShort}</strong></span>
        <span>GPU: <strong style={{ color: "#cbd5e1", fontWeight: 600 }}>{gpuShort}</strong></span>
      </span>
      <span style={{ display: "inline-flex", alignItems: "center", gap: "12px", whiteSpace: "nowrap" }}>
        <span>ReupAI v{version || "0.2.78"}</span>
        {mem.total_mb > 0 && <span>RAM: {(mem.used_mb / 1024).toFixed(1)} / {(mem.total_mb / 1024).toFixed(1)} GB</span>}
      </span>
    </Link>
  );
}

function QueueToastHost({ pathname }) {
  const router = useRouter();
  const [toast, setToast] = useState(null);
  const timerRef = useRef(null);
  const pausedRef = useRef(false);

  const scheduleHide = () => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      if (!pausedRef.current) setToast(null);
    }, 9000);
  };

  useEffect(() => {
    const onQueueEvent = (event) => {
      const detail = event?.detail || {};
      if (!detail.showToast) return;
      const added = Number(detail.added || 1);
      const total = detail.totalQueued != null ? Number(detail.totalQueued) : null;
      const titleText = detail.message
        || (detail.title
          ? `Đã đẩy “${detail.title}” vào Hàng đợi`
          : `Đã đẩy ${added} video vào Hàng đợi`);
      const subText = total != null
        ? `Hiện có ${total} video trong hàng đợi · Chỉnh cấu hình hoặc để tự xử lý lần lượt.`
        : "Bạn có thể chuyển sang Hàng đợi để chỉnh chi tiết hoặc để tự động xử lý.";
      setToast({ id: detail.ts || Date.now(), title: titleText, sub: subText });
      scheduleHide();
    };
    window.addEventListener(QUEUE_EVENT_NAME, onQueueEvent);
    return () => {
      window.removeEventListener(QUEUE_EVENT_NAME, onQueueEvent);
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  useEffect(() => {
    if (pathname === "/queue") setToast(null);
  }, [pathname]);

  if (!toast) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      onMouseEnter={() => { pausedRef.current = true; }}
      onMouseLeave={() => { pausedRef.current = false; scheduleHide(); }}
      style={{
        position: "fixed",
        right: "18px",
        bottom: "36px",
        zIndex: 95,
        width: "min(390px, calc(100vw - 32px))",
        padding: "13px 15px",
        borderRadius: "12px 4px 12px 4px",
        border: "1px solid rgb(239 68 68 / 45%)",
        background: "linear-gradient(155deg, rgba(24, 15, 18, 0.97), rgba(12, 12, 16, 0.97))",
        boxShadow: "0 16px 40px rgba(0, 0, 0, 0.55)",
        color: "#f8fafc",
        backdropFilter: "blur(10px)",
        display: "flex",
        flexDirection: "column",
        gap: "10px",
      }}
    >
      <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: "10px" }}>
        <div style={{ minWidth: 0 }}>
          <div style={{ display: "flex", alignItems: "center", gap: "7px", marginBottom: "3px" }}>
            <span style={{ width: "8px", height: "8px", borderRadius: "999px", background: "#ef4444", flexShrink: 0 }} />
            <strong style={{ fontSize: "13px", color: "#fecaca", lineHeight: 1.35 }}>{toast.title}</strong>
          </div>
          <p style={{ margin: 0, fontSize: "11.5px", color: "#cbd5e1", lineHeight: 1.45 }}>{toast.sub}</p>
        </div>
        <button
          type="button"
          onClick={() => setToast(null)}
          aria-label="Đóng thông báo hàng đợi"
          style={{
            border: "none",
            background: "transparent",
            color: "#94a3b8",
            fontSize: "16px",
            lineHeight: 1,
            cursor: "pointer",
            padding: "2px 4px",
          }}
        >
          ×
        </button>
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
        <button
          type="button"
          className="btn primary"
          style={{ fontSize: "12px", minHeight: "30px", padding: "4px 12px" }}
          onClick={() => {
            setToast(null);
            router.push("/queue");
          }}
        >
          Chỉnh sửa &amp; Mở Hàng đợi →
        </button>
        <button
          type="button"
          className="btn"
          style={{ fontSize: "11.5px", minHeight: "30px", padding: "4px 10px" }}
          onClick={() => setToast(null)}
        >
          Ở lại trang này
        </button>
      </div>
    </div>
  );
}

export function AppShell({ children }) {
  const pathname = usePathname();
  const { isGuest, promptOpen, requestSignIn } = useGuestAccess();
  const { preview, status: engineStatus, client: engineClient, capabilities: engineCaps } = useEngine();
  const [queueBadgeCount, setQueueBadgeCount] = useState(0);
  useEffect(() => {
    if (preview || engineStatus !== "connected" || !engineClient || !engineCaps?.desktop_power_suite) {
      setQueueBadgeCount(0);
      return;
    }
    let active = true;
    const syncCount = async () => {
      try {
        const q = await engineClient.json("/api/desktop/queue", { cache: "no-store" });
        if (!active) return;
        const c = q?.counts || {};
        setQueueBadgeCount((c.running || 0) + (c.queued || 0) + (c.scheduled || 0));
      } catch {}
    };
    syncCount();
    const timer = setInterval(syncCount, 8000);
    const onQueueUpdated = () => { void syncCount(); };
    window.addEventListener(QUEUE_EVENT_NAME, onQueueUpdated);
    return () => {
      active = false;
      clearInterval(timer);
      window.removeEventListener(QUEUE_EVENT_NAME, onQueueUpdated);
    };
  }, [preview, engineStatus, engineClient, engineCaps]);
  const [title, subtitle] = pages[pathname] || ["ReupAI", "Video workspace"];
  const [identity, setIdentity] = useState(() => {
    try {
      const raw = window.sessionStorage.getItem("reupai:identity-cache-v1");
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed && Date.now() - (parsed.ts || 0) < 5 * 60 * 1000) return parsed.data || null;
    } catch {}
    return null;
  });
  const { account: billing } = useBilling();
  const [quickOpen, setQuickOpen] = useState(false);
  const { theme, toggleTheme } = useWorkspaceTheme();
  const [quickQuery, setQuickQuery] = useState("");
  const [accountOpen, setAccountOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const sidebarRef = useRef(null);
  const navToggleRef = useRef(null);
  const quickDialogRef = useRef(null);
  const quickTriggerRef = useRef(null);
  const accountMenuRef = useRef(null);
  const loginPromptRef = useRef(promptOpen);
  loginPromptRef.current = promptOpen;
  useEffect(() => {
    if (promptOpen) { setQuickOpen(false); setMobileNavOpen(false); setAccountOpen(false); }
  }, [promptOpen]);
  useEffect(() => {
    try { setCollapsed(window.localStorage.getItem("reupai:sidebar-collapsed") === "true"); } catch {}
  }, []);
  const toggleSidebar = () => setCollapsed((value) => {
    try { window.localStorage.setItem("reupai:sidebar-collapsed", String(!value)); } catch {}
    return !value;
  });
  useEffect(() => {
    if (promptOpen || (!mobileNavOpen && !quickOpen)) return;
    const region = quickOpen ? quickDialogRef.current : sidebarRef.current;
    const previousFocus = quickOpen ? quickTriggerRef.current : navToggleRef.current;
    const oldOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const focusable = () => Array.from(region?.querySelectorAll('a[href], button:not(:disabled), input:not(:disabled)') || []).filter((node) => node.getClientRects().length);
    focusable()[0]?.focus();
    const trapFocus = (event) => {
      if (event.key !== "Tab") return;
      const nodes = focusable();
      const first = nodes[0], last = nodes[nodes.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    };
    document.addEventListener("keydown", trapFocus);
    return () => {
      document.body.style.overflow = oldOverflow;
      document.removeEventListener("keydown", trapFocus);
      if (!loginPromptRef.current && previousFocus?.isConnected) previousFocus.focus();
    };
  }, [mobileNavOpen, quickOpen, promptOpen]);
  useEffect(() => {
    if (isGuest || !isSupabaseConfigured() || identity) return;
    let active = true;
    const supabase = createClient();
    supabase.auth.getUser().then(async ({ data: { user } }) => {
      if (!user || !active) return;
      const { data: profile } = await supabase.from("profiles").select("display_name,role").eq("id", user.id).maybeSingle();
      const nextIdentity = {
        email: user.email,
        name: profile?.display_name || user.user_metadata?.full_name || user.user_metadata?.name || user.email,
        role: profile?.role,
        avatarUrl: user.user_metadata?.avatar_url || user.user_metadata?.picture || "",
      };
      if (active) {
        setIdentity(nextIdentity);
        try {
          window.sessionStorage.setItem("reupai:identity-cache-v1", JSON.stringify({ ts: Date.now(), data: nextIdentity }));
        } catch {}
      }
    }).catch(() => {});
    return () => { active = false; };
  }, [isGuest]);
  useEffect(() => {
    const onKey = (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") { event.preventDefault(); setQuickOpen((open) => !open); }
      if (event.key === "Escape") { setQuickOpen(false); setAccountOpen(false); setMobileNavOpen(false); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  useEffect(() => {
    const closeMenu = (event) => {
      if (accountMenuRef.current && !accountMenuRef.current.contains(event.target)) setAccountOpen(false);
    };
    document.addEventListener("pointerdown", closeMenu);
    return () => document.removeEventListener("pointerdown", closeMenu);
  }, []);
  useEffect(() => { setAccountOpen(false); setMobileNavOpen(false); }, [pathname]);
  const quickLinks = [["/app", "Trang chủ"], ["/studio/auto-pipeline", "Tự động hóa 1 Chạm (Auto-Pipeline)"], ["/studio/templates", "Mẫu Video AI (Phân tích & Áp mẫu)"], ["/sources", "Nguồn video"], ["/queue", "Hàng đợi xử lý"], ["/discover", "Khám phá & Nguồn CC"], ["/studio/recap", "AI Review & Lịch 14 ngày"], ["/studio/thumbnail", "Thumbnail Studio"], ["/downloads", "Video đã tải"], ["/outputs", "Thành phẩm"], ["/history", "Lịch sử"], ["/profile", "Hồ sơ"], ["/plans", "Gói dịch vụ"], ["/settings", "Cài đặt"], ["/feedback", "Gửi phản hồi"]].filter(([, label]) => label.toLocaleLowerCase("vi-VN").includes(quickQuery.trim().toLocaleLowerCase("vi-VN")));
  return <><IconSprite />{!preview && <GeminiSetupRedirect />}<a className="workspace-skip" href="#workspace-main">Bỏ qua điều hướng</a><div className={`app-shell premium-workspace${pathname === "/app" ? " is-dashboard" : ""}${collapsed ? " is-collapsed" : ""}${mobileNavOpen ? " is-nav-open" : ""}`}>
    <PublicStarfield />
    {mobileNavOpen && <div className="sidebar-backdrop" aria-hidden="true" onClick={() => setMobileNavOpen(false)} />}
    <aside className="sidebar" id="workspace-sidebar" ref={sidebarRef} role={mobileNavOpen ? "dialog" : undefined} aria-modal={mobileNavOpen || undefined} aria-label="Điều hướng ReupAI">
      <button type="button" className="sidebar-mobile-close" onClick={() => setMobileNavOpen(false)} aria-label="Đóng điều hướng">×</button>
      <Link href="/app" className="brand" aria-label="ReupAI Dashboard"><span className="brand-mark"><img src="/images/reupai-logo.png" alt="" /></span><span className="brand-copy"><strong>ReupAI</strong><small>WORKSPACE</small></span></Link>
      <nav className="nav" aria-label="Điều hướng chính">{groups.map(([label, links]) => <div className="nav-group" key={label}><span className="nav-label">{label}</span>{links.map(([href, icon, text, id]) => <Link id={id} key={href} href={href} title={text} aria-label={text} onClick={() => setMobileNavOpen(false)} className={`nav-item ${pathname === href.split("?")[0] ? "active" : ""}`}><span className="nav-icon">{icon === "mail" ? <Icon name="mail" size={17} /> : <svg className="ui-icon" aria-hidden="true"><use href={`#ui-${icon}`} /></svg>}</span><span>{text}</span>{href === "/queue" && queueBadgeCount > 0 && <span style={{ marginLeft: "auto", padding: "1px 7px", borderRadius: "999px", fontSize: "10.5px", fontWeight: 700, background: "rgb(239 68 68 / 24%)", border: "1px solid rgb(239 68 68 / 55%)", color: "#fecaca", fontVariantNumeric: "tabular-nums" }}>{queueBadgeCount}</span>}</Link>)}{label === "TÀI KHOẢN" && identity?.role === "admin" && <Link className="nav-item" href="/admin/users"><span className="nav-icon"><Icon name="grid" size={17} /></span><span>Quản trị tài khoản</span></Link>}{label === "TÀI KHOẢN" && identity?.role === "admin" && <Link className={`nav-item ${pathname === "/admin/feedback" ? "active" : ""}`} href="/admin/feedback"><span className="nav-icon"><Icon name="mail" size={17} /></span><span>Phản hồi khách hàng</span></Link>}</div>)}</nav>
      <DesktopStatusPill collapsed={collapsed} />
      <button type="button" className="sidebar-collapse" onClick={toggleSidebar} aria-expanded={!collapsed} aria-label={collapsed ? "Mở rộng thanh điều hướng" : "Thu gọn thanh điều hướng"} title={collapsed ? "Mở rộng" : "Thu gọn"}><Icon name="panel" size={18} /><span>Thu gọn thanh bên</span></button>
      <div className="sidebar-user"><AccountAvatar identity={identity} className="avatar" /><div className="sidebar-user-info"><strong>{identity?.name || (isGuest ? "Khách" : "Tài khoản")}</strong><small>{identity?.email || (isGuest ? "Khám phá ReupAI" : "REUPAI WORKSPACE")}</small></div><Link className="logout-icon" href="/profile" title="Hồ sơ tài khoản"><Icon name="user" size={17} /></Link></div>
    </aside>
    <main className="main" id="workspace-main" tabIndex={-1}><header className="topbar"><div className="workspace-page-heading"><button type="button" className="sidebar-mobile-toggle" ref={navToggleRef} onClick={() => setMobileNavOpen(true)} aria-label="Mở điều hướng" aria-expanded={mobileNavOpen} aria-controls="workspace-sidebar"><Icon name="menu" size={20} /></button><div><span className="topbar-kicker">REUPAI <i /> VIDEO WORKSPACE</span><h1>{title}</h1><p>{subtitle}</p></div></div><div className="workspace-account-actions"><button type="button" className="theme-toggle-btn" onClick={toggleTheme} title={theme === "light" ? "Chuyển sang giao diện Tối" : "Chuyển sang giao diện Sáng"} aria-label={theme === "light" ? "Chuyển sang giao diện Tối" : "Chuyển sang giao diện Sáng"}><Icon name={theme === "light" ? "moon" : "sun"} size={14} /><span>{theme === "light" ? "Tối" : "Sáng"}</span></button><button type="button" className="quick-nav-trigger" ref={quickTriggerRef} onClick={() => setQuickOpen(true)}><Icon name="search" size={16} /><span>Tìm chức năng</span><kbd>Ctrl K</kbd></button><StatusControl />{billing?.plan && <Link href="/plans" className={`plan-status-badge plan-status-${billing.plan}`} title="Xem gói dịch vụ"><span aria-hidden="true">{billing.plan === "pro" ? "✦" : billing.plan === "admin" ? "♛" : "●"}</span>{billing.plan === "admin" ? "ADMIN" : billing.plan.toUpperCase()}</Link>}{isGuest ? <button className="workspace-guest-signin" type="button" onClick={() => requestSignIn()}><Icon name="user" size={16} />Đăng nhập</button> : <div className="account-menu-wrap" ref={accountMenuRef}><button type="button" className="topbar-avatar" title="Quản lý tài khoản" aria-label="Mở menu tài khoản" aria-expanded={accountOpen} onClick={() => setAccountOpen((open) => !open)}><AccountAvatar identity={identity} /></button>{accountOpen && <div className="account-menu" role="menu"><div className="account-menu-header"><AccountAvatar identity={identity} /><div><strong>{identity?.name || "Tài khoản ReupAI"}</strong><small>{identity?.email || "Đang tải thông tin…"}</small></div></div>{billing?.plan && <Link href="/plans" className={`account-plan-current plan-status-${billing.plan}`}><span>{billing.plan === "pro" ? "✦" : billing.plan === "admin" ? "♛" : "●"}</span><span><small>GÓI ĐANG DÙNG</small><strong>{billing.plan === "admin" ? "ReupAI Admin" : billing.plan === "pro" ? "ReupAI Pro" : "ReupAI Free"}</strong></span><Icon name="chevron" size={15} /></Link>}<div className="account-menu-links"><Link href="/profile" role="menuitem"><Icon name="user" size={17} /><span>Quản lý tài khoản</span></Link><Link href="/plans" role="menuitem"><Icon name="spark" size={17} /><span>Gói dịch vụ</span></Link><Link href="/settings" role="menuitem"><Icon name="settings" size={17} /><span>Cài đặt</span></Link><Link href="/help" role="menuitem"><Icon name="check" size={17} /><span>Trợ giúp</span></Link><Link href="/feedback" role="menuitem"><Icon name="mail" size={17} /><span>Gửi phản hồi</span></Link>{identity?.role === "admin" && <Link href="/admin/feedback" role="menuitem"><Icon name="mail" size={17} /><span>Phản hồi khách hàng</span></Link>}</div><AccountSignOut menu /></div>}</div>}</div></header>{!preview && <EngineUpdateNotice />}<section className="page-content">{children}<PublicFooter variant="workspace" /></section></main>
    {quickOpen && <div className="quick-nav-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setQuickOpen(false); }}><div className="quick-nav-dialog" ref={quickDialogRef} role="dialog" aria-modal="true" aria-label="Tìm chức năng"><input autoFocus placeholder="Tìm chức năng ReupAI…" value={quickQuery} onChange={(event) => setQuickQuery(event.target.value)} /><div>{quickLinks.length ? quickLinks.map(([href, label]) => <Link key={href} href={href} onClick={() => { setQuickOpen(false); setQuickQuery(""); }}>{label}<span>↗</span></Link>) : <p>Không tìm thấy chức năng.</p>}</div><small>Esc để đóng</small></div></div>}
    <QueueToastHost pathname={pathname} />
    <LazyCapCutEditorHost client={engineClient} />
    <DesktopStatusBar />
  </div></>;
}
