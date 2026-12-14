export const STYLE_TEMPLATES_STORAGE_KEY = "reup.style.templates.v1";
export const ENGINE_STYLE_TEMPLATES_KEY = "style_templates_v1";

export const BUILTIN_STYLE_PRESETS = [
  {
    id: "builtin_anime_purple",
    name: "Anime Tím Bo Góc (16:9)",
    accent: "#7c3aed",
    config: {
      mode: "voiceover", aspect_ratio: "youtube", subtitle_style: "box", subtitle_box_color: "#7c3aed",
      subtitle_animation: "none", subtitle_highlight_color: "#facc15", subtitle_keyword_highlight: true,
      bilingual_burn_in: false, subtitle_y_pct: 82, voice: "Trúc Ly", audio_ducking: true, voice_enhance: "studio",
    },
  },
  {
    id: "builtin_review_karaoke",
    name: "Review Phim Karaoke (16:9)",
    accent: "#dc2626",
    config: {
      mode: "voiceover", aspect_ratio: "youtube", subtitle_style: "bold", subtitle_box_color: "#dc2626",
      subtitle_animation: "karaoke", subtitle_highlight_color: "#facc15", subtitle_keyword_highlight: false,
      bilingual_burn_in: false, subtitle_y_pct: 84, voice: "Hải Đăng", audio_ducking: true, voice_enhance: "studio",
    },
  },
  {
    id: "builtin_shorts_tiktok",
    name: "Shorts TikTok Karaoke (9:16)",
    accent: "#f59e0b",
    config: {
      mode: "voiceover", aspect_ratio: "shorts", subtitle_style: "bold", subtitle_box_color: "#dc2626",
      subtitle_animation: "karaoke", subtitle_highlight_color: "#facc15", subtitle_keyword_highlight: true,
      bilingual_burn_in: false, subtitle_y_pct: 72, voice: "Trúc Ly", audio_ducking: true, voice_enhance: "crisp",
    },
  },
  {
    id: "builtin_xianxia_jade",
    name: "Tiên Hiệp Xanh Ngọc (16:9)",
    accent: "#0f766e",
    config: {
      mode: "voiceover", aspect_ratio: "youtube", subtitle_style: "box", subtitle_box_color: "#0f766e",
      subtitle_animation: "fade", subtitle_highlight_color: "#99f6e4", subtitle_keyword_highlight: true,
      bilingual_burn_in: false, subtitle_y_pct: 83, voice: "Trúc Ly", audio_ducking: true, voice_enhance: "warm",
    },
  },
  {
    id: "builtin_bilingual_cinema",
    name: "Song Ngữ Điện Ảnh (16:9)",
    accent: "#2563eb",
    config: {
      mode: "subtitle", aspect_ratio: "youtube", subtitle_style: "cinema", subtitle_box_color: "#1e293b",
      subtitle_animation: "fade", subtitle_highlight_color: "#fde047", subtitle_keyword_highlight: false,
      bilingual_burn_in: true, subtitle_y_pct: 80, voice: "Trúc Ly",
    },
  },
  {
    id: "builtin_boss_fb",
    name: "Tổng Tài Sang Trọng (4:5)",
    accent: "#eab308",
    config: {
      mode: "voiceover", aspect_ratio: "facebook", subtitle_style: "box", subtitle_box_color: "#18181b",
      subtitle_animation: "pop", subtitle_highlight_color: "#facc15", subtitle_keyword_highlight: true,
      bilingual_burn_in: false, subtitle_y_pct: 78, voice: "Hải Đăng", audio_ducking: true, voice_enhance: "studio",
    },
  },
];

export const DEFAULT_TEMPLATE_CONFIG = {
  mode: "voiceover",
  aspect_ratio: "youtube",
  subtitle_style: "box",
  subtitle_box_color: "#7c3aed",
  subtitle_animation: "none",
  subtitle_highlight_color: "#facc15",
  subtitle_keyword_highlight: false,
  bilingual_burn_in: false,
  subtitle_y_pct: 82,
  font_size: null,
  source_subtitle_mode: "auto",
  blur_mode: "inpaint",
  auto_brand_blur: false,
  voice: "Trúc Ly",
  tts_speed: 1.0,
  original_volume: 0.15,
  voice_volume: 1.0,
  audio_ducking: true,
  ducking_level: 0.65,
  voice_enhance: "studio",
  voice_loudnorm: false,
  dubbing_length_sync: true,
  voice_pitch: 0,
  translation_model: "gemini-3.6-flash",
  boost_gpu: true,
  logo_enabled: false,
  logo_data: null,
  logo_filename: "",
  logo_shape: "rect",
  logo_region_pct: { x: 81, y: 88, width: 15, height: 9 },
};

function isPlainObject(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function clampNum(v, min, max, fallback) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

export function normalizePctBox(box, fallback = null) {
  if (!isPlainObject(box)) return fallback;
  const x = clampNum(box.x, 0, 95, null);
  const y = clampNum(box.y, 0, 95, null);
  const w = clampNum(box.width, 4, 100, null);
  const h = clampNum(box.height, 3, 60, null);
  if (x === null || y === null || w === null || h === null) return fallback;
  return {
    x: Number(x.toFixed(2)),
    y: Number(y.toFixed(2)),
    width: Number(Math.min(w, 100 - x).toFixed(2)),
    height: Number(Math.min(h, 100 - y).toFixed(2)),
  };
}

export function normalizeTemplateConfig(raw = {}) {
  const src = isPlainObject(raw) ? raw : {};
  const hex = String(src.subtitle_box_color || "").trim().toLowerCase();
  const boxColor = /^#[0-9a-f]{6}$/.test(hex) ? hex : DEFAULT_TEMPLATE_CONFIG.subtitle_box_color;
  const subStyle = ["minimal", "bold", "cinema", "neon", "box"].includes(src.subtitle_style)
    ? src.subtitle_style
    : DEFAULT_TEMPLATE_CONFIG.subtitle_style;
  const aspect = ["", "shorts", "youtube", "facebook", "tiktok"].includes(src.aspect_ratio)
    ? src.aspect_ratio
    : DEFAULT_TEMPLATE_CONFIG.aspect_ratio;
  const blurMode = ["blur", "delogo", "inpaint"].includes(src.blur_mode)
    ? src.blur_mode
    : DEFAULT_TEMPLATE_CONFIG.blur_mode;
  const fontSizeRaw = src.font_size === "" || src.font_size === null || src.font_size === undefined
    ? null
    : Math.round(clampNum(src.font_size, 18, 96, 40));

  return {
    mode: src.mode === "subtitle" ? "subtitle" : "voiceover",
    aspect_ratio: aspect,
    subtitle_style: subStyle,
    subtitle_box_color: boxColor,
    subtitle_animation: ["none", "karaoke", "pop", "fade"].includes(src.subtitle_animation) ? src.subtitle_animation : DEFAULT_TEMPLATE_CONFIG.subtitle_animation,
    subtitle_highlight_color: /^#[0-9a-f]{6}$/i.test(String(src.subtitle_highlight_color || "").trim()) ? String(src.subtitle_highlight_color).trim().toLowerCase() : DEFAULT_TEMPLATE_CONFIG.subtitle_highlight_color,
    subtitle_keyword_highlight: Boolean(src.subtitle_keyword_highlight),
    bilingual_burn_in: Boolean(src.bilingual_burn_in),
    subtitle_y_pct: Number(clampNum(src.subtitle_y_pct, 8, 94, DEFAULT_TEMPLATE_CONFIG.subtitle_y_pct).toFixed(1)),
    font_size: fontSizeRaw,
    source_subtitle_mode: src.source_subtitle_mode === "none" ? "none" : "auto",
    blur_mode: blurMode,
    auto_brand_blur: Boolean(src.auto_brand_blur),
    voice: String(src.voice || DEFAULT_TEMPLATE_CONFIG.voice).trim() || DEFAULT_TEMPLATE_CONFIG.voice,
    tts_speed: Number(clampNum(src.tts_speed, 0.5, 1.6, DEFAULT_TEMPLATE_CONFIG.tts_speed).toFixed(2)),
    original_volume: Number(clampNum(src.original_volume, 0, 1, DEFAULT_TEMPLATE_CONFIG.original_volume).toFixed(2)),
    voice_volume: Number(clampNum(src.voice_volume, 0, 2, DEFAULT_TEMPLATE_CONFIG.voice_volume).toFixed(2)),
    audio_ducking: src.audio_ducking !== false,
    ducking_level: Number(clampNum(src.ducking_level, 0.15, 0.95, DEFAULT_TEMPLATE_CONFIG.ducking_level).toFixed(2)),
    voice_enhance: ["none", "studio", "warm", "crisp"].includes(src.voice_enhance) ? src.voice_enhance : DEFAULT_TEMPLATE_CONFIG.voice_enhance,
    voice_loudnorm: Boolean(src.voice_loudnorm),
    dubbing_length_sync: src.dubbing_length_sync !== false,
    voice_pitch: Number(clampNum(src.voice_pitch, -6, 6, DEFAULT_TEMPLATE_CONFIG.voice_pitch).toFixed(1)),
    translation_model: [
      "gemini-3.6-flash",
      "gemini-3.5-flash",
      "gemini-3.8-flash",
      "gemini-3.1-pro-preview",
      "gemini-3.1-flash-lite",
      "gemini-3.5-flash-lite",
      "groq:llama-3.3-70b-versatile",
      "groq:qwen/qwen3-32b",
    ].includes(src.translation_model)
      ? src.translation_model
      : DEFAULT_TEMPLATE_CONFIG.translation_model,
    boost_gpu: src.boost_gpu !== false,
    logo_enabled: Boolean(src.logo_enabled),
    logo_data: typeof src.logo_data === "string" && src.logo_data.startsWith("data:image/") ? src.logo_data : null,
    logo_filename: String(src.logo_filename || "").trim(),
    logo_shape: src.logo_shape === "circle" ? "circle" : "rect",
    logo_region_pct: normalizePctBox(src.logo_region_pct, DEFAULT_TEMPLATE_CONFIG.logo_region_pct),
  };
}

export function normalizeTemplateRecord(raw = {}) {
  const src = isPlainObject(raw) ? raw : {};
  const now = Date.now();
  const id = String(src.id || "").trim() || `tpl_${now}_${Math.random().toString(36).slice(2, 7)}`;
  const accentRaw = typeof src.accent === "string" ? src.accent.trim() : "";
  return {
    id,
    name: String(src.name || "Mẫu mới").trim().slice(0, 80) || "Mẫu mới",
    accent: /^#[0-9a-f]{3,8}$/i.test(accentRaw) ? accentRaw.toLowerCase() : null,
    is_builtin: Boolean(src.is_builtin),
    sample_thumbnail: typeof src.sample_thumbnail === "string" && src.sample_thumbnail.startsWith("data:image/")
      ? src.sample_thumbnail
      : null,
    ai_summary: String(src.ai_summary || "").trim().slice(0, 600),
    created_at: Number(src.created_at) || now,
    updated_at: Number(src.updated_at) || now,
    config: normalizeTemplateConfig(src.config || {}),
  };
}

export function listAvailableStyleTemplates(userTemplates = []) {
  const rawUserList = Array.isArray(userTemplates) ? userTemplates : [];
  const normalizedUser = [];
  const seenIds = new Set();

  for (const item of rawUserList) {
    if (!isPlainObject(item)) continue;
    const normalized = normalizeTemplateRecord({ ...item, is_builtin: false });
    if (seenIds.has(normalized.id)) continue;
    seenIds.add(normalized.id);
    normalizedUser.push(normalized);
  }

  const normalizedBuiltin = [];
  for (const preset of BUILTIN_STYLE_PRESETS) {
    const normalized = normalizeTemplateRecord({
      ...preset,
      is_builtin: true,
      config: normalizeTemplateConfig(preset.config),
    });
    if (seenIds.has(normalized.id)) continue;
    seenIds.add(normalized.id);
    normalizedBuiltin.push(normalized);
  }

  return [...normalizedUser, ...normalizedBuiltin];
}

export function readStyleTemplatesLocal(storage) {
  if (!storage) return [];
  try {
    const raw = storage.getItem(STYLE_TEMPLATES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    const list = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.templates) ? parsed.templates : []);
    return list.map(normalizeTemplateRecord).sort((a, b) => (b.updated_at || 0) - (a.updated_at || 0));
  } catch {
    return [];
  }
}

export function writeStyleTemplatesLocal(storage, templates) {
  if (!storage) return false;
  const list = (Array.isArray(templates) ? templates : []).map(normalizeTemplateRecord);
  try {
    storage.setItem(STYLE_TEMPLATES_STORAGE_KEY, JSON.stringify(list));
    return true;
  } catch {
    // Fallback: strip large inline logo_data / sample_thumbnail if localStorage quota exceeded
    try {
      const slim = list.map((t) => ({
        ...t,
        sample_thumbnail: null,
        config: { ...t.config, logo_data: null },
      }));
      storage.setItem(STYLE_TEMPLATES_STORAGE_KEY, JSON.stringify(slim));
      return true;
    } catch {
      return false;
    }
  }
}

export async function syncStyleTemplatesFromEngine(storage, requestJson) {
  const local = readStyleTemplatesLocal(storage);
  if (typeof requestJson !== "function") return { templates: local, synced: false };
  try {
    const res = await requestJson(`/api/library/ui-state/${ENGINE_STYLE_TEMPLATES_KEY}`);
    const remoteRaw = Array.isArray(res?.value) ? res.value : (Array.isArray(res?.value?.templates) ? res.value.templates : []);
    const byId = new Map();
    for (const item of [...local, ...remoteRaw.map(normalizeTemplateRecord)]) {
      const prev = byId.get(item.id);
      if (!prev || (item.updated_at || 0) >= (prev.updated_at || 0)) {
        byId.set(item.id, item);
      }
    }
    const merged = [...byId.values()].sort((a, b) => (b.updated_at || 0) - (a.updated_at || 0));
    writeStyleTemplatesLocal(storage, merged);
    return { templates: merged, synced: true };
  } catch {
    return { templates: local, synced: false };
  }
}

export async function saveStyleTemplates(storage, requestJson, templates) {
  const clean = (Array.isArray(templates) ? templates : []).map(normalizeTemplateRecord);
  writeStyleTemplatesLocal(storage, clean);
  if (typeof requestJson !== "function") return { ok: true, synced: false, templates: clean };
  try {
    await requestJson(`/api/library/ui-state/${ENGINE_STYLE_TEMPLATES_KEY}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ value: { templates: clean } }),
    });
    return { ok: true, synced: true, templates: clean };
  } catch (error) {
    return { ok: true, synced: false, templates: clean, error: error?.message || "Chưa đồng bộ được lên Engine." };
  }
}

export function mergeAiSettingsIntoTemplateConfig(currentConfig, aiSettings = {}) {
  const base = normalizeTemplateConfig(currentConfig);
  if (!isPlainObject(aiSettings)) return base;
  const next = { ...base };
  if (aiSettings.aspect_ratio !== undefined) next.aspect_ratio = aiSettings.aspect_ratio;
  if (aiSettings.subtitle_style !== undefined) next.subtitle_style = aiSettings.subtitle_style;
  if (aiSettings.subtitle_box_color) {
    next.subtitle_style = "box";
    next.subtitle_box_color = aiSettings.subtitle_box_color;
  }
  if (aiSettings.subtitle_y_pct !== undefined && aiSettings.subtitle_y_pct !== null) {
    next.subtitle_y_pct = Number(aiSettings.subtitle_y_pct);
  }
  if (aiSettings.blur_mode) next.blur_mode = aiSettings.blur_mode;
  if (aiSettings.source_subtitle_mode) next.source_subtitle_mode = aiSettings.source_subtitle_mode;
  if (typeof aiSettings.auto_brand_blur === "boolean") next.auto_brand_blur = aiSettings.auto_brand_blur;
  if (aiSettings.voice) next.voice = aiSettings.voice;
  if (aiSettings.tts_speed !== undefined) next.tts_speed = Number(aiSettings.tts_speed);
  if (aiSettings.original_volume !== undefined) next.original_volume = Number(aiSettings.original_volume);
  if (aiSettings.voice_volume !== undefined) next.voice_volume = Number(aiSettings.voice_volume);
  if (typeof aiSettings.audio_ducking === "boolean") next.audio_ducking = aiSettings.audio_ducking;
  if (aiSettings.ducking_level !== undefined) next.ducking_level = Number(aiSettings.ducking_level);
  if (aiSettings.voice_enhance) next.voice_enhance = aiSettings.voice_enhance;
  if (typeof aiSettings.voice_loudnorm === "boolean") next.voice_loudnorm = aiSettings.voice_loudnorm;
  if (aiSettings.logo_region_pct) {
    const box = normalizePctBox(aiSettings.logo_region_pct, null);
    if (box) next.logo_region_pct = box;
  }
  return normalizeTemplateConfig(next);
}

export function buildTemplateProcessPayload(configInput, video = {}, options = {}) {
  const cfg = normalizeTemplateConfig(configInput);
  const vidW = Math.max(320, Number(options.videoWidth || video.width || 1080));
  const vidH = Math.max(320, Number(options.videoHeight || video.height || 1920));

  const payload = {
    video_id: video.video_id || "",
    channel: video.channel_key || video.channel || "default",
    url: video.url || "",
    mode: cfg.mode,
    aspect_ratio: cfg.aspect_ratio || null,
    subtitle_style: cfg.subtitle_style,
    subtitle_box_color: cfg.subtitle_style === "box" ? cfg.subtitle_box_color : null,
    subtitle_animation: cfg.subtitle_animation,
    subtitle_highlight_color: cfg.subtitle_highlight_color,
    subtitle_keyword_highlight: cfg.subtitle_keyword_highlight,
    bilingual_burn_in: cfg.bilingual_burn_in,
    subtitle_y_pct: cfg.subtitle_y_pct,
    source_subtitle_mode: cfg.source_subtitle_mode,
    blur_mode: cfg.blur_mode,
    auto_brand_blur: cfg.auto_brand_blur,
    original_volume: cfg.original_volume,
    translation_model: cfg.translation_model,
    boost_gpu: cfg.boost_gpu,
    ocr_use_gpu: cfg.boost_gpu,
    ocr_parallelism: cfg.boost_gpu ? 4 : 2,
    stability_mode: true,
  };

  if (cfg.font_size) {
    payload.font_size = cfg.font_size;
  }

  if (cfg.mode === "voiceover") {
    payload.voice = cfg.voice;
    payload.tts_speed = cfg.tts_speed;
    payload.voice_volume = cfg.voice_volume;
    payload.audio_ducking = cfg.audio_ducking;
    payload.ducking_level = cfg.ducking_level;
    payload.voice_enhance = cfg.voice_enhance;
    payload.voice_loudnorm = cfg.voice_loudnorm;
    payload.dubbing_length_sync = cfg.dubbing_length_sync;
    payload.voice_pitch = cfg.voice_pitch;
  }

  // Only attach target-video-verified blur_region when source_subtitle_mode !== 'none'
  const verifiedBlurPct = options.targetBlurRegionPct ? normalizePctBox(options.targetBlurRegionPct, null) : null;
  if (verifiedBlurPct && cfg.source_subtitle_mode !== "none") {
    payload.blur_region = {
      x: Math.round((verifiedBlurPct.x / 100) * vidW),
      y: Math.round((verifiedBlurPct.y / 100) * vidH),
      width: Math.max(16, Math.round((verifiedBlurPct.width / 100) * vidW)),
      height: Math.max(12, Math.round((verifiedBlurPct.height / 100) * vidH)),
    };
  }

  const verifiedCustomBlurPct = options.targetCustomBlurPct ? normalizePctBox(options.targetCustomBlurPct, null) : null;
  if (verifiedCustomBlurPct) {
    payload.custom_blur_region = {
      x: Math.round((verifiedCustomBlurPct.x / 100) * vidW),
      y: Math.round((verifiedCustomBlurPct.y / 100) * vidH),
      width: Math.max(16, Math.round((verifiedCustomBlurPct.width / 100) * vidW)),
      height: Math.max(12, Math.round((verifiedCustomBlurPct.height / 100) * vidH)),
    };
  }

  if (cfg.logo_enabled && cfg.logo_data) {
    const shortSide = Math.min(vidW, vidH);
    const maxSide = Math.max(48, Math.round(shortSide * 0.16));
    const box = cfg.logo_region_pct || DEFAULT_TEMPLATE_CONFIG.logo_region_pct;
    const rawW = Math.max(24, Math.round((box.width / 100) * vidW));
    const rawH = Math.max(24, Math.round((box.height / 100) * vidH));
    const logoAspect = Number(options.logoAspectRatio) > 0 ? Number(options.logoAspectRatio) : 1;
    let lw = Math.min(rawW, maxSide);
    let lh = Math.max(24, Math.round(lw / logoAspect));
    if (lh > maxSide) {
      lh = maxSide;
      lw = Math.max(24, Math.round(lh * logoAspect));
    }
    const marginX = Math.max(12, Math.round(vidW * 0.03));
    const marginY = Math.max(12, Math.round(vidH * 0.03));
    const lx = box.x >= 50 ? Math.max(0, vidW - lw - marginX) : Math.max(0, Math.round((box.x / 100) * vidW));
    let ly = box.y >= 60 ? Math.max(0, vidH - lh - marginY) : Math.max(0, Math.round((box.y / 100) * vidH));
    if (box.y >= 60 && cfg.subtitle_y_pct) {
      const minBelowSubY = Math.round(((cfg.subtitle_y_pct + 6) / 100) * vidH);
      ly = Math.max(0, Math.min(vidH - lh - marginY, Math.max(ly, minBelowSubY)));
    }
    payload.logo_mode = "custom";
    payload.logo_shape = cfg.logo_shape;
    payload.logo_data = cfg.logo_data;
    payload.logo_filename = cfg.logo_filename || "template_logo.png";
    payload.logo_x = lx;
    payload.logo_y = ly;
    payload.logo_width = lw;
    payload.logo_height = lh;
  } else {
    payload.logo_mode = "none";
  }

  return payload;
}
