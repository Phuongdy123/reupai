"use client";

import { useEffect, useRef, useState } from "react";
import { useEngine } from "./engine-provider";
import { PanelDesigner, ThumbnailDelivery } from "./thumbnail-shorts";
import { drawShorts, imageForPublish, normalizePanels, SHORTS_DEFAULTS, thumbnailVideoOutput, wholeWords as trimAtWord } from "../lib/thumbnail-shorts";

const THUMB_LAYOUTS_KEY = "reupai:thumb-layouts-v1";

const PRESETS = {
  review: {
    label: "Review phim",
    badge: "REVIEW",
    badgeBg: "#dc2626",
    line1: "BỊ ĐUỔI KHỎI NHÀ",
    line2: "ai ngờ lại là tỷ phú",
    line1Color: "#facc15",
    line2Color: "#ffffff",
    bgFrom: "#1f0909",
    bgTo: "#090b12",
  },
  shock: {
    label: "Sốc / Drama",
    badge: "SỐC",
    badgeBg: "#ea580c",
    line1: "CẢ NHÀ KHINH THƯỜNG",
    line2: "cái kết khiến tất cả câm nín",
    line1Color: "#fde047",
    line2Color: "#fca5a5",
    bgFrom: "#291008",
    bgTo: "#0b0d14",
  },
  top: {
    label: "Top danh sách",
    badge: "TOP 10",
    badgeBg: "#2563eb",
    line1: "TOP 10 BÍ MẬT",
    line2: "99% người xem đã bỏ lỡ",
    line1Color: "#ffffff",
    line2Color: "#93c5fd",
    bgFrom: "#0b1733",
    bgTo: "#090b12",
  },
  mystery: {
    label: "Bí ẩn",
    badge: "BÍ ẨN",
    badgeBg: "#7c3aed",
    line1: "SỰ THẬT ĐẰNG SAU",
    line2: "không ai dám nói ra",
    line1Color: "#e9d5ff",
    line2Color: "#facc15",
    bgFrom: "#1c0d36",
    bgTo: "#090b12",
  },
  breaking: {
    label: "Tin nóng",
    badge: "TIN NÓNG",
    badgeBg: "#b91c1c",
    line1: "BIẾN LỚN VỪA XẢY RA",
    line2: "xem ngay kẻo lỡ",
    line1Color: "#ffffff",
    line2Color: "#fde047",
    bgFrom: "#2b0a0a",
    bgTo: "#090b12",
  },
  minimal: {
    label: "Tối giản",
    badge: "",
    badgeBg: "#dc2626",
    line1: "TÓM TẮT TRONG 10 PHÚT",
    line2: "dễ hiểu · đầy đủ nhất",
    line1Color: "#f8fafc",
    line2Color: "#fca5a5",
    bgFrom: "#1c0b0e",
    bgTo: "#09090b",
  },
};

function formatTimecode(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, "0")}`;
}

function isLightHex(hex) {
  const raw = String(hex || "").replace("#", "");
  if (raw.length !== 6) return false;
  const r = parseInt(raw.slice(0, 2), 16);
  const g = parseInt(raw.slice(2, 4), 16);
  const b = parseInt(raw.slice(4, 6), 16);
  return (r * 299 + g * 587 + b * 114) / 1000 > 150;
}

function generateHookSuggestions(topic) {
  const clean = (topic || "").trim();
  if (!clean) return [];
  const short = trimAtWord(clean, 28);
  return [
    { line1: short.toUpperCase(), line2: "cái kết không ai ngờ tới!" },
    { line1: "SỰ THẬT GÂY SỐC", line2: short },
    { line1: "ĐỪNG BỎ LỠ", line2: `${short} (Full)` },
  ];
}

export function ThumbnailStudio() {
  const { status, client, capabilities } = useEngine();
  const connected = status === "connected";
  const canRender = !!(capabilities?.thumbnail_shorts || client?.health?.capabilities?.thumbnail_shorts);
  const [shorts, setShorts] = useState(false);
  const [panels, setPanels] = useState(SHORTS_DEFAULTS);
  const [shortsLayouts, setShortsLayouts] = useState([]);
  const frameRequest = useRef(null);
  const ctrRequest = useRef(null);
  const editedEpisode = useRef(false);
  const autoSelectedRef = useRef(false);
  const videoCoversRef = useRef({});
  const canvasRef = useRef(null);
  const previewCanvasRef = useRef(null);
  const [savedLayouts, setSavedLayouts] = useState([]);
  const [layoutName, setLayoutName] = useState("");
  const [outputVideos, setOutputVideos] = useState([]);
  const [downloadedVideos, setDownloadedVideos] = useState([]);
  const [videoPickerTab, setVideoPickerTab] = useState("outputs"); // outputs | downloads | local
  const [selectedVideoSrcKey, setSelectedVideoSrcKey] = useState("");
  const [videoSearch, setVideoSearch] = useState("");
  const [videoCovers, setVideoCovers] = useState({});
  const [activeVideoMeta, setActiveVideoMeta] = useState(null);
  const [resolvedSourceTitle, setResolvedSourceTitle] = useState("");
  const [framePreviewUrl, setFramePreviewUrl] = useState("");
  const [frameBusy, setFrameBusy] = useState(false);
  const [pickerVideoUrl, setPickerVideoUrl] = useState("");
  const [pickerDuration, setPickerDuration] = useState(0);
  const [pickerTime, setPickerTime] = useState(0);
  const pickerVideoRef = useRef(null);
  const [selectedOutputKey, setSelectedOutputKey] = useState("");
  const [attachBusy, setAttachBusy] = useState(false);
  const [ctrBusy, setCtrBusy] = useState(false);
  const [studioStatus, setStudioStatus] = useState("");
  const [presetKey, setPresetKey] = useState("review");
  const [badge, setBadge] = useState(PRESETS.review.badge);
  const [badgeBg, setBadgeBg] = useState(PRESETS.review.badgeBg);
  const [episodeBadge, setEpisodeBadge] = useState("");
  const [episodeBg, setEpisodeBg] = useState("#f59e0b");
  const [line1, setLine1] = useState(PRESETS.review.line1);
  const [line2, setLine2] = useState(PRESETS.review.line2);
  const [line1Color, setLine1Color] = useState(PRESETS.review.line1Color);
  const [line2Color, setLine2Color] = useState(PRESETS.review.line2Color);
  const [bgFrom, setBgFrom] = useState(PRESETS.review.bgFrom);
  const [bgTo, setBgTo] = useState(PRESETS.review.bgTo);
  const [fontSize, setFontSize] = useState(96);
  const [textY, setTextY] = useState(74);
  const [vignette, setVignette] = useState(65);
  const [showSafeZone, setShowSafeZone] = useState(true);
  const [bgImage, setBgImage] = useState(null);
  const [bgHistory, setBgHistory] = useState([]);
  const [keyframes, setKeyframes] = useState([]);
  const [keyframesBusy, setKeyframesBusy] = useState(false);
  const [cleanModel, setCleanModel] = useState("migan");
  const [cleanBusy, setCleanBusy] = useState(false);
  const [eraseMode, setEraseMode] = useState(false);
  const [eraseBoxes, setEraseBoxes] = useState([]);
  const [dragBox, setDragBox] = useState(null);
  const [bgBrightness, setBgBrightness] = useState(100);
  const [bgContrast, setBgContrast] = useState(100);
  const [bgSaturate, setBgSaturate] = useState(100);
  const [bgZoom, setBgZoom] = useState(1);
  const [bgPanX, setBgPanX] = useState(0);
  const [bgPanY, setBgPanY] = useState(0);
  const [shortsTrim, setShortsTrim] = useState({ enabled: false, start: 0, end: 60 });
  const [textAlign, setTextAlign] = useState("left");
  const [logoImage, setLogoImage] = useState(null);
  const [logoCorner, setLogoCorner] = useState("tr");
  const [logoSize, setLogoSize] = useState(110);
  const [shortsSafeZone, setShortsSafeZone] = useState(true);
  const [shortsStudioThemes, setShortsStudioThemes] = useState([]);
  const [aiHooksBusy, setAiHooksBusy] = useState(false);
  const [topicPrompt, setTopicPrompt] = useState("");
  const [hooks, setHooks] = useState([]);
  const [fileName, setFileName] = useState("reupai-thumbnail");
  const layouts = shorts ? shortsLayouts : savedLayouts;
  const design = { panels, line1, line2, line1Color, line2Color, badge, badgeBg, episodeBadge, episodeBg, fontSize, logoImage, logoSize, bgZoom, bgPanX, bgPanY };
  const chosenOutput = outputVideos.find((o) => `${o.channel || "default"}::${o.video_id}::${o.mode}` === selectedOutputKey);
  const changeEpisode = (value) => { editedEpisode.current = true; setEpisodeBadge(value); };

  useEffect(() => () => {
    frameRequest.current?.abort();
    ctrRequest.current?.abort();
  }, []);

  useEffect(() => () => {
    if (pickerVideoUrl) URL.revokeObjectURL(pickerVideoUrl);
  }, [pickerVideoUrl]);

  useEffect(() => {
    try {
      const raw = window.sessionStorage.getItem("reupai:thumb-prefill");
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed?.line1) setLine1(String(parsed.line1));
        if (parsed?.line2) setLine2(String(parsed.line2));
        if (parsed?.shorts) setShorts(true);
        window.sessionStorage.removeItem("reupai:thumb-prefill");
      }
    } catch {}
    try {
      const localShorts = JSON.parse(localStorage.getItem(THUMB_LAYOUTS_KEY + ":shorts") || "[]");
      if (Array.isArray(localShorts)) setShortsLayouts(localShorts);
      const ssThemes = JSON.parse(localStorage.getItem("reupai:shorts-themes-v1") || "[]");
      if (Array.isArray(ssThemes)) setShortsStudioThemes(ssThemes);
      const rawLayouts = localStorage.getItem(THUMB_LAYOUTS_KEY);
      if (rawLayouts) {
        const list = JSON.parse(rawLayouts);
        if (Array.isArray(list)) setSavedLayouts(list);
      }
    } catch {}
  }, []);

  useEffect(() => {
    if (!connected || !client) return;
    client.json("/api/library/outputs").then((res) => {
      const outs = Array.isArray(res?.outputs) ? res.outputs : [];
      setOutputVideos(outs.filter(thumbnailVideoOutput));
    }).catch(() => {});
    client.json("/api/library/downloads").then((res) => {
      const dls = Array.isArray(res?.videos) ? res.videos : (Array.isArray(res?.downloads) ? res.downloads : []);
      setDownloadedVideos(dls);
    }).catch(() => {});
    client.json("/api/library/ui-state/thumb_layouts_v1").then((res) => {
      const remote = res?.value?.layouts;
      if (Array.isArray(remote) && remote.length > 0) {
        setSavedLayouts((prev) => {
          const byId = new Map(prev.map((x) => [x.id, x]));
          remote.forEach((x) => { if (x?.id) byId.set(x.id, x); });
          const merged = Array.from(byId.values());
          try { localStorage.setItem(THUMB_LAYOUTS_KEY, JSON.stringify(merged)); } catch {}
          return merged;
        });
      }
    }).catch(() => {});
  }, [connected, client]);

  useEffect(() => {
    videoCoversRef.current = videoCovers;
  }, [videoCovers]);

  useEffect(() => {
    if (!connected || !client) return;
    if (videoPickerTab !== "outputs" && videoPickerTab !== "downloads") return;
    const rawList = videoPickerTab === "outputs" ? outputVideos : downloadedVideos;
    const q = videoSearch.trim().toLowerCase();
    const list = (q ? rawList.filter((it) => `${it.title || ""} ${it.video_id || ""}`.toLowerCase().includes(q)) : rawList).slice(0, 24);
    let cancelled = false;
    const queue = list.filter((item) => {
      const k = videoPickerTab === "outputs"
        ? `${item.channel || "default"}::${item.video_id}::${item.mode || "voiceover"}`
        : `${item.channel || item.channel_key || "default"}::${item.video_id}`;
      return !videoCoversRef.current[k];
    });
    if (queue.length === 0) return;

    const loadOne = async (item) => {
      if (cancelled) return;
      const k = videoPickerTab === "outputs"
        ? `${item.channel || "default"}::${item.video_id}::${item.mode || "voiceover"}`
        : `${item.channel || item.channel_key || "default"}::${item.video_id}`;
      try {
        const remoteThumb = String(item.thumbnail || item.cover || item.poster || "").trim();
        if (remoteThumb.startsWith("http://") || remoteThumb.startsWith("https://")) {
          const resp = await client.request(`/api/cover?url=${encodeURIComponent(remoteThumb)}`, { timeoutMs: 8000 });
          if (resp.ok) {
            const blob = await resp.blob();
            if (!cancelled && blob.size > 200) {
              const url = URL.createObjectURL(blob);
              setVideoCovers((prev) => (prev[k] ? prev : { ...prev, [k]: url }));
              return;
            }
          }
        }
        const qs = new URLSearchParams({
          video_id: String(item.video_id || ""),
          channel: String(item.channel || item.channel_key || "default"),
          mode: String(item.mode || "voiceover"),
          source: videoPickerTab === "outputs" ? "output" : "download",
          t: "-1",
          include_metadata: "false",
          thumb: "true",
        });
        const fr = await client.json(`/api/studio/thumbnail/frame?${qs.toString()}`, { timeoutMs: 12000 });
        if (!cancelled && fr?.image_data_url) {
          setVideoCovers((prev) => (prev[k] ? prev : { ...prev, [k]: fr.image_data_url }));
        }
      } catch {}
    };

    const workers = Array.from({ length: Math.min(4, queue.length) }, async () => {
      while (!cancelled && queue.length > 0) {
        const nextItem = queue.shift();
        if (nextItem) await loadOne(nextItem);
      }
    });
    void Promise.all(workers);
    return () => { cancelled = true; };
  }, [connected, client, videoPickerTab, outputVideos, downloadedVideos, videoSearch]);

  const saveCurrentLayout = () => {
    const cleanName = layoutName.trim() || `${shorts ? "Shorts" : "Bố cục"} ${PRESETS[presetKey]?.label || presetKey} #${layouts.length + 1}`;
    const entry = {
      id: `thumb_${Date.now()}`,
      name: cleanName,
      preset: presetKey,
      ...(shorts ? { panels } : {}),
      badge,
      badgeBg,
      episodeBadge,
      episodeBg,
      line1Color,
      line2Color,
      bgFrom,
      bgTo,
      fontSize,
      textY,
      vignette,
      textAlign,
      bgBrightness,
      bgContrast,
      bgSaturate,
      bgZoom,
      bgPanX,
      bgPanY,
      logoCorner,
      logoSize,
      showSafeZone,
    };
    const next = [entry, ...layouts.filter((x) => x.name !== cleanName)].slice(0, 20);
    if (shorts) setShortsLayouts(next);
    else setSavedLayouts(next);
    setLayoutName("");
    try { localStorage.setItem(THUMB_LAYOUTS_KEY + (shorts ? ":shorts" : ""), JSON.stringify(next)); }
    catch { setStudioStatus("Không đủ chỗ lưu bố cục trên trình duyệt."); return; }
    if (shorts) { setStudioStatus(`Đã lưu bố cục Shorts “${cleanName}”.`); return; }
    if (connected && client) {
      void client.json("/api/library/ui-state/thumb_layouts_v1", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ value: { layouts: next } }),
      }).catch(() => {});
    }
    setStudioStatus(`Đã lưu bố cục “${cleanName}” — có thể chọn dùng lại ở 1 Chạm & Xử lý video!`);
  };

  const applySavedLayout = (lay) => {
    if (!lay) return;
    if (shorts && lay.panels) setPanels(normalizePanels(lay.panels));
    if (lay.preset && PRESETS[lay.preset]) setPresetKey(lay.preset);
    if (lay.badge !== undefined) setBadge(lay.badge);
    if (lay.badgeBg) setBadgeBg(lay.badgeBg);
    if (lay.episodeBadge !== undefined) changeEpisode(lay.episodeBadge);
    if (lay.episodeBg) setEpisodeBg(lay.episodeBg);
    if (lay.line1Color) setLine1Color(lay.line1Color);
    if (lay.line2Color) setLine2Color(lay.line2Color);
    if (lay.bgFrom) setBgFrom(lay.bgFrom);
    if (lay.bgTo) setBgTo(lay.bgTo);
    if (lay.fontSize) setFontSize(Number(lay.fontSize));
    if (lay.textY) setTextY(Number(lay.textY));
    if (lay.vignette !== undefined) setVignette(Number(lay.vignette));
    if (lay.textAlign) setTextAlign(lay.textAlign);
    if (lay.bgBrightness !== undefined) setBgBrightness(Number(lay.bgBrightness));
    if (lay.bgContrast !== undefined) setBgContrast(Number(lay.bgContrast));
    if (lay.bgSaturate !== undefined) setBgSaturate(Number(lay.bgSaturate));
    if (lay.bgZoom !== undefined) setBgZoom(Number(lay.bgZoom));
    if (lay.bgPanX !== undefined) setBgPanX(Number(lay.bgPanX));
    if (lay.bgPanY !== undefined) setBgPanY(Number(lay.bgPanY));
    if (lay.logoCorner) setLogoCorner(lay.logoCorner);
    if (lay.logoSize !== undefined) setLogoSize(Number(lay.logoSize));
    if (lay.showSafeZone !== undefined) setShowSafeZone(Boolean(lay.showSafeZone));
    setStudioStatus(`Đã nạp bố cục “${lay.name}”.`);
  };

  const autoFillCtrForSelectedOutput = async () => {
    if (!connected || !client) {
      setStudioStatus("Hãy kết nối Local Engine để AI tự viết chữ CTR hot.");
      return;
    }
    ctrRequest.current?.abort();
    const request = ctrRequest.current = new AbortController();
    const meta = activeVideoMeta || (chosenOutput ? {
      video_id: chosenOutput.video_id,
      channel: chosenOutput.channel || "default",
      mode: chosenOutput.mode || "voiceover",
      source: "output",
      title: chosenOutput.title || "",
    } : null);
    const titleSeed = resolvedSourceTitle || meta?.title || topicPrompt || line1 || "Review phim hot";
    setCtrBusy(true);
    setStudioStatus("AI đang tham chiếu tên gốc nguồn & viết chữ CTR tự nhiên…");
    try {
      const res = await client.json("/api/studio/ctr-titles", {
        signal: request.signal,
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          video_id: meta?.video_id || "",
          channel: meta?.channel || "default",
          source_title: titleSeed,
          title: titleSeed,
          episode_hint: episodeBadge.trim(),
        }),
        timeoutMs: 30000,
      });
      if (request.signal.aborted) return;
      const mainLine = trimAtWord((res?.line1 || res?.titles?.[0] || titleSeed).toUpperCase(), 34);
      const subLine = trimAtWord(res?.line2 || res?.hook_3s || res?.titles?.[1] || "", 46);
      if (mainLine) setLine1(mainLine);
      setLine2(subLine);
      if (!editedEpisode.current && res?.episode_badge) setEpisodeBadge(String(res.episode_badge));
      if (res?.source_title) {
        setResolvedSourceTitle(String(res.source_title));
        setTopicPrompt(String(res.source_title));
      }
      setStudioStatus(
        res?.source_title
          ? `✓ Đã tạo chữ CTR từ tên gốc: “${trimAtWord(res.source_title, 54)}”`
          : "✓ Đã tự điền dòng chữ CTR hot từ AI!"
      );
    } catch (err) {
      if (!request.signal.aborted) setStudioStatus(`Không tạo được chữ CTR: ${err?.message || "Thử lại sau."}`);
    } finally {
      if (!request.signal.aborted) setCtrBusy(false);
    }
  };

  const attachThumbnailToOutput = async () => {
    if (!connected || !client || !selectedOutputKey) {
      setStudioStatus("Hãy chọn 1 video thành phẩm trên máy trước.");
      return;
    }
    const [ch, vid, m] = selectedOutputKey.split("::");
    setAttachBusy(true);
    setStudioStatus("Đang lưu ảnh Thumbnail 1280×720 gắn vào video thành phẩm…");
    try {
      const dataUrl = makeJpeg();
      const res = await client.json("/api/outputs/thumbnail", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ video_id: vid, channel: ch || "default", mode: m || "voiceover", image_data_url: dataUrl }),
      });
      setStudioStatus(`✓ Đã lưu Thumbnail (${res?.filename || "thumbnail.jpg"}) gắn thẳng vào video thành phẩm!`);
    } catch (err) {
      setStudioStatus(`Lỗi gắn thumbnail: ${err?.message || "Thử lại sau."}`);
    } finally {
      setAttachBusy(false);
    }
  };

  const applyPreset = (key) => {
    const p = PRESETS[key];
    if (!p) return;
    setPresetKey(key);
    setBadge(p.badge);
    setBadgeBg(p.badgeBg);
    setLine1(p.line1);
    setLine2(p.line2);
    setLine1Color(p.line1Color);
    setLine2Color(p.line2Color);
    setBgFrom(p.bgFrom);
    setBgTo(p.bgTo);
  };

  const drawCanvas = (canvas, includeSafeZone) => {
    if (!canvas) return;
    if (shorts) return drawShorts(canvas, design, bgImage, { guide: includeSafeZone, safeZone: shortsSafeZone });
    const ctx = canvas.getContext("2d");
    const W = 1280;
    const H = 720;
    ctx.clearRect(0, 0, W, H);

    // 1. Background gradient or uploaded photo (with optional Photo Pop color grading)
    const grad = ctx.createLinearGradient(0, 0, W, H);
    grad.addColorStop(0, bgFrom);
    grad.addColorStop(1, bgTo);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);

    if (bgImage) {
      const imgRatio = bgImage.width / bgImage.height;
      const canvasRatio = W / H;
      let dw = W, dh = H;
      if (imgRatio > canvasRatio) {
        dh = H * bgZoom;
        dw = dh * imgRatio;
      } else {
        dw = W * bgZoom;
        dh = dw / imgRatio;
      }
      const dx = (W - dw) / 2 + (bgPanX / 100) * (W * 0.5);
      const dy = (H - dh) / 2 + (bgPanY / 100) * (H * 0.5);
      ctx.save();
      if (bgBrightness !== 100 || bgContrast !== 100 || bgSaturate !== 100) {
        ctx.filter = `brightness(${bgBrightness}%) contrast(${bgContrast}%) saturate(${bgSaturate}%)`;
      }
      ctx.drawImage(bgImage, dx, dy, dw, dh);
      ctx.restore();
    }

    // 2. Cinematic bottom vignette for crisp text readability
    const alpha = Math.max(0, Math.min(1, vignette / 100));
    const vig = ctx.createLinearGradient(0, H * 0.25, 0, H);
    vig.addColorStop(0, "rgba(0,0,0,0)");
    vig.addColorStop(1, `rgba(0,0,0,${(0.92 * alpha).toFixed(2)})`);
    ctx.fillStyle = vig;
    ctx.fillRect(0, 0, W, H);

    // 3. Top-left badge
    if (badge.trim()) {
      ctx.save();
      ctx.font = "900 38px 'Segoe UI', Arial, sans-serif";
      const textW = ctx.measureText(badge.trim()).width;
      const padX = 24;
      const boxW = textW + padX * 2;
      const boxH = 60;
      ctx.fillStyle = badgeBg;
      ctx.beginPath();
      ctx.roundRect(44, 42, boxW, boxH, 10);
      ctx.fill();
      ctx.fillStyle = isLightHex(badgeBg) ? "#09090b" : "#ffffff";
      ctx.textBaseline = "middle";
      ctx.fillText(badge.trim(), 44 + padX, 42 + boxH / 2 + 2);
      ctx.restore();
    }

    // 3b. Top-right Episode / Part badge (e.g. TẬP 1, TẬP 1-5, FULL TẬP)
    if (episodeBadge.trim()) {
      ctx.save();
      const epText = episodeBadge.trim().toUpperCase();
      ctx.font = "900 38px 'Segoe UI', Arial, sans-serif";
      const textW = ctx.measureText(epText).width;
      const padX = 24;
      const boxW = textW + padX * 2;
      const boxH = 60;
      const boxX = W - 44 - boxW;
      ctx.shadowColor = "rgba(0,0,0,0.65)";
      ctx.shadowBlur = 14;
      ctx.shadowOffsetY = 4;
      ctx.fillStyle = episodeBg;
      ctx.beginPath();
      ctx.roundRect(boxX, 42, boxW, boxH, 10);
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.shadowOffsetY = 0;
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = "rgba(255,255,255,0.45)";
      ctx.stroke();
      ctx.fillStyle = isLightHex(episodeBg) ? "#09090b" : "#ffffff";
      ctx.textBaseline = "middle";
      ctx.fillText(epText, boxX + padX, 42 + boxH / 2 + 2);
      ctx.restore();
    }

    // 3c. Optional Channel Logo PNG
    if (logoImage) {
      const lSize = Math.max(48, Math.min(220, Number(logoSize) || 110));
      const lRatio = logoImage.width / Math.max(1, logoImage.height);
      const lw = lRatio >= 1 ? lSize : lSize * lRatio;
      const lh = lRatio >= 1 ? lSize / lRatio : lSize;
      const lx = (logoCorner === "tr" || logoCorner === "br") ? W - lw - 44 : 44;
      const ly = (logoCorner === "br" || logoCorner === "bl") ? H - lh - (logoCorner === "br" ? 110 : 42) : (badge.trim() && logoCorner === "tl" ? 118 : (episodeBadge.trim() && logoCorner === "tr" ? 118 : 42));
      ctx.save();
      ctx.shadowColor = "rgba(0,0,0,0.65)";
      ctx.shadowBlur = 12;
      ctx.drawImage(logoImage, lx, ly, lw, lh);
      ctx.restore();
    }

    // 4. Main 2-line headline with bold outline + drop shadow
    const baseY = Math.round((textY / 100) * H);
    const anchorX = textAlign === "center" ? W / 2 : (textAlign === "right" ? W - 48 : 48);
    ctx.save();
    ctx.textAlign = textAlign;
    ctx.textBaseline = "alphabetic";
    ctx.lineJoin = "round";
    ctx.shadowColor = "rgba(0,0,0,0.85)";
    ctx.shadowBlur = 18;
    ctx.shadowOffsetY = 6;

    if (line1.trim()) {
      ctx.font = `900 ${fontSize}px 'Segoe UI Black', 'Impact', Arial, sans-serif`;
      ctx.lineWidth = Math.max(8, Math.round(fontSize * 0.14));
      ctx.strokeStyle = "#000000";
      ctx.strokeText(line1.trim(), anchorX, baseY, W - 120);
      ctx.fillStyle = line1Color;
      ctx.fillText(line1.trim(), anchorX, baseY, W - 120);
    }
    if (line2.trim()) {
      const subSize = Math.round(fontSize * 0.62);
      ctx.font = `800 ${subSize}px 'Segoe UI', Arial, sans-serif`;
      ctx.lineWidth = Math.max(6, Math.round(subSize * 0.14));
      ctx.strokeStyle = "#000000";
      const y2 = baseY + Math.round(subSize * 1.22);
      ctx.strokeText(line2.trim(), anchorX, y2, W - 240);
      ctx.fillStyle = line2Color;
      ctx.fillText(line2.trim(), anchorX, y2, W - 240);
    }
    ctx.restore();

    // 4b. Draw interactive AI-erase selection boxes (preview only, never exported)
    if (includeSafeZone && (eraseBoxes.length > 0 || dragBox)) {
      ctx.save();
      ctx.strokeStyle = "#ef4444";
      ctx.fillStyle = "rgba(239,68,68,0.22)";
      ctx.lineWidth = 3;
      ctx.setLineDash([10, 6]);
      [...eraseBoxes, ...(dragBox ? [dragBox] : [])].forEach((b) => {
        ctx.fillRect(b.x * W, b.y * H, b.width * W, b.height * H);
        ctx.strokeRect(b.x * W, b.y * H, b.width * W, b.height * H);
      });
      ctx.restore();
    }

    // 5. YouTube 12:34 safe-zone guide (only in preview, never exported)
    if (includeSafeZone) {
      ctx.save();
      ctx.strokeStyle = "rgba(255,255,255,0.65)";
      ctx.setLineDash([8, 6]);
      ctx.lineWidth = 2;
      ctx.strokeRect(W - 220, H - 96, 188, 64);
      ctx.fillStyle = "rgba(0,0,0,0.82)";
      ctx.beginPath();
      ctx.roundRect(W - 144, H - 78, 102, 38, 7);
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      ctx.font = "700 24px 'Segoe UI', Arial, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("12:34", W - 93, H - 59);
      ctx.restore();
    }
  };

  useEffect(() => {
    drawCanvas(canvasRef.current, shorts || showSafeZone);
    const small = previewCanvasRef.current;
    if (small && canvasRef.current) {
      const sctx = small.getContext("2d");
      sctx.clearRect(0, 0, small.width, small.height);
      sctx.drawImage(canvasRef.current, 0, 0, small.width, small.height);
    }
  }, [shorts, showSafeZone, shortsSafeZone, bgImage, panels, line1, line2, line1Color, line2Color, badge, badgeBg,
      episodeBadge, episodeBg, fontSize, bgFrom, bgTo, textY, vignette, bgBrightness, bgContrast, bgSaturate,
      bgZoom, bgPanX, bgPanY, textAlign, logoImage, logoCorner, logoSize, eraseBoxes, dragBox]);

  const fetchKeyframes = async () => {
    if (!activeVideoMeta || activeVideoMeta.source === "local" || !client) return;
    setKeyframesBusy(true);
    try {
      const qs = new URLSearchParams({
        video_id: String(activeVideoMeta.video_id || ""),
        channel: String(activeVideoMeta.channel || "default"),
        mode: String(activeVideoMeta.mode || "voiceover"),
        source: String(activeVideoMeta.source || "output"),
      });
      const res = await client.json(`/api/studio/thumbnail/keyframes?${qs.toString()}`, { timeoutMs: 30000 });
      if (Array.isArray(res?.frames) && res.frames.length) {
        setKeyframes(res.frames);
        setStudioStatus(`Đã cắt ${res.frames.length} khung hình gợi ý — bấm vào ảnh bạn thích để làm nền!`);
      }
    } catch (err) {
      setStudioStatus(`Không cắt được 4 khung hình: ${err?.message || "Thử lại sau."}`);
    } finally {
      setKeyframesBusy(false);
    }
  };

  const handleCleanBackground = async ({ autoDetect = false } = {}) => {
    if (!connected || !client) {
      setStudioStatus("Hãy kết nối Local Engine để dùng AI làm sạch nền.");
      return;
    }
    if (!bgImage) {
      setStudioStatus("Hãy chọn video hoặc ảnh nền trước khi làm sạch.");
      return;
    }
    if (!autoDetect && eraseBoxes.length === 0) {
      setStudioStatus("Hãy bật 'Khoanh vùng xóa' và kéo chuột trên ảnh bìa, hoặc bấm 'Tự động xóa chữ/logo'.");
      return;
    }
    setCleanBusy(true);
    const labelMap = { migan: "MI-GAN", lama: "LaMa HD", propainter: "ProPainter Cloud", blur: "Làm mờ (Blur)" };
    setStudioStatus(`Đang làm sạch chữ/logo trên ảnh nền bằng ${labelMap[cleanModel] || cleanModel}…`);
    try {
      const off = document.createElement("canvas");
      off.width = 1280;
      off.height = 720;
      const octx = off.getContext("2d");
      const imgRatio = bgImage.width / bgImage.height;
      const canvasRatio = 1280 / 720;
      let dw = 1280, dh = 720;
      if (imgRatio > canvasRatio) {
        dh = 720 * bgZoom;
        dw = dh * imgRatio;
      } else {
        dw = 1280 * bgZoom;
        dh = dw / imgRatio;
      }
      const dx = (1280 - dw) / 2 + (bgPanX / 100) * (1280 * 0.5);
      const dy = (720 - dh) / 2 + (bgPanY / 100) * (720 * 0.5);
      octx.fillStyle = "#090b12";
      octx.fillRect(0, 0, 1280, 720);
      octx.drawImage(bgImage, dx, dy, dw, dh);
      const rawUrl = off.toDataURL("image/jpeg", 0.95);
      const res = await client.json("/api/studio/thumbnail/clean-bg", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          image_data_url: rawUrl,
          model: cleanModel,
          boxes: autoDetect ? [] : eraseBoxes,
          auto_detect: autoDetect,
        }),
        timeoutMs: 120000,
      });
      if (res?.image_data_url) {
        const cleanedImg = new window.Image();
        cleanedImg.src = res.image_data_url;
        await cleanedImg.decode();
        setBgHistory((prev) => [...prev.slice(-4), { image: bgImage, zoom: bgZoom, panX: bgPanX, panY: bgPanY }]);
        setBgImage(cleanedImg);
        setBgZoom(1);
        setBgPanX(0);
        setBgPanY(0);
        setFramePreviewUrl(res.image_data_url);
        setEraseBoxes([]);
        setEraseMode(false);
        setStudioStatus(`✓ Đã làm sạch nền bằng ${(labelMap[res.used_model] || res.used_model || cleanModel)}${res.note ? ` (${res.note})` : ""}!`);
      }
    } catch (err) {
      setStudioStatus(`Lỗi làm sạch nền AI: ${err?.message || "Thử lại sau."}`);
    } finally {
      setCleanBusy(false);
    }
  };

  const handleUploadLogo = (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const img = new window.Image();
      img.onload = () => setLogoImage(img);
      img.src = String(reader.result || "");
    };
    reader.readAsDataURL(file);
  };

  const fetchAiHookVariants = async () => {
    const seed = (topicPrompt || resolvedSourceTitle || activeVideoMeta?.title || line1 || "").trim();
    if (!seed) return;
    if (!connected || !client) {
      setHooks(generateHookSuggestions(seed));
      return;
    }
    setAiHooksBusy(true);
    try {
      const res = await client.json("/api/studio/ctr-titles", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          video_id: activeVideoMeta?.video_id || "",
          source_title: seed,
          title: seed,
        }),
        timeoutMs: 30000,
      });
      const titles = Array.isArray(res?.titles) ? res.titles : [];
      const list = [];
      if (res?.line1) list.push({ line1: trimAtWord(res.line1.toUpperCase(), 34), line2: trimAtWord(res.line2 || res.hook_3s || "", 46) });
      titles.forEach((t, idx) => {
        const l1 = trimAtWord(String(t).toUpperCase(), 34);
        if (l1 && !list.some((x) => x.line1 === l1)) {
          list.push({ line1: l1, line2: trimAtWord(idx === 0 ? (res.hook_3s || res.line2 || "xem ngay kẻo lỡ!") : (res.line2 || "cái kết cực bất ngờ!"), 46) });
        }
      });
      setHooks(list.length ? list.slice(0, 3) : generateHookSuggestions(seed));
    } catch {
      setHooks(generateHookSuggestions(seed));
    } finally {
      setAiHooksBusy(false);
    }
  };

  const canvasNormPoint = (e) => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect || !rect.width || !rect.height) return null;
    return {
      x: Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height)),
    };
  };

  const onCanvasPointerDown = (e) => {
    if (shorts || !eraseMode) return;
    const pt = canvasNormPoint(e);
    if (!pt) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    setDragBox({ startX: pt.x, startY: pt.y, x: pt.x, y: pt.y, width: 0, height: 0 });
  };

  const onCanvasPointerMove = (e) => {
    if (!dragBox) return;
    const pt = canvasNormPoint(e);
    if (!pt) return;
    setDragBox({
      startX: dragBox.startX,
      startY: dragBox.startY,
      x: Math.min(dragBox.startX, pt.x),
      y: Math.min(dragBox.startY, pt.y),
      width: Math.abs(pt.x - dragBox.startX),
      height: Math.abs(pt.y - dragBox.startY),
    });
  };

  const onCanvasPointerUp = () => {
    if (!dragBox) return;
    if (dragBox.width > 0.015 && dragBox.height > 0.015) {
      setEraseBoxes((prev) => [...prev, { x: dragBox.x, y: dragBox.y, width: dragBox.width, height: dragBox.height }]);
    }
    setDragBox(null);
  };

  const fetchServerFrame = async (meta, tSec = -1, { silent = false } = {}) => {
    if (!meta || !client) return false;
    frameRequest.current?.abort();
    const request = frameRequest.current = new AbortController();
    setFrameBusy(true);
    try {
      const qs = new URLSearchParams({
        video_id: String(meta.video_id || ""),
        channel: String(meta.channel || "default"),
        mode: String(meta.mode || "voiceover"),
        source: String(meta.source || "output"),
        t: String(tSec),
        include_metadata: String(tSec < 0),
      });
      if (shorts) {
        qs.set("slot_height", String(panels.slot));
        qs.set("fit", String(panels.fit));
      }
      const res = await client.json(`/api/studio/thumbnail/frame?${qs.toString()}`, { timeoutMs: 25000, signal: request.signal });
      if (request.signal.aborted) return false;
      if (res?.image_data_url) {
        const img = new window.Image();
        img.src = res.image_data_url;
        await img.decode();
        if (request.signal.aborted) return false;
        setFramePreviewUrl(res.image_data_url);
        setBgImage(img);
        if (typeof res.duration === "number" && res.duration > 0) setPickerDuration(res.duration);
        if (typeof res.t === "number" && res.t >= 0) setPickerTime(res.t);
        if (res.source_title && (res.source_title !== meta.video_id || !meta.title)) {
          setResolvedSourceTitle(String(res.source_title));
          setTopicPrompt(String(res.source_title));
        }
        if (res.episode_badge && !editedEpisode.current) {
          setEpisodeBadge(String(res.episode_badge));
        }
        if (!silent) {
          setStudioStatus(`Đã lấy khung hình tại ${formatTimecode(res.t || 0)}.`);
        }
        return true;
      }
      if (!silent) setStudioStatus("Không cắt được khung hình từ video này.");
      return false;
    } catch (err) {
      if (!request.signal.aborted) setStudioStatus(`Lỗi cắt khung hình: ${err?.message || "Thử lại sau."}`);
      return false;
    } finally {
      if (!request.signal.aborted) setFrameBusy(false);
    }
  };

  useEffect(() => {
    if (!activeVideoMeta || activeVideoMeta.source === "local") return;
    const timer = window.setTimeout(() => {
      void fetchServerFrame(activeVideoMeta, pickerDuration ? pickerTime : -1, { silent: true });
    }, 220);
    return () => window.clearTimeout(timer);
  }, [shorts, panels.slot, panels.fit]);

  const captureFrameFromPickerVideo = async ({ silent = false } = {}) => {
    if (videoPickerTab !== "local" && activeVideoMeta) {
      return await fetchServerFrame(activeVideoMeta, pickerTime, { silent });
    }
    const el = pickerVideoRef.current;
    if (!el || !el.videoWidth || !el.videoHeight) {
      if (!silent) setStudioStatus("Video chưa sẵn sàng để chụp khung hình.");
      return false;
    }
    try {
      frameRequest.current?.abort();
      const request = frameRequest.current = new AbortController();
      const c = document.createElement("canvas");
      c.width = el.videoWidth;
      c.height = el.videoHeight;
      c.getContext("2d").drawImage(el, 0, 0, c.width, c.height);
      const dataUrl = c.toDataURL("image/jpeg", 0.92);
      setFramePreviewUrl(dataUrl);
      const img = new window.Image();
      img.src = dataUrl;
      await img.decode();
      if (request.signal.aborted) return false;
      setBgImage(img);
      if (!silent) setStudioStatus(`Đã lấy khung hình tại ${formatTimecode(el.currentTime || 0)}.`);
      return true;
    } catch {
      if (!silent) setStudioStatus("Không chụp được khung hình từ video này.");
      return false;
    }
  };

  const resetSource = () => {
    frameRequest.current?.abort();
    ctrRequest.current?.abort();
    editedEpisode.current = false;
    setFrameBusy(false);
    setCtrBusy(false);
    setSelectedVideoSrcKey("");
    setSelectedOutputKey("");
    setEpisodeBadge("");
    setTopicPrompt("");
    setHooks([]);
    setStudioStatus("");
    setBgImage(null);
    setPickerVideoUrl("");
    setFramePreviewUrl("");
    setPickerDuration(0);
    setPickerTime(0);
    setActiveVideoMeta(null);
    setResolvedSourceTitle("");
  };

  const handleSelectLibraryVideo = async (key) => {
    resetSource();
    setSelectedVideoSrcKey(key);
    if (!key || !client) return;
    if (videoPickerTab === "outputs") {
      setSelectedOutputKey(key);
      const [ch, vid, mode] = key.split("::");
      const found = outputVideos.find((o) => `${o.channel || "default"}::${o.video_id}::${o.mode || "voiceover"}` === key);
      const meta = { video_id: vid, channel: ch || "default", mode: mode || "voiceover", source: "output", title: found?.title || "" };
      setActiveVideoMeta(meta);
      setFileName(`${vid || "reupai"}-thumb`);
      if (found?.title) setTopicPrompt(found.title);
      setStudioStatus("Đang lấy khung hình từ thành phẩm…");
      await fetchServerFrame(meta, -1);
    } else if (videoPickerTab === "downloads") {
      const [ch, vid] = key.split("::");
      const found = downloadedVideos.find((d) => `${d.channel || d.channel_key || "default"}::${d.video_id}` === key);
      const meta = { video_id: vid, channel: ch || "default", mode: "voiceover", source: "download", title: found?.title || "" };
      setActiveVideoMeta(meta);
      setFileName(`${vid || "reupai"}-thumb`);
      if (found?.title) setTopicPrompt(found.title);
      setStudioStatus("Đang lấy khung hình từ video đã tải…");
      await fetchServerFrame(meta, -1);
    }
  };

  useEffect(() => {
    if (autoSelectedRef.current || !connected || !client) return;
    if (videoPickerTab !== "outputs" || outputVideos.length === 0) return;
    if (selectedVideoSrcKey || bgImage || activeVideoMeta) return;
    autoSelectedRef.current = true;
    const first = outputVideos[0];
    const k = `${first.channel || "default"}::${first.video_id}::${first.mode || "voiceover"}`;
    void handleSelectLibraryVideo(k);
  }, [connected, client, videoPickerTab, outputVideos, selectedVideoSrcKey, bgImage, activeVideoMeta]);

  const handleUploadLocalVideo = (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    resetSource();
    const blobUrl = URL.createObjectURL(file);
    setPickerVideoUrl(blobUrl);
    const cleanName = file.name.replace(/\.[^.]+$/, "");
    setActiveVideoMeta({ source: "local", title: cleanName, file });
    setResolvedSourceTitle(cleanName);
    setTopicPrompt(cleanName);
    setFileName(`${cleanName}-thumb`);
    setStudioStatus(`Đã nạp video “${file.name}” — kéo thanh tua để chọn khung hình đẹp nhất!`);
  };

  const handleUploadBg = (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    frameRequest.current?.abort();
    const request = frameRequest.current = new AbortController();
    setFrameBusy(false);
    const reader = new FileReader();
    reader.onload = () => {
      const img = new window.Image();
      img.onload = () => { if (!request.signal.aborted) setBgImage(img); };
      img.src = String(reader.result || "");
    };
    reader.readAsDataURL(file);
  };

  const exportCanvas = () => {
    const offscreen = document.createElement("canvas");
    offscreen.width = shorts ? 1080 : 1280;
    offscreen.height = shorts ? 1920 : 720;
    drawCanvas(offscreen, false);
    return offscreen;
  };
  const makeJpeg = () => imageForPublish(exportCanvas());

  const exportImage = (format) => {
    const a = document.createElement("a");
    try { a.href = format === "jpg" ? makeJpeg() : exportCanvas().toDataURL("image/png"); }
    catch (err) { setStudioStatus(err.message); return; }
    a.download = `${(fileName || "reupai-thumbnail").trim()}.${format}`;
    a.click();
  };

  const pillBtn = (active) => ({
    padding: "4px 10px",
    borderRadius: "7px 2px 7px 2px",
    border: `1px solid ${active ? "rgb(239 68 68 / 60%)" : "rgb(255 255 255 / 11%)"}`,
    background: active ? "rgb(220 38 38 / 18%)" : "rgb(255 255 255 / 4%)",
    color: active ? "#fecaca" : "#cbd5e1",
    fontSize: "11.5px",
    fontWeight: active ? 700 : 500,
    cursor: "pointer",
  });

  return (
    <div className="ts-studio">
      {/* Left: Canvas + Export + Small Feed Preview */}
      <section className="panel" style={{ padding: "16px 18px", display: "flex", flexDirection: "column", gap: "12px" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "8px" }}>
          <div>
            <h2 style={{ margin: 0 }}>{shorts ? "Thiết kế Shorts" : "Ảnh bìa YouTube"}</h2>
            <p className="muted" style={{ margin: "2px 0 0", fontSize: "12px" }}>{shorts ? "1080 × 1920 · Video ở giữa hai dải nền" : "1280 × 720 · Xem trước và xuất ảnh bìa"}</p>
          </div>
          <div className="ts-switch" role="group" aria-label="Định dạng">
            <button type="button" aria-pressed={!shorts} onClick={() => setShorts(false)}>YouTube 16:9</button>
            <button type="button" aria-pressed={shorts} onClick={() => setShorts(true)}>Shorts 9:16</button>
          </div>
        </div>

        {/* Presets */}
        <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
          {Object.entries(PRESETS).map(([k, p]) => (
            <button key={k} type="button" aria-pressed={presetKey === k} style={pillBtn(presetKey === k)} onClick={() => applyPreset(k)}>
              {p.label}
            </button>
          ))}
        </div>

        <div className={shorts ? "ts-portrait" : ""}>
          <canvas
            ref={canvasRef}
            aria-label="Xem trước thiết kế"
            width={shorts ? 1080 : 1280}
            height={shorts ? 1920 : 720}
            className="ts-canvas"
            style={!shorts && eraseMode ? { cursor: "crosshair", touchAction: "none" } : undefined}
            onPointerDown={onCanvasPointerDown}
            onPointerMove={onCanvasPointerMove}
            onPointerUp={onCanvasPointerUp}
          />
          {shorts && <PanelDesigner panels={panels} onChange={setPanels} showSafeZone={shortsSafeZone} onToggleSafeZone={setShortsSafeZone} />}
        </div>
        {!shorts && <label className="ts-fit" style={{ margin: 0 }}>
          <input type="checkbox" checked={showSafeZone} onChange={(e) => setShowSafeZone(e.target.checked)} />
          Khung thời lượng 12:34
        </label>}
        {bgImage && (
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center", padding: "8px 10px", borderRadius: 8, border: "1px solid rgba(255,255,255,0.10)", background: "rgba(255,255,255,0.025)" }}>
            <strong style={{ fontSize: 11.5, marginRight: 2 }}>🧹 Làm sạch / Làm mờ nền:</strong>
            <select
              aria-label="Mô hình AI làm sạch nền"
              value={cleanModel}
              onChange={(e) => setCleanModel(e.target.value)}
              style={{ minHeight: 30, padding: "0 8px", borderRadius: 7, border: "1px solid rgba(255,255,255,0.14)", background: "#0d0d10", color: "#f8fafc", fontSize: 11.5 }}
            >
              <option value="migan">MI-GAN (Xóa AI nhanh)</option>
              <option value="lama">LaMa HD (Xóa AI mịn)</option>
              <option value="propainter">ProPainter (Cloud Siêu sạch)</option>
              <option value="blur">Làm mờ vùng chữ (Blur nhanh)</option>
            </select>
            {!shorts && (
              <button
                type="button"
                className={eraseMode ? "btn primary" : "btn secondary"}
                style={{ minHeight: 30, padding: "0 9px", fontSize: 11.5 }}
                onClick={() => setEraseMode((v) => !v)}
              >
                {eraseMode ? `Đang khoanh (${eraseBoxes.length})` : "✏️ Khoanh vùng"}
              </button>
            )}
            {!shorts && eraseBoxes.length > 0 && (
              <button
                type="button"
                className="btn primary"
                disabled={cleanBusy || !connected}
                style={{ minHeight: 30, padding: "0 10px", fontSize: 11.5 }}
                onClick={() => handleCleanBackground({ autoDetect: false })}
              >
                {cleanBusy ? "Đang xử lý…" : (cleanModel === "blur" ? `💧 Làm mờ ${eraseBoxes.length} vùng` : `🧹 Xóa ${eraseBoxes.length} vùng`)}
              </button>
            )}
            <button
              type="button"
              className="btn secondary"
              disabled={cleanBusy || !connected}
              style={{ minHeight: 30, padding: "0 10px", fontSize: 11.5 }}
              onClick={() => handleCleanBackground({ autoDetect: true })}
            >
              {cleanBusy ? "Đang xử lý…" : (cleanModel === "blur" ? "💧 Tự làm mờ sub/logo" : "✨ Tự xóa chữ/logo gốc")}
            </button>
            {eraseBoxes.length > 0 && (
              <button type="button" className="btn" style={{ minHeight: 30, padding: "0 8px", fontSize: 11 }} onClick={() => setEraseBoxes([])}>Bỏ khoanh</button>
            )}
            {bgHistory.length > 0 && (
              <button
                type="button"
                className="btn"
                style={{ minHeight: 30, padding: "0 8px", fontSize: 11 }}
                onClick={() => {
                  const prev = bgHistory[bgHistory.length - 1];
                  setBgHistory((h) => h.slice(0, -1));
                  if (prev?.image) {
                    setBgImage(prev.image);
                    if (prev.zoom !== undefined) setBgZoom(prev.zoom);
                    if (prev.panX !== undefined) setBgPanX(prev.panX);
                    if (prev.panY !== undefined) setBgPanY(prev.panY);
                  } else if (prev) {
                    setBgImage(prev);
                  }
                  setStudioStatus("Đã hoàn tác ảnh nền trước đó.");
                }}
              >
                ↩️ Hoàn tác
              </button>
            )}
          </div>
        )}
        <ThumbnailDelivery client={client} connected={connected} shorts={shorts} source={activeVideoMeta} duration={pickerDuration}
          trimRange={shortsTrim} onTrimChange={setShortsTrim}
          target={chosenOutput} design={design} makeJpeg={makeJpeg} busy={frameBusy || ctrBusy || cleanBusy} canRender={canRender} onRendered={setOutputVideos} />

        {/* Export bar */}
        <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", alignItems: "center" }}>
          <input
            value={fileName}
            onChange={(e) => setFileName(e.target.value)}
            placeholder="Tên file thumbnail"
            style={{ flex: "1 1 180px", minHeight: "34px", padding: "0 10px", borderRadius: "8px 2px 8px 2px", border: "1px solid rgb(255 255 255 / 12%)", background: "#0d0d10", color: "#f8fafc", fontSize: "12px" }}
          />
          <button type="button" className="btn primary" disabled={frameBusy} onClick={() => exportImage("jpg")}>Tải JPG (&lt; 2 MB)</button>
          <button type="button" className="btn" disabled={frameBusy} onClick={() => exportImage("png")}>Tải PNG</button>
        </div>

        {/* Save Reusable Layout & Attach to Rendered Output Video */}
        <div style={{ display: "flex", flexDirection: "column", gap: "8px", padding: "10px 12px", borderRadius: "9px 3px 9px 3px", border: "1px solid rgb(239 68 68 / 32%)", background: "rgba(220, 38, 38, 0.06)", fontSize: "12px" }}>
          <strong>{shorts ? "Bố cục Shorts đã lưu" : "Lưu bố cục và gắn ảnh vào thành phẩm"}</strong>
          <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", alignItems: "center" }}>
            <input
              value={layoutName}
              onChange={(e) => setLayoutName(e.target.value)}
              placeholder="Đặt tên bố cục (vd: Review Đỏ Vàng)…"
              style={{ flex: "1 1 170px", minHeight: "32px", padding: "0 9px", borderRadius: "7px 2px 7px 2px", border: "1px solid rgb(255 255 255 / 12%)", background: "#0d0d10", color: "#f8fafc", fontSize: "11.5px" }}
            />
            <button type="button" className="btn primary" style={{ minHeight: "32px", fontSize: "11.5px" }} onClick={saveCurrentLayout}>
              💾 Lưu bố cục
            </button>
            {layouts.length > 0 && (
              <select
                aria-label="Chọn bố cục đã lưu"
                value=""
                onChange={(e) => {
                  const found = layouts.find((x) => x.id === e.target.value);
                  if (found) applySavedLayout(found);
                }}
                style={{ minHeight: "32px", padding: "0 8px", borderRadius: "7px 2px 7px 2px", border: "1px solid rgb(255 255 255 / 12%)", background: "#0d0d10", color: "#f8fafc", fontSize: "11.5px" }}
              >
                <option value="">Bố cục đã lưu ({layouts.length})</option>
                {layouts.map((lay) => <option key={lay.id} value={lay.id}>★ {lay.name}</option>)}
              </select>
            )}
          </div>
          {!shorts && <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", alignItems: "center" }}>
            <select
              aria-label="Chọn video thành phẩm để gắn thumbnail"
              value={selectedOutputKey}
              onChange={(e) => setSelectedOutputKey(e.target.value)}
              style={{ flex: "1 1 200px", minHeight: "32px", padding: "0 8px", borderRadius: "7px 2px 7px 2px", border: "1px solid rgb(255 255 255 / 12%)", background: "#0d0d10", color: "#f8fafc", fontSize: "11.5px" }}
            >
              <option value="">{outputVideos.length ? "Chọn thành phẩm để gắn ảnh hoặc đăng" : "Chưa có video thành phẩm trên máy"}</option>
              {outputVideos.map((o) => {
                const k = `${o.channel || "default"}::${o.video_id}::${o.mode || "voiceover"}`;
                return <option key={k} value={k}>{o.title || o.video_id} ({o.mode_label || o.mode})</option>;
              })}
            </select>
            <button type="button" className="btn secondary" style={{ minHeight: "32px", fontSize: "11.5px" }} disabled={ctrBusy || !connected} onClick={autoFillCtrForSelectedOutput}>
              {ctrBusy ? "Đang tạo CTR…" : "🔥 AI thay chữ CTR hot"}
            </button>
            <button type="button" className="btn primary" style={{ minHeight: "32px", fontSize: "11.5px" }} disabled={frameBusy || attachBusy || !connected || !chosenOutput} onClick={attachThumbnailToOutput}>
              {attachBusy ? "Đang lưu…" : "🎯 Gắn vào Video Thành phẩm"}
            </button>
          </div>}
        </div>

        {/* Live Small Feed Readability Check */}
        {!shorts && <div style={{ paddingTop: "8px", borderTop: "1px solid rgb(255 255 255 / 8%)", display: "flex", alignItems: "center", gap: "14px", flexWrap: "wrap" }}>
          <canvas ref={previewCanvasRef} width={240} height={135} style={{ width: "200px", height: "112px", borderRadius: "8px 2px 8px 2px", border: "1px solid rgb(255 255 255 / 12%)" }} />
          <div style={{ fontSize: "12px" }}>
            <strong>Xem trước cỡ nhỏ trên YouTube</strong>
            <p className="muted" style={{ margin: "3px 0 0", fontSize: "11.5px" }}>Kiểm tra chữ vẫn đọc rõ ở kích thước điện thoại &amp; trang chủ YouTube.</p>
          </div>
        </div>}
      </section>

      {/* Right: Controls & Smart Hook Ideas */}
      <section className="panel" style={{ padding: "16px 18px", display: "flex", flexDirection: "column", gap: "12px" }}>
        <strong style={{ fontSize: "13px" }}>{shorts ? "Chọn video ở giữa" : "Chọn video và ảnh nền"}</strong>
        {studioStatus && <small role="status">{studioStatus}</small>}

        {/* Video Picker Box (Thành phẩm / Đã tải / File máy) */}
        <div style={{ display: "flex", flexDirection: "column", gap: "8px", padding: "10px 12px", borderRadius: "10px", border: "1px solid rgb(239 68 68 / 32%)", background: "rgba(255,255,255,0.025)" }}>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: "4px" }}>
            {[
              ["outputs", `Thành phẩm (${outputVideos.length})`],
              ["downloads", `Đã tải (${downloadedVideos.length})`],
              ["local", "Video từ máy"],
            ].map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                aria-pressed={videoPickerTab === k}
                onClick={() => { if (k !== videoPickerTab) { resetSource(); setVideoPickerTab(k); } }}
                style={{ ...pillBtn(videoPickerTab === k), padding: "5px 4px", fontSize: "11px", textAlign: "center" }}
              >
                {lbl}
              </button>
            ))}
          </div>

          {(videoPickerTab === "outputs" || videoPickerTab === "downloads") && (
            <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
              <input
                type="search"
                value={videoSearch}
                onChange={(e) => setVideoSearch(e.target.value)}
                placeholder={videoPickerTab === "outputs" ? "Tìm video Thành phẩm…" : "Tìm video Đã tải…"}
                style={{ minHeight: "30px", padding: "0 8px", borderRadius: "7px", border: "1px solid rgba(255,255,255,0.14)", background: "#0d0d10", color: "#f8fafc", fontSize: "11.5px" }}
              />
              <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: "6px", maxHeight: "210px", overflowY: "auto", paddingRight: "2px" }}>
                {(videoPickerTab === "outputs" ? outputVideos : downloadedVideos)
                  .filter((item) => {
                    const q = videoSearch.trim().toLowerCase();
                    if (!q) return true;
                    return `${item.title || ""} ${item.video_id || ""}`.toLowerCase().includes(q);
                  })
                  .map((item) => {
                    const k = videoPickerTab === "outputs"
                      ? `${item.channel || "default"}::${item.video_id}::${item.mode || "voiceover"}`
                      : `${item.channel || item.channel_key || "default"}::${item.video_id}`;
                    const active = selectedVideoSrcKey === k;
                    const thumbSrc = videoCovers[k]
                      || (item.thumbnail && String(item.thumbnail).startsWith("data:") ? item.thumbnail : "")
                      || (item.cover && String(item.cover).startsWith("data:") ? item.cover : "");
                    return (
                      <button
                        key={k}
                        type="button"
                        onClick={() => handleSelectLibraryVideo(k)}
                        title={item.title || item.video_id}
                        style={{
                          padding: 0,
                          textAlign: "left",
                          borderRadius: "7px",
                          overflow: "hidden",
                          border: active ? "1.5px solid #ef4444" : "1px solid rgba(255,255,255,0.12)",
                          background: active ? "rgba(239,68,68,0.14)" : "#0d0d10",
                          color: "#f8fafc",
                          cursor: "pointer",
                          display: "flex",
                          flexDirection: "column",
                        }}
                      >
                        <div style={{ position: "relative", width: "100%", aspectRatio: "16 / 9", background: "#14161f", overflow: "hidden", display: "flex", alignItems: "center", justifyContent: "center" }}>
                          {thumbSrc ? (
                            <img src={thumbSrc} alt="" style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }} />
                          ) : (
                            <span style={{ fontSize: "10px", color: "#94a3b8", padding: "0 4px", textAlign: "center" }}>{item.video_id}</span>
                          )}
                          {item.mode_label && (
                            <span style={{ position: "absolute", left: 3, top: 3, fontSize: "9px", fontWeight: 700, padding: "1px 4px", borderRadius: 4, background: "rgba(0,0,0,0.75)", color: "#fde047" }}>
                              {item.mode_label}
                            </span>
                          )}
                        </div>
                        <span style={{ padding: "4px 6px", fontSize: "10.5px", lineHeight: 1.25, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", display: "block" }}>
                          {item.title || item.video_id}
                        </span>
                      </button>
                    );
                  })}
              </div>
            </div>
          )}

          {videoPickerTab === "local" && (
            <input type="file" accept="video/mp4,video/webm,video/quicktime" onChange={handleUploadLocalVideo} style={{ fontSize: "11.5px" }} />
          )}

          {(videoPickerTab !== "local" && activeVideoMeta) && (
            <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
              {framePreviewUrl ? (
                <div style={{ position: "relative", borderRadius: "8px", overflow: "hidden", border: "1px solid rgba(255,255,255,0.12)", background: "#000" }}>
                  <img src={framePreviewUrl} alt="Khung hình đã cắt" style={{ width: "100%", display: "block", aspectRatio: "16 / 9", objectFit: "contain" }} />
                  <span style={{ position: "absolute", right: "6px", bottom: "6px", padding: "2px 6px", borderRadius: "5px", background: "rgba(0,0,0,0.78)", color: "#fff", fontSize: "10.5px", fontWeight: 700 }}>
                    {formatTimecode(pickerTime)} / {formatTimecode(pickerDuration)}
                  </span>
                </div>
              ) : (
                <div style={{ aspectRatio: "16 / 9", borderRadius: "8px", background: "#0b0c10", display: "flex", alignItems: "center", justifyContent: "center", fontSize: "11.5px", color: "#94a3b8" }}>
                  {frameBusy ? "Đang giải mã khung hình HD bằng FFmpeg…" : "Chưa có khung hình"}
                </div>
              )}

              {pickerDuration > 0 && (
                <div style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
                  <input
                    type="range"
                    min={0}
                    max={pickerDuration}
                    step={0.5}
                    value={pickerTime}
                    style={{ accentColor: "#ef4444" }}
                    onChange={(e) => setPickerTime(Number(e.target.value))}
                    onPointerUp={(e) => fetchServerFrame(activeVideoMeta, Number(e.currentTarget.value))}
                    onKeyUp={(e) => fetchServerFrame(activeVideoMeta, Number(e.currentTarget.value))}
                  />
                  <div style={{ display: "flex", gap: "4px", justifyContent: "space-between", alignItems: "center" }}>
                    <span className="muted" style={{ fontSize: "10.5px" }}>Nhảy nhanh:</span>
                    <div style={{ display: "flex", gap: "4px" }}>
                      {[0.1, 0.25, 0.5, 0.75].map((pct) => (
                        <button
                          key={pct}
                          type="button"
                          disabled={frameBusy}
                          onClick={() => {
                            const t = Math.round(pickerDuration * pct * 10) / 10;
                            setPickerTime(t);
                            fetchServerFrame(activeVideoMeta, t);
                          }}
                          style={{ padding: "2px 6px", borderRadius: "5px", border: "1px solid rgba(255,255,255,0.14)", background: "rgba(255,255,255,0.04)", color: "#e2e8f0", fontSize: "10.5px", cursor: "pointer" }}
                        >
                          {Math.round(pct * 100)}%
                        </button>
                      ))}
                    </div>
                  </div>
                  {shorts && (
                    <div style={{ display: "flex", gap: "4px", flexWrap: "wrap", alignItems: "center", marginTop: "2px" }}>
                      <button
                        type="button"
                        className="btn secondary"
                        style={{ padding: "2px 7px", fontSize: "10.5px" }}
                        onClick={() => {
                          const s = Math.floor(pickerTime);
                          setShortsTrim((prev) => ({ enabled: true, start: s, end: Math.max(s + 15, prev.end || s + 45) }));
                          setStudioStatus(`Đã đặt mốc đầu cắt Shorts tại ${formatTimecode(s)}.`);
                        }}
                      >
                        ✂️ Đặt đầu ({formatTimecode(pickerTime)})
                      </button>
                      <button
                        type="button"
                        className="btn secondary"
                        style={{ padding: "2px 7px", fontSize: "10.5px" }}
                        onClick={() => {
                          const e = Math.ceil(pickerTime);
                          setShortsTrim((prev) => ({ enabled: true, start: Math.min(prev.start || 0, Math.max(0, e - 5)), end: Math.max(1, e) }));
                          setStudioStatus(`Đã đặt mốc cuối cắt Shorts tại ${formatTimecode(e)}.`);
                        }}
                      >
                        ✂️ Đặt cuối ({formatTimecode(pickerTime)})
                      </button>
                      {shortsTrim.enabled && (
                        <span className="muted" style={{ fontSize: "10.5px" }}>
                          Đoạn cắt: {formatTimecode(shortsTrim.start)} → {formatTimecode(shortsTrim.end)}
                        </span>
                      )}
                    </div>
                  )}
                </div>
              )}

              {resolvedSourceTitle && (
                <div style={{ fontSize: "11px", color: "#cbd5e1", background: "rgba(255,255,255,0.03)", padding: "5px 8px", borderRadius: "6px", border: "1px solid rgba(255,255,255,0.08)", wordBreak: "break-word" }}>
                  <span style={{ color: "#94a3b8" }}>Tên gốc nguồn: </span>
                  <strong>{resolvedSourceTitle}</strong>
                </div>
              )}

              <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
                <button
                  type="button"
                  className="btn primary"
                  disabled={frameBusy}
                  style={{ flex: 1, minHeight: "32px", fontSize: "11.5px", fontWeight: 700 }}
                  onClick={() => fetchServerFrame(activeVideoMeta, pickerTime)}
                >
                  {frameBusy ? "Đang cắt khung hình…" : "Lấy khung hình này"}
                </button>
                <button
                  type="button"
                  className="btn secondary"
                  style={{ minHeight: "32px", fontSize: "11.5px" }}
                  disabled={keyframesBusy || !connected}
                  onClick={fetchKeyframes}
                >
                  {keyframesBusy ? "Đang cắt…" : "🎞️ 4 khung hình"}
                </button>
                <button
                  type="button"
                  className="btn secondary"
                  style={{ minHeight: "32px", fontSize: "11.5px" }}
                  disabled={ctrBusy || !connected}
                  onClick={autoFillCtrForSelectedOutput}
                >
                  {ctrBusy ? "Đang viết…" : "🔥 AI viết CTR theo tên gốc"}
                </button>
              </div>

              {keyframes.length > 0 && (
                <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: "5px", marginTop: "2px" }}>
                  {keyframes.map((kf) => (
                    <button
                      key={kf.pct}
                      type="button"
                      title={`Chọn khung hình tại ${formatTimecode(kf.t)} (${kf.pct}%)`}
                      onClick={() => { setPickerTime(kf.t); fetchServerFrame(activeVideoMeta, kf.t); }}
                      style={{ padding: 0, border: "1px solid rgba(255,255,255,0.16)", borderRadius: "6px", overflow: "hidden", background: "#000", cursor: "pointer", position: "relative" }}
                    >
                      <img src={kf.image_data_url} alt={`${kf.pct}%`} style={{ width: "100%", display: "block", aspectRatio: "16/9", objectFit: "cover" }} />
                      <span style={{ position: "absolute", right: 3, bottom: 2, fontSize: "9.5px", fontWeight: 700, padding: "1px 4px", borderRadius: 4, background: "rgba(0,0,0,0.75)", color: "#fff" }}>{kf.pct}%</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {videoPickerTab === "local" && pickerVideoUrl && (
            <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
              <video
                key={pickerVideoUrl}
                ref={pickerVideoRef}
                src={pickerVideoUrl}
                muted
                playsInline
                onError={() => setStudioStatus("Trình duyệt chưa đọc được video này. Có thể xuất MP4 bằng Local Engine hoặc chọn video khác.")}
                onTimeUpdate={e => setPickerTime(e.currentTarget.currentTime)}
                controls
                style={{ width: "100%", maxHeight: "160px", borderRadius: "8px", background: "#000" }}
                onLoadedMetadata={(e) => {
                  const dur = e.currentTarget.duration || 0;
                  setPickerDuration(dur);
                  if (dur > 0) {
                    const seekTo = Math.min(dur * 0.25, Math.max(0.5, dur - 0.5));
                    e.currentTarget.currentTime = seekTo;
                    setPickerTime(seekTo);
                  }
                }}
                onSeeked={() => {
                  if (!bgImage) captureFrameFromPickerVideo({ silent: true });
                }}
              />
              {pickerDuration > 0 && (
                <input
                  type="range"
                  min={0}
                  max={pickerDuration}
                  step={0.1}
                  value={pickerTime}
                  style={{ accentColor: "#ef4444" }}
                  onChange={(e) => {
                    const t = Number(e.target.value);
                    setPickerTime(t);
                    if (pickerVideoRef.current) pickerVideoRef.current.currentTime = t;
                  }}
                />
              )}
              <button
                type="button"
                className="btn primary"
                style={{ minHeight: "32px", fontSize: "11.5px", fontWeight: 700 }}
                onClick={() => captureFrameFromPickerVideo()}
              >
                Lấy khung hình này
              </button>
              <button className="btn secondary" type="button" disabled={ctrBusy || !connected} onClick={autoFillCtrForSelectedOutput}>AI viết CTR theo tên tệp</button>
            </div>
          )}
        </div>

        <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
          <span>{shorts ? "Ảnh giữa cho JPG/PNG (MP4 vẫn dùng video)" : "Hoặc chọn ảnh nền từ máy"}</span>
          <div style={{ display: "flex", gap: "6px" }}>
            <input type="file" accept="image/*" onChange={handleUploadBg} style={{ fontSize: "11.5px", flex: 1 }} />
            {bgImage && <button type="button" className="btn" style={{ padding: "2px 8px", fontSize: "11px" }} onClick={() => setBgImage(null)}>Xóa nền</button>}
          </div>
        </label>

        <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
          <span>Nhãn góc trên trái (VD: REVIEW, ANIME, PHIM HAY)</span>
          <div style={{ display: "flex", gap: "6px" }}>
            <input value={badge} onChange={(e) => setBadge(e.target.value)} style={{ flex: 1, minHeight: "34px", padding: "0 10px", borderRadius: "8px 2px 8px 2px", border: "1px solid rgb(255 255 255 / 12%)", background: "#0d0d10", color: "#f8fafc" }} />
            <input type="color" value={badgeBg} onChange={(e) => setBadgeBg(e.target.value)} style={{ width: "36px", height: "34px", borderRadius: "7px 2px 7px 2px", border: "none", cursor: "pointer" }} />
          </div>
        </label>

        <div style={{ display: "flex", flexDirection: "column", gap: "5px", fontSize: "12px" }}>
          <span>Số tập / Phần — góc trên phải (VD: TẬP 1, TẬP 1-5, FULL TẬP)</span>
          <div style={{ display: "flex", gap: "6px" }}>
            <input
              value={episodeBadge}
              onChange={(e) => changeEpisode(e.target.value)}
              placeholder="Để trống nếu video lẻ, hoặc nhập TẬP 1-5…"
              style={{ flex: 1, minHeight: "34px", padding: "0 10px", borderRadius: "8px 2px 8px 2px", border: "1px solid rgb(255 255 255 / 12%)", background: "#0d0d10", color: "#f8fafc" }}
            />
            <input type="color" value={episodeBg} onChange={(e) => setEpisodeBg(e.target.value)} style={{ width: "36px", height: "34px", borderRadius: "7px 2px 7px 2px", border: "none", cursor: "pointer" }} />
          </div>
          <div style={{ display: "flex", gap: "4px", flexWrap: "wrap" }}>
            {["TẬP 1", "TẬP 2", "TẬP 3", "TẬP 1-5", "TẬP 1-10", "FULL TẬP", ""].map((ep) => (
              <button
                key={ep || "clear"}
                type="button"
                onClick={() => changeEpisode(ep)}
                style={{ ...pillBtn(episodeBadge.toUpperCase() === ep && ep !== ""), padding: "2px 7px", fontSize: "10.5px" }}
              >
                {ep || "✕ Ẩn"}
              </button>
            ))}
          </div>
        </div>

        <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
          <span>{shorts ? "Chữ trên video" : "Dòng chữ chính (Nổi bật)"}</span>
          <div style={{ display: "flex", gap: "6px" }}>
            <input value={line1} onChange={(e) => setLine1(e.target.value)} style={{ flex: 1, minHeight: "34px", padding: "0 10px", borderRadius: "8px 2px 8px 2px", border: "1px solid rgb(255 255 255 / 12%)", background: "#0d0d10", color: "#f8fafc" }} />
            <input type="color" value={line1Color} onChange={(e) => setLine1Color(e.target.value)} style={{ width: "36px", height: "34px", borderRadius: "7px 2px 7px 2px", border: "none", cursor: "pointer" }} />
          </div>
        </label>

        <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
          <span>{shorts ? "Chữ dưới video" : "Dòng phụ"}</span>
          <div style={{ display: "flex", gap: "6px" }}>
            <input value={line2} onChange={(e) => setLine2(e.target.value)} style={{ flex: 1, minHeight: "34px", padding: "0 10px", borderRadius: "8px 2px 8px 2px", border: "1px solid rgb(255 255 255 / 12%)", background: "#0d0d10", color: "#f8fafc" }} />
            <input type="color" value={line2Color} onChange={(e) => setLine2Color(e.target.value)} style={{ width: "36px", height: "34px", borderRadius: "7px 2px 7px 2px", border: "none", cursor: "pointer" }} />
          </div>
        </label>

        <label style={{ display: "flex", flexDirection: "column", gap: "3px", fontSize: "12px" }}>
          <span>Cỡ chữ chính: <strong>{fontSize}px</strong></span>
          <input type="range" min="56" max="130" value={fontSize} onChange={(e) => setFontSize(Number(e.target.value))} style={{ accentColor: "#ef4444" }} />
        </label>

        {shorts && shortsStudioThemes.length > 0 && (
          <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
            <span>🔄 Nạp mẫu từ Shorts Studio ({shortsStudioThemes.length})</span>
            <select
              value=""
              onChange={(e) => {
                const tpl = shortsStudioThemes.find((x) => x.id === e.target.value);
                if (!tpl) return;
                setPanels((prev) => normalizePanels({
                  ...prev,
                  topColor: tpl.top_bg_start || prev.topColor,
                  bottomColor: tpl.bottom_bg_start || prev.bottomColor,
                  accentColor: tpl.accent_color || prev.accentColor,
                  channelTag: tpl.bottom_sub || prev.channelTag,
                  top: "gradient",
                  bottom: "glow",
                }));
                if (tpl.top_badge) setBadge(tpl.top_badge);
                if (tpl.top_title) setLine1(tpl.top_title);
                if (tpl.bottom_caption) setLine2(tpl.bottom_caption);
                if (tpl.title_color) setLine1Color(tpl.title_color);
                if (tpl.caption_color) setLine2Color(tpl.caption_color);
                setStudioStatus(`Đã nạp mẫu “${tpl.name}” từ Shorts Studio!`);
              }}
              style={{ minHeight: "34px", padding: "0 8px", borderRadius: "8px", border: "1px solid rgba(255,255,255,0.14)", background: "#0d0d10", color: "#f8fafc", fontSize: "12px" }}
            >
              <option value="">Chọn mẫu đã lưu từ Shorts Studio…</option>
              {shortsStudioThemes.map((t) => <option key={t.id} value={t.id}>★ {t.name}</option>)}
            </select>
          </label>
        )}

        {bgImage && (
          <div style={{ display: "flex", flexDirection: "column", gap: "6px", padding: "8px 10px", borderRadius: "8px", border: "1px solid rgba(255,255,255,0.09)", background: "rgba(255,255,255,0.02)", fontSize: "11.5px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 4, flexWrap: "wrap" }}>
              <strong>✂️ Cắt / Phóng to khung ảnh nền</strong>
              <div style={{ display: "flex", gap: 4 }}>
                <button type="button" style={pillBtn(bgZoom === 1.2 && bgPanY === 12)} onClick={() => { setBgZoom(1.2); setBgPanX(0); setBgPanY(12); }}>✂️ Cắt sub đáy</button>
                <button type="button" style={pillBtn(false)} onClick={() => { setBgZoom(1); setBgPanX(0); setBgPanY(0); }}>Đặt lại</button>
              </div>
            </div>
            <label style={{ display: "flex", flexDirection: "column", gap: 2 }}>
              <span>Phóng to / Crop: {Math.round(bgZoom * 100)}%</span>
              <input type="range" min="1" max="2.2" step="0.02" value={bgZoom} onChange={(e) => setBgZoom(Number(e.target.value))} style={{ accentColor: "#ef4444" }} />
            </label>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
              <label style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                <span>Dịch ngang: {bgPanX}%</span>
                <input type="range" min="-50" max="50" step="1" value={bgPanX} onChange={(e) => setBgPanX(Number(e.target.value))} style={{ accentColor: "#ef4444" }} />
              </label>
              <label style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                <span>Dịch dọc: {bgPanY}%</span>
                <input type="range" min="-50" max="50" step="1" value={bgPanY} onChange={(e) => setBgPanY(Number(e.target.value))} style={{ accentColor: "#ef4444" }} />
              </label>
            </div>
          </div>
        )}

        <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
          <span>🏷️ Logo kênh PNG (tùy chọn)</span>
          <div style={{ display: "flex", gap: "6px", alignItems: "center", flexWrap: "wrap" }}>
            <input type="file" accept="image/png,image/webp,image/*" onChange={handleUploadLogo} style={{ fontSize: "11.5px", flex: "1 1 140px" }} />
            {!shorts && logoImage && (
              <select value={logoCorner} onChange={(e) => setLogoCorner(e.target.value)} style={{ minHeight: 28, padding: "0 6px", borderRadius: 6, border: "1px solid rgba(255,255,255,0.14)", background: "#0d0d10", color: "#f8fafc", fontSize: 11 }}>
                <option value="tr">Góc trên phải</option>
                <option value="tl">Góc trên trái</option>
                <option value="bl">Góc dưới trái</option>
                <option value="br">Góc dưới phải</option>
              </select>
            )}
            {logoImage && <button type="button" className="btn" style={{ padding: "2px 8px", fontSize: "11px" }} onClick={() => setLogoImage(null)}>Xóa logo</button>}
          </div>
          {logoImage && (
            <input type="range" min="56" max="200" value={logoSize} onChange={(e) => setLogoSize(Number(e.target.value))} style={{ accentColor: "#ef4444" }} />
          )}
        </label>

        {!shorts && <><div style={{ display: "flex", gap: "6px", alignItems: "center", justifyContent: "space-between", fontSize: "12px" }}>
          <span>Canh lề chữ:</span>
          <div style={{ display: "flex", gap: "4px" }}>
            {[["left", "Trái"], ["center", "Giữa"], ["right", "Phải"]].map(([al, lbl]) => (
              <button key={al} type="button" style={pillBtn(textAlign === al)} onClick={() => setTextAlign(al)}>{lbl}</button>
            ))}
          </div>
        </div>

        <label style={{ display: "flex", flexDirection: "column", gap: "3px", fontSize: "12px" }}>
          <span>Vị trí chữ dọc: <strong>{textY}%</strong></span>
          <input type="range" min="35" max="84" value={textY} onChange={(e) => setTextY(Number(e.target.value))} style={{ accentColor: "#ef4444" }} />
        </label>

        <label style={{ display: "flex", flexDirection: "column", gap: "3px", fontSize: "12px" }}>
          <span>Độ tối nền chân ảnh (dễ đọc chữ): <strong>{vignette}%</strong></span>
          <input type="range" min="0" max="100" value={vignette} onChange={(e) => setVignette(Number(e.target.value))} style={{ accentColor: "#ef4444" }} />
        </label>

        {bgImage && (
          <div style={{ display: "flex", flexDirection: "column", gap: "6px", padding: "8px 10px", borderRadius: "8px", border: "1px solid rgba(255,255,255,0.09)", background: "rgba(255,255,255,0.02)", fontSize: "11.5px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <strong>🎨 Chỉnh màu ảnh bìa (Photo Pop)</strong>
              <div style={{ display: "flex", gap: 4 }}>
                <button type="button" style={pillBtn(bgContrast === 115 && bgSaturate === 128)} onClick={() => { setBgBrightness(104); setBgContrast(115); setBgSaturate(128); }}>✨ Rực màu CTR</button>
                <button type="button" style={pillBtn(false)} onClick={() => { setBgBrightness(100); setBgContrast(100); setBgSaturate(100); }}>Mặc định</button>
              </div>
            </div>
            <label style={{ display: "flex", flexDirection: "column", gap: 2 }}>
              <span>Độ sáng: {bgBrightness}%</span>
              <input type="range" min="60" max="150" value={bgBrightness} onChange={(e) => setBgBrightness(Number(e.target.value))} style={{ accentColor: "#ef4444" }} />
            </label>
            <label style={{ display: "flex", flexDirection: "column", gap: 2 }}>
              <span>Tương phản: {bgContrast}%</span>
              <input type="range" min="70" max="160" value={bgContrast} onChange={(e) => setBgContrast(Number(e.target.value))} style={{ accentColor: "#ef4444" }} />
            </label>
            <label style={{ display: "flex", flexDirection: "column", gap: 2 }}>
              <span>Độ rực màu: {bgSaturate}%</span>
              <input type="range" min="50" max="180" value={bgSaturate} onChange={(e) => setBgSaturate(Number(e.target.value))} style={{ accentColor: "#ef4444" }} />
            </label>
          </div>
        )}</>}

        <div style={{ paddingTop: "10px", borderTop: "1px solid rgb(255 255 255 / 8%)", display: "flex", flexDirection: "column", gap: "8px" }}>
          <strong style={{ fontSize: "12.5px" }}>Gợi ý chữ Thumbnail nhanh</strong>
          <textarea
            rows={2}
            value={topicPrompt}
            onChange={(e) => setTopicPrompt(e.target.value)}
            placeholder="Nhập nội dung video (VD: Nữ tỷ phú giả nghèo về quê bị cả nhà khinh thường)…"
            style={{ width: "100%", padding: "8px", borderRadius: "8px 2px 8px 2px", border: "1px solid rgb(255 255 255 / 12%)", background: "#0d0d10", color: "#f8fafc", fontSize: "12px", resize: "vertical" }}
          />
          <button type="button" className="btn" disabled={aiHooksBusy} onClick={fetchAiHookVariants}>
            {aiHooksBusy ? "AI đang gợi ý 3 phương án…" : "🤖 AI gợi ý 3 câu chữ CTR bắt mắt"}
          </button>
          {hooks.map((h, i) => (
            <button
              key={i}
              type="button"
              onClick={() => { setLine1(h.line1); setLine2(h.line2); }}
              style={{ textAlign: "left", padding: "7px 9px", borderRadius: "8px 2px 8px 2px", border: "1px solid rgb(255 255 255 / 10%)", background: "rgb(255 255 255 / 3%)", color: "#e2e8f0", cursor: "pointer", fontSize: "11.5px" }}
            >
              <strong style={{ display: "block", color: "#fde047" }}>{h.line1}</strong>
              <span className="muted">{h.line2}</span>
            </button>
          ))}
        </div>
      </section>
    </div>
  );
}
