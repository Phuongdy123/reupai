"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

export const CAPCUT_EDITOR_EVENT = "reupai:open-capcut-editor";

export function openCapCutManualEditor(item) {
  if (typeof window === "undefined" || !item?.video_id) return;
  window.dispatchEvent(new CustomEvent(CAPCUT_EDITOR_EVENT, { detail: item }));
}

const COLOR_PRESETS = [
  { key: "none", label: "Gốc", css: "", swatch: "linear-gradient(135deg,#334155,#1e293b)" },
  { key: "cinematic", label: "Điện ảnh", css: "contrast(1.14) saturate(0.92) brightness(0.98)", swatch: "linear-gradient(135deg,#0f766e,#b45309)" },
  { key: "warm", label: "Ấm áp", css: "sepia(0.18) saturate(1.18) brightness(1.02)", swatch: "linear-gradient(135deg,#f59e0b,#dc2626)" },
  { key: "cool", label: "Lạnh", css: "hue-rotate(-12deg) saturate(1.08) contrast(1.05)", swatch: "linear-gradient(135deg,#0284c7,#312e81)" },
  { key: "vivid", label: "Rực rỡ", css: "contrast(1.15) saturate(1.38) brightness(1.03)", swatch: "linear-gradient(135deg,#ec4899,#eab308)" },
  { key: "bw", label: "Đen trắng", css: "grayscale(1) contrast(1.18)", swatch: "linear-gradient(135deg,#e2e8f0,#0f172a)" },
  { key: "vintage", label: "Hoài cổ", css: "sepia(0.55) contrast(0.95) brightness(1.03)", swatch: "linear-gradient(135deg,#a16207,#451a03)" },
  { key: "anime", label: "Anime nét", css: "contrast(1.12) saturate(1.28)", swatch: "linear-gradient(135deg,#38bdf8,#a855f7)" },
];

const TEXT_PRESETS = [
  { label: "Trắng viền đen", sample: "Phụ đề", color: "#ffffff", outline_color: "#000000", outline_width: 3, bg_color: "#000000", bg_opacity: 0, bold: true },
  { label: "Vàng nổi bật", sample: "Nổi bật", color: "#fde047", outline_color: "#000000", outline_width: 3.5, bg_color: "#000000", bg_opacity: 0, bold: true },
  { label: "Hộp đen CapCut", sample: "Hộp đen", color: "#ffffff", outline_color: "#000000", outline_width: 0, bg_color: "#000000", bg_opacity: 0.78, bold: true },
  { label: "Neon Đỏ", sample: "HOT!", color: "#ffffff", outline_color: "#ef4444", outline_width: 4, bg_color: "#000000", bg_opacity: 0, bold: true },
  { label: "Tin tức Vàng", sample: "TIN NÓNG", color: "#111111", outline_color: "#fde047", outline_width: 0, bg_color: "#facc15", bg_opacity: 0.96, bold: true },
  { label: "Hộp Đỏ Hook", sample: "XEM NGAY", color: "#ffffff", outline_color: "#000000", outline_width: 0, bg_color: "#dc2626", bg_opacity: 0.92, bold: true },
  { label: "Xanh Cyan", sample: "REVIEW", color: "#67e8f9", outline_color: "#083344", outline_width: 3.5, bg_color: "#000000", bg_opacity: 0, bold: true },
  { label: "Tối giản", sample: "Tối giản", color: "#f8fafc", outline_color: "#0f172a", outline_width: 1.5, bg_color: "#000000", bg_opacity: 0, bold: false },
];

const QUICK_STICKERS = [
  { key: "hot", label: "🔥 HOT", bg: "#dc2626", border: "#fca5a5", color: "#ffffff" },
  { key: "like", label: "👍 LIKE", bg: "#2563eb", border: "#93c5fd", color: "#ffffff" },
  { key: "sub", label: "🔔 ĐĂNG KÝ", bg: "#e11d48", border: "#fda4af", color: "#ffffff" },
  { key: "part1", label: "PHẦN 1", bg: "#18181b", border: "#facc15", color: "#fde047" },
  { key: "warn", label: "⚠ CHÚ Ý", bg: "#ca8a04", border: "#fef08a", color: "#111827" },
  { key: "top1", label: "★ TOP 1", bg: "#7c3aed", border: "#d8b4fe", color: "#ffffff" },
  { key: "new", label: "✨ MỚI", bg: "#059669", border: "#6ee7b7", color: "#ffffff" },
  { key: "lol", label: "😂 HAHA", bg: "#ea580c", border: "#fed7aa", color: "#ffffff" },
];

const ASPECT_OPTIONS = [
  { key: "original", label: "Gốc" },
  { key: "16:9", label: "16:9" },
  { key: "9:16", label: "9:16" },
  { key: "1:1", label: "1:1" },
  { key: "4:5", label: "4:5" },
];

const TRANSITION_PRESETS = [
  { key: "none", label: "Không chuyển cảnh", desc: "Cắt thẳng sắc nét", fadeIn: 0, fadeOut: 0, audioFade: 0 },
  { key: "quick", label: "Mờ đen nhanh", desc: "Fade 0.4s vào/ra", fadeIn: 0.4, fadeOut: 0.4, audioFade: 0.3 },
  { key: "cinema", label: "Điện ảnh mượt", desc: "Fade 1.0s vào/ra", fadeIn: 1.0, fadeOut: 1.0, audioFade: 0.8 },
  { key: "soft", label: "Êm dịu sâu", desc: "Fade 1.6s vào/ra", fadeIn: 1.6, fadeOut: 1.6, audioFade: 1.2 },
  { key: "outro", label: "Chỉ mờ kết thúc", desc: "Tối dần 1.2s cuối video", fadeIn: 0, fadeOut: 1.2, audioFade: 1.0 },
];

function makeStickerPngDataUrl(spec) {
  if (typeof document === "undefined") return "";
  const canvas = document.createElement("canvas");
  canvas.width = 360;
  canvas.height = 120;
  const ctx = canvas.getContext("2d");
  if (!ctx) return "";
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const r = 28;
  const x = 10;
  const y = 12;
  const w = canvas.width - 20;
  const h = canvas.height - 24;
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
  ctx.fillStyle = spec.bg;
  ctx.fill();
  ctx.lineWidth = 6;
  ctx.strokeStyle = spec.border;
  ctx.stroke();
  ctx.fillStyle = spec.color;
  ctx.font = "900 44px 'Segoe UI', Inter, Arial, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(spec.label, canvas.width / 2, canvas.height / 2 + 2);
  return canvas.toDataURL("image/png");
}

function fmtTime(sec) {
  const s = Math.max(0, Number(sec) || 0);
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, "0")}:${rem.toFixed(1).padStart(4, "0")}`;
}

function fmtTimecode(sec) {
  const s = Math.max(0, Number(sec) || 0);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const whole = Math.floor(s % 60);
  const tenth = Math.floor((s - Math.floor(s)) * 10);
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(whole).padStart(2, "0")}.${tenth}`;
}

function makeDefaultProject(duration) {
  const dur = Math.max(1, Number(duration) || 10);
  return {
    aspect_ratio: "original",
    bg_mode: "blur_bg",
    resolution: "original",
    fps: 0,
    fade_in: 0,
    fade_out: 0,
    segments: [{ id: "seg_init", start: 0, end: dur, speed: 1.0, deleted: false }],
    transform: { zoom: 1.0, pan_x: 0, pan_y: 0, rotate: 0, flip_h: false, flip_v: false },
    color: { preset: "none", brightness: 0, contrast: 1, saturation: 1, sharpen: 0, vignette: 0 },
    texts: [],
    blurs: [],
    stickers: [],
    audio: { original_volume: 1.0, muted: false, fade_in: 0, fade_out: 0 },
    bgm: { enabled: false, preset: "", custom_name: "", data_url: "", volume: 0.28, start: 0, loop: true },
  };
}

function computeTimelineMap(segments) {
  let cursor = 0;
  const active = [];
  for (const seg of segments || []) {
    if (seg.deleted) continue;
    const sp = Math.max(0.25, Math.min(4.0, Number(seg.speed) || 1.0));
    const srcDur = Math.max(0.05, Number(seg.end) - Number(seg.start));
    const outDur = srcDur / sp;
    active.push({
      ...seg,
      speed: sp,
      outStart: cursor,
      outEnd: cursor + outDur,
      outDur,
    });
    cursor += outDur;
  }
  return { active, totalDuration: Math.max(0.1, cursor) };
}

function outputToSourceTime(outTime, activeSegments) {
  for (const seg of activeSegments) {
    if (outTime <= seg.outEnd + 0.001) {
      const offset = Math.max(0, outTime - seg.outStart);
      return { seg, srcTime: Math.min(seg.end, seg.start + offset * seg.speed) };
    }
  }
  const last = activeSegments[activeSegments.length - 1];
  return last ? { seg: last, srcTime: last.end } : { seg: null, srcTime: 0 };
}

function sourceToOutputTime(srcTime, activeSegments) {
  for (const seg of activeSegments) {
    if (srcTime >= seg.start - 0.02 && srcTime <= seg.end + 0.02) {
      return seg.outStart + Math.max(0, srcTime - seg.start) / seg.speed;
    }
  }
  return null;
}

export function CapCutManualEditor({ client, item, onClose, onSaved }) {
  const [mounted, setMounted] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [inspectData, setInspectData] = useState(null);
  const [useSource, setUseSource] = useState(false);
  const [videoUrl, setVideoUrl] = useState("");
  const [replaceOutput, setReplaceOutput] = useState(true);

  const [project, setProject] = useState(() => makeDefaultProject(10));
  const historyRef = useRef({ past: [], future: [] });
  const [historyTick, setHistoryTick] = useState(0);

  // Authentic CapCut 4-Pane state
  const [assetTab, setAssetTab] = useState("media"); // media | audio | text | sticker | effect | filter | transition
  const [inspectorTab, setInspectorTab] = useState("video"); // video | audio | speed | adjust
  const [selected, setSelected] = useState({ type: "segment", id: "seg_init" });
  const [playhead, setPlayhead] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [timelineZoom, setTimelineZoom] = useState(1.0);
  const [magnetSnap, setMagnetSnap] = useState(true);
  const [previewScale, setPreviewScale] = useState(86); // compact preview by default!
  const [showGrid, setShowGrid] = useState(false);

  // Window & pane visibility + resizable timeline height (pushed up!)
  const [viewMode, setViewMode] = useState("windowed"); // windowed | fullscreen | minimized
  const [showAssets, setShowAssets] = useState(true);
  const [showInspector, setShowInspector] = useState(true);
  const [showTimeline, setShowTimeline] = useState(true);
  const [timelineHeight, setTimelineHeight] = useState(282);
  const [showExportSettings, setShowExportSettings] = useState(false);

  // Render state
  const [rendering, setRendering] = useState(false);
  const [renderTask, setRenderTask] = useState(null);
  const [renderedPreviewUrl, setRenderedPreviewUrl] = useState("");
  const [showRenderedResult, setShowRenderedResult] = useState(false);

  const videoRef = useRef(null);
  const stageRef = useRef(null);
  const timelineRef = useRef(null);
  const dragCanvasRef = useRef(null);
  const dragTimelineRef = useRef(null);
  const dragSplitRef = useRef(null);
  const pollTimerRef = useRef(null);

  useEffect(() => { setMounted(true); }, []);

  const commitProject = useCallback((updater) => {
    setProject((prev) => {
      const next = typeof updater === "function" ? updater(prev) : updater;
      if (next === prev) return prev;
      historyRef.current.past.push(prev);
      if (historyRef.current.past.length > 40) historyRef.current.past.shift();
      historyRef.current.future = [];
      setHistoryTick((t) => t + 1);
      return next;
    });
  }, []);

  const undo = useCallback(() => {
    const h = historyRef.current;
    if (!h.past.length) return;
    setProject((cur) => {
      const prev = h.past.pop();
      h.future.push(cur);
      setHistoryTick((t) => t + 1);
      return prev;
    });
  }, []);

  const redo = useCallback(() => {
    const h = historyRef.current;
    if (!h.future.length) return;
    setProject((cur) => {
      const next = h.future.pop();
      h.past.push(cur);
      setHistoryTick((t) => t + 1);
      return next;
    });
  }, []);

  // Load inspect info & resolve playable media stream URL
  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError("");
    setNotice("");
    const load = async () => {
      try {
        const res = await client.json("/api/studio/manual-edit/inspect", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            video_id: item.video_id,
            channel: item.channel || "default",
            mode: item.mode || "voiceover",
          }),
        });
        if (!alive) return;
        setInspectData(res);
        const startWithSource = !res.has_output && Boolean(res.has_source);
        setUseSource(startWithSource);
        setReplaceOutput(Boolean(res.has_output));
        const dur = Number((startWithSource ? res.source_probe?.duration : res.probe?.duration) || 10);
        const initial = makeDefaultProject(dur);
        setProject(initial);
        setSelected({ type: "segment", id: initial.segments[0].id });
        historyRef.current = { past: [], future: [] };
        setHistoryTick(0);
        const streamPath = startWithSource ? res.source_stream_path : res.output_stream_path;
        if (streamPath) {
          const url = await client.mediaUrl(streamPath);
          if (alive) setVideoUrl(url);
        }
      } catch (err) {
        if (alive) setError(err?.message || "Không tải được dữ liệu video vào Studio Thủ công.");
      } finally {
        if (alive) setLoading(false);
      }
    };
    load();
    return () => {
      alive = false;
      if (pollTimerRef.current) clearInterval(pollTimerRef.current);
    };
  }, [client, item.channel, item.mode, item.video_id]);

  // Switch between AI Output and Raw Source video
  const switchSourceMode = async (nextUseSource) => {
    if (!inspectData || nextUseSource === useSource) return;
    const path = nextUseSource ? inspectData.source_stream_path : inspectData.output_stream_path;
    if (!path) return;
    try {
      const url = await client.mediaUrl(path);
      setUseSource(nextUseSource);
      setVideoUrl(url);
      setPlaying(false);
      setPlayhead(0);
      const dur = Number((nextUseSource ? inspectData.source_probe?.duration : inspectData.probe?.duration) || 10);
      const segId = `seg_${Date.now()}`;
      commitProject((prev) => ({
        ...prev,
        segments: [{ id: segId, start: 0, end: dur, speed: 1.0, deleted: false }],
      }));
      setSelected({ type: "segment", id: segId });
      setNotice(nextUseSource ? "Đã chuyển sang chỉnh trực tiếp trên Video gốc." : "Đã chuyển sang chỉnh trên Thành phẩm AI.");
    } catch (err) {
      setError(err?.message || "Không đổi được nguồn video xem trước.");
    }
  };

  const timelineMap = useMemo(() => computeTimelineMap(project.segments), [project.segments]);
  const totalDur = timelineMap.totalDuration;
  const activeSegments = timelineMap.active;

  // Seek video cleanly to output-timeline timestamp
  const seekOutputTime = useCallback((nextOutTime, { keepPlaying = null } = {}) => {
    const clamped = Math.max(0, Math.min(totalDur, Number(nextOutTime) || 0));
    setPlayhead(clamped);
    const vid = videoRef.current;
    if (!vid || !activeSegments.length) return;
    const { seg, srcTime } = outputToSourceTime(clamped, activeSegments);
    if (seg) {
      try {
        vid.playbackRate = seg.speed;
        vid.currentTime = srcTime;
        if (keepPlaying === true) vid.play().catch(() => {});
        else if (keepPlaying === false) vid.pause();
      } catch {}
    }
  }, [activeSegments, totalDur]);

  const togglePlay = useCallback(() => {
    const vid = videoRef.current;
    if (!vid) return;
    if (vid.paused) {
      if (playhead >= totalDur - 0.08) {
        seekOutputTime(0, { keepPlaying: true });
      } else {
        const { seg } = outputToSourceTime(playhead, activeSegments);
        if (seg) vid.playbackRate = seg.speed;
        vid.play().catch(() => {});
      }
    } else {
      vid.pause();
    }
  }, [activeSegments, playhead, seekOutputTime, totalDur]);

  // Sync video volume & mute live
  useEffect(() => {
    const vid = videoRef.current;
    if (!vid) return;
    vid.muted = Boolean(project.audio?.muted);
    vid.volume = Math.max(0, Math.min(1, Number(project.audio?.original_volume ?? 1)));
  }, [project.audio?.muted, project.audio?.original_volume, videoUrl]);

  // Multi-cut playback time synchronization
  const handleVideoTimeUpdate = () => {
    const vid = videoRef.current;
    if (!vid || !activeSegments.length) return;
    const curSrc = vid.currentTime;
    const mappedOut = sourceToOutputTime(curSrc, activeSegments);
    if (mappedOut != null) {
      const { seg } = outputToSourceTime(mappedOut, activeSegments);
      if (seg && Math.abs(vid.playbackRate - seg.speed) > 0.01) {
        try { vid.playbackRate = seg.speed; } catch {}
      }
      setPlayhead(mappedOut);
      return;
    }
    const nextSeg = activeSegments.find((s) => s.start > curSrc - 0.02);
    if (nextSeg) {
      try {
        vid.playbackRate = nextSeg.speed;
        vid.currentTime = nextSeg.start;
      } catch {}
      setPlayhead(nextSeg.outStart);
    } else {
      vid.pause();
      setPlaying(false);
      setPlayhead(totalDur);
    }
  };

  // Split active segment at current playhead (CapCut Ctrl+B / S)
  const splitAtPlayhead = useCallback(() => {
    const { seg, srcTime } = outputToSourceTime(playhead, activeSegments);
    if (!seg) return;
    if (srcTime - seg.start < 0.2 || seg.end - srcTime < 0.2) {
      setNotice("Hãy đưa kim đỏ vào giữa đoạn video (cách mép ít nhất 0.2s) để tách.");
      return;
    }
    const idA = `${seg.id}_a_${Date.now().toString(36).slice(-3)}`;
    const idB = `${seg.id}_b_${Date.now().toString(36).slice(-3)}`;
    commitProject((prev) => {
      const nextSegs = [];
      for (const s of prev.segments) {
        if (s.id === seg.id) {
          nextSegs.push({ ...s, id: idA, end: Number(srcTime.toFixed(2)) });
          nextSegs.push({ ...s, id: idB, start: Number(srcTime.toFixed(2)) });
        } else {
          nextSegs.push(s);
        }
      }
      return { ...prev, segments: nextSegs };
    });
    setSelected({ type: "segment", id: idB });
    setNotice(`Đã tách đoạn tại ${fmtTime(playhead)}.`);
  }, [activeSegments, commitProject, playhead]);

  // Trim Left (CapCut Q) — cut away part of segment BEFORE playhead
  const trimLeftAtPlayhead = useCallback(() => {
    const { seg, srcTime } = outputToSourceTime(playhead, activeSegments);
    if (!seg) return;
    if (srcTime - seg.start < 0.15 || seg.end - srcTime < 0.25) {
      setNotice("Đưa kim đỏ vào trong đoạn cần cắt bỏ phần bên trái.");
      return;
    }
    commitProject((prev) => ({
      ...prev,
      segments: prev.segments.map((s) => (s.id === seg.id ? { ...s, start: Number(srcTime.toFixed(2)) } : s)),
    }));
    seekOutputTime(seg.outStart);
    setNotice(`Đã cắt bỏ phần bên trái tới ${fmtTime(playhead)}.`);
  }, [activeSegments, commitProject, playhead, seekOutputTime]);

  // Trim Right (CapCut W) — cut away part of segment AFTER playhead
  const trimRightAtPlayhead = useCallback(() => {
    const { seg, srcTime } = outputToSourceTime(playhead, activeSegments);
    if (!seg) return;
    if (srcTime - seg.start < 0.25 || seg.end - srcTime < 0.15) {
      setNotice("Đưa kim đỏ vào trong đoạn cần cắt bỏ phần bên phải.");
      return;
    }
    commitProject((prev) => ({
      ...prev,
      segments: prev.segments.map((s) => (s.id === seg.id ? { ...s, end: Number(srcTime.toFixed(2)) } : s)),
    }));
    setNotice(`Đã cắt bỏ phần bên phải sau ${fmtTime(playhead)}.`);
  }, [activeSegments, commitProject, playhead]);

  // Duplicate selected item (CapCut Copy/Paste)
  const duplicateSelected = useCallback(() => {
    if (!selected?.id) return;
    const suffix = Date.now().toString(36).slice(-4);
    if (selected.type === "segment") {
      const target = project.segments.find((s) => s.id === selected.id && !s.deleted);
      if (!target) return;
      const newId = `seg_dup_${suffix}`;
      commitProject((prev) => {
        const nextSegs = [];
        for (const s of prev.segments) {
          nextSegs.push(s);
          if (s.id === target.id) {
            nextSegs.push({ ...s, id: newId });
          }
        }
        return { ...prev, segments: nextSegs };
      });
      setSelected({ type: "segment", id: newId });
      setNotice("Đã nhân bản đoạn video.");
      return;
    }
    if (selected.type === "text") {
      const target = project.texts.find((t) => t.id === selected.id);
      if (!target) return;
      const newId = `txt_${suffix}`;
      const dur = Math.max(0.5, target.end - target.start);
      const ns = Math.min(Math.max(0, totalDur - dur), target.end);
      commitProject((prev) => ({
        ...prev,
        texts: [...prev.texts, { ...target, id: newId, start: Number(ns.toFixed(2)), end: Number(Math.min(totalDur, ns + dur).toFixed(2)), y: Math.max(10, target.y - 6) }],
      }));
      setSelected({ type: "text", id: newId });
      setNotice("Đã nhân bản lớp chữ.");
      return;
    }
    if (selected.type === "blur") {
      const target = project.blurs.find((b) => b.id === selected.id);
      if (!target) return;
      const newId = `blur_${suffix}`;
      commitProject((prev) => ({
        ...prev,
        blurs: [...prev.blurs, { ...target, id: newId, x: Math.min(80, target.x + 4), y: Math.min(80, target.y + 4) }],
      }));
      setSelected({ type: "blur", id: newId });
      setNotice("Đã nhân bản vùng làm mờ.");
      return;
    }
    if (selected.type === "sticker") {
      const target = project.stickers.find((s) => s.id === selected.id);
      if (!target) return;
      const newId = `stk_${suffix}`;
      commitProject((prev) => ({
        ...prev,
        stickers: [...prev.stickers, { ...target, id: newId, x: Math.min(88, target.x + 5), y: Math.min(88, target.y + 5) }],
      }));
      setSelected({ type: "sticker", id: newId });
      setNotice("Đã nhân bản nhãn dán / logo.");
    }
  }, [commitProject, project.blurs, project.segments, project.stickers, project.texts, selected, totalDur]);

  const deleteSelected = useCallback(() => {
    if (!selected?.id) return;
    if (selected.type === "segment") {
      if (activeSegments.length <= 1) {
        setNotice("Cần giữ lại ít nhất 1 đoạn video.");
        return;
      }
      commitProject((prev) => ({
        ...prev,
        segments: prev.segments.map((s) => (s.id === selected.id ? { ...s, deleted: true } : s)),
      }));
      const remaining = activeSegments.filter((s) => s.id !== selected.id);
      if (remaining.length) setSelected({ type: "segment", id: remaining[0].id });
      setNotice("Đã xóa đoạn video khỏi timeline (Ctrl+Z để hoàn tác).");
      return;
    }
    if (selected.type === "text") {
      commitProject((prev) => ({ ...prev, texts: prev.texts.filter((t) => t.id !== selected.id) }));
      setSelected({ type: "segment", id: activeSegments[0]?.id || "" });
      return;
    }
    if (selected.type === "blur") {
      commitProject((prev) => ({ ...prev, blurs: prev.blurs.filter((b) => b.id !== selected.id) }));
      setSelected({ type: "segment", id: activeSegments[0]?.id || "" });
      return;
    }
    if (selected.type === "sticker") {
      commitProject((prev) => ({ ...prev, stickers: prev.stickers.filter((s) => s.id !== selected.id) }));
      setSelected({ type: "segment", id: activeSegments[0]?.id || "" });
    }
  }, [activeSegments, commitProject, selected]);

  // Add Text Overlay (with optional CapCut preset)
  const addTextOverlay = useCallback((preset = null) => {
    const id = `txt_${Date.now().toString(36)}`;
    const start = Number(Math.max(0, playhead).toFixed(2));
    const end = Number(Math.min(totalDur, start + Math.min(3.5, Math.max(1.2, totalDur - start))).toFixed(2));
    const base = preset || TEXT_PRESETS[0];
    const itemText = {
      id,
      text: preset?.sample ? `${preset.sample}` : "Nhập chữ mới",
      start,
      end: Math.max(start + 0.5, end),
      x: 50,
      y: 80,
      font_size: 42,
      color: base.color,
      outline_color: base.outline_color,
      outline_width: base.outline_width,
      bg_color: base.bg_color,
      bg_opacity: base.bg_opacity,
      bold: base.bold,
    };
    commitProject((prev) => ({ ...prev, texts: [...prev.texts, itemText] }));
    setSelected({ type: "text", id });
    setShowInspector(true);
  }, [commitProject, playhead, totalDur]);

  const loadAiSubtitlesToTrack = () => {
    const subs = inspectData?.subtitles || [];
    if (!subs.length) {
      setNotice("Chưa có phụ đề SRT đã nhận diện cho video này.");
      return;
    }
    const mapped = subs.slice(0, 250).map((s, idx) => ({
      id: `sub_${idx}_${Date.now().toString(36).slice(-3)}`,
      text: s.text,
      start: Math.max(0, Math.min(totalDur, Number(s.start || 0))),
      end: Math.max(0.2, Math.min(totalDur, Number(s.end || 1))),
      x: 50,
      y: 84,
      font_size: 38,
      color: "#ffffff",
      outline_color: "#000000",
      outline_width: 3,
      bg_color: "#000000",
      bg_opacity: 0,
      bold: true,
    }));
    commitProject((prev) => ({ ...prev, texts: mapped }));
    if (mapped[0]) setSelected({ type: "text", id: mapped[0].id });
    setShowInspector(true);
    setNotice(`Đã nạp ${mapped.length} câu phụ đề SRT vào Track Văn bản.`);
  };

  // Add Blur / Mosaic / Solid Cover Region
  const addBlurRegion = useCallback((kind = "blur") => {
    const id = `blur_${Date.now().toString(36)}`;
    const start = Number(Math.max(0, playhead).toFixed(2));
    const end = Number(Math.min(totalDur, start + Math.min(5, Math.max(1.5, totalDur - start))).toFixed(2));
    const br = {
      id,
      x: 15,
      y: 76,
      w: 70,
      h: 14,
      start,
      end: Math.max(start + 0.5, end),
      kind,
      strength: 14,
    };
    commitProject((prev) => ({ ...prev, blurs: [...prev.blurs, br] }));
    setSelected({ type: "blur", id });
    setShowInspector(true);
  }, [commitProject, playhead, totalDur]);

  // Add Quick CapCut Sticker PNG
  const addQuickSticker = useCallback((spec) => {
    const dataUrl = makeStickerPngDataUrl(spec);
    if (!dataUrl) return;
    const id = `stk_${Date.now().toString(36)}`;
    const start = Number(Math.max(0, playhead).toFixed(2));
    const end = Number(Math.min(totalDur, start + Math.min(4, Math.max(1.5, totalDur - start))).toFixed(2));
    const sticker = {
      id,
      name: spec.label,
      data_url: dataUrl,
      x: 80,
      y: 18,
      w: 22,
      opacity: 1.0,
      start,
      end: Math.max(start + 0.5, end),
    };
    commitProject((prev) => ({ ...prev, stickers: [...prev.stickers, sticker] }));
    setSelected({ type: "sticker", id });
    setShowInspector(true);
  }, [commitProject, playhead, totalDur]);

  const handleStickerUpload = (event) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result || "");
      const id = `stk_${Date.now().toString(36)}`;
      const sticker = {
        id,
        name: file.name,
        data_url: dataUrl,
        x: 84,
        y: 14,
        w: 16,
        opacity: 0.95,
        start: 0,
        end: Number(totalDur.toFixed(2)),
      };
      commitProject((prev) => ({ ...prev, stickers: [...prev.stickers, sticker] }));
      setSelected({ type: "sticker", id });
      setShowInspector(true);
    };
    reader.readAsDataURL(file);
  };

  const handleBgmUpload = (event) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result || "");
      commitProject((prev) => ({
        ...prev,
        bgm: {
          ...prev.bgm,
          enabled: true,
          preset: "",
          custom_name: file.name,
          data_url: dataUrl,
        },
      }));
      setInspectorTab("audio");
      setShowInspector(true);
      setNotice(`Đã nạp nhạc nền “${file.name}” vào Track Nhạc nền.`);
    };
    reader.readAsDataURL(file);
  };

  // Keyboard shortcuts (CapCut PC bindings: Space, Ctrl+B / S, Q, W, Ctrl+Z/Y, Del, Arrows)
  useEffect(() => {
    if (viewMode === "minimized") return undefined;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (event) => {
      const tag = String(event.target?.tagName || "").toLowerCase();
      const typing = tag === "input" || tag === "textarea" || tag === "select";
      if (event.key === "Escape") {
        if (showExportSettings) { setShowExportSettings(false); return; }
        if (rendering) { setViewMode("minimized"); return; }
        onClose();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z" && !typing) {
        event.preventDefault();
        if (event.shiftKey) redo(); else undo();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "y" && !typing) {
        event.preventDefault();
        redo();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "b" && !typing) {
        event.preventDefault();
        splitAtPlayhead();
        return;
      }
      if (typing) return;
      if (event.code === "Space") {
        event.preventDefault();
        togglePlay();
      } else if (event.key.toLowerCase() === "s") {
        event.preventDefault();
        splitAtPlayhead();
      } else if (event.key.toLowerCase() === "q") {
        event.preventDefault();
        trimLeftAtPlayhead();
      } else if (event.key.toLowerCase() === "w") {
        event.preventDefault();
        trimRightAtPlayhead();
      } else if (event.key === "Delete" || event.key === "Backspace") {
        event.preventDefault();
        deleteSelected();
      } else if (event.key === "ArrowLeft") {
        event.preventDefault();
        seekOutputTime(playhead - 0.5);
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        seekOutputTime(playhead + 0.5);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKey);
    };
  }, [deleteSelected, onClose, playhead, redo, rendering, seekOutputTime, showExportSettings, splitAtPlayhead, togglePlay, trimLeftAtPlayhead, trimRightAtPlayhead, undo, viewMode]);

  // Canvas pointer dragging (Text / Blur / Sticker WYSIWYG)
  const onStagePointerMove = (event) => {
    const drag = dragCanvasRef.current;
    const stage = stageRef.current;
    if (!drag || !stage) return;
    const rect = stage.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const dxPct = ((event.clientX - drag.startX) / rect.width) * 100;
    const dyPct = ((event.clientY - drag.startY) / rect.height) * 100;

    setProject((prev) => {
      if (drag.kind === "text") {
        return {
          ...prev,
          texts: prev.texts.map((t) =>
            t.id === drag.id
              ? {
                  ...t,
                  x: Math.max(5, Math.min(95, Number((drag.origX + dxPct).toFixed(1)))),
                  y: Math.max(5, Math.min(95, Number((drag.origY + dyPct).toFixed(1)))),
                }
              : t,
          ),
        };
      }
      if (drag.kind === "sticker") {
        return {
          ...prev,
          stickers: prev.stickers.map((s) =>
            s.id === drag.id
              ? {
                  ...s,
                  x: Math.max(5, Math.min(95, Number((drag.origX + dxPct).toFixed(1)))),
                  y: Math.max(5, Math.min(95, Number((drag.origY + dyPct).toFixed(1)))),
                }
              : s,
          ),
        };
      }
      if (drag.kind === "blur-move") {
        return {
          ...prev,
          blurs: prev.blurs.map((b) =>
            b.id === drag.id
              ? {
                  ...b,
                  x: Math.max(0, Math.min(100 - b.w, Number((drag.origX + dxPct).toFixed(1)))),
                  y: Math.max(0, Math.min(100 - b.h, Number((drag.origY + dyPct).toFixed(1)))),
                }
              : b,
          ),
        };
      }
      if (drag.kind === "blur-resize") {
        return {
          ...prev,
          blurs: prev.blurs.map((b) =>
            b.id === drag.id
              ? {
                  ...b,
                  w: Math.max(4, Math.min(100 - b.x, Number((drag.origW + dxPct).toFixed(1)))),
                  h: Math.max(4, Math.min(100 - b.y, Number((drag.origH + dyPct).toFixed(1)))),
                }
              : b,
          ),
        };
      }
      return prev;
    });
  };

  // Timeline block dragging (move / resize start / resize end) with CapCut Magnet Snap
  const onTimelinePointerMove = (event) => {
    const drag = dragTimelineRef.current;
    const track = timelineRef.current;
    if (!drag || !track) return;
    const rect = track.getBoundingClientRect();
    if (!rect.width) return;
    const deltaSec = ((event.clientX - drag.startX) / rect.width) * totalDur;
    const snapPoints = magnetSnap
      ? [0, playhead, totalDur, ...activeSegments.flatMap((s) => [s.outStart, s.outEnd])]
      : [];
    const snapThreshold = Math.max(0.12, totalDur * 0.012);
    const snapTime = (val) => {
      if (!snapPoints.length) return val;
      for (const sp of snapPoints) {
        if (Math.abs(val - sp) <= snapThreshold) return sp;
      }
      return val;
    };

    setProject((prev) => {
      const listKey = drag.trackType === "text" ? "texts" : drag.trackType === "blur" ? "blurs" : "stickers";
      return {
        ...prev,
        [listKey]: prev[listKey].map((entry) => {
          if (entry.id !== drag.id) return entry;
          if (drag.mode === "move") {
            const dur = drag.origEnd - drag.origStart;
            const rawStart = Math.max(0, Math.min(totalDur - dur, drag.origStart + deltaSec));
            const ns = Math.max(0, Math.min(totalDur - dur, snapTime(rawStart)));
            return { ...entry, start: Number(ns.toFixed(2)), end: Number((ns + dur).toFixed(2)) };
          }
          if (drag.mode === "left") {
            const rawStart = Math.max(0, Math.min(drag.origEnd - 0.2, drag.origStart + deltaSec));
            const ns = Math.max(0, Math.min(drag.origEnd - 0.2, snapTime(rawStart)));
            return { ...entry, start: Number(ns.toFixed(2)) };
          }
          if (drag.mode === "right") {
            const rawEnd = Math.max(drag.origStart + 0.2, Math.min(totalDur, drag.origEnd + deltaSec));
            const ne = Math.max(drag.origStart + 0.2, Math.min(totalDur, snapTime(rawEnd)));
            return { ...entry, end: Number(ne.toFixed(2)) };
          }
          return entry;
        }),
      };
    });
  };

  // Resizable horizontal divider between Top Workspace & Bottom Timeline
  const onSplitPointerMove = (event) => {
    const split = dragSplitRef.current;
    if (!split) return;
    const dy = split.startY - event.clientY;
    const nextH = Math.max(190, Math.min(460, split.startHeight + dy));
    setTimelineHeight(nextH);
  };

  const onAnyPointerUp = () => {
    dragCanvasRef.current = null;
    dragTimelineRef.current = null;
    dragSplitRef.current = null;
  };

  // Start real FFmpeg render on Local Engine
  const startExport = async () => {
    if (!client || rendering) return;
    setRendering(true);
    setError("");
    setNotice("");
    setShowRenderedResult(false);
    setRenderedPreviewUrl("");
    try {
      const res = await client.json("/api/studio/manual-edit/render", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          video_id: item.video_id,
          channel: item.channel || "default",
          mode: inspectData?.mode || item.mode || "voiceover",
          use_source: useSource,
          replace_output: Boolean(replaceOutput && inspectData?.has_output),
          project,
        }),
      });
      setRenderTask(res);
      const taskId = res.task_id;
      if (pollTimerRef.current) clearInterval(pollTimerRef.current);
      pollTimerRef.current = setInterval(async () => {
        try {
          const st = await client.json(`/api/studio/manual-edit/status/${encodeURIComponent(taskId)}`, { cache: "no-store" });
          setRenderTask(st);
          if (st.status === "done") {
            clearInterval(pollTimerRef.current);
            pollTimerRef.current = null;
            setRendering(false);
            if (st.stream_url) {
              const mUrl = await client.mediaUrl(st.stream_url);
              setRenderedPreviewUrl(mUrl);
              setShowRenderedResult(true);
            }
            setNotice(
              st.replaced_output
                ? "Xuất thành công và đã cập nhật trực tiếp vào Thành phẩm!"
                : "Xuất video MP4 thành công! Bạn có thể xem trước hoặc tải ngay.",
            );
            onSaved?.(st);
          } else if (st.status === "error") {
            clearInterval(pollTimerRef.current);
            pollTimerRef.current = null;
            setRendering(false);
            setError(st.error || "Xuất video thất bại.");
          }
        } catch (pollErr) {
          clearInterval(pollTimerRef.current);
          pollTimerRef.current = null;
          setRendering(false);
          setError(pollErr?.message || "Mất kết nối khi theo dõi tiến độ xuất video.");
        }
      }, 1000);
    } catch (err) {
      setRendering(false);
      setError(err?.message || "Không thể khởi động xuất video FFmpeg.");
    }
  };

  const downloadRendered = async () => {
    if (!client || !renderTask?.download_url) return;
    try {
      await client.downloadFile(renderTask.download_url, `${item.video_id}_manual_edit.mp4`);
    } catch (err) {
      setError(err?.message || "Không tải được file MP4 vừa xuất.");
    }
  };

  if (!mounted) return null;

  const presetObj = COLOR_PRESETS.find((p) => p.key === project.color.preset) || COLOR_PRESETS[0];
  const cssFilter = [
    presetObj.css,
    `brightness(${(1 + Number(project.color.brightness || 0)).toFixed(2)})`,
    `contrast(${Number(project.color.contrast ?? 1).toFixed(2)})`,
    `saturate(${Number(project.color.saturation ?? 1).toFixed(2)})`,
  ].filter(Boolean).join(" ");

  const tf = project.transform;
  const cssTransform = `translate(${tf.pan_x}%, ${tf.pan_y}%) scale(${tf.zoom}) rotate(${tf.rotate}deg) scaleX(${tf.flip_h ? -1 : 1}) scaleY(${tf.flip_v ? -1 : 1})`;

  const probeW = (useSource ? inspectData?.source_probe?.width : inspectData?.probe?.width) || 1280;
  const probeH = (useSource ? inspectData?.source_probe?.height : inspectData?.probe?.height) || 720;
  const stageRatioNum =
    project.aspect_ratio === "16:9" ? 16 / 9
      : project.aspect_ratio === "9:16" ? 9 / 16
        : project.aspect_ratio === "1:1" ? 1
          : project.aspect_ratio === "4:5" ? 4 / 5
            : Math.max(0.25, Math.min(4, probeW / Math.max(1, probeH)));

  const selectedSegment = selected.type === "segment" ? project.segments.find((s) => s.id === selected.id && !s.deleted) : (activeSegments[0] || null);
  const selectedText = selected.type === "text" ? project.texts.find((t) => t.id === selected.id) : null;
  const selectedBlur = selected.type === "blur" ? project.blurs.find((b) => b.id === selected.id) : null;
  const selectedSticker = selected.type === "sticker" ? project.stickers.find((s) => s.id === selected.id) : null;

  const visibleTexts = project.texts.filter((t) => playhead >= t.start - 0.05 && playhead <= t.end + 0.05);
  const visibleBlurs = project.blurs.filter((b) => playhead >= b.start - 0.05 && playhead <= b.end + 0.05);
  const visibleStickers = project.stickers.filter((s) => playhead >= s.start - 0.05 && playhead <= s.end + 0.05);

  const canUndo = historyRef.current.past.length > 0 && historyTick >= 0;
  const canRedo = historyRef.current.future.length > 0 && historyTick >= 0;
  const deletedSegCount = project.segments.filter((s) => s.deleted).length;

  const updateSelectedText = (patch) => {
    if (!selectedText) return;
    commitProject((prev) => ({
      ...prev,
      texts: prev.texts.map((t) => (t.id === selectedText.id ? { ...t, ...patch } : t)),
    }));
  };

  const updateSelectedBlur = (patch) => {
    if (!selectedBlur) return;
    commitProject((prev) => ({
      ...prev,
      blurs: prev.blurs.map((b) => (b.id === selectedBlur.id ? { ...b, ...patch } : b)),
    }));
  };

  const updateSelectedSticker = (patch) => {
    if (!selectedSticker) return;
    commitProject((prev) => ({
      ...prev,
      stickers: prev.stickers.map((s) => (s.id === selectedSticker.id ? { ...s, ...patch } : s)),
    }));
  };

  const pillBtn = (active) => ({
    padding: "4px 8px",
    borderRadius: "5px",
    border: `1px solid ${active ? "#00c4cc" : "rgb(255 255 255 / 11%)"}`,
    background: active ? "rgba(0, 196, 204, 0.18)" : "rgb(255 255 255 / 4%)",
    color: active ? "#a5f3fc" : "#cbd5e1",
    fontSize: "11px",
    fontWeight: active ? 700 : 500,
    cursor: "pointer",
    lineHeight: 1.25,
    whiteSpace: "nowrap",
  });

  const handleMinimize = () => {
    try { videoRef.current?.pause(); } catch {}
    setShowExportSettings(false);
    setViewMode("minimized");
  };

  const resLabel = project.resolution === "original" ? "Gốc" : project.resolution.toUpperCase();
  const fpsLabel = Number(project.fps) > 0 ? `${project.fps}fps` : "FPS gốc";

  // MINIMIZED FLOATING DOCK (bottom-right)
  if (viewMode === "minimized") {
    return createPortal(
      <div
        role="region"
        aria-label="CapCut Studio đang thu nhỏ"
        style={{
          position: "fixed",
          right: "18px",
          bottom: "18px",
          zIndex: 1200,
          width: "min(360px, calc(100vw - 28px))",
          padding: "10px 12px",
          borderRadius: "12px",
          background: "linear-gradient(145deg, #18181c, #101014)",
          border: "1px solid rgba(0, 196, 204, 0.45)",
          boxShadow: "0 16px 40px rgba(0,0,0,0.7)",
          color: "#f8fafc",
          fontFamily: "Inter, system-ui, -apple-system, sans-serif",
          display: "flex",
          flexDirection: "column",
          gap: "8px",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "8px", minWidth: 0 }}>
            <span style={{ padding: "2px 6px", borderRadius: "5px", background: "#00c4cc", color: "#04161a", fontSize: "10px", fontWeight: 800, flexShrink: 0 }}>
              CAPCUT STUDIO
            </span>
            <strong style={{ fontSize: "12.5px", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
              {item.title || item.video_id}
            </strong>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: "4px", flexShrink: 0 }}>
            <button type="button" onClick={() => setViewMode("windowed")} style={{ ...pillBtn(true), padding: "4px 9px" }}>
              ⤢ Mở lại
            </button>
            <button type="button" disabled={rendering} onClick={onClose} style={{ ...pillBtn(false), padding: "4px 7px" }} title="Đóng">
              ✕
            </button>
          </div>
        </div>
        {rendering ? (
          <div style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: "11px", color: "#67e8f9" }}>
              <span>{renderTask?.stage || "Đang xuất video MP4…"}</span>
              <strong>{renderTask?.progress || 0}%</strong>
            </div>
            <div style={{ height: "5px", borderRadius: "999px", background: "rgb(255 255 255 / 12%)", overflow: "hidden" }}>
              <div style={{ width: `${Math.max(4, Number(renderTask?.progress || 0))}%`, height: "100%", background: "#00c4cc", transition: "width 0.3s ease" }} />
            </div>
          </div>
        ) : (
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: "11px", color: "#94a3b8" }}>
            <span>{activeSegments.length} đoạn · {project.texts.length} chữ · {project.blurs.length + project.stickers.length} che/nhãn</span>
            {renderTask?.status === "done" && (
              <button type="button" onClick={downloadRendered} style={{ padding: "2px 7px", borderRadius: "5px", border: "1px solid rgba(52,211,153,0.5)", background: "rgba(16,185,129,0.18)", color: "#86efac", fontSize: "10.5px", fontWeight: 700, cursor: "pointer" }}>
                ⬇ Tải MP4
              </button>
            )}
          </div>
        )}
      </div>,
      document.body,
    );
  }

  const isFullscreen = viewMode === "fullscreen";
  const upperGridCols = `${showAssets ? "268px " : ""}minmax(0, 1fr)${showInspector ? " 278px" : ""}`;

  const modalNode = (
    <div
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 1200,
        background: isFullscreen ? "#0d0d10" : "rgba(4, 6, 12, 0.72)",
        backdropFilter: isFullscreen ? undefined : "blur(6px)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: isFullscreen ? 0 : "12px",
        boxSizing: "border-box",
      }}
    >
      <style>{`
        .cc-root, .cc-root * { box-sizing: border-box; }
        .cc-root select { width: auto !important; max-width: none !important; margin: 0 !important; }
        .cc-root select.cc-full { width: 100% !important; }
        .cc-root input[type="checkbox"] { width: 14px !important; height: 14px !important; margin: 0 !important; flex-shrink: 0; accent-color: #00c4cc; }
        .cc-root input[type="range"] { width: 100%; margin: 3px 0 0 !important; padding: 0 !important; accent-color: #00c4cc; cursor: pointer; }
        .cc-root button { font-family: inherit; }
        .cc-root .cc-scroll::-webkit-scrollbar { width: 6px; height: 6px; }
        .cc-root .cc-scroll::-webkit-scrollbar-track { background: transparent; }
        .cc-root .cc-scroll::-webkit-scrollbar-thumb { background: rgba(148,163,184,0.25); border-radius: 999px; }
        .cc-root .cc-scroll::-webkit-scrollbar-thumb:hover { background: rgba(148,163,184,0.45); }
        .cc-root .cc-btn {
          height: 27px; min-width: 27px; padding: 0 8px; border-radius: 6px;
          border: 1px solid rgba(255,255,255,0.11); background: rgba(255,255,255,0.04);
          color: #cbd5e1; font-size: 11.5px; font-weight: 600; cursor: pointer;
          display: inline-flex; align-items: center; justify-content: center; gap: 4px;
          white-space: nowrap; transition: background 0.14s, border-color 0.14s, color 0.14s;
        }
        .cc-root .cc-btn:hover:not(:disabled) { background: rgba(255,255,255,0.11); color: #fff; border-color: rgba(255,255,255,0.22); }
        .cc-root .cc-btn:disabled { opacity: 0.35; cursor: not-allowed; }
        .cc-root .cc-btn.active { background: rgba(0,196,204,0.18); border-color: rgba(0,196,204,0.6); color: #a5f3fc; }
        .cc-root .cc-btn.danger:hover:not(:disabled) { background: rgba(220,38,38,0.28); border-color: rgba(239,68,68,0.7); color: #fff; }
        .cc-root .cc-export-btn {
          height: 28px; padding: 0 13px; border-radius: 6px; border: none;
          background: linear-gradient(135deg, #00c4cc, #06b6d4); color: #04161a;
          font-size: 12px; font-weight: 800; cursor: pointer; white-space: nowrap;
          display: inline-flex; align-items: center; gap: 5px;
        }
        .cc-root .cc-export-btn:hover:not(:disabled) { filter: brightness(1.08); }
        .cc-root .cc-export-btn:disabled { opacity: 0.5; cursor: not-allowed; }
        .cc-root .cc-tile {
          position: relative; border-radius: 7px; border: 1px solid rgba(255,255,255,0.09);
          background: #1b1b20; color: #e2e8f0; cursor: pointer; padding: 8px 6px;
          display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 5px;
          font-size: 11px; text-align: center; transition: border-color 0.14s, background 0.14s;
        }
        .cc-root .cc-tile:hover { border-color: #00c4cc; background: #222229; }
        .cc-root .cc-tile.active { border-color: #00c4cc; background: rgba(0,196,204,0.14); color: #a5f3fc; }
        .cc-root .cc-split-bar {
          height: 5px; background: #141418; border-top: 1px solid rgba(255,255,255,0.08);
          border-bottom: 1px solid rgba(255,255,255,0.08); cursor: row-resize; flex-shrink: 0;
          display: flex; align-items: center; justify-content: center;
        }
        .cc-root .cc-split-bar:hover { background: rgba(0,196,204,0.28); }
      `}</style>

      <div
        className="cc-root"
        role="dialog"
        aria-modal="true"
        aria-label="CapCut Studio Thủ công"
        onPointerMove={(e) => { onStagePointerMove(e); onTimelinePointerMove(e); onSplitPointerMove(e); }}
        onPointerUp={onAnyPointerUp}
        style={{
          position: "relative",
          width: isFullscreen ? "100vw" : "min(1460px, 100%)",
          height: isFullscreen ? "100vh" : "min(900px, 100%)",
          borderRadius: isFullscreen ? 0 : "12px",
          border: isFullscreen ? "none" : "1px solid rgb(255 255 255 / 14%)",
          boxShadow: isFullscreen ? "none" : "0 28px 80px rgba(0,0,0,0.78)",
          background: "#0f0f12",
          color: "#f8fafc",
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
          fontFamily: "Inter, 'Segoe UI', system-ui, sans-serif",
        }}
      >
        {/* 1. CAPCUT PC TOP BAR (42px, single crisp row) */}
        <header
          style={{
            height: "42px",
            padding: "0 10px",
            borderBottom: "1px solid rgb(255 255 255 / 8%)",
            background: "#16161a",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "8px",
            flexShrink: 0,
            zIndex: 30,
          }}
        >
          {/* Left: CapCut Brand + Project Name + Source Toggle */}
          <div style={{ display: "flex", alignItems: "center", gap: "8px", minWidth: 0, flex: "1 1 auto" }}>
            <span style={{ padding: "2px 7px", borderRadius: "5px", background: "#00c4cc", color: "#04161a", fontSize: "10.5px", fontWeight: 900, letterSpacing: "0.03em", flexShrink: 0 }}>
              CAPCUT
            </span>
            <strong title={item.title || item.video_id} style={{ fontSize: "12.5px", fontWeight: 700, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", maxWidth: "180px" }}>
              {item.title || item.video_id}
            </strong>
            {inspectData && (inspectData.has_output || inspectData.has_source) && (
              <div style={{ display: "inline-flex", padding: "2px", borderRadius: "6px", background: "#0e0e11", border: "1px solid rgb(255 255 255 / 8%)", gap: "2px", flexShrink: 0 }}>
                {inspectData.has_output && (
                  <button type="button" style={{ ...pillBtn(!useSource), border: "none", padding: "2px 8px", fontSize: "11px" }} onClick={() => switchSourceMode(false)}>
                    Thành phẩm AI
                  </button>
                )}
                {inspectData.has_source && (
                  <button type="button" style={{ ...pillBtn(useSource), border: "none", padding: "2px 8px", fontSize: "11px" }} onClick={() => switchSourceMode(true)}>
                    Video gốc
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Center: Workspace Layout Toggles */}
          <div style={{ display: "flex", alignItems: "center", gap: "5px", flexShrink: 0 }}>
            <button type="button" className={`cc-btn ${showAssets ? "active" : ""}`} onClick={() => setShowAssets((v) => !v)} title="Ẩn/hiện Kho tài nguyên bên trái">
              ◧ Tài nguyên
            </button>
            <button type="button" className={`cc-btn ${showInspector ? "active" : ""}`} onClick={() => setShowInspector((v) => !v)} title="Ẩn/hiện Bảng thuộc tính bên phải">
              ◨ Thuộc tính
            </button>
            <button type="button" className={`cc-btn ${showTimeline ? "active" : ""}`} onClick={() => setShowTimeline((v) => !v)} title="Ẩn/hiện Timeline phía dưới">
              ⬓ Timeline
            </button>
          </div>

          {/* Right: Export Settings + Export Cyan Button + Minimize / Fullscreen / Close */}
          <div style={{ display: "flex", alignItems: "center", gap: "5px", flexShrink: 0 }}>
            <div style={{ position: "relative" }}>
              <button type="button" className={`cc-btn ${showExportSettings ? "active" : ""}`} onClick={() => setShowExportSettings((v) => !v)} title="Cài đặt xuất MP4">
                ⚙ {resLabel} · {fpsLabel}
              </button>
              {showExportSettings && (
                <div
                  style={{
                    position: "absolute",
                    top: "34px",
                    right: 0,
                    width: "240px",
                    padding: "12px",
                    borderRadius: "10px",
                    background: "#1c1c22",
                    border: "1px solid rgb(255 255 255 / 15%)",
                    boxShadow: "0 18px 44px rgba(0,0,0,0.78)",
                    display: "flex",
                    flexDirection: "column",
                    gap: "10px",
                    zIndex: 50,
                    fontSize: "12px",
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <strong>Cài đặt xuất video</strong>
                    <button type="button" onClick={() => setShowExportSettings(false)} style={{ background: "none", border: "none", color: "#94a3b8", cursor: "pointer" }}>✕</button>
                  </div>
                  <label style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
                    <span style={{ color: "#94a3b8", fontSize: "11px" }}>Độ phân giải</span>
                    <select className="cc-full" value={project.resolution} onChange={(e) => commitProject((p) => ({ ...p, resolution: e.target.value }))} style={{ height: "30px", padding: "0 8px", borderRadius: "6px", border: "1px solid rgb(255 255 255 / 14%)", background: "#101014", color: "#fff", fontSize: "12px" }}>
                      <option value="original">Chất lượng Gốc</option>
                      <option value="1080p">Full HD 1080p</option>
                      <option value="720p">HD 720p (Nhanh)</option>
                      <option value="4k">Ultra HD 4K</option>
                    </select>
                  </label>
                  <label style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
                    <span style={{ color: "#94a3b8", fontSize: "11px" }}>Khung hình (FPS)</span>
                    <select className="cc-full" value={String(project.fps)} onChange={(e) => commitProject((p) => ({ ...p, fps: Number(e.target.value) }))} style={{ height: "30px", padding: "0 8px", borderRadius: "6px", border: "1px solid rgb(255 255 255 / 14%)", background: "#101014", color: "#fff", fontSize: "12px" }}>
                      <option value="0">FPS Gốc</option>
                      <option value="30">30 FPS</option>
                      <option value="60">60 FPS mượt</option>
                    </select>
                  </label>
                  {inspectData?.has_output && (
                    <label style={{ display: "flex", alignItems: "center", gap: "7px", fontSize: "11.5px", color: "#e2e8f0", cursor: "pointer" }}>
                      <input type="checkbox" checked={replaceOutput} onChange={(e) => setReplaceOutput(e.target.checked)} />
                      <span>Cập nhật trực tiếp vào Thành phẩm</span>
                    </label>
                  )}
                </div>
              )}
            </div>

            <button
              type="button"
              className="cc-export-btn"
              disabled={loading || rendering || !videoUrl}
              onClick={() => { setShowExportSettings(false); startExport(); }}
            >
              {rendering ? `Đang xuất ${renderTask?.progress || 0}%…` : "⬆ Xuất"}
            </button>

            {renderTask?.status === "done" && (
              <button type="button" className="cc-btn" style={{ borderColor: "rgba(52,211,153,0.55)", color: "#86efac", background: "rgba(16,185,129,0.16)" }} onClick={downloadRendered}>
                ⬇ Tải MP4
              </button>
            )}

            <span style={{ width: "1px", height: "16px", background: "rgb(255 255 255 / 12%)", margin: "0 2px" }} />
            <button type="button" className="cc-btn" onClick={handleMinimize} title="Thu nhỏ xuống góc màn hình">— Thu nhỏ</button>
            <button type="button" className="cc-btn" onClick={() => setViewMode(isFullscreen ? "windowed" : "fullscreen")} title={isFullscreen ? "Cửa sổ gọn" : "Toàn màn hình"}>
              {isFullscreen ? "❐" : "⤢"}
            </button>
            <button type="button" className="cc-btn danger" disabled={rendering} onClick={onClose} title={rendering ? "Bấm Thu nhỏ để chạy ngầm" : "Đóng (Esc)"}>
              ✕
            </button>
          </div>
        </header>

        {/* Status / Render Alert Bar */}
        {(error || notice || rendering) && (
          <div style={{ padding: "4px 12px", background: error ? "rgba(220,38,38,0.18)" : rendering ? "rgba(0,196,204,0.14)" : "rgba(255,255,255,0.04)", borderBottom: "1px solid rgb(255 255 255 / 8%)", display: "flex", alignItems: "center", justifyContent: "space-between", gap: "10px", fontSize: "11.5px", flexShrink: 0 }}>
            <span style={{ color: error ? "#fda4af" : rendering ? "#67e8f9" : "#cbd5e1" }}>
              {error || (rendering ? `${renderTask?.stage || "Đang xuất FFmpeg…"} (${renderTask?.progress || 0}%)` : notice)}
            </span>
            <div style={{ display: "flex", alignItems: "center", gap: "8px", flexShrink: 0 }}>
              {rendering && (
                <div style={{ width: "160px", height: "5px", borderRadius: "999px", background: "rgb(255 255 255 / 12%)", overflow: "hidden" }}>
                  <div style={{ width: `${Math.max(4, Number(renderTask?.progress || 0))}%`, height: "100%", background: "#00c4cc", transition: "width 0.3s ease" }} />
                </div>
              )}
              {renderTask?.status === "done" && renderedPreviewUrl && (
                <button type="button" className="cc-btn" style={{ height: "22px", fontSize: "11px" }} onClick={() => setShowRenderedResult((v) => !v)}>
                  {showRenderedResult ? "Về bản chỉnh sửa" : "Xem MP4 vừa xuất"}
                </button>
              )}
              {!rendering && (
                <button type="button" onClick={() => { setError(""); setNotice(""); }} style={{ background: "none", border: "none", color: "#94a3b8", cursor: "pointer" }}>✕</button>
              )}
            </div>
          </div>
        )}

        {loading ? (
          <div style={{ flex: 1, display: "grid", placeItems: "center", color: "#94a3b8", fontSize: "13px" }}>
            Đang nạp video, âm thanh và dữ liệu phụ đề từ Local Engine…
          </div>
        ) : (
          <>
            {/* 2. UPPER CAPCUT 3-PANE WORKSPACE (ASSETS | COMPACT PLAYER | PROPERTIES) */}
            <div style={{ flex: 1, minHeight: "220px", display: "grid", gridTemplateColumns: upperGridCols, overflow: "hidden", background: "#0f0f12" }}>
              {/* PANE A: TOP-LEFT CAPCUT ASSET LIBRARY */}
              {showAssets && (
                <aside style={{ borderRight: "1px solid rgb(255 255 255 / 8%)", background: "#141418", display: "flex", flexDirection: "column", minHeight: 0, overflow: "hidden" }}>
                  {/* CapCut 7 Top Asset Tabs */}
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)", borderBottom: "1px solid rgb(255 255 255 / 8%)", background: "#111115", flexShrink: 0 }}>
                    {[
                      ["media", "🎞", "Media"],
                      ["audio", "♪", "Nhạc"],
                      ["text", "T", "Chữ"],
                      ["sticker", "★", "Nhãn"],
                      ["effect", "✦", "H.ứng"],
                      ["filter", "◐", "Lọc"],
                      ["transition", "⇄", "Chuyển"],
                    ].map(([key, icon, label]) => (
                      <button
                        key={key}
                        type="button"
                        onClick={() => setAssetTab(key)}
                        style={{
                          padding: "7px 1px",
                          border: "none",
                          borderBottom: assetTab === key ? "2px solid #00c4cc" : "2px solid transparent",
                          background: assetTab === key ? "rgba(0,196,204,0.1)" : "transparent",
                          color: assetTab === key ? "#a5f3fc" : "#94a3b8",
                          fontSize: "9.5px",
                          fontWeight: assetTab === key ? 700 : 500,
                          cursor: "pointer",
                          display: "flex",
                          flexDirection: "column",
                          alignItems: "center",
                          gap: "2px",
                          lineHeight: 1.1,
                        }}
                      >
                        <span style={{ fontSize: "12px" }}>{icon}</span>
                        <span>{label}</span>
                      </button>
                    ))}
                  </div>

                  {/* Asset Library Content */}
                  <div className="cc-scroll" style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: "10px", display: "flex", flexDirection: "column", gap: "10px", fontSize: "11.5px" }}>
                    {/* ASSET TAB 1: MEDIA */}
                    {assetTab === "media" && (
                      <>
                        <div style={{ padding: "8px", borderRadius: "8px", border: "1px solid rgba(0,196,204,0.35)", background: "rgba(0,196,204,0.06)", display: "flex", flexDirection: "column", gap: "4px" }}>
                          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                            <strong style={{ color: "#a5f3fc", fontSize: "11.5px" }}>Video đang dựng</strong>
                            <span style={{ fontSize: "10px", color: "#94a3b8" }}>{probeW}×{probeH}</span>
                          </div>
                          <span style={{ fontSize: "11px", color: "#cbd5e1", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                            {item.title || item.video_id}
                          </span>
                          <small style={{ color: "#64748b", fontSize: "10.5px" }}>
                            Nguồn: {useSource ? "Video gốc" : "Thành phẩm AI"} · {fmtTime(totalDur)} · {activeSegments.length} đoạn
                          </small>
                        </div>

                        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "6px" }}>
                          <label className="cc-tile" style={{ padding: "10px 6px" }}>
                            <span style={{ fontSize: "16px" }}>🖼</span>
                            <span>Nhập Logo/Ảnh</span>
                            <input type="file" accept="image/png,image/jpeg,image/webp" onChange={handleStickerUpload} hidden />
                          </label>
                          <label className="cc-tile" style={{ padding: "10px 6px" }}>
                            <span style={{ fontSize: "16px" }}>🎵</span>
                            <span>Nhập Nhạc MP3</span>
                            <input type="file" accept="audio/*" onChange={handleBgmUpload} hidden />
                          </label>
                        </div>

                        {inspectData?.subtitles?.length > 0 && (
                          <button type="button" className="cc-tile" style={{ width: "100%", flexDirection: "row", justifyContent: "space-between", padding: "9px 10px" }} onClick={loadAiSubtitlesToTrack}>
                            <span>📝 Nạp phụ đề AI ({inspectData.subtitles.length} câu)</span>
                            <span style={{ color: "#67e8f9", fontWeight: 700 }}>+ Track</span>
                          </button>
                        )}
                      </>
                    )}

                    {/* ASSET TAB 2: AUDIO / BGM */}
                    {assetTab === "audio" && (
                      <>
                        <label className="cc-tile" style={{ width: "100%", flexDirection: "row", justifyContent: "center", padding: "9px", borderStyle: "dashed" }}>
                          <span>⬆ Tải file nhạc / ghi âm (MP3, WAV)</span>
                          <input type="file" accept="audio/*" onChange={handleBgmUpload} hidden />
                        </label>
                        {project.bgm.custom_name && (
                          <div style={{ padding: "7px 9px", borderRadius: "7px", background: "rgba(16,185,129,0.12)", border: "1px solid rgba(52,211,153,0.4)", color: "#86efac", fontSize: "11px" }}>
                            ♪ File đã nạp: <strong>{project.bgm.custom_name}</strong>
                          </div>
                        )}
                        <div style={{ fontSize: "10.5px", color: "#94a3b8", fontWeight: 700 }}>KHO NHẠC NỀN CÓ SẴN</div>
                        <div style={{ display: "flex", flexDirection: "column", gap: "5px" }}>
                          {(inspectData?.bgm_presets || []).length === 0 ? (
                            <span style={{ color: "#64748b", fontSize: "11px" }}>Chưa có preset nhạc nền — hãy tải file MP3/WAV từ máy ở trên.</span>
                          ) : (
                            (inspectData?.bgm_presets || []).map((pr) => {
                              const key = pr.id || pr.key || pr;
                              const lbl = pr.label || pr.name || key;
                              const isActive = project.bgm.enabled && project.bgm.preset === key;
                              return (
                                <button
                                  key={key}
                                  type="button"
                                  className={`cc-tile ${isActive ? "active" : ""}`}
                                  style={{ flexDirection: "row", justifyContent: "space-between", padding: "8px 9px" }}
                                  onClick={() => {
                                    commitProject((p) => ({
                                      ...p,
                                      bgm: { ...p.bgm, enabled: !isActive, preset: isActive ? "" : key, data_url: "", custom_name: "" },
                                    }));
                                    setInspectorTab("audio");
                                    setShowInspector(true);
                                  }}
                                >
                                  <span style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>♪ {lbl}</span>
                                  <span style={{ fontWeight: 700, color: isActive ? "#67e8f9" : "#94a3b8" }}>{isActive ? "Đang dùng" : "+ Thêm"}</span>
                                </button>
                              );
                            })
                          )}
                        </div>
                      </>
                    )}

                    {/* ASSET TAB 3: TEXT TEMPLATES */}
                    {assetTab === "text" && (
                      <>
                        <div style={{ display: "flex", gap: "6px" }}>
                          <button type="button" className="cc-btn active" style={{ flex: 1, height: "30px" }} onClick={() => addTextOverlay(null)}>
                            + Văn bản mặc định
                          </button>
                          {inspectData?.subtitles?.length > 0 && (
                            <button type="button" className="cc-btn" style={{ height: "30px" }} onClick={loadAiSubtitlesToTrack}>
                              Nạp SRT ({inspectData.subtitles.length})
                            </button>
                          )}
                        </div>
                        <div style={{ fontSize: "10.5px", color: "#94a3b8", fontWeight: 700 }}>MẪU CHỮ CAPCUT (BẤM ĐỂ THÊM)</div>
                        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "6px" }}>
                          {TEXT_PRESETS.map((pr) => (
                            <button key={pr.label} type="button" className="cc-tile" style={{ minHeight: "56px" }} onClick={() => addTextOverlay(pr)}>
                              <span
                                style={{
                                  padding: pr.bg_opacity > 0.1 ? "2px 6px" : "0",
                                  borderRadius: "4px",
                                  background: pr.bg_opacity > 0.1 ? pr.bg_color : "transparent",
                                  color: pr.color,
                                  fontWeight: pr.bold ? 800 : 500,
                                  fontSize: "12.5px",
                                  textShadow: pr.bg_opacity <= 0.1 ? `0 0 4px ${pr.outline_color}, 0 1px 3px ${pr.outline_color}` : "none",
                                }}
                              >
                                {pr.sample}
                              </span>
                              <span style={{ fontSize: "10px", color: "#94a3b8" }}>{pr.label}</span>
                            </button>
                          ))}
                        </div>
                      </>
                    )}

                    {/* ASSET TAB 4: STICKERS & LOGO */}
                    {assetTab === "sticker" && (
                      <>
                        <label className="cc-tile" style={{ width: "100%", flexDirection: "row", justifyContent: "center", padding: "9px", borderStyle: "dashed" }}>
                          <span>⬆ Tải Logo / Sticker PNG từ máy</span>
                          <input type="file" accept="image/png,image/jpeg,image/webp" onChange={handleStickerUpload} hidden />
                        </label>
                        <div style={{ fontSize: "10.5px", color: "#94a3b8", fontWeight: 700 }}>NHÃN DÁN NHANH (BẤM GẮN LÊN VIDEO)</div>
                        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "6px" }}>
                          {QUICK_STICKERS.map((st) => (
                            <button key={st.key} type="button" className="cc-tile" style={{ minHeight: "48px" }} onClick={() => addQuickSticker(st)}>
                              <span style={{ padding: "3px 8px", borderRadius: "6px", background: st.bg, border: `1.5px solid ${st.border}`, color: st.color, fontSize: "11px", fontWeight: 800 }}>
                                {st.label}
                              </span>
                            </button>
                          ))}
                        </div>
                      </>
                    )}

                    {/* ASSET TAB 5: EFFECTS & BLUR/MOSAIC */}
                    {assetTab === "effect" && (
                      <>
                        <div style={{ fontSize: "10.5px", color: "#94a3b8", fontWeight: 700 }}>VÙNG CHE &amp; HIỆU ỨNG TRÊN VIDEO</div>
                        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "6px" }}>
                          <button type="button" className="cc-tile" onClick={() => addBlurRegion("blur")}>
                            <span style={{ fontSize: "17px" }}>🌫</span>
                            <strong>Làm mờ (Blur)</strong>
                            <span style={{ fontSize: "9.5px", color: "#94a3b8" }}>Che chữ/logo gốc</span>
                          </button>
                          <button type="button" className="cc-tile" onClick={() => addBlurRegion("mosaic")}>
                            <span style={{ fontSize: "17px" }}>▦</span>
                            <strong>Khảm Mosaic</strong>
                            <span style={{ fontSize: "9.5px", color: "#94a3b8" }}>Che pixel CapCut</span>
                          </button>
                          <button type="button" className="cc-tile" onClick={() => addBlurRegion("solid")}>
                            <span style={{ fontSize: "17px" }}>⬛</span>
                            <strong>Che nền đen</strong>
                            <span style={{ fontSize: "9.5px", color: "#94a3b8" }}>Khối che kín 100%</span>
                          </button>
                          <button
                            type="button"
                            className={`cc-tile ${project.color.vignette >= 0.35 ? "active" : ""}`}
                            onClick={() => commitProject((p) => ({ ...p, color: { ...p.color, vignette: p.color.vignette >= 0.35 ? 0 : 0.45 } }))}
                          >
                            <span style={{ fontSize: "17px" }}>◐</span>
                            <strong>Viền điện ảnh</strong>
                            <span style={{ fontSize: "9.5px", color: "#94a3b8" }}>Vignette tối góc</span>
                          </button>
                          <button
                            type="button"
                            className={`cc-tile ${project.color.sharpen >= 0.7 ? "active" : ""}`}
                            onClick={() => commitProject((p) => ({ ...p, color: { ...p.color, sharpen: p.color.sharpen >= 0.7 ? 0 : 0.9 } }))}
                          >
                            <span style={{ fontSize: "17px" }}>✦</span>
                            <strong>Siêu nét HD</strong>
                            <span style={{ fontSize: "9.5px", color: "#94a3b8" }}>Tăng nét chi tiết</span>
                          </button>
                          <button
                            type="button"
                            className={`cc-tile ${project.transform.zoom > 1.05 ? "active" : ""}`}
                            onClick={() => commitProject((p) => ({ ...p, transform: { ...p.transform, zoom: p.transform.zoom > 1.05 ? 1.0 : 1.12 } }))}
                          >
                            <span style={{ fontSize: "17px" }}>🔍</span>
                            <strong>Zoom chống reup</strong>
                            <span style={{ fontSize: "9.5px", color: "#94a3b8" }}>Phóng 112% tự động</span>
                          </button>
                        </div>
                      </>
                    )}

                    {/* ASSET TAB 6: COLOR FILTERS */}
                    {assetTab === "filter" && (
                      <>
                        <div style={{ fontSize: "10.5px", color: "#94a3b8", fontWeight: 700 }}>BỘ LỌC MÀU CAPCUT</div>
                        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "6px" }}>
                          {COLOR_PRESETS.map((pr) => (
                            <button
                              key={pr.key}
                              type="button"
                              className={`cc-tile ${project.color.preset === pr.key ? "active" : ""}`}
                              style={{ padding: "5px" }}
                              onClick={() => commitProject((p) => ({ ...p, color: { ...p.color, preset: pr.key } }))}
                            >
                              <div style={{ width: "100%", height: "34px", borderRadius: "5px", background: pr.swatch, border: "1px solid rgb(255 255 255 / 12%)" }} />
                              <span>{pr.label}</span>
                            </button>
                          ))}
                        </div>
                      </>
                    )}

                    {/* ASSET TAB 7: TRANSITIONS */}
                    {assetTab === "transition" && (
                      <>
                        <div style={{ fontSize: "10.5px", color: "#94a3b8", fontWeight: 700 }}>CHUYỂN CẢNH VÀO / RA</div>
                        <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                          {TRANSITION_PRESETS.map((tr) => {
                            const isActive = Math.abs(project.fade_in - tr.fadeIn) < 0.05 && Math.abs(project.fade_out - tr.fadeOut) < 0.05;
                            return (
                              <button
                                key={tr.key}
                                type="button"
                                className={`cc-tile ${isActive ? "active" : ""}`}
                                style={{ alignItems: "flex-start", padding: "8px 10px" }}
                                onClick={() => commitProject((p) => ({
                                  ...p,
                                  fade_in: tr.fadeIn,
                                  fade_out: tr.fadeOut,
                                  audio: { ...p.audio, fade_in: tr.audioFade, fade_out: tr.audioFade },
                                }))}
                              >
                                <strong>{tr.label}</strong>
                                <span style={{ fontSize: "10px", color: "#94a3b8" }}>{tr.desc}</span>
                              </button>
                            );
                          })}
                        </div>
                      </>
                    )}
                  </div>
                </aside>
              )}

              {/* PANE B: TOP-CENTER COMPACT CAPCUT PLAYER */}
              <main style={{ display: "flex", flexDirection: "column", minWidth: 0, minHeight: 0, background: "#0b0b0e" }}>
                {/* Slim Player Header */}
                <div style={{ height: "30px", padding: "0 10px", borderBottom: "1px solid rgb(255 255 255 / 6%)", background: "#121216", display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: "11px", color: "#94a3b8", flexShrink: 0 }}>
                  <span style={{ fontWeight: 600, color: "#cbd5e1" }}>Trình phát</span>
                  <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                    <button type="button" className={`cc-btn ${showGrid ? "active" : ""}`} style={{ height: "21px", padding: "0 6px", fontSize: "10px" }} onClick={() => setShowGrid((v) => !v)} title="Hiện lưới căn bố cục 3×3">
                      ⊞ Lưới
                    </button>
                    <select
                      aria-label="Thu phóng khung xem trước"
                      value={String(previewScale)}
                      onChange={(e) => setPreviewScale(Number(e.target.value))}
                      style={{ height: "21px", padding: "0 6px", borderRadius: "5px", border: "1px solid rgb(255 255 255 / 12%)", background: "#1b1b21", color: "#e2e8f0", fontSize: "10.5px" }}
                    >
                      <option value="65">Nhỏ (65%)</option>
                      <option value="86">Vừa gọn (85%)</option>
                      <option value="100">Đầy khung (100%)</option>
                    </select>
                  </div>
                </div>

                {/* Compact Video Preview Stage */}
                <div style={{ flex: 1, minHeight: 0, display: "flex", alignItems: "center", justifyContent: "center", padding: "8px 14px", overflow: "hidden", position: "relative" }}>
                  {showRenderedResult && renderedPreviewUrl ? (
                    <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: "6px" }}>
                      <span style={{ fontSize: "11px", color: "#67e8f9", fontWeight: 700 }}>XEM TRƯỚC VIDEO MP4 VỪA XUẤT</span>
                      <video src={renderedPreviewUrl} controls autoPlay playsInline style={{ maxWidth: `${previewScale}%`, maxHeight: `calc(${previewScale}% - 22px)`, borderRadius: "6px", border: "1px solid rgba(0,196,204,0.45)" }} />
                    </div>
                  ) : (
                    <div style={{ width: `${previewScale}%`, height: `${previewScale}%`, containerType: "size", display: "grid", placeItems: "center" }}>
                    <div
                      ref={stageRef}
                      style={{
                        position: "relative",
                        width: `min(100cqw, calc(100cqh * ${stageRatioNum.toFixed(4)}))`,
                        height: `min(100cqh, calc(100cqw / ${stageRatioNum.toFixed(4)}))`,
                        background: "#000",
                        borderRadius: "6px",
                        overflow: "hidden",
                        border: "1px solid rgb(255 255 255 / 12%)",
                        boxShadow: "0 12px 32px rgba(0,0,0,0.65)",
                        userSelect: "none",
                      }}
                    >
                      {videoUrl && (
                        <video
                          ref={videoRef}
                          src={videoUrl}
                          playsInline
                          crossOrigin="anonymous"
                          onPlay={() => setPlaying(true)}
                          onPause={() => setPlaying(false)}
                          onTimeUpdate={handleVideoTimeUpdate}
                          onClick={togglePlay}
                          style={{
                            width: "100%",
                            height: "100%",
                            objectFit: project.bg_mode === "crop" ? "cover" : "contain",
                            filter: cssFilter,
                            transform: cssTransform,
                            display: "block",
                            cursor: "pointer",
                          }}
                        />
                      )}

                      {/* Optional 3x3 Safe-Area Rule-of-Thirds Grid */}
                      {showGrid && (
                        <div style={{ position: "absolute", inset: 0, pointerEvents: "none", zIndex: 4 }}>
                          <div style={{ position: "absolute", left: "33.33%", top: 0, bottom: 0, width: "1px", background: "rgba(0,196,204,0.35)" }} />
                          <div style={{ position: "absolute", left: "66.66%", top: 0, bottom: 0, width: "1px", background: "rgba(0,196,204,0.35)" }} />
                          <div style={{ position: "absolute", top: "33.33%", left: 0, right: 0, height: "1px", background: "rgba(0,196,204,0.35)" }} />
                          <div style={{ position: "absolute", top: "66.66%", left: 0, right: 0, height: "1px", background: "rgba(0,196,204,0.35)" }} />
                        </div>
                      )}

                      {project.color.vignette > 0.05 && (
                        <div style={{ position: "absolute", inset: 0, pointerEvents: "none", background: `radial-gradient(circle, transparent 55%, rgba(0,0,0,${Math.min(0.85, project.color.vignette * 0.75)}) 100%)` }} />
                      )}

                      {/* Draggable & Resizable Blur/Mosaic Overlays */}
                      {visibleBlurs.map((br) => {
                        const isSel = selected.type === "blur" && selected.id === br.id;
                        return (
                          <div
                            key={br.id}
                            onPointerDown={(e) => {
                              e.stopPropagation();
                              setSelected({ type: "blur", id: br.id });
                              setShowInspector(true);
                              dragCanvasRef.current = { kind: "blur-move", id: br.id, startX: e.clientX, startY: e.clientY, origX: br.x, origY: br.y };
                            }}
                            style={{
                              position: "absolute",
                              left: `${br.x}%`,
                              top: `${br.y}%`,
                              width: `${br.w}%`,
                              height: `${br.h}%`,
                              background: br.kind === "solid" ? "rgba(0,0,0,0.92)" : "rgba(168,85,247,0.16)",
                              backdropFilter: br.kind === "blur" ? `blur(${Math.max(4, br.strength / 2)}px)` : br.kind === "mosaic" ? "blur(6px) contrast(1.3)" : undefined,
                              border: isSel ? "2px solid #00c4cc" : "1px dashed rgba(192,132,252,0.75)",
                              cursor: "move",
                            }}
                          >
                            <span style={{ position: "absolute", left: "3px", top: "2px", fontSize: "9px", background: "rgba(15,15,20,0.8)", color: "#e9d5ff", padding: "1px 4px", borderRadius: "3px", pointerEvents: "none" }}>
                              {br.kind === "solid" ? "Che đen" : br.kind === "mosaic" ? "Mosaic" : "Làm mờ"}
                            </span>
                            <div
                              onPointerDown={(e) => {
                                e.stopPropagation();
                                setSelected({ type: "blur", id: br.id });
                                dragCanvasRef.current = { kind: "blur-resize", id: br.id, startX: e.clientX, startY: e.clientY, origW: br.w, origH: br.h };
                              }}
                              title="Kéo góc để đổi kích thước"
                              style={{ position: "absolute", right: "-5px", bottom: "-5px", width: "11px", height: "11px", borderRadius: "999px", background: "#00c4cc", border: "2px solid #090a0d", cursor: "nwse-resize" }}
                            />
                          </div>
                        );
                      })}

                      {/* Draggable Sticker / Logo Overlays */}
                      {visibleStickers.map((stk) => {
                        const isSel = selected.type === "sticker" && selected.id === stk.id;
                        return (
                          <img
                            key={stk.id}
                            src={stk.data_url}
                            alt={stk.name || "Sticker"}
                            draggable={false}
                            onPointerDown={(e) => {
                              e.stopPropagation();
                              setSelected({ type: "sticker", id: stk.id });
                              setShowInspector(true);
                              dragCanvasRef.current = { kind: "sticker", id: stk.id, startX: e.clientX, startY: e.clientY, origX: stk.x, origY: stk.y };
                            }}
                            style={{
                              position: "absolute",
                              left: `${stk.x}%`,
                              top: `${stk.y}%`,
                              width: `${stk.w}%`,
                              transform: "translate(-50%, -50%)",
                              opacity: stk.opacity ?? 1,
                              outline: isSel ? "2px solid #00c4cc" : "none",
                              cursor: "move",
                            }}
                          />
                        );
                      })}

                      {/* Draggable CapCut Text Overlays */}
                      {visibleTexts.map((txt) => {
                        const isSel = selected.type === "text" && selected.id === txt.id;
                        const hex = String(txt.bg_color || "#000000").replace("#", "");
                        const r = parseInt(hex.slice(0, 2), 16) || 0;
                        const g = parseInt(hex.slice(2, 4), 16) || 0;
                        const b = parseInt(hex.slice(4, 6), 16) || 0;
                        const bgAlpha = Number(txt.bg_opacity || 0);
                        const ow = Number(txt.outline_width ?? 2.5);
                        return (
                          <div
                            key={txt.id}
                            onPointerDown={(e) => {
                              e.stopPropagation();
                              setSelected({ type: "text", id: txt.id });
                              setShowInspector(true);
                              dragCanvasRef.current = { kind: "text", id: txt.id, startX: e.clientX, startY: e.clientY, origX: txt.x, origY: txt.y };
                            }}
                            style={{
                              position: "absolute",
                              left: `${txt.x}%`,
                              top: `${txt.y}%`,
                              transform: "translate(-50%, -50%)",
                              maxWidth: "90%",
                              padding: bgAlpha > 0.05 ? "3px 8px" : "2px 5px",
                              borderRadius: "5px",
                              background: bgAlpha > 0.05 ? `rgba(${r},${g},${b},${bgAlpha})` : "transparent",
                              color: txt.color || "#ffffff",
                              fontSize: `${Math.max(11, Math.round((txt.font_size || 38) * 0.45))}px`,
                              fontWeight: txt.bold ? 800 : 500,
                              lineHeight: 1.25,
                              textAlign: "center",
                              whiteSpace: "pre-wrap",
                              WebkitTextStroke: bgAlpha <= 0.05 && ow > 0 ? `${Math.min(2.5, ow * 0.5)}px ${txt.outline_color || "#000"}` : undefined,
                              textShadow: bgAlpha <= 0.05 ? "0 2px 5px rgba(0,0,0,0.85)" : "none",
                              outline: isSel ? "1.5px dashed #00c4cc" : "none",
                              cursor: "move",
                            }}
                          >
                            {txt.text}
                          </div>
                        );
                      })}
                    </div>
                    </div>
                  )}
                </div>

                {/* Authentic CapCut Player Transport Bar (36px) */}
                <div style={{ height: "36px", padding: "0 12px", borderTop: "1px solid rgb(255 255 255 / 6%)", background: "#121216", display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", flexShrink: 0 }}>
                  <div style={{ fontSize: "11px", fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>
                    <strong style={{ color: "#00c4cc" }}>{fmtTimecode(playhead)}</strong>
                    <span style={{ color: "#64748b" }}> / {fmtTimecode(totalDur)}</span>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: "5px" }}>
                    <button type="button" className="cc-btn" style={{ height: "24px", padding: "0 7px" }} onClick={() => seekOutputTime(0)} title="Về đầu">⏮</button>
                    <button type="button" className="cc-btn" style={{ height: "24px", padding: "0 7px", fontSize: "11px" }} onClick={() => seekOutputTime(playhead - 5)}>-5s</button>
                    <button type="button" className="cc-btn active" style={{ height: "26px", padding: "0 14px", fontSize: "12px" }} onClick={togglePlay} title="Phát / Tạm dừng (Space)">
                      {playing ? "⏸" : "▶"}
                    </button>
                    <button type="button" className="cc-btn" style={{ height: "24px", padding: "0 7px", fontSize: "11px" }} onClick={() => seekOutputTime(playhead + 5)}>+5s</button>
                    <button type="button" className="cc-btn" style={{ height: "24px", padding: "0 7px" }} onClick={() => seekOutputTime(totalDur)} title="Tới cuối">⏭</button>
                  </div>
                  {/* CapCut Ratio Switcher right under player */}
                  <div style={{ display: "flex", alignItems: "center", gap: "4px" }}>
                    <select
                      aria-label="Tỷ lệ khung hình"
                      value={project.aspect_ratio}
                      onChange={(e) => commitProject((p) => ({ ...p, aspect_ratio: e.target.value }))}
                      style={{ height: "24px", padding: "0 7px", borderRadius: "5px", border: "1px solid rgb(255 255 255 / 12%)", background: "#1b1b21", color: "#e2e8f0", fontSize: "11px" }}
                    >
                      {ASPECT_OPTIONS.map((o) => (
                        <option key={o.key} value={o.key}>Tỷ lệ {o.label}</option>
                      ))}
                    </select>
                  </div>
                </div>
              </main>

              {/* PANE C: TOP-RIGHT CONTEXT-AWARE CAPCUT INSPECTOR */}
              {showInspector && (
                <aside style={{ borderLeft: "1px solid rgb(255 255 255 / 8%)", background: "#141418", display: "flex", flexDirection: "column", minHeight: 0, overflow: "hidden" }}>
                  {/* Inspector Header / Context Tabs */}
                  {selectedText ? (
                    <div style={{ height: "36px", padding: "0 12px", borderBottom: "1px solid rgb(255 255 255 / 8%)", background: "#111115", display: "flex", alignItems: "center", justifyContent: "space-between", flexShrink: 0 }}>
                      <strong style={{ fontSize: "12px", color: "#fde047" }}>T · Thuộc tính Văn bản</strong>
                      <button type="button" className="cc-btn" style={{ height: "22px", fontSize: "10.5px" }} onClick={() => setSelected({ type: "segment", id: activeSegments[0]?.id || "" })}>Về Video</button>
                    </div>
                  ) : selectedBlur || selectedSticker ? (
                    <div style={{ height: "36px", padding: "0 12px", borderBottom: "1px solid rgb(255 255 255 / 8%)", background: "#111115", display: "flex", alignItems: "center", justifyContent: "space-between", flexShrink: 0 }}>
                      <strong style={{ fontSize: "12px", color: selectedBlur ? "#e9d5ff" : "#7dd3fc" }}>
                        {selectedBlur ? "▣ Vùng che / Làm mờ" : "★ Nhãn dán / Logo"}
                      </strong>
                      <button type="button" className="cc-btn" style={{ height: "22px", fontSize: "10.5px" }} onClick={() => setSelected({ type: "segment", id: activeSegments[0]?.id || "" })}>Về Video</button>
                    </div>
                  ) : (
                    <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", borderBottom: "1px solid rgb(255 255 255 / 8%)", background: "#111115", flexShrink: 0 }}>
                      {[
                        ["video", "Video"],
                        ["audio", "Âm thanh"],
                        ["speed", "Tốc độ"],
                        ["adjust", "Màu sắc"],
                      ].map(([key, label]) => (
                        <button
                          key={key}
                          type="button"
                          onClick={() => setInspectorTab(key)}
                          style={{
                            height: "36px",
                            border: "none",
                            borderBottom: inspectorTab === key ? "2px solid #00c4cc" : "2px solid transparent",
                            background: inspectorTab === key ? "rgba(0,196,204,0.09)" : "transparent",
                            color: inspectorTab === key ? "#a5f3fc" : "#94a3b8",
                            fontSize: "11px",
                            fontWeight: inspectorTab === key ? 700 : 500,
                            cursor: "pointer",
                          }}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  )}

                  {/* Inspector Body */}
                  <div className="cc-scroll" style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: "10px 12px", display: "flex", flexDirection: "column", gap: "10px", fontSize: "11.5px" }}>
                    {/* CONTEXT 1: TEXT PROPERTIES */}
                    {selectedText ? (
                      <>
                        <textarea
                          rows={2}
                          value={selectedText.text}
                          onChange={(e) => updateSelectedText({ text: e.target.value })}
                          placeholder="Nhập nội dung chữ…"
                          style={{ width: "100%", padding: "7px 8px", borderRadius: "6px", border: "1px solid rgb(255 255 255 / 14%)", background: "#0c0c10", color: "#fff", fontSize: "12px", resize: "vertical" }}
                        />
                        <div>
                          <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "4px", color: "#94a3b8", fontSize: "10.5px" }}>
                            <span>Vị trí nhanh</span>
                            <span>X:{selectedText.x}% · Y:{selectedText.y}%</span>
                          </div>
                          <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: "4px" }}>
                            <button type="button" style={pillBtn(selectedText.y <= 22)} onClick={() => updateSelectedText({ y: 15 })}>Trên</button>
                            <button type="button" style={pillBtn(selectedText.y > 40 && selectedText.y < 60)} onClick={() => updateSelectedText({ y: 50 })}>Giữa</button>
                            <button type="button" style={pillBtn(selectedText.y >= 75)} onClick={() => updateSelectedText({ y: 84 })}>Dưới</button>
                          </div>
                        </div>
                        <label>
                          <div style={{ display: "flex", justifyContent: "space-between" }}><span>Cỡ chữ</span><strong>{selectedText.font_size}px</strong></div>
                          <input type="range" min="16" max="92" step="1" value={selectedText.font_size} onChange={(e) => updateSelectedText({ font_size: Number(e.target.value) })} />
                        </label>
                        <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: "6px" }}>
                          <label style={{ display: "flex", flexDirection: "column", gap: "2px" }}>
                            <span style={{ color: "#94a3b8", fontSize: "10px" }}>Màu chữ</span>
                            <input type="color" value={selectedText.color} onChange={(e) => updateSelectedText({ color: e.target.value })} style={{ width: "100%", height: "26px", border: "none", background: "transparent", cursor: "pointer" }} />
                          </label>
                          <label style={{ display: "flex", flexDirection: "column", gap: "2px" }}>
                            <span style={{ color: "#94a3b8", fontSize: "10px" }}>Viền chữ</span>
                            <input type="color" value={selectedText.outline_color} onChange={(e) => updateSelectedText({ outline_color: e.target.value })} style={{ width: "100%", height: "26px", border: "none", background: "transparent", cursor: "pointer" }} />
                          </label>
                          <label style={{ display: "flex", flexDirection: "column", gap: "2px" }}>
                            <span style={{ color: "#94a3b8", fontSize: "10px" }}>Nền chữ</span>
                            <input type="color" value={selectedText.bg_color} onChange={(e) => updateSelectedText({ bg_color: e.target.value })} style={{ width: "100%", height: "26px", border: "none", background: "transparent", cursor: "pointer" }} />
                          </label>
                        </div>
                        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
                          <label>
                            <div style={{ display: "flex", justifyContent: "space-between" }}><span>Độ mờ nền</span><strong>{Math.round((selectedText.bg_opacity || 0) * 100)}%</strong></div>
                            <input type="range" min="0" max="1" step="0.05" value={selectedText.bg_opacity || 0} onChange={(e) => updateSelectedText({ bg_opacity: Number(e.target.value) })} />
                          </label>
                          <label>
                            <div style={{ display: "flex", justifyContent: "space-between" }}><span>Độ dày viền</span><strong>{selectedText.outline_width}</strong></div>
                            <input type="range" min="0" max="8" step="0.5" value={selectedText.outline_width ?? 2.5} onChange={(e) => updateSelectedText({ outline_width: Number(e.target.value) })} />
                          </label>
                        </div>
                        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "6px" }}>
                          <label>
                            <span style={{ color: "#94a3b8", fontSize: "10px" }}>Từ giây</span>
                            <input type="number" step="0.1" min="0" max={totalDur} value={selectedText.start} onChange={(e) => updateSelectedText({ start: Math.max(0, Number(e.target.value) || 0) })} style={{ width: "100%", padding: "4px 6px", borderRadius: "5px", border: "1px solid rgb(255 255 255 / 12%)", background: "#0c0c10", color: "#fff" }} />
                          </label>
                          <label>
                            <span style={{ color: "#94a3b8", fontSize: "10px" }}>Đến giây</span>
                            <input type="number" step="0.1" min="0.1" max={totalDur} value={selectedText.end} onChange={(e) => updateSelectedText({ end: Math.max(selectedText.start + 0.1, Number(e.target.value) || 1) })} style={{ width: "100%", padding: "4px 6px", borderRadius: "5px", border: "1px solid rgb(255 255 255 / 12%)", background: "#0c0c10", color: "#fff" }} />
                          </label>
                        </div>
                        <div style={{ display: "flex", gap: "5px", flexWrap: "wrap" }}>
                          <button type="button" className="cc-btn" style={{ flex: 1 }} onClick={() => {
                            commitProject((p) => ({
                              ...p,
                              texts: p.texts.map((t) => ({ ...t, font_size: selectedText.font_size, color: selectedText.color, outline_color: selectedText.outline_color, outline_width: selectedText.outline_width, bg_color: selectedText.bg_color, bg_opacity: selectedText.bg_opacity, bold: selectedText.bold, y: selectedText.y })),
                            }));
                            setNotice("Đã đồng bộ kiểu & vị trí cho toàn bộ chữ.");
                          }}>Đồng bộ tất cả</button>
                          <button type="button" className="cc-btn" onClick={duplicateSelected}>⧉ Nhân bản</button>
                          <button type="button" className="cc-btn danger" onClick={deleteSelected}>🗑</button>
                        </div>
                      </>
                    ) : selectedBlur ? (
                      /* CONTEXT 2: BLUR / MOSAIC PROPERTIES */
                      <>
                        <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: "4px" }}>
                          {[["blur", "Làm mờ"], ["mosaic", "Mosaic"], ["solid", "Che đen"]].map(([k, lbl]) => (
                            <button key={k} type="button" style={pillBtn(selectedBlur.kind === k)} onClick={() => updateSelectedBlur({ kind: k })}>{lbl}</button>
                          ))}
                        </div>
                        <label>
                          <div style={{ display: "flex", justifyContent: "space-between" }}><span>Độ mạnh</span><strong>{selectedBlur.strength}</strong></div>
                          <input type="range" min="4" max="36" step="2" value={selectedBlur.strength} onChange={(e) => updateSelectedBlur({ strength: Number(e.target.value) })} />
                        </label>
                        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "6px" }}>
                          <label><span style={{ color: "#94a3b8", fontSize: "10px" }}>Từ (s)</span><input type="number" step="0.1" value={selectedBlur.start} onChange={(e) => updateSelectedBlur({ start: Math.max(0, Number(e.target.value) || 0) })} style={{ width: "100%", padding: "4px 6px", borderRadius: "5px", border: "1px solid rgb(255 255 255 / 12%)", background: "#0c0c10", color: "#fff" }} /></label>
                          <label><span style={{ color: "#94a3b8", fontSize: "10px" }}>Đến (s)</span><input type="number" step="0.1" value={selectedBlur.end} onChange={(e) => updateSelectedBlur({ end: Math.max(selectedBlur.start + 0.1, Number(e.target.value) || 1) })} style={{ width: "100%", padding: "4px 6px", borderRadius: "5px", border: "1px solid rgb(255 255 255 / 12%)", background: "#0c0c10", color: "#fff" }} /></label>
                        </div>
                        <div style={{ display: "flex", gap: "5px" }}>
                          <button type="button" className="cc-btn" style={{ flex: 1 }} onClick={() => updateSelectedBlur({ start: 0, end: Number(totalDur.toFixed(2)) })}>Toàn video</button>
                          <button type="button" className="cc-btn" onClick={duplicateSelected}>⧉</button>
                          <button type="button" className="cc-btn danger" onClick={deleteSelected}>🗑</button>
                        </div>
                      </>
                    ) : selectedSticker ? (
                      /* CONTEXT 3: STICKER / LOGO PROPERTIES */
                      <>
                        <div style={{ fontSize: "11px", color: "#94a3b8" }}>Đang chọn: <strong style={{ color: "#e2e8f0" }}>{selectedSticker.name}</strong></div>
                        <label>
                          <div style={{ display: "flex", justifyContent: "space-between" }}><span>Kích thước</span><strong>{selectedSticker.w}%</strong></div>
                          <input type="range" min="6" max="75" step="1" value={selectedSticker.w} onChange={(e) => updateSelectedSticker({ w: Number(e.target.value) })} />
                        </label>
                        <label>
                          <div style={{ display: "flex", justifyContent: "space-between" }}><span>Độ rõ (Opacity)</span><strong>{Math.round((selectedSticker.opacity ?? 1) * 100)}%</strong></div>
                          <input type="range" min="0.1" max="1" step="0.05" value={selectedSticker.opacity ?? 1} onChange={(e) => updateSelectedSticker({ opacity: Number(e.target.value) })} />
                        </label>
                        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "6px" }}>
                          <label><span style={{ color: "#94a3b8", fontSize: "10px" }}>Từ (s)</span><input type="number" step="0.1" value={selectedSticker.start} onChange={(e) => updateSelectedSticker({ start: Math.max(0, Number(e.target.value) || 0) })} style={{ width: "100%", padding: "4px 6px", borderRadius: "5px", border: "1px solid rgb(255 255 255 / 12%)", background: "#0c0c10", color: "#fff" }} /></label>
                          <label><span style={{ color: "#94a3b8", fontSize: "10px" }}>Đến (s)</span><input type="number" step="0.1" value={selectedSticker.end} onChange={(e) => updateSelectedSticker({ end: Math.max(selectedSticker.start + 0.1, Number(e.target.value) || 1) })} style={{ width: "100%", padding: "4px 6px", borderRadius: "5px", border: "1px solid rgb(255 255 255 / 12%)", background: "#0c0c10", color: "#fff" }} /></label>
                        </div>
                        <div style={{ display: "flex", gap: "5px" }}>
                          <button type="button" className="cc-btn" style={{ flex: 1 }} onClick={() => updateSelectedSticker({ start: 0, end: Number(totalDur.toFixed(2)) })}>Toàn video</button>
                          <button type="button" className="cc-btn" onClick={duplicateSelected}>⧉</button>
                          <button type="button" className="cc-btn danger" onClick={deleteSelected}>🗑</button>
                        </div>
                      </>
                    ) : inspectorTab === "video" ? (
                      /* CONTEXT 4A: VIDEO BASIC (SCALE / POSITION / ROTATE / CANVAS) */
                      <>
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                          <strong style={{ color: "#e2e8f0" }}>Cơ bản · Biến đổi</strong>
                          <button type="button" className="cc-btn" style={{ height: "22px", fontSize: "10px" }} onClick={() => commitProject((p) => ({ ...p, aspect_ratio: "original", transform: { zoom: 1, pan_x: 0, pan_y: 0, rotate: 0, flip_h: false, flip_v: false } }))}>Đặt lại</button>
                        </div>
                        {project.aspect_ratio !== "original" && (
                          <div>
                            <span style={{ display: "block", color: "#94a3b8", fontSize: "10.5px", marginBottom: "4px" }}>Nền khung {project.aspect_ratio}</span>
                            <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: "4px" }}>
                              {[["blur_bg", "Mờ nền"], ["black", "Viền đen"], ["crop", "Crop đầy"]].map(([k, lbl]) => (
                                <button key={k} type="button" style={pillBtn(project.bg_mode === k)} onClick={() => commitProject((p) => ({ ...p, bg_mode: k }))}>{lbl}</button>
                              ))}
                            </div>
                          </div>
                        )}
                        <label>
                          <div style={{ display: "flex", justifyContent: "space-between" }}><span>Tỷ lệ (Scale)</span><strong>{Math.round(tf.zoom * 100)}%</strong></div>
                          <input type="range" min="0.5" max="2.5" step="0.02" value={tf.zoom} onChange={(e) => commitProject((p) => ({ ...p, transform: { ...p.transform, zoom: Number(e.target.value) } }))} />
                        </label>
                        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
                          <label>
                            <div style={{ display: "flex", justifyContent: "space-between" }}><span>Vị trí X</span><strong>{tf.pan_x}%</strong></div>
                            <input type="range" min="-40" max="40" step="1" value={tf.pan_x} onChange={(e) => commitProject((p) => ({ ...p, transform: { ...p.transform, pan_x: Number(e.target.value) } }))} />
                          </label>
                          <label>
                            <div style={{ display: "flex", justifyContent: "space-between" }}><span>Vị trí Y</span><strong>{tf.pan_y}%</strong></div>
                            <input type="range" min="-40" max="40" step="1" value={tf.pan_y} onChange={(e) => commitProject((p) => ({ ...p, transform: { ...p.transform, pan_y: Number(e.target.value) } }))} />
                          </label>
                        </div>
                        <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: "4px" }}>
                          <button type="button" style={pillBtn(tf.rotate !== 0)} onClick={() => commitProject((p) => ({ ...p, transform: { ...p.transform, rotate: (p.transform.rotate + 90) % 360 } }))}>↻ {tf.rotate}°</button>
                          <button type="button" style={pillBtn(tf.flip_h)} onClick={() => commitProject((p) => ({ ...p, transform: { ...p.transform, flip_h: !p.transform.flip_h } }))}>⇄ Lật</button>
                          <button type="button" style={pillBtn(tf.flip_v)} onClick={() => commitProject((p) => ({ ...p, transform: { ...p.transform, flip_v: !p.transform.flip_v } }))}>⇅ Đảo</button>
                        </div>
                        <div style={{ borderTop: "1px solid rgb(255 255 255 / 7%)", paddingTop: "8px", display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
                          <label>
                            <div style={{ display: "flex", justifyContent: "space-between" }}><span>Fade vào</span><strong>{project.fade_in}s</strong></div>
                            <input type="range" min="0" max="3" step="0.2" value={project.fade_in} onChange={(e) => commitProject((p) => ({ ...p, fade_in: Number(e.target.value) }))} />
                          </label>
                          <label>
                            <div style={{ display: "flex", justifyContent: "space-between" }}><span>Fade ra</span><strong>{project.fade_out}s</strong></div>
                            <input type="range" min="0" max="3" step="0.2" value={project.fade_out} onChange={(e) => commitProject((p) => ({ ...p, fade_out: Number(e.target.value) }))} />
                          </label>
                        </div>
                      </>
                    ) : inspectorTab === "speed" ? (
                      /* CONTEXT 4B: SPEED */
                      <>
                        {selectedSegment ? (
                          <>
                            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                              <strong>Tốc độ đoạn đang chọn</strong>
                              <strong style={{ color: "#00c4cc", fontSize: "13px" }}>{Number(selectedSegment.speed).toFixed(2)}x</strong>
                            </div>
                            <input
                              type="range"
                              min="0.25"
                              max="3.0"
                              step="0.05"
                              value={selectedSegment.speed}
                              onChange={(e) => {
                                const sp = Number(e.target.value);
                                commitProject((p) => ({
                                  ...p,
                                  segments: p.segments.map((s) => (s.id === selectedSegment.id ? { ...s, speed: sp } : s)),
                                }));
                              }}
                            />
                            <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: "5px" }}>
                              {[0.5, 0.75, 1.0, 1.25, 1.5, 2.0].map((sp) => (
                                <button
                                  key={sp}
                                  type="button"
                                  style={pillBtn(Math.abs(selectedSegment.speed - sp) < 0.02)}
                                  onClick={() => commitProject((p) => ({
                                    ...p,
                                    segments: p.segments.map((s) => (s.id === selectedSegment.id ? { ...s, speed: sp } : s)),
                                  }))}
                                >
                                  {sp}x
                                </button>
                              ))}
                            </div>
                            <div style={{ padding: "8px", borderRadius: "7px", background: "#1b1b20", border: "1px solid rgb(255 255 255 / 7%)", color: "#94a3b8", fontSize: "11px" }}>
                              Thời lượng đoạn: <strong style={{ color: "#f8fafc" }}>{((selectedSegment.end - selectedSegment.start) / selectedSegment.speed).toFixed(1)}s</strong> (gốc {(selectedSegment.end - selectedSegment.start).toFixed(1)}s)
                            </div>
                          </>
                        ) : (
                          <span style={{ color: "#64748b" }}>Chọn 1 đoạn trên Track Video để chỉnh tốc độ.</span>
                        )}
                      </>
                    ) : inspectorTab === "audio" ? (
                      /* CONTEXT 4C: AUDIO & BGM */
                      <>
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                          <strong>Âm thanh video chính</strong>
                          <button type="button" style={pillBtn(project.audio.muted)} onClick={() => commitProject((p) => ({ ...p, audio: { ...p.audio, muted: !p.audio.muted } }))}>
                            {project.audio.muted ? "🔇 Đang tắt" : "🔊 Đang bật"}
                          </button>
                        </div>
                        <label>
                          <div style={{ display: "flex", justifyContent: "space-between" }}><span>Âm lượng</span><strong>{Math.round(project.audio.original_volume * 100)}%</strong></div>
                          <input type="range" min="0" max="2" step="0.05" value={project.audio.original_volume} disabled={project.audio.muted} onChange={(e) => commitProject((p) => ({ ...p, audio: { ...p.audio, original_volume: Number(e.target.value) } }))} />
                        </label>
                        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
                          <label>
                            <div style={{ display: "flex", justifyContent: "space-between" }}><span>Rõ dần</span><strong>{project.audio.fade_in || 0}s</strong></div>
                            <input type="range" min="0" max="3" step="0.2" value={project.audio.fade_in || 0} onChange={(e) => commitProject((p) => ({ ...p, audio: { ...p.audio, fade_in: Number(e.target.value) } }))} />
                          </label>
                          <label>
                            <div style={{ display: "flex", justifyContent: "space-between" }}><span>Nhỏ dần</span><strong>{project.audio.fade_out || 0}s</strong></div>
                            <input type="range" min="0" max="3" step="0.2" value={project.audio.fade_out || 0} onChange={(e) => commitProject((p) => ({ ...p, audio: { ...p.audio, fade_out: Number(e.target.value) } }))} />
                          </label>
                        </div>

                        <div style={{ borderTop: "1px solid rgb(255 255 255 / 8%)", paddingTop: "8px", display: "flex", flexDirection: "column", gap: "7px" }}>
                          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                            <strong style={{ color: "#6ee7b7" }}>Nhạc nền (BGM)</strong>
                            <label style={{ display: "inline-flex", alignItems: "center", gap: "5px", cursor: "pointer" }}>
                              <input type="checkbox" checked={project.bgm.enabled} onChange={(e) => commitProject((p) => ({ ...p, bgm: { ...p.bgm, enabled: e.target.checked } }))} />
                              <span>Bật</span>
                            </label>
                          </div>
                          <label>
                            <div style={{ display: "flex", justifyContent: "space-between" }}><span>Âm lượng nhạc</span><strong>{Math.round(project.bgm.volume * 100)}%</strong></div>
                            <input type="range" min="0" max="1.5" step="0.05" value={project.bgm.volume} onChange={(e) => commitProject((p) => ({ ...p, bgm: { ...p.bgm, volume: Number(e.target.value) } }))} />
                          </label>
                          <label style={{ display: "inline-flex", alignItems: "center", gap: "6px", cursor: "pointer" }}>
                            <input type="checkbox" checked={project.bgm.loop} onChange={(e) => commitProject((p) => ({ ...p, bgm: { ...p.bgm, loop: e.target.checked } }))} />
                            <span>Lặp hết độ dài video</span>
                          </label>
                          <button type="button" className="cc-btn" onClick={() => { setShowAssets(true); setAssetTab("audio"); }}>♪ Mở kho nhạc bên trái</button>
                        </div>
                      </>
                    ) : (
                      /* CONTEXT 4D: COLOR ADJUSTMENT */
                      <>
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                          <strong>Điều chỉnh màu sắc</strong>
                          <button type="button" className="cc-btn" style={{ height: "22px", fontSize: "10px" }} onClick={() => commitProject((p) => ({ ...p, color: { preset: "none", brightness: 0, contrast: 1, saturation: 1, sharpen: 0, vignette: 0 } }))}>Đặt lại</button>
                        </div>
                        {[
                          ["Độ sáng", "brightness", -0.4, 0.4, 0.02, `${Math.round(project.color.brightness * 100)}%`],
                          ["Tương phản", "contrast", 0.5, 1.8, 0.02, `${Math.round(project.color.contrast * 100)}%`],
                          ["Bão hòa", "saturation", 0, 2.2, 0.05, `${Math.round(project.color.saturation * 100)}%`],
                          ["Độ sắc nét", "sharpen", 0, 1.8, 0.1, `${project.color.sharpen.toFixed(1)}`],
                          ["Viền tối (Vignette)", "vignette", 0, 1, 0.05, `${Math.round(project.color.vignette * 100)}%`],
                        ].map(([lbl, key, min, max, step, valText]) => (
                          <label key={key}>
                            <div style={{ display: "flex", justifyContent: "space-between" }}><span>{lbl}</span><strong>{valText}</strong></div>
                            <input type="range" min={min} max={max} step={step} value={project.color[key]} onChange={(e) => commitProject((p) => ({ ...p, color: { ...p.color, [key]: Number(e.target.value) } }))} />
                          </label>
                        ))}
                      </>
                    )}
                  </div>
                </aside>
              )}
            </div>

            {/* DRAGGABLE HORIZONTAL SPLIT BAR (drag up/down to resize Timeline!) */}
            {showTimeline && (
              <div
                className="cc-split-bar"
                title="Kéo lên / xuống để thay đổi chiều cao Timeline"
                onPointerDown={(e) => {
                  e.preventDefault();
                  dragSplitRef.current = { startY: e.clientY, startHeight: timelineHeight };
                }}
              >
                <span style={{ width: "36px", height: "2px", borderRadius: "999px", background: "rgba(255,255,255,0.22)" }} />
              </div>
            )}

            {/* 3. BOTTOM SPACIOUS CAPCUT MULTI-TRACK TIMELINE (PUSHED UP, ZERO CLIPPING!) */}
            <section
              style={{
                height: showTimeline ? `${timelineHeight}px` : "36px",
                background: "#111115",
                display: "flex",
                flexDirection: "column",
                flexShrink: 0,
              }}
            >
              {/* CapCut Timeline Toolbar (36px) */}
              <div style={{ height: "36px", padding: "0 10px", borderBottom: showTimeline ? "1px solid rgb(255 255 255 / 8%)" : "none", background: "#16161b", display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", flexShrink: 0 }}>
                <div style={{ display: "flex", alignItems: "center", gap: "4px", overflow: "hidden" }}>
                  <button type="button" className="cc-btn" disabled={!canUndo} onClick={undo} title="Hoàn tác (Ctrl+Z)">↶</button>
                  <button type="button" className="cc-btn" disabled={!canRedo} onClick={redo} title="Làm lại (Ctrl+Y)">↷</button>
                  <span style={{ width: "1px", height: "16px", background: "rgb(255 255 255 / 10%)", margin: "0 2px" }} />
                  <button type="button" className="cc-btn" onClick={splitAtPlayhead} title="Tách đoạn tại kim phát (S hoặc Ctrl+B)">✂ Tách</button>
                  <button type="button" className="cc-btn" onClick={trimLeftAtPlayhead} title="Cắt bỏ phần bên trái kim phát (Phím Q)">◀ Cắt trái</button>
                  <button type="button" className="cc-btn" onClick={trimRightAtPlayhead} title="Cắt bỏ phần bên phải kim phát (Phím W)">▶ Cắt phải</button>
                  <button type="button" className="cc-btn" onClick={duplicateSelected} title="Nhân bản đoạn / lớp đang chọn">⧉ Nhân bản</button>
                  <button type="button" className="cc-btn danger" onClick={deleteSelected} title="Xóa mục đang chọn (Del)">🗑 Xóa</button>
                  {deletedSegCount > 0 && (
                    <button type="button" className="cc-btn" style={{ color: "#fde047" }} onClick={() => commitProject((p) => ({ ...p, segments: p.segments.map((s) => ({ ...s, deleted: false })) }))}>
                      ↺ Khôi phục ({deletedSegCount})
                    </button>
                  )}
                </div>

                <div style={{ display: "flex", alignItems: "center", gap: "6px", flexShrink: 0 }}>
                  <button type="button" className={`cc-btn ${magnetSnap ? "active" : ""}`} onClick={() => setMagnetSnap((v) => !v)} title="Nam châm tự hít mép clip & kim phát">
                    🧲 Hít
                  </button>
                  {showTimeline && (
                    <>
                      <button type="button" className="cc-btn" style={{ padding: "0 6px" }} onClick={() => setTimelineZoom((z) => Math.max(1, Number((z - 0.4).toFixed(1))))}>−</button>
                      <input type="range" min="1" max="5" step="0.2" value={timelineZoom} onChange={(e) => setTimelineZoom(Number(e.target.value))} style={{ width: "78px", margin: 0 }} />
                      <button type="button" className="cc-btn" style={{ padding: "0 6px" }} onClick={() => setTimelineZoom((z) => Math.min(5, Number((z + 0.4).toFixed(1))))}>+</button>
                      <button type="button" className="cc-btn" style={{ fontSize: "10.5px" }} onClick={() => setTimelineZoom(1.0)} title="Vừa khung timeline">Vừa</button>
                    </>
                  )}
                  <button type="button" className="cc-btn" style={{ fontSize: "10.5px" }} onClick={() => setShowTimeline((v) => !v)}>
                    {showTimeline ? "▾ Thu gọn" : "▴ Mở Timeline"}
                  </button>
                </div>
              </div>

              {/* Multi-Track CapCut Canvas: Overlays ABOVE Main Video, Audio BELOW Main Video */}
              {showTimeline && (
                <div className="cc-scroll" style={{ flex: 1, minHeight: 0, overflowY: "auto", overflowX: "hidden", display: "grid", gridTemplateColumns: "126px minmax(0, 1fr)" }}>
                  {/* Left Track Header Column (exact matching row heights: 24 + 34 + 32 + 52 + 34 + 30 = 206px) */}
                  <div style={{ borderRight: "1px solid rgb(255 255 255 / 8%)", background: "#141419", display: "flex", flexDirection: "column", fontSize: "11px", userSelect: "none" }}>
                    <div style={{ height: "24px", padding: "0 10px", display: "flex", alignItems: "center", borderBottom: "1px solid rgb(255 255 255 / 6%)", fontSize: "9.5px", fontWeight: 700, letterSpacing: "0.05em", color: "#64748b", flexShrink: 0 }}>
                      TIMELINE
                    </div>
                    <div style={{ height: "34px", padding: "0 10px", display: "flex", alignItems: "center", gap: "7px", borderBottom: "1px solid rgb(255 255 255 / 5%)", color: "#fef08a", fontWeight: 600, whiteSpace: "nowrap", flexShrink: 0 }}>
                      <span style={{ width: "6px", height: "6px", borderRadius: "999px", background: "#facc15" }} />
                      <span>Văn bản ({project.texts.length})</span>
                    </div>
                    <div style={{ height: "32px", padding: "0 10px", display: "flex", alignItems: "center", gap: "7px", borderBottom: "1px solid rgb(255 255 255 / 5%)", color: "#e9d5ff", fontWeight: 600, whiteSpace: "nowrap", flexShrink: 0 }}>
                      <span style={{ width: "6px", height: "6px", borderRadius: "999px", background: "#c084fc" }} />
                      <span>Che/Nhãn ({project.blurs.length + project.stickers.length})</span>
                    </div>
                    <div style={{ height: "52px", padding: "0 10px", display: "flex", alignItems: "center", gap: "7px", borderBottom: "1px solid rgb(255 255 255 / 7%)", background: "rgba(0,196,204,0.05)", color: "#a5f3fc", fontWeight: 700, whiteSpace: "nowrap", flexShrink: 0 }}>
                      <span style={{ width: "7px", height: "7px", borderRadius: "999px", background: "#00c4cc" }} />
                      <span>Video ({activeSegments.length})</span>
                    </div>
                    <div style={{ height: "34px", padding: "0 10px", display: "flex", alignItems: "center", gap: "7px", borderBottom: "1px solid rgb(255 255 255 / 5%)", color: "#5eead4", fontWeight: 600, whiteSpace: "nowrap", flexShrink: 0 }}>
                      <span style={{ width: "6px", height: "6px", borderRadius: "999px", background: "#14b8a6" }} />
                      <span>Âm thanh gốc</span>
                    </div>
                    <div style={{ height: "30px", padding: "0 10px", display: "flex", alignItems: "center", gap: "7px", color: "#86efac", fontWeight: 600, whiteSpace: "nowrap", flexShrink: 0 }}>
                      <span style={{ width: "6px", height: "6px", borderRadius: "999px", background: "#22c55e" }} />
                      <span>Nhạc nền</span>
                    </div>
                  </div>

                  {/* Right Scrollable Track Lanes */}
                  <div className="cc-scroll" style={{ overflowX: "auto", overflowY: "hidden", position: "relative" }}>
                    <div
                      ref={timelineRef}
                      style={{ position: "relative", width: `${Math.max(100, Math.round(timelineZoom * 100))}%`, minWidth: "100%", height: "206px", userSelect: "none" }}
                    >
                      {/* RULER (24px) */}
                      <div
                        onPointerDown={(e) => {
                          const rect = e.currentTarget.getBoundingClientRect();
                          const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
                          seekOutputTime(ratio * totalDur);
                        }}
                        style={{ height: "24px", borderBottom: "1px solid rgb(255 255 255 / 8%)", position: "relative", cursor: "pointer", background: "#0e0e12" }}
                      >
                        {Array.from({ length: 9 }, (_, idx) => {
                          const pct = idx * 12.5;
                          const t = (totalDur * idx) / 8;
                          return (
                            <span
                              key={idx}
                              style={{
                                position: "absolute",
                                left: `${pct}%`,
                                top: "4px",
                                transform: idx === 8 ? "translateX(-100%)" : "none",
                                fontSize: "10px",
                                color: "#64748b",
                                paddingLeft: idx === 0 ? "10px" : "4px",
                                paddingRight: idx === 8 ? "6px" : 0,
                                borderLeft: idx === 0 ? "none" : "1px solid rgb(255 255 255 / 12%)",
                                fontVariantNumeric: "tabular-nums",
                                whiteSpace: "nowrap",
                              }}
                            >
                              {fmtTime(t)}
                            </span>
                          );
                        })}
                      </div>

                      {/* OVERLAY TRACK 1: TEXT / SUBTITLES (34px) */}
                      <div
                        style={{ height: "34px", borderBottom: "1px solid rgb(255 255 255 / 5%)", position: "relative", display: "flex", alignItems: "center" }}
                        onDoubleClick={() => addTextOverlay(null)}
                      >
                        {project.texts.length === 0 && (
                          <span style={{ paddingLeft: "10px", fontSize: "10.5px", color: "#475569", pointerEvents: "none" }}>
                            Nhấp đúp hoặc chọn mẫu ở tab “Chữ” để chèn văn bản / phụ đề
                          </span>
                        )}
                        {project.texts.map((txt) => {
                          const isSel = selected.type === "text" && selected.id === txt.id;
                          const leftPct = (txt.start / totalDur) * 100;
                          const widthPct = Math.max(1.2, ((txt.end - txt.start) / totalDur) * 100);
                          return (
                            <div
                              key={txt.id}
                              onPointerDown={(e) => {
                                e.stopPropagation();
                                setSelected({ type: "text", id: txt.id });
                                setShowInspector(true);
                                seekOutputTime(txt.start);
                                dragTimelineRef.current = { trackType: "text", mode: "move", id: txt.id, startX: e.clientX, origStart: txt.start, origEnd: txt.end };
                              }}
                              style={{
                                position: "absolute",
                                left: `${leftPct}%`,
                                width: `${widthPct}%`,
                                top: "4px",
                                height: "26px",
                                borderRadius: "5px",
                                background: isSel ? "rgba(250,204,21,0.34)" : "rgba(234,179,8,0.22)",
                                border: isSel ? "1.5px solid #facc15" : "1px solid rgba(250,204,21,0.45)",
                                padding: "0 8px",
                                display: "flex",
                                alignItems: "center",
                                fontSize: "10.5px",
                                color: "#fef08a",
                                overflow: "hidden",
                                cursor: "grab",
                              }}
                            >
                              <div onPointerDown={(e) => { e.stopPropagation(); dragTimelineRef.current = { trackType: "text", mode: "left", id: txt.id, startX: e.clientX, origStart: txt.start, origEnd: txt.end }; }} style={{ position: "absolute", left: 0, top: 0, bottom: 0, width: "6px", cursor: "ew-resize", background: isSel ? "#facc15" : "transparent" }} />
                              <span style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{txt.text}</span>
                              <div onPointerDown={(e) => { e.stopPropagation(); dragTimelineRef.current = { trackType: "text", mode: "right", id: txt.id, startX: e.clientX, origStart: txt.start, origEnd: txt.end }; }} style={{ position: "absolute", right: 0, top: 0, bottom: 0, width: "6px", cursor: "ew-resize", background: isSel ? "#facc15" : "transparent" }} />
                            </div>
                          );
                        })}
                      </div>

                      {/* OVERLAY TRACK 2: BLUR / MOSAIC & STICKERS (32px) */}
                      <div
                        style={{ height: "32px", borderBottom: "1px solid rgb(255 255 255 / 5%)", position: "relative", display: "flex", alignItems: "center" }}
                        onDoubleClick={() => addBlurRegion("blur")}
                      >
                        {project.blurs.length + project.stickers.length === 0 && (
                          <span style={{ paddingLeft: "10px", fontSize: "10.5px", color: "#475569", pointerEvents: "none" }}>
                            Nhấp đúp để thêm vùng làm mờ hoặc chọn Nhãn dán / Hiệu ứng bên trái
                          </span>
                        )}
                        {[
                          ...project.blurs.map((b) => ({ ...b, _t: "blur", _label: b.kind === "solid" ? "Che đen" : b.kind === "mosaic" ? "Mosaic" : "Làm mờ" })),
                          ...project.stickers.map((s) => ({ ...s, _t: "sticker", _label: s.name || "Logo" })),
                        ].map((ov) => {
                          const isSel = selected.type === ov._t && selected.id === ov.id;
                          const leftPct = (ov.start / totalDur) * 100;
                          const widthPct = Math.max(1.5, ((ov.end - ov.start) / totalDur) * 100);
                          return (
                            <div
                              key={ov.id}
                              onPointerDown={(e) => {
                                e.stopPropagation();
                                setSelected({ type: ov._t, id: ov.id });
                                setShowInspector(true);
                                seekOutputTime(ov.start);
                                dragTimelineRef.current = { trackType: ov._t, mode: "move", id: ov.id, startX: e.clientX, origStart: ov.start, origEnd: ov.end };
                              }}
                              style={{
                                position: "absolute",
                                left: `${leftPct}%`,
                                width: `${widthPct}%`,
                                top: "4px",
                                height: "24px",
                                borderRadius: "5px",
                                background: ov._t === "blur" ? "rgba(168,85,247,0.28)" : "rgba(56,189,248,0.28)",
                                border: isSel ? "1.5px solid #00c4cc" : "1px solid rgba(192,132,252,0.5)",
                                padding: "0 8px",
                                display: "flex",
                                alignItems: "center",
                                fontSize: "10.5px",
                                color: "#f3e8ff",
                                overflow: "hidden",
                                cursor: "grab",
                              }}
                            >
                              <div onPointerDown={(e) => { e.stopPropagation(); dragTimelineRef.current = { trackType: ov._t, mode: "left", id: ov.id, startX: e.clientX, origStart: ov.start, origEnd: ov.end }; }} style={{ position: "absolute", left: 0, top: 0, bottom: 0, width: "6px", cursor: "ew-resize" }} />
                              <span style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{ov._label}</span>
                              <div onPointerDown={(e) => { e.stopPropagation(); dragTimelineRef.current = { trackType: ov._t, mode: "right", id: ov.id, startX: e.clientX, origStart: ov.start, origEnd: ov.end }; }} style={{ position: "absolute", right: 0, top: 0, bottom: 0, width: "6px", cursor: "ew-resize" }} />
                            </div>
                          );
                        })}
                      </div>

                      {/* MAIN MAGNETIC TRACK: VIDEO SEGMENTS (52px — CapCut centerpiece!) */}
                      <div style={{ height: "52px", borderBottom: "1px solid rgb(255 255 255 / 7%)", background: "rgba(0,196,204,0.03)", position: "relative", display: "flex", alignItems: "center", padding: "5px 4px", gap: "3px" }}>
                        {activeSegments.map((seg, idx) => {
                          const isSel = selected.type === "segment" && selected.id === seg.id;
                          const widthPct = (seg.outDur / totalDur) * 100;
                          return (
                            <div
                              key={seg.id}
                              onClick={() => {
                                setSelected({ type: "segment", id: seg.id });
                                setShowInspector(true);
                                seekOutputTime(seg.outStart);
                              }}
                              style={{
                                width: `${widthPct}%`,
                                height: "42px",
                                borderRadius: "6px",
                                background: isSel
                                  ? "linear-gradient(180deg, rgba(0,196,204,0.34) 0%, rgba(14,116,144,0.42) 100%)"
                                  : "linear-gradient(180deg, rgba(51,65,85,0.62) 0%, rgba(30,41,59,0.78) 100%)",
                                border: isSel ? "2px solid #00c4cc" : "1px solid rgba(148,163,184,0.32)",
                                padding: "0 10px",
                                display: "flex",
                                alignItems: "center",
                                justifyContent: "space-between",
                                fontSize: "11.5px",
                                color: "#f8fafc",
                                cursor: "pointer",
                                overflow: "hidden",
                                position: "relative",
                              }}
                            >
                              <div style={{ display: "flex", flexDirection: "column", minWidth: 0 }}>
                                <span style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", fontWeight: 700 }}>
                                  Đoạn {idx + 1} · {fmtTime(seg.start)}–{fmtTime(seg.end)}
                                </span>
                                <span style={{ fontSize: "9.5px", color: isSel ? "#a5f3fc" : "#94a3b8" }}>
                                  {((seg.end - seg.start) / seg.speed).toFixed(1)}s{Math.abs(seg.speed - 1) > 0.01 ? ` · Tốc độ ${seg.speed.toFixed(2)}x` : ""}
                                </span>
                              </div>
                              {Math.abs(seg.speed - 1) > 0.01 && (
                                <span style={{ padding: "2px 6px", borderRadius: "4px", background: "rgba(0,0,0,0.48)", color: "#fde047", fontSize: "10px", fontWeight: 700, flexShrink: 0 }}>
                                  {seg.speed.toFixed(2)}x
                                </span>
                              )}
                            </div>
                          );
                        })}
                      </div>

                      {/* AUDIO TRACK 1: ORIGINAL AUDIO (34px, CapCut teal waveform style) */}
                      <div
                        style={{ height: "34px", borderBottom: "1px solid rgb(255 255 255 / 5%)", position: "relative", display: "flex", alignItems: "center", padding: "0 4px" }}
                        onClick={() => { setSelected({ type: "segment", id: activeSegments[0]?.id || "" }); setInspectorTab("audio"); setShowInspector(true); }}
                      >
                        <div
                          style={{
                            flex: 1,
                            height: "24px",
                            borderRadius: "5px",
                            background: project.audio.muted
                              ? "rgba(148,163,184,0.12)"
                              : "repeating-linear-gradient(90deg, rgba(20,184,166,0.28) 0px, rgba(20,184,166,0.28) 2px, rgba(13,148,136,0.14) 2px, rgba(13,148,136,0.14) 6px)",
                            border: `1px solid ${project.audio.muted ? "rgba(148,163,184,0.25)" : "rgba(45,212,191,0.45)"}`,
                            padding: "0 10px",
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            fontSize: "10.5px",
                            color: project.audio.muted ? "#94a3b8" : "#99f6e4",
                            cursor: "pointer",
                            whiteSpace: "nowrap",
                            overflow: "hidden",
                          }}
                        >
                          <span>{project.audio.muted ? "🔇 Âm thanh gốc đã tắt" : `🔊 Âm thanh gốc (${Math.round(project.audio.original_volume * 100)}%)`}</span>
                          <span style={{ fontSize: "10px", opacity: 0.8 }}>{fmtTime(totalDur)}</span>
                        </div>
                      </div>

                      {/* AUDIO TRACK 2: BGM MUSIC TRACK (30px) */}
                      <div
                        style={{ height: "30px", position: "relative", display: "flex", alignItems: "center", padding: "0 4px" }}
                        onClick={() => { setShowAssets(true); setAssetTab("audio"); setInspectorTab("audio"); setShowInspector(true); }}
                      >
                        {project.bgm.enabled && (project.bgm.preset || project.bgm.custom_name) ? (
                          <div style={{ flex: 1, height: "22px", borderRadius: "5px", background: "rgba(34,197,94,0.2)", border: "1px solid rgba(74,222,128,0.45)", padding: "0 10px", display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: "10.5px", color: "#bbf7d0", cursor: "pointer", whiteSpace: "nowrap", overflow: "hidden" }}>
                            <span>♪ Nhạc nền: {project.bgm.custom_name || project.bgm.preset} ({Math.round(project.bgm.volume * 100)}%)</span>
                            <span>{project.bgm.loop ? "Lặp toàn video" : "1 lần"}</span>
                          </div>
                        ) : (
                          <span style={{ paddingLeft: "8px", fontSize: "10.5px", color: "#475569", cursor: "pointer" }}>
                            + Bấm để chọn nhạc nền hoặc tải MP3 từ máy
                          </span>
                        )}
                      </div>

                      {/* CAPCUT WHITE/CYAN PLAYHEAD LINE */}
                      <div
                        style={{
                          position: "absolute",
                          top: 0,
                          bottom: 0,
                          left: `${Math.max(0, Math.min(100, (playhead / totalDur) * 100))}%`,
                          width: "2px",
                          background: "#ffffff",
                          boxShadow: "0 0 6px rgba(0,196,204,0.7)",
                          pointerEvents: "none",
                          zIndex: 15,
                        }}
                      >
                        <div style={{ position: "absolute", top: 0, left: "-5px", width: "12px", height: "10px", borderRadius: "2px 2px 6px 6px", background: "#00c4cc" }} />
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </section>
          </>
        )}
      </div>
    </div>
  );

  return createPortal(modalNode, document.body);
}

export function CapCutEditorHost({ client }) {
  const [target, setTarget] = useState(null);

  useEffect(() => {
    const onOpen = (event) => {
      const detail = event?.detail;
      if (detail?.video_id) {
        setTarget(detail);
      }
    };
    window.addEventListener(CAPCUT_EDITOR_EVENT, onOpen);
    return () => window.removeEventListener(CAPCUT_EDITOR_EVENT, onOpen);
  }, []);

  if (!target || !client) return null;
  return (
    <CapCutManualEditor
      client={client}
      item={target}
      onClose={() => setTarget(null)}
    />
  );
}
