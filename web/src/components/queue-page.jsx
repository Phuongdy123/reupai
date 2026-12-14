"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useEngine } from "./engine-provider";
import { mountProductRuntime } from "../lib/product-runtime";
import { sendFeedback, useFeedback } from "./feedback-provider";
import { UnifiedPublishModal, useSocialConnections } from "./social-platforms";
import { useYoutubeConnection } from "./youtube-connection";
import { QUEUE_EVENT_NAME, notifyQueueChanged } from "../lib/queue-events";

const OutputEditor = dynamic(() => import("./output-editor").then((m) => m.OutputEditor), { ssr: false });

const MODE_LABELS = {
  subtitle: "Vietsub",
  voiceover: "Voice + Vietsub",
  both: "Vietsub + Voice",
};

function formatTime(ts) {
  if (!ts) return "";
  try {
    return new Date(Number(ts) * 1000).toLocaleTimeString("vi-VN", {
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

export function QueuePage() {
  const { status, error: connectionError, client, connect, check } = useEngine();
  const youtube = useYoutubeConnection();
  const social = useSocialConnections();
  const { beginWaiting, endWaiting } = useFeedback();

  const host = useRef(null);
  const [runtimeReady, setRuntimeReady] = useState(false);
  const [runtimeError, setRuntimeError] = useState("");
  const [retrySeed, setRetrySeed] = useState(0);

  const [queue, setQueue] = useState(null);
  const [loadingQueue, setLoadingQueue] = useState(false);
  const [busyAction, setBusyAction] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [scheduleTime, setScheduleTime] = useState("");
  const [sleepWhenDone, setSleepWhenDone] = useState(false);

  const [publishTarget, setPublishTarget] = useState(null);
  const [editor, setEditor] = useState(null);
  const [manualBatchActive, setManualBatchActive] = useState(false);

  const isConnected = status === "connected";

  const fetchQueue = useCallback(async ({ silent = false } = {}) => {
    if (!isConnected || !client) return null;
    if (!silent) setLoadingQueue(true);
    try {
      const data = await client.json("/api/desktop/queue", { cache: "no-store" });
      setQueue(data);
      return data;
    } catch (err) {
      if (!silent) setError(err?.message || "Không tải được danh sách hàng đợi.");
      return null;
    } finally {
      if (!silent) setLoadingQueue(false);
    }
  }, [client, isConnected]);

  // Listen for output editor & social publish triggers emitted by sources-runtime
  useEffect(() => {
    const onSocial = (event) => {
      if (event.detail?.video_id) setPublishTarget({ item: event.detail, platform: "facebook" });
    };
    const onPublish = (event) => {
      if (event.detail?.video_id) setPublishTarget({ item: event.detail });
    };
    const onEdit = (event) => {
      if (event.detail?.video_id) setEditor(event.detail);
    };
    const onBatchState = (event) => {
      setManualBatchActive(Boolean(event.detail?.running));
    };
    window.addEventListener("reupai:social-output", onSocial);
    window.addEventListener("reupai:publish-output", onPublish);
    window.addEventListener("reupai:edit-output", onEdit);
    window.addEventListener("reupai:batch-state", onBatchState);
    return () => {
      window.removeEventListener("reupai:social-output", onSocial);
      window.removeEventListener("reupai:publish-output", onPublish);
      window.removeEventListener("reupai:edit-output", onEdit);
      window.removeEventListener("reupai:batch-state", onBatchState);
    };
  }, []);

  // Poll queue + react immediately to queue-updated events
  useEffect(() => {
    if (!isConnected || !client) return;
    void fetchQueue();
    const timer = setInterval(() => {
      void fetchQueue({ silent: true });
    }, 3500);
    const onQueueUpdated = () => {
      void fetchQueue({ silent: true });
    };
    window.addEventListener(QUEUE_EVENT_NAME, onQueueUpdated);
    return () => {
      clearInterval(timer);
      window.removeEventListener(QUEUE_EVENT_NAME, onQueueUpdated);
    };
  }, [client, fetchQueue, isConnected]);

  // Mount full Sources processing runtime in Queue Mode
  useEffect(() => {
    if (!isConnected || !host.current) return;
    const element = host.current;
    let active = true;
    let dispose;
    const waitId = beginWaiting("Đang mở không gian xử lý Hàng đợi…");
    const finishWaiting = () => endWaiting(waitId);
    setRuntimeReady(false);
    setRuntimeError("");
    const onError = (event) => {
      const message = event.detail?.message || "Không thể hoàn tất thao tác trên Local Engine.";
      if (active) setRuntimeError(message);
      sendFeedback("error", message);
    };
    const onReady = () => {
      if (active) {
        finishWaiting();
        setRuntimeReady(true);
      }
    };
    element.addEventListener("product-runtime:error", onError);
    element.addEventListener("product-runtime:ready", onReady);
    Promise.all([
      import("../legacy/sources-markup"),
      import("../legacy/sources-runtime"),
    ])
      .then(([markupModule, runtimeModule]) => {
        if (!active) return;
        element.innerHTML = markupModule.sourcesMarkup;
        return mountProductRuntime(element, client, runtimeModule.startSourcesRuntime);
      })
      .then((cleanup) => {
        if (!cleanup) return;
        if (!active) cleanup();
        else dispose = cleanup;
      })
      .catch((requestError) => {
        const message = requestError?.message || "Không khởi tạo được trình xử lý Hàng đợi.";
        finishWaiting();
        if (active) setRuntimeError(message);
        sendFeedback("error", message);
      });
    return () => {
      active = false;
      finishWaiting();
      element.removeEventListener("product-runtime:error", onError);
      element.removeEventListener("product-runtime:ready", onReady);
      dispose?.();
      element.innerHTML = "";
    };
  }, [beginWaiting, client, endWaiting, isConnected, retrySeed]);

  // Hydrate mounted sources-runtime whenever queue items change
  useEffect(() => {
    if (!runtimeReady || !queue) return;
    document.dispatchEvent(
      new CustomEvent("reupai:queue-hydrate", {
        detail: {
          items: Array.isArray(queue.items) ? queue.items : [],
          paused: Boolean(queue.paused),
        },
      }),
    );
  }, [queue, runtimeReady]);

  const controlQueue = async (action, itemId = null, videoId = null) => {
    if (!client) return;
    setBusyAction(`${action}:${itemId || videoId || ""}`);
    setError("");
    setNotice("");
    try {
      const res = await client.json("/api/desktop/queue/control", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, item_id: itemId, video_id: videoId }),
      });
      setQueue(res);
      notifyQueueChanged();
      if (action === "pause") setNotice("Đã tạm dừng tự động xử lý hàng đợi sau video hiện tại.");
      else if (action === "resume") setNotice("Hàng đợi đang tự động xử lý lần lượt các video đang chờ.");
      else if (action === "stop_batch") setNotice("Đã ngừng xử lý hàng loạt và gửi lệnh dừng video đang chạy.");
      else if (action === "wipe") setNotice("Đã xóa sạch toàn bộ hàng đợi.");
      else if (action === "clear_done") setNotice("Đã dọn các mục lỗi / đã hủy / lịch sử vừa xong.");
      else if (action === "clear_all") setNotice("Đã xóa các video đang chờ khỏi hàng đợi.");
    } catch (err) {
      setError(err?.message || "Thao tác hàng đợi thất bại.");
    } finally {
      setBusyAction("");
    }
  };

  const wipeQueue = async () => {
    if (!client) return;
    const currentRunning = (queue?.items || []).find((it) => it.status === "running") || null;
    setBusyAction("wipe");
    setError("");
    setNotice("");
    try {
      window.dispatchEvent(new CustomEvent("reupai:queue-stop-batch"));
    } catch {}
    try {
      if (currentRunning?.video_id) {
        const channel = currentRunning.channel || "default";
        const mode = currentRunning.mode || "auto";
        const q = new URLSearchParams({ channel, mode });
        await client.json(`/api/jobs/${encodeURIComponent(currentRunning.video_id)}/stop?${q}`, { method: "POST" }).catch(() => {});
      }
      let nextSnapshot = null;
      try {
        nextSnapshot = await client.json("/api/desktop/queue/control", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "wipe" }),
        });
      } catch (err) {
        if (err?.status === 400) {
          for (const it of (queue?.items || [])) {
            await client.json("/api/desktop/queue/control", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ action: it.status === "running" ? "cancel" : "remove", item_id: it.id, video_id: it.video_id }),
            }).catch(() => {});
          }
          await client.json("/api/desktop/queue/control", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: "clear_all" }),
          }).catch(() => {});
          nextSnapshot = await client.json("/api/desktop/queue/control", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: "clear_done" }),
          }).catch(() => null);
        } else {
          throw err;
        }
      }
      if (nextSnapshot) setQueue(nextSnapshot);
      else await fetchQueue({ silent: true });
      notifyQueueChanged();
      setNotice("Đã xóa sạch toàn bộ hàng đợi.");
    } catch (err) {
      setError(err?.message || "Không thể xóa sạch hàng đợi.");
    } finally {
      setBusyAction("");
    }
  };

  const stopBatchQueue = async () => {
    if (!client) return;
    const currentRunning = (queue?.items || []).find((it) => it.status === "running") || null;
    setBusyAction("stop_batch");
    setError("");
    setNotice("");
    try {
      window.dispatchEvent(new CustomEvent("reupai:queue-stop-batch"));
    } catch {}
    try {
      let nextSnapshot = null;
      try {
        nextSnapshot = await client.json("/api/desktop/queue/control", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "stop_batch" }),
        });
      } catch (err) {
        if (err?.status === 400) {
          nextSnapshot = await client.json("/api/desktop/queue/control", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: "pause" }),
          });
          if (currentRunning?.id) {
            await client.json("/api/desktop/queue/control", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ action: "cancel", item_id: currentRunning.id, video_id: currentRunning.video_id }),
            }).catch(() => {});
          }
        } else {
          throw err;
        }
      }
      if (currentRunning?.video_id) {
        const channel = currentRunning.channel || "default";
        const mode = currentRunning.mode || "auto";
        const q = new URLSearchParams({ channel, mode });
        await client.json(`/api/jobs/${encodeURIComponent(currentRunning.video_id)}/stop?${q}`, { method: "POST" }).catch(() => {});
      }
      if (nextSnapshot) setQueue(nextSnapshot);
      else await fetchQueue({ silent: true });
      notifyQueueChanged();
      setNotice("Đã ngừng xử lý hàng loạt (tạm dừng hàng đợi & dừng tiến trình đang chạy).");
    } catch (err) {
      setError(err?.message || "Không thể ngừng xử lý hàng loạt.");
    } finally {
      setBusyAction("");
    }
  };

  const stopRunningItem = async (item) => {
    if (!client || !item?.video_id) return;
    setBusyAction(`stop:${item.id || item.video_id}`);
    setError("");
    setNotice("");
    try {
      const channel = item.channel || "default";
      const mode = item.mode || "auto";
      const query = new URLSearchParams({ channel, mode });
      await Promise.allSettled([
        client.json(`/api/jobs/${encodeURIComponent(item.video_id)}/stop?${query}`, { method: "POST" }),
        client.json("/api/desktop/queue/control", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "cancel", item_id: item.id, video_id: item.video_id }),
        }),
      ]);
      await fetchQueue({ silent: true });
      notifyQueueChanged();
      setNotice(`Đã gửi lệnh dừng xử lý cho "${item.title || item.video_id}".`);
    } catch (err) {
      setError(err?.message || "Không thể dừng tiến trình đang chạy.");
    } finally {
      setBusyAction("");
    }
  };

  const applySchedule = async () => {
    if (!client) return;
    setBusyAction("schedule");
    setError("");
    setNotice("");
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
      notifyQueueChanged();
      setNotice(
        scheduleTime
          ? `Đã hẹn hàng đợi tự chạy lúc ${scheduleTime}${sleepWhenDone ? " và tự Sleep máy khi xong" : ""}.`
          : sleepWhenDone
            ? "Đã bật tự Sleep máy khi xong hàng đợi."
            : "Đã xóa hẹn giờ — hàng đợi sẽ chạy ngay.",
      );
    } catch (err) {
      setError(err?.message || "Không áp dụng được lịch hẹn.");
    } finally {
      setBusyAction("");
    }
  };

  if (!isConnected) {
    const needsPermission = status === "authorization_required" || status === "permission_denied";
    const waiting = status === "checking" || status === "authorizing";
    const updateRequired = status === "update_required";
    const heading = waiting
      ? "Đang tìm Local Engine trên máy"
      : updateRequired
        ? "Cần cập nhật Local Engine"
        : needsPermission
          ? "Cần kết nối với Local Engine"
          : "Chưa kết nối được Local Engine";
    return (
      <section className="engine-connection-card" role="status" aria-live="polite">
        <div className="engine-connection-icon" aria-hidden="true">{waiting ? "◌" : "↗"}</div>
        <div className="engine-connection-content">
          <span className="engine-connection-kicker">HÀNG ĐỢI XỬ LÝ TRÊN MÁY</span>
          <h2>{heading}</h2>
          <p>Kết nối ReupAI Local Engine để xem danh sách video đang chờ, tùy chỉnh cấu hình đầy đủ và tự động xử lý lần lượt.</p>
          {connectionError && !waiting && status !== "disconnected" && (
            <small className="engine-connection-detail">{connectionError.message}</small>
          )}
          <div className="engine-connection-actions">
            <button className="btn primary" type="button" disabled={waiting} onClick={needsPermission ? connect : check}>
              {waiting ? "Đang kiểm tra…" : needsPermission ? "Kết nối ngay" : "Kiểm tra lại"}
            </button>
            <Link className="engine-connection-link" href="/local-engine">
              Tải phần mềm / Xem hướng dẫn <span aria-hidden="true">→</span>
            </Link>
          </div>
        </div>
      </section>
    );
  }

  const counts = queue?.counts || {};
  const items = queue?.items || [];
  const recentCompleted = queue?.recent_completed || [];
  const runningItem = items.find((it) => it.status === "running") || null;
  const pendingCount = (counts.queued || 0) + (counts.scheduled || 0);
  const failedOrCancelled = (counts.failed || 0) + (counts.cancelled || 0);

  return (
    <div className="native-sources-product" style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
      <style>{`
        .queue-runtime-host .source-panel,
        .queue-runtime-host .source-manager-panel,
        .queue-runtime-host .source-workspace-intro,
        .queue-runtime-host .bottom-pages,
        .queue-runtime-host .page-info {
          display: none !important;
        }
        .queue-runtime-host #processConfigDialog .process-config-preview {
          width: 100%; max-width: 100%; margin: 0;
        }
        .queue-runtime-host #processConfigDialog .process-config-showcase:not(.is-stage-expanded) .process-config-preview video {
          max-height: min(46vh, 520px); max-width: 100%; width: auto; height: auto; object-fit: contain;
        }
        .queue-runtime-host #processConfigPreviewEmpty {
          line-height: 1.6;
        }
      `}</style>

      {/* Top Queue Auto-Runner & Controls Panel */}
      <section className="panel" style={{ padding: "16px 18px" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "12px", flexWrap: "wrap", marginBottom: "12px" }}>
          <div>
            <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap", marginBottom: "4px" }}>
              <span style={{ display: "inline-block", padding: "2px 8px", borderRadius: "6px 2px 6px 2px", background: "rgb(220 38 38 / 18%)", border: "1px solid rgb(239 68 68 / 40%)", color: "#fca5a5", fontSize: "10.5px", fontWeight: 700 }}>
                TRANG HÀNG ĐỢI ĐỘC LẬP
              </span>
              <span style={{ fontSize: "11.5px", fontWeight: 600, color: queue?.paused ? "#fcd34d" : runningItem ? "#86efac" : "#cbd5e1" }}>
                {queue?.paused ? "⏸ Đang tạm dừng tự xử lý" : runningItem ? "● Đang tự động xử lý" : "● Sẵn sàng tự xử lý"}
              </span>
            </div>
            <p className="muted" style={{ margin: 0, fontSize: "12.5px" }}>
              Mỗi video trong hàng đợi có đủ tính năng <strong>Vietsub / Voice / Thiết lập AI / Làm sạch / Vùng mờ / SRT / Duyệt bản dịch</strong> như trang Nguồn video. Khi bạn xử lý xong hoặc chạy thủ công, video sẽ tự xóa khỏi hàng đợi.
            </p>
          </div>
          <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
            <button
              type="button"
              className={queue?.paused ? "btn primary" : "btn"}
              disabled={Boolean(busyAction)}
              onClick={() => controlQueue(queue?.paused ? "resume" : "pause")}
            >
              {queue?.paused ? "▶ Bắt đầu tự xử lý hàng đợi" : "⏸ Tạm dừng sau video này"}
            </button>
            {(runningItem || manualBatchActive || (!queue?.paused && pendingCount > 0)) && (
              <button
                type="button"
                className="btn"
                disabled={Boolean(busyAction)}
                onClick={stopBatchQueue}
                style={{
                  borderColor: "rgb(248 113 113 / 58%)",
                  background: "rgb(220 38 38 / 22%)",
                  color: "#fecaca",
                  fontWeight: 700,
                }}
                title="Dừng ngay video đang chạy và tạm dừng toàn bộ hàng đợi"
              >
                {busyAction === "stop_batch" ? "Đang ngừng…" : "⏹ Ngừng xử lý hàng loạt"}
              </button>
            )}
            <button type="button" className="btn" disabled={loadingQueue} onClick={() => fetchQueue()}>
              {loadingQueue ? "Đang tải…" : "Làm mới"}
            </button>
            <Link href="/sources" className="btn">+ Thêm từ Nguồn video</Link>
            <Link href="/discover" className="btn">+ Tìm từ Khám phá</Link>
          </div>
        </div>

        {/* Summary KPI Strip */}
        <div style={{ display: "flex", gap: "10px", flexWrap: "wrap", marginBottom: "12px" }}>
          {[
            ["Đang chạy tự động", counts.running || 0, "#4ade80"],
            ["Đang chờ xử lý", counts.queued || 0, "#fca5a5"],
            ["Đang hẹn giờ", counts.scheduled || 0, "#fcd34d"],
            ["Lỗi / Đã hủy", failedOrCancelled, "#f87171"],
            ["Vừa hoàn tất", recentCompleted.length, "#93c5fd"],
          ].map(([label, val, accent]) => (
            <div
              key={label}
              style={{
                padding: "8px 12px",
                borderRadius: "9px 3px 9px 3px",
                border: "1px solid rgb(255 255 255 / 9%)",
                background: "rgb(255 255 255 / 2.5%)",
                display: "flex",
                alignItems: "center",
                gap: "8px",
                fontSize: "12px",
              }}
            >
              <span className="muted">{label}:</span>
              <strong style={{ color: accent, fontSize: "14px", fontVariantNumeric: "tabular-nums" }}>{val}</strong>
            </div>
          ))}
        </div>

        {/* Scheduler & Bulk Cleanup Row */}
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "10px", flexWrap: "wrap", padding: "9px 12px", borderRadius: "9px 3px 9px 3px", border: "1px solid rgb(255 255 255 / 8%)", background: "rgb(255 255 255 / 2%)", fontSize: "12px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
            <label style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
              <span className="muted">Hẹn giờ tự chạy:</span>
              <input
                type="time"
                value={scheduleTime}
                onChange={(e) => setScheduleTime(e.target.value)}
                style={{ padding: "3px 8px", borderRadius: "6px 2px 6px 2px", border: "1px solid rgb(255 255 255 / 15%)", background: "#0b0b0e", color: "#f8fafc", fontSize: "12px" }}
              />
            </label>
            <label style={{ display: "inline-flex", alignItems: "center", gap: "6px", cursor: "pointer" }}>
              <input type="checkbox" checked={sleepWhenDone} onChange={(e) => setSleepWhenDone(e.target.checked)} />
              <span>Tự Sleep máy khi xong hết</span>
            </label>
            <button type="button" className="btn" style={{ minHeight: "28px", padding: "3px 10px", fontSize: "11.5px" }} disabled={busyAction === "schedule"} onClick={applySchedule}>
              Áp dụng lịch
            </button>
          </div>

          <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
            {(failedOrCancelled > 0 || recentCompleted.length > 0) && (
              <button type="button" className="btn" disabled={Boolean(busyAction)} style={{ minHeight: "28px", padding: "3px 10px", fontSize: "11.5px" }} onClick={() => controlQueue("clear_done")}>
                Dọn mục lỗi / vừa xong
              </button>
            )}
            {pendingCount > 0 && (
              <button
                type="button"
                className="btn"
                disabled={Boolean(busyAction)}
                style={{ minHeight: "28px", padding: "3px 10px", fontSize: "11.5px", borderColor: "rgb(239 68 68 / 40%)", color: "#fca5a5" }}
                onClick={() => controlQueue("clear_all")}
              >
                Xóa tất cả video chờ ({pendingCount})
              </button>
            )}
            {(items.length > 0 || recentCompleted.length > 0) && (
              <button
                type="button"
                className="btn"
                disabled={Boolean(busyAction)}
                style={{
                  minHeight: "28px",
                  padding: "3px 11px",
                  fontSize: "11.5px",
                  fontWeight: 700,
                  borderColor: "rgb(239 68 68 / 65%)",
                  background: "rgb(220 38 38 / 22%)",
                  color: "#fee2e2",
                }}
                onClick={wipeQueue}
                title="Dừng hết tiến trình và xóa sạch 100% toàn bộ video, lỗi và lịch sử khỏi hàng đợi"
              >
                {busyAction === "wipe" ? "Đang xóa…" : `Xóa sạch hàng đợi (${items.length})`}
              </button>
            )}
          </div>
        </div>

        {/* Currently Auto-Running Job Progress Card */}
        {runningItem && (
          <div style={{ marginTop: "12px", padding: "12px 14px", borderRadius: "10px 3px 10px 3px", border: "1px solid rgb(74 222 128 / 38%)", background: "linear-gradient(135deg, rgb(22 163 74 / 14%), rgb(17 17 20 / 92%))" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "10px", flexWrap: "wrap", marginBottom: "6px" }}>
              <div style={{ minWidth: 0 }}>
                <span style={{ fontSize: "10.5px", fontWeight: 700, color: "#86efac", letterSpacing: "0.04em" }}>ĐANG TỰ ĐỘNG XỬ LÝ</span>
                <div style={{ fontSize: "13.5px", fontWeight: 700, color: "#f8fafc", marginTop: "2px" }}>{runningItem.title}</div>
                <small className="muted">
                  {MODE_LABELS[runningItem.mode] || runningItem.mode} · Boost GPU {runningItem.effective_boost_level ?? runningItem.boost_level}%
                  {runningItem.stage ? ` · ${runningItem.stage}` : ""}
                </small>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: "10px", flexShrink: 0 }}>
                <strong style={{ fontSize: "18px", color: "#86efac", fontVariantNumeric: "tabular-nums" }}>
                  {Number(runningItem.progress || 0)}%
                </strong>
                <button
                  type="button"
                  className="btn"
                  disabled={Boolean(busyAction)}
                  onClick={() => stopRunningItem(runningItem)}
                  style={{
                    minHeight: "30px",
                    padding: "4px 11px",
                    fontSize: "12px",
                    fontWeight: 700,
                    borderColor: "rgb(248 113 113 / 55%)",
                    background: "rgb(220 38 38 / 22%)",
                    color: "#fecaca",
                  }}
                  title="Dừng riêng video đang chạy này (hàng đợi vẫn chuyển sang video tiếp theo)"
                >
                  {busyAction === `stop:${runningItem.id || runningItem.video_id}` ? "Đang dừng…" : "■ Dừng video này"}
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={Boolean(busyAction)}
                  onClick={stopBatchQueue}
                  style={{
                    minHeight: "30px",
                    padding: "4px 11px",
                    fontSize: "12px",
                    fontWeight: 700,
                    borderColor: "rgb(239 68 68 / 70%)",
                    background: "rgb(185 28 28 / 36%)",
                    color: "#fee2e2",
                  }}
                  title="Dừng ngay video đang chạy và tạm ngừng toàn bộ hàng đợi"
                >
                  {busyAction === "stop_batch" ? "Đang ngừng…" : "⏹ Ngừng hàng loạt"}
                </button>
              </div>
            </div>
            <div style={{ height: "6px", borderRadius: "999px", background: "rgb(255 255 255 / 10%)", overflow: "hidden" }}>
              <div style={{ width: `${Math.max(4, Math.min(100, Number(runningItem.progress || 0)))}%`, height: "100%", background: "linear-gradient(90deg, #22c55e, #4ade80)", transition: "width 0.35s ease" }} />
            </div>
            {queue?.throttle_note && (
              <p style={{ margin: "6px 0 0", fontSize: "11.5px", color: "#fcd34d" }}>{queue.throttle_note}</p>
            )}
          </div>
        )}

        {error && <p role="alert" style={{ color: "#fda4af", margin: "10px 0 0", fontSize: "12.5px" }}>{error}</p>}
        {runtimeError && (
          <div className="error-banner" role="alert" style={{ marginTop: "10px" }}>
            <span>{runtimeError}</span>
            <button className="btn secondary" onClick={() => setRetrySeed((v) => v + 1)}>Thử lại</button>
          </div>
        )}
        {notice && <p role="status" style={{ color: "#fca5a5", margin: "10px 0 0", fontSize: "12.5px" }}>{notice}</p>}
      </section>

      {/* Empty Queue Notice */}
      {items.length === 0 && runtimeReady && (
        <section className="panel" style={{ padding: "28px 20px", textAlign: "center" }}>
          <h3 style={{ margin: "0 0 6px", fontSize: "16px" }}>Hàng đợi đang trống</h3>
          <p className="muted" style={{ margin: "0 auto 14px", maxWidth: "520px", fontSize: "13px" }}>
            Bấm <strong>+ Hàng đợi</strong> ở trang Nguồn video, Khám phá, Studio hoặc trong hộp thoại Thiết lập video để xếp nhiều video vào đây.
          </p>
          <div style={{ display: "flex", gap: "8px", justifyContent: "center", flexWrap: "wrap" }}>
            <Link href="/sources" className="btn primary">Mở Nguồn video</Link>
            <Link href="/discover" className="btn">Mở Khám phá &amp; CC</Link>
            <Link href="/outputs" className="btn">Xem Thành phẩm</Link>
          </div>
        </section>
      )}

      {/* Full Sources-Level Video Cards + ProcessConfigDialog + Review Modal Host */}
      <div
        ref={host}
        className="source-runtime-host queue-runtime-host"
        data-product-runtime="queue"
        style={{ display: items.length === 0 && runtimeReady ? "none" : undefined }}
      />

      {/* Recently Auto-Completed Strip */}
      {recentCompleted.length > 0 && (
        <section className="panel" style={{ padding: "14px 18px" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", flexWrap: "wrap", marginBottom: "10px" }}>
            <div>
              <strong style={{ fontSize: "13.5px" }}>Vừa xử lý xong &amp; đã tự xóa khỏi hàng đợi ({recentCompleted.length})</strong>
              <p className="muted" style={{ margin: "2px 0 0", fontSize: "11.5px" }}>
                Các video dưới đây đã hoàn tất và được chuyển vào Thành phẩm.
              </p>
            </div>
            <Link href="/outputs" className="btn primary" style={{ fontSize: "12px", minHeight: "30px" }}>
              Mở trang Thành phẩm →
            </Link>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))", gap: "8px" }}>
            {recentCompleted.slice().reverse().map((done) => (
              <div
                key={`${done.id || done.video_id}_${done.finished_at || ""}`}
                style={{
                  padding: "9px 11px",
                  borderRadius: "8px 3px 8px 3px",
                  border: "1px solid rgb(74 222 128 / 22%)",
                  background: "rgb(255 255 255 / 2.5%)",
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: "8px",
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: "12.5px", fontWeight: 600, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                    {done.title || done.video_id}
                  </div>
                  <small className="muted">
                    ✓ {MODE_LABELS[done.mode] || done.mode}
                    {done.finished_at ? ` · ${formatTime(done.finished_at)}` : ""}
                  </small>
                </div>
                <Link href="/outputs" className="btn" style={{ fontSize: "11px", minHeight: "26px", padding: "2px 8px", flexShrink: 0 }}>
                  Xem
                </Link>
              </div>
            ))}
          </div>
        </section>
      )}

      {publishTarget && (
        <UnifiedPublishModal
          client={client}
          item={publishTarget.item}
          youtube={youtube}
          social={social}
          initialPlatform={publishTarget.platform}
          onClose={() => setPublishTarget(null)}
        />
      )}
      {editor && (
        <OutputEditor
          client={client}
          item={editor}
          onClose={() => setEditor(null)}
          onError={setError}
          onQueued={() => {
            setEditor(null);
            sendFeedback("success", "Đã vào hàng đợi xuất lại. Theo dõi ở Lịch sử hoặc Thành phẩm.");
          }}
        />
      )}
    </div>
  );
}
