"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

function formatBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n < 0) return "—";
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(2)} GB`;
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${n} B`;
}

const QUEUE_STATUS_LABEL = {
  queued: "Đang chờ",
  scheduled: "Hẹn giờ",
  running: "Đang chạy",
  completed: "Hoàn tất",
  failed: "Lỗi",
  cancelled: "Đã hủy",
};

export function DesktopControlCenter({ client, connected, supported }) {
  const [telemetry, setTelemetry] = useState(null);
  const [storage, setStorage] = useState(null);
  const [queue, setQueue] = useState(null);
  const [notifyEnabled, setNotifyEnabled] = useState(true);
  const [prefs, setPrefs] = useState({
    offline_mode: false,
    keep_running_in_background: true,
    autostart_background: false,
    prevent_sleep_while_busy: true,
    sleep_guard_active: false,
    offline_capabilities: null,
  });
  const [scheduleTime, setScheduleTime] = useState("");
  const [sleepWhenDone, setSleepWhenDone] = useState(false);
  const [busyAction, setBusyAction] = useState("");
  const [notice, setNotice] = useState("");

  const refreshAll = useCallback(async () => {
    if (!connected || !supported || !client) return;
    try {
      const [hw, st, q, nf] = await Promise.all([
        client.json("/api/desktop/telemetry", { cache: "no-store" }),
        client.json("/api/desktop/storage", { cache: "no-store" }),
        client.json("/api/desktop/queue", { cache: "no-store" }),
        client.json("/api/desktop/notifications", { cache: "no-store" }),
      ]);
      setTelemetry(hw);
      setStorage(st);
      setQueue(q);
      setNotifyEnabled(nf?.notifications_enabled !== false);
      setPrefs((prev) => ({
        ...prev,
        offline_mode: Boolean(nf?.offline_mode),
        keep_running_in_background: nf?.keep_running_in_background !== false,
        autostart_background: Boolean(nf?.autostart_background),
        prevent_sleep_while_busy: nf?.prevent_sleep_while_busy !== false,
        sleep_guard_active: Boolean(nf?.sleep_guard_active),
        offline_capabilities: nf?.offline_capabilities || prev.offline_capabilities,
      }));
    } catch {
      // ignore transient polling errors
    }
  }, [client, connected, supported]);

  useEffect(() => {
    if (!connected || !supported) return;
    refreshAll();
    const timer = setInterval(refreshAll, 5000);
    return () => clearInterval(timer);
  }, [connected, supported, refreshAll]);

  if (!supported) return null;

  const openFolder = async (target) => {
    setBusyAction(`open:${target}`);
    try {
      await client.json("/api/desktop/open-folder", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ target }),
      });
    } catch (err) {
      setNotice(err?.message || "Không mở được thư mục.");
    } finally {
      setBusyAction("");
    }
  };

  const runCleanup = async (scope) => {
    setBusyAction(`clean:${scope}`);
    setNotice("");
    try {
      const res = await client.json("/api/desktop/storage/cleanup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scope }),
      });
      if (res?.summary) setStorage(res.summary);
      setNotice(`Đã dọn ${res.deleted_files || 0} tệp · giải phóng ${formatBytes(res.reclaimed_bytes || 0)}.`);
    } catch (err) {
      setNotice(err?.message || "Dọn dẹp không thành công.");
    } finally {
      setBusyAction("");
    }
  };

  const updateRetention = async (days) => {
    try {
      const res = await client.json("/api/desktop/storage/policy", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ auto_clean_days: Number(days), auto_clean_on_startup: Number(days) > 0 }),
      });
      if (res?.policy) {
        setStorage((prev) => (prev ? { ...prev, policy: res.policy } : prev));
        setNotice(Number(days) > 0 ? `Tự động dọn rác cũ hơn ${days} ngày khi khởi động.` : "Đã tắt tự động dọn rác.");
      }
    } catch (err) {
      setNotice(err?.message || "Không lưu được chính sách bộ nhớ.");
    }
  };

  const controlQueue = async (action, itemId = null) => {
    setBusyAction(`queue:${action}:${itemId || ""}`);
    try {
      const res = await client.json("/api/desktop/queue/control", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, item_id: itemId }),
      });
      setQueue(res);
    } catch (err) {
      setNotice(err?.message || "Thao tác hàng đợi thất bại.");
    } finally {
      setBusyAction("");
    }
  };

  const applyQueueSchedule = async () => {
    setBusyAction("queue:schedule");
    try {
      const res = await client.json("/api/desktop/queue/schedule", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          schedule_time: scheduleTime || null,
          post_action: sleepWhenDone ? "sleep" : "none",
        }),
      });
      setQueue(res);
      setNotice(
        scheduleTime
          ? `Đã hẹn hàng đợi chạy lúc ${scheduleTime}${sleepWhenDone ? " và tự Sleep máy khi xong" : ""}.`
          : (sleepWhenDone ? "Đã bật tự Sleep máy khi xong hàng đợi." : "Đã xóa hẹn giờ — hàng đợi chạy ngay.")
      );
    } catch (err) {
      setNotice(err?.message || "Không cập nhật được lịch hẹn hàng đợi.");
    } finally {
      setBusyAction("");
    }
  };

  const toggleNotifications = async (nextVal, test = false) => {
    setBusyAction(test ? "notify:test" : "notify:toggle");
    try {
      const res = await client.json("/api/desktop/notifications", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ notifications_enabled: nextVal, test }),
      });
      setNotifyEnabled(res?.notifications_enabled !== false);
      if (test) setNotice("Đã gửi thông báo thử tới góc màn hình Windows.");
    } catch (err) {
      setNotice(err?.message || "Không cập nhật được cài đặt thông báo.");
    } finally {
      setBusyAction("");
    }
  };

  const updateDesktopPref = async (patch, successMessage = "") => {
    const key = Object.keys(patch || {})[0] || "pref";
    setBusyAction(`pref:${key}`);
    setNotice("");
    try {
      let res;
      try {
        res = await client.json("/api/desktop/preferences", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(patch),
        });
      } catch (err) {
        if (err?.status === 404) {
          throw new Error("Hãy cập nhật hoặc khởi động lại Local Engine bản mới để dùng Chế độ Offline & Chạy nền.");
        }
        throw err;
      }
      setNotifyEnabled(res?.notifications_enabled !== false);
      setPrefs({
        offline_mode: Boolean(res?.offline_mode),
        keep_running_in_background: res?.keep_running_in_background !== false,
        autostart_background: Boolean(res?.autostart_background),
        prevent_sleep_while_busy: res?.prevent_sleep_while_busy !== false,
        sleep_guard_active: Boolean(res?.sleep_guard_active),
        offline_capabilities: res?.offline_capabilities || null,
      });
      if (successMessage) setNotice(successMessage);
    } catch (err) {
      setNotice(err?.message || "Không cập nhật được cấu hình chạy nền / Offline.");
    } finally {
      setBusyAction("");
    }
  };

  const gpu = telemetry?.gpu;
  const mem = telemetry?.memory;
  const readiness = telemetry?.readiness || {};
  const counts = queue?.counts || {};
  const queueItems = queue?.items || [];

  return (
    <section className="panel" style={{ gridColumn: "1 / -1" }}>
      <div className="panel-head">
        <div>
          <h2>Trung tâm điều khiển Desktop</h2>
          <p>Giám sát GPU/VRAM thời gian thực, hàng đợi hàng loạt tự điều tiết, dọn ổ đĩa &amp; thông báo Windows.</p>
        </div>
        <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
          <button className="btn" type="button" onClick={() => openFolder("output")} disabled={!connected || busyAction === "open:output"}>
            Mở thư mục thành phẩm
          </button>
          <button className="btn" type="button" onClick={() => openFolder("downloads")} disabled={!connected || busyAction === "open:downloads"}>
            Mở thư mục tải về
          </button>
        </div>
      </div>

      {notice && <p className="muted" role="status" style={{ marginBottom: "10px", color: "#fca5a5" }}>{notice}</p>}

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(290px, 1fr))", gap: "12px" }}>
        {/* 1. Hardware Telemetry & Readiness */}
        <div style={{ padding: "12px 14px", borderRadius: "10px 3px 10px 3px", border: "1px solid rgb(255 255 255 / 9%)", background: "#111114" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "8px" }}>
            <strong style={{ fontSize: "13px" }}>Hiệu năng GPU &amp; Phần cứng</strong>
            <span className="setting-status">
              {telemetry?.thermal_status === "throttle" ? "Đang tự hạ nhiệt" : telemetry?.thermal_status === "warm" ? "Hơi nóng" : "Tối ưu"}
            </span>
          </div>
          {telemetry?.cpu?.name && (
            <div className="setting-row">
              <span>CPU ({telemetry.cpu.cores || telemetry.cpu_cores} nhân)</span>
              <strong>{telemetry.cpu.short_name || telemetry.cpu.name} · {telemetry.cpu.utilization_percent ?? 0}%</strong>
            </div>
          )}
          {gpu?.available ? (
            <>
              <div className="setting-row"><span>Card đồ họa ({String(gpu.vendor || "GPU").toUpperCase()})</span><strong>{gpu.name}</strong></div>
              {gpu.vram_total_mb > 0 && (
                <div className="setting-row"><span>VRAM đang dùng</span><strong>{(gpu.vram_used_mb / 1024).toFixed(1)} / {(gpu.vram_total_mb / 1024).toFixed(1)} GB ({gpu.vram_percent}%)</strong></div>
              )}
              {gpu.temperature_c > 0 && (
                <div className="setting-row"><span>Tải GPU · Nhiệt độ</span><strong>{gpu.utilization_percent}% · {gpu.temperature_c}°C</strong></div>
              )}
            </>
          ) : (
            <div className="setting-row"><span>GPU rời</span><strong>Đang chạy bằng CPU / đồ họa tích hợp</strong></div>
          )}
          <div className="setting-row"><span>RAM hệ thống</span><strong>{mem?.total_mb ? `${(mem.used_mb / 1024).toFixed(1)} / ${(mem.total_mb / 1024).toFixed(1)} GB (${mem.percent}%)` : "—"}</strong></div>
          <div className="setting-row"><span>Bộ mã hóa ưu tiên</span><strong style={{ color: "#fca5a5" }}>{readiness.active_encoder || "libx264"}</strong></div>
          <div className="setting-row"><span>Boost GPU khuyên dùng</span><strong style={{ color: "#fca5a5" }}>{telemetry ? `${telemetry.recommended_boost_level}%` : "—"}</strong></div>
          <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", marginTop: "10px" }}>
            {[
              ["CUDA", readiness.cuda_ort],
              ["NVENC", readiness.nvenc],
              ["Intel QSV", readiness.qsv],
              ["AMD AMF", readiness.amf],
              ["DirectML", readiness.directml_ort],
              ["FFmpeg", readiness.ffmpeg],
              ["LaMa AI HD", readiness.lama_model],
              ["MI-GAN", readiness.migan_model],
            ].map(([label, ok]) => (
              <span
                key={label}
                style={{
                  fontSize: "11px",
                  fontWeight: 600,
                  padding: "2px 8px",
                  borderRadius: "6px 2px 6px 2px",
                  border: `1px solid ${ok ? "rgb(239 68 68 / 42%)" : "rgb(255 255 255 / 12%)"}`,
                  background: ok ? "rgb(220 38 38 / 15%)" : "rgb(255 255 255 / 4%)",
                  color: ok ? "#fecaca" : "#94a3b8",
                }}
              >
                {ok ? "✓" : "•"} {label}
              </span>
            ))}
          </div>
        </div>

        {/* 2. Storage Manager */}
        <div style={{ padding: "12px 14px", borderRadius: "10px 3px 10px 3px", border: "1px solid rgb(255 255 255 / 9%)", background: "#111114" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "8px" }}>
            <strong style={{ fontSize: "13px" }}>Bộ nhớ &amp; Dọn dẹp ổ đĩa</strong>
            <span className="setting-status">Trống {formatBytes(storage?.disk?.free_bytes)}</span>
          </div>
          <div className="setting-row"><span>Video nguồn đã tải</span><strong>{formatBytes(storage?.downloads?.bytes)} ({storage?.downloads?.files || 0} tệp)</strong></div>
          <div className="setting-row"><span>Video thành phẩm</span><strong>{formatBytes(storage?.outputs?.bytes)} ({storage?.outputs?.files || 0} tệp)</strong></div>
          <div className="setting-row"><span>File tạm &amp; Checkpoint</span><strong>{formatBytes(storage?.temp?.bytes)} ({storage?.temp?.files || 0} tệp)</strong></div>
          <div className="setting-row">
            <span>Tự dọn rác khi mở app</span>
            <select
              value={String(storage?.policy?.auto_clean_days ?? 7)}
              onChange={(e) => updateRetention(e.target.value)}
              disabled={!connected}
              style={{ maxWidth: "130px", padding: "3px 8px", borderRadius: "6px" }}
            >
              <option value="0">Tắt</option>
              <option value="3">Sau 3 ngày</option>
              <option value="7">Sau 7 ngày</option>
              <option value="14">Sau 14 ngày</option>
              <option value="30">Sau 30 ngày</option>
            </select>
          </div>
          <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", marginTop: "10px" }}>
            <button className="btn" type="button" onClick={() => runCleanup("temp")} disabled={!connected || busyAction === "clean:temp"}>
              {busyAction === "clean:temp" ? "Đang dọn…" : "Dọn file tạm"}
            </button>
            <button className="btn" type="button" onClick={() => runCleanup("done_sources")} disabled={!connected || busyAction === "clean:done_sources"}>
              {busyAction === "clean:done_sources" ? "Đang xóa…" : "Xóa nguồn đã xuất xong"}
            </button>
          </div>
        </div>

        {/* 3. Batch Queue & Auto-Throttle */}
        <div style={{ padding: "12px 14px", borderRadius: "10px 3px 10px 3px", border: "1px solid rgb(255 255 255 / 9%)", background: "#111114" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", marginBottom: "8px", flexWrap: "wrap" }}>
            <strong style={{ fontSize: "13px" }}>Hàng đợi hàng loạt &amp; Hẹn giờ</strong>
            <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
              <span className="setting-status">{queue?.paused ? "Đang tạm dừng" : counts.running ? "Đang xử lý" : "Sẵn sàng"}</span>
              <Link href="/queue" className="btn primary" style={{ fontSize: "11px", minHeight: "24px", padding: "2px 8px" }}>
                Mở trang Hàng đợi →
              </Link>
            </div>
          </div>
          <div className="setting-row">
            <span>Trạng thái</span>
            <strong>Chạy {counts.running || 0} · Chờ {counts.queued || 0} · Hẹn {counts.scheduled || 0} · Xong {counts.completed || 0}</strong>
          </div>
          {queue?.throttle_note && <p className="muted" style={{ color: "#fcd34d", fontSize: "11.5px", margin: "4px 0" }}>{queue.throttle_note}</p>}
          <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", margin: "8px 0" }}>
            <button className="btn" type="button" onClick={() => controlQueue(queue?.paused ? "resume" : "pause")} disabled={!connected}>
              {queue?.paused ? "Tiếp tục hàng đợi" : "Tạm dừng hàng đợi"}
            </button>
            <button className="btn" type="button" onClick={() => controlQueue("clear_done")} disabled={!connected}>
              Xóa mục đã xong
            </button>
          </div>
          <div style={{ display: "flex", gap: "6px", alignItems: "center", flexWrap: "wrap", padding: "7px 8px", borderRadius: "8px 2px 8px 2px", border: "1px solid rgb(255 255 255 / 8%)", background: "rgb(255 255 255 / 2%)", marginBottom: "8px", fontSize: "11.5px" }}>
            <label style={{ display: "inline-flex", alignItems: "center", gap: "5px" }}>
              <span>Hẹn giờ:</span>
              <input type="time" value={scheduleTime} onChange={(e) => setScheduleTime(e.target.value)} style={{ padding: "2px 6px", borderRadius: "6px 2px 6px 2px", border: "1px solid rgb(255 255 255 / 14%)", background: "#0b0b0d", color: "#f8fafc", fontSize: "11.5px" }} />
            </label>
            <label style={{ display: "inline-flex", alignItems: "center", gap: "5px", cursor: "pointer" }}>
              <input type="checkbox" checked={sleepWhenDone} onChange={(e) => setSleepWhenDone(e.target.checked)} />
              <span>Sleep khi xong</span>
            </label>
            <button className="btn" type="button" style={{ padding: "3px 9px", fontSize: "11px" }} onClick={applyQueueSchedule} disabled={!connected || busyAction === "queue:schedule"}>
              Áp dụng lịch
            </button>
          </div>
          {queueItems.length === 0 ? (
            <p className="muted" style={{ fontSize: "12px", margin: "6px 0 0" }}>
              Chưa có video trong hàng đợi. Trong cửa sổ Thiết lập video, bấm <strong>Thêm hàng đợi</strong> để xếp nối tiếp nhiều video.
            </p>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: "6px", maxHeight: "150px", overflowY: "auto", marginTop: "6px" }}>
              {queueItems.slice().reverse().slice(0, 8).map((item) => (
                <div key={item.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", padding: "6px 8px", borderRadius: "7px 2px 7px 2px", background: "rgb(255 255 255 / 3%)", fontSize: "11.5px" }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 600, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", maxWidth: "180px" }}>{item.title}</div>
                    <small className="muted">
                      {QUEUE_STATUS_LABEL[item.status] || item.status} · Boost {item.effective_boost_level ?? item.boost_level}%
                      {item.schedule_time ? ` · Hẹn ${item.schedule_time}` : ""}
                      {item.post_action === "sleep" ? " · Sleep khi xong" : ""}
                    </small>
                  </div>
                  <div style={{ display: "flex", gap: "4px" }}>
                    {item.status === "scheduled" && (
                      <button className="btn" type="button" style={{ padding: "2px 7px", fontSize: "11px" }} onClick={() => controlQueue("run_now", item.id)}>Chạy ngay</button>
                    )}
                    {["failed", "cancelled"].includes(item.status) && (
                      <button className="btn" type="button" style={{ padding: "2px 7px", fontSize: "11px" }} onClick={() => controlQueue("retry", item.id)}>Thử lại</button>
                    )}
                    {["queued", "scheduled"].includes(item.status) && (
                      <button className="btn" type="button" style={{ padding: "2px 7px", fontSize: "11px" }} onClick={() => controlQueue("cancel", item.id)}>Hủy</button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* 4. Offline Mode, Background Runner, Tray & Crash Recovery */}
        <div style={{ padding: "12px 14px", borderRadius: "10px 3px 10px 3px", border: "1px solid rgb(255 255 255 / 9%)", background: "#111114" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", marginBottom: "8px", flexWrap: "wrap" }}>
            <strong style={{ fontSize: "13px" }}>Chế độ Offline &amp; Giữ chạy nền</strong>
            <span className="setting-status">
              {prefs.sleep_guard_active ? "Đang giữ máy thức" : prefs.keep_running_in_background ? "Đang chạy nền" : "Đang bảo vệ"}
            </span>
          </div>
          <div className="setting-row">
            <span>Chế độ Offline (100% AI cục bộ)</span>
            <label style={{ display: "inline-flex", alignItems: "center", gap: "6px", cursor: "pointer" }}>
              <input
                type="checkbox"
                checked={prefs.offline_mode}
                onChange={(e) =>
                  updateDesktopPref(
                    { offline_mode: e.target.checked },
                    e.target.checked
                      ? "Đã bật Chế độ Offline: dùng Whisper, VieNeu-TTS ONNX & dịch cục bộ không cần cloud."
                      : "Đã tắt Chế độ Offline: khôi phục dịch & giọng nói kết hợp Cloud.",
                  )
                }
                disabled={!connected || busyAction === "pref:offline_mode"}
              />
              <strong style={{ color: prefs.offline_mode ? "#fca5a5" : undefined }}>
                {prefs.offline_mode ? "Đang bật" : "Đang tắt"}
              </strong>
            </label>
          </div>
          <div className="setting-row">
            <span>Giữ chạy nền dưới khay đồng hồ</span>
            <label style={{ display: "inline-flex", alignItems: "center", gap: "6px", cursor: "pointer" }}>
              <input
                type="checkbox"
                checked={prefs.keep_running_in_background}
                onChange={(e) => updateDesktopPref({ keep_running_in_background: e.target.checked })}
                disabled={!connected || busyAction === "pref:keep_running_in_background"}
              />
              <strong>{prefs.keep_running_in_background ? "Bật (Khay hệ thống)" : "Tắt"}</strong>
            </label>
          </div>
          <div className="setting-row">
            <span>Tự chạy ngầm cùng Windows</span>
            <label style={{ display: "inline-flex", alignItems: "center", gap: "6px", cursor: "pointer" }}>
              <input
                type="checkbox"
                checked={prefs.autostart_background}
                onChange={(e) =>
                  updateDesktopPref(
                    { autostart_background: e.target.checked },
                    e.target.checked
                      ? "Đã đăng ký tự khởi động ẩn dưới khay đồng hồ khi mở Windows."
                      : "Đã tắt tự khởi động ngầm cùng Windows.",
                  )
                }
                disabled={!connected || busyAction === "pref:autostart_background"}
              />
              <strong>{prefs.autostart_background ? "Đang bật" : "Đang tắt"}</strong>
            </label>
          </div>
          <div className="setting-row">
            <span>Chống Windows ngủ khi đang chạy</span>
            <label style={{ display: "inline-flex", alignItems: "center", gap: "6px", cursor: "pointer" }}>
              <input
                type="checkbox"
                checked={prefs.prevent_sleep_while_busy}
                onChange={(e) => updateDesktopPref({ prevent_sleep_while_busy: e.target.checked })}
                disabled={!connected || busyAction === "pref:prevent_sleep_while_busy"}
              />
              <strong>{prefs.prevent_sleep_while_busy ? "Bật (Keep-Awake)" : "Tắt"}</strong>
            </label>
          </div>
          <div className="setting-row">
            <span>Thông báo Windows khi xong</span>
            <label style={{ display: "inline-flex", alignItems: "center", gap: "6px", cursor: "pointer" }}>
              <input type="checkbox" checked={notifyEnabled} onChange={(e) => toggleNotifications(e.target.checked, false)} disabled={!connected} />
              <strong>{notifyEnabled ? "Đang bật" : "Đang tắt"}</strong>
            </label>
          </div>
          {prefs.offline_capabilities && (
            <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", marginTop: "8px" }}>
              {[
                ["Whisper STT", prefs.offline_capabilities.whisper_stt],
                ["OCR", prefs.offline_capabilities.ocr],
                ["VieNeu-TTS ONNX", prefs.offline_capabilities.vietnamese_tts],
                ["Xóa chữ AI", prefs.offline_capabilities.inpainting],
                ["NLLB Offline", prefs.offline_capabilities.nllb_cached],
              ].map(([label, ok]) => (
                <span
                  key={label}
                  style={{
                    fontSize: "10.5px",
                    fontWeight: 600,
                    padding: "2px 7px",
                    borderRadius: "6px 2px 6px 2px",
                    border: `1px solid ${ok ? "rgb(239 68 68 / 42%)" : "rgb(255 255 255 / 12%)"}`,
                    background: ok ? "rgb(220 38 38 / 15%)" : "rgb(255 255 255 / 4%)",
                    color: ok ? "#fecaca" : "#94a3b8",
                  }}
                >
                  {ok ? "✓" : "•"} {label}
                </span>
              ))}
            </div>
          )}
          <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", marginTop: "10px" }}>
            <button className="btn" type="button" onClick={() => toggleNotifications(notifyEnabled, true)} disabled={!connected || busyAction === "notify:test"}>
              Gửi thông báo thử
            </button>
            <a className="btn" href="http://127.0.0.1:17888/offline" target="_blank" rel="noopener noreferrer">
              Mở Studio Offline →
            </a>
          </div>
        </div>
      </div>
    </section>
  );
}
