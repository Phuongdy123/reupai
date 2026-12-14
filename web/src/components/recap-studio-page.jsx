"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useEngine } from "./engine-provider";
import { useYoutubeConnection } from "./youtube-connection";
import { VideoCover } from "./library-ui";
import { openCapCutManualEditor } from "../lib/capcut-events";

const YoutubePublishDialog = dynamic(() => import("./youtube-publish-dialog").then((m) => m.YoutubePublishDialog), { ssr: false });
const SocialPublishDialog = dynamic(() => import("./social-publish-dialog").then((m) => m.SocialPublishDialog), { ssr: false });

const STYLE_OPTIONS = [
  ["dramatic", "Kịch tính · Gay cấn"],
  ["funny", "Hài hước · Cà khịa"],
  ["ceo_drama", "Tổng tài · Vả mặt"],
  ["horror", "Kinh dị · Bí ẩn"],
  ["knowledge", "Tóm tắt kiến thức"],
];

const CALENDAR_TEMPLATES = {
  review: [
    "Review phim tổng tài giả nghèo thử lòng",
    "Tóm tắt phim hành động báo thù cực gắt",
    "Review phim kinh dị sinh tồn 10 phút",
    "Tóm tắt anime chuyển sinh bá đạo",
    "Review phim gia đấu vả mặt cực đã",
    "Top 3 cảnh plot twist đỉnh nhất tuần",
    "Shorts: Đoạn cao trào 45 giây hút view",
  ],
  knowledge: [
    "5 bí mật lịch sử ít ai biết",
    "Giải thích hiện tượng vũ trụ NASA trong 3 phút",
    "So sánh công nghệ AI 2026 vs 2020",
    "Tài liệu thiên nhiên hoang dã Public Domain",
    "Bài học tài chính từ câu chuyện thật",
    "Top 5 phát minh thay đổi thế giới",
    "Shorts: Sự thật gây sốc trong 30 giây",
  ],
};

function buildCalendarDays(niche, totalDays) {
  const pool = CALENDAR_TEMPLATES[niche] || CALENDAR_TEMPLATES.review;
  const now = new Date();
  const weekdays = ["CN", "Th 2", "Th 3", "Th 4", "Th 5", "Th 6", "Th 7"];
  return Array.from({ length: totalDays }, (_, idx) => {
    const d = new Date(now);
    d.setDate(now.getDate() + idx);
    const label = `${weekdays[d.getDay()]}, ${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}`;
    return {
      id: `day-${idx + 1}`,
      dateLabel: label,
      topic: pool[idx % pool.length],
      done: false,
    };
  });
}

function recapCoverUrl(video) {
  const url = String(video.cover_url || video.thumbnail || "").trim();
  if (url.startsWith("//")) return `https:${url}`;
  return /^https?:\/\//i.test(url) ? url : "";
}

function RecapVideoCover({ client, video, selected = false }) {
  if (!video) return null;
  const channel = video.channel || "default";
  const videoId = encodeURIComponent(video.video_id);
  const params = new URLSearchParams({ channel });
  if (video.is_output) params.set("mode", video.mode || "subtitle");
  const previewPath = video.is_output
    ? `/api/stream/${videoId}?${params}`
    : `/api/preview/source/${videoId}?${params}`;

  return (
    <VideoCover
      client={client}
      video={video}
      previewPath={previewPath}
      decorative
      style={{
        width: selected ? 56 : 68,
        height: selected ? 34 : 40,
        borderRadius: "6px 2px 6px 2px",
        flexShrink: 0,
        overflow: "hidden",
      }}
    />
  );
}

export function RecapStudioPage() {
  const router = useRouter();
  const { status, client } = useEngine();
  const { connection: ytConnection } = useYoutubeConnection();
  const connected = status === "connected";
  const [publishPlatform, setPublishPlatform] = useState("youtube");
  const [publishDialogItem, setPublishDialogItem] = useState(null);

  const [activeTab, setActiveTab] = useState("recap");
  const [libraryVideos, setLibraryVideos] = useState([]);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerSearch, setPickerSearch] = useState("");
  const [selectedVideoKey, setSelectedVideoKey] = useState("");
  const [loadingScript, setLoadingScript] = useState(false);
  const [loadedLinesCount, setLoadedLinesCount] = useState(0);

  const [title, setTitle] = useState("");
  const [sourceText, setSourceText] = useState("");
  const [characterLock, setCharacterLock] = useState("");
  const [customInstructions, setCustomInstructions] = useState("");
  const [style, setStyle] = useState("dramatic");
  const [targetMinutes, setTargetMinutes] = useState(3);
  const [loading, setLoading] = useState(false);
  const [sceneRewriteBusy, setSceneRewriteBusy] = useState(null);
  const [error, setError] = useState("");
  const [recap, setRecap] = useState(null);
  const [copied, setCopied] = useState("");
  const [applyMode, setApplyMode] = useState("voice");
  const [applyVoice, setApplyVoice] = useState("Trúc Ly");
  const [applyDucking, setApplyDucking] = useState(true);
  const [applyVoiceEnhance, setApplyVoiceEnhance] = useState("studio");
  const [applySubAnim, setApplySubAnim] = useState("karaoke");
  const [applyJob, setApplyJob] = useState(null);

  // 14-day content calendar state
  const [calNiche, setCalNiche] = useState("review");
  const [calCustomNiche, setCalCustomNiche] = useState("");
  const [calDaysCount, setCalDaysCount] = useState(14);
  const [calFilter, setCalFilter] = useState("all");
  const [calBusy, setCalBusy] = useState(false);
  const [calendar, setCalendar] = useState([]);

  const loadLibraryVideos = useCallback(async () => {
    if (!connected || !client) return;
    try {
      const [outputsRes, recapRes, libraryRes] = await Promise.all([
        client.json("/api/library/outputs?limit=300", { cache: "no-store" }).catch(() => null),
        client.json("/api/studio/recap/sources", { cache: "no-store" }).catch(() => null),
        client.json("/api/library/videos?limit=300", { cache: "no-store" }).catch(() => null),
      ]);
      const libraryList = libraryRes?.videos || [];
      const libraryById = new Map(libraryList.map((video) => [video.video_id, video]));
      const merged = [];
      const seen = new Set();

      // 1. Always include ALL real rendered outputs first (newest first, matching Thành phẩm page)
      for (const out of outputsRes?.outputs || []) {
        const vid = String(out?.video_id || "").trim();
        if (!vid || seen.has(vid)) continue;
        seen.add(vid);
        const libMeta = libraryById.get(vid);
        const coverUrl = recapCoverUrl(out) || (libMeta ? recapCoverUrl(libMeta) : "");
        merged.push({
          video_id: vid,
          channel: out.channel || libMeta?.active_channel || libMeta?.channel || "default",
          mode: out.mode || "voiceover",
          title: out.title || libMeta?.title || vid,
          is_output: true,
          cover_url: coverUrl,
          cover_path: out.cover_path || libMeta?.cover_path || "",
          thumbnail: out.thumbnail || libMeta?.thumbnail || "",
        });
      }

      // 2. Append any additional downloaded/recap videos not yet in outputs
      for (const video of recapRes?.videos || []) {
        const vid = String(video?.video_id || "").trim();
        if (!vid || seen.has(vid)) continue;
        seen.add(vid);
        const libMeta = libraryById.get(vid);
        merged.push({
          ...video,
          cover_url: recapCoverUrl(video) || (libMeta ? recapCoverUrl(libMeta) : ""),
        });
      }

      setLibraryVideos(merged);
    } catch {}
  }, [connected, client]);

  useEffect(() => {
    loadLibraryVideos();
    const onFocus = () => { void loadLibraryVideos(); };
    window.addEventListener("focus", onFocus);
    try {
      const saved = window.localStorage.getItem("reupai:content-calendar-v1");
      if (saved) setCalendar(JSON.parse(saved));
    } catch {}
    if (connected && client) {
      client.json("/api/library/ui-state/content_calendar_v2").then((res) => {
        const remote = res?.value?.days;
        if (Array.isArray(remote) && remote.length > 0) {
          setCalendar(remote);
          try { window.localStorage.setItem("reupai:content-calendar-v1", JSON.stringify(remote)); } catch {}
        }
      }).catch(() => {});
    }
    return () => window.removeEventListener("focus", onFocus);
  }, [loadLibraryVideos, connected, client]);

  const handleSelectVideo = async (key) => {
    setSelectedVideoKey(key);
    setLoadedLinesCount(0);
    setError("");
    if (!key || !client) return;
    const picked = libraryVideos.find((v) => `${v.channel}:${v.video_id}` === key);
    if (!picked) return;
    setTitle(picked.title || picked.video_id);
    setLoadingScript(true);
    try {
      const qs = new URLSearchParams({
        video_id: picked.video_id,
        channel: picked.channel || "default",
        mode: picked.mode || "voice",
      });
      const res = await client.json(`/api/studio/recap/source-script?${qs.toString()}`, { cache: "no-store" });
      const text = res?.script_text || "";
      setSourceText(text);
      setLoadedLinesCount(Number(res?.lines_count || 0));
      if (!text) {
        setError("Video này chưa có file phụ đề/SRT đã xuất. Bạn có thể chạy Vietsub/Voice trước hoặc dán SRT thủ công.");
      }
    } catch (err) {
      setError(err?.message || "Không đọc được phụ đề của video thành phẩm này.");
    } finally {
      setLoadingScript(false);
    }
  };

  const saveCalendar = (next) => {
    setCalendar(next);
    try {
      window.localStorage.setItem("reupai:content-calendar-v1", JSON.stringify(next));
    } catch {}
    if (connected && client) {
      void client.json("/api/library/ui-state/content_calendar_v2", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ value: { days: next } }),
      }).catch(() => {});
    }
  };

  const generateAiCalendar = async () => {
    const nicheLabel = calCustomNiche.trim() || (calNiche === "knowledge" ? "Kiến thức / Tài liệu thú vị" : "Review Phim / Anime");
    if (!connected || !client) {
      saveCalendar(buildCalendarDays(calNiche, calDaysCount));
      return;
    }
    setCalBusy(true);
    setError("");
    try {
      const res = await client.json("/api/studio/recap/calendar", {
        method: "POST",
        timeoutMs: 40000,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ niche: nicheLabel, days: calDaysCount }),
      });
      if (Array.isArray(res?.days) && res.days.length) {
        saveCalendar(res.days);
      } else {
        saveCalendar(buildCalendarDays(calNiche, calDaysCount));
      }
    } catch {
      saveCalendar(buildCalendarDays(calNiche, calDaysCount));
    } finally {
      setCalBusy(false);
    }
  };

  const exportCalendarCsv = () => {
    if (!calendar.length) return;
    const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const rows = [["Ngày", "Giờ vàng", "Định dạng", "Nền tảng", "Chủ đề", "Hook 3s", "Trạng thái"]];
    calendar.forEach((d) => rows.push([d.dateLabel, d.bestTime || "18:00", d.format || "Video 16:9", d.platform || "youtube", d.topic, d.hook_3s || "", d.done ? "Đã xong" : "Chưa làm"]));
    const csv = "\uFEFF" + rows.map((r) => r.map(esc).join(",")).join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `reupai-lich-${calendar.length}-ngay.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const downloadRecapSrt = () => {
    if (!recap?.scenes?.length) return;
    const toSrt = (sec) => {
      const s = Math.max(0, Math.floor(sec));
      const h = Math.floor(s / 3600);
      const m = Math.floor((s % 3600) / 60);
      const r = s % 60;
      return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")},000`;
    };
    let cursor = 0;
    const blocks = [];
    recap.scenes.forEach((sc, idx) => {
      const text = String(sc.narration || "").trim();
      if (!text) return;
      const m = String(sc.time_range || "").match(/(\d{1,2}):(\d{2}).*?(\d{1,2}):(\d{2})/);
      const start = m ? Number(m[1]) * 60 + Number(m[2]) : cursor;
      const end = m ? Math.max(start + 3, Number(m[3]) * 60 + Number(m[4])) : start + Math.max(4, Math.round(text.split(/\s+/).length / 3.8));
      cursor = end + 0.2;
      blocks.push(`${idx + 1}\n${toSrt(start)} --> ${toSrt(end)}\n${text}`);
    });
    const blob = new Blob(["\uFEFF" + blocks.join("\n\n") + "\n"], { type: "text/plain;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${(title || "recap-script").slice(0, 40).replace(/[^\w\s-]/g, "").trim() || "recap"}_ai.srt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const updateSceneNarration = (idx, nextText) => {
    setRecap((prev) => {
      if (!prev) return prev;
      const nextScenes = (prev.scenes || []).map((s, i) => (i === idx ? { ...s, narration: nextText } : s));
      return { ...prev, scenes: nextScenes };
    });
  };

  const rewriteSceneAt = async (idx, direction) => {
    const sc = recap?.scenes?.[idx];
    if (!sc?.narration || !connected || !client) return;
    setSceneRewriteBusy(`${idx}:${direction}`);
    try {
      const res = await client.json("/api/studio/recap/rewrite-scene", {
        method: "POST",
        timeoutMs: 25000,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ narration: sc.narration, direction, title, style }),
      });
      if (res?.narration) updateSceneNarration(idx, res.narration);
    } catch (err) {
      setError(err?.message || "Không viết lại được phân đoạn này.");
    } finally {
      setSceneRewriteBusy(null);
    }
  };

  const generateRecap = async (overrideTitle = null) => {
    const t = (overrideTitle !== null ? overrideTitle : title).trim();
    if (!t && !sourceText.trim()) {
      setError("Hãy chọn một video thành phẩm hoặc dán phụ đề SRT gốc để viết lại kịch bản.");
      return;
    }
    if (!connected || !client) {
      setError("Hãy kết nối Local Engine trước khi viết lại kịch bản AI.");
      return;
    }
    if (overrideTitle !== null) setTitle(t);
    setLoading(true);
    setError("");
    try {
      const data = await client.json("/api/studio/recap/generate", {
        method: "POST",
        timeoutMs: 120000,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: t,
          source_text: sourceText,
          style,
          target_minutes: targetMinutes,
          language: "vi",
          character_lock: characterLock.trim(),
          custom_instructions: customInstructions.trim(),
        }),
      });
      setRecap(data);
    } catch (err) {
      setError(err?.message || "Không viết lại được kịch bản Review AI.");
    } finally {
      setLoading(false);
    }
  };

  const copyText = async (label, text) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(label);
      setTimeout(() => setCopied(""), 1800);
    } catch {}
  };

  const openThumbnailWithRecap = (asShorts = false) => {
    const prefill = {
      line1: recap?.thumbnail_text?.line1 || (recap?.titles?.[0] || title || "").slice(0, 32).toUpperCase(),
      line2: recap?.thumbnail_text?.line2 || recap?.hook_3s || "",
      shorts: Boolean(asShorts),
    };
    try {
      window.sessionStorage.setItem("reupai:thumb-prefill", JSON.stringify(prefill));
    } catch {}
    router.push("/studio/thumbnail");
  };

  const reprocessWithNewScript = async () => {
    if (!recap?.scenes?.length || !client) return;
    const picked = libraryVideos.find((v) => `${v.channel}:${v.video_id}` === selectedVideoKey);
    if (!picked) {
      setError("Hãy chọn một video ở danh sách bên trái trước khi xử lý lại theo kịch bản mới.");
      return;
    }
    setError("");
    setApplyJob({ status: "processing", progress: 4, message: "Đang gửi kịch bản mới sang Local Engine để xử lý lại video…" });
    try {
      const applied = await client.json("/api/studio/recap/apply", {
        method: "POST",
        timeoutMs: 60000,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          video_id: picked.video_id,
          channel: picked.channel || "default",
          mode: applyMode,
          voice: applyVoice,
          audio_ducking: applyDucking,
          voice_enhance: applyVoiceEnhance,
          subtitle_animation: applySubAnim,
          gpu_boost_level: 50,
          scenes: recap.scenes,
        }),
      });
      const pollMode = applied?.mode || (applyMode === "voice" ? "voiceover" : applyMode);
      for (let i = 0; i < 900; i += 1) {
        await new Promise((r) => setTimeout(r, 2000));
        const qs = new URLSearchParams({ channel: picked.channel || "default", mode: pollMode });
        const st = await client.json(`/api/jobs/${encodeURIComponent(picked.video_id)}?${qs.toString()}`, { cache: "no-store" });
        const statusStr = String(st?.status || "").toLowerCase();
        setApplyJob({
          status: statusStr || "processing",
          progress: Number(st?.percent ?? st?.progress ?? 0),
          message: st?.message || st?.stage || "Đang xử lý lại video theo kịch bản mới…",
        });
        if (statusStr === "completed" || statusStr === "done") {
          const chName = picked.channel || "default";
          const streamPath = `/api/stream/${encodeURIComponent(picked.video_id)}?channel=${encodeURIComponent(chName)}&mode=${encodeURIComponent(pollMode)}`;
          const downloadPath = `/api/result/${encodeURIComponent(picked.video_id)}?channel=${encodeURIComponent(chName)}&mode=${encodeURIComponent(pollMode)}`;
          let videoUrl = "";
          try {
            videoUrl = await client.mediaUrl(streamPath, { refresh: true });
          } catch {}
          setApplyJob({
            status: "completed",
            progress: 100,
            message: "✓ Đã xử lý lại video theo kịch bản mới hoàn tất! Bạn có thể xem trực tiếp ngay bên dưới.",
            videoUrl,
            videoId: picked.video_id,
            channel: chName,
            mode: pollMode,
            downloadPath,
          });
          loadLibraryVideos();
          return;
        }
        if (statusStr === "failed" || statusStr === "error" || statusStr === "stopped") {
          setError(st?.error || st?.message || "Xử lý lại video thất bại.");
          setApplyJob({ status: "error", progress: 0, message: st?.error || "Xử lý lại thất bại." });
          return;
        }
      }
    } catch (err) {
      setError(err?.message || "Không khởi động được xử lý lại video.");
      setApplyJob(null);
    }
  };

  const pillBtn = (active) => ({
    padding: "6px 13px",
    borderRadius: "7px 2px 7px 2px",
    border: `1px solid ${active ? "rgb(239 68 68 / 60%)" : "rgb(255 255 255 / 11%)"}`,
    background: active ? "rgb(220 38 38 / 18%)" : "rgb(255 255 255 / 4%)",
    color: active ? "#fecaca" : "#cbd5e1",
    fontSize: "12px",
    fontWeight: active ? 700 : 500,
    cursor: "pointer",
  });

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
      {/* Mode Switcher */}
      <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
        <button type="button" aria-pressed={activeTab === "recap"} style={pillBtn(activeTab === "recap")} onClick={() => setActiveTab("recap")}>
          Viết lại kịch bản từ Video Thành Phẩm (Anti-Reuse)
        </button>
        <button type="button" aria-pressed={activeTab === "calendar"} style={pillBtn(activeTab === "calendar")} onClick={() => setActiveTab("calendar")}>
          Kế hoạch nội dung 14 ngày
        </button>
      </div>

      {activeTab === "recap" && (
        <div style={{ display: "grid", gridTemplateColumns: "minmax(290px, 0.95fr) minmax(0, 1.35fr)", gap: "14px", alignItems: "start" }}>
          {/* Input Panel: Pick Completed Output Video */}
          <section className="panel" style={{ padding: "16px 18px", display: "flex", flexDirection: "column", gap: "11px" }}>
            <div>
              <h2 style={{ margin: 0 }}>Viết lại kịch bản từ Video đã thành phẩm</h2>
              <p className="muted" style={{ margin: "3px 0 0", fontSize: "12px" }}>
                Chọn video đã xuất thành phẩm trên máy để tự nạp phụ đề thật, rồi dùng AI viết lại thành kịch bản Review cuốn hút tránh Reused Content.
              </p>
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: "6px", fontSize: "12px" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span>Chọn video thành phẩm / đã tải trên máy ({libraryVideos.length})</span>
                <button type="button" className="btn" style={{ padding: "2px 8px", fontSize: "10.5px" }} onClick={loadLibraryVideos} disabled={!connected}>
                  Làm mới
                </button>
              </div>
              {(() => {
                const activeVid = libraryVideos.find((v) => `${v.channel}:${v.video_id}` === selectedVideoKey);
                const qLower = pickerSearch.trim().toLowerCase();
                const visibleVids = qLower
                  ? libraryVideos.filter((v) => (v.title || "").toLowerCase().includes(qLower) || (v.video_id || "").toLowerCase().includes(qLower))
                  : libraryVideos;
                return (
                  <div style={{ position: "relative" }}>
                    <button
                      type="button"
                      disabled={!connected || loadingScript}
                      onClick={() => setPickerOpen((o) => !o)}
                      style={{
                        width: "100%",
                        display: "flex",
                        alignItems: "center",
                        gap: "10px",
                        padding: "7px 10px",
                        borderRadius: "9px 3px 9px 3px",
                        border: "1px solid rgb(239 68 68 / 45%)",
                        background: "#0d0d10",
                        color: "#f8fafc",
                        cursor: "pointer",
                        textAlign: "left",
                      }}
                    >
                      <RecapVideoCover client={client} video={activeVid} selected />
                      <span style={{ flex: 1, minWidth: 0 }}>
                        <strong style={{ display: "block", fontSize: "12px", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                          {activeVid ? activeVid.title : `-- Bấm chọn video có ảnh xem trước (${libraryVideos.length} video) --`}
                        </strong>
                        <small className="muted" style={{ fontSize: "10.5px" }}>
                          {activeVid ? (activeVid.is_output ? "✓ Đã xuất thành phẩm" : "• Video đã tải trên máy") : "Hiển thị ảnh bìa giúp nhận biết nhanh từng video"}
                        </small>
                      </span>
                      <span style={{ color: "#94a3b8", fontSize: "11px" }}>{pickerOpen ? "▴" : "▾"}</span>
                    </button>

                    {pickerOpen && (
                      <div style={{ marginTop: "6px", padding: "8px", borderRadius: "10px 3px 10px 3px", border: "1px solid rgb(255 255 255 / 14%)", background: "#0b0b0d", display: "flex", flexDirection: "column", gap: "6px", maxHeight: "290px", overflowY: "auto" }}>
                        <input
                          value={pickerSearch}
                          onChange={(e) => setPickerSearch(e.target.value)}
                          placeholder="Lọc nhanh theo tên hoặc mã video…"
                          style={{ minHeight: "30px", padding: "0 8px", borderRadius: "7px 2px 7px 2px", border: "1px solid rgb(255 255 255 / 12%)", background: "#141418", color: "#f8fafc", fontSize: "11.5px" }}
                        />
                        {visibleVids.length === 0 ? (
                          <small className="muted" style={{ padding: "8px", textAlign: "center" }}>Không tìm thấy video phù hợp.</small>
                        ) : (
                          visibleVids.map((v) => {
                            const k = `${v.channel}:${v.video_id}`;
                            const isSel = k === selectedVideoKey;
                            return (
                              <button
                                key={k}
                                type="button"
                                onClick={() => { setPickerOpen(false); handleSelectVideo(k); }}
                                style={{
                                  display: "flex",
                                  alignItems: "center",
                                  gap: "9px",
                                  padding: "6px 7px",
                                  borderRadius: "8px 2px 8px 2px",
                                  border: `1px solid ${isSel ? "rgb(239 68 68 / 60%)" : "rgb(255 255 255 / 7%)"}`,
                                  background: isSel ? "rgb(220 38 38 / 14%)" : "rgb(255 255 255 / 2%)",
                                  color: "#f1f5f9",
                                  cursor: "pointer",
                                  textAlign: "left",
                                }}
                              >
                                <RecapVideoCover client={client} video={v} />
                                <span style={{ flex: 1, minWidth: 0 }}>
                                  <strong style={{ display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden", fontSize: "11.5px", lineHeight: 1.3 }}>
                                    {v.title}
                                  </strong>
                                  <small style={{ color: v.is_output ? "#fca5a5" : "#94a3b8", fontSize: "10px" }}>
                                    {v.is_output ? "✓ Thành phẩm" : "• Đã tải"} · {v.video_id}
                                  </small>
                                </span>
                              </button>
                            );
                          })
                        )}
                      </div>
                    )}
                  </div>
                );
              })()}
              {loadingScript && <small style={{ color: "#fde68a" }}>Đang nạp phụ đề gốc từ video thành phẩm…</small>}
              {loadedLinesCount > 0 && !loadingScript && (
                <small style={{ color: "#fca5a5" }}>✓ Đã tự nạp {loadedLinesCount} câu phụ đề thật từ video thành phẩm.</small>
              )}
            </div>

            <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
              <span>Tên video / Chủ đề</span>
              <input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Tự điền khi chọn video thành phẩm…"
                style={{ minHeight: "36px", padding: "0 10px", borderRadius: "8px 2px 8px 2px", border: "1px solid rgb(255 255 255 / 14%)", background: "#0d0d10", color: "#f8fafc" }}
              />
            </label>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
              <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
                <span>Phong cách viết lại</span>
                <select value={style} onChange={(e) => setStyle(e.target.value)} style={{ minHeight: "36px", padding: "0 8px", borderRadius: "8px 2px 8px 2px", border: "1px solid rgb(255 255 255 / 14%)", background: "#0d0d10", color: "#f8fafc" }}>
                  {STYLE_OPTIONS.map(([k, lbl]) => <option key={k} value={k}>{lbl}</option>)}
                </select>
              </label>
              <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
                <span>Thời lượng kịch bản</span>
                <select value={String(targetMinutes)} onChange={(e) => setTargetMinutes(Number(e.target.value))} style={{ minHeight: "36px", padding: "0 8px", borderRadius: "8px 2px 8px 2px", border: "1px solid rgb(255 255 255 / 14%)", background: "#0d0d10", color: "#f8fafc" }}>
                  <option value="1">1 phút (Shorts / TikTok)</option>
                  <option value="3">3 phút (Review nhanh)</option>
                  <option value="5">5 phút (Review chi tiết)</option>
                  <option value="10">10 phút (Tóm tắt full)</option>
                </select>
              </label>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
              <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
                <span>Khóa tên nhân vật / Thuật ngữ (tùy chọn)</span>
                <input
                  value={characterLock}
                  onChange={(e) => setCharacterLock(e.target.value)}
                  placeholder="VD: Tiêu Viêm, Dược Lão, Đấu Đế…"
                  style={{ minHeight: "34px", padding: "0 9px", borderRadius: "8px 2px 8px 2px", border: "1px solid rgb(255 255 255 / 14%)", background: "#0d0d10", color: "#f8fafc", fontSize: "11.5px" }}
                />
              </label>
              <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
                <span>Chỉ thị riêng cho AI (tùy chọn)</span>
                <input
                  value={customInstructions}
                  onChange={(e) => setCustomInstructions(e.target.value)}
                  placeholder="VD: Cà khịa hài hước, đặt câu hỏi cuối clip…"
                  style={{ minHeight: "34px", padding: "0 9px", borderRadius: "8px 2px 8px 2px", border: "1px solid rgb(255 255 255 / 14%)", background: "#0d0d10", color: "#f8fafc", fontSize: "11.5px" }}
                />
              </label>
            </div>

            <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
              <span>Phụ đề / Kịch bản gốc của video thành phẩm</span>
              <textarea
                rows={7}
                value={sourceText}
                onChange={(e) => setSourceText(e.target.value)}
                placeholder="Chọn video thành phẩm ở trên để tự nạp phụ đề thật, hoặc dán SRT gốc vào đây…"
                style={{ padding: "8px 10px", borderRadius: "8px 2px 8px 2px", border: "1px solid rgb(255 255 255 / 14%)", background: "#0d0d10", color: "#f8fafc", fontSize: "12px", resize: "vertical" }}
              />
            </label>

            {error && <p role="alert" style={{ color: "#fda4af", margin: 0, fontSize: "12px" }}>{error}</p>}

            <button type="button" className="btn primary" disabled={loading || !connected} onClick={() => generateRecap()} style={{ minHeight: "38px" }}>
              {loading ? "AI đang viết lại kịch bản…" : "Viết lại kịch bản Review + Gói SEO"}
            </button>
          </section>

          {/* Output Panel */}
          <section className="panel" style={{ padding: "16px 18px", display: "flex", flexDirection: "column", gap: "12px" }}>
            {!recap ? (
              <div style={{ padding: "28px 12px", textAlign: "center" }}>
                <strong style={{ display: "block", fontSize: "14px" }}>Kịch bản viết lại từ video thành phẩm sẽ hiện ở đây</strong>
                <p className="muted" style={{ fontSize: "12px", marginTop: "6px" }}>
                  Chọn 1 video đã xuất ở bên trái → AI tự đọc phụ đề gốc và viết lại hoàn toàn lời kể mới kèm Hook 3 giây đầu, 3 tiêu đề CTR, chữ Thumbnail &amp; bộ SEO YouTube.
                </p>
              </div>
            ) : (
              <>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "8px" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                    <strong style={{ fontSize: "14px", color: "#fca5a5" }}>
                      {recap.used_ai ? `Đã viết lại bằng AI (${recap.model})` : "Kịch bản khung sẵn (kết nối AI để viết sâu hơn)"}
                    </strong>
                    {typeof recap.anti_reuse_score === "number" && (
                      <span
                        title="Tỷ lệ từ ngữ viết mới hoàn toàn so với phụ đề gốc (≥75% an toàn tránh Reused Content)"
                        style={{
                          padding: "2px 8px",
                          borderRadius: "999px",
                          fontSize: "11px",
                          fontWeight: 700,
                          background: recap.anti_reuse_score >= 75 ? "rgba(34,197,94,0.16)" : (recap.anti_reuse_score >= 50 ? "rgba(245,158,11,0.18)" : "rgba(239,68,68,0.2)"),
                          color: recap.anti_reuse_score >= 75 ? "#86efac" : (recap.anti_reuse_score >= 50 ? "#fde68a" : "#fca5a5"),
                          border: `1px solid ${recap.anti_reuse_score >= 75 ? "rgba(34,197,94,0.4)" : "rgba(245,158,11,0.4)"}`,
                        }}
                      >
                        🛡️ Độ mới Anti-Reuse: {recap.anti_reuse_score}%
                      </span>
                    )}
                  </div>
                  <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
                    <button
                      type="button"
                      className="btn"
                      onClick={() => copyText("script", (recap.scenes || []).map((s) => `[${s.time_range}] ${s.narration}`).join("\n\n"))}
                    >
                      {copied === "script" ? "✓ Đã copy" : "Copy lời đọc"}
                    </button>
                    <button type="button" className="btn" onClick={downloadRecapSrt}>
                      ⬇️ Tải SRT mới
                    </button>
                    <button type="button" className="btn" onClick={() => openThumbnailWithRecap(false)}>
                      🎨 Thumbnail 16:9
                    </button>
                    <button type="button" className="btn" onClick={() => openThumbnailWithRecap(true)}>
                      📱 Gửi sang Shorts 9:16
                    </button>
                  </div>
                </div>

                {/* 1-Click Re-process Selected Video with Rewritten Script */}
                <div style={{ padding: "11px 13px", borderRadius: "10px 3px 10px 3px", border: "1px solid rgb(239 68 68 / 42%)", background: "linear-gradient(145deg, rgb(220 38 38 / 12%), rgba(17,17,20,0.9))", display: "flex", flexDirection: "column", gap: "8px" }}>
                  <strong style={{ fontSize: "12.5px", color: "#fca5a5" }}>Áp dụng kịch bản mới này để xử lý lại chính video đã chọn (Lồng giọng &amp; Vietsub Pro)</strong>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))", gap: "7px", fontSize: "11.5px" }}>
                    <select value={applyMode} onChange={(e) => setApplyMode(e.target.value)} style={{ minHeight: "34px", padding: "0 8px", borderRadius: "8px 2px 8px 2px", border: "1px solid rgb(255 255 255 / 14%)", background: "#0b0b0d", color: "#f8fafc" }}>
                      <option value="voice">Lồng tiếng + Vietsub mới</option>
                      <option value="subtitle">Chỉ gắn Vietsub mới</option>
                    </select>
                    <select value={applyVoice} onChange={(e) => setApplyVoice(e.target.value)} style={{ minHeight: "34px", padding: "0 8px", borderRadius: "8px 2px 8px 2px", border: "1px solid rgb(255 255 255 / 14%)", background: "#0b0b0d", color: "#f8fafc" }}>
                      <option value="Trúc Ly">Giọng Trúc Ly (Nữ)</option>
                      <option value="Hải Đăng">Giọng Hải Đăng (Nam)</option>
                      <option value="Hoài My">Giọng Hoài My (Nữ)</option>
                      <option value="Nam Minh">Giọng Nam Minh (Nam)</option>
                    </select>
                    <select value={applyVoiceEnhance} onChange={(e) => setApplyVoiceEnhance(e.target.value)} style={{ minHeight: "34px", padding: "0 8px", borderRadius: "8px 2px 8px 2px", border: "1px solid rgb(255 255 255 / 14%)", background: "#0b0b0d", color: "#f8fafc" }}>
                      <option value="studio">Chất âm: Studio rõ nét</option>
                      <option value="warm">Chất âm: Ấm kể chuyện</option>
                      <option value="crisp">Chất âm: Sắc nét Shorts</option>
                      <option value="none">Chất âm: Mặc định</option>
                    </select>
                    <select value={applySubAnim} onChange={(e) => setApplySubAnim(e.target.value)} style={{ minHeight: "34px", padding: "0 8px", borderRadius: "8px 2px 8px 2px", border: "1px solid rgb(255 255 255 / 14%)", background: "#0b0b0d", color: "#f8fafc" }}>
                      <option value="karaoke">Vietsub: Karaoke CapCut</option>
                      <option value="pop">Vietsub: Nảy chữ Pop</option>
                      <option value="fade">Vietsub: Hiện mượt Fade</option>
                      <option value="none">Vietsub: Tĩnh</option>
                    </select>
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                    <label style={{ display: "inline-flex", alignItems: "center", gap: "6px", fontSize: "11.5px", cursor: "pointer" }}>
                      <input type="checkbox" checked={applyDucking} onChange={(e) => setApplyDucking(e.target.checked)} style={{ accentColor: "#ef4444" }} />
                      <span>Tự hạ nhỏ nhạc nền khi giọng AI đọc (Auto-Ducking)</span>
                    </label>
                    <button
                      type="button"
                      className="btn primary"
                      disabled={!connected || !selectedVideoKey || applyJob?.status === "processing"}
                      onClick={reprocessWithNewScript}
                      style={{ minHeight: "34px", fontWeight: 700 }}
                      title={!selectedVideoKey ? "Chọn 1 video ở danh sách bên trái trước" : "Chạy lại pipeline với kịch bản mới này"}
                    >
                      {applyJob?.status === "processing"
                        ? `Đang xử lý lại ${applyJob.progress || 0}%…`
                        : "▶ Xử lý lại theo kịch bản mới"}
                    </button>
                  </div>
                  {applyJob && (
                    <div style={{ display: "flex", flexDirection: "column", gap: "5px" }}>
                      {applyJob.status === "processing" && (
                        <div style={{ height: "6px", borderRadius: "999px", background: "rgb(255 255 255 / 10%)", overflow: "hidden" }}>
                          <div style={{ height: "100%", width: `${Math.max(4, applyJob.progress || 0)}%`, background: "linear-gradient(90deg, #dc2626, #ef4444)", transition: "width 250ms ease" }} />
                        </div>
                      )}
                      <small style={{ color: applyJob.status === "error" ? "#fda4af" : "#fecaca", fontSize: "11.5px" }}>
                        {applyJob.message}
                      </small>
                      {applyJob.status === "completed" && applyJob.videoUrl && (
                        <div style={{ marginTop: "8px", display: "flex", flexDirection: "column", gap: "8px" }}>
                          <video
                            key={applyJob.videoUrl}
                            src={applyJob.videoUrl}
                            controls
                            playsInline
                            preload="metadata"
                            style={{ width: "100%", maxHeight: "340px", borderRadius: "10px", background: "#000", border: "1px solid rgb(255 255 255 / 12%)" }}
                          />
                          <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                            <button
                              type="button"
                              className="btn primary"
                              style={{ minHeight: "32px", fontSize: "12px" }}
                              onClick={() => void client.downloadFile(applyJob.downloadPath, `${applyJob.videoId}_${applyJob.mode}.mp4`)}
                            >
                              Tải video thành phẩm
                            </button>
                            <button
                              type="button"
                              className="btn secondary"
                              style={{ minHeight: "32px", fontSize: "12px" }}
                              onClick={() => void client.downloadFile(`${applyJob.downloadPath}&output_format=txt`, `${applyJob.videoId}_srt.txt`)}
                            >
                              Tải SRT (Text)
                            </button>
                            <button
                              type="button"
                              className="btn secondary"
                              style={{ minHeight: "32px", fontSize: "12px", borderColor: "rgb(239 68 68 / 50%)", color: "#fecaca" }}
                              onClick={() => openCapCutManualEditor({
                                video_id: applyJob.videoId,
                                title: title || applyJob.videoId,
                                channel: applyJob.channel || "default",
                                mode: applyJob.mode || "voiceover",
                              })}
                            >
                              ✂️ Chỉnh tay kiểu CapCut
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {recap.hook_3s && (
                  <div style={{ padding: "10px 12px", borderRadius: "9px 3px 9px 3px", border: "1px solid rgb(245 158 11 / 35%)", background: "rgb(245 158 11 / 10%)", fontSize: "12.5px" }}>
                    <strong style={{ color: "#fde68a", display: "block", fontSize: "11px", marginBottom: "2px" }}>HOOK 3 GIÂY ĐẦU</strong>
                    {recap.hook_3s}
                  </div>
                )}

                {recap.titles?.length > 0 && (
                  <div>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", flexWrap: "wrap", marginBottom: "6px" }}>
                      <strong style={{ fontSize: "12px" }}>3 Tiêu đề CTR cao · Áp dụng đăng ngay hoặc hẹn giờ</strong>
                      <div style={{ display: "flex", gap: "4px", alignItems: "center" }}>
                        {[["youtube", "YouTube"], ["facebook", "Facebook"], ["tiktok", "TikTok"]].map(([pk, plbl]) => (
                          <button
                            key={pk}
                            type="button"
                            onClick={() => setPublishPlatform(pk)}
                            style={{
                              padding: "2px 8px",
                              borderRadius: "6px 2px 6px 2px",
                              border: `1px solid ${publishPlatform === pk ? "rgb(239 68 68 / 65%)" : "rgb(255 255 255 / 12%)"}`,
                              background: publishPlatform === pk ? "rgb(220 38 38 / 20%)" : "rgba(255,255,255,0.03)",
                              color: publishPlatform === pk ? "#fecaca" : "#94a3b8",
                              fontSize: "10.5px",
                              fontWeight: publishPlatform === pk ? 700 : 500,
                              cursor: "pointer",
                            }}
                          >
                            {plbl}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                      {recap.titles.map((t, i) => {
                        const openWithCtr = (scheduleMode) => {
                          const picked = libraryVideos.find((v) => `${v.channel}:${v.video_id}` === selectedVideoKey);
                          if (!picked) {
                            setError("Hãy chọn 1 video ở danh sách bên trái trước khi áp dụng tiêu đề đăng.");
                            return;
                          }
                          if (publishPlatform === "youtube" && !ytConnection?.channel?.id) {
                            setError("Chưa kết nối kênh YouTube — hãy kết nối ở mục Cài đặt hoặc chọn Facebook / TikTok.");
                            return;
                          }
                          setError("");
                          const hashLine = (recap.hashtags || []).join(" ");
                          const seoDesc = [recap.seo_description || "", hashLine].filter(Boolean).join("\n\n");
                          setPublishDialogItem({
                            platform: publishPlatform,
                            item: {
                              video_id: picked.video_id,
                              channel: picked.channel || "default",
                              mode: picked.mode || "voiceover",
                              title: picked.title || picked.video_id,
                              studioTitle: t,
                              studioDescription: seoDesc,
                              studioTags: (recap.hashtags || []).map((h) => String(h).replace(/^#/, "")),
                              initialScheduleMode: scheduleMode,
                            },
                          });
                        };
                        return (
                          <div key={i} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", padding: "7px 9px", borderRadius: "7px 2px 7px 2px", background: "rgb(255 255 255 / 3%)", border: "1px solid rgb(255 255 255 / 7%)", fontSize: "12px", flexWrap: "wrap" }}>
                            <span style={{ flex: "1 1 200px" }}>{i + 1}. {t}</span>
                            <div style={{ display: "flex", gap: "5px", flexShrink: 0 }}>
                              <button type="button" className="btn primary" style={{ padding: "3px 8px", fontSize: "10.5px", minHeight: "26px" }} onClick={() => openWithCtr("now")}>
                                🚀 Đăng ngay
                              </button>
                              {publishPlatform === "youtube" && (
                                <button type="button" className="btn secondary" style={{ padding: "3px 8px", fontSize: "10.5px", minHeight: "26px" }} onClick={() => openWithCtr("scheduled")}>
                                  🕒 Hẹn giờ
                                </button>
                              )}
                              <button type="button" className="btn" style={{ padding: "3px 7px", fontSize: "10.5px", minHeight: "26px" }} onClick={() => copyText(`t${i}`, t)}>
                                {copied === `t${i}` ? "✓" : "Copy"}
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                <div>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "6px" }}>
                    <strong style={{ fontSize: "12px" }}>Biên tập kịch bản trực tiếp ({recap.scenes?.length || 0} phân đoạn)</strong>
                    <button
                      type="button"
                      className="btn"
                      style={{ padding: "2px 8px", fontSize: "11px" }}
                      onClick={() => setRecap((prev) => ({
                        ...prev,
                        scenes: [...(prev?.scenes || []), { index: (prev?.scenes?.length || 0) + 1, time_range: "00:00 - 00:15", narration: "", visual_cue: "Cảnh bổ sung" }],
                      }))}
                    >
                      + Thêm cảnh
                    </button>
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                    {(recap.scenes || []).map((sc, i) => {
                      const wordCount = String(sc.narration || "").trim().split(/\s+/).filter(Boolean).length;
                      const estSec = Math.max(1, Math.round(wordCount / 3.8));
                      return (
                        <div key={i} style={{ padding: "9px 11px", borderRadius: "9px 3px 9px 3px", border: "1px solid rgb(255 255 255 / 8%)", background: "rgb(255 255 255 / 2%)", fontSize: "12px", display: "flex", flexDirection: "column", gap: "6px" }}>
                          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "6px", flexWrap: "wrap", fontSize: "11px", color: "#fca5a5" }}>
                            <strong>Cảnh #{sc.index || i + 1} · {sc.time_range} · <span className="muted" style={{ fontWeight: 500 }}>{wordCount} từ (~{estSec}s đọc)</span></strong>
                            <div style={{ display: "flex", gap: "4px", flexWrap: "wrap" }}>
                              {[["shorter", "✂️ Ngắn hơn"], ["dramatic", "🔥 Gắt hơn"], ["funny", "😂 Hài hơn"]].map(([dir, lbl]) => (
                                <button
                                  key={dir}
                                  type="button"
                                  className="btn"
                                  disabled={!connected || sceneRewriteBusy === `${i}:${dir}`}
                                  onClick={() => rewriteSceneAt(i, dir)}
                                  style={{ padding: "1px 6px", fontSize: "10px", minHeight: "22px" }}
                                >
                                  {sceneRewriteBusy === `${i}:${dir}` ? "…" : lbl}
                                </button>
                              ))}
                              {(recap.scenes?.length || 0) > 1 && (
                                <button
                                  type="button"
                                  className="btn"
                                  style={{ padding: "1px 6px", fontSize: "10px", minHeight: "22px", color: "#fda4af" }}
                                  onClick={() => setRecap((prev) => ({ ...prev, scenes: prev.scenes.filter((_, idx) => idx !== i) }))}
                                >
                                  ✕
                                </button>
                              )}
                            </div>
                          </div>
                          {sc.visual_cue && <small className="muted" style={{ fontSize: "10.5px" }}>🎬 {sc.visual_cue}</small>}
                          <textarea
                            rows={2}
                            value={sc.narration || ""}
                            onChange={(e) => updateSceneNarration(i, e.target.value)}
                            style={{ width: "100%", padding: "6px 8px", borderRadius: "7px", border: "1px solid rgba(255,255,255,0.12)", background: "#0b0b0d", color: "#f8fafc", fontSize: "12px", lineHeight: 1.45, resize: "vertical" }}
                          />
                        </div>
                      );
                    })}
                  </div>
                </div>

                {recap.seo_description && (
                  <div style={{ padding: "9px 11px", borderRadius: "8px 2px 8px 2px", background: "rgb(255 255 255 / 3%)", fontSize: "11.5px" }}>
                    <strong style={{ display: "block", marginBottom: "4px" }}>Mô tả SEO &amp; Hashtag</strong>
                    <p className="muted" style={{ margin: "0 0 6px" }}>{recap.seo_description}</p>
                    <div style={{ color: "#fca5a5" }}>{(recap.hashtags || []).join(" ")}</div>
                  </div>
                )}
              </>
            )}
          </section>
        </div>
      )}

      {activeTab === "calendar" && (
        <section className="panel" style={{ padding: "16px 18px", display: "flex", flexDirection: "column", gap: "12px" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "10px" }}>
            <div>
              <h2 style={{ margin: 0 }}>Kế hoạch nội dung AI (7–14 ngày)</h2>
              <p className="muted" style={{ margin: "2px 0 0", fontSize: "12px" }}>AI tự lên lịch xen kẽ Video dài 16:9 &amp; Shorts 9:16 kèm giờ vàng đăng · gắn video thành phẩm để đăng ngay.</p>
            </div>
            <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", alignItems: "center" }}>
              <input
                value={calCustomNiche}
                onChange={(e) => setCalCustomNiche(e.target.value)}
                placeholder="Nhập ngách kênh (VD: Review Tiên Hiệp 3D)…"
                style={{ minHeight: "34px", minWidth: "200px", padding: "0 10px", borderRadius: "8px 2px 8px 2px", border: "1px solid rgb(255 255 255 / 14%)", background: "#0d0d10", color: "#f8fafc", fontSize: "12px" }}
              />
              <select value={calNiche} onChange={(e) => setCalNiche(e.target.value)} style={{ minHeight: "34px", padding: "0 8px", borderRadius: "8px 2px 8px 2px", border: "1px solid rgb(255 255 255 / 14%)", background: "#0d0d10", color: "#f8fafc", fontSize: "12px" }}>
                <option value="review">Review Phim / Anime</option>
                <option value="knowledge">Kiến thức / Tài liệu</option>
              </select>
              <select value={String(calDaysCount)} onChange={(e) => setCalDaysCount(Number(e.target.value))} style={{ minHeight: "34px", padding: "0 8px", borderRadius: "8px 2px 8px 2px", border: "1px solid rgb(255 255 255 / 14%)", background: "#0d0d10", color: "#f8fafc", fontSize: "12px" }}>
                <option value="7">7 ngày</option>
                <option value="14">14 ngày</option>
              </select>
              <button type="button" className="btn primary" disabled={calBusy} onClick={generateAiCalendar}>
                {calBusy ? "AI đang lập lịch…" : `🤖 AI Lập lịch ${calDaysCount} ngày`}
              </button>
              {calendar.length > 0 && (
                <button type="button" className="btn secondary" onClick={exportCalendarCsv}>
                  ⬇️ Xuất CSV
                </button>
              )}
            </div>
          </div>

          {calendar.length > 0 && (() => {
            const doneCount = calendar.filter((c) => c.done).length;
            const pct = Math.round((doneCount / calendar.length) * 100);
            return (
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "10px", flexWrap: "wrap", padding: "8px 10px", borderRadius: "8px", background: "rgba(255,255,255,0.03)", border: "1px solid rgba(255,255,255,0.08)" }}>
                <div style={{ display: "flex", alignItems: "center", gap: "10px", flex: "1 1 220px" }}>
                  <span style={{ fontSize: "11.5px", fontWeight: 700 }}>Tiến độ: {doneCount}/{calendar.length} ngày ({pct}%)</span>
                  <div style={{ flex: 1, maxWidth: "180px", height: "6px", borderRadius: 999, background: "rgba(255,255,255,0.1)", overflow: "hidden" }}>
                    <div style={{ width: `${pct}%`, height: "100%", background: "linear-gradient(90deg,#dc2626,#f59e0b)", transition: "width 200ms" }} />
                  </div>
                </div>
                <div style={{ display: "flex", gap: "4px" }}>
                  {[["all", "Tất cả"], ["todo", "Chưa làm"], ["done", "Đã xong"]].map(([fk, fl]) => (
                    <button key={fk} type="button" style={{ ...pillBtn(calFilter === fk), padding: "3px 9px", fontSize: "11px" }} onClick={() => setCalFilter(fk)}>
                      {fl}
                    </button>
                  ))}
                </div>
              </div>
            );
          })()}

          {calendar.length === 0 ? (
            <p className="muted" style={{ fontSize: "12.5px" }}>Nhập ngách kênh rồi bấm <strong>🤖 AI Lập lịch 14 ngày</strong> để AI tự sinh lịch đăng tối ưu cho 2 tuần tới.</p>
          ) : (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(245px, 1fr))", gap: "10px" }}>
              {calendar
                .map((day, idx) => ({ day, idx }))
                .filter(({ day }) => (calFilter === "todo" ? !day.done : (calFilter === "done" ? day.done : true)))
                .map(({ day, idx }) => {
                  const linkedVideo = libraryVideos.find((v) => `${v.channel}:${v.video_id}` === day.videoKey);
                  return (
                    <div key={day.id} style={{ padding: "10px 12px", borderRadius: "10px 3px 10px 3px", border: `1px solid ${day.done ? "rgb(34 197 94 / 45%)" : "rgb(255 255 255 / 9%)"}`, background: day.done ? "rgb(34 197 94 / 7%)" : "#111114", display: "flex", flexDirection: "column", gap: "7px" }}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: "11.5px", gap: "4px" }}>
                        <strong style={{ color: "#fca5a5" }}>{day.dateLabel}</strong>
                        <span style={{ fontSize: "10px", padding: "1px 6px", borderRadius: 4, background: "rgba(250,204,21,0.14)", color: "#fde047", fontWeight: 700 }}>
                          🕒 {day.bestTime || "18:00"}
                        </span>
                        <label style={{ display: "inline-flex", alignItems: "center", gap: "4px", cursor: "pointer", fontSize: "11px" }}>
                          <input
                            type="checkbox"
                            checked={day.done}
                            onChange={(e) => {
                              const next = calendar.map((c, i) => (i === idx ? { ...c, done: e.target.checked } : c));
                              saveCalendar(next);
                            }}
                            style={{ accentColor: "#22c55e" }}
                          />
                          <span>Xong</span>
                        </label>
                      </div>
                      <div style={{ display: "flex", gap: "4px", flexWrap: "wrap", fontSize: "10px" }}>
                        <span style={{ padding: "1px 6px", borderRadius: 4, background: "rgba(239,68,68,0.16)", color: "#fecaca", fontWeight: 700 }}>
                          {day.format || "Video 16:9"}
                        </span>
                        <span style={{ padding: "1px 6px", borderRadius: 4, background: "rgba(255,255,255,0.08)", color: "#cbd5e1", textTransform: "uppercase" }}>
                          {day.platform || "youtube"}
                        </span>
                      </div>
                      <textarea
                        rows={2}
                        value={day.topic}
                        onChange={(e) => {
                          const next = calendar.map((c, i) => (i === idx ? { ...c, topic: e.target.value } : c));
                          saveCalendar(next);
                        }}
                        style={{ width: "100%", padding: "6px 7px", borderRadius: "7px 2px 7px 2px", border: "1px solid rgb(255 255 255 / 10%)", background: "#0b0b0d", color: "#f1f5f9", fontSize: "11.5px", resize: "none" }}
                      />
                      {day.hook_3s && <small className="muted" style={{ fontSize: "10.5px" }}>💡 Hook: {day.hook_3s}</small>}
                      <select
                        value={day.videoKey || ""}
                        onChange={(e) => {
                          const next = calendar.map((c, i) => (i === idx ? { ...c, videoKey: e.target.value } : c));
                          saveCalendar(next);
                        }}
                        style={{ minHeight: "28px", padding: "0 6px", borderRadius: "6px", border: "1px solid rgba(255,255,255,0.12)", background: "#0b0b0d", color: "#cbd5e1", fontSize: "10.5px" }}
                      >
                        <option value="">Gắn video thành phẩm vào ngày này…</option>
                        {libraryVideos.filter((v) => v.is_output).map((v) => (
                          <option key={`${v.channel}:${v.video_id}`} value={`${v.channel}:${v.video_id}`}>{v.title || v.video_id}</option>
                        ))}
                      </select>
                      <div style={{ display: "flex", gap: "5px", marginTop: "auto", flexWrap: "wrap" }}>
                        <button
                          type="button"
                          className="btn"
                          style={{ flex: 1, fontSize: "10.5px", padding: "3px 6px" }}
                          onClick={() => { setActiveTab("recap"); generateRecap(day.topic); }}
                        >
                          Viết kịch bản
                        </button>
                        {linkedVideo ? (
                          <button
                            type="button"
                            className="btn primary"
                            style={{ fontSize: "10.5px", padding: "3px 7px" }}
                            onClick={() => {
                              const plat = day.platform || "youtube";
                              setPublishDialogItem({
                                platform: plat,
                                item: {
                                  video_id: linkedVideo.video_id,
                                  channel: linkedVideo.channel || "default",
                                  mode: linkedVideo.mode || "voiceover",
                                  title: linkedVideo.title || linkedVideo.video_id,
                                  studioTitle: day.topic,
                                  studioDescription: day.hook_3s || day.topic,
                                  initialScheduleMode: plat === "youtube" ? "scheduled" : "now",
                                },
                              });
                            }}
                          >
                            🚀 Đăng
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="btn"
                            style={{ fontSize: "10.5px", padding: "3px 6px" }}
                            onClick={() => router.push("/discover")}
                          >
                            Tìm nguồn
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
            </div>
          )}
        </section>
      )}

      {publishDialogItem && client && publishDialogItem.platform === "youtube" && ytConnection?.channel?.id && (
        <YoutubePublishDialog
          client={client}
          item={publishDialogItem.item}
          connection={ytConnection}
          onClose={() => setPublishDialogItem(null)}
        />
      )}
      {publishDialogItem && client && (publishDialogItem.platform === "facebook" || publishDialogItem.platform === "tiktok") && (
        <SocialPublishDialog
          client={client}
          item={publishDialogItem.item}
          initialProvider={publishDialogItem.platform}
          onClose={() => setPublishDialogItem(null)}
        />
      )}
    </div>
  );
}
