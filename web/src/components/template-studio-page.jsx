"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useEngine } from "./engine-provider";
import { EngineGate } from "./library-ui";
import { VIETNAMESE_TTS_VOICES, playVoicePreview } from "../lib/tts-voices";
import { releaseBillingToken, reserveBillingToken } from "../lib/billing-reserve";
import {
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

export function TemplateStudioPage() {
  const { client, status, connect, check } = useEngine();
  const storage = typeof window !== "undefined" ? window.localStorage : null;

  const [templates, setTemplates] = useState([]);
  const [activeTemplateId, setActiveTemplateId] = useState("");
  const [templateName, setTemplateName] = useState("Mẫu Video Tím 9:16");
  const [config, setConfig] = useState(() => normalizeTemplateConfig(DEFAULT_TEMPLATE_CONFIG));
  const [logoAspectRatio, setLogoAspectRatio] = useState(1);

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
  const [targetBlurPct, setTargetBlurPct] = useState(null);
  const [targetCustomBlurPct, setTargetCustomBlurPct] = useState(null);
  const [comparedWithTarget, setComparedWithTarget] = useState(false);

  // Video library & target selection
  const [videos, setVideos] = useState([]);
  const [videoSearch, setVideoSearch] = useState("");
  const [videoFilter, setVideoFilter] = useState("all"); // all | downloaded
  const [previewVideo, setPreviewVideo] = useState(null);
  const [previewStreamUrl, setPreviewStreamUrl] = useState("");
  const [previewDownloading, setPreviewDownloading] = useState(false);
  const [selectedBatchIds, setSelectedBatchIds] = useState(() => new Set());
  const [previewCaption, setPreviewCaption] = useState("Thấy hậu bối có bảo vật là nhăm nhe cướp?");
  const [customUrlInput, setCustomUrlInput] = useState("");
  const targetVideoRef = useRef(null);

  // Processing & status
  const [busyProcess, setBusyProcess] = useState(false);
  const [statusMessage, setStatusMessage] = useState("");
  const [errorMessage, setErrorMessage] = useState("");

  // Load saved templates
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

  // Load library videos
  const loadLibraryVideos = useCallback(async () => {
    if (status !== "connected") return;
    try {
      const [libRes, dlRes] = await Promise.all([
        client.json("/api/library/videos?limit=500", { cache: "no-store" }).catch(() => ({ videos: [] })),
        client.json("/api/downloads", { cache: "no-store" }).catch(() => ({ downloads: [] })),
      ]);
      const downloadedSet = new Set(
        (dlRes?.downloads || dlRes?.files || []).map((d) => String(d.video_id || d.id || "")).filter(Boolean),
      );
      const list = (libRes?.videos || []).map((v) => ({
        ...v,
        is_downloaded: Boolean(v.is_downloaded || v.downloaded || downloadedSet.has(String(v.video_id || ""))),
      }));
      setVideos(list);
      setPreviewVideo((prev) => prev || list.find((v) => v.is_downloaded) || list[0] || null);
    } catch {
      // ignore initial load error
    }
  }, [client, status]);

  useEffect(() => {
    loadLibraryVideos();
  }, [loadLibraryVideos]);

  // Resolve target video preview stream URL when previewVideo changes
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

  // Probe uploaded logo aspect ratio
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

  // Cleanup sample video blob URL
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
            width: targetVideoRef.current?.videoWidth || previewVideo?.width || 1080,
            height: targetVideoRef.current?.videoHeight || previewVideo?.height || 1920,
            has_target_frame: Boolean(activeSample && targetFrame),
            sample_is_video_frame: !activeSample && Boolean(targetFrame),
          },
        }),
        timeoutMs: 70000,
      });
      const settings = res?.settings || {};
      setAiAnswer(res?.answer || "AI đã phân tích xong mẫu.");
      setConfig((prev) => mergeAiSettingsIntoTemplateConfig(prev, settings));
      setComparedWithTarget(Boolean(activeSample && targetFrame));
      setTargetBlurPct(settings.source_subtitle_mode === "none" ? null : (settings.blur_region_pct || null));
      setTargetCustomBlurPct(settings.custom_blur_region_pct || null);
      setStatusMessage("Đã áp dụng phân tích AI vào xem trước — bạn có thể lưu lại thành Mẫu để dùng nhiều lần!");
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

  const handleSelectTemplate = (tpl) => {
    setActiveTemplateId(tpl.id);
    setTemplateName(tpl.name);
    setConfig(normalizeTemplateConfig(tpl.config));
    if (tpl.sample_thumbnail) setSampleImageData(tpl.sample_thumbnail);
    if (tpl.ai_summary) setAiAnswer(tpl.ai_summary);
    setStatusMessage(`Đã nạp mẫu “${tpl.name}”. Chọn video và bấm Xử lý ngay hoặc đối chiếu AI!`);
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

  const runProcessForVideos = async (targetList) => {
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
        await client.json("/api/process", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...payload, ...(billingToken ? { billing_token: billingToken } : {}) }),
        });
        okCount += 1;
      } catch (err) {
        await releaseBillingToken(billingToken);
        lastErr = err?.message || lastErr;
        if ([401, 402, 403].includes(Number(err?.status))) break;
      }
    }
    setBusyProcess(false);
    if (okCount > 0) {
      setStatusMessage(`Đã gửi xử lý ${okCount}/${targetList.length} video theo mẫu “${templateName || "hiện tại"}”! Xem tiến trình ở Thành phẩm / Lịch sử.`);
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
    const widthPct = Math.min(18, Math.max(8, Number(box.width || 14)));
    const isRight = Number(box.x) >= 50;
    const isBottom = Number(box.y) >= 60;
    return {
      width: `${widthPct}%`,
      aspectRatio: `${Math.max(0.4, Math.min(3, logoAspectRatio))}`,
      ...(isRight ? { right: "3%" } : { left: `${Math.max(2, box.x)}%` }),
      ...(isBottom ? { bottom: "3%" } : { top: `${Math.max(2, box.y)}%` }),
    };
  }, [config.logo_enabled, config.logo_data, config.logo_region_pct, logoAspectRatio]);

  const previewSubStyle = useMemo(() => {
    const fs = config.font_size ? Math.max(12, Math.min(26, Math.round(config.font_size * 0.36))) : 15;
    return {
      top: `${config.subtitle_y_pct}%`,
      fontSize: `${fs}px`,
      ...(config.subtitle_style === "box" ? { background: config.subtitle_box_color || "#7c3aed" } : {}),
    };
  }, [config.subtitle_y_pct, config.font_size, config.subtitle_style, config.subtitle_box_color]);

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
            <h2>Phân tích Ảnh / Video Mẫu & Lưu Cấu Hình Tái Sử Dụng</h2>
            <p>
              Tải lên 1 ảnh mẫu hoặc video mẫu → AI phân tích bố cục, màu nền phụ đề bo góc, vị trí logo → lưu thành Mẫu → chọn 1 hoặc nhiều video để đối chiếu & xử lý tức thì.
            </p>
          </div>
          <div className="tpl-row-actions">
            <Link className="btn secondary" href="/outputs">Xem Thành phẩm</Link>
            <Link className="btn secondary" href="/history">Lịch sử Job</Link>
          </div>
        </div>

        {errorMessage && <div className="notice error">{errorMessage}</div>}
        {statusMessage && <div className="notice">{statusMessage}</div>}

        <div className="tpl-studio-grid">
          {/* CỘT 1: PHÂN TÍCH MẪU & THƯ VIỆN MẪU ĐÃ LƯU */}
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <section className="tpl-card">
              <div className="tpl-card-head">
                <h3>1. Tải ảnh / video mẫu</h3>
                <span className="tpl-badge">Gemini Vision</span>
              </div>

              <div className="tpl-upload-zone">
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp,video/mp4,video/webm,video/quicktime"
                  onChange={handleSampleFileChange}
                />
                {sampleFileName && <span style={{ fontSize: 11.5, opacity: 0.8 }}>{sampleFileName}</span>}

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
                          Chụp frame mẫu
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {sampleImageData && (
                  <img className="tpl-sample-thumb" src={sampleImageData} alt="Ảnh mẫu" />
                )}
              </div>

              <div className="tpl-field">
                <label>Ghi chú thêm cho AI (tùy chọn)</label>
                <textarea
                  rows={2}
                  value={aiPrompt}
                  onChange={(e) => setAiPrompt(e.target.value)}
                  placeholder="Ví dụ: Làm sub bo góc tím giống mẫu, đặt logo góc dưới phải..."
                />
              </div>

              <button
                type="button"
                className="btn primary"
                disabled={aiBusy}
                onClick={handleAnalyzeSample}
              >
                {aiBusy ? "Đang phân tích & đối chiếu..." : "Phân tích mẫu bằng AI"}
              </button>

              {aiAnswer && <div className="tpl-ai-box">{aiAnswer}</div>}

              <div className="tpl-field">
                <label>Tên mẫu để lưu</label>
                <input
                  type="text"
                  value={templateName}
                  onChange={(e) => setTemplateName(e.target.value)}
                  placeholder="VD: Chiikawa Tím 9:16"
                />
              </div>

              <div className="tpl-row-actions">
                <button type="button" className="btn primary" onClick={() => handleSaveTemplate({ asNew: false })}>
                  {activeTemplateId ? "Cập nhật mẫu" : "Lưu thành Mẫu"}
                </button>
                {activeTemplateId && (
                  <button type="button" className="btn secondary" onClick={() => handleSaveTemplate({ asNew: true })}>
                    Lưu thành mẫu mới
                  </button>
                )}
              </div>
            </section>

            <section className="tpl-card">
              <div className="tpl-card-head">
                <h3>Mẫu đã lưu ({templates.length})</h3>
              </div>
              {templates.length === 0 ? (
                <p style={{ fontSize: 12.5, opacity: 0.72, margin: 0 }}>
                  Chưa có mẫu nào. Tải ảnh/video mẫu ở trên, bấm phân tích rồi bấm Lưu thành Mẫu để tái sử dụng 1 chạm.
                </p>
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
                          <span>{tpl.config.aspect_ratio || "Gốc"}</span>
                          <span>· {tpl.config.mode === "voiceover" ? tpl.config.voice : "Vietsub"}</span>
                        </div>
                      </div>
                      <button
                        type="button"
                        className="btn secondary"
                        style={{ padding: "4px 8px", fontSize: 11 }}
                        onClick={(e) => handleDeleteTemplate(tpl.id, e)}
                      >
                        Xóa
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>

          {/* CỘT 2: XEM TRƯỚC TRỰC TIẾP & CHỌN VIDEO XỬ LÝ */}
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <section className="tpl-card">
              <div className="tpl-card-head">
                <h3>2. Xem trước trực tiếp trên Video thật</h3>
                {comparedWithTarget ? (
                  <span className={`tpl-badge ${targetBlurPct ? "is-warn" : "is-clean"}`}>
                    {targetBlurPct ? "Đã định vị vùng sub gốc" : "Video gốc sạch — không mờ thừa"}
                  </span>
                ) : (
                  <span className="tpl-badge">Live Preview</span>
                )}
              </div>

              <div className="tpl-stage-wrap">
                <div className={`tpl-stage-frame ${inferVideoRatioClass(config.aspect_ratio)}`}>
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
                          : "Chọn 1 video từ danh sách bên dưới để xem trước trực tiếp."}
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
                    className={`tpl-stage-sub-overlay style-${config.subtitle_style}`}
                    style={previewSubStyle}
                  >
                    {previewCaption || "Phụ đề mẫu xem trước"}
                  </div>

                  {previewLogoStyle && (
                    <div
                      className={`tpl-stage-logo-overlay ${config.logo_shape === "circle" ? "is-circle" : "is-rect"}`}
                      style={previewLogoStyle}
                    >
                      <img src={config.logo_data} alt="Logo preview" />
                    </div>
                  )}
                </div>
              </div>

              <div className="tpl-row-actions">
                <input
                  type="text"
                  value={previewCaption}
                  onChange={(e) => setPreviewCaption(e.target.value)}
                  placeholder="Nhập câu phụ đề test hiển thị..."
                  style={{
                    flex: 1,
                    borderRadius: 10,
                    border: "1px solid var(--border, rgba(255,255,255,0.14))",
                    background: "var(--surface-soft, rgba(12,14,20,0.8))",
                    color: "var(--text, #f3f5f8)",
                    padding: "7px 10px",
                    fontSize: 12.5,
                  }}
                />
                <button
                  type="button"
                  className="btn secondary"
                  disabled={aiBusy || !previewStreamUrl}
                  onClick={handleAnalyzeSample}
                  title="Soi khung hình video đang mở so với ảnh mẫu để chỉ làm mờ phần có thật"
                >
                  Đối chiếu AI với video này
                </button>
              </div>
            </section>

            <section className="tpl-card">
              <div className="tpl-card-head">
                <h3>3. Chọn video muốn xử lý theo mẫu</h3>
                <span className="tpl-badge">{selectedBatchIds.size} đã tích</span>
              </div>

              <div className="tpl-row-actions">
                <input
                  type="text"
                  value={videoSearch}
                  onChange={(e) => setVideoSearch(e.target.value)}
                  placeholder="Tìm video trong thư viện..."
                  style={{
                    flex: 1,
                    borderRadius: 10,
                    border: "1px solid var(--border, rgba(255,255,255,0.14))",
                    background: "var(--surface-soft, rgba(12,14,20,0.8))",
                    color: "var(--text, #f3f5f8)",
                    padding: "7px 10px",
                    fontSize: 12.5,
                  }}
                />
                <select
                  value={videoFilter}
                  onChange={(e) => setVideoFilter(e.target.value)}
                  style={{
                    borderRadius: 10,
                    border: "1px solid var(--border, rgba(255,255,255,0.14))",
                    background: "var(--surface-soft, rgba(12,14,20,0.8))",
                    color: "var(--text, #f3f5f8)",
                    padding: "7px 10px",
                    fontSize: 12.5,
                  }}
                >
                  <option value="all">Tất cả ({videos.length})</option>
                  <option value="downloaded">Đã tải sẵn</option>
                </select>
                <button type="button" className="btn secondary" onClick={loadLibraryVideos}>
                  Làm mới
                </button>
              </div>

              <div className="tpl-video-picker-list">
                {filteredVideos.slice(0, 60).map((vid) => (
                  <div
                    key={vid.video_id}
                    className={`tpl-video-row ${previewVideo?.video_id === vid.video_id ? "is-previewing" : ""}`}
                    onClick={() => setPreviewVideo(vid)}
                  >
                    <input
                      type="checkbox"
                      checked={selectedBatchIds.has(vid.video_id)}
                      onClick={(e) => e.stopPropagation()}
                      onChange={() => toggleBatchVideo(vid.video_id)}
                    />
                    <img
                      src={vid.cover_url || vid.thumbnail || "/favicon.ico"}
                      alt=""
                      onError={(e) => { e.currentTarget.style.visibility = "hidden"; }}
                    />
                    <div style={{ minWidth: 0 }}>
                      <div className="tpl-video-row-title">{vid.title || vid.video_id}</div>
                      <div className="tpl-video-row-meta">
                        {vid.video_id} · {vid.is_downloaded ? "✓ Đã tải" : "Chưa tải"}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="btn secondary"
                      style={{ padding: "4px 8px", fontSize: 11 }}
                      onClick={(e) => {
                        e.stopPropagation();
                        setPreviewVideo(vid);
                      }}
                    >
                      Xem trước
                    </button>
                  </div>
                ))}
              </div>

              <div className="tpl-row-actions">
                <input
                  type="text"
                  value={customUrlInput}
                  onChange={(e) => setCustomUrlInput(e.target.value)}
                  placeholder="Hoặc dán link Bilibili / Douyin để xử lý thẳng theo mẫu..."
                  style={{
                    flex: 1,
                    borderRadius: 10,
                    border: "1px solid var(--border, rgba(255,255,255,0.14))",
                    background: "var(--surface-soft, rgba(12,14,20,0.8))",
                    color: "var(--text, #f3f5f8)",
                    padding: "7px 10px",
                    fontSize: 12.5,
                  }}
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

          {/* CỘT 3: ĐẦY ĐỦ TÍNH NĂNG TINH CHỈNH & XỬ LÝ */}
          <section className="tpl-card">
            <div className="tpl-card-head">
              <h3>4. Tinh chỉnh đủ tính năng</h3>
            </div>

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
                  <option value="">Giữ tỷ lệ gốc</option>
                  <option value="shorts">9:16 YouTube Shorts</option>
                  <option value="tiktok">9:16 TikTok</option>
                  <option value="youtube">16:9 YouTube</option>
                  <option value="facebook">4:5 Facebook</option>
                </select>
              </div>
            </div>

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
                    style={{ width: 30, height: 24, padding: 0, border: "none", background: "transparent" }}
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
                <label>Phụ đề gốc trên video</label>
                <select
                  value={config.source_subtitle_mode}
                  onChange={(e) => setConfig((p) => ({ ...p, source_subtitle_mode: e.target.value }))}
                >
                  <option value="auto">Tự dò & xóa sub gốc</option>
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

            <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5 }}>
              <input
                type="checkbox"
                checked={config.auto_brand_blur}
                onChange={(e) => setConfig((p) => ({ ...p, auto_brand_blur: e.target.checked }))}
              />
              Tự làm mờ watermark/logo góc của video gốc
            </label>

            <hr style={{ border: "none", borderTop: "1px solid rgba(255,255,255,0.08)", margin: "2px 0" }} />

            <div className="tpl-field">
              <label style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                <span>Logo thương hiệu (lưu kèm mẫu)</span>
                <input
                  type="checkbox"
                  checked={config.logo_enabled}
                  onChange={(e) => setConfig((p) => ({ ...p, logo_enabled: e.target.checked }))}
                />
              </label>
              <input type="file" accept="image/png,image/jpeg,image/webp" onChange={handleLogoUpload} />
              {config.logo_filename && <span style={{ fontSize: 11, opacity: 0.75 }}>{config.logo_filename}</span>}
            </div>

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

            {config.mode === "voiceover" && (
              <>
                <hr style={{ border: "none", borderTop: "1px solid rgba(255,255,255,0.08)", margin: "2px 0" }} />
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
              </>
            )}

            <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5 }}>
              <input
                type="checkbox"
                checked={config.boost_gpu}
                onChange={(e) => setConfig((p) => ({ ...p, boost_gpu: e.target.checked }))}
              />
              Bật tăng tốc GPU (NVENC / CUDA)
            </label>

            <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 4 }}>
              <button
                type="button"
                className="btn primary"
                disabled={busyProcess || !previewVideo}
                onClick={() => runProcessForVideos(previewVideo ? [previewVideo] : [])}
              >
                {busyProcess ? "Đang gửi xử lý..." : "Xử lý ngay video đang xem trước"}
              </button>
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
        </div>
      </div>
  );
}
