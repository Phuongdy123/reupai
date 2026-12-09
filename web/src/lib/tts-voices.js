export const VOICE_PACKS_STORAGE_KEY = "reupai:installed-voice-packs";
export const BUILTIN_VOICE_PACK_LANGS = ["vi", "en", "zh", "ja", "ko", "th"];

export const TARGET_LANGUAGE_OPTIONS = [
  { value: "vi", code: "VN", label: "Tiếng Việt (Mặc định)", region: "core", builtin: true },
  { value: "en", code: "EN", label: "Tiếng Anh · English", region: "core", builtin: true },
  { value: "zh", code: "ZH", label: "Tiếng Trung · 中文", region: "asia", builtin: true },
  { value: "ja", code: "JA", label: "Tiếng Nhật · 日本語", region: "asia", builtin: true },
  { value: "ko", code: "KO", label: "Tiếng Hàn · 한국어", region: "asia", builtin: true },
  { value: "th", code: "TH", label: "Tiếng Thái · ไทย", region: "asia", builtin: true },
  { value: "id", code: "ID", label: "Tiếng Indonesia", region: "asia", builtin: false },
  { value: "ms", code: "MS", label: "Tiếng Malaysia · Melayu", region: "asia", builtin: false },
  { value: "fil", code: "PH", label: "Tiếng Philippines · Filipino", region: "asia", builtin: false },
  { value: "hi", code: "HI", label: "Tiếng Hindi · हिन्दी", region: "asia", builtin: false },
  { value: "km", code: "KM", label: "Tiếng Campuchia · ខ្មែរ", region: "asia", builtin: false },
  { value: "my", code: "MY", label: "Tiếng Myanmar · မြန်မာ", region: "asia", builtin: false },
  { value: "lo", code: "LO", label: "Tiếng Lào · ລາວ", region: "asia", builtin: false },
  { value: "fr", code: "FR", label: "Tiếng Pháp · Français", region: "global", builtin: false },
  { value: "es", code: "ES", label: "Tiếng Tây Ban Nha · Español", region: "global", builtin: false },
  { value: "de", code: "DE", label: "Tiếng Đức · Deutsch", region: "global", builtin: false },
  { value: "pt", code: "PT", label: "Tiếng Bồ Đào Nha · Português", region: "global", builtin: false },
  { value: "ru", code: "RU", label: "Tiếng Nga · Русский", region: "global", builtin: false },
  { value: "it", code: "IT", label: "Tiếng Ý · Italiano", region: "global", builtin: false },
  { value: "tr", code: "TR", label: "Tiếng Thổ Nhĩ Kỳ · Türkçe", region: "global", builtin: false },
  { value: "ar", code: "AR", label: "Tiếng Ả Rập · العربية", region: "global", builtin: false },
  { value: "pl", code: "PL", label: "Tiếng Ba Lan · Polski", region: "global", builtin: false },
  { value: "nl", code: "NL", label: "Tiếng Hà Lan · Nederlands", region: "global", builtin: false },
];

export const VIETNAMESE_TTS_VOICES = [
  { value: "auto", slug: "auto", label: "⚡ Tự động — Online (nhanh 3–5x) · Offline khi mất mạng" },
  { value: "Trúc Ly", slug: "truc_ly", label: "⭐ Trúc Ly — Nữ · Bắc · Tự nhiên (Offline)" },
  { value: "vi-VN-HoaiMyNeural", slug: "hoai_my", label: "⚡ Hoài My (Online) — Nữ · Nhanh gấp 3–5x" },
  { value: "hoai_my_tram", slug: "hoai_my_tram", label: "⚡ Hoài My Trầm (Online) — Nữ · Kể chuyện" },
  { value: "hoai_my_shorts", slug: "hoai_my_shorts", label: "⚡ Hoài My Shorts (Online) — Nữ · Nhanh & Tươi" },
  { value: "Hải Đăng", slug: "hai_dang", label: "⭐ Hải Đăng — Nam · Bắc · Tự nhiên" },
  { value: "Adam bựa", slug: "adam_bua", label: "⭐ Adam bựa — Nam · Bắc · Tự nhiên hài hước" },
  { value: "Thiện Minh", slug: "thien_minh", label: "⭐ Thiện Minh — Nam · Bắc · Kể chuyện" },
  { value: "Mai Anh", slug: "mai_anh", label: "⭐ Mai Anh — Nữ · Bắc · Tin tức" },
  { value: "Thùy Dung", slug: "thuy_dung", label: "⭐ Thùy Dung — Nữ · Nam · Tin tức" },
  { value: "Thiền Tâm Đức", slug: "thien_tam_duc", label: "⭐ Thiền Tâm Đức — Nam · Bắc · Kể chuyện" },
  { value: "Ngọc Huyền", slug: "ngoc_huyen", label: "⭐ Ngọc Huyền — Nữ · Bắc · Tự nhiên" },
  { value: "Quang Sơn", slug: "quang_son", label: "⭐ Quang Sơn — Nam · Trung · Tự nhiên" },
  { value: "Ngọc Trân", slug: "ngoc_tran", label: "⭐ Ngọc Trân — Nữ · Trung · Tự nhiên" },
  { value: "Minh Đức", slug: "minh_duc", label: "Minh Đức — Nam · Bắc · Tin tức" },
  { value: "Phạm Tuyên", slug: "pham_tuyen", label: "Phạm Tuyên — Nam · Bắc · Tự nhiên" },
  { value: "Thái Sơn", slug: "thai_son", label: "Thái Sơn — Nam · Nam · Kể chuyện" },
  { value: "Xuân Vĩnh", slug: "xuan_vinh", label: "Xuân Vĩnh — Nam · Bắc · Tự nhiên" },
  { value: "Thanh Bình", slug: "thanh_binh", label: "Thanh Bình — Nam · Bắc · Kể chuyện" },
  { value: "Ngọc Linh", slug: "ngoc_linh", label: "Ngọc Linh — Nữ · Bắc · Kể chuyện" },
  { value: "Đoan Trang", slug: "doan_trang", label: "Đoan Trang — Nữ · Bắc · Tự nhiên" },
  { value: "Thục Đoan", slug: "thuc_doan", label: "Thục Đoan — Nữ · Nam · Kể chuyện" },
  { value: "Minh Triết", slug: "minh_triet", label: "Minh Triết — Nam · Nam · Tin tức" },
  { value: "Mỹ Duyên", slug: "my_duyen", label: "Mỹ Duyên — Nữ · Nam · Đọc truyện" },
  { value: "Quỳnh Anh", slug: "quynh_anh", label: "Quỳnh Anh — Nữ · Bắc · Đọc truyện" },
  { value: "Đức Trí", slug: "duc_tri", label: "Đức Trí — Nam · Nam · Đọc truyện" },
  { value: "Kim Thanh", slug: "kim_thanh", label: "Kim Thanh — Nữ · Nam · Đọc truyện" },
  { value: "Adam", slug: "adam", label: "Adam — Nam · Nam · Tự nhiên" },
  { value: "Quốc Tuấn", slug: "quoc_tuan", label: "Quốc Tuấn — Nam · Bắc · Tự nhiên" },
];

export const ENGLISH_TTS_VOICES = [
  { value: "en-US-JennyNeural", lang: "en", label: "⭐ Jenny (US) — Female · Natural (Default English)" },
  { value: "en-US-GuyNeural", lang: "en", label: "⭐ Guy (US) — Male · Natural" },
  { value: "en-US-AriaNeural", lang: "en", label: "⭐ Aria (US) — Female · Expressive" },
  { value: "en-US-AndrewNeural", lang: "en", label: "⭐ Andrew (US) — Male · Warm Storytelling" },
  { value: "en-GB-SoniaNeural", lang: "en", label: "Sonia (UK) — Female · British" },
  { value: "en-GB-RyanNeural", lang: "en", label: "Ryan (UK) — Male · British" },
];

export const MULTILANG_TTS_VOICES = [
  { value: "zh-CN-XiaoxiaoNeural", lang: "zh", label: "⭐ Xiaoxiao (中文) — Nữ · Tự nhiên" },
  { value: "zh-CN-YunxiNeural", lang: "zh", label: "Yunxi (中文) — Nam · Tự nhiên" },
  { value: "zh-CN-XiaoyiNeural", lang: "zh", label: "Xiaoyi (中文) — Nữ · Kể chuyện" },
  { value: "zh-CN-YunjianNeural", lang: "zh", label: "Yunjian (中文) — Nam · Review phim" },
  { value: "ja-JP-NanamiNeural", lang: "ja", label: "⭐ Nanami (日本語) — Nữ · Tự nhiên" },
  { value: "ja-JP-KeitaNeural", lang: "ja", label: "Keita (日本語) — Nam · Tự nhiên" },
  { value: "ko-KR-SunHiNeural", lang: "ko", label: "⭐ SunHi (한국어) — Nữ · Tự nhiên" },
  { value: "ko-KR-InJoonNeural", lang: "ko", label: "InJoon (한국어) — Nam · Tự nhiên" },
  { value: "th-TH-PremwadeeNeural", lang: "th", label: "⭐ Premwadee (ไทย) — Nữ · Tự nhiên" },
  { value: "th-TH-NiwatNeural", lang: "th", label: "Niwat (ไทย) — Nam · Tự nhiên" },
  { value: "id-ID-GadisNeural", lang: "id", label: "⭐ Gadis (Indonesia) — Nữ · Tự nhiên" },
  { value: "id-ID-ArdiNeural", lang: "id", label: "Ardi (Indonesia) — Nam · Tự nhiên" },
  { value: "ms-MY-YasminNeural", lang: "ms", label: "⭐ Yasmin (Melayu) — Nữ · Tự nhiên" },
  { value: "ms-MY-OsmanNeural", lang: "ms", label: "Osman (Melayu) — Nam · Tự nhiên" },
  { value: "fil-PH-BlessicaNeural", lang: "fil", label: "⭐ Blessica (Filipino) — Nữ · Tự nhiên" },
  { value: "fil-PH-AngeloNeural", lang: "fil", label: "Angelo (Filipino) — Nam · Tự nhiên" },
  { value: "hi-IN-SwaraNeural", lang: "hi", label: "⭐ Swara (हिन्दी) — Nữ · Tự nhiên" },
  { value: "hi-IN-MadhurNeural", lang: "hi", label: "Madhur (हिन्दी) — Nam · Tự nhiên" },
  { value: "km-KH-SreymomNeural", lang: "km", label: "⭐ Sreymom (ខ្មែរ) — Nữ · Tự nhiên" },
  { value: "km-KH-PisethNeural", lang: "km", label: "Piseth (ខ្មែរ) — Nam · Tự nhiên" },
  { value: "my-MM-NilarNeural", lang: "my", label: "⭐ Nilar (မြန်မာ) — Nữ · Tự nhiên" },
  { value: "my-MM-ThihaNeural", lang: "my", label: "Thiha (မြန်မာ) — Nam · Tự nhiên" },
  { value: "lo-LA-KeomanyNeural", lang: "lo", label: "⭐ Keomany (ລາວ) — Nữ · Tự nhiên" },
  { value: "lo-LA-ChanthavongNeural", lang: "lo", label: "Chanthavong (ລາວ) — Nam · Tự nhiên" },
  { value: "fr-FR-DeniseNeural", lang: "fr", label: "⭐ Denise (Français) — Nữ · Tự nhiên" },
  { value: "fr-FR-HenriNeural", lang: "fr", label: "Henri (Français) — Nam · Tự nhiên" },
  { value: "es-ES-ElviraNeural", lang: "es", label: "⭐ Elvira (Español) — Nữ · Tự nhiên" },
  { value: "es-ES-AlvaroNeural", lang: "es", label: "Alvaro (Español) — Nam · Tự nhiên" },
  { value: "de-DE-KatjaNeural", lang: "de", label: "⭐ Katja (Deutsch) — Nữ · Tự nhiên" },
  { value: "de-DE-ConradNeural", lang: "de", label: "Conrad (Deutsch) — Nam · Tự nhiên" },
  { value: "pt-BR-FranciscaNeural", lang: "pt", label: "⭐ Francisca (Português) — Nữ · Tự nhiên" },
  { value: "pt-BR-AntonioNeural", lang: "pt", label: "Antonio (Português) — Nam · Tự nhiên" },
  { value: "ru-RU-SvetlanaNeural", lang: "ru", label: "⭐ Svetlana (Русский) — Nữ · Tự nhiên" },
  { value: "ru-RU-DmitryNeural", lang: "ru", label: "Dmitry (Русский) — Nam · Tự nhiên" },
  { value: "it-IT-ElsaNeural", lang: "it", label: "⭐ Elsa (Italiano) — Nữ · Tự nhiên" },
  { value: "it-IT-DiegoNeural", lang: "it", label: "Diego (Italiano) — Nam · Tự nhiên" },
  { value: "tr-TR-EmelNeural", lang: "tr", label: "⭐ Emel (Türkçe) — Nữ · Tự nhiên" },
  { value: "tr-TR-AhmetNeural", lang: "tr", label: "Ahmet (Türkçe) — Nam · Tự nhiên" },
  { value: "ar-SA-ZariyahNeural", lang: "ar", label: "⭐ Zariyah (العربية) — Nữ · Tự nhiên" },
  { value: "ar-SA-HamedNeural", lang: "ar", label: "Hamed (العربية) — Nam · Tự nhiên" },
  { value: "pl-PL-ZofiaNeural", lang: "pl", label: "⭐ Zofia (Polski) — Nữ · Tự nhiên" },
  { value: "pl-PL-MarekNeural", lang: "pl", label: "Marek (Polski) — Nam · Tự nhiên" },
  { value: "nl-NL-ColetteNeural", lang: "nl", label: "⭐ Colette (Nederlands) — Nữ · Tự nhiên" },
  { value: "nl-NL-MaartenNeural", lang: "nl", label: "Maarten (Nederlands) — Nam · Tự nhiên" },
];

export const ALL_TTS_VOICES = [
  ...VIETNAMESE_TTS_VOICES.map((v) => ({ ...v, lang: "vi" })),
  ...ENGLISH_TTS_VOICES,
  ...MULTILANG_TTS_VOICES,
];

export function voicesForTargetLanguage(targetLang = "vi") {
  const code = String(targetLang || "vi").trim().toLowerCase() || "vi";
  const matched = ALL_TTS_VOICES.filter((v) => v.lang === code);
  return matched.length ? matched : VIETNAMESE_TTS_VOICES.map((v) => ({ ...v, lang: "vi" }));
}

export function defaultVoiceForLanguage(targetLang = "vi") {
  const code = String(targetLang || "vi").trim().toLowerCase() || "vi";
  if (code === "vi") return "Trúc Ly";
  return voicesForTargetLanguage(targetLang)[0]?.value || "Trúc Ly";
}

export function isVoiceCompatibleWithLanguage(voice, targetLang = "vi") {
  const code = String(targetLang || "vi").trim().toLowerCase() || "vi";
  return voicesForTargetLanguage(code).some((v) => v.value === voice);
}

export function renderVoiceOptionsHtml(targetLang = "vi") {
  return voicesForTargetLanguage(targetLang)
    .map((v) => `<option value="${v.value}">${v.label}</option>`)
    .join("\n");
}

export function readInstalledVoicePacks(storage = typeof window !== "undefined" ? window.localStorage : null) {
  const installed = new Set(BUILTIN_VOICE_PACK_LANGS);
  if (storage) {
    try {
      const raw = storage.getItem(VOICE_PACKS_STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          const code = String(item || "").trim().toLowerCase();
          if (TARGET_LANGUAGE_OPTIONS.some((opt) => opt.value === code)) installed.add(code);
        }
      }
    } catch {}
  }
  return Array.from(installed);
}

export function installVoicePackLocal(storage = typeof window !== "undefined" ? window.localStorage : null, langCode = "vi") {
  const code = String(langCode || "").trim().toLowerCase();
  const current = new Set(readInstalledVoicePacks(storage));
  if (TARGET_LANGUAGE_OPTIONS.some((opt) => opt.value === code)) {
    current.add(code);
  }
  const list = Array.from(current);
  if (storage) {
    try {
      storage.setItem(VOICE_PACKS_STORAGE_KEY, JSON.stringify(list));
    } catch {}
  }
  return list;
}

export function renderInstalledTargetLanguageOptionsHtml(installedLangs = null, selectedLang = "vi") {
  const allowed = new Set(Array.isArray(installedLangs) && installedLangs.length ? installedLangs : readInstalledVoicePacks());
  const current = String(selectedLang || "vi").trim().toLowerCase();
  if (current) allowed.add(current);
  return TARGET_LANGUAGE_OPTIONS
    .filter((opt) => allowed.has(opt.value))
    .map((opt) => `<option value="${opt.value}"${opt.value === current ? " selected" : ""}>${opt.label}</option>`)
    .join("\n");
}

export const DEFAULT_PREVIEW_TEXT = "1 2 3, xin chào! Tôi là bình luận viên AI của bạn.";
const PREVIEW_TEXT_BY_LANG = {
  vi: DEFAULT_PREVIEW_TEXT,
  en: "1 2 3, hello! I am your AI voice narrator.",
  zh: "你好，我是你的 AI 配音解说员。",
  ja: "こんにちは、AIナレーターです。",
  ko: "안녕하세요, AI 내레이터입니다.",
  th: "สวัสดี ฉันคือผู้บรรยาย AI ของคุณ",
  id: "Halo, saya narator suara AI Anda.",
  ms: "Hai, saya pencerita suara AI anda.",
  fil: "Kumusta, ako ang iyong AI voice narrator.",
  hi: "नमस्ते, मैं आपका AI वॉयस नैरेटर हूँ।",
  km: "សួស្តី ខ្ញុំជាអ្នកអត្ថាធិប្បាយសំឡេង AI របស់អ្នក។",
  my: "မင်္ဂလာပါ၊ ကျွန်တော်က သင့်ရဲ့ AI အသံသရုပ်ဆောင်ပါ။",
  lo: "ສະບາຍດີ, ຂ້ອຍແມ່ນຜູ້ບັນຍາຍສຽງ AI ຂອງທ່ານ.",
  fr: "Bonjour, je suis votre narrateur vocal IA.",
  es: "Hola, soy tu narrador de voz con IA.",
  de: "Hallo, ich bin dein KI-Sprecher.",
  pt: "Olá, eu sou o seu narrador de voz por IA.",
  ru: "Привет, я ваш голосовой ИИ-диктор.",
  it: "Ciao, sono il tuo narratore vocale IA.",
  tr: "Merhaba, ben yapay zeka seslendirmeninizim.",
  ar: "مرحبًا، أنا الراوي الصوتي بالذكاء الاصطناعي.",
  pl: "Cześć, jestem twoim lektorem głosowym AI.",
  nl: "Hallo, ik ben jouw AI-stemverteller.",
};

let _activePreviewAudio = null;
let _activePreviewUrl = "";

export function stopVoicePreview() {
  if (_activePreviewAudio) {
    try {
      _activePreviewAudio.pause();
      _activePreviewAudio.currentTime = 0;
    } catch {}
    _activePreviewAudio = null;
  }
  if (_activePreviewUrl) {
    try { URL.revokeObjectURL(_activePreviewUrl); } catch {}
    _activePreviewUrl = "";
  }
}

export async function playVoicePreview(voice, { button = null, text = null, speed = 1.0, onError = null } = {}) {
  const previousHtml = button ? button.innerHTML : "";
  stopVoicePreview();
  if (button) {
    button.disabled = true;
    button.textContent = "Đang đọc…";
  }
  const playbackRate = Math.max(0.5, Math.min(2.0, Number(speed) || 1.0));
  try {
    const chosen = ALL_TTS_VOICES.find((v) => v.value === voice) || ALL_TTS_VOICES[0];
    const spokenText = text || PREVIEW_TEXT_BY_LANG[chosen.lang] || DEFAULT_PREVIEW_TEXT;
    if (chosen.lang === "vi" && spokenText === DEFAULT_PREVIEW_TEXT && chosen?.slug) {
      try {
        const staticAudio = new Audio(`/audio/voice-previews/${chosen.slug}.mp3`);
        staticAudio.playbackRate = playbackRate;
        _activePreviewAudio = staticAudio;
        staticAudio.onended = () => stopVoicePreview();
        staticAudio.onerror = () => stopVoicePreview();
        await staticAudio.play();
        return;
      } catch {
        // Static MP3 missing or blocked -> fall through seamlessly to Local Engine /api/tts/preview
        stopVoicePreview();
      }
    }
    const client = typeof window !== "undefined" ? window.reupEngineClient : null;
    if (!client || typeof client.request !== "function") {
      throw new Error("Hãy mở Local Engine để nghe thử giọng đọc này.");
    }
    const res = await client.request("/api/tts/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ voice: chosen.value, text: spokenText }),
    });
    if (!res.ok) {
      let detail = "";
      try {
        const errJson = await res.json();
        detail = errJson?.detail || "";
      } catch {}
      throw new Error(detail || "Không thể tạo âm thanh nghe thử.");
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    _activePreviewUrl = url;
    const audio = new Audio(url);
    audio.playbackRate = playbackRate;
    _activePreviewAudio = audio;
    audio.onended = () => stopVoicePreview();
    audio.onerror = () => stopVoicePreview();
    await audio.play();
  } catch (err) {
    const rawMsg = String(err?.message || "");
    const friendly = /no supported source|not allowed|failed to fetch|networkerror/i.test(rawMsg)
      ? "Chưa tải được mẫu giọng đọc. Vui lòng thử lại sau giây lát."
      : (rawMsg || "Chưa phát được âm thanh nghe thử.");
    onError?.(friendly);
  } finally {
    if (button) {
      button.disabled = false;
      button.innerHTML = previousHtml;
    }
  }
}
