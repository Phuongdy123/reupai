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
  const canvasRef = useRef(null);
  const previewCanvasRef = useRef(null);
  const [savedLayouts, setSavedLayouts] = useState([]);
  const [layoutName, setLayoutName] = useState("");
  const [outputVideos, setOutputVideos] = useState([]);
  const [downloadedVideos, setDownloadedVideos] = useState([]);
  const [videoPickerTab, setVideoPickerTab] = useState("outputs"); // outputs | downloads | local
  const [selectedVideoSrcKey, setSelectedVideoSrcKey] = useState("");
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
  const [topicPrompt, setTopicPrompt] = useState("");
  const [hooks, setHooks] = useState([]);
  const [fileName, setFileName] = useState("reupai-thumbnail");
  const layouts = shorts ? shortsLayouts : savedLayouts;
  const design = { panels, line1, line2, line1Color, line2Color, badge, badgeBg, episodeBadge, episodeBg, fontSize };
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
        window.sessionStorage.removeItem("reupai:thumb-prefill");
      }
    } catch {}
    try {
      const localShorts = JSON.parse(localStorage.getItem(THUMB_LAYOUTS_KEY + ":shorts") || "[]");
      if (Array.isArray(localShorts)) setShortsLayouts(localShorts);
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
    if (shorts) return drawShorts(canvas, design, bgImage, { guide: includeSafeZone });
    const ctx = canvas.getContext("2d");
    const W = 1280;
    const H = 720;
    ctx.clearRect(0, 0, W, H);

    // 1. Background gradient or uploaded photo
    const grad = ctx.createLinearGradient(0, 0, W, H);
    grad.addColorStop(0, bgFrom);
    grad.addColorStop(1, bgTo);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);

    if (bgImage) {
      const imgRatio = bgImage.width / bgImage.height;
      const canvasRatio = W / H;
      let dw = W, dh = H, dx = 0, dy = 0;
      if (imgRatio > canvasRatio) {
        dh = H;
        dw = H * imgRatio;
        dx = (W - dw) / 2;
      } else {
        dw = W;
        dh = W / imgRatio;
        dy = (H - dh) / 2;
      }
      ctx.drawImage(bgImage, dx, dy, dw, dh);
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

    // 4. Main 2-line headline with bold outline + drop shadow
    const baseY = Math.round((textY / 100) * H);
    ctx.save();
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    ctx.lineJoin = "round";
    ctx.shadowColor = "rgba(0,0,0,0.85)";
    ctx.shadowBlur = 18;
    ctx.shadowOffsetY = 6;

    if (line1.trim()) {
      ctx.font = `900 ${fontSize}px 'Segoe UI Black', 'Impact', Arial, sans-serif`;
      ctx.lineWidth = Math.max(8, Math.round(fontSize * 0.14));
      ctx.strokeStyle = "#000000";
      ctx.strokeText(line1.trim(), 48, baseY, W - 120);
      ctx.fillStyle = line1Color;
      ctx.fillText(line1.trim(), 48, baseY, W - 120);
    }
    if (line2.trim()) {
      const subSize = Math.round(fontSize * 0.62);
      ctx.font = `800 ${subSize}px 'Segoe UI', Arial, sans-serif`;
      ctx.lineWidth = Math.max(6, Math.round(subSize * 0.14));
      ctx.strokeStyle = "#000000";
      const y2 = baseY + Math.round(subSize * 1.22);
      ctx.strokeText(line2.trim(), 48, y2, W - 260);
      ctx.fillStyle = line2Color;
      ctx.fillText(line2.trim(), 48, y2, W - 260);
    }
    ctx.restore();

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
  }, [shorts, showSafeZone, bgImage, panels, line1, line2, line1Color, line2Color, badge, badgeBg,
      episodeBadge, episodeBg, fontSize, bgFrom, bgTo, textY, vignette]);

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
    if (activeVideoMeta && activeVideoMeta.source !== "local") {
      void fetchServerFrame(activeVideoMeta, pickerDuration ? pickerTime : -1, { silent: true });
    }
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
          <canvas ref={canvasRef} aria-label="Xem trước thiết kế" width={shorts ? 1080 : 1280} height={shorts ? 1920 : 720} className="ts-canvas" />
          {shorts && <PanelDesigner panels={panels} onChange={setPanels} />}
        </div>
        {!shorts && <label className="ts-fit">
          <input type="checkbox" checked={showSafeZone} onChange={(e) => setShowSafeZone(e.target.checked)} />
          Khung thời lượng 12:34
        </label>}
        <ThumbnailDelivery client={client} connected={connected} shorts={shorts} source={activeVideoMeta}
          target={chosenOutput} design={design} makeJpeg={makeJpeg} busy={frameBusy || ctrBusy} canRender={canRender} onRendered={setOutputVideos} />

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

          {videoPickerTab === "outputs" && (
            <select
              aria-label="Video từ Thành phẩm"
              value={selectedVideoSrcKey}
              onChange={(e) => handleSelectLibraryVideo(e.target.value)}
              style={{ minHeight: "34px", padding: "0 8px", borderRadius: "8px", border: "1px solid rgba(255,255,255,0.14)", background: "#0d0d10", color: "#f8fafc", fontSize: "12px" }}
            >
              <option value="">Chọn video từ Thành phẩm…</option>
              {outputVideos.map((o) => {
                const k = `${o.channel || "default"}::${o.video_id}::${o.mode || "voiceover"}`;
                return <option key={k} value={k}>{o.title || o.video_id} ({o.mode_label || o.mode})</option>;
              })}
            </select>
          )}

          {videoPickerTab === "downloads" && (
            <select
              aria-label="Video đã tải"
              value={selectedVideoSrcKey}
              onChange={(e) => handleSelectLibraryVideo(e.target.value)}
              style={{ minHeight: "34px", padding: "0 8px", borderRadius: "8px", border: "1px solid rgba(255,255,255,0.14)", background: "#0d0d10", color: "#f8fafc", fontSize: "12px" }}
            >
              <option value="">Chọn video đã tải…</option>
              {downloadedVideos.map((d) => {
                const k = `${d.channel || d.channel_key || "default"}::${d.video_id}`;
                return <option key={k} value={k}>{d.title || d.video_id}</option>;
              })}
            </select>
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
                  disabled={ctrBusy || !connected}
                  onClick={autoFillCtrForSelectedOutput}
                >
                  {ctrBusy ? "Đang viết…" : "🔥 AI viết CTR theo tên gốc"}
                </button>
              </div>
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

        {!shorts && <><label style={{ display: "flex", flexDirection: "column", gap: "3px", fontSize: "12px" }}>
          <span>Vị trí chữ dọc: <strong>{textY}%</strong></span>
          <input type="range" min="35" max="84" value={textY} onChange={(e) => setTextY(Number(e.target.value))} style={{ accentColor: "#ef4444" }} />
        </label>

        <label style={{ display: "flex", flexDirection: "column", gap: "3px", fontSize: "12px" }}>
          <span>Độ tối nền chân ảnh (dễ đọc chữ): <strong>{vignette}%</strong></span>
          <input type="range" min="0" max="100" value={vignette} onChange={(e) => setVignette(Number(e.target.value))} style={{ accentColor: "#ef4444" }} />
        </label></>}

        <div style={{ paddingTop: "10px", borderTop: "1px solid rgb(255 255 255 / 8%)", display: "flex", flexDirection: "column", gap: "8px" }}>
          <strong style={{ fontSize: "12.5px" }}>Gợi ý chữ Thumbnail nhanh</strong>
          <textarea
            rows={2}
            value={topicPrompt}
            onChange={(e) => setTopicPrompt(e.target.value)}
            placeholder="Nhập nội dung video (VD: Nữ tỷ phú giả nghèo về quê bị cả nhà khinh thường)…"
            style={{ width: "100%", padding: "8px", borderRadius: "8px 2px 8px 2px", border: "1px solid rgb(255 255 255 / 12%)", background: "#0d0d10", color: "#f8fafc", fontSize: "12px", resize: "vertical" }}
          />
          <button type="button" className="btn" onClick={() => setHooks(generateHookSuggestions(topicPrompt))}>
            Gợi ý 3 câu chữ bắt mắt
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
