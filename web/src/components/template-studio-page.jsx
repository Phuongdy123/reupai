"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useEngine } from "./engine-provider";
import { ACTIVE_JOBS, EngineGate, jobVideoId, progressValue, stageLabel } from "./library-ui";
import { VIETNAMESE_TTS_VOICES, playVoicePreview } from "../lib/tts-voices";
import { releaseBillingToken, reserveBillingToken } from "../lib/billing-reserve";
import {
  BUILTIN_STYLE_PRESETS,
  DEFAULT_TEMPLATE_CONFIG,
  normalizeTemplateConfig,
  mergeAiSettingsIntoTemplateConfig,
  buildTemplateProcessPayload,
  readStyleTemplatesLocal,
  saveStyleTemplates,
  syncStyleTemplatesFromEngine,
} from "../lib/style-templates-store";
import "../styles/template-studio.css";

const BOX_COLOR_SWATCHES = [
  { hex: "#7c3aed", label: "Tím nổi bật" },
  { hex: "#101010", label: "Đen" },
  { hex: "#2563eb", label: "Xanh dương" },
  { hex: "#dc2626", label: "Đỏ" },
  { hex: "#db2777", label: "Hồng" },
];

const RATIO_QUICK_OPTIONS = [
  { value: "youtube", label: "16:9 Ngang" },
  { value: "shorts", label: "9:16 Dọc" },
  { value: "facebook", label: "4:5 Vuông" },
  { value: "", label: "Gốc" },
];

const LOGO_CORNERS = [
  { id: "br", label: "Góc dưới phải", box: { x: 81, y: 88, width: 15, height: 9 } },
  { id: "bl", label: "Góc dưới trái", box: { x: 3, y: 88, width: 15, height: 9 } },
  { id: "tr", label: "Góc trên phải", box: { x: 81, y: 3, width: 15, height: 9 } },
  { id: "tl", label: "Góc trên trái", box: { x: 3, y: 3, width: 15, height: 9 } },
];

function compressImageDataUrl(dataUrl, maxWidth = 360, quality = 0.72) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const scale = Math.min(1, maxWidth / Math.max(1, img.naturalWidth));
        const c = document.createElement("canvas");
        c.width = Math.max(1, Math.round(img.naturalWidth * scale));
        c.height = Math.max(1, Math.round(img.naturalHeight * scale));
        c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
        resolve(c.toDataURL("image/jpeg", quality));
      } catch {
        resolve(dataUrl);
      }
    };
    img.onerror = () => resolve(dataUrl);
    img.src = dataUrl;
  });
}

function captureVideoElementFrame(videoEl, maxWidth = 960, quality = 0.8) {
  if (!videoEl || !videoEl.videoWidth || !videoEl.videoHeight) return null;
  try {
    const scale = Math.min(1, maxWidth / videoEl.videoWidth);
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(videoEl.videoWidth * scale));
    c.height = Math.max(1, Math.round(videoEl.videoHeight * scale));
    c.getContext("2d").drawImage(videoEl, 0, 0, c.width, c.height);
    return c.toDataURL("image/jpeg", quality);
  } catch {
    return null;
  }
}

function inferVideoRatioClass(aspectRatio) {
  if (aspectRatio === "shorts") return "ratio-shorts";
  if (aspectRatio === "tiktok") return "ratio-tiktok";
  if (aspectRatio === "facebook") return "ratio-facebook";
  if (aspectRatio === "youtube") return "ratio-youtube";
  return "ratio-auto";
}

function VideoThumbCard({ vid, client, isPreviewing, isChecked, onSelect, onToggleCheck }) {
  const [thumbUrl, setThumbUrl] = useState("");
  const [fallbackVideoUrl, setFallbackVideoUrl] = useState("");

  const loadVideoFrameFallback = useCallback(() => {
    if (!vid.is_downloaded || !vid.video_id || !client) return;
    const ch = encodeURIComponent(vid.channel_key || vid.channel || "default");
    client
      .mediaUrl(`/api/preview/source/${encodeURIComponent(vid.video_id)}?channel=${ch}`, { refresh: true })
      .then((u) => { if (u) setFallbackVideoUrl(u); })
      .catch(() => {});
  }, [vid.is_downloaded, vid.video_id, vid.channel_key, vid.channel, client]);

  useEffect(() => {
    let alive = true;
    let objectUrl = "";
    setThumbUrl("");
    setFallbackVideoUrl("");
    const rawCover = String(vid.cover_url || vid.thumbnail || "").trim();
    if (rawCover && /^https?:\/\//i.test(rawCover) && client) {
      client
        .request(`/api/cover?url=${encodeURIComponent(rawCover)}`)
        .then(async (resp) => {
          if (!resp.ok) throw new Error("cover_failed");
          const blob = await resp.blob();
          if (!blob.type.startsWith("image/") || !blob.size) throw new Error("not_image");
          objectUrl = URL.createObjectURL(blob);
          if (alive) setThumbUrl(objectUrl);
          else URL.revokeObjectURL(objectUrl);
        })
        .catch(() => {
          if (alive) loadVideoFrameFallback();
        });
    } else if (rawCover) {
      setThumbUrl(rawCover);
    } else {
      loadVideoFrameFallback();
    }
    return () => {
      alive = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [vid.video_id, vid.cover_url, vid.thumbnail, client, loadVideoFrameFallback]);

  const handleThumbError = () => {
    setThumbUrl("");
    loadVideoFrameFallback();
  };

  return (
    <div
      className={`tpl-video-card ${isPreviewing ? "is-previewing" : ""}`}
      onClick={onSelect}
    >
      <div className="tpl-video-thumb-box">
        <input
          type="checkbox"
          className="tpl-video-thumb-check"
          checked={isChecked}
          onClick={(e) => e.stopPropagation()}
          onChange={onToggleCheck}
        />
        {isPreviewing && <span className="tpl-video-thumb-playing">Đang xem</span>}
        {thumbUrl ? (
          <img src={thumbUrl} alt={vid.title || vid.video_id} loading="lazy" onError={handleThumbError} />
        ) : fallbackVideoUrl ? (
          <video
            src={fallbackVideoUrl}
            muted
            playsInline
            preload="auto"
            crossOrigin="anonymous"
            onLoadedMetadata={(e) => {
              const dur = e.currentTarget.duration || 0;
              e.currentTarget.currentTime = dur > 1 ? Math.min(3, dur * 0.2) : 0.2;
            }}
          />
        ) : null}
        <span className={`tpl-video-thumb-badge ${vid.is_downloaded ? "" : "is-pending"}`}>
          {vid.is_downloaded ? "✓ Đã tải" : "Chưa tải"}
        </span>
      </div>
      <div className="tpl-video-card-body">
        <div className="tpl-video-row-title">{vid.title || vid.video_id}</div>
        <div className="tpl-video-row-meta">{vid.video_id}</div>
      </div>
    </div>
  );
}

export function TemplateStudioPage() {
  const { client, status, connect, check } = useEngine();
  const storage = typeof window !== "undefined" ? window.localStorage : null;

  const [templates, setTemplates] = useState([]);
  const [activeTemplateId, setActiveTemplateId] = useState("");
  const [templateName, setTemplateName] = useState("Mẫu Video 16:9 Tím");
  const [config, setConfig] = useState(() => normalizeTemplateConfig(DEFAULT_TEMPLATE_CONFIG));
  const [logoAspectRatio, setLogoAspectRatio] = useState(1);
  const [inspectorTab, setInspectorTab] = useState("sub"); // sub | logo | audio

  // Sample upload (image OR video)
  const [sampleImageData, setSampleImageData] = useState(null);
  const [sampleVideoUrl, setSampleVideoUrl] = useState("");
  const [sampleVideoDuration, setSampleVideoDuration] = useState(0);
  const [sampleVideoTime, setSampleVideoTime] = useState(0);
  const [sampleFileName, setSampleFileName] = useState("");
  const sampleVideoRef = useRef(null);

  // AI analysis state
  const [aiPrompt, setAiPrompt] = useState("Phân tích bố cục, màu nền phụ đề, vị trí logo từ mẫu và đối chiếu với video gốc.");
  const [aiBusy, setAiBusy] = useState(false);
  const [aiAnswer, setAiAnswer] = useState("");
  const [lastAiSettings, setLastAiSettings] = useState(null);
  const [lastAiCompared, setLastAiCompared] = useState(false);
  const [targetBlurPct, setTargetBlurPct] = useState(null);
  const [targetCustomBlurPct, setTargetCustomBlurPct] = useState(null);
  const [comparedWithTarget, setComparedWithTarget] = useState(false);
  const previewStageCardRef = useRef(null);

  // Video library & target selection
  const [videos, setVideos] = useState([]);
  const [videoSearch, setVideoSearch] = useState("");
  const [videoFilter, setVideoFilter] = useState("downloaded");
  const [previewVideo, setPreviewVideo] = useState(null);
  const [previewStreamUrl, setPreviewStreamUrl] = useState("");
  const [previewDownloading, setPreviewDownloading] = useState(false);
  const [selectedBatchIds, setSelectedBatchIds] = useState(() => new Set());
  const [previewCaption, setPreviewCaption] = useState("Thấy hậu bối có bảo vật là nhăm nhe cướp?");
  const [customUrlInput, setCustomUrlInput] = useState("");
  const [showSafeZone, setShowSafeZone] = useState(false);
  const [karaokeWordIdx, setKaraokeWordIdx] = useState(0);
  const [dragKind, setDragKind] = useState(null);
  const targetVideoRef = useRef(null);
  const stageFrameRef = useRef(null);

  // Processing & status
  const [busyProcess, setBusyProcess] = useState(false);
  const [statusMessage, setStatusMessage] = useState("");
  const [errorMessage, setErrorMessage] = useState("");
  const [activeJobTrack, setActiveJobTrack] = useState(null);
  const [runningJobsList, setRunningJobsList] = useState([]);

  // Auto-discover any running jobs on Local Engine so progress is always visible on the page
  useEffect(() => {
    if (status !== "connected") return undefined;
    let alive = true;
    const pollAll = async () => {
      try {
        const res = await client.json("/api/jobs", { cache: "no-store" });
        const list = Array.isArray(res?.jobs) ? res.jobs : (Array.isArray(res) ? res : []);
        const running = list.filter((j) => ACTIVE_JOBS.has(String(j?.status || "").toLowerCase()));
        if (alive) setRunningJobsList(running);
      } catch {
        // ignore
      }
    };
    pollAll();
    const timer = setInterval(pollAll, 3000);
    return () => { alive = false; clearInterval(timer); };
  }, [client, status]);

  useEffect(() => {
    if (!activeJobTrack?.video_id || status !== "connected") return undefined;
    if (["completed", "failed", "stopped", "cancelled"].includes(activeJobTrack.status)) return undefined;
    let alive = true;
    const poll = async () => {
      try {
        const qs = new URLSearchParams({
          channel: activeJobTrack.channel || "default",
          mode: activeJobTrack.mode || "voiceover",
        });
        const st = await client.json(
          `/api/jobs/${encodeURIComponent(activeJobTrack.video_id)}?${qs.toString()}`,
          { cache: "no-store" },
        );
        if (!alive || !st) return;
        setActiveJobTrack((prev) => (prev ? {
          ...prev,
          status: st.status || prev.status,
          stage: st.stage || prev.stage,
          progress: Number(st.progress ?? prev.progress ?? 0),
          error: st.error || st.error_message || "",
        } : prev));
      } catch {
        // ignore transient poll errors
      }
    };
    poll();
    const timer = setInterval(poll, 2500);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [activeJobTrack?.video_id, activeJobTrack?.channel, activeJobTrack?.mode, activeJobTrack?.status, client, status]);

  useEffect(() => {
    setTemplates(readStyleTemplatesLocal(storage));
  }, [storage]);

  useEffect(() => {
    if (status !== "connected") return;
    let alive = true;
    syncStyleTemplatesFromEngine(storage, (url, opts) => client.json(url, opts)).then((res) => {
      if (alive && Array.isArray(res.templates)) setTemplates(res.templates);
    });
    return () => { alive = false; };
  }, [status, client, storage]);

  const loadLibraryVideos = useCallback(async () => {
    if (status !== "connected") return;
    try {
      const [libRes, dlRes] = await Promise.all([
        client.json("/api/library/videos?limit=500", { cache: "no-store" }).catch(() => ({ videos: [] })),
        client.json("/api/downloads", { cache: "no-store" }).catch(() => ({ downloads: [] })),
      ]);
      const dlItems = Array.isArray(dlRes?.downloads) ? dlRes.downloads : (Array.isArray(dlRes?.files) ? dlRes.files : []);
      const dlById = new Map();
      for (const d of dlItems) {
        const id = String(d?.video_id || d?.id || "").trim();
        if (id && !dlById.has(id)) dlById.set(id, d);
      }
      const seenIds = new Set();
      const merged = [];
      for (const v of (libRes?.videos || [])) {
        const id = String(v?.video_id || v?.platform_video_id || "").trim();
        if (!id || seenIds.has(id)) continue;
        seenIds.add(id);
        const dl = dlById.get(id);
        merged.push({
          ...v,
          video_id: id,
          channel_key: v.channel_key || v.channel || dl?.channel || dl?.channel_key || "default",
          is_downloaded: Boolean(v.is_downloaded || v.downloaded || dl),
        });
      }
      for (const [id, dl] of dlById.entries()) {
        if (seenIds.has(id)) continue;
        seenIds.add(id);
        merged.unshift({
          video_id: id,
          title: dl.title || dl.filename || id,
          channel_key: dl.channel || dl.channel_key || "default",
          url: dl.url || dl.source_url || "",
          cover_url: dl.cover_url || dl.thumbnail || "",
          width: dl.width || 0,
          height: dl.height || 0,
          is_downloaded: true,
        });
      }
      merged.sort((a, b) => Number(Boolean(b.is_downloaded)) - Number(Boolean(a.is_downloaded)));
      setVideos(merged);
      setPreviewVideo((prev) => prev || merged.find((v) => v.is_downloaded) || merged[0] || null);
    } catch {
      // ignore initial load error
    }
  }, [client, status]);

  useEffect(() => {
    loadLibraryVideos();
  }, [loadLibraryVideos]);

  useEffect(() => {
    let alive = true;
    setPreviewStreamUrl("");
    setTargetBlurPct(null);
    setTargetCustomBlurPct(null);
    setComparedWithTarget(false);
    if (!previewVideo?.video_id || status !== "connected") return undefined;
    const ch = encodeURIComponent(previewVideo.channel_key || previewVideo.channel || "default");
    const vid = encodeURIComponent(previewVideo.video_id);
    client
      .mediaUrl(`/api/preview/source/${vid}?channel=${ch}`, { refresh: true })
      .then((url) => {
        if (alive) setPreviewStreamUrl(url || "");
      })
      .catch(() => {
        if (alive) setPreviewStreamUrl("");
      });
    return () => { alive = false; };
  }, [previewVideo, client, status]);

  useEffect(() => {
    if (!config.logo_data) {
      setLogoAspectRatio(1);
      return;
    }
    const img = new Image();
    img.onload = () => {
      if (img.naturalWidth && img.naturalHeight) {
        setLogoAspectRatio(img.naturalWidth / img.naturalHeight);
      }
    };
    img.src = config.logo_data;
  }, [config.logo_data]);

  useEffect(() => () => {
    if (sampleVideoUrl) URL.revokeObjectURL(sampleVideoUrl);
  }, [sampleVideoUrl]);

  const filteredVideos = useMemo(() => {
    const q = videoSearch.trim().toLowerCase();
    return videos.filter((v) => {
      if (videoFilter === "downloaded" && !v.is_downloaded) return false;
      if (!q) return true;
      return (
        String(v.title || "").toLowerCase().includes(q)
        || String(v.video_id || "").toLowerCase().includes(q)
        || String(v.channel_name || "").toLowerCase().includes(q)
      );
    });
  }, [videos, videoSearch, videoFilter]);

  const handleSampleFileChange = async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setErrorMessage("");
    setSampleFileName(file.name);
    if (sampleVideoUrl) {
      URL.revokeObjectURL(sampleVideoUrl);
      setSampleVideoUrl("");
    }
    if (file.type.startsWith("video/")) {
      const objUrl = URL.createObjectURL(file);
      setSampleVideoUrl(objUrl);
      setSampleImageData(null);
      return;
    }
    if (!["image/png", "image/jpeg", "image/webp"].includes(file.type) || file.size > 4 * 1024 * 1024) {
      setErrorMessage("Chọn ảnh PNG/JPEG/WebP dưới 4 MB hoặc video MP4/WebM.");
      return;
    }
    const dataUrl = await new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(file);
    });
    if (dataUrl) setSampleImageData(dataUrl);
  };

  const handleCaptureSampleVideoFrame = () => {
    const captured = captureVideoElementFrame(sampleVideoRef.current, 1080, 0.84);
    if (captured) {
      setSampleImageData(captured);
      setStatusMessage("Đã chụp khung hình từ video mẫu.");
    }
  };

  const handleLogoUpload = async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const dataUrl = await new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(file);
    });
    if (!dataUrl) return;
    setConfig((prev) => ({
      ...prev,
      logo_enabled: true,
      logo_data: dataUrl,
      logo_filename: file.name,
    }));
  };

  const handleAnalyzeSample = async () => {
    let activeSample = sampleImageData;
    if (!activeSample && sampleVideoRef.current?.videoWidth) {
      activeSample = captureVideoElementFrame(sampleVideoRef.current, 1080, 0.84);
      if (activeSample) setSampleImageData(activeSample);
    }
    const targetFrame = captureVideoElementFrame(targetVideoRef.current, 960, 0.78);
    if (!activeSample && !targetFrame) {
      setErrorMessage("Hãy tải lên ảnh/video mẫu hoặc chọn video đã tải để AI phân tích.");
      return;
    }
    setAiBusy(true);
    setErrorMessage("");
    setStatusMessage("");
    try {
      const res = await client.json("/api/assistant", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: aiPrompt.trim() || "Phân tích ảnh mẫu và đối chiếu video gốc.",
          kind: "blur_sample",
          mode: config.mode,
          image_data: activeSample || targetFrame,
          target_image_data: activeSample && targetFrame ? targetFrame : null,
          video_context: {
            title: previewVideo?.title || templateName || "Video mẫu",
            width: targetVideoRef.current?.videoWidth || previewVideo?.width || 1920,
            height: targetVideoRef.current?.videoHeight || previewVideo?.height || 1080,
            has_target_frame: Boolean(activeSample && targetFrame),
            sample_is_video_frame: !activeSample && Boolean(targetFrame),
          },
        }),
        timeoutMs: 70000,
      });
      const settings = res?.settings || {};
      setAiAnswer(res?.answer || "AI đã phân tích xong mẫu.");
      setLastAiSettings(settings);
      setLastAiCompared(Boolean(activeSample && targetFrame));
      setConfig((prev) => mergeAiSettingsIntoTemplateConfig(prev, settings));
      setComparedWithTarget(Boolean(activeSample && targetFrame));
      setTargetBlurPct(settings.source_subtitle_mode === "none" ? null : (settings.blur_region_pct || null));
      setTargetCustomBlurPct(settings.custom_blur_region_pct || null);
      setStatusMessage("AI đã phân tích xong! Bấm “Áp dụng mẫu này vào video” hoặc “Lưu mẫu” để dùng lại.");
    } catch (err) {
      setErrorMessage(err?.message || "Không thể gọi Gemini. Kiểm tra kết nối trong Cài đặt.");
    } finally {
      setAiBusy(false);
    }
  };

  const handleSaveTemplate = async ({ asNew = false } = {}) => {
    const cleanName = templateName.trim() || `Mẫu AI ${templates.length + 1}`;
    const thumb = sampleImageData ? await compressImageDataUrl(sampleImageData, 320, 0.72) : null;
    const now = Date.now();
    let nextList;
    let nextId;
    if (!asNew && activeTemplateId && templates.some((t) => t.id === activeTemplateId)) {
      nextId = activeTemplateId;
      nextList = templates.map((t) => (t.id === activeTemplateId ? {
        ...t,
        name: cleanName,
        sample_thumbnail: thumb || t.sample_thumbnail,
        ai_summary: aiAnswer || t.ai_summary,
        updated_at: now,
        config: normalizeTemplateConfig(config),
      } : t));
    } else {
      nextId = `tpl_${now}_${Math.random().toString(36).slice(2, 6)}`;
      nextList = [
        {
          id: nextId,
          name: cleanName,
          sample_thumbnail: thumb,
          ai_summary: aiAnswer,
          created_at: now,
          updated_at: now,
          config: normalizeTemplateConfig(config),
        },
        ...templates,
      ];
    }
    const res = await saveStyleTemplates(storage, (url, opts) => client.json(url, opts), nextList);
    setTemplates(res.templates);
    setActiveTemplateId(nextId);
    setTemplateName(cleanName);
    setStatusMessage(`Đã lưu mẫu “${cleanName}”${res.synced ? " và đồng bộ lên Local Engine" : ""}.`);
  };

  const handleApplyLastAiAnalysis = () => {
    if (!lastAiSettings) return;
    setConfig((prev) => mergeAiSettingsIntoTemplateConfig(prev, lastAiSettings));
    setComparedWithTarget(lastAiCompared);
    setTargetBlurPct(lastAiSettings.source_subtitle_mode === "none" ? null : (lastAiSettings.blur_region_pct || null));
    setTargetCustomBlurPct(lastAiSettings.custom_blur_region_pct || null);
    setStatusMessage("Đã áp dụng phân tích AI vào video xem trước!");
    previewStageCardRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const handleSelectTemplate = (tpl, { scrollToPreview = false } = {}) => {
    setActiveTemplateId(tpl.id);
    setTemplateName(tpl.name);
    setConfig(normalizeTemplateConfig(tpl.config));
    if (tpl.sample_thumbnail) setSampleImageData(tpl.sample_thumbnail);
    if (tpl.ai_summary) setAiAnswer(tpl.ai_summary);
    setStatusMessage(`Đã áp dụng mẫu “${tpl.name}” vào video xem trước!`);
    if (scrollToPreview) {
      previewStageCardRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  };

  const handleDeleteTemplate = async (tplId, e) => {
    e.stopPropagation();
    const nextList = templates.filter((t) => t.id !== tplId);
    const res = await saveStyleTemplates(storage, (url, opts) => client.json(url, opts), nextList);
    setTemplates(res.templates);
    if (activeTemplateId === tplId) setActiveTemplateId("");
    setStatusMessage("Đã xóa mẫu cấu hình.");
  };

  const handleDownloadPreviewVideo = async () => {
    if (!previewVideo?.video_id) return;
    setPreviewDownloading(true);
    setErrorMessage("");
    try {
      await client.json("/api/download", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          video_id: previewVideo.video_id,
          channel: previewVideo.channel_key || previewVideo.channel || "default",
          url: previewVideo.url || "",
          title: previewVideo.title || "",
        }),
        timeoutMs: 120000,
      });
      await loadLibraryVideos();
      const ch = encodeURIComponent(previewVideo.channel_key || previewVideo.channel || "default");
      const vid = encodeURIComponent(previewVideo.video_id);
      const url = await client.mediaUrl(`/api/preview/source/${vid}?channel=${ch}`, { refresh: true });
      setPreviewStreamUrl(url || "");
      setStatusMessage("Đã tải video xem trước! Giờ bạn có thể bấm Đối chiếu AI với video này.");
    } catch (err) {
      setErrorMessage(err?.message || "Chưa tải được video xem trước.");
    } finally {
      setPreviewDownloading(false);
    }
  };

  const toggleBatchVideo = (videoId) => {
    setSelectedBatchIds((prev) => {
      const next = new Set(prev);
      if (next.has(videoId)) next.delete(videoId);
      else next.add(videoId);
      return next;
    });
  };

  // Live Karaoke preview sweep timer
  useEffect(() => {
    if (config.subtitle_animation !== "karaoke") {
      setKaraokeWordIdx(0);
      return undefined;
    }
    const words = (previewCaption || "Phụ đề mẫu xem trước").trim().split(/\s+/).filter(Boolean);
    if (!words.length) return undefined;
    const timer = setInterval(() => {
      setKaraokeWordIdx((prev) => (prev + 1) % (words.length + 1));
    }, 360);
    return () => clearInterval(timer);
  }, [config.subtitle_animation, previewCaption]);

  // Direct drag-to-position Subtitle Y & Logo X/Y on video preview stage
  useEffect(() => {
    if (!dragKind) return undefined;
    const onMove = (e) => {
      const rect = stageFrameRef.current?.getBoundingClientRect();
      if (!rect || !rect.width || !rect.height) return;
      const pctX = Math.max(2, Math.min(92, ((e.clientX - rect.left) / rect.width) * 100));
      const pctY = Math.max(8, Math.min(92, ((e.clientY - rect.top) / rect.height) * 100));
      if (dragKind === "sub") {
        setConfig((p) => ({ ...p, subtitle_y_pct: Math.round(pctY) }));
      } else if (dragKind === "logo") {
        setConfig((p) => ({
          ...p,
          logo_region_pct: {
            ...(p.logo_region_pct || { width: 15, height: 9 }),
            x: Math.round(Math.max(2, Math.min(84, pctX - (p.logo_region_pct?.width || 15) / 2))),
            y: Math.round(Math.max(2, Math.min(88, pctY - (p.logo_region_pct?.height || 9) / 2))),
          },
        }));
      }
    };
    const onUp = () => setDragKind(null);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [dragKind]);

  const exportTemplateJson = () => {
    const payload = {
      name: templateName || "Mẫu Video AI ReupAI",
      config: normalizeTemplateConfig(config),
      exported_at: new Date().toISOString(),
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${(templateName || "reupai-template").replace(/[^\w\s-]/g, "").trim() || "reupai-template"}.json`;
    a.click();
    URL.revokeObjectURL(url);
    setStatusMessage("✓ Đã xuất file JSON Mẫu thương hiệu!");
  };

  const importTemplateJson = (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || "{}"));
        const cfg = normalizeTemplateConfig(parsed.config || parsed);
        setConfig(cfg);
        if (parsed.name) setTemplateName(String(parsed.name));
        setStatusMessage(`✓ Đã nhập mẫu “${parsed.name || file.name}” thành công!`);
      } catch {
        setErrorMessage("File JSON mẫu không hợp lệ.");
      }
    };
    reader.readAsText(file, "utf-8");
    event.target.value = "";
  };

  const runProcessForVideos = async (targetList, { previewSeconds = null } = {}) => {
    if (!targetList.length) {
      setErrorMessage("Hãy chọn ít nhất 1 video hoặc dán link video để xử lý theo mẫu.");
      return;
    }
    setBusyProcess(true);
    setErrorMessage("");
    setStatusMessage("");
    let okCount = 0;
    let lastErr = "";
    for (const vid of targetList) {
      let billingToken = null;
      try {
        billingToken = await reserveBillingToken({ videoId: vid.video_id || vid.url, mode: config.mode });
        const isCurrentPreview = previewVideo && vid.video_id && vid.video_id === previewVideo.video_id;
        const payload = buildTemplateProcessPayload(config, vid, {
          videoWidth: isCurrentPreview ? targetVideoRef.current?.videoWidth : vid.width,
          videoHeight: isCurrentPreview ? targetVideoRef.current?.videoHeight : vid.height,
          logoAspectRatio,
          targetBlurRegionPct: isCurrentPreview ? targetBlurPct : null,
          targetCustomBlurPct: isCurrentPreview ? targetCustomBlurPct : null,
        });
        if (previewSeconds && Number(previewSeconds) > 0) {
          payload.preview_seconds = Number(previewSeconds);
        }
        const procRes = await client.json("/api/process", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...payload, ...(billingToken ? { billing_token: billingToken } : {}) }),
        });
        okCount += 1;
        const trackedId = procRes?.video_id || vid.video_id;
        if (trackedId) {
          setActiveJobTrack({
            video_id: trackedId,
            channel: procRes?.channel || vid.channel_key || vid.channel || "default",
            mode: config.mode,
            title: `${previewSeconds ? `[Thử ${previewSeconds}s] ` : ""}${vid.title || trackedId}`,
            status: "processing",
            stage: "starting",
            progress: 5,
            error: "",
          });
        }
      } catch (err) {
        await releaseBillingToken(billingToken);
        lastErr = err?.message || lastErr;
        if ([401, 402, 403].includes(Number(err?.status))) break;
      }
    }
    setBusyProcess(false);
    if (okCount > 0) {
      setStatusMessage(
        previewSeconds
          ? `⚡ Đã gửi chạy thử ${previewSeconds} giây kiểm tra mẫu “${templateName || "hiện tại"}”! Xem tiến trình ngay trên trang.`
          : `Đã gửi xử lý ${okCount}/${targetList.length} video theo mẫu “${templateName || "hiện tại"}”! Xem tiến trình ở Thành phẩm / Lịch sử.`
      );
    } else if (lastErr) {
      setErrorMessage(lastErr);
    }
  };

  const handleRunFromCustomUrl = async () => {
    const url = customUrlInput.trim();
    if (!url) return;
    await runProcessForVideos([{ video_id: "", channel_key: "default", url }]);
  };

  const previewLogoStyle = useMemo(() => {
    if (!config.logo_enabled || !config.logo_data) return null;
    const box = config.logo_region_pct || DEFAULT_TEMPLATE_CONFIG.logo_region_pct;
    const isLandscape = !["shorts", "tiktok"].includes(config.aspect_ratio);
    const widthPct = Math.min(isLandscape ? 12 : 17, Math.max(7, Number(box.width || 11)));
    const isRight = Number(box.x) >= 50;
    const isBottom = Number(box.y) >= 60;
    return {
      width: `${widthPct}%`,
      aspectRatio: `${Math.max(0.4, Math.min(3, logoAspectRatio))}`,
      ...(isRight ? { right: "2.5%" } : { left: `${Math.max(2, box.x)}%` }),
      ...(isBottom ? { bottom: "3.5%" } : { top: `${Math.max(2, box.y)}%` }),
    };
  }, [config.logo_enabled, config.logo_data, config.logo_region_pct, config.aspect_ratio, logoAspectRatio]);

  const previewSubStyle = useMemo(() => {
    const isLandscape = !["shorts", "tiktok"].includes(config.aspect_ratio);
    const basePx = isLandscape ? 17 : 14;
    const fs = config.font_size ? Math.max(12, Math.min(28, Math.round(config.font_size * 0.38))) : basePx;
    return {
      top: `${config.subtitle_y_pct}%`,
      fontSize: `${fs}px`,
      ...(config.subtitle_style === "box" ? { background: config.subtitle_box_color || "#7c3aed" } : {}),
    };
  }, [config.subtitle_y_pct, config.font_size, config.subtitle_style, config.subtitle_box_color, config.aspect_ratio]);

  const batchSelectedVideos = useMemo(
    () => videos.filter((v) => selectedBatchIds.has(v.video_id)),
    [videos, selectedBatchIds],
  );

  if (status !== "connected") {
    return <EngineGate status={status} connect={connect} check={check} title="Mẫu Video AI" />;
  }

  return (
    <div className="tpl-studio-root">
      <div className="tpl-studio-hero">
        <div>
          <h2>Mẫu Video AI · Phân tích Ảnh / Video Mẫu &amp; Áp Cấu Hình 1 Chạm</h2>
          <p>
            Tải ảnh hoặc video mẫu để AI học phong cách → lưu thành Mẫu dùng lại → xem trước trực tiếp 16:9 / 9:16 trên video thật và xử lý ngay.
          </p>
        </div>
        <div className="tpl-row-actions">
          <Link className="btn secondary" href="/outputs">Xem Thành phẩm</Link>
          <Link className="btn secondary" href="/history">Lịch sử Job</Link>
        </div>
      </div>

      {errorMessage && <div className="notice error">{errorMessage}</div>}
      {statusMessage && <div className="notice">{statusMessage}</div>}
      {runningJobsList.length > 0 && !activeJobTrack && (
        <div className="tpl-card" style={{ padding: "12px 16px", borderColor: "rgba(239,68,68,0.35)" }}>
          <div className="tpl-card-head">
            <strong>Đang xử lý ({runningJobsList.length} video)</strong>
            <Link className="btn secondary" style={{ padding: "4px 10px", fontSize: 11.5 }} href="/outputs">
              Xem Thành phẩm
            </Link>
          </div>
          {runningJobsList.map((j) => {
            const jid = jobVideoId(j);
            const pct = progressValue(j.progress);
            return (
              <div key={j.job_key || jid} style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12.5 }}>
                  <span>{j.title || jid}</span>
                  <span>{stageLabel(j.stage)} · {pct}%</span>
                </div>
                <div style={{ width: "100%", height: 6, borderRadius: 999, background: "rgba(255,255,255,0.08)", overflow: "hidden" }}>
                  <div style={{ width: `${Math.max(4, pct)}%`, height: "100%", background: "#ef4444", transition: "width 0.35s ease" }} />
                </div>
              </div>
            );
          })}
        </div>
      )}
      {activeJobTrack && (
        <div
          className="tpl-card"
          style={{
            padding: "12px 16px",
            borderColor: activeJobTrack.status === "completed"
              ? "rgba(34,197,94,0.5)"
              : activeJobTrack.status === "failed"
                ? "rgba(239,68,68,0.6)"
                : "rgba(239,68,68,0.35)",
          }}
        >
          <div className="tpl-card-head">
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <strong>
                {activeJobTrack.status === "completed"
                  ? "✓ Đã xuất xong:"
                  : activeJobTrack.status === "failed"
                    ? "✕ Xử lý thất bại:"
                    : "Đang xử lý:"}
              </strong>
              <span style={{ fontSize: 13 }}>{activeJobTrack.title}</span>
              <span className={`tpl-pill ${activeJobTrack.status === "completed" ? "is-clean" : ""}`}>
                {stageLabel(activeJobTrack.stage)} · {Math.round(activeJobTrack.progress || 0)}%
              </span>
            </div>
            <div className="tpl-row-actions">
              {activeJobTrack.status === "completed" && (
                <Link className="btn primary" style={{ padding: "5px 12px", fontSize: 12 }} href="/outputs">
                  Mở Thành phẩm ngay
                </Link>
              )}
              <button
                type="button"
                className="btn secondary"
                style={{ padding: "4px 8px", fontSize: 11 }}
                onClick={() => setActiveJobTrack(null)}
              >
                Ẩn
              </button>
            </div>
          </div>
          <div style={{ width: "100%", height: 6, borderRadius: 999, background: "rgba(255,255,255,0.08)", overflow: "hidden" }}>
            <div
              style={{
                width: `${Math.max(4, Math.min(100, Math.round(activeJobTrack.progress || 0)))}%`,
                height: "100%",
                background: activeJobTrack.status === "completed" ? "#22c55e" : "#ef4444",
                transition: "width 0.35s ease",
              }}
            />
          </div>
          {activeJobTrack.error && (
            <div style={{ fontSize: 12, color: "#fca5a5" }}>{activeJobTrack.error}</div>
          )}
        </div>
      )}

      <div className="tpl-studio-layout">
        {/* CỘT CHÍNH: XEM TRƯỚC 16:9 + PHÂN TÍCH & MẪU ĐÃ LƯU + CHỌN VIDEO */}
        <div className="tpl-main-col">
          {/* 1. XEM TRƯỚC TRỰC TIẾP 16:9 */}
          <section className="tpl-card" ref={previewStageCardRef}>
            <div className="tpl-card-head">
              <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                <h3>Xem trước trực tiếp trên Video thật</h3>
                {comparedWithTarget && (
                  <span className={`tpl-pill ${targetBlurPct ? "is-warn" : "is-clean"}`}>
                    {targetBlurPct ? "Đã định vị vùng xóa sub gốc" : "✓ Video gốc sạch — không mờ thừa"}
                  </span>
                )}
              </div>
              <div className="tpl-ratio-bar">
                {RATIO_QUICK_OPTIONS.map((opt) => (
                  <button
                    key={opt.value || "auto"}
                    type="button"
                    className={`tpl-ratio-btn ${config.aspect_ratio === opt.value ? "is-active" : ""}`}
                    onClick={() => setConfig((p) => ({ ...p, aspect_ratio: opt.value }))}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {/* 6 Mẫu Pro Dựng Sẵn 1 Chạm */}
            <div className="tpl-preset-chips">
              {BUILTIN_STYLE_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  className="tpl-preset-chip"
                  onClick={() => {
                    setConfig((prev) => normalizeTemplateConfig({ ...prev, ...preset.config }));
                    setTemplateName(preset.name);
                    setStatusMessage(`✓ Đã nạp mẫu dựng sẵn “${preset.name}” — bạn có thể kéo trực tiếp chữ/logo trên video!`);
                  }}
                >
                  <span className="tpl-color-dot" style={{ background: preset.accent }} />
                  {preset.name}
                </button>
              ))}
              <label style={{ display: "inline-flex", alignItems: "center", gap: 5, marginLeft: "auto", fontSize: 11.5, cursor: "pointer", color: "#fde047" }}>
                <input type="checkbox" checked={showSafeZone} onChange={(e) => setShowSafeZone(e.target.checked)} />
                <span>Khung an toàn</span>
              </label>
            </div>

            <div className="tpl-stage-wrap">
              <div ref={stageFrameRef} className={`tpl-stage-frame ${inferVideoRatioClass(config.aspect_ratio)}`}>
                {previewStreamUrl ? (
                  <video
                    ref={targetVideoRef}
                    className="tpl-stage-video"
                    src={previewStreamUrl}
                    controls
                    crossOrigin="anonymous"
                    playsInline
                  />
                ) : (
                  <div className="tpl-stage-placeholder">
                    <strong>{previewVideo ? previewVideo.title || previewVideo.video_id : "Chưa chọn video xem trước"}</strong>
                    <span>
                      {previewVideo
                        ? "Video này chưa tải file gốc về máy. Bấm nút bên dưới để tải xem trước ngay."
                        : "Chọn 1 video từ thư viện bên dưới để xem trước trực tiếp."}
                    </span>
                    {previewVideo && (
                      <button
                        type="button"
                        className="btn primary"
                        disabled={previewDownloading}
                        onClick={handleDownloadPreviewVideo}
                      >
                        {previewDownloading ? "Đang tải video..." : "Tải video để xem trước"}
                      </button>
                    )}
                  </div>
                )}

                {targetBlurPct && config.source_subtitle_mode !== "none" && (
                  <div
                    className="tpl-stage-blur-box"
                    style={{
                      left: `${targetBlurPct.x}%`,
                      top: `${targetBlurPct.y}%`,
                      width: `${targetBlurPct.width}%`,
                      height: `${targetBlurPct.height}%`,
                    }}
                  >
                    <span>Vùng xóa sub gốc</span>
                  </div>
                )}

                <div
                  className={`tpl-stage-sub-overlay is-draggable style-${config.subtitle_style}`}
                  style={previewSubStyle}
                  title="Kéo lên / xuống để chỉnh vị trí dọc phụ đề trực tiếp"
                  onPointerDown={(e) => { e.preventDefault(); setDragKind("sub"); }}
                >
                  {(() => {
                    const txt = previewCaption || "Phụ đề mẫu xem trước";
                    const hiColor = config.subtitle_highlight_color || "#facc15";
                    if (config.subtitle_animation === "karaoke") {
                      return txt.trim().split(/\s+/).map((word, wIdx) => (
                        <span
                          key={wIdx}
                          style={{
                            color: wIdx < karaokeWordIdx ? hiColor : undefined,
                            transition: "color 140ms ease",
                            marginRight: "0.26em",
                            display: "inline-block",
                          }}
                        >
                          {word}
                        </span>
                      ));
                    }
                    if (config.subtitle_keyword_highlight) {
                      return txt.split(/(\b\d+(?:[.,]\d+)?%?\b|\b(?:bảo vật|bí mật|sự thật|cướp|tổng tài|thiên tài|cái kết)\b)/gi).map((part, pIdx) => (
                        pIdx % 2 === 1
                          ? <span key={pIdx} style={{ color: hiColor, fontWeight: 900 }}>{part}</span>
                          : <span key={pIdx}>{part}</span>
                      ));
                    }
                    return txt;
                  })()}
                  {config.bilingual_burn_in && (
                    <span className="tpl-bilingual-orig">看到后辈有宝物就想抢吗？ (Phụ đề gốc song ngữ)</span>
                  )}
                </div>

                {previewLogoStyle && (
                  <div
                    className={`tpl-stage-logo-overlay is-draggable ${config.logo_shape === "circle" ? "is-circle" : "is-rect"}`}
                    style={previewLogoStyle}
                    title="Kéo thả để đặt vị trí Logo tự do"
                    onPointerDown={(e) => { e.preventDefault(); setDragKind("logo"); }}
                  >
                    <img src={config.logo_data} alt="Logo preview" draggable={false} />
                  </div>
                )}

                {showSafeZone && config.aspect_ratio === "shorts" && (
                  <>
                    <div className="tpl-safezone-box" style={{ right: "2%", top: "48%", width: "14%", height: "34%", writingMode: "vertical-rl" }}>LIKE/SHARE</div>
                    <div className="tpl-safezone-box" style={{ left: "3%", right: "3%", bottom: "2%", height: "13%" }}>MÔ TẢ TIKTOK / SHORTS</div>
                  </>
                )}
                {showSafeZone && config.aspect_ratio !== "shorts" && (
                  <div className="tpl-safezone-box" style={{ right: "3%", bottom: "4%", width: "14%", height: "9%" }}>12:34</div>
                )}
              </div>
            </div>

            <div className="tpl-row-actions">
              <input
                type="text"
                className="tpl-input"
                style={{ flex: 1 }}
                value={previewCaption}
                onChange={(e) => setPreviewCaption(e.target.value)}
                placeholder="Nhập câu phụ đề mẫu để xem thử hiển thị..."
              />
              <button
                type="button"
                className="btn secondary"
                disabled={aiBusy || !previewStreamUrl}
                onClick={handleAnalyzeSample}
              >
                {aiBusy ? "Đang đối chiếu..." : "Đối chiếu AI với video này"}
              </button>
            </div>
          </section>

          {/* 2. PHÂN TÍCH ẢNH/VIDEO MẪU + THƯ VIỆN MẪU ĐÃ LƯU */}
          <section className="tpl-card">
            <div className="tpl-card-head">
              <h3>Phân tích Ảnh / Video Mẫu &amp; Thư viện Mẫu đã lưu</h3>
              <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                <button type="button" className="btn secondary" style={{ padding: "3px 8px", fontSize: 11 }} onClick={exportTemplateJson}>
                  ⬇️ Xuất JSON
                </button>
                <label className="btn secondary" style={{ padding: "3px 8px", fontSize: 11, cursor: "pointer", margin: 0 }}>
                  ⬆️ Nhập JSON
                  <input type="file" accept="application/json,.json" onChange={importTemplateJson} style={{ display: "none" }} />
                </label>
                <span className="tpl-pill">{templates.length} mẫu đã lưu</span>
              </div>
            </div>

            <div className="tpl-sample-split">
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                <label className="tpl-dropzone">
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp,video/mp4,video/webm,video/quicktime"
                    onChange={handleSampleFileChange}
                  />
                  <span className="tpl-dropzone-title">
                    {sampleFileName ? `Đã chọn: ${sampleFileName}` : "Bấm chọn Ảnh mẫu hoặc Video mẫu"}
                  </span>
                  <span className="tpl-dropzone-sub">Hỗ trợ PNG, JPG, WebP (&lt;4 MB) hoặc MP4, WebM</span>
                </label>

                {sampleVideoUrl && (
                  <div className="tpl-sample-video-bar">
                    <video
                      ref={sampleVideoRef}
                      src={sampleVideoUrl}
                      muted
                      playsInline
                      onLoadedMetadata={(e) => {
                        const dur = e.currentTarget.duration || 0;
                        setSampleVideoDuration(dur);
                        const seekTo = Math.min(dur * 0.25, Math.max(0.5, dur - 0.5));
                        if (dur > 0) {
                          e.currentTarget.currentTime = seekTo;
                          setSampleVideoTime(seekTo);
                        }
                      }}
                      onSeeked={() => {
                        if (!sampleImageData) {
                          const c = captureVideoElementFrame(sampleVideoRef.current, 1080, 0.84);
                          if (c) setSampleImageData(c);
                        }
                      }}
                    />
                    {sampleVideoDuration > 0 && (
                      <div className="tpl-row-actions">
                        <input
                          type="range"
                          min={0}
                          max={sampleVideoDuration}
                          step={0.1}
                          value={sampleVideoTime}
                          style={{ flex: 1 }}
                          onChange={(e) => {
                            const t = Number(e.target.value);
                            setSampleVideoTime(t);
                            if (sampleVideoRef.current) sampleVideoRef.current.currentTime = t;
                          }}
                        />
                        <button type="button" className="btn secondary" onClick={handleCaptureSampleVideoFrame}>
                          Chụp frame
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {sampleImageData && (
                  <img className="tpl-sample-thumb" src={sampleImageData} alt="Ảnh mẫu" />
                )}

                <div className="tpl-field">
                  <label>Ghi chú thêm cho AI</label>
                  <input
                    type="text"
                    value={aiPrompt}
                    onChange={(e) => setAiPrompt(e.target.value)}
                    placeholder="VD: Sub bo góc tím, logo góc dưới phải..."
                  />
                </div>

                <div className="tpl-row-actions">
                  <button
                    type="button"
                    className="btn primary"
                    style={{ flex: 1 }}
                    disabled={aiBusy}
                    onClick={handleAnalyzeSample}
                  >
                    {aiBusy ? "Đang phân tích..." : "Phân tích mẫu bằng AI"}
                  </button>
                </div>

                {aiAnswer && (
                  <div className="tpl-ai-box" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                    <div>{aiAnswer}</div>
                    {lastAiSettings && Object.keys(lastAiSettings).length > 0 && (
                      <div className="tpl-row-actions">
                        <button
                          type="button"
                          className="btn primary"
                          style={{ padding: "6px 12px", fontSize: 12 }}
                          onClick={handleApplyLastAiAnalysis}
                        >
                          Áp dụng mẫu này vào video
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                <div className="tpl-row-actions">
                  <input
                    type="text"
                    className="tpl-input"
                    style={{ flex: 1 }}
                    value={templateName}
                    onChange={(e) => setTemplateName(e.target.value)}
                    placeholder="Đặt tên mẫu (VD: Review 16:9 Tím)"
                  />
                  <button type="button" className="btn primary" onClick={() => handleSaveTemplate({ asNew: false })}>
                    {activeTemplateId ? "Cập nhật" : "Lưu mẫu"}
                  </button>
                  {activeTemplateId && (
                    <button type="button" className="btn secondary" onClick={() => handleSaveTemplate({ asNew: true })}>
                      + Mới
                    </button>
                  )}
                </div>

                {templates.length === 0 ? (
                  <div className="tpl-ai-box" style={{ opacity: 0.78 }}>
                    Chưa có mẫu nào được lưu. Tải ảnh/video mẫu bên trái → bấm <strong>Phân tích mẫu bằng AI</strong> → đặt tên và bấm <strong>Lưu mẫu</strong> để lần sau chỉ cần chọn 1 chạm.
                  </div>
                ) : (
                  <div className="tpl-saved-list">
                    {templates.map((tpl) => (
                      <div
                        key={tpl.id}
                        className={`tpl-saved-item ${activeTemplateId === tpl.id ? "is-active" : ""}`}
                        onClick={() => handleSelectTemplate(tpl)}
                      >
                        {tpl.sample_thumbnail ? (
                          <img src={tpl.sample_thumbnail} alt={tpl.name} />
                        ) : (
                          <div className="tpl-saved-thumb-empty">Mẫu</div>
                        )}
                        <div className="tpl-saved-meta">
                          <div className="tpl-saved-name">{tpl.name}</div>
                          <div className="tpl-saved-sub">
                            <span
                              className="tpl-color-dot"
                              style={{ background: tpl.config.subtitle_box_color || "#7c3aed" }}
                            />
                            <span>{tpl.config.aspect_ratio === "youtube" ? "16:9" : (tpl.config.aspect_ratio || "Gốc")}</span>
                            <span>· {tpl.config.mode === "voiceover" ? tpl.config.voice : "Vietsub"}</span>
                          </div>
                        </div>
                        <div className="tpl-row-actions" style={{ gap: 5 }}>
                          <button
                            type="button"
                            className="btn primary"
                            style={{ padding: "4px 9px", fontSize: 11 }}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleSelectTemplate(tpl, { scrollToPreview: true });
                            }}
                          >
                            Áp dụng
                          </button>
                          <button
                            type="button"
                            className="btn secondary"
                            style={{ padding: "4px 8px", fontSize: 11 }}
                            onClick={(e) => handleDeleteTemplate(tpl.id, e)}
                          >
                            Xóa
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </section>

          {/* 3. CHỌN VIDEO ĐÃ TẢI MUỐN XỬ LÝ */}
          <section className="tpl-card">
            <div className="tpl-card-head">
              <h3>Video đã tải · Chọn để xem trước &amp; xử lý theo mẫu</h3>
              <span className="tpl-pill">{selectedBatchIds.size} video đã tích</span>
            </div>

            <div className="tpl-row-actions">
              <input
                type="text"
                className="tpl-input"
                style={{ flex: 1 }}
                value={videoSearch}
                onChange={(e) => setVideoSearch(e.target.value)}
                placeholder="Tìm video đã tải..."
              />
              <select
                className="tpl-input"
                style={{ width: "auto" }}
                value={videoFilter}
                onChange={(e) => setVideoFilter(e.target.value)}
              >
                <option value="downloaded">Video đã tải ({videos.filter((v) => v.is_downloaded).length})</option>
                <option value="all">Tất cả thư viện ({videos.length})</option>
              </select>
              <button type="button" className="btn secondary" onClick={loadLibraryVideos}>
                Làm mới
              </button>
            </div>

            <div className="tpl-video-grid">
              {filteredVideos.slice(0, 60).map((vid) => (
                <VideoThumbCard
                  key={vid.video_id}
                  vid={vid}
                  client={client}
                  isPreviewing={previewVideo?.video_id === vid.video_id}
                  isChecked={selectedBatchIds.has(vid.video_id)}
                  onSelect={() => setPreviewVideo(vid)}
                  onToggleCheck={() => toggleBatchVideo(vid.video_id)}
                />
              ))}
            </div>

            <div className="tpl-row-actions">
              <input
                type="text"
                className="tpl-input"
                style={{ flex: 1 }}
                value={customUrlInput}
                onChange={(e) => setCustomUrlInput(e.target.value)}
                placeholder="Hoặc dán trực tiếp link Bilibili / Douyin để xử lý theo mẫu..."
              />
              <button
                type="button"
                className="btn secondary"
                disabled={busyProcess || !customUrlInput.trim()}
                onClick={handleRunFromCustomUrl}
              >
                Chạy link
              </button>
            </div>
          </section>
        </div>

        {/* CỘT PHẢI STICKY: BẢNG TINH CHỈNH GỌN THEO TAB & NÚT XỬ LÝ */}
        <aside className="tpl-inspector-col">
          <section className="tpl-card">
            <div className="tpl-card-head">
              <h3>Tinh chỉnh cấu hình mẫu</h3>
            </div>

            <div className="tpl-tabs">
              <button
                type="button"
                className={`tpl-tab-btn ${inspectorTab === "sub" ? "is-active" : ""}`}
                onClick={() => setInspectorTab("sub")}
              >
                Phụ đề &amp; Khung
              </button>
              <button
                type="button"
                className={`tpl-tab-btn ${inspectorTab === "logo" ? "is-active" : ""}`}
                onClick={() => setInspectorTab("logo")}
              >
                Logo &amp; Xóa chữ
              </button>
              <button
                type="button"
                className={`tpl-tab-btn ${inspectorTab === "audio" ? "is-active" : ""}`}
                onClick={() => setInspectorTab("audio")}
              >
                Giọng &amp; AI dịch
              </button>
            </div>

            <div className="tpl-inspector-body">
            {inspectorTab === "sub" && (
              <>
                <div className="tpl-field-grid">
                  <div className="tpl-field">
                    <label>Chế độ xử lý</label>
                    <select
                      value={config.mode}
                      onChange={(e) => setConfig((p) => ({ ...p, mode: e.target.value }))}
                    >
                      <option value="voiceover">Vietsub + Lồng tiếng</option>
                      <option value="subtitle">Chỉ Vietsub</option>
                    </select>
                  </div>
                  <div className="tpl-field">
                    <label>Tỷ lệ đầu ra</label>
                    <select
                      value={config.aspect_ratio}
                      onChange={(e) => setConfig((p) => ({ ...p, aspect_ratio: e.target.value }))}
                    >
                      <option value="youtube">16:9 YouTube (Đẹp chuẩn)</option>
                      <option value="shorts">9:16 YouTube Shorts</option>
                      <option value="tiktok">9:16 TikTok</option>
                      <option value="facebook">4:5 Facebook</option>
                      <option value="">Giữ tỷ lệ gốc</option>
                    </select>
                  </div>
                </div>

                <div className="tpl-field-grid">
                  <div className="tpl-field">
                    <label>Kiểu phụ đề</label>
                    <select
                      value={config.subtitle_style}
                      onChange={(e) => setConfig((p) => ({ ...p, subtitle_style: e.target.value }))}
                    >
                      <option value="box">Hộp bo góc (Pill)</option>
                      <option value="minimal">Minimal</option>
                      <option value="bold">Bold (Viền đậm)</option>
                      <option value="cinema">Cinema</option>
                      <option value="neon">Neon</option>
                    </select>
                  </div>
                  <div className="tpl-field">
                    <label>Cỡ chữ (trống = tự động)</label>
                    <input
                      type="number"
                      min={18}
                      max={96}
                      value={config.font_size ?? ""}
                      placeholder="Tự động"
                      onChange={(e) => setConfig((p) => ({
                        ...p,
                        font_size: e.target.value === "" ? null : Number(e.target.value),
                      }))}
                    />
                  </div>
                </div>

                {config.subtitle_style === "box" && (
                  <div className="tpl-field">
                    <label>Màu nền hộp phụ đề bo góc</label>
                    <div className="tpl-color-swatches">
                      {BOX_COLOR_SWATCHES.map((sw) => (
                        <button
                          key={sw.hex}
                          type="button"
                          title={sw.label}
                          className={`tpl-swatch ${config.subtitle_box_color === sw.hex ? "is-active" : ""}`}
                          style={{ background: sw.hex }}
                          onClick={() => setConfig((p) => ({ ...p, subtitle_box_color: sw.hex }))}
                        />
                      ))}
                      <input
                        type="color"
                        value={config.subtitle_box_color || "#7c3aed"}
                        onChange={(e) => setConfig((p) => ({ ...p, subtitle_box_color: e.target.value }))}
                        style={{ width: 32, height: 26, padding: 0, border: "none", background: "transparent", cursor: "pointer" }}
                      />
                    </div>
                  </div>
                )}

                <div className="tpl-field">
                  <label>Vị trí dọc phụ đề dịch: {config.subtitle_y_pct}%</label>
                  <input
                    type="range"
                    min={12}
                    max={92}
                    step={1}
                    value={config.subtitle_y_pct}
                    onChange={(e) => setConfig((p) => ({ ...p, subtitle_y_pct: Number(e.target.value) }))}
                  />
                </div>

                <div className="tpl-field-grid">
                  <div className="tpl-field">
                    <label>Hiệu ứng chữ Vietsub</label>
                    <select
                      value={config.subtitle_animation || "none"}
                      onChange={(e) => setConfig((p) => ({ ...p, subtitle_animation: e.target.value }))}
                    >
                      <option value="none">Tĩnh (Mặc định)</option>
                      <option value="karaoke">Karaoke tô từng chữ (CapCut)</option>
                      <option value="pop">Nảy chữ nhẹ (Pop)</option>
                      <option value="fade">Hiện / ẩn mượt (Fade)</option>
                    </select>
                  </div>
                  <div className="tpl-field">
                    <label>Màu tô Karaoke / Từ khóa</label>
                    <input
                      type="color"
                      value={config.subtitle_highlight_color || "#facc15"}
                      onChange={(e) => setConfig((p) => ({ ...p, subtitle_highlight_color: e.target.value }))}
                      style={{ width: "100%", height: 34, padding: 2, borderRadius: 8, cursor: "pointer" }}
                    />
                  </div>
                </div>

                <label className="tpl-toggle-row">
                  <span>Tự tô sáng từ khóa &amp; con số</span>
                  <input
                    type="checkbox"
                    checked={Boolean(config.subtitle_keyword_highlight)}
                    onChange={(e) => setConfig((p) => ({ ...p, subtitle_keyword_highlight: e.target.checked }))}
                  />
                </label>

                <label className="tpl-toggle-row">
                  <span>Hiện phụ đề Song ngữ trực tiếp trên video</span>
                  <input
                    type="checkbox"
                    checked={Boolean(config.bilingual_burn_in)}
                    onChange={(e) => setConfig((p) => ({ ...p, bilingual_burn_in: e.target.checked }))}
                  />
                </label>
              </>
            )}

            {inspectorTab === "logo" && (
              <>
                <div className="tpl-field-grid">
                  <div className="tpl-field">
                    <label>Phụ đề gốc trên video</label>
                    <select
                      value={config.source_subtitle_mode}
                      onChange={(e) => setConfig((p) => ({ ...p, source_subtitle_mode: e.target.value }))}
                    >
                      <option value="auto">Tự dò &amp; xóa sub gốc</option>
                      <option value="none">Không có sub gốc (Không mờ)</option>
                    </select>
                  </div>
                  <div className="tpl-field">
                    <label>Kiểu xóa chữ gốc</label>
                    <select
                      value={config.blur_mode}
                      onChange={(e) => setConfig((p) => ({ ...p, blur_mode: e.target.value }))}
                    >
                      <option value="inpaint">AI Inpaint</option>
                      <option value="delogo">Delogo</option>
                      <option value="blur">Boxblur</option>
                    </select>
                  </div>
                </div>

                <label className="tpl-toggle-row">
                  <span>Tự làm mờ watermark / logo góc gốc</span>
                  <input
                    type="checkbox"
                    checked={config.auto_brand_blur}
                    onChange={(e) => setConfig((p) => ({ ...p, auto_brand_blur: e.target.checked }))}
                  />
                </label>

                <label className="tpl-toggle-row">
                  <span>Bật Logo thương hiệu (lưu kèm mẫu)</span>
                  <input
                    type="checkbox"
                    checked={config.logo_enabled}
                    onChange={(e) => setConfig((p) => ({ ...p, logo_enabled: e.target.checked }))}
                  />
                </label>

                <label className="tpl-dropzone" style={{ padding: "12px 10px" }}>
                  <input type="file" accept="image/png,image/jpeg,image/webp" onChange={handleLogoUpload} />
                  <span className="tpl-dropzone-title">
                    {config.logo_filename ? `Logo: ${config.logo_filename}` : "Tải ảnh Logo thương hiệu"}
                  </span>
                  <span className="tpl-dropzone-sub">PNG nền trong suốt là đẹp nhất</span>
                </label>

                {config.logo_enabled && (
                  <div className="tpl-field-grid">
                    <div className="tpl-field">
                      <label>Góc đặt Logo</label>
                      <select
                        value={
                          config.logo_region_pct.x >= 50
                            ? (config.logo_region_pct.y >= 60 ? "br" : "tr")
                            : (config.logo_region_pct.y >= 60 ? "bl" : "tl")
                        }
                        onChange={(e) => {
                          const found = LOGO_CORNERS.find((c) => c.id === e.target.value);
                          if (found) setConfig((p) => ({ ...p, logo_region_pct: { ...found.box } }));
                        }}
                      >
                        {LOGO_CORNERS.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
                      </select>
                    </div>
                    <div className="tpl-field">
                      <label>Kiểu khung Logo</label>
                      <select
                        value={config.logo_shape}
                        onChange={(e) => setConfig((p) => ({ ...p, logo_shape: e.target.value }))}
                      >
                        <option value="rect">Vuông / Bo góc</option>
                        <option value="circle">Hình tròn</option>
                      </select>
                    </div>
                  </div>
                )}
              </>
            )}

            {inspectorTab === "audio" && (
              <>
                <div className="tpl-field">
                  <label>Model AI dịch</label>
                  <select
                    value={config.translation_model}
                    onChange={(e) => setConfig((p) => ({ ...p, translation_model: e.target.value }))}
                  >
                    <option value="gemini-3.6-flash">Gemini 3.6 Flash · Khuyên dùng (Thông minh)</option>
                    <option value="gemini-3.5-flash">Gemini 3.5 Flash</option>
                    <option value="gemini-3.8-flash">Gemini 3.8 Flash</option>
                    <option value="gemini-3.1-pro-preview">Gemini 3.1 Pro · Chuẩn nhất (Tốn quota)</option>
                    <option value="gemini-3.1-flash-lite">Gemini 3.1 Flash Lite · Tiết kiệm</option>
                    <option value="gemini-3.5-flash-lite">Gemini 3.5 Flash Lite</option>
                    <option value="groq:llama-3.3-70b-versatile">Groq Llama 3.3 70B · Siêu nhanh (Miễn phí)</option>
                    <option value="groq:qwen/qwen3-32b">Groq Qwen 3 32B · Chuyên Trung–Việt (Miễn phí)</option>
                  </select>
                </div>

                {config.mode === "voiceover" && (
                  <>
                    <div className="tpl-field">
                      <label>Giọng đọc tiếng Việt</label>
                      <div className="tpl-row-actions">
                        <select
                          style={{ flex: 1 }}
                          value={config.voice}
                          onChange={(e) => setConfig((p) => ({ ...p, voice: e.target.value }))}
                        >
                          {VIETNAMESE_TTS_VOICES.map((v) => (
                            <option key={v.id} value={v.id}>{v.label}</option>
                          ))}
                        </select>
                        <button
                          type="button"
                          className="btn secondary"
                          onClick={() => playVoicePreview(config.voice)}
                        >
                          Nghe thử
                        </button>
                      </div>
                    </div>

                    <div className="tpl-field-grid">
                      <div className="tpl-field">
                        <label>Tốc độ giọng: {config.tts_speed}x</label>
                        <input
                          type="range"
                          min={0.6}
                          max={1.5}
                          step={0.05}
                          value={config.tts_speed}
                          onChange={(e) => setConfig((p) => ({ ...p, tts_speed: Number(e.target.value) }))}
                        />
                      </div>
                      <div className="tpl-field">
                        <label>Âm gốc: {Math.round(config.original_volume * 100)}%</label>
                        <input
                          type="range"
                          min={0}
                          max={1}
                          step={0.05}
                          value={config.original_volume}
                          onChange={(e) => setConfig((p) => ({ ...p, original_volume: Number(e.target.value) }))}
                        />
                      </div>
                    </div>

                    <label className="tpl-toggle-row">
                      <span>Tự hạ nhỏ nhạc khi giọng AI đọc (Auto-Ducking)</span>
                      <input
                        type="checkbox"
                        checked={config.audio_ducking !== false}
                        onChange={(e) => setConfig((p) => ({ ...p, audio_ducking: e.target.checked }))}
                      />
                    </label>

                    <div className="tpl-field-grid">
                      <div className="tpl-field" style={{ opacity: config.audio_ducking !== false ? 1 : 0.45 }}>
                        <label>Mức hạ nhạc: {Math.round((config.ducking_level ?? 0.65) * 100)}%</label>
                        <input
                          type="range"
                          min={0.15}
                          max={0.95}
                          step={0.05}
                          value={config.ducking_level ?? 0.65}
                          onChange={(e) => setConfig((p) => ({ ...p, ducking_level: Number(e.target.value) }))}
                        />
                      </div>
                      <div className="tpl-field">
                        <label>Tối ưu chất âm giọng AI</label>
                        <select
                          value={config.voice_enhance || "studio"}
                          onChange={(e) => setConfig((p) => ({ ...p, voice_enhance: e.target.value }))}
                        >
                          <option value="none">Mặc định</option>
                          <option value="studio">Studio (Rõ nét)</option>
                          <option value="warm">Ấm áp (Kể chuyện)</option>
                          <option value="crisp">Sắc nét (Shorts)</option>
                        </select>
                      </div>
                    </div>

                    <label className="tpl-toggle-row">
                      <span>Chuẩn hóa âm lượng YouTube (-14 LUFS)</span>
                      <input
                        type="checkbox"
                        checked={Boolean(config.voice_loudnorm)}
                        onChange={(e) => setConfig((p) => ({ ...p, voice_loudnorm: e.target.checked }))}
                      />
                    </label>

                    <div className="tpl-field">
                      <label>Cao độ giọng AI (Pitch): {Number(config.voice_pitch || 0) > 0 ? `+${config.voice_pitch}` : (config.voice_pitch || 0)} st</label>
                      <input
                        type="range"
                        min={-6}
                        max={6}
                        step={0.5}
                        value={config.voice_pitch ?? 0}
                        onChange={(e) => setConfig((p) => ({ ...p, voice_pitch: Number(e.target.value) }))}
                      />
                    </div>

                    <label className="tpl-toggle-row">
                      <span>Dịch khớp nhịp nói (tránh tua nhanh)</span>
                      <input
                        type="checkbox"
                        checked={config.dubbing_length_sync !== false}
                        onChange={(e) => setConfig((p) => ({ ...p, dubbing_length_sync: e.target.checked }))}
                      />
                    </label>
                  </>
                )}

                <label className="tpl-toggle-row">
                  <span>Bật tăng tốc GPU (NVENC / CUDA)</span>
                  <input
                    type="checkbox"
                    checked={config.boost_gpu}
                    onChange={(e) => setConfig((p) => ({ ...p, boost_gpu: e.target.checked }))}
                  />
                </label>
              </>
            )}
            </div>

            <div className="tpl-cta-stack">
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1.35fr", gap: 6 }}>
                <button
                  type="button"
                  className="btn secondary"
                  disabled={busyProcess || !previewVideo}
                  title="Chạy thử 15 giây đầu để kiểm tra chữ, màu & giọng trước khi render video dài"
                  onClick={() => runProcessForVideos(previewVideo ? [previewVideo] : [], { previewSeconds: 15 })}
                >
                  ⚡ Chạy thử 15s
                </button>
                <button
                  type="button"
                  className="btn primary"
                  disabled={busyProcess || !previewVideo}
                  onClick={() => runProcessForVideos(previewVideo ? [previewVideo] : [])}
                >
                  {busyProcess ? "Đang gửi xử lý..." : "▶ Xử lý ngay"}
                </button>
              </div>
              {batchSelectedVideos.length > 0 && (
                <button
                  type="button"
                  className="btn secondary"
                  disabled={busyProcess}
                  onClick={() => runProcessForVideos(batchSelectedVideos)}
                >
                  Xử lý hàng loạt ({batchSelectedVideos.length} video đã tích)
                </button>
              )}
            </div>
          </section>
        </aside>
      </div>
    </div>
  );
}
