"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

export const CAPCUT_EDITOR_EVENT = "reupai:open-capcut-editor";

export function openCapCutManualEditor(item) {
  if (typeof window === "undefined" || !item?.video_id) return;
  window.dispatchEvent(new CustomEvent(CAPCUT_EDITOR_EVENT, { detail: item }));
}

const COLOR_PRESETS = [
  { key: "none", label: "Gốc", css: "", swatch: "linear-gradient(135deg,#27272a,#18181b)" },
  { key: "cinematic", label: "Điện ảnh", css: "contrast(1.14) saturate(0.92) brightness(0.98)", swatch: "linear-gradient(135deg,#3f3f46,#18181b)" },
  { key: "warm", label: "Ấm áp", css: "sepia(0.18) saturate(1.18) brightness(1.02)", swatch: "linear-gradient(135deg,#52525b,#27272a)" },
  { key: "cool", label: "Lạnh", css: "hue-rotate(-12deg) saturate(1.08) contrast(1.05)", swatch: "linear-gradient(135deg,#3f3f46,#09090b)" },
  { key: "vivid", label: "Rực rỡ", css: "contrast(1.15) saturate(1.38) brightness(1.03)", swatch: "linear-gradient(135deg,#71717a,#27272a)" },
  { key: "bw", label: "Đen trắng", css: "grayscale(1) contrast(1.18)", swatch: "linear-gradient(135deg,#e4e4e7,#09090b)" },
  { key: "vintage", label: "Hoài cổ", css: "sepia(0.55) contrast(0.95) brightness(1.03)", swatch: "linear-gradient(135deg,#52525b,#18181b)" },
  { key: "anime", label: "Nét HD", css: "contrast(1.12) saturate(1.28)", swatch: "linear-gradient(135deg,#a1a1aa,#18181b)" },
];

const TEXT_PRESETS = [
  { label: "Trắng viền đen", sample: "Phụ đề", color: "#ffffff", outline_color: "#000000", outline_width: 3, bg_color: "#000000", bg_opacity: 0, bold: true },
  { label: "Vàng nổi bật", sample: "Nổi bật", color: "#fde047", outline_color: "#000000", outline_width: 3.5, bg_color: "#000000", bg_opacity: 0, bold: true },
  { label: "Hộp đen", sample: "Hộp đen", color: "#ffffff", outline_color: "#000000", outline_width: 0, bg_color: "#000000", bg_opacity: 0.78, bold: true },
  { label: "Hộp trắng", sample: "Tối giản", color: "#09090b", outline_color: "#ffffff", outline_width: 0, bg_color: "#ffffff", bg_opacity: 0.94, bold: true },
  { label: "Tin tức", sample: "TIN NÓNG", color: "#111111", outline_color: "#fde047", outline_width: 0, bg_color: "#facc15", bg_opacity: 0.95, bold: true },
  { label: "Nhấn đỏ", sample: "XEM NGAY", color: "#ffffff", outline_color: "#000000", outline_width: 0, bg_color: "#dc2626", bg_opacity: 0.92, bold: true },
];

const QUICK_STICKERS = [
  { key: "hot", label: "HOT", bg: "#18181b", border: "#ffffff", color: "#ffffff" },
  { key: "like", label: "LIKE", bg: "#ffffff", border: "#d4d4d8", color: "#09090b" },
  { key: "sub", label: "ĐĂNG KÝ", bg: "#18181b", border: "#a1a1aa", color: "#ffffff" },
  { key: "part1", label: "PHẦN 1", bg: "#09090b", border: "#ffffff", color: "#ffffff" },
  { key: "warn", label: "CHÚ Ý", bg: "#ffffff", border: "#27272a", color: "#09090b" },
  { key: "top1", label: "TOP 1", bg: "#27272a", border: "#e4e4e7", color: "#ffffff" },
];

const ASPECT_OPTIONS = [
  { key: "original", label: "Gốc" },
  { key: "16:9", label: "16:9" },
  { key: "9:16", label: "9:16" },
  { key: "1:1", label: "1:1" },
  { key: "4:5", label: "4:5" },
];

const TRANSITION_PRESETS = [
  { key: "none", label: "Không chuyển cảnh", fadeIn: 0, fadeOut: 0, audioFade: 0 },
  { key: "quick", label: "Mờ nhanh (0.4s)", fadeIn: 0.4, fadeOut: 0.4, audioFade: 0.3 },
  { key: "cinema", label: "Mờ điện ảnh (1.0s)", fadeIn: 1.0, fadeOut: 1.0, audioFade: 0.8 },
  { key: "outro", label: "Mờ cuối video (1.2s)", fadeIn: 0, fadeOut: 1.2, audioFade: 1.0 },
];

function makeStickerPngDataUrl(spec) {
  if (typeof document === "undefined") return "";
  const canvas = document.createElement("canvas");
  canvas.width = 360;
  canvas.height = 120;
  const ctx = canvas.getContext("2d");
  if (!ctx) return "";
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const r = 24;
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
  ctx.lineWidth = 5;
  ctx.strokeStyle = spec.border;
  ctx.stroke();
  ctx.fillStyle = spec.color;
  ctx.font = "800 44px 'Segoe UI', Inter, Arial, sans-serif";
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
  const m = Math.floor(s / 60);
  const whole = Math.floor(s % 60);
  const tenth = Math.floor((s - Math.floor(s)) * 10);
  return `${String(m).padStart(2, "0")}:${String(whole).padStart(2, "0")}.${tenth}`;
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
    active.push({ ...seg, speed: sp, outStart: cursor, outEnd: cursor + outDur, outDur });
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

  const [assetTab, setAssetTab] = useState("media"); // media | audio | text | sticker | effect | filter
  const [inspectorTab, setInspectorTab] = useState("video"); // video | audio | speed | adjust
  const [selected, setSelected] = useState({ type: "segment", id: "seg_init" });
  const [playhead, setPlayhead] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [timelineZoom, setTimelineZoom] = useState(1.0);
  const [magnetSnap, setMagnetSnap] = useState(true);
  const [previewScale, setPreviewScale] = useState(84);
  const [showGrid, setShowGrid] = useState(false);

  const [viewMode, setViewMode] = useState("windowed"); // windowed | fullscreen | minimized
  const [showTimeline, setShowTimeline] = useState(true);
  const [timelineHeight, setTimelineHeight] = useState(278);
  const [showExportSettings, setShowExportSettings] = useState(false);
  const [selectedSrtIdx, setSelectedSrtIdx] = useState(null);
  const [srtCues, setSrtCues] = useState([]);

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
        const rawSubs = Array.isArray(res.subtitles) ? res.subtitles : [];
        setSrtCues(rawSubs);
        setSelectedSrtIdx(null);
        // Auto-load subtitles onto the editable Văn bản track when editing raw source
        if (startWithSource && rawSubs.length > 0) {
          initial.texts = rawSubs.slice(0, 250).map((s, idx) => ({
            id: `sub_${idx}_${Date.now().toString(36).slice(-3)}`,
            text: s.text,
            start: Math.max(0, Math.min(dur, Number(s.start || 0))),
            end: Math.max(0.2, Math.min(dur, Number(s.end || 1))),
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
        }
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
        if (alive) setError(err?.message || "Không tải được dữ liệu video vào Studio.");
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
      const shouldAutoSub = nextUseSource && srtCues.length > 0 && project.texts.length === 0;
      const autoTexts = shouldAutoSub
        ? srtCues.slice(0, 250).map((s, idx) => ({
            id: `sub_${idx}_${Date.now().toString(36).slice(-3)}`,
            text: s.text,
            start: Math.max(0, Math.min(dur, Number(s.start || 0))),
            end: Math.max(0.2, Math.min(dur, Number(s.end || 1))),
            x: 50,
            y: 84,
            font_size: 38,
            color: "#ffffff",
            outline_color: "#000000",
            outline_width: 3,
            bg_color: "#000000",
            bg_opacity: 0,
            bold: true,
          }))
        : null;
      commitProject((prev) => ({
        ...prev,
        segments: [{ id: segId, start: 0, end: dur, speed: 1.0, deleted: false }],
        ...(autoTexts ? { texts: autoTexts } : {}),
      }));
      setSelected({ type: "segment", id: segId });
      setNotice(nextUseSource ? (shouldAutoSub ? `Đã chuyển sang Video gốc & nạp ${autoTexts.length} sub để chỉnh.` : "Đang chỉnh Video gốc.") : "Đang chỉnh Thành phẩm AI.");
    } catch (err) {
      setError(err?.message || "Không đổi được nguồn xem trước.");
    }
  };

  const timelineMap = useMemo(() => computeTimelineMap(project.segments), [project.segments]);
  const totalDur = timelineMap.totalDuration;
  const activeSegments = timelineMap.active;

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

  useEffect(() => {
    const vid = videoRef.current;
    if (!vid) return;
    vid.muted = Boolean(project.audio?.muted);
    vid.volume = Math.max(0, Math.min(1, Number(project.audio?.original_volume ?? 1)));
  }, [project.audio?.muted, project.audio?.original_volume, videoUrl]);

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

  const splitAtPlayhead = useCallback(() => {
    const { seg, srcTime } = outputToSourceTime(playhead, activeSegments);
    if (!seg) return;
    if (srcTime - seg.start < 0.2 || seg.end - srcTime < 0.2) {
      setNotice("Đưa kim phát vào giữa đoạn (cách mép ít nhất 0.2s) để tách.");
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
  }, [activeSegments, commitProject, playhead]);

  const trimLeftAtPlayhead = useCallback(() => {
    const { seg, srcTime } = outputToSourceTime(playhead, activeSegments);
    if (!seg) return;
    if (srcTime - seg.start < 0.15 || seg.end - srcTime < 0.25) return;
    commitProject((prev) => ({
      ...prev,
      segments: prev.segments.map((s) => (s.id === seg.id ? { ...s, start: Number(srcTime.toFixed(2)) } : s)),
    }));
    seekOutputTime(seg.outStart);
  }, [activeSegments, commitProject, playhead, seekOutputTime]);

  const trimRightAtPlayhead = useCallback(() => {
    const { seg, srcTime } = outputToSourceTime(playhead, activeSegments);
    if (!seg) return;
    if (srcTime - seg.start < 0.25 || seg.end - srcTime < 0.15) return;
    commitProject((prev) => ({
      ...prev,
      segments: prev.segments.map((s) => (s.id === seg.id ? { ...s, end: Number(srcTime.toFixed(2)) } : s)),
    }));
  }, [activeSegments, commitProject, playhead]);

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
          if (s.id === target.id) nextSegs.push({ ...s, id: newId });
        }
        return { ...prev, segments: nextSegs };
      });
      setSelected({ type: "segment", id: newId });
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

  const addTextOverlay = useCallback((preset = null) => {
    const id = `txt_${Date.now().toString(36)}`;
    const start = Number(Math.max(0, playhead).toFixed(2));
    const end = Number(Math.min(totalDur, start + Math.min(3.5, Math.max(1.2, totalDur - start))).toFixed(2));
    const base = preset || TEXT_PRESETS[0];
    const itemText = {
      id,
      text: preset?.sample || "Nhập chữ mới",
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
  }, [commitProject, playhead, totalDur]);

  const loadAiSubtitlesToTrack = () => {
    const subs = inspectData?.subtitles || [];
    if (!subs.length) return;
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
    setNotice(`Đã nạp ${mapped.length} câu phụ đề vào Track Văn bản.`);
  };

  const addBlurRegion = useCallback((kind = "blur") => {
    const id = `blur_${Date.now().toString(36)}`;
    const start = Number(Math.max(0, playhead).toFixed(2));
    const end = Number(Math.min(totalDur, start + Math.min(5, Math.max(1.5, totalDur - start))).toFixed(2));
    const br = { id, x: 15, y: 76, w: 70, h: 14, start, end: Math.max(start + 0.5, end), kind, strength: 14 };
    commitProject((prev) => ({ ...prev, blurs: [...prev.blurs, br] }));
    setSelected({ type: "blur", id });
  }, [commitProject, playhead, totalDur]);

  const addQuickSticker = useCallback((spec) => {
    const dataUrl = makeStickerPngDataUrl(spec);
    if (!dataUrl) return;
    const id = `stk_${Date.now().toString(36)}`;
    const start = Number(Math.max(0, playhead).toFixed(2));
    const end = Number(Math.min(totalDur, start + Math.min(4, Math.max(1.5, totalDur - start))).toFixed(2));
    const sticker = { id, name: spec.label, data_url: dataUrl, x: 80, y: 18, w: 20, opacity: 1.0, start, end: Math.max(start + 0.5, end) };
    commitProject((prev) => ({ ...prev, stickers: [...prev.stickers, sticker] }));
    setSelected({ type: "sticker", id });
  }, [commitProject, playhead, totalDur]);

  const handleStickerUpload = (event) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const id = `stk_${Date.now().toString(36)}`;
      const sticker = { id, name: file.name, data_url: String(reader.result || ""), x: 84, y: 14, w: 16, opacity: 0.95, start: 0, end: Number(totalDur.toFixed(2)) };
      commitProject((prev) => ({ ...prev, stickers: [...prev.stickers, sticker] }));
      setSelected({ type: "sticker", id });
    };
    reader.readAsDataURL(file);
  };

  const handleBgmUpload = (event) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      commitProject((prev) => ({
        ...prev,
        bgm: { ...prev.bgm, enabled: true, preset: "", custom_name: file.name, data_url: String(reader.result || "") },
      }));
      setInspectorTab("audio");
      setNotice(`Đã nạp nhạc nền “${file.name}”.`);
    };
    reader.readAsDataURL(file);
  };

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
      if (event.code === "Space") { event.preventDefault(); togglePlay(); }
      else if (event.key.toLowerCase() === "s") { event.preventDefault(); splitAtPlayhead(); }
      else if (event.key.toLowerCase() === "q") { event.preventDefault(); trimLeftAtPlayhead(); }
      else if (event.key.toLowerCase() === "w") { event.preventDefault(); trimRightAtPlayhead(); }
      else if (event.key === "Delete" || event.key === "Backspace") { event.preventDefault(); deleteSelected(); }
      else if (event.key === "ArrowLeft") { event.preventDefault(); seekOutputTime(playhead - 0.5); }
      else if (event.key === "ArrowRight") { event.preventDefault(); seekOutputTime(playhead + 0.5); }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKey);
    };
  }, [deleteSelected, onClose, playhead, redo, rendering, seekOutputTime, showExportSettings, splitAtPlayhead, togglePlay, trimLeftAtPlayhead, trimRightAtPlayhead, undo, viewMode]);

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
        return { ...prev, texts: prev.texts.map((t) => (t.id === drag.id ? { ...t, x: Math.max(5, Math.min(95, Number((drag.origX + dxPct).toFixed(1)))), y: Math.max(5, Math.min(95, Number((drag.origY + dyPct).toFixed(1)))) } : t)) };
      }
      if (drag.kind === "sticker") {
        return { ...prev, stickers: prev.stickers.map((s) => (s.id === drag.id ? { ...s, x: Math.max(5, Math.min(95, Number((drag.origX + dxPct).toFixed(1)))), y: Math.max(5, Math.min(95, Number((drag.origY + dyPct).toFixed(1)))) } : s)) };
      }
      if (drag.kind === "blur-move") {
        return { ...prev, blurs: prev.blurs.map((b) => (b.id === drag.id ? { ...b, x: Math.max(0, Math.min(100 - b.w, Number((drag.origX + dxPct).toFixed(1)))), y: Math.max(0, Math.min(100 - b.h, Number((drag.origY + dyPct).toFixed(1)))) } : b)) };
      }
      if (drag.kind === "blur-resize") {
        return { ...prev, blurs: prev.blurs.map((b) => (b.id === drag.id ? { ...b, w: Math.max(4, Math.min(100 - b.x, Number((drag.origW + dxPct).toFixed(1)))), h: Math.max(4, Math.min(100 - b.y, Number((drag.origH + dyPct).toFixed(1)))) } : b)) };
      }
      return prev;
    });
  };

  const onTimelinePointerMove = (event) => {
    const drag = dragTimelineRef.current;
    const track = timelineRef.current;
    if (!drag || !track) return;
    const rect = track.getBoundingClientRect();
    if (!rect.width) return;

    // 1. Smooth playhead scrubbing across the entire timeline
    if (drag.trackType === "playhead") {
      const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
      seekOutputTime(ratio * totalDur);
      return;
    }

    const deltaSec = ((event.clientX - drag.startX) / rect.width) * totalDur;

    // 2. Direct left/right trim handles on Video segments
    if (drag.trackType === "segment") {
      const srcDelta = deltaSec * (drag.origSpeed || 1);
      setProject((prev) => ({
        ...prev,
        segments: prev.segments.map((seg) => {
          if (seg.id !== drag.id) return seg;
          if (drag.mode === "left") {
            const ns = Math.max(0, Math.min(drag.origEnd - 0.3, drag.origStart + srcDelta));
            return { ...seg, start: Number(ns.toFixed(2)) };
          }
          if (drag.mode === "right") {
            const maxEnd = drag.maxEnd || (drag.origEnd + 60);
            const ne = Math.max(drag.origStart + 0.3, Math.min(maxEnd, drag.origEnd + srcDelta));
            return { ...seg, end: Number(ne.toFixed(2)) };
          }
          return seg;
        }),
      }));
      return;
    }

    // 3. Text / Blur / Sticker move & edge resize with magnetic snap
    const snapPoints = magnetSnap ? [0, playhead, totalDur, ...activeSegments.flatMap((s) => [s.outStart, s.outEnd])] : [];
    const snapThreshold = Math.max(0.12, totalDur * 0.012);
    const snapTime = (val) => {
      for (const sp of snapPoints) if (Math.abs(val - sp) <= snapThreshold) return sp;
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
            const ns = Math.max(0, Math.min(totalDur - dur, snapTime(Math.max(0, Math.min(totalDur - dur, drag.origStart + deltaSec)))));
            return { ...entry, start: Number(ns.toFixed(2)), end: Number((ns + dur).toFixed(2)) };
          }
          if (drag.mode === "left") {
            const ns = Math.max(0, Math.min(drag.origEnd - 0.2, snapTime(Math.max(0, Math.min(drag.origEnd - 0.2, drag.origStart + deltaSec)))));
            return { ...entry, start: Number(ns.toFixed(2)) };
          }
          if (drag.mode === "right") {
            const ne = Math.max(drag.origStart + 0.2, Math.min(totalDur, snapTime(Math.max(drag.origStart + 0.2, Math.min(totalDur, drag.origEnd + deltaSec)))));
            return { ...entry, end: Number(ne.toFixed(2)) };
          }
          return entry;
        }),
      };
    });
  };

  const onSplitPointerMove = (event) => {
    const split = dragSplitRef.current;
    if (!split) return;
    setTimelineHeight(Math.max(180, Math.min(440, split.startHeight + (split.startY - event.clientY))));
  };

  const onAnyPointerUp = () => {
    dragCanvasRef.current = null;
    dragTimelineRef.current = null;
    dragSplitRef.current = null;
  };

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
            setNotice(st.replaced_output ? "Xuất xong và đã cập nhật vào Thành phẩm." : "Xuất MP4 hoàn tất.");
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
          setError(pollErr?.message || "Mất kết nối khi theo dõi xuất video.");
        }
      }, 1000);
    } catch (err) {
      setRendering(false);
      setError(err?.message || "Không thể khởi động xuất FFmpeg.");
    }
  };

  const downloadRendered = async () => {
    if (!client || !renderTask?.download_url) return;
    try {
      await client.downloadFile(renderTask.download_url, `${item.video_id}_manual_edit.mp4`);
    } catch (err) {
      setError(err?.message || "Không tải được file MP4.");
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
    commitProject((prev) => ({ ...prev, texts: prev.texts.map((t) => (t.id === selectedText.id ? { ...t, ...patch } : t)) }));
  };
  const updateSelectedBlur = (patch) => {
    if (!selectedBlur) return;
    commitProject((prev) => ({ ...prev, blurs: prev.blurs.map((b) => (b.id === selectedBlur.id ? { ...b, ...patch } : b)) }));
  };
  const updateSelectedSticker = (patch) => {
    if (!selectedSticker) return;
    commitProject((prev) => ({ ...prev, stickers: prev.stickers.map((s) => (s.id === selectedSticker.id ? { ...s, ...patch } : s)) }));
  };

  // Artistic diagonal asymmetric corners matching ReupAI brand (e.g. 9px 2px 9px 2px)
  const pill = (active) => ({
    padding: "4px 10px",
    borderRadius: "9px 2px 9px 2px",
    border: `1px solid ${active ? "#ffffff" : "rgba(255,255,255,0.13)"}`,
    background: active ? "#ffffff" : "rgba(255,255,255,0.04)",
    color: active ? "#09090b" : "#d4d4d8",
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
  const hasBgmTrack = Boolean(project.bgm.enabled && (project.bgm.preset || project.bgm.custom_name));
  const tracksTotalHeight = 24 + 32 + 30 + 48 + 32 + (hasBgmTrack ? 28 : 0);

  // MINIMIZED FLOATING BAR (Black & White)
  if (viewMode === "minimized") {
    return createPortal(
      <div
        role="region"
        aria-label="Studio đang thu nhỏ"
        style={{
          position: "fixed",
          right: "18px",
          bottom: "18px",
          zIndex: 1200,
          width: "min(340px, calc(100vw - 28px))",
          padding: "10px 12px",
          borderRadius: "14px 4px 14px 4px",
          background: "#111114",
          border: "1px solid rgba(255,255,255,0.22)",
          boxShadow: "0 16px 40px rgba(0,0,0,0.75)",
          color: "#ffffff",
          fontFamily: "Inter, 'Segoe UI', system-ui, sans-serif",
          display: "flex",
          flexDirection: "column",
          gap: "8px",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "7px", minWidth: 0 }}>
            <span style={{ padding: "2px 6px", borderRadius: "4px", background: "#ffffff", color: "#09090b", fontSize: "9.5px", fontWeight: 800, flexShrink: 0 }}>
              STUDIO
            </span>
            <strong style={{ fontSize: "12px", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
              {item.title || item.video_id}
            </strong>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: "4px", flexShrink: 0 }}>
            <button type="button" onClick={() => setViewMode("windowed")} style={pill(true)}>Mở lại</button>
            <button type="button" disabled={rendering} onClick={onClose} style={pill(false)}>✕</button>
          </div>
        </div>
        {rendering ? (
          <div style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: "11px", color: "#d4d4d8" }}>
              <span>{renderTask?.stage || "Đang xuất MP4…"}</span>
              <strong>{renderTask?.progress || 0}%</strong>
            </div>
            <div style={{ height: "4px", borderRadius: "999px", background: "rgba(255,255,255,0.12)", overflow: "hidden" }}>
              <div style={{ width: `${Math.max(4, Number(renderTask?.progress || 0))}%`, height: "100%", background: "#ffffff", transition: "width 0.3s ease" }} />
            </div>
          </div>
        ) : (
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: "11px", color: "#a1a1aa" }}>
            <span>{activeSegments.length} đoạn · {project.texts.length} chữ · {project.blurs.length + project.stickers.length} che</span>
            {renderTask?.status === "done" && (
              <button type="button" onClick={downloadRendered} style={pill(true)}>Tải MP4</button>
            )}
          </div>
        )}
      </div>,
      document.body,
    );
  }

  const isFullscreen = viewMode === "fullscreen";

  const modalNode = (
    <div
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 1200,
        background: isFullscreen ? "#09090b" : "rgba(0, 0, 0, 0.78)",
        backdropFilter: isFullscreen ? undefined : "blur(6px)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: isFullscreen ? 0 : "12px",
        boxSizing: "border-box",
      }}
    >
      <style>{`
        .cc-bw, .cc-bw * { box-sizing: border-box; }
        .cc-bw select { width: auto !important; max-width: none !important; margin: 0 !important; }
        .cc-bw select.cc-full { width: 100% !important; }
        .cc-bw input[type="checkbox"] { width: 14px !important; height: 14px !important; margin: 0 !important; flex-shrink: 0; accent-color: #ffffff; }
        .cc-bw input[type="range"] { width: 100%; margin: 3px 0 0 !important; padding: 0 !important; accent-color: #ffffff; cursor: pointer; }
        .cc-bw button { font-family: inherit; }
        .cc-bw .cc-scroll::-webkit-scrollbar { width: 5px; height: 5px; }
        .cc-bw .cc-scroll::-webkit-scrollbar-track { background: transparent; }
        .cc-bw .cc-scroll::-webkit-scrollbar-thumb { background: rgba(255,255,255,0.18); border-radius: 999px; }
        .cc-bw .cc-scroll::-webkit-scrollbar-thumb:hover { background: rgba(255,255,255,0.34); }
        .cc-bw .cc-btn {
          height: 27px; min-width: 27px; padding: 0 10px; border-radius: 9px 2px 9px 2px;
          border: 1px solid rgba(255,255,255,0.13); background: rgba(255,255,255,0.03);
          color: #d4d4d8; font-size: 11px; font-weight: 500; cursor: pointer;
          display: inline-flex; align-items: center; justify-content: center; gap: 4px;
          white-space: nowrap; transition: background 0.14s, border-color 0.14s, color 0.14s;
        }
        .cc-bw .cc-btn:hover:not(:disabled) { background: rgba(255,255,255,0.1); color: #ffffff; border-color: rgba(255,255,255,0.3); }
        .cc-bw .cc-btn:disabled { opacity: 0.3; cursor: not-allowed; }
        .cc-bw .cc-btn.active { background: #ffffff; border-color: #ffffff; color: #09090b; font-weight: 700; }
        .cc-bw .cc-export {
          height: 27px; padding: 0 14px; border-radius: 9px 2px 9px 2px; border: 1px solid #ffffff;
          background: #ffffff; color: #09090b; font-size: 11.5px; font-weight: 700;
          cursor: pointer; white-space: nowrap; display: inline-flex; align-items: center; gap: 4px;
        }
        .cc-bw .cc-export:hover:not(:disabled) { background: #e4e4e7; }
        .cc-bw .cc-export:disabled { opacity: 0.45; cursor: not-allowed; }
        .cc-bw .cc-tile {
          border-radius: 11px 3px 11px 3px; border: 1px solid rgba(255,255,255,0.1);
          background: #16161b; color: #e4e4e7; cursor: pointer; padding: 9px 7px;
          display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 4px;
          font-size: 11px; text-align: center; transition: border-color 0.14s, background 0.14s, transform 0.12s;
        }
        .cc-bw .cc-tile:hover { border-color: rgba(255,255,255,0.45); background: #1e1e24; }
        .cc-bw .cc-tile.active { border-color: #ffffff; background: #ffffff; color: #09090b; font-weight: 700; }
        .cc-bw .cc-split {
          height: 10px; background: transparent; cursor: row-resize; flex-shrink: 0;
          display: flex; align-items: center; justify-content: center;
          user-select: none; touch-action: none;
        }
        .cc-bw .cc-split:hover > span { background: rgba(255,255,255,0.55); width: 64px; }
        .cc-bw .cc-trim-handle {
          position: absolute; top: 3px; bottom: 3px; width: 8px; border-radius: 999px;
          background: rgba(255,255,255,0.22); cursor: ew-resize; z-index: 4;
          transition: background 0.12s, width 0.12s;
        }
        .cc-bw .cc-trim-handle:hover { background: #ffffff; width: 10px; }
      `}</style>

      <div
        className="cc-bw"
        role="dialog"
        aria-modal="true"
        aria-label="Studio chỉnh sửa thủ công"
        onPointerMove={(e) => { onStagePointerMove(e); onTimelinePointerMove(e); onSplitPointerMove(e); }}
        onPointerUp={onAnyPointerUp}
        style={{
          position: "relative",
          width: isFullscreen ? "100vw" : "min(1440px, 100%)",
          height: isFullscreen ? "100vh" : "min(880px, 100%)",
          borderRadius: isFullscreen ? 0 : "18px 5px 18px 5px",
          border: isFullscreen ? "none" : "1px solid rgba(255,255,255,0.14)",
          boxShadow: isFullscreen ? "none" : "0 24px 70px rgba(0,0,0,0.85)",
          background: "#060608",
          padding: "8px",
          gap: "6px",
          color: "#fafafa",
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
          fontFamily: "Inter, 'Segoe UI', system-ui, sans-serif",
        }}
      >
        {/* 1. ARTISTIC ROUNDED FLOATING HEADER BAR */}
        <header
          style={{
            height: "44px",
            padding: "0 12px",
            borderRadius: "13px 4px 13px 4px",
            border: "1px solid rgba(255,255,255,0.09)",
            background: "#111115",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "10px",
            flexShrink: 0,
            zIndex: 30,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "8px", minWidth: 0 }}>
            <span style={{ padding: "2px 6px", borderRadius: "4px", background: "#ffffff", color: "#09090b", fontSize: "10px", fontWeight: 800, letterSpacing: "0.04em", flexShrink: 0 }}>
              CAPCUT
            </span>
            <strong title={item.title || item.video_id} style={{ fontSize: "12px", fontWeight: 600, color: "#f4f4f5", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", maxWidth: "200px" }}>
              {item.title || item.video_id}
            </strong>
            {inspectData && (inspectData.has_output || inspectData.has_source) && (
              <div style={{ display: "inline-flex", padding: "2px", borderRadius: "5px", background: "#09090b", border: "1px solid rgba(255,255,255,0.09)", gap: "2px", flexShrink: 0 }}>
                {inspectData.has_output && (
                  <button type="button" style={{ ...pill(!useSource), border: "none", padding: "2px 7px", fontSize: "10.5px" }} onClick={() => switchSourceMode(false)}>
                    Thành phẩm
                  </button>
                )}
                {inspectData.has_source && (
                  <button type="button" style={{ ...pill(useSource), border: "none", padding: "2px 7px", fontSize: "10.5px" }} onClick={() => switchSourceMode(true)}>
                    Video gốc
                  </button>
                )}
              </div>
            )}
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: "5px", flexShrink: 0 }}>
            <div style={{ position: "relative" }}>
              <button type="button" className={`cc-btn ${showExportSettings ? "active" : ""}`} onClick={() => setShowExportSettings((v) => !v)}>
                {resLabel} · {fpsLabel}
              </button>
              {showExportSettings && (
                <div
                  style={{
                    position: "absolute",
                    top: "32px",
                    right: 0,
                    width: "228px",
                    padding: "11px",
                    borderRadius: "8px",
                    background: "#141418",
                    border: "1px solid rgba(255,255,255,0.16)",
                    boxShadow: "0 16px 40px rgba(0,0,0,0.8)",
                    display: "flex",
                    flexDirection: "column",
                    gap: "9px",
                    zIndex: 50,
                    fontSize: "11.5px",
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <strong>Cài đặt xuất</strong>
                    <button type="button" onClick={() => setShowExportSettings(false)} style={{ background: "none", border: "none", color: "#a1a1aa", cursor: "pointer" }}>✕</button>
                  </div>
                  <label style={{ display: "flex", flexDirection: "column", gap: "3px" }}>
                    <span style={{ color: "#a1a1aa", fontSize: "10.5px" }}>Độ phân giải</span>
                    <select className="cc-full" value={project.resolution} onChange={(e) => commitProject((p) => ({ ...p, resolution: e.target.value }))} style={{ height: "28px", padding: "0 7px", borderRadius: "5px", border: "1px solid rgba(255,255,255,0.14)", background: "#09090b", color: "#fff", fontSize: "11.5px" }}>
                      <option value="original">Chất lượng Gốc</option>
                      <option value="1080p">Full HD 1080p</option>
                      <option value="720p">HD 720p</option>
                      <option value="4k">4K Ultra HD</option>
                    </select>
                  </label>
                  <label style={{ display: "flex", flexDirection: "column", gap: "3px" }}>
                    <span style={{ color: "#a1a1aa", fontSize: "10.5px" }}>Khung hình (FPS)</span>
                    <select className="cc-full" value={String(project.fps)} onChange={(e) => commitProject((p) => ({ ...p, fps: Number(e.target.value) }))} style={{ height: "28px", padding: "0 7px", borderRadius: "5px", border: "1px solid rgba(255,255,255,0.14)", background: "#09090b", color: "#fff", fontSize: "11.5px" }}>
                      <option value="0">FPS Gốc</option>
                      <option value="30">30 FPS</option>
                      <option value="60">60 FPS</option>
                    </select>
                  </label>
                  {inspectData?.has_output && (
                    <label style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "11px", color: "#e4e4e7", cursor: "pointer" }}>
                      <input type="checkbox" checked={replaceOutput} onChange={(e) => setReplaceOutput(e.target.checked)} />
                      <span>Cập nhật vào Thành phẩm</span>
                    </label>
                  )}
                </div>
              )}
            </div>

            <button type="button" className="cc-export" disabled={loading || rendering || !videoUrl} onClick={() => { setShowExportSettings(false); startExport(); }}>
              {rendering ? `Đang xuất ${renderTask?.progress || 0}%` : "Xuất MP4"}
            </button>

            {renderTask?.status === "done" && (
              <button type="button" className="cc-btn" onClick={downloadRendered}>Tải MP4</button>
            )}

            <span style={{ width: "1px", height: "14px", background: "rgba(255,255,255,0.12)", margin: "0 2px" }} />
            <button type="button" className="cc-btn" onClick={handleMinimize} title="Thu nhỏ xuống góc màn hình">─</button>
            <button type="button" className="cc-btn" onClick={() => setViewMode(isFullscreen ? "windowed" : "fullscreen")} title={isFullscreen ? "Cửa sổ gọn" : "Toàn màn hình"}>
              {isFullscreen ? "❐" : "□"}
            </button>
            <button type="button" className="cc-btn" disabled={rendering} onClick={onClose} title="Đóng (Esc)">✕</button>
          </div>
        </header>

        {/* Minimal Monochrome Status Strip */}
        {(error || notice || rendering) && (
          <div style={{ padding: "4px 10px", background: "#141418", borderBottom: "1px solid rgba(255,255,255,0.08)", display: "flex", alignItems: "center", justifyContent: "space-between", gap: "10px", fontSize: "11px", color: "#e4e4e7", flexShrink: 0 }}>
            <span>{error || (rendering ? `${renderTask?.stage || "Đang xuất FFmpeg…"} (${renderTask?.progress || 0}%)` : notice)}</span>
            <div style={{ display: "flex", alignItems: "center", gap: "8px", flexShrink: 0 }}>
              {rendering && (
                <div style={{ width: "140px", height: "4px", borderRadius: "999px", background: "rgba(255,255,255,0.12)", overflow: "hidden" }}>
                  <div style={{ width: `${Math.max(4, Number(renderTask?.progress || 0))}%`, height: "100%", background: "#ffffff", transition: "width 0.3s ease" }} />
                </div>
              )}
              {renderTask?.status === "done" && renderedPreviewUrl && (
                <button type="button" className="cc-btn" style={{ height: "20px", fontSize: "10.5px" }} onClick={() => setShowRenderedResult((v) => !v)}>
                  {showRenderedResult ? "Sửa tiếp" : "Xem kết quả"}
                </button>
              )}
              {!rendering && (
                <button type="button" onClick={() => { setError(""); setNotice(""); }} style={{ background: "none", border: "none", color: "#a1a1aa", cursor: "pointer" }}>✕</button>
              )}
            </div>
          </div>
        )}

        {loading ? (
          <div style={{ flex: 1, display: "grid", placeItems: "center", color: "#a1a1aa", fontSize: "12.5px" }}>
            Đang tải dữ liệu từ Local Engine…
          </div>
        ) : (
          <>
            {/* 2. UPPER 3-PANE FLOATING ARTISTIC WORKSPACE */}
            <div style={{ flex: 1, minHeight: "200px", display: "grid", gridTemplateColumns: "248px minmax(0, 1fr) 260px", gap: "8px", overflow: "hidden" }}>
              {/* LEFT: CLEAN 6-TAB ARTISTIC ASSET LIBRARY */}
              <aside style={{ borderRadius: "14px 4px 14px 4px", border: "1px solid rgba(255,255,255,0.09)", background: "#111115", display: "flex", flexDirection: "column", minHeight: 0, overflow: "hidden" }}>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(6, 1fr)", borderBottom: "1px solid rgba(255,255,255,0.08)", background: "#0c0c0f", flexShrink: 0 }}>
                  {[
                    ["media", "Media"],
                    ["audio", "Nhạc"],
                    ["text", "Chữ"],
                    ["sticker", "Nhãn"],
                    ["effect", "H.ứng"],
                    ["filter", "Lọc"],
                  ].map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setAssetTab(key)}
                      style={{
                        height: "32px",
                        border: "none",
                        borderBottom: assetTab === key ? "2px solid #ffffff" : "2px solid transparent",
                        background: "transparent",
                        color: assetTab === key ? "#ffffff" : "#71717a",
                        fontSize: "10.5px",
                        fontWeight: assetTab === key ? 700 : 500,
                        cursor: "pointer",
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <div className="cc-scroll" style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: "9px", display: "flex", flexDirection: "column", gap: "8px", fontSize: "11px" }}>
                  {assetTab === "media" && (
                    <>
                      <div style={{ padding: "8px", borderRadius: "6px", border: "1px solid rgba(255,255,255,0.1)", background: "#141418", display: "flex", flexDirection: "column", gap: "3px" }}>
                        <div style={{ display: "flex", justifyContent: "space-between", color: "#a1a1aa", fontSize: "10px" }}>
                          <span>{useSource ? "Video gốc" : "Thành phẩm AI"}</span>
                          <span>{probeW}×{probeH}</span>
                        </div>
                        <strong style={{ fontSize: "11.5px", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{item.title || item.video_id}</strong>
                        <span style={{ color: "#71717a", fontSize: "10px" }}>{fmtTime(totalDur)} · {activeSegments.length} đoạn</span>
                      </div>
                      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "6px" }}>
                        <label className="cc-tile" style={{ padding: "10px 6px" }}>
                          <span>+ Logo / Ảnh</span>
                          <input type="file" accept="image/png,image/jpeg,image/webp" onChange={handleStickerUpload} hidden />
                        </label>
                        <label className="cc-tile" style={{ padding: "10px 6px" }}>
                          <span>+ Nhạc MP3</span>
                          <input type="file" accept="audio/*" onChange={handleBgmUpload} hidden />
                        </label>
                      </div>
                      {inspectData?.subtitles?.length > 0 && (
                        <button type="button" className="cc-tile" style={{ width: "100%", flexDirection: "row", justifyContent: "space-between", padding: "8px 10px" }} onClick={loadAiSubtitlesToTrack}>
                          <span>Nạp phụ đề SRT ({inspectData.subtitles.length})</span>
                          <span style={{ color: "#ffffff", fontWeight: 700 }}>+</span>
                        </button>
                      )}
                    </>
                  )}

                  {assetTab === "audio" && (
                    <>
                      <label className="cc-tile" style={{ width: "100%", padding: "8px", borderStyle: "dashed" }}>
                        <span>+ Tải file nhạc MP3 / WAV</span>
                        <input type="file" accept="audio/*" onChange={handleBgmUpload} hidden />
                      </label>
                      {project.bgm.custom_name && (
                        <div style={{ padding: "6px 8px", borderRadius: "6px", border: "1px solid rgba(255,255,255,0.2)", background: "#18181c", fontSize: "10.5px" }}>
                          Đã nạp: <strong>{project.bgm.custom_name}</strong>
                        </div>
                      )}
                      {(inspectData?.bgm_presets || []).map((pr) => {
                        const key = pr.id || pr.key || pr;
                        const lbl = pr.label || pr.name || key;
                        const isActive = project.bgm.enabled && project.bgm.preset === key;
                        return (
                          <button
                            key={key}
                            type="button"
                            className={`cc-tile ${isActive ? "active" : ""}`}
                            style={{ flexDirection: "row", justifyContent: "space-between", padding: "7px 9px" }}
                            onClick={() => {
                              commitProject((p) => ({ ...p, bgm: { ...p.bgm, enabled: !isActive, preset: isActive ? "" : key, data_url: "", custom_name: "" } }));
                              setInspectorTab("audio");
                            }}
                          >
                            <span style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{lbl}</span>
                            <span>{isActive ? "Đang dùng" : "+"}</span>
                          </button>
                        );
                      })}
                    </>
                  )}

                  {assetTab === "text" && (
                    <>
                      <div style={{ display: "flex", gap: "5px" }}>
                        <button type="button" className="cc-btn active" style={{ flex: 1 }} onClick={() => addTextOverlay(null)}>+ Thêm chữ</button>
                        {inspectData?.subtitles?.length > 0 && (
                          <button type="button" className="cc-btn" onClick={loadAiSubtitlesToTrack}>SRT ({inspectData.subtitles.length})</button>
                        )}
                      </div>
                      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "5px" }}>
                        {TEXT_PRESETS.map((pr) => (
                          <button key={pr.label} type="button" className="cc-tile" style={{ minHeight: "48px" }} onClick={() => addTextOverlay(pr)}>
                            <span style={{ fontWeight: 700, fontSize: "11.5px" }}>{pr.sample}</span>
                            <span style={{ fontSize: "9.5px", color: "#71717a" }}>{pr.label}</span>
                          </button>
                        ))}
                      </div>
                    </>
                  )}

                  {assetTab === "sticker" && (
                    <>
                      <label className="cc-tile" style={{ width: "100%", padding: "8px", borderStyle: "dashed" }}>
                        <span>+ Tải Logo / PNG từ máy</span>
                        <input type="file" accept="image/png,image/jpeg,image/webp" onChange={handleStickerUpload} hidden />
                      </label>
                      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "5px" }}>
                        {QUICK_STICKERS.map((st) => (
                          <button key={st.key} type="button" className="cc-tile" style={{ minHeight: "40px" }} onClick={() => addQuickSticker(st)}>
                            <span style={{ padding: "2px 8px", borderRadius: "4px", background: st.bg, border: `1px solid ${st.border}`, color: st.color, fontSize: "10.5px", fontWeight: 700 }}>
                              {st.label}
                            </span>
                          </button>
                        ))}
                      </div>
                    </>
                  )}

                  {assetTab === "effect" && (
                    <>
                      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "5px" }}>
                        <button type="button" className="cc-tile" onClick={() => addBlurRegion("blur")}><strong>Làm mờ</strong><span style={{ fontSize: "9.5px", color: "#71717a" }}>Che chữ/logo</span></button>
                        <button type="button" className="cc-tile" onClick={() => addBlurRegion("mosaic")}><strong>Mosaic</strong><span style={{ fontSize: "9.5px", color: "#71717a" }}>Che ô vuông</span></button>
                        <button type="button" className="cc-tile" onClick={() => addBlurRegion("solid")}><strong>Che đen</strong><span style={{ fontSize: "9.5px", color: "#71717a" }}>Khối kín</span></button>
                        <button type="button" className={`cc-tile ${project.color.vignette >= 0.35 ? "active" : ""}`} onClick={() => commitProject((p) => ({ ...p, color: { ...p.color, vignette: p.color.vignette >= 0.35 ? 0 : 0.45 } }))}><strong>Viền tối</strong><span style={{ fontSize: "9.5px", opacity: 0.7 }}>Vignette</span></button>
                        <button type="button" className={`cc-tile ${project.color.sharpen >= 0.7 ? "active" : ""}`} onClick={() => commitProject((p) => ({ ...p, color: { ...p.color, sharpen: p.color.sharpen >= 0.7 ? 0 : 0.9 } }))}><strong>Siêu nét</strong><span style={{ fontSize: "9.5px", opacity: 0.7 }}>Sharpen HD</span></button>
                        <button type="button" className={`cc-tile ${project.transform.zoom > 1.05 ? "active" : ""}`} onClick={() => commitProject((p) => ({ ...p, transform: { ...p.transform, zoom: p.transform.zoom > 1.05 ? 1.0 : 1.12 } }))}><strong>Zoom 112%</strong><span style={{ fontSize: "9.5px", opacity: 0.7 }}>Chống reup</span></button>
                      </div>
                      <div style={{ marginTop: "4px", paddingTop: "6px", borderTop: "1px solid rgba(255,255,255,0.08)", display: "flex", flexDirection: "column", gap: "4px" }}>
                        <span style={{ fontSize: "10px", color: "#71717a", fontWeight: 600 }}>CHUYỂN CẢNH</span>
                        {TRANSITION_PRESETS.map((tr) => {
                          const isActive = Math.abs(project.fade_in - tr.fadeIn) < 0.05 && Math.abs(project.fade_out - tr.fadeOut) < 0.05;
                          return (
                            <button key={tr.key} type="button" className={`cc-tile ${isActive ? "active" : ""}`} style={{ alignItems: "flex-start", padding: "6px 8px" }} onClick={() => commitProject((p) => ({ ...p, fade_in: tr.fadeIn, fade_out: tr.fadeOut, audio: { ...p.audio, fade_in: tr.audioFade, fade_out: tr.audioFade } }))}>
                              <span>{tr.label}</span>
                            </button>
                          );
                        })}
                      </div>
                    </>
                  )}

                  {assetTab === "filter" && (
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "5px" }}>
                      {COLOR_PRESETS.map((pr) => (
                        <button key={pr.key} type="button" className={`cc-tile ${project.color.preset === pr.key ? "active" : ""}`} style={{ padding: "5px" }} onClick={() => commitProject((p) => ({ ...p, color: { ...p.color, preset: pr.key } }))}>
                          <div style={{ width: "100%", height: "28px", borderRadius: "4px", background: pr.swatch, border: "1px solid rgba(255,255,255,0.12)" }} />
                          <span>{pr.label}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </aside>

              {/* CENTER: ARTISTIC ROUNDED COMPACT VIDEO PLAYER */}
              <main style={{ borderRadius: "14px 4px 14px 4px", border: "1px solid rgba(255,255,255,0.09)", display: "flex", flexDirection: "column", minWidth: 0, minHeight: 0, background: "#0c0c0f", overflow: "hidden" }}>
                <div style={{ flex: 1, minHeight: 0, display: "flex", alignItems: "center", justifyContent: "center", padding: "10px 14px", overflow: "hidden" }}>
                  {showRenderedResult && renderedPreviewUrl ? (
                    <video src={renderedPreviewUrl} controls autoPlay playsInline style={{ maxWidth: `${previewScale}%`, maxHeight: `${previewScale}%`, borderRadius: "6px", border: "1px solid rgba(255,255,255,0.22)" }} />
                  ) : (
                    <div style={{ width: `${previewScale}%`, height: `${previewScale}%`, containerType: "size", display: "grid", placeItems: "center" }}>
                      <div
                        ref={stageRef}
                        style={{
                          position: "relative",
                          width: `min(100cqw, calc(100cqh * ${stageRatioNum.toFixed(4)}))`,
                          height: `min(100cqh, calc(100cqw / ${stageRatioNum.toFixed(4)}))`,
                          background: "#000",
                          borderRadius: "4px",
                          overflow: "hidden",
                          border: "1px solid rgba(255,255,255,0.1)",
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
                            style={{ width: "100%", height: "100%", objectFit: project.bg_mode === "crop" ? "cover" : "contain", filter: cssFilter, transform: cssTransform, display: "block", cursor: "pointer" }}
                          />
                        )}

                        {showGrid && (
                          <div style={{ position: "absolute", inset: 0, pointerEvents: "none", zIndex: 4 }}>
                            <div style={{ position: "absolute", left: "33.33%", top: 0, bottom: 0, width: "1px", background: "rgba(255,255,255,0.24)" }} />
                            <div style={{ position: "absolute", left: "66.66%", top: 0, bottom: 0, width: "1px", background: "rgba(255,255,255,0.24)" }} />
                            <div style={{ position: "absolute", top: "33.33%", left: 0, right: 0, height: "1px", background: "rgba(255,255,255,0.24)" }} />
                            <div style={{ position: "absolute", top: "66.66%", left: 0, right: 0, height: "1px", background: "rgba(255,255,255,0.24)" }} />
                          </div>
                        )}

                        {project.color.vignette > 0.05 && (
                          <div style={{ position: "absolute", inset: 0, pointerEvents: "none", background: `radial-gradient(circle, transparent 55%, rgba(0,0,0,${Math.min(0.85, project.color.vignette * 0.75)}) 100%)` }} />
                        )}

                        {visibleBlurs.map((br) => {
                          const isSel = selected.type === "blur" && selected.id === br.id;
                          return (
                            <div
                              key={br.id}
                              onPointerDown={(e) => {
                                e.stopPropagation();
                                setSelected({ type: "blur", id: br.id });
                                dragCanvasRef.current = { kind: "blur-move", id: br.id, startX: e.clientX, startY: e.clientY, origX: br.x, origY: br.y };
                              }}
                              style={{
                                position: "absolute",
                                left: `${br.x}%`,
                                top: `${br.y}%`,
                                width: `${br.w}%`,
                                height: `${br.h}%`,
                                background: br.kind === "solid" ? "rgba(0,0,0,0.92)" : "rgba(255,255,255,0.08)",
                                backdropFilter: br.kind === "blur" ? `blur(${Math.max(4, br.strength / 2)}px)` : br.kind === "mosaic" ? "blur(6px) contrast(1.3)" : undefined,
                                border: isSel ? "1.5px solid #ffffff" : "1px dashed rgba(255,255,255,0.55)",
                                cursor: "move",
                              }}
                            >
                              <div
                                onPointerDown={(e) => {
                                  e.stopPropagation();
                                  setSelected({ type: "blur", id: br.id });
                                  dragCanvasRef.current = { kind: "blur-resize", id: br.id, startX: e.clientX, startY: e.clientY, origW: br.w, origH: br.h };
                                }}
                                style={{ position: "absolute", right: "-5px", bottom: "-5px", width: "10px", height: "10px", borderRadius: "999px", background: "#ffffff", border: "2px solid #09090b", cursor: "nwse-resize" }}
                              />
                            </div>
                          );
                        })}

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
                                dragCanvasRef.current = { kind: "sticker", id: stk.id, startX: e.clientX, startY: e.clientY, origX: stk.x, origY: stk.y };
                              }}
                              style={{ position: "absolute", left: `${stk.x}%`, top: `${stk.y}%`, width: `${stk.w}%`, transform: "translate(-50%, -50%)", opacity: stk.opacity ?? 1, outline: isSel ? "1.5px solid #ffffff" : "none", cursor: "move" }}
                            />
                          );
                        })}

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
                                dragCanvasRef.current = { kind: "text", id: txt.id, startX: e.clientX, startY: e.clientY, origX: txt.x, origY: txt.y };
                              }}
                              style={{
                                position: "absolute",
                                left: `${txt.x}%`,
                                top: `${txt.y}%`,
                                transform: "translate(-50%, -50%)",
                                maxWidth: "90%",
                                padding: bgAlpha > 0.05 ? "3px 8px" : "2px 5px",
                                borderRadius: "4px",
                                background: bgAlpha > 0.05 ? `rgba(${r},${g},${b},${bgAlpha})` : "transparent",
                                color: txt.color || "#ffffff",
                                fontSize: `${Math.max(11, Math.round((txt.font_size || 38) * 0.45))}px`,
                                fontWeight: txt.bold ? 800 : 500,
                                lineHeight: 1.25,
                                textAlign: "center",
                                whiteSpace: "pre-wrap",
                                WebkitTextStroke: bgAlpha <= 0.05 && ow > 0 ? `${Math.min(2.5, ow * 0.5)}px ${txt.outline_color || "#000"}` : undefined,
                                textShadow: bgAlpha <= 0.05 ? "0 2px 5px rgba(0,0,0,0.85)" : "none",
                                outline: isSel ? "1.5px dashed #ffffff" : "none",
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

                {/* Slim Transport Bar (34px) */}
                <div style={{ height: "34px", padding: "0 10px", borderTop: "1px solid rgba(255,255,255,0.07)", background: "#0e0e11", display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", flexShrink: 0 }}>
                  <div style={{ fontSize: "11px", fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>
                    <strong style={{ color: "#ffffff" }}>{fmtTimecode(playhead)}</strong>
                    <span style={{ color: "#71717a" }}> / {fmtTimecode(totalDur)}</span>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: "4px" }}>
                    <button type="button" className="cc-btn" style={{ height: "23px", padding: "0 6px" }} onClick={() => seekOutputTime(0)}>⏮</button>
                    <button type="button" className="cc-btn" style={{ height: "23px", padding: "0 6px", fontSize: "10.5px" }} onClick={() => seekOutputTime(playhead - 5)}>-5s</button>
                    <button type="button" className="cc-btn active" style={{ height: "24px", padding: "0 13px", fontSize: "11.5px" }} onClick={togglePlay}>{playing ? "⏸" : "▶"}</button>
                    <button type="button" className="cc-btn" style={{ height: "23px", padding: "0 6px", fontSize: "10.5px" }} onClick={() => seekOutputTime(playhead + 5)}>+5s</button>
                    <button type="button" className="cc-btn" style={{ height: "23px", padding: "0 6px" }} onClick={() => seekOutputTime(totalDur)}>⏭</button>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: "4px" }}>
                    <button type="button" className={`cc-btn ${showGrid ? "active" : ""}`} style={{ height: "22px", padding: "0 6px", fontSize: "10px" }} onClick={() => setShowGrid((v) => !v)} title="Lưới 3×3">⊞</button>
                    <select value={String(previewScale)} onChange={(e) => setPreviewScale(Number(e.target.value))} style={{ height: "22px", padding: "0 5px", borderRadius: "4px", border: "1px solid rgba(255,255,255,0.12)", background: "#141418", color: "#d4d4d8", fontSize: "10.5px" }}>
                      <option value="65">65%</option>
                      <option value="84">85%</option>
                      <option value="100">100%</option>
                    </select>
                    <select value={project.aspect_ratio} onChange={(e) => commitProject((p) => ({ ...p, aspect_ratio: e.target.value }))} style={{ height: "22px", padding: "0 5px", borderRadius: "4px", border: "1px solid rgba(255,255,255,0.12)", background: "#141418", color: "#d4d4d8", fontSize: "10.5px" }}>
                      {ASPECT_OPTIONS.map((o) => (<option key={o.key} value={o.key}>{o.label}</option>))}
                    </select>
                  </div>
                </div>
              </main>

              {/* RIGHT: ARTISTIC ROUNDED CONTEXT INSPECTOR */}
              <aside style={{ borderRadius: "14px 4px 14px 4px", border: "1px solid rgba(255,255,255,0.09)", background: "#111115", display: "flex", flexDirection: "column", minHeight: 0, overflow: "hidden" }}>
                {selectedSrtIdx !== null && srtCues[selectedSrtIdx] && project.texts.length === 0 ? (
                  <div style={{ height: "34px", padding: "0 12px", borderBottom: "1px solid rgba(255,255,255,0.08)", background: "#0e0e12", display: "flex", alignItems: "center", justifyContent: "space-between", flexShrink: 0 }}>
                    <strong style={{ fontSize: "11px", color: "#ffffff" }}>Phụ đề #{selectedSrtIdx + 1}</strong>
                    <button type="button" className="cc-btn" style={{ height: "22px", fontSize: "10px" }} onClick={() => setSelectedSrtIdx(null)}>Về Video</button>
                  </div>
                ) : selectedText || selectedBlur || selectedSticker ? (
                  <div style={{ height: "32px", padding: "0 10px", borderBottom: "1px solid rgba(255,255,255,0.08)", background: "#0c0c0f", display: "flex", alignItems: "center", justifyContent: "space-between", flexShrink: 0 }}>
                    <strong style={{ fontSize: "11px", color: "#ffffff" }}>
                      {selectedText ? "Văn bản" : selectedBlur ? "Vùng che" : "Nhãn dán"}
                    </strong>
                    <button type="button" className="cc-btn" style={{ height: "20px", fontSize: "10px" }} onClick={() => setSelected({ type: "segment", id: activeSegments[0]?.id || "" })}>Về Video</button>
                  </div>
                ) : (
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", borderBottom: "1px solid rgba(255,255,255,0.08)", background: "#0c0c0f", flexShrink: 0 }}>
                    {[["video", "Video"], ["audio", "Âm thanh"], ["speed", "Tốc độ"], ["adjust", "Màu"]].map(([key, label]) => (
                      <button
                        key={key}
                        type="button"
                        onClick={() => setInspectorTab(key)}
                        style={{
                          height: "32px",
                          border: "none",
                          borderBottom: inspectorTab === key ? "2px solid #ffffff" : "2px solid transparent",
                          background: "transparent",
                          color: inspectorTab === key ? "#ffffff" : "#71717a",
                          fontSize: "10.5px",
                          fontWeight: inspectorTab === key ? 700 : 500,
                          cursor: "pointer",
                        }}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                )}

                <div className="cc-scroll" style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: "10px", display: "flex", flexDirection: "column", gap: "9px", fontSize: "11px" }}>
                  {selectedSrtIdx !== null && srtCues[selectedSrtIdx] && project.texts.length === 0 ? (
                    <>
                      <div style={{ fontSize: "10.5px", color: "#a1a1aa", display: "flex", justifyContent: "space-between" }}>
                        <span>Câu #{selectedSrtIdx + 1}</span>
                        <span>{fmtTime(srtCues[selectedSrtIdx].start)} – {fmtTime(srtCues[selectedSrtIdx].end)}</span>
                      </div>
                      <textarea
                        rows={3}
                        value={srtCues[selectedSrtIdx].text}
                        onChange={(e) => {
                          const val = e.target.value;
                          setSrtCues((prev) => prev.map((c, idx) => (idx === selectedSrtIdx ? { ...c, text: val } : c)));
                        }}
                        style={{ width: "100%", padding: "8px", borderRadius: "9px", border: "1px solid rgba(255,255,255,0.14)", background: "#09090b", color: "#fff", fontSize: "11.5px", resize: "vertical" }}
                      />
                      {inspectData?.has_source && !useSource && (
                        <button
                          type="button"
                          className="cc-export"
                          style={{ width: "100%", justifyContent: "center", height: "30px" }}
                          onClick={async () => {
                            await switchSourceMode(true);
                            setSelectedSrtIdx(null);
                          }}
                        >
                          Sửa toàn bộ sub trên Video gốc
                        </button>
                      )}
                      <button
                        type="button"
                        className="cc-btn"
                        style={{ width: "100%" }}
                        onClick={() => {
                          const cue = srtCues[selectedSrtIdx];
                          const id = `sub_ov_${Date.now().toString(36)}`;
                          commitProject((prev) => ({
                            ...prev,
                            texts: [
                              ...prev.texts,
                              {
                                id,
                                text: cue.text,
                                start: Math.max(0, Number(cue.start || 0)),
                                end: Math.max(0.4, Number(cue.end || 1)),
                                x: 50,
                                y: 84,
                                font_size: 38,
                                color: "#ffffff",
                                outline_color: "#000000",
                                outline_width: 3,
                                bg_color: "#000000",
                                bg_opacity: 0.72,
                                bold: true,
                              },
                            ],
                          }));
                          setSelected({ type: "text", id });
                          setSelectedSrtIdx(null);
                        }}
                      >
                        + Chèn câu này lên video
                      </button>
                    </>
                  ) : selectedText ? (
                    <>
                      <textarea rows={2} value={selectedText.text} onChange={(e) => updateSelectedText({ text: e.target.value })} style={{ width: "100%", padding: "6px 8px", borderRadius: "5px", border: "1px solid rgba(255,255,255,0.14)", background: "#09090b", color: "#fff", fontSize: "11.5px", resize: "vertical" }} />
                      <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: "4px" }}>
                        <button type="button" style={pill(selectedText.y <= 22)} onClick={() => updateSelectedText({ y: 15 })}>Trên</button>
                        <button type="button" style={pill(selectedText.y > 40 && selectedText.y < 60)} onClick={() => updateSelectedText({ y: 50 })}>Giữa</button>
                        <button type="button" style={pill(selectedText.y >= 75)} onClick={() => updateSelectedText({ y: 84 })}>Dưới</button>
                      </div>
                      <label><div style={{ display: "flex", justifyContent: "space-between", color: "#a1a1aa" }}><span>Cỡ chữ</span><strong style={{ color: "#fff" }}>{selectedText.font_size}px</strong></div><input type="range" min="16" max="92" step="1" value={selectedText.font_size} onChange={(e) => updateSelectedText({ font_size: Number(e.target.value) })} /></label>
                      <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: "5px" }}>
                        <label style={{ display: "flex", flexDirection: "column", gap: "2px", color: "#a1a1aa", fontSize: "10px" }}>Chữ<input type="color" value={selectedText.color} onChange={(e) => updateSelectedText({ color: e.target.value })} style={{ width: "100%", height: "24px", border: "none", background: "transparent" }} /></label>
                        <label style={{ display: "flex", flexDirection: "column", gap: "2px", color: "#a1a1aa", fontSize: "10px" }}>Viền<input type="color" value={selectedText.outline_color} onChange={(e) => updateSelectedText({ outline_color: e.target.value })} style={{ width: "100%", height: "24px", border: "none", background: "transparent" }} /></label>
                        <label style={{ display: "flex", flexDirection: "column", gap: "2px", color: "#a1a1aa", fontSize: "10px" }}>Nền<input type="color" value={selectedText.bg_color} onChange={(e) => updateSelectedText({ bg_color: e.target.value })} style={{ width: "100%", height: "24px", border: "none", background: "transparent" }} /></label>
                      </div>
                      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "6px" }}>
                        <label><div style={{ display: "flex", justifyContent: "space-between", color: "#a1a1aa" }}><span>Mờ nền</span><strong style={{ color: "#fff" }}>{Math.round((selectedText.bg_opacity || 0) * 100)}%</strong></div><input type="range" min="0" max="1" step="0.05" value={selectedText.bg_opacity || 0} onChange={(e) => updateSelectedText({ bg_opacity: Number(e.target.value) })} /></label>
                        <label><div style={{ display: "flex", justifyContent: "space-between", color: "#a1a1aa" }}><span>Viền</span><strong style={{ color: "#fff" }}>{selectedText.outline_width}</strong></div><input type="range" min="0" max="8" step="0.5" value={selectedText.outline_width ?? 2.5} onChange={(e) => updateSelectedText({ outline_width: Number(e.target.value) })} /></label>
                      </div>
                      <div style={{ display: "flex", gap: "4px" }}>
                        <button type="button" className="cc-btn" style={{ flex: 1 }} onClick={() => { commitProject((p) => ({ ...p, texts: p.texts.map((t) => ({ ...t, font_size: selectedText.font_size, color: selectedText.color, outline_color: selectedText.outline_color, outline_width: selectedText.outline_width, bg_color: selectedText.bg_color, bg_opacity: selectedText.bg_opacity, bold: selectedText.bold, y: selectedText.y })) })); setNotice("Đã đồng bộ toàn bộ chữ."); }}>Đồng bộ</button>
                        <button type="button" className="cc-btn" onClick={duplicateSelected}>Nhân bản</button>
                        <button type="button" className="cc-btn" onClick={deleteSelected}>Xóa</button>
                      </div>
                    </>
                  ) : selectedBlur ? (
                    <>
                      <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: "4px" }}>
                        {[["blur", "Mờ"], ["mosaic", "Mosaic"], ["solid", "Đen"]].map(([k, lbl]) => (
                          <button key={k} type="button" style={pill(selectedBlur.kind === k)} onClick={() => updateSelectedBlur({ kind: k })}>{lbl}</button>
                        ))}
                      </div>
                      <label><div style={{ display: "flex", justifyContent: "space-between", color: "#a1a1aa" }}><span>Độ mạnh</span><strong style={{ color: "#fff" }}>{selectedBlur.strength}</strong></div><input type="range" min="4" max="36" step="2" value={selectedBlur.strength} onChange={(e) => updateSelectedBlur({ strength: Number(e.target.value) })} /></label>
                      <div style={{ display: "flex", gap: "4px" }}>
                        <button type="button" className="cc-btn" style={{ flex: 1 }} onClick={() => updateSelectedBlur({ start: 0, end: Number(totalDur.toFixed(2)) })}>Toàn video</button>
                        <button type="button" className="cc-btn" onClick={deleteSelected}>Xóa</button>
                      </div>
                    </>
                  ) : selectedSticker ? (
                    <>
                      <label><div style={{ display: "flex", justifyContent: "space-between", color: "#a1a1aa" }}><span>Kích thước</span><strong style={{ color: "#fff" }}>{selectedSticker.w}%</strong></div><input type="range" min="6" max="75" step="1" value={selectedSticker.w} onChange={(e) => updateSelectedSticker({ w: Number(e.target.value) })} /></label>
                      <label><div style={{ display: "flex", justifyContent: "space-between", color: "#a1a1aa" }}><span>Độ rõ</span><strong style={{ color: "#fff" }}>{Math.round((selectedSticker.opacity ?? 1) * 100)}%</strong></div><input type="range" min="0.1" max="1" step="0.05" value={selectedSticker.opacity ?? 1} onChange={(e) => updateSelectedSticker({ opacity: Number(e.target.value) })} /></label>
                      <div style={{ display: "flex", gap: "4px" }}>
                        <button type="button" className="cc-btn" style={{ flex: 1 }} onClick={() => updateSelectedSticker({ start: 0, end: Number(totalDur.toFixed(2)) })}>Toàn video</button>
                        <button type="button" className="cc-btn" onClick={deleteSelected}>Xóa</button>
                      </div>
                    </>
                  ) : inspectorTab === "video" ? (
                    <>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                        <span style={{ color: "#a1a1aa", fontWeight: 600 }}>Biến đổi</span>
                        <button type="button" className="cc-btn" style={{ height: "20px", fontSize: "10px" }} onClick={() => commitProject((p) => ({ ...p, aspect_ratio: "original", transform: { zoom: 1, pan_x: 0, pan_y: 0, rotate: 0, flip_h: false, flip_v: false } }))}>Đặt lại</button>
                      </div>
                      {project.aspect_ratio !== "original" && (
                        <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: "4px" }}>
                          {[["blur_bg", "Mờ nền"], ["black", "Đen"], ["crop", "Crop"]].map(([k, lbl]) => (
                            <button key={k} type="button" style={pill(project.bg_mode === k)} onClick={() => commitProject((p) => ({ ...p, bg_mode: k }))}>{lbl}</button>
                          ))}
                        </div>
                      )}
                      <label><div style={{ display: "flex", justifyContent: "space-between", color: "#a1a1aa" }}><span>Tỷ lệ</span><strong style={{ color: "#fff" }}>{Math.round(tf.zoom * 100)}%</strong></div><input type="range" min="0.5" max="2.5" step="0.02" value={tf.zoom} onChange={(e) => commitProject((p) => ({ ...p, transform: { ...p.transform, zoom: Number(e.target.value) } }))} /></label>
                      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "6px" }}>
                        <label><div style={{ display: "flex", justifyContent: "space-between", color: "#a1a1aa" }}><span>X</span><strong style={{ color: "#fff" }}>{tf.pan_x}%</strong></div><input type="range" min="-40" max="40" step="1" value={tf.pan_x} onChange={(e) => commitProject((p) => ({ ...p, transform: { ...p.transform, pan_x: Number(e.target.value) } }))} /></label>
                        <label><div style={{ display: "flex", justifyContent: "space-between", color: "#a1a1aa" }}><span>Y</span><strong style={{ color: "#fff" }}>{tf.pan_y}%</strong></div><input type="range" min="-40" max="40" step="1" value={tf.pan_y} onChange={(e) => commitProject((p) => ({ ...p, transform: { ...p.transform, pan_y: Number(e.target.value) } }))} /></label>
                      </div>
                      <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: "4px" }}>
                        <button type="button" style={pill(tf.rotate !== 0)} onClick={() => commitProject((p) => ({ ...p, transform: { ...p.transform, rotate: (p.transform.rotate + 90) % 360 } }))}>↻ {tf.rotate}°</button>
                        <button type="button" style={pill(tf.flip_h)} onClick={() => commitProject((p) => ({ ...p, transform: { ...p.transform, flip_h: !p.transform.flip_h } }))}>Lật ngang</button>
                        <button type="button" style={pill(tf.flip_v)} onClick={() => commitProject((p) => ({ ...p, transform: { ...p.transform, flip_v: !p.transform.flip_v } }))}>Lật dọc</button>
                      </div>
                      <div style={{ borderTop: "1px solid rgba(255,255,255,0.07)", paddingTop: "8px", display: "grid", gridTemplateColumns: "1fr 1fr", gap: "6px" }}>
                        <label><div style={{ display: "flex", justifyContent: "space-between", color: "#a1a1aa" }}><span>Fade vào</span><strong style={{ color: "#fff" }}>{project.fade_in}s</strong></div><input type="range" min="0" max="3" step="0.2" value={project.fade_in} onChange={(e) => commitProject((p) => ({ ...p, fade_in: Number(e.target.value) }))} /></label>
                        <label><div style={{ display: "flex", justifyContent: "space-between", color: "#a1a1aa" }}><span>Fade ra</span><strong style={{ color: "#fff" }}>{project.fade_out}s</strong></div><input type="range" min="0" max="3" step="0.2" value={project.fade_out} onChange={(e) => commitProject((p) => ({ ...p, fade_out: Number(e.target.value) }))} /></label>
                      </div>
                    </>
                  ) : inspectorTab === "speed" ? (
                    selectedSegment ? (
                      <>
                        <div style={{ display: "flex", justifyContent: "space-between" }}><span style={{ color: "#a1a1aa" }}>Tốc độ đoạn</span><strong style={{ color: "#fff" }}>{Number(selectedSegment.speed).toFixed(2)}x</strong></div>
                        <input type="range" min="0.25" max="3.0" step="0.05" value={selectedSegment.speed} onChange={(e) => { const sp = Number(e.target.value); commitProject((p) => ({ ...p, segments: p.segments.map((s) => (s.id === selectedSegment.id ? { ...s, speed: sp } : s)) })); }} />
                        <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: "4px" }}>
                          {[0.5, 0.75, 1.0, 1.25, 1.5, 2.0].map((sp) => (
                            <button key={sp} type="button" style={pill(Math.abs(selectedSegment.speed - sp) < 0.02)} onClick={() => commitProject((p) => ({ ...p, segments: p.segments.map((s) => (s.id === selectedSegment.id ? { ...s, speed: sp } : s)) }))}>{sp}x</button>
                          ))}
                        </div>
                        <div style={{ color: "#71717a", fontSize: "10.5px" }}>
                          Thời lượng: <strong style={{ color: "#e4e4e7" }}>{((selectedSegment.end - selectedSegment.start) / selectedSegment.speed).toFixed(1)}s</strong>
                        </div>
                      </>
                    ) : <span style={{ color: "#71717a" }}>Chọn đoạn video trên Timeline.</span>
                  ) : inspectorTab === "audio" ? (
                    <>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                        <span style={{ color: "#a1a1aa", fontWeight: 600 }}>Âm thanh gốc</span>
                        <button type="button" style={pill(project.audio.muted)} onClick={() => commitProject((p) => ({ ...p, audio: { ...p.audio, muted: !p.audio.muted } }))}>{project.audio.muted ? "Đã tắt" : "Đang bật"}</button>
                      </div>
                      <label><div style={{ display: "flex", justifyContent: "space-between", color: "#a1a1aa" }}><span>Âm lượng</span><strong style={{ color: "#fff" }}>{Math.round(project.audio.original_volume * 100)}%</strong></div><input type="range" min="0" max="2" step="0.05" value={project.audio.original_volume} disabled={project.audio.muted} onChange={(e) => commitProject((p) => ({ ...p, audio: { ...p.audio, original_volume: Number(e.target.value) } }))} /></label>
                      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "6px" }}>
                        <label><div style={{ display: "flex", justifyContent: "space-between", color: "#a1a1aa" }}><span>Rõ dần</span><strong style={{ color: "#fff" }}>{project.audio.fade_in || 0}s</strong></div><input type="range" min="0" max="3" step="0.2" value={project.audio.fade_in || 0} onChange={(e) => commitProject((p) => ({ ...p, audio: { ...p.audio, fade_in: Number(e.target.value) } }))} /></label>
                        <label><div style={{ display: "flex", justifyContent: "space-between", color: "#a1a1aa" }}><span>Nhỏ dần</span><strong style={{ color: "#fff" }}>{project.audio.fade_out || 0}s</strong></div><input type="range" min="0" max="3" step="0.2" value={project.audio.fade_out || 0} onChange={(e) => commitProject((p) => ({ ...p, audio: { ...p.audio, fade_out: Number(e.target.value) } }))} /></label>
                      </div>
                      <div style={{ borderTop: "1px solid rgba(255,255,255,0.08)", paddingTop: "8px", display: "flex", flexDirection: "column", gap: "6px" }}>
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                          <span style={{ color: "#a1a1aa", fontWeight: 600 }}>Nhạc nền</span>
                          <label style={{ display: "inline-flex", alignItems: "center", gap: "5px", cursor: "pointer" }}><input type="checkbox" checked={project.bgm.enabled} onChange={(e) => commitProject((p) => ({ ...p, bgm: { ...p.bgm, enabled: e.target.checked } }))} />Bật</label>
                        </div>
                        <label><div style={{ display: "flex", justifyContent: "space-between", color: "#a1a1aa" }}><span>Âm lượng</span><strong style={{ color: "#fff" }}>{Math.round(project.bgm.volume * 100)}%</strong></div><input type="range" min="0" max="1.5" step="0.05" value={project.bgm.volume} onChange={(e) => commitProject((p) => ({ ...p, bgm: { ...p.bgm, volume: Number(e.target.value) } }))} /></label>
                        <label style={{ display: "inline-flex", alignItems: "center", gap: "5px", cursor: "pointer", color: "#d4d4d8" }}><input type="checkbox" checked={project.bgm.loop} onChange={(e) => commitProject((p) => ({ ...p, bgm: { ...p.bgm, loop: e.target.checked } }))} />Lặp hết video</label>
                      </div>
                    </>
                  ) : (
                    <>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                        <span style={{ color: "#a1a1aa", fontWeight: 600 }}>Màu sắc</span>
                        <button type="button" className="cc-btn" style={{ height: "20px", fontSize: "10px" }} onClick={() => commitProject((p) => ({ ...p, color: { preset: "none", brightness: 0, contrast: 1, saturation: 1, sharpen: 0, vignette: 0 } }))}>Đặt lại</button>
                      </div>
                      {[
                        ["Độ sáng", "brightness", -0.4, 0.4, 0.02, `${Math.round(project.color.brightness * 100)}%`],
                        ["Tương phản", "contrast", 0.5, 1.8, 0.02, `${Math.round(project.color.contrast * 100)}%`],
                        ["Bão hòa", "saturation", 0, 2.2, 0.05, `${Math.round(project.color.saturation * 100)}%`],
                        ["Sắc nét", "sharpen", 0, 1.8, 0.1, `${project.color.sharpen.toFixed(1)}`],
                        ["Viền tối", "vignette", 0, 1, 0.05, `${Math.round(project.color.vignette * 100)}%`],
                      ].map(([lbl, key, min, max, step, valText]) => (
                        <label key={key}><div style={{ display: "flex", justifyContent: "space-between", color: "#a1a1aa" }}><span>{lbl}</span><strong style={{ color: "#fff" }}>{valText}</strong></div><input type="range" min={min} max={max} step={step} value={project.color[key]} onChange={(e) => commitProject((p) => ({ ...p, color: { ...p.color, [key]: Number(e.target.value) } }))} /></label>
                      ))}
                    </>
                  )}
                </div>
              </aside>
            </div>

            {/* DRAGGABLE SPLIT DIVIDER */}
            {showTimeline && (
              <div className="cc-split" title="Kéo lên / xuống chỉnh chiều cao Timeline" onPointerDown={(e) => { e.preventDefault(); dragSplitRef.current = { startY: e.clientY, startHeight: timelineHeight }; }}>
                <span style={{ width: "44px", height: "4px", borderRadius: "999px", background: "rgba(255,255,255,0.24)", transition: "all 0.14s" }} />
              </div>
            )}

            {/* 3. ARTISTIC ROUNDED FLOATING CAPCUT MULTI-TRACK TIMELINE */}
            <section style={{ height: showTimeline ? `${timelineHeight}px` : "38px", borderRadius: "14px 4px 14px 4px", border: "1px solid rgba(255,255,255,0.09)", background: "#111115", display: "flex", flexDirection: "column", flexShrink: 0, overflow: "hidden" }}>
              {/* Minimal Timeline Action Bar (36px) */}
              <div style={{ height: "36px", padding: "0 12px", borderBottom: showTimeline ? "1px solid rgba(255,255,255,0.07)" : "none", background: "#141419", display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", flexShrink: 0 }}>
                <div style={{ display: "flex", alignItems: "center", gap: "5px", overflow: "hidden" }}>
                  <button type="button" className="cc-btn" disabled={!canUndo} onClick={undo} title="Hoàn tác (Ctrl+Z)">↶</button>
                  <button type="button" className="cc-btn" disabled={!canRedo} onClick={redo} title="Làm lại (Ctrl+Y)">↷</button>
                  <span style={{ width: "1px", height: "14px", background: "rgba(255,255,255,0.1)", margin: "0 2px" }} />
                  <button type="button" className="cc-btn" onClick={splitAtPlayhead} title="Tách đoạn (S / Ctrl+B)">Tách</button>
                  <button type="button" className="cc-btn" onClick={trimLeftAtPlayhead} title="Cắt bỏ trái (Q)">Cắt trái</button>
                  <button type="button" className="cc-btn" onClick={trimRightAtPlayhead} title="Cắt bỏ phải (W)">Cắt phải</button>
                  <button type="button" className="cc-btn" onClick={duplicateSelected} title="Nhân bản">Nhân bản</button>
                  <button type="button" className="cc-btn" onClick={deleteSelected} title="Xóa (Del)">Xóa</button>
                  {deletedSegCount > 0 && (
                    <button type="button" className="cc-btn" onClick={() => commitProject((p) => ({ ...p, segments: p.segments.map((s) => ({ ...s, deleted: false })) }))}>
                      Khôi phục ({deletedSegCount})
                    </button>
                  )}
                </div>

                <div style={{ display: "flex", alignItems: "center", gap: "5px", flexShrink: 0 }}>
                  <button type="button" className={`cc-btn ${magnetSnap ? "active" : ""}`} onClick={() => setMagnetSnap((v) => !v)} title="Tự hít mép clip">Hít</button>
                  {showTimeline && (
                    <>
                      <button type="button" className="cc-btn" style={{ padding: "0 7px" }} onClick={() => setTimelineZoom((z) => Math.max(1, Number((z - 0.4).toFixed(1))))}>−</button>
                      <input type="range" min="1" max="5" step="0.2" value={timelineZoom} onChange={(e) => setTimelineZoom(Number(e.target.value))} style={{ width: "74px", margin: 0 }} />
                      <button type="button" className="cc-btn" style={{ padding: "0 7px" }} onClick={() => setTimelineZoom((z) => Math.min(5, Number((z + 0.4).toFixed(1))))}>+</button>
                      <button type="button" className="cc-btn" style={{ fontSize: "10.5px" }} onClick={() => setTimelineZoom(1.0)}>Vừa</button>
                    </>
                  )}
                  <button type="button" className="cc-btn" style={{ fontSize: "10.5px" }} onClick={() => setShowTimeline((v) => !v)}>
                    {showTimeline ? "Thu gọn" : "Mở"}
                  </button>
                </div>
              </div>

              {showTimeline && (
                <div className="cc-scroll" style={{ flex: 1, minHeight: 0, overflowY: "auto", overflowX: "hidden", display: "grid", gridTemplateColumns: "114px minmax(0, 1fr)" }}>
                  {/* Monochrome Rounded Track Labels */}
                  <div style={{ borderRight: "1px solid rgba(255,255,255,0.08)", background: "#111115", display: "flex", flexDirection: "column", fontSize: "10.5px", color: "#a1a1aa", userSelect: "none" }}>
                    <div style={{ height: "26px", padding: "0 12px", display: "flex", alignItems: "center", borderBottom: "1px solid rgba(255,255,255,0.06)", fontSize: "9.5px", fontWeight: 700, color: "#71717a", lineHeight: 1, flexShrink: 0 }}>TIMELINE</div>
                    <div style={{ height: "34px", padding: "0 12px", display: "flex", alignItems: "center", borderBottom: "1px solid rgba(255,255,255,0.05)", whiteSpace: "nowrap", flexShrink: 0 }}>
                      {project.texts.length > 0 ? `Văn bản (${project.texts.length})` : srtCues.length > 0 ? `Phụ đề (${srtCues.length})` : "Văn bản (0)"}
                    </div>
                    <div style={{ height: "30px", padding: "0 12px", display: "flex", alignItems: "center", borderBottom: "1px solid rgba(255,255,255,0.05)", whiteSpace: "nowrap", flexShrink: 0 }}>Che / Nhãn ({project.blurs.length + project.stickers.length})</div>
                    <div style={{ height: "50px", padding: "0 12px", display: "flex", alignItems: "center", borderBottom: "1px solid rgba(255,255,255,0.07)", color: "#ffffff", fontWeight: 700, background: "rgba(255,255,255,0.03)", whiteSpace: "nowrap", flexShrink: 0 }}>Video ({activeSegments.length})</div>
                    <div style={{ height: "34px", padding: "0 12px", display: "flex", alignItems: "center", borderBottom: hasBgmTrack ? "1px solid rgba(255,255,255,0.05)" : "none", whiteSpace: "nowrap", flexShrink: 0 }}>Âm thanh</div>
                    {hasBgmTrack && (
                      <div style={{ height: "28px", padding: "0 12px", display: "flex", alignItems: "center", whiteSpace: "nowrap", flexShrink: 0 }}>Nhạc nền</div>
                    )}
                  </div>

                  {/* Monochrome Scrollable & Scrubbable Track Lanes */}
                  <div
                    className="cc-scroll"
                    style={{ overflowX: "auto", overflowY: "hidden", position: "relative" }}
                    onWheel={(e) => {
                      if (e.ctrlKey) {
                        e.preventDefault();
                        setTimelineZoom((z) => Math.max(1, Math.min(5, Number((z + (e.deltaY < 0 ? 0.25 : -0.25)).toFixed(2)))));
                      }
                    }}
                  >
                    <div ref={timelineRef} style={{ position: "relative", width: `${Math.max(100, Math.round(timelineZoom * 100))}%`, minWidth: "100%", height: `${26 + 34 + 30 + 50 + 34 + (hasBgmTrack ? 28 : 0)}px`, userSelect: "none" }}>
                      {/* Scrubbable Ruler (26px) */}
                      <div
                        onPointerDown={(e) => {
                          e.preventDefault();
                          const rect = e.currentTarget.getBoundingClientRect();
                          seekOutputTime(Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)) * totalDur);
                          dragTimelineRef.current = { trackType: "playhead", mode: "scrub" };
                        }}
                        style={{ height: "26px", borderBottom: "1px solid rgba(255,255,255,0.08)", position: "relative", cursor: "ew-resize", background: "#0b0b0e" }}
                      >
                        {Array.from({ length: 9 }, (_, idx) => {
                          const pct = idx * 12.5;
                          const t = (totalDur * idx) / 8;
                          return (
                            <span key={idx} style={{ position: "absolute", left: `${pct}%`, top: "6px", transform: idx === 8 ? "translateX(-100%)" : "none", fontSize: "9.5px", color: "#71717a", paddingLeft: idx === 0 ? "10px" : "4px", paddingRight: idx === 8 ? "6px" : 0, borderLeft: idx === 0 ? "none" : "1px solid rgba(255,255,255,0.1)", fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap", lineHeight: 1 }}>
                              {fmtTime(t)}
                            </span>
                          );
                        })}
                      </div>

                      {/* Track 1: Editable Text OR Auto-loaded SRT Subtitle Cues (34px) */}
                      <div style={{ height: "34px", borderBottom: "1px solid rgba(255,255,255,0.05)", position: "relative" }} onDoubleClick={() => addTextOverlay(null)}>
                        {project.texts.length > 0 ? (
                          project.texts.map((txt) => {
                            const isSel = selected.type === "text" && selected.id === txt.id;
                            return (
                              <div
                                key={txt.id}
                                onPointerDown={(e) => {
                                  e.stopPropagation();
                                  setSelected({ type: "text", id: txt.id });
                                  setSelectedSrtIdx(null);
                                  seekOutputTime(txt.start);
                                  dragTimelineRef.current = { trackType: "text", mode: "move", id: txt.id, startX: e.clientX, origStart: txt.start, origEnd: txt.end };
                                }}
                                style={{ position: "absolute", left: `${(txt.start / totalDur) * 100}%`, width: `${Math.max(1.2, ((txt.end - txt.start) / totalDur) * 100)}%`, top: "4px", height: "26px", borderRadius: "9px 2px 9px 2px", background: isSel ? "#ffffff" : "#27272c", border: `1px solid ${isSel ? "#ffffff" : "rgba(255,255,255,0.22)"}`, padding: "0 9px", display: "flex", alignItems: "center", fontSize: "10.5px", color: isSel ? "#09090b" : "#f4f4f5", fontWeight: isSel ? 700 : 500, overflow: "hidden", cursor: "grab" }}
                              >
                                <div onPointerDown={(e) => { e.stopPropagation(); dragTimelineRef.current = { trackType: "text", mode: "left", id: txt.id, startX: e.clientX, origStart: txt.start, origEnd: txt.end }; }} style={{ position: "absolute", left: 0, top: 0, bottom: 0, width: "7px", cursor: "ew-resize" }} />
                                <span style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{txt.text}</span>
                                <div onPointerDown={(e) => { e.stopPropagation(); dragTimelineRef.current = { trackType: "text", mode: "right", id: txt.id, startX: e.clientX, origStart: txt.start, origEnd: txt.end }; }} style={{ position: "absolute", right: 0, top: 0, bottom: 0, width: "7px", cursor: "ew-resize" }} />
                              </div>
                            );
                          })
                        ) : (
                          srtCues.slice(0, 250).map((cue, idx) => {
                            const isSel = selectedSrtIdx === idx;
                            const leftPct = (Math.max(0, Number(cue.start || 0)) / totalDur) * 100;
                            const widthPct = Math.max(1.0, ((Math.max(0.2, Number(cue.end || 1) - Number(cue.start || 0))) / totalDur) * 100);
                            return (
                              <div
                                key={`srt_${idx}`}
                                title={cue.text}
                                onClick={() => {
                                  setSelectedSrtIdx(idx);
                                  seekOutputTime(Number(cue.start || 0));
                                }}
                                style={{
                                  position: "absolute",
                                  left: `${leftPct}%`,
                                  width: `${widthPct}%`,
                                  top: "4px",
                                  height: "26px",
                                  borderRadius: "9px 2px 9px 2px",
                                  background: isSel ? "#ffffff" : "#1d1d22",
                                  border: `1px solid ${isSel ? "#ffffff" : "rgba(255,255,255,0.18)"}`,
                                  padding: "0 7px",
                                  display: "flex",
                                  alignItems: "center",
                                  fontSize: "10px",
                                  color: isSel ? "#09090b" : "#e4e4e7",
                                  fontWeight: isSel ? 700 : 500,
                                  overflow: "hidden",
                                  cursor: "pointer",
                                }}
                              >
                                <span style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{cue.text}</span>
                              </div>
                            );
                          })
                        )}
                      </div>

                      {/* Track 2: Blur / Stickers (30px) */}
                      <div style={{ height: "30px", borderBottom: "1px solid rgba(255,255,255,0.05)", position: "relative" }} onDoubleClick={() => addBlurRegion("blur")}>
                        {[
                          ...project.blurs.map((b) => ({ ...b, _t: "blur", _label: b.kind === "solid" ? "Che đen" : b.kind === "mosaic" ? "Mosaic" : "Làm mờ" })),
                          ...project.stickers.map((s) => ({ ...s, _t: "sticker", _label: s.name || "Logo" })),
                        ].map((ov) => {
                          const isSel = selected.type === ov._t && selected.id === ov.id;
                          return (
                            <div
                              key={ov.id}
                              onPointerDown={(e) => {
                                e.stopPropagation();
                                setSelected({ type: ov._t, id: ov.id });
                                setSelectedSrtIdx(null);
                                seekOutputTime(ov.start);
                                dragTimelineRef.current = { trackType: ov._t, mode: "move", id: ov.id, startX: e.clientX, origStart: ov.start, origEnd: ov.end };
                              }}
                              style={{ position: "absolute", left: `${(ov.start / totalDur) * 100}%`, width: `${Math.max(1.5, ((ov.end - ov.start) / totalDur) * 100)}%`, top: "3px", height: "24px", borderRadius: "9px 2px 9px 2px", background: isSel ? "#ffffff" : "#222227", border: `1px solid ${isSel ? "#ffffff" : "rgba(255,255,255,0.2)"}`, padding: "0 8px", display: "flex", alignItems: "center", fontSize: "10px", color: isSel ? "#09090b" : "#e4e4e7", fontWeight: isSel ? 700 : 500, overflow: "hidden", cursor: "grab" }}
                            >
                              <div onPointerDown={(e) => { e.stopPropagation(); dragTimelineRef.current = { trackType: ov._t, mode: "left", id: ov.id, startX: e.clientX, origStart: ov.start, origEnd: ov.end }; }} style={{ position: "absolute", left: 0, top: 0, bottom: 0, width: "7px", cursor: "ew-resize" }} />
                              <span style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{ov._label}</span>
                              <div onPointerDown={(e) => { e.stopPropagation(); dragTimelineRef.current = { trackType: ov._t, mode: "right", id: ov.id, startX: e.clientX, origStart: ov.start, origEnd: ov.end }; }} style={{ position: "absolute", right: 0, top: 0, bottom: 0, width: "7px", cursor: "ew-resize" }} />
                            </div>
                          );
                        })}
                      </div>

                      {/* Track 3: Main Video Track with Rounded Left/Right Trim Handles (50px) */}
                      <div style={{ height: "50px", borderBottom: "1px solid rgba(255,255,255,0.07)", background: "rgba(255,255,255,0.02)", position: "relative", display: "flex", alignItems: "center", padding: "5px 4px", gap: "4px" }}>
                        {activeSegments.map((seg, idx) => {
                          const isSel = selected.type === "segment" && selected.id === seg.id;
                          const maxSrcDur = Number((useSource ? inspectData?.source_probe?.duration : inspectData?.probe?.duration) || (seg.end + 10));
                          return (
                            <div
                              key={seg.id}
                              onClick={() => { setSelected({ type: "segment", id: seg.id }); setSelectedSrtIdx(null); seekOutputTime(seg.outStart); }}
                              style={{
                                position: "relative",
                                width: `${(seg.outDur / totalDur) * 100}%`,
                                height: "40px",
                                borderRadius: "11px 3px 11px 3px",
                                background: isSel ? "#24242a" : "#18181d",
                                border: isSel ? "1.5px solid #ffffff" : "1px solid rgba(255,255,255,0.16)",
                                padding: "0 14px",
                                display: "flex",
                                alignItems: "center",
                                justifyContent: "space-between",
                                fontSize: "11px",
                                color: "#fafafa",
                                cursor: "pointer",
                                overflow: "hidden",
                              }}
                            >
                              {/* Left Trim Handle */}
                              <div
                                className="cc-trim-handle"
                                title="Kéo để cắt đầu đoạn video"
                                style={{ left: "3px" }}
                                onPointerDown={(e) => {
                                  e.stopPropagation();
                                  setSelected({ type: "segment", id: seg.id });
                                  dragTimelineRef.current = { trackType: "segment", mode: "left", id: seg.id, startX: e.clientX, origStart: seg.start, origEnd: seg.end, origSpeed: seg.speed, maxEnd: maxSrcDur };
                                }}
                              />
                              <div style={{ display: "flex", flexDirection: "column", minWidth: 0 }}>
                                <span style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", fontWeight: 600 }}>Đoạn {idx + 1} · {fmtTime(seg.start)}–{fmtTime(seg.end)}</span>
                                <span style={{ fontSize: "9.5px", color: "#a1a1aa" }}>{((seg.end - seg.start) / seg.speed).toFixed(1)}s</span>
                              </div>
                              {Math.abs(seg.speed - 1) > 0.01 && (
                                <span style={{ padding: "2px 7px", borderRadius: "999px", background: "#ffffff", color: "#09090b", fontSize: "9.5px", fontWeight: 700, flexShrink: 0 }}>
                                  {seg.speed.toFixed(2)}x
                                </span>
                              )}
                              {/* Right Trim Handle */}
                              <div
                                className="cc-trim-handle"
                                title="Kéo để cắt đuôi đoạn video"
                                style={{ right: "3px" }}
                                onPointerDown={(e) => {
                                  e.stopPropagation();
                                  setSelected({ type: "segment", id: seg.id });
                                  dragTimelineRef.current = { trackType: "segment", mode: "right", id: seg.id, startX: e.clientX, origStart: seg.start, origEnd: seg.end, origSpeed: seg.speed, maxEnd: maxSrcDur };
                                }}
                              />
                            </div>
                          );
                        })}
                      </div>

                      {/* Track 4: Audio Track (34px, rounded monochrome waveform) */}
                      <div style={{ height: "34px", borderBottom: hasBgmTrack ? "1px solid rgba(255,255,255,0.05)" : "none", position: "relative", display: "flex", alignItems: "center", padding: "0 4px" }} onClick={() => { setSelected({ type: "segment", id: activeSegments[0]?.id || "" }); setSelectedSrtIdx(null); setInspectorTab("audio"); }}>
                        <div
                          style={{
                            flex: 1,
                            height: "24px",
                            borderRadius: "9px 2px 9px 2px",
                            background: project.audio.muted
                              ? "rgba(255,255,255,0.03)"
                              : "repeating-linear-gradient(90deg, rgba(255,255,255,0.12) 0px, rgba(255,255,255,0.12) 2px, rgba(255,255,255,0.04) 2px, rgba(255,255,255,0.04) 6px)",
                            border: "1px solid rgba(255,255,255,0.14)",
                            padding: "0 10px",
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            fontSize: "10px",
                            color: project.audio.muted ? "#71717a" : "#e4e4e7",
                            cursor: "pointer",
                            whiteSpace: "nowrap",
                            overflow: "hidden",
                          }}
                        >
                          <span>{project.audio.muted ? "Âm thanh gốc · Đã tắt" : `Âm thanh gốc · ${Math.round(project.audio.original_volume * 100)}%`}</span>
                          <span style={{ color: "#a1a1aa" }}>{fmtTime(totalDur)}</span>
                        </div>
                      </div>

                      {/* Track 5: Optional BGM Track */}
                      {hasBgmTrack && (
                        <div style={{ height: "28px", position: "relative", display: "flex", alignItems: "center", padding: "0 4px" }} onClick={() => { setAssetTab("audio"); setInspectorTab("audio"); }}>
                          <div style={{ flex: 1, height: "20px", borderRadius: "7px", background: "#1c1c21", border: "1px solid rgba(255,255,255,0.18)", padding: "0 10px", display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: "10px", color: "#e4e4e7", cursor: "pointer", whiteSpace: "nowrap", overflow: "hidden" }}>
                            <span>Nhạc nền · {project.bgm.custom_name || project.bgm.preset} ({Math.round(project.bgm.volume * 100)}%)</span>
                            <span style={{ color: "#a1a1aa" }}>{project.bgm.loop ? "Lặp" : "1 lần"}</span>
                          </div>
                        </div>
                      )}

                      {/* Draggable White Playhead Cap & Line */}
                      <div style={{ position: "absolute", top: 0, bottom: 0, left: `${Math.max(0, Math.min(100, (playhead / totalDur) * 100))}%`, width: "2px", background: "#ffffff", pointerEvents: "none", zIndex: 15 }}>
                        <div
                          onPointerDown={(e) => {
                            e.stopPropagation();
                            e.preventDefault();
                            dragTimelineRef.current = { trackType: "playhead", mode: "scrub" };
                          }}
                          title="Kéo kim phát tua video"
                          style={{ position: "absolute", top: "2px", left: "-6px", width: "14px", height: "14px", borderRadius: "999px", background: "#ffffff", boxShadow: "0 2px 8px rgba(0,0,0,0.65)", pointerEvents: "auto", cursor: "ew-resize" }}
                        />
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
      if (detail?.video_id) setTarget(detail);
    };
    window.addEventListener(CAPCUT_EDITOR_EVENT, onOpen);
    return () => window.removeEventListener(CAPCUT_EDITOR_EVENT, onOpen);
  }, []);

  if (!target || !client) return null;
  return <CapCutManualEditor client={client} item={target} onClose={() => setTarget(null)} />;
}
