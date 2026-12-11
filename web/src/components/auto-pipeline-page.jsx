"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useEngine } from "./engine-provider";
import { readStyleTemplatesLocal, syncStyleTemplatesFromEngine } from "../lib/style-templates-store";

function AutoVideoThumb({ video, client, cachedThumb }) {
  const [imgSrc, setImgSrc] = useState(cachedThumb || "");
  const [videoSrc, setVideoSrc] = useState("");

  useEffect(() => {
    setImgSrc(cachedThumb || "");
  }, [cachedThumb]);

  useEffect(() => {
    let alive = true;
    if (imgSrc || !video?.video_id || !client) return undefined;
    const ch = encodeURIComponent(video.active_channel || video.channel || "default");
    client
      .mediaUrl(`/api/preview/source/${encodeURIComponent(video.video_id)}?channel=${ch}`, { refresh: true })
      .then((u) => { if (alive && u) setVideoSrc(u); })
      .catch(() => {});
    return () => { alive = false; };
  }, [imgSrc, video?.video_id, video?.active_channel, video?.channel, client]);

  if (imgSrc) {
    return (
      <img
        src={imgSrc}
        alt={video?.title || video?.video_id || ""}
        style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
        onError={() => setImgSrc("")}
      />
    );
  }
  if (videoSrc) {
    return (
      <video
        src={videoSrc}
        muted
        playsInline
        preload="auto"
        crossOrigin="anonymous"
        style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
        onLoadedMetadata={(e) => {
          const d = e.currentTarget.duration || 0;
          e.currentTarget.currentTime = d > 1 ? Math.min(3, d * 0.2) : 0.2;
        }}
      />
    );
  }
  return (
    <div style={{ width: "100%", height: "100%", display: "grid", placeItems: "center", fontSize: "11px", color: "#64748b" }}>
      {video?.video_id || "Video"}
    </div>
  );
}

const STEP_LABELS = [
  "1. Nạp nguồn / Series / Video",
  "2. Tải · Xóa chữ · Dịch · Voice",
  "3. Cắt khung & Thumbnail",
  "4. Viết SEO & Hashtag",
  "5. Đóng gói & Nền tảng đăng",
];

const PLATFORM_OPTIONS = [
  { key: "youtube", label: "YouTube" },
  { key: "tiktok", label: "TikTok" },
  { key: "facebook", label: "Facebook Reels" },
];

function formatPlatformsLabel(plats) {
  if (!Array.isArray(plats) || plats.length === 0) return "Chỉ xuất máy";
  return plats
    .map((p) => PLATFORM_OPTIONS.find((opt) => opt.key === p)?.label || String(p).toUpperCase())
    .join(" · ");
}

export function AutoPipelinePage() {
  const router = useRouter();
  const { status, client } = useEngine();
  const connected = status === "connected";

  const [tab, setTab] = useState("pipeline");
  useEffect(() => {
    const openVoiceTab = () => {
      if (window.location.hash === "#voice") setTab("voice");
    };
    openVoiceTab();
    window.addEventListener("hashchange", openVoiceTab);
    return () => window.removeEventListener("hashchange", openVoiceTab);
  }, []);

  const [savedSources, setSavedSources] = useState([]);
  const [savedSeries, setSavedSeries] = useState([]);
  const [savedVideos, setSavedVideos] = useState([]);
  const [videoSearch, setVideoSearch] = useState("");
  const [targetKind, setTargetKind] = useState("video"); // "video" | "source" | "series"
  const [selectedSourceId, setSelectedSourceId] = useState("");
  const [selectedSeriesName, setSelectedSeriesName] = useState("");
  const [selectedVideoId, setSelectedVideoId] = useState("");
  const [directVideoUrl, setDirectVideoUrl] = useState("");
  const [maxVideos, setMaxVideos] = useState(1);
  const [onlyUnprocessed, setOnlyUnprocessed] = useState(true);
  const [mode, setMode] = useState("voice");
  const [blurMode, setBlurMode] = useState("delogo");
  const [boostLevel, setBoostLevel] = useState(50);
  const [aspectRatio, setAspectRatio] = useState("");
  const [voice, setVoice] = useState("Trúc Ly");
  const [translationModel, setTranslationModel] = useState("gemini-3.6-flash");
  const [subtitleStyle, setSubtitleStyle] = useState("box");
  const [subtitleBoxColor, setSubtitleBoxColor] = useState("#7c3aed");
  const [subtitleYPct, setSubtitleYPct] = useState(82);
  const [sourceSubtitleMode, setSourceSubtitleMode] = useState("auto");
  const [savedStyleTemplates, setSavedStyleTemplates] = useState([]);
  const [configPopupTarget, setConfigPopupTarget] = useState(null);
  const [popupTab, setPopupTab] = useState("sub"); // sub | logo | audio | extra
  const [popupPreviewUrl, setPopupPreviewUrl] = useState("");
  // Logo
  const [logoEnabled, setLogoEnabled] = useState(false);
  const [logoData, setLogoData] = useState(null);
  const [logoFilename, setLogoFilename] = useState("");
  const [logoShape, setLogoShape] = useState("rect");
  const [logoCorner, setLogoCorner] = useState("br"); // br | bl | tr | tl
  // Nhạc nền & Âm thanh
  const [musicData, setMusicData] = useState(null);
  const [musicFilename, setMusicFilename] = useState("");
  const [musicUrl, setMusicUrl] = useState("");
  const [musicVolume, setMusicVolume] = useState(0.25);
  const [originalVolume, setOriginalVolume] = useState(0.15);
  const [voiceVolume, setVoiceVolume] = useState(1.0);
  const [ttsSpeed, setTtsSpeed] = useState(1.0);
  const [vocalSeparation, setVocalSeparation] = useState(false);
  const [trimSilence, setTrimSilence] = useState(false);
  // Chữ phụ, Tag bay, Outro CTA & Chống Reup
  const [floatingTagEnabled, setFloatingTagEnabled] = useState(false);
  const [floatingTagText, setFloatingTagText] = useState("");
  const [outroCtaEnabled, setOutroCtaEnabled] = useState(false);
  const [outroCtaText, setOutroCtaText] = useState("Đăng ký kênh để xem tập tiếp theo!");
  const [antiReuse, setAntiReuse] = useState(false);
  const [antiReuseMirror, setAntiReuseMirror] = useState(false);
  const [antiReuseColor, setAntiReuseColor] = useState(false);
  const [scheduleTime, setScheduleTime] = useState("");
  // Default: chọn 1 nền tảng (YouTube) thay vì đăng hết 3 nền tảng; có thể chọn/bỏ từng nền tảng hoặc "Chỉ xuất máy"
  const [platforms, setPlatforms] = useState(["youtube"]);
  const [autoThumbEnabled, setAutoThumbEnabled] = useState(true);
  const [autoThumbPreset, setAutoThumbPreset] = useState("review");
  const [savedThumbLayouts, setSavedThumbLayouts] = useState([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [activeRun, setActiveRun] = useState(null);
  const [runs, setRuns] = useState([]);
  const [queue, setQueue] = useState([]);
  const [videoUrl, setVideoUrl] = useState("");
  const [downloadUrl, setDownloadUrl] = useState("");
  const [thumbUrl, setThumbUrl] = useState("");
  const [thumbCache, setThumbCache] = useState({});
  const isRunningRef = useRef(false);

  // Voice Cloning 10s state
  const [customVoices, setCustomVoices] = useState([]);
  const [cloneName, setCloneName] = useState("");
  const [cloneRefText, setCloneRefText] = useState("");
  const [cloneFile, setCloneFile] = useState(null);
  const [cloneBusy, setCloneBusy] = useState(false);

  const resolveThumbPath = useCallback(async (rawPath) => {
    const p = String(rawPath || "").trim();
    if (!p) return "";
    if (p.startsWith("data:image/")) return p;
    if (!client) return "";
    try {
      if (p.startsWith("/api/")) {
        return await client.mediaUrl(p);
      }
      if (p.startsWith("http://") || p.startsWith("https://")) {
        const resp = await client.request(`/api/cover?url=${encodeURIComponent(p)}`);
        if (!resp.ok) return "";
        const blob = await resp.blob();
        return blob.type.startsWith("image/") && blob.size ? URL.createObjectURL(blob) : "";
      }
      return await client.mediaUrl(`/api/files/${p.replace(/^\/+/, "")}`);
    } catch {
      return "";
    }
  }, [client]);

  const warmThumbs = useCallback(async (items) => {
    if (!client || !Array.isArray(items) || !items.length) return;
    const entries = await Promise.all(
      items.map(async (item) => {
        const key = item.key;
        const raw = item.raw;
        if (!key || !raw) return null;
        const resolved = await resolveThumbPath(raw);
        return resolved ? [key, resolved] : null;
      }),
    );
    const updates = Object.fromEntries(entries.filter(Boolean));
    if (Object.keys(updates).length > 0) {
      setThumbCache((prev) => ({ ...prev, ...updates }));
    }
  }, [client, resolveThumbPath]);

  const loadData = useCallback(async () => {
    if (!connected || !client) return;
    try {
      const [t, r, v] = await Promise.all([
        client.json("/api/studio/auto-pipeline/targets", { cache: "no-store" }),
        client.json("/api/studio/auto-pipeline/list", { cache: "no-store" }),
        client.json("/api/voices/custom", { cache: "no-store" }),
      ]);
      const srcs = t?.sources || [];
      const sers = t?.series || [];
      const vids = t?.videos || [];
      setSavedSources(srcs);
      setSavedSeries(sers);
      setSavedVideos(vids);
      if (!selectedSourceId && srcs.length > 0) setSelectedSourceId(String(srcs[0].id));
      if (!selectedSeriesName && sers.length > 0) setSelectedSeriesName(sers[0].name);
      if (!selectedVideoId && vids.length > 0) setSelectedVideoId(String(vids[0].video_id));
      const runList = r?.runs || [];
      setRuns(runList);
      setCustomVoices(v?.voices || []);

      // Warm real thumbnails for single videos & recent runs
      void warmThumbs([
        ...vids.slice(0, 20).map((vd) => ({ key: `vid:${vd.video_id}`, raw: vd.cover_path || vd.thumbnail })),
        ...srcs.slice(0, 12).map((s) => ({ key: `src:${s.id}`, raw: s.cover_path })),
        ...runList.slice(0, 8).map((rn) => ({
          key: `run:${rn.run_id}`,
          raw: rn.thumbnail?.data_url || (rn.thumbnail?.relative_path ? `/api/files/${rn.thumbnail.relative_path}` : "") || rn.current_video?.thumbnail_data_url || rn.current_video?.cover_path || rn.current_video?.thumbnail || "",
        })),
      ]);
    } catch {}
  }, [connected, client, selectedSourceId, selectedSeriesName, selectedVideoId, warmThumbs]);

  useEffect(() => {
    loadData();
    try {
      const raw = localStorage.getItem("reupai:thumb-layouts-v1");
      if (raw) {
        const list = JSON.parse(raw);
        if (Array.isArray(list)) setSavedThumbLayouts(list);
      }
    } catch {}
    if (typeof window !== "undefined") {
      setSavedStyleTemplates(readStyleTemplatesLocal(window.localStorage));
    }
  }, [loadData]);

  useEffect(() => {
    if (!connected || !client || typeof window === "undefined") return;
    let alive = true;
    syncStyleTemplatesFromEngine(window.localStorage, (url, opts) => client.json(url, opts))
      .then((res) => { if (alive && Array.isArray(res?.templates)) setSavedStyleTemplates(res.templates); })
      .catch(() => {});
    return () => { alive = false; };
  }, [connected, client]);

  useEffect(() => {
    let alive = true;
    setPopupPreviewUrl("");
    const vid = configPopupTarget?.video;
    if (!vid?.video_id || !connected || !client) return undefined;
    const ch = encodeURIComponent(vid.active_channel || vid.channel || "default");
    client
      .mediaUrl(`/api/preview/source/${encodeURIComponent(vid.video_id)}?channel=${ch}`, { refresh: true })
      .then((u) => { if (alive && u) setPopupPreviewUrl(u); })
      .catch(() => {});
    return () => { alive = false; };
  }, [configPopupTarget, connected, client]);

  const togglePlatform = (p) => {
    setPlatforms((prev) => (prev.includes(p) ? prev.filter((x) => x !== p) : [...prev, p]));
  };

  const resolveMedia = useCallback(async (runObj) => {
    if (!client || !runObj) return;
    setVideoUrl("");
    setDownloadUrl("");
    setThumbUrl("");
    try {
      // 1. Video stream & download URL (with /api/result fallback so video never stays 0:00)
      let streamUrl = "";
      let dlUrl = "";
      const relVideo = runObj.video?.relative_path;
      const vidFilename = runObj.video?.filename || "output.mp4";
      if (relVideo) {
        try {
          streamUrl = await client.mediaUrl(`/api/files/${relVideo}`, { filename: vidFilename, download: false });
          dlUrl = await client.mediaUrl(`/api/files/${relVideo}`, { filename: vidFilename, download: true });
        } catch {}
      }
      if (!streamUrl && runObj.video?.video_id) {
        const ch = encodeURIComponent(runObj.video.channel || "default");
        const vid = encodeURIComponent(runObj.video.video_id);
        const m = encodeURIComponent(runObj.video.mode || "voiceover");
        try {
          streamUrl = await client.mediaUrl(`/api/stream/${vid}?channel=${ch}&mode=${m}`, { refresh: true });
          dlUrl = await client.mediaUrl(`/api/result/${vid}?channel=${ch}&mode=${m}`, { refresh: true });
        } catch {}
      }
      if (streamUrl) setVideoUrl(streamUrl);
      if (dlUrl) setDownloadUrl(dlUrl);

      // 2. Real thumbnail URL (prefer embedded data_url -> ticket /api/files -> source cover)
      let resolvedThumb = "";
      if (runObj.thumbnail?.data_url && String(runObj.thumbnail.data_url).startsWith("data:image/")) {
        resolvedThumb = runObj.thumbnail.data_url;
      } else if (runObj.thumbnail?.relative_path) {
        resolvedThumb = await resolveThumbPath(`/api/files/${runObj.thumbnail.relative_path}`);
      }
      if (!resolvedThumb && runObj.current_video?.thumbnail_data_url) {
        resolvedThumb = runObj.current_video.thumbnail_data_url;
      }
      if (!resolvedThumb && (runObj.current_video?.cover_path || runObj.current_video?.thumbnail)) {
        resolvedThumb = await resolveThumbPath(runObj.current_video.cover_path || runObj.current_video.thumbnail);
      }
      if (resolvedThumb) {
        setThumbUrl(resolvedThumb);
        if (runObj.run_id) {
          setThumbCache((prev) => ({ ...prev, [`run:${runObj.run_id}`]: resolvedThumb }));
        }
      }
    } catch {}
  }, [client, resolveThumbPath]);

  const buildFullExtraProcessFields = (vidW = 1920, vidH = 1080) => {
    const out = {
      translation_model: translationModel,
      subtitle_style: subtitleStyle,
      subtitle_box_color: subtitleStyle === "box" ? subtitleBoxColor : null,
      subtitle_y_pct: subtitleYPct,
      source_subtitle_mode: sourceSubtitleMode,
      original_volume: originalVolume,
      voice_volume: voiceVolume,
      tts_speed: ttsSpeed,
      music_volume: musicVolume,
      vocal_separation: vocalSeparation,
      trim_silence: trimSilence,
      floating_tag_enabled: floatingTagEnabled && Boolean(floatingTagText.trim()),
      floating_tag_text: floatingTagText.trim() || null,
      outro_cta_enabled: outroCtaEnabled && Boolean(outroCtaText.trim()),
      outro_cta_text: outroCtaText.trim() || null,
      anti_reuse: antiReuse,
      anti_reuse_mirror: antiReuseMirror,
      anti_reuse_color: antiReuseColor,
    };
    if (musicData) {
      out.music_data = musicData;
      out.music_filename = musicFilename || "bgm.mp3";
    } else if (musicUrl.trim()) {
      out.music_url = musicUrl.trim();
    }
    if (logoEnabled && logoData) {
      const shortSide = Math.min(vidW, vidH);
      const size = Math.max(48, Math.round(shortSide * 0.15));
      const mx = Math.max(12, Math.round(vidW * 0.03));
      const my = Math.max(12, Math.round(vidH * 0.03));
      const isRight = logoCorner === "br" || logoCorner === "tr";
      const isBottom = logoCorner === "br" || logoCorner === "bl";
      out.logo_mode = "custom";
      out.logo_shape = logoShape;
      out.logo_data = logoData;
      out.logo_filename = logoFilename || "logo.png";
      out.logo_width = size;
      out.logo_height = size;
      out.logo_x = isRight ? Math.max(0, vidW - size - mx) : mx;
      out.logo_y = isBottom ? Math.max(0, vidH - size - my) : my;
    } else {
      out.logo_mode = "none";
    }
    return out;
  };

  const handlePopupLogoFile = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const b64 = await new Promise((resolve) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result || ""));
      r.onerror = () => resolve(null);
      r.readAsDataURL(file);
    });
    if (b64) {
      setLogoData(b64);
      setLogoFilename(file.name);
      setLogoEnabled(true);
    }
  };

  const handlePopupMusicFile = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const b64 = await new Promise((resolve) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result || ""));
      r.onerror = () => resolve(null);
      r.readAsDataURL(file);
    });
    if (b64) {
      setMusicData(b64);
      setMusicFilename(file.name);
      setMusicUrl("");
    }
  };

  const buildCurrentPayload = () => {
    const chosenSource = savedSources.find((s) => String(s.id) === String(selectedSourceId));
    const chosenVideo = savedVideos.find((v) => String(v.video_id) === String(selectedVideoId));
    const cleanDirectUrl = directVideoUrl.trim();

    if (targetKind === "source" && !selectedSourceId && savedSources.length > 0) {
      return { error: "Hãy chọn 1 Nguồn video đã lưu." };
    }
    if (targetKind === "series" && !selectedSeriesName) {
      return { error: "Hãy chọn 1 Bộ Series đã lưu." };
    }
    if (targetKind === "video" && !cleanDirectUrl && !selectedVideoId) {
      return { error: "Hãy chọn 1 Video từ thư viện hoặc dán link video." };
    }

    let targetLabel = "Nguồn video đã lưu";
    let coverPath = "";
    let rawThumb = "";
    if (targetKind === "series") {
      targetLabel = selectedSeriesName || "Series đã lưu";
      const serObj = savedSeries.find((sr) => sr.name === selectedSeriesName);
      coverPath = serObj?.cover_path || "";
    } else if (targetKind === "video") {
      if (cleanDirectUrl) {
        targetLabel = cleanDirectUrl.length > 52 ? `${cleanDirectUrl.slice(0, 52)}…` : cleanDirectUrl;
      } else if (chosenVideo) {
        targetLabel = chosenVideo.title || chosenVideo.video_id;
        coverPath = chosenVideo.cover_path || "";
        rawThumb = chosenVideo.thumbnail || "";
      }
    } else if (chosenSource) {
      targetLabel = chosenSource.name || "Nguồn video đã lưu";
      coverPath = chosenSource.cover_path || "";
    }

    return {
      payload: {
        target_kind: targetKind,
        source_id: targetKind === "source" && selectedSourceId ? Number(selectedSourceId) : null,
        series_name: targetKind === "series" ? selectedSeriesName : null,
        video_id: targetKind === "video" && !cleanDirectUrl ? selectedVideoId : null,
        video_url: targetKind === "video" && cleanDirectUrl ? cleanDirectUrl : (chosenVideo?.url || null),
        channel: targetKind === "video" && chosenVideo ? chosenVideo.channel : "default",
        target_label: targetLabel,
        cover_path: coverPath,
        thumbnail: rawThumb,
        max_videos: targetKind === "video" ? 1 : maxVideos,
        only_unprocessed: targetKind === "video" ? false : onlyUnprocessed,
        mode,
        blur_mode: blurMode,
        auto_brand_blur: true,
        gpu_boost_level: boostLevel,
        aspect_ratio: aspectRatio || null,
        voice,
        ...buildFullExtraProcessFields(1920, 1080),
        platforms: [...platforms],
        schedule_time: scheduleTime || null,
        thumbnail_template: (() => {
          if (!autoThumbEnabled) return { enabled: false };
          const custom = savedThumbLayouts.find((x) => x.id === autoThumbPreset);
          return custom
            ? { ...custom, enabled: true, auto_ctr: true }
            : { enabled: true, preset: autoThumbPreset, auto_ctr: true };
        })(),
      },
      previewThumb:
        (targetKind === "video" && chosenVideo ? thumbCache[`vid:${chosenVideo.video_id}`] : "") ||
        (targetKind === "source" && chosenSource ? thumbCache[`src:${chosenSource.id}`] : "") ||
        "",
    };
  };

  const executePipelineJob = useCallback(async (queueItemId, payload) => {
    if (!connected || !client) return;
    isRunningRef.current = true;
    setError("");
    setVideoUrl("");
    setDownloadUrl("");
    setThumbUrl("");
    try {
      const started = await client.json("/api/studio/auto-pipeline/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      setActiveRun(started);
      const runId = started.run_id;
      setQueue((prev) =>
        prev.map((q) =>
          q.id === queueItemId
            ? { ...q, run_id: runId, status: "running", progress: started.progress || 3, message: started.message || "Đang khởi chạy…" }
            : q,
        ),
      );
      if (started.current_video?.cover_path || started.current_video?.thumbnail) {
        const liveThumb = await resolveThumbPath(started.current_video.cover_path || started.current_video.thumbnail);
        if (liveThumb) {
          setThumbUrl(liveThumb);
          setThumbCache((prev) => ({ ...prev, [`run:${runId}`]: liveThumb }));
        }
      }

      for (let i = 0; i < 1800; i += 1) {
        await new Promise((r) => setTimeout(r, 2000));
        const st = await client.json(`/api/studio/auto-pipeline/status/${encodeURIComponent(runId)}`, { cache: "no-store" });
        setActiveRun(st);
        const liveCover = st.thumbnail?.data_url || st.current_video?.thumbnail_data_url || st.current_video?.cover_path || st.current_video?.thumbnail || "";
        if (liveCover && !thumbCache[`run:${runId}`]) {
          void resolveThumbPath(liveCover).then((u) => {
            if (u) setThumbCache((prev) => ({ ...prev, [`run:${runId}`]: u }));
          });
        }
        setQueue((prev) =>
          prev.map((q) =>
            q.id === queueItemId
              ? {
                  ...q,
                  run_id: runId,
                  status: st.status,
                  progress: st.progress || 0,
                  message: st.current_video?.message || st.message || "",
                  runObj: st,
                }
              : q,
          ),
        );
        if (st.status === "completed") {
          await resolveMedia(st);
          loadData();
          return;
        }
        if (st.status === "error") {
          setError(st.error || "Auto-Pipeline gặp lỗi.");
          loadData();
          return;
        }
      }
    } catch (err) {
      const msg = err?.message || "Không khởi động được Auto-Pipeline.";
      setError(msg);
      setQueue((prev) =>
        prev.map((q) => (q.id === queueItemId ? { ...q, status: "error", message: msg } : q)),
      );
    } finally {
      isRunningRef.current = false;
    }
  }, [connected, client, loadData, resolveMedia, resolveThumbPath, thumbCache]);

  // Auto-dequeue next pending item whenever nothing is running
  useEffect(() => {
    if (!connected || isRunningRef.current) return;
    const nextPending = queue.find((item) => item.status === "pending");
    if (nextPending) {
      void executePipelineJob(nextPending.id, nextPending.payload);
    }
  }, [queue, connected, executePipelineJob]);

  const enqueueTarget = (runImmediately) => {
    if (!connected || !client) {
      setError("Hãy kết nối Local Engine trước khi chạy Tự động hóa 1 Chạm.");
      return;
    }
    const built = buildCurrentPayload();
    if (built.error) {
      setError(built.error);
      return;
    }
    setError("");
    const newItem = {
      id: `q_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      label: built.payload.target_label,
      kind: built.payload.target_kind,
      platforms: built.payload.platforms,
      payload: built.payload,
      previewThumb: built.previewThumb,
      status: "pending",
      progress: 0,
      message: runImmediately && !isRunningRef.current ? "Đang khởi chạy…" : "Đang chờ trong hàng đợi…",
      run_id: null,
      runObj: null,
    };
    setQueue((prev) => [...prev, newItem]);
    if (runImmediately) {
      setNotice(isRunningRef.current ? `Đã thêm “${newItem.label}” vào hàng chờ (tự chạy ngay sau lượt hiện tại).` : `Đang chạy 1 chạm cho “${newItem.label}”…`);
    } else {
      setNotice(`Đã thêm “${newItem.label}” vào hàng chờ 1 Chạm.`);
    }
  };

  const launchAutoPipeline = (e) => {
    e.preventDefault();
    enqueueTarget(true);
  };

  const enqueueDirectVideo = ({ video = null, url = "", fullConfigOverride = null, modeOverride = null }, runImmediately = true) => {
    if (!connected || !client) {
      setError("Hãy kết nối Local Engine trước.");
      return;
    }
    const cleanUrl = String(url || video?.url || "").trim();
    const vidId = !url && video?.video_id ? String(video.video_id) : (video?.video_id ? String(video.video_id) : null);
    if (!cleanUrl && !vidId) {
      setError("Hãy dán link video Bilibili / Douyin / TikTok / YouTube hoặc chọn 1 video.");
      return;
    }
    setError("");
    const label = video?.title || (cleanUrl.length > 56 ? `${cleanUrl.slice(0, 56)}…` : cleanUrl) || vidId;
    const effectiveMode = modeOverride
      ? (modeOverride === "subtitle" ? "subtitle" : "voice")
      : mode;
    const baseExtras = buildFullExtraProcessFields(video?.width || 1920, video?.height || 1080);
    const mergedProcessFields = fullConfigOverride
      ? { ...baseExtras, ...fullConfigOverride }
      : baseExtras;
    const payload = {
      ...mergedProcessFields,
      target_kind: "video",
      source_id: null,
      series_name: null,
      video_id: vidId,
      video_url: cleanUrl || null,
      channel: video?.active_channel || video?.channel || "default",
      target_label: label,
      cover_path: video?.cover_path || "",
      thumbnail: video?.thumbnail || "",
      max_videos: 1,
      only_unprocessed: false,
      mode: effectiveMode,
      blur_mode: mergedProcessFields.blur_mode || blurMode,
      auto_brand_blur: mergedProcessFields.auto_brand_blur !== undefined ? mergedProcessFields.auto_brand_blur : true,
      gpu_boost_level: mergedProcessFields.gpu_boost_level ?? boostLevel,
      aspect_ratio: mergedProcessFields.aspect_ratio !== undefined ? (mergedProcessFields.aspect_ratio || null) : (aspectRatio || null),
      voice: mergedProcessFields.voice || voice,
      platforms: [...platforms],
      schedule_time: scheduleTime || null,
      thumbnail_template: (() => {
        if (!autoThumbEnabled) return { enabled: false };
        const custom = savedThumbLayouts.find((x) => x.id === autoThumbPreset);
        return custom
          ? { ...custom, enabled: true, auto_ctr: true }
          : { enabled: true, preset: autoThumbPreset, auto_ctr: true };
      })(),
    };
    const newItem = {
      id: `q-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      label,
      kind: "video",
      platforms: payload.platforms,
      payload,
      previewThumb: (video?.video_id ? thumbCache[`vid:${video.video_id}`] : "") || "",
      status: "pending",
      progress: 0,
      message: runImmediately && !isRunningRef.current ? "Đang khởi chạy…" : "Đang chờ trong hàng đợi…",
      run_id: null,
      runObj: null,
    };
    setQueue((prev) => [...prev, newItem]);
    setNotice(
      runImmediately
        ? (isRunningRef.current
          ? `Đã thêm “${label}” vào hàng chờ Auto Đăng (tự chạy ngay sau lượt hiện tại).`
          : `Đang chạy Xử lý AI & Auto Đăng cho “${label}”…`)
        : `Đã thêm “${label}” vào hàng chờ Auto Đăng.`,
    );
  };

  const removeQueueItem = (id) => {
    setQueue((prev) => prev.filter((item) => item.id !== id));
  };

  // Mở thẳng hộp thoại Thiết lập video ĐẦY ĐỦ 100% tính năng từ trang Nguồn video,
  // khi bấm "Bắt đầu xử lý" sẽ tự chạy Auto-Pipeline + Auto Đăng đa nền tảng!
  const openFullSourceConfigDialog = async ({ video = null, url = "" } = {}) => {
    if (!connected || !client) {
      setError("Hãy kết nối Local Engine trước.");
      return;
    }
    const cleanUrl = String(url || video?.url || "").trim();
    const vidId = String(video?.video_id || "").trim()
      || (cleanUrl.match(/BV[0-9A-Za-z]+/)?.[0] || `auto_${Date.now()}`);
    const targetVideoObj = {
      video_id: vidId,
      title: video?.title || cleanUrl || vidId,
      url: cleanUrl,
      channel: video?.active_channel || video?.channel || "default",
      duration: Number(video?.duration || 0),
      width: Number(video?.width || 0),
      height: Number(video?.height || 0),
      downloaded: Boolean(video?.video_id && !url),
    };
    try {
      const existing = document.getElementById("processConfigDialog");
      if (existing?.open) { existing.focus(); return; }
      const [{ openProcessConfig: openController }, dialogModule] = await Promise.all([
        import("../legacy/process-config-controller"),
        import("../legacy/process-config-dialog"),
      ]);
      const uiIcon = (name, size = 18) =>
        `<svg class="ui-icon" width="${size}" height="${size}" style="--icon-size:${size}px" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><use href="#ui-${name}"></use></svg>`;
      const formatDuration = (sec) => {
        const s = Math.max(0, Math.round(Number(sec) || 0));
        const m = Math.floor(s / 60);
        const r = s % 60;
        return `${m}:${String(r).padStart(2, "0")}`;
      };
      const formatVideoRatio = (w, h) => (w && h ? `${w}×${h}` : "Chưa rõ");
      const hiddenCard = document.createElement("div");
      hiddenCard.dataset.videoId = vidId;
      hiddenCard.style.display = "none";
      document.body.appendChild(hiddenCard);

      await openController(targetVideoObj, hiddenCard, mode === "subtitle" ? "subtitle" : "voiceover", {
        document,
        window,
        localStorage,
        uiIcon,
        formatDuration,
        formatVideoRatio,
        processConfigDefaults: {
          translation_model: translationModel,
          voice,
          blur_mode: blurMode,
          aspect_ratio: aspectRatio,
          subtitle_style: subtitleStyle,
          subtitle_box_color: subtitleBoxColor,
          subtitle_y_pct: subtitleYPct,
          source_subtitle_mode: sourceSubtitleMode,
          original_volume: originalVolume,
          voice_volume: voiceVolume,
          tts_speed: ttsSpeed,
        },
        downloadVideo: async (vObj) => {
          await client.json("/api/download", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              video_id: vObj.video_id,
              channel: vObj.channel || "default",
              url: vObj.url || cleanUrl,
              title: vObj.title || "",
            }),
            timeoutMs: 120000,
          });
          vObj.downloaded = true;
          return true;
        },
        processVideo: async (vObj, _cardEl, chosenMode, fullConfig) => {
          hiddenCard.remove();
          enqueueDirectVideo(
            {
              video: { ...targetVideoObj, ...vObj },
              url: vObj.url || cleanUrl,
              fullConfigOverride: fullConfig || {},
              modeOverride: chosenMode,
            },
            true,
          );
        },
        ensureProcessConfigDialog: async () => dialogModule.createProcessConfigDialog({ document, uiIcon }),
      });
      const dlg = document.getElementById("processConfigDialog");
      dlg?.addEventListener("close", () => hiddenCard.remove(), { once: true });
    } catch (err) {
      setError(err?.message || "Chưa mở được hộp thoại Thiết lập đầy đủ.");
    }
  };

  const stopPipelineRun = async (runId, queueItemId = null) => {
    if (!runId || !client) return;
    try {
      const res = await client.json(`/api/studio/auto-pipeline/stop/${encodeURIComponent(runId)}`, {
        method: "POST",
      });
      if (res?.run && activeRun?.run_id === runId) {
        setActiveRun(res.run);
      }
      setQueue((prev) =>
        prev.map((q) =>
          (q.run_id === runId || (queueItemId && q.id === queueItemId))
            ? { ...q, status: "stopped", message: "Đã dừng theo yêu cầu." }
            : q,
        ),
      );
      setNotice("Đã dừng tiến trình Auto-Pipeline.");
    } catch (err) {
      setError(err?.message || "Chưa dừng được tiến trình.");
    }
  };

  const applyStyleTemplateToAuto = (tplId) => {
    const tpl = savedStyleTemplates.find((t) => t.id === tplId);
    if (!tpl?.config) return;
    const c = tpl.config;
    setMode(c.mode === "subtitle" ? "subtitle" : "voice");
    if (c.aspect_ratio !== undefined) setAspectRatio(c.aspect_ratio || "");
    if (c.subtitle_style) setSubtitleStyle(c.subtitle_style);
    if (c.subtitle_box_color) setSubtitleBoxColor(c.subtitle_box_color);
    if (c.subtitle_y_pct) setSubtitleYPct(Number(c.subtitle_y_pct));
    if (c.source_subtitle_mode) setSourceSubtitleMode(c.source_subtitle_mode);
    if (c.blur_mode) setBlurMode(c.blur_mode);
    if (c.translation_model) setTranslationModel(c.translation_model);
    if (c.voice) setVoice(c.voice);
    if (c.tts_speed !== undefined) setTtsSpeed(Number(c.tts_speed));
    if (c.original_volume !== undefined) setOriginalVolume(Number(c.original_volume));
    if (c.voice_volume !== undefined) setVoiceVolume(Number(c.voice_volume));
    if (c.logo_enabled && c.logo_data) {
      setLogoEnabled(true);
      setLogoData(c.logo_data);
      setLogoFilename(c.logo_filename || "template_logo.png");
      setLogoShape(c.logo_shape === "circle" ? "circle" : "rect");
      if (c.logo_region_pct) {
        const isR = Number(c.logo_region_pct.x) >= 50;
        const isB = Number(c.logo_region_pct.y) >= 60;
        setLogoCorner(isR ? (isB ? "br" : "tr") : (isB ? "bl" : "tl"));
      }
    }
    setNotice(`Đã nạp Mẫu Video AI “${tpl.name}” vào cấu hình Auto Đăng.`);
  };

  const uploadCustomVoice = async (e) => {
    e.preventDefault();
    if (!cloneName.trim() || !cloneFile || !client) {
      setError("Vui lòng nhập tên giọng và chọn file âm thanh mẫu (8–15 giây).");
      return;
    }
    setCloneBusy(true);
    setError("");
    setNotice("");
    try {
      const b64 = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ""));
        reader.onerror = () => reject(new Error("Không đọc được file âm thanh."));
        reader.readAsDataURL(cloneFile);
      });
      const res = await client.json("/api/voices/custom/upload", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: cloneName.trim(),
          ref_text: cloneRefText.trim(),
          filename: cloneFile.name,
          audio_base64: b64,
        }),
      });
      setNotice(`Đã lưu giọng thương hiệu “${res.voice.name}” (${res.voice.duration_sec}s · 24kHz WAV)!`);
      setCloneName("");
      setCloneRefText("");
      setCloneFile(null);
      loadData();
    } catch (err) {
      setError(err?.message || "Không lưu được giọng nói mẫu.");
    } finally {
      setCloneBusy(false);
    }
  };

  const removeCustomVoice = async (id) => {
    if (!client) return;
    try {
      await client.json(`/api/voices/custom/${encodeURIComponent(id)}`, { method: "DELETE" });
      loadData();
    } catch {}
  };

  const openOutputFolder = async () => {
    try {
      await client.json("/api/desktop/open-folder", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ target: "output" }),
      });
    } catch {}
  };

  const pillBtn = (active) => ({
    padding: "6px 12px",
    borderRadius: "7px 2px 7px 2px",
    border: `1px solid ${active ? "rgb(239 68 68 / 62%)" : "rgb(255 255 255 / 12%)"}`,
    background: active ? "rgb(220 38 38 / 18%)" : "rgb(255 255 255 / 4%)",
    color: active ? "#fecaca" : "#cbd5e1",
    fontSize: "12px",
    fontWeight: active ? 700 : 500,
    cursor: "pointer",
  });

  const selectedVideoObj = savedVideos.find((v) => String(v.video_id) === String(selectedVideoId));
  const selectedVideoThumb = selectedVideoObj ? thumbCache[`vid:${selectedVideoObj.video_id}`] : "";
  const activeRunThumb = thumbUrl || (activeRun?.run_id ? thumbCache[`run:${activeRun.run_id}`] : "") || activeRun?.thumbnail?.data_url || "";
  const pendingCount = queue.filter((q) => q.status === "pending").length;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
      {/* HERO BANNER */}
      <section
        className="panel"
        style={{
          padding: "18px 20px",
          border: "1px solid rgb(239 68 68 / 42%)",
          background: "linear-gradient(135deg, rgba(220, 38, 38, 0.16), rgba(239, 68, 68, 0.05) 45%, #111114 100%)",
        }}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "12px", flexWrap: "wrap" }}>
          <div>
            <span style={{ display: "inline-block", padding: "2px 9px", borderRadius: "6px 2px 6px 2px", background: "rgba(220,38,38,0.22)", border: "1px solid rgba(239,68,68,0.5)", color: "#fca5a5", fontSize: "10.5px", fontWeight: 800, letterSpacing: "0.05em", marginBottom: "6px" }}>
              ★ AUTO-PIPELINE 1 CHẠM · NGUỒN · SERIES · 1 VIDEO LẺ
            </span>
            <h2 style={{ margin: 0, fontSize: "18px" }}>Tự động hóa trọn gói “1 Chạm” kèm Hàng chờ</h2>
            <p className="muted" style={{ margin: "4px 0 0", fontSize: "12.5px" }}>
              Chọn Nguồn đã lưu, Bộ Series hoặc 1 Video lẻ → thêm vào hàng chờ hoặc chạy ngay: Tải → Xóa chữ → Dịch &amp; Voice → Cắt Thumbnail thật → Chọn nền tảng đăng tùy ý.
            </p>
          </div>
          <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
            <button type="button" aria-pressed={tab === "pipeline"} style={pillBtn(tab === "pipeline")} onClick={() => setTab("pipeline")}>
              ⚡ Auto-Pipeline 1 Chạm
            </button>
            <button type="button" aria-pressed={tab === "voice"} style={pillBtn(tab === "voice")} onClick={() => setTab("voice")}>
              🎙 Nhân bản giọng nói 10s ({customVoices.length})
            </button>
          </div>
        </div>

        {/* 5-Stage Flow Ribbon */}
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: "8px", marginTop: "14px" }}>
          {STEP_LABELS.map((lbl, idx) => {
            const st = activeRun?.stages?.[idx]?.status;
            const isDone = st === "done";
            const isRun = st === "running";
            return (
              <div
                key={lbl}
                style={{
                  padding: "7px 10px",
                  borderRadius: "8px 2px 8px 2px",
                  border: `1px solid ${isDone ? "rgb(239 68 68 / 58%)" : isRun ? "rgb(251 191 36 / 55%)" : "rgb(255 255 255 / 10%)"}`,
                  background: isDone ? "rgb(220 38 38 / 16%)" : isRun ? "rgb(251 191 36 / 12%)" : "rgba(11,11,14,0.62)",
                  fontSize: "11.5px",
                  fontWeight: 700,
                  color: isDone ? "#fecaca" : isRun ? "#fde68a" : "#cbd5e1",
                }}
              >
                {isDone ? "✓ " : isRun ? "● " : ""}{lbl}
              </div>
            );
          })}
        </div>

        {/* DIRECT LINK BAR (NHƯ TRANG NGUỒN VIDEO NHƯNG AUTO ĐĂNG) */}
        {tab === "pipeline" && (
          <div style={{ display: "flex", gap: "8px", marginTop: "14px", flexWrap: "wrap", alignItems: "center" }}>
            <input
              type="url"
              value={directVideoUrl}
              onChange={(e) => { setDirectVideoUrl(e.target.value); setTargetKind("video"); }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && directVideoUrl.trim()) {
                  e.preventDefault();
                  enqueueDirectVideo({ url: directVideoUrl.trim() }, true);
                }
              }}
              placeholder="Dán link video Bilibili / Douyin / TikTok / YouTube để Xử lý AI & Auto Đăng ngay (y hệt Nguồn video)..."
              style={{
                flex: "1 1 320px",
                minHeight: "42px",
                padding: "0 14px",
                borderRadius: "10px",
                border: "1px solid rgb(239 68 68 / 45%)",
                background: "rgba(9, 10, 14, 0.9)",
                color: "#f8fafc",
                fontSize: "13px",
              }}
            />
            <button
              type="button"
              className="btn primary"
              disabled={!connected || !directVideoUrl.trim()}
              onClick={() => openFullSourceConfigDialog({ video: null, url: directVideoUrl.trim() })}
              style={{ minHeight: "42px", padding: "0 16px", fontWeight: 800, fontSize: "13px" }}
            >
              ⚡ Xử lý &amp; Auto Đăng
            </button>
            <button
              type="button"
              className="btn secondary"
              disabled={!connected || !directVideoUrl.trim()}
              onClick={() => enqueueDirectVideo({ url: directVideoUrl.trim() }, false)}
              style={{ minHeight: "42px", padding: "0 14px", fontWeight: 700, fontSize: "12.5px" }}
            >
              + Hàng chờ Auto
            </button>
          </div>
        )}
      </section>

      {error && <p role="alert" style={{ color: "#fda4af", margin: 0, fontSize: "12.5px" }}>{error}</p>}
      {notice && <p role="status" style={{ color: "#fca5a5", margin: 0, fontSize: "12.5px" }}>{notice}</p>}

      {tab === "pipeline" && (
        <div style={{ display: "grid", gridTemplateColumns: "minmax(320px, 1fr) minmax(0, 1.3fr)", gap: "14px", alignItems: "start" }}>
          {/* LEFT COLUMN: Config Form + Live Queue & Real-Thumbnail Progress Box */}
          <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
            <form className="panel" onSubmit={launchAutoPipeline} style={{ padding: "16px 18px", display: "flex", flexDirection: "column", gap: "11px" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <strong style={{ fontSize: "14px" }}>Chọn Nguồn, Series hoặc 1 Video lẻ</strong>
                <button type="button" className="btn" style={{ padding: "2px 8px", fontSize: "11px" }} onClick={loadData} disabled={!connected}>Làm mới</button>
              </div>

              {/* 3 Target Mode Tabs */}
              <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: "6px" }}>
                <button type="button" aria-pressed={targetKind === "source"} style={{ ...pillBtn(targetKind === "source"), padding: "6px 6px", fontSize: "11.5px" }} onClick={() => setTargetKind("source")}>
                  Nguồn ({savedSources.length})
                </button>
                <button type="button" aria-pressed={targetKind === "series"} style={{ ...pillBtn(targetKind === "series"), padding: "6px 6px", fontSize: "11.5px" }} onClick={() => setTargetKind("series")}>
                  Series ({savedSeries.length})
                </button>
                <button type="button" aria-pressed={targetKind === "video"} style={{ ...pillBtn(targetKind === "video"), padding: "6px 6px", fontSize: "11.5px" }} onClick={() => setTargetKind("video")}>
                  1 Video lẻ ({savedVideos.length})
                </button>
              </div>

              {targetKind === "source" && (
                <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
                  <span>Chọn Nguồn video đã lưu</span>
                  <select
                    value={selectedSourceId}
                    onChange={(e) => setSelectedSourceId(e.target.value)}
                    style={{ minHeight: "38px", padding: "0 10px", borderRadius: "8px 2px 8px 2px", border: "1px solid rgb(239 68 68 / 42%)", background: "#0d0d10", color: "#f8fafc" }}
                  >
                    {savedSources.length === 0 && <option value="">Chưa có nguồn đã lưu (hãy lưu 1 kênh ở trang Nguồn video)</option>}
                    {savedSources.map((s) => (
                      <option key={s.id} value={String(s.id)}>
                        {s.name}{s.video_count ? ` (${s.video_count} video)` : ""}
                      </option>
                    ))}
                  </select>
                </label>
              )}

              {targetKind === "series" && (
                <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
                  <span>Chọn Bộ Series</span>
                  <select
                    value={selectedSeriesName}
                    onChange={(e) => setSelectedSeriesName(e.target.value)}
                    style={{ minHeight: "38px", padding: "0 10px", borderRadius: "8px 2px 8px 2px", border: "1px solid rgb(239 68 68 / 42%)", background: "#0d0d10", color: "#f8fafc" }}
                  >
                    {savedSeries.length === 0 && <option value="">Chưa có Series nào (hãy tạo ở mục Series)</option>}
                    {savedSeries.map((sr) => (
                      <option key={sr.name} value={sr.name}>
                        {sr.name}{sr.video_count ? ` (${sr.video_count} tập)` : ""}
                      </option>
                    ))}
                  </select>
                </label>
              )}

              {targetKind === "video" && (
                <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                  <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
                    <span>Chọn nhanh 1 video từ thư viện / nguồn đã tải</span>
                    <select
                      value={selectedVideoId}
                      onChange={(e) => { setSelectedVideoId(e.target.value); setDirectVideoUrl(""); }}
                      style={{ minHeight: "38px", padding: "0 10px", borderRadius: "8px 2px 8px 2px", border: "1px solid rgb(239 68 68 / 42%)", background: "#0d0d10", color: "#f8fafc" }}
                    >
                      {savedVideos.length === 0 && <option value="">Chưa có video nào trong thư viện — dán link bên dưới</option>}
                      {savedVideos.map((v) => (
                        <option key={v.video_id} value={v.video_id}>
                          {v.title}{v.voice_done ? " ✓" : ""}
                        </option>
                      ))}
                    </select>
                  </label>
                  {selectedVideoObj && !directVideoUrl.trim() && (
                    <div style={{ display: "flex", gap: "9px", alignItems: "center", padding: "7px 9px", borderRadius: "8px 2px 8px 2px", background: "rgba(255,255,255,0.03)", border: "1px solid rgba(255,255,255,0.09)" }}>
                      {selectedVideoThumb ? (
                        <img src={selectedVideoThumb} alt={selectedVideoObj.title} style={{ width: "68px", height: "42px", objectFit: "cover", borderRadius: "6px 2px 6px 2px", flexShrink: 0, background: "#000" }} />
                      ) : (
                        <div style={{ width: "68px", height: "42px", borderRadius: "6px 2px 6px 2px", background: "#18181f", display: "grid", placeItems: "center", fontSize: "10px", color: "#94a3b8", flexShrink: 0 }}>Video</div>
                      )}
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ fontSize: "11.5px", fontWeight: 700, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{selectedVideoObj.title}</div>
                        <small className="muted" style={{ fontSize: "10.5px" }}>Kênh: {selectedVideoObj.channel || "default"}</small>
                      </div>
                    </div>
                  )}
                  <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
                    <span>Hoặc dán trực tiếp link 1 video (Bilibili / Douyin / TikTok / YouTube)</span>
                    <input
                      type="url"
                      value={directVideoUrl}
                      onChange={(e) => setDirectVideoUrl(e.target.value)}
                      placeholder="https://www.bilibili.com/video/BV... hoặc link YouTube / Douyin"
                      style={{ minHeight: "36px", padding: "0 10px", borderRadius: "8px 2px 8px 2px", border: "1px solid rgb(255 255 255 / 14%)", background: "#0d0d10", color: "#f8fafc", fontSize: "12px" }}
                    />
                  </label>
                </div>
              )}

              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
                {targetKind !== "video" ? (
                  <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
                    <span>Số video chạy mỗi lượt</span>
                    <select value={String(maxVideos)} onChange={(e) => setMaxVideos(Number(e.target.value))} style={{ minHeight: "36px", padding: "0 8px", borderRadius: "8px 2px 8px 2px", border: "1px solid rgb(255 255 255 / 14%)", background: "#0d0d10", color: "#f8fafc" }}>
                      <option value="1">1 video mới nhất</option>
                      <option value="3">3 video nối tiếp</option>
                      <option value="5">5 video nối tiếp</option>
                      <option value="10">10 video (Cả series)</option>
                    </select>
                  </label>
                ) : (
                  <div style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
                    <span>Phạm vi chạy</span>
                    <div style={{ minHeight: "36px", display: "flex", alignItems: "center", padding: "0 10px", borderRadius: "8px 2px 8px 2px", border: "1px solid rgb(239 68 68 / 32%)", background: "rgba(220,38,38,0.08)", color: "#fecaca", fontSize: "12px", fontWeight: 600 }}>
                      1 video đã chọn
                    </div>
                  </div>
                )}
                <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
                  <span>Chế độ xử lý AI</span>
                  <select value={mode} onChange={(e) => setMode(e.target.value)} style={{ minHeight: "36px", padding: "0 8px", borderRadius: "8px 2px 8px 2px", border: "1px solid rgb(255 255 255 / 14%)", background: "#0d0d10", color: "#f8fafc" }}>
                    <option value="voice">Vietsub + Lồng tiếng AI</option>
                    <option value="subtitle">Chỉ Vietsub (Giữ tiếng gốc)</option>
                  </select>
                </label>
              </div>

              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
                <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
                  <span>Xóa chữ / Logo gốc</span>
                  <select value={blurMode} onChange={(e) => setBlurMode(e.target.value)} style={{ minHeight: "36px", padding: "0 8px", borderRadius: "8px 2px 8px 2px", border: "1px solid rgb(255 255 255 / 14%)", background: "#0d0d10", color: "#f8fafc" }}>
                    <option value="delogo">Xóa nội suy (Delogo — nhanh)</option>
                    <option value="blur">Làm mờ (Boxblur)</option>
                    <option value="inpaint">Xóa sạch AI (LaMa HD)</option>
                  </select>
                </label>
                <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
                  <span>Khung hình xuất</span>
                  <select value={aspectRatio} onChange={(e) => setAspectRatio(e.target.value)} style={{ minHeight: "36px", padding: "0 8px", borderRadius: "8px 2px 8px 2px", border: "1px solid rgb(255 255 255 / 14%)", background: "#0d0d10", color: "#f8fafc" }}>
                    <option value="">Giữ tỷ lệ gốc</option>
                    <option value="shorts">Dọc 9:16 (Shorts / TikTok)</option>
                    <option value="youtube">Ngang 16:9 (YouTube)</option>
                  </select>
                </label>
              </div>

              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
                <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
                  <span>Giọng đọc AI / Thương hiệu</span>
                  <select value={voice} onChange={(e) => setVoice(e.target.value)} style={{ minHeight: "36px", padding: "0 8px", borderRadius: "8px 2px 8px 2px", border: "1px solid rgb(255 255 255 / 14%)", background: "#0d0d10", color: "#f8fafc" }}>
                    <option value="Trúc Ly">Trúc Ly (Nữ truyền cảm)</option>
                    <option value="Hoài My">Hoài My (Nữ chuẩn)</option>
                    <option value="Nam Minh">Nam Minh (Nam review)</option>
                    {customVoices.map((cv) => (
                      <option key={cv.id} value={`clone:${cv.id}`}>🎙 {cv.name} ({cv.duration_sec}s)</option>
                    ))}
                  </select>
                </label>
                <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
                  <span>Boost GPU: <strong>{boostLevel}%</strong></span>
                  <input type="range" min="0" max="100" step="5" value={boostLevel} onChange={(e) => setBoostLevel(Number(e.target.value))} style={{ marginTop: "8px", accentColor: "#ef4444" }} />
                </label>
              </div>

              {targetKind !== "video" && (
                <label style={{ display: "inline-flex", alignItems: "center", gap: "7px", fontSize: "12px", cursor: "pointer" }}>
                  <input type="checkbox" checked={onlyUnprocessed} onChange={(e) => setOnlyUnprocessed(e.target.checked)} style={{ accentColor: "#ef4444" }} />
                  <span>Tự bỏ qua các video đã xuất thành phẩm trước đó</span>
                </label>
              )}

              {/* Selective Platform Picker (not forcing all 3) */}
              <div style={{ display: "flex", flexDirection: "column", gap: "6px", fontSize: "12px" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
                  <span>Chọn nền tảng đăng ({formatPlatformsLabel(platforms)})</span>
                  <button
                    type="button"
                    style={{ ...pillBtn(platforms.length === 0), padding: "3px 8px", fontSize: "11px" }}
                    onClick={() => setPlatforms([])}
                  >
                    {platforms.length === 0 ? "✓ " : ""}Chỉ xuất máy
                  </button>
                </div>
                <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", alignItems: "center" }}>
                  {PLATFORM_OPTIONS.map((opt) => (
                    <button key={opt.key} type="button" aria-pressed={platforms.includes(opt.key)} style={pillBtn(platforms.includes(opt.key))} onClick={() => togglePlatform(opt.key)}>
                      {platforms.includes(opt.key) ? "✓ " : ""}{opt.label}
                    </button>
                  ))}
                  {platforms.length > 0 && (
                    <input
                      type="time"
                      value={scheduleTime}
                      onChange={(e) => setScheduleTime(e.target.value)}
                      title="Hẹn giờ đăng (để trống = sẵn sàng ngay khi xong)"
                      style={{ minHeight: "30px", padding: "0 8px", borderRadius: "7px 2px 7px 2px", border: "1px solid rgb(255 255 255 / 14%)", background: "#0d0d10", color: "#f8fafc", fontSize: "12px" }}
                    />
                  )}
                </div>
              </div>

              {/* Quick Thumbnail Layout Box (Auto CTR Hot) */}
              <div style={{ display: "flex", flexDirection: "column", gap: "6px", padding: "8px 10px", borderRadius: "8px 2px 8px 2px", border: "1px solid rgb(255 255 255 / 10%)", background: "rgba(255,255,255,0.025)", fontSize: "12px" }}>
                <label style={{ display: "inline-flex", alignItems: "center", gap: "7px", cursor: "pointer", fontWeight: 600 }}>
                  <input type="checkbox" checked={autoThumbEnabled} onChange={(e) => setAutoThumbEnabled(e.target.checked)} style={{ accentColor: "#ef4444" }} />
                  <span>🖼 Tự tạo Thumbnail 1280×720 (chỉ thay chữ CTR hot tự động)</span>
                </label>
                {autoThumbEnabled && (
                  <select
                    aria-label="Chọn bố cục Thumbnail nhanh"
                    value={autoThumbPreset}
                    onChange={(e) => setAutoThumbPreset(e.target.value)}
                    style={{ minHeight: "32px", padding: "0 8px", borderRadius: "7px 2px 7px 2px", border: "1px solid rgb(255 255 255 / 14%)", background: "#0d0d10", color: "#f8fafc", fontSize: "11.5px" }}
                  >
                    <option value="review">Bố cục: Review phim (Đỏ · Vàng nổi)</option>
                    <option value="shock">Bố cục: Sốc / Drama (Cam · Vàng)</option>
                    <option value="top">Bố cục: Top danh sách (Xanh · Trắng)</option>
                    <option value="mystery">Bố cục: Bí ẩn (Tím · Vàng)</option>
                    <option value="breaking">Bố cục: Tin nóng (Đỏ đậm)</option>
                    <option value="minimal">Bố cục: Tối giản</option>
                    {savedThumbLayouts.map((lay) => (
                      <option key={lay.id} value={lay.id}>★ Mẫu của bạn: {lay.name}</option>
                    ))}
                  </select>
                )}
              </div>

              {/* Action Buttons: Run Now + Add to Queue + Full Nguồn-video Dialog */}
              <button
                type="button"
                className="btn secondary"
                disabled={!connected}
                onClick={() => openFullSourceConfigDialog({ video: selectedVideoObj || null, url: directVideoUrl.trim() || selectedVideoObj?.url || "" })}
                style={{ minHeight: "36px", fontSize: "12px", fontWeight: 700, borderColor: "rgb(239 68 68 / 45%)", color: "#fecaca" }}
              >
                ⚙ Mở đầy đủ tính năng như Nguồn video (Vẽ vùng · Logo · Nhạc · Chữ phụ · AI)
              </button>
              <div style={{ display: "grid", gridTemplateColumns: "1.35fr 1fr", gap: "8px" }}>
                <button
                  type="submit"
                  className="btn primary"
                  disabled={!connected}
                  style={{ minHeight: "42px", fontSize: "13px", fontWeight: 800 }}
                >
                  {activeRun?.status === "running"
                    ? `Đang chạy (${activeRun.progress || 0}%)…`
                    : "⚡ Chạy 1 Chạm Ngay"}
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={!connected}
                  onClick={() => enqueueTarget(false)}
                  style={{ minHeight: "42px", fontSize: "12.5px", fontWeight: 700, borderColor: "rgb(239 68 68 / 45%)", color: "#fecaca" }}
                >
                  + Thêm hàng chờ{pendingCount > 0 ? ` (${pendingCount})` : ""}
                </button>
              </div>
            </form>

            {/* LEFT PROGRESS & QUEUE BOX WITH REAL THUMBNAILS */}
            <section className="panel" style={{ padding: "14px 16px", display: "flex", flexDirection: "column", gap: "10px" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px" }}>
                <strong style={{ fontSize: "13.5px" }}>Hàng chờ &amp; Tiến độ xử lý ({queue.length})</strong>
                {queue.some((q) => q.status === "completed" || q.status === "error") && (
                  <button
                    type="button"
                    className="btn"
                    style={{ padding: "2px 8px", fontSize: "11px" }}
                    onClick={() => setQueue((prev) => prev.filter((q) => q.status === "running" || q.status === "pending"))}
                  >
                    Dọn mục xong
                  </button>
                )}
              </div>

              {queue.length === 0 ? (
                <div style={{ padding: "12px 10px", borderRadius: "8px 2px 8px 2px", background: "rgba(255,255,255,0.025)", border: "1px dashed rgba(255,255,255,0.12)", fontSize: "12px" }} className="muted">
                  Chưa có mục nào trong hàng chờ. Chọn Nguồn / Series / 1 Video lẻ ở trên rồi bấm <strong>Chạy 1 Chạm</strong> hoặc <strong>+ Thêm hàng chờ</strong> — ảnh thật &amp; % tiến độ từng video sẽ hiện trực tiếp tại đây.
                </div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                  {queue.map((item) => {
                    const itemThumb =
                      (item.run_id ? thumbCache[`run:${item.run_id}`] : "") ||
                      item.runObj?.thumbnail?.data_url ||
                      item.previewThumb ||
                      "";
                    const isRun = item.status === "running";
                    const isDone = item.status === "completed";
                    const isErr = item.status === "error";
                    return (
                      <div
                        key={item.id}
                        onClick={() => {
                          if (item.runObj) {
                            setActiveRun(item.runObj);
                            void resolveMedia(item.runObj);
                          }
                        }}
                        style={{
                          display: "flex",
                          gap: "10px",
                          alignItems: "center",
                          padding: "8px 10px",
                          borderRadius: "9px 3px 9px 3px",
                          border: `1px solid ${isRun ? "rgb(251 191 36 / 55%)" : isDone ? "rgb(239 68 68 / 48%)" : isErr ? "rgb(244 63 94 / 55%)" : "rgb(255 255 255 / 10%)"}`,
                          background: isRun ? "rgba(251, 191, 36, 0.08)" : "rgba(255, 255, 255, 0.03)",
                          cursor: item.runObj ? "pointer" : "default",
                        }}
                      >
                        {itemThumb ? (
                          <img
                            src={itemThumb}
                            alt={item.label}
                            style={{ width: "74px", height: "46px", objectFit: "cover", borderRadius: "6px 2px 6px 2px", flexShrink: 0, background: "#000", border: "1px solid rgba(255,255,255,0.12)" }}
                          />
                        ) : (
                          <div style={{ width: "74px", height: "46px", borderRadius: "6px 2px 6px 2px", background: "#14141a", border: "1px solid rgba(255,255,255,0.08)", display: "grid", placeItems: "center", fontSize: "10px", color: "#94a3b8", flexShrink: 0 }}>
                            {item.kind === "video" ? "1 Video" : item.kind === "series" ? "Series" : "Nguồn"}
                          </div>
                        )}
                        <div style={{ minWidth: 0, flex: 1, display: "flex", flexDirection: "column", gap: "4px" }}>
                          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "6px" }}>
                            <strong style={{ fontSize: "12px", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                              {item.label}
                            </strong>
                            <span style={{ fontSize: "11px", fontWeight: 800, color: isDone ? "#fca5a5" : isRun ? "#fde68a" : isErr ? "#fb7185" : "#94a3b8", flexShrink: 0 }}>
                              {isDone ? "100%" : isErr ? "Lỗi" : isRun ? `${item.progress || 0}%` : "Chờ"}
                            </span>
                          </div>
                          <div style={{ height: "5px", borderRadius: "999px", background: "rgba(255,255,255,0.1)", overflow: "hidden" }}>
                            <div style={{ height: "100%", width: `${isDone ? 100 : Math.max(isRun ? 6 : 0, item.progress || 0)}%`, background: isErr ? "#f43f5e" : "linear-gradient(90deg, #dc2626, #ef4444)", transition: "width 250ms ease" }} />
                          </div>
                          <div style={{ display: "flex", justifyContent: "space-between", gap: "6px", fontSize: "10.5px" }} className="muted">
                            <span style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{item.message || "Đang chờ…"}</span>
                            <span style={{ flexShrink: 0, color: "#fca5a5" }}>{formatPlatformsLabel(item.platforms)}</span>
                          </div>
                        </div>
                        {isRun && item.run_id ? (
                          <button
                            type="button"
                            className="btn secondary"
                            style={{ padding: "3px 8px", fontSize: "11px", flexShrink: 0, borderColor: "rgb(239 68 68 / 55%)", color: "#fca5a5" }}
                            onClick={(ev) => { ev.stopPropagation(); stopPipelineRun(item.run_id, item.id); }}
                            title="Dừng tiến trình đang chạy"
                          >
                            ⏹ Dừng
                          </button>
                        ) : item.status === "pending" && (
                          <button
                            type="button"
                            className="btn"
                            style={{ padding: "2px 7px", fontSize: "11px", flexShrink: 0 }}
                            onClick={(ev) => { ev.stopPropagation(); removeQueueItem(item.id); }}
                            title="Xóa khỏi hàng chờ"
                          >
                            ✕
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>

          {/* RIGHT COLUMN: Nguồn-video style 16:9 Video Grid OR Live 5-Stage Progress & Output */}
          <section className="panel" style={{ padding: "16px 18px", display: "flex", flexDirection: "column", gap: "12px" }}>
            {!activeRun ? (
              <>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
                  <div>
                    <strong style={{ display: "block", fontSize: "15px" }}>Video sẵn sàng Xử lý &amp; Auto Đăng ({savedVideos.length})</strong>
                    <small className="muted" style={{ fontSize: "12px" }}>
                      Bấm <strong>⚡ Xử lý &amp; Auto Đăng</strong> trên bất kỳ thẻ nào — chạy trọn gói Vietsub/Voice + Thumbnail + SEO + tự đăng ({formatPlatformsLabel(platforms)}).
                    </small>
                  </div>
                  <input
                    type="text"
                    value={videoSearch}
                    onChange={(e) => setVideoSearch(e.target.value)}
                    placeholder="Tìm video..."
                    style={{
                      minHeight: "34px",
                      padding: "0 10px",
                      borderRadius: "8px",
                      border: "1px solid rgba(255,255,255,0.14)",
                      background: "#0d0d10",
                      color: "#f8fafc",
                      fontSize: "12px",
                      width: "200px",
                    }}
                  />
                </div>

                {savedVideos.length === 0 ? (
                  <div style={{ padding: "28px 16px", textAlign: "center", borderRadius: "12px", border: "1px dashed rgba(255,255,255,0.14)", background: "rgba(255,255,255,0.02)" }}>
                    <strong style={{ display: "block", fontSize: "14px" }}>Dán link video ở thanh phía trên để Xử lý &amp; Auto Đăng ngay</strong>
                    <p className="muted" style={{ fontSize: "12px", marginTop: "6px" }}>
                      Hệ thống sẽ tự động tải video, xóa sub/watermark, dịch &amp; lồng tiếng, cắt Thumbnail 1280×720, viết SEO và tự đăng lên {formatPlatformsLabel(platforms)}.
                    </p>
                  </div>
                ) : (
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))", gap: "12px", maxHeight: "560px", overflowY: "auto", paddingRight: "2px" }}>
                    {savedVideos
                      .filter((v) => !videoSearch.trim() || `${v.title || ""} ${v.video_id || ""}`.toLowerCase().includes(videoSearch.trim().toLowerCase()))
                      .slice(0, 30)
                      .map((v) => {
                        const cardThumb = thumbCache[`vid:${v.video_id}`] || "";
                        return (
                          <article
                            key={v.video_id}
                            style={{
                              display: "flex",
                              flexDirection: "column",
                              borderRadius: "12px",
                              overflow: "hidden",
                              border: "1px solid rgba(255,255,255,0.1)",
                              background: "rgba(14, 16, 22, 0.92)",
                            }}
                          >
                            <div style={{ position: "relative", width: "100%", aspectRatio: "16 / 9", background: "#090b10", overflow: "hidden" }}>
                              <AutoVideoThumb video={v} client={client} cachedThumb={cardThumb} />
                              {v.voice_done && (
                                <span style={{ position: "absolute", top: 6, right: 6, padding: "2px 7px", borderRadius: 6, fontSize: 10, fontWeight: 700, background: "rgba(16,185,129,0.9)", color: "#fff" }}>
                                  ✓ Đã xuất
                                </span>
                              )}
                            </div>
                            <div style={{ padding: "10px", display: "flex", flexDirection: "column", gap: "8px", flex: 1 }}>
                              <div style={{ fontSize: "12.5px", fontWeight: 700, lineHeight: 1.35, display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden" }}>
                                {v.title || v.video_id}
                              </div>
                              <div className="muted" style={{ fontSize: "10.5px" }}>{v.video_id} · {v.channel || "default"}</div>
                              <div style={{ display: "grid", gridTemplateColumns: "1fr auto", gap: "6px", marginTop: "auto" }}>
                                <button
                                  type="button"
                                  className="btn primary"
                                  disabled={!connected}
                                  style={{ padding: "6px 8px", fontSize: "11.5px", fontWeight: 700 }}
                                  onClick={() => openFullSourceConfigDialog({ video: v, url: v.url || "" })}
                                >
                                  ⚡ Xử lý &amp; Auto Đăng
                                </button>
                                <button
                                  type="button"
                                  className="btn secondary"
                                  disabled={!connected}
                                  style={{ padding: "6px 8px", fontSize: "11px" }}
                                  onClick={() => enqueueDirectVideo({ video: v }, false)}
                                  title="Thêm vào hàng chờ Auto"
                                >
                                  + Chờ
                                </button>
                              </div>
                            </div>
                          </article>
                        );
                      })}
                  </div>
                )}
              </>
            ) : (
              <>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: "10px", minWidth: 0, flex: 1 }}>
                    {activeRunThumb && (
                      <img
                        src={activeRunThumb}
                        alt={activeRun.topic || "Preview"}
                        style={{ width: "64px", height: "40px", objectFit: "cover", borderRadius: "6px 2px 6px 2px", border: "1px solid rgba(255,255,255,0.14)", flexShrink: 0, background: "#000" }}
                      />
                    )}
                    <div style={{ minWidth: 0 }}>
                      <strong style={{ display: "block", fontSize: "14px", color: activeRun.status === "completed" ? "#fca5a5" : activeRun.status === "error" ? "#fb7185" : "#fde68a", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                        {activeRun.status === "completed" ? "✓ Hoàn tất Tự động hóa 1 Chạm!" : activeRun.message}
                      </strong>
                      <small className="muted" style={{ fontSize: "11px" }}>
                        {activeRun.topic} · {formatPlatformsLabel(activeRun.platforms)}
                      </small>
                    </div>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                    <span className="setting-status">{activeRun.progress || 0}%</span>
                    {activeRun.status === "running" && activeRun.run_id && (
                      <button
                        type="button"
                        className="btn secondary"
                        style={{ padding: "4px 10px", fontSize: "11.5px", borderColor: "rgb(239 68 68 / 55%)", color: "#fca5a5" }}
                        onClick={() => stopPipelineRun(activeRun.run_id)}
                      >
                        ⏹ Dừng
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn secondary"
                      style={{ padding: "4px 10px", fontSize: "11.5px" }}
                      onClick={() => setActiveRun(null)}
                    >
                      ← Danh sách video
                    </button>
                  </div>
                </div>

                <div style={{ height: "7px", borderRadius: "999px", background: "rgb(255 255 255 / 10%)", overflow: "hidden" }}>
                  <div style={{ height: "100%", width: `${Math.max(4, activeRun.progress || 0)}%`, background: "linear-gradient(90deg, #dc2626, #ef4444)", transition: "width 250ms ease" }} />
                </div>

                <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                  {(activeRun.stages || []).map((st) => (
                    <div key={st.key} style={{ display: "flex", justifyContent: "space-between", gap: "10px", padding: "7px 10px", borderRadius: "8px 2px 8px 2px", background: "rgb(255 255 255 / 3%)", fontSize: "12px" }}>
                      <strong style={{ color: st.status === "done" ? "#fca5a5" : st.status === "running" ? "#fde68a" : st.status === "error" ? "#fb7185" : "#94a3b8" }}>
                        {st.status === "done" ? "✓" : st.status === "running" ? "●" : st.status === "error" ? "✕" : "○"} {st.label}
                      </strong>
                      <span className="muted" style={{ textAlign: "right", fontSize: "11.5px" }}>{st.detail || "Chờ…"}</span>
                    </div>
                  ))}
                </div>

                {activeRun.status === "completed" && (
                  <div style={{ display: "flex", flexDirection: "column", gap: "10px", paddingTop: "8px", borderTop: "1px solid rgb(255 255 255 / 8%)" }}>
                    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: "10px" }}>
                      {videoUrl ? (
                        <div>
                          <small className="muted" style={{ display: "block", marginBottom: "4px" }}>Video thành phẩm ({activeRun.video?.filename})</small>
                          <video src={videoUrl} poster={activeRunThumb || undefined} controls playsInline style={{ width: "100%", maxHeight: "260px", borderRadius: "9px 3px 9px 3px", background: "#000" }} />
                        </div>
                      ) : (
                        <div style={{ padding: "12px", borderRadius: "9px 3px 9px 3px", background: "rgba(255,255,255,0.03)", fontSize: "12px" }} className="muted">
                          Video thành phẩm đã lưu trên máy ({activeRun.video?.filename || "output.mp4"}). Bấm <strong>Mở Thành phẩm</strong> để xem hoặc tải.
                        </div>
                      )}
                      {activeRunThumb && (
                        <div>
                          <small className="muted" style={{ display: "block", marginBottom: "4px" }}>Thumbnail 1280×720 (từ khung hình video thật)</small>
                          <img src={activeRunThumb} alt="Thumbnail từ video thật" style={{ width: "100%", borderRadius: "9px 3px 9px 3px", border: "1px solid rgb(255 255 255 / 12%)", background: "#000" }} />
                        </div>
                      )}
                    </div>

                    {activeRun.seo && (
                      <div style={{ padding: "10px 12px", borderRadius: "9px 3px 9px 3px", background: "rgb(255 255 255 / 3%)", fontSize: "12px" }}>
                        <strong style={{ display: "block", marginBottom: "5px", color: "#fca5a5" }}>
                          Gói SEO sẵn sàng ({formatPlatformsLabel(activeRun.platforms)})
                        </strong>
                        {(activeRun.seo.titles || []).map((t, i) => (
                          <div key={i} style={{ marginBottom: "3px" }}>{i + 1}. {t}</div>
                        ))}
                        <p className="muted" style={{ margin: "6px 0 4px", fontSize: "11.5px" }}>{activeRun.seo.description}</p>
                        <div style={{ color: "#fca5a5", fontSize: "11.5px" }}>{(activeRun.seo.hashtags || []).join(" ")}</div>
                      </div>
                    )}

                    <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                      {downloadUrl && <a href={downloadUrl} className="btn primary">Tải MP4 về máy</a>}
                      <button type="button" className="btn" onClick={() => router.push("/outputs")}>Mở Thành phẩm &amp; Đăng ngay</button>
                      <button type="button" className="btn" onClick={openOutputFolder}>Mở thư mục thành phẩm</button>
                    </div>
                  </div>
                )}
              </>
            )}
          </section>
        </div>
      )}

      {tab === "voice" && (
        <div style={{ display: "grid", gridTemplateColumns: "minmax(290px, 1fr) minmax(0, 1.1fr)", gap: "14px", alignItems: "start" }}>
          <form className="panel" onSubmit={uploadCustomVoice} style={{ padding: "16px 18px", display: "flex", flexDirection: "column", gap: "10px" }}>
            <div>
              <h2 style={{ margin: 0 }}>Nhân bản giọng nói thương hiệu (10 giây)</h2>
              <p className="muted" style={{ margin: "3px 0 0", fontSize: "12px" }}>
                Tải lên 8–15 giây giọng thật rõ tiếng. ReupAI tự chuẩn hóa 24kHz WAV cục bộ để lồng tiếng độc quyền cho kênh.
              </p>
            </div>
            <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
              <span>Tên giọng thương hiệu</span>
              <input value={cloneName} onChange={(e) => setCloneName(e.target.value)} placeholder="VD: Giọng Review Kênh Chính" style={{ minHeight: "36px", padding: "0 10px", borderRadius: "8px 2px 8px 2px", border: "1px solid rgb(255 255 255 / 14%)", background: "#0d0d10", color: "#f8fafc" }} />
            </label>
            <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
              <span>File âm thanh mẫu (WAV / MP3 / M4A · 8–15 giây)</span>
              <input type="file" accept="audio/*" onChange={(e) => setCloneFile(e.target.files?.[0] || null)} />
            </label>
            <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
              <span>Nội dung câu nói trong file mẫu (tùy chọn)</span>
              <input value={cloneRefText} onChange={(e) => setCloneRefText(e.target.value)} placeholder="VD: Chào mừng các bạn đã quay trở lại với kênh…" style={{ minHeight: "36px", padding: "0 10px", borderRadius: "8px 2px 8px 2px", border: "1px solid rgb(255 255 255 / 14%)", background: "#0d0d10", color: "#f8fafc" }} />
            </label>
            <button type="submit" className="btn primary" disabled={!connected || cloneBusy} style={{ minHeight: "38px" }}>
              {cloneBusy ? "Đang chuẩn hóa mẫu giọng…" : "Lưu & Nhân bản giọng nói"}
            </button>
          </form>

          <section className="panel" style={{ padding: "16px 18px", display: "flex", flexDirection: "column", gap: "10px" }}>
            <strong style={{ fontSize: "14px" }}>Danh sách giọng thương hiệu trên máy ({customVoices.length})</strong>
            {customVoices.length === 0 ? (
              <p className="muted" style={{ fontSize: "12px" }}>Chưa có giọng nhân bản nào. Hãy nạp 1 mẫu giọng 10 giây ở bên trái để dùng ngay trong Auto-Pipeline.</p>
            ) : (
              customVoices.map((v) => (
                <div key={v.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "10px", padding: "9px 11px", borderRadius: "9px 3px 9px 3px", border: "1px solid rgb(255 255 255 / 9%)", background: "rgb(255 255 255 / 3%)" }}>
                  <div>
                    <strong style={{ fontSize: "13px", color: "#fca5a5" }}>🎙 {v.name}</strong>
                    <small className="muted" style={{ display: "block", fontSize: "11px" }}>Mẫu {v.duration_sec}s · 24kHz WAV cục bộ</small>
                  </div>
                  <button type="button" className="btn" style={{ padding: "3px 9px", fontSize: "11px" }} onClick={() => removeCustomVoice(v.id)}>Xóa</button>
                </div>
              ))
            )}
          </section>
        </div>
      )}

      {/* Recent Auto-Pipeline History with Real Thumbnails */}
      {runs.length > 0 && tab === "pipeline" && (
        <section className="panel" style={{ padding: "14px 16px" }}>
          <strong style={{ display: "block", fontSize: "13px", marginBottom: "8px" }}>Lịch sử Auto-Pipeline gần đây</strong>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(250px, 1fr))", gap: "8px" }}>
            {runs.slice(0, 6).map((r) => {
              const rThumb = thumbCache[`run:${r.run_id}`] || r.thumbnail?.data_url || "";
              return (
                <button
                  key={r.run_id}
                  type="button"
                  onClick={() => { setActiveRun(r); void resolveMedia(r); }}
                  style={{ display: "flex", gap: "9px", alignItems: "center", textAlign: "left", padding: "8px 10px", borderRadius: "9px 3px 9px 3px", border: "1px solid rgb(255 255 255 / 9%)", background: "rgb(255 255 255 / 3%)", color: "#e2e8f0", cursor: "pointer", fontSize: "11.5px" }}
                >
                  {rThumb && (
                    <img
                      src={rThumb}
                      alt=""
                      onError={(e) => { e.currentTarget.style.display = "none"; }}
                      style={{ width: "54px", height: "34px", objectFit: "cover", borderRadius: "5px 2px 5px 2px", flexShrink: 0, background: "#000" }}
                    />
                  )}
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <strong style={{ display: "block", color: r.status === "completed" ? "#fca5a5" : "#fde68a", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{r.topic}</strong>
                    <small className="muted">{r.status === "completed" ? "Hoàn tất" : r.status} · {formatPlatformsLabel(r.platforms)}</small>
                  </div>
                </button>
              );
            })}
          </div>
        </section>
      )}
      {/* POPUP THIẾT LẬP XỬ LÝ & AUTO ĐĂNG (ĐẦY ĐỦ NHƯ NGUỒN VIDEO + AUTO ĐĂNG) */}
      {configPopupTarget && (
        <div
          role="dialog"
          aria-modal="true"
          onClick={() => setConfigPopupTarget(null)}
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 1000,
            background: "rgba(0, 0, 0, 0.72)",
            backdropFilter: "blur(6px)",
            display: "grid",
            placeItems: "center",
            padding: "16px",
          }}
        >
          <div
            className="panel"
            onClick={(e) => e.stopPropagation()}
            style={{
              width: "min(860px, 96vw)",
              maxHeight: "90vh",
              overflowY: "auto",
              padding: "18px 20px",
              display: "flex",
              flexDirection: "column",
              gap: "14px",
              border: "1px solid rgb(239 68 68 / 45%)",
              background: "#121319",
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "10px" }}>
              <div>
                <h3 style={{ margin: 0, fontSize: "16px" }}>Thiết lập Xử lý AI &amp; Auto Đăng</h3>
                <small className="muted" style={{ fontSize: "12px" }}>
                  {configPopupTarget.video?.title || configPopupTarget.url || configPopupTarget.video?.video_id}
                </small>
              </div>
              <button type="button" className="btn secondary" onClick={() => setConfigPopupTarget(null)}>Đóng ✕</button>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "minmax(260px, 1fr) minmax(300px, 1.15fr)", gap: "16px", alignItems: "start" }}>
              <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
                <div style={{ width: "100%", aspectRatio: "16 / 9", borderRadius: "10px", overflow: "hidden", background: "#000", border: "1px solid rgba(255,255,255,0.12)" }}>
                  {popupPreviewUrl ? (
                    <video src={popupPreviewUrl} controls playsInline style={{ width: "100%", height: "100%", objectFit: "contain" }} />
                  ) : (
                    <div style={{ width: "100%", height: "100%", display: "grid", placeItems: "center", fontSize: "12px", color: "#94a3b8", padding: "12px", textAlign: "center" }}>
                      {configPopupTarget.url ? "Sẽ tự động tải video từ link khi bắt đầu chạy" : "Chưa có file xem trước local"}
                    </div>
                  )}
                </div>

                {savedStyleTemplates.length > 0 && (
                  <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
                    <span>Áp nhanh Mẫu Video AI đã lưu</span>
                    <select
                      defaultValue=""
                      onChange={(e) => { if (e.target.value) applyStyleTemplateToAuto(e.target.value); }}
                      style={{ minHeight: "36px", padding: "0 10px", borderRadius: "8px", border: "1px solid rgb(239 68 68 / 45%)", background: "#0d0d10", color: "#f8fafc" }}
                    >
                      <option value="">Chọn Mẫu Video AI để nạp nhanh...</option>
                      {savedStyleTemplates.map((t) => (
                        <option key={t.id} value={t.id}>{t.name}</option>
                      ))}
                    </select>
                  </label>
                )}

                <div style={{ display: "flex", flexDirection: "column", gap: "6px", padding: "10px", borderRadius: "10px", border: "1px solid rgba(255,255,255,0.1)", background: "rgba(255,255,255,0.025)" }}>
                  <strong style={{ fontSize: "12px" }}>Auto Đăng đa nền tảng ({formatPlatformsLabel(platforms)})</strong>
                  <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
                    {PLATFORM_OPTIONS.map((p) => {
                      const active = platforms.includes(p.key);
                      return (
                        <button
                          key={p.key}
                          type="button"
                          onClick={() => togglePlatform(p.key)}
                          style={{
                            padding: "5px 10px",
                            borderRadius: "7px",
                            border: `1px solid ${active ? "#ef4444" : "rgba(255,255,255,0.14)"}`,
                            background: active ? "rgba(239,68,68,0.22)" : "#0d0d10",
                            color: active ? "#fecaca" : "#cbd5e1",
                            fontSize: "11.5px",
                            fontWeight: 700,
                            cursor: "pointer",
                          }}
                        >
                          {active ? "✓ " : ""}{p.label}
                        </button>
                      );
                    })}
                    <button type="button" className="btn secondary" style={{ padding: "4px 9px", fontSize: "11px" }} onClick={() => setPlatforms([])}>
                      Chỉ xuất máy
                    </button>
                  </div>
                  <input
                    type="datetime-local"
                    value={scheduleTime}
                    onChange={(e) => setScheduleTime(e.target.value)}
                    style={{ minHeight: "34px", padding: "0 8px", borderRadius: "7px", border: "1px solid rgba(255,255,255,0.14)", background: "#0d0d10", color: "#f8fafc", fontSize: "12px" }}
                  />
                  <label style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "12px" }}>
                    <input type="checkbox" checked={autoThumbEnabled} onChange={(e) => setAutoThumbEnabled(e.target.checked)} />
                    Tự tạo Thumbnail 1280×720 + SEO Hashtag
                  </label>
                </div>
              </div>

              <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
                {/* 4 Tabs: Phụ đề & AI | Logo & Xóa chữ | Nhạc nền & Âm | Chữ phụ & Nâng cao */}
                <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: "4px", padding: "3px", borderRadius: "9px", background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.08)" }}>
                  {[
                    ["sub", "Phụ đề & AI"],
                    ["logo", "Logo & Xóa"],
                    ["audio", "Nhạc & Âm"],
                    ["extra", "Chữ phụ"],
                  ].map(([k, lbl]) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => setPopupTab(k)}
                      style={{
                        border: "none",
                        borderRadius: "7px",
                        padding: "6px 4px",
                        fontSize: "11.5px",
                        fontWeight: 700,
                        cursor: "pointer",
                        background: popupTab === k ? "#ef4444" : "transparent",
                        color: popupTab === k ? "#fff" : "#94a3b8",
                      }}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>

                {popupTab === "sub" && (
                  <>
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
                      <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
                        <span>Chế độ AI</span>
                        <select value={mode} onChange={(e) => setMode(e.target.value)} style={{ minHeight: "36px", padding: "0 8px", borderRadius: "8px", border: "1px solid rgba(255,255,255,0.14)", background: "#0d0d10", color: "#f8fafc" }}>
                          <option value="voice">Vietsub + Lồng tiếng AI</option>
                          <option value="subtitle">Chỉ Vietsub</option>
                        </select>
                      </label>
                      <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
                        <span>Khung hình xuất</span>
                        <select value={aspectRatio} onChange={(e) => setAspectRatio(e.target.value)} style={{ minHeight: "36px", padding: "0 8px", borderRadius: "8px", border: "1px solid rgba(255,255,255,0.14)", background: "#0d0d10", color: "#f8fafc" }}>
                          <option value="">Giữ tỷ lệ gốc</option>
                          <option value="youtube">16:9 Ngang (YouTube)</option>
                          <option value="shorts">9:16 Dọc (Shorts / TikTok)</option>
                          <option value="facebook">4:5 Facebook</option>
                        </select>
                      </label>
                    </div>

                    <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
                      <span>Model AI dịch</span>
                      <select value={translationModel} onChange={(e) => setTranslationModel(e.target.value)} style={{ minHeight: "36px", padding: "0 8px", borderRadius: "8px", border: "1px solid rgba(255,255,255,0.14)", background: "#0d0d10", color: "#f8fafc" }}>
                        <option value="gemini-3.6-flash">Gemini 3.6 Flash · Khuyên dùng (Thông minh)</option>
                        <option value="gemini-3.5-flash">Gemini 3.5 Flash</option>
                        <option value="gemini-3.1-flash-lite">Gemini 3.1 Flash Lite · Tiết kiệm</option>
                        <option value="groq:llama-3.3-70b-versatile">Groq Llama 3.3 70B · Siêu nhanh (Miễn phí)</option>
                        <option value="groq:qwen/qwen3-32b">Groq Qwen 3 32B · Chuyên Trung–Việt (Miễn phí)</option>
                      </select>
                    </label>

                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
                      <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
                        <span>Kiểu phụ đề</span>
                        <select value={subtitleStyle} onChange={(e) => setSubtitleStyle(e.target.value)} style={{ minHeight: "36px", padding: "0 8px", borderRadius: "8px", border: "1px solid rgba(255,255,255,0.14)", background: "#0d0d10", color: "#f8fafc" }}>
                          <option value="box">Hộp bo góc (Pill)</option>
                          <option value="minimal">Minimal</option>
                          <option value="bold">Bold (Viền đậm)</option>
                          <option value="cinema">Cinema</option>
                          <option value="neon">Neon</option>
                        </select>
                      </label>
                      <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
                        <span>Màu nền bo góc ({subtitleBoxColor})</span>
                        <input type="color" value={subtitleBoxColor} onChange={(e) => setSubtitleBoxColor(e.target.value)} style={{ width: "100%", height: "36px", borderRadius: "8px", border: "1px solid rgba(255,255,255,0.14)", background: "#0d0d10", cursor: "pointer" }} />
                      </label>
                    </div>

                    <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
                      <span>Vị trí dọc phụ đề dịch: {subtitleYPct}%</span>
                      <input type="range" min={12} max={92} value={subtitleYPct} onChange={(e) => setSubtitleYPct(Number(e.target.value))} />
                    </label>
                  </>
                )}

                {popupTab === "logo" && (
                  <>
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
                      <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
                        <span>Phụ đề gốc trên video</span>
                        <select value={sourceSubtitleMode} onChange={(e) => setSourceSubtitleMode(e.target.value)} style={{ minHeight: "36px", padding: "0 8px", borderRadius: "8px", border: "1px solid rgba(255,255,255,0.14)", background: "#0d0d10", color: "#f8fafc" }}>
                          <option value="auto">Tự dò &amp; xóa sub gốc</option>
                          <option value="none">Không có sub gốc (Không mờ)</option>
                        </select>
                      </label>
                      <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
                        <span>Kiểu xóa chữ</span>
                        <select value={blurMode} onChange={(e) => setBlurMode(e.target.value)} style={{ minHeight: "36px", padding: "0 8px", borderRadius: "8px", border: "1px solid rgba(255,255,255,0.14)", background: "#0d0d10", color: "#f8fafc" }}>
                          <option value="delogo">Delogo (Nhanh)</option>
                          <option value="inpaint">AI Inpaint (LaMa HD)</option>
                          <option value="blur">Boxblur</option>
                        </select>
                      </label>
                    </div>

                    <label style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "8px 10px", borderRadius: "8px", background: "rgba(255,255,255,0.03)", border: "1px solid rgba(255,255,255,0.09)", fontSize: "12px" }}>
                      <span>Bật Logo thương hiệu</span>
                      <input type="checkbox" checked={logoEnabled} onChange={(e) => setLogoEnabled(e.target.checked)} />
                    </label>

                    <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
                      <span>Chọn ảnh Logo (PNG / JPG){logoFilename ? ` · ${logoFilename}` : ""}</span>
                      <input type="file" accept="image/png,image/jpeg,image/webp" onChange={handlePopupLogoFile} />
                    </label>

                    {logoEnabled && (
                      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
                        <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
                          <span>Góc đặt Logo</span>
                          <select value={logoCorner} onChange={(e) => setLogoCorner(e.target.value)} style={{ minHeight: "36px", padding: "0 8px", borderRadius: "8px", border: "1px solid rgba(255,255,255,0.14)", background: "#0d0d10", color: "#f8fafc" }}>
                            <option value="br">Góc dưới phải</option>
                            <option value="bl">Góc dưới trái</option>
                            <option value="tr">Góc trên phải</option>
                            <option value="tl">Góc trên trái</option>
                          </select>
                        </label>
                        <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
                          <span>Khung Logo</span>
                          <select value={logoShape} onChange={(e) => setLogoShape(e.target.value)} style={{ minHeight: "36px", padding: "0 8px", borderRadius: "8px", border: "1px solid rgba(255,255,255,0.14)", background: "#0d0d10", color: "#f8fafc" }}>
                            <option value="rect">Vuông / Bo góc</option>
                            <option value="circle">Hình tròn</option>
                          </select>
                        </label>
                      </div>
                    )}
                  </>
                )}

                {popupTab === "audio" && (
                  <>
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
                      <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
                        <span>Giọng đọc AI</span>
                        <select value={voice} onChange={(e) => setVoice(e.target.value)} style={{ minHeight: "36px", padding: "0 8px", borderRadius: "8px", border: "1px solid rgba(255,255,255,0.14)", background: "#0d0d10", color: "#f8fafc" }}>
                          <option value="Trúc Ly">Trúc Ly (Nữ truyền cảm)</option>
                          <option value="Hải Đăng">Hải Đăng (Nam)</option>
                          <option value="Thùy Dung">Thùy Dung (Nữ)</option>
                          <option value="Minh Đức">Minh Đức (Nam)</option>
                          {customVoices.map((cv) => (
                            <option key={cv.id} value={`custom:${cv.id}`}>🎙 {cv.name}</option>
                          ))}
                        </select>
                      </label>
                      <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
                        <span>Tốc độ giọng: {ttsSpeed}x</span>
                        <input type="range" min={0.6} max={1.5} step={0.05} value={ttsSpeed} onChange={(e) => setTtsSpeed(Number(e.target.value))} />
                      </label>
                    </div>

                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
                      <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
                        <span>Âm lượng gốc: {Math.round(originalVolume * 100)}%</span>
                        <input type="range" min={0} max={1} step={0.05} value={originalVolume} onChange={(e) => setOriginalVolume(Number(e.target.value))} />
                      </label>
                      <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
                        <span>Âm lượng Voice: {Math.round(voiceVolume * 100)}%</span>
                        <input type="range" min={0} max={2} step={0.05} value={voiceVolume} onChange={(e) => setVoiceVolume(Number(e.target.value))} />
                      </label>
                    </div>

                    <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
                      <span>Nhạc nền (Tải MP3/WAV){musicFilename ? ` · ${musicFilename}` : ""}</span>
                      <input type="file" accept="audio/*" onChange={handlePopupMusicFile} />
                    </label>

                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
                      <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
                        <span>Hoặc dán link nhạc nền</span>
                        <input type="url" value={musicUrl} onChange={(e) => { setMusicUrl(e.target.value); if (e.target.value) { setMusicData(null); setMusicFilename(""); } }} placeholder="https://..." style={{ minHeight: "34px", padding: "0 8px", borderRadius: "8px", border: "1px solid rgba(255,255,255,0.14)", background: "#0d0d10", color: "#f8fafc", fontSize: "12px" }} />
                      </label>
                      <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
                        <span>Âm lượng nhạc nền: {Math.round(musicVolume * 100)}%</span>
                        <input type="range" min={0} max={1} step={0.05} value={musicVolume} onChange={(e) => setMusicVolume(Number(e.target.value))} />
                      </label>
                    </div>

                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
                      <label style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "12px" }}>
                        <input type="checkbox" checked={vocalSeparation} onChange={(e) => setVocalSeparation(e.target.checked)} />
                        Tách giọng gốc giữ SFX
                      </label>
                      <label style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "12px" }}>
                        <input type="checkbox" checked={trimSilence} onChange={(e) => setTrimSilence(e.target.checked)} />
                        Cắt khoảng lặng thừa
                      </label>
                    </div>
                  </>
                )}

                {popupTab === "extra" && (
                  <>
                    <label style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "7px 10px", borderRadius: "8px", background: "rgba(255,255,255,0.03)", border: "1px solid rgba(255,255,255,0.09)", fontSize: "12px" }}>
                      <span>Chữ phụ / Tag bay chống Reup</span>
                      <input type="checkbox" checked={floatingTagEnabled} onChange={(e) => setFloatingTagEnabled(e.target.checked)} />
                    </label>
                    {floatingTagEnabled && (
                      <input
                        type="text"
                        value={floatingTagText}
                        onChange={(e) => setFloatingTagText(e.target.value)}
                        placeholder="VD: @TenKenhCuaBan · Vietsub Độc Quyền"
                        style={{ minHeight: "36px", padding: "0 10px", borderRadius: "8px", border: "1px solid rgba(255,255,255,0.14)", background: "#0d0d10", color: "#f8fafc", fontSize: "12px" }}
                      />
                    )}

                    <label style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "7px 10px", borderRadius: "8px", background: "rgba(255,255,255,0.03)", border: "1px solid rgba(255,255,255,0.09)", fontSize: "12px" }}>
                      <span>Chữ kêu gọi cuối video (Outro CTA)</span>
                      <input type="checkbox" checked={outroCtaEnabled} onChange={(e) => setOutroCtaEnabled(e.target.checked)} />
                    </label>
                    {outroCtaEnabled && (
                      <input
                        type="text"
                        value={outroCtaText}
                        onChange={(e) => setOutroCtaText(e.target.value)}
                        placeholder="VD: Đăng ký kênh để xem tập tiếp theo!"
                        style={{ minHeight: "36px", padding: "0 10px", borderRadius: "8px", border: "1px solid rgba(255,255,255,0.14)", background: "#0d0d10", color: "#f8fafc", fontSize: "12px" }}
                      />
                    )}

                    <div style={{ display: "flex", flexDirection: "column", gap: "6px", padding: "8px 10px", borderRadius: "8px", background: "rgba(255,255,255,0.025)", border: "1px solid rgba(255,255,255,0.08)", fontSize: "12px" }}>
                      <strong>Chống Reused Content</strong>
                      <label style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                        <input type="checkbox" checked={antiReuse} onChange={(e) => setAntiReuse(e.target.checked)} />
                        Gói chống Reused (Zoom 1.04x + Tốc độ 1.03x)
                      </label>
                      <label style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                        <input type="checkbox" checked={antiReuseMirror} onChange={(e) => setAntiReuseMirror(e.target.checked)} />
                        Lật gương video (Mirror)
                      </label>
                      <label style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                        <input type="checkbox" checked={antiReuseColor} onChange={(e) => setAntiReuseColor(e.target.checked)} />
                        Chỉnh màu nhẹ đổi chữ ký hình
                      </label>
                    </div>
                  </>
                )}

                <div style={{ display: "flex", gap: "8px", marginTop: "6px" }}>
                  <button
                    type="button"
                    className="btn primary"
                    style={{ flex: 1, minHeight: "42px", fontWeight: 800 }}
                    onClick={() => {
                      const t = configPopupTarget;
                      setConfigPopupTarget(null);
                      enqueueDirectVideo(t, true);
                    }}
                  >
                    ⚡ Bắt đầu Xử lý &amp; Auto Đăng
                  </button>
                  <button
                    type="button"
                    className="btn secondary"
                    style={{ minHeight: "42px", fontWeight: 700 }}
                    onClick={() => {
                      const t = configPopupTarget;
                      setConfigPopupTarget(null);
                      enqueueDirectVideo(t, false);
                    }}
                  >
                    + Hàng chờ
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
