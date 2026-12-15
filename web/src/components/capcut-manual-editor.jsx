"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { CAPCUT_EDITOR_EVENT, openCapCutManualEditor } from "../lib/capcut-events";

export { CAPCUT_EDITOR_EVENT, openCapCutManualEditor };

/* ============================================================================
 * Presets & Constants
 * ========================================================================== */

const COLOR_PRESETS = [
  { key: "none", label: "Gốc", css: "", swatch: "linear-gradient(135deg,#334155 0%,#0f172a 100%)" },
  { key: "cinematic", label: "Điện ảnh", css: "contrast(1.14) saturate(0.92) brightness(0.98)", swatch: "linear-gradient(135deg,#0f766e 0%,#1e293b 55%,#7c2d12 100%)" },
  { key: "warm", label: "Ấm áp", css: "sepia(0.18) saturate(1.18) brightness(1.02)", swatch: "linear-gradient(135deg,#f59e0b 0%,#ea580c 60%,#7c2d12 100%)" },
  { key: "cool", label: "Lạnh", css: "hue-rotate(-12deg) saturate(1.08) contrast(1.05)", swatch: "linear-gradient(135deg,#38bdf8 0%,#2563eb 60%,#1e1b4b 100%)" },
  { key: "vivid", label: "Rực rỡ", css: "contrast(1.15) saturate(1.38) brightness(1.03)", swatch: "linear-gradient(135deg,#f43f5e 0%,#a855f7 50%,#06b6d4 100%)" },
  { key: "bw", label: "Đen trắng", css: "grayscale(1) contrast(1.18)", swatch: "linear-gradient(135deg,#f8fafc 0%,#64748b 55%,#09090b 100%)" },
  { key: "vintage", label: "Hoài cổ", css: "sepia(0.55) contrast(0.95) brightness(1.03)", swatch: "linear-gradient(135deg,#d6b384 0%,#8c6239 60%,#3b2618 100%)" },
  { key: "anime", label: "Nét HD", css: "contrast(1.12) saturate(1.28)", swatch: "linear-gradient(135deg,#34d399 0%,#3b82f6 55%,#ec4899 100%)" },
];

const TEXT_PRESETS = [
  { label: "Trắng viền đen", sample: "Phụ đề", color: "#ffffff", outline_color: "#000000", outline_width: 3, bg_color: "#000000", bg_opacity: 0, bold: true, italic: false, font_family: "Arial", animation: "none" },
  { label: "Vàng nổi bật", sample: "Nổi bật", color: "#fde047", outline_color: "#000000", outline_width: 3.5, bg_color: "#000000", bg_opacity: 0, bold: true, italic: false, font_family: "Segoe UI", animation: "pop" },
  { label: "Hộp tối", sample: "Hộp đen", color: "#ffffff", outline_color: "#000000", outline_width: 0, bg_color: "#0b0d12", bg_opacity: 0.82, bold: true, italic: false, font_family: "Segoe UI", animation: "fade" },
  { label: "Hộp trắng", sample: "Tối giản", color: "#09090b", outline_color: "#ffffff", outline_width: 0, bg_color: "#ffffff", bg_opacity: 0.94, bold: true, italic: false, font_family: "Tahoma", animation: "slide_up" },
  { label: "Tin nóng", sample: "TIN NÓNG", color: "#111111", outline_color: "#fde047", outline_width: 0, bg_color: "#facc15", bg_opacity: 0.96, bold: true, italic: false, font_family: "Impact", animation: "pop" },
  { label: "Nhấn đỏ", sample: "XEM NGAY", color: "#ffffff", outline_color: "#000000", outline_width: 0, bg_color: "#dc2626", bg_opacity: 0.94, bold: true, italic: false, font_family: "Arial", animation: "pop" },
];

const QUICK_STICKERS = [
  { key: "hot", label: "HOT", bg: "#ef4444", bg2: "#f97316", border: "#fef2f2", color: "#ffffff" },
  { key: "like", label: "LIKE", bg: "#00d2df", bg2: "#0284c7", border: "#e0f2fe", color: "#041318" },
  { key: "sub", label: "ĐĂNG KÝ", bg: "#dc2626", bg2: "#991b1b", border: "#fecaca", color: "#ffffff" },
  { key: "part1", label: "PHẦN 1", bg: "#f59e0b", bg2: "#d97706", border: "#fef3c7", color: "#111827" },
  { key: "warn", label: "CHÚ Ý", bg: "#facc15", bg2: "#eab308", border: "#18181b", color: "#09090b" },
  { key: "top1", label: "TOP 1", bg: "#8b5cf6", bg2: "#ec4899", border: "#f5d0fe", color: "#ffffff" },
];

const ASPECT_OPTIONS = [
  { key: "original", label: "Gốc" },
  { key: "16:9", label: "16:9" },
  { key: "9:16", label: "9:16" },
  { key: "1:1", label: "1:1" },
  { key: "4:5", label: "4:5" },
];

const FONT_FAMILIES = ["Arial", "Segoe UI", "Tahoma", "Verdana", "Georgia", "Impact"];

const TEXT_ANIMATIONS = [
  { key: "none", label: "Không" },
  { key: "fade", label: "Hiện dần" },
  { key: "pop", label: "Bật nảy Pop" },
  { key: "slide_up", label: "Trượt lên" },
];

const CUT_TRANSITIONS = [
  { key: "none", label: "Không" },
  { key: "fade", label: "Mờ dần" },
  { key: "dissolve", label: "Hòa tan" },
  { key: "wipeleft", label: "Quét trái" },
  { key: "wiperight", label: "Quét phải" },
  { key: "slideleft", label: "Trượt trái" },
];

const TRANSITION_PRESETS = [
  { key: "none", label: "Không mờ đầu/cuối", fadeIn: 0, fadeOut: 0, audioFade: 0 },
  { key: "quick", label: "Mờ nhanh (0.4s)", fadeIn: 0.4, fadeOut: 0.4, audioFade: 0.3 },
  { key: "cinema", label: "Mờ điện ảnh (1.0s)", fadeIn: 1.0, fadeOut: 1.0, audioFade: 0.8 },
  { key: "outro", label: "Mờ cuối video (1.2s)", fadeIn: 0, fadeOut: 1.2, audioFade: 1.0 },
];

const SPEED_PRESETS = [0.5, 0.75, 1.0, 1.25, 1.5, 2.0, 3.0, 4.0];

const SHORTCUT_ITEMS = [
  { keys: "Space", desc: "Phát / Tạm dừng" },
  { keys: "Ctrl+B / S", desc: "Tách đoạn tại kim phát" },
  { keys: "Q", desc: "Cắt bỏ phần bên trái" },
  { keys: "W", desc: "Cắt bỏ phần bên phải" },
  { keys: "Delete", desc: "Xóa đối tượng đang chọn" },
  { keys: "Ctrl+Z", desc: "Hoàn tác (Undo)" },
  { keys: "Ctrl+Y", desc: "Làm lại (Redo)" },
  { keys: "← / →", desc: "Tua lùi / tới 0.5s (Shift: 0.1s)" },
  { keys: "N", desc: "Bật / Tắt nam châm hút dính" },
  { keys: "?", desc: "Mở / Đóng bảng phím tắt" },
  { keys: "Double-click", desc: "Gõ sửa chữ trực tiếp trên khung" },
  { keys: "Esc", desc: "Đóng hộp thoại / Thoát sửa chữ" },
];

/* ============================================================================
 * Crisp Inline SVG Icon Set (15–16px, zero Unicode glyphs)
 * ========================================================================== */

function StudioIcon({ name, size = 15 }) {
  const p = {
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 2,
    strokeLinecap: "round",
    strokeLinejoin: "round",
    style: { flexShrink: 0, display: "block" },
  };
  switch (name) {
    case "scissors":
      return <svg {...p}><circle cx="6" cy="6" r="3" /><circle cx="6" cy="18" r="3" /><line x1="20" y1="4" x2="8.12" y2="15.88" /><line x1="14.47" y1="14.48" x2="20" y2="20" /><line x1="8.12" y1="8.12" x2="12" y2="12" /></svg>;
    case "undo":
      return <svg {...p}><path d="M3 7v6h6" /><path d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13" /></svg>;
    case "redo":
      return <svg {...p}><path d="M21 7v6h-6" /><path d="M3 17a9 9 0 0 1 9-9 9 9 0 0 1 6 2.3l3 2.7" /></svg>;
    case "help":
      return <svg {...p}><circle cx="12" cy="12" r="10" /><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" /><line x1="12" y1="17" x2="12.01" y2="17" /></svg>;
    case "export":
      return <svg {...p}><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><polyline points="17 8 12 3 7 8" /><line x1="12" y1="3" x2="12" y2="15" /></svg>;
    case "download":
      return <svg {...p}><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><polyline points="7 10 12 15 17 10" /><line x1="12" y1="15" x2="12" y2="3" /></svg>;
    case "minimize":
      return <svg {...p}><line x1="5" y1="12" x2="19" y2="12" /></svg>;
    case "maximize":
      return <svg {...p}><polyline points="15 3 21 3 21 9" /><polyline points="9 21 3 21 3 15" /><line x1="21" y1="3" x2="14" y2="10" /><line x1="3" y1="21" x2="10" y2="14" /></svg>;
    case "restore":
      return <svg {...p}><polyline points="4 14 10 14 10 20" /><polyline points="20 10 14 10 14 4" /><line x1="14" y1="10" x2="21" y2="3" /><line x1="3" y1="21" x2="10" y2="14" /></svg>;
    case "close":
      return <svg {...p}><line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" /></svg>;
    case "play":
      return <svg {...p} fill="currentColor" stroke="none"><polygon points="6 4 20 12 6 20 6 4" /></svg>;
    case "pause":
      return <svg {...p} fill="currentColor" stroke="none"><rect x="6" y="4" width="4" height="16" rx="1" /><rect x="14" y="4" width="4" height="16" rx="1" /></svg>;
    case "stop":
      return <svg {...p} fill="currentColor" stroke="none"><rect x="6" y="6" width="12" height="12" rx="2" /></svg>;
    case "media":
      return <svg {...p}><rect x="2" y="3" width="20" height="18" rx="2" /><line x1="7" y1="3" x2="7" y2="21" /><line x1="17" y1="3" x2="17" y2="21" /><line x1="2" y1="12" x2="22" y2="12" /></svg>;
    case "audio":
      return <svg {...p}><path d="M9 18V5l12-2v13" /><circle cx="6" cy="18" r="3" /><circle cx="18" cy="16" r="3" /></svg>;
    case "text":
      return <svg {...p}><polyline points="4 7 4 4 20 4 20 7" /><line x1="9" y1="20" x2="15" y2="20" /><line x1="12" y1="4" x2="12" y2="20" /></svg>;
    case "sticker":
      return <svg {...p}><circle cx="12" cy="12" r="10" /><path d="M8 14s1.5 2 4 2 4-2 4-2" /><line x1="9" y1="9" x2="9.01" y2="9" /><line x1="15" y1="9" x2="15.01" y2="9" /></svg>;
    case "effect":
      return <svg {...p}><path d="m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3L12 3Z" /></svg>;
    case "filter":
      return <svg {...p}><circle cx="12" cy="8" r="5" /><circle cx="8" cy="15" r="5" /><circle cx="16" cy="15" r="5" /></svg>;
    case "split":
      return <svg {...p}><line x1="12" y1="3" x2="12" y2="21" /><polyline points="8 7 4 12 8 17" /><polyline points="16 7 20 12 16 17" /></svg>;
    case "trimLeft":
      return <svg {...p}><line x1="5" y1="4" x2="5" y2="20" /><polyline points="14 8 10 12 14 16" /><line x1="10" y1="12" x2="20" y2="12" /></svg>;
    case "trimRight":
      return <svg {...p}><line x1="19" y1="4" x2="19" y2="20" /><polyline points="10 8 14 12 10 16" /><line x1="14" y1="12" x2="4" y2="12" /></svg>;
    case "copy":
      return <svg {...p}><rect x="9" y="9" width="13" height="13" rx="2" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" /></svg>;
    case "trash":
      return <svg {...p}><polyline points="3 6 5 6 21 6" /><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" /><path d="M10 11v6" /><path d="M14 11v6" /></svg>;
    case "magnet":
      return <svg {...p}><path d="m6 15-4-4 6.75-6.77a7.79 7.79 0 0 1 11 11L13 22l-4-4 6.39-6.36a2.14 2.14 0 0 0-3-3L6 15" /></svg>;
    case "grid":
      return <svg {...p}><rect x="3" y="3" width="18" height="18" rx="2" /><line x1="9" y1="3" x2="9" y2="21" /><line x1="15" y1="3" x2="15" y2="21" /><line x1="3" y1="9" x2="21" y2="9" /><line x1="3" y1="15" x2="21" y2="15" /></svg>;
    case "volume":
      return <svg {...p}><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" /><path d="M15.54 8.46a5 5 0 0 1 0 7.07" /><path d="M19.07 4.93a10 10 0 0 1 0 14.14" /></svg>;
    case "mute":
      return <svg {...p}><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" /><line x1="23" y1="9" x2="17" y2="15" /><line x1="17" y1="9" x2="23" y2="15" /></svg>;
    case "plus":
      return <svg {...p}><line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" /></svg>;
    case "zoomIn":
      return <svg {...p}><circle cx="11" cy="11" r="8" /><line x1="21" y1="21" x2="16.65" y2="16.65" /><line x1="11" y1="8" x2="11" y2="14" /><line x1="8" y1="11" x2="14" y2="11" /></svg>;
    case "zoomOut":
      return <svg {...p}><circle cx="11" cy="11" r="8" /><line x1="21" y1="21" x2="16.65" y2="16.65" /><line x1="8" y1="11" x2="14" y2="11" /></svg>;
    case "transition":
      return <svg {...p}><path d="M5 5h6v14H5z" /><path d="M13 5h6v14h-6z" /><path d="M10 12h4" /></svg>;
    case "upload":
      return <svg {...p}><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><polyline points="17 8 12 3 7 8" /><line x1="12" y1="3" x2="12" y2="15" /></svg>;
    case "rotate":
      return <svg {...p}><path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" /><path d="M21 3v5h-5" /></svg>;
    case "flipH":
      return <svg {...p}><path d="M8 3H5a2 2 0 0 0-2 2v14c0 1.1.9 2 2 2h3" /><path d="M16 3h3a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-3" /><line x1="12" y1="20" x2="12" y2="4" /></svg>;
    case "flipV":
      return <svg {...p}><path d="M3 8V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v3" /><path d="M3 16v3a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-3" /><line x1="4" y1="12" x2="20" y2="12" /></svg>;
    case "skipBack":
      return <svg {...p}><polygon points="19 20 9 12 19 4 19 20" /><line x1="5" y1="19" x2="5" y2="5" /></svg>;
    case "skipForward":
      return <svg {...p}><polygon points="5 4 15 12 5 20 5 4" /><line x1="19" y1="5" x2="19" y2="19" /></svg>;
    default:
      return <svg {...p}><circle cx="12" cy="12" r="8" /></svg>;
  }
}

/* ============================================================================
 * Helpers
 * ========================================================================== */

function makeStickerPngDataUrl(spec) {
  if (typeof document === "undefined") return "";
  const canvas = document.createElement("canvas");
  canvas.width = 360;
  canvas.height = 120;
  const ctx = canvas.getContext("2d");
  if (!ctx) return "";
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const r = 26;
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
  const grad = ctx.createLinearGradient(x, y, x + w, y + h);
  grad.addColorStop(0, spec.bg);
  grad.addColorStop(1, spec.bg2 || spec.bg);
  ctx.fillStyle = grad;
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
  const rem = Math.floor(s % 60);
  return `${String(m).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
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
    segments: [{ id: "seg_init", start: 0, end: dur, speed: 1.0, deleted: false, transition: "none", transition_duration: 0.5 }],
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
  const kept = (segments || []).filter((s) => !s.deleted);
  for (let i = 0; i < kept.length; i += 1) {
    const seg = kept[i];
    const sp = Math.max(0.25, Math.min(4.0, Number(seg.speed) || 1.0));
    const srcDur = Math.max(0.05, Number(seg.end) - Number(seg.start));
    const outDur = srcDur / sp;
    active.push({
      ...seg,
      speed: sp,
      transition: seg.transition || "none",
      transition_duration: Math.max(0.2, Math.min(1.5, Number(seg.transition_duration) || 0.5)),
      outStart: cursor,
      outEnd: cursor + outDur,
      outDur,
    });
    cursor += outDur;
  }
  // Compute estimated export duration (accounting for xfade overlap)
  let exportDuration = cursor;
  for (let i = 0; i < active.length - 1; i += 1) {
    const cur = active[i];
    const next = active[i + 1];
    if (cur.transition && cur.transition !== "none") {
      const d = Math.min(cur.transition_duration, Math.min(cur.outDur, next.outDur) * 0.5);
      if (d >= 0.08) exportDuration -= d;
    }
  }
  return { active, totalDuration: Math.max(0.1, cursor), exportDuration: Math.max(0.1, exportDuration) };
}

function outputToSourceTime(outTime, activeSegments) {
  for (let i = 0; i < activeSegments.length; i += 1) {
    const seg = activeSegments[i];
    if (outTime <= seg.outEnd + 0.001) {
      const offset = Math.max(0, outTime - seg.outStart);
      return { seg, segIndex: i, srcTime: Math.min(seg.end, seg.start + offset * seg.speed) };
    }
  }
  const lastIdx = activeSegments.length - 1;
  const last = activeSegments[lastIdx];
  return last ? { seg: last, segIndex: lastIdx, srcTime: last.end } : { seg: null, segIndex: -1, srcTime: 0 };
}

function chooseRulerStep(pxPerSec) {
  const candidates = [0.5, 1, 2, 5, 10, 15, 30, 60];
  for (const step of candidates) {
    if (step * pxPerSec >= 64) return step;
  }
  return 60;
}

function WaveformSvg({ peaks, muted }) {
  const bars =
    peaks && peaks.length > 0
      ? peaks
      : Array.from(
          { length: 96 },
          (_, i) => 0.18 + 0.58 * Math.abs(Math.sin(i * 0.37) * Math.cos(i * 0.13) + 0.32 * Math.sin(i * 0.81)),
        );
  const count = bars.length;
  return (
    <svg viewBox={`0 0 ${count * 4} 36`} preserveAspectRatio="none" style={{ width: "100%", height: "100%", display: "block", opacity: muted ? 0.25 : 0.9 }}>
      {bars.map((amp, i) => {
        const h = Math.max(2, Math.min(30, amp * 30));
        const y = (36 - h) / 2;
        return <rect key={i} x={i * 4 + 0.8} y={y} width={2.4} height={h} rx={1} fill={muted ? "#64748b" : "#10b981"} />;
      })}
    </svg>
  );
}

/* ============================================================================
 * Main Component
 * ========================================================================== */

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
  const projectRef = useRef(project);
  projectRef.current = project;

  const historyRef = useRef({ past: [], future: [] });
  const [historyTick, setHistoryTick] = useState(0);

  const [assetTab, setAssetTab] = useState("media"); // media | audio | text | sticker | effect | filter
  const [inspectorTab, setInspectorTab] = useState("video"); // video | audio | speed | adjust
  const [selected, setSelected] = useState({ type: "segment", id: "seg_init" });
  const [playhead, setPlayhead] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [isScrubbing, setIsScrubbing] = useState(false);
  const [timelineZoom, setTimelineZoom] = useState(1.0);
  const [magnetSnap, setMagnetSnap] = useState(true);
  const [previewScale, setPreviewScale] = useState(90);
  const [showGrid, setShowGrid] = useState(false);

  const [viewMode, setViewMode] = useState("windowed"); // windowed | fullscreen | minimized
  const [timelineHeight, setTimelineHeight] = useState(282);
  const [showExportModal, setShowExportModal] = useState(false);
  const [showShortcutsModal, setShowShortcutsModal] = useState(false);

  // Inline canvas text editing & snap guides
  const [editingTextId, setEditingTextId] = useState(null);
  const [snapGuides, setSnapGuides] = useState({ v: false, h: false });
  const [stageSize, setStageSize] = useState({ w: 640, h: 360 });

  // Filmstrip & Waveform media strip
  const [mediaStrip, setMediaStrip] = useState({ frames: [], peaks: [], duration: 0, loading: false });

  // BGM audition & synced playback
  const [auditionKey, setAuditionKey] = useState("");
  const auditionAudioRef = useRef(null);
  const bgmAudioRef = useRef(null);
  const [bgmAudioSrc, setBgmAudioSrc] = useState("");

  // SRT cues
  const [srtCues, setSrtCues] = useState([]);
  const srtCuesRef = useRef(srtCues);
  srtCuesRef.current = srtCues;
  const [selectedSrtIdx, setSelectedSrtIdx] = useState(null);

  // Render state
  const [rendering, setRendering] = useState(false);
  const [renderTask, setRenderTask] = useState(null);
  const [renderedPreviewUrl, setRenderedPreviewUrl] = useState("");
  const [showRenderedResult, setShowRenderedResult] = useState(false);

  const videoRef = useRef(null);
  const bgVideoRef = useRef(null);
  const stageRef = useRef(null);
  const timelineRef = useRef(null);
  const tlHeadersRef = useRef(null);
  const activeSegIdxRef = useRef(0);
  const dragCanvasRef = useRef(null);
  const dragTimelineRef = useRef(null);
  const dragSplitRef = useRef(null);
  const pollTimerRef = useRef(null);
  const videoRetryRef = useRef(0);

  useEffect(() => { setMounted(true); }, []);

  // Auto-dismiss transient notices after 4s
  useEffect(() => {
    if (!notice) return undefined;
    const t = setTimeout(() => setNotice(""), 4000);
    return () => clearTimeout(t);
  }, [notice]);

  // Push snapshot to Undo/Redo history
  const pushHistorySnapshot = useCallback((snapshot) => {
    if (!snapshot) return;
    historyRef.current.past.push(snapshot);
    if (historyRef.current.past.length > 50) historyRef.current.past.shift();
    historyRef.current.future = [];
    setHistoryTick((t) => t + 1);
  }, []);

  const commitProject = useCallback((updater) => {
    setProject((prev) => {
      const next = typeof updater === "function" ? updater(prev) : updater;
      if (next === prev) return prev;
      historyRef.current.past.push(prev);
      if (historyRef.current.past.length > 50) historyRef.current.past.shift();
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

  // Fetch filmstrip + audio waveform asynchronously (non-blocking)
  const fetchMediaStrip = useCallback(async (sourceFlag, modeVal) => {
    if (!client || !item?.video_id) return;
    setMediaStrip((prev) => ({ ...prev, loading: true }));
    try {
      const res = await client.json("/api/studio/manual-edit/media-strip", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          video_id: item.video_id,
          channel: item.channel || "default",
          mode: modeVal || item.mode || "voiceover",
          use_source: Boolean(sourceFlag),
        }),
      });
      setMediaStrip({
        frames: Array.isArray(res?.frames) ? res.frames : [],
        peaks: Array.isArray(res?.peaks) ? res.peaks : [],
        duration: Number(res?.duration || 0),
        loading: false,
      });
    } catch {
      setMediaStrip({ frames: [], peaks: [], duration: 0, loading: false });
    }
  }, [client, item?.channel, item?.mode, item?.video_id]);

  // Initial inspect load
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
        if (startWithSource && rawSubs.length > 0) {
          initial.texts = rawSubs.slice(0, 250).map((s, idx) => ({
            id: `sub_${idx}_${Date.now().toString(36).slice(-3)}`,
            srtIdx: idx,
            text: s.text,
            start: Math.max(0, Math.min(dur, Number(s.start || 0))),
            end: Math.max(0.2, Math.min(dur, Number(s.end || 1))),
            x: 50,
            y: 84,
            font_size: 38,
            font_family: "Arial",
            color: "#ffffff",
            outline_color: "#000000",
            outline_width: 3,
            bg_color: "#000000",
            bg_opacity: 0,
            bold: true,
            italic: false,
            animation: "none",
          }));
        }
        setProject(initial);
        setSelected({ type: "segment", id: initial.segments[0].id });
        activeSegIdxRef.current = 0;
        historyRef.current = { past: [], future: [] };
        setHistoryTick(0);
        const streamPath = startWithSource ? res.source_stream_path : res.output_stream_path;
        if (streamPath) {
          videoRetryRef.current = 0;
          const url = await client.mediaUrl(streamPath, { refresh: true });
          if (alive) setVideoUrl(url);
        }
        fetchMediaStrip(startWithSource, res.mode || item.mode);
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
      if (auditionAudioRef.current) {
        auditionAudioRef.current.pause();
        auditionAudioRef.current = null;
      }
    };
  }, [client, fetchMediaStrip, item.channel, item.mode, item.video_id]);

  // Measure preview stage for exact proportional text scaling (stageHeight / 720)
  useEffect(() => {
    const el = stageRef.current;
    if (!el || typeof ResizeObserver === "undefined") return undefined;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const cr = entry.contentRect;
        if (cr.width > 10 && cr.height > 10) {
          setStageSize({ w: cr.width, h: cr.height });
        }
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [loading, viewMode, project.aspect_ratio, previewScale]);

  // Resolve BGM audio URL for synced preview playback
  useEffect(() => {
    let alive = true;
    const resolveBgm = async () => {
      if (!project.bgm?.enabled) {
        setBgmAudioSrc("");
        return;
      }
      if (project.bgm.data_url) {
        setBgmAudioSrc(project.bgm.data_url);
        return;
      }
      if (project.bgm.preset && client) {
        try {
          const url = await client.mediaUrl(`/api/music/preset/${encodeURIComponent(project.bgm.preset)}`);
          if (alive) setBgmAudioSrc(url);
        } catch {
          if (alive) setBgmAudioSrc("");
        }
        return;
      }
      setBgmAudioSrc("");
    };
    resolveBgm();
    return () => { alive = false; };
  }, [client, project.bgm?.data_url, project.bgm?.enabled, project.bgm?.preset]);

  // Live BGM audition (▶/⏹ in left Audio drawer)
  const toggleBgmAudition = useCallback(async (moodKey) => {
    if (auditionKey === moodKey) {
      if (auditionAudioRef.current) {
        auditionAudioRef.current.pause();
        auditionAudioRef.current = null;
      }
      setAuditionKey("");
      return;
    }
    if (auditionAudioRef.current) {
      auditionAudioRef.current.pause();
      auditionAudioRef.current = null;
    }
    try {
      const url = await client.mediaUrl(`/api/music/preset/${encodeURIComponent(moodKey)}`);
      const audio = new Audio();
      audio.crossOrigin = "anonymous";
      audio.src = url;
      audio.volume = 0.65;
      audio.onended = () => setAuditionKey("");
      auditionAudioRef.current = audio;
      setAuditionKey(moodKey);
      await audio.play();
    } catch {
      setAuditionKey("");
      setNotice("Không phát thử được bản nhạc nền này.");
    }
  }, [auditionKey, client]);

  const switchSourceMode = async (nextUseSource) => {
    if (!inspectData || nextUseSource === useSource) return;
    const path = nextUseSource ? inspectData.source_stream_path : inspectData.output_stream_path;
    if (!path) return;
    try {
      videoRetryRef.current = 0;
      const url = await client.mediaUrl(path, { refresh: true });
      setUseSource(nextUseSource);
      setVideoUrl(url);
      setPlaying(false);
      setPlayhead(0);
      activeSegIdxRef.current = 0;
      const dur = Number((nextUseSource ? inspectData.source_probe?.duration : inspectData.probe?.duration) || 10);
      const segId = `seg_${Date.now()}`;
      const shouldAutoSub = nextUseSource && srtCues.length > 0 && project.texts.length === 0;
      const autoTexts = shouldAutoSub
        ? srtCues.slice(0, 250).map((s, idx) => ({
            id: `sub_${idx}_${Date.now().toString(36).slice(-3)}`,
            srtIdx: idx,
            text: s.text,
            start: Math.max(0, Math.min(dur, Number(s.start || 0))),
            end: Math.max(0.2, Math.min(dur, Number(s.end || 1))),
            x: 50,
            y: 84,
            font_size: 38,
            font_family: "Arial",
            color: "#ffffff",
            outline_color: "#000000",
            outline_width: 3,
            bg_color: "#000000",
            bg_opacity: 0,
            bold: true,
            italic: false,
            animation: "none",
          }))
        : null;
      commitProject((prev) => ({
        ...prev,
        segments: [{ id: segId, start: 0, end: dur, speed: 1.0, deleted: false, transition: "none", transition_duration: 0.5 }],
        ...(autoTexts ? { texts: autoTexts } : {}),
      }));
      setSelected({ type: "segment", id: segId });
      fetchMediaStrip(nextUseSource, inspectData.mode || item.mode);
      setNotice(nextUseSource ? (shouldAutoSub ? `Đã chuyển sang Video gốc & nạp ${autoTexts.length} sub.` : "Đang chỉnh Video gốc.") : "Đang chỉnh Thành phẩm AI.");
    } catch (err) {
      setError(err?.message || "Không đổi được nguồn xem trước.");
    }
  };

  const timelineMap = useMemo(() => computeTimelineMap(project.segments), [project.segments]);
  const totalDur = timelineMap.totalDuration;
  const exportDur = timelineMap.exportDuration;
  const activeSegments = timelineMap.active;

  // Sync offscreen BGM audio element with timeline playhead & play state
  const syncBgmAudio = useCallback((outTime, shouldPlay) => {
    const bgmEl = bgmAudioRef.current;
    if (!bgmEl || !project.bgm?.enabled || !bgmAudioSrc) return;
    bgmEl.volume = Math.max(0, Math.min(1, Number(project.bgm.volume ?? 0.28)));
    bgmEl.loop = Boolean(project.bgm.loop ?? true);
    const bgmStart = Math.max(0, Number(project.bgm.start || 0));
    if (outTime < bgmStart) {
      if (!bgmEl.paused) bgmEl.pause();
      return;
    }
    const targetBgmTime = outTime - bgmStart;
    if (Number.isFinite(bgmEl.duration) && bgmEl.duration > 0) {
      if (!bgmEl.loop && targetBgmTime >= bgmEl.duration) {
        if (!bgmEl.paused) bgmEl.pause();
        return;
      }
      const desiredBgmTime = bgmEl.loop ? (targetBgmTime % bgmEl.duration) : Math.min(bgmEl.duration, targetBgmTime);
      if (Math.abs((bgmEl.currentTime || 0) - desiredBgmTime) > 0.35) {
        try {
          bgmEl.currentTime = desiredBgmTime;
        } catch {}
      }
    }
    if (shouldPlay && bgmEl.paused) {
      bgmEl.play().catch(() => {});
    } else if (!shouldPlay && !bgmEl.paused) {
      bgmEl.pause();
    }
  }, [bgmAudioSrc, project.bgm?.enabled, project.bgm?.loop, project.bgm?.start, project.bgm?.volume]);

  const seekOutputTime = useCallback((nextOutTime, { keepPlaying = null } = {}) => {
    const clamped = Math.max(0, Math.min(totalDur, Number(nextOutTime) || 0));
    setPlayhead(clamped);
    const vid = videoRef.current;
    const bgVid = bgVideoRef.current;
    if (!vid || !activeSegments.length) return;
    const { seg, segIndex, srcTime } = outputToSourceTime(clamped, activeSegments);
    if (seg) {
      activeSegIdxRef.current = Math.max(0, segIndex);
      try {
        vid.playbackRate = seg.speed;
        vid.currentTime = srcTime;
        if (bgVid) {
          bgVid.playbackRate = seg.speed;
          bgVid.currentTime = srcTime;
        }
        if (keepPlaying === true) {
          vid.play().catch(() => {});
          bgVid?.play().catch(() => {});
          syncBgmAudio(clamped, true);
        } else if (keepPlaying === false) {
          vid.pause();
          bgVid?.pause();
          syncBgmAudio(clamped, false);
        } else {
          syncBgmAudio(clamped, !vid.paused);
        }
      } catch {}
    }
  }, [activeSegments, syncBgmAudio, totalDur]);

  const togglePlay = useCallback(() => {
    const vid = videoRef.current;
    const bgVid = bgVideoRef.current;
    if (!vid) return;
    if (vid.paused) {
      if (auditionAudioRef.current) {
        auditionAudioRef.current.pause();
        auditionAudioRef.current = null;
        setAuditionKey("");
      }
      if (playhead >= totalDur - 0.08) {
        seekOutputTime(0, { keepPlaying: true });
      } else {
        const { seg, segIndex } = outputToSourceTime(playhead, activeSegments);
        if (seg) {
          activeSegIdxRef.current = Math.max(0, segIndex);
          vid.playbackRate = seg.speed;
          if (bgVid) {
            bgVid.playbackRate = seg.speed;
            bgVid.currentTime = vid.currentTime;
          }
        }
        vid.play().catch(() => {});
        bgVid?.play().catch(() => {});
        syncBgmAudio(playhead, true);
      }
    } else {
      vid.pause();
      bgVid?.pause();
      syncBgmAudio(playhead, false);
    }
  }, [activeSegments, playhead, seekOutputTime, syncBgmAudio, totalDur]);

  useEffect(() => {
    const vid = videoRef.current;
    if (!vid) return;
    vid.muted = Boolean(project.audio?.muted);
    vid.volume = Math.max(0, Math.min(1, Number(project.audio?.original_volume ?? 1)));
  }, [project.audio?.muted, project.audio?.original_volume, videoUrl]);

  useEffect(() => {
    const bgmEl = bgmAudioRef.current;
    if (!bgmEl) return;
    bgmEl.volume = Math.max(0, Math.min(1, Number(project.bgm?.volume ?? 0.28)));
    bgmEl.loop = Boolean(project.bgm?.loop ?? true);
    if (!project.bgm?.enabled) bgmEl.pause();
  }, [project.bgm?.enabled, project.bgm?.loop, project.bgm?.volume]);

  // Bug Fix #2: Track activeSegIdxRef so duplicated video segments play sequentially without jumping back to copy 1
  const handleVideoTimeUpdate = () => {
    const vid = videoRef.current;
    const bgVid = bgVideoRef.current;
    if (!vid || !activeSegments.length) return;
    const curSrc = vid.currentTime;
    let idx = Math.max(0, Math.min(activeSegments.length - 1, activeSegIdxRef.current));
    const curSeg = activeSegments[idx];

    if (curSeg && curSrc >= curSeg.start - 0.06 && curSrc <= curSeg.end + 0.04) {
      if (Math.abs(vid.playbackRate - curSeg.speed) > 0.01) {
        try {
          vid.playbackRate = curSeg.speed;
          if (bgVid) bgVid.playbackRate = curSeg.speed;
        } catch {}
      }
      const outTime = curSeg.outStart + Math.max(0, curSrc - curSeg.start) / curSeg.speed;
      setPlayhead(Math.min(totalDur, outTime));
      syncBgmAudio(outTime, !vid.paused);
      if (bgVid) {
        if (Math.abs(bgVid.currentTime - curSrc) > 0.2) {
          try { bgVid.currentTime = curSrc; } catch {}
        }
        if (!vid.paused && bgVid.paused) {
          bgVid.play().catch(() => {});
        }
      }
      return;
    }

    // Reached end of current segment -> advance to next segment in timeline order (even if it's a duplicate!)
    if (curSeg && curSrc > curSeg.end + 0.04) {
      const nextIdx = idx + 1;
      if (nextIdx < activeSegments.length) {
        const nextSeg = activeSegments[nextIdx];
        activeSegIdxRef.current = nextIdx;
        try {
          vid.playbackRate = nextSeg.speed;
          vid.currentTime = nextSeg.start;
          if (bgVid) {
            bgVid.playbackRate = nextSeg.speed;
            bgVid.currentTime = nextSeg.start;
          }
        } catch {}
        setPlayhead(nextSeg.outStart);
        syncBgmAudio(nextSeg.outStart, !vid.paused);
      } else {
        vid.pause();
        bgVid?.pause();
        setPlaying(false);
        setPlayhead(totalDur);
        syncBgmAudio(totalDur, false);
      }
      return;
    }

    // Fallback if user seeked video element directly
    const foundIdx = activeSegments.findIndex((s) => curSrc >= s.start - 0.05 && curSrc <= s.end + 0.05);
    if (foundIdx >= 0) {
      activeSegIdxRef.current = foundIdx;
      const seg = activeSegments[foundIdx];
      const outTime = seg.outStart + Math.max(0, curSrc - seg.start) / seg.speed;
      setPlayhead(Math.min(totalDur, outTime));
    }
  };

  /* ==========================================================================
   * Timeline Editing Actions
   * ======================================================================== */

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
          nextSegs.push({ ...s, id: idA, end: Number(srcTime.toFixed(2)), transition: "none", transition_duration: 0.5 });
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
      font_family: base.font_family || "Arial",
      color: base.color,
      outline_color: base.outline_color,
      outline_width: base.outline_width,
      bg_color: base.bg_color,
      bg_opacity: base.bg_opacity,
      bold: base.bold ?? true,
      italic: base.italic ?? false,
      animation: base.animation || "none",
    };
    commitProject((prev) => ({ ...prev, texts: [...prev.texts, itemText] }));
    setSelected({ type: "text", id });
  }, [commitProject, playhead, totalDur]);

  const loadAiSubtitlesToTrack = useCallback(() => {
    const subs = srtCues.length ? srtCues : (inspectData?.subtitles || []);
    if (!subs.length) return;
    const mapped = subs.slice(0, 250).map((s, idx) => ({
      id: `sub_${idx}_${Date.now().toString(36).slice(-3)}`,
      srtIdx: idx,
      text: s.text,
      start: Math.max(0, Math.min(totalDur, Number(s.start || 0))),
      end: Math.max(0.2, Math.min(totalDur, Number(s.end || 1))),
      x: 50,
      y: 84,
      font_size: 38,
      font_family: "Arial",
      color: "#ffffff",
      outline_color: "#000000",
      outline_width: 3,
      bg_color: "#000000",
      bg_opacity: 0,
      bold: true,
      italic: false,
      animation: "none",
    }));
    commitProject((prev) => ({ ...prev, texts: mapped }));
    if (mapped[0]) setSelected({ type: "text", id: mapped[0].id });
    setNotice(`Đã nạp ${mapped.length} câu phụ đề vào Track Văn bản.`);
  }, [commitProject, inspectData?.subtitles, srtCues, totalDur]);

  // Bug Fix #3: Editing an SRT cue automatically syncs/converts into project.texts so edits are exported!
  const handleSrtCueChange = useCallback((idx, newText) => {
    const currentCue = srtCuesRef.current[idx];
    setSrtCues((prev) => prev.map((c, i) => (i === idx ? { ...c, text: newText } : c)));
    commitProject((proj) => {
      const existingIdx = proj.texts.findIndex((t) => t.srtIdx === idx);
      if (existingIdx >= 0) {
        return {
          ...proj,
          texts: proj.texts.map((t) => (t.srtIdx === idx ? { ...t, text: newText } : t)),
        };
      }
      if (!currentCue) return proj;
      const newOverlay = {
        id: `sub_${idx}_${Date.now().toString(36).slice(-3)}`,
        srtIdx: idx,
        text: newText,
        start: Math.max(0, Math.min(totalDur, Number(currentCue.start || 0))),
        end: Math.max(0.2, Math.min(totalDur, Number(currentCue.end || 1))),
        x: 50,
        y: 84,
        font_size: 38,
        font_family: "Arial",
        color: "#ffffff",
        outline_color: "#000000",
        outline_width: 3,
        bg_color: "#000000",
        bg_opacity: 0,
        bold: true,
        italic: false,
        animation: "none",
      };
      return { ...proj, texts: [...proj.texts, newOverlay] };
    });
  }, [commitProject, totalDur]);

  const addBlurRegion = useCallback((kind = "blur") => {
    const id = `blur_${Date.now().toString(36)}`;
    const start = Number(Math.max(0, playhead).toFixed(2));
    const end = Number(Math.min(totalDur, start + Math.min(5, Math.max(1.5, totalDur - start))).toFixed(2));
    const br = { id, x: 15, y: 74, w: 70, h: 15, start, end: Math.max(start + 0.5, end), kind, strength: 16 };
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

  /* ==========================================================================
   * Bug Fix #5: Full CapCut Keyboard Shortcuts
   * ======================================================================== */
  useEffect(() => {
    if (viewMode === "minimized") return undefined;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (event) => {
      const tag = String(event.target?.tagName || "").toLowerCase();
      const typing = tag === "input" || tag === "textarea" || tag === "select";
      if (event.key === "Escape") {
        if (editingTextId) { setEditingTextId(null); return; }
        if (showShortcutsModal) { setShowShortcutsModal(false); return; }
        if (showExportModal) { setShowExportModal(false); return; }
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
      if (event.key === "?") {
        event.preventDefault();
        setShowShortcutsModal((v) => !v);
        return;
      }
      if (event.code === "Space") { event.preventDefault(); togglePlay(); }
      else if (event.key.toLowerCase() === "s") { event.preventDefault(); splitAtPlayhead(); }
      else if (event.key.toLowerCase() === "q") { event.preventDefault(); trimLeftAtPlayhead(); }
      else if (event.key.toLowerCase() === "w") { event.preventDefault(); trimRightAtPlayhead(); }
      else if (event.key.toLowerCase() === "n") { event.preventDefault(); setMagnetSnap((v) => !v); }
      else if (event.key === "Delete" || event.key === "Backspace") { event.preventDefault(); deleteSelected(); }
      else if (event.key === "ArrowLeft") { event.preventDefault(); seekOutputTime(playhead - (event.shiftKey ? 0.1 : 0.5)); }
      else if (event.key === "ArrowRight") { event.preventDefault(); seekOutputTime(playhead + (event.shiftKey ? 0.1 : 0.5)); }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKey);
    };
  }, [deleteSelected, editingTextId, onClose, playhead, redo, rendering, seekOutputTime, showExportModal, showShortcutsModal, splitAtPlayhead, togglePlay, trimLeftAtPlayhead, trimRightAtPlayhead, undo, viewMode]);

  /* ==========================================================================
   * Canvas Drag / 4-Corner Resize + Cyan Smart Center-Snap + Undo History
   * ======================================================================== */

  const startCanvasDrag = (event, payload) => {
    event.stopPropagation();
    dragCanvasRef.current = {
      ...payload,
      startX: event.clientX,
      startY: event.clientY,
      snapshot: projectRef.current,
      didMutate: false,
    };
  };

  const onStagePointerMove = (event) => {
    const drag = dragCanvasRef.current;
    const stage = stageRef.current;
    if (!drag || !stage) return;
    const rect = stage.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const dxPct = ((event.clientX - drag.startX) / rect.width) * 100;
    const dyPct = ((event.clientY - drag.startY) / rect.height) * 100;
    if (Math.abs(dxPct) > 0.1 || Math.abs(dyPct) > 0.1) drag.didMutate = true;

    const snapCenter = (val) => (Math.abs(val - 50) <= 1.6 ? { val: 50, snapped: true } : { val, snapped: false });

    if (drag.kind === "text-move") {
      const rx = snapCenter(Math.max(4, Math.min(96, drag.origX + dxPct)));
      const ry = snapCenter(Math.max(4, Math.min(96, drag.origY + dyPct)));
      setSnapGuides({ v: rx.snapped, h: ry.snapped });
      setProject((prev) => ({
        ...prev,
        texts: prev.texts.map((t) => (t.id === drag.id ? { ...t, x: Number(rx.val.toFixed(1)), y: Number(ry.val.toFixed(1)) } : t)),
      }));
      return;
    }

    if (drag.kind === "text-scale") {
      const signX = drag.corner?.includes("w") ? -1 : 1;
      const signY = drag.corner?.includes("n") ? -1 : 1;
      const delta = (dxPct * signX + dyPct * signY) * 0.7;
      const nextFs = Math.max(16, Math.min(120, Math.round(drag.origFontSize + delta)));
      setProject((prev) => ({
        ...prev,
        texts: prev.texts.map((t) => (t.id === drag.id ? { ...t, font_size: nextFs } : t)),
      }));
      return;
    }

    if (drag.kind === "sticker-move") {
      const rx = snapCenter(Math.max(4, Math.min(96, drag.origX + dxPct)));
      const ry = snapCenter(Math.max(4, Math.min(96, drag.origY + dyPct)));
      setSnapGuides({ v: rx.snapped, h: ry.snapped });
      setProject((prev) => ({
        ...prev,
        stickers: prev.stickers.map((s) => (s.id === drag.id ? { ...s, x: Number(rx.val.toFixed(1)), y: Number(ry.val.toFixed(1)) } : s)),
      }));
      return;
    }

    if (drag.kind === "sticker-scale") {
      const signX = drag.corner?.includes("w") ? -1 : 1;
      const nextW = Math.max(5, Math.min(85, Number((drag.origW + dxPct * signX * 1.4).toFixed(1))));
      setProject((prev) => ({
        ...prev,
        stickers: prev.stickers.map((s) => (s.id === drag.id ? { ...s, w: nextW } : s)),
      }));
      return;
    }

    if (drag.kind === "blur-move") {
      let nx = Math.max(0, Math.min(100 - drag.origW, drag.origX + dxPct));
      let ny = Math.max(0, Math.min(100 - drag.origH, drag.origY + dyPct));
      const cx = nx + drag.origW / 2;
      const cy = ny + drag.origH / 2;
      const sx = snapCenter(cx);
      const sy = snapCenter(cy);
      if (sx.snapped) nx = 50 - drag.origW / 2;
      if (sy.snapped) ny = 50 - drag.origH / 2;
      setSnapGuides({ v: sx.snapped, h: sy.snapped });
      setProject((prev) => ({
        ...prev,
        blurs: prev.blurs.map((b) => (b.id === drag.id ? { ...b, x: Number(nx.toFixed(1)), y: Number(ny.toFixed(1)) } : b)),
      }));
      return;
    }

    if (drag.kind === "blur-resize") {
      const c = drag.corner || "se";
      let nx = drag.origX;
      let ny = drag.origY;
      let nw = drag.origW;
      let nh = drag.origH;
      if (c.includes("e")) nw = Math.max(4, Math.min(100 - drag.origX, drag.origW + dxPct));
      if (c.includes("s")) nh = Math.max(4, Math.min(100 - drag.origY, drag.origH + dyPct));
      if (c.includes("w")) {
        const clampedDx = Math.max(-drag.origX, Math.min(drag.origW - 4, dxPct));
        nx = drag.origX + clampedDx;
        nw = drag.origW - clampedDx;
      }
      if (c.includes("n")) {
        const clampedDy = Math.max(-drag.origY, Math.min(drag.origH - 4, dyPct));
        ny = drag.origY + clampedDy;
        nh = drag.origH - clampedDy;
      }
      setProject((prev) => ({
        ...prev,
        blurs: prev.blurs.map((b) => (b.id === drag.id ? { ...b, x: Number(nx.toFixed(1)), y: Number(ny.toFixed(1)), w: Number(nw.toFixed(1)), h: Number(nh.toFixed(1)) } : b)),
      }));
    }
  };

  /* ==========================================================================
   * Timeline Drag / Trim / BGM Offset + Undo History
   * ======================================================================== */

  const startTimelineDrag = (event, payload) => {
    event.stopPropagation();
    if (payload.trackType === "playhead") setIsScrubbing(true);
    const rect = timelineRef.current?.getBoundingClientRect();
    const startPxPerSec = rect && rect.width > 0 ? rect.width / Math.max(0.1, totalDur) : 48;
    dragTimelineRef.current = {
      ...payload,
      startX: event.clientX,
      startPxPerSec,
      snapshot: payload.trackType === "playhead" ? null : projectRef.current,
      didMutate: false,
    };
  };

  const onTimelinePointerMove = (event) => {
    const drag = dragTimelineRef.current;
    const track = timelineRef.current;
    if (!drag || !track) return;
    const rect = track.getBoundingClientRect();
    if (!rect.width) return;

    if (drag.trackType === "playhead") {
      const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
      seekOutputTime(ratio * totalDur);
      return;
    }

    const pxRate = drag.startPxPerSec || (rect.width / Math.max(0.1, totalDur));
    const deltaSec = (event.clientX - drag.startX) / pxRate;
    if (Math.abs(deltaSec) > 0.01) drag.didMutate = true;

    // BGM horizontal start offset drag
    if (drag.trackType === "bgm") {
      const nextStart = Math.max(0, Math.min(Math.max(0, totalDur - 0.5), Number((drag.origStart + deltaSec).toFixed(2))));
      setProject((prev) => ({ ...prev, bgm: { ...prev.bgm, start: nextStart } }));
      return;
    }

    // Video segment edge trim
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

    // Text / Blur / Sticker move & resize with magnetic snap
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
    setTimelineHeight(Math.max(196, Math.min(440, split.startHeight + (split.startY - event.clientY))));
  };

  // Bug Fix #1: Commit pre-drag snapshot into Undo/Redo history on pointer up
  const onAnyPointerUp = useCallback(() => {
    if (dragCanvasRef.current?.didMutate && dragCanvasRef.current?.snapshot) {
      pushHistorySnapshot(dragCanvasRef.current.snapshot);
    }
    if (dragTimelineRef.current?.didMutate && dragTimelineRef.current?.snapshot) {
      pushHistorySnapshot(dragTimelineRef.current.snapshot);
    }
    dragCanvasRef.current = null;
    dragTimelineRef.current = null;
    dragSplitRef.current = null;
    setSnapGuides({ v: false, h: false });
    setIsScrubbing(false);
  }, [pushHistorySnapshot]);

  // Ensure releasing the pointer outside the modal/window never leaves a drag stuck
  useEffect(() => {
    window.addEventListener("pointerup", onAnyPointerUp);
    window.addEventListener("pointercancel", onAnyPointerUp);
    return () => {
      window.removeEventListener("pointerup", onAnyPointerUp);
      window.removeEventListener("pointercancel", onAnyPointerUp);
    };
  }, [onAnyPointerUp]);

  /* ==========================================================================
   * Export / Render
   * ======================================================================== */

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

  /* ==========================================================================
   * Derived View State
   * ======================================================================== */

  const activeProbe = useSource ? inspectData?.source_probe : inspectData?.probe;
  const probeW = activeProbe?.width || 1280;
  const probeH = activeProbe?.height || 720;
  const probeFps = Math.round(activeProbe?.fps || 30);
  const sourceDur = Math.max(0.1, Number(activeProbe?.duration || totalDur));

  const presetObj = COLOR_PRESETS.find((p) => p.key === project.color.preset) || COLOR_PRESETS[0];
  const cssFilter = [
    presetObj.css,
    `brightness(${(1 + Number(project.color.brightness || 0)).toFixed(2)})`,
    `contrast(${Number(project.color.contrast ?? 1).toFixed(2)})`,
    `saturate(${Number(project.color.saturation ?? 1).toFixed(2)})`,
  ].filter(Boolean).join(" ");

  const tf = project.transform;
  const cssTransform = `translate(${tf.pan_x}%, ${tf.pan_y}%) scale(${tf.zoom}) rotate(${tf.rotate}deg) scaleX(${tf.flip_h ? -1 : 1}) scaleY(${tf.flip_v ? -1 : 1})`;

  const stageRatioNum =
    project.aspect_ratio === "16:9" ? 16 / 9
      : project.aspect_ratio === "9:16" ? 9 / 16
        : project.aspect_ratio === "1:1" ? 1
          : project.aspect_ratio === "4:5" ? 4 / 5
            : Math.max(0.25, Math.min(4, probeW / Math.max(1, probeH)));

  const showBlurBgLayer = project.aspect_ratio !== "original" && project.bg_mode === "blur_bg";
  const videoObjectFit = project.bg_mode === "crop" ? "cover" : "contain";

  // Live fade_in / fade_out preview opacity
  let stageFadeOpacity = 1;
  const fadeInSec = Number(project.fade_in || 0);
  const fadeOutSec = Number(project.fade_out || 0);
  if (fadeInSec > 0.05 && playhead < fadeInSec) {
    stageFadeOpacity = Math.min(stageFadeOpacity, Math.max(0, playhead / fadeInSec));
  }
  if (fadeOutSec > 0.05 && playhead > totalDur - fadeOutSec) {
    stageFadeOpacity = Math.min(stageFadeOpacity, Math.max(0, (totalDur - playhead) / fadeOutSec));
  }

  // Bug Fix #4: Proportional font scale matching backend ASS PlayRes min(W, H)/720
  const textRefScale = Math.max(0.25, Math.min(stageSize.w, stageSize.h) / 720);

  const selectedSegment = selected.type === "segment" ? project.segments.find((s) => s.id === selected.id && !s.deleted) : (activeSegments[0] || null);
  const selectedSegmentActiveIdx = selectedSegment ? activeSegments.findIndex((s) => s.id === selectedSegment.id) : -1;
  const canHaveCutTransition = selectedSegmentActiveIdx >= 0 && selectedSegmentActiveIdx < activeSegments.length - 1;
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

  const updateSelectedSegment = (patch) => {
    if (!selectedSegment) return;
    commitProject((prev) => ({ ...prev, segments: prev.segments.map((s) => (s.id === selectedSegment.id ? { ...s, ...patch } : s)) }));
  };

  // Dynamic zoom-aware timeline width & ruler ticks
  const timelinePxWidth = Math.max(720, Math.round(totalDur * 48 * timelineZoom));
  const pxPerSec = timelinePxWidth / Math.max(0.1, totalDur);
  const rulerStep = chooseRulerStep(pxPerSec);
  const rulerTicks = [];
  for (let t = 0; t <= totalDur + 0.001; t += rulerStep) {
    rulerTicks.push(Number(t.toFixed(2)));
  }

  /* ==========================================================================
   * Minimized Dock Mode
   * ======================================================================== */
  if (viewMode === "minimized") {
    return createPortal(
      <div className="cc-studio-minibar">
        <span className="cc-studio-minibar-dot" />
        <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
          <strong style={{ fontSize: 12 }}>CapCut Studio · {item.title || item.video_id}</strong>
          <span style={{ fontSize: 11, color: "#9aa3b2" }}>
            {rendering ? `${renderTask?.stage || "Đang xuất..."} (${renderTask?.progress || 0}%)` : "Đang thu gọn"}
          </span>
        </div>
        <button className="cc-btn is-primary is-sm" onClick={() => setViewMode("windowed")}>Mở lại</button>
        {!rendering && <button className="cc-icon-btn" onClick={onClose} title="Đóng"><StudioIcon name="close" /></button>}
      </div>,
      document.body
    );
  }

  /* ==========================================================================
   * Main Studio Modal
   * ======================================================================== */
  const bgmPresets = inspectData?.bgm_presets?.length
    ? inspectData.bgm_presets
    : [
        { key: "lofi", label: "Lofi Chill", desc: "Nhẹ nhàng, thư giãn" },
        { key: "epic", label: "Epic Điện ảnh", desc: "Kịch tính, cao trào" },
        { key: "action", label: "Action Nhanh", desc: "Tiết tấu sôi động" },
        { key: "funny", label: "Vui nhộn", desc: "Hài hước, giải trí" },
      ];

  const modalNode = (
    <div
      className={`cc-studio-backdrop${viewMode === "fullscreen" ? " is-fullscreen" : ""}`}
      onPointerMove={(e) => {
        onStagePointerMove(e);
        onTimelinePointerMove(e);
        onSplitPointerMove(e);
      }}
      onPointerUp={onAnyPointerUp}
      onPointerCancel={onAnyPointerUp}
    >
      {/* Synced offscreen BGM audio element */}
      {bgmAudioSrc && <audio ref={bgmAudioRef} src={bgmAudioSrc} crossOrigin="anonymous" preload="auto" style={{ display: "none" }} />}

      <div className="cc-studio" data-testid="capcut-studio-root">
        {/* ======================== 1. TOP HEADER (48px) ======================== */}
        <header className="cc-header">
          <div className="cc-header-left">
            <div className="cc-brand">
              <span className="cc-brand-badge"><StudioIcon name="scissors" size={14} /></span>
              <span>CapCut Studio</span>
            </div>
            <span className="cc-divider-v" />
            <span className="cc-video-title" title={item.title || item.video_id}>{item.title || item.video_id}</span>
            <span className="cc-meta-pill">
              {probeW}×{probeH} · {fmtTime(exportDur)} · {probeFps}fps
            </span>
          </div>

          <div className="cc-header-center">
            {inspectData && (inspectData.has_output || inspectData.has_source) && (
              <div className="cc-segmented">
                <button
                  type="button"
                  disabled={!inspectData.has_output}
                  className={!useSource ? "is-active" : ""}
                  onClick={() => switchSourceMode(false)}
                >
                  Thành phẩm
                </button>
                <button
                  type="button"
                  disabled={!inspectData.has_source}
                  className={useSource ? "is-active" : ""}
                  onClick={() => switchSourceMode(true)}
                >
                  Video gốc
                </button>
              </div>
            )}
            <span className="cc-divider-v" />
            <button type="button" className="cc-icon-btn" disabled={!canUndo} onClick={undo} title="Hoàn tác (Ctrl+Z)">
              <StudioIcon name="undo" />
            </button>
            <button type="button" className="cc-icon-btn" disabled={!canRedo} onClick={redo} title="Làm lại (Ctrl+Y)">
              <StudioIcon name="redo" />
            </button>
            <button
              type="button"
              className={`cc-icon-btn${showShortcutsModal ? " is-active" : ""}`}
              onClick={() => setShowShortcutsModal((v) => !v)}
              title="Phím tắt (?)"
            >
              <StudioIcon name="help" />
            </button>
          </div>

          <div className="cc-header-right">
            <button
              type="button"
              className="cc-btn is-primary"
              onClick={() => setShowExportModal(true)}
              data-testid="cc-export-open-btn"
            >
              <StudioIcon name="export" size={14} />
              {rendering ? `Đang xuất ${renderTask?.progress || 0}%` : "Xuất video"}
            </button>
            <span className="cc-divider-v" />
            <button type="button" className="cc-icon-btn" onClick={() => setViewMode("minimized")} title="Thu gọn">
              <StudioIcon name="minimize" />
            </button>
            <button
              type="button"
              className="cc-icon-btn"
              onClick={() => setViewMode((v) => (v === "fullscreen" ? "windowed" : "fullscreen"))}
              title={viewMode === "fullscreen" ? "Thu nhỏ cửa sổ" : "Toàn màn hình"}
            >
              <StudioIcon name={viewMode === "fullscreen" ? "restore" : "maximize"} />
            </button>
            <button type="button" className="cc-icon-btn is-danger" onClick={onClose} title="Đóng (Esc)">
              <StudioIcon name="close" />
            </button>
          </div>
        </header>

        {/* Transient Toast */}
        {(notice || error) && (
          <div className={`cc-toast${error ? " is-error" : ""}`}>
            <span>{error || notice}</span>
            <button type="button" onClick={() => { setError(""); setNotice(""); }} style={{ opacity: 0.7 }}>
              <StudioIcon name="close" size={12} />
            </button>
          </div>
        )}

        {loading ? (
          <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", flexDirection: "column", gap: 10, color: "#9aa3b2" }}>
            <div style={{ fontSize: 13, fontWeight: 600 }}>Đang nạp video & phân tích timeline…</div>
          </div>
        ) : (
          <>
            {/* ======================== 2. MAIN 3-COLUMN WORKSPACE ======================== */}
            <div className="cc-workspace">
              {/* ---------- LEFT ASSET LIBRARY (310px: 56px rail + drawer) ---------- */}
              <aside className="cc-assets">
                <nav className="cc-rail" aria-label="Thư viện tài nguyên">
                  {[
                    { key: "media", label: "Media", icon: "media" },
                    { key: "audio", label: "Âm thanh", icon: "audio" },
                    { key: "text", label: "Văn bản", icon: "text" },
                    { key: "sticker", label: "Nhãn dán", icon: "sticker" },
                    { key: "effect", label: "Hiệu ứng", icon: "effect" },
                    { key: "filter", label: "Bộ lọc", icon: "filter" },
                  ].map((tab) => (
                    <button
                      key={tab.key}
                      type="button"
                      className={`cc-rail-btn${assetTab === tab.key ? " is-active" : ""}`}
                      onClick={() => setAssetTab(tab.key)}
                    >
                      <StudioIcon name={tab.icon} size={16} />
                      <span>{tab.label}</span>
                    </button>
                  ))}
                </nav>

                <div className="cc-drawer">
                  {/* TAB: MEDIA & SUBTITLES */}
                  {assetTab === "media" && (
                    <>
                      <div className="cc-drawer-title">
                        <span>Tài nguyên dự án</span>
                        <span className="cc-num-badge">{activeSegments.length} đoạn</span>
                      </div>
                      <div className="cc-asset-card">
                        <div style={{ fontSize: 12, fontWeight: 700, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {item.title || item.video_id}
                        </div>
                        <div className="cc-drawer-sub">
                          {probeW}×{probeH} · {fmtTime(sourceDur)} · {probeFps}fps · {useSource ? "Video gốc" : "Thành phẩm AI"}
                        </div>
                        {deletedSegCount > 0 && (
                          <button
                            type="button"
                            className="cc-btn is-sm"
                            onClick={() => commitProject((prev) => ({ ...prev, segments: prev.segments.map((s) => ({ ...s, deleted: false })) }))}
                          >
                            Khôi phục {deletedSegCount} đoạn đã xóa
                          </button>
                        )}
                      </div>

                      <div className="cc-drawer-title" style={{ marginTop: 4 }}>
                        <span>Phụ đề SRT ({srtCues.length})</span>
                        {srtCues.length > 0 && (
                          <button type="button" className="cc-btn is-sm" onClick={loadAiSubtitlesToTrack}>
                            Nạp lên Track
                          </button>
                        )}
                      </div>
                      {srtCues.length === 0 ? (
                        <div className="cc-drawer-sub">Chưa có phụ đề SRT đi kèm. Bạn có thể thêm chữ thủ công ở mục Văn bản.</div>
                      ) : (
                        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                          {srtCues.slice(0, 80).map((cue, idx) => (
                            <div
                              key={idx}
                              className={`cc-asset-card${selectedSrtIdx === idx ? " is-active" : ""}`}
                              style={{ padding: 7, cursor: "pointer" }}
                              onClick={() => {
                                setSelectedSrtIdx(idx);
                                seekOutputTime(cue.start);
                              }}
                            >
                              <div style={{ fontSize: 10, color: "#00d2df", fontWeight: 700, fontVariantNumeric: "tabular-nums" }}>
                                {fmtTimecode(cue.start)} → {fmtTimecode(cue.end)}
                              </div>
                              {selectedSrtIdx === idx ? (
                                <textarea
                                  rows={2}
                                  value={cue.text}
                                  onClick={(e) => e.stopPropagation()}
                                  onChange={(e) => handleSrtCueChange(idx, e.target.value)}
                                />
                              ) : (
                                <div style={{ fontSize: 11, color: "#e2e8f0", lineHeight: 1.35 }}>{cue.text}</div>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </>
                  )}

                  {/* TAB: AUDIO / BGM WITH LIVE AUDITION */}
                  {assetTab === "audio" && (
                    <>
                      <div className="cc-drawer-title">
                        <span>Nhạc nền BGM</span>
                        {project.bgm.enabled && (
                          <button
                            type="button"
                            className="cc-btn is-sm is-danger"
                            onClick={() => commitProject((prev) => ({ ...prev, bgm: { ...prev.bgm, enabled: false } }))}
                          >
                            Tắt BGM
                          </button>
                        )}
                      </div>
                      <div className="cc-drawer-sub">Bấm nút ▶ để nghe thử trực tiếp từng bản nhạc trước khi gắn vào timeline.</div>

                      <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
                        {bgmPresets.map((preset) => {
                          const key = preset.key || preset.id;
                          const isUsed = project.bgm.enabled && project.bgm.preset === key && !project.bgm.data_url;
                          const isAuditioning = auditionKey === key;
                          return (
                            <div key={key} className={`cc-bgm-row${isUsed ? " is-active" : ""}`}>
                              <button
                                type="button"
                                className={`cc-bgm-play${isAuditioning ? " is-playing" : ""}`}
                                onClick={() => toggleBgmAudition(key)}
                                title={isAuditioning ? "Dừng nghe thử" : "Nghe thử"}
                              >
                                <StudioIcon name={isAuditioning ? "stop" : "play"} size={12} />
                              </button>
                              <div style={{ flex: 1, minWidth: 0 }}>
                                <div style={{ fontSize: 12, fontWeight: 700 }}>{preset.label || key}</div>
                                <div style={{ fontSize: 10, color: "#9aa3b2" }}>{preset.desc || "Nhạc nền có sẵn"}</div>
                              </div>
                              <button
                                type="button"
                                className={`cc-btn is-sm${isUsed ? " is-primary" : ""}`}
                                onClick={() => {
                                  commitProject((prev) => ({
                                    ...prev,
                                    bgm: { ...prev.bgm, enabled: true, preset: key, custom_name: "", data_url: "" },
                                  }));
                                  setInspectorTab("audio");
                                  setNotice(`Đã gắn nhạc nền “${preset.label || key}”.`);
                                }}
                              >
                                {isUsed ? "Đang dùng" : "Dùng"}
                              </button>
                            </div>
                          );
                        })}
                      </div>

                      <label className="cc-btn" style={{ marginTop: 4, cursor: "pointer" }}>
                        <StudioIcon name="upload" size={14} />
                        <span>Tải nhạc MP3 / WAV từ máy</span>
                        <input type="file" accept="audio/*" onChange={handleBgmUpload} style={{ display: "none" }} />
                      </label>
                    </>
                  )}

                  {/* TAB: TEXT PRESETS (WYSIWYG MINI-CARDS) */}
                  {assetTab === "text" && (
                    <>
                      <div className="cc-drawer-title">
                        <span>Mẫu chữ & Phụ đề</span>
                        <button type="button" className="cc-btn is-primary is-sm" onClick={() => addTextOverlay(null)}>
                          <StudioIcon name="plus" size={12} /> Thêm chữ
                        </button>
                      </div>
                      <div className="cc-drawer-sub">Nhấp để thêm vào vị trí kim phát. Nhấp đúp lên chữ trên khung hình để gõ trực tiếp.</div>
                      <div className="cc-card-grid-2">
                        {TEXT_PRESETS.map((tp) => (
                          <button
                            key={tp.label}
                            type="button"
                            className="cc-asset-card"
                            onClick={() => addTextOverlay(tp)}
                          >
                            <div className="cc-text-preview-box">
                              <span
                                style={{
                                  fontSize: 13,
                                  fontWeight: tp.bold ? 800 : 500,
                                  fontFamily: tp.font_family,
                                  color: tp.color,
                                  backgroundColor: tp.bg_opacity > 0 ? tp.bg_color : "transparent",
                                  padding: tp.bg_opacity > 0 ? "2px 6px" : 0,
                                  borderRadius: 4,
                                  textShadow: tp.outline_width > 0 ? `0 0 3px ${tp.outline_color}, 1px 1px 0 ${tp.outline_color}, -1px -1px 0 ${tp.outline_color}` : "none",
                                }}
                              >
                                {tp.sample}
                              </span>
                            </div>
                            <span style={{ fontSize: 11, fontWeight: 600, color: "#cbd5e1" }}>{tp.label}</span>
                          </button>
                        ))}
                      </div>
                    </>
                  )}

                  {/* TAB: STICKERS & LOGOS */}
                  {assetTab === "sticker" && (
                    <>
                      <div className="cc-drawer-title">
                        <span>Nhãn dán & Logo</span>
                      </div>
                      <div className="cc-card-grid-2">
                        {QUICK_STICKERS.map((st) => (
                          <button
                            key={st.key}
                            type="button"
                            className="cc-sticker-tile"
                            onClick={() => addQuickSticker(st)}
                          >
                            <span
                              style={{
                                display: "inline-block",
                                padding: "4px 12px",
                                borderRadius: 999,
                                background: `linear-gradient(135deg, ${st.bg}, ${st.bg2})`,
                                border: `2px solid ${st.border}`,
                                color: st.color,
                                fontSize: 11,
                                fontWeight: 800,
                                letterSpacing: "0.02em",
                              }}
                            >
                              {st.label}
                            </span>
                          </button>
                        ))}
                      </div>
                      <label className="cc-btn" style={{ marginTop: 4, cursor: "pointer" }}>
                        <StudioIcon name="upload" size={14} />
                        <span>Tải ảnh / Logo PNG từ máy</span>
                        <input type="file" accept="image/*" onChange={handleStickerUpload} style={{ display: "none" }} />
                      </label>
                    </>
                  )}

                  {/* TAB: EFFECTS & TRANSITIONS */}
                  {assetTab === "effect" && (
                    <>
                      <div className="cc-drawer-title"><span>Vùng che mờ / Logo gốc</span></div>
                      <div className="cc-card-grid-3">
                        <button type="button" className="cc-asset-card" style={{ alignItems: "center" }} onClick={() => addBlurRegion("blur")}>
                          <span style={{ fontSize: 11, fontWeight: 700, color: "#c084fc" }}>Làm mờ</span>
                        </button>
                        <button type="button" className="cc-asset-card" style={{ alignItems: "center" }} onClick={() => addBlurRegion("mosaic")}>
                          <span style={{ fontSize: 11, fontWeight: 700, color: "#c084fc" }}>Mosaic</span>
                        </button>
                        <button type="button" className="cc-asset-card" style={{ alignItems: "center" }} onClick={() => addBlurRegion("solid")}>
                          <span style={{ fontSize: 11, fontWeight: 700, color: "#c084fc" }}>Che đen</span>
                        </button>
                      </div>

                      <div className="cc-drawer-title" style={{ marginTop: 6 }}><span>Chuyển cảnh giữa các đoạn (xfade)</span></div>
                      <div className="cc-drawer-sub">
                        {canHaveCutTransition
                          ? "Áp dụng cho điểm cắt ngay sau đoạn đang chọn."
                          : "Hãy tách video thành ít nhất 2 đoạn rồi chọn đoạn trước điểm cắt."}
                      </div>
                      <div className="cc-card-grid-2">
                        {CUT_TRANSITIONS.map((tr) => {
                          const isAct = canHaveCutTransition && (selectedSegment?.transition || "none") === tr.key;
                          return (
                            <button
                              key={tr.key}
                              type="button"
                              disabled={!canHaveCutTransition}
                              className={`cc-asset-card${isAct ? " is-active" : ""}`}
                              onClick={() => updateSelectedSegment({ transition: tr.key, transition_duration: selectedSegment?.transition_duration || 0.5 })}
                            >
                              <span style={{ fontSize: 11, fontWeight: 700 }}>{tr.label}</span>
                            </button>
                          );
                        })}
                      </div>

                      <div className="cc-drawer-title" style={{ marginTop: 6 }}><span>Mờ đầu / cuối video</span></div>
                      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                        {TRANSITION_PRESETS.map((tp) => {
                          const isAct = Math.abs((project.fade_in || 0) - tp.fadeIn) < 0.05 && Math.abs((project.fade_out || 0) - tp.fadeOut) < 0.05;
                          return (
                            <button
                              key={tp.key}
                              type="button"
                              className={`cc-asset-card${isAct ? " is-active" : ""}`}
                              onClick={() => commitProject((prev) => ({
                                ...prev,
                                fade_in: tp.fadeIn,
                                fade_out: tp.fadeOut,
                                audio: { ...prev.audio, fade_in: tp.audioFade, fade_out: tp.audioFade },
                              }))}
                            >
                              <span style={{ fontSize: 11, fontWeight: 700 }}>{tp.label}</span>
                            </button>
                          );
                        })}
                      </div>
                    </>
                  )}

                  {/* TAB: COLOR FILTERS (TRUE COLOR SWATCHES) */}
                  {assetTab === "filter" && (
                    <>
                      <div className="cc-drawer-title"><span>Bộ lọc màu điện ảnh</span></div>
                      <div className="cc-card-grid-2">
                        {COLOR_PRESETS.map((cp) => (
                          <button
                            key={cp.key}
                            type="button"
                            className={`cc-asset-card${project.color.preset === cp.key ? " is-active" : ""}`}
                            onClick={() => commitProject((prev) => ({ ...prev, color: { ...prev.color, preset: cp.key } }))}
                          >
                            <div className="cc-swatch" style={{ background: cp.swatch }} />
                            <span style={{ fontSize: 11, fontWeight: 700 }}>{cp.label}</span>
                          </button>
                        ))}
                      </div>
                    </>
                  )}
                </div>
              </aside>

              {/* ---------- CENTER PREVIEW STAGE & TRANSPORT ---------- */}
              <main className="cc-center">
                <div
                  className="cc-stage-wrap"
                  onClick={() => {
                    setEditingTextId(null);
                  }}
                >
                  <div
                    ref={stageRef}
                    className="cc-stage"
                    style={{
                      aspectRatio: String(stageRatioNum),
                      height: stageRatioNum < 1 ? `${previewScale}%` : "auto",
                      width: stageRatioNum >= 1 ? `${previewScale}%` : "auto",
                      maxWidth: "100%",
                      maxHeight: "100%",
                    }}
                  >
                    {/* Video Layer + True Blurred Background + Live Fade Opacity */}
                    <div style={{ position: "absolute", inset: 0, opacity: stageFadeOpacity, transition: "opacity 60ms linear" }}>
                      {showBlurBgLayer && videoUrl && (
                        <video
                          ref={bgVideoRef}
                          src={videoUrl}
                          crossOrigin="anonymous"
                          muted
                          playsInline
                          preload="auto"
                          style={{
                            position: "absolute",
                            inset: 0,
                            width: "100%",
                            height: "100%",
                            objectFit: "cover",
                            filter: `${cssFilter} blur(18px) brightness(0.75)`,
                            transform: "scale(1.12)",
                            pointerEvents: "none",
                          }}
                        />
                      )}
                      {videoUrl && (
                        <video
                          ref={videoRef}
                          src={videoUrl}
                          crossOrigin="anonymous"
                          playsInline
                          preload="auto"
                          onPlay={() => {
                            setPlaying(true);
                            bgVideoRef.current?.play().catch(() => {});
                            syncBgmAudio(playhead, true);
                          }}
                          onPause={() => {
                            setPlaying(false);
                            bgVideoRef.current?.pause();
                            syncBgmAudio(playhead, false);
                          }}
                          onLoadedData={() => {
                            videoRetryRef.current = 0;
                          }}
                          onError={async () => {
                            const streamPath = useSource ? inspectData?.source_stream_path : inspectData?.output_stream_path;
                            if (streamPath && videoRetryRef.current < 1) {
                              videoRetryRef.current += 1;
                              try {
                                const freshUrl = await client.mediaUrl(streamPath, { refresh: true });
                                setVideoUrl(freshUrl);
                                return;
                              } catch {}
                            }
                            setError("Không phát được luồng video (token hết hạn hoặc định dạng codec chưa hỗ trợ). Hãy thử bấm Tải lại hoặc chuyển Thành phẩm / Video gốc.");
                          }}
                          onTimeUpdate={handleVideoTimeUpdate}
                          style={{
                            position: "relative",
                            width: "100%",
                            height: "100%",
                            objectFit: videoObjectFit,
                            filter: cssFilter,
                            transform: cssTransform,
                            display: "block",
                          }}
                        />
                      )}
                    </div>

                    {/* Vignette preview */}
                    {Number(project.color.vignette || 0) > 0.05 && (
                      <div
                        style={{
                          position: "absolute",
                          inset: 0,
                          pointerEvents: "none",
                          background: `radial-gradient(circle, transparent 48%, rgba(0,0,0,${Math.min(0.85, project.color.vignette * 0.85)}) 100%)`,
                          zIndex: 4,
                        }}
                      />
                    )}

                    {/* Rule-of-thirds grid */}
                    {showGrid && <div className="cc-stage-grid" />}

                    {/* Cyan Smart Center-Snap Guides */}
                    {snapGuides.v && <div className="cc-snap-line-v" />}
                    {snapGuides.h && <div className="cc-snap-line-h" />}

                    {/* Interactive Blur / Mosaic / Solid Boxes (4-corner resize + floating quick bar) */}
                    {visibleBlurs.map((br) => {
                      const isSel = selected.type === "blur" && selected.id === br.id;
                      return (
                        <div
                          key={br.id}
                          onClick={(e) => { e.stopPropagation(); setSelected({ type: "blur", id: br.id }); }}
                          onPointerDown={(e) => {
                            setSelected({ type: "blur", id: br.id });
                            startCanvasDrag(e, { kind: "blur-move", id: br.id, origX: br.x, origY: br.y, origW: br.w, origH: br.h });
                          }}
                          style={{
                            position: "absolute",
                            left: `${br.x}%`,
                            top: `${br.y}%`,
                            width: `${br.w}%`,
                            height: `${br.h}%`,
                            zIndex: isSel ? 16 : 8,
                            cursor: "move",
                            border: isSel ? "1.5px solid #00d2df" : "1px dashed rgba(168,85,247,0.75)",
                            borderRadius: 4,
                            background: br.kind === "solid"
                              ? "rgba(0,0,0,0.92)"
                              : br.kind === "mosaic"
                                ? "repeating-conic-gradient(rgba(255,255,255,0.22) 0% 25%, rgba(0,0,0,0.28) 0% 50%) 50% / 12px 12px"
                                : "rgba(255,255,255,0.08)",
                            backdropFilter: br.kind === "blur" ? `blur(${Math.max(4, br.strength / 2)}px)` : br.kind === "mosaic" ? "blur(3px)" : "none",
                          }}
                        >
                          {isSel && (
                            <>
                              <div className="cc-blur-quickbar" onPointerDown={(e) => e.stopPropagation()}>
                                {[
                                  { k: "blur", l: "Mờ" },
                                  { k: "mosaic", l: "Mosaic" },
                                  { k: "solid", l: "Đen" },
                                ].map((opt) => (
                                  <button
                                    key={opt.k}
                                    type="button"
                                    className={br.kind === opt.k ? "is-active" : ""}
                                    onClick={(e) => { e.stopPropagation(); updateSelectedBlur({ kind: opt.k }); }}
                                  >
                                    {opt.l}
                                  </button>
                                ))}
                                <button
                                  type="button"
                                  className="is-del"
                                  onClick={(e) => { e.stopPropagation(); deleteSelected(); }}
                                >
                                  Xóa
                                </button>
                              </div>
                              {["nw", "ne", "sw", "se"].map((corner) => (
                                <div
                                  key={corner}
                                  className={`cc-handle ${corner}`}
                                  onPointerDown={(e) => startCanvasDrag(e, { kind: "blur-resize", corner, id: br.id, origX: br.x, origY: br.y, origW: br.w, origH: br.h })}
                                />
                              ))}
                            </>
                          )}
                        </div>
                      );
                    })}

                    {/* Interactive Stickers / Logos (4-corner resize) */}
                    {visibleStickers.map((st) => {
                      const isSel = selected.type === "sticker" && selected.id === st.id;
                      return (
                        <div
                          key={st.id}
                          onClick={(e) => { e.stopPropagation(); setSelected({ type: "sticker", id: st.id }); }}
                          onPointerDown={(e) => {
                            setSelected({ type: "sticker", id: st.id });
                            startCanvasDrag(e, { kind: "sticker-move", id: st.id, origX: st.x, origY: st.y });
                          }}
                          style={{
                            position: "absolute",
                            left: `${st.x}%`,
                            top: `${st.y}%`,
                            width: `${st.w}%`,
                            transform: "translate(-50%, -50%)",
                            zIndex: isSel ? 18 : 10,
                            cursor: "move",
                            opacity: st.opacity ?? 1,
                            outline: isSel ? "1.5px solid #00d2df" : "none",
                            outlineOffset: 2,
                            borderRadius: 4,
                          }}
                        >
                          <img src={st.data_url} alt={st.name || "Sticker"} draggable={false} style={{ width: "100%", height: "auto", display: "block", pointerEvents: "none" }} />
                          {isSel && ["nw", "ne", "sw", "se"].map((corner) => (
                            <div
                              key={corner}
                              className={`cc-handle ${corner}`}
                              onPointerDown={(e) => startCanvasDrag(e, { kind: "sticker-scale", corner, id: st.id, origW: st.w })}
                            />
                          ))}
                        </div>
                      );
                    })}

                    {/* Interactive Text Overlays (proportional scaling, 4-corner font resize, double-click inline edit) */}
                    {visibleTexts.map((t) => {
                      const isSel = selected.type === "text" && selected.id === t.id;
                      const isEditing = editingTextId === t.id;
                      const scaledFontPx = Math.max(10, Math.round((t.font_size || 38) * textRefScale));
                      const hasBox = Number(t.bg_opacity || 0) > 0.05;
                      const outlinePx = Math.max(0, Number(t.outline_width || 0) * textRefScale);
                      return (
                        <div
                          key={t.id}
                          onClick={(e) => { e.stopPropagation(); setSelected({ type: "text", id: t.id }); }}
                          onDoubleClick={(e) => {
                            e.stopPropagation();
                            setSelected({ type: "text", id: t.id });
                            setEditingTextId(t.id);
                          }}
                          onPointerDown={(e) => {
                            if (isEditing) return;
                            setSelected({ type: "text", id: t.id });
                            startCanvasDrag(e, { kind: "text-move", id: t.id, origX: t.x, origY: t.y });
                          }}
                          style={{
                            position: "absolute",
                            left: `${t.x}%`,
                            top: `${t.y}%`,
                            transform: "translate(-50%, -50%)",
                            maxWidth: "90%",
                            zIndex: isSel ? 20 : 12,
                            cursor: isEditing ? "text" : "move",
                            outline: isSel ? "1.5px solid #00d2df" : "none",
                            outlineOffset: 4,
                            borderRadius: 5,
                            padding: hasBox ? `${Math.max(3, Math.round(6 * textRefScale))}px ${Math.max(6, Math.round(12 * textRefScale))}px` : "2px 6px",
                            background: hasBox ? `${t.bg_color || "#000000"}${Math.round(Math.min(1, t.bg_opacity) * 255).toString(16).padStart(2, "0")}` : "transparent",
                          }}
                        >
                          {isEditing ? (
                            <textarea
                              autoFocus
                              rows={2}
                              className="cc-inline-text-input"
                              style={{ fontSize: `${scaledFontPx}px`, fontFamily: t.font_family || "Arial" }}
                              value={t.text}
                              onClick={(e) => e.stopPropagation()}
                              onChange={(e) => updateSelectedText({ text: e.target.value })}
                              onBlur={() => setEditingTextId(null)}
                            />
                          ) : (
                            <div
                              style={{
                                fontSize: `${scaledFontPx}px`,
                                fontFamily: t.font_family || "Arial",
                                fontWeight: t.bold ? 800 : 400,
                                fontStyle: t.italic ? "italic" : "normal",
                                color: t.color || "#ffffff",
                                textAlign: "center",
                                lineHeight: 1.25,
                                whiteSpace: "pre-wrap",
                                wordBreak: "break-word",
                                WebkitTextStroke: !hasBox && outlinePx > 0.2 ? `${outlinePx.toFixed(1)}px ${t.outline_color || "#000000"}` : undefined,
                                paintOrder: "stroke fill",
                                textShadow: !hasBox && outlinePx > 0.2 ? `0 2px 6px rgba(0,0,0,0.75)` : "none",
                              }}
                            >
                              {t.text}
                            </div>
                          )}
                          {isSel && !isEditing && ["nw", "ne", "sw", "se"].map((corner) => (
                            <div
                              key={corner}
                              className={`cc-handle ${corner}`}
                              onPointerDown={(e) => startCanvasDrag(e, { kind: "text-scale", corner, id: t.id, origFontSize: t.font_size || 38 })}
                            />
                          ))}
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Transport Bar */}
                <div className="cc-transport">
                  <div className="cc-transport-group">
                    <button type="button" className="cc-icon-btn" onClick={() => seekOutputTime(0)} title="Về đầu">
                      <StudioIcon name="skipBack" size={14} />
                    </button>
                    <button type="button" className="cc-play-btn" onClick={togglePlay} title="Phát / Tạm dừng (Space)">
                      <StudioIcon name={playing ? "pause" : "play"} size={15} />
                    </button>
                    <button type="button" className="cc-icon-btn" onClick={() => seekOutputTime(totalDur)} title="Về cuối">
                      <StudioIcon name="skipForward" size={14} />
                    </button>
                    <div className="cc-timecode" style={{ marginLeft: 6 }}>
                      {fmtTimecode(playhead)} <span>/ {fmtTimecode(totalDur)}</span>
                    </div>
                  </div>

                  <div className="cc-transport-group">
                    <div className="cc-pill-group">
                      {ASPECT_OPTIONS.map((opt) => (
                        <button
                          key={opt.key}
                          type="button"
                          className={`cc-pill-btn${project.aspect_ratio === opt.key ? " is-active" : ""}`}
                          onClick={() => commitProject((prev) => ({ ...prev, aspect_ratio: opt.key }))}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                    <span className="cc-divider-v" />
                    <button
                      type="button"
                      className={`cc-icon-btn${showGrid ? " is-active" : ""}`}
                      onClick={() => setShowGrid((v) => !v)}
                      title="Lưới căn bố cục 3×3"
                    >
                      <StudioIcon name="grid" size={14} />
                    </button>
                    <select
                      aria-label="Tỷ lệ khung xem trước"
                      value={previewScale}
                      onChange={(e) => setPreviewScale(Number(e.target.value))}
                      style={{ width: 68 }}
                    >
                      <option value={65}>65%</option>
                      <option value={80}>80%</option>
                      <option value={90}>90%</option>
                      <option value={100}>100%</option>
                    </select>
                  </div>
                </div>
              </main>

              {/* ---------- RIGHT INSPECTOR (300px) ---------- */}
              <aside className="cc-inspector">
                <div className="cc-inspector-tabs">
                  {[
                    { key: "video", label: "Video" },
                    { key: "audio", label: "Âm thanh" },
                    { key: "speed", label: "Tốc độ" },
                    { key: "adjust", label: "Điều chỉnh" },
                  ].map((tab) => (
                    <button
                      key={tab.key}
                      type="button"
                      className={`cc-inspector-tab${inspectorTab === tab.key ? " is-active" : ""}`}
                      onClick={() => setInspectorTab(tab.key)}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>

                <div className="cc-inspector-body">
                  {/* CONTEXTUAL CARD: SELECTED TEXT */}
                  {selectedText && (
                    <div className="cc-section-card" style={{ borderColor: "rgba(245, 158, 11, 0.45)" }}>
                      <div className="cc-section-head">
                        <span className="cc-section-title" style={{ color: "#fbbf24" }}>Văn bản đang chọn</span>
                        <button type="button" className="cc-reset-link" onClick={deleteSelected}>Xóa</button>
                      </div>
                      <textarea
                        rows={2}
                        value={selectedText.text}
                        onChange={(e) => updateSelectedText({ text: e.target.value })}
                      />
                      <div className="cc-field">
                        <div className="cc-field-row">
                          <span>Font chữ (Tiếng Việt)</span>
                          <div style={{ display: "flex", gap: 4 }}>
                            <button
                              type="button"
                              className={`cc-pill-btn${selectedText.bold ? " is-active" : ""}`}
                              style={{ padding: "2px 8px", fontWeight: 800 }}
                              onClick={() => updateSelectedText({ bold: !selectedText.bold })}
                              title="Đậm (Bold)"
                            >
                              B
                            </button>
                            <button
                              type="button"
                              className={`cc-pill-btn${selectedText.italic ? " is-active" : ""}`}
                              style={{ padding: "2px 8px", fontStyle: "italic" }}
                              onClick={() => updateSelectedText({ italic: !selectedText.italic })}
                              title="Nghiêng (Italic)"
                            >
                              I
                            </button>
                          </div>
                        </div>
                        <select
                          value={selectedText.font_family || "Arial"}
                          onChange={(e) => updateSelectedText({ font_family: e.target.value })}
                        >
                          {FONT_FAMILIES.map((f) => <option key={f} value={f}>{f}</option>)}
                        </select>
                      </div>

                      <div className="cc-field">
                        <div className="cc-field-row">
                          <span>Cỡ chữ</span>
                          <span className="cc-num-badge">{selectedText.font_size}px</span>
                        </div>
                        <input
                          type="range"
                          min={16}
                          max={120}
                          step={1}
                          value={selectedText.font_size}
                          onChange={(e) => updateSelectedText({ font_size: Number(e.target.value) })}
                        />
                      </div>

                      <div className="cc-field">
                        <div className="cc-field-row"><span>Hiệu ứng chữ (ASS)</span></div>
                        <div className="cc-pill-group">
                          {TEXT_ANIMATIONS.map((an) => (
                            <button
                              key={an.key}
                              type="button"
                              className={`cc-pill-btn${(selectedText.animation || "none") === an.key ? " is-active" : ""}`}
                              onClick={() => updateSelectedText({ animation: an.key })}
                            >
                              {an.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="cc-field-row">
                        <span>Màu chữ / Viền / Nền</span>
                        <div className="cc-color-row">
                          <input type="color" className="cc-color-swatch-input" value={selectedText.color || "#ffffff"} onChange={(e) => updateSelectedText({ color: e.target.value })} title="Màu chữ" />
                          <input type="color" className="cc-color-swatch-input" value={selectedText.outline_color || "#000000"} onChange={(e) => updateSelectedText({ outline_color: e.target.value })} title="Màu viền" />
                          <input type="color" className="cc-color-swatch-input" value={selectedText.bg_color || "#000000"} onChange={(e) => updateSelectedText({ bg_color: e.target.value })} title="Màu hộp nền" />
                        </div>
                      </div>

                      <div className="cc-field">
                        <div className="cc-field-row">
                          <span>Độ dày viền</span>
                          <span className="cc-num-badge">{Number(selectedText.outline_width || 0).toFixed(1)}</span>
                        </div>
                        <input type="range" min={0} max={10} step={0.5} value={selectedText.outline_width ?? 2.5} onChange={(e) => updateSelectedText({ outline_width: Number(e.target.value) })} />
                      </div>

                      <div className="cc-field">
                        <div className="cc-field-row">
                          <span>Độ mờ hộp nền</span>
                          <span className="cc-num-badge">{Math.round((selectedText.bg_opacity || 0) * 100)}%</span>
                        </div>
                        <input type="range" min={0} max={1} step={0.05} value={selectedText.bg_opacity ?? 0} onChange={(e) => updateSelectedText({ bg_opacity: Number(e.target.value) })} />
                      </div>
                    </div>
                  )}

                  {/* CONTEXTUAL CARD: SELECTED BLUR */}
                  {selectedBlur && (
                    <div className="cc-section-card" style={{ borderColor: "rgba(168, 85, 247, 0.45)" }}>
                      <div className="cc-section-head">
                        <span className="cc-section-title" style={{ color: "#c084fc" }}>Vùng che mờ đang chọn</span>
                        <button type="button" className="cc-reset-link" onClick={deleteSelected}>Xóa</button>
                      </div>
                      <div className="cc-pill-group">
                        {[{ k: "blur", l: "Làm mờ" }, { k: "mosaic", l: "Mosaic" }, { k: "solid", l: "Che đen" }].map((opt) => (
                          <button key={opt.k} type="button" className={`cc-pill-btn${selectedBlur.kind === opt.k ? " is-active" : ""}`} onClick={() => updateSelectedBlur({ kind: opt.k })}>
                            {opt.l}
                          </button>
                        ))}
                      </div>
                      <div className="cc-field">
                        <div className="cc-field-row">
                          <span>Cường độ</span>
                          <span className="cc-num-badge">{selectedBlur.strength}</span>
                        </div>
                        <input type="range" min={4} max={40} step={1} value={selectedBlur.strength} onChange={(e) => updateSelectedBlur({ strength: Number(e.target.value) })} />
                      </div>
                    </div>
                  )}

                  {/* CONTEXTUAL CARD: SELECTED STICKER */}
                  {selectedSticker && (
                    <div className="cc-section-card" style={{ borderColor: "rgba(168, 85, 247, 0.45)" }}>
                      <div className="cc-section-head">
                        <span className="cc-section-title" style={{ color: "#c084fc" }}>Nhãn dán / Logo</span>
                        <button type="button" className="cc-reset-link" onClick={deleteSelected}>Xóa</button>
                      </div>
                      <div className="cc-field">
                        <div className="cc-field-row">
                          <span>Kích thước</span>
                          <span className="cc-num-badge">{Math.round(selectedSticker.w)}%</span>
                        </div>
                        <input type="range" min={5} max={85} step={1} value={selectedSticker.w} onChange={(e) => updateSelectedSticker({ w: Number(e.target.value) })} />
                      </div>
                      <div className="cc-field">
                        <div className="cc-field-row">
                          <span>Độ rõ (Opacity)</span>
                          <span className="cc-num-badge">{Math.round((selectedSticker.opacity ?? 1) * 100)}%</span>
                        </div>
                        <input type="range" min={0.1} max={1} step={0.05} value={selectedSticker.opacity ?? 1} onChange={(e) => updateSelectedSticker({ opacity: Number(e.target.value) })} />
                      </div>
                    </div>
                  )}

                  {/* TAB: VIDEO / TRANSFORM / TRANSITION */}
                  {inspectorTab === "video" && (
                    <>
                      <div className="cc-section-card">
                        <div className="cc-section-head">
                          <span className="cc-section-title">Khung hình & Nền</span>
                        </div>
                        <div className="cc-pill-group">
                          {[
                            { k: "blur_bg", l: "Nền mờ" },
                            { k: "crop", l: "Lấp đầy" },
                            { k: "black", l: "Viền đen" },
                          ].map((m) => (
                            <button
                              key={m.k}
                              type="button"
                              className={`cc-pill-btn${project.bg_mode === m.k ? " is-active" : ""}`}
                              onClick={() => commitProject((prev) => ({ ...prev, bg_mode: m.k }))}
                            >
                              {m.l}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="cc-section-card">
                        <div className="cc-section-head">
                          <span className="cc-section-title">Biến đổi (Transform)</span>
                          <button
                            type="button"
                            className="cc-reset-link"
                            onClick={() => commitProject((prev) => ({ ...prev, transform: { zoom: 1.0, pan_x: 0, pan_y: 0, rotate: 0, flip_h: false, flip_v: false } }))}
                          >
                            Đặt lại
                          </button>
                        </div>
                        <div className="cc-field">
                          <div className="cc-field-row"><span>Thu phóng</span><span className="cc-num-badge">{Math.round(tf.zoom * 100)}%</span></div>
                          <input type="range" min={0.5} max={2.5} step={0.02} value={tf.zoom} onChange={(e) => commitProject((prev) => ({ ...prev, transform: { ...prev.transform, zoom: Number(e.target.value) } }))} />
                        </div>
                        <div className="cc-field">
                          <div className="cc-field-row"><span>Dịch ngang (X)</span><span className="cc-num-badge">{tf.pan_x}%</span></div>
                          <input type="range" min={-50} max={50} step={1} value={tf.pan_x} onChange={(e) => commitProject((prev) => ({ ...prev, transform: { ...prev.transform, pan_x: Number(e.target.value) } }))} />
                        </div>
                        <div className="cc-field">
                          <div className="cc-field-row"><span>Dịch dọc (Y)</span><span className="cc-num-badge">{tf.pan_y}%</span></div>
                          <input type="range" min={-50} max={50} step={1} value={tf.pan_y} onChange={(e) => commitProject((prev) => ({ ...prev, transform: { ...prev.transform, pan_y: Number(e.target.value) } }))} />
                        </div>
                        <div className="cc-pill-group">
                          <button type="button" className="cc-btn is-sm" onClick={() => commitProject((prev) => ({ ...prev, transform: { ...prev.transform, rotate: (prev.transform.rotate + 90) % 360 } }))}>
                            <StudioIcon name="rotate" size={13} /> Xoay 90° ({tf.rotate}°)
                          </button>
                          <button type="button" className={`cc-btn is-sm${tf.flip_h ? " is-primary" : ""}`} onClick={() => commitProject((prev) => ({ ...prev, transform: { ...prev.transform, flip_h: !prev.transform.flip_h } }))}>
                            <StudioIcon name="flipH" size={13} /> Lật ngang
                          </button>
                          <button type="button" className={`cc-btn is-sm${tf.flip_v ? " is-primary" : ""}`} onClick={() => commitProject((prev) => ({ ...prev, transform: { ...prev.transform, flip_v: !prev.transform.flip_v } }))}>
                            <StudioIcon name="flipV" size={13} /> Lật dọc
                          </button>
                        </div>
                      </div>

                      {/* Per-cut Transition card */}
                      {selectedSegment && (
                        <div className="cc-section-card">
                          <div className="cc-section-head">
                            <span className="cc-section-title">Chuyển cảnh sau đoạn</span>
                            {canHaveCutTransition && selectedSegment.transition && selectedSegment.transition !== "none" && (
                              <button type="button" className="cc-reset-link" onClick={() => updateSelectedSegment({ transition: "none" })}>Tắt</button>
                            )}
                          </div>
                          {!canHaveCutTransition ? (
                            <div className="cc-drawer-sub">Tách video thành 2+ đoạn và chọn đoạn đứng trước điểm cắt để gắn chuyển cảnh xfade.</div>
                          ) : (
                            <>
                              <div className="cc-pill-group">
                                {CUT_TRANSITIONS.map((tr) => (
                                  <button
                                    key={tr.key}
                                    type="button"
                                    className={`cc-pill-btn${(selectedSegment.transition || "none") === tr.key ? " is-active" : ""}`}
                                    onClick={() => updateSelectedSegment({ transition: tr.key })}
                                  >
                                    {tr.label}
                                  </button>
                                ))}
                              </div>
                              {selectedSegment.transition && selectedSegment.transition !== "none" && (
                                <div className="cc-field">
                                  <div className="cc-field-row">
                                    <span>Thời lượng chuyển cảnh</span>
                                    <span className="cc-num-badge">{Number(selectedSegment.transition_duration || 0.5).toFixed(1)}s</span>
                                  </div>
                                  <input
                                    type="range"
                                    min={0.3}
                                    max={1.0}
                                    step={0.1}
                                    value={selectedSegment.transition_duration || 0.5}
                                    onChange={(e) => updateSelectedSegment({ transition_duration: Number(e.target.value) })}
                                  />
                                </div>
                              )}
                            </>
                          )}
                        </div>
                      )}

                      <div className="cc-section-card">
                        <div className="cc-section-head">
                          <span className="cc-section-title">Mờ đầu / Mờ cuối video</span>
                          <button type="button" className="cc-reset-link" onClick={() => commitProject((prev) => ({ ...prev, fade_in: 0, fade_out: 0 }))}>Đặt lại</button>
                        </div>
                        <div className="cc-field">
                          <div className="cc-field-row"><span>Fade vào</span><span className="cc-num-badge">{Number(project.fade_in || 0).toFixed(1)}s</span></div>
                          <input type="range" min={0} max={3} step={0.1} value={project.fade_in || 0} onChange={(e) => commitProject((prev) => ({ ...prev, fade_in: Number(e.target.value) }))} />
                        </div>
                        <div className="cc-field">
                          <div className="cc-field-row"><span>Fade ra</span><span className="cc-num-badge">{Number(project.fade_out || 0).toFixed(1)}s</span></div>
                          <input type="range" min={0} max={3} step={0.1} value={project.fade_out || 0} onChange={(e) => commitProject((prev) => ({ ...prev, fade_out: Number(e.target.value) }))} />
                        </div>
                      </div>
                    </>
                  )}

                  {/* TAB: AUDIO & BGM */}
                  {inspectorTab === "audio" && (
                    <>
                      <div className="cc-section-card">
                        <div className="cc-section-head">
                          <span className="cc-section-title">Âm thanh gốc</span>
                          <button
                            type="button"
                            className={`cc-pill-btn${project.audio.muted ? " is-active" : ""}`}
                            onClick={() => commitProject((prev) => ({ ...prev, audio: { ...prev.audio, muted: !prev.audio.muted } }))}
                          >
                            {project.audio.muted ? "Đang tắt tiếng" : "Tắt tiếng"}
                          </button>
                        </div>
                        <div className="cc-field">
                          <div className="cc-field-row"><span>Âm lượng gốc</span><span className="cc-num-badge">{Math.round((project.audio.original_volume ?? 1) * 100)}%</span></div>
                          <input type="range" min={0} max={2} step={0.05} value={project.audio.original_volume ?? 1} onChange={(e) => commitProject((prev) => ({ ...prev, audio: { ...prev.audio, original_volume: Number(e.target.value) } }))} />
                        </div>
                        <div className="cc-field">
                          <div className="cc-field-row"><span>Fade âm thanh vào</span><span className="cc-num-badge">{Number(project.audio.fade_in || 0).toFixed(1)}s</span></div>
                          <input type="range" min={0} max={3} step={0.1} value={project.audio.fade_in || 0} onChange={(e) => commitProject((prev) => ({ ...prev, audio: { ...prev.audio, fade_in: Number(e.target.value) } }))} />
                        </div>
                        <div className="cc-field">
                          <div className="cc-field-row"><span>Fade âm thanh ra</span><span className="cc-num-badge">{Number(project.audio.fade_out || 0).toFixed(1)}s</span></div>
                          <input type="range" min={0} max={3} step={0.1} value={project.audio.fade_out || 0} onChange={(e) => commitProject((prev) => ({ ...prev, audio: { ...prev.audio, fade_out: Number(e.target.value) } }))} />
                        </div>
                      </div>

                      <div className="cc-section-card">
                        <div className="cc-section-head">
                          <span className="cc-section-title" style={{ color: "#f472b6" }}>Nhạc nền BGM</span>
                          <button type="button" className="cc-reset-link" onClick={() => setAssetTab("audio")}>Đổi nhạc</button>
                        </div>
                        {!project.bgm.enabled ? (
                          <div className="cc-drawer-sub">Chưa bật nhạc nền. Chọn một bản nhạc ở mục Âm thanh bên trái.</div>
                        ) : (
                          <>
                            <div style={{ fontSize: 12, fontWeight: 700, color: "#fce7f3" }}>
                              {project.bgm.custom_name || project.bgm.preset || "Nhạc nền"}
                            </div>
                            <div className="cc-field">
                              <div className="cc-field-row"><span>Âm lượng BGM</span><span className="cc-num-badge">{Math.round((project.bgm.volume ?? 0.28) * 100)}%</span></div>
                              <input type="range" min={0} max={1.5} step={0.02} value={project.bgm.volume ?? 0.28} onChange={(e) => commitProject((prev) => ({ ...prev, bgm: { ...prev.bgm, volume: Number(e.target.value) } }))} />
                            </div>
                            <div className="cc-field">
                              <div className="cc-field-row"><span>Mốc bắt đầu (Offset)</span><span className="cc-num-badge">{Number(project.bgm.start || 0).toFixed(1)}s</span></div>
                              <input
                                type="range"
                                min={0}
                                max={Math.max(0.5, Number((totalDur - 0.5).toFixed(1)))}
                                step={0.1}
                                value={project.bgm.start || 0}
                                onChange={(e) => commitProject((prev) => ({ ...prev, bgm: { ...prev.bgm, start: Number(e.target.value) } }))}
                              />
                            </div>
                            <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 11, color: "#cbd5e1", cursor: "pointer" }}>
                              <input
                                type="checkbox"
                                checked={Boolean(project.bgm.loop ?? true)}
                                onChange={(e) => commitProject((prev) => ({ ...prev, bgm: { ...prev.bgm, loop: e.target.checked } }))}
                              />
                              Lặp lại nhạc nền đến hết video
                            </label>
                          </>
                        )}
                      </div>
                    </>
                  )}

                  {/* TAB: SPEED (UP TO 4.0x) */}
                  {inspectorTab === "speed" && (
                    <div className="cc-section-card">
                      <div className="cc-section-head">
                        <span className="cc-section-title">Tốc độ đoạn đang chọn</span>
                        <button type="button" className="cc-reset-link" onClick={() => updateSelectedSegment({ speed: 1.0 })}>1.0x</button>
                      </div>
                      {selectedSegment ? (
                        <>
                          <div className="cc-field">
                            <div className="cc-field-row">
                              <span>Hệ số tốc độ</span>
                              <span className="cc-num-badge">{Number(selectedSegment.speed || 1).toFixed(2)}x</span>
                            </div>
                            <input
                              type="range"
                              min={0.25}
                              max={4.0}
                              step={0.05}
                              value={selectedSegment.speed || 1.0}
                              onChange={(e) => updateSelectedSegment({ speed: Number(e.target.value) })}
                            />
                          </div>
                          <div className="cc-pill-group">
                            {SPEED_PRESETS.map((sp) => (
                              <button
                                key={sp}
                                type="button"
                                className={`cc-pill-btn${Math.abs((selectedSegment.speed || 1) - sp) < 0.02 ? " is-active" : ""}`}
                                onClick={() => updateSelectedSegment({ speed: sp })}
                              >
                                {sp}x
                              </button>
                            ))}
                          </div>
                        </>
                      ) : (
                        <div className="cc-drawer-sub">Chọn một đoạn video trên timeline để chỉnh tốc độ.</div>
                      )}
                    </div>
                  )}

                  {/* TAB: COLOR ADJUSTMENTS */}
                  {inspectorTab === "adjust" && (
                    <div className="cc-section-card">
                      <div className="cc-section-head">
                        <span className="cc-section-title">Chỉnh màu chi tiết</span>
                        <button
                          type="button"
                          className="cc-reset-link"
                          onClick={() => commitProject((prev) => ({ ...prev, color: { preset: "none", brightness: 0, contrast: 1, saturation: 1, sharpen: 0, vignette: 0 } }))}
                        >
                          Đặt lại
                        </button>
                      </div>
                      <div className="cc-field">
                        <div className="cc-field-row"><span>Độ sáng</span><span className="cc-num-badge">{Math.round((project.color.brightness || 0) * 100)}</span></div>
                        <input type="range" min={-0.5} max={0.5} step={0.02} value={project.color.brightness || 0} onChange={(e) => commitProject((prev) => ({ ...prev, color: { ...prev.color, brightness: Number(e.target.value) } }))} />
                      </div>
                      <div className="cc-field">
                        <div className="cc-field-row"><span>Tương phản</span><span className="cc-num-badge">{Math.round((project.color.contrast ?? 1) * 100)}%</span></div>
                        <input type="range" min={0.5} max={2.0} step={0.02} value={project.color.contrast ?? 1} onChange={(e) => commitProject((prev) => ({ ...prev, color: { ...prev.color, contrast: Number(e.target.value) } }))} />
                      </div>
                      <div className="cc-field">
                        <div className="cc-field-row"><span>Độ bão hòa</span><span className="cc-num-badge">{Math.round((project.color.saturation ?? 1) * 100)}%</span></div>
                        <input type="range" min={0} max={2.5} step={0.05} value={project.color.saturation ?? 1} onChange={(e) => commitProject((prev) => ({ ...prev, color: { ...prev.color, saturation: Number(e.target.value) } }))} />
                      </div>
                      <div className="cc-field">
                        <div className="cc-field-row"><span>Làm nét (Sharpen)</span><span className="cc-num-badge">{Number(project.color.sharpen || 0).toFixed(1)}</span></div>
                        <input type="range" min={0} max={2.0} step={0.1} value={project.color.sharpen || 0} onChange={(e) => commitProject((prev) => ({ ...prev, color: { ...prev.color, sharpen: Number(e.target.value) } }))} />
                      </div>
                      <div className="cc-field">
                        <div className="cc-field-row"><span>Tối góc (Vignette)</span><span className="cc-num-badge">{Math.round((project.color.vignette || 0) * 100)}%</span></div>
                        <input type="range" min={0} max={1.0} step={0.05} value={project.color.vignette || 0} onChange={(e) => commitProject((prev) => ({ ...prev, color: { ...prev.color, vignette: Number(e.target.value) } }))} />
                      </div>
                    </div>
                  )}
                </div>
              </aside>
            </div>

            {/* ======================== 3. TIMELINE RESIZER ======================== */}
            <div
              className="cc-resizer"
              title="Kéo lên/xuống để đổi chiều cao timeline"
              onPointerDown={(e) => {
                dragSplitRef.current = { startY: e.clientY, startHeight: timelineHeight };
              }}
            />

            {/* ======================== 4. COLOR-CODED MULTI-TRACK TIMELINE ======================== */}
            <section className="cc-timeline-section" style={{ height: timelineHeight }}>
              {/* Timeline Toolbar */}
              <div className="cc-tl-toolbar">
                <div className="cc-tl-tools">
                  <button type="button" className="cc-tl-tool-btn" onClick={splitAtPlayhead} title="Tách đoạn tại kim phát (Ctrl+B / S)">
                    <StudioIcon name="split" size={14} /> Tách
                  </button>
                  <button type="button" className="cc-tl-tool-btn" onClick={trimLeftAtPlayhead} title="Cắt bỏ bên trái kim phát (Q)">
                    <StudioIcon name="trimLeft" size={14} /> Cắt trái
                  </button>
                  <button type="button" className="cc-tl-tool-btn" onClick={trimRightAtPlayhead} title="Cắt bỏ bên phải kim phát (W)">
                    <StudioIcon name="trimRight" size={14} /> Cắt phải
                  </button>
                  <button type="button" className="cc-tl-tool-btn" onClick={duplicateSelected} title="Nhân bản đối tượng đang chọn">
                    <StudioIcon name="copy" size={14} /> Nhân bản
                  </button>
                  <button type="button" className="cc-tl-tool-btn" onClick={deleteSelected} title="Xóa đối tượng đang chọn (Delete)">
                    <StudioIcon name="trash" size={14} /> Xóa
                  </button>
                </div>

                <div className="cc-tl-tools">
                  <button
                    type="button"
                    className={`cc-tl-tool-btn${magnetSnap ? " is-active" : ""}`}
                    onClick={() => setMagnetSnap((v) => !v)}
                    title="Hút dính nam châm (N)"
                  >
                    <StudioIcon name="magnet" size={14} /> Nam châm
                  </button>
                  <span className="cc-divider-v" />
                  <button type="button" className="cc-icon-btn" onClick={() => setTimelineZoom((z) => Math.max(0.5, Number((z - 0.35).toFixed(2))))} title="Thu nhỏ timeline">
                    <StudioIcon name="zoomOut" size={14} />
                  </button>
                  <input
                    type="range"
                    min={0.5}
                    max={4.0}
                    step={0.1}
                    value={timelineZoom}
                    onChange={(e) => setTimelineZoom(Number(e.target.value))}
                    style={{ width: 92 }}
                  />
                  <button type="button" className="cc-icon-btn" onClick={() => setTimelineZoom((z) => Math.min(4.0, Number((z + 0.35).toFixed(2))))} title="Phóng to timeline">
                    <StudioIcon name="zoomIn" size={14} />
                  </button>
                </div>
              </div>

              {/* Timeline Body: Sticky Track Headers + Scrollable Multi-Track Canvas */}
              <div className="cc-tl-body">
                <div className="cc-tl-headers" ref={tlHeadersRef}>
                  <div className="cc-tl-header-row is-video">
                    <span className="cc-tl-header-label"><span className="cc-track-dot" style={{ background: "#00c2cb" }} /> Video</span>
                  </div>
                  <div className="cc-tl-header-row is-text">
                    <span className="cc-tl-header-label"><span className="cc-track-dot" style={{ background: "#f59e0b" }} /> Văn bản</span>
                    <div className="cc-tl-header-actions">
                      <button type="button" className="cc-tl-mini-btn" onClick={() => addTextOverlay(null)} title="Thêm chữ nhanh">
                        <StudioIcon name="plus" size={12} />
                      </button>
                    </div>
                  </div>
                  <div className="cc-tl-header-row is-overlay">
                    <span className="cc-tl-header-label"><span className="cc-track-dot" style={{ background: "#a855f7" }} /> Che mờ / Logo</span>
                    <div className="cc-tl-header-actions">
                      <button type="button" className="cc-tl-mini-btn" onClick={() => addBlurRegion("blur")} title="Thêm vùng làm mờ nhanh">
                        <StudioIcon name="plus" size={12} />
                      </button>
                    </div>
                  </div>
                  <div className="cc-tl-header-row is-audio">
                    <span className="cc-tl-header-label"><span className="cc-track-dot" style={{ background: "#10b981" }} /> Âm thanh gốc</span>
                    <div className="cc-tl-header-actions">
                      <button
                        type="button"
                        className={`cc-tl-mini-btn${project.audio.muted ? " is-muted" : ""}`}
                        onClick={() => commitProject((prev) => ({ ...prev, audio: { ...prev.audio, muted: !prev.audio.muted } }))}
                        title={project.audio.muted ? "Bật lại âm thanh gốc" : "Tắt tiếng âm thanh gốc"}
                      >
                        <StudioIcon name={project.audio.muted ? "mute" : "volume"} size={12} />
                      </button>
                    </div>
                  </div>
                  <div className="cc-tl-header-row is-bgm">
                    <span className="cc-tl-header-label"><span className="cc-track-dot" style={{ background: "#ec4899" }} /> Nhạc nền BGM</span>
                    <div className="cc-tl-header-actions">
                      <button type="button" className="cc-tl-mini-btn" onClick={() => setAssetTab("audio")} title="Chọn nhạc nền">
                        <StudioIcon name="plus" size={12} />
                      </button>
                    </div>
                  </div>
                </div>

                <div
                  className="cc-tl-scroll"
                  onScroll={(e) => {
                    if (tlHeadersRef.current) tlHeadersRef.current.scrollTop = e.currentTarget.scrollTop;
                  }}
                >
                  <div
                    ref={timelineRef}
                    className="cc-tl-canvas"
                    style={{ width: timelinePxWidth }}
                    onMouseDown={(e) => {
                      if (e.target === timelineRef.current || e.target?.classList?.contains("cc-lane")) {
                        const rect = timelineRef.current.getBoundingClientRect();
                        seekOutputTime(((e.clientX - rect.left) / rect.width) * totalDur);
                      }
                    }}
                  >
                    {/* Dynamic Zoom-Aware Time Ruler */}
                    <div
                      className="cc-ruler"
                      onPointerDown={(e) => {
                        const rect = timelineRef.current?.getBoundingClientRect();
                        if (!rect) return;
                        seekOutputTime(((e.clientX - rect.left) / rect.width) * totalDur);
                        startTimelineDrag(e, { trackType: "playhead", mode: "scrub" });
                      }}
                    >
                      {rulerTicks.map((t) => (
                        <div key={t} className="cc-ruler-tick" style={{ left: `${(t / totalDur) * 100}%` }}>
                          {rulerStep < 1 ? fmtTimecode(t) : fmtTime(t)}
                        </div>
                      ))}
                    </div>

                    {/* TRACK 1: VIDEO (CYAN + FILMSTRIP + TRANSITION BADGES) */}
                    <div className="cc-lane cc-lane-video">
                      {activeSegments.map((seg, idx) => {
                        const leftPct = (seg.outStart / totalDur) * 100;
                        const widthPct = (seg.outDur / totalDur) * 100;
                        const isSel = selected.type === "segment" && selected.id === seg.id;
                        // Slice filmstrip thumbnails matching segment source range
                        const frames = mediaStrip.frames || [];
                        let segFrames = [];
                        if (frames.length > 0) {
                          const sIdx = Math.max(0, Math.floor((seg.start / sourceDur) * frames.length));
                          const eIdx = Math.max(sIdx + 1, Math.min(frames.length, Math.ceil((seg.end / sourceDur) * frames.length)));
                          segFrames = frames.slice(sIdx, eIdx);
                        }
                        return (
                          <div key={seg.id}>
                            <div
                              className={`cc-clip-video${isSel ? " is-selected" : ""}`}
                              style={{ left: `${leftPct}%`, width: `${Math.max(1.2, widthPct)}%` }}
                              onClick={(e) => {
                                e.stopPropagation();
                                setSelected({ type: "segment", id: seg.id });
                              }}
                            >
                              {segFrames.length > 0 && (
                                <div className="cc-filmstrip-row">
                                  {segFrames.map((src, fIdx) => <img key={fIdx} src={src} alt="" draggable={false} />)}
                                </div>
                              )}
                              <span className="cc-clip-video-label">
                                Đoạn {idx + 1} · {seg.outDur.toFixed(1)}s{Math.abs(seg.speed - 1) > 0.02 ? ` · ${seg.speed}x` : ""}
                              </span>
                              <div
                                className="cc-clip-edge left"
                                onPointerDown={(e) => startTimelineDrag(e, { trackType: "segment", mode: "left", id: seg.id, origStart: seg.start, origEnd: seg.end, origSpeed: seg.speed, maxEnd: sourceDur })}
                              />
                              <div
                                className="cc-clip-edge right"
                                onPointerDown={(e) => startTimelineDrag(e, { trackType: "segment", mode: "right", id: seg.id, origStart: seg.start, origEnd: seg.end, origSpeed: seg.speed, maxEnd: sourceDur })}
                              />
                            </div>
                            {/* Cut Transition Badge between segment idx and idx+1 */}
                            {idx < activeSegments.length - 1 && (
                              <button
                                type="button"
                                className={`cc-trans-badge${seg.transition && seg.transition !== "none" ? " is-active" : ""}`}
                                style={{ left: `${(seg.outEnd / totalDur) * 100}%` }}
                                title={seg.transition && seg.transition !== "none" ? `Chuyển cảnh: ${seg.transition} (${seg.transition_duration}s)` : "Thêm chuyển cảnh giữa 2 đoạn"}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setSelected({ type: "segment", id: seg.id });
                                  setInspectorTab("video");
                                  setAssetTab("effect");
                                }}
                              >
                                <StudioIcon name="transition" size={11} />
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>

                    {/* TRACK 2: TEXT / SUBTITLES (AMBER) */}
                    <div className="cc-lane cc-lane-text">
                      {project.texts.map((t) => {
                        const leftPct = (t.start / totalDur) * 100;
                        const widthPct = Math.max(1.2, ((t.end - t.start) / totalDur) * 100);
                        const isSel = selected.type === "text" && selected.id === t.id;
                        return (
                          <div
                            key={t.id}
                            className={`cc-clip-bar is-text${isSel ? " is-selected" : ""}`}
                            style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                            onClick={(e) => { e.stopPropagation(); setSelected({ type: "text", id: t.id }); }}
                            onPointerDown={(e) => {
                              setSelected({ type: "text", id: t.id });
                              startTimelineDrag(e, { trackType: "text", mode: "move", id: t.id, origStart: t.start, origEnd: t.end });
                            }}
                          >
                            <div className="cc-clip-edge left" onPointerDown={(e) => startTimelineDrag(e, { trackType: "text", mode: "left", id: t.id, origStart: t.start, origEnd: t.end })} />
                            <span>{t.text}</span>
                            <div className="cc-clip-edge right" onPointerDown={(e) => startTimelineDrag(e, { trackType: "text", mode: "right", id: t.id, origStart: t.start, origEnd: t.end })} />
                          </div>
                        );
                      })}
                    </div>

                    {/* TRACK 3: BLUR & STICKERS (VIOLET) */}
                    <div className="cc-lane cc-lane-overlay">
                      {project.blurs.map((br) => {
                        const leftPct = (br.start / totalDur) * 100;
                        const widthPct = Math.max(1.2, ((br.end - br.start) / totalDur) * 100);
                        const isSel = selected.type === "blur" && selected.id === br.id;
                        return (
                          <div
                            key={br.id}
                            className={`cc-clip-bar is-overlay${isSel ? " is-selected" : ""}`}
                            style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                            onClick={(e) => { e.stopPropagation(); setSelected({ type: "blur", id: br.id }); }}
                            onPointerDown={(e) => {
                              setSelected({ type: "blur", id: br.id });
                              startTimelineDrag(e, { trackType: "blur", mode: "move", id: br.id, origStart: br.start, origEnd: br.end });
                            }}
                          >
                            <div className="cc-clip-edge left" onPointerDown={(e) => startTimelineDrag(e, { trackType: "blur", mode: "left", id: br.id, origStart: br.start, origEnd: br.end })} />
                            <span>{br.kind === "mosaic" ? "Mosaic" : br.kind === "solid" ? "Che đen" : "Làm mờ"}</span>
                            <div className="cc-clip-edge right" onPointerDown={(e) => startTimelineDrag(e, { trackType: "blur", mode: "right", id: br.id, origStart: br.start, origEnd: br.end })} />
                          </div>
                        );
                      })}
                      {project.stickers.map((st) => {
                        const leftPct = (st.start / totalDur) * 100;
                        const widthPct = Math.max(1.2, ((st.end - st.start) / totalDur) * 100);
                        const isSel = selected.type === "sticker" && selected.id === st.id;
                        return (
                          <div
                            key={st.id}
                            className={`cc-clip-bar is-overlay${isSel ? " is-selected" : ""}`}
                            style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                            onClick={(e) => { e.stopPropagation(); setSelected({ type: "sticker", id: st.id }); }}
                            onPointerDown={(e) => {
                              setSelected({ type: "sticker", id: st.id });
                              startTimelineDrag(e, { trackType: "sticker", mode: "move", id: st.id, origStart: st.start, origEnd: st.end });
                            }}
                          >
                            <div className="cc-clip-edge left" onPointerDown={(e) => startTimelineDrag(e, { trackType: "sticker", mode: "left", id: st.id, origStart: st.start, origEnd: st.end })} />
                            <span>Logo: {st.name || "Nhãn dán"}</span>
                            <div className="cc-clip-edge right" onPointerDown={(e) => startTimelineDrag(e, { trackType: "sticker", mode: "right", id: st.id, origStart: st.start, origEnd: st.end })} />
                          </div>
                        );
                      })}
                    </div>

                    {/* TRACK 4: ORIGINAL AUDIO (EMERALD + REAL SVG WAVEFORM) */}
                    <div className="cc-lane cc-lane-audio">
                      <div className="cc-clip-bar is-audio" style={{ left: "0%", width: "100%" }}>
                        <WaveformSvg peaks={mediaStrip.peaks} muted={Boolean(project.audio.muted)} />
                      </div>
                    </div>

                    {/* TRACK 5: BGM (PINK + DRAGGABLE START OFFSET) */}
                    <div className="cc-lane cc-lane-bgm">
                      {project.bgm.enabled && (
                        <div
                          className="cc-clip-bar is-bgm"
                          style={{
                            left: `${Math.min(95, ((project.bgm.start || 0) / totalDur) * 100)}%`,
                            width: `${Math.max(5, ((totalDur - (project.bgm.start || 0)) / totalDur) * 100)}%`,
                          }}
                          title="Kéo ngang để đổi mốc bắt đầu nhạc nền"
                          onClick={(e) => { e.stopPropagation(); setInspectorTab("audio"); }}
                          onPointerDown={(e) => startTimelineDrag(e, { trackType: "bgm", mode: "move", origStart: project.bgm.start || 0 })}
                        >
                          <span>BGM: {project.bgm.custom_name || project.bgm.preset} · {Math.round((project.bgm.volume ?? 0.28) * 100)}% (từ {Number(project.bgm.start || 0).toFixed(1)}s)</span>
                        </div>
                      )}
                    </div>

                    {/* Cyan Playhead Needle + Floating Timecode Bubble */}
                    <div className="cc-playhead" style={{ left: `${Math.max(0, Math.min(100, (playhead / totalDur) * 100))}%` }}>
                      {isScrubbing && <div className="cc-playhead-bubble">{fmtTimecode(playhead)}</div>}
                      <div
                        className="cc-playhead-cap"
                        title="Kéo kim phát tua video"
                        onPointerDown={(e) => startTimelineDrag(e, { trackType: "playhead", mode: "scrub" })}
                      />
                    </div>
                  </div>
                </div>
              </div>
            </section>
          </>
        )}

        {/* ======================== CENTERED CAPCUT EXPORT MODAL ======================== */}
        {showExportModal && (
          <div className="cc-modal-overlay" onClick={() => !rendering && setShowExportModal(false)}>
            <div className="cc-modal" onClick={(e) => e.stopPropagation()} data-testid="cc-export-modal">
              <div className="cc-modal-head">
                <div className="cc-modal-title">
                  <StudioIcon name="export" size={16} />
                  <span>Xuất video MP4</span>
                </div>
                <button type="button" className="cc-icon-btn" onClick={() => setShowExportModal(false)} title="Đóng">
                  <StudioIcon name="close" />
                </button>
              </div>

              <div className="cc-modal-body">
                <div className="cc-summary-grid">
                  <div className="cc-summary-item">
                    <span className="cc-summary-label">Tỷ lệ khung hình</span>
                    <span className="cc-summary-val">{project.aspect_ratio === "original" ? `Gốc (${probeW}×${probeH})` : project.aspect_ratio}</span>
                  </div>
                  <div className="cc-summary-item">
                    <span className="cc-summary-label">Thời lượng dự kiến</span>
                    <span className="cc-summary-val">{fmtTimecode(exportDur)} ({activeSegments.length} đoạn)</span>
                  </div>
                  <div className="cc-summary-item">
                    <span className="cc-summary-label">Lớp phủ</span>
                    <span className="cc-summary-val">{project.texts.length} chữ · {project.blurs.length} che mờ · {project.stickers.length} logo</span>
                  </div>
                  <div className="cc-summary-item">
                    <span className="cc-summary-label">Nguồn dựng</span>
                    <span className="cc-summary-val">{useSource ? "Video gốc" : "Thành phẩm AI"}</span>
                  </div>
                </div>

                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                  <div className="cc-field">
                    <span style={{ fontSize: 11, color: "#9aa3b2" }}>Độ phân giải</span>
                    <select
                      value={project.resolution}
                      disabled={rendering}
                      onChange={(e) => commitProject((prev) => ({ ...prev, resolution: e.target.value }))}
                    >
                      <option value="original">Giữ nguyên gốc</option>
                      <option value="720p">HD 720p</option>
                      <option value="1080p">Full HD 1080p</option>
                      <option value="4k">Ultra HD 4K</option>
                    </select>
                  </div>
                  <div className="cc-field">
                    <span style={{ fontSize: 11, color: "#9aa3b2" }}>Tốc độ khung hình (FPS)</span>
                    <select
                      value={project.fps}
                      disabled={rendering}
                      onChange={(e) => commitProject((prev) => ({ ...prev, fps: Number(e.target.value) }))}
                    >
                      <option value={0}>Giữ nguyên ({probeFps}fps)</option>
                      <option value={24}>24 fps</option>
                      <option value={30}>30 fps</option>
                      <option value={60}>60 fps</option>
                    </select>
                  </div>
                </div>

                {inspectData?.has_output && (
                  <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12, color: "#e2e8f0", cursor: "pointer" }}>
                    <input
                      type="checkbox"
                      disabled={rendering}
                      checked={replaceOutput}
                      onChange={(e) => setReplaceOutput(e.target.checked)}
                    />
                    Ghi đè trực tiếp vào Thành phẩm AI hiện tại
                  </label>
                )}

                {(rendering || renderTask) && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    <div className="cc-field-row">
                      <span style={{ color: renderTask?.status === "error" ? "#fca5a5" : "#e2e8f0", fontWeight: 600 }}>
                        {renderTask?.stage || "Đang chuẩn bị render…"}
                      </span>
                      <span className="cc-num-badge">{renderTask?.progress || 0}%</span>
                    </div>
                    <div className="cc-progress-bar">
                      <div className="cc-progress-fill" style={{ width: `${Math.max(2, renderTask?.progress || 0)}%` }} />
                    </div>
                  </div>
                )}

                {showRenderedResult && renderedPreviewUrl && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                    <video
                      src={renderedPreviewUrl}
                      crossOrigin="anonymous"
                      controls
                      style={{ width: "100%", maxHeight: 220, borderRadius: 8, background: "#000" }}
                    />
                  </div>
                )}
              </div>

              <div className="cc-modal-foot">
                {renderTask?.status === "done" && (
                  <>
                    <button type="button" className="cc-btn" onClick={() => setShowRenderedResult((v) => !v)}>
                      {showRenderedResult ? "Ẩn xem trước" : "Xem kết quả"}
                    </button>
                    <button type="button" className="cc-btn is-primary" onClick={downloadRendered}>
                      <StudioIcon name="download" size={14} /> Tải xuống MP4
                    </button>
                  </>
                )}
                <button type="button" className="cc-btn" onClick={() => setShowExportModal(false)}>
                  {rendering ? "Chạy nền" : "Đóng"}
                </button>
                <button type="button" className="cc-btn is-primary" disabled={rendering} onClick={startExport}>
                  <StudioIcon name="export" size={14} />
                  {rendering ? "Đang xuất…" : "Bắt đầu xuất"}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ======================== KEYBOARD SHORTCUTS MODAL ======================== */}
        {showShortcutsModal && (
          <div className="cc-modal-overlay" onClick={() => setShowShortcutsModal(false)}>
            <div className="cc-modal" onClick={(e) => e.stopPropagation()}>
              <div className="cc-modal-head">
                <div className="cc-modal-title">
                  <StudioIcon name="help" size={16} />
                  <span>Phím tắt CapCut Studio</span>
                </div>
                <button type="button" className="cc-icon-btn" onClick={() => setShowShortcutsModal(false)}>
                  <StudioIcon name="close" />
                </button>
              </div>
              <div className="cc-modal-body">
                <div className="cc-kbd-grid">
                  {SHORTCUT_ITEMS.map((sc) => (
                    <div key={sc.keys} className="cc-kbd-row">
                      <span>{sc.desc}</span>
                      <kbd className="cc-kbd">{sc.keys}</kbd>
                    </div>
                  ))}
                </div>
              </div>
              <div className="cc-modal-foot">
                <button type="button" className="cc-btn is-primary" onClick={() => setShowShortcutsModal(false)}>Đã hiểu</button>
              </div>
            </div>
          </div>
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
