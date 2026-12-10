"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

export const CAPCUT_EDITOR_EVENT = "reupai:open-capcut-editor";

export function openCapCutManualEditor(item) {
  if (typeof window === "undefined" || !item?.video_id) return;
  window.dispatchEvent(new CustomEvent(CAPCUT_EDITOR_EVENT, { detail: item }));
}

const COLOR_PRESETS = [
  { key: "none", label: "Gốc", css: "" },
  { key: "cinematic", label: "Điện ảnh", css: "contrast(1.14) saturate(0.92) brightness(0.98)" },
  { key: "warm", label: "Ấm áp", css: "sepia(0.18) saturate(1.18) brightness(1.02)" },
  { key: "cool", label: "Lạnh", css: "hue-rotate(-12deg) saturate(1.08) contrast(1.05)" },
  { key: "vivid", label: "Rực rỡ", css: "contrast(1.15) saturate(1.38) brightness(1.03)" },
  { key: "bw", label: "Đen trắng", css: "grayscale(1) contrast(1.18)" },
  { key: "vintage", label: "Hoài cổ", css: "sepia(0.55) contrast(0.95) brightness(1.03)" },
  { key: "anime", label: "Anime nét", css: "contrast(1.12) saturate(1.28)" },
];

const TEXT_PRESETS = [
  { label: "Trắng viền đen", color: "#ffffff", outline_color: "#000000", outline_width: 3, bg_color: "#000000", bg_opacity: 0, bold: true },
  { label: "Vàng nổi bật", color: "#fde047", outline_color: "#000000", outline_width: 3.5, bg_color: "#000000", bg_opacity: 0, bold: true },
  { label: "Nền hộp đen", color: "#ffffff", outline_color: "#000000", outline_width: 0, bg_color: "#000000", bg_opacity: 0.72, bold: true },
  { label: "Neon Đỏ", color: "#ffffff", outline_color: "#ef4444", outline_width: 4, bg_color: "#000000", bg_opacity: 0, bold: true },
  { label: "Tin tức Vàng", color: "#111111", outline_color: "#fde047", outline_width: 0, bg_color: "#facc15", bg_opacity: 0.94, bold: true },
  { label: "Tối giản", color: "#f8fafc", outline_color: "#0f172a", outline_width: 1.5, bg_color: "#000000", bg_opacity: 0, bold: false },
];

const ASPECT_OPTIONS = [
  { key: "original", label: "Gốc" },
  { key: "16:9", label: "16:9 YT" },
  { key: "9:16", label: "9:16 Short" },
  { key: "1:1", label: "1:1 Vuông" },
  { key: "4:5", label: "4:5 FB" },
];

function fmtTime(sec) {
  const s = Math.max(0, Number(sec) || 0);
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, "0")}:${rem.toFixed(1).padStart(4, "0")}`;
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

  const [activeTab, setActiveTab] = useState("video");
  const [selected, setSelected] = useState({ type: "segment", id: "seg_init" });
  const [playhead, setPlayhead] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [timelineZoom, setTimelineZoom] = useState(1.0);

  // Window & workspace layout state (windowed default, fullscreen, or minimized floating dock)
  const [viewMode, setViewMode] = useState("windowed"); // "windowed" | "fullscreen" | "minimized"
  const [showInspector, setShowInspector] = useState(true);
  const [showTimeline, setShowTimeline] = useState(true);
  const [showExportSettings, setShowExportSettings] = useState(false);
  const [openSections, setOpenSections] = useState({
    canvas: true,
    speed: true,
    transform: false,
    fade: false,
    colorFine: false,
  });
  const toggleSection = (key) => setOpenSections((prev) => ({ ...prev, [key]: !prev[key] }));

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

  // Load inspect info & resolve video stream URL
  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError("");
    setNotice("");
    setRenderTask(null);
    setRenderedPreviewUrl("");
    setShowRenderedResult(false);
    historyRef.current = { past: [], future: [] };

    client
      .json("/api/studio/manual-edit/inspect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          video_id: item.video_id,
          channel: item.channel || "default",
          mode: item.mode || "voiceover",
        }),
      })
      .then(async (data) => {
        if (!alive) return;
        setInspectData(data);
        const startWithSource = !data.has_output && data.has_source;
        setUseSource(startWithSource);
        setReplaceOutput(Boolean(data.has_output));
        const streamPath = startWithSource ? data.source_stream_path : data.output_stream_path;
        const resolvedUrl = streamPath ? await client.mediaUrl(streamPath) : "";
        if (!alive) return;
        setVideoUrl(resolvedUrl);
        const dur = Number((startWithSource ? data.source_probe?.duration : data.probe?.duration) || 10);
        const initProj = makeDefaultProject(dur);
        // When starting from raw source (no AI subs burned in), auto-load Vietnamese SRT cues onto Text Track
        if (startWithSource && Array.isArray(data.subtitles) && data.subtitles.length) {
          initProj.texts = data.subtitles.slice(0, 120).map((cue, idx) => ({
            id: `txt_${idx}_${Date.now()}`,
            text: cue.text,
            start: Number(cue.start) || 0,
            end: Math.max((Number(cue.start) || 0) + 0.3, Number(cue.end) || 2),
            x: 50,
            y: 86,
            font_size: 34,
            color: "#ffffff",
            outline_color: "#000000",
            outline_width: 3,
            bg_color: "#000000",
            bg_opacity: 0,
            bold: true,
          }));
        }
        setProject(initProj);
        setSelected({ type: "segment", id: initProj.segments[0].id });
        setPlayhead(0);
      })
      .catch((err) => {
        if (alive) setError(err?.message || "Không tải được dữ liệu video để chỉnh sửa thủ công.");
      })
      .finally(() => {
        if (alive) setLoading(false);
      });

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
      commitProject((prev) => ({
        ...prev,
        segments: [{ id: `seg_${Date.now()}`, start: 0, end: dur, speed: 1.0, deleted: false }],
      }));
      setNotice(nextUseSource ? "Đã chuyển sang chỉnh trực tiếp trên Video gốc (chưa có phụ đề/hiệu ứng AI)." : "Đã chuyển sang chỉnh trên Thành phẩm AI.");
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
    // Current source time entered a deleted segment -> jump to next active segment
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

  // Split active segment at current playhead
  const splitAtPlayhead = useCallback(() => {
    const { seg, srcTime } = outputToSourceTime(playhead, activeSegments);
    if (!seg) return;
    if (srcTime - seg.start < 0.25 || seg.end - srcTime < 0.25) {
      setNotice("Hãy di chuyển kim phát vào giữa đoạn video (cách mép ít nhất 0.25 giây) để tách.");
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
    setNotice(`Đã tách video tại ${fmtTime(playhead)}. Bạn có thể xóa hoặc chỉnh tốc độ từng đoạn riêng.`);
  }, [activeSegments, commitProject, playhead]);

  const deleteSelected = useCallback(() => {
    if (!selected?.id) return;
    if (selected.type === "segment") {
      const activeCount = project.segments.filter((s) => !s.deleted).length;
      if (activeCount <= 1) {
        setNotice("Cần giữ lại ít nhất 1 đoạn video. Hãy tách (S) trước nếu muốn cắt bỏ một phần.");
        return;
      }
      commitProject((prev) => ({
        ...prev,
        segments: prev.segments.map((s) => (s.id === selected.id ? { ...s, deleted: true } : s)),
      }));
      const remaining = project.segments.find((s) => !s.deleted && s.id !== selected.id);
      if (remaining) setSelected({ type: "segment", id: remaining.id });
      setNotice("Đã cắt bỏ đoạn đã chọn (bạn có thể bấm Hoàn tác hoặc Khôi phục cắt bất cứ lúc nào).");
    } else if (selected.type === "text") {
      commitProject((prev) => ({ ...prev, texts: prev.texts.filter((t) => t.id !== selected.id) }));
      setSelected({ type: "segment", id: activeSegments[0]?.id || "" });
    } else if (selected.type === "blur") {
      commitProject((prev) => ({ ...prev, blurs: prev.blurs.filter((b) => b.id !== selected.id) }));
      setSelected({ type: "segment", id: activeSegments[0]?.id || "" });
    } else if (selected.type === "sticker") {
      commitProject((prev) => ({ ...prev, stickers: prev.stickers.filter((s) => s.id !== selected.id) }));
      setSelected({ type: "segment", id: activeSegments[0]?.id || "" });
    }
  }, [activeSegments, commitProject, project.segments, selected]);

  const addTextOverlay = () => {
    const start = Number(Math.min(Math.max(0, playhead), Math.max(0, totalDur - 0.5)).toFixed(2));
    const end = Number(Math.min(totalDur, start + 3.5).toFixed(2));
    const id = `txt_${Date.now()}`;
    const entry = {
      id,
      text: "Nhập chữ của bạn…",
      start,
      end,
      x: 50,
      y: 80,
      font_size: 40,
      color: "#ffffff",
      outline_color: "#000000",
      outline_width: 3,
      bg_color: "#000000",
      bg_opacity: 0,
      bold: true,
    };
    commitProject((prev) => ({ ...prev, texts: [...prev.texts, entry] }));
    setSelected({ type: "text", id });
    setActiveTab("text");
    setNotice("Đã thêm lớp chữ tại kim phát — kéo trực tiếp trên video để đổi vị trí.");
  };

  const loadAiSubtitlesToTrack = () => {
    const subs = inspectData?.subtitles || [];
    if (!subs.length) {
      setNotice("Video này chưa có dữ liệu phụ đề SRT tiếng Việt trên máy.");
      return;
    }
    const items = subs.slice(0, 150).map((cue, idx) => ({
      id: `srt_${idx}_${Date.now()}`,
      text: cue.text,
      start: Math.max(0, Number(cue.start) || 0),
      end: Math.min(totalDur, Math.max((Number(cue.start) || 0) + 0.25, Number(cue.end) || 2)),
      x: 50,
      y: 86,
      font_size: 34,
      color: "#ffffff",
      outline_color: "#000000",
      outline_width: 3,
      bg_color: "#000000",
      bg_opacity: 0,
      bold: true,
    }));
    commitProject((prev) => ({ ...prev, texts: items }));
    if (items[0]) setSelected({ type: "text", id: items[0].id });
    setActiveTab("text");
    setNotice(`Đã nạp ${items.length} câu phụ đề tiếng Việt lên Track Chữ để bạn chỉnh tay từng câu.`);
  };

  const addBlurRegion = () => {
    const start = Number(Math.min(Math.max(0, playhead), Math.max(0, totalDur - 0.5)).toFixed(2));
    const end = Number(Math.min(totalDur, start + 5.0).toFixed(2));
    const id = `blur_${Date.now()}`;
    const entry = { id, x: 15, y: 76, w: 70, h: 14, start, end, kind: "blur", strength: 18 };
    commitProject((prev) => ({ ...prev, blurs: [...prev.blurs, entry] }));
    setSelected({ type: "blur", id });
    setActiveTab("overlay");
    setNotice("Đã thêm vùng làm mờ — kéo khung tím hoặc góc dưới-phải ngay trên video để chỉnh.");
  };

  const handleStickerUpload = (event) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result || "");
      if (!dataUrl.startsWith("data:image/")) {
        setError("Vui lòng chọn file ảnh PNG, JPG hoặc WebP.");
        return;
      }
      const id = `stk_${Date.now()}`;
      const entry = {
        id,
        name: file.name,
        data_url: dataUrl,
        x: 84,
        y: 14,
        w: 18,
        opacity: 1.0,
        start: 0,
        end: Number(totalDur.toFixed(2)),
      };
      commitProject((prev) => ({ ...prev, stickers: [...prev.stickers, entry] }));
      setSelected({ type: "sticker", id });
      setActiveTab("overlay");
      setNotice(`Đã chèn Logo/Sticker “${file.name}” — kéo thả trực tiếp trên video.`);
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
      setNotice(`Đã nạp file âm thanh “${file.name}” vào Track Nhạc nền.`);
    };
    reader.readAsDataURL(file);
  };

  // Keyboard shortcuts (inactive while minimized so user can work normally in main app)
  useEffect(() => {
    if (viewMode === "minimized") return undefined;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (event) => {
      const tag = String(event.target?.tagName || "").toLowerCase();
      const typing = tag === "input" || tag === "textarea" || tag === "select";
      if (event.key === "Escape") {
        if (showExportSettings) {
          setShowExportSettings(false);
          return;
        }
        if (rendering) {
          setViewMode("minimized");
          return;
        }
        onClose();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z" && !typing) {
        event.preventDefault();
        if (event.shiftKey) redo();
        else undo();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "y" && !typing) {
        event.preventDefault();
        redo();
        return;
      }
      if (typing) return;
      if (event.code === "Space") {
        event.preventDefault();
        togglePlay();
      } else if (event.key.toLowerCase() === "s") {
        event.preventDefault();
        splitAtPlayhead();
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
  }, [deleteSelected, onClose, playhead, redo, rendering, seekOutputTime, showExportSettings, splitAtPlayhead, togglePlay, undo, viewMode]);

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
              ? { ...t, x: Math.max(4, Math.min(96, Number((drag.origX + dxPct).toFixed(1)))), y: Math.max(4, Math.min(96, Number((drag.origY + dyPct).toFixed(1)))) }
              : t,
          ),
        };
      }
      if (drag.kind === "sticker") {
        return {
          ...prev,
          stickers: prev.stickers.map((s) =>
            s.id === drag.id
              ? { ...s, x: Math.max(4, Math.min(96, Number((drag.origX + dxPct).toFixed(1)))), y: Math.max(4, Math.min(96, Number((drag.origY + dyPct).toFixed(1)))) }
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

  const onStagePointerUp = () => {
    dragCanvasRef.current = null;
  };

  // Timeline block dragging (move / resize start / resize end)
  const onTimelinePointerMove = (event) => {
    const drag = dragTimelineRef.current;
    const track = timelineRef.current;
    if (!drag || !track) return;
    const rect = track.getBoundingClientRect();
    if (!rect.width) return;
    const deltaSec = ((event.clientX - drag.startX) / rect.width) * totalDur;

    setProject((prev) => {
      const listKey = drag.trackType === "text" ? "texts" : drag.trackType === "blur" ? "blurs" : "stickers";
      return {
        ...prev,
        [listKey]: prev[listKey].map((entry) => {
          if (entry.id !== drag.id) return entry;
          if (drag.mode === "move") {
            const dur = drag.origEnd - drag.origStart;
            const ns = Math.max(0, Math.min(totalDur - dur, drag.origStart + deltaSec));
            return { ...entry, start: Number(ns.toFixed(2)), end: Number((ns + dur).toFixed(2)) };
          }
          if (drag.mode === "left") {
            const ns = Math.max(0, Math.min(drag.origEnd - 0.2, drag.origStart + deltaSec));
            return { ...entry, start: Number(ns.toFixed(2)) };
          }
          if (drag.mode === "right") {
            const ne = Math.max(drag.origStart + 0.2, Math.min(totalDur, drag.origEnd + deltaSec));
            return { ...entry, end: Number(ne.toFixed(2)) };
          }
          return entry;
        }),
      };
    });
  };

  const onTimelinePointerUp = () => {
    dragTimelineRef.current = null;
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
                : "Xuất video thủ công thành công! Bạn có thể xem trước hoặc tải MP4 ngay bên dưới.",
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

  // Compute CSS preview styles matching FFmpeg filters
  const presetObj = COLOR_PRESETS.find((p) => p.key === project.color.preset) || COLOR_PRESETS[0];
  const cssFilter = [
    presetObj.css,
    `brightness(${(1 + Number(project.color.brightness || 0)).toFixed(2)})`,
    `contrast(${Number(project.color.contrast ?? 1).toFixed(2)})`,
    `saturate(${Number(project.color.saturation ?? 1).toFixed(2)})`,
  ]
    .filter(Boolean)
    .join(" ");

  const tf = project.transform;
  const cssTransform = `translate(${tf.pan_x}%, ${tf.pan_y}%) scale(${tf.zoom}) rotate(${tf.rotate}deg) scaleX(${tf.flip_h ? -1 : 1}) scaleY(${tf.flip_v ? -1 : 1})`;

  const probeW = (useSource ? inspectData?.source_probe?.width : inspectData?.probe?.width) || 1280;
  const probeH = (useSource ? inspectData?.source_probe?.height : inspectData?.probe?.height) || 720;
  const stageAspect =
    project.aspect_ratio === "16:9" ? "16 / 9"
      : project.aspect_ratio === "9:16" ? "9 / 16"
        : project.aspect_ratio === "1:1" ? "1 / 1"
          : project.aspect_ratio === "4:5" ? "4 / 5"
            : `${probeW} / ${probeH}`;

  const selectedSegment = selected.type === "segment" ? project.segments.find((s) => s.id === selected.id) : null;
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
    padding: "4px 9px",
    borderRadius: "6px",
    border: `1px solid ${active ? "rgb(239 68 68 / 68%)" : "rgb(255 255 255 / 11%)"}`,
    background: active ? "rgb(220 38 38 / 24%)" : "rgb(255 255 255 / 4%)",
    color: active ? "#fecaca" : "#cbd5e1",
    fontSize: "11.5px",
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

  const hasCustomTransform = tf.zoom !== 1 || tf.pan_x !== 0 || tf.pan_y !== 0 || tf.rotate !== 0 || tf.flip_h || tf.flip_v;
  const hasCustomFade = Number(project.fade_in || 0) > 0 || Number(project.fade_out || 0) > 0;
  const hasCustomColorFine = project.color.brightness !== 0 || project.color.contrast !== 1 || project.color.saturation !== 1 || project.color.sharpen !== 0 || project.color.vignette !== 0;

  const resLabel = project.resolution === "original" ? "Gốc" : project.resolution;
  const fpsLabel = Number(project.fps) > 0 ? `${project.fps}fps` : "FPS gốc";

  // MINIMIZED FLOATING DOCK PILL (bottom-right) — keeps session & export alive while user uses main app
  if (viewMode === "minimized") {
    return createPortal(
      <div
        role="region"
        aria-label="Studio Thủ công đang thu nhỏ"
        style={{
          position: "fixed",
          right: "18px",
          bottom: "18px",
          zIndex: 1200,
          width: "min(360px, calc(100vw - 28px))",
          padding: "10px 12px",
          borderRadius: "12px",
          background: "linear-gradient(145deg, #161923, #0d0f15)",
          border: "1px solid rgb(239 68 68 / 45%)",
          boxShadow: "0 16px 40px rgba(0,0,0,0.65)",
          color: "#f8fafc",
          fontFamily: "Inter, system-ui, -apple-system, sans-serif",
          display: "flex",
          flexDirection: "column",
          gap: "8px",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "8px", minWidth: 0 }}>
            <span style={{ padding: "2px 6px", borderRadius: "5px", background: "#dc2626", color: "#fff", fontSize: "10px", fontWeight: 800, flexShrink: 0 }}>
              STUDIO
            </span>
            <strong style={{ fontSize: "12.5px", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
              {item.title || item.video_id}
            </strong>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: "4px", flexShrink: 0 }}>
            <button
              type="button"
              onClick={() => setViewMode("windowed")}
              style={{ ...pillBtn(true), padding: "4px 9px", fontSize: "11px" }}
              title="Mở lại Studio Thủ công"
            >
              ⤢ Mở lại
            </button>
            <button
              type="button"
              disabled={rendering}
              onClick={onClose}
              style={{ ...pillBtn(false), padding: "4px 7px", fontSize: "11px" }}
              title="Đóng Studio"
            >
              ✕
            </button>
          </div>
        </div>
        {rendering ? (
          <div style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: "11px", color: "#86efac" }}>
              <span>{renderTask?.stage || "Đang xuất video MP4…"}</span>
              <strong>{renderTask?.progress || 0}%</strong>
            </div>
            <div style={{ height: "5px", borderRadius: "999px", background: "rgb(255 255 255 / 12%)", overflow: "hidden" }}>
              <div style={{ width: `${Math.max(4, Number(renderTask?.progress || 0))}%`, height: "100%", background: "#22c55e", transition: "width 0.3s ease" }} />
            </div>
          </div>
        ) : (
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: "11px", color: "#94a3b8" }}>
            <span>
              {activeSegments.length} đoạn · {project.texts.length} chữ · {project.blurs.length + project.stickers.length} che/logo
            </span>
            {renderTask?.status === "done" && (
              <button
                type="button"
                onClick={downloadRendered}
                style={{ padding: "2px 7px", borderRadius: "5px", border: "1px solid rgb(74 222 128 / 50%)", background: "rgb(22 163 74 / 18%)", color: "#86efac", fontSize: "10.5px", fontWeight: 700, cursor: "pointer" }}
              >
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
  const sectionCardStyle = {
    borderRadius: "9px",
    border: "1px solid rgb(255 255 255 / 8%)",
    background: "rgb(255 255 255 / 2.5%)",
    overflow: "hidden",
  };
  const sectionBtnStyle = {
    width: "100%",
    padding: "9px 10px",
    border: "none",
    background: "transparent",
    color: "#e2e8f0",
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "8px",
    fontSize: "12px",
    fontWeight: 700,
    cursor: "pointer",
    textAlign: "left",
  };

  const modalNode = (
    <div
      className="cc-studio-backdrop"
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 1200,
        background: isFullscreen ? "#090a0d" : "rgba(4, 6, 12, 0.72)",
        backdropFilter: isFullscreen ? undefined : "blur(6px)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: isFullscreen ? 0 : "16px",
        boxSizing: "border-box",
      }}
    >
      <style>{`
        .cc-studio-root, .cc-studio-root * { box-sizing: border-box; }
        .cc-studio-root select { width: auto !important; max-width: none !important; margin: 0 !important; }
        .cc-studio-root select.cc-select-full { width: 100% !important; }
        .cc-studio-root input[type="checkbox"] { width: 14px !important; height: 14px !important; margin: 0 !important; flex-shrink: 0; accent-color: #ef4444; }
        .cc-studio-root input[type="range"] { width: 100%; margin: 4px 0 0 !important; padding: 0 !important; accent-color: #ef4444; cursor: pointer; }
        .cc-studio-root button { font-family: inherit; }
        .cc-studio-root .cc-scroll::-webkit-scrollbar { width: 6px; height: 6px; }
        .cc-studio-root .cc-scroll::-webkit-scrollbar-track { background: transparent; }
        .cc-studio-root .cc-scroll::-webkit-scrollbar-thumb { background: rgba(148,163,184,0.25); border-radius: 999px; }
        .cc-studio-root .cc-scroll::-webkit-scrollbar-thumb:hover { background: rgba(148,163,184,0.45); }
        .cc-studio-root .cc-icon-btn {
          height: 30px; min-width: 30px; padding: 0 8px; border-radius: 7px;
          border: 1px solid rgba(255,255,255,0.12); background: rgba(255,255,255,0.04);
          color: #cbd5e1; font-size: 12px; font-weight: 600; cursor: pointer;
          display: inline-flex; align-items: center; justify-content: center; gap: 5px;
          white-space: nowrap; transition: background 0.15s, border-color 0.15s, color 0.15s;
        }
        .cc-studio-root .cc-icon-btn:hover:not(:disabled) { background: rgba(255,255,255,0.1); color: #fff; border-color: rgba(255,255,255,0.22); }
        .cc-studio-root .cc-icon-btn:disabled { opacity: 0.4; cursor: not-allowed; }
        .cc-studio-root .cc-icon-btn.is-active { background: rgba(239,68,68,0.18); border-color: rgba(239,68,68,0.55); color: #fecaca; }
        .cc-studio-root .cc-close-btn:hover:not(:disabled) { background: rgba(220,38,38,0.28); border-color: rgba(239,68,68,0.7); color: #fff; }
      `}</style>
      <div
        className="cc-studio-root"
        role="dialog"
        aria-modal="true"
        aria-label="Trình chỉnh sửa thủ công kiểu CapCut"
        onPointerMove={(e) => { onStagePointerMove(e); onTimelinePointerMove(e); }}
        onPointerUp={() => { onStagePointerUp(); onTimelinePointerUp(); }}
        style={{
          position: "relative",
          width: isFullscreen ? "100vw" : "min(1420px, 100%)",
          height: isFullscreen ? "100vh" : "min(880px, 100%)",
          borderRadius: isFullscreen ? 0 : "14px",
          border: isFullscreen ? "none" : "1px solid rgb(255 255 255 / 14%)",
          boxShadow: isFullscreen ? "none" : "0 28px 80px rgba(0,0,0,0.75)",
          background: "#090a0d",
          color: "#f8fafc",
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
          fontFamily: "Inter, system-ui, -apple-system, sans-serif",
        }}
      >
        {/* 1. CLEAN SINGLE-ROW HEADER BAR */}
        <header
          style={{
            height: "48px",
            padding: "0 12px",
            borderBottom: "1px solid rgb(255 255 255 / 10%)",
            background: "#101219",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "10px",
            flexShrink: 0,
            position: "relative",
            zIndex: 20,
          }}
        >
          {/* Left: Badge + Title + Source Switch */}
          <div style={{ display: "flex", alignItems: "center", gap: "8px", minWidth: 0, flex: "1 1 auto" }}>
            <span style={{ padding: "3px 7px", borderRadius: "6px", background: "linear-gradient(135deg, #ef4444, #dc2626)", color: "#fff", fontSize: "10.5px", fontWeight: 800, letterSpacing: "0.04em", flexShrink: 0 }}>
              STUDIO
            </span>
            <strong
              title={item.title || item.video_id}
              style={{ fontSize: "13px", fontWeight: 700, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", maxWidth: "200px" }}
            >
              {item.title || item.video_id}
            </strong>
            {inspectData && (inspectData.has_output || inspectData.has_source) && (
              <div style={{ display: "inline-flex", padding: "2px", borderRadius: "7px", background: "rgb(255 255 255 / 5%)", border: "1px solid rgb(255 255 255 / 9%)", gap: "2px", flexShrink: 0 }}>
                {inspectData.has_output && (
                  <button type="button" style={{ ...pillBtn(!useSource), border: "none", padding: "3px 8px", fontSize: "11px" }} onClick={() => switchSourceMode(false)}>
                    Thành phẩm AI
                  </button>
                )}
                {inspectData.has_source && (
                  <button type="button" style={{ ...pillBtn(useSource), border: "none", padding: "3px 8px", fontSize: "11px" }} onClick={() => switchSourceMode(true)}>
                    Video gốc
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Center: Compact Undo/Redo + Panel Toggles */}
          <div style={{ display: "flex", alignItems: "center", gap: "5px", flexShrink: 0 }}>
            <button type="button" className="cc-icon-btn" disabled={!canUndo} onClick={undo} title="Hoàn tác (Ctrl+Z)">
              ↶
            </button>
            <button type="button" className="cc-icon-btn" disabled={!canRedo} onClick={redo} title="Làm lại (Ctrl+Y)">
              ↷
            </button>
            <span style={{ width: "1px", height: "18px", background: "rgb(255 255 255 / 10%)", margin: "0 2px" }} />
            <button
              type="button"
              className={`cc-icon-btn ${showInspector ? "is-active" : ""}`}
              onClick={() => setShowInspector((v) => !v)}
              title={showInspector ? "Ẩn bảng công cụ bên trái" : "Hiện bảng công cụ bên trái"}
            >
              ◧ Công cụ
            </button>
            <button
              type="button"
              className={`cc-icon-btn ${showTimeline ? "is-active" : ""}`}
              onClick={() => setShowTimeline((v) => !v)}
              title={showTimeline ? "Thu gọn Timeline phía dưới" : "Mở rộng Timeline phía dưới"}
            >
              ⬓ Timeline
            </button>
          </div>

          {/* Right: Export Popover + Export CTA + Window Controls (Minimize / Fullscreen / Close) */}
          <div style={{ display: "flex", alignItems: "center", gap: "6px", flexShrink: 0 }}>
            {/* Export quality settings popover */}
            <div style={{ position: "relative" }}>
              <button
                type="button"
                className={`cc-icon-btn ${showExportSettings ? "is-active" : ""}`}
                onClick={() => setShowExportSettings((v) => !v)}
                title="Cài đặt chất lượng xuất (Độ phân giải, FPS)"
              >
                ⚙ {resLabel} · {fpsLabel}
              </button>
              {showExportSettings && (
                <div
                  style={{
                    position: "absolute",
                    top: "38px",
                    right: 0,
                    width: "240px",
                    padding: "12px",
                    borderRadius: "10px",
                    background: "#151822",
                    border: "1px solid rgb(255 255 255 / 15%)",
                    boxShadow: "0 16px 40px rgba(0,0,0,0.7)",
                    display: "flex",
                    flexDirection: "column",
                    gap: "10px",
                    zIndex: 40,
                    fontSize: "12px",
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <strong style={{ fontSize: "12px" }}>Cài đặt xuất MP4</strong>
                    <button type="button" onClick={() => setShowExportSettings(false)} style={{ background: "none", border: "none", color: "#94a3b8", cursor: "pointer", fontSize: "13px" }}>✕</button>
                  </div>
                  <label style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
                    <span style={{ color: "#94a3b8", fontSize: "11px" }}>Độ phân giải</span>
                    <select
                      className="cc-select-full"
                      aria-label="Độ phân giải xuất"
                      value={project.resolution}
                      onChange={(e) => commitProject((p) => ({ ...p, resolution: e.target.value }))}
                      style={{ height: "32px", padding: "0 8px", borderRadius: "7px", border: "1px solid rgb(255 255 255 / 14%)", background: "#0b0c10", color: "#f8fafc", fontSize: "12px" }}
                    >
                      <option value="original">Chất lượng Gốc</option>
                      <option value="1080p">Full HD 1080p</option>
                      <option value="720p">HD 720p (Nhanh)</option>
                    </select>
                  </label>
                  <label style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
                    <span style={{ color: "#94a3b8", fontSize: "11px" }}>Tốc độ khung hình (FPS)</span>
                    <select
                      className="cc-select-full"
                      aria-label="Khung hình FPS"
                      value={String(project.fps)}
                      onChange={(e) => commitProject((p) => ({ ...p, fps: Number(e.target.value) }))}
                      style={{ height: "32px", padding: "0 8px", borderRadius: "7px", border: "1px solid rgb(255 255 255 / 14%)", background: "#0b0c10", color: "#f8fafc", fontSize: "12px" }}
                    >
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
              className="btn primary"
              style={{ height: "30px", minHeight: "30px", padding: "0 12px", fontSize: "12px", fontWeight: 700, borderRadius: "7px", whiteSpace: "nowrap" }}
              disabled={loading || rendering || !videoUrl}
              onClick={() => { setShowExportSettings(false); startExport(); }}
            >
              {rendering ? `Đang xuất ${renderTask?.progress || 0}%…` : "Xuất MP4"}
            </button>

            {renderTask?.status === "done" && (
              <button
                type="button"
                className="cc-icon-btn"
                style={{ borderColor: "rgb(74 222 128 / 55%)", color: "#86efac", background: "rgb(22 163 74 / 16%)" }}
                onClick={downloadRendered}
              >
                ⬇ Tải MP4
              </button>
            )}

            <span style={{ width: "1px", height: "18px", background: "rgb(255 255 255 / 12%)", margin: "0 2px" }} />

            {/* Native-style Window Controls: Minimize | Windowed/Fullscreen | Close */}
            <button
              type="button"
              className="cc-icon-btn"
              onClick={handleMinimize}
              title="Thu nhỏ xuống góc màn hình (vẫn giữ bản chỉnh sửa & tiến trình xuất)"
            >
              — Thu nhỏ
            </button>
            <button
              type="button"
              className="cc-icon-btn"
              onClick={() => setViewMode(isFullscreen ? "windowed" : "fullscreen")}
              title={isFullscreen ? "Chế độ cửa sổ gọn" : "Phóng to toàn màn hình"}
            >
              {isFullscreen ? "❐" : "⤢"}
            </button>
            <button
              type="button"
              className="cc-icon-btn cc-close-btn"
              disabled={rendering}
              onClick={onClose}
              title={rendering ? "Đang xuất video — hãy bấm Thu nhỏ để chạy ngầm" : "Đóng Studio (Esc)"}
            >
              ✕
            </button>
          </div>
        </header>

        {/* Alerts / Render Progress Strip */}
        {(error || notice || rendering) && (
          <div style={{ padding: "5px 12px", background: error ? "rgb(220 38 38 / 16%)" : rendering ? "rgb(22 163 74 / 14%)" : "rgb(255 255 255 / 4%)", borderBottom: "1px solid rgb(255 255 255 / 8%)", display: "flex", alignItems: "center", justifyContent: "space-between", gap: "12px", fontSize: "11.5px", flexShrink: 0 }}>
            <span style={{ color: error ? "#fda4af" : rendering ? "#86efac" : "#fca5a5" }}>
              {error || (rendering ? `${renderTask?.stage || "Đang xuất FFmpeg…"} (${renderTask?.progress || 0}%)` : notice)}
            </span>
            <div style={{ display: "flex", alignItems: "center", gap: "8px", flexShrink: 0 }}>
              {rendering && (
                <div style={{ width: "180px", height: "5px", borderRadius: "999px", background: "rgb(255 255 255 / 12%)", overflow: "hidden" }}>
                  <div style={{ width: `${Math.max(4, Number(renderTask?.progress || 0))}%`, height: "100%", background: "#22c55e", transition: "width 0.3s ease" }} />
                </div>
              )}
              {renderTask?.status === "done" && renderedPreviewUrl && (
                <button type="button" className="cc-icon-btn" style={{ height: "24px", fontSize: "11px" }} onClick={() => setShowRenderedResult((v) => !v)}>
                  {showRenderedResult ? "Quay lại bản chỉnh sửa" : "Xem video vừa xuất"}
                </button>
              )}
              {!rendering && (
                <button type="button" onClick={() => { setError(""); setNotice(""); }} style={{ background: "none", border: "none", color: "#94a3b8", cursor: "pointer", fontSize: "12px" }} title="Ẩn thông báo">✕</button>
              )}
            </div>
          </div>
        )}

        {loading ? (
          <div style={{ flex: 1, display: "grid", placeItems: "center", color: "#94a3b8", fontSize: "13.5px" }}>
            Đang tải video, âm thanh và dữ liệu phụ đề từ Local Engine…
          </div>
        ) : (
          <>
            {/* 2. UPPER STUDIO AREA: COLLAPSIBLE LEFT INSPECTOR + CLEAN CENTER PREVIEW */}
            <div
              style={{
                flex: 1,
                minHeight: 0,
                display: "grid",
                gridTemplateColumns: showInspector ? "304px minmax(0, 1fr)" : "minmax(0, 1fr)",
                overflow: "hidden",
              }}
            >
              {/* LEFT TOOL PANEL */}
              {showInspector && (
                <aside style={{ borderRight: "1px solid rgb(255 255 255 / 10%)", background: "#11131a", display: "flex", flexDirection: "column", minHeight: 0, overflow: "hidden" }}>
                  {/* Clean 5 CapCut Tabs */}
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(5, 1fr)", borderBottom: "1px solid rgb(255 255 255 / 10%)", background: "#0d0f15", flexShrink: 0 }}>
                    {[
                      ["video", "✂️", "Video"],
                      ["text", "T", "Chữ"],
                      ["color", "🎨", "Màu"],
                      ["overlay", "▣", "Che"],
                      ["audio", "♪", "Nhạc"],
                    ].map(([key, icon, label]) => (
                      <button
                        key={key}
                        type="button"
                        onClick={() => setActiveTab(key)}
                        style={{
                          padding: "8px 2px",
                          border: "none",
                          borderBottom: activeTab === key ? "2px solid #ef4444" : "2px solid transparent",
                          background: activeTab === key ? "rgb(239 68 68 / 12%)" : "transparent",
                          color: activeTab === key ? "#fecaca" : "#94a3b8",
                          fontSize: "11px",
                          fontWeight: activeTab === key ? 700 : 500,
                          cursor: "pointer",
                          display: "flex",
                          flexDirection: "column",
                          alignItems: "center",
                          gap: "2px",
                          lineHeight: 1.15,
                        }}
                      >
                        <span style={{ fontSize: "13px" }}>{icon}</span>
                        <span>{label}</span>
                      </button>
                    ))}
                  </div>

                  {/* Scrollable Tab Content */}
                  <div className="cc-scroll" style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: "12px", display: "flex", flexDirection: "column", gap: "10px", fontSize: "12px" }}>
                    {/* TAB 1: VIDEO / CUT / SPEED / TRANSFORM (CLEAN ACCORDIONS) */}
                    {activeTab === "video" && (
                      <>
                        {/* Section 1: Aspect Ratio / Canvas */}
                        <div style={sectionCardStyle}>
                          <button type="button" style={sectionBtnStyle} onClick={() => toggleSection("canvas")}>
                            <span>Khung hình (Canvas)</span>
                            <span style={{ fontSize: "11px", color: "#94a3b8", fontWeight: 500 }}>
                              {ASPECT_OPTIONS.find((o) => o.key === project.aspect_ratio)?.label || "Gốc"} {openSections.canvas ? "▾" : "▸"}
                            </span>
                          </button>
                          {openSections.canvas && (
                            <div style={{ padding: "0 10px 10px", display: "flex", flexDirection: "column", gap: "8px" }}>
                              <div style={{ display: "flex", gap: "5px", flexWrap: "wrap" }}>
                                {ASPECT_OPTIONS.map((opt) => (
                                  <button key={opt.key} type="button" style={pillBtn(project.aspect_ratio === opt.key)} onClick={() => commitProject((p) => ({ ...p, aspect_ratio: opt.key }))}>
                                    {opt.label}
                                  </button>
                                ))}
                              </div>
                              {project.aspect_ratio !== "original" && (
                                <div style={{ display: "flex", gap: "5px", flexWrap: "wrap", paddingTop: "4px", borderTop: "1px solid rgb(255 255 255 / 6%)" }}>
                                  {[["blur_bg", "Làm mờ nền"], ["black", "Viền đen"], ["crop", "Crop đầy khung"]].map(([k, lbl]) => (
                                    <button key={k} type="button" style={pillBtn(project.bg_mode === k)} onClick={() => commitProject((p) => ({ ...p, bg_mode: k }))}>
                                      {lbl}
                                    </button>
                                  ))}
                                </div>
                              )}
                            </div>
                          )}
                        </div>

                        {/* Section 2: Segment Speed */}
                        {selectedSegment && !selectedSegment.deleted && (
                          <div style={{ ...sectionCardStyle, borderColor: "rgb(239 68 68 / 30%)", background: "rgb(239 68 68 / 5%)" }}>
                            <button type="button" style={sectionBtnStyle} onClick={() => toggleSection("speed")}>
                              <span style={{ color: "#fecaca" }}>Tốc độ đoạn đang chọn</span>
                              <span style={{ fontSize: "11.5px", color: "#fca5a5", fontWeight: 700 }}>
                                {Number(selectedSegment.speed).toFixed(2)}x {openSections.speed ? "▾" : "▸"}
                              </span>
                            </button>
                            {openSections.speed && (
                              <div style={{ padding: "0 10px 10px" }}>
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
                                <div style={{ display: "flex", gap: "4px", flexWrap: "wrap", marginTop: "7px" }}>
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
                              </div>
                            )}
                          </div>
                        )}

                        {/* Section 3: Transform (Collapsed by default to keep UI clean) */}
                        <div style={sectionCardStyle}>
                          <button type="button" style={sectionBtnStyle} onClick={() => toggleSection("transform")}>
                            <span>Thu phóng, Xoay &amp; Lật</span>
                            <span style={{ fontSize: "11px", color: hasCustomTransform ? "#fca5a5" : "#94a3b8", fontWeight: hasCustomTransform ? 700 : 500 }}>
                              {hasCustomTransform ? `${Math.round(tf.zoom * 100)}% · Đã chỉnh` : "Mặc định"} {openSections.transform ? "▾" : "▸"}
                            </span>
                          </button>
                          {openSections.transform && (
                            <div style={{ padding: "0 10px 10px", display: "flex", flexDirection: "column", gap: "8px" }}>
                              <label style={{ display: "block" }}>
                                <div style={{ display: "flex", justifyContent: "space-between", fontSize: "11.5px" }}><span>Phóng to (Zoom)</span><strong>{Math.round(tf.zoom * 100)}%</strong></div>
                                <input type="range" min="0.5" max="2.5" step="0.02" value={tf.zoom} onChange={(e) => commitProject((p) => ({ ...p, transform: { ...p.transform, zoom: Number(e.target.value) } }))} />
                              </label>
                              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
                                <label>
                                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: "11.5px" }}><span>Dịch X</span><strong>{tf.pan_x}%</strong></div>
                                  <input type="range" min="-40" max="40" step="1" value={tf.pan_x} onChange={(e) => commitProject((p) => ({ ...p, transform: { ...p.transform, pan_x: Number(e.target.value) } }))} />
                                </label>
                                <label>
                                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: "11.5px" }}><span>Dịch Y</span><strong>{tf.pan_y}%</strong></div>
                                  <input type="range" min="-40" max="40" step="1" value={tf.pan_y} onChange={(e) => commitProject((p) => ({ ...p, transform: { ...p.transform, pan_y: Number(e.target.value) } }))} />
                                </label>
                              </div>
                              <div style={{ display: "flex", gap: "5px", flexWrap: "wrap" }}>
                                <button type="button" style={pillBtn(tf.rotate !== 0)} onClick={() => commitProject((p) => ({ ...p, transform: { ...p.transform, rotate: (p.transform.rotate + 90) % 360 } }))}>
                                  ↻ Xoay ({tf.rotate}°)
                                </button>
                                <button type="button" style={pillBtn(tf.flip_h)} onClick={() => commitProject((p) => ({ ...p, transform: { ...p.transform, flip_h: !p.transform.flip_h } }))}>
                                  ⇄ Lật ngang
                                </button>
                                <button type="button" style={pillBtn(tf.flip_v)} onClick={() => commitProject((p) => ({ ...p, transform: { ...p.transform, flip_v: !p.transform.flip_v } }))}>
                                  ⇅ Lật dọc
                                </button>
                                {hasCustomTransform && (
                                  <button type="button" style={{ ...pillBtn(false), color: "#fda4af" }} onClick={() => commitProject((p) => ({ ...p, transform: { zoom: 1, pan_x: 0, pan_y: 0, rotate: 0, flip_h: false, flip_v: false } }))}>
                                    Đặt lại
                                  </button>
                                )}
                              </div>
                            </div>
                          )}
                        </div>

                        {/* Section 4: Fade In / Out (Collapsed by default) */}
                        <div style={sectionCardStyle}>
                          <button type="button" style={sectionBtnStyle} onClick={() => toggleSection("fade")}>
                            <span>Chuyển cảnh Fade vào / ra</span>
                            <span style={{ fontSize: "11px", color: hasCustomFade ? "#fca5a5" : "#94a3b8" }}>
                              {project.fade_in}s / {project.fade_out}s {openSections.fade ? "▾" : "▸"}
                            </span>
                          </button>
                          {openSections.fade && (
                            <div style={{ padding: "0 10px 10px", display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
                              <label>
                                <div style={{ display: "flex", justifyContent: "space-between", fontSize: "11.5px" }}><span>Fade vào</span><strong>{project.fade_in}s</strong></div>
                                <input type="range" min="0" max="3" step="0.2" value={project.fade_in} onChange={(e) => commitProject((p) => ({ ...p, fade_in: Number(e.target.value) }))} />
                              </label>
                              <label>
                                <div style={{ display: "flex", justifyContent: "space-between", fontSize: "11.5px" }}><span>Fade ra</span><strong>{project.fade_out}s</strong></div>
                                <input type="range" min="0" max="3" step="0.2" value={project.fade_out} onChange={(e) => commitProject((p) => ({ ...p, fade_out: Number(e.target.value) }))} />
                              </label>
                            </div>
                          )}
                        </div>
                      </>
                    )}

                {/* TAB 2: TEXT & SUBTITLES */}
                {activeTab === "text" && (
                  <>
                    <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
                      <button type="button" className="btn primary" style={{ flex: 1, minHeight: "32px", fontSize: "12px" }} onClick={addTextOverlay}>
                        + Thêm chữ tại kim phát
                      </button>
                      {inspectData?.subtitles?.length > 0 && (
                        <button type="button" className="btn" style={{ minHeight: "32px", fontSize: "11.5px" }} onClick={loadAiSubtitlesToTrack}>
                          Nạp {inspectData.subtitles.length} sub SRT
                        </button>
                      )}
                    </div>

                    {selectedText ? (
                      <div style={{ display: "flex", flexDirection: "column", gap: "10px", padding: "10px", borderRadius: "8px", border: "1px solid rgb(251 191 36 / 32%)", background: "rgb(251 191 36 / 5%)" }}>
                        <textarea
                          rows={3}
                          value={selectedText.text}
                          onChange={(e) => updateSelectedText({ text: e.target.value })}
                          placeholder="Nhập nội dung chữ hoặc phụ đề…"
                          style={{ width: "100%", padding: "8px", borderRadius: "6px", border: "1px solid rgb(255 255 255 / 16%)", background: "#090a0d", color: "#fff", fontSize: "12.5px", resize: "vertical" }}
                        />
                        <div>
                          <small className="muted" style={{ display: "block", marginBottom: "5px" }}>Mẫu chữ CapCut:</small>
                          <div style={{ display: "flex", gap: "4px", flexWrap: "wrap" }}>
                            {TEXT_PRESETS.map((pr) => (
                              <button key={pr.label} type="button" style={pillBtn(false)} onClick={() => updateSelectedText({ color: pr.color, outline_color: pr.outline_color, outline_width: pr.outline_width, bg_color: pr.bg_color, bg_opacity: pr.bg_opacity, bold: pr.bold })}>
                                {pr.label}
                              </button>
                            ))}
                          </div>
                        </div>
                        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
                          <label>
                            <small className="muted">Bắt đầu (s)</small>
                            <input type="number" step="0.1" min="0" max={totalDur} value={selectedText.start} onChange={(e) => updateSelectedText({ start: Math.max(0, Number(e.target.value) || 0) })} style={{ width: "100%", padding: "4px 6px", borderRadius: "6px", border: "1px solid rgb(255 255 255 / 14%)", background: "#090a0d", color: "#fff" }} />
                          </label>
                          <label>
                            <small className="muted">Kết thúc (s)</small>
                            <input type="number" step="0.1" min="0.1" max={totalDur} value={selectedText.end} onChange={(e) => updateSelectedText({ end: Math.max(selectedText.start + 0.1, Number(e.target.value) || 1) })} style={{ width: "100%", padding: "4px 6px", borderRadius: "6px", border: "1px solid rgb(255 255 255 / 14%)", background: "#090a0d", color: "#fff" }} />
                          </label>
                        </div>
                        <label>
                          <div style={{ display: "flex", justifyContent: "space-between" }}><span>Cỡ chữ</span><strong>{selectedText.font_size}px</strong></div>
                          <input type="range" min="16" max="90" step="1" value={selectedText.font_size} onChange={(e) => updateSelectedText({ font_size: Number(e.target.value) })} style={{ width: "100%" }} />
                        </label>
                        <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: "6px" }}>
                          <label style={{ display: "flex", flexDirection: "column", gap: "3px" }}>
                            <small className="muted">Màu chữ</small>
                            <input type="color" value={selectedText.color} onChange={(e) => updateSelectedText({ color: e.target.value })} style={{ width: "100%", height: "28px", border: "none", background: "transparent" }} />
                          </label>
                          <label style={{ display: "flex", flexDirection: "column", gap: "3px" }}>
                            <small className="muted">Màu viền</small>
                            <input type="color" value={selectedText.outline_color} onChange={(e) => updateSelectedText({ outline_color: e.target.value })} style={{ width: "100%", height: "28px", border: "none", background: "transparent" }} />
                          </label>
                          <label style={{ display: "flex", flexDirection: "column", gap: "3px" }}>
                            <small className="muted">Màu nền</small>
                            <input type="color" value={selectedText.bg_color} onChange={(e) => updateSelectedText({ bg_color: e.target.value })} style={{ width: "100%", height: "28px", border: "none", background: "transparent" }} />
                          </label>
                        </div>
                        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
                          <label>
                            <div style={{ display: "flex", justifyContent: "space-between" }}><span>Độ mờ nền</span><strong>{Math.round((selectedText.bg_opacity || 0) * 100)}%</strong></div>
                            <input type="range" min="0" max="1" step="0.05" value={selectedText.bg_opacity || 0} onChange={(e) => updateSelectedText({ bg_opacity: Number(e.target.value) })} style={{ width: "100%" }} />
                          </label>
                          <label>
                            <div style={{ display: "flex", justifyContent: "space-between" }}><span>Độ dày viền</span><strong>{selectedText.outline_width}</strong></div>
                            <input type="range" min="0" max="8" step="0.5" value={selectedText.outline_width ?? 2.5} onChange={(e) => updateSelectedText({ outline_width: Number(e.target.value) })} style={{ width: "100%" }} />
                          </label>
                        </div>
                        <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
                          <button
                            type="button"
                            className="btn"
                            style={{ flex: 1, minHeight: "28px", fontSize: "11px" }}
                            onClick={() => {
                              commitProject((p) => ({
                                ...p,
                                texts: p.texts.map((t) => ({
                                  ...t,
                                  font_size: selectedText.font_size,
                                  color: selectedText.color,
                                  outline_color: selectedText.outline_color,
                                  outline_width: selectedText.outline_width,
                                  bg_color: selectedText.bg_color,
                                  bg_opacity: selectedText.bg_opacity,
                                  bold: selectedText.bold,
                                  y: selectedText.y,
                                })),
                              }));
                              setNotice("Đã đồng bộ kiểu chữ và vị trí cho toàn bộ Track Chữ.");
                            }}
                          >
                            Áp dụng cho tất cả chữ
                          </button>
                          <button type="button" className="btn" style={{ minHeight: "28px", fontSize: "11px", color: "#fda4af" }} onClick={deleteSelected}>
                            Xóa
                          </button>
                        </div>
                      </div>
                    ) : (
                      <p className="muted" style={{ margin: 0 }}>
                        Chọn 1 mục chữ trên Track Chữ bên dưới hoặc bấm <strong>+ Thêm chữ tại kim phát</strong> để bắt đầu.
                      </p>
                    )}
                  </>
                )}

                {/* TAB 3: COLOR & FILTERS */}
                {activeTab === "color" && (
                  <>
                    <div style={sectionCardStyle}>
                      <div style={{ padding: "9px 10px 6px", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                        <strong style={{ fontSize: "12px" }}>Bộ lọc màu nhanh</strong>
                        {(project.color.preset !== "none" || hasCustomColorFine) && (
                          <button type="button" style={{ ...pillBtn(false), padding: "2px 7px", fontSize: "10.5px", color: "#fda4af" }} onClick={() => commitProject((p) => ({ ...p, color: { preset: "none", brightness: 0, contrast: 1, saturation: 1, sharpen: 0, vignette: 0 } }))}>
                            Đặt lại
                          </button>
                        )}
                      </div>
                      <div style={{ padding: "0 10px 10px", display: "grid", gridTemplateColumns: "1fr 1fr", gap: "5px" }}>
                        {COLOR_PRESETS.map((pr) => (
                          <button key={pr.key} type="button" style={pillBtn(project.color.preset === pr.key)} onClick={() => commitProject((p) => ({ ...p, color: { ...p.color, preset: pr.key } }))}>
                            {pr.label}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div style={sectionCardStyle}>
                      <button type="button" style={sectionBtnStyle} onClick={() => toggleSection("colorFine")}>
                        <span>Tinh chỉnh màu chi tiết</span>
                        <span style={{ fontSize: "11px", color: hasCustomColorFine ? "#fca5a5" : "#94a3b8" }}>
                          {hasCustomColorFine ? "Đã chỉnh" : "Mặc định"} {openSections.colorFine ? "▾" : "▸"}
                        </span>
                      </button>
                      {openSections.colorFine && (
                        <div style={{ padding: "0 10px 10px", display: "flex", flexDirection: "column", gap: "8px" }}>
                          {[
                            ["Độ sáng", "brightness", -0.4, 0.4, 0.02, `${Math.round(project.color.brightness * 100)}%`],
                            ["Tương phản", "contrast", 0.5, 1.8, 0.02, `${Math.round(project.color.contrast * 100)}%`],
                            ["Bão hòa", "saturation", 0, 2.2, 0.05, `${Math.round(project.color.saturation * 100)}%`],
                            ["Sắc nét", "sharpen", 0, 1.8, 0.1, `${project.color.sharpen.toFixed(1)}`],
                            ["Viền tối", "vignette", 0, 1, 0.05, `${Math.round(project.color.vignette * 100)}%`],
                          ].map(([lbl, key, min, max, step, valText]) => (
                            <label key={key}>
                              <div style={{ display: "flex", justifyContent: "space-between", fontSize: "11.5px" }}><span>{lbl}</span><strong>{valText}</strong></div>
                              <input type="range" min={min} max={max} step={step} value={project.color[key]} onChange={(e) => commitProject((p) => ({ ...p, color: { ...p.color, [key]: Number(e.target.value) } }))} />
                            </label>
                          ))}
                        </div>
                      )}
                    </div>
                  </>
                )}

                {/* TAB 4: BLUR / MOSAIC & LOGO / STICKER */}
                {activeTab === "overlay" && (
                  <>
                    <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
                      <button type="button" className="btn primary" style={{ flex: 1, minHeight: "32px", fontSize: "12px" }} onClick={addBlurRegion}>
                        + Thêm vùng làm mờ
                      </button>
                      <label className="btn" style={{ flex: 1, minHeight: "32px", fontSize: "12px", display: "inline-flex", alignItems: "center", justifyContent: "center", cursor: "pointer" }}>
                        + Chèn Logo/Ảnh
                        <input type="file" accept="image/png,image/jpeg,image/webp" onChange={handleStickerUpload} hidden />
                      </label>
                    </div>

                    {selectedBlur && (
                      <div style={{ display: "flex", flexDirection: "column", gap: "8px", padding: "10px", borderRadius: "8px", border: "1px solid rgb(168 85 247 / 40%)", background: "rgb(168 85 247 / 8%)" }}>
                        <strong style={{ color: "#e9d5ff" }}>Vùng che / Làm mờ đang chọn</strong>
                        <div style={{ display: "flex", gap: "5px" }}>
                          {[["blur", "Làm mờ"], ["mosaic", "Khảm Mosaic"], ["solid", "Che đen"]].map(([k, lbl]) => (
                            <button key={k} type="button" style={pillBtn(selectedBlur.kind === k)} onClick={() => updateSelectedBlur({ kind: k })}>{lbl}</button>
                          ))}
                        </div>
                        <label>
                          <div style={{ display: "flex", justifyContent: "space-between" }}><span>Độ mạnh</span><strong>{selectedBlur.strength}</strong></div>
                          <input type="range" min="4" max="36" step="2" value={selectedBlur.strength} onChange={(e) => updateSelectedBlur({ strength: Number(e.target.value) })} style={{ width: "100%" }} />
                        </label>
                        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "6px" }}>
                          <label><small className="muted">Từ (s)</small><input type="number" step="0.1" value={selectedBlur.start} onChange={(e) => updateSelectedBlur({ start: Math.max(0, Number(e.target.value) || 0) })} style={{ width: "100%", padding: "4px 6px", borderRadius: "6px", border: "1px solid rgb(255 255 255 / 14%)", background: "#090a0d", color: "#fff" }} /></label>
                          <label><small className="muted">Đến (s)</small><input type="number" step="0.1" value={selectedBlur.end} onChange={(e) => updateSelectedBlur({ end: Math.max(selectedBlur.start + 0.1, Number(e.target.value) || 1) })} style={{ width: "100%", padding: "4px 6px", borderRadius: "6px", border: "1px solid rgb(255 255 255 / 14%)", background: "#090a0d", color: "#fff" }} /></label>
                        </div>
                        <div style={{ display: "flex", gap: "6px" }}>
                          <button type="button" className="btn" style={{ flex: 1, minHeight: "28px", fontSize: "11px" }} onClick={() => updateSelectedBlur({ start: 0, end: Number(totalDur.toFixed(2)) })}>Áp dụng toàn video</button>
                          <button type="button" className="btn" style={{ minHeight: "28px", fontSize: "11px", color: "#fda4af" }} onClick={deleteSelected}>Xóa</button>
                        </div>
                      </div>
                    )}

                    {selectedSticker && (
                      <div style={{ display: "flex", flexDirection: "column", gap: "8px", padding: "10px", borderRadius: "8px", border: "1px solid rgb(56 189 248 / 40%)", background: "rgb(56 189 248 / 8%)" }}>
                        <strong style={{ color: "#bae6fd" }}>Logo / Sticker: {selectedSticker.name}</strong>
                        <label>
                          <div style={{ display: "flex", justifyContent: "space-between" }}><span>Kích thước</span><strong>{selectedSticker.w}%</strong></div>
                          <input type="range" min="5" max="75" step="1" value={selectedSticker.w} onChange={(e) => updateSelectedSticker({ w: Number(e.target.value) })} style={{ width: "100%" }} />
                        </label>
                        <label>
                          <div style={{ display: "flex", justifyContent: "space-between" }}><span>Độ rõ (Opacity)</span><strong>{Math.round((selectedSticker.opacity ?? 1) * 100)}%</strong></div>
                          <input type="range" min="0.1" max="1" step="0.05" value={selectedSticker.opacity ?? 1} onChange={(e) => updateSelectedSticker({ opacity: Number(e.target.value) })} style={{ width: "100%" }} />
                        </label>
                        <div style={{ display: "flex", gap: "6px" }}>
                          <button type="button" className="btn" style={{ flex: 1, minHeight: "28px", fontSize: "11px" }} onClick={() => updateSelectedSticker({ start: 0, end: Number(totalDur.toFixed(2)) })}>Toàn video</button>
                          <button type="button" className="btn" style={{ minHeight: "28px", fontSize: "11px", color: "#fda4af" }} onClick={deleteSelected}>Xóa</button>
                        </div>
                      </div>
                    )}

                    {!selectedBlur && !selectedSticker && (
                      <p className="muted" style={{ margin: 0 }}>
                        Thêm vùng làm mờ / mosaic để che chữ, logo gốc hoặc tải ảnh Logo/Sticker PNG để gắn lên góc video.
                      </p>
                    )}
                  </>
                )}

                {/* TAB 5: AUDIO & BGM */}
                {activeTab === "audio" && (
                  <>
                    <div style={{ padding: "10px", borderRadius: "8px", border: "1px solid rgb(255 255 255 / 10%)", background: "rgb(255 255 255 / 3%)", display: "flex", flexDirection: "column", gap: "8px" }}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                        <strong>Âm thanh video chính</strong>
                        <button type="button" style={pillBtn(project.audio.muted)} onClick={() => commitProject((p) => ({ ...p, audio: { ...p.audio, muted: !p.audio.muted } }))}>
                          {project.audio.muted ? "🔇 Đang tắt tiếng" : "🔊 Bật tiếng"}
                        </button>
                      </div>
                      <label>
                        <div style={{ display: "flex", justifyContent: "space-between" }}><span>Âm lượng</span><strong>{Math.round(project.audio.original_volume * 100)}%</strong></div>
                        <input type="range" min="0" max="2" step="0.05" value={project.audio.original_volume} disabled={project.audio.muted} onChange={(e) => commitProject((p) => ({ ...p, audio: { ...p.audio, original_volume: Number(e.target.value) } }))} style={{ width: "100%" }} />
                      </label>
                    </div>

                    <div style={{ padding: "10px", borderRadius: "8px", border: "1px solid rgb(52 211 153 / 30%)", background: "rgb(16 185 129 / 6%)", display: "flex", flexDirection: "column", gap: "8px" }}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                        <strong style={{ color: "#a7f3d0" }}>Nhạc nền / Audio thêm (BGM)</strong>
                        <label style={{ display: "inline-flex", alignItems: "center", gap: "5px", cursor: "pointer" }}>
                          <input type="checkbox" checked={project.bgm.enabled} onChange={(e) => commitProject((p) => ({ ...p, bgm: { ...p.bgm, enabled: e.target.checked } }))} />
                          <span>Bật</span>
                        </label>
                      </div>

                      <select
                        className="cc-select-full"
                        value={project.bgm.preset}
                        onChange={(e) => commitProject((p) => ({ ...p, bgm: { ...p.bgm, enabled: Boolean(e.target.value), preset: e.target.value, data_url: "", custom_name: "" } }))}
                        style={{ padding: "6px 8px", borderRadius: "6px", border: "1px solid rgb(255 255 255 / 14%)", background: "#090a0d", color: "#fff", fontSize: "12px" }}
                      >
                        <option value="">-- Chọn nhạc nền có sẵn --</option>
                        {(inspectData?.bgm_presets || []).map((pr) => (
                          <option key={pr.id || pr.key || pr} value={pr.id || pr.key || pr}>
                            {pr.label || pr.name || pr.id || pr}
                          </option>
                        ))}
                      </select>

                      <label className="btn" style={{ minHeight: "30px", fontSize: "11.5px", display: "inline-flex", alignItems: "center", justifyContent: "center", cursor: "pointer" }}>
                        ⬆ Tải file nhạc / ghi âm từ máy (MP3/WAV)
                        <input type="file" accept="audio/*" onChange={handleBgmUpload} hidden />
                      </label>
                      {project.bgm.custom_name && (
                        <small style={{ color: "#6ee7b7" }}>Đang dùng file: {project.bgm.custom_name}</small>
                      )}

                      <label>
                        <div style={{ display: "flex", justifyContent: "space-between" }}><span>Âm lượng nhạc nền</span><strong>{Math.round(project.bgm.volume * 100)}%</strong></div>
                        <input type="range" min="0" max="1.5" step="0.05" value={project.bgm.volume} onChange={(e) => commitProject((p) => ({ ...p, bgm: { ...p.bgm, volume: Number(e.target.value) } }))} style={{ width: "100%" }} />
                      </label>
                      <label style={{ display: "inline-flex", alignItems: "center", gap: "6px", cursor: "pointer" }}>
                        <input type="checkbox" checked={project.bgm.loop} onChange={(e) => commitProject((p) => ({ ...p, bgm: { ...p.bgm, loop: e.target.checked } }))} />
                        <span>Tự động lặp hết độ dài video</span>
                      </label>
                    </div>
                  </>
                )}
                  </div>
                </aside>
              )}

            {/* CENTER LIVE WYSIWYG STAGE */}
            <main style={{ display: "flex", flexDirection: "column", minWidth: 0, minHeight: 0, background: "#06070a" }}>
              <div style={{ flex: 1, minHeight: 0, display: "grid", placeItems: "center", padding: "14px", overflow: "hidden" }}>
                {showRenderedResult && renderedPreviewUrl ? (
                  <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: "8px" }}>
                    <span style={{ fontSize: "11.5px", color: "#86efac", fontWeight: 700 }}>XEM TRƯỚC VIDEO VỪA XUẤT (MP4 THẬT)</span>
                    <video src={renderedPreviewUrl} controls autoPlay playsInline style={{ maxWidth: "100%", maxHeight: "calc(100% - 28px)", borderRadius: "8px", border: "1px solid rgb(74 222 128 / 45%)" }} />
                  </div>
                ) : (
                  <div
                    ref={stageRef}
                    style={{
                      position: "relative",
                      aspectRatio: stageAspect,
                      maxWidth: "100%",
                      maxHeight: "100%",
                      height: project.aspect_ratio === "9:16" || project.aspect_ratio === "4:5" ? "100%" : "auto",
                      width: project.aspect_ratio === "9:16" || project.aspect_ratio === "4:5" ? "auto" : "100%",
                      background: "#000",
                      borderRadius: "8px",
                      overflow: "hidden",
                      border: "1px solid rgb(255 255 255 / 14%)",
                      boxShadow: "0 18px 45px rgba(0,0,0,0.65)",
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

                    {/* Vignette preview */}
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
                            setActiveTab("overlay");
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
                            border: isSel ? "2px solid #c084fc" : "1px dashed rgba(192,132,252,0.7)",
                            cursor: "move",
                            boxSizing: "border-box",
                          }}
                        >
                          <span style={{ position: "absolute", left: "3px", top: "2px", fontSize: "9.5px", background: "rgba(15,15,20,0.75)", color: "#e9d5ff", padding: "1px 4px", borderRadius: "3px", pointerEvents: "none" }}>
                            {br.kind === "solid" ? "Che đen" : br.kind === "mosaic" ? "Mosaic" : "Làm mờ"}
                          </span>
                          <div
                            onPointerDown={(e) => {
                              e.stopPropagation();
                              setSelected({ type: "blur", id: br.id });
                              dragCanvasRef.current = { kind: "blur-resize", id: br.id, startX: e.clientX, startY: e.clientY, origW: br.w, origH: br.h };
                            }}
                            title="Kéo để đổi kích thước vùng làm mờ"
                            style={{ position: "absolute", right: "-5px", bottom: "-5px", width: "12px", height: "12px", borderRadius: "999px", background: "#c084fc", border: "2px solid #090a0d", cursor: "nwse-resize" }}
                          />
                        </div>
                      );
                    })}

                    {/* Draggable Logo / Sticker Overlays */}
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
                            setActiveTab("overlay");
                            dragCanvasRef.current = { kind: "sticker", id: stk.id, startX: e.clientX, startY: e.clientY, origX: stk.x, origY: stk.y };
                          }}
                          style={{
                            position: "absolute",
                            left: `${stk.x}%`,
                            top: `${stk.y}%`,
                            width: `${stk.w}%`,
                            transform: "translate(-50%, -50%)",
                            opacity: stk.opacity ?? 1,
                            outline: isSel ? "2px solid #38bdf8" : "none",
                            cursor: "move",
                          }}
                        />
                      );
                    })}

                    {/* Draggable CapCut Text / Subtitle Overlays */}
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
                            setActiveTab("text");
                            dragCanvasRef.current = { kind: "text", id: txt.id, startX: e.clientX, startY: e.clientY, origX: txt.x, origY: txt.y };
                          }}
                          style={{
                            position: "absolute",
                            left: `${txt.x}%`,
                            top: `${txt.y}%`,
                            transform: "translate(-50%, -50%)",
                            maxWidth: "88%",
                            padding: bgAlpha > 0.05 ? "4px 10px" : "2px 6px",
                            borderRadius: "6px",
                            background: bgAlpha > 0.05 ? `rgba(${r},${g},${b},${bgAlpha})` : "transparent",
                            color: txt.color || "#ffffff",
                            fontSize: `${Math.max(12, Math.round((txt.font_size || 36) * 0.58))}px`,
                            fontWeight: txt.bold ? 800 : 500,
                            lineHeight: 1.25,
                            textAlign: "center",
                            whiteSpace: "pre-wrap",
                            WebkitTextStroke: bgAlpha <= 0.05 && ow > 0 ? `${Math.min(3, ow * 0.6)}px ${txt.outline_color || "#000"}` : undefined,
                            textShadow: bgAlpha <= 0.05 ? "0 2px 6px rgba(0,0,0,0.85)" : "none",
                            outline: isSel ? "2px dashed #facc15" : "none",
                            cursor: "move",
                          }}
                        >
                          {txt.text}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* TRANSPORT BAR */}
              <div style={{ height: "38px", padding: "0 14px", borderTop: "1px solid rgb(255 255 255 / 8%)", background: "#0e1016", display: "flex", alignItems: "center", justifyContent: "space-between", gap: "10px", flexShrink: 0 }}>
                <div style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "12px", fontVariantNumeric: "tabular-nums" }}>
                  <strong style={{ color: "#f8fafc" }}>{fmtTime(playhead)}</strong>
                  <span className="muted">/ {fmtTime(totalDur)}</span>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                  <button type="button" className="cc-icon-btn" style={{ height: "26px", padding: "0 8px", fontSize: "11.5px" }} onClick={() => seekOutputTime(0)} title="Về đầu video">⏮</button>
                  <button type="button" className="cc-icon-btn" style={{ height: "26px", padding: "0 8px", fontSize: "11.5px" }} onClick={() => seekOutputTime(playhead - 5)}>-5s</button>
                  <button type="button" className="btn primary" style={{ height: "28px", minHeight: "28px", padding: "0 14px", fontSize: "12px", borderRadius: "7px" }} onClick={togglePlay}>
                    {playing ? "⏸ Tạm dừng" : "▶ Phát"}
                  </button>
                  <button type="button" className="cc-icon-btn" style={{ height: "26px", padding: "0 8px", fontSize: "11.5px" }} onClick={() => seekOutputTime(playhead + 5)}>+5s</button>
                </div>
                <div style={{ fontSize: "11px", color: "#64748b", whiteSpace: "nowrap" }}>
                  Space: Phát · S: Tách · Del: Xóa
                </div>
              </div>
            </main>
          </div>

          {/* 3. BOTTOM MULTI-TRACK TIMELINE (COLLAPSIBLE CAPCUT STYLE) */}
          <section style={{ height: showTimeline ? "214px" : "36px", borderTop: "1px solid rgb(255 255 255 / 12%)", background: "#0b0d12", display: "flex", flexDirection: "column", flexShrink: 0, transition: "height 0.18s ease" }}>
            {/* Timeline Action Toolbar */}
            <div style={{ height: "36px", padding: "0 12px", borderBottom: showTimeline ? "1px solid rgb(255 255 255 / 8%)" : "none", display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", flexShrink: 0, background: "#0f1118" }}>
              <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "nowrap", overflow: "hidden" }}>
                <button type="button" className="cc-icon-btn" style={{ height: "25px", fontSize: "11.5px" }} onClick={splitAtPlayhead} title="Tách đoạn video ngay vị trí kim đỏ (Phím S)">
                  ✂️ Tách (S)
                </button>
                <button type="button" className="cc-icon-btn" style={{ height: "25px", fontSize: "11.5px", color: "#fda4af" }} onClick={deleteSelected} title="Xóa đoạn / lớp đang chọn (Phím Del)">
                  🗑 Xóa (Del)
                </button>
                <button type="button" className="cc-icon-btn" style={{ height: "25px", fontSize: "11.5px" }} onClick={() => { setShowInspector(true); addTextOverlay(); }}>
                  + Chữ
                </button>
                <button type="button" className="cc-icon-btn" style={{ height: "25px", fontSize: "11.5px" }} onClick={() => { setShowInspector(true); addBlurRegion(); }}>
                  + Làm mờ
                </button>
                {deletedSegCount > 0 && (
                  <button
                    type="button"
                    className="cc-icon-btn"
                    style={{ height: "25px", fontSize: "11.5px", color: "#fcd34d" }}
                    onClick={() => commitProject((p) => ({ ...p, segments: p.segments.map((s) => ({ ...s, deleted: false })) }))}
                  >
                    ↺ Khôi phục ({deletedSegCount})
                  </button>
                )}
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "11.5px", flexShrink: 0 }}>
                {showTimeline && (
                  <>
                    <span className="muted">Zoom:</span>
                    <input type="range" min="1" max="5" step="0.2" value={timelineZoom} onChange={(e) => setTimelineZoom(Number(e.target.value))} style={{ width: "84px", margin: 0 }} />
                    <span style={{ minWidth: "28px", fontVariantNumeric: "tabular-nums" }}>{timelineZoom.toFixed(1)}x</span>
                  </>
                )}
                <button
                  type="button"
                  className="cc-icon-btn"
                  style={{ height: "25px", fontSize: "11px" }}
                  onClick={() => setShowTimeline((v) => !v)}
                  title={showTimeline ? "Thu gọn Timeline để xem video lớn hơn" : "Mở rộng Timeline"}
                >
                  {showTimeline ? "▾ Thu gọn" : "▴ Mở Timeline"}
                </button>
              </div>
            </div>

            {/* Scrollable Multi-Track Canvas (exact row heights: 24 + 36 + 30 + 30 + 34 = 154px inside 178px viewport -> zero clipping) */}
            {showTimeline && (
            <div style={{ flex: 1, minHeight: 0, display: "grid", gridTemplateColumns: "126px minmax(0, 1fr)", overflow: "hidden" }}>
              {/* Track Headers */}
              <div style={{ borderRight: "1px solid rgb(255 255 255 / 9%)", background: "#10121a", display: "flex", flexDirection: "column", fontSize: "11.5px", color: "#94a3b8", userSelect: "none" }}>
                <div style={{ height: "24px", padding: "0 10px", display: "flex", alignItems: "center", borderBottom: "1px solid rgb(255 255 255 / 7%)", fontSize: "10px", fontWeight: 700, letterSpacing: "0.05em", color: "#64748b", flexShrink: 0 }}>
                  THỜI GIAN
                </div>
                <div style={{ height: "36px", padding: "0 10px", display: "flex", alignItems: "center", gap: "7px", borderBottom: "1px solid rgb(255 255 255 / 6%)", color: "#bfdbfe", fontWeight: 600, whiteSpace: "nowrap", flexShrink: 0 }}>
                  <span style={{ width: "7px", height: "7px", borderRadius: "999px", background: "#60a5fa", flexShrink: 0 }} />
                  <span>Video ({activeSegments.length})</span>
                </div>
                <div style={{ height: "30px", padding: "0 10px", display: "flex", alignItems: "center", gap: "7px", borderBottom: "1px solid rgb(255 255 255 / 6%)", color: "#fef08a", fontWeight: 600, whiteSpace: "nowrap", flexShrink: 0 }}>
                  <span style={{ width: "7px", height: "7px", borderRadius: "999px", background: "#facc15", flexShrink: 0 }} />
                  <span>Chữ ({project.texts.length})</span>
                </div>
                <div style={{ height: "30px", padding: "0 10px", display: "flex", alignItems: "center", gap: "7px", borderBottom: "1px solid rgb(255 255 255 / 6%)", color: "#e9d5ff", fontWeight: 600, whiteSpace: "nowrap", flexShrink: 0 }}>
                  <span style={{ width: "7px", height: "7px", borderRadius: "999px", background: "#c084fc", flexShrink: 0 }} />
                  <span>Che/Logo ({project.blurs.length + project.stickers.length})</span>
                </div>
                <div style={{ height: "34px", padding: "0 10px", display: "flex", alignItems: "center", gap: "7px", color: "#a7f3d0", fontWeight: 600, whiteSpace: "nowrap", flexShrink: 0 }}>
                  <span style={{ width: "7px", height: "7px", borderRadius: "999px", background: "#34d399", flexShrink: 0 }} />
                  <span>Âm thanh</span>
                </div>
              </div>

              {/* Tracks Container */}
              <div className="cc-scroll" style={{ overflowX: "auto", overflowY: "hidden", position: "relative" }}>
                <div
                  ref={timelineRef}
                  style={{ position: "relative", width: `${Math.max(100, Math.round(timelineZoom * 100))}%`, minWidth: "100%", height: "154px", userSelect: "none" }}
                >
                  {/* Ruler (Click to scrub playhead) */}
                  <div
                    onPointerDown={(e) => {
                      const rect = e.currentTarget.getBoundingClientRect();
                      const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
                      seekOutputTime(ratio * totalDur);
                    }}
                    style={{ height: "24px", borderBottom: "1px solid rgb(255 255 255 / 8%)", position: "relative", cursor: "pointer", background: "#0a0c11" }}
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

                  {/* TRACK 1: VIDEO SEGMENTS */}
                  <div style={{ height: "36px", borderBottom: "1px solid rgb(255 255 255 / 6%)", position: "relative", display: "flex", alignItems: "center", padding: "3px 4px", gap: "3px" }}>
                    {activeSegments.map((seg, idx) => {
                      const isSel = selected.type === "segment" && selected.id === seg.id;
                      const widthPct = (seg.outDur / totalDur) * 100;
                      return (
                        <div
                          key={seg.id}
                          onClick={() => {
                            setSelected({ type: "segment", id: seg.id });
                            setActiveTab("video");
                            seekOutputTime(seg.outStart);
                          }}
                          style={{
                            width: `${widthPct}%`,
                            height: "28px",
                            borderRadius: "6px",
                            background: isSel ? "linear-gradient(135deg, rgba(239,68,68,0.42), rgba(59,130,246,0.34))" : "linear-gradient(135deg, rgba(59,130,246,0.26), rgba(30,41,59,0.72))",
                            border: isSel ? "1.5px solid #ef4444" : "1px solid rgba(147,197,253,0.35)",
                            padding: "0 10px",
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            fontSize: "11px",
                            color: "#f1f5f9",
                            cursor: "pointer",
                            overflow: "hidden",
                            boxSizing: "border-box",
                          }}
                        >
                          <span style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", fontWeight: 600 }}>
                            Đoạn {idx + 1} · {fmtTime(seg.start)}–{fmtTime(seg.end)}
                          </span>
                          {Math.abs(seg.speed - 1) > 0.01 && (
                            <span style={{ padding: "1px 5px", borderRadius: "4px", background: "rgba(0,0,0,0.5)", color: "#fcd34d", fontSize: "10px", fontWeight: 700, flexShrink: 0 }}>
                              {seg.speed.toFixed(2)}x
                            </span>
                          )}
                        </div>
                      );
                    })}
                  </div>

                  {/* TRACK 2: TEXT & SUBTITLES */}
                  <div
                    style={{ height: "30px", borderBottom: "1px solid rgb(255 255 255 / 6%)", position: "relative", display: "flex", alignItems: "center" }}
                    onDoubleClick={() => { setShowInspector(true); addTextOverlay(); }}
                  >
                    {project.texts.length === 0 && (
                      <span style={{ paddingLeft: "10px", fontSize: "10.5px", color: "#475569", pointerEvents: "none" }}>
                        Chưa có chữ — bấm “+ Chữ” hoặc nhấp đúp để thêm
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
                            setActiveTab("text");
                            seekOutputTime(txt.start);
                            dragTimelineRef.current = { trackType: "text", mode: "move", id: txt.id, startX: e.clientX, origStart: txt.start, origEnd: txt.end };
                          }}
                          style={{
                            position: "absolute",
                            left: `${leftPct}%`,
                            width: `${widthPct}%`,
                            top: "4px",
                            height: "22px",
                            borderRadius: "5px",
                            background: isSel ? "rgba(250,204,21,0.34)" : "rgba(234,179,8,0.2)",
                            border: isSel ? "1.5px solid #facc15" : "1px solid rgba(250,204,21,0.45)",
                            padding: "0 8px",
                            display: "flex",
                            alignItems: "center",
                            fontSize: "10.5px",
                            color: "#fef08a",
                            overflow: "hidden",
                            cursor: "grab",
                            boxSizing: "border-box",
                          }}
                        >
                          <div
                            onPointerDown={(e) => { e.stopPropagation(); dragTimelineRef.current = { trackType: "text", mode: "left", id: txt.id, startX: e.clientX, origStart: txt.start, origEnd: txt.end }; }}
                            style={{ position: "absolute", left: 0, top: 0, bottom: 0, width: "6px", cursor: "ew-resize", background: isSel ? "#facc15" : "transparent" }}
                          />
                          <span style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{txt.text}</span>
                          <div
                            onPointerDown={(e) => { e.stopPropagation(); dragTimelineRef.current = { trackType: "text", mode: "right", id: txt.id, startX: e.clientX, origStart: txt.start, origEnd: txt.end }; }}
                            style={{ position: "absolute", right: 0, top: 0, bottom: 0, width: "6px", cursor: "ew-resize", background: isSel ? "#facc15" : "transparent" }}
                          />
                        </div>
                      );
                    })}
                  </div>

                  {/* TRACK 3: BLUR / MOSAIC & STICKERS */}
                  <div
                    style={{ height: "30px", borderBottom: "1px solid rgb(255 255 255 / 6%)", position: "relative", display: "flex", alignItems: "center" }}
                    onDoubleClick={() => { setShowInspector(true); addBlurRegion(); }}
                  >
                    {project.blurs.length + project.stickers.length === 0 && (
                      <span style={{ paddingLeft: "10px", fontSize: "10.5px", color: "#475569", pointerEvents: "none" }}>
                        Chưa có vùng che/logo — bấm “+ Làm mờ” hoặc tab Che để thêm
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
                            setActiveTab("overlay");
                            seekOutputTime(ov.start);
                            dragTimelineRef.current = { trackType: ov._t, mode: "move", id: ov.id, startX: e.clientX, origStart: ov.start, origEnd: ov.end };
                          }}
                          style={{
                            position: "absolute",
                            left: `${leftPct}%`,
                            width: `${widthPct}%`,
                            top: "4px",
                            height: "22px",
                            borderRadius: "5px",
                            background: ov._t === "blur" ? "rgba(168,85,247,0.28)" : "rgba(56,189,248,0.28)",
                            border: isSel ? "1.5px solid #e9d5ff" : "1px solid rgba(192,132,252,0.5)",
                            padding: "0 8px",
                            display: "flex",
                            alignItems: "center",
                            fontSize: "10.5px",
                            color: "#f3e8ff",
                            overflow: "hidden",
                            cursor: "grab",
                            boxSizing: "border-box",
                          }}
                        >
                          <div onPointerDown={(e) => { e.stopPropagation(); dragTimelineRef.current = { trackType: ov._t, mode: "left", id: ov.id, startX: e.clientX, origStart: ov.start, origEnd: ov.end }; }} style={{ position: "absolute", left: 0, top: 0, bottom: 0, width: "6px", cursor: "ew-resize" }} />
                          <span style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{ov._label}</span>
                          <div onPointerDown={(e) => { e.stopPropagation(); dragTimelineRef.current = { trackType: ov._t, mode: "right", id: ov.id, startX: e.clientX, origStart: ov.start, origEnd: ov.end }; }} style={{ position: "absolute", right: 0, top: 0, bottom: 0, width: "6px", cursor: "ew-resize" }} />
                        </div>
                      );
                    })}
                  </div>

                  {/* TRACK 4: AUDIO & BGM */}
                  <div style={{ height: "34px", position: "relative", display: "flex", alignItems: "center", gap: "6px", padding: "0 4px" }} onClick={() => { setShowInspector(true); setActiveTab("audio"); }}>
                    <div style={{ flex: 1, height: "24px", borderRadius: "6px", background: project.audio.muted ? "rgba(148,163,184,0.14)" : "rgba(16,185,129,0.2)", border: "1px solid rgba(52,211,153,0.4)", padding: "0 10px", display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: "11px", color: "#a7f3d0", cursor: "pointer", overflow: "hidden", whiteSpace: "nowrap" }}>
                      <span>{project.audio.muted ? "🔇 Âm thanh gốc đã tắt" : `🔊 Âm thanh gốc (${Math.round(project.audio.original_volume * 100)}%)`}</span>
                      {project.bgm.enabled && (project.bgm.preset || project.bgm.custom_name) && (
                        <span style={{ color: "#fde047", marginLeft: "10px" }}>♪ Nhạc nền: {project.bgm.custom_name || project.bgm.preset} ({Math.round(project.bgm.volume * 100)}%)</span>
                      )}
                    </div>
                  </div>

                  {/* RED PLAYHEAD LINE */}
                  <div
                    style={{
                      position: "absolute",
                      top: 0,
                      bottom: 0,
                      left: `${Math.max(0, Math.min(100, (playhead / totalDur) * 100))}%`,
                      width: "2px",
                      background: "#ef4444",
                      pointerEvents: "none",
                      zIndex: 10,
                    }}
                  >
                    <div style={{ position: "absolute", top: 0, left: "-4px", width: "10px", height: "8px", borderRadius: "2px 2px 5px 5px", background: "#ef4444" }} />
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
