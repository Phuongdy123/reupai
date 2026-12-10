"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEngine } from "./engine-provider";
import { notifyQueueEnqueued } from "../lib/queue-events";

function formatViews(n) {
  const num = Number(n || 0);
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(1).replace(/\.0$/, "")} Tr`;
  if (num >= 1_000) return `${(num / 1_000).toFixed(1).replace(/\.0$/, "")} N`;
  return String(num);
}

function formatDuration(sec) {
  const s = Math.max(0, Math.round(Number(sec || 0)));
  if (!s) return "";
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, "0")}:${String(rem).padStart(2, "0")}`
    : `${m}:${String(rem).padStart(2, "0")}`;
}

const SOURCE_TABS = [
  { key: "cn", label: "Kho Trung Quốc (Bilibili · Douyin · RedNote)", desc: "Gõ tiếng Việt tự dịch tiếng Trung · ưu tiên video dài tập" },
  { key: "cn_series", label: "Tìm nguyên Bộ Series (Nhiều tập)", desc: "Quét danh sách bộ thật (合集) 5–50 tập kèm ảnh bìa & kéo cả bộ" },
  { key: "youtube", label: "YouTube & Nguồn CC BY", desc: "Tìm video YouTube hot, lọc Creative Commons & check bản quyền" },
  { key: "all_platforms", label: "Tất cả nền tảng (Gom chung)", desc: "Quét đồng thời Bilibili · Douyin · RedNote · YouTube" },
];

const QUICK_TOPICS = {
  cn: ["tổng tài", "hoạt hình tiên hiệp", "xuyên không", "truyện tranh động", "chiến thần", "báo thù", "tận thế"],
  cn_series: ["tổng tài", "hoạt hình tiên hiệp", "xuyên không", "hoạt hình vẽ tay", "truyện tranh động", "tận thế"],
  youtube: ["review phim", "tóm tắt anime", "review phim tổng tài", "kiến thức thú vị"],
  all_platforms: ["tổng tài", "hoạt hình tiên hiệp", "review phim", "xuyên không", "truyện tranh động"],
};

const SORT_TAGS = [
  { key: "newest", label: "Mới nhất", hint: "Video mới đăng gần đây nhất" },
  { key: "likes", label: "Nhiều tim", hint: "Ưu tiên video nhiều lượt tim / yêu thích" },
  { key: "hot", label: "Hot nhất", hint: "Đang thịnh hành & lên xu hướng" },
  { key: "views", label: "Nhiều view", hint: "Nhiều lượt xem nhất" },
  { key: "comments", label: "Nhiều tương tác", hint: "Nhiều bình luận & thảo luận" },
];

const PLATFORM_BADGE_STYLE = {
  bilibili: { bg: "#00aeec", color: "#041b26", label: "Bilibili" },
  douyin: { bg: "#fe2c55", color: "#ffffff", label: "Douyin" },
  rednote: { bg: "#ff2442", color: "#ffffff", label: "RedNote" },
  youtube: { bg: "#ef4444", color: "#ffffff", label: "YouTube" },
};

const SAFETY_STYLE = {
  safe: { bg: "rgb(220 38 38 / 14%)", border: "rgb(239 68 68 / 42%)", color: "#fecaca" },
  caution: { bg: "rgb(245 158 11 / 16%)", border: "rgb(245 158 11 / 45%)", color: "#fde68a" },
  risk: { bg: "rgb(239 68 68 / 22%)", border: "rgb(239 68 68 / 60%)", color: "#fca5a5" },
};

const DISCOVER_SESSION_KEY = "reupai:discover-session:v1";
const DISCOVER_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function DiscoverPage() {
  const router = useRouter();
  const { status, client } = useEngine();
  const connected = status === "connected";

  const [source, setSource] = useState("cn");
  const [query, setQuery] = useState("");
  const [cnPlatforms, setCnPlatforms] = useState(["bilibili", "douyin", "rednote"]);
  const [preferSeries, setPreferSeries] = useState(true);
  const [searchLang, setSearchLang] = useState("vi");
  const [sort, setSort] = useState("newest");
  const [timeFilter, setTimeFilter] = useState("month");
  const [licenseFilter, setLicenseFilter] = useState("all");
  const [durationFilter, setDurationFilter] = useState("all");
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [noticeLink, setNoticeLink] = useState(null);
  const [result, setResult] = useState(null);
  const [selectedIds, setSelectedIds] = useState(() => new Set());
  const [queuing, setQueuing] = useState(false);
  const [verifiedMap, setVerifiedMap] = useState({});
  const [verifyingId, setVerifyingId] = useState("");
  const [coverMap, setCoverMap] = useState({});
  const coverObjectUrls = useRef(new Set());
  const coverSearchId = useRef(0);
  const lastSearchPayload = useRef(null);
  const searchAbortRef = useRef(null);
  const sessionHydrated = useRef(false);
  const needsRestoredCovers = useRef(false);
  const [seriesModal, setSeriesModal] = useState(null);
  const [seriesLoading, setSeriesLoading] = useState(false);
  const [seriesError, setSeriesError] = useState("");
  const [seriesSourceItem, setSeriesSourceItem] = useState(null);
  const [seriesSelected, setSeriesSelected] = useState(() => new Set());
  const [saveModal, setSaveModal] = useState(null);
  const [collectionsList, setCollectionsList] = useState([]);
  const [savedSeriesList, setSavedSeriesList] = useState([]);
  const [loadingTargets, setLoadingTargets] = useState(false);
  const [savingToLibrary, setSavingToLibrary] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [targetCollectionId, setTargetCollectionId] = useState("__new__");
  const [newCollectionName, setNewCollectionName] = useState("");
  const [newCollectionDesc, setNewCollectionDesc] = useState("");
  const [targetSeriesKey, setTargetSeriesKey] = useState("__new__");
  const [newSeriesName, setNewSeriesName] = useState("");
  const [seriesSaveMode, setSeriesSaveMode] = useState("both");
  const [seriesSaveSort, setSeriesSaveSort] = useState("episode_asc");

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(DISCOVER_SESSION_KEY);
      if (raw) {
        const saved = JSON.parse(raw);
        if (saved && (!saved.savedAt || (Date.now() - Number(saved.savedAt)) < DISCOVER_SESSION_TTL_MS)) {
          const hasSavedResults = Boolean(saved.result && Array.isArray(saved.result.videos) && saved.result.videos.length > 0);
          if (typeof saved.source === "string") setSource(saved.source);
          if (typeof saved.query === "string" && (hasSavedResults || saved.query.trim() !== "tổng tài")) {
            setQuery(saved.query);
          }
          if (Array.isArray(saved.cnPlatforms) && saved.cnPlatforms.length) setCnPlatforms(saved.cnPlatforms);
          if (typeof saved.preferSeries === "boolean") setPreferSeries(saved.preferSeries);
          if (typeof saved.searchLang === "string") setSearchLang(saved.searchLang);
          if (typeof saved.sort === "string") setSort(saved.sort);
          if (typeof saved.timeFilter === "string") setTimeFilter(saved.timeFilter);
          if (typeof saved.licenseFilter === "string") setLicenseFilter(saved.licenseFilter);
          if (typeof saved.durationFilter === "string") setDurationFilter(saved.durationFilter);
          if (Number(saved.page) > 0) setPage(Number(saved.page));
          if (typeof saved.hasMore === "boolean") setHasMore(saved.hasMore);
          if (saved.lastSearchPayload && typeof saved.lastSearchPayload === "object") {
            lastSearchPayload.current = saved.lastSearchPayload;
          }
          if (saved.verifiedMap && typeof saved.verifiedMap === "object") setVerifiedMap(saved.verifiedMap);
          if (Array.isArray(saved.selectedIds)) setSelectedIds(new Set(saved.selectedIds));
          if (saved.result && Array.isArray(saved.result.videos)) {
            setResult(saved.result);
            needsRestoredCovers.current = true;
          }
        } else {
          window.localStorage.removeItem(DISCOVER_SESSION_KEY);
        }
      }
    } catch {
      // Ignore malformed stored discovery session
    } finally {
      sessionHydrated.current = true;
    }
    return () => {
      try { searchAbortRef.current?.abort(); } catch {}
      coverObjectUrls.current.forEach((url) => URL.revokeObjectURL(url));
      coverObjectUrls.current.clear();
    };
  }, []);

  useEffect(() => {
    if (!sessionHydrated.current) return;
    try {
      const videosToSave = Array.isArray(result?.videos) ? result.videos.slice(0, 150) : null;
      const trimmedResult = result ? { ...result, videos: videosToSave || [] } : null;
      window.localStorage.setItem(DISCOVER_SESSION_KEY, JSON.stringify({
        savedAt: Date.now(),
        source,
        query,
        cnPlatforms,
        preferSeries,
        searchLang,
        sort,
        timeFilter,
        licenseFilter,
        durationFilter,
        page,
        hasMore,
        result: trimmedResult,
        verifiedMap,
        selectedIds: [...selectedIds],
        lastSearchPayload: lastSearchPayload.current,
      }));
    } catch {
      // Ignore localStorage quota failures cleanly
    }
  }, [
    source,
    query,
    cnPlatforms,
    preferSeries,
    searchLang,
    sort,
    timeFilter,
    licenseFilter,
    durationFilter,
    page,
    hasMore,
    result,
    verifiedMap,
    selectedIds,
  ]);

  useEffect(() => {
    if (!connected || !client || !needsRestoredCovers.current || !result?.videos?.length) return;
    needsRestoredCovers.current = false;
    const searchId = ++coverSearchId.current;
    void resolveCovers(result.videos, searchId);
  }, [connected, client, result]);

  const toggleCnPlatform = (plat) => {
    const exists = cnPlatforms.includes(plat);
    if (exists && cnPlatforms.length <= 1) return;
    const nextPlats = exists ? cnPlatforms.filter((x) => x !== plat) : [...cnPlatforms, plat];
    setCnPlatforms(nextPlats);
    if (connected && query.trim()) {
      void runSearch(null, { cnPlatforms: nextPlats });
    }
  };

  const resolveCovers = async (vids, searchId) => {
    if (!client) return;
    const toProxy = (vids || []).filter((v) => v.cover_path);
    if (!toProxy.length) return;
    const chunkSize = 12;
    for (let idx = 0; idx < toProxy.length; idx += chunkSize) {
      if (coverSearchId.current !== searchId) return;
      const chunk = toProxy.slice(idx, idx + chunkSize);
      await Promise.all(chunk.map(async (v) => {
        try {
          const response = await client.request(v.cover_path, {
            method: "GET",
            headers: { Accept: "image/avif,image/webp,image/*,*/*" },
          });
          const type = response.headers.get("content-type") || "";
          if (!response.ok || !type.toLowerCase().startsWith("image/")) return;
          const url = URL.createObjectURL(await response.blob());
          if (coverSearchId.current !== searchId) {
            URL.revokeObjectURL(url);
            return;
          }
          coverObjectUrls.current.add(url);
          setCoverMap((prev) => ({ ...prev, [v.video_id]: url }));
        } catch {
          // Keep the direct thumbnail as a fallback if the local proxy fails.
        }
      }));
    }
  };

  const runSearch = async (overrideQuery = null, overrideOpts = {}) => {
    const q = (overrideQuery !== null ? overrideQuery : query).trim();
    if (!q) {
      setError("Hãy nhập từ khóa muốn tìm hoặc bấm một gợi ý bên dưới.");
      return;
    }
    if (!connected || !client) {
      setError("Hãy kết nối Local Engine trước khi tìm video.");
      return;
    }
    try { searchAbortRef.current?.abort(); } catch {}
    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    searchAbortRef.current = controller;

    const targetSource = overrideOpts.source ?? source;
    const searchId = ++coverSearchId.current;
    coverObjectUrls.current.forEach((url) => URL.revokeObjectURL(url));
    coverObjectUrls.current.clear();
    setCoverMap({});
    if (overrideQuery !== null) setQuery(q);
    setLoading(true);
    setLoadingMore(false);
    setPage(1);
    setHasMore(false);
    setError("");
    setNotice("");
    setNoticeLink(null);
    setSelectedIds(new Set());
    const basePayload = {
      source: targetSource,
      query: q,
      cn_platforms: overrideOpts.cnPlatforms ?? cnPlatforms,
      prefer_series: overrideOpts.preferSeries ?? preferSeries,
      search_lang: overrideOpts.searchLang ?? searchLang,
      sort: overrideOpts.sort ?? sort,
      time_filter: overrideOpts.timeFilter ?? timeFilter,
      license_filter: overrideOpts.licenseFilter ?? licenseFilter,
      duration_filter: overrideOpts.durationFilter ?? durationFilter,
      limit: 48,
    };
    lastSearchPayload.current = basePayload;
    try {
      const data = await client.json("/api/discovery/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller?.signal,
        timeoutMs: 35000,
        body: JSON.stringify({ ...basePayload, page: 1 }),
      });
      if (coverSearchId.current !== searchId) return;
      setResult(data);
      setPage(Number(data?.page || 1));
      setHasMore(Boolean(data?.has_more ?? ((data?.videos || []).length >= 12)));
      void resolveCovers(data.videos, searchId);
    } catch (err) {
      if (coverSearchId.current !== searchId || err?.name === "AbortError") return;
      const msg = String(err?.message || "");
      setError(
        msg.toLowerCase().includes("failed to fetch")
          ? "Mất kết nối tạm thời tới Local Engine. Hãy bấm Tìm video lại."
          : (msg || "Không tìm kiếm được nguồn video.")
      );
    } finally {
      if (coverSearchId.current === searchId) {
        setLoading(false);
      }
    }
  };

  const loadMore = async (pagesToFetch = 1) => {
    if (!connected || !client || loading || loadingMore || !hasMore || !lastSearchPayload.current) return;
    const searchId = coverSearchId.current;
    setLoadingMore(true);
    setError("");
    let currentPage = page;
    let nextHasMore = hasMore;
    let totalAdded = 0;
    const seen = new Set((result?.videos || []).map((v) => v.video_id));
    try {
      const count = Math.max(1, Math.min(5, Number(pagesToFetch) || 1));
      for (let step = 0; step < count; step += 1) {
        const targetPage = currentPage + 1;
        const data = await client.json("/api/discovery/search", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...lastSearchPayload.current, page: targetPage }),
        });
        if (coverSearchId.current !== searchId) return;
        const incoming = Array.isArray(data?.videos) ? data.videos : [];
        const added = incoming.filter((v) => v?.video_id && !seen.has(v.video_id));
        added.forEach((v) => seen.add(v.video_id));
        currentPage = Number(data?.page || targetPage);
        nextHasMore = Boolean(data?.has_more ?? (incoming.length >= 12));
        if (added.length > 0) {
          totalAdded += added.length;
          setResult((prev) => {
            const existing = prev?.videos || [];
            const merged = [...existing, ...added];
            return {
              ...(prev || data),
              videos: merged,
              count: merged.length,
              page: currentPage,
              has_more: nextHasMore,
            };
          });
          void resolveCovers(added, searchId);
        }
        setPage(currentPage);
        setHasMore(nextHasMore);
        if (!nextHasMore || incoming.length === 0) break;
      }
      if (totalAdded > 0) {
        setNotice(`Đã tải thêm ${totalAdded} video (đến trang ${currentPage} · tổng ${seen.size} video).`);
      } else {
        setHasMore(false);
        setNotice("Đã hiển thị toàn bộ kết quả tìm được cho từ khóa này.");
      }
    } catch (err) {
      setError(err?.message || "Không tải thêm được kết quả.");
    } finally {
      setLoadingMore(false);
    }
  };

  const switchSource = (nextSource) => {
    if (nextSource === source) return;
    const trimmed = query.trim();
    setSource(nextSource);
    setPage(1);
    setHasMore(false);
    setError("");
    setNotice("");
    if (connected && client && trimmed) {
      void runSearch(trimmed, { source: nextSource });
    } else {
      setResult(null);
      lastSearchPayload.current = null;
    }
  };

  const verifyCopyright = async (videoId) => {
    if (!client || !videoId) return;
    setVerifyingId(videoId);
    try {
      const report = await client.json("/api/discovery/verify-license", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ video_id: videoId }),
      });
      setVerifiedMap((prev) => ({ ...prev, [videoId]: report }));
    } catch (err) {
      setError(err?.message || "Không kiểm tra được giấy phép video này.");
    } finally {
      setVerifyingId("");
    }
  };

  const toggleSelect = (vid) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(vid)) next.delete(vid);
      else next.add(vid);
      return next;
    });
  };

  const clearSession = () => {
    coverObjectUrls.current.forEach((url) => URL.revokeObjectURL(url));
    coverObjectUrls.current.clear();
    setCoverMap({});
    setResult(null);
    setPage(1);
    setHasMore(false);
    setSelectedIds(new Set());
    setVerifiedMap({});
    lastSearchPayload.current = null;
    setError("");
    setNotice("Đã xóa phiên tìm kiếm trước.");
    setNoticeLink(null);
    try { window.localStorage.removeItem(DISCOVER_SESSION_KEY); } catch {}
  };

  const toggleSelectAll = () => {
    const vids = result?.videos || [];
    if (!vids.length) return;
    if (selectedIds.size === vids.length) setSelectedIds(new Set());
    else setSelectedIds(new Set(vids.map((v) => v.video_id)));
  };

  const enqueueSelected = async () => {
    const vids = (result?.videos || []).filter((v) => selectedIds.has(v.video_id));
    if (!vids.length || !client) return;
    setQueuing(true);
    setNotice("");
    setNoticeLink(null);
    setError("");
    try {
      const res = await client.json("/api/desktop/queue/enqueue", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          items: vids.map((v) => ({
            video_id: v.video_id,
            url: v.url || "",
            title: v.title,
            channel: `${v.platform || source}_discover`,
            cover_url: v.thumbnail || "",
            cover_path: v.cover_path || "",
            duration: Number(v.duration || 0),
            play_count: Number(v.view_count || 0),
            like_count: Number(v.like_count || 0),
            platform: v.platform || source,
            mode: "voiceover",
            boost_level: 50,
            config: {
              url: v.url || "",
              gpu_boost_level: 50,
              boost_gpu: true,
              vocal_separation: Boolean(verifiedMap[v.video_id]?.needs_vocal_separation),
            },
          })),
        }),
      });
      const qCounts = res?.queue?.counts || {};
      const totalQ = (qCounts.running || 0) + (qCounts.queued || 0) + (qCounts.scheduled || 0);
      setNotice(`Đã đẩy ${res.added || vids.length} video vào Hàng đợi!`);
      setNoticeLink({ href: "/queue", label: "Mở Hàng đợi →" });
      notifyQueueEnqueued({
        added: res.added || vids.length,
        totalQueued: totalQ,
        title: vids.length === 1 ? vids[0].title : "",
      });
      setSelectedIds(new Set());
    } catch (err) {
      setError(err?.message || "Không đẩy được vào hàng đợi.");
    } finally {
      setQueuing(false);
    }
  };

  const openInSources = (videoUrl, { video = null, mode = "", inputMode = "" } = {}) => {
    const targetUrl = String(videoUrl || video?.url || "").trim();
    if (!targetUrl) return;
    const resolvedInputMode = inputMode || (video ? "video" : "");
    const resolvedMode = mode || "";
    try {
      window.sessionStorage.setItem(
        "reupai:pending-source-url",
        JSON.stringify({
          url: targetUrl,
          mode: resolvedMode,
          inputMode: resolvedInputMode,
          video: video
            ? {
                video_id: String(video.video_id || "").trim(),
                title: String(video.title || video.video_id || ""),
                cover_url: String(video.thumbnail || video.cover_url || ""),
                cover_path: String(video.cover_path || ""),
                url: targetUrl,
                platform: String(video.platform || (source === "youtube" ? "youtube" : "bilibili")),
                duration: Number(video.duration || 0),
                duration_seconds: Number(video.duration || 0),
                play_count: Number(video.view_count || video.play_count || 0),
                like_count: Number(video.like_count || 0),
                source_name: String(video.channel || video.platform_label || ""),
                channel: "default",
                channel_key: "default",
                published_at: video.upload_date || video.published_at || "",
              }
            : null,
          createdAt: Date.now(),
        }),
      );
    } catch {}
    const qs = new URLSearchParams({ url: targetUrl });
    if (resolvedMode) qs.set("mode", resolvedMode);
    if (resolvedInputMode) qs.set("input", resolvedInputMode);
    router.push(`/sources?${qs.toString()}`);
  };

  const sendToStudio = (targetPath) => {
    const picked = (result?.videos || []).filter((v) => selectedIds.has(v.video_id));
    const list = picked.length > 0 ? picked : (result?.videos || []).slice(0, 12);
    if (!list.length) return;
    try {
      window.sessionStorage.setItem("reupai:studio-seed", JSON.stringify({
        videos: list.map((v) => ({
          ...v,
          platform_video_id: v.video_id,
          cover_url: v.thumbnail || "",
          play_count: v.view_count || 0,
          duration_sec: v.duration || 0,
        })),
      }));
    } catch {}
    router.push(targetPath);
  };

  const openSeriesList = async (item) => {
    if (!client) return;
    setError("");
    setSeriesError("");
    setSeriesSourceItem(item);
    setSeriesSelected(new Set());
    const fallbackChannelUrl = item.channel_url || (item.mid ? `https://space.bilibili.com/${item.mid}` : "");
    setSeriesModal({
      series_title: item.title || "Danh sách tập Series",
      channel: item.channel || "",
      series_url: item.url || "",
      channel_url: fallbackChannelUrl,
      episodes: [],
      collections: [],
    });
    setSeriesLoading(true);
    try {
      const data = await client.json("/api/discovery/series-episodes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        timeoutMs: 25000,
        body: JSON.stringify({
          video_id: item.video_id || "",
          url: item.url || "",
          mid: item.mid || 0,
          series_id: item.series_id || "",
          series_kind: item.series_kind || "",
          title: item.title || "",
          channel: item.channel || "",
        }),
      });
      setSeriesModal(data);
      const allToProxy = [...(data.episodes || []), ...(data.collections || [])];
      if (allToProxy.length) {
        void resolveCovers(allToProxy, coverSearchId.current);
      }
    } catch (err) {
      const msg = err?.message || "Không tải được danh sách tập Series từ Bilibili.";
      setSeriesError(msg);
      setError(msg);
    } finally {
      setSeriesLoading(false);
    }
  };

  const toggleSeriesEp = (vid) => {
    setSeriesSelected((prev) => {
      const next = new Set(prev);
      if (next.has(vid)) next.delete(vid);
      else next.add(vid);
      return next;
    });
  };

  const normalizeLibraryVideo = (v, idx = 0) => {
    const plat = String(v?.platform || (source === "youtube" ? "youtube" : "bilibili") || "unknown").toLowerCase();
    const rawEpisode = Number(v?.episode ?? v?.episode_number ?? 0);
    return {
      video_id: String(v?.video_id || "").trim(),
      platform: plat,
      url: String(v?.url || ""),
      title: String(v?.title || v?.video_id || ""),
      cover_url: String(v?.thumbnail || v?.cover_url || ""),
      source_name: String(v?.channel || v?.platform_label || plat),
      channel_key: "default",
      published_at: v?.upload_date || v?.published_at || "",
      play_count: Number(v?.view_count || v?.play_count || 0),
      like_count: Number(v?.like_count || 0),
      comment_count: Number(v?.comment_count || 0),
      episode_number: Number.isFinite(rawEpisode) && rawEpisode > 0 ? rawEpisode : (idx + 1),
    };
  };

  const openSaveModal = async (tab, items, suggestedName = "") => {
    const cleanItems = (items || []).filter((it) => it && (it.video_id || it.url));
    if (!cleanItems.length || !client) return;
    const baseName = String(
      suggestedName
      || (cleanItems.length === 1 ? cleanItems[0].title : "")
      || query.trim()
      || `Bộ sưu tập ${new Date().toLocaleDateString("vi-VN")}`
    ).trim().slice(0, 120);
    setError("");
    setSaveError("");
    setNewCollectionName(baseName);
    setNewCollectionDesc("");
    setNewSeriesName(baseName);
    setSeriesSaveMode("both");
    setSeriesSaveSort("episode_asc");
    setSaveModal({ tab, items: cleanItems, label: cleanItems.length === 1 ? (cleanItems[0].title || "1 video") : `${cleanItems.length} video đã chọn` });
    setLoadingTargets(true);
    try {
      const [colRes, serRes] = await Promise.all([
        client.json("/api/library/collections").catch(() => ({ collections: [] })),
        client.json("/api/library/series/saved").catch(() => ({ series: [] })),
      ]);
      const cols = Array.isArray(colRes?.collections) ? colRes.collections : [];
      const sers = Array.isArray(serRes?.series) ? serRes.series : [];
      setCollectionsList(cols);
      setSavedSeriesList(sers);
      setTargetCollectionId(cols.length ? String(cols[0].id) : "__new__");
      setTargetSeriesKey(sers.length ? sers[0].series_key : "__new__");
      if (tab === "series" && suggestedName) {
        const match = sers.find((s) => String(s.name || "").trim().toLowerCase() === suggestedName.trim().toLowerCase());
        setTargetSeriesKey(match ? match.series_key : "__new__");
      }
    } finally {
      setLoadingTargets(false);
    }
  };

  const expandSeriesBundles = async (items) => {
    const expanded = [];
    for (const item of items) {
      if (item?.is_series_collection) {
        try {
          const data = await client.json("/api/discovery/series-episodes", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            timeoutMs: 25000,
            body: JSON.stringify({
              video_id: item.video_id || "",
              url: item.url || "",
              mid: item.mid || 0,
              series_id: item.series_id || "",
              series_kind: item.series_kind || "",
              title: item.title || "",
              channel: item.channel || "",
            }),
          });
          if (Array.isArray(data?.episodes) && data.episodes.length) {
            for (const ep of data.episodes) expanded.push(ep);
            continue;
          }
        } catch {
          // Keep original item if expansion fails
        }
      }
      expanded.push(item);
    }
    return expanded;
  };

  const confirmSaveToLibrary = async () => {
    if (!saveModal || !client || savingToLibrary) return;
    setSavingToLibrary(true);
    setError("");
    setSaveError("");
    try {
      const preparedItems = await expandSeriesBundles(saveModal.items);
      const uniqueMap = new Map();
      preparedItems.forEach((raw, idx) => {
        const mapped = normalizeLibraryVideo(raw, idx);
        if (mapped.video_id && !uniqueMap.has(mapped.video_id)) {
          uniqueMap.set(mapped.video_id, mapped);
        }
      });
      const payloadVideos = Array.from(uniqueMap.values());
      if (!payloadVideos.length) {
        throw new Error("Không có video hợp lệ để lưu.");
      }

      if (saveModal.tab === "collection") {
        let colId = targetCollectionId;
        let colName = collectionsList.find((c) => String(c.id) === String(colId))?.name || "";
        if (!colId || colId === "__new__") {
          const nm = newCollectionName.trim();
          if (!nm) throw new Error("Hãy nhập tên Collection mới.");
          const created = await client.json("/api/library/collections", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ name: nm, description: newCollectionDesc.trim() }),
          });
          colId = String(created?.collection?.id || "");
          colName = created?.collection?.name || nm;
          if (!colId) throw new Error("Không tạo được Collection mới.");
        }
        await client.json(`/api/library/collections/${encodeURIComponent(colId)}/videos/batch`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ videos: payloadVideos.slice(0, 200) }),
        });
        setNotice(`Đã lưu ${payloadVideos.length} video vào Collection “${colName}” để xử lý sau!`);
        setNoticeLink({ href: "/collections", label: "Mở Collections →" });
      } else {
        const existingSeries = targetSeriesKey && targetSeriesKey !== "__new__"
          ? savedSeriesList.find((s) => s.series_key === targetSeriesKey)
          : null;
        const name = existingSeries ? existingSeries.name : newSeriesName.trim();
        if (!name) throw new Error("Hãy nhập tên Series mới.");
        const seriesKey = existingSeries
          ? existingSeries.series_key
          : `discover_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
        const prevIds = Array.isArray(existingSeries?.video_ids) ? existingSeries.video_ids.map(String) : [];
        const newIds = payloadVideos.map((v) => v.video_id);
        const mergedIds = [...new Set([...prevIds, ...newIds])];
        await client.json("/api/library/series/saved", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            series_key: seriesKey,
            name,
            source_key: existingSeries?.source_key || `discover_${source}`,
            source_label: existingSeries?.source_label || payloadVideos[0]?.source_name || "Khám phá & CC",
            sort_mode: existingSeries?.sort_mode || seriesSaveSort,
            config: existingSeries?.config || {
              mode: seriesSaveMode,
              voice: "Trúc Ly",
              voice_speed: 1.0,
              source_lang: "auto",
              target_lang: "vi",
              transcript_source: "audio",
              aspect_ratio: "auto",
              boost_gpu: true,
            },
            video_ids: mergedIds,
            videos: payloadVideos.slice(0, 500),
          }),
        });
        setNotice(`Đã lưu ${payloadVideos.length} video vào Series “${name}” để xử lý sau!`);
        setNoticeLink({ href: "/series", label: "Mở Series →" });
      }
      setSaveModal(null);
      setSaveError("");
      setSelectedIds(new Set());
      setSeriesSelected(new Set());
    } catch (err) {
      setSaveError(err?.message || "Không lưu được video vào thư viện.");
    } finally {
      setSavingToLibrary(false);
    }
  };

  const enqueueSeriesEpisodes = async () => {
    const eps = (seriesModal?.episodes || []).filter((e) => seriesSelected.has(e.video_id));
    if (!eps.length || !client) return;
    setQueuing(true);
    try {
      const res = await client.json("/api/desktop/queue/enqueue", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          items: eps.map((e) => ({
            video_id: e.video_id,
            url: e.url || "",
            title: e.title,
            channel: "bilibili_series",
            cover_url: e.thumbnail || "",
            cover_path: e.cover_path || "",
            duration: Number(e.duration || 0),
            play_count: Number(e.view_count || 0),
            platform: e.platform || "bilibili",
            mode: "voiceover",
            boost_level: 50,
            config: { url: e.url || "", gpu_boost_level: 50, boost_gpu: true },
          })),
        }),
      });
      const qCounts = res?.queue?.counts || {};
      const totalQ = (qCounts.running || 0) + (qCounts.queued || 0) + (qCounts.scheduled || 0);
      setNotice(`Đã đẩy ${res.added || eps.length} tập trong Series vào Hàng đợi!`);
      setNoticeLink({ href: "/queue", label: "Mở Hàng đợi →" });
      notifyQueueEnqueued({
        added: res.added || eps.length,
        totalQueued: totalQ,
        message: `Đã đẩy ${res.added || eps.length} tập trong Series vào Hàng đợi`,
      });
      setSeriesModal(null);
    } catch (err) {
      setError(err?.message || "Không đẩy được các tập Series vào hàng đợi.");
    } finally {
      setQueuing(false);
    }
  };

  const videos = result?.videos || [];
  const seriesCount = videos.filter((v) => v.is_series).length;
  const outlierCount = videos.filter((v) => v.is_outlier).length;

  const pillBtn = (active) => ({
    padding: "4px 10px",
    borderRadius: "7px 2px 7px 2px",
    border: `1px solid ${active ? "rgb(239 68 68 / 62%)" : "rgb(255 255 255 / 11%)"}`,
    background: active ? "rgb(220 38 38 / 18%)" : "rgb(255 255 255 / 4%)",
    color: active ? "#fecaca" : "#cbd5e1",
    fontSize: "11.5px",
    fontWeight: active ? 700 : 500,
    cursor: "pointer",
  });

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
      {/* Source Tabs + Search Box */}
      <section className="panel" style={{ padding: "16px 18px" }}>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(230px, 1fr))", gap: "8px", marginBottom: "14px" }}>
          {SOURCE_TABS.map((tab) => {
            const active = source === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                aria-pressed={active}
                onClick={() => switchSource(tab.key)}
                style={{
                  textAlign: "left",
                  padding: "10px 12px",
                  borderRadius: "10px 3px 10px 3px",
                  border: `1px solid ${active ? "rgb(239 68 68 / 60%)" : "rgb(255 255 255 / 9%)"}`,
                  background: active ? "linear-gradient(135deg, rgb(220 38 38 / 16%), rgb(17 17 20 / 92%))" : "rgb(255 255 255 / 2%)",
                  color: "#f1f5f9",
                  cursor: "pointer",
                }}
              >
                <strong style={{ display: "block", fontSize: "12.5px", color: active ? "#fca5a5" : "#f8fafc" }}>{tab.label}</strong>
                <small className="muted" style={{ display: "block", fontSize: "11px", marginTop: "2px", lineHeight: 1.35 }}>{tab.desc}</small>
              </button>
            );
          })}
        </div>

        <form
          onSubmit={(e) => { e.preventDefault(); runSearch(); }}
          style={{ display: "flex", gap: "8px", flexWrap: "wrap", marginBottom: "10px" }}
        >
          <div style={{ flex: "1 1 260px", position: "relative", display: "flex", alignItems: "center" }}>
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Nhập chủ đề muốn tìm (tiếng Việt, Trung, Anh…) hoặc chọn gợi ý bên dưới"
              style={{
                width: "100%",
                minHeight: "38px",
                padding: query ? "0 34px 0 12px" : "0 12px",
                borderRadius: "8px 2px 8px 2px",
                border: "1px solid rgb(255 255 255 / 14%)",
                background: "#0d0d10",
                color: "#f8fafc",
                fontSize: "13px",
              }}
            />
            {query && (
              <button
                type="button"
                aria-label="Xóa từ khóa tìm kiếm"
                onClick={() => { setQuery(""); setError(""); }}
                title="Xóa từ khóa"
                style={{
                  position: "absolute",
                  right: "8px",
                  width: "22px",
                  height: "22px",
                  display: "grid",
                  placeItems: "center",
                  borderRadius: "6px 2px 6px 2px",
                  border: "1px solid rgb(255 255 255 / 12%)",
                  background: "rgb(255 255 255 / 6%)",
                  color: "#cbd5e1",
                  fontSize: "13px",
                  lineHeight: 1,
                  cursor: "pointer",
                }}
              >
                ×
              </button>
            )}
          </div>
          {source === "youtube" && (
            <select
              value={searchLang}
              onChange={(e) => setSearchLang(e.target.value)}
              style={{ minHeight: "38px", padding: "0 10px", borderRadius: "8px 2px 8px 2px", border: "1px solid rgb(255 255 255 / 14%)", background: "#0d0d10", color: "#e2e8f0", fontSize: "12px" }}
            >
              <option value="vi">Tìm tiếng Việt</option>
              <option value="en">Dịch → Tiếng Anh</option>
              <option value="zh">Dịch → Tiếng Trung</option>
              <option value="ja">Dịch → Tiếng Nhật</option>
              <option value="ko">Dịch → Tiếng Hàn</option>
            </select>
          )}
          <button type="submit" className="btn primary" disabled={!connected} style={{ minHeight: "38px", padding: "0 18px" }}>
            {loading ? "Đang quét nguồn…" : "Tìm video"}
          </button>
          {source === "youtube" && (
            <button
              type="button"
              className="btn"
              disabled={loading || !connected}
              onClick={() => { setLicenseFilter("cc"); runSearch(null, { licenseFilter: "cc" }); }}
              style={{ minHeight: "38px", borderColor: "rgb(239 68 68 / 45%)", color: "#fca5a5" }}
            >
              Lọc CC BY sạch
            </button>
          )}
        </form>

        {/* Quick Topic Chips */}
        <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", marginBottom: "12px" }}>
          {(QUICK_TOPICS[source] || []).map((t) => (
            <button key={t} type="button" aria-pressed={query === t} onClick={() => runSearch(t)} style={{ ...pillBtn(query === t), borderRadius: "6px 2px 6px 2px", fontSize: "11px" }}>
              {t}
            </button>
          ))}
        </div>

        {/* CN Platform Filters + Series Priority + Sort Tags */}
        {(source === "cn" || source === "cn_series" || source === "all_platforms") && (
          <div style={{ display: "flex", gap: "10px", alignItems: "center", flexWrap: "wrap", fontSize: "12px" }}>
            {source === "cn" && (
              <div style={{ display: "flex", gap: "6px", alignItems: "center", flexWrap: "wrap" }}>
                <span className="muted">Nguồn TQ:</span>
                {[["bilibili", "Bilibili"], ["douyin", "Douyin"], ["rednote", "RedNote"]].map(([k, lbl]) => (
                  <button key={k} type="button" aria-pressed={cnPlatforms.includes(k)} style={pillBtn(cnPlatforms.includes(k))} onClick={() => toggleCnPlatform(k)}>
                    {cnPlatforms.includes(k) ? "✓ " : ""}{lbl}
                  </button>
                ))}
              </div>
            )}
            {source !== "cn_series" && (
              <button
                type="button"
                aria-pressed={preferSeries}
                style={{ ...pillBtn(preferSeries), padding: "4px 9px", borderRadius: "6px 2px 6px 2px", fontSize: "11px", lineHeight: 1.1, whiteSpace: "nowrap" }}
                onClick={() => {
                  const nextPref = !preferSeries;
                  setPreferSeries(nextPref);
                  if (connected && query.trim()) {
                    void runSearch(null, { preferSeries: nextPref });
                  }
                }}
                title="Đẩy các bộ dài tập / hợp tuyển (合集 / 全集) lên đầu"
              >
                {preferSeries ? "✓ " : ""}Ưu tiên Series
              </button>
            )}
            <div style={{ display: "flex", gap: "6px", alignItems: "center", flexWrap: "wrap" }}>
              <span className="muted">Bộ lọc:</span>
              {SORT_TAGS.map((tag) => (
                <button
                  key={tag.key}
                  type="button"
                  aria-pressed={sort === tag.key}
                  title={tag.hint}
                  style={pillBtn(sort === tag.key)}
                  onClick={() => {
                    setSort(tag.key);
                    if (connected && query.trim()) {
                      void runSearch(null, { sort: tag.key });
                    }
                  }}
                >
                  {tag.label}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* YouTube-specific filter rows */}
        {source === "youtube" && (
          <div style={{ display: "flex", flexDirection: "column", gap: "8px", fontSize: "12px" }}>
            <div style={{ display: "flex", gap: "6px", alignItems: "center", flexWrap: "wrap" }}>
              <span className="muted" style={{ minWidth: "70px" }}>Bộ lọc:</span>
              {SORT_TAGS.map((tag) => (
                <button
                  key={tag.key}
                  type="button"
                  aria-pressed={sort === tag.key}
                  title={tag.hint}
                  style={pillBtn(sort === tag.key)}
                  onClick={() => {
                    setSort(tag.key);
                    if (connected && query.trim()) {
                      void runSearch(null, { sort: tag.key });
                    }
                  }}
                >
                  {tag.label}
                </button>
              ))}
            </div>
            <div style={{ display: "flex", gap: "6px", alignItems: "center", flexWrap: "wrap" }}>
              <span className="muted" style={{ minWidth: "70px" }}>Thời gian:</span>
              {[["all", "Mọi lúc"], ["today", "Hôm nay"], ["week", "7 ngày"], ["month", "30 ngày"], ["year", "1 năm"]].map(([k, lbl]) => (
                <button
                  key={k}
                  type="button"
                  style={pillBtn(timeFilter === k)}
                  onClick={() => {
                    setTimeFilter(k);
                    if (connected && query.trim()) void runSearch(null, { timeFilter: k });
                  }}
                >
                  {lbl}
                </button>
              ))}
            </div>
            <div style={{ display: "flex", gap: "6px", alignItems: "center", flexWrap: "wrap" }}>
              <span className="muted" style={{ minWidth: "70px" }}>Loại nguồn:</span>
              <button
                type="button"
                style={pillBtn(licenseFilter === "all" && durationFilter === "all")}
                onClick={() => {
                  setLicenseFilter("all");
                  setDurationFilter("all");
                  if (connected && query.trim()) void runSearch(null, { licenseFilter: "all", durationFilter: "all" });
                }}
              >
                Tất cả
              </button>
              <button
                type="button"
                style={pillBtn(licenseFilter === "cc")}
                onClick={() => {
                  const nextLic = licenseFilter === "cc" ? "all" : "cc";
                  setLicenseFilter(nextLic);
                  if (connected && query.trim()) void runSearch(null, { licenseFilter: nextLic });
                }}
              >
                Creative Commons (CC BY)
              </button>
              <button
                type="button"
                style={pillBtn(durationFilter === "long")}
                onClick={() => {
                  const nextDur = durationFilter === "long" ? "all" : "long";
                  setDurationFilter(nextDur);
                  if (connected && query.trim()) void runSearch(null, { durationFilter: nextDur });
                }}
              >
                Dài &gt; 20 phút
              </button>
              <button
                type="button"
                style={pillBtn(durationFilter === "short")}
                onClick={() => {
                  const nextDur = durationFilter === "short" ? "all" : "short";
                  setDurationFilter(nextDur);
                  if (connected && query.trim()) void runSearch(null, { durationFilter: nextDur });
                }}
              >
                Ngắn &lt; 4 phút
              </button>
            </div>
          </div>
        )}

        {result?.translated_query && (
          <p className="muted" style={{ fontSize: "11.5px", marginTop: "10px", color: "#fca5a5" }}>
            Đã tự dịch từ khóa sang tiếng Trung: <strong>“{result.original_query}”</strong> → <strong>“{result.translated_query}”</strong>
          </p>
        )}
        {error && <p role="alert" style={{ color: "#fda4af", marginTop: "8px", fontSize: "12.5px" }}>{error}</p>}
        {notice && (
          <p role="status" style={{ color: "#fca5a5", marginTop: "8px", fontSize: "12.5px", display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
            <span>{notice}</span>
            {(noticeLink || notice.includes("Hàng đợi")) && (
              <Link href={noticeLink?.href || "/queue"} className="btn primary" style={{ fontSize: "11.5px", minHeight: "26px", padding: "2px 10px" }}>
                {noticeLink?.label || "Mở Hàng đợi →"}
              </Link>
            )}
          </p>
        )}
      </section>

      {/* Results Grid */}
      {result && (
        <section className="panel" style={{ padding: "16px 18px" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "10px", flexWrap: "wrap", marginBottom: "12px" }}>
            <div style={{ display: "flex", gap: "14px", flexWrap: "wrap", fontSize: "12.5px" }}>
              <span>
                Tìm thấy: <strong>{videos.length}</strong> video
                {page > 1 && <span className="muted"> (Trang 1–{page})</span>}
              </span>
              <span>Series dài tập: <strong style={{ color: "#fca5a5" }}>{seriesCount}</strong></span>
              {result.median_views > 0 && <span>Trung vị: <strong>{formatViews(result.median_views)} view</strong></span>}
              {outlierCount > 0 && <span>Đột biến (≥2×): <strong style={{ color: "#fcd34d" }}>{outlierCount}</strong></span>}
            </div>
            <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
              {hasMore && (
                <button type="button" className="btn" onClick={() => loadMore(1)} disabled={loading || loadingMore}>
                  {loadingMore ? "Đang tải thêm…" : `+ Tải thêm (Trang ${page + 1})`}
                </button>
              )}
              <button type="button" className="btn" onClick={toggleSelectAll} disabled={!videos.length}>
                {selectedIds.size === videos.length && videos.length > 0 ? "Bỏ chọn hết" : "Chọn hết"}
              </button>
              <button type="button" className="btn" onClick={clearSession} title="Xóa danh sách kết quả hiện tại để tìm mới">
                Xóa kết quả
              </button>
              <button type="button" className="btn" onClick={() => sendToStudio("/studio/youtube")} disabled={!videos.length} title="Đẩy video đã chọn (hoặc top kết quả) sang YouTube Studio 16:9">
                → YouTube Studio
              </button>
              <button type="button" className="btn" onClick={() => sendToStudio("/studio/shorts")} disabled={!videos.length} title="Đẩy video đã chọn (hoặc top kết quả) sang Shorts Studio 9:16">
                → Shorts Studio
              </button>
              <button
                type="button"
                className="btn"
                disabled={!selectedIds.size || savingToLibrary}
                onClick={() => openSaveModal("collection", videos.filter((v) => selectedIds.has(v.video_id)))}
                title="Lưu các video đã chọn vào Collection để xử lý sau"
              >
                + Lưu Collection ({selectedIds.size})
              </button>
              <button
                type="button"
                className="btn"
                disabled={!selectedIds.size || savingToLibrary}
                onClick={() => openSaveModal("series", videos.filter((v) => selectedIds.has(v.video_id)))}
                title="Lưu các video đã chọn thành Series để xử lý hàng loạt sau"
              >
                + Lưu Series ({selectedIds.size})
              </button>
              <button type="button" className="btn primary" onClick={enqueueSelected} disabled={!selectedIds.size || queuing}>
                {queuing ? "Đang đẩy hàng đợi…" : `+ Đẩy vào hàng đợi (${selectedIds.size})`}
              </button>
            </div>
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(265px, 1fr))", gap: "12px" }}>
            {videos.map((v, idx) => {
              const checked = selectedIds.has(v.video_id);
              const verified = verifiedMap[v.video_id];
              const safetyScore = verified?.safety_score ?? v.safety_score;
              const safetyLevel = verified?.safety_level ?? v.safety_level;
              const safetyLabel = verified?.safety_label ?? v.safety_label;
              const sStyle = SAFETY_STYLE[safetyLevel] || SAFETY_STYLE.safe;
              const pKey = (v.platform || (source === "youtube" ? "youtube" : "bilibili")).toLowerCase();
              const pBadge = PLATFORM_BADGE_STYLE[pKey] || PLATFORM_BADGE_STYLE.bilibili;
              const imgSrc = coverMap[v.video_id] || v.thumbnail || "";

              return (
                <article
                  key={v.video_id}
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    borderRadius: "10px 3px 10px 3px",
                    overflow: "hidden",
                    border: `1px solid ${checked ? "rgb(239 68 68 / 65%)" : "rgb(255 255 255 / 9%)"}`,
                    background: "#111114",
                  }}
                >
                  <div style={{ position: "relative", width: "100%", aspectRatio: "16 / 9", overflow: "hidden", flexShrink: 0, background: "#09090b", cursor: "pointer" }} onClick={() => toggleSelect(v.video_id)}>
                    {imgSrc ? (
                      <img src={imgSrc} alt={v.title} loading="lazy" referrerPolicy="no-referrer" style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover", display: "block" }} />
                    ) : (
                      <div style={{ position: "absolute", inset: 0, width: "100%", height: "100%", display: "grid", placeItems: "center", color: "#64748b", fontSize: "12px" }}>{pBadge.label}</div>
                    )}
                    {/* TOP-LEFT PLATFORM SOURCE BADGE + SERIES + OUTLIER */}
                    <span style={{ position: "absolute", left: "8px", top: "8px", display: "inline-flex", gap: "5px", alignItems: "center", flexWrap: "wrap", maxWidth: "calc(100% - 16px)" }}>
                      <input type="checkbox" checked={checked} onChange={() => {}} aria-label={`Chọn ${v.title}`} style={{ width: "15px", height: "15px", cursor: "pointer", accentColor: "#ef4444" }} />
                      <span style={{ padding: "2px 7px", borderRadius: "6px 2px 6px 2px", background: pBadge.bg, color: pBadge.color, fontSize: "10.5px", fontWeight: 800, boxShadow: "0 2px 6px rgba(0,0,0,0.45)" }}>
                        {v.platform_label || pBadge.label}
                      </span>
                      {v.is_series_collection ? (
                        <button
                          type="button"
                          onClick={(ev) => { ev.stopPropagation(); void openSeriesList(v); }}
                          title="Bấm để mở danh sách tất cả các tập trong Series này"
                          style={{ border: "1px solid rgba(252, 165, 165, 0.4)", padding: "2px 7px", borderRadius: "6px 2px 6px 2px", background: "rgba(220, 38, 38, 0.94)", color: "#ffffff", fontSize: "10.5px", fontWeight: 800, cursor: "pointer" }}
                        >
                          {v.episodes_count} tập ▾
                        </button>
                      ) : v.is_series ? (
                        <button
                          type="button"
                          onClick={(ev) => { ev.stopPropagation(); void openSeriesList(v); }}
                          title="Bấm để xem toàn bộ danh sách tập / bộ Series của video này"
                          style={{ border: "1px solid rgba(252, 165, 165, 0.4)", padding: "2px 7px", borderRadius: "6px 2px 6px 2px", background: "rgba(220, 38, 38, 0.92)", color: "#ffffff", fontSize: "10px", fontWeight: 800, cursor: "pointer" }}
                        >
                          Series dài tập ▾
                        </button>
                      ) : null}
                      {v.is_outlier && (
                        <span style={{ padding: "2px 7px", borderRadius: "6px 2px 6px 2px", background: "rgba(245, 158, 11, 0.94)", color: "#0b0d13", fontSize: "10px", fontWeight: 800 }}>
                          ×{v.outlier_ratio} trung vị
                        </span>
                      )}
                      {v.is_cc && (
                        <span style={{ padding: "2px 6px", borderRadius: "6px 2px 6px 2px", background: "rgba(220, 38, 38, 0.92)", color: "#ffffff", fontSize: "10px", fontWeight: 800 }}>
                          CC BY
                        </span>
                      )}
                    </span>
                    {v.duration > 0 && (
                      <span style={{ position: "absolute", right: "8px", bottom: "8px", padding: "2px 6px", borderRadius: "5px 2px 5px 2px", background: "rgba(0,0,0,0.82)", color: "#f8fafc", fontSize: "10.5px", fontWeight: 700 }}>
                        {formatDuration(v.duration)}
                      </span>
                    )}
                    <span style={{ position: "absolute", left: "8px", bottom: "8px", padding: "1px 6px", borderRadius: "5px 2px 5px 2px", background: "rgba(0,0,0,0.72)", color: "#cbd5e1", fontSize: "10px", fontWeight: 700 }}>
                      #{idx + 1}
                    </span>
                  </div>
                  <div style={{ padding: "10px 12px 12px", display: "flex", flexDirection: "column", gap: "6px", flex: 1, minWidth: 0 }}>
                    <div
                      style={{
                        fontSize: "12.5px",
                        fontWeight: 700,
                        lineHeight: 1.38,
                        minHeight: "35px",
                        maxHeight: "35px",
                        display: "-webkit-box",
                        WebkitLineClamp: 2,
                        WebkitBoxOrient: "vertical",
                        overflow: "hidden",
                        wordBreak: "break-word",
                        flexShrink: 0,
                      }}
                    >
                      {v.title}
                    </div>
                    <div className="muted" style={{ fontSize: "11px", lineHeight: 1.35, flexShrink: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {v.is_series_collection
                        ? `Trọn bộ ${v.episodes_count} tập · Kênh ${v.channel || pBadge.label}`
                        : [
                            v.view_count > 0 ? `${formatViews(v.view_count)} view` : "",
                            v.like_count > 0 ? `♥ ${formatViews(v.like_count)}` : "",
                            v.upload_date ? v.upload_date : "",
                            v.channel || pBadge.label,
                          ].filter(Boolean).join(" · ")}
                    </div>

                    {safetyScore !== undefined && (
                      <div style={{ padding: "5px 8px", borderRadius: "7px 2px 7px 2px", background: sStyle.bg, border: `1px solid ${sStyle.border}`, color: sStyle.color, fontSize: "11px", lineHeight: 1.35 }}>
                        <strong>Điểm sạch: {safetyScore}/100 · {safetyLabel}</strong>
                        {verified?.recommendation && <div style={{ color: "#e2e8f0", marginTop: "2px", fontSize: "10.5px" }}>{verified.recommendation}</div>}
                      </div>
                    )}

                    <div style={{ display: "flex", gap: "6px", marginTop: "auto", paddingTop: "6px", flexWrap: "wrap" }}>
                      <button type="button" className="btn primary" style={{ flex: 1, fontSize: "11.5px", minHeight: "30px" }} onClick={() => v.is_series_collection ? openSeriesList(v) : openInSources(v.url, { video: v, mode: "voiceover" })}>
                        {v.is_series_collection ? "Xem danh sách tập" : "Làm Vietsub / Voice"}
                      </button>
                      {!v.is_series_collection && v.is_series && (
                        <button
                          type="button"
                          className="btn"
                          style={{ fontSize: "11px", minHeight: "30px", padding: "0 9px", borderColor: "rgb(239 68 68 / 48%)", color: "#fca5a5" }}
                          onClick={() => openSeriesList(v)}
                          title="Mở danh sách các tập trong Series của video này"
                        >
                          List Series
                        </button>
                      )}
                      {pKey === "youtube" && (
                        <button
                          type="button"
                          className="btn"
                          style={{ fontSize: "11px", minHeight: "30px", padding: "0 9px" }}
                          disabled={verifyingId === v.video_id}
                          onClick={() => verifyCopyright(v.video_id)}
                        >
                          {verifyingId === v.video_id ? "Đang check…" : "Check bản quyền"}
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn"
                        style={{ fontSize: "11px", minHeight: "30px", padding: "0 9px" }}
                        onClick={() => openSaveModal("collection", [v], v.title || "")}
                        title="Lưu video này vào Collection hoặc Series để xử lý sau"
                      >
                        + Lưu
                      </button>
                      <a href={v.url} target="_blank" rel="noreferrer" className="btn" style={{ fontSize: "11.5px", minHeight: "30px", padding: "0 9px" }} title="Mở link gốc">
                        ↗
                      </a>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>

          <div
            style={{
              display: "flex",
              justifyContent: "center",
              alignItems: "center",
              gap: "10px",
              flexWrap: "wrap",
              marginTop: "16px",
              paddingTop: "14px",
              borderTop: "1px solid rgb(255 255 255 / 8%)",
            }}
          >
            <span className="muted" style={{ fontSize: "12px" }}>
              Đang hiển thị <strong>{videos.length}</strong> video (Trang {page > 1 ? `1–${page}` : "1"})
            </span>
            {hasMore ? (
              <>
                <button
                  type="button"
                  className="btn primary"
                  disabled={loading || loadingMore}
                  onClick={() => loadMore(1)}
                >
                  {loadingMore ? "Đang tải thêm video…" : `+ Tải thêm kết quả (Trang ${page + 1})`}
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={loading || loadingMore}
                  onClick={() => loadMore(3)}
                  title="Tải liên tiếp 3 trang kết quả tiếp theo (~100–140 video)"
                >
                  {loadingMore ? "Đang quét…" : "+ Tải nhanh 3 trang"}
                </button>
              </>
            ) : (
              videos.length > 0 && (
                <span className="muted" style={{ fontSize: "12px" }}>
                  · Đã tải hết kết quả khả dụng cho từ khóa này.
                </span>
              )
            )}
          </div>
        </section>
      )}

      {/* Series Episode List Modal */}
      {seriesModal && (
        <div
          role="dialog"
          aria-modal="true"
          onClick={(e) => { if (e.target === e.currentTarget) setSeriesModal(null); }}
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 80,
            background: "rgba(6, 8, 14, 0.78)",
            backdropFilter: "blur(6px)",
            display: "grid",
            placeItems: "center",
            padding: "18px",
          }}
        >
          <div style={{ width: "min(860px, 100%)", maxHeight: "88vh", display: "flex", flexDirection: "column", borderRadius: "12px 4px 12px 4px", border: "1px solid rgb(239 68 68 / 28%)", background: "#101013", color: "#f8fafc", overflow: "hidden" }}>
            <div style={{ padding: "14px 18px", borderBottom: "1px solid rgb(255 255 255 / 9%)", display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "12px" }}>
              <div>
                <span style={{ display: "inline-block", padding: "2px 8px", borderRadius: "6px 2px 6px 2px", background: "rgb(220 38 38 / 18%)", border: "1px solid rgb(239 68 68 / 38%)", color: "#fca5a5", fontSize: "10.5px", fontWeight: 700, marginBottom: "4px" }}>
                  DANH SÁCH SERIES / TẬP PHIM
                </span>
                <h3 style={{ margin: 0, fontSize: "16px" }}>{seriesModal.series_title}</h3>
                {seriesModal.channel && <small className="muted">Kênh: {seriesModal.channel}</small>}
              </div>
              <button type="button" className="btn" onClick={() => setSeriesModal(null)}>Đóng</button>
            </div>

            <div style={{ padding: "12px 18px", overflowY: "auto", display: "flex", flexDirection: "column", gap: "12px", flex: 1 }}>
              {seriesLoading ? (
                <p className="muted" style={{ padding: "24px 0", textAlign: "center" }}>Đang tải danh sách các tập từ Bilibili…</p>
              ) : seriesError ? (
                <div style={{ padding: "18px", borderRadius: "10px", border: "1px solid rgb(239 68 68 / 38%)", background: "rgb(220 38 38 / 10%)", display: "flex", flexDirection: "column", gap: "10px", alignItems: "center", textAlign: "center" }}>
                  <strong style={{ color: "#fda4af", fontSize: "13px" }}>Không tải được danh sách tập</strong>
                  <p style={{ margin: 0, fontSize: "12.5px", color: "#fecaca" }}>{seriesError}</p>
                  <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", justifyContent: "center" }}>
                    {seriesSourceItem && (
                      <button type="button" className="btn primary" onClick={() => openSeriesList(seriesSourceItem)}>
                        Thử tải lại
                      </button>
                    )}
                    {(seriesModal.channel_url || seriesModal.series_url) && (
                      <button type="button" className="btn" onClick={() => openInSources(seriesModal.channel_url || seriesModal.series_url, { inputMode: "channel" })}>
                        Mở trong Nguồn video
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                <>
                  {seriesModal.collections?.length > 0 && (
                    <div>
                      <strong style={{ display: "block", fontSize: "12px", color: "#fca5a5", marginBottom: "6px" }}>
                        Các Bộ Series khác trên kênh này ({seriesModal.collections.length} bộ):
                      </strong>
                      <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
                        {seriesModal.collections.map((col) => (
                          <button key={col.video_id} type="button" className="btn" style={{ fontSize: "11.5px", padding: "4px 10px" }} onClick={() => openSeriesList(col)}>
                            {col.title} ({col.episodes_count} tập)
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                    <strong style={{ fontSize: "12.5px" }}>Tổng cộng: {seriesModal.episodes?.length || 0} tập</strong>
                    <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
                      {seriesModal.episodes?.length > 1 && (
                        <>
                          <button
                            type="button"
                            className="btn"
                            onClick={() => {
                              const allIds = (seriesModal.episodes || []).map((e) => e.video_id);
                              setSeriesSelected(seriesSelected.size === allIds.length ? new Set() : new Set(allIds));
                            }}
                          >
                            {seriesSelected.size === (seriesModal.episodes?.length || 0) ? "Bỏ chọn tất cả" : "Chọn tất cả tập"}
                          </button>
                          <button type="button" className="btn primary" disabled={!seriesSelected.size || queuing} onClick={enqueueSeriesEpisodes}>
                            + Đẩy vào hàng đợi ({seriesSelected.size})
                          </button>
                        </>
                      )}
                      {seriesModal.episodes?.length > 0 && (
                        <>
                          <button
                            type="button"
                            className="btn"
                            disabled={savingToLibrary}
                            onClick={() => {
                              const eps = seriesSelected.size
                                ? (seriesModal.episodes || []).filter((e) => seriesSelected.has(e.video_id))
                                : (seriesModal.episodes || []);
                              void openSaveModal("collection", eps, seriesModal.series_title || "");
                            }}
                            title={seriesSelected.size ? "Lưu các tập đã chọn vào Collection" : "Lưu toàn bộ các tập trong Series vào Collection"}
                          >
                            + Lưu Collection ({seriesSelected.size || seriesModal.episodes.length})
                          </button>
                          <button
                            type="button"
                            className="btn"
                            disabled={savingToLibrary}
                            onClick={() => {
                              const eps = seriesSelected.size
                                ? (seriesModal.episodes || []).filter((e) => seriesSelected.has(e.video_id))
                                : (seriesModal.episodes || []);
                              void openSaveModal("series", eps, seriesModal.series_title || "");
                            }}
                            title={seriesSelected.size ? "Lưu các tập đã chọn vào mục Series" : "Lưu toàn bộ bộ Series này để xử lý sau"}
                          >
                            + Lưu Series ({seriesSelected.size || seriesModal.episodes.length})
                          </button>
                        </>
                      )}
                      {(seriesModal.channel_url || seriesModal.series_url) && (
                        <button type="button" className="btn" onClick={() => openInSources(seriesModal.channel_url || seriesModal.series_url, { inputMode: "channel" })}>
                          Mở kênh trong Nguồn video
                        </button>
                      )}
                      {seriesModal.series_url && (
                        <a href={seriesModal.series_url} target="_blank" rel="noreferrer" className="btn">Mở gốc ↗</a>
                      )}
                    </div>
                  </div>

                  <div style={{ display: "flex", flexDirection: "column", gap: "7px" }}>
                    {(seriesModal.episodes || []).map((ep) => {
                      const epThumb = coverMap[ep.video_id] || ep.thumbnail || "";
                      const isSel = seriesSelected.has(ep.video_id);
                      return (
                        <div
                          key={ep.video_id}
                          style={{
                            display: "flex",
                            alignItems: "center",
                            gap: "10px",
                            padding: "7px 10px",
                            borderRadius: "9px 3px 9px 3px",
                            border: `1px solid ${isSel ? "rgb(239 68 68 / 58%)" : "rgb(255 255 255 / 8%)"}`,
                            background: isSel ? "rgb(220 38 38 / 12%)" : "rgb(255 255 255 / 2%)",
                          }}
                        >
                          <input type="checkbox" checked={isSel} onChange={() => toggleSeriesEp(ep.video_id)} style={{ width: "15px", height: "15px", cursor: "pointer", accentColor: "#ef4444" }} />
                          <span style={{ padding: "2px 7px", borderRadius: "6px 2px 6px 2px", background: "#00aeec", color: "#041b26", fontSize: "10.5px", fontWeight: 800, flexShrink: 0 }}>
                            Tập {ep.episode}
                          </span>
                          {epThumb ? (
                            <img src={epThumb} alt="" referrerPolicy="no-referrer" style={{ width: "74px", height: "42px", objectFit: "cover", borderRadius: "6px 2px 6px 2px", flexShrink: 0, background: "#000" }} />
                          ) : null}
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <strong style={{ display: "block", fontSize: "12.5px", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{ep.title}</strong>
                            <small className="muted" style={{ fontSize: "11px" }}>
                              {ep.duration > 0 ? formatDuration(ep.duration) : ""}{ep.view_count > 0 ? ` · ${formatViews(ep.view_count)} view` : ""}
                            </small>
                          </div>
                          <button type="button" className="btn primary" style={{ fontSize: "11px", minHeight: "28px", padding: "0 10px" }} onClick={() => openInSources(ep.url, { video: ep, mode: "voiceover" })}>
                            Làm Vietsub / Voice
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Save to Collection / Series Modal */}
      {saveModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Lưu video vào Collection hoặc Series"
          onClick={(e) => { if (e.target === e.currentTarget && !savingToLibrary) setSaveModal(null); }}
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 90,
            background: "rgba(6, 8, 14, 0.78)",
            backdropFilter: "blur(6px)",
            display: "grid",
            placeItems: "center",
            padding: "18px",
          }}
        >
          <div style={{ width: "min(520px, 100%)", borderRadius: "12px 4px 12px 4px", border: "1px solid rgb(239 68 68 / 32%)", background: "#101014", color: "#f8fafc", overflow: "hidden", boxShadow: "0 20px 60px rgba(0,0,0,0.6)" }}>
            <div style={{ padding: "14px 18px", borderBottom: "1px solid rgb(255 255 255 / 9%)", display: "flex", justifyContent: "space-between", alignItems: "center", gap: "10px" }}>
              <div>
                <strong style={{ display: "block", fontSize: "15px" }}>Lưu để xử lý sau</strong>
                <small className="muted" style={{ fontSize: "11.5px" }}>{saveModal.label}</small>
              </div>
              <button type="button" className="btn" disabled={savingToLibrary} onClick={() => setSaveModal(null)}>Đóng</button>
            </div>

            <div style={{ padding: "14px 18px", display: "flex", flexDirection: "column", gap: "12px" }}>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
                <button
                  type="button"
                  style={{ ...pillBtn(saveModal.tab === "collection"), padding: "8px 10px", fontSize: "12.5px" }}
                  onClick={() => { setSaveError(""); setSaveModal((prev) => (prev ? { ...prev, tab: "collection" } : prev)); }}
                >
                  Lưu vào Collection
                </button>
                <button
                  type="button"
                  style={{ ...pillBtn(saveModal.tab === "series"), padding: "8px 10px", fontSize: "12.5px" }}
                  onClick={() => { setSaveError(""); setSaveModal((prev) => (prev ? { ...prev, tab: "series" } : prev)); }}
                >
                  Lưu vào Series
                </button>
              </div>

              {loadingTargets ? (
                <p className="muted" style={{ fontSize: "12px", margin: "4px 0" }}>Đang tải danh sách Collection &amp; Series trên máy…</p>
              ) : saveModal.tab === "collection" ? (
                <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
                  <label style={{ display: "flex", flexDirection: "column", gap: "5px", fontSize: "12px" }}>
                    <span className="muted">Chọn Collection đích:</span>
                    <select
                      value={targetCollectionId}
                      onChange={(e) => setTargetCollectionId(e.target.value)}
                      style={{ minHeight: "36px", padding: "0 10px", borderRadius: "8px 2px 8px 2px", border: "1px solid rgb(255 255 255 / 14%)", background: "#09090d", color: "#f8fafc", fontSize: "12.5px" }}
                    >
                      <option value="__new__">+ Tạo Collection mới…</option>
                      {collectionsList.map((col) => (
                        <option key={col.id} value={String(col.id)}>
                          {col.name} · {col.video_count || 0} video
                        </option>
                      ))}
                    </select>
                  </label>

                  {targetCollectionId === "__new__" && (
                    <>
                      <label style={{ display: "flex", flexDirection: "column", gap: "5px", fontSize: "12px" }}>
                        <span className="muted">Tên Collection mới:</span>
                        <input
                          value={newCollectionName}
                          onChange={(e) => setNewCollectionName(e.target.value)}
                          placeholder="VD: Tiên hiệp chờ Vietsub"
                          style={{ minHeight: "36px", padding: "0 10px", borderRadius: "8px 2px 8px 2px", border: "1px solid rgb(255 255 255 / 14%)", background: "#09090d", color: "#f8fafc", fontSize: "12.5px" }}
                        />
                      </label>
                      <label style={{ display: "flex", flexDirection: "column", gap: "5px", fontSize: "12px" }}>
                        <span className="muted">Ghi chú (không bắt buộc):</span>
                        <input
                          value={newCollectionDesc}
                          onChange={(e) => setNewCollectionDesc(e.target.value)}
                          placeholder="Ghi chú nguồn hoặc lịch đăng…"
                          style={{ minHeight: "34px", padding: "0 10px", borderRadius: "8px 2px 8px 2px", border: "1px solid rgb(255 255 255 / 14%)", background: "#09090d", color: "#f8fafc", fontSize: "12px" }}
                        />
                      </label>
                    </>
                  )}
                </div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
                  <label style={{ display: "flex", flexDirection: "column", gap: "5px", fontSize: "12px" }}>
                    <span className="muted">Chọn Series đích:</span>
                    <select
                      value={targetSeriesKey}
                      onChange={(e) => setTargetSeriesKey(e.target.value)}
                      style={{ minHeight: "36px", padding: "0 10px", borderRadius: "8px 2px 8px 2px", border: "1px solid rgb(255 255 255 / 14%)", background: "#09090d", color: "#f8fafc", fontSize: "12.5px" }}
                    >
                      <option value="__new__">+ Tạo Series mới…</option>
                      {savedSeriesList.map((ser) => (
                        <option key={ser.series_key} value={ser.series_key}>
                          {ser.name} · {ser.total_count || ser.video_ids?.length || 0} tập
                        </option>
                      ))}
                    </select>
                  </label>

                  {targetSeriesKey === "__new__" && (
                    <>
                      <label style={{ display: "flex", flexDirection: "column", gap: "5px", fontSize: "12px" }}>
                        <span className="muted">Tên Series mới:</span>
                        <input
                          value={newSeriesName}
                          onChange={(e) => setNewSeriesName(e.target.value)}
                          placeholder="VD: Phàm Nhân Tu Tiên 1–176"
                          style={{ minHeight: "36px", padding: "0 10px", borderRadius: "8px 2px 8px 2px", border: "1px solid rgb(255 255 255 / 14%)", background: "#09090d", color: "#f8fafc", fontSize: "12.5px" }}
                        />
                      </label>
                      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
                        <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "11.5px" }}>
                          <span className="muted">Chế độ xử lý sẵn:</span>
                          <select
                            value={seriesSaveMode}
                            onChange={(e) => setSeriesSaveMode(e.target.value)}
                            style={{ minHeight: "34px", padding: "0 8px", borderRadius: "8px 2px 8px 2px", border: "1px solid rgb(255 255 255 / 14%)", background: "#09090d", color: "#f8fafc", fontSize: "12px" }}
                          >
                            <option value="both">Vietsub + Voice</option>
                            <option value="subtitle">Chỉ Vietsub</option>
                            <option value="voice">Chỉ Lồng tiếng AI</option>
                          </select>
                        </label>
                        <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "11.5px" }}>
                          <span className="muted">Thứ tự tập:</span>
                          <select
                            value={seriesSaveSort}
                            onChange={(e) => setSeriesSaveSort(e.target.value)}
                            style={{ minHeight: "34px", padding: "0 8px", borderRadius: "8px 2px 8px 2px", border: "1px solid rgb(255 255 255 / 14%)", background: "#09090d", color: "#f8fafc", fontSize: "12px" }}
                          >
                            <option value="episode_asc">Từ tập 1 → cuối</option>
                            <option value="oldest_first">Ngày đăng cũ → mới</option>
                          </select>
                        </label>
                      </div>
                    </>
                  )}
                </div>
              )}

              {saveError && (
                <p role="alert" style={{ margin: 0, padding: "8px 10px", borderRadius: "8px 2px 8px 2px", border: "1px solid rgb(239 68 68 / 45%)", background: "rgb(220 38 38 / 12%)", color: "#fecaca", fontSize: "12px" }}>
                  {saveError}
                </p>
              )}

              <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px", paddingTop: "6px" }}>
                <button type="button" className="btn" disabled={savingToLibrary} onClick={() => setSaveModal(null)}>
                  Hủy
                </button>
                <button
                  type="button"
                  className="btn primary"
                  disabled={savingToLibrary || loadingTargets}
                  onClick={confirmSaveToLibrary}
                >
                  {savingToLibrary
                    ? "Đang lưu…"
                    : saveModal.tab === "collection"
                      ? "Xác nhận lưu Collection"
                      : "Xác nhận lưu Series"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
