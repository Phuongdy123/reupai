"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useEngine } from "./engine-provider";

const STEP_LABELS = [
  "1. Nạp nguồn / Series",
  "2. Tải · Xóa chữ · Dịch · Voice",
  "3. Cắt khung & Thumbnail",
  "4. Viết SEO & Hashtag",
  "5. Hẹn đăng đa nền tảng",
];

export function AutoPipelinePage() {
  const router = useRouter();
  const { status, client } = useEngine();
  const connected = status === "connected";

  const [tab, setTab] = useState("pipeline");
  useEffect(() => {
    const openVoiceTab = () => {
      if (window.location.hash === "#voice") setTab("voice");
    };
    openVoiceTab();
    window.addEventListener("hashchange", openVoiceTab);
    return () => window.removeEventListener("hashchange", openVoiceTab);
  }, []);
  const [savedSources, setSavedSources] = useState([]);
  const [savedSeries, setSavedSeries] = useState([]);
  const [targetKind, setTargetKind] = useState("source");
  const [selectedSourceId, setSelectedSourceId] = useState("");
  const [selectedSeriesName, setSelectedSeriesName] = useState("");
  const [maxVideos, setMaxVideos] = useState(1);
  const [onlyUnprocessed, setOnlyUnprocessed] = useState(true);
  const [mode, setMode] = useState("voice");
  const [blurMode, setBlurMode] = useState("inpaint");
  const [boostLevel, setBoostLevel] = useState(50);
  const [aspectRatio, setAspectRatio] = useState("");
  const [voice, setVoice] = useState("Trúc Ly");
  const [scheduleTime, setScheduleTime] = useState("");
  const [platforms, setPlatforms] = useState(["youtube", "tiktok", "facebook"]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [activeRun, setActiveRun] = useState(null);
  const [runs, setRuns] = useState([]);
  const [videoUrl, setVideoUrl] = useState("");
  const [downloadUrl, setDownloadUrl] = useState("");
  const [thumbUrl, setThumbUrl] = useState("");

  // Voice Cloning 10s state
  const [customVoices, setCustomVoices] = useState([]);
  const [cloneName, setCloneName] = useState("");
  const [cloneRefText, setCloneRefText] = useState("");
  const [cloneFile, setCloneFile] = useState(null);
  const [cloneBusy, setCloneBusy] = useState(false);

  const loadData = useCallback(async () => {
    if (!connected || !client) return;
    try {
      const [t, r, v] = await Promise.all([
        client.json("/api/studio/auto-pipeline/targets", { cache: "no-store" }),
        client.json("/api/studio/auto-pipeline/list", { cache: "no-store" }),
        client.json("/api/voices/custom", { cache: "no-store" }),
      ]);
      const srcs = t?.sources || [];
      const sers = t?.series || [];
      setSavedSources(srcs);
      setSavedSeries(sers);
      if (!selectedSourceId && srcs.length > 0) setSelectedSourceId(String(srcs[0].id));
      if (!selectedSeriesName && sers.length > 0) setSelectedSeriesName(sers[0].name);
      setRuns(r?.runs || []);
      setCustomVoices(v?.voices || []);
    } catch {}
  }, [connected, client, selectedSourceId, selectedSeriesName]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const togglePlatform = (p) => {
    setPlatforms((prev) => (prev.includes(p) ? prev.filter((x) => x !== p) : [...prev, p]));
  };

  const resolveMedia = async (runObj) => {
    if (!client || !runObj) return;
    setVideoUrl("");
    setDownloadUrl("");
    setThumbUrl("");
    try {
      if (runObj.video?.relative_path) {
        const [st, dl] = await Promise.all([
          client.json("/api/media/tickets", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ path: `/api/files/${runObj.video.relative_path}`, filename: runObj.video.filename || "output.mp4", download: "0" }),
          }),
          client.json("/api/media/tickets", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ path: `/api/files/${runObj.video.relative_path}`, filename: runObj.video.filename || "output.mp4", download: "1" }),
          }),
        ]);
        if (st?.url) setVideoUrl(`${client.baseUrl}${st.url}`);
        if (dl?.url) setDownloadUrl(`${client.baseUrl}${dl.url}`);
      }
      if (runObj.thumbnail?.relative_path) {
        const th = await client.json("/api/media/tickets", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ path: `/api/files/${runObj.thumbnail.relative_path}`, filename: runObj.thumbnail.filename || "thumbnail.jpg", download: "0" }),
        });
        if (th?.url) setThumbUrl(`${client.baseUrl}${th.url}`);
      }
    } catch {}
  };

  const launchAutoPipeline = async (e) => {
    e.preventDefault();
    if (!connected || !client) {
      setError("Hãy kết nối Local Engine trước khi chạy Tự động hóa 1 Chạm.");
      return;
    }
    const chosenSource = savedSources.find((s) => String(s.id) === String(selectedSourceId));
    const targetLabel = targetKind === "series"
      ? (selectedSeriesName || "Series đã lưu")
      : (chosenSource?.name || "Nguồn video đã lưu");
    if (targetKind === "source" && !selectedSourceId && savedSources.length > 0) {
      setError("Hãy chọn 1 Nguồn video đã lưu.");
      return;
    }
    if (targetKind === "series" && !selectedSeriesName) {
      setError("Hãy chọn 1 Series đã lưu.");
      return;
    }

    setError("");
    setNotice("");
    setVideoUrl("");
    setDownloadUrl("");
    setThumbUrl("");
    try {
      const started = await client.json("/api/studio/auto-pipeline/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          target_kind: targetKind,
          source_id: targetKind === "source" && selectedSourceId ? Number(selectedSourceId) : null,
          series_name: targetKind === "series" ? selectedSeriesName : null,
          target_label: targetLabel,
          max_videos: maxVideos,
          only_unprocessed: onlyUnprocessed,
          mode,
          blur_mode: blurMode,
          auto_brand_blur: true,
          gpu_boost_level: boostLevel,
          aspect_ratio: aspectRatio || null,
          voice,
          platforms,
          schedule_time: scheduleTime || null,
        }),
      });
      setActiveRun(started);
      const runId = started.run_id;
      for (let i = 0; i < 1800; i += 1) {
        await new Promise((r) => setTimeout(r, 2000));
        const st = await client.json(`/api/studio/auto-pipeline/status/${encodeURIComponent(runId)}`, { cache: "no-store" });
        setActiveRun(st);
        if (st.status === "completed") {
          await resolveMedia(st);
          loadData();
          return;
        }
        if (st.status === "error") {
          setError(st.error || "Auto-Pipeline gặp lỗi.");
          loadData();
          return;
        }
      }
    } catch (err) {
      setError(err?.message || "Không khởi động được Auto-Pipeline.");
    }
  };

  const uploadCustomVoice = async (e) => {
    e.preventDefault();
    if (!cloneName.trim() || !cloneFile || !client) {
      setError("Vui lòng nhập tên giọng và chọn file âm thanh mẫu (8–15 giây).");
      return;
    }
    setCloneBusy(true);
    setError("");
    setNotice("");
    try {
      const b64 = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ""));
        reader.onerror = () => reject(new Error("Không đọc được file âm thanh."));
        reader.readAsDataURL(cloneFile);
      });
      const res = await client.json("/api/voices/custom/upload", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: cloneName.trim(),
          ref_text: cloneRefText.trim(),
          filename: cloneFile.name,
          audio_base64: b64,
        }),
      });
      setNotice(`Đã lưu giọng thương hiệu “${res.voice.name}” (${res.voice.duration_sec}s · 24kHz WAV)!`);
      setCloneName("");
      setCloneRefText("");
      setCloneFile(null);
      loadData();
    } catch (err) {
      setError(err?.message || "Không lưu được giọng nói mẫu.");
    } finally {
      setCloneBusy(false);
    }
  };

  const removeCustomVoice = async (id) => {
    if (!client) return;
    try {
      await client.json(`/api/voices/custom/${encodeURIComponent(id)}`, { method: "DELETE" });
      loadData();
    } catch {}
  };

  const openOutputFolder = async () => {
    try {
      await client.json("/api/desktop/open-folder", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ target: "output" }),
      });
    } catch {}
  };

  const pillBtn = (active) => ({
    padding: "6px 14px",
    borderRadius: "7px 2px 7px 2px",
    border: `1px solid ${active ? "rgb(239 68 68 / 62%)" : "rgb(255 255 255 / 12%)"}`,
    background: active ? "rgb(220 38 38 / 18%)" : "rgb(255 255 255 / 4%)",
    color: active ? "#fecaca" : "#cbd5e1",
    fontSize: "12px",
    fontWeight: active ? 700 : 500,
    cursor: "pointer",
  });

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
      {/* HERO BANNER */}
      <section
        className="panel"
        style={{
          padding: "18px 20px",
          border: "1px solid rgb(239 68 68 / 42%)",
          background: "linear-gradient(135deg, rgba(220, 38, 38, 0.16), rgba(239, 68, 68, 0.05) 45%, #111114 100%)",
        }}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "12px", flexWrap: "wrap" }}>
          <div>
            <span style={{ display: "inline-block", padding: "2px 9px", borderRadius: "6px 2px 6px 2px", background: "rgba(220,38,38,0.22)", border: "1px solid rgba(239,68,68,0.5)", color: "#fca5a5", fontSize: "10.5px", fontWeight: 800, letterSpacing: "0.05em", marginBottom: "6px" }}>
              ★ AUTO-PIPELINE 1 CHẠM · NGUỒN ĐÃ LƯU &amp; SERIES
            </span>
            <h2 style={{ margin: 0, fontSize: "18px" }}>Tự động hóa trọn gói “1 Chạm” cho Nguồn &amp; Series</h2>
            <p className="muted" style={{ margin: "4px 0 0", fontSize: "12.5px" }}>
              Chọn 1 Nguồn đã lưu hoặc bộ Series → 1 bấm tự chạy toàn bộ: Tải video nguồn → Xóa sub AI (LaMa HD) → Dịch &amp; Lồng tiếng → Cắt khung tạo Thumbnail → Viết SEO → Đóng gói đăng đa nền tảng.
            </p>
          </div>
          <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
            <button type="button" aria-pressed={tab === "pipeline"} style={pillBtn(tab === "pipeline")} onClick={() => setTab("pipeline")}>
              ⚡ Auto-Pipeline 1 Chạm
            </button>
            <button type="button" aria-pressed={tab === "voice"} style={pillBtn(tab === "voice")} onClick={() => setTab("voice")}>
              🎙 Nhân bản giọng nói 10s ({customVoices.length})
            </button>
          </div>
        </div>

        {/* 5-Stage Flow Ribbon */}
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: "8px", marginTop: "14px" }}>
          {STEP_LABELS.map((lbl, idx) => {
            const st = activeRun?.stages?.[idx]?.status;
            const isDone = st === "done";
            const isRun = st === "running";
            return (
              <div
                key={lbl}
                style={{
                  padding: "7px 10px",
                  borderRadius: "8px 2px 8px 2px",
                  border: `1px solid ${isDone ? "rgb(239 68 68 / 58%)" : isRun ? "rgb(251 191 36 / 55%)" : "rgb(255 255 255 / 10%)"}`,
                  background: isDone ? "rgb(220 38 38 / 16%)" : isRun ? "rgb(251 191 36 / 12%)" : "rgba(11,11,14,0.62)",
                  fontSize: "11.5px",
                  fontWeight: 700,
                  color: isDone ? "#fecaca" : isRun ? "#fde68a" : "#cbd5e1",
                }}
              >
                {isDone ? "✓ " : isRun ? "● " : ""}{lbl}
              </div>
            );
          })}
        </div>
      </section>

      {error && <p role="alert" style={{ color: "#fda4af", margin: 0, fontSize: "12.5px" }}>{error}</p>}
      {notice && <p role="status" style={{ color: "#fca5a5", margin: 0, fontSize: "12.5px" }}>{notice}</p>}

      {tab === "pipeline" && (
        <div style={{ display: "grid", gridTemplateColumns: "minmax(300px, 0.95fr) minmax(0, 1.35fr)", gap: "14px", alignItems: "start" }}>
          {/* Left: Select Saved Source or Series */}
          <form className="panel" onSubmit={launchAutoPipeline} style={{ padding: "16px 18px", display: "flex", flexDirection: "column", gap: "11px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <strong style={{ fontSize: "14px" }}>Chọn Nguồn hoặc Series để tự động chạy</strong>
              <button type="button" className="btn" style={{ padding: "2px 8px", fontSize: "11px" }} onClick={loadData} disabled={!connected}>Làm mới</button>
            </div>

            <div style={{ display: "flex", gap: "6px" }}>
              <button type="button" aria-pressed={targetKind === "source"} style={{ ...pillBtn(targetKind === "source"), flex: 1 }} onClick={() => setTargetKind("source")}>
                Nguồn đã lưu ({savedSources.length})
              </button>
              <button type="button" aria-pressed={targetKind === "series"} style={{ ...pillBtn(targetKind === "series"), flex: 1 }} onClick={() => setTargetKind("series")}>
                Bộ Series ({savedSeries.length})
              </button>
            </div>

            {targetKind === "source" ? (
              <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
                <span>Chọn Nguồn video đã lưu</span>
                <select
                  value={selectedSourceId}
                  onChange={(e) => setSelectedSourceId(e.target.value)}
                  style={{ minHeight: "38px", padding: "0 10px", borderRadius: "8px 2px 8px 2px", border: "1px solid rgb(239 68 68 / 42%)", background: "#0d0d10", color: "#f8fafc" }}
                >
                  {savedSources.length === 0 && <option value="">Chưa có nguồn đã lưu (hãy lưu 1 kênh ở trang Nguồn video)</option>}
                  {savedSources.map((s) => (
                    <option key={s.id} value={String(s.id)}>
                      {s.name}{s.video_count ? ` (${s.video_count} video)` : ""}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
                <span>Chọn Bộ Series</span>
                <select
                  value={selectedSeriesName}
                  onChange={(e) => setSelectedSeriesName(e.target.value)}
                  style={{ minHeight: "38px", padding: "0 10px", borderRadius: "8px 2px 8px 2px", border: "1px solid rgb(239 68 68 / 42%)", background: "#0d0d10", color: "#f8fafc" }}
                >
                  {savedSeries.length === 0 && <option value="">Chưa có Series nào (hãy tạo ở mục Series)</option>}
                  {savedSeries.map((sr) => (
                    <option key={sr.name} value={sr.name}>
                      {sr.name}{sr.video_count ? ` (${sr.video_count} tập)` : ""}
                    </option>
                  ))}
                </select>
              </label>
            )}

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
              <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
                <span>Số video chạy mỗi lượt</span>
                <select value={String(maxVideos)} onChange={(e) => setMaxVideos(Number(e.target.value))} style={{ minHeight: "36px", padding: "0 8px", borderRadius: "8px 2px 8px 2px", border: "1px solid rgb(255 255 255 / 14%)", background: "#0d0d10", color: "#f8fafc" }}>
                  <option value="1">1 video mới nhất</option>
                  <option value="3">3 video nối tiếp</option>
                  <option value="5">5 video nối tiếp</option>
                  <option value="10">10 video (Cả series)</option>
                </select>
              </label>
              <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
                <span>Chế độ xử lý AI</span>
                <select value={mode} onChange={(e) => setMode(e.target.value)} style={{ minHeight: "36px", padding: "0 8px", borderRadius: "8px 2px 8px 2px", border: "1px solid rgb(255 255 255 / 14%)", background: "#0d0d10", color: "#f8fafc" }}>
                  <option value="voice">Vietsub + Lồng tiếng AI</option>
                  <option value="subtitle">Chỉ Vietsub (Giữ tiếng gốc)</option>
                </select>
              </label>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
              <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
                <span>Xóa chữ / Logo gốc</span>
                <select value={blurMode} onChange={(e) => setBlurMode(e.target.value)} style={{ minHeight: "36px", padding: "0 8px", borderRadius: "8px 2px 8px 2px", border: "1px solid rgb(255 255 255 / 14%)", background: "#0d0d10", color: "#f8fafc" }}>
                  <option value="inpaint">Xóa sạch AI (LaMa HD)</option>
                  <option value="delogo">Xóa nội suy (Delogo)</option>
                  <option value="blur">Làm mờ (Boxblur)</option>
                </select>
              </label>
              <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
                <span>Khung hình xuất</span>
                <select value={aspectRatio} onChange={(e) => setAspectRatio(e.target.value)} style={{ minHeight: "36px", padding: "0 8px", borderRadius: "8px 2px 8px 2px", border: "1px solid rgb(255 255 255 / 14%)", background: "#0d0d10", color: "#f8fafc" }}>
                  <option value="">Giữ tỷ lệ gốc</option>
                  <option value="shorts">Dọc 9:16 (Shorts / TikTok)</option>
                  <option value="youtube">Ngang 16:9 (YouTube)</option>
                </select>
              </label>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
              <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
                <span>Giọng đọc AI / Thương hiệu</span>
                <select value={voice} onChange={(e) => setVoice(e.target.value)} style={{ minHeight: "36px", padding: "0 8px", borderRadius: "8px 2px 8px 2px", border: "1px solid rgb(255 255 255 / 14%)", background: "#0d0d10", color: "#f8fafc" }}>
                  <option value="Trúc Ly">Trúc Ly (Nữ truyền cảm)</option>
                  <option value="Hoài My">Hoài My (Nữ chuẩn)</option>
                  <option value="Nam Minh">Nam Minh (Nam review)</option>
                  {customVoices.map((cv) => (
                    <option key={cv.id} value={`clone:${cv.id}`}>🎙 {cv.name} ({cv.duration_sec}s)</option>
                  ))}
                </select>
              </label>
              <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
                <span>Boost GPU: <strong>{boostLevel}%</strong></span>
                <input type="range" min="0" max="100" step="5" value={boostLevel} onChange={(e) => setBoostLevel(Number(e.target.value))} style={{ marginTop: "8px", accentColor: "#ef4444" }} />
              </label>
            </div>

            <label style={{ display: "inline-flex", alignItems: "center", gap: "7px", fontSize: "12px", cursor: "pointer" }}>
              <input type="checkbox" checked={onlyUnprocessed} onChange={(e) => setOnlyUnprocessed(e.target.checked)} style={{ accentColor: "#ef4444" }} />
              <span>Tự bỏ qua các video đã xuất thành phẩm trước đó</span>
            </label>

            <div style={{ display: "flex", flexDirection: "column", gap: "6px", fontSize: "12px" }}>
              <span>Nền tảng đăng &amp; Hẹn giờ</span>
              <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", alignItems: "center" }}>
                {[["youtube", "YouTube"], ["tiktok", "TikTok"], ["facebook", "Facebook Reels"]].map(([k, lbl]) => (
                  <button key={k} type="button" aria-pressed={platforms.includes(k)} style={pillBtn(platforms.includes(k))} onClick={() => togglePlatform(k)}>
                    {platforms.includes(k) ? "✓ " : ""}{lbl}
                  </button>
                ))}
                <input
                  type="time"
                  value={scheduleTime}
                  onChange={(e) => setScheduleTime(e.target.value)}
                  style={{ minHeight: "30px", padding: "0 8px", borderRadius: "7px 2px 7px 2px", border: "1px solid rgb(255 255 255 / 14%)", background: "#0d0d10", color: "#f8fafc", fontSize: "12px" }}
                />
              </div>
            </div>

            <button
              type="submit"
              className="btn primary"
              disabled={!connected || activeRun?.status === "running"}
              style={{
                minHeight: "42px",
                fontSize: "13.5px",
                fontWeight: 800,
              }}
            >
              {activeRun?.status === "running"
                ? `Đang tự động xử lý (${activeRun.progress || 0}%)…`
                : "⚡ Chạy Tự Động Hóa 1 Chạm Ngay"}
            </button>
          </form>

          {/* Right: Live 5-Stage Progress & Real Rendered Output */}
          <section className="panel" style={{ padding: "16px 18px", display: "flex", flexDirection: "column", gap: "12px" }}>
            {!activeRun ? (
              <div style={{ padding: "26px 12px", textAlign: "center" }}>
                <strong style={{ display: "block", fontSize: "14px" }}>Chọn Nguồn đã lưu hoặc Series ở bên trái rồi bấm 1 chạm</strong>
                <p className="muted" style={{ fontSize: "12px", marginTop: "6px" }}>
                  Hệ thống sẽ tự động tải video thật, xóa sub/watermark AI, dịch &amp; lồng tiếng, cắt khung tạo Thumbnail 1280×720, viết SEO và chuẩn bị đăng đa nền tảng.
                </p>
              </div>
            ) : (
              <>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                  <strong style={{ fontSize: "14px", color: activeRun.status === "completed" ? "#fca5a5" : "#fde68a" }}>
                    {activeRun.status === "completed" ? "✓ Hoàn tất Tự động hóa 1 Chạm!" : activeRun.message}
                  </strong>
                  <span className="setting-status">{activeRun.progress || 0}%</span>
                </div>

                <div style={{ height: "7px", borderRadius: "999px", background: "rgb(255 255 255 / 10%)", overflow: "hidden" }}>
                  <div style={{ height: "100%", width: `${Math.max(4, activeRun.progress || 0)}%`, background: "linear-gradient(90deg, #dc2626, #ef4444)", transition: "width 250ms ease" }} />
                </div>

                <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                  {(activeRun.stages || []).map((st) => (
                    <div key={st.key} style={{ display: "flex", justifyContent: "space-between", gap: "10px", padding: "7px 10px", borderRadius: "8px 2px 8px 2px", background: "rgb(255 255 255 / 3%)", fontSize: "12px" }}>
                      <strong style={{ color: st.status === "done" ? "#fca5a5" : st.status === "running" ? "#fde68a" : "#94a3b8" }}>
                        {st.status === "done" ? "✓" : st.status === "running" ? "●" : "○"} {st.label}
                      </strong>
                      <span className="muted" style={{ textAlign: "right", fontSize: "11.5px" }}>{st.detail || "Chờ…"}</span>
                    </div>
                  ))}
                </div>

                {activeRun.status === "completed" && (
                  <div style={{ display: "flex", flexDirection: "column", gap: "10px", paddingTop: "8px", borderTop: "1px solid rgb(255 255 255 / 8%)" }}>
                    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: "10px" }}>
                      {videoUrl && (
                        <div>
                          <small className="muted" style={{ display: "block", marginBottom: "4px" }}>Video thành phẩm ({activeRun.video?.filename})</small>
                          <video src={videoUrl} controls style={{ width: "100%", maxHeight: "260px", borderRadius: "9px 3px 9px 3px", background: "#000" }} />
                        </div>
                      )}
                      {thumbUrl && (
                        <div>
                          <small className="muted" style={{ display: "block", marginBottom: "4px" }}>Thumbnail 1280×720 (từ khung hình video thật)</small>
                          <img src={thumbUrl} alt="Thumbnail từ video thật" style={{ width: "100%", borderRadius: "9px 3px 9px 3px", border: "1px solid rgb(255 255 255 / 12%)" }} />
                        </div>
                      )}
                    </div>

                    {activeRun.seo && (
                      <div style={{ padding: "10px 12px", borderRadius: "9px 3px 9px 3px", background: "rgb(255 255 255 / 3%)", fontSize: "12px" }}>
                        <strong style={{ display: "block", marginBottom: "5px", color: "#fca5a5" }}>Gói SEO sẵn sàng đăng ({(activeRun.platforms || []).join(" · ").toUpperCase()})</strong>
                        {(activeRun.seo.titles || []).map((t, i) => (
                          <div key={i} style={{ marginBottom: "3px" }}>{i + 1}. {t}</div>
                        ))}
                        <p className="muted" style={{ margin: "6px 0 4px", fontSize: "11.5px" }}>{activeRun.seo.description}</p>
                        <div style={{ color: "#fca5a5", fontSize: "11.5px" }}>{(activeRun.seo.hashtags || []).join(" ")}</div>
                      </div>
                    )}

                    <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                      {downloadUrl && <a href={downloadUrl} className="btn primary">Tải MP4 về máy</a>}
                      <button type="button" className="btn" onClick={() => router.push("/outputs")}>Mở Thành phẩm &amp; Đăng ngay</button>
                      <button type="button" className="btn" onClick={openOutputFolder}>Mở thư mục thành phẩm</button>
                    </div>
                  </div>
                )}
              </>
            )}
          </section>
        </div>
      )}

      {tab === "voice" && (
        <div style={{ display: "grid", gridTemplateColumns: "minmax(290px, 1fr) minmax(0, 1.1fr)", gap: "14px", alignItems: "start" }}>
          <form className="panel" onSubmit={uploadCustomVoice} style={{ padding: "16px 18px", display: "flex", flexDirection: "column", gap: "10px" }}>
            <div>
              <h2 style={{ margin: 0 }}>Nhân bản giọng nói thương hiệu (10 giây)</h2>
              <p className="muted" style={{ margin: "3px 0 0", fontSize: "12px" }}>
                Tải lên 8–15 giây giọng thật rõ tiếng. ReupAI tự chuẩn hóa 24kHz WAV cục bộ để lồng tiếng độc quyền cho kênh.
              </p>
            </div>
            <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
              <span>Tên giọng thương hiệu</span>
              <input value={cloneName} onChange={(e) => setCloneName(e.target.value)} placeholder="VD: Giọng Review Kênh Chính" style={{ minHeight: "36px", padding: "0 10px", borderRadius: "8px 2px 8px 2px", border: "1px solid rgb(255 255 255 / 14%)", background: "#0d0d10", color: "#f8fafc" }} />
            </label>
            <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
              <span>File âm thanh mẫu (WAV / MP3 / M4A · 8–15 giây)</span>
              <input type="file" accept="audio/*" onChange={(e) => setCloneFile(e.target.files?.[0] || null)} />
            </label>
            <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
              <span>Nội dung câu nói trong file mẫu (tùy chọn)</span>
              <input value={cloneRefText} onChange={(e) => setCloneRefText(e.target.value)} placeholder="VD: Chào mừng các bạn đã quay trở lại với kênh…" style={{ minHeight: "36px", padding: "0 10px", borderRadius: "8px 2px 8px 2px", border: "1px solid rgb(255 255 255 / 14%)", background: "#0d0d10", color: "#f8fafc" }} />
            </label>
            <button type="submit" className="btn primary" disabled={!connected || cloneBusy} style={{ minHeight: "38px" }}>
              {cloneBusy ? "Đang chuẩn hóa mẫu giọng…" : "Lưu & Nhân bản giọng nói"}
            </button>
          </form>

          <section className="panel" style={{ padding: "16px 18px", display: "flex", flexDirection: "column", gap: "10px" }}>
            <strong style={{ fontSize: "14px" }}>Danh sách giọng thương hiệu trên máy ({customVoices.length})</strong>
            {customVoices.length === 0 ? (
              <p className="muted" style={{ fontSize: "12px" }}>Chưa có giọng nhân bản nào. Hãy nạp 1 mẫu giọng 10 giây ở bên trái để dùng ngay trong Auto-Pipeline.</p>
            ) : (
              customVoices.map((v) => (
                <div key={v.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "10px", padding: "9px 11px", borderRadius: "9px 3px 9px 3px", border: "1px solid rgb(255 255 255 / 9%)", background: "rgb(255 255 255 / 3%)" }}>
                  <div>
                    <strong style={{ fontSize: "13px", color: "#fca5a5" }}>🎙 {v.name}</strong>
                    <small className="muted" style={{ display: "block", fontSize: "11px" }}>Mẫu {v.duration_sec}s · 24kHz WAV cục bộ</small>
                  </div>
                  <button type="button" className="btn" style={{ padding: "3px 9px", fontSize: "11px" }} onClick={() => removeCustomVoice(v.id)}>Xóa</button>
                </div>
              ))
            )}
          </section>
        </div>
      )}

      {/* Recent Auto-Pipeline History */}
      {runs.length > 0 && tab === "pipeline" && (
        <section className="panel" style={{ padding: "14px 16px" }}>
          <strong style={{ display: "block", fontSize: "13px", marginBottom: "8px" }}>Lịch sử Auto-Pipeline gần đây</strong>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(240px, 1fr))", gap: "8px" }}>
            {runs.slice(0, 6).map((r) => (
              <button
                key={r.run_id}
                type="button"
                onClick={() => { setActiveRun(r); resolveMedia(r); }}
                style={{ textAlign: "left", padding: "9px 11px", borderRadius: "9px 3px 9px 3px", border: "1px solid rgb(255 255 255 / 9%)", background: "rgb(255 255 255 / 3%)", color: "#e2e8f0", cursor: "pointer", fontSize: "11.5px" }}
              >
                <strong style={{ display: "block", color: r.status === "completed" ? "#fca5a5" : "#fde68a" }}>{r.topic}</strong>
                <small className="muted">{r.status === "completed" ? "Hoàn tất" : r.status} · {(r.platforms || []).join(", ").toUpperCase()}</small>
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
