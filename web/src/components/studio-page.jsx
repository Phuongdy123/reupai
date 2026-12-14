"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEngine } from "./engine-provider";
import { useYoutubeConnection } from "./youtube-connection";
import { Icon } from "./icon";
import { ACTIVE_JOBS, JOB_LABELS, Loading, ErrorMessage, Notice, VideoCover, PreviewDialog } from "./library-ui";
import { HookStudioDialog, MergeStudioDialog, ShortsHighlightsDialog, studioPost } from "./studio-media-tools";
import { DEFAULT_SHORTS_THEME } from "../lib/shorts-theme-defaults";
import { VIETNAMESE_TTS_VOICES, playVoicePreview } from "../lib/tts-voices";
import { prepareSourceInput, videoUrlForIdentity } from "../lib/source-url-input";
import { releaseBillingToken, reserveBillingToken } from "../lib/billing-reserve";
import { notifyQueueEnqueued } from "../lib/queue-events";
import { openCapCutManualEditor } from "../lib/capcut-events";

const OutputEditor = dynamic(() => import("./output-editor").then((m) => m.OutputEditor), { ssr: false });
const YoutubePublishDialog = dynamic(() => import("./youtube-publish-dialog").then((m) => m.YoutubePublishDialog), { ssr: false });
const SocialPublishDialog = dynamic(() => import("./social-publish-dialog").then((m) => m.SocialPublishDialog), { ssr: false });
const ShortsThemeDesigner = dynamic(() => import("./shorts-theme-designer").then((m) => m.ShortsThemeDesigner), { ssr: false });

function isDouyinLink(value) {
  return /(?:^|\.)?(?:douyin\.com|v\.douyin\.com|iesdouyin\.com)/i.test(String(value || ""));
}

function isDouyinAuthError(message) {
  return /\[?DOUYIN_LOGIN_REQUIRED\]?|douyin.*(?:đăng nhập|xác minh|captcha|cookie|login)|yêu cầu đăng nhập/i.test(String(message || ""));
}

function cleanStudioError(message) {
  return String(message || "").replace(/\[DOUYIN_LOGIN_REQUIRED\]\s*/gi, "").trim();
}

function douyinLoginTargetUrl(rawUrl) {
  const prepared = prepareSourceInput(rawUrl);
  return isDouyinLink(prepared) ? prepared : "https://www.douyin.com/";
}

function parseDurationSeconds(video) {
  if (Number.isFinite(Number(video?.duration_sec)) && Number(video.duration_sec) > 0) return Number(video.duration_sec);
  if (Number.isFinite(Number(video?.duration)) && Number(video.duration) > 0) return Number(video.duration);
  const text = String(video?.duration_text || video?.length || "").trim();
  if (!text) return 0;
  const parts = text.split(":").map((part) => Number(part));
  if (parts.some((n) => !Number.isFinite(n))) return 0;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return 0;
}

function formatDate(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleDateString("vi-VN");
}

function formatDuration(sec) {
  if (!sec || sec <= 0) return "—";
  const total = Math.round(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  return `${m}:${String(s).padStart(2, "0")}`;
}

const YOUTUBE_PROFILES = [
  {
    id: "yt_cinema",
    name: "Review Tổng Tài / Phim Full",
    tag: "ĂN TIỀN",
    desc: "Delogo nhanh · Chống Reused · Tách lời + Nhạc Lo-fi sạch",
    mode: "voiceover",
    voice: "Hải Đăng",
    ttsSpeed: 1.0,
    subtitleStyle: "cinema",
    originalVolume: 0.12,
    musicMood: "lofi",
    blurMode: "delogo",
    antiReuse: true,
    vocalSeparation: true,
    trimSilence: false,
    autoBlur: true,
    boostGpu: true,
    boostLevel: 75,
  },
  {
    id: "yt_story",
    name: "Hoạt Hình Tiên Hiệp / Series",
    tag: "SERIES",
    desc: "Giọng Trúc Ly 1.05x · Nhạc Epic sạch · Chuẩn ghép Full Bộ",
    mode: "voiceover",
    voice: "Trúc Ly",
    ttsSpeed: 1.05,
    subtitleStyle: "minimal",
    originalVolume: 0.12,
    musicMood: "epic",
    blurMode: "delogo",
    antiReuse: true,
    vocalSeparation: true,
    trimSilence: false,
    autoBlur: true,
    boostGpu: true,
    boostLevel: 75,
  },
  {
    id: "yt_knowledge",
    name: "Podcast / Kiến Thức Sạch",
    tag: "CLEAN",
    desc: "Cắt khoảng lặng tăng nhịp · Xóa Delogo nhanh · Nhạc Lo-fi",
    mode: "voiceover",
    voice: "Hải Đăng",
    ttsSpeed: 1.05,
    subtitleStyle: "minimal",
    originalVolume: 0.1,
    musicMood: "lofi",
    blurMode: "delogo",
    antiReuse: true,
    vocalSeparation: false,
    trimSilence: true,
    autoBlur: true,
    boostGpu: true,
    boostLevel: 50,
  },
  {
    id: "yt_sub_only",
    name: "Vietsub Chuẩn Gốc",
    tag: "PURE SUB",
    desc: "Giữ 100% âm thanh gốc · Phụ đề nét không lồng tiếng",
    mode: "subtitle",
    voice: "Trúc Ly",
    ttsSpeed: 1.0,
    subtitleStyle: "minimal",
    originalVolume: 1.0,
    musicMood: "",
    blurMode: "delogo",
    antiReuse: false,
    vocalSeparation: false,
    trimSilence: false,
    autoBlur: false,
    boostGpu: true,
    boostLevel: 50,
  },
];

const SHORTS_PROFILES = [
  {
    id: "sh_viral_hook",
    name: "Drama Cao Trào 45s",
    tag: "VIRAL",
    desc: "Nhịp 1.15x · Cắt khoảng lặng · Sub đậm + Chống Reused",
    mode: "voiceover",
    voice: "Trúc Ly",
    ttsSpeed: 1.15,
    subtitleStyle: "bold",
    originalVolume: 0.1,
    musicMood: "action",
    blurMode: "delogo",
    antiReuse: true,
    vocalSeparation: true,
    trimSilence: true,
    autoBlur: true,
    boostGpu: true,
    boostLevel: 75,
  },
  {
    id: "sh_tiktok_fast",
    name: "TikTok / Reels Nhanh 1.2x",
    tag: "1.20X",
    desc: "Hải Đăng 1.20x · Tách lời giữ nhịp · GPU Max 100%",
    mode: "voiceover",
    voice: "Hải Đăng",
    ttsSpeed: 1.2,
    subtitleStyle: "bold",
    originalVolume: 0.08,
    musicMood: "",
    blurMode: "delogo",
    antiReuse: true,
    vocalSeparation: true,
    trimSilence: true,
    autoBlur: true,
    boostGpu: true,
    boostLevel: 100,
  },
  {
    id: "sh_movie_recap",
    name: "Tóm Tắt Anime / Tiên Hiệp",
    tag: "RECAP",
    desc: "1.10x · Sub Neon nổi bật · Nhạc Epic không bản quyền",
    mode: "voiceover",
    voice: "Trúc Ly",
    ttsSpeed: 1.1,
    subtitleStyle: "neon",
    originalVolume: 0.12,
    musicMood: "epic",
    blurMode: "delogo",
    antiReuse: true,
    vocalSeparation: true,
    trimSilence: false,
    autoBlur: true,
    boostGpu: true,
    boostLevel: 75,
  },
  {
    id: "sh_sub_viral",
    name: "Shorts Sub Gốc Đậm",
    tag: "ORIGINAL",
    desc: "Chỉ Vietsub Box · Giữ nguyên âm thanh gốc viral",
    mode: "subtitle",
    voice: "Trúc Ly",
    ttsSpeed: 1.0,
    subtitleStyle: "box",
    originalVolume: 1.0,
    musicMood: "",
    blurMode: "delogo",
    antiReuse: false,
    vocalSeparation: false,
    trimSilence: false,
    autoBlur: false,
    boostGpu: true,
    boostLevel: 50,
  },
];

const PLATFORM_BADGE_MAP = {
  bilibili: { label: "Bilibili", bg: "#00aeec", color: "#041b26" },
  douyin: { label: "Douyin", bg: "#fe2c55", color: "#ffffff" },
  rednote: { label: "RedNote", bg: "#ff2442", color: "#ffffff" },
  youtube: { label: "YouTube", bg: "#ef4444", color: "#ffffff" },
};

function needsVietnameseTranslation(text) {
  return /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}]/u.test(String(text || ""));
}

function cleanHookSourceTitle(text) {
  return String(text || "")
    .replace(/【[^】]*】/g, " ")
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/[#@]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function buildSmartHook(video, isYoutube, translatedTitle = "") {
  const candidate = translatedTitle || video?.title_vi || video?.translated_title || cleanHookSourceTitle(video?.title) || "Video nổi bật";
  const raw = String(candidate).replace(/[#@]+/g, "").trim();
  const shortTitle = raw.length > 78 ? `${raw.slice(0, 75)}...` : raw;
  if (isYoutube) {
    return {
      hook: `[Vietsub + Thuyết Minh] ${shortTitle} | Bản Full Đầy Đủ`,
      tags: "#ReupAI #Vietsub #ThuyetMinh #ReviewPhim #YouTube16x9",
    };
  }
  return {
    hook: `Đừng lướt qua! ${shortTitle} (Xem hết 3s cuối 🔥)`,
    tags: "#Shorts #YouTubeShorts #TikTokViral #Reels #ReupAI",
  };
}

function detectOrientation(video) {
  const w = Number(video?.width || video?.video_width || 0);
  const h = Number(video?.height || video?.video_height || 0);
  if (w > 0 && h > 0) {
    if (h > w * 1.05) return "vertical";
    if (w > h * 1.05) return "horizontal";
    return "square";
  }
  const platform = String(video?.platform || "").toLowerCase();
  if (platform === "douyin") return "vertical";
  if (platform === "bilibili") return "horizontal";
  return "unknown";
}

function scoreVideoForStudio(video, studioMode) {
  const sec = parseDurationSeconds(video);
  const orient = detectOrientation(video);
  const views = Number(video?.play_count || video?.views || 0);
  let score = 0;
  const reasons = [];

  if (studioMode === "youtube") {
    if (orient === "horizontal") { score += 45; reasons.push("Khung ngang 16:9"); }
    else if (orient === "square") { score += 15; }
    else if (orient === "vertical") { score -= 25; }

    if (sec >= 180) { score += 40; reasons.push("Video dài 3p+"); }
    else if (sec >= 90) { score += 30; reasons.push("Đủ dài ≥ 90s"); }
    else if (sec >= 60) { score += 15; reasons.push("Từ 1 phút"); }
    else if (sec > 0) { score -= 20; }

    if (video?.series_key || video?.series_name) { score += 15; reasons.push("Có Series"); }
  } else {
    if (orient === "vertical") { score += 45; reasons.push("Khung dọc 9:16"); }
    else if (orient === "square") { score += 20; reasons.push("Dễ cắt dọc"); }
    else { score += 5; reasons.push("Chuyển 9:16"); }

    if (sec > 0 && sec <= 60) { score += 45; reasons.push("Chuẩn ≤ 60s"); }
    else if (sec > 60 && sec <= 90) { score += 30; reasons.push("Ngắn ≤ 90s"); }
    else if (sec > 90 && sec <= 180) { score += 12; reasons.push("Cắt đoạn ngắn"); }
    else if (sec > 180) { score -= 15; }
  }

  if (views >= 100000) score += 12;
  else if (views >= 10000) score += 6;

  return { score, sec, orient, views, reasons };
}

function formatViews(views) {
  const num = Number(views || 0);
  if (!num) return "—";
  if (num >= 1000000) return `${(num / 1000000).toFixed(1)}M`;
  if (num >= 1000) return `${(num / 1000).toFixed(1)}N`;
  return String(num);
}

export function StudioPage({ mode = "youtube" }) {
  const router = useRouter();
  const isYoutube = mode === "youtube";
  const { client, status: engineStatus } = useEngine();
  const youtube = useYoutubeConnection();

  const [sources, setSources] = useState([]);
  const [selectedSourceId, setSelectedSourceId] = useState("all");
  const [sourceUrl, setSourceUrl] = useState("");
  const [videos, setVideos] = useState([]);
  const [jobsByVideo, setJobsByVideo] = useState({});
  const [outputs, setOutputs] = useState([]);
  const [musicPresets, setMusicPresets] = useState([]);
  const [musicMood, setMusicMood] = useState("");
  const [musicVolume, setMusicVolume] = useState(0.25);
  const [voiceVolume, setVoiceVolume] = useState(1);
  const [musicPreview, setMusicPreview] = useState(null);
  const [musicPreviewBusy, setMusicPreviewBusy] = useState(false);
  const [customVoices, setCustomVoices] = useState([]);
  const [customVoiceCount, setCustomVoiceCount] = useState(null);
  const [studioQueue, setStudioQueue] = useState(null);
  const [queueAllowed, setQueueAllowed] = useState(false);
  const [scheduleTime, setScheduleTime] = useState("");
  const [sleepWhenDone, setSleepWhenDone] = useState(false);
  const [loading, setLoading] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);

  // Filters
  const [fitFilter, setFitFilter] = useState(isYoutube ? "youtube_fit" : "shorts_fit");
  const [orientFilter, setOrientFilter] = useState("all");
  const [sortBy, setSortBy] = useState("score");
  const [query, setQuery] = useState("");

  // Streamlined Pro Studio Preset
  const profiles = isYoutube ? YOUTUBE_PROFILES : SHORTS_PROFILES;
  const [activeProfileId, setActiveProfileId] = useState(isYoutube ? "yt_cinema" : "sh_viral_hook");
  const [processMode, setProcessMode] = useState("voiceover");
  const [voiceName, setVoiceName] = useState(isYoutube ? "Hải Đăng" : "Trúc Ly");
  const [ttsSpeed, setTtsSpeed] = useState(isYoutube ? 1.0 : 1.15);
  const [subtitleStyle, setSubtitleStyle] = useState(isYoutube ? "cinema" : "bold");
  const [originalVolume, setOriginalVolume] = useState(0.12);
  const [blurMode, setBlurMode] = useState("delogo");
  const [cleanVideoAi, setCleanVideoAi] = useState(false);
  const [antiReuse, setAntiReuse] = useState(true);
  const [vocalSeparation, setVocalSeparation] = useState(true);
  const [trimSilence, setTrimSilence] = useState(!isYoutube);
  const [autoBrandBlur, setAutoBrandBlur] = useState(true);
  const [boostGpu, setBoostGpu] = useState(true);
  const [boostLevel, setBoostLevel] = useState(75);
  const [socialPublishing, setSocialPublishing] = useState(null);
  const [submittingIds, setSubmittingIds] = useState({});
  const [selectedIds, setSelectedIds] = useState(() => new Set());
  const [batchSubmitting, setBatchSubmitting] = useState(false);
  const [hookPreviewId, setHookPreviewId] = useState(null);
  const [translatedTitles, setTranslatedTitles] = useState({});
  const [translatingHookId, setTranslatingHookId] = useState(null);
  const [copiedHookId, setCopiedHookId] = useState(null);
  const [douyinAuthNeeded, setDouyinAuthNeeded] = useState(false);
  const [douyinCookieOpen, setDouyinCookieOpen] = useState(false);
  const [douyinCookieText, setDouyinCookieText] = useState("");
  const [douyinBusy, setDouyinBusy] = useState(false);

  const toggleSmartHook = async (video) => {
    const id = video?.video_id || video?.platform_video_id;
    if (!id) return;
    if (hookPreviewId === id) {
      setHookPreviewId(null);
      return;
    }
    setHookPreviewId(id);
    const cleaned = cleanHookSourceTitle(video?.title) || String(video?.title || "").trim();
    if (!cleaned || !needsVietnameseTranslation(cleaned) || translatedTitles[id] || video?.title_vi || video?.translated_title) {
      return;
    }
    setTranslatingHookId(id);
    try {
      const res = await client.json("/api/preview/subtitle-translation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          source_language: "auto",
          lines: [{ id: 1, text: cleaned.slice(0, 900) }],
        }),
      });
      const vi = String(res?.translations?.[0]?.text || "").replace(/[#@]+/g, "").trim();
      if (vi) {
        setTranslatedTitles((prev) => ({ ...prev, [id]: vi }));
      }
    } catch (err) {
      setError(err?.message || "Chưa dịch được tiêu đề để tạo Hook tiếng Việt.");
    } finally {
      setTranslatingHookId((cur) => (cur === id ? null : cur));
    }
  };

  useEffect(() => {
    try {
      const saved = localStorage.getItem("reupai:boost-gpu");
      if (saved !== null) setBoostGpu(saved === "1");
    } catch {}
  }, []);

  const applyProfile = (profile) => {
    setActiveProfileId(profile.id);
    setProcessMode(profile.mode);
    setVoiceName(profile.voice);
    setTtsSpeed(profile.ttsSpeed);
    setSubtitleStyle(profile.subtitleStyle);
    setOriginalVolume(profile.originalVolume);
    setMusicMood(profile.musicMood ?? "");
    setBlurMode(profile.blurMode || "inpaint");
    setAntiReuse(Boolean(profile.antiReuse));
    setVocalSeparation(Boolean(profile.vocalSeparation));
    setTrimSilence(Boolean(profile.trimSilence));
    setAutoBrandBlur(profile.autoBlur);
    setBoostGpu(profile.boostGpu);
    if (profile.boostLevel !== undefined) setBoostLevel(profile.boostLevel);
    try {
      localStorage.setItem("reupai:boost-gpu", profile.boostGpu ? "1" : "0");
    } catch {}
    setNotice(`Đã kích hoạt cấu hình Pro "${profile.name}".`);
  };

  // Modals & Live Task Progress Box (matches Nguồn video)
  const [preview, setPreview] = useState(null);
  const [editor, setEditor] = useState(null);
  const [publishing, setPublishing] = useState(null);
  const [mediaTool, setMediaTool] = useState(null);
  const [taskPopup, setTaskPopup] = useState(null);
  const [hotPanelOpen, setHotPanelOpen] = useState(true);
  const [hotSource, setHotSource] = useState("cn");
  const [hotSort, setHotSort] = useState("newest");
  const [hotSearching, setHotSearching] = useState(false);
  const [hotLoadingMore, setHotLoadingMore] = useState(false);
  const [hotPage, setHotPage] = useState(1);
  const [hotHasMore, setHotHasMore] = useState(false);
  const [hotTranslatedQuery, setHotTranslatedQuery] = useState("");
  const hotLastPayloadRef = useRef(null);
  const hotSeenIdsRef = useRef(new Set());
  const [shortsTheme, setShortsTheme] = useState(DEFAULT_SHORTS_THEME);
  const listSectionRef = useRef(null);
  const pollRef = useRef(null);

  const scrollToVideoList = useCallback(() => {
    window.requestAnimationFrame(() => {
      window.setTimeout(() => {
        listSectionRef.current?.scrollIntoView({
          behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
          block: "start",
        });
      }, 60);
    });
  }, []);

  const selectFitFilter = (nextFilter) => {
    setFitFilter(nextFilter);
    scrollToVideoList();
  };

  const openTaskProgressBox = (video, id, modeValue = processMode, jobSnapshot = null) => {
    const pct = Math.max(0, Math.min(100, Math.round(Number(jobSnapshot?.percent ?? jobSnapshot?.progress ?? 0))));
    const st = String(jobSnapshot?.status || jobSnapshot?.state || "queued").toLowerCase();
    setTaskPopup({
      id,
      video,
      title: video?.title || jobSnapshot?.title || id,
      mode: modeValue,
      status: st,
      stage: jobSnapshot?.stage || "queued",
      percent: pct,
      message: jobSnapshot?.message || jobSnapshot?.error_message || "Đang khởi tạo tác vụ xử lý…",
      minimized: false,
    });
  };

  const stopStudioJob = async (id, modeValue = processMode) => {
    if (!client || !id) return;
    try {
      await client.json(`/api/jobs/${encodeURIComponent(id)}/stop?channel=default&mode=${encodeURIComponent(modeValue)}`, {
        method: "POST",
      });
      setTaskPopup((prev) => (prev && prev.id === id ? { ...prev, status: "stopping", message: "Đang yêu cầu dừng xử lý…" } : prev));
      setNotice("Đã gửi yêu cầu dừng xử lý video.");
    } catch (err) {
      setError(err?.message || "Không dừng được tiến trình xử lý.");
    }
  };

  const loadJobs = useCallback(async () => {
    try {
      const [data, outputData, queueData] = await Promise.all([
        client.json("/api/jobs"),
        client.json("/api/library/outputs").catch(() => null),
        client.json("/api/desktop/queue").catch(() => null),
      ]);
      const rawJobs = data?.jobs || data?.items || [];
      const activeToPoll = rawJobs
        .filter((j) => ACTIVE_JOBS.has(j?.state || j?.status))
        .slice(0, 6);
      const details = await Promise.all(
        activeToPoll.map(async (j) => {
          const jid = j?.video_id || j?.platform_video_id;
          const jmode = j?.mode || "voiceover";
          if (!jid) return null;
          try {
            const st = await client.json(`/api/jobs/${encodeURIComponent(jid)}?channel=default&mode=${encodeURIComponent(jmode)}`, { cache: "no-store" });
            return { jid, st };
          } catch {
            return null;
          }
        })
      );
      const detailMap = {};
      for (const item of details) {
        if (item?.jid && item?.st) detailMap[item.jid] = item.st;
      }
      const map = {};
      for (const job of rawJobs) {
        const jid = job?.video_id || job?.platform_video_id;
        if (!jid) continue;
        const live = detailMap[jid];
        map[jid] = live
          ? {
            ...job,
            video_id: jid,
            status: live.status || job.status,
            stage: live.stage || job.stage,
            progress: live.percent ?? live.progress ?? job.progress,
            percent: live.percent ?? job.progress,
            message: live.message || job.error_message,
          }
          : { ...job, video_id: jid };
      }
      setJobsByVideo(map);
      if (outputData) setOutputs(outputData.outputs || []);
      if (queueData) setStudioQueue(queueData);
    } catch {
      // Ignore transient polling failures.
    }
  }, [client]);

  useEffect(() => {
    if (engineStatus !== "connected") return undefined;
    let live = true;
    client.json("/api/music/presets").then((data) => {
      if (live) setMusicPresets(data.presets || []);
    }).catch(() => {});
    client.json("/api/voices/custom").then((data) => {
      if (!live) return;
      const list = Array.isArray(data.voices) ? data.voices : [];
      setCustomVoices(list);
      setCustomVoiceCount(list.length);
    }).catch(() => {});
    // The 0.2.74 queue worker does not claim quota reservations. Enable direct
    // queue submission only when the published ledger explicitly disables quota.
    if (["reupai.cloud", "www.reupai.cloud"].includes(window.location.hostname)) {
      fetch("/api/billing/config", { cache: "no-store" })
        .then(async (response) => response.ok && (await response.json()).enabled === false)
        .then((allowed) => { if (live) setQueueAllowed(allowed); })
        .catch(() => {});
    }
    return () => { live = false; };
  }, [client, engineStatus, isYoutube]);

  async function previewMusic() {
    if (!musicMood) return;
    setMusicPreviewBusy(true);
    setError(null);
    try {
      const url = await client.mediaUrl(`/api/music/preset/${encodeURIComponent(musicMood)}`, { refresh: true });
      setMusicPreview({ mood: musicMood, url });
    } catch (err) {
      setError(err.message || "Không nghe thử được nhạc nền.");
    } finally {
      setMusicPreviewBusy(false);
    }
  }

  const loadInitial = useCallback(async () => {
    if (engineStatus !== "connected") return;
    setLoading(true);
    setError(null);
    try {
      const [sourcesRes, videosRes] = await Promise.all([
        client.json("/api/library/sources"),
        client.json("/api/library/videos?limit=500"),
      ]);
      setSources(sourcesRes?.sources || sourcesRes?.items || []);
      let seeded = false;
      try {
        const rawSeed = window.sessionStorage.getItem("reupai:studio-seed");
        if (rawSeed) {
          window.sessionStorage.removeItem("reupai:studio-seed");
          const parsedSeed = JSON.parse(rawSeed);
          if (Array.isArray(parsedSeed?.videos) && parsedSeed.videos.length > 0) {
            setVideos(parsedSeed.videos);
            setFitFilter("all");
            setNotice(`Đã nhận ${parsedSeed.videos.length} video từ Khám phá sang ${isYoutube ? "YouTube Studio" : "Shorts Studio"}.`);
            seeded = true;
          } else if (parsedSeed?.url) {
            setSourceUrl(String(parsedSeed.url));
          }
        }
      } catch {}
      if (!seeded) {
        setVideos(videosRes?.videos || videosRes?.items || []);
      }
      await loadJobs();
    } catch (err) {
      setError(err.message || "Không thể tải dữ liệu nguồn từ Local Engine.");
    } finally {
      setLoading(false);
    }
  }, [client, engineStatus, isYoutube, loadJobs]);

  useEffect(() => {
    loadInitial();
  }, [loadInitial]);

  useEffect(() => {
    if (!taskPopup || engineStatus !== "connected") return undefined;
    const stLower = String(taskPopup.status || "").toLowerCase();
    if (!["queued", "processing", "running", "stopping"].includes(stLower)) return undefined;
    let active = true;
    const pollOne = async () => {
      try {
        const st = await client.json(
          `/api/jobs/${encodeURIComponent(taskPopup.id)}?channel=default&mode=${encodeURIComponent(taskPopup.mode)}`,
          { cache: "no-store" }
        );
        if (!active || !st) return;
        const nextStatus = String(st.status || "processing").toLowerCase();
        const nextPct = nextStatus === "completed" || nextStatus === "done"
          ? 100
          : Math.max(0, Math.min(100, Math.round(Number(st.percent ?? st.progress ?? 0))));
        const nextMsg = st.message || st.stage || JOB_LABELS[nextStatus] || "Đang xử lý video…";
        let readyVideoUrl = "";
        if (nextStatus === "completed" || nextStatus === "done") {
          try {
            const streamPath = `/api/stream/${encodeURIComponent(taskPopup.id)}?channel=${encodeURIComponent(taskPopup.channel || "default")}&mode=${encodeURIComponent(taskPopup.mode || "voiceover")}`;
            readyVideoUrl = await client.mediaUrl(streamPath, { refresh: true });
          } catch {}
        }
        if (!active) return;
        setTaskPopup((prev) => (prev && prev.id === taskPopup.id
          ? {
              ...prev,
              status: nextStatus,
              stage: st.stage || prev.stage,
              percent: nextPct,
              message: nextMsg,
              videoUrl: readyVideoUrl || prev.videoUrl || "",
            }
          : prev));
        setJobsByVideo((prev) => ({
          ...prev,
          [taskPopup.id]: {
            ...(prev[taskPopup.id] || {}),
            video_id: taskPopup.id,
            mode: taskPopup.mode,
            status: nextStatus,
            stage: st.stage,
            progress: nextPct,
            percent: nextPct,
            message: nextMsg,
          },
        }));
        if (["completed", "done", "failed", "error", "stopped"].includes(nextStatus)) {
          void loadJobs();
        }
      } catch {}
    };
    void pollOne();
    const timer = window.setInterval(pollOne, 1200);
    return () => { active = false; window.clearInterval(timer); };
  }, [client, engineStatus, loadJobs, taskPopup?.id, taskPopup?.mode, taskPopup?.status]);

  useEffect(() => {
    if (engineStatus !== "connected") return undefined;
    const hasActive = Object.values(jobsByVideo).some((job) => ACTIVE_JOBS.has(job?.state || job?.status));
    pollRef.current = window.setInterval(loadJobs, hasActive ? 2500 : 10000);
    return () => window.clearInterval(pollRef.current);
  }, [engineStatus, jobsByVideo, loadJobs]);

  const fetchSourceVideos = useCallback(async (rawUrl, refresh = false) => {
    const cleanUrl = prepareSourceInput(rawUrl);
    if (!cleanUrl) throw new Error("Hãy dán link kênh Bilibili hoặc Douyin để quét lọc.");

    const firstPage = await client.json("/api/videos", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url: cleanUrl,
        limit: 10,
        refresh: Boolean(refresh),
      }),
    });

    const collected = [];
    const seen = new Set();
    const pushItems = (items) => {
      for (const item of items || []) {
        const key = item?.video_id || item?.platform_video_id;
        if (!key || seen.has(key)) continue;
        seen.add(key);
        collected.push(item);
      }
    };

    pushItems(firstPage?.videos || firstPage?.items || []);
    let hasMore = Boolean(firstPage?.has_more);

    for (let page = 2; page <= 3 && hasMore && collected.length >= 10; page += 1) {
      try {
        const nextRes = await client.json("/api/videos/page", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url: cleanUrl, page, limit: 10 }),
        });
        const nextItems = nextRes?.videos || nextRes?.items || [];
        if (!nextItems.length) break;
        pushItems(nextItems);
        hasMore = Boolean(nextRes?.has_more);
      } catch {
        break;
      }
    }

    return collected;
  }, [client]);

  const handleSelectSource = async (value) => {
    setSelectedSourceId(value);
    setError(null);
    setNotice(null);
    setDouyinAuthNeeded(false);
    if (value === "all") {
      setLoading(true);
      try {
        const res = await client.json("/api/library/videos?limit=500");
        setVideos(res?.videos || res?.items || []);
        scrollToVideoList();
      } catch (err) {
        setError(err.message);
      } finally {
        setLoading(false);
      }
      return;
    }
    const found = sources.find((s) => String(s.id) === String(value));
    if (!found) return;
    setSourceUrl(found.profile_url || "");
    setScanning(true);
    try {
      const list = await fetchSourceVideos(found.profile_url, false);
      setVideos(list);
      scrollToVideoList();
    } catch (err) {
      const msg = err?.message || "Không thể đọc video từ nguồn đã chọn.";
      setError(cleanStudioError(msg));
      if (isDouyinAuthError(msg) || isDouyinLink(found.profile_url)) {
        setDouyinAuthNeeded(true);
      }
    } finally {
      setScanning(false);
    }
  };

  const scanCurrentUrl = async (targetRaw = sourceUrl, refresh = true) => {
    const url = String(targetRaw || "").trim();
    if (!url) { setError("Hãy dán link kênh Bilibili hoặc Douyin để quét lọc."); return; }
    setScanning(true);
    setError(null);
    setNotice(null);
    setDouyinAuthNeeded(false);
    try {
      const list = await fetchSourceVideos(url, refresh);
      setVideos(list);
      setNotice(`Đã quét ${list.length} video từ nguồn và tự động chấm điểm phù hợp cho ${isYoutube ? "YouTube Ngang" : "Shorts 9:16"}.`);
      scrollToVideoList();
    } catch (err) {
      const msg = err?.message || "Không thể quét nguồn này.";
      setError(cleanStudioError(msg));
      if (isDouyinAuthError(msg)) {
        setDouyinAuthNeeded(true);
      }
    } finally {
      setScanning(false);
    }
  };

  const searchHotInStudio = useCallback(async (rawKeyword, opts = {}) => {
    const kw = String(rawKeyword ?? sourceUrl ?? "").trim();
    if (!kw) {
      setError("Hãy nhập từ khóa (vd: tổng tài, hoạt hình tiên hiệp, review phim) hoặc bấm 1 chủ đề hot bên dưới.");
      return;
    }
    const targetSource = opts.source ?? hotSource;
    const targetSort = opts.sort ?? hotSort;
    setSourceUrl(kw);
    setHotSearching(true);
    setHotLoadingMore(false);
    setHotPage(1);
    setHotHasMore(false);
    setError(null);
    setNotice(null);
    setDouyinAuthNeeded(false);
    const payload = {
      source: targetSource,
      query: kw,
      cn_platforms: ["bilibili", "douyin", "rednote"],
      prefer_series: isYoutube,
      search_lang: "vi",
      sort: targetSort,
      limit: 48,
    };
    hotLastPayloadRef.current = payload;
    try {
      const data = await client.json("/api/discovery/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...payload, page: 1 }),
      });
      const rawVids = Array.isArray(data?.videos) ? data.videos : [];
      const mapped = rawVids.map((v) => ({
        ...v,
        video_id: v.video_id,
        platform_video_id: v.video_id,
        title: v.title || v.video_id,
        url: v.url || "",
        channel: v.channel || v.platform_label || targetSource,
        platform: v.platform || targetSource,
        cover_path: v.cover_path || "",
        thumbnail: v.thumbnail || "",
        duration: Number(v.duration || 0),
        views: Number(v.view_count || v.views || 0),
        play_count: Number(v.view_count || v.play_count || 0),
        like_count: Number(v.like_count || 0),
        upload_date: v.upload_date || "",
        series_name: v.is_series ? (v.channel || kw) : "",
      }));
      hotSeenIdsRef.current = new Set(mapped.map((item) => item.video_id).filter(Boolean));
      setVideos(mapped);
      setFitFilter("all");
      setHotTranslatedQuery(data?.translated_query || "");
      setHotPage(Number(data?.page || 1));
      setHotHasMore(Boolean(data?.has_more ?? (mapped.length >= 12)));
      const sortLabel = { newest: "Mới nhất", likes: "Nhiều tim", hot: "Hot nhất", views: "Nhiều view", comments: "Nhiều tương tác" }[targetSort] || targetSort;
      setNotice(`Đã tìm thấy ${mapped.length} video hot (${sortLabel}) cho “${kw}”${data?.translated_query ? ` → “${data.translated_query}”` : ""}. Bấm xử lý ngay bên dưới!`);
      scrollToVideoList();
    } catch (err) {
      setError(cleanStudioError(err?.message || "Không tìm được nguồn video hot."));
    } finally {
      setHotSearching(false);
    }
  }, [client, hotSort, hotSource, isYoutube, scrollToVideoList, sourceUrl]);

  const loadMoreHotSources = useCallback(async () => {
    if (!client || hotSearching || hotLoadingMore || !hotHasMore || !hotLastPayloadRef.current) return;
    setHotLoadingMore(true);
    setError(null);
    const payload = hotLastPayloadRef.current;
    const nextPage = hotPage + 1;
    try {
      const data = await client.json("/api/discovery/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...payload, page: nextPage }),
      });
      const rawVids = Array.isArray(data?.videos) ? data.videos : [];
      const mapped = rawVids.map((v) => ({
        ...v,
        video_id: v.video_id,
        platform_video_id: v.video_id,
        title: v.title || v.video_id,
        url: v.url || "",
        channel: v.channel || v.platform_label || payload.source,
        platform: v.platform || payload.source,
        cover_path: v.cover_path || "",
        thumbnail: v.thumbnail || "",
        duration: Number(v.duration || 0),
        views: Number(v.view_count || v.views || 0),
        play_count: Number(v.view_count || v.play_count || 0),
        like_count: Number(v.like_count || 0),
        upload_date: v.upload_date || "",
        series_name: v.is_series ? (v.channel || payload.query) : "",
      }));
      const seen = hotSeenIdsRef.current;
      const extra = mapped.filter((item) => item.video_id && !seen.has(item.video_id));
      extra.forEach((item) => seen.add(item.video_id));
      const addedCount = extra.length;
      if (addedCount > 0) {
        setVideos((prev) => {
          const prevIds = new Set((prev || []).map((item) => item.video_id));
          const uniqueExtra = extra.filter((item) => !prevIds.has(item.video_id));
          return uniqueExtra.length ? [...(prev || []), ...uniqueExtra] : prev;
        });
      }
      setHotPage(Number(data?.page || nextPage));
      const stillMore = Boolean(data?.has_more ?? (mapped.length >= 12)) && addedCount > 0;
      setHotHasMore(stillMore);
      setNotice(
        addedCount > 0
          ? `Đã tải thêm ${addedCount} video hot (Trang ${nextPage} · tổng ${seen.size} video).`
          : "Đã hiển thị hết video hot tìm được cho từ khóa này.",
      );
    } catch (err) {
      setError(cleanStudioError(err?.message || "Không tải thêm được nguồn video hot."));
    } finally {
      setHotLoadingMore(false);
    }
  }, [client, hotHasMore, hotLoadingMore, hotPage, hotSearching]);

  const handleScanUrl = async (event) => {
    event?.preventDefault();
    const raw = String(sourceUrl || "").trim();
    if (!raw) {
      setError("Hãy nhập từ khóa tìm video hot hoặc dán link kênh Bilibili / Douyin.");
      return;
    }
    const looksLikeUrl = /^https?:\/\//i.test(raw) || /(bilibili\.com|douyin\.com|v\.douyin|youtube\.com|youtu\.be|tiktok\.com|xiaohongshu\.com|xhslink\.com)/i.test(raw);
    if (looksLikeUrl) {
      await scanCurrentUrl(raw, true);
    } else {
      await searchHotInStudio(raw);
    }
  };

  const openDouyinNewTab = () => {
    const target = douyinLoginTargetUrl(sourceUrl);
    window.open(target, "_blank", "noopener,noreferrer");
    setDouyinAuthNeeded(true);
    setNotice("Đã mở Douyin ở tab mới trong trình duyệt hiện tại. Sau khi đăng nhập / xác minh xong, bấm \"Thử quét lại\" (hoặc dán Cookie nếu cần).");
  };

  const handleSaveDouyinCookies = async () => {
    const raw = douyinCookieText.trim();
    if (!raw) { setError("Hãy dán chuỗi Cookie Douyin (hoặc copy(document.cookie)) trước."); return; }
    setDouyinBusy(true);
    setError(null);
    try {
      const res = await client.json("/api/douyin/cookies", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cookies: raw }),
      });
      setDouyinCookieOpen(false);
      setDouyinCookieText("");
      setDouyinAuthNeeded(false);
      setNotice(`Đã lưu ${res?.count || 0} cookie Douyin. Đang quét lại nguồn…`);
      if (sourceUrl.trim()) await scanCurrentUrl(sourceUrl, true);
    } catch (err) {
      setError(err?.message || "Không lưu được cookie Douyin.");
    } finally {
      setDouyinBusy(false);
    }
  };

  const handleEngineDouyinLogin = async () => {
    setDouyinBusy(true);
    setError(null);
    setNotice("Đang mở cửa sổ đăng nhập Douyin của Local Engine… Hãy đăng nhập/xác minh xong trên cửa sổ đó.");
    try {
      await client.json("/api/douyin/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: douyinLoginTargetUrl(sourceUrl) }),
      });
      setDouyinAuthNeeded(false);
      setNotice("Đã đồng bộ phiên đăng nhập Douyin. Đang quét lại nguồn…");
      if (sourceUrl.trim()) await scanCurrentUrl(sourceUrl, true);
    } catch (err) {
      setError(err?.message || "Không hoàn tất đăng nhập Douyin trên Local Engine.");
    } finally {
      setDouyinBusy(false);
    }
  };

  const outputsByVideo = useMemo(() => {
    const byVideo = new Map();
    for (const output of outputs) {
      if (!output.video_id || !output.file_path || !["subtitle", "voiceover"].includes(output.mode)) continue;
      const modes = byVideo.get(output.video_id) || new Map();
      if (!modes.has(output.mode)) modes.set(output.mode, output);
      byVideo.set(output.video_id, modes);
    }
    return byVideo;
  }, [outputs]);

  const candidates = useMemo(() => {
    const q = query.trim().toLocaleLowerCase();
    const sourceVideos = fitFilter === "outputs"
      ? Array.from(outputsByVideo, ([id, modes]) => ({
        ...(modes.get("voiceover") || modes.get("subtitle")),
        ...videos.find((video) => (video.video_id || video.platform_video_id) === id),
      }))
      : videos;
    const enriched = sourceVideos
      .map((video) => ({ video, meta: scoreVideoForStudio(video, mode) }))
      .filter(({ video, meta }) => {
        if (q && !`${video.title || ""} ${video.video_id || ""}`.toLocaleLowerCase().includes(q)) return false;
        if (orientFilter !== "all" && meta.orient !== orientFilter) return false;
        if (isYoutube) {
          if (fitFilter === "youtube_fit") return meta.sec === 0 || meta.sec >= 60;
          if (fitFilter === "long_3m") return meta.sec >= 180;
          if (fitFilter === "series") return Boolean(video.series_key || video.series_name);
        } else {
          if (fitFilter === "shorts_fit") return meta.sec === 0 || meta.sec <= 95;
          if (fitFilter === "quick_60") return meta.sec > 0 && meta.sec <= 60;
          if (fitFilter === "vertical_only") return meta.orient === "vertical";
        }
        return true;
      });

    enriched.sort((a, b) => {
      if (sortBy === "views") return b.meta.views - a.meta.views;
      if (sortBy === "duration") return isYoutube ? b.meta.sec - a.meta.sec : (a.meta.sec || 9999) - (b.meta.sec || 9999);
      if (sortBy === "score") return b.meta.score - a.meta.score || b.meta.views - a.meta.views;
      return 0;
    });
    return enriched;
  }, [fitFilter, isYoutube, mode, orientFilter, outputsByVideo, query, sortBy, videos]);

  const selectedVideos = candidates.slice(0, 60).map(({ video }) => video)
    .filter((video) => selectedIds.has(video.video_id || video.platform_video_id));
  const selectedCount = selectedVideos.length;
  const selectedEpisodes = selectedVideos.map((video) => {
    const videoId = video.video_id || video.platform_video_id;
    return { title: video.title || videoId, videoId, series_name: video.series_name, episode_number: video.episode_number, outputs: outputsByVideo.get(videoId) };
  });
  const mergeModes = ["voiceover", "subtitle"].filter((value) => selectedEpisodes.every((episode) => episode.outputs?.has(value)));
  const canMerge = selectedCount >= 2 && selectedCount <= 10 && mergeModes.length > 0;
  const useStudioQueue = queueAllowed && Boolean(studioQueue);

  const medianViews = useMemo(() => {
    const nums = videos
      .map((v) => Number(v?.play_count || v?.views || 0))
      .filter((n) => n > 0)
      .sort((a, b) => a - b);
    if (!nums.length) return 0;
    const mid = Math.floor(nums.length / 2);
    return nums.length % 2 ? nums[mid] : Math.round((nums[mid - 1] + nums[mid]) / 2);
  }, [videos]);

  function buildStudioPayload(video) {
    const id = video.video_id || video.platform_video_id;
    return {
      video_id: id,
      url: video.url || video.video_url || videoUrlForIdentity(id) || (video.platform === "douyin" ? `https://www.douyin.com/video/${id}` : `https://www.bilibili.com/video/${id}`),
      title: video.title || id,
      platform: video.platform || "bilibili",
      channel: "default",
      mode: processMode,
      aspect_ratio: isYoutube ? "youtube" : "shorts",
      shorts_theme: !isYoutube && shortsTheme?.enabled ? shortsTheme : null,
      subtitle_style: subtitleStyle,
      original_volume: Number(originalVolume),
      voice_volume: voiceVolume,
      bgm_mood: musicMood || null,
      music_volume: musicVolume,
      auto_brand_blur: Boolean(autoBrandBlur),
      blur_mode: blurMode,
      clean_video_ai: Boolean(cleanVideoAi),
      clean_video_mode: blurMode,
      anti_reuse: Boolean(antiReuse),
      anti_reuse_zoom: antiReuse ? 1.04 : 1.0,
      anti_reuse_speed: antiReuse ? 1.03 : 1.0,
      anti_reuse_color: Boolean(antiReuse),
      vocal_separation: Boolean(vocalSeparation),
      trim_silence: Boolean(trimSilence),
      voice: voiceName,
      tts_speed: Number(ttsSpeed) || 1.0,
      source_language: "auto",
      translation_model: "gemini-3.1-flash-lite",
      output_format: "video",
      boost_gpu: boostGpu,
      ocr_use_gpu: boostGpu,
      ocr_parallelism: boostGpu ? (boostLevel >= 75 ? 4 : 2) : 1,
    };
  }

  async function submitStudioProcess(video) {
    const payload = buildStudioPayload(video);
    const token = await reserveBillingToken({ videoId: payload.video_id, mode: payload.mode });
    try {
      await studioPost(client, "/api/process", { ...payload, ...(token ? { billing_token: token } : {}) });
    } catch (err) {
      await releaseBillingToken(token);
      throw err;
    }
  }

  const startStudioProcess = async (video) => {
    const id = video.video_id || video.platform_video_id;
    if (!id) return;
    setSubmittingIds((prev) => ({ ...prev, [id]: true }));
    setError(null);
    setNotice(null);
    openTaskProgressBox(video, id, processMode, { status: "queued", stage: "Đang khởi tạo", percent: 0, message: "Đang gửi yêu cầu xử lý tới Local Engine…" });
    try {
      await submitStudioProcess(video);
      setTaskPopup((prev) => (prev && prev.id === id ? { ...prev, status: "processing", stage: "Đang bắt đầu", message: "Local Engine đã nhận việc, đang xử lý…" } : prev));
      setNotice(`Đã đưa "${video.title || id}" vào hàng đợi ${isYoutube ? "YouTube 16:9" : "Shorts 9:16"}.`);
      await loadJobs();
    } catch (err) {
      const msg = err.message || "Không thể bắt đầu xử lý video.";
      setError(msg);
      setTaskPopup((prev) => (prev && prev.id === id ? { ...prev, status: "error", message: msg } : prev));
    } finally {
      setSubmittingIds((prev) => ({ ...prev, [id]: false }));
    }
  };

  const activeStudioJobs = useMemo(
    () =>
      Object.values(jobsByVideo).filter((job) => ACTIVE_JOBS.has(job?.state || job?.status)),
    [jobsByVideo]
  );

  const toggleSelectCard = (id) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const startBatchStudioProcess = async () => {
    const targets = selectedVideos.filter((video) => {
      const id = video.video_id || video.platform_video_id;
      return !submittingIds[id] && !ACTIVE_JOBS.has(jobsByVideo[id]?.state || jobsByVideo[id]?.status)
        && !(studioQueue?.items || []).some((item) => item.video_id === id && ["queued", "scheduled", "running"].includes(item.status));
    });
    if (!targets.length) return;
    setBatchSubmitting(true);
    setError(null);
    setNotice(null);
    const accepted = new Set();
    try {
      const allowQueueNow = useStudioQueue && await fetch("/api/billing/config", { cache: "no-store" })
        .then(async (response) => response.ok && (await response.json()).enabled === false)
        .catch(() => false);
      if (allowQueueNow) {
        const items = targets.map((video) => {
          const { video_id, title, url, channel, mode, ...config } = buildStudioPayload(video);
          return {
            video_id,
            title,
            url,
            channel,
            mode,
            cover_url: video.thumbnail || video.cover_url || "",
            cover_path: video.cover_path || "",
            duration: Number(video.duration || video.duration_sec || 0),
            play_count: Number(video.play_count || video.views || video.view_count || 0),
            like_count: Number(video.like_count || 0),
            platform: video.platform || "",
            boost_level: boostGpu ? boostLevel : 0,
            config,
          };
        });
        const result = await studioPost(client, "/api/desktop/queue/enqueue", {
          items,
          schedule_time: scheduleTime || undefined,
          post_action: sleepWhenDone ? "sleep" : "none",
        });
        for (const item of result.items || []) accepted.add(item.video_id);
        if (result.queue) setStudioQueue(result.queue);
        const qCounts = result?.queue?.counts || {};
        const totalQ = (qCounts.running || 0) + (qCounts.queued || 0) + (qCounts.scheduled || 0);
        notifyQueueEnqueued({
          added: result?.added || items.length,
          totalQueued: totalQ,
          title: items.length === 1 ? items[0].title : "",
        });
      } else {
        for (const video of targets) {
          try {
            await submitStudioProcess(video);
            accepted.add(video.video_id || video.platform_video_id);
          } catch (err) {
            setError(`Dừng gửi hàng loạt tại “${video.title || video.video_id}”. ${err.message}`);
            break;
          }
        }
      }
      if (accepted.size) {
        const firstId = [...accepted][0];
        const firstVid = targets.find((v) => (v.video_id || v.platform_video_id) === firstId);
        if (firstVid) openTaskProgressBox(firstVid, firstId, processMode, { status: "processing", percent: 0, message: `Đang chạy hàng loạt (${accepted.size} video)…` });
        setNotice(`Đã gửi ${accepted.size}/${targets.length} video đã chọn.`);
        setSelectedIds((current) => new Set([...current].filter((id) => !accepted.has(id))));
        await loadJobs();
      }
    } catch (err) {
      setError(err.message || "Không thêm được video vào hàng đợi.");
    } finally {
      setBatchSubmitting(false);
    }
  };

  if (engineStatus !== "connected") {
    return (
      <section className="panel studio-disconnected">
        <div className="studio-empty-box">
          <Icon name={isYoutube ? "play" : "spark"} size={28} />
          <h2>{isYoutube ? "YouTube Studio" : "Shorts Studio"} cần Local Engine</h2>
          <p>Kết nối Local Engine để tự động quét nguồn, lọc video phù hợp và xuất chuẩn {isYoutube ? "YouTube ngang 16:9" : "Shorts dọc 9:16"}.</p>
          <Link className="btn primary" href="/sources">Mở Nguồn video</Link>
        </div>
      </section>
    );
  }

  return (
    <div className="studio-shell">
      <section className="panel studio-hero">
        <div className="studio-hero-head">
          <div>
            <div className="studio-eyebrow-row">
              <span className="studio-eyebrow">{isYoutube ? "YOUTUBE LONG-FORM STUDIO · 16:9" : "SHORTS VERTICAL STUDIO · 9:16"}</span>
              <span className="studio-pro-badge">PRO STUDIO ENGINE</span>
            </div>
            <h2>{isYoutube ? "Studio sản xuất YouTube chuyên nghiệp" : "Shorts & TikTok Viral Studio"}</h2>
            <p>
              {isYoutube
                ? "Bộ lọc thông minh cho video dài 16:9 & Series, Mastering âm thanh/phụ đề chuẩn Cinema và xuất hàng loạt GPU."
                : "Tự động săn clip dọc 9:16 & video ngắn ≤ 90s, nhịp voice nhanh 1.15x–1.20x, sub nổi bật và tạo Hook 3s."}
            </p>
          </div>
          <div className="studio-stats">
            <div className="studio-stat"><strong>{candidates.length}</strong><span>Video phù hợp</span></div>
            <div className="studio-stat"><strong>{activeStudioJobs.length}</strong><span>Đang render</span></div>
            <div className="studio-stat"><strong>{isYoutube ? "16:9" : "9:16"}</strong><span>Khung xuất</span></div>
          </div>
        </div>

        <div className="studio-steps-ribbon" aria-label="Quy trình 3 bước">
          <div className="studio-step-chip"><span className="studio-step-num">1</span><span>Chọn nguồn hoặc <strong>kéo từ Khám phá</strong></span></div>
          <div className="studio-step-chip"><span className="studio-step-num">2</span><span>Chọn <strong>Ngách ăn tiền</strong> &amp; Vũ khí AI</span></div>
          <div className="studio-step-chip"><span className="studio-step-num">3</span><span>{isYoutube ? "Gộp Full · Tạo Thumb · Đăng YouTube" : "Cắt Highlight 9:16 · Safe-Zone · Đăng Đa Kênh"}</span></div>
        </div>

        <div className="studio-profiles-grid" role="group" aria-label="Cấu hình Pro 1 chạm">
          {profiles.map((profile) => (
            <button
              key={profile.id}
              type="button"
              aria-pressed={activeProfileId === profile.id}
              className={`studio-profile-btn ${activeProfileId === profile.id ? "is-active" : ""}`}
              onClick={() => applyProfile(profile)}
            >
              <strong>
                <span>{profile.name}</span>
                <span className="studio-profile-tag">{profile.tag}</span>
              </strong>
              <small>{profile.desc}</small>
            </button>
          ))}
        </div>

        <form className="studio-source-bar" onSubmit={handleScanUrl}>
          <select aria-label="Chọn nguồn đã theo dõi" value={selectedSourceId} onChange={(e) => handleSelectSource(e.target.value)}>
            <option value="all">Tất cả nguồn đã đồng bộ ({videos.length})</option>
            {sources.map((src) => <option key={src.id} value={src.id}>{src.name} ({src.platform})</option>)}
          </select>
          <input
            aria-label="Tìm video hot theo từ khóa hoặc dán link kênh nguồn"
            value={sourceUrl}
            onChange={(e) => setSourceUrl(e.target.value)}
            placeholder="Nhập từ khóa tìm video hot (vd: tổng tài, tiên hiệp) hoặc dán link Bilibili / Douyin..."
          />
          {isDouyinLink(sourceUrl) && (
            <button type="button" className="btn secondary" onClick={openDouyinNewTab} title="Mở Douyin trong tab mới của trình duyệt hiện tại để đăng nhập">
              <Icon name="external" size={14} />
              Tab Douyin
            </button>
          )}
          <button type="submit" className="btn primary" disabled={scanning || hotSearching}>
            <Icon name="search" size={15} />
            {scanning || hotSearching ? "Đang tìm…" : "Tìm hot / Quét nguồn"}
          </button>
          <button
            type="button"
            className={`btn ${hotPanelOpen ? "primary" : "secondary"}`}
            aria-expanded={hotPanelOpen}
            onClick={() => setHotPanelOpen((v) => !v)}
            title="Mở bộ lọc tìm kiếm video hot ngay trong Studio"
          >
            🔥 Tìm nguồn hot {hotPanelOpen ? "▴" : "▾"}
          </button>
        </form>

        {hotPanelOpen && (
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              gap: "8px",
              padding: "10px 12px",
              borderRadius: "10px 3px 10px 3px",
              border: "1px solid rgb(239 68 68 / 32%)",
              background: "rgba(220, 38, 38, 0.06)",
              fontSize: "12px",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", flexWrap: "wrap" }}>
              <div style={{ display: "flex", gap: "6px", alignItems: "center", flexWrap: "wrap" }}>
                <span className="muted" style={{ fontSize: "11.5px", fontWeight: 700 }}>Chủ đề hot:</span>
                {(isYoutube
                  ? ["tổng tài", "hoạt hình tiên hiệp", "xuyên không", "truyện tranh động", "review phim", "chiến thần", "báo thù"]
                  : ["tổng tài", "hài hước", "xuyên không", "review nhanh", "mẹo hay", "báo thù", "hoạt hình"]
                ).map((topic) => (
                  <button
                    key={topic}
                    type="button"
                    disabled={hotSearching}
                    onClick={() => void searchHotInStudio(topic)}
                    style={{
                      padding: "4px 10px",
                      borderRadius: "6px 2px 6px 2px",
                      border: `1px solid ${sourceUrl.trim() === topic ? "rgb(239 68 68 / 65%)" : "rgb(255 255 255 / 14%)"}`,
                      background: sourceUrl.trim() === topic ? "rgb(220 38 38 / 22%)" : "rgba(15, 15, 20, 0.65)",
                      color: sourceUrl.trim() === topic ? "#fecaca" : "#e2e8f0",
                      fontSize: "11.5px",
                      fontWeight: sourceUrl.trim() === topic ? 700 : 500,
                      cursor: "pointer",
                    }}
                  >
                    {topic}
                  </button>
                ))}
              </div>
              <Link href="/discover" style={{ fontSize: "11.5px", color: "#fca5a5", textDecoration: "none", fontWeight: 600 }}>
                Mở toàn trang Khám phá ↗
              </Link>
            </div>
            <div style={{ display: "flex", gap: "12px", alignItems: "center", flexWrap: "wrap" }}>
              <div style={{ display: "flex", gap: "5px", alignItems: "center", flexWrap: "wrap" }}>
                <span className="muted" style={{ fontSize: "11.5px" }}>Nguồn:</span>
                {[
                  ["cn", "Kho TQ (Bili · Douyin · RedNote)"],
                  ["cn_series", "Bộ Series"],
                  ["youtube", "YouTube & CC"],
                  ["all_platforms", "Tất cả"],
                ].map(([k, lbl]) => (
                  <button
                    key={k}
                    type="button"
                    aria-pressed={hotSource === k}
                    onClick={() => {
                      setHotSource(k);
                      if (sourceUrl.trim() && !/^https?:\/\//i.test(sourceUrl.trim())) {
                        void searchHotInStudio(sourceUrl, { source: k });
                      }
                    }}
                    style={{
                      padding: "3px 9px",
                      borderRadius: "6px 2px 6px 2px",
                      border: `1px solid ${hotSource === k ? "rgb(239 68 68 / 60%)" : "rgb(255 255 255 / 12%)"}`,
                      background: hotSource === k ? "rgb(220 38 38 / 18%)" : "rgba(255,255,255,0.03)",
                      color: hotSource === k ? "#fecaca" : "#cbd5e1",
                      fontSize: "11px",
                      fontWeight: hotSource === k ? 700 : 500,
                      cursor: "pointer",
                    }}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
              <div style={{ display: "flex", gap: "5px", alignItems: "center", flexWrap: "wrap" }}>
                <span className="muted" style={{ fontSize: "11.5px" }}>Bộ lọc:</span>
                {[
                  ["newest", "Mới nhất"],
                  ["likes", "Nhiều tim"],
                  ["hot", "Hot nhất"],
                  ["views", "Nhiều view"],
                  ["comments", "Nhiều tương tác"],
                ].map(([k, lbl]) => (
                  <button
                    key={k}
                    type="button"
                    aria-pressed={hotSort === k}
                    onClick={() => {
                      setHotSort(k);
                      const rawKw = sourceUrl.trim();
                      const kw = (rawKw && !/^https?:\/\//i.test(rawKw))
                        ? rawKw
                        : String(hotLastPayloadRef.current?.query || "").trim();
                      if (kw) {
                        void searchHotInStudio(kw, { sort: k });
                      }
                    }}
                    style={{
                      padding: "3px 9px",
                      borderRadius: "6px 2px 6px 2px",
                      border: `1px solid ${hotSort === k ? "rgb(239 68 68 / 60%)" : "rgb(255 255 255 / 12%)"}`,
                      background: hotSort === k ? "rgb(220 38 38 / 18%)" : "rgba(255,255,255,0.03)",
                      color: hotSort === k ? "#fecaca" : "#cbd5e1",
                      fontSize: "11px",
                      fontWeight: hotSort === k ? 700 : 500,
                      cursor: "pointer",
                    }}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
              {hotTranslatedQuery && (
                <span style={{ fontSize: "11px", color: "#fca5a5" }}>
                  Đã dịch TQ: <strong>{hotTranslatedQuery}</strong>
                </span>
              )}
              {hotHasMore && (
                <button
                  type="button"
                  className="btn secondary"
                  style={{ fontSize: "11px", minHeight: "26px", padding: "3px 10px" }}
                  disabled={hotSearching || hotLoadingMore}
                  onClick={loadMoreHotSources}
                >
                  {hotLoadingMore ? "Đang tải thêm…" : `+ Tải thêm video (Trang ${hotPage + 1})`}
                </button>
              )}
            </div>
          </div>
        )}

        {(douyinAuthNeeded || isDouyinAuthError(error)) && (
          <div className="douyin-auth-bar" role="region" aria-label="Đăng nhập Douyin">
            <div className="douyin-auth-copy">
              <strong>Cần xác minh hoặc đăng nhập Douyin</strong>
              <span>Mở Douyin ngay trong tab mới của trình duyệt hiện tại để đăng nhập/giải captcha, hoặc dùng cửa sổ Local Engine / dán Cookie.</span>
            </div>
            <div className="douyin-auth-actions">
              <button type="button" className="btn primary" onClick={openDouyinNewTab}>
                <Icon name="external" size={14} />
                Mở tab Douyin đăng nhập
              </button>
              <button type="button" className="btn secondary" disabled={scanning || douyinBusy} onClick={() => scanCurrentUrl(sourceUrl, true)}>
                Thử quét lại
              </button>
              <button type="button" className="btn secondary" disabled={douyinBusy} onClick={handleEngineDouyinLogin}>
                {douyinBusy ? "Đang chờ đăng nhập…" : "Cửa sổ tự động"}
              </button>
              <button type="button" className="btn secondary" onClick={() => setDouyinCookieOpen((prev) => !prev)}>
                Dán Cookie
              </button>
            </div>
            {douyinCookieOpen && (
              <div className="douyin-cookie-drawer">
                <input
                  type="text"
                  value={douyinCookieText}
                  onChange={(e) => setDouyinCookieText(e.target.value)}
                  placeholder="Dán Cookie header hoặc JSON cookie từ tab Douyin…"
                />
                <button type="button" className="btn primary" disabled={douyinBusy} onClick={handleSaveDouyinCookies}>
                  Lưu &amp; quét lại
                </button>
              </div>
            )}
          </div>
        )}

        <div className="studio-preset-bar">
          <span className="studio-preset-title"><Icon name="settings" size={14} />Mastering Pro:</span>
          <label>
            Chế độ
            <select value={processMode} onChange={(e) => setProcessMode(e.target.value)}>
              <option value="voiceover">Vietsub + Voice</option>
              <option value="subtitle">Chỉ Vietsub</option>
            </select>
          </label>
          {processMode === "voiceover" && <>
            <label>
              Giọng đọc
              <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                <select value={voiceName} onChange={(e) => setVoiceName(e.target.value)}>
                  <optgroup label="Giọng AI mặc định">
                    {VIETNAMESE_TTS_VOICES.map((v) => <option key={v.value} value={v.value}>{v.label}</option>)}
                  </optgroup>
                  {customVoices.length > 0 && (
                    <optgroup label="Giọng thương hiệu 10s (Clone)">
                      {customVoices.map((cv) => (
                        <option key={cv.id} value={`clone:${cv.id}`}>🎙 {cv.name} ({cv.duration_sec}s)</option>
                      ))}
                    </optgroup>
                  )}
                </select>
                <button type="button" className="btn secondary" onClick={(e) => playVoicePreview(voiceName, { button: e.currentTarget, onError: (msg) => setError(msg) })}>🔊 Nghe thử</button>
              </div>
            </label>
            <label>
              Tốc độ
              <select value={String(ttsSpeed)} onChange={(e) => setTtsSpeed(Number(e.target.value))}>
                <option value="1">1.00x (Chuẩn)</option>
                <option value="1.05">1.05x (Cuốn hút)</option>
                <option value="1.1">1.10x (Nhanh)</option>
                <option value="1.15">1.15x (Shorts)</option>
                <option value="1.2">1.20x (TikTok)</option>
              </select>
            </label>
            <label>Âm lượng giọng {Math.round(voiceVolume * 100)}%
              <input type="range" min="0" max="1.5" step="0.05" value={voiceVolume} onChange={(event) => setVoiceVolume(Number(event.target.value))} />
            </label>
            {customVoiceCount !== null && <Link className="btn secondary" href="/studio/auto-pipeline#voice">Giọng Clone 10s ({customVoiceCount})</Link>}
          </>}
          <label>
            Kiểu Sub
            <select value={subtitleStyle} onChange={(e) => setSubtitleStyle(e.target.value)}>
              <option value="minimal">Cinema Clean</option>
              <option value="bold">Viral Bold</option>
              <option value="cinema">Phim Vàng</option>
              <option value="neon">Neon Phát Sáng</option>
              <option value="box">Hộp Nền Tối</option>
            </select>
          </label>
          <label>
            Xóa chữ gốc
            <select value={blurMode} onChange={(e) => setBlurMode(e.target.value)}>
              <option value="delogo">Nội suy mượt (Delogo · Nhanh)</option>
              <option value="inpaint">Xóa vùng sub AI (LaMa)</option>
              <option value="blur">Làm mờ (Boxblur)</option>
            </select>
          </label>
          <label>
            Âm gốc
            <select value={String(originalVolume)} onChange={(e) => setOriginalVolume(Number(e.target.value))}>
              <option value="0">0% Tắt gốc</option>
              <option value="0.12">12% Nhạc nhẹ</option>
              <option value="0.15">15% Cân bằng</option>
              <option value="0.25">25% Rõ nền</option>
              <option value="1">100% Gốc</option>
            </select>
          </label>
          <label className="studio-check-pill">
            <input type="checkbox" checked={autoBrandBlur} onChange={(e) => setAutoBrandBlur(e.target.checked)} />
            <span>Che Watermark</span>
          </label>
          <label className="studio-check-pill" title="Tái tạo toàn khung hình bằng LaMa AI HD (chỉ bật khi video dính logo/chữ dày đặc, xử lý chậm hơn)">
            <input type="checkbox" checked={cleanVideoAi} onChange={(e) => setCleanVideoAi(e.target.checked)} />
            <span>Sạch nền AI toàn khung</span>
          </label>
          <label className="studio-check-pill" title="Zoom nhẹ + chỉnh nhịp + đổi màu chống Reused Content">
            <input type="checkbox" checked={antiReuse} onChange={(e) => setAntiReuse(e.target.checked)} />
            <span>Anti-Reuse</span>
          </label>
          <label className="studio-check-pill" title="Tách lời thoại gốc, giữ nhạc nền nguyên bản sạch">
            <input type="checkbox" checked={vocalSeparation} onChange={(e) => setVocalSeparation(e.target.checked)} />
            <span>Tách lời giữ nhạc</span>
          </label>
          <label className="studio-check-pill" title="Tự cắt khoảng lặng giúp video dồn dập hơn">
            <input type="checkbox" checked={trimSilence} onChange={(e) => setTrimSilence(e.target.checked)} />
            <span>Cắt khoảng lặng</span>
          </label>
          <label className="boost-gpu-toggle" title="Tăng tốc GPU tối đa (CUDA / NVENC / OCR GPU / đa luồng)">
            <input type="checkbox" checked={boostGpu} onChange={(e) => { const next = e.target.checked; setBoostGpu(next); try { localStorage.setItem("reupai:boost-gpu", next ? "1" : "0"); } catch {} }} />
            <span>Boost GPU</span>
          </label>
          {useStudioQueue && boostGpu && <label>
            Mức GPU yêu cầu {boostLevel}%
            <input type="range" min="0" max="100" step="1" value={boostLevel} onChange={(event) => setBoostLevel(Number(event.target.value))} />
          </label>}
          <span className="studio-aspect-pill">Tỷ lệ: {isYoutube ? "16:9 Ngang" : "9:16 Dọc"}</span>
        </div>
        {!isYoutube && (
          <ShortsThemeDesigner
            value={shortsTheme}
            onChange={setShortsTheme}
            client={client}
            connected={engineStatus === "connected"}
          />
        )}
        {musicPresets.length > 0 && <div className="studio-preset-bar">
          <label>Nhạc nền
            <select value={musicMood} onChange={(event) => { setMusicMood(event.target.value); setMusicPreview(null); }}>
              <option value="">Không thêm nhạc nền</option>
              {musicPresets.map(({ id, label }) => <option value={id} key={id}>{label}</option>)}
            </select>
          </label>
          {musicMood && <>
            <label>Âm lượng nhạc {Math.round(musicVolume * 100)}%
              <input type="range" min="0" max="1" step="0.05" value={musicVolume} onChange={(event) => setMusicVolume(Number(event.target.value))} />
            </label>
            <button type="button" className="btn secondary" onClick={previewMusic} disabled={musicPreviewBusy}>Nghe thử nhạc</button>
          </>}
          {musicPreview?.mood === musicMood && <audio src={musicPreview.url} crossOrigin="anonymous" controls autoPlay />}
        </div>}
      </section>

      {activeStudioJobs.length > 0 && (
        <div className="studio-live-strip" role="status">
          <span className="studio-preset-title"><Icon name="spark" size={14} />Đang render ({activeStudioJobs.length}):</span>
          {activeStudioJobs.slice(0, 5).map((job) => {
            const jid = job.video_id || job.platform_video_id;
            const pct = Math.max(0, Math.min(100, Math.round(Number(job.percent ?? job.progress ?? 0))));
            const matchedVid = videos.find((v) => (v.video_id || v.platform_video_id) === jid);
            return (
              <button
                type="button"
                className="studio-live-chip"
                key={jid}
                style={{ cursor: "pointer" }}
                onClick={() => openTaskProgressBox(matchedVid || { video_id: jid, title: job.title || jid }, jid, job.mode || processMode, job)}
                title="Bấm để mở hộp chi tiết phần trăm xử lý"
              >
                <span>{matchedVid?.title || job.title || jid}</span>
                <strong>{pct}% · {JOB_LABELS[job.state || job.status] || "Đang chạy"}</strong>
              </button>
            );
          })}
        </div>
      )}

      <section ref={listSectionRef} className="panel studio-filter-panel">
        <div className="studio-filter-bar">
          <div className="studio-pills" role="group" aria-label="Bộ lọc chọn lọc">
            {isYoutube ? <>
              <button type="button" className={`btn ${fitFilter === "youtube_fit" ? "primary" : "secondary"}`} onClick={() => selectFitFilter("youtube_fit")}>Chuẩn YouTube (≥ 60s)</button>
              <button type="button" className={`btn ${fitFilter === "long_3m" ? "primary" : "secondary"}`} onClick={() => selectFitFilter("long_3m")}>Video dài (≥ 3p)</button>
              <button type="button" className={`btn ${fitFilter === "series" ? "primary" : "secondary"}`} onClick={() => selectFitFilter("series")}>Thuộc Series</button>
              <button type="button" className={`btn ${fitFilter === "outputs" ? "primary" : "secondary"}`} onClick={() => selectFitFilter("outputs")}>Tập đã xuất</button>
              <button type="button" className={`btn ${fitFilter === "all" ? "primary" : "secondary"}`} onClick={() => selectFitFilter("all")}>Tất cả</button>
            </> : <>
              <button type="button" className={`btn ${fitFilter === "shorts_fit" ? "primary" : "secondary"}`} onClick={() => selectFitFilter("shorts_fit")}>Chuẩn Shorts (≤ 90s)</button>
              <button type="button" className={`btn ${fitFilter === "quick_60" ? "primary" : "secondary"}`} onClick={() => selectFitFilter("quick_60")}>Ngắn (≤ 60s)</button>
              <button type="button" className={`btn ${fitFilter === "vertical_only" ? "primary" : "secondary"}`} onClick={() => selectFitFilter("vertical_only")}>Dọc sẵn (9:16)</button>
              <button type="button" className={`btn ${fitFilter === "outputs" ? "primary" : "secondary"}`} onClick={() => selectFitFilter("outputs")}>Thành phẩm để cắt</button>
              <button type="button" className={`btn ${fitFilter === "all" ? "primary" : "secondary"}`} onClick={() => selectFitFilter("all")}>Tất cả</button>
            </>}
          </div>
          <div className="studio-filter-right">
            <input aria-label="Tìm nhanh video" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Lọc theo tên video…" />
            <select aria-label="Khung hình" value={orientFilter} onChange={(e) => setOrientFilter(e.target.value)}>
              <option value="all">Mọi khung hình</option>
              <option value="horizontal">Khung ngang (16:9)</option>
              <option value="vertical">Khung dọc (9:16)</option>
            </select>
            <select aria-label="Sắp xếp" value={sortBy} onChange={(e) => setSortBy(e.target.value)}>
              <option value="score">Phù hợp nhất</option>
              <option value="views">Nhiều lượt xem</option>
              <option value="duration">{isYoutube ? "Dài nhất trước" : "Ngắn nhất trước"}</option>
            </select>
          </div>
        </div>

        <ErrorMessage error={error} />
        <Notice>{notice}</Notice>

        {!loading && !scanning && candidates.length > 0 && (
          <div className="studio-batch-bar">
            <div className="studio-batch-actions">
              <button
                type="button"
                className="btn secondary"
                onClick={() => {
                  const visibleIds = candidates.slice(0, 60).map((c) => c.video.video_id || c.video.platform_video_id);
                  setSelectedIds(visibleIds.every((id) => selectedIds.has(id)) ? new Set() : new Set(visibleIds));
                }}
              >
                {selectedCount === Math.min(60, candidates.length) ? "Bỏ chọn" : "Chọn tất cả"}
              </button>
              <button
                type="button"
                className="btn secondary"
                onClick={() => {
                  const top5 = candidates.slice(0, 5).map((c) => c.video.video_id || c.video.platform_video_id);
                  setSelectedIds(new Set(top5));
                  setNotice("Đã chọn Top 5 video phù hợp nhất.");
                }}
              >
                Chọn Top 5
              </button>
              <span className="status">{selectedCount} đã chọn</span>
            </div>
            <div className="studio-batch-actions">
              {useStudioQueue && (
                <>
                  <label style={{ display: "inline-flex", alignItems: "center", gap: "5px", fontSize: "11.5px" }}>
                    <span>Hẹn giờ:</span>
                    <input type="time" value={scheduleTime} onChange={(e) => setScheduleTime(e.target.value)} style={{ minHeight: "30px", padding: "0 7px" }} />
                  </label>
                  <label className="studio-check-pill">
                    <input type="checkbox" checked={sleepWhenDone} onChange={(e) => setSleepWhenDone(e.target.checked)} />
                    <span>Sleep khi xong</span>
                  </label>
                </>
              )}
              {isYoutube && <button type="button" className="btn secondary" disabled={!canMerge || batchSubmitting}
                title="Chọn 2–10 tập đã xuất cùng chế độ Vietsub hoặc Voice"
                onClick={() => setMediaTool({
                  type: "merge",
                  items: [...selectedEpisodes].sort((a, b) => (a.episode_number ?? Infinity) - (b.episode_number ?? Infinity)),
                  modes: mergeModes,
                })}>Gộp Full Bộ</button>}
              <button type="button" className="btn primary" disabled={batchSubmitting || selectedCount === 0} onClick={startBatchStudioProcess}>
                <Icon name={isYoutube ? "play" : "spark"} size={14} />
                {batchSubmitting ? "Đang gửi…" : useStudioQueue ? `Vào hàng đợi (${selectedCount})` : `Xuất hàng loạt (${selectedCount})`}
              </button>
            </div>
          </div>
        )}

        {loading || scanning ? <Loading label={scanning ? "Đang quét video từ nguồn…" : "Đang phân tích video phù hợp…"} /> : !candidates.length ? (
          <div className="empty-state">Không có video nào khớp bộ lọc hiện tại. Hãy chọn nguồn khác hoặc chuyển sang tab <strong>Tất cả</strong>.</div>
        ) : (
          <div className="studio-grid">
            {candidates.slice(0, 60).map(({ video, meta }) => {
              const id = video.video_id || video.platform_video_id;
              const job = jobsByVideo[id];
              const jobState = job?.state || job?.status;
              const queued = (studioQueue?.items || []).find((item) => item.video_id === id && ["queued", "scheduled", "running"].includes(item.status));
              const isRunning = ACTIVE_JOBS.has(jobState) || Boolean(queued);
              const available = outputsByVideo.get(id);
              const output = available?.get(processMode) || available?.get("voiceover") || available?.get("subtitle");
              const mediaItem = output ? { ...output, duration: meta.sec, title: video.title || output.title } : null;
              const isSelected = selectedIds.has(id);
              const smartHook = hookPreviewId === id ? buildSmartHook(video, isYoutube, translatedTitles[id]) : null;
              const isTranslatingHook = hookPreviewId === id && translatingHookId === id && !translatedTitles[id];
              const pKey = String(video.platform || "bilibili").toLowerCase();
              const pBadge = PLATFORM_BADGE_MAP[pKey] || PLATFORM_BADGE_MAP.bilibili;
              const outlierRatio = medianViews > 0 && meta.views > 0 ? Number((meta.views / medianViews).toFixed(1)) : 0;
              return (
                <article className={`studio-card ${isSelected ? "is-selected" : ""}`} key={id}>
                  <VideoCover client={client} video={video}>
                    <div className="studio-platform-badge">
                      <span className="studio-platform-pill" style={{ background: pBadge.bg, color: pBadge.color }}>
                        {pBadge.label}
                      </span>
                      {outlierRatio >= 2 && (
                        <span className="studio-outlier-pill">×{outlierRatio} trung vị</span>
                      )}
                    </div>
                    <label className="studio-select-box" title="Chọn xử lý hàng loạt">
                      <input type="checkbox" checked={isSelected} onChange={() => toggleSelectCard(id)} />
                    </label>
                    <span className={`studio-fit-badge ${meta.score >= 55 ? "is-high" : ""}`}>
                      {meta.reasons[0] || (isYoutube ? "YouTube 16:9" : "Shorts 9:16")}
                    </span>
                    {meta.sec > 0 && <span className="studio-dur-badge">{formatDuration(meta.sec)}</span>}
                  </VideoCover>
                  <div className="studio-card-body">
                    <h3>{video.title || id}</h3>
                    <div className="studio-card-meta">
                      <span>{video.platform || "bilibili"}</span>
                      <span>{formatViews(meta.views)} xem</span>
                      {video.series_name && <span className="studio-series-tag">{video.series_name}</span>}
                      {video.published_at && <span>{formatDate(video.published_at)}</span>}
                    </div>
                    {meta.reasons.length > 1 && (
                      <div className="studio-reasons">
                        {meta.reasons.slice(0, 3).map((reason) => <span key={reason}>{reason}</span>)}
                      </div>
                    )}
                    {smartHook && (
                      <div className="studio-hook-box">
                        {isTranslatingHook ? (
                          <span>Đang dịch tiêu đề sang tiếng Việt &amp; tạo Hook…</span>
                        ) : (
                          <>
                            <strong>{smartHook.hook}</strong>
                            <span>{smartHook.tags}</span>
                            <button
                              type="button"
                              className="btn secondary"
                              style={{ marginTop: 6, minHeight: 26, height: 26, padding: "0 10px", fontSize: 11, justifySelf: "start" }}
                              onClick={() => {
                                navigator.clipboard?.writeText(`${smartHook.hook}\n${smartHook.tags}`).then(() => {
                                  setCopiedHookId(id);
                                  setTimeout(() => setCopiedHookId((cur) => (cur === id ? null : cur)), 1600);
                                }).catch(() => {});
                              }}
                            >
                              {copiedHookId === id ? "Đã sao chép ✓" : "Sao chép Hook"}
                            </button>
                          </>
                        )}
                      </div>
                    )}
                    {isRunning && (() => {
                      const pct = Math.max(2, Math.min(100, Math.round(Number(job?.percent ?? job?.progress ?? queued?.progress ?? 0))));
                      const stageMsg = job?.message || job?.stage || JOB_LABELS[jobState] || (queued?.status === "running" ? "Đang xử lý" : "Trong hàng đợi");
                      return (
                        <div className="studio-card-progress-wrap">
                          <div className="studio-card-progress-head">
                            <span className="studio-progress-state"><i className="studio-progress-pulse" />{stageMsg}</span>
                            <strong>{pct}%</strong>
                          </div>
                          <div className="studio-card-progress-track">
                            <span style={{ width: `${pct}%` }} />
                          </div>
                          <div className="studio-card-progress-foot">
                            <button type="button" className="btn secondary" onClick={() => openTaskProgressBox(video, id, job?.mode || processMode, job)}>
                              Chi tiết
                            </button>
                            <button type="button" className="btn secondary" onClick={() => stopStudioJob(id, job?.mode || processMode)}>
                              Dừng
                            </button>
                          </div>
                        </div>
                      );
                    })()}
                    <div className="studio-card-actions">
                      <button
                        type="button"
                        className="btn primary"
                        disabled={batchSubmitting || Boolean(submittingIds[id]) || isRunning}
                        onClick={() => startStudioProcess(video)}
                      >
                        <Icon name={isYoutube ? "play" : "spark"} size={14} />
                        {isRunning ? "Đang xử lý…" : submittingIds[id] ? "Đang gửi…" : isYoutube ? "Xuất YouTube 16:9" : "Xuất Shorts 9:16"}
                      </button>
                      <button
                        type="button"
                        className="btn secondary"
                        title="Dịch tiêu đề & gợi ý Hook + Hashtag"
                        onClick={() => toggleSmartHook(video)}
                      >
                        Hook
                      </button>
                      {mediaItem && (
                        <button type="button" className="btn secondary" onClick={() => setPreview(mediaItem)}>
                          <Icon name="eye" size={14} />
                          Xem
                        </button>
                      )}
                      {(mediaItem || video.file_path || video.downloaded) && (
                        <button
                          type="button"
                          className="btn secondary"
                          onClick={() => setMediaTool({
                            type: isYoutube ? "hook" : "highlights",
                            item: mediaItem || { video_id: id, channel: "default", mode: processMode, title: video.title || id, duration: meta.sec, file_path: video.file_path || `/api/stream/${encodeURIComponent(id)}?channel=default&mode=${encodeURIComponent(processMode)}` },
                            title: translatedTitles[id] || video.title_vi || video.translated_title || (needsVietnameseTranslation(video.title) ? "" : cleanHookSourceTitle(video.title)),
                          })}
                        >
                          {isYoutube ? "Ảnh Hook & BQ" : "Cắt highlight"}
                        </button>
                      )}
                      {mediaItem && youtube.connection?.connected && (
                        <button type="button" className="btn secondary" onClick={() => setPublishing(mediaItem)}>
                          <Icon name="upload" size={14} />
                          Đăng YT
                        </button>
                      )}
                      {mediaItem && (
                        <button type="button" className="btn secondary" onClick={() => setSocialPublishing({ item: mediaItem, provider: isYoutube ? "facebook" : "tiktok" })}>
                          TikTok / Reels
                        </button>
                      )}
                      {mediaItem && (
                        <button type="button" className="btn secondary" onClick={() => router.push("/studio/recap")} title="Viết lại kịch bản AI (Anti-Reuse)">
                          Viết lại AI
                        </button>
                      )}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {preview && <PreviewDialog client={client} item={preview} defaultSafeZone={!isYoutube} onClose={() => setPreview(null)} onError={setError} onPublish={youtube.connection?.connected ? (item) => { setPreview(null); setPublishing(item); } : undefined} onSocial={(item) => { setPreview(null); setSocialPublishing({ item, provider: isYoutube ? "facebook" : "tiktok" }); }} onEdit={(item) => { setPreview(null); setEditor(item); }} />}
      {editor && <OutputEditor client={client} item={editor} onClose={() => setEditor(null)} onError={setError} onQueued={() => { setNotice("Đã vào hàng đợi xuất lại."); setEditor(null); loadJobs(); }} />}
      {publishing && youtube.connection?.connected && <YoutubePublishDialog client={client} item={publishing} connection={youtube.connection} onClose={() => setPublishing(null)} />}
      {socialPublishing && <SocialPublishDialog client={client} item={socialPublishing.item} initialProvider={socialPublishing.provider} onClose={() => setSocialPublishing(null)} />}
      {mediaTool?.type === "highlights" && <ShortsHighlightsDialog client={client} item={mediaTool.item} onClose={() => setMediaTool(null)} />}
      {mediaTool?.type === "merge" && <MergeStudioDialog client={client} episodes={mediaTool.items} modes={mediaTool.modes} onClose={() => setMediaTool(null)} />}
      {mediaTool?.type === "hook" && <HookStudioDialog client={client} item={mediaTool.item} initialTitle={mediaTool.title}
        connected={Boolean(youtube.connection?.connected)} onClose={() => setMediaTool(null)}
        onPublish={(item) => { setMediaTool(null); setPublishing(item); }} />}

      {taskPopup && (() => {
        const stLower = String(taskPopup.status || "").toLowerCase();
        const isDone = stLower === "completed" || stLower === "done";
        const isError = stLower === "failed" || stLower === "error";
        const isStopped = stLower === "stopped";
        const isActive = ["queued", "processing", "running", "stopping"].includes(stLower);
        const pct = isDone ? 100 : Math.max(0, Math.min(100, Math.round(Number(taskPopup.percent || 0))));
        const avail = outputsByVideo.get(taskPopup.id);
        const doneOut = avail?.get(taskPopup.mode) || avail?.get("voiceover") || avail?.get("subtitle");

        if (taskPopup.minimized) {
          return (
            <div className="studio-task-mini" role="status">
              <div className="studio-task-mini-top">
                <span className="studio-progress-state"><i className="studio-progress-pulse" />{isDone ? "Hoàn tất" : isError ? "Lỗi" : isStopped ? "Đã dừng" : "Đang xử lý"}</span>
                <strong>{pct}%</strong>
              </div>
              <div className="studio-task-mini-title">{taskPopup.title}</div>
              <div className="studio-card-progress-track"><span style={{ width: `${pct}%` }} /></div>
              <div style={{ display: "flex", gap: "6px", justifyContent: "flex-end", marginTop: "4px" }}>
                <button type="button" className="btn secondary" onClick={() => setTaskPopup((p) => p ? { ...p, minimized: false } : null)}>Mở rộng</button>
                {isActive && <button type="button" className="btn secondary" onClick={() => stopStudioJob(taskPopup.id, taskPopup.mode)}>Dừng</button>}
                {!isActive && <button type="button" className="btn secondary" onClick={() => setTaskPopup(null)}>Đóng</button>}
              </div>
            </div>
          );
        }

        return (
          <div className={`studio-task-popup ${isError ? "has-error" : ""} ${isDone ? "is-complete" : ""}`} role="dialog" aria-modal="true" aria-label="Tiến trình xử lý video">
            <div className="studio-task-backdrop" onClick={() => { if (isActive) setTaskPopup((p) => p ? { ...p, minimized: true } : null); else setTaskPopup(null); }} />
            <section className="studio-task-panel">
              <header className="studio-task-header">
                <div>
                  <span className="studio-task-eyebrow">
                    <span className="studio-progress-pulse" />
                    TIẾN TRÌNH XỬ LÝ · {isYoutube ? "YOUTUBE 16:9" : "SHORTS 9:16"}
                  </span>
                  <h3>{taskPopup.title}</h3>
                </div>
                <button type="button" className="btn secondary" onClick={() => { if (isActive) setTaskPopup((p) => p ? { ...p, minimized: true } : null); else setTaskPopup(null); }}>
                  {isActive ? "Thu gọn" : "×"}
                </button>
              </header>

              <div className="studio-task-summary">
                <div>
                  <span className="studio-task-status">
                    {isDone ? "✓ Hoàn tất" : isError ? "✕ Gặp sự cố" : isStopped ? "■ Đã dừng" : "Đang xử lý"}
                  </span>
                  <p>{taskPopup.message}</p>
                </div>
                <strong className="studio-task-percent">{pct}%</strong>
              </div>

              <div className="studio-task-track">
                <div className="studio-task-bar" style={{ width: `${pct}%` }} />
              </div>

              {isDone && taskPopup.videoUrl && (
                <div style={{ marginTop: "12px" }}>
                  <video
                    key={taskPopup.videoUrl}
                    src={taskPopup.videoUrl}
                    controls
                    playsInline
                    preload="metadata"
                    style={{ width: "100%", maxHeight: "340px", borderRadius: "10px", background: "#000", border: "1px solid rgb(255 255 255 / 12%)" }}
                  />
                </div>
              )}

              <footer className="studio-task-footer">
                <small className="muted">Tiến trình vẫn tiếp tục chạy nền khi bạn thu gọn hộp này.</small>
                <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                  {isDone && doneOut && (
                    <button type="button" className="btn primary" onClick={() => { setTaskPopup(null); setPreview({ ...doneOut, title: taskPopup.title }); }}>
                      <Icon name="eye" size={14} />
                      Xem thành phẩm
                    </button>
                  )}
                  {isDone && (
                    <button
                      type="button"
                      className="btn secondary"
                      style={{ borderColor: "rgb(239 68 68 / 50%)", color: "#fecaca" }}
                      onClick={() => {
                        setTaskPopup(null);
                        openCapCutManualEditor({
                          video_id: taskPopup.id,
                          title: taskPopup.title,
                          channel: doneOut?.channel || "default",
                          mode: taskPopup.mode || "voiceover",
                        });
                      }}
                    >
                      ✂️ Chỉnh tay kiểu CapCut
                    </button>
                  )}
                  {(isError || isStopped) && taskPopup.video && (
                    <button type="button" className="btn primary" onClick={() => void startStudioProcess(taskPopup.video)}>
                      Thử lại
                    </button>
                  )}
                  {isActive && (
                    <button type="button" className="btn secondary" onClick={() => stopStudioJob(taskPopup.id, taskPopup.mode)}>
                      Dừng xử lý
                    </button>
                  )}
                  <button type="button" className="btn secondary" onClick={() => { if (isActive) setTaskPopup((p) => p ? { ...p, minimized: true } : null); else setTaskPopup(null); }}>
                    {isActive ? "Thu gọn xuống góc" : "Đóng"}
                  </button>
                </div>
              </footer>
            </section>
          </div>
        );
      })()}
    </div>
  );
}
