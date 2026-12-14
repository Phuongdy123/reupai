// Generated from the mature local Sources UI by web/scripts/sync-source-ui.mjs.
// All API and media transport is supplied by the shared LocalEngineClient.
import { prepareSourceInput, isDirectVideoInput, isPublicSourceHost, videoUrlForIdentity } from "../lib/source-url-input.js";
import { createSingleFlight } from "../lib/single-flight.js";
import { PROCESSING_STAR_BORDER } from "./processing-star-border.js";
import {
  readPresetsLocal,
  readLastConfigLocal,
  readActivePresetPref,
  buildProcessPayloadFromSavedPreset,
} from "../lib/process-config-store.js";
import {
  formatEpisodeTopic,
  mapFilesToEpisodeSlots,
  reorderEpisodeVideos,
  replaceEpisodeVideoAt,
  fileToThumbnailDataUrl,
  readSavedSocialTarget,
  readBatchAutoPublishPrefs,
  writeBatchAutoPublishPrefs,
  generateAndPublishEpisode,
  computeEpisodeScheduleIso,
  resolveBatchTargetLanguages,
} from "../lib/batch-auto-publish.js";
import { defaultVoiceForLanguage } from "../lib/tts-voices.js";
import { youtubeRequest, getSignedInAccountId } from "../lib/youtube-client.js";
import { analyzeVideoCopyrightRisk, checkVideoCopyrightWithEngine, copyrightIconSvg } from "../lib/copyright-checker.js";

function threePlatformSvgs(size = 13) {
  return [
    `<svg viewBox="0 0 24 24" width="${size}" height="${size}" aria-hidden="true"><rect x="2" y="4.5" width="20" height="15" rx="4.2" fill="#FF0000"/><path d="M10 8.8l6 3.2-6 3.2V8.8z" fill="#FFFFFF"/></svg>`,
    `<svg viewBox="0 0 24 24" width="${size}" height="${size}" aria-hidden="true"><circle cx="12" cy="12" r="10" fill="#1877F2"/><path d="M13.55 19.8v-6.9h2.3l.35-2.7h-2.65V8.48c0-.78.22-1.32 1.35-1.32h1.43V4.75c-.25-.03-1.1-.1-2.08-.1-2.06 0-3.47 1.26-3.47 3.57V10.2H8.45v2.7h2.33v6.9h2.77z" fill="#FFFFFF"/></svg>`,
    `<svg viewBox="0 0 24 24" width="${size}" height="${size}" aria-hidden="true"><circle cx="12" cy="12" r="10" fill="#111827"/><path d="M15.65 6.45a4.2 4.2 0 0 0 2.7 1.02v2.2a6.3 6.3 0 0 1-2.7-.64v4.77a4.65 4.65 0 1 1-4.65-4.65c.26 0 .51.02.75.07v2.3a2.35 2.35 0 1 0 1.65 2.24V5.2h2.25v1.25z" fill="#25F4EE" transform="translate(-0.55 -0.35)"/><path d="M15.65 6.45a4.2 4.2 0 0 0 2.7 1.02v2.2a6.3 6.3 0 0 1-2.7-.64v4.77a4.65 4.65 0 1 1-4.65-4.65c.26 0 .51.02.75.07v2.3a2.35 2.35 0 1 0 1.65 2.24V5.2h2.25v1.25z" fill="#FE2C55" transform="translate(0.55 0.35)"/><path d="M15.65 6.45a4.2 4.2 0 0 0 2.7 1.02v2.2a6.3 6.3 0 0 1-2.7-.64v4.77a4.65 4.65 0 1 1-4.65-4.65c.26 0 .51.02.75.07v2.3a2.35 2.35 0 1 0 1.65 2.24V5.2h2.25v1.25z" fill="#FFFFFF"/></svg>`,
  ].join('');
}

export function startSourcesRuntime(environment) {
const { document, window, localStorage, setTimeout, clearTimeout, setInterval, clearInterval, fetch, history, signal } = environment;
const runAction = createSingleFlight();
let currentVideos = [];
let currentSort = 'new';
let currentPage = 1;
let sourceTotal = null;
let totalPages = null;
let remoteHasMore = true;
let loadingPage = false;
let pendingPage = null;
let loadingPageNumber = null;
const PAGE_SIZE = 10;
const pageCache = {};
let sourceSyncPromise = null;
let lastLoadedSourceUrl = '';
let lastLoadedInputMode = 'channel';
let sourceCachedCount = 0;

// Cross-page search, request cancellation, and rate-limit banner state
let searchDebounceTimer = null;
let searchAbortController = null;
let loadVideosAbortController = null;
let loadPageAbortController = null;
let activeLoadSeq = 0;
let activeSearchSeq = 0;
let activeSearchResult = null;
let sourceRateLimitUntil = 0;
let sourceRateLimitTimer = null;
let sourceRateLimitSourceUrl = '';
let sourceRateLimitBannerData = null;
let cachePrewarmRunning = false;
let syncBtnDefaultHtml = '';

// =========================================================
// V13 PERSISTENT LIBRARY STATE
// =========================================================

let currentView = 'source';
let savedSources = [];
let collections = [];
let seriesGroups = [];
let librarySeriesGroups = [];
let activeSeriesKey = '';

const UI_STATE_KEY = 'reup.sources.v13';
// Keep the pasted source only for this browser tab/session.  It survives
// navigation and reloads, but is not restored on another device or a new tab.
const SOURCE_SESSION_KEY = 'reup.sources.active-session.v1';
const activePollKeys = new Set();

let uiStateTimer = null;
let serverStateTimer = null;

// =========================================================
// V13.1 MANUAL SELECTION / QUEUE
// =========================================================

const selectedVideoIds = new Set();
let batchRunning = false;
let batchStopRequested = false;
const isQueueWorkspace = Boolean(document.body?.dataset?.productRuntime === 'queue');
const queuedVideoIds = new Set();
let lastQueueSignature = '';

function linkUnmountSignal(controller) {
    if (!signal || !controller) return;
    if (signal.aborted) {
        controller.abort(signal.reason);
        return;
    }
    signal.addEventListener('abort', () => controller.abort(signal.reason), { once: true });
}

function sourceCooldownLabel(seconds) {
    const remaining = Math.max(0, Math.ceil(Number(seconds) || 0));
    const minutes = Math.floor(remaining / 60);
    const secondsPart = String(remaining % 60).padStart(2, '0');
    return minutes > 0 ? `${minutes}:${secondsPart}` : `${remaining}s`;
}

function clearSourceRateLimitCooldown() {
    sourceRateLimitUntil = 0;
    sourceRateLimitSourceUrl = '';
    if (sourceRateLimitTimer) {
        clearInterval(sourceRateLimitTimer);
        sourceRateLimitTimer = null;
    }
    const button = document.getElementById('syncSourceBtn');
    if (button && !loadVideosAbortController) {
        button.disabled = false;
        button.removeAttribute('aria-busy');
        if (syncBtnDefaultHtml) {
            button.innerHTML = syncBtnDefaultHtml;
        }
    }
    const countdownEl = document.getElementById('sourceBannerCountdown');
    if (countdownEl) {
        countdownEl.textContent = 'Có thể thử đồng bộ lại ngay.';
    }
}

function renderSourceRateLimitCooldown() {
    const button = document.getElementById('syncSourceBtn');
    const countdownEl = document.getElementById('sourceBannerCountdown');
    const remainingMs = sourceRateLimitUntil - Date.now();

    if (remainingMs <= 0) {
        clearSourceRateLimitCooldown();
        return;
    }

    const label = sourceCooldownLabel(remainingMs / 1000);
    if (countdownEl) {
        countdownEl.textContent = `Thời gian chờ gợi ý: ${label} (vẫn xem và tìm trong dữ liệu đã cache bình thường)`;
    }
    if (button && !loadVideosAbortController) {
        if (!syncBtnDefaultHtml) {
            syncBtnDefaultHtml = button.innerHTML;
        }
        button.disabled = true;
        button.setAttribute('aria-busy', 'true');
        button.innerHTML = `${uiIcon('clock', 15)} Thử lại sau ${label}`;
    }
}

function setSourceRateLimitCooldown(seconds, sourceUrl = '') {
    const safeSeconds = Math.max(0, Math.ceil(Number(seconds) || 0));
    if (!safeSeconds) {
        clearSourceRateLimitCooldown();
        return;
    }
    sourceRateLimitUntil = Date.now() + (safeSeconds * 1000);
    sourceRateLimitSourceUrl = sourceUrl || '';
    if (sourceRateLimitTimer) {
        clearInterval(sourceRateLimitTimer);
    }
    renderSourceRateLimitCooldown();
    sourceRateLimitTimer = setInterval(renderSourceRateLimitCooldown, 1000);
}

if (signal) {
    signal.addEventListener('abort', () => {
        clearTimeout(searchDebounceTimer);
        searchAbortController?.abort();
        loadVideosAbortController?.abort();
        loadPageAbortController?.abort();
        clearSourceRateLimitCooldown();
    }, { once: true });
}

function extractErrorPayload(error, fallbackMessage = 'Không thể đồng bộ nguồn video.') {
    const resp = (error && typeof error.response === 'object' && error.response) ? error.response : {};
    return {
        detail: String(resp.detail || error?.message || fallbackMessage),
        error_code: resp.error_code || (error?.status === 429 ? 'BILIBILI_RATE_LIMITED' : ''),
        upstream_code: resp.upstream_code ?? null,
        requires_auth: Boolean(resp.requires_auth),
        retry_after_seconds: Number(resp.retry_after_seconds || 0),
        action_hint: String(resp.action_hint || ''),
        cached_available: Boolean(resp.cached_available),
        cached_count: Number(resp.cached_count || 0),
    };
}

function hideSourceErrorBanner() {
    sourceRateLimitBannerData = null;
    const banner = document.getElementById('sourceErrorBanner');
    if (banner) {
        banner.hidden = true;
        banner.innerHTML = '';
        banner.className = 'source-error-banner';
    }
}

function renderSourceErrorBanner(payload = {}, sourceUrl = '') {
    if (isQueueWorkspace) return;
    const banner = document.getElementById('sourceErrorBanner');
    if (!banner) return;

    const code = String(payload.error_code || '');
    const upstreamCode = payload.upstream_code;
    const detail = cleanDouyinMessage(payload.detail || payload.warning || '');
    const hint = String(payload.action_hint || '');
    const retryAfter = Number(payload.retry_after_seconds || 0);
    const hasCache = Boolean(
        payload.cached_available
        || Number(payload.cached_count || 0) > 0
        || Object.keys(pageCache).length > 0
        || currentVideos.length > 0
    );

    if (!detail && !code) {
        hideSourceErrorBanner();
        return;
    }

    sourceRateLimitBannerData = {
        ...payload,
        detail,
        action_hint: hint,
        cached_available: hasCache,
        sourceUrl: sourceUrl || currentSourceUrl(),
    };

    let heading = 'Không thể đồng bộ nguồn video';
    let toneClass = 'is-error';
    if (code === 'BILIBILI_RISK_CONTROL' || upstreamCode === -352 || upstreamCode === -412 || upstreamCode === 412) {
        heading = upstreamCode ? `Bilibili yêu cầu xác thực chống bot (${upstreamCode})` : 'Bilibili yêu cầu xác thực chống bot (-352)';
        toneClass = 'is-risk';
    } else if (code === 'BILIBILI_RATE_LIMITED' || payload.rate_limited) {
        heading = 'Bilibili đang tạm giới hạn truy cập';
        toneClass = 'is-warn';
    } else if (code === 'SOURCE_NETWORK_ERROR') {
        heading = 'Lỗi kết nối tới nguồn video';
        toneClass = 'is-warn';
    } else if (code === 'SOURCE_AUTH_REQUIRED') {
        heading = 'Nguồn yêu cầu đăng nhập / cookie';
        toneClass = 'is-risk';
    }

    const countdownActive = sourceRateLimitUntil > Date.now() || retryAfter > 0;
    const remainingSec = sourceRateLimitUntil > Date.now()
        ? Math.ceil((sourceRateLimitUntil - Date.now()) / 1000)
        : Math.ceil(retryAfter);

    banner.className = `source-error-banner ${toneClass}`;
    banner.hidden = false;
    banner.innerHTML = `
        <div class="source-error-banner-body">
            <div class="source-error-banner-title">${escapeHtml(heading)}</div>
            <p class="source-error-banner-detail">${escapeHtml(detail)}</p>
            ${hint ? `<p class="source-error-banner-hint">${escapeHtml(hint)}</p>` : ''}
            ${countdownActive && remainingSec > 0
                ? `<div id="sourceBannerCountdown" class="source-error-banner-countdown">Thời gian chờ gợi ý: ${escapeHtml(sourceCooldownLabel(remainingSec))} (vẫn xem và tìm trong dữ liệu đã cache bình thường)</div>`
                : ''}
        </div>
        <div class="source-error-banner-actions">
            <button type="button" class="btn primary" data-banner-action="retry">Thử đồng bộ lại</button>
            ${hasCache ? `<button type="button" class="btn secondary" data-banner-action="show-cached">Xem dữ liệu đã cache</button>` : ''}
            <button type="button" class="btn secondary" data-banner-action="dismiss" aria-label="Đóng thông báo">Đóng</button>
        </div>
    `;

    banner.querySelector('[data-banner-action="retry"]')?.addEventListener('click', () => {
        clearSourceRateLimitCooldown();
        void loadVideos(true);
    });
    banner.querySelector('[data-banner-action="show-cached"]')?.addEventListener('click', () => {
        if (!currentVideos.length && pageCache[1]) {
            currentPage = 1;
            currentVideos = [...pageCache[1]];
            renderVideos();
            updateSourceInfo('đang hiển thị dữ liệu đã cache');
        }
        scrollToVideoList();
    });
    banner.querySelector('[data-banner-action="dismiss"]')?.addEventListener('click', () => {
        hideSourceErrorBanner();
    });

    if (retryAfter > 0 && sourceRateLimitUntil <= Date.now()) {
        setSourceRateLimitCooldown(retryAfter, sourceUrl || currentSourceUrl());
    }
}

function dispatchQueueUpdated(detail = {}) {
    try {
        window.dispatchEvent(new CustomEvent('reupai:queue-updated', { detail: { ts: Date.now(), ...detail } }));
    } catch {}
}

async function syncQueuedVideoIds() {
    try {
        const res = await window.reupEngineClient.json('/api/desktop/queue', { cache: 'no-store' });
        queuedVideoIds.clear();
        for (const item of (res?.items || [])) {
            if (item?.video_id && ['queued', 'scheduled', 'running'].includes(item.status)) {
                queuedVideoIds.add(String(item.video_id));
            }
        }
        const toolbarBtn = document.getElementById('sourcesOpenQueueBtn');
        if (toolbarBtn) {
            const c = res?.counts || {};
            const activeCount = (c.running || 0) + (c.queued || 0) + (c.scheduled || 0);
            toolbarBtn.innerHTML = `${uiIcon('clock', 15)} Hàng đợi${activeCount > 0 ? ` (${activeCount})` : ''}`;
        }
    } catch {}
}

async function enqueueVideosFromSources(videosList, mode = 'voiceover') {
    const targets = (videosList || []).filter((v) => v && v.video_id);
    if (!targets.length) return null;
    const payloadItems = targets.map((v) => {
        const cardEl = document.querySelector(`[data-video-id="${CSS.escape(String(v.video_id))}"]`);
        const ch = cardEl?.querySelector('.channel')?.value || v.active_channel || v.channel || 'default';
        return {
            video_id: v.video_id,
            url: v.url || '',
            title: v.title || v.video_id,
            channel: ch,
            mode,
            cover_url: v.cover_url || v.thumbnail || '',
            cover_path: v.cover_path || '',
            duration: Number(v.duration || v.duration_seconds || 0),
            play_count: Number(v.play_count || v.view_count || v.views || 0),
            like_count: Number(v.like_count || 0),
            platform: v.platform || '',
            boost_level: 50,
            config: {
                url: v.url || '',
                gpu_boost_level: 50,
                boost_gpu: true,
            },
        };
    });
    const res = await window.reupEngineClient.json('/api/desktop/queue/enqueue', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: payloadItems }),
    });
    for (const item of targets) {
        queuedVideoIds.add(String(item.video_id));
    }
    const counts = res?.queue?.counts || {};
    const totalQueued = (counts.running || 0) + (counts.queued || 0) + (counts.scheduled || 0);
    dispatchQueueUpdated({
        showToast: true,
        added: res?.added || targets.length,
        totalQueued,
        title: targets.length === 1 ? (targets[0].title || targets[0].video_id) : '',
        message: targets.length === 1
            ? `Đã đẩy “${targets[0].title || targets[0].video_id}” vào Hàng đợi`
            : `Đã đẩy ${res?.added || targets.length} video vào Hàng đợi`,
    });
    void syncQueuedVideoIds();
    return res;
}

async function controlQueueFromCard(action, itemId = null, videoId = null) {
    const res = await window.reupEngineClient.json('/api/desktop/queue/control', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, item_id: itemId, video_id: videoId }),
    });
    dispatchQueueUpdated({ showToast: false });
    return res;
}

function hydrateQueueVideosFromItems(rawItems = [], downloadedIds = null) {
    const items = Array.isArray(rawItems) ? rawItems : [];
    const existingById = new Map(currentVideos.map((v) => [String(v.video_id), v]));
    const nextVideos = [];
    const seen = new Set();

    for (const item of items) {
        const vid = String(item.video_id || '').trim();
        if (!vid || seen.has(vid)) continue;
        seen.add(vid);
        const prev = existingById.get(vid);
        const isManualRunning = Boolean(prev?.processing);
        const cover = item.cover_url || item.thumbnail || prev?.cover_url || '';
        const coverPath = item.cover_path || prev?.cover_path || (cover.startsWith('http') ? `/api/cover?url=${encodeURIComponent(cover)}` : '');
        const patch = {
            video_id: vid,
            title: item.title || prev?.title || vid,
            url: item.url || item.config?.url || prev?.url || '',
            channel: item.channel || prev?.channel || 'default',
            channel_key: item.channel || prev?.channel_key || 'default',
            active_channel: prev?.active_channel || item.channel || 'default',
            cover_url: cover,
            cover_path: coverPath,
            duration: Number(item.duration || prev?.duration || 0),
            play_count: Number(item.play_count || prev?.play_count || 0),
            platform: item.platform || prev?.platform || '',
            downloaded: downloadedIds ? downloadedIds.has(vid) : Boolean(prev?.downloaded),
            processing: isManualRunning,
            active_mode: isManualRunning ? prev.active_mode : (prev?.active_mode || null),
            queue_item_id: item.id,
            queue_status: item.status || 'queued',
            queue_mode: item.mode || 'voiceover',
            queue_boost: item.effective_boost_level ?? item.boost_level ?? 50,
            queue_schedule: item.schedule_time || '',
            queue_progress: Number(item.progress || 0),
            queue_stage: item.stage || '',
            queue_error: item.error || '',
            queue_note: item.note || '',
            queue_config: item.config || {},
        };
        if (prev) {
            // Mutate in-place so existing card event handlers (stop/details/buttons) never hold a stale video reference
            Object.assign(prev, patch);
            nextVideos.push(prev);
        } else {
            nextVideos.push(patch);
        }
    }

    // Keep any manually-processing card on screen until its manual pipeline completes
    for (const prev of currentVideos) {
        const vid = String(prev.video_id || '');
        if (vid && !seen.has(vid) && prev.processing) {
            prev.queue_status = 'manual_running';
            nextVideos.push(prev);
            seen.add(vid);
        }
    }

    const sig = nextVideos.map((v) => `${v.video_id}:${v.queue_status}:${v.queue_mode}:${v.queue_schedule}:${v.queue_error}`).join('|');
    const idSig = nextVideos.map((v) => v.video_id).join('|');
    const prevIdSig = currentVideos.map((v) => v.video_id).join('|');
    const hasManualActive = currentVideos.some((v) => v.processing);
    const hasQueueRunning = nextVideos.some((v) => v.queue_status === 'running');
    currentVideos = nextVideos;
    currentView = 'queue';
    currentPage = 1;
    sourceTotal = nextVideos.length;
    totalPages = 1;
    remoteHasMore = false;

    if (idSig === prevIdSig && sig === lastQueueSignature) {
        // Update live auto-runner progress text in-place without rebuilding DOM
        for (const v of nextVideos) {
            const cardEl = document.querySelector(`[data-video-id="${CSS.escape(String(v.video_id))}"]`);
            if (!cardEl) continue;
            const badgeWrap = cardEl.querySelector('.compact-badges');
            if (badgeWrap) badgeWrap.innerHTML = buildBadges(v);
        }
        if (hasQueueRunning) {
            scheduleResumeActiveJobs();
        }
        return;
    }

    lastQueueSignature = sig;
    if (hasManualActive && idSig === prevIdSig) {
        for (const v of nextVideos) {
            const cardEl = document.querySelector(`[data-video-id="${CSS.escape(String(v.video_id))}"]`);
            if (!cardEl) continue;
            const badgeWrap = cardEl.querySelector('.compact-badges');
            if (badgeWrap) badgeWrap.innerHTML = buildBadges(v);
        }
        if (hasQueueRunning) {
            scheduleResumeActiveJobs();
        }
        return;
    }

    renderVideos();
    renderBatchBar();
}


function escapeHtml(
    value
) {

    return String(
        value ?? ''
    )
    .replaceAll(
        '&',
        '&amp;'
    )
    .replaceAll(
        '<',
        '&lt;'
    )
    .replaceAll(
        '>',
        '&gt;'
    )
    .replaceAll(
        '"',
        '&quot;'
    )
    .replaceAll(
        "'",
        '&#039;'
    );
}


function formatViews(
    value
) {

    return (
        new Intl.NumberFormat(
            'vi-VN'
        )
        .format(
            Number(
                value
                || 0
            )
        )
    );
}


function formatCompactViews(
    value
) {

    const views = Number(value || 0);

    if (!Number.isFinite(views) || views <= 0) {
        return 'Chưa có lượt xem';
    }

    if (views >= 1000000) {
        return `${(views / 1000000).toLocaleString('vi-VN', { maximumFractionDigits: 1 })} Tr lượt xem`;
    }

    if (views >= 1000) {
        return `${(views / 1000).toLocaleString('vi-VN', { maximumFractionDigits: 1 })} N lượt xem`;
    }

    return `${formatViews(views)} lượt xem`;
}


function formatDuration(
    value
) {
    const seconds = Number(value);

    if (!Number.isFinite(seconds) || seconds <= 0) {
        return '';
    }

    const total = Math.round(seconds);
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const remaining = total % 60;

    if (hours > 0) {
        return `${hours}:${String(minutes).padStart(2, '0')}:${String(remaining).padStart(2, '0')}`;
    }

    return `${minutes}:${String(remaining).padStart(2, '0')}`;
}


function formatVideoRatio(
    video
) {
    const width = Number(video.video_width || video.width || 0);
    const height = Number(video.video_height || video.height || 0);

    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
        return '';
    }

    const gcd = (left, right) => right ? gcd(right, left % right) : left;
    const divisor = gcd(Math.round(width), Math.round(height));

    return divisor > 0
        ? `${Math.round(width / divisor)}:${Math.round(height / divisor)}`
        : '';
}


function mediaMetaHtml(
    video
) {
    const duration = formatDuration(video.duration_seconds || video.duration);
    const ratio = formatVideoRatio(video);

    if (!duration && !ratio) {
        return '';
    }

    const facts = [
        duration
            ? `<span class="media-inline" title="Thời lượng video">${uiIcon('clock', 12)} ${duration}</span>`
            : '',
        ratio
            ? `<span class="media-inline" title="Tỷ lệ khung hình">${uiIcon('video', 12)} ${ratio}</span>`
            : '',
    ].filter(Boolean).join('');

    return `<span class="media-facts">${facts}</span>`;
}


function formatDate(
    value
) {

    if (!value) {
        return '';
    }

    try {

        return (
            new Date(
                value
            )
            .toLocaleString(
                'vi-VN'
            )
        );

    } catch {

        return String(
            value
        );
    }
}


function formatCardDate(
    value
) {

    if (!value) {
        return '';
    }

    try {
        return new Date(value).toLocaleDateString('vi-VN');
    } catch {
        return String(value);
    }
}


function coverUrl(
    url
) {

    if (!url) {
        return '';
    }

    return (
        '/api/cover?url='
        + encodeURIComponent(
            url
        )
    );
}


function getVideoById(
    videoId
) {

    return (
        currentVideos.find(
            item =>
                item.video_id
                === videoId
        )
    );
}


function getFilterState() {
    const q = (document.getElementById('searchInput')?.value || '').trim();
    const status = document.getElementById('statusFilter')?.value || 'all';
    return {
        q,
        status,
        series_key: activeSeriesKey || '',
        sort: currentSort === 'view' ? 'view' : 'new',
    };
}

function hasActiveFilters() {
    if (isQueueWorkspace) return false;
    const { q, status, series_key } = getFilterState();
    return Boolean(q || (status && status !== 'all') || series_key);
}

function syncClearFiltersButton() {
    const btn = document.getElementById('clearFiltersBtn');
    if (!btn) return;
    const active = hasActiveFilters();
    btn.hidden = !active;
    btn.disabled = !active;
}

function syncSortButtons() {
    const normalized = currentSort === 'view' ? 'view' : 'new';
    for (const btn of document.querySelectorAll('.source-filter-row .toolbar button[data-sort]')) {
        const isActive = btn.dataset.sort === normalized;
        btn.classList.toggle('active', isActive);
        btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
    }
}

function allCachedPageVideos() {
    const merged = new Map();
    for (const pageNum of Object.keys(pageCache).sort((a, b) => Number(a) - Number(b))) {
        const list = Array.isArray(pageCache[pageNum]) ? pageCache[pageNum] : [];
        for (const video of list) {
            if (!video || !video.video_id) continue;
            const vid = String(video.video_id);
            if (!merged.has(vid)) {
                merged.set(vid, video);
            }
        }
    }
    if (!merged.size && currentView === 'source' && !activeSearchResult) {
        for (const video of currentVideos) {
            if (!video || !video.video_id) continue;
            const vid = String(video.video_id);
            if (!merged.has(vid)) {
                merged.set(vid, video);
            }
        }
    }
    return Array.from(merged.values());
}

function filterAndSortVideoList(list, criteria = {}) {
    const keyword = String(criteria.q || '').trim().toLowerCase();
    const status = String(criteria.status || 'all');
    const seriesKey = String(criteria.series_key || '');
    const sort = criteria.sort === 'view' ? 'view' : 'new';

    let videos = [...(Array.isArray(list) ? list : [])];

    if (seriesKey) {
        videos = videos.filter((video) => video.series_key === seriesKey);
    }

    if (keyword) {
        videos = videos.filter((video) => {
            const haystack = [
                video.title,
                video.video_id,
                video.series_label,
                video.series_name,
                video.author_name,
                video.uploader,
                video.channel_name,
                video.channel,
            ]
                .map((part) => String(part || ''))
                .join(' ')
                .toLowerCase();
            return haystack.includes(keyword);
        });
    }

    if (status !== 'all') {
        videos = videos.filter((video) => {
            if (status === 'not_downloaded') return !video.downloaded;
            if (status === 'downloaded') return !!video.downloaded;
            if (status === 'processing') return !!video.processing;
            if (status === 'subtitle') return !!video.has_subtitle_result;
            if (status === 'voiceover') return !!video.has_voice_result;
            if (status === 'failed') return video.db_status === 'failed';
            if (status === 'favorite') return !!video.favorite;
            return true;
        });
    }

    if (sort === 'view') {
        videos.sort((a, b) => Number(b.play_count || 0) - Number(a.play_count || 0));
    } else {
        videos.sort((a, b) => String(b.published_at || '').localeCompare(String(a.published_at || '')));
    }

    return videos;
}

function resetChannelFilterState() {
    clearTimeout(searchDebounceTimer);
    searchAbortController?.abort();
    searchAbortController = null;
    activeSearchSeq += 1;
    activeSearchResult = null;
    activeSeriesKey = '';

    const searchInput = document.getElementById('searchInput');
    if (searchInput) searchInput.value = '';
    const statusFilter = document.getElementById('statusFilter');
    if (statusFilter) statusFilter.value = 'all';
    const seriesSelect = document.getElementById('seriesSelect');
    if (seriesSelect) seriesSelect.value = '';
    if (typeof syncSaveSeriesButton === 'function') syncSaveSeriesButton();
    syncClearFiltersButton();
}

function getFilteredVideos() {
    if (isQueueWorkspace) {
        const keyword = (document.getElementById('searchInput')?.value || '').trim().toLowerCase();
        const status = document.getElementById('statusFilter')?.value || 'all';
        return filterAndSortVideoList(currentVideos, {
            q: keyword,
            status,
            series_key: activeSeriesKey,
            sort: currentSort,
        });
    }

    if (currentView === 'source' && activeSearchResult && hasActiveFilters()) {
        return [...currentVideos];
    }

    const { q, status, series_key, sort } = getFilterState();
    return filterAndSortVideoList(currentVideos, { q, status, series_key, sort });
}

async function searchSourceVideos(targetPage = 1) {
    if (isQueueWorkspace || currentView !== 'source') return;

    const rawUrl = currentSourceUrl();
    const sourceUrl = rawUrl ? prepareSourceInput(rawUrl) : '';
    const { q, status, series_key, sort } = getFilterState();
    const requestedPage = Math.max(1, Number(targetPage) || 1);

    if (!sourceUrl) {
        activeSearchResult = null;
        currentPage = 1;
        renderVideos();
        updateSourceInfo('Vui lòng nhập link nguồn');
        return;
    }

    const seq = ++activeSearchSeq;
    searchAbortController?.abort();
    const controller = new AbortController();
    linkUnmountSignal(controller);
    searchAbortController = controller;

    const info = document.getElementById('info');
    if (info) {
        info.className = 'info-line';
        info.textContent = 'Đang tìm trong cache kênh...';
    }
    const videoList = document.getElementById('videos');
    videoList?.setAttribute('aria-busy', 'true');

    try {
        const response = await window.reupEngineClient.request('/api/videos/search', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: controller.signal,
            body: JSON.stringify({
                url: sourceUrl,
                q,
                status,
                sort,
                series_key,
                page: requestedPage,
                page_size: PAGE_SIZE,
                known_videos: allCachedPageVideos(),
            }),
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
            const err = new Error(data.detail || `HTTP ${response.status}`);
            err.status = response.status;
            err.response = data;
            throw err;
        }
        if (seq !== activeSearchSeq || controller.signal.aborted) return;

        const videos = Array.isArray(data.videos) ? data.videos : [];
        const matchedTotal = Math.max(0, Number(data.matched_total || 0));
        const filteredTotalPages = Math.max(1, Number(data.total_pages || Math.ceil(matchedTotal / PAGE_SIZE) || 1));
        const clampedPage = Math.max(1, Math.min(Number(data.page || requestedPage), filteredTotalPages));
        const cachedCount = Number(data.cached_count ?? allCachedPageVideos().length);

        currentPage = clampedPage;
        currentVideos = videos;
        sourceCachedCount = Math.max(sourceCachedCount, cachedCount);
        if (data.total_is_exact === true && data.total !== null && data.total !== undefined) {
            sourceTotal = Number(data.total);
            updateTotalPages();
        }
        if (data.has_more !== undefined) {
            remoteHasMore = !!data.has_more;
        }

        activeSearchResult = {
            matched_total: matchedTotal,
            total_pages: filteredTotalPages,
            page: clampedPage,
            page_size: Number(data.page_size || PAGE_SIZE),
            cached_count: cachedCount,
            total: data.total ?? sourceTotal,
            total_is_exact: Boolean(data.total_is_exact || Number.isFinite(sourceTotal)),
            has_more: Boolean(data.has_more ?? remoteHasMore),
            unfetched_count: Math.max(0, Number(data.unfetched_count ?? (Number.isFinite(sourceTotal) && sourceTotal > cachedCount ? sourceTotal - cachedCount : 0))),
            search_scope: data.search_scope || 'cached',
            q,
            status,
            series_key,
            sort,
        };

        await hydrateCurrentLibraryMeta();
        if (seq !== activeSearchSeq || controller.signal.aborted) return;
        renderVideos();
        updateSourceInfo();
        saveUiState();
    } catch (error) {
        if (error?.name === 'AbortError' || seq !== activeSearchSeq || controller.signal.aborted) return;

        // Offline / older-Engine fallback across all cached pages in memory
        const cachedPool = allCachedPageVideos();
        const localMatched = filterAndSortVideoList(cachedPool, { q, status, series_key, sort });
        const matchedTotal = localMatched.length;
        const filteredTotalPages = Math.max(1, Math.ceil(matchedTotal / PAGE_SIZE));
        const clampedPage = Math.max(1, Math.min(requestedPage, filteredTotalPages));
        const cachedCount = Math.max(sourceCachedCount, cachedPool.length);
        const unfetched = Number.isFinite(sourceTotal) && sourceTotal > cachedCount ? (sourceTotal - cachedCount) : 0;

        currentPage = clampedPage;
        currentVideos = localMatched.slice((clampedPage - 1) * PAGE_SIZE, clampedPage * PAGE_SIZE);
        activeSearchResult = {
            matched_total: matchedTotal,
            total_pages: filteredTotalPages,
            page: clampedPage,
            page_size: PAGE_SIZE,
            cached_count: cachedCount,
            total: sourceTotal,
            total_is_exact: Number.isFinite(sourceTotal),
            has_more: remoteHasMore,
            unfetched_count: unfetched,
            search_scope: 'local_fallback',
            q,
            status,
            series_key,
            sort,
        };
        renderVideos();
        updateSourceInfo('lọc cục bộ từ cache');
        saveUiState();
    } finally {
        if (searchAbortController === controller) {
            searchAbortController = null;
            videoList?.removeAttribute('aria-busy');
        }
    }
}

async function restoreUnfilteredSourceView() {
    activeSearchResult = null;
    searchAbortController?.abort();
    searchAbortController = null;
    activeSearchSeq += 1;
    currentPage = 1;

    if (pageCache[1]) {
        currentVideos = [...pageCache[1]];
        updateTotalPages();
        await hydrateCurrentLibraryMeta();
        renderVideos();
        updateSourceInfo();
        saveUiState();
        return;
    }

    const sourceUrl = currentSourceUrl();
    if (sourceUrl) {
        await loadVideos(false);
    } else {
        currentVideos = [];
        renderVideos();
        updateSourceInfo('Vui lòng nhập link nguồn');
        saveUiState();
    }
}

async function applySourceFilterChange() {
    syncClearFiltersButton();
    if (isQueueWorkspace) {
        currentPage = 1;
        renderVideos();
        return;
    }
    if (currentView !== 'source') {
        currentPage = 1;
        renderVideos();
        updateSourceInfo();
        saveUiState();
        return;
    }
    if (hasActiveFilters()) {
        currentPage = 1;
        await searchSourceVideos(1);
    } else {
        await restoreUnfilteredSourceView();
    }
}

function handleSearchInput() {
    syncClearFiltersButton();
    if (isQueueWorkspace) {
        currentPage = 1;
        renderVideos();
        return;
    }
    if (currentView !== 'source') {
        currentPage = 1;
        renderVideos();
        updateSourceInfo();
        saveUiState();
        return;
    }
    clearTimeout(searchDebounceTimer);
    searchDebounceTimer = setTimeout(() => {
        void applySourceFilterChange();
    }, 180);
}

function handleSearchKeydown(event) {
    if (event?.key === 'Enter') {
        event.preventDefault?.();
        clearTimeout(searchDebounceTimer);
        void applySourceFilterChange();
    }
}

function clearFilters() {
    clearTimeout(searchDebounceTimer);
    resetChannelFilterState();
    if (isQueueWorkspace) {
        currentPage = 1;
        renderVideos();
        return;
    }
    if (currentView !== 'source') {
        currentPage = 1;
        renderVideos();
        updateSourceInfo();
        saveUiState();
        return;
    }
    void restoreUnfilteredSourceView();
}

async function loadMorePagesIntoCache(maxPages = 5) {
    if (cachePrewarmRunning || isQueueWorkspace || currentView !== 'source') return;
    const rawUrl = currentSourceUrl();
    const sourceUrl = rawUrl ? prepareSourceInput(rawUrl) : '';
    if (!sourceUrl) return;

    cachePrewarmRunning = true;
    for (const btn of document.querySelectorAll('.prewarm-cache-btn')) {
        btn.disabled = true;
        btn.textContent = 'Đang tải thêm vào cache...';
    }

    const info = document.getElementById('info');
    const maxAllowedPage = totalPages ? Math.max(1, Number(totalPages)) : 50;
    const targetPages = [];
    for (let p = 1; p <= maxAllowedPage && targetPages.length < maxPages; p += 1) {
        if (!pageCache[p]) {
            targetPages.push(p);
        }
    }
    if (!targetPages.length && remoteHasMore) {
        const cachedNums = Object.keys(pageCache).map(Number).filter(Number.isFinite);
        const startNext = (cachedNums.length ? Math.max(...cachedNums) : 1) + 1;
        for (let p = startNext; p <= maxAllowedPage && targetPages.length < maxPages; p += 1) {
            targetPages.push(p);
        }
    }

    let stoppedByRateLimit = false;
    try {
        for (const p of targetPages) {
            if (signal?.aborted) break;
            if (info) {
                info.className = 'info-line';
                info.textContent = `Đang tải thêm trang ${p} vào cache...`;
            }
            const response = await window.reupEngineClient.request('/api/videos/page', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ url: sourceUrl, page: p, page_size: PAGE_SIZE }),
            });
            const data = await response.json().catch(() => ({}));
            if (!response.ok) {
                const err = new Error(data.detail || `Không lấy được trang ${p}.`);
                err.status = response.status;
                err.response = data;
                const errPayload = extractErrorPayload(err);
                if (errPayload.retry_after_seconds > 0) {
                    setSourceRateLimitCooldown(errPayload.retry_after_seconds, sourceUrl);
                }
                renderSourceErrorBanner(errPayload, sourceUrl);
                stoppedByRateLimit = true;
                break;
            }

            const videos = Array.isArray(data.videos) ? data.videos : [];
            if (data.total_is_exact === true && data.total !== null && data.total !== undefined) {
                sourceTotal = Number(data.total);
                updateTotalPages();
            }
            if (Number.isFinite(Number(data.cached_count))) {
                sourceCachedCount = Math.max(sourceCachedCount, Number(data.cached_count));
            }
            if (videos.length === 0) {
                remoteHasMore = false;
                break;
            }
            pageCache[p] = videos;
            sourceCachedCount = Math.max(sourceCachedCount, allCachedPageVideos().length);
            if (data.rate_limited || data.error_code) {
                renderSourceErrorBanner(data, sourceUrl);
                stoppedByRateLimit = true;
                break;
            }
            if (data.has_more === false) {
                remoteHasMore = false;
                break;
            }
        }
        void loadSavedSources();
        if (hasActiveFilters()) {
            await searchSourceVideos(1);
        } else if (!currentVideos.length && pageCache[1]) {
            currentPage = 1;
            currentVideos = [...pageCache[1]];
            renderVideos();
            updateSourceInfo(stoppedByRateLimit ? 'đã tải một phần vào cache' : 'đọc từ cache');
        }
    } catch (error) {
        if (error?.name !== 'AbortError') {
            renderSourceErrorBanner(extractErrorPayload(error, 'Không tải thêm được trang vào cache.'), sourceUrl);
        }
    } finally {
        cachePrewarmRunning = false;
        for (const btn of document.querySelectorAll('.prewarm-cache-btn')) {
            btn.disabled = false;
            btn.textContent = 'Tải thêm trang vào cache';
        }
    }
}

function setSort(type) {
    currentSort = type === 'view' ? 'view' : 'new';
    syncSortButtons();
    if (isQueueWorkspace) {
        renderVideos();
        return;
    }
    if (currentView === 'source' && hasActiveFilters()) {
        currentPage = 1;
        void searchSourceVideos(1);
        return;
    }
    renderVideos();
    saveUiState();
}

function resetAndRender(immediate = true) {
    syncClearFiltersButton();
    if (isQueueWorkspace) {
        currentPage = 1;
        renderVideos();
        return;
    }
    if (immediate) {
        clearTimeout(searchDebounceTimer);
        void applySourceFilterChange();
    } else {
        handleSearchInput();
    }
}

function refreshDisplay() {
    if (isQueueWorkspace || currentView !== 'source') {
        renderVideos();
        return;
    }
    if (hasActiveFilters()) {
        void searchSourceVideos(currentPage);
    } else if (currentSourceUrl()) {
        void loadPage(currentPage, true);
    } else {
        renderVideos();
    }
}


function updateTotalPages() {

    if (
        Number.isFinite(
            sourceTotal
        )
        && sourceTotal >= 0
    ) {

        totalPages = Math.max(
            1,
            Math.ceil(
                sourceTotal
                / PAGE_SIZE
            )
        );

    } else {

        totalPages = null;
    }
}


function pageItems(
    current,
    total
) {

    if (
        !total
        || total <= 1
    ) {
        return [1];
    }

    if (
        total <= 9
    ) {

        return Array.from(
            {
                length: total
            },
            (
                _,
                index
            ) => index + 1
        );
    }

    const pages = new Set([
        1,
        2,
        total - 1,
        total,
        current - 2,
        current - 1,
        current,
        current + 1,
        current + 2,
    ]);

    const sorted = (
        Array.from(
            pages
        )
        .filter(
            page =>
                page >= 1
                && page <= total
        )
        .sort(
            (a, b) =>
                a - b
        )
    );

    const result = [];

    for (
        let index = 0;
        index < sorted.length;
        index++
    ) {

        if (
            index > 0
            && sorted[index]
                - sorted[index - 1]
                > 1
        ) {

            result.push(
                'dots'
            );
        }

        result.push(
            sorted[index]
        );
    }

    return result;
}


function renderPagination() {
    const root = document.getElementById('bottomPages');
    const pageInfo = document.getElementById('pageInfo');
    if (!root || !pageInfo) return;

    const isFilteredSource = Boolean(
        !isQueueWorkspace
        && currentView === 'source'
        && activeSearchResult
        && hasActiveFilters()
    );

    if (isFilteredSource) {
        const matchedTotal = Number(activeSearchResult.matched_total || 0);
        const filteredTotalPages = Math.max(1, Number(activeSearchResult.total_pages || 1));

        if (matchedTotal === 0 || currentVideos.length === 0) {
            root.innerHTML = '';
            root.style.display = 'none';
            pageInfo.textContent = 'Trang 1 / 1 · 0 kết quả';
            return;
        }

        root.innerHTML = '';
        root.style.display = 'flex';

        for (const item of pageItems(currentPage, filteredTotalPages)) {
            if (item === 'dots') {
                const dots = document.createElement('span');
                dots.className = 'bottom-page-dots';
                dots.textContent = '…';
                root.appendChild(dots);
                continue;
            }
            const button = document.createElement('button');
            button.className = 'bottom-page-btn' + (Number(item) === Number(currentPage) ? ' active' : '');
            button.type = 'button';
            button.setAttribute('aria-label', `Trang ${item}`);
            if (Number(item) === Number(currentPage)) {
                button.setAttribute('aria-current', 'page');
            }
            button.dataset.page = String(item);
            button.textContent = String(item);
            button.onclick = () => loadPage(Number(item));
            root.appendChild(button);
        }

        const start = (currentPage - 1) * PAGE_SIZE + 1;
        const end = start + currentVideos.length - 1;
        pageInfo.textContent = `Trang ${currentPage} / ${filteredTotalPages} · kết quả ${start}-${end} / ${matchedTotal}`;
        return;
    }

    if (!isQueueWorkspace && currentView !== 'source') {
        const filtered = getFilteredVideos();
        root.innerHTML = '';
        root.style.display = 'none';
        if (!filtered.length) {
            pageInfo.textContent = '';
            return;
        }
        pageInfo.textContent = `Trang 1 / 1 · video 1-${filtered.length} / ${filtered.length}`;
        return;
    }

    if (!currentVideos.length && !Object.keys(pageCache).length) {
        root.innerHTML = '';
        root.style.display = 'none';
        pageInfo.textContent = '';
        return;
    }

    root.innerHTML = '';

    let effectiveTotalPages = totalPages;
    if (!effectiveTotalPages) {
        const cachedPages = Object.keys(pageCache).map(Number).filter(Number.isFinite);
        const highestCached = cachedPages.length ? Math.max(...cachedPages) : 1;
        const furthestRequested = Math.max(highestCached, currentPage, Number(pendingPage) || 1);
        effectiveTotalPages = remoteHasMore ? furthestRequested + 3 : highestCached;
    }

    effectiveTotalPages = Math.max(1, effectiveTotalPages);
    root.style.display = 'flex';

    for (const item of pageItems(currentPage, effectiveTotalPages)) {
        if (item === 'dots') {
            const dots = document.createElement('span');
            dots.className = 'bottom-page-dots';
            dots.textContent = '…';
            root.appendChild(dots);
            continue;
        }
        const button = document.createElement('button');
        button.className = (
            'bottom-page-btn'
            + (Number(item) === Number(currentPage) ? ' active' : '')
            + (Number(item) === pendingPage ? ' is-pending' : '')
        );
        button.type = 'button';
        button.setAttribute('aria-label', `Trang ${item}`);
        if (Number(item) === Number(currentPage)) {
            button.setAttribute('aria-current', 'page');
        }
        button.dataset.page = String(item);
        button.textContent = String(item);
        if (Number(item) === Number(pendingPage)) {
            button.setAttribute('aria-busy', 'true');
        }
        button.onclick = () => loadPage(Number(item));
        root.appendChild(button);
    }

    if (!currentVideos.length) {
        pageInfo.textContent = Number.isFinite(sourceTotal)
            ? `Trang ${currentPage} / ${effectiveTotalPages} · 0 / ${sourceTotal}`
            : '';
        return;
    }

    const firstVideo = (currentPage - 1) * PAGE_SIZE + 1;
    const lastVideo = firstVideo + currentVideos.length - 1;

    if (Number.isFinite(sourceTotal)) {
        pageInfo.textContent = `Trang ${currentPage} / ${effectiveTotalPages} · video ${firstVideo}-${lastVideo} / ${sourceTotal}`;
    } else {
        pageInfo.textContent = `Trang ${currentPage} · ${currentVideos.length} video`;
    }
}


function updateSourceInfo(extraMessage = '') {
    const info = document.getElementById('info');
    if (!info) return;

    const isFilteredSource = Boolean(
        !isQueueWorkspace
        && currentView === 'source'
        && activeSearchResult
        && hasActiveFilters()
    );

    if (isFilteredSource) {
        const matchedTotal = Number(activeSearchResult.matched_total || 0);
        const cachedCount = Math.max(Number(activeSearchResult.cached_count || 0), allCachedPageVideos().length);
        const totalKnown = Number.isFinite(sourceTotal)
            ? sourceTotal
            : (activeSearchResult.total_is_exact && Number.isFinite(Number(activeSearchResult.total))
                ? Number(activeSearchResult.total)
                : null);
        let text = Number.isFinite(totalKnown) && totalKnown > 0
            ? `Tìm thấy ${matchedTotal} video phù hợp (trong ${cachedCount} video đã cache / tổng ${totalKnown} video)`
            : `Tìm thấy ${matchedTotal} video phù hợp (trong ${cachedCount} video đã cache)`;
        if (extraMessage) {
            text += ` · ${extraMessage}`;
        }
        info.className = 'info-line';
        info.textContent = text;
        return;
    }

    let text = `Trang ${currentPage}`;
    if (Number.isFinite(sourceTotal)) {
        text += ` · tổng ${sourceTotal} video`;
    } else if (currentView === 'source' && sourceCachedCount > 0) {
        text += ` · đã cache ${sourceCachedCount} video`;
    }

    if (extraMessage) {
        text += ` · ${extraMessage}`;
    }

    info.className = 'info-line';
    info.textContent = text;
}


function isDouyinUrlText(value) {
    return /(?:douyin\.com|v\.douyin\.com|iesdouyin\.com)/i.test(String(value || ''));
}

function isDouyinLoginMessage(message) {
    return /\[?DOUYIN_LOGIN_REQUIRED\]?|douyin.*(?:đăng nhập|xác minh|captcha|cookie|login)|yêu cầu đăng nhập/i.test(
        String(message || '')
    );
}

function cleanDouyinMessage(message) {
    return String(message || '').replace(/\[DOUYIN_LOGIN_REQUIRED\]\s*/gi, '').trim();
}

function hideDouyinAuthPrompt() {
    const prompt = document.getElementById('douyinAuthPrompt');
    if (prompt) {
        prompt.remove();
    }
}

function syncQuickDouyinButton() {
    const bar = document.querySelector('.source-bar');
    if (!bar) return;
    let btn = document.getElementById('douyinQuickLoginBtn');
    const url = currentSourceUrl();
    const isDouyin = isDouyinUrlText(url);
    if (!isDouyin) {
        if (btn) btn.hidden = true;
        return;
    }
    if (!btn) {
        btn = document.createElement('button');
        btn.type = 'button';
        btn.id = 'douyinQuickLoginBtn';
        btn.className = 'btn secondary douyin-quick-tab-btn';
        btn.title = 'Mở Douyin ở tab mới của trình duyệt hiện tại để đăng nhập';
        btn.textContent = 'Tab Douyin';
        btn.addEventListener('click', () => {
            const target = isDouyinUrlText(currentSourceUrl())
                ? prepareSourceInput(currentSourceUrl())
                : 'https://www.douyin.com/';
            window.open(target || 'https://www.douyin.com/', '_blank', 'noopener,noreferrer');
            showDouyinAuthPrompt(
                target,
                'Đã mở Douyin trong tab mới. Đăng nhập / xác minh xong hãy bấm "Thử đồng bộ lại" (hoặc dán Cookie).'
            );
        });
        const syncBtn = document.getElementById('syncSourceBtn');
        if (syncBtn && syncBtn.parentElement === bar) {
            bar.insertBefore(btn, syncBtn);
        } else {
            bar.appendChild(btn);
        }
    }
    btn.hidden = false;
}

function showDouyinAuthPrompt(sourceUrl, message = '') {
    const info = document.getElementById('info');
    if (!info || !info.parentElement) return;
    hideDouyinAuthPrompt();

    const targetUrl = isDouyinUrlText(sourceUrl)
        ? prepareSourceInput(sourceUrl)
        : 'https://www.douyin.com/';

    const box = document.createElement('div');
    box.id = 'douyinAuthPrompt';
    box.className = 'douyin-auth-bar';
    box.innerHTML = `
        <div class="douyin-auth-copy">
            <strong>Cần đăng nhập / xác minh Douyin</strong>
            <span>${escapeHtml(cleanDouyinMessage(message) || 'Mở Douyin trong tab mới của trình duyệt hiện tại để đăng nhập rồi bấm Thử đồng bộ lại.')}</span>
        </div>
        <div class="douyin-auth-actions">
            <button type="button" class="btn primary" data-dy-action="open-tab">Mở tab Douyin đăng nhập</button>
            <button type="button" class="btn secondary" data-dy-action="retry">Thử đồng bộ lại</button>
            <button type="button" class="btn secondary" data-dy-action="login-win">Cửa sổ tự động</button>
            <button type="button" class="btn secondary" data-dy-action="toggle-cookie">Dán Cookie</button>
        </div>
        <div class="douyin-cookie-drawer" hidden>
            <input type="text" data-dy-cookie-input placeholder="Dán Cookie header hoặc JSON cookie từ tab Douyin...">
            <button type="button" class="btn primary" data-dy-action="save-cookie">Lưu &amp; đồng bộ lại</button>
        </div>
    `;

    const drawer = box.querySelector('.douyin-cookie-drawer');
    const cookieInput = box.querySelector('[data-dy-cookie-input]');

    box.querySelector('[data-dy-action="open-tab"]')?.addEventListener('click', () => {
        window.open(targetUrl, '_blank', 'noopener,noreferrer');
    });
    box.querySelector('[data-dy-action="retry"]')?.addEventListener('click', () => {
        loadVideos(true);
    });
    box.querySelector('[data-dy-action="toggle-cookie"]')?.addEventListener('click', () => {
        if (!drawer) return;
        drawer.hidden = !drawer.hidden;
        if (!drawer.hidden) cookieInput?.focus();
    });
    box.querySelector('[data-dy-action="save-cookie"]')?.addEventListener('click', async () => {
        const raw = cookieInput?.value?.trim() || '';
        if (!raw) {
            cookieInput?.focus();
            return;
        }
        try {
            const btn = box.querySelector('[data-dy-action="save-cookie"]');
            if (btn) btn.disabled = true;
            await apiJson('/api/douyin/cookies', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ cookies: raw }),
            });
            hideDouyinAuthPrompt();
            await loadVideos(true);
        } catch (err) {
            updateSourceInfo('Lỗi lưu cookie: ' + (err?.message || err));
        } finally {
            const btn = box.querySelector('[data-dy-action="save-cookie"]');
            if (btn) btn.disabled = false;
        }
    });
    box.querySelector('[data-dy-action="login-win"]')?.addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        try {
            btn.disabled = true;
            btn.textContent = 'Đang chờ đăng nhập...';
            await apiJson('/api/douyin/login', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ url: targetUrl }),
            });
            hideDouyinAuthPrompt();
            await loadVideos(true);
        } catch (err) {
            updateSourceInfo('Lỗi cửa sổ đăng nhập: ' + cleanDouyinMessage(err?.message || err));
        } finally {
            btn.disabled = false;
            btn.textContent = 'Cửa sổ tự động';
        }
    });

    info.insertAdjacentElement('afterend', box);
}


function renderVideoLoadingState() {

    const root = document.getElementById('videos');

    if (!root) {
        return;
    }

    root.innerHTML = Array.from({length: 6}, () => `
        <article class="video-loading-card" aria-label="Đang tải thumbnail">
            <div class="video-loading-thumb"></div>
            <div class="video-loading-lines">
                <span></span><span></span><span></span>
            </div>
        </article>
    `).join('');
}


function scrollToVideoList() {
    const target = document.getElementById('videos');
    if (!target) return;
    target.scrollIntoView({
        behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches
            ? 'auto'
            : 'smooth',
        block: 'start'
    });
}


async function loadPage(page, force = false) {
    if (isQueueWorkspace || currentView !== 'source') {
        return;
    }

    page = Math.max(1, Number(page) || 1);

    if (hasActiveFilters()) {
        await searchSourceVideos(page);
        return;
    }

    if (totalPages && page > totalPages) {
        page = totalPages;
    }

    if (loadingPage) {
        pendingPage = page;
        const info = document.getElementById('info');
        if (info) {
            info.className = 'info-line';
            info.textContent = page === loadingPageNumber
                ? `Đang tải trang ${loadingPageNumber}...`
                : `Đang tải trang ${loadingPageNumber}; sẽ mở trang ${page} ngay sau đó.`;
        }
        renderPagination();
        return;
    }

    if (!force && page === currentPage && currentVideos.length > 0) {
        return;
    }

    if (!force && pageCache[page]) {
        currentPage = page;
        currentVideos = [...pageCache[page]];
        await hydrateCurrentLibraryMeta();
        renderVideos();
        updateSourceInfo('đọc từ cache');
        saveUiState();
        scrollToVideoList();
        return;
    }

    const rawUrl = document.getElementById('sourceUrl')?.value?.trim() || '';
    const sourceUrl = rawUrl ? prepareSourceInput(rawUrl) : '';
    const info = document.getElementById('info');

    const seq = activeLoadSeq;
    loadPageAbortController?.abort();
    const controller = new AbortController();
    linkUnmountSignal(controller);
    loadPageAbortController = controller;

    loadingPage = true;
    pendingPage = page;
    loadingPageNumber = page;
    const videoList = document.getElementById('videos');
    const keepCurrentVideos = Boolean(videoList?.children.length && currentVideos.length);
    videoList?.classList.toggle('is-page-loading', keepCurrentVideos);
    videoList?.setAttribute('aria-busy', 'true');

    renderPagination();

    const startNumber = (page - 1) * PAGE_SIZE + 1;
    const endNumber = page * PAGE_SIZE;
    if (info) {
        info.className = 'info-line';
        info.textContent = `Đang lấy trang ${page} · video ${startNumber}-${endNumber}...`;
    }

    if (!keepCurrentVideos) renderVideoLoadingState();
    else scrollToVideoList();

    try {
        const response = await window.reupEngineClient.request('/api/videos/page', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: controller.signal,
            body: JSON.stringify({
                url: sourceUrl,
                page,
                page_size: PAGE_SIZE,
                refresh: Boolean(force),
            }),
        });

        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
            const err = new Error(data.detail || `Không lấy được trang ${page}.`);
            err.status = response.status;
            err.response = data;
            throw err;
        }

        if (seq !== activeLoadSeq || controller.signal.aborted) return;

        const videos = data.videos || [];

        if (data.total_is_exact === true && data.total !== null && data.total !== undefined) {
            sourceTotal = Number(data.total);
            updateTotalPages();
        }
        if (Number.isFinite(Number(data.cached_count))) {
            sourceCachedCount = Math.max(sourceCachedCount, Number(data.cached_count));
        }

        remoteHasMore = data.has_more !== undefined
            ? !!data.has_more
            : videos.length === PAGE_SIZE;
        if (!remoteHasMore && pendingPage !== page && pendingPage > page) {
            pendingPage = page;
        }

        if (videos.length === 0) {
            remoteHasMore = false;
            const loadedPages = Object.keys(pageCache).map(Number).filter(Number.isFinite);
            const lastAvailable = loadedPages.length ? Math.max(...loadedPages) : Math.max(1, currentPage);
            totalPages = lastAvailable;
            const lastPageVideos = pageCache[lastAvailable];
            if (lastPageVideos) {
                currentPage = lastAvailable;
                currentVideos = [...lastPageVideos];
                sourceTotal = (lastAvailable - 1) * PAGE_SIZE + lastPageVideos.length;
                await hydrateCurrentLibraryMeta();
                renderVideos();
                updateSourceInfo('Đã đến trang cuối');
            }
            pendingPage = null;
            if (info) {
                info.className = 'info-line';
                info.textContent = `Đã đến trang cuối (${lastAvailable}).`;
            }
            return;
        }

        pageCache[page] = videos;
        sourceCachedCount = Math.max(sourceCachedCount, allCachedPageVideos().length);

        if (data.rate_limited || data.error_code) {
            if (Number(data.retry_after_seconds || 0) > 0) {
                setSourceRateLimitCooldown(data.retry_after_seconds, sourceUrl);
            }
            renderSourceErrorBanner(data, sourceUrl);
        } else if (!data.from_cache) {
            clearSourceRateLimitCooldown();
            hideSourceErrorBanner();
        }

        if (pendingPage === page) {
            currentPage = page;
            currentVideos = [...videos];
            if (!remoteHasMore && data.total_is_exact !== true) {
                sourceTotal = (page - 1) * PAGE_SIZE + videos.length;
                updateTotalPages();
            }
            await hydrateCurrentLibraryMeta();
            if (seq !== activeLoadSeq || controller.signal.aborted) return;
            renderVideos();
            updateSourceInfo(
                data.warning || (data.from_cache ? 'cache SQLite' : 'Bilibili')
            );
            saveUiState();
            if (!keepCurrentVideos) scrollToVideoList();
        }

        if (!data.from_cache) {
            void loadSavedSources();
        }
    } catch (error) {
        if (error?.name === 'AbortError' || seq !== activeLoadSeq || controller.signal.aborted) return;

        const errPayload = extractErrorPayload(error, `Không lấy được trang ${page}.`);
        if (errPayload.retry_after_seconds > 0) {
            setSourceRateLimitCooldown(errPayload.retry_after_seconds, sourceUrl);
        }
        renderSourceErrorBanner({
            ...errPayload,
            cached_available: Boolean(errPayload.cached_available || currentVideos.length > 0 || Object.keys(pageCache).length > 0),
        }, sourceUrl);

        if (pendingPage === page && info) {
            info.className = 'info-line warning';
            info.textContent = currentVideos.length
                ? `Không lấy được trang ${page}; đang giữ trang ${currentPage}. (${errPayload.detail})`
                : `Lỗi: ${errPayload.detail}`;
        }
    } finally {
        if (loadPageAbortController === controller) {
            loadPageAbortController = null;
        }
        const nextPage = pendingPage !== page ? pendingPage : null;
        loadingPage = false;
        pendingPage = null;
        loadingPageNumber = null;
        videoList?.classList.remove('is-page-loading');
        videoList?.removeAttribute('aria-busy');
        renderPagination();
        if (nextPage && nextPage !== currentPage && remoteHasMore && seq === activeLoadSeq && !hasActiveFilters()) {
            void loadPage(nextPage);
        }
    }
}


async function loadVideos(refresh = false) {
    if (isQueueWorkspace) return;

    currentView = 'source';
    const videosEl = document.getElementById('videos');
    if (videosEl) videosEl.classList.remove('tracked-sources-view');
    setSidebarFavoriteActive(false);
    setTrackedSidebarActive(false);

    const sourceUrl = prepareSourceInput(
        document.getElementById('sourceUrl')?.value?.trim() || ''
    );
    const inputMode = isDirectVideoInput(sourceUrl)
        ? 'video'
        : (document.getElementById('sourceInputMode')?.value || 'channel');

    saveSourceSession();

    const info = document.getElementById('info');

    // Snapshot full prior state BEFORE mutating anything so failures never wipe valid cached videos
    const previousVideos = [...currentVideos];
    const previousPageCache = {};
    for (const [k, v] of Object.entries(pageCache)) {
        previousPageCache[k] = Array.isArray(v) ? [...v] : v;
    }
    const previousCurrentPage = currentPage;
    const previousSourceTotal = sourceTotal;
    const previousTotalPages = totalPages;
    const previousRemoteHasMore = remoteHasMore;
    const previousLastLoadedSourceUrl = lastLoadedSourceUrl;
    const previousLastLoadedInputMode = lastLoadedInputMode;
    const previousCachedCount = sourceCachedCount;
    const previousActiveSearchResult = activeSearchResult;

    const isSameSource = Boolean(
        sourceUrl
        && previousLastLoadedSourceUrl
        && normalizeSourceUrlClient(sourceUrl) === normalizeSourceUrlClient(previousLastLoadedSourceUrl)
        && inputMode === previousLastLoadedInputMode
    );
    const canReuseCurrent = Boolean(
        isSameSource
        && (previousVideos.length > 0 || Object.keys(previousPageCache).length > 0)
    );

    const seq = ++activeLoadSeq;
    loadVideosAbortController?.abort();
    loadPageAbortController?.abort();
    searchAbortController?.abort();
    const controller = new AbortController();
    linkUnmountSignal(controller);
    loadVideosAbortController = controller;

    if (!isSameSource) {
        resetChannelFilterState();
        hideSourceErrorBanner();
        clearSourceRateLimitCooldown();
    } else {
        hideDouyinAuthPrompt();
    }

    if (info) {
        info.className = 'info-line';
        info.textContent = refresh ? 'Đang kiểm tra video mới...' : 'Đang tải video nguồn...';
    }
    hideDouyinAuthPrompt();
    syncQuickDouyinButton();

    const syncButton = document.getElementById('syncSourceBtn');
    if (syncButton) {
        if (!syncBtnDefaultHtml) {
            syncBtnDefaultHtml = syncButton.innerHTML;
        }
        syncButton.disabled = true;
        syncButton.setAttribute('aria-busy', 'true');
        syncButton.innerHTML = `${uiIcon('refresh', 15)} Đang kiểm tra...`;
    }

    if (!canReuseCurrent) {
        currentPage = 1;
        currentVideos = [];
        activeSeriesKey = '';
        activeSearchResult = null;
        sourceTotal = null;
        totalPages = null;
        remoteHasMore = true;
        sourceCachedCount = 0;
        for (const key of Object.keys(pageCache)) {
            delete pageCache[key];
        }
        renderVideoLoadingState();
    }

    try {
        if (inputMode === 'video') {
            const response = await window.reupEngineClient.request('/api/library/direct/inspect', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                signal: controller.signal,
                body: JSON.stringify({ url: sourceUrl, channel: 'default' }),
            });
            const data = await response.json().catch(() => ({}));
            if (!response.ok) {
                const detail = String(data.detail || '');
                const isShortLink = /(?:^|\/\/)(?:[a-z0-9-]+\.)?(?:b23\.tv|v\.douyin\.com|vt\.tiktok\.com|vm\.tiktok\.com|fb\.watch|t\.co|xhslink\.com|dai\.ly)\//i.test(sourceUrl);
                if (isShortLink && response.status === 400 && /kênh|playlist|mã video|một video/i.test(detail)) {
                    const modeEl = document.getElementById('sourceInputMode');
                    if (modeEl) modeEl.value = 'channel';
                } else {
                    const err = new Error(detail || 'Không lấy được video.');
                    err.status = response.status;
                    err.response = data;
                    throw err;
                }
            } else {
                if (seq !== activeLoadSeq || controller.signal.aborted) return;
                currentView = 'direct';
                activeSearchResult = null;
                currentVideos = [data.video];
                currentPage = 1;
                lastLoadedSourceUrl = sourceUrl;
                lastLoadedInputMode = inputMode;
                sourceTotal = 1;
                totalPages = 1;
                remoteHasMore = false;
                clearSourceRateLimitCooldown();
                hideSourceErrorBanner();
                await hydrateCurrentLibraryMeta();
                if (seq !== activeLoadSeq || controller.signal.aborted) return;
                renderVideos();
                updateSourceInfo('Đã nhận diện 1 video');
                updateViewLabel('Video lẻ');
                updateFollowSourceButton();
                saveUiState();
                return;
            }
        }

        currentView = 'source';

        const knownVideosSeed = canReuseCurrent
            ? (previousPageCache[1] || previousVideos).slice(0, PAGE_SIZE)
            : [];

        const response = await window.reupEngineClient.request('/api/videos', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: controller.signal,
            body: JSON.stringify({
                url: sourceUrl,
                limit: PAGE_SIZE,
                refresh: !!refresh,
                known_videos: knownVideosSeed,
            }),
        });

        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
            const err = new Error(data.detail || 'Không lấy được video.');
            err.status = response.status;
            err.response = data;
            throw err;
        }

        if (seq !== activeLoadSeq || controller.signal.aborted) return;

        const videos = data.videos || [];

        if (data.rate_limited || data.error_code) {
            if (Number(data.retry_after_seconds || 0) > 0) {
                setSourceRateLimitCooldown(data.retry_after_seconds, sourceUrl);
            }
            renderSourceErrorBanner(data, sourceUrl);
        } else if (data.checked_remote) {
            clearSourceRateLimitCooldown();
            hideSourceErrorBanner();
        } else if (!data.warning) {
            hideSourceErrorBanner();
        }

        if (canReuseCurrent && videos.length === 0 && !data.checked_remote) {
            renderVideos();
            updateSourceInfo(data.warning || 'Đang giữ danh sách đã tải trước đó.');
            saveUiState();
            return;
        }

        sourceTotal = (
            data.total_is_exact === true && data.total !== null && data.total !== undefined
                ? Number(data.total)
                : null
        );
        updateTotalPages();
        remoteHasMore = data.has_more !== undefined ? !!data.has_more : true;

        const pageOne = videos.slice(0, PAGE_SIZE);
        for (const key of Object.keys(pageCache)) {
            delete pageCache[key];
        }
        pageCache[1] = pageOne;
        currentVideos = [...pageOne];
        currentPage = 1;
        lastLoadedSourceUrl = sourceUrl;
        lastLoadedInputMode = inputMode;
        sourceCachedCount = Number(data.cached_count ?? pageOne.length);

        if (isSameSource && hasActiveFilters()) {
            await searchSourceVideos(1);
            void loadSavedSources();
            return;
        }

        activeSearchResult = null;
        await hydrateCurrentLibraryMeta();
        if (seq !== activeLoadSeq || controller.signal.aborted) return;
        renderVideos();

        let extra = data.warning || '';
        if (data.checked_remote) {
            extra = Number(data.new_count || 0) > 0
                ? `Có ${Number(data.new_count)} video mới.`
                : (extra || 'Đã kiểm tra nguồn, chưa có video mới.');
        }

        updateSourceInfo(extra);
        updateViewLabel(labelForCurrentView());
        updateFollowSourceButton();
        saveUiState();
        void loadSavedSources();
    } catch (error) {
        if (error?.name === 'AbortError' || seq !== activeLoadSeq || controller.signal.aborted) return;

        const errPayload = extractErrorPayload(error, 'Không lấy được video.');
        if (errPayload.retry_after_seconds > 0) {
            setSourceRateLimitCooldown(errPayload.retry_after_seconds, sourceUrl);
        }

        if (canReuseCurrent) {
            currentVideos = [...previousVideos];
            for (const key of Object.keys(pageCache)) delete pageCache[key];
            for (const [k, v] of Object.entries(previousPageCache)) {
                pageCache[k] = Array.isArray(v) ? [...v] : v;
            }
            currentPage = previousCurrentPage;
            sourceTotal = previousSourceTotal;
            totalPages = previousTotalPages;
            remoteHasMore = previousRemoteHasMore;
            lastLoadedSourceUrl = previousLastLoadedSourceUrl;
            lastLoadedInputMode = previousLastLoadedInputMode;
            sourceCachedCount = previousCachedCount;
            activeSearchResult = previousActiveSearchResult;
            renderVideos();
            if (info) {
                info.className = 'info-line warning';
                info.textContent = 'Chưa cập nhật được nguồn; vẫn giữ danh sách video đã tải trước đó.';
            }
            renderSourceErrorBanner({
                ...errPayload,
                cached_available: true,
                cached_count: Math.max(previousCachedCount, previousVideos.length),
            }, sourceUrl);
        } else {
            currentVideos = [];
            for (const key of Object.keys(pageCache)) delete pageCache[key];
            renderVideos();
            if (info) {
                info.className = 'info-line warning';
                info.textContent = 'Lỗi: ' + cleanDouyinMessage(errPayload.detail);
            }
            renderSourceErrorBanner(errPayload, sourceUrl);
        }

        if (isDouyinLoginMessage(error?.message) || isDouyinUrlText(sourceUrl)) {
            showDouyinAuthPrompt(sourceUrl, error?.message || '');
        }
    } finally {
        if (loadVideosAbortController === controller) {
            loadVideosAbortController = null;
        }
        if (seq === activeLoadSeq && syncButton) {
            if (sourceRateLimitUntil > Date.now()) {
                renderSourceRateLimitCooldown();
            } else {
                syncButton.disabled = false;
                syncButton.removeAttribute('aria-busy');
                if (syncBtnDefaultHtml) {
                    syncButton.innerHTML = syncBtnDefaultHtml;
                }
            }
        }
    }
}


function renderVideos() {
    const root = document.getElementById('videos');
    if (!root) return;

    mergeCurrentVideoSeries();
    syncSortButtons();
    syncClearFiltersButton();

    const filtered = getFilteredVideos();
    root.innerHTML = '';

    if (filtered.length === 0) {
        if (isQueueWorkspace) {
            root.innerHTML = `<div class="empty">Không có video phù hợp.</div>`;
        } else if (currentView === 'source' && hasActiveFilters()) {
            const { q } = getFilterState();
            const cachedCount = activeSearchResult
                ? Math.max(Number(activeSearchResult.cached_count || 0), allCachedPageVideos().length)
                : Math.max(sourceCachedCount, allCachedPageVideos().length);
            const unfetchedCount = activeSearchResult
                ? Math.max(0, Number(activeSearchResult.unfetched_count || 0))
                : (Number.isFinite(sourceTotal) && sourceTotal > cachedCount ? sourceTotal - cachedCount : 0);
            const msg = q
                ? `Không tìm thấy video phù hợp với "${escapeHtml(q)}" trong ${cachedCount} video đã cache.`
                : `Không tìm thấy video phù hợp với bộ lọc hiện tại trong ${cachedCount} video đã cache.`;
            const canPrewarm = unfetchedCount > 0 || (remoteHasMore && Boolean(currentSourceUrl()));
            root.innerHTML = `
                <div class="empty source-empty-card">
                    <div class="source-empty-title">${msg}</div>
                    ${unfetchedCount > 0 ? `<div class="source-empty-sub">Còn ${unfetchedCount} video chưa tải về cache.</div>` : ''}
                    <div class="source-empty-actions">
                        <button type="button" class="btn secondary empty-clear-filters-btn" onclick="clearFilters()">Xóa bộ lọc</button>
                        ${canPrewarm ? `<button type="button" class="btn primary prewarm-cache-btn" onclick="loadMorePagesIntoCache()">Tải thêm trang vào cache</button>` : ''}
                    </div>
                </div>
            `;
        } else if (currentView !== 'source' && hasActiveFilters()) {
            const { q } = getFilterState();
            const msg = q
                ? `Không tìm thấy video phù hợp với "${escapeHtml(q)}".`
                : 'Không tìm thấy video phù hợp với bộ lọc hiện tại.';
            root.innerHTML = `
                <div class="empty source-empty-card">
                    <div class="source-empty-title">${msg}</div>
                    <div class="source-empty-actions">
                        <button type="button" class="btn secondary empty-clear-filters-btn" onclick="clearFilters()">Xóa bộ lọc</button>
                    </div>
                </div>
            `;
        } else if (currentView === 'source' && !currentSourceUrl()) {
            root.innerHTML = `
                <div class="empty source-empty-card">
                    <div class="source-empty-title">Chưa có nguồn video nào được mở.</div>
                    <div class="source-empty-sub">Dán link kênh hoặc video ở phía trên rồi bấm Đồng bộ nguồn.</div>
                </div>
            `;
        } else {
            const msg = sourceRateLimitBannerData
                ? 'Chưa tải được danh sách mới từ nguồn. Hãy kiểm tra thông báo phía trên để thử lại.'
                : 'Không tìm thấy video nào từ nguồn này.';
            root.innerHTML = `
                <div class="empty source-empty-card">
                    <div class="source-empty-title">${msg}</div>
                    ${currentView === 'source' && currentSourceUrl() ? `
                    <div class="source-empty-actions">
                        <button type="button" class="btn primary" onclick="loadVideos(true)">Thử đồng bộ lại</button>
                    </div>` : ''}
                </div>
            `;
        }

        renderPagination();
        renderBatchBar();
        if (!isQueueWorkspace) saveUiState();
        return;
    }

    const viewCounts = filtered
        .map(v => Number(v.views ?? v.view_count ?? 0))
        .filter(n => Number.isFinite(n) && n > 0)
        .sort((a, b) => a - b);
    const medianViews = viewCounts.length >= 3
        ? viewCounts[Math.floor(viewCounts.length / 2)]
        : 0;

    for (const video of filtered) {
        const vc = Number(video.views ?? video.view_count ?? 0);
        video._outlierRatio = (medianViews >= 1000 && vc >= 5000)
            ? Math.round((vc / medianViews) * 10) / 10
            : 1;

        const card = buildCard(video);
        const favoriteButton = card.querySelector('.favorite-btn');
        if (favoriteButton) {
            favoriteButton.classList.toggle('is-favorite', !!video.favorite);
        }
        root.appendChild(card);
    }

    renderPagination();
    renderBatchBar();
    scheduleResumeActiveJobs();
    if (!isQueueWorkspace) saveUiState();
}


function buildBadges(
    video
) {

    const badges = [];

    if (
        video.downloaded
    ) {

        badges.push(
            `<span class="badge ok">${uiIcon('check', 14)} Đã tải</span>`
        );

    } else {

        badges.push(
            '<span class="badge">Chưa tải</span>'
        );
    }

    if (video._outlierRatio >= 2.0) {
        badges.push(
            `<span class="badge outlier" title="Video đột biến gấp ${video._outlierRatio} lần lượt xem trung vị của nguồn này">×${video._outlierRatio} trung vị</span>`
        );
    }

    if (isQueueWorkspace && video.queue_status) {
        if (video.queue_status === 'running') {
            const pct = Number(video.queue_progress || 0);
            const stageTxt = video.queue_stage ? ` · ${escapeHtml(video.queue_stage)}` : '';
            badges.push(`<span class="badge work">${uiIcon('clock', 14)} Đang tự xử lý ${pct}%${stageTxt}</span>`);
        } else if (video.queue_status === 'scheduled') {
            badges.push(`<span class="badge series">${uiIcon('clock', 14)} Hẹn giờ ${escapeHtml(video.queue_schedule || '')}</span>`);
        } else if (video.queue_status === 'failed') {
            badges.push(`<span class="badge fail" title="${escapeHtml(video.queue_error || '')}">Lỗi hàng đợi</span>`);
        } else if (video.queue_status === 'cancelled') {
            badges.push('<span class="badge">Đã hủy</span>');
        } else if (video.queue_status === 'manual_running') {
            badges.push(`<span class="badge ok">${uiIcon('check', 14)} Đã tách khỏi hàng đợi · Đang chạy</span>`);
        } else {
            const modeTag = video.queue_mode === 'subtitle' ? 'Vietsub' : 'Voice + Sub';
            badges.push(`<span class="badge work">${uiIcon('clock', 14)} Đang chờ · ${modeTag}</span>`);
        }
    } else if (!isQueueWorkspace && queuedVideoIds.has(String(video.video_id))) {
        badges.push(`<span class="badge work">${uiIcon('clock', 14)} Trong hàng đợi</span>`);
    }

    if (
        video.processing
    ) {

        badges.push(
            `<span class="badge work">${uiIcon('clock', 14)} Đang xử lý</span>`
        );
    }

    if (
        video.db_status
        === 'failed'
    ) {

        badges.push(
            '<span class="badge fail">Lỗi</span>'
        );
    }

    if (
        video.series_name
    ) {

        const episode = (
            video.episode_number
            !== null
            && video.episode_number
            !== undefined
            ? ` · P${video.episode_number}`
            : ''
        );

        badges.push(
            '<span class="badge series">'
            + ''
            + escapeHtml(
                video.series_name
            )
            + escapeHtml(
                episode
            )
            + '</span>'
        );
    }

    return (
        badges.join('')
    );
}



function uiIcon(
    name,
    size = 18
) {
    return (
        `<svg
            class="ui-icon"
            width="${size}"
            height="${size}"
            style="--icon-size:${size}px"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
        ><use href="#ui-${name}"></use></svg>`
    );
}


function collectionOptionsHtml(
    selectedIds = []
) {

    const selected = (
        new Set(
            selectedIds
            || []
        )
    );

    let html = `
        <option value="">
            Chọn Collection
        </option>
    `;

    for (
        const item
        of collections
    ) {

        html += `
            <option
                value="${escapeHtml(String(item.id))}"
                ${
                    selected.has(
                        Number(
                            item.id
                        )
                    )
                    ? 'data-added="1"'
                    : ''
                }
            >
                ${escapeHtml(item.name)}
                ${selected.has(Number(item.id)) ? ' · đã có' : ''}
            </option>
        `;
    }

    return html;
}


function buildCard(
    video
) {

    const card = (
        document.createElement(
            'article'
        )
    );

    card.className =
        'card compact-video-card';

    card.dataset.videoId =
        video.video_id;

    const channel = (
        video.channel_key
        || 'default'
    );

    const checked = (
        selectedVideoIds.has(
            String(
                video.video_id
            )
        )
    );

    const resultButtons = '';

    card.innerHTML = `
        ${PROCESSING_STAR_BORDER}

        <div class="cover-wrap compact-cover">

            <label
                class="select-control"
                title="Chọn video"
            >
                <input
                    type="checkbox"
                    class="video-select"
                    ${checked ? 'checked' : ''}
                >
                <span class="select-visual"></span>
            </label>

            <div class="cover-fallback">
                No image
            </div>

            <img
                class="cover"
                data-engine-cover="${escapeHtml(coverUrl(video.cover_url || ''))}"
                alt="${escapeHtml(video.title || '')}"
                loading="lazy"
                onerror="this.style.display='none'"
            >

        </div>


        <div class="content compact-content">

            <div class="card-header-row">

                <div class="compact-title-wrap">

                    <div class="title compact-title">
                        ${escapeHtml(video.title || video.video_id)}
                    </div>

                    <div class="meta compact-meta">
                        <span class="source-video-id" title="${escapeHtml(video.video_id)}">${escapeHtml(video.video_id)}</span>
                        <span class="meta-divider">•</span>
                        <span>${formatCompactViews(video.play_count)}</span>
                        ${
                            video.published_at
                            ? `<span class="meta-divider">•</span><time title="${escapeHtml(formatDate(video.published_at))}">${escapeHtml(formatCardDate(video.published_at))}</time>`
                            : ''
                        }
                        ${mediaMetaHtml(video)}
                    </div>

                </div>

                <div class="card-header-actions" style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
                    <details class="more-menu">
                        <summary
                            class="more-trigger"
                            title="Tùy chọn"
                            aria-label="Tùy chọn"
                        >
                            ${uiIcon('more', 19)}
                        </summary>
                        <div class="more-menu-panel">
                            <button class="menu-action open-btn">
                                ${uiIcon('external', 16)}
                                <span>Mở video gốc</span>
                            </button>
                            <button class="menu-action download-btn">
                                ${uiIcon('download', 16)}
                                <span>Tải video gốc</span>
                            </button>
                            <button type="button" class="menu-action copyright-check-btn">
                                ${copyrightIconSvg('shield', 15)}
                                <span>Tra bản quyền Video &amp; Nhạc</span>
                            </button>
                            <button type="button" class="menu-action shorts-highlight-btn">
                                ${copyrightIconSvg('bolt', 15)}
                                <span>Cắt Shorts AI (9:16)</span>
                            </button>
                            <button type="button" class="menu-action capcut-manual-btn">
                                <span aria-hidden="true">✂️</span>
                                <span>Chỉnh sửa thủ công (CapCut)</span>
                            </button>
                            <div class="menu-section">
                                <div class="menu-section-title">Lưu vào Collections</div>
                                <div class="collection-inline">
                                    <select class="card-collection-select" aria-label="Chọn Collection">
                                        ${collectionOptionsHtml(video.collection_ids || [])}
                                    </select>
                                    <button
                                        type="button"
                                        class="collection-inline-add modern-icon-btn"
                                        title="Lưu vào Collection đã chọn"
                                        aria-label="Lưu vào Collection đã chọn"
                                    >
                                        <span>Lưu</span>
                                    </button>
                                </div>
                            </div>
                            <input type="hidden" class="channel" value="${escapeHtml(channel || 'default')}">
                        </div>
                    </details>
                    <button
                        class="favorite-btn modern-icon-btn ${
                            video.favorite
                            ? 'is-favorite'
                            : ''
                        }"
                        title="${
                            video.favorite
                            ? 'Bỏ yêu thích'
                            : 'Yêu thích'
                        }"
                        aria-label="Yêu thích"
                    >
                        ${uiIcon('heart', 19)}
                    </button>
                </div>

            </div>


            <div class="badges compact-badges">
                ${buildBadges(video)}
            </div>


            <div class="card-action-row">

                <button
                    class="sub-btn action-primary"
                >
                    ${PROCESSING_STAR_BORDER}
                    Vietsub
                </button>

                <button
                    class="voice-btn action-secondary"
                >
                    ${PROCESSING_STAR_BORDER}
                    Voice
                </button>

                ${isQueueWorkspace ? `
                ${['scheduled', 'failed', 'cancelled'].includes(video.queue_status) ? `
                <button
                    class="queue-run-now-btn action-secondary"
                    type="button"
                    title="Đưa lên chạy tự động ngay"
                >
                    ${uiIcon('play', 14)}
                    Chạy ngay
                </button>` : ''}
                ${video.queue_status === 'running' || video.processing ? `
                <button
                    class="queue-stop-btn action-danger"
                    type="button"
                    title="Ngừng xử lý video này"
                >
                    ${uiIcon('stop', 14)}
                    Dừng xử lý
                </button>` : ''}
                ${video.queue_status !== 'running' && video.queue_status !== 'manual_running' ? `
                <button
                    class="queue-remove-btn action-secondary"
                    type="button"
                    title="Xóa video này khỏi hàng đợi"
                >
                    ${uiIcon('trash', 14)}
                    Xóa hàng đợi
                </button>` : ''}
                ` : `
                <button
                    class="queue-add-btn action-secondary"
                    type="button"
                    title="${queuedVideoIds.has(String(video.video_id)) ? 'Đã nằm trong hàng đợi — bấm để mở trang Hàng đợi' : 'Đẩy video vào Hàng đợi xử lý'}"
                >
                    ${uiIcon('clock', 14)}
                    ${queuedVideoIds.has(String(video.video_id)) ? '✓ Trong hàng đợi' : '+ Hàng đợi'}
                </button>
                `}

                <button
                    class="process-details-btn"
                    type="button"
                    hidden
                    title="Xem tiến trình xử lý"
                >
                    ${uiIcon('refresh', 14)}
                    <span class="process-inline-label">Đang xử lý</span>
                    <strong class="process-inline-percent">0%</strong>
                </button>

            </div>

            <div class="card-result-row" hidden>
                <div class="result-chip-group"></div>
                <div class="result-actions dynamic-results"></div>
            </div>


            <div class="progress-wrap" aria-hidden="true">

                <div class="progress-head">

                    <div class="progress-copy">

                        <span class="progress-state">
                            <span class="progress-pulse"></span>
                            Đang xử lý
                        </span>

                        <div class="progress-stage">
                            Đang chuẩn bị
                        </div>

                    </div>

                    <div class="progress-actions">

                        <div class="progress-text">
                            0%
                        </div>

                        <button
                            class="stop-process-btn modern-icon-btn"
                            type="button"
                            title="Ngừng xử lý"
                            aria-label="Ngừng xử lý"
                        >
                            ${uiIcon('stop', 15)}
                        </button>

                    </div>

                </div>

                <div class="progress">
                    <div class="progress-bar"></div>
                </div>

                <div class="progress-footer">
                    <span class="progress-live-note">Cập nhật trực tiếp</span>

                    <pre class="log"></pre>
                </div>

            </div>

        </div>
    `;


    if (!video.cover_url && video.downloaded) {
        card.querySelector('.cover')?.remove();
        const frame = document.createElement('video');
        frame.className = 'cover'; frame.crossOrigin = 'anonymous';
        frame.muted = true; frame.playsInline = true; frame.preload = 'metadata';
        frame.onloadedmetadata = () => { frame.currentTime = Math.min(.1, frame.duration || 0); };
        frame.onerror = () => frame.remove();
        card.querySelector('.cover-wrap')?.appendChild(frame);
        window.reupEngineClient.mediaUrl('/api/preview/source/' + encodeURIComponent(video.video_id))
            .then(url => { if (frame.isConnected) frame.src = url; })
            .catch(() => frame.remove());
    }

    card
    .querySelector(
        '.video-select'
    )
    .addEventListener(
        'change',
        event => {

            setVideoSelected(
                video.video_id,
                !!event.target.checked
            );
        }
    );


    card
    .querySelector(
        '.open-btn'
    )
    .onclick = () => {

        window.open(
            video.url,
            '_blank'
        );
    };


    card
    .querySelector(
        '.download-btn'
    )
    .onclick = () => {

        downloadVideo(
            video,
            card
        );
    };

    const copyrightCheckBtn = card.querySelector('.copyright-check-btn');
    if (copyrightCheckBtn) {
        copyrightCheckBtn.onclick = () => {
            card.querySelector('.more-menu')?.removeAttribute('open');
            openCopyrightReportDialog(video, card);
        };
    }

    const shortsHighlightBtn = card.querySelector('.shorts-highlight-btn');
    if (shortsHighlightBtn) {
        shortsHighlightBtn.onclick = () => {
            card.querySelector('.more-menu')?.removeAttribute('open');
            openShortsHighlightDialog(video, card);
        };
    }

    const capcutManualBtn = card.querySelector('.capcut-manual-btn');
    if (capcutManualBtn) {
        capcutManualBtn.onclick = () => {
            card.querySelector('.more-menu')?.removeAttribute('open');
            const ch = card.querySelector('.channel')?.value || video.active_channel || video.channel || 'default';
            window.dispatchEvent(new CustomEvent('reupai:open-capcut-editor', {
                detail: {
                    ...video,
                    channel: ch,
                    mode: video.has_voice_result ? 'voiceover' : 'subtitle',
                },
            }));
        };
    }


    card
    .querySelector(
        '.sub-btn'
    )
    .onclick = () => {
        openProcessConfig(video, card, 'subtitle');
    };


    card
    .querySelector(
        '.voice-btn'
    )
    .onclick = () => {
        openProcessConfig(video, card, 'voiceover');
    };

    const queueAddBtn = card.querySelector('.queue-add-btn');
    if (queueAddBtn) {
        queueAddBtn.onclick = async () => {
            if (queuedVideoIds.has(String(video.video_id))) {
                const navLink = window.document.getElementById('sidebarQueue');
                if (navLink) navLink.click();
                else window.location.assign('/queue');
                return;
            }
            queueAddBtn.disabled = true;
            const prevHtml = queueAddBtn.innerHTML;
            queueAddBtn.textContent = 'Đang thêm…';
            try {
                await enqueueVideosFromSources([video], 'voiceover');
                queueAddBtn.innerHTML = `${uiIcon('clock', 14)} ✓ Trong hàng đợi`;
                queueAddBtn.title = 'Đã nằm trong hàng đợi — bấm để mở trang Hàng đợi';
                const badgeWrap = card.querySelector('.compact-badges');
                if (badgeWrap) badgeWrap.innerHTML = buildBadges(video);
            } catch (err) {
                alert(err?.message || 'Không thêm được video vào hàng đợi.');
                queueAddBtn.innerHTML = prevHtml;
            } finally {
                queueAddBtn.disabled = false;
            }
        };
    }

    const queueRemoveBtn = card.querySelector('.queue-remove-btn');
    if (queueRemoveBtn) {
        queueRemoveBtn.onclick = async () => {
            queueRemoveBtn.disabled = true;
            try {
                await controlQueueFromCard('remove', video.queue_item_id || null, video.video_id);
            } catch (err) {
                alert(err?.message || 'Không xóa được video khỏi hàng đợi.');
                queueRemoveBtn.disabled = false;
            }
        };
    }

    const queueRunNowBtn = card.querySelector('.queue-run-now-btn');
    if (queueRunNowBtn) {
        queueRunNowBtn.onclick = async () => {
            queueRunNowBtn.disabled = true;
            try {
                await controlQueueFromCard('run_now', video.queue_item_id || null, video.video_id);
            } catch (err) {
                alert(err?.message || 'Không kích hoạt chạy ngay được.');
                queueRunNowBtn.disabled = false;
            }
        };
    }

    const queueStopBtn = card.querySelector('.queue-stop-btn');
    if (queueStopBtn) {
        queueStopBtn.onclick = async () => {
            queueStopBtn.disabled = true;
            queueStopBtn.textContent = 'Đang dừng…';
            try {
                await stopVideoProcess(video, card);
                if (video.queue_item_id) {
                    await controlQueueFromCard('cancel', video.queue_item_id, video.video_id).catch(() => {});
                }
            } catch (err) {
                alert(err?.message || 'Không dừng được video đang xử lý.');
                queueStopBtn.disabled = false;
                queueStopBtn.innerHTML = `${uiIcon('stop', 14)} Dừng xử lý`;
            }
        };
    }


    card
    .querySelector(
        '.favorite-btn'
    )
    .onclick = async () => {

        await toggleFavorite(
            video,
            card
        );
    };


    card
    .querySelector(
        '.collection-inline-add'
    )
    .onclick = async () => {

        const select = (
            card.querySelector(
                '.card-collection-select'
            )
        );

        const collectionId = (
            Number(
                select.value
                || 0
            )
        );

        if (!collectionId) {

            select.focus();
            return;
        }

        await addVideoToCollectionId(
            video,
            collectionId,
            card
        );
    };


    card._videoRef = video;

    card
    .querySelector(
        '.stop-process-btn'
    )
    .onclick = async () => {

        await stopVideoProcess(
            getVideoById(video.video_id) || video,
            card
        );
    };


    card
    .querySelector(
        '.process-details-btn'
    )
    .onclick = () => {

        openProcessDetailsPopup(
            getVideoById(video.video_id) || video,
            card
        );
    };


    renderCardResultRow(card, video);

    return card;
}


// Result row sits under the Vietsub/Voice buttons: SUB / VOICE chips plus the
// YouTube publish button, shown only once a Vietsub or Voice result exists.
function renderCardResultRow(card, video) {

    const row = card.querySelector('.card-result-row');
    const group = card.querySelector('.result-chip-group');
    const dynamic = card.querySelector('.dynamic-results');
    if (!row || !group) return;

    const channel = (
        card.querySelector('.channel')?.value
        || video.channel_key
        || 'default'
    );
    const hasSub = Boolean(video.has_subtitle_result);
    const hasVoice = Boolean(video.has_voice_result);
    const hasSrt = Boolean(video.has_srt_result);

    group.innerHTML = '';

    const addChip = (mode, label, title) => {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'result-chip';
        chip.dataset.resultMode = mode;
        chip.title = title;
        chip.textContent = label;
        chip.onclick = () => openPlayer(video, mode, channel);
        group.appendChild(chip);
    };

    if (hasSub) addChip('subtitle', 'SUB', 'Xem bản Vietsub');
    if (hasVoice) addChip('voiceover', 'VOICE', 'Xem bản Voice');

    if (hasSub || hasVoice) {
        const defaultMode = hasVoice ? 'voiceover' : 'subtitle';
        const downloadLink = document.createElement('a');
        downloadLink.className = 'result-chip result-download-btn';
        downloadLink.href = `/api/result/${encodeURIComponent(video.video_id)}?channel=${encodeURIComponent(channel)}&mode=${encodeURIComponent(defaultMode)}`;
        downloadLink.download = `${String(video.title || video.video_id || 'reupai-video').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 80)}-${defaultMode}.mp4`;
        downloadLink.title = hasVoice ? 'Tải xuống video Vietsub + Voice' : 'Tải xuống video Vietsub';
        downloadLink.innerHTML = `${uiIcon('download', 13)}<span>Tải xuống</span>`;
        group.appendChild(downloadLink);

        const publishBtn = document.createElement('button');
        publishBtn.type = 'button';
        publishBtn.className = 'result-youtube-btn';
        publishBtn.title = 'Đăng lên nền tảng liên kết (YouTube · Facebook · TikTok)';
        publishBtn.innerHTML = `<span class="three-platform-icons" aria-hidden="true">${threePlatformSvgs(12)}</span><span>Đăng nền tảng</span>`;
        publishBtn.onclick = () => {
            window.dispatchEvent(new CustomEvent('reupai:publish-output', {
                detail: {
                    ...video,
                    channel,
                    mode: hasVoice ? 'voiceover' : 'subtitle',
                },
            }));
        };
        group.appendChild(publishBtn);
    }

    if (hasSrt) {
        const srtBtn = document.createElement('button');
        srtBtn.type = 'button';
        srtBtn.className = 'result-chip result-download-btn result-srt-btn';
        srtBtn.title = 'Tải file phụ đề SRT (Text) song ngữ Trung + Việt';
        srtBtn.innerHTML = `${uiIcon('download', 13)}<span>Tải SRT (Text)</span>`;
        srtBtn.onclick = async () => {
            const dlMode = hasVoice ? 'voiceover' : 'subtitle';
            const dlPath = `/api/result/${encodeURIComponent(video.video_id)}?channel=${encodeURIComponent(channel)}&mode=${encodeURIComponent(dlMode)}&output_format=txt`;
            const fname = `${video.video_id}_srt.txt`;
            if (window.reupEngineClient?.downloadFile) {
                srtBtn.disabled = true;
                try {
                    await window.reupEngineClient.downloadFile(dlPath, fname);
                } catch (err) {
                    alert(err?.message || 'Không thể tải tệp SRT (Text).');
                } finally {
                    srtBtn.disabled = false;
                }
            } else {
                window.open(dlPath, '_blank', 'noopener');
            }
        };
        group.appendChild(srtBtn);
    }

    row.hidden = !(hasSub || hasVoice || hasSrt || (dynamic && dynamic.childElementCount > 0));
}


function downloadVideo(video, card, options = {}) {
    return runAction(`download:${video.video_id}`, () => performDownloadVideo(video, card, options));
}

async function performDownloadVideo(
    video,
    card,
    options = {}
) {
    const localOnly = Boolean(options?.localOnly);
    const button = card?.querySelector?.('.download-btn') || null;
    const oldText = button ? button.textContent : '';
    if (button) {
        button.disabled = true;
        button.textContent = 'Đang tải...';
    }

    try {
        const targetUrl = String(video.url || '').trim() || videoUrlForIdentity(video);
        const endpoint = localOnly ? '/api/download?local_only=true' : '/api/download';
        const response = await window.reupEngineClient.request(
            endpoint,
            {
                method: 'POST',
                timeoutMs: 0,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    url: targetUrl,
                    video_id: video.video_id,
                    channel: video.channel || video.channel_key || video.active_channel || card?.querySelector?.('.channel')?.value || 'default',
                }),
            }
        );

        if (!response.ok) {
            let message = 'Tải video thất bại.';
            try {
                const data = await response.json();
                message = data.detail || message;
            } catch {}
            throw new Error(message);
        }

        if (localOnly) {
            await response.json().catch(() => ({}));
            if (signal?.aborted) return;
        } else {
            const blob = await response.blob();
            if (signal?.aborted) return;
            const objectUrl = URL.createObjectURL(blob);
            const anchor = document.createElement('a');
            anchor.href = objectUrl;
            anchor.download = `${video.video_id}_source.mp4`;
            document.body.appendChild(anchor);
            anchor.click();
            anchor.remove();
            URL.revokeObjectURL(objectUrl);
        }

        video.downloaded = true;
        if (button) button.innerHTML = `${uiIcon('check', 15)} Đã tải`;
        renderVideos();
    } catch (error) {
        if (button) button.textContent = oldText;
        if (localOnly) throw error;
        alert(error?.message || 'Tải video thất bại.');
    } finally {
        if (button) button.disabled = false;
    }
}


function isBoostGpuEnabled() {
    const toggle = document.getElementById('boostGpuToggle');
    if (toggle) return Boolean(toggle.checked);
    try {
        return localStorage.getItem('reupai:boost-gpu') === '1';
    } catch {
        return false;
    }
}

function initBoostGpuToggle() {
    const toggle = document.getElementById('boostGpuToggle');
    if (!toggle) return;
    try {
        toggle.checked = localStorage.getItem('reupai:boost-gpu') === '1';
    } catch {
        toggle.checked = false;
    }
    if (toggle.dataset.bound === '1') return;
    toggle.dataset.bound = '1';
    toggle.addEventListener('change', () => {
        try {
            localStorage.setItem('reupai:boost-gpu', toggle.checked ? '1' : '0');
        } catch {
            // ignore storage errors
        }
    });
}

function getDefaultSourceVoice() {
    try {
        const stored = localStorage.getItem('reupai:default-voice');
        if (stored && stored.trim()) return stored.trim();
    } catch {}
    return 'Trúc Ly';
}

function processConfigDefaults() {
    const boostGpu = isBoostGpuEnabled();
    // Mỗi job bắt đầu sạch theo flow mặc định, tích hợp sẵn chế độ ổn định & checkpoint video dài.
    return {
        // Logo chỉ được chèn khi người dùng chủ động chọn trong phần nâng cao.
        logo_mode: 'none',
        voice: getDefaultSourceVoice(),
        transcript_source: 'audio',
        ocr_language: 'auto',
        ocr_fps: 2,
        ocr_min_confidence: 0.45,
        ocr_parallelism: boostGpu ? 4 : 2,
        ocr_use_gpu: boostGpu,
        boost_gpu: boostGpu,
        stability_mode: true,
        ocr_merge_similar: true,
        ocr_similarity_threshold: 0.82,
    };
}


function openProcessConfig(video, card, mode) {
    return runAction('open-config', async () => {
        try {
            const existing = document.getElementById('processConfigDialog');
            if (existing?.open) { existing.focus(); return; }
            const [{ openProcessConfig: openController }, dialogModule] = await Promise.all([
                import('./process-config-controller'), import('./process-config-dialog'),
            ]);
            if (signal?.aborted || !card.isConnected) return;
            return await openController(video, card, mode, {
                document, downloadVideo, formatDuration, formatVideoRatio, localStorage,
                processConfigDefaults, processVideo, uiIcon, window, runtimeSignal: signal,
                ensureProcessConfigDialog: async () => dialogModule.createProcessConfigDialog({ document, uiIcon }),
            });
        } catch (error) {
            if (!signal?.aborted) alert(error.message || 'Chưa mở được thiết lập. Hãy thử lại.');
        }
    });
}

let processingDetailsPopup = null;
let processingDetailsPopupCard = null;
let processingDetailsPopupVideoId = null;

function resolveLiveCard(videoId, fallbackCard = null) {
    if (fallbackCard && fallbackCard.isConnected) {
        return fallbackCard;
    }
    const vid = String(videoId || fallbackCard?.dataset?.videoId || '').trim();
    if (!vid) {
        return fallbackCard;
    }
    return (
        document.querySelector(`.card[data-video-id="${CSS.escape(vid)}"]`)
        || fallbackCard
    );
}

function ensureProcessDetailsPopup() {

    if (processingDetailsPopup) {
        return processingDetailsPopup;
    }

    const popup = document.createElement('div');
    popup.className = 'process-details-popup';
    popup.hidden = true;
    popup.innerHTML = `
        <div class="process-details-backdrop"></div>
        <section
            class="process-details-panel"
            role="dialog"
            aria-modal="true"
            aria-labelledby="processDetailsTitle"
        >
            ${PROCESSING_STAR_BORDER}
            <header class="process-details-header">
                <div>
                    <span class="process-details-eyebrow">
                        <span class="process-details-dot"></span>
                        TIẾN TRÌNH XỬ LÝ
                    </span>
                    <h2 id="processDetailsTitle"></h2>
                    <p class="process-details-source"></p>
                </div>
                <button
                    class="process-details-close modern-icon-btn"
                    type="button"
                    aria-label="Đóng chi tiết tiến trình"
                    title="Đóng"
                >
                    ${uiIcon('close', 18)}
                </button>
            </header>

            <div class="process-details-summary">
                <div>
                    <span class="process-details-status">Đang xử lý</span>
                    <p class="process-details-stage">Đang chuẩn bị</p>
                </div>
                <strong class="process-details-percent">0%</strong>
            </div>

            <div class="process-details-track">
                <div class="process-details-bar"></div>
            </div>

            <footer class="process-details-footer">
                <span>Tiến trình vẫn tiếp tục khi đóng cửa sổ này.</span>
                <div>
                    <a class="process-details-google-reconnect" href="/settings#diagnostics" hidden>Sửa nhanh Gemini</a>
                    <button class="process-details-cancel secondary" type="button">
                        Đóng
                    </button>
                    <button class="process-details-resume primary" type="button" hidden>
                        ${uiIcon('play', 15)} Tiếp tục
                    </button>
                    <button class="process-details-stop" type="button">
                        ${uiIcon('stop', 15)} Dừng xử lý
                    </button>
                </div>
            </footer>
        </section>
    `;

    const closePopup = () => {
        popup.hidden = true;
        processingDetailsPopupCard = null;
        processingDetailsPopupVideoId = null;
    };

    popup.querySelector('.process-details-close').onclick = closePopup;
    popup.querySelector('.process-details-cancel').onclick = closePopup;
    popup.querySelector('.process-details-backdrop').onclick = closePopup;
    popup.querySelector('.process-details-stop').onclick = async () => {
        const targetCard = resolveLiveCard(processingDetailsPopupVideoId, processingDetailsPopupCard);
        const vid = String(processingDetailsPopupVideoId || targetCard?.dataset?.videoId || '').trim();
        const liveVideo = (vid ? getVideoById(vid) : null)
            || targetCard?._videoRef
            || (vid ? { video_id: vid } : null);
        if (!liveVideo && !targetCard) return;
        await stopVideoProcess(liveVideo || { video_id: vid }, targetCard);
    };
    popup.querySelector('.process-details-resume').onclick = () => {
        const targetCard = resolveLiveCard(processingDetailsPopupVideoId, processingDetailsPopupCard);
        if (!targetCard) return;
        const retry = targetCard._lastProcessRetry;
        if (retry) {
            processVideo(retry.video, targetCard, retry.mode, retry.config);
            return;
        }
        targetCard.querySelector('.sub-btn, .voice-btn')?.click();
    };

    popup.addEventListener('keydown', event => {
        if (event.key === 'Escape') {
            closePopup();
        }
    });

    document.body.appendChild(popup);
    processingDetailsPopup = popup;
    return popup;
}


function geminiRepairType(message) {
    const text = String(message || '');
    if (/(?:phiên[^.]*Google[^.]*hết hạn|quyền Google[^.]*hết hạn|kết nối lại Google|chưa kết nối Google cho Gemini|invalid_grant)/i.test(text)) return 'reauthorize';
    if (/(?:gemini|generativelanguage|google\.genai|google[^.]*oauth|(?:phiên|quyền)[^.]*Google|Google Cloud project|service usage consumer|no api key was provided|RefreshError)/i.test(text)) return 'diagnose';
    return null;
}

function friendlyProcessStage(message, isError) {
    const value = String(message || '').trim();
    if (!value) return isError ? 'Xử lý gặp sự cố. Hãy thử lại.' : 'Đang chuẩn bị video.';
    if (!isError) {
        if (/vị trí (?:subtitle|sub) gốc/i.test(value)) return 'Đang xác định vị trí phụ đề gốc.';
        if (/^(?:command:|\$\s|traceback)/i.test(value)) return 'Đang xử lý video trên máy.';
        return value;
    }
    if (/bilibili/i.test(value) && /HTTP\s*412/i.test(value) && /chưa đọc được phiên/i.test(value)) {
        return 'ReupAI chưa đọc được phiên Bilibili của trình duyệt. Kiểm tra đúng hồ sơ Chrome/Edge và tài khoản Windows; gửi phản hồi kèm chi tiết lỗi nếu vẫn chưa kết nối được.';
    }
    if (/bilibili/i.test(value) && /HTTP\s*412/i.test(value)) {
        return 'Bilibili yêu cầu kiểm tra phiên truy cập. Mở video trong Chrome/Edge trên máy này, hoàn tất xác minh nếu có rồi thử lại sau.';
    }
    if (/bilibili/i.test(value) && /HTTP\s*429/i.test(value)) {
        return 'Bilibili đang giới hạn yêu cầu. Hãy chờ vài phút trước khi tải lại.';
    }
    if (/yt-dlp|download that bai|CalledProcessError.*(?:bilibili|douyin)|không thể tải video/i.test(value)) {
        return 'Không tải được video nguồn. Kiểm tra liên kết và quyền xem video rồi thử lại.';
    }
    if (/gemini|generativelanguage|google cloud|google[^.]*oauth|no api key/i.test(value)) {
        return 'Gemini chưa sẵn sàng. Mở Cài đặt để kiểm tra kết nối Google và quyền project.';
    }
    if (/billing|quyền gói|gói dịch vụ/i.test(value)) {
        return 'Chưa xác nhận được gói đang dùng. Kiểm tra kết nối rồi thử lại.';
    }
    if (/không tìm thấy video|file.*(?:not found|không tồn tại)/i.test(value)) {
        return 'Không tìm thấy video trên máy. Hãy tải lại video nguồn.';
    }
    if (/WSServerHandshakeError|speech\.platform\.bing\.com/i.test(value)) {
        return 'Microsoft Edge TTS từ chối kết nối (403). Hãy cập nhật ReupAI Local Engine lên bản mới nhất hoặc chọn giọng Trúc Ly / Hải Đăng (offline).';
    }
    const cleanMessage = value.replace(/^(?:(?:Runtime|Value|DownloadStorage|OS|Permission|FileNotFound)Error):\s*/i, '').trim();
    if (/không đủ dung lượng|ổ đĩa.*đầy|no space left/i.test(cleanMessage)) {
        return cleanMessage.length > 220 ? `${cleanMessage.slice(0, 217)}…` : cleanMessage;
    }
    if (/Traceback|File\s+"|CalledProcessError|exit code|COMMAND:|(?:Import|Type|Attribute|Key|Index|ZeroDivision)Error/i.test(value)) {
        return 'Xử lý gặp sự cố. Hãy bấm Tiếp tục hoặc thử lại.';
    }
    if (cleanMessage && /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i.test(cleanMessage)) {
        return cleanMessage.length > 220 ? `${cleanMessage.slice(0, 217)}…` : cleanMessage;
    }
    if (/(?:Runtime|Value|FileNotFound|Permission)Error/i.test(value)) {
        return 'Xử lý gặp sự cố. Hãy bấm Tiếp tục hoặc thử lại.';
    }
    return cleanMessage.length > 180 ? `${cleanMessage.slice(0, 177)}…` : cleanMessage;
}

function syncProcessDetailsPopup(
    card,
    options = {}
) {

    const cardVid = String(card?.dataset?.videoId || '').trim();
    const matchesPopup = Boolean(
        processingDetailsPopup
        && !processingDetailsPopup.hidden
        && (
            processingDetailsPopupCard === card
            || (processingDetailsPopupVideoId && cardVid && processingDetailsPopupVideoId === cardVid)
        )
    );
    if (!matchesPopup) {
        return;
    }
    if (card?.isConnected) {
        processingDetailsPopupCard = card;
    }

    const popup = processingDetailsPopup;
    const percent = options.percent
        ?? card.querySelector('.progress-text')?.textContent
        ?? '0%';
    const stage = options.stage
        ?? card.querySelector('.progress-stage')?.textContent
        ?? 'Đang chuẩn bị';
    const isError = Boolean(options.error);
    const finished = Boolean(options.finished);
    const stopped = Boolean(options.stopped);
    const stopping = Boolean(options.stopping);
    const stopButton = card.querySelector('.stop-process-btn');

    popup.querySelector('.process-details-percent').textContent = percent;
    popup.querySelector('.process-details-stage').textContent = friendlyProcessStage(stage, isError);
    popup.querySelector('.process-details-status').textContent = isError
        ? 'Đã xảy ra lỗi'
        : stopped
            ? 'Đã dừng'
            : stopping
                ? 'Đang dừng'
                : finished
                    ? 'Hoàn tất'
                    : 'Đang xử lý';
    const repairLink = popup.querySelector('.process-details-google-reconnect');
    const repair = isError ? geminiRepairType(stage) : null;
    repairLink.hidden = !repair;
    repairLink.textContent = repair === 'reauthorize' ? 'Đăng nhập lại Google' : 'Sửa nhanh Gemini';
    repairLink.href = repair === 'reauthorize'
        ? '/settings?reconnect=1#diagnostics'
        : '/settings#diagnostics';
    popup.querySelector('.process-details-bar').style.width = percent;
    popup.classList.toggle('has-error', isError);
    popup.classList.toggle('is-complete', finished || stopped);

    const popupStop = popup.querySelector('.process-details-stop');
    const isActivelyRunning = Boolean(
        !isError
        && !finished
        && !stopped
        && (
            card.classList.contains('is-processing')
            || (stopButton && stopButton.style.display !== 'none')
        )
    );
    popupStop.hidden = !isActivelyRunning;
    const isStopDisabled = Boolean(stopping || stopButton?.disabled);
    popupStop.disabled = isStopDisabled;
    popupStop.innerHTML = isStopDisabled
        ? `${uiIcon('stop', 15)} Đang dừng…`
        : `${uiIcon('stop', 15)} Dừng xử lý`;

    const popupResume = popup.querySelector('.process-details-resume');
    if (popupResume) {
        popupResume.hidden = !(isError || stopped);
    }
}


function openProcessDetailsPopup(
    video,
    card
) {

    const popup = ensureProcessDetailsPopup();
    const liveCard = resolveLiveCard(video?.video_id, card);
    processingDetailsPopupCard = liveCard;
    processingDetailsPopupVideoId = String(video?.video_id || liveCard?.dataset?.videoId || '').trim() || null;

    popup.querySelector('#processDetailsTitle').textContent = (
        video.title
        || video.video_id
    );
    popup.querySelector('.process-details-source').textContent = (
        `${video.video_id} · ${liveCard.querySelector('.process-inline-label')?.textContent || 'Đang xử lý'}`
    );
    popup.hidden = false;
    syncProcessDetailsPopup(liveCard, {
        error: liveCard.classList.contains('has-process-error'),
        finished: liveCard.classList.contains('has-process-complete'),
        stopped: liveCard.classList.contains('has-process-stopped'),
    });
    popup.querySelector('.process-details-close').focus();
}


function _shortInlineLabel(label, state) {
    if (state === 'error') return 'Lỗi';
    if (state === 'complete') return 'Xong';
    const raw = String(label || '').trim();
    if (/nhận diện|lời thoại|whisper/i.test(raw)) return 'Nhận diện';
    if (/dịch|sub|phụ đề/i.test(raw)) return 'Dịch sub';
    if (/voice|giọng/i.test(raw)) return 'Tạo Voice';
    if (/ghép|render|xuất/i.test(raw)) return 'Đang ghép';
    if (/tải/i.test(raw)) return 'Đang tải';
    return raw.length > 10 ? raw.slice(0, 10) + '…' : (raw || 'Xử lý');
}

function updateInlineProcessStatus(
    card,
    percent,
    label,
    state = 'running'
) {

    const button = card.querySelector('.process-details-btn');
    if (!button) return;

    button.hidden = false;
    button.title = label || 'Xem tiến trình xử lý';
    button.querySelector('.process-inline-percent').textContent = percent;
    button.querySelector('.process-inline-label').textContent = _shortInlineLabel(label, state);
    button.classList.toggle('is-error', state === 'error');
    button.classList.toggle('is-complete', state === 'complete');
}


function processVideo(video, card, mode, config = {}) {
    const currentCard = document.querySelector(`[data-video-id="${CSS.escape(video.video_id)}"]`) || card;
    if (video.processing) {
        const channel = currentCard?.querySelector('.channel')?.value || video.active_channel || 'default';
        const activeKey = `${channel}:${video.video_id}:${video.active_mode || mode}`;
        const trulyRunning = activePollKeys.has(activeKey) && currentCard?.classList?.contains('is-processing');
        if (trulyRunning) return Promise.resolve();
        video.processing = false;
        video.active_mode = null;
    }
    // Downloading from the dialog can rebuild the cards underneath it.
    if (signal?.aborted || !currentCard.isConnected) return Promise.resolve();
    currentCard._lastProcessRetry = { video, mode, config };
    return runAction(`process:${video.video_id}`, () => performProcessVideo(video, currentCard, mode, config));
}

async function performProcessVideo(
    video,
    card,
    mode,
    config = {}
) {

    const channel = (
        card
        .querySelector(
            '.channel'
        )
        ?.value
        || 'default'
    );

    const subButton = (
        card
        .querySelector(
            '.sub-btn'
        )
    );

    const voiceButton = (
        card
        .querySelector(
            '.voice-btn'
        )
    );

    const progressWrap = (
        card
        .querySelector(
            '.progress-wrap'
        )
    );

    const progressBar = (
        card
        .querySelector(
            '.progress-bar'
        )
    );

    const progressText = (
        card
        .querySelector(
            '.progress-text'
        )
    );

    const progressStage = (
        card
        .querySelector(
            '.progress-stage'
        )
    );

    const stopButton = (
        card
        .querySelector(
            '.stop-process-btn'
        )
    );

    const logBox = (
        card
        .querySelector(
            '.log'
        )
    );

    const dynamicResults = (
        card
        .querySelector(
            '.dynamic-results'
        )
    );

    subButton.disabled =
        true;

    voiceButton.disabled =
        true;

    progressWrap.style.display =
        'none';

    card.classList.remove(
        'has-process-error',
        'has-process-complete',
        'has-process-stopped'
    );

    card.classList.add(
        'is-processing'
    );

    logBox.textContent =
        '';

    dynamicResults.innerHTML =
        '';

    renderCardResultRow(card, video);

    progressBar.style.width =
        '1%';

    progressText.textContent =
        '1%';

    progressStage.textContent =
        (
            mode === 'subtitle'
            ? 'Khởi động Vietsub'
            : 'Khởi động Voice'
        );

    card._activeJob = { videoId: video.video_id, channel, mode };
    card.dataset.activeChannel = channel;
    card.dataset.activeMode = mode;

    stopButton.style.display =
        'inline-grid';

    stopButton.disabled =
        false;

    updateInlineProcessStatus(
        card,
        '1%',
        mode === 'subtitle'
            ? 'Đang làm Vietsub'
            : 'Đang tạo Voice'
    );

    syncProcessDetailsPopup(
        card
    );

    try {

        // Check the local engine before making the single web billing request.
        const health = await window.reupEngineClient.json('/api/health');
        if (config.source_language && config.source_language !== 'auto' && !health.capabilities?.source_language) {
            throw new Error('Hãy cập nhật Local Engine để chọn ngôn ngữ lời thoại.');
        }
        if (config.transcript_source === 'video_subtitles' && !health.capabilities?.subtitle_ocr) {
            throw new Error('Hãy cập nhật Local Engine để lấy phụ đề trên video thành tệp SRT bằng OCR.');
        }
        if (config.subtitle_style && config.subtitle_style !== 'minimal' && !health.capabilities?.subtitle_styles) {
            throw new Error('Hãy cập nhật Local Engine để dùng phong cách phụ đề mới.');
        }
        if (config.output_format === 'srt' && !health.capabilities?.subtitle_srt_export) {
            throw new Error('Cần Local Engine hỗ trợ xuất riêng SRT. Hãy cập nhật Engine trước khi sử dụng.');
        }
        let billingToken = null;
        if (!health.capabilities?.billing_ledger) {
            throw new Error('Local Engine cần được cập nhật để dùng gói Free / Pro. Hãy cài bản ReupAI mới nhất.');
        }
        // The reserve endpoint checks account, plan and remaining quota atomically;
        // a separate /billing/me request here would add an unnecessary round trip.
        const reservation = await window.fetch('/api/billing/jobs/reserve', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'same-origin',
            body: JSON.stringify({ jobKey: crypto.randomUUID(), videoId: video.video_id, mode }),
        });
        const result = await reservation.json().catch(() => ({}));
        if (!reservation.ok) {
            logBox.textContent += `[billing] Không giữ được lượt xử lý (HTTP ${reservation.status}${result.code ? `, ${result.code}` : ''}) · API: ${reservation.url || new URL('/api/billing/jobs/reserve', window.location.origin).href}\n`;
            if (reservation.status === 401 || reservation.status === 403) {
                throw new Error(result.error || 'Phiên đăng nhập hoặc quyền tài khoản đã hết hạn. Hãy đăng nhập lại rồi thử lại.');
            }
            throw new Error(result.reason === 'trial_exhausted'
                ? (result.error || 'Bạn đã hết lượt xử lý. Mở Gói dịch vụ để nâng cấp Pro.')
                : result.error || 'Máy chủ chưa cấp được lượt xử lý. Vui lòng thử lại sau.');
        }
        billingToken = result.token;

        const response = (
            await window.reupEngineClient.request(
                '/api/process',
                {
                    method:
                        'POST',

                    headers: {
                        'Content-Type':
                            'application/json'
                    },

                    body:
                        JSON.stringify({
                            url:
                                video.url,

                            video_id:
                                video.video_id,

                            channel:
                                channel,

                            mode:
                                mode,

                            ...config,
                            ...(billingToken ? { billing_token: billingToken } : {}),
                        })
                }
            )
        );

        const data = (
            await response.json()
        );

        if (
            !response.ok
        ) {

            throw new Error(
                data.detail
                || (
                    'Không khởi động '
                    + 'được pipeline.'
                )
            );
        }

        video.processing =
            true;

        video.active_mode =
            mode;

        video.active_channel =
            channel;

        if (queuedVideoIds.delete(String(video.video_id)) || isQueueWorkspace) {
            window.addEventListener('reupai:queue-stop-batch', () => {
        void stopAllBatchProcessing();
    }, signal ? { signal } : undefined);

    if (isQueueWorkspace) {
                video.queue_status = 'manual_running';
            }
            const qBtn = card.querySelector('.queue-add-btn');
            if (qBtn) {
                qBtn.innerHTML = `${uiIcon('clock', 14)} + Hàng đợi`;
                qBtn.title = 'Đẩy video vào Hàng đợi xử lý';
            }
            const rmBtn = card.querySelector('.queue-remove-btn');
            if (rmBtn) rmBtn.remove();
            const badgeWrap = card.querySelector('.compact-badges');
            if (badgeWrap) badgeWrap.innerHTML = buildBadges(video);
            dispatchQueueUpdated({ showToast: false, removedVideoId: video.video_id });
        }

        saveUiState();

        await pollProcess(
            video,
            card,
            channel,
            mode
        );

    } catch (
        error
    ) {

        progressText.textContent =
            '0%';

        progressStage.textContent =
            (
                'Lỗi · '
                + error.message
            );

        progressBar.style.width =
            '0%';

        stopButton.style.display =
            'none';

        subButton.disabled =
            false;

        voiceButton.disabled =
            false;

        video.processing =
            false;

        card.classList.remove(
            'is-processing'
        );

        card.classList.add(
            'has-process-error'
        );

        updateInlineProcessStatus(
            card,
            'Lỗi',
            'Xem chi tiết lỗi',
            'error'
        );

        syncProcessDetailsPopup(
            card,
            {
                error: true,
                stage: progressStage.textContent,
                percent: '0%'
            }
        );
    }
}


function applyStoppedCardState(liveVideo, liveCard, percentText = null) {
    if (liveVideo) {
        liveVideo.processing = false;
        liveVideo.active_mode = null;
        liveVideo.active_channel = null;
    }
    if (!liveCard) return;
    delete liveCard._activeJob;
    delete liveCard.dataset.activeChannel;
    delete liveCard.dataset.activeMode;

    const pct = percentText || liveCard.querySelector('.progress-text')?.textContent || '0%';
    const stageEl = liveCard.querySelector('.progress-stage');
    if (stageEl) stageEl.textContent = 'Đã dừng';
    const stopBtn = liveCard.querySelector('.stop-process-btn');
    if (stopBtn) {
        stopBtn.style.display = 'none';
        stopBtn.disabled = false;
    }
    const subBtn = liveCard.querySelector('.sub-btn');
    if (subBtn) subBtn.disabled = false;
    const voiceBtn = liveCard.querySelector('.voice-btn');
    if (voiceBtn) voiceBtn.disabled = false;

    liveCard.classList.remove('is-processing');
    liveCard.classList.add('has-process-stopped');

    updateInlineProcessStatus(liveCard, pct, 'Đã dừng', 'complete');
    syncProcessDetailsPopup(liveCard, {
        stopped: true,
        percent: pct,
        stage: 'Đã dừng',
    });
}


async function stopVideoProcess(
    video,
    card
) {

    const liveCard = resolveLiveCard(video?.video_id, card);
    const vid = String(video?.video_id || liveCard?.dataset?.videoId || '').trim();
    if (!vid) {
        return;
    }
    const liveVideo = getVideoById(vid) || video || { video_id: vid };
    const activeJob = liveCard?._activeJob || card?._activeJob || null;

    const isLikelyRunning = Boolean(
        liveVideo?.processing
        || video?.processing
        || activeJob
        || liveCard?.classList?.contains('is-processing')
        || liveVideo?.queue_status === 'running'
        || (processingDetailsPopup && !processingDetailsPopup.hidden && processingDetailsPopupVideoId === vid)
    );
    if (!isLikelyRunning) {
        return;
    }

    const channel = (
        activeJob?.channel
        || liveCard?.dataset?.activeChannel
        || liveVideo?.active_channel
        || video?.active_channel
        || liveVideo?.channel_key
        || liveCard?.querySelector('.channel')?.value
        || 'default'
    );

    const rawMode = (
        activeJob?.mode
        || liveCard?.dataset?.activeMode
        || liveVideo?.active_mode
        || video?.active_mode
        || liveVideo?.queue_mode
        || 'auto'
    );
    const mode = (rawMode === 'subtitle' || rawMode === 'voiceover' || rawMode === 'both') ? rawMode : 'auto';

    const button = liveCard?.querySelector('.stop-process-btn') || null;
    const stage = liveCard?.querySelector('.progress-stage') || null;

    if (button) {
        button.disabled = true;
    }
    if (stage) {
        stage.textContent = 'Đang dừng...';
    }

    if (liveCard) {
        updateInlineProcessStatus(
            liveCard,
            liveCard.querySelector('.progress-text')?.textContent || '…',
            'Đang dừng...'
        );
        syncProcessDetailsPopup(
            liveCard,
            {
                stopping: true,
                stage: 'Đang dừng...'
            }
        );
    }

    try {
        const res = await apiJson(
            (
                `/api/process/${encodeURIComponent(vid)}/stop`
                + `?channel=${encodeURIComponent(channel)}`
                + `&mode=${encodeURIComponent(mode)}`
            ),
            {
                method: 'POST'
            }
        );

        if (isQueueWorkspace || liveVideo?.queue_status === 'running') {
            controlQueueFromCard('cancel', liveVideo?.queue_item_id || null, vid).catch(() => {});
        }

        if (res?.already_finished || res?.status === 'cancelled' || res?.status === 'stopped') {
            applyStoppedCardState(liveVideo, liveCard);
        }
    } catch (error) {
        const msg = String(error?.message || '');
        const isNotRunning = error?.status === 404 || /không tìm thấy tiến trình/i.test(msg);
        if (isNotRunning) {
            if (isQueueWorkspace || liveVideo?.queue_status === 'running') {
                controlQueueFromCard('cancel', liveVideo?.queue_item_id || null, vid).catch(() => {});
            }
            applyStoppedCardState(liveVideo, liveCard);
            return;
        }
        if (button) {
            button.disabled = false;
        }
        if (liveCard) {
            syncProcessDetailsPopup(liveCard, { stopping: false });
        }
        alert(msg || 'Không dừng được tiến trình xử lý.');
    }
}


async function pollProcess(
    video,
    card,
    channel,
    mode
) {

    let consecutivePollErrors = 0;

    while (true) {

        if (signal?.aborted) {
            return;
        }

        await new Promise(
            resolve =>
                setTimeout(
                    resolve,
                    1500
                )
        );

        if (signal?.aborted) {
            return;
        }

        const url = (
            `/api/process/${encodeURIComponent(video.video_id)}`
            + `?channel=${encodeURIComponent(channel)}`
            + `&mode=${encodeURIComponent(mode)}`
        );

        let response;
        let data;
        try {
            response = await window.reupEngineClient.request(url);
            data = await response.json();
            if (!response.ok) {
                throw new Error(data?.detail || 'Không đọc được tiến độ.');
            }
            consecutivePollErrors = 0;
        } catch (pollErr) {
            if (signal?.aborted || pollErr?.name === 'AbortError') {
                return;
            }
            consecutivePollErrors += 1;
            if (consecutivePollErrors <= 15) {
                continue;
            }
            throw pollErr;
        }

        const liveCard = resolveLiveCard(video.video_id, card);
        const liveVideo = getVideoById(video.video_id) || video;
        const subButton = liveCard?.querySelector('.sub-btn');
        const voiceButton = liveCard?.querySelector('.voice-btn');
        const progressBar = liveCard?.querySelector('.progress-bar');
        const progressText = liveCard?.querySelector('.progress-text');
        const progressStage = liveCard?.querySelector('.progress-stage');
        const stopButton = liveCard?.querySelector('.stop-process-btn');
        const logBox = liveCard?.querySelector('.log');
        const dynamicResults = liveCard?.querySelector('.dynamic-results');

        const percent = (
            Number(
                data.percent
                || 0
            )
        );

        if (liveCard) {
            liveCard._activeJob = { videoId: video.video_id, channel, mode };
            liveCard.dataset.activeChannel = channel;
            liveCard.dataset.activeMode = mode;
        }

        if (progressBar) progressBar.style.width = `${percent}%`;
        if (progressText) progressText.textContent = `${percent}%`;
        if (progressStage) {
            progressStage.textContent = (
                data.message
                || data.stage
                || 'Đang xử lý'
            );
        }

        if (liveCard) {
            updateInlineProcessStatus(
                liveCard,
                `${percent}%`,
                data.message
                || data.stage
                || 'Đang xử lý'
            );
        }

        if (
            logBox
            && data.log_tail
            && data.log_tail.length
        ) {

            logBox.textContent =
                data.log_tail.join(
                    '\n'
                );

            logBox.scrollTop =
                logBox.scrollHeight;
        }

        if (liveCard) {
            syncProcessDetailsPopup(
                liveCard
            );
        }

        if (
            data.status
            === 'completed'
        ) {
            window.dispatchEvent(new CustomEvent('reupai:billing-changed'));

            if (progressBar) progressBar.style.width = '100%';
            if (progressText) progressText.textContent = '100%';
            if (progressStage) progressStage.textContent = data.message || 'Hoàn tất';
            if (stopButton) stopButton.style.display = 'none';

            liveVideo.processing = false;
            liveVideo.active_mode = null;
            liveVideo.active_channel = null;

            if (
                mode
                === 'subtitle' && data.output_format !== 'srt'
            ) {
                liveVideo.has_subtitle_result = true;
            } else if (mode === 'voiceover') {
                liveVideo.has_voice_result = true;
            }

            if (data.output_format === 'srt') {
                liveVideo.has_srt_result = true;
            }
            if (dynamicResults) dynamicResults.innerHTML = '';

            if (liveCard) {
                delete liveCard._activeJob;
                delete liveCard.dataset.activeChannel;
                delete liveCard.dataset.activeMode;
                renderCardResultRow(liveCard, liveVideo);
                if (subButton) subButton.disabled = false;
                if (voiceButton) voiceButton.disabled = false;
                liveCard.classList.remove('is-processing');
                liveCard.classList.add('has-process-complete');

                updateInlineProcessStatus(
                    liveCard,
                    '100%',
                    'Đã hoàn tất',
                    'complete'
                );

                syncProcessDetailsPopup(
                    liveCard,
                    {
                        finished: true,
                        percent: '100%',
                        stage: progressStage?.textContent || 'Hoàn tất'
                    }
                );
            }

            window.addEventListener('reupai:queue-stop-batch', () => {
        void stopAllBatchProcessing();
    }, signal ? { signal } : undefined);

    if (isQueueWorkspace) {
                dispatchQueueUpdated({ showToast: false });
            }

            return;
        }

        if (
            data.status
            === 'stopping'
        ) {

            if (progressStage) progressStage.textContent = 'Đang dừng tiến trình...';
            if (stopButton) stopButton.disabled = true;

            if (liveCard) {
                updateInlineProcessStatus(
                    liveCard,
                    `${percent}%`,
                    'Đang dừng...'
                );

                syncProcessDetailsPopup(
                    liveCard,
                    {
                        stopping: true,
                        stage: 'Đang dừng...'
                    }
                );
            }

            continue;
        }

        if (
            data.status === 'cancelled'
            || data.status === 'stopped'
        ) {

            applyStoppedCardState(liveVideo, liveCard, `${percent}%`);
            window.addEventListener('reupai:queue-stop-batch', () => {
        void stopAllBatchProcessing();
    }, signal ? { signal } : undefined);

    if (isQueueWorkspace) {
                dispatchQueueUpdated({ showToast: false });
            }

            return;
        }


        if (
            data.status
            === 'failed'
        ) {

            if (progressStage) progressStage.textContent = `Lỗi · ${data.message || 'Pipeline thất bại.'}`;

            liveVideo.processing = false;
            liveVideo.active_mode = null;
            liveVideo.active_channel = null;
            liveVideo.db_status = 'failed';

            if (stopButton) stopButton.style.display = 'none';
            if (subButton) subButton.disabled = false;
            if (voiceButton) voiceButton.disabled = false;

            if (liveCard) {
                delete liveCard._activeJob;
                delete liveCard.dataset.activeChannel;
                delete liveCard.dataset.activeMode;
                liveCard.classList.remove('is-processing');
                liveCard.classList.add('has-process-error');

                updateInlineProcessStatus(
                    liveCard,
                    'Lỗi',
                    'Xem chi tiết lỗi',
                    'error'
                );

                syncProcessDetailsPopup(
                    liveCard,
                    {
                        error: true,
                        percent: `${percent}%`,
                        stage: data.message || 'Pipeline thất bại.'
                    }
                );
            }

            throw new Error(
                data.message
                || 'Pipeline thất bại.'
            );
        }
    }
}


async function openPlayer(
    video,
    mode,
    channel
) {

    const modal = (
        document
        .getElementById(
            'playerModal'
        )
    );

    const player = (
        document
        .getElementById(
            'player'
        )
    );

    let actions = modal.querySelector('.result-preview-actions');
    if (!actions) {
        const layout = document.createElement('div');
        layout.className = 'result-preview-layout';
        const stage = document.createElement('div');
        stage.className = 'result-preview-video';
        player.parentNode.insertBefore(layout, player);
        stage.appendChild(player);
        layout.appendChild(stage);
        actions = document.createElement('aside');
        actions.className = 'result-preview-actions';
        actions.innerHTML = `<small>THÀNH PHẨM CỦA BẠN</small><h3>Hoàn thiện &amp; đăng video</h3><p>Xem lại kết quả, tải về máy, chỉnh nội dung hoặc đưa video lên kênh đã liên kết.</p><div class="result-action-card"><strong class="result-card-title"><span class="result-card-icon">${uiIcon('download', 15)}</span>Tải video thành phẩm</strong><p>Lưu file video đã xử lý về thư mục Tải xuống trên máy.</p><a class="btn primary player-download-output" href="#">${uiIcon('download', 15)}Tải xuống</a></div><div class="result-action-card"><strong class="result-card-title"><span class="result-card-icon"><svg class="ui-icon" aria-hidden="true"><use href="#ui-edit"></use></svg></span>Chỉnh sửa thành phẩm</strong><p>Sửa lời thoại tiếng Việt, giọng đọc, vùng mờ và logo.</p><button type="button" class="btn secondary player-edit-output"><svg class="ui-icon" aria-hidden="true"><use href="#ui-edit"></use></svg>Chỉnh sửa</button></div><div class="result-action-card" style="border-color:rgba(239,68,68,0.42);background:linear-gradient(145deg,rgba(220,38,38,0.12),rgba(17,17,22,0.92));"><strong class="result-card-title"><span class="result-card-icon">✂️</span>Chỉnh sửa thủ công (Kiểu CapCut)</strong><p>Chưa ưng bản AI? Mở phòng dựng kéo thả timeline: cắt tách nhiều đoạn, chữ, màu sắc, làm mờ, logo &amp; nhạc nền.</p><button type="button" class="btn secondary player-capcut-output" style="border-color:rgba(239,68,68,0.55);color:#fecaca;">✂️ Mở chỉnh sửa kiểu CapCut</button></div><div class="result-action-card youtube-action-card"><strong class="result-card-title"><span class="result-card-icon"><span class="three-platform-icons" aria-hidden="true">${threePlatformSvgs(14)}</span></span>Đăng lên nền tảng liên kết</strong><p>Đăng lên YouTube, Facebook Page hoặc gửi bản nháp TikTok.</p><button type="button" class="btn primary player-publish-output"><span class="three-platform-icons" aria-hidden="true">${threePlatformSvgs(13)}</span>Đăng lên nền tảng liên kết</button></div>`;
        layout.appendChild(actions);
    }
    const output = { ...video, channel: channel || video.channel || 'default', mode };
    const playerDownloadBtn = actions.querySelector('.player-download-output');
    if (playerDownloadBtn) {
        const resultPath = `/api/result/${encodeURIComponent(video.video_id)}?channel=${encodeURIComponent(channel || 'default')}&mode=${encodeURIComponent(mode)}`;
        playerDownloadBtn.setAttribute('href', resultPath);
        playerDownloadBtn.setAttribute('download', `${String(video.title || video.video_id || 'reupai-video').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 80)}-${mode}.mp4`);
    }
    actions.querySelector('.player-edit-output').onclick = () => {
        closePlayer();
        window.dispatchEvent(new CustomEvent('reupai:edit-output', { detail: output }));
    };
    const capcutBtn = actions.querySelector('.player-capcut-output');
    if (capcutBtn) {
        capcutBtn.onclick = () => {
            closePlayer();
            window.dispatchEvent(new CustomEvent('reupai:open-capcut-editor', { detail: output }));
        };
    }
    const socialBtn = actions.querySelector('.player-social-output');
    if (socialBtn) {
        socialBtn.onclick = () => {
            closePlayer();
            window.dispatchEvent(new CustomEvent('reupai:social-output', { detail: output }));
        };
    }
    const publishBtn = actions.querySelector('.player-publish-output');
    if (publishBtn) {
        publishBtn.onclick = () => {
            closePlayer();
            window.dispatchEvent(new CustomEvent('reupai:publish-output', { detail: output }));
        };
    }

    const title = (
        document
        .getElementById(
            'playerTitle'
        )
    );

    title.textContent =
        (
            (
                mode
                === 'subtitle'
                ? 'Vietsub'
                : 'Vietsub + Voice'
            )
            + ' · '
            + (
                video.title
                || video.video_id
            )
        );

    player.crossOrigin = 'anonymous';
    player.src = await window.reupEngineClient.mediaUrl(
        `/api/stream/${encodeURIComponent(video.video_id)}`
        + `?channel=${encodeURIComponent(channel)}`
        + `&mode=${encodeURIComponent(mode)}`
        + `&v=${Date.now()}`
    );

    modal.classList.add(
        'open'
    );

    player.load();

    player.play()
    .catch(
        () => {}
    );
}


function closePlayer() {

    const modal = (
        document
        .getElementById(
            'playerModal'
        )
    );

    const player = (
        document
        .getElementById(
            'player'
        )
    );

    player.pause();

    player.removeAttribute(
        'src'
    );

    player.load();

    modal.classList.remove(
        'open'
    );
}


function closePlayerIfBackdrop(
    event
) {

    if (
        event.target.id
        === 'playerModal'
    ) {

        closePlayer();
    }
}


document.addEventListener(
    'keydown',
    event => {

        if (
            event.key
            === 'Escape'
        ) {

            closePlayer();
        }
    }
);



// =========================================================
// V13 - SAVED SOURCES / DIRECT LINK / FAVORITES / COLLECTIONS
// =========================================================

function videoLibraryPayload(
    video
) {

    return {
        video_id:
            String(
                video.video_id
                || ''
            ),

        platform:
            String(
                video.platform
                || detectPlatformClient(
                    video.url
                    || ''
                )
                || 'unknown'
            ),

        url:
            String(
                video.url
                || ''
            ),

        title:
            String(
                video.title
                || ''
            ),

        cover_url:
            String(
                video.cover_url
                || ''
            ),

        source_id:
            (
                video.source_id
                ?? null
            ),

        source_name:
            (
                video.source_name
                ?? null
            ),

        channel_key:
            String(
                video.channel_key
                || 'default'
            ),

        published_at:
            (
                video.published_at
                || null
            ),

        play_count:
            Number(
                video.play_count
                || 0
            ),

        like_count:
            Number(
                video.like_count
                || 0
            ),

        comment_count:
            Number(
                video.comment_count
                || 0
            ),

        share_count:
            Number(
                video.share_count
                || 0
            ),
    };
}


function detectPlatformClient(
    url
) {
    try {
        const parsed = new URL(prepareSourceInput(url));
        const host = parsed.hostname.toLowerCase();
        if (!['http:', 'https:'].includes(parsed.protocol) || !isPublicSourceHost(host)) {
            return 'unknown';
        }
        const matchHost = domains => domains.some(d => host === d || host.endsWith('.' + d));
        if (matchHost(['bilibili.com', 'b23.tv'])) return 'bilibili';
        if (matchHost(['douyin.com', 'iesdouyin.com'])) return 'douyin';
        if (matchHost(['youtube.com', 'youtu.be', 'youtube-nocookie.com'])) return 'youtube';
        if (matchHost(['tiktok.com', 'tiktokv.com'])) return 'tiktok';
        if (matchHost(['facebook.com', 'fb.com', 'fb.watch'])) return 'facebook';
        if (matchHost(['instagram.com', 'instagr.am'])) return 'instagram';
        if (matchHost(['x.com', 'twitter.com', 't.co'])) return 'twitter';
        if (matchHost(['xiaohongshu.com', 'xhslink.com'])) return 'xiaohongshu';
        if (matchHost(['vimeo.com'])) return 'vimeo';
        if (matchHost(['twitch.tv'])) return 'twitch';
        if (matchHost(['dailymotion.com', 'dai.ly'])) return 'dailymotion';
        return 'generic';
    } catch {
        return 'unknown';
    }
}


function isChannelSourceUrl(url, platform) {

    const value = prepareSourceInput(url).toLowerCase();

    if (platform === 'bilibili') {
        return /space\.bilibili\.com\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?\d+/.test(value)
            || /m\.bilibili\.com\/space\/\d+/.test(value)
            || /(?:^|\/\/)(?:[a-z0-9-]+\.)?b23\.tv\/[0-9a-z]+/.test(value);
    }

    if (platform === 'douyin') {
        return /douyin\.com\/user\//.test(value)
            || /(?:^|\/\/)v\.douyin\.com\/[0-9a-z]+/.test(value);
    }

    if (platform && platform !== 'unknown') {
        return !isDirectVideoInput(value);
    }

    return false;
}


async function apiJson(
    url,
    options = {}
) {

    const response = await window.reupEngineClient.request(url, options);

    let data = {};

    try {

        data = (
            await response.json()
        );

    } catch {

        data = {};
    }

    if (!response.ok) {

        const err = new Error(
            data.detail
            || (
                'HTTP '
                + response.status
            )
        );
        err.status = response.status;
        err.response = data;
        throw err;
    }

    return data;
}


function injectV13Styles() {

    if (
        document.getElementById(
            'v13Styles'
        )
    ) {
        return;
    }

    const style = (
        document.createElement(
            'style'
        )
    );

    style.id =
        'v13Styles';

    style.textContent = `
        :root {
            --ui-bg: #0b101a;
            --ui-panel: #111827;
            --ui-panel-2: #151d2c;
            --ui-panel-3: #1b2435;
            --ui-border: #263247;
            --ui-border-soft: rgba(148, 163, 184, .14);
            --ui-text: #f8fafc;
            --ui-muted: #94a3b8;
            --ui-muted-2: #64748b;
            --ui-accent: #e4e4e7;
            --ui-accent-hover: #ffffff;
            --ui-success: #1fb981;
            --ui-danger: #ef6461;
            --ui-radius: 14px;
            --ui-radius-sm: 10px;
            --ui-shadow: 0 14px 38px rgba(0, 0, 0, .28);
        }

        /* =====================================================
           GLOBAL CLEANUP
           ===================================================== */

        #v13Manager *,
        #batchBar *,
        .compact-video-card * {
            box-sizing: border-box;
        }

        input[type="checkbox"] {
            accent-color: var(--ui-accent);
        }

        .source-bar,
        .control-bar {
            gap: 8px !important;
        }

        .source-bar input,
        .control-bar input,
        .control-bar select {
            min-height: 42px !important;
            border-radius: 10px !important;
            border-color: var(--ui-border) !important;
            background: #0f1624 !important;
            box-shadow: none !important;
        }

        .source-bar input:focus,
        .control-bar input:focus,
        .control-bar select:focus {
            border-color: rgba(255, 255, 255, .42) !important;
            box-shadow: none !important;
        }

        .source-bar button,
        .control-bar button,
        .toolbar button {
            min-height: 40px !important;
            border-radius: 10px !important;
            box-shadow: none !important;
        }

        .toolbar {
            gap: 6px !important;
            margin-top: 2px !important;
            margin-bottom: 8px !important;
        }

        .toolbar button {
            padding: 8px 12px !important;
            background: #182132 !important;
            border: 1px solid var(--ui-border) !important;
            color: #dce5f4 !important;
            font-size: 12px !important;
        }

        .toolbar button:hover {
            background: #202b40 !important;
            border-color: #36445e !important;
        }

        .info-line {
            font-size: 12px !important;
            color: var(--ui-muted) !important;
        }

        /* Turn the video area into a spacious 2-column admin grid. */
        #videos.grid {
            display: grid !important;
            grid-template-columns: repeat(2, minmax(0, 1fr)) !important;
            gap: 12px !important;
            align-items: stretch !important;
        }

        /* =====================================================
           TOP TOOLBAR
           ===================================================== */

        .v13-manager {
            margin: 0 0 14px 0;
            padding: 9px 10px;
            border: 1px solid var(--ui-border-soft);
            border-radius: var(--ui-radius);
            background:
                linear-gradient(
                    180deg,
                    rgba(255, 255, 255, .018),
                    rgba(255, 255, 255, 0)
                ),
                var(--ui-panel);
            box-shadow: 0 8px 22px rgba(0, 0, 0, .12);
        }

        .v13-toolbar {
            display: flex;
            align-items: center;
            gap: 7px;
            flex-wrap: wrap;
        }

        .v13-toolbar-main {
            display: flex;
            align-items: center;
            gap: 7px;
            flex: 1 1 500px;
            min-width: 0;
        }

        .v13-toolbar-main select,
        #savedSourceSelect {
            flex: 1 1 260px;
            min-width: 220px;
            max-width: 420px;
            height: 38px !important;
            min-height: 38px !important;
            padding: 0 36px 0 12px !important;
            border: 1px solid var(--ui-border) !important;
            border-radius: 10px !important;
            background: #0e1522 !important;
            color: var(--ui-text) !important;
            font-size: 12.5px !important;
            outline: none;
        }

        #savedSourceSelect:focus {
            border-color: rgba(255, 255, 255, .42) !important;
            box-shadow: none !important;
        }

        #openSavedSource,
        #selectVisibleBtn,
        #seriesQuickBtn {
            height: 38px !important;
            min-height: 38px !important;
            padding: 0 12px !important;
            border: 1px solid var(--ui-border) !important;
            border-radius: 10px !important;
            background: #182132 !important;
            color: #e7edf8 !important;
            font-size: 12px !important;
            font-weight: 700 !important;
        }

        #openSavedSource:hover,
        #selectVisibleBtn:hover,
        #seriesQuickBtn:hover {
            background: #202b40 !important;
            border-color: #3a4964 !important;
        }

        #seriesQuickBtn {
            gap: 6px;
        }

        #seriesQuickBtn strong {
            min-width: 18px;
            padding: 2px 5px;
            border-radius: 999px;
            background: rgba(124, 108, 255, .18);
            color: #c7c0ff;
            font-size: 10px;
            line-height: 1.1;
        }

        .v13-view-label {
            display: inline-flex;
            align-items: center;
            height: 30px;
            padding: 0 10px;
            border-radius: 999px;
            border: 1px solid rgba(148, 163, 184, .12);
            background: rgba(148, 163, 184, .06);
            color: var(--ui-muted);
            font-size: 11px;
            font-weight: 650;
            white-space: nowrap;
        }

        /* =====================================================
           POPOVERS / DROPDOWNS
           ===================================================== */

        .compact-popover {
            position: relative;
        }

        .compact-popover > summary {
            list-style: none;
            display: inline-flex !important;
            align-items: center;
            justify-content: center;
            height: 38px;
            min-height: 38px;
            padding: 0 11px !important;
            border: 1px solid var(--ui-border) !important;
            border-radius: 10px !important;
            background: #182132 !important;
            color: #e7edf8 !important;
            font-size: 12px !important;
            font-weight: 700 !important;
            line-height: 1;
            cursor: pointer;
            user-select: none;
            white-space: nowrap;
            transition:
                background .15s ease,
                border-color .15s ease,
                transform .15s ease;
        }

        .compact-popover > summary:hover {
            background: #202b40 !important;
            border-color: #3a4964 !important;
        }

        .compact-popover[open] > summary {
            border-color: rgba(124, 108, 255, .7) !important;
            background: rgba(124, 108, 255, .13) !important;
        }

        .compact-popover > summary::-webkit-details-marker {
            display: none;
        }

        .compact-popover-panel {
            position: absolute;
            top: calc(100% + 8px);
            right: 0;
            z-index: 100;
            width: min(420px, calc(100vw - 36px));
            padding: 13px;
            border: 1px solid var(--ui-border);
            border-radius: 14px;
            background: #111827 !important;
            color: var(--ui-text) !important;
            box-shadow: var(--ui-shadow);
        }

        .compact-popover-panel.left {
            left: 0;
            right: auto;
        }

        .compact-popover-title {
            margin-bottom: 9px;
            color: #eef2ff;
            font-size: 12.5px;
            font-weight: 800;
        }

        .compact-row {
            display: flex;
            align-items: center;
            gap: 7px;
            margin-top: 8px;
            flex-wrap: wrap;
        }

        .compact-row:first-of-type {
            margin-top: 0;
        }

        .compact-row input,
        .compact-row select {
            flex: 1 1 150px;
            min-width: 0;
            min-height: 39px !important;
            height: 39px !important;
            border: 1px solid var(--ui-border) !important;
            border-radius: 9px !important;
            background: #0e1522 !important;
            color: var(--ui-text) !important;
            font-size: 12px !important;
        }

        .compact-row button {
            min-height: 38px !important;
            padding: 0 11px !important;
            border: 1px solid var(--ui-border) !important;
            border-radius: 9px !important;
            background: #1a2435 !important;
            color: #e7edf8 !important;
            font-size: 12px !important;
        }

        .compact-row button:hover {
            background: #222f45 !important;
        }

        .compact-help {
            margin-top: 9px;
            color: var(--ui-muted-2);
            font-size: 11px;
            line-height: 1.45;
        }

        /* =====================================================
           VIDEO CARD
           ===================================================== */

        .compact-video-card {
            position: relative;
            display: grid !important;
            grid-template-columns: 22px 156px minmax(0, 1fr);
            align-items: center;
            gap: 11px;
            min-height: 128px;
            padding: 11px !important;
            overflow: visible !important;
            border: 1px solid #243047 !important;
            border-radius: 14px !important;
            background:
                linear-gradient(
                    145deg,
                    rgba(255,255,255,.014),
                    rgba(255,255,255,0)
                ),
                #101725 !important;
            box-shadow: none !important;
            transition:
                transform .16s ease,
                border-color .16s ease,
                background .16s ease;
        }

        .compact-video-card:hover {
            transform: translateY(-1px);
            border-color: #34445f !important;
            background:
                linear-gradient(
                    145deg,
                    rgba(255,255,255,.025),
                    rgba(255,255,255,0)
                ),
                #121a29 !important;
        }

        .compact-video-card .compact-cover {
            width: 156px !important;
            height: 102px !important;
            min-height: 102px !important;
            aspect-ratio: auto !important;
            align-self: center;
            overflow: hidden;
            border: 1px solid rgba(148, 163, 184, .12);
            border-radius: 10px !important;
            background: #080d15;
        }

        .compact-video-card .compact-cover img {
            width: 100%;
            height: 100%;
            object-fit: cover;
            transition: transform .22s ease;
        }

        .compact-video-card:hover .compact-cover img {
            transform: scale(1.018);
        }

        .compact-video-card .compact-content {
            min-width: 0;
            padding: 0 !important;
            display: flex;
            flex-direction: column;
            justify-content: center;
        }

        .compact-head {
            display: flex;
            align-items: flex-start;
            gap: 8px;
            min-width: 0;
        }

        .compact-title-wrap {
            flex: 1;
            min-width: 0;
        }

        .compact-title {
            margin: 0 !important;
            color: #f8fafc !important;
            font-size: 14px !important;
            font-weight: 760 !important;
            line-height: 1.38;
            letter-spacing: -.01em;
            display: -webkit-box;
            -webkit-line-clamp: 2;
            -webkit-box-orient: vertical;
            overflow: hidden;
        }

        .compact-meta {
            margin-top: 4px;
            color: #708096 !important;
            font-size: 10.5px !important;
            line-height: 1.3;
        }

        .compact-meta .media-facts {
            display: inline-flex;
            align-items: center;
            gap: 8px;
            flex: 0 0 auto;
            min-height: 20px;
            margin-left: 3px;
            padding: 2px 7px;
            border: 1px solid #293b56;
            border-radius: 999px;
            background: #142035;
            white-space: nowrap;
        }

        .compact-meta .media-inline {
            display: inline-flex;
            align-items: center;
            gap: 4px;
            color: #9ba9bc;
            font-size: inherit;
            font-weight: 700;
            line-height: 1;
        }

        .compact-meta .media-inline .ui-icon {
            width: 12px;
            height: 12px;
            color: #91a2ba;
        }

        .compact-meta .source-video-id {
            color: #8392a8;
            font-variant-numeric: tabular-nums;
        }

        .compact-meta .meta-divider {
            color: #465774;
        }

        .compact-badges {
            display: flex;
            gap: 5px;
            flex-wrap: wrap;
            min-height: 20px;
            margin-top: 7px !important;
        }

        .compact-badges .badge {
            padding: 4px 7px !important;
            border: 1px solid rgba(148, 163, 184, .10) !important;
            border-radius: 999px !important;
            background: rgba(148, 163, 184, .08) !important;
            color: #aebbd0 !important;
            font-size: 9.5px !important;
            font-weight: 700 !important;
            line-height: 1 !important;
        }

        .compact-badges .badge.ok {
            color: #71dfb2 !important;
            background: rgba(31, 185, 129, .08) !important;
            border-color: rgba(31, 185, 129, .14) !important;
        }

        .compact-badges .badge.processing {
            color: #b6adff !important;
            background: rgba(124, 108, 255, .09) !important;
            border-color: rgba(124, 108, 255, .18) !important;
        }

        .compact-badges .badge.fail {
            color: #ff9a98 !important;
            background: rgba(239, 100, 97, .08) !important;
            border-color: rgba(239, 100, 97, .14) !important;
        }

        .compact-badges .badge.series {
            max-width: 240px;
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
        }

        .compact-actions {
            display: flex;
            align-items: center;
            gap: 6px;
            margin-top: 8px;
            flex-wrap: wrap;
        }

        .compact-actions button,
        .compact-actions .more-menu > summary {
            height: 31px !important;
            min-height: 31px !important;
            padding: 0 10px !important;
            border-radius: 8px !important;
            font-size: 11px !important;
            font-weight: 750 !important;
            line-height: 1 !important;
            box-shadow: none !important;
        }

        .compact-actions .sub-btn {
            min-width: 72px;
            border: 1px solid transparent !important;
            background: var(--ui-accent) !important;
            color: #fff !important;
        }

        .compact-actions .sub-btn:hover {
            background: var(--ui-accent-hover) !important;
        }

        .compact-actions .voice-btn {
            min-width: 66px;
            border: 1px solid #344057 !important;
            background: #1b2536 !important;
            color: #eef2f7 !important;
        }

        .compact-actions .voice-btn:hover {
            background: #263249 !important;
        }

        .mini-result {
            min-width: auto !important;
            border: 1px solid rgba(31, 185, 129, .22) !important;
            background: rgba(31, 185, 129, .08) !important;
            color: #79dfb6 !important;
        }

        .icon-button {
            width: 31px;
            height: 31px;
            min-width: 31px;
            padding: 0 !important;
            display: inline-grid;
            place-items: center;
            border: 1px solid #2b374d !important;
            border-radius: 50% !important;
            background: #151e2d !important;
            color: #9aa8bc !important;
            font-size: 17px !important;
            line-height: 1;
            box-shadow: none !important;
        }

        .icon-button:hover {
            border-color: #495978 !important;
            color: #f1f5f9 !important;
            background: #1d283b !important;
        }

        .favorite-btn.is-favorite {
            border-color: rgba(124, 108, 255, .35) !important;
            background: rgba(124, 108, 255, .11) !important;
            color: #9b90ff !important;
        }

        .select-box {
            align-self: start;
            display: grid;
            place-items: center;
            width: 22px;
            height: 28px;
            margin-top: 0;
            cursor: pointer;
        }

        .select-box input {
            width: 15px;
            height: 15px;
            cursor: pointer;
        }

        /* =====================================================
           MORE MENU
           ===================================================== */

        .more-menu {
            position: relative;
        }

        .more-menu > summary {
            list-style: none;
            min-width: 34px !important;
            display: inline-grid !important;
            place-items: center;
            border: 1px solid #2e3a50 !important;
            background: #172031 !important;
            color: #98a7bc !important;
            cursor: pointer;
            user-select: none;
            letter-spacing: 1px;
        }

        .more-menu > summary:hover,
        .more-menu[open] > summary {
            color: #eef2ff !important;
            background: #222d41 !important;
            border-color: #43526d !important;
        }

        .more-menu > summary::-webkit-details-marker {
            display: none;
        }

        .more-menu-panel {
            position: absolute;
            right: 0;
            top: calc(100% + 6px);
            bottom: auto;
            z-index: 120;
            width: 220px;
            padding: 7px;
            border: 1px solid var(--ui-border);
            border-radius: 11px;
            background: #111827 !important;
            color: var(--ui-text) !important;
            box-shadow: var(--ui-shadow);
        }

        .menu-action {
            width: 100%;
            min-height: 34px !important;
            display: block;
            margin: 0 !important;
            padding: 0 9px !important;
            border: 0 !important;
            border-radius: 7px !important;
            background: transparent !important;
            color: #dce5f1 !important;
            text-align: left;
            font-size: 11px !important;
        }

        .menu-action:hover {
            background: #1d2739 !important;
        }

        .menu-divider {
            height: 1px;
            margin: 6px 3px;
            background: rgba(148, 163, 184, .12);
        }

        .menu-channel-label {
            display: block;
            padding: 5px 4px 3px;
            color: var(--ui-muted);
            font-size: 10.5px;
        }

        .menu-channel-label select {
            width: 100%;
            min-height: 34px !important;
            height: 34px !important;
            margin-top: 5px;
            border: 1px solid var(--ui-border) !important;
            border-radius: 8px !important;
            background: #0e1522 !important;
            color: #e5edf8 !important;
            font-size: 11px !important;
        }

        .compact-video-card .channel-row,
        .compact-video-card .ai-actions,
        .compact-video-card > .actions {
            display: none !important;
        }

        .compact-video-card .progress-wrap {
            margin-top: 8px !important;
            padding: 8px !important;
            border-radius: 9px !important;
            background: rgba(148, 163, 184, .045) !important;
        }

        .compact-video-card .progress {
            height: 5px !important;
            border-radius: 999px !important;
            overflow: hidden;
            background: #202a3a !important;
        }

        .compact-video-card .progress-bar {
            border-radius: 999px !important;
            background: var(--ui-accent) !important;
        }

        .compact-video-card .progress-text {
            margin-top: 5px;
            color: var(--ui-muted) !important;
            font-size: 10.5px !important;
        }

        .compact-video-card .log {
            max-height: 90px !important;
            margin-top: 5px;
            color: #8190a6 !important;
            font-size: 9.8px !important;
        }

        /* =====================================================
           BATCH BAR
           ===================================================== */

        .batch-bar {
            position: fixed;
            left: 50%;
            bottom: 20px;
            transform: translateX(-50%);
            z-index: 140;
            display: none;
            align-items: center;
            gap: 6px;
            width: max-content;
            max-width: calc(100vw - 32px);
            padding: 7px;
            border: 1px solid #334159;
            border-radius: 13px;
            background: #111827 !important;
            color: #f8fafc !important;
            box-shadow: 0 18px 50px rgba(0, 0, 0, .42);
            backdrop-filter: blur(12px);
        }

        .batch-bar.open {
            display: flex;
        }

        .batch-count {
            min-width: 78px;
            padding: 0 6px;
            color: #dce5f2;
            font-size: 11.5px;
            font-weight: 800;
            white-space: nowrap;
        }

        .batch-progress {
            display: none;
            max-width: 180px;
            overflow: hidden;
            color: var(--ui-muted);
            font-size: 10.5px;
            text-overflow: ellipsis;
            white-space: nowrap;
        }

        .batch-bar.running .batch-progress {
            display: inline-block;
        }

        .batch-bar button {
            height: 32px !important;
            min-height: 32px !important;
            padding: 0 10px !important;
            border: 1px solid #334159 !important;
            border-radius: 8px !important;
            background: #1a2435 !important;
            color: #e8eef8 !important;
            font-size: 11px !important;
            font-weight: 750 !important;
            white-space: nowrap;
            box-shadow: none !important;
        }

        .batch-bar #batchSubtitle {
            border-color: transparent !important;
            background: var(--ui-accent) !important;
            color: white !important;
        }

        .batch-bar #batchVoice {
            background: #222d41 !important;
        }

        .batch-bar button:hover {
            background: #27354c !important;
        }

        .batch-bar #batchSubtitle:hover {
            background: var(--ui-accent-hover) !important;
        }

        .batch-bar.running .batch-action {
            pointer-events: none;
            opacity: .52;
        }

        .batch-bar #batchStop {
            display: none;
            border-color: rgba(239, 68, 68, .58) !important;
            background: rgba(220, 38, 38, .24) !important;
            color: #fecaca !important;
        }

        .batch-bar.running #batchStop {
            display: inline-flex;
            align-items: center;
            gap: 5px;
            pointer-events: auto;
            opacity: 1;
        }

        .batch-bar #batchStop:hover {
            background: rgba(220, 38, 38, .38) !important;
        }

        /* =====================================================
           RESPONSIVE
           ===================================================== */

        @media (max-width: 1180px) {
            #videos.grid {
                grid-template-columns: 1fr !important;
            }
        }

        @media (max-width: 760px) {

            .v13-toolbar-main {
                flex: 1 1 100%;
            }

            .v13-toolbar-main select,
            #savedSourceSelect {
                min-width: 0;
                max-width: none;
                flex: 1;
            }

            .v13-view-label {
                display: none;
            }

            .compact-video-card {
                grid-template-columns: 20px 104px minmax(0, 1fr);
                gap: 8px;
                min-height: 104px;
                padding: 9px !important;
            }

            .compact-video-card .compact-cover {
                width: 104px !important;
                height: 76px !important;
                min-height: 76px !important;
            }

            .compact-meta {
                display: none;
            }

            .compact-badges .badge.series {
                max-width: 150px;
            }

            .compact-actions {
                margin-top: 6px;
            }

            .compact-actions button,
            .compact-actions .more-menu > summary {
                height: 29px !important;
                min-height: 29px !important;
                padding: 0 8px !important;
            }

            .compact-popover-panel {
                position: fixed;
                left: 12px !important;
                right: 12px !important;
                top: 72px;
                width: auto;
                max-height: calc(100vh - 96px);
                overflow: auto;
            }

            .batch-bar {
                left: 10px;
                right: 10px;
                bottom: 10px;
                transform: none;
                overflow-x: auto;
                justify-content: flex-start;
            }
        }
    `;

    document.head.appendChild(
        style
    );
}


    const polish = (
        document.createElement(
            'style'
        )
    );

    polish.id =
        'v133Polish';

    polish.textContent = `
        :root {
            --v133-bg: #0d1420;
            --v133-panel: #121b2a;
            --v133-panel-2: #172234;
            --v133-line: #26344a;
            --v133-text: #f4f7fb;
            --v133-muted: #8291a8;
            --v133-accent: #f4f4f5;
            --v133-danger: #ff6b6b;
        }

        #videos.grid {
            grid-template-columns: repeat(2, minmax(0, 1fr)) !important;
            gap: 14px !important;
        }

        .v13-manager {
            padding: 8px 10px !important;
            background: #101826 !important;
            border: 1px solid #202e43 !important;
            box-shadow: none !important;
        }

        .v13-toolbar {
            gap: 8px !important;
        }

        .source-quick-switch {
            display: flex;
            align-items: center;
            gap: 7px;
            flex: 1 1 440px;
            min-width: 320px;
        }

        #savedSourceSelect {
            flex: 1 1 auto !important;
            max-width: 420px !important;
            height: 38px !important;
            color: var(--v133-text) !important;
            background: #0d1420 !important;
            border: 1px solid var(--v133-line) !important;
            border-radius: 10px !important;
        }

        .toolbar-button,
        .panel-primary,
        .toolbar-icon-button,
        .danger-icon-button {
            display: inline-flex !important;
            align-items: center;
            justify-content: center;
            gap: 7px;
            min-height: 38px !important;
            border-radius: 9px !important;
            font-size: 12px !important;
            font-weight: 700 !important;
            line-height: 1 !important;
            box-shadow: none !important;
        }

        [hidden],
        .danger-icon-button[hidden],
        #sourceSeriesDrawer [hidden] {
            display: none !important;
        }

        .toolbar-button,
        .toolbar-icon-button {
            border: 1px solid var(--v133-line) !important;
            background: #172234 !important;
            color: #dce5f2 !important;
        }

        .toolbar-button:hover,
        .toolbar-icon-button:hover {
            background: #202d42 !important;
            border-color: #3a4b68 !important;
        }

        .panel-primary {
            border: 1px solid transparent !important;
            background: var(--v133-accent) !important;
            color: white !important;
        }

        .danger-icon-button {
            width: 38px;
            min-width: 38px;
            padding: 0 !important;
            border: 1px solid rgba(255,107,107,.22) !important;
            background: rgba(255,107,107,.08) !important;
            color: #ff8a8a !important;
        }

        .toolbar-icon-button {
            width: 38px;
            min-width: 38px;
            padding: 0 !important;
        }

        .toolbar-separator {
            width: 1px;
            height: 24px;
            background: #28364b;
        }

        .compact-popover-panel {
            background: #111a28 !important;
            border-color: #2a3950 !important;
            box-shadow: 0 20px 60px rgba(0,0,0,.38) !important;
        }

        .panel-heading {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 12px;
            margin-bottom: 10px;
        }

        .panel-title {
            color: #f3f6fa;
            font-size: 13px;
            font-weight: 800;
        }

        .panel-subtitle {
            margin-top: 3px;
            color: #6f7f96;
            font-size: 10.5px;
        }

        .panel-divider {
            height: 1px;
            margin: 12px 0;
            background: rgba(148,163,184,.12);
        }

        .source-manage-actions {
            justify-content: flex-end;
        }

        .library-shortcut-row {
            display: flex;
        }

        .library-shortcut {
            display: inline-flex !important;
            align-items: center;
            gap: 8px;
            min-height: 38px !important;
            padding: 0 12px !important;
            border: 1px solid #2b3950 !important;
            border-radius: 9px !important;
            background: #172234 !important;
            color: #dce5f2 !important;
        }

        .compact-video-card {
            grid-template-columns: 30px 164px minmax(0,1fr) !important;
            gap: 13px !important;
            min-height: 146px !important;
            padding: 13px !important;
            border-color: #26344a !important;
            background: #111a28 !important;
        }

        .compact-video-card .compact-cover {
            width: 164px !important;
            height: 112px !important;
            min-height: 112px !important;
        }

        .select-control {
            align-self: start;
            width: 30px;
            height: 34px;
            display: grid;
            place-items: center;
            cursor: pointer;
        }

        .select-control input {
            position: absolute;
            opacity: 0;
            pointer-events: none;
        }

        .select-visual {
            width: 20px;
            height: 20px;
            border-radius: 6px;
            border: 1.5px solid #4b5c78;
            background: #0e1623;
            position: relative;
            transition: .15s ease;
        }

        .select-control input:checked + .select-visual {
            background: #f4f4f5;
            border-color: #ffffff;
            box-shadow: none;
        }

        .select-control input:checked + .select-visual::after {
            content: "";
            position: absolute;
            left: 6px;
            top: 2px;
            width: 5px;
            height: 10px;
            border: solid #09090b;
            border-width: 0 2px 2px 0;
            transform: rotate(45deg);
        }

        .card-header-row {
            display: flex;
            align-items: flex-start;
            gap: 10px;
        }

        .modern-icon-btn {
            width: 36px !important;
            height: 36px !important;
            min-width: 36px !important;
            padding: 0 !important;
            display: inline-grid !important;
            place-items: center;
            border-radius: 10px !important;
            border: 1px solid #2b3a52 !important;
            background: #141f30 !important;
            color: #8090a8 !important;
            box-shadow: none !important;
        }

        .favorite-btn {
            color: #8a99ae !important;
        }

        .favorite-btn.is-favorite {
            color: #ffffff !important;
            background: rgba(255,255,255,.12) !important;
            border-color: rgba(255,255,255,.32) !important;
        }

        .favorite-btn.is-favorite svg {
            fill: currentColor;
        }

        .card-action-row {
            display: flex;
            align-items: center;
            gap: 7px;
            margin-top: 9px;
        }

        .action-primary,
        .action-secondary,
        .action-danger {
            min-height: 34px !important;
            padding: 0 13px !important;
            border-radius: 9px !important;
            font-size: 11.5px !important;
            font-weight: 750 !important;
            box-shadow: none !important;
        }

        .action-primary {
            background: var(--v133-accent) !important;
            color: white !important;
            border: 1px solid transparent !important;
        }

        .action-secondary {
            background: #172234 !important;
            color: #ecf1f7 !important;
            border: 1px solid #304058 !important;
        }

        .action-danger {
            background: rgba(220, 38, 38, .22) !important;
            color: #fecaca !important;
            border: 1px solid rgba(239, 68, 68, .55) !important;
            display: inline-flex !important;
            align-items: center;
            gap: 5px;
        }

        .result-chip-group {
            display: inline-flex;
            gap: 5px;
        }

        .result-chip {
            min-height: 30px;
            padding: 0 8px;
            border: 1px solid rgba(52,211,153,.2);
            border-radius: 8px;
            background: rgba(52,211,153,.07);
            color: #6ee7b7;
            font-size: 9.5px;
            font-weight: 800;
        }

        .more-trigger {
            width: 34px !important;
            min-width: 34px !important;
            height: 34px !important;
            display: inline-flex !important;
            align-items: center;
            justify-content: center;
            gap: 3px;
            padding: 0 !important;
        }

        .more-trigger span {
            width: 3px;
            height: 3px;
            border-radius: 50%;
            background: currentColor;
        }

        .more-menu-panel {
            width: 250px !important;
            padding: 8px !important;
        }

        .menu-action {
            display: flex !important;
            align-items: center;
            gap: 9px;
            min-height: 36px !important;
        }

        .menu-section {
            padding: 8px 5px 3px;
            border-top: 1px solid rgba(148,163,184,.10);
            margin-top: 5px;
        }

        .menu-section-title {
            margin-bottom: 6px;
            color: #74849a;
            font-size: 10px;
            font-weight: 700;
            text-transform: uppercase;
            letter-spacing: .06em;
        }

        .menu-section select,
        .card-collection-select {
            width: 100%;
            height: 34px !important;
            min-height: 34px !important;
            border: 1px solid #2b3950 !important;
            border-radius: 8px !important;
            background: #0d1521 !important;
            color: #dbe4ef !important;
            font-size: 11px !important;
        }

        .collection-inline {
            display: grid;
            grid-template-columns: minmax(0,1fr) 36px;
            gap: 6px;
        }

        .collection-inline-add {
            width: 36px !important;
            height: 34px !important;
            min-width: 36px !important;
        }

        .progress-wrap {
            margin-top: 10px !important;
            padding: 9px 10px !important;
            border: 1px solid rgba(148,163,184,.10) !important;
            border-radius: 10px !important;
            background: #0d1521 !important;
        }

        .progress-head {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 10px;
            margin-bottom: 7px;
        }

        .progress-copy {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 10px;
            min-width: 0;
            flex: 1;
        }

        .progress-stage {
            color: #aab7c9;
            font-size: 10.5px;
            overflow: hidden;
            white-space: nowrap;
            text-overflow: ellipsis;
        }

        .progress-text {
            margin: 0 !important;
            color: #8291a8 !important;
            font-size: 10.5px !important;
            white-space: nowrap;
        }

        .stop-process-btn {
            display: none !important;
            width: 30px !important;
            height: 30px !important;
            min-width: 30px !important;
            border-color: rgba(255,107,107,.25) !important;
            background: rgba(255,107,107,.08) !important;
            color: #ff8585 !important;
        }

        .progress-wrap[style*="display: block"] .stop-process-btn {
            display: inline-grid !important;
        }

        .progress {
            height: 5px !important;
            margin: 0 !important;
        }

        .progress-footer {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 8px;
            margin-top: 7px;
        }

        .process-details {
            min-width: 0;
            flex: 1;
        }

        .process-details > summary {
            list-style: none;
            width: max-content;
            color: #65758d;
            font-size: 10px;
            cursor: pointer;
            user-select: none;
        }

        .process-details > summary::-webkit-details-marker {
            display: none;
        }

        .process-details[open] > summary {
            color: #9a8cff;
        }

        .process-details .log {
            max-height: 120px !important;
            margin: 8px 0 0 !important;
            padding: 8px !important;
            border-radius: 8px;
            background: #09101a !important;
            color: #8292aa !important;
            font-size: 9.5px !important;
            white-space: pre-wrap;
            overflow: auto;
        }

        .dynamic-results {
            display: flex;
            gap: 6px;
            flex-wrap: wrap;
            justify-content: flex-end;
        }

        .dynamic-results button,
        .dynamic-results a {
            min-height: 30px !important;
            padding: 0 9px !important;
            border-radius: 8px !important;
            font-size: 10px !important;
        }

        .batch-bar {
            gap: 5px !important;
            padding: 6px !important;
            border-radius: 12px !important;
            background: #111a28 !important;
            border-color: #2c3b53 !important;
        }

        .batch-count {
            padding: 0 8px !important;
        }

        .batch-bar #batchSubtitle {
            background: var(--v133-accent) !important;
        }

        @media (max-width: 1200px) {
            #videos.grid {
                grid-template-columns: 1fr !important;
            }
        }

        @media (max-width: 760px) {
            .compact-video-card {
                grid-template-columns: 26px 110px minmax(0,1fr) !important;
            }

            .compact-video-card .compact-cover {
                width: 110px !important;
                height: 82px !important;
                min-height: 82px !important;
            }

            .source-quick-switch {
                min-width: 100%;
            }
        }
    `;

    document.head.appendChild(
        polish
    );


function ensureFavoriteFilter() {

    const select = (
        document.getElementById(
            'statusFilter'
        )
    );

    if (!select) {
        return;
    }

    if (
        !select.querySelector(
            'option[value="favorite"]'
        )
    ) {

        const option = (
            document.createElement(
                'option'
            )
        );

        option.value =
            'favorite';

        option.textContent =
            'Đã lưu';

        select.appendChild(
            option
        );
    }
}


function simplifySourceManager(manager) {

    const popovers = [
        ...manager.querySelectorAll(
            '.compact-popover'
        )
    ];

    for (const popover of popovers) {

        const label = (
            popover.querySelector(
                'summary'
            )?.textContent
            || ''
        ).trim();

        if (label === 'Quản lý nguồn' || label === 'Link video') {
            popover.remove();
        }
    }

    const libraryPopover = [
        ...manager.querySelectorAll(
            '.compact-popover'
        )
    ].find(
        popover => (
            popover.querySelector('summary')?.textContent || ''
        ).trim() === 'Thư viện'
    );

    if (!libraryPopover) {
        return;
    }

    const seriesSelect = libraryPopover.querySelector('#seriesSelect');
    const seriesRow = seriesSelect?.closest('.compact-row');
    const seriesHeading = [
        ...libraryPopover.querySelectorAll('.panel-heading')
    ].find(
        heading => heading.textContent.includes('Series')
    );

    libraryPopover.remove();

    if (!seriesSelect || !seriesRow) {
        return;
    }

    const drawer = document.createElement('div');
    drawer.id = 'sourceSeriesDrawer';
    drawer.className = 'source-series-drawer';
    drawer.hidden = true;
    drawer.innerHTML = `
        <div class="source-series-drawer-head">
            <div>
                <strong>Series tự nhận diện</strong>
                <span>Gom theo tên và số tập trong tiêu đề</span>
            </div>
            <div class="source-series-drawer-links">
                <a href="/series" class="toolbar-button source-series-page-link">Mở trang Series →</a>
                <button type="button" class="toolbar-icon-button" id="closeSeriesDrawerBtn" aria-label="Đóng khung Series">${uiIcon('close', 15)}</button>
            </div>
        </div>
    `;
    const rowControls = document.createElement('div');
    rowControls.className = 'source-series-drawer-controls';
    rowControls.appendChild(seriesRow);

    const nameRow = document.createElement('div');
    nameRow.className = 'source-series-name-row';
    nameRow.innerHTML = `
        <input id="seriesCustomNameInput" type="text" class="source-series-name-input" placeholder="Đặt tên Series muốn lưu (ví dụ: Đại hội Hoạt hình)..." aria-label="Tên Series để lưu">
        <button type="button" class="panel-primary source-series-save-btn" id="saveSeriesWithNameBtn" title="Lưu Series vào mục Series đã lưu">${uiIcon('plus', 15)}<span>Lưu vào Series đã lưu</span></button>
        <button type="button" class="danger-icon-button" id="deleteSavedSeriesBtn" title="Xóa Series này khỏi danh sách đã lưu" aria-label="Xóa Series đã lưu" hidden>${uiIcon('trash', 16)}</button>
    `;
    const drawerStatus = document.createElement('div');
    drawerStatus.id = 'seriesDrawerStatus';
    drawerStatus.className = 'source-series-drawer-status';
    drawerStatus.hidden = true;
    rowControls.appendChild(nameRow);
    rowControls.appendChild(drawerStatus);
    drawer.appendChild(rowControls);
    manager.appendChild(drawer);

    drawer.querySelector('#closeSeriesDrawerBtn')?.addEventListener('click', () => {
        drawer.hidden = true;
        document.getElementById('seriesQuickBtn')?.classList.remove('active');
    });
    drawer.querySelector('#seriesSelect')?.addEventListener('change', () => {
        prefillSeriesCustomName();
        syncSaveSeriesButton();
    });
    drawer.querySelector('#saveSeriesWithNameBtn')?.addEventListener('click', () => {
        saveSeriesWithCustomName();
    });
    drawer.querySelector('#deleteSavedSeriesBtn')?.addEventListener('click', () => {
        deleteCurrentSavedSeries();
    });
}


function ensureManagerPanel() {

    if (
        document.getElementById(
            'v13Manager'
        )
    ) {
        ensureBatchBar();
        return;
    }

    injectV13Styles();
    const sourceInput = (
        document.getElementById(
            'sourceUrl'
        )
    );

    if (!sourceInput) {
        return;
    }

    const manager = (
        document.createElement(
            'section'
        )
    );

    manager.id =
        'v13Manager';

    manager.className =
        'v13-manager';

    manager.innerHTML = `
        <div class="v13-toolbar">

            <div class="source-quick-switch">

                <select id="savedSourceSelect">
                    <option value="">
                        Chọn nguồn đã lưu
                    </option>
                </select>

                <button
                    type="button"
                    class="toolbar-button"
                    id="openSavedSource"
                >
                    Mở
                </button>

            </div>

            <div class="toolbar-separator"></div>

            <button
                type="button"
                class="toolbar-button"
                id="selectVisibleBtn"
            >
                Chọn trang
            </button>

            <button
                type="button"
                class="toolbar-button series-quick-button"
                id="seriesQuickBtn"
                title="Xem các video được gom theo series"
            >
                ${uiIcon('folder', 16)}
                <span>Series</span>
                <strong id="seriesQuickCount">0</strong>
            </button>

            <details class="compact-popover">

                <summary class="toolbar-button">
                    Quản lý nguồn
                </summary>

                <div class="compact-popover-panel">

                    <div class="panel-heading">
                        <div>
                            <div class="panel-title">
                                Nguồn
                            </div>
                            <div class="panel-subtitle">
                                Lưu hoặc xóa nguồn đang chọn
                            </div>
                        </div>
                    </div>

                    <div class="compact-row">
                        <input
                            id="saveSourceName"
                            type="text"
                            placeholder="Tên nguồn"
                        >
                        <input type="hidden" id="saveSourceChannel" value="default">
                    </div>

                    <div class="compact-row source-manage-actions">

                        <button
                            type="button"
                            class="panel-primary"
                            id="saveCurrentSource"
                        >
                            ${uiIcon('plus', 16)}
                            <span>Lưu nguồn</span>
                        </button>

                        <button
                            type="button"
                            class="danger-icon-button"
                            id="deleteSavedSource"
                            title="Xóa nguồn đang chọn"
                            aria-label="Xóa nguồn đang chọn"
                        >
                            ${uiIcon('trash', 17)}
                        </button>

                    </div>

                    <div
                        class="compact-help"
                        id="savedSourceInfo"
                    >
                        Chọn nguồn ở thanh phía trên để quản lý.
                    </div>

                </div>

            </details>


            <details class="compact-popover">

                <summary class="toolbar-button">
                    Link video
                </summary>

                <div class="compact-popover-panel">

                    <div class="panel-heading">
                        <div>
                            <div class="panel-title">
                                Video từ link
                            </div>
                            <div class="panel-subtitle">
                                Bilibili hoặc Douyin
                            </div>
                        </div>
                    </div>

                    <div class="compact-row">
                        <input
                            id="directVideoUrl"
                            type="text"
                            placeholder="Dán link video..."
                        >
                    </div>

                    <div class="compact-row">
                        <input type="hidden" id="directVideoChannel" value="default">

                        <button
                            type="button"
                            class="panel-primary"
                            id="openDirectVideo"
                        >
                            Lấy video
                        </button>
                    </div>

                </div>

            </details>


            <details class="compact-popover">

                <summary class="toolbar-button">
                    Thư viện
                </summary>

                <div class="compact-popover-panel library-panel">

                    <div class="library-shortcut-row">

                        <button
                            type="button"
                            class="library-shortcut"
                            id="showFavorites"
                        >
                            ${uiIcon('heart', 17)}
                            <span>Yêu thích</span>
                        </button>

                    </div>

                    <div class="panel-divider"></div>

                    <div class="panel-heading">
                        <div>
                            <div class="panel-title">
                                Danh mục
                            </div>
                            <div class="panel-subtitle">
                                Tạo và quản lý danh sách video
                            </div>
                        </div>
                    </div>

                    <div class="compact-row">

                        <select id="collectionSelect">
                            <option value="">
                                Chọn danh mục
                            </option>
                        </select>

                        <button
                            type="button"
                            class="toolbar-icon-button"
                            id="openCollection"
                            title="Mở danh mục"
                            aria-label="Mở danh mục"
                        >
                            ${uiIcon('eye', 17)}
                        </button>

                        <button
                            type="button"
                            class="danger-icon-button"
                            id="deleteCollection"
                            title="Xóa danh mục"
                            aria-label="Xóa danh mục"
                        >
                            ${uiIcon('trash', 17)}
                        </button>

                    </div>

                    <div class="compact-row">
                        <input
                            id="newCollectionName"
                            type="text"
                            placeholder="Tên danh mục mới"
                        >

                        <button
                            type="button"
                            class="panel-primary"
                            id="createCollection"
                        >
                            ${uiIcon('plus', 16)}
                            <span>Tạo</span>
                        </button>
                    </div>

                    <div class="panel-divider"></div>

                    <div class="panel-heading">
                        <div>
                            <div class="panel-title">
                                Series tự nhận diện
                            </div>
                            <div class="panel-subtitle">
                                Gom theo tên và số tập trong tiêu đề
                            </div>
                        </div>
                    </div>

                    <div class="compact-row">
                        <select id="seriesSelect">
                            <option value="">
                                Chọn series
                            </option>
                        </select>

                        <button
                            type="button"
                            class="toolbar-icon-button"
                            id="saveOrDeleteSeriesBtn"
                            title="Chọn series để lưu"
                            aria-label="Lưu hoặc xóa series"
                            disabled
                        >
                            ${uiIcon('plus', 17)}
                        </button>

                        <button
                            type="button"
                            class="toolbar-icon-button"
                            id="openSeries"
                            title="Mở series"
                            aria-label="Mở series"
                        >
                            ${uiIcon('eye', 17)}
                        </button>
                    </div>

                </div>

            </details>

            <span
                id="v13ViewLabel"
                class="v13-view-label"
            >
                Nguồn hiện tại
            </span>

        </div>
    `;

    simplifySourceManager(manager);

    let anchor = (
        sourceInput.closest(
            '.panel'
        )
        || sourceInput.closest(
            '.card'
        )
        || sourceInput.parentElement
    );

    if (
        anchor
        && anchor.parentElement
    ) {

        anchor.parentElement.insertBefore(
            manager,
            anchor
        );

    } else {

        document.body.insertBefore(
            manager,
            document.body.firstChild
        );
    }

    bindV13Manager();
    ensureBatchBar();
}


function updateViewLabel(
    label
) {

    const element = (
        document.getElementById(
            'v13ViewLabel'
        )
    );

    if (element) {

        element.textContent =
            label;
    }
}


function formatSavedSourceCountLabel(source, { forInfo = false } = {}) {
    const cachedCount = Number(source?.cached_count ?? source?.video_count ?? 0);
    const hasExactRemote = Boolean(
        source?.total_is_exact
        && source?.remote_total !== null
        && source?.remote_total !== undefined
    );
    const remoteTotal = hasExactRemote ? Number(source.remote_total) : null;
    if (hasExactRemote && remoteTotal > cachedCount) {
        return `${remoteTotal} video (đã cache ${cachedCount})`;
    }
    if (hasExactRemote) {
        return `${remoteTotal} video`;
    }
    return forInfo ? `${cachedCount} video đã cache` : `${cachedCount} video`;
}


function syncSavedSourceSelectToCurrentUrl() {
    const select = document.getElementById('savedSourceSelect');
    if (!select) return;
    const matched = savedSourceForCurrentUrl();
    const targetVal = matched ? String(matched.id) : '';
    if (targetVal && select.querySelector(`option[value="${CSS.escape(targetVal)}"]`)) {
        select.value = targetVal;
    } else {
        select.value = '';
    }
    renderSavedSourceInfo();
}


async function loadSavedSources() {

    try {

        const data = (
            await apiJson(
                '/api/library/sources'
            )
        );

        savedSources = (
            data.sources
            || []
        );

        const select = (
            document.getElementById(
                'savedSourceSelect'
            )
        );

        if (!select) {
            return;
        }

        const matchedCurrent = savedSourceForCurrentUrl();
        const previous = (
            matchedCurrent
                ? String(matchedCurrent.id)
                : (
                    currentSourceUrl()
                        ? ''
                        : (
                            select.value
                            || (readUiState()?.selectedSavedSource || '')
                        )
                )
        );

        select.innerHTML = `
            <option value="">
                Chọn nguồn đã lưu
            </option>
        `;

        for (const source of savedSources) {
            const option = document.createElement('option');
            option.value = String(source.id);
            option.textContent = `${source.name} · ${source.platform} · ${formatSavedSourceCountLabel(source)}`;
            option.dataset.url = source.profile_url;
            option.dataset.channel = source.channel_key || 'default';
            select.appendChild(option);
        }

        if (
            previous
            && select.querySelector(
                `option[value="${CSS.escape(String(previous))}"]`
            )
        ) {
            select.value = String(previous);
        } else {
            select.value = '';
        }

        renderSavedSourceInfo();
        renderTrackedSourcesSidebar();
        updateFollowSourceButton();

        if (currentView === 'tracked') {
            renderTrackedSourcesView();
        }

    } catch (error) {
        console.warn('loadSavedSources:', error);
    }
}


function selectedSavedSource() {

    const select = (
        document.getElementById(
            'savedSourceSelect'
        )
    );

    if (!select) {
        return null;
    }

    const id = Number(
        select.value
        || 0
    );

    return (
        savedSources.find(
            item =>
                Number(
                    item.id
                )
                === id
        )
        || null
    );
}


function renderSavedSourceInfo() {

    const info = (
        document.getElementById(
            'savedSourceInfo'
        )
    );

    const source = (
        selectedSavedSource()
    );

    if (!info) {
        return;
    }

    if (!source) {

        info.textContent =
            'Sau khi lưu, lần sau chỉ cần chọn tên nguồn.';

        return;
    }

    info.textContent = (
        `${source.name}`
        + ` · ${source.platform}`
        + ` · channel ${source.channel_key}`
        + (source.auto_process ? ' · Auto ON' : ' · Auto OFF')
        + ` · ${formatSavedSourceCountLabel(source, { forInfo: true })}`
    );
}


async function saveCurrentSource() {

    const sourceUrl = (
        document
        .getElementById(
            'sourceUrl'
        )
        .value
        .trim()
    );

    if (!sourceUrl) {

        alert(
            'Chưa có link nguồn.'
        );

        return;
    }

    const platform = (
        detectPlatformClient(
            sourceUrl
        )
    );

    if (
        platform === 'unknown'
        || !isChannelSourceUrl(
            sourceUrl,
            platform
        )
    ) {

        alert(
            'Hãy dán link kênh hoặc danh sách phát hợp lệ.'
        );

        return;
    }

    const platformNames = {
        bilibili: 'Bilibili',
        douyin: 'Douyin',
        youtube: 'YouTube',
        tiktok: 'TikTok',
        facebook: 'Facebook',
        instagram: 'Instagram',
        twitter: 'X / Twitter',
        xiaohongshu: 'Xiaohongshu',
        vimeo: 'Vimeo',
        twitch: 'Twitch',
        dailymotion: 'Dailymotion',
    };

    const name = (
        document
        .getElementById(
            'saveSourceName'
        )
        .value
        .trim()
        || `${platformNames[platform] || 'Video'} source`
    );

    const channel = (
        document
        .getElementById(
            'saveSourceChannel'
        )
        .value
    );

    const autoProcess = (
        document
        .getElementById(
            'saveSourceAuto'
        )
        .checked
    );

    try {

        const data = (
            await apiJson(
                '/api/library/sources',
                {
                    method:
                        'POST',

                    headers: {
                        'Content-Type':
                            'application/json'
                    },

                    body:
                        JSON.stringify({
                            platform:
                                platform,

                            name:
                                name,

                            url:
                                sourceUrl,

                            channel:
                                channel,

                            auto_process:
                                autoProcess
                        })
                }
            )
        );

        await loadSavedSources();

        const select = (
            document.getElementById(
                'savedSourceSelect'
            )
        );

        if (
            data.source
            && select
        ) {

            select.value =
                String(
                    data.source.id
                );

            renderSavedSourceInfo();
        }

        saveUiState();

    } catch (
        error
    ) {

        alert(
            error.message
        );
    }
}


async function deleteSavedSource() {

    const source = (
        selectedSavedSource()
    );

    if (!source) {

        alert(
            'Chọn nguồn cần xóa.'
        );

        return;
    }

    if (
        !confirm(
            `Ẩn nguồn "${source.name}" khỏi danh sách theo dõi?`
        )
    ) {
        return;
    }

    try {

        await apiJson(
            `/api/library/sources/${encodeURIComponent(source.id)}`,
            {
                method:
                    'DELETE'
            }
        );

        await loadSavedSources();

        saveUiState();

    } catch (
        error
    ) {

        alert(
            error.message
        );
    }
}


async function openSavedSource() {

    const source = (
        selectedSavedSource()
    );

    if (!source) {

        alert(
            'Chọn một nguồn đã lưu.'
        );

        return;
    }

    await openTrackedSource(
        source
    );
}


async function inspectDirectVideo() {

    const input = (
        document.getElementById(
            'directVideoUrl'
        )
    );

    const channel = (
        document.getElementById(
            'directVideoChannel'
        )
        .value
    );

    const url = prepareSourceInput(
        input.value
        .trim()
    );

    if (!url) {

        alert(
            'Dán link video trước.'
        );

        return;
    }

    const button = (
        document.getElementById(
            'openDirectVideo'
        )
    );

    const oldText = (
        button.textContent
    );

    button.disabled =
        true;

    button.textContent =
        'Đang lấy...';

    try {

        const data = (
            await apiJson(
                '/api/library/direct/inspect',
                {
                    method:
                        'POST',

                    headers: {
                        'Content-Type':
                            'application/json'
                    },

                    body:
                        JSON.stringify({
                            url:
                                url,

                            channel:
                                channel
                        })
                }
            )
        );

        currentView =
            'direct';

        currentVideos = [
            data.video
        ];

        currentPage =
            1;

        sourceTotal =
            1;

        totalPages =
            1;

        remoteHasMore =
            false;

        await hydrateCurrentLibraryMeta();

        renderVideos();

        updateSourceInfo(
            'link video trực tiếp'
        );

        updateViewLabel(
            'Link video'
        );

        saveUiState();

        window.scrollTo({
            top:
                document
                .getElementById(
                    'videos'
                )
                ?.offsetTop
                || 0,

            behavior:
                'smooth'
        });

    } catch (
        error
    ) {

        alert(
            error.message
        );

    } finally {

        button.disabled =
            false;

        button.textContent =
            oldText;
    }
}


async function loadCollections() {

    try {

        const data = (
            await apiJson(
                '/api/library/collections'
            )
        );

        collections = (
            data.collections
            || []
        );

        const select = (
            document.getElementById(
                'collectionSelect'
            )
        );
        const batchSelect = (
            document.getElementById(
                'batchCollectionSelect'
            )
        );
        const state = (
            readUiState()
        );

        const populateSelect = (targetSelect, placeholder) => {
            if (!targetSelect) return;
            const previous = (
                targetSelect.value
                || state?.selectedCollection
                || ''
            );
            targetSelect.innerHTML = `<option value="">${placeholder}</option>`;
            for (const item of collections) {
                const option = document.createElement('option');
                option.value = String(item.id);
                option.textContent = `${item.name} · ${Number(item.video_count || 0)} video`;
                targetSelect.appendChild(option);
            }
            if (previous && targetSelect.querySelector(`option[value="${CSS.escape(String(previous))}"]`)) {
                targetSelect.value = String(previous);
            }
        };

        populateSelect(select, 'Chọn danh mục');
        populateSelect(batchSelect, 'Chọn Collection');

        for (const cardSelect of document.querySelectorAll('#videos .card-collection-select')) {
            const cardEl = cardSelect.closest('.compact-video-card');
            const vidId = cardEl?.dataset?.videoId;
            const vidObj = currentVideos.find((v) => String(v.video_id) === String(vidId));
            const currentVal = cardSelect.value;
            cardSelect.innerHTML = collectionOptionsHtml(vidObj?.collection_ids || []);
            if (currentVal && cardSelect.querySelector(`option[value="${CSS.escape(String(currentVal))}"]`)) {
                cardSelect.value = currentVal;
            }
        }

    } catch (
        error
    ) {

        console.warn(
            'loadCollections:',
            error
        );
    }
}


async function createCollectionUi() {

    const input = (
        document.getElementById(
            'newCollectionName'
        )
    );

    const name = (
        input.value
        .trim()
    );

    if (!name) {

        alert(
            'Nhập tên danh mục.'
        );

        return;
    }

    try {

        const data = (
            await apiJson(
                '/api/library/collections',
                {
                    method:
                        'POST',

                    headers: {
                        'Content-Type':
                            'application/json'
                    },

                    body:
                        JSON.stringify({
                            name:
                                name
                        })
                }
            )
        );

        input.value =
            '';

        await loadCollections();

        const select = (
            document.getElementById(
                'collectionSelect'
            )
        );

        if (
            data.collection
            && select
        ) {

            select.value =
                String(
                    data.collection.id
                );
        }

        saveUiState();

    } catch (
        error
    ) {

        alert(
            error.message
        );
    }
}


async function deleteCollectionUi() {

    const select = (
        document.getElementById(
            'collectionSelect'
        )
    );

    const id = Number(
        select.value
        || 0
    );

    if (!id) {

        alert(
            'Chọn danh mục cần xóa.'
        );

        return;
    }

    const item = (
        collections.find(
            value =>
                Number(
                    value.id
                )
                === id
        )
    );

    if (
        !confirm(
            `Xóa danh mục "${item?.name || id}"? Video gốc không bị xóa.`
        )
    ) {
        return;
    }

    try {

        await apiJson(
            `/api/library/collections/${encodeURIComponent(id)}`,
            {
                method:
                    'DELETE'
            }
        );

        await loadCollections();

        if (
            currentView
            === 'collection'
        ) {

            currentView =
                'source';
            activeSeriesKey = '';
            updateViewLabel('Nguồn video');
            if (typeof loadVideos === 'function') {
                await loadVideos(false);
            } else {
                renderVideos();
            }
        }

        saveUiState();

    } catch (
        error
    ) {

        alert(
            error.message
        );
    }
}


async function toggleFavorite(
    video,
    card
) {

    const button = (
        card.querySelector(
            '.favorite-btn'
        )
    );

    button.disabled =
        true;

    try {

        const data = (
            await apiJson(
                '/api/library/favorites/toggle',
                {
                    method:
                        'POST',

                    headers: {
                        'Content-Type':
                            'application/json'
                    },

                    body:
                        JSON.stringify(
                            videoLibraryPayload(
                                video
                            )
                        )
                }
            )
        );

        video.favorite =
            !!data.favorite;

        button.classList.toggle(
            'is-favorite',
            video.favorite
        );

        button.title =
            (
                video.favorite
                ? 'Bỏ yêu thích'
                : 'Yêu thích'
            );

        button.classList.toggle(
            'is-favorite',
            video.favorite
        );

        await loadSeries();

        saveUiState();

        if (
            currentView
            === 'favorites'
            && !video.favorite
        ) {

            currentVideos = (
                currentVideos.filter(
                    item =>
                        item.video_id
                        !== video.video_id
                )
            );

            renderVideos();
        }

    } catch (
        error
    ) {

        alert(
            error.message
        );

    } finally {

        button.disabled =
            false;
    }
}


async function addVideoToCollectionId(
    video,
    collectionId,
    card = null
) {

    try {

        await apiJson(
            (
                '/api/library/collections/'
                + encodeURIComponent(
                    collectionId
                )
                + '/videos'
            ),
            {
                method:
                    'POST',

                headers: {
                    'Content-Type':
                        'application/json'
                },

                body:
                    JSON.stringify(
                        videoLibraryPayload(
                            video
                        )
                    )
            }
        );

        video.collection_ids = Array.from(
            new Set([
                ...(
                    video.collection_ids
                    || []
                ),
                Number(
                    collectionId
                )
            ])
        );

        await loadCollections();
        await loadSeries();
        renderVideos();

        if (card) {

            const select = (
                card.querySelector(
                    '.card-collection-select'
                )
            );

            if (select) {

                select.innerHTML =
                    collectionOptionsHtml(
                        video.collection_ids
                    );

                select.value =
                    String(
                        collectionId
                    );
            }

            const details = (
                card.querySelector(
                    '.more-menu'
                )
            );

            if (details) {

                details.open =
                    false;
            }
        }

        saveUiState();

    } catch (
        error
    ) {

        alert(
            error.message
        );
    }
}


async function addVideoToSelectedCollection(
    video,
    card
) {

    const select = (
        document.getElementById(
            'collectionSelect'
        )
    );

    const collectionId = Number(
        select?.value
        || 0
    );

    if (!collectionId) {

        alert(
            'Chọn hoặc tạo một danh mục ở phía trên trước.'
        );

        return;
    }

    const button = (
        card.querySelector(
            '.collection-inline-add-unused'
        )
    );

    const oldText = (
        button.textContent
    );

    button.disabled =
        true;

    button.textContent =
        'Đang thêm...';

    try {

        await apiJson(
            (
                '/api/library/collections/'
                + encodeURIComponent(
                    collectionId
                )
                + '/videos'
            ),
            {
                method:
                    'POST',

                headers: {
                    'Content-Type':
                        'application/json'
                },

                body:
                    JSON.stringify(
                        videoLibraryPayload(
                            video
                        )
                    )
            }
        );

        video.collection_ids = Array.from(
            new Set([
                ...(
                    video.collection_ids
                    || []
                ),
                collectionId
            ])
        );

        button.textContent =
            '✓ Đã thêm';

        await loadCollections();
        await loadSeries();

        saveUiState();

        setTimeout(
            () => {

                button.textContent =
                    oldText;

            },
            1200
        );

    } catch (
        error
    ) {

        alert(
            error.message
        );

        button.textContent =
            oldText;

    } finally {

        button.disabled =
            false;
    }
}


async function loadLibraryView(
    params,
    label
) {

    const query = (
        new URLSearchParams()
    );

    for (
        const [
            key,
            value
        ]
        of Object.entries(
            params
            || {}
        )
    ) {

        if (
            value !== null
            && value !== undefined
            && value !== ''
        ) {

            query.set(
                key,
                String(
                    value
                )
            );
        }
    }

    const data = (
        await apiJson(
            (
                '/api/library/videos'
                + (
                    query.toString()
                    ? '?'
                      + query.toString()
                    : ''
                )
            )
        )
    );

    currentVideos = (
        data.videos
        || []
    );

    activeSeriesKey = (
        params
        && params.series
        ? String(params.series)
        : ''
    );

    currentPage =
        1;

    sourceTotal =
        currentVideos.length;

    totalPages =
        1;

    remoteHasMore =
        false;

    renderVideos();

    updateSourceInfo(
        label
    );

    updateViewLabel(
        label
    );

    saveUiState();
}


async function loadDownloadedLibrarySources() {
    const info = document.getElementById('info');
    const button = document.getElementById('loadDownloadedSourceBtn');
    const root = document.getElementById('videos');
    if (root) root.classList.remove('tracked-sources-view');
    setTrackedSidebarActive(false);
    setSidebarFavoriteActive(false);

    if (button) button.disabled = true;
    if (info) {
        info.className = 'info-line';
        info.textContent = 'Đang lấy danh sách video đã tải trên máy...';
    }
    renderVideoLoadingState();

    try {
        const [downloadsRes, libraryRes, outputsRes] = await Promise.allSettled([
            apiJson('/api/library/downloads'),
            apiJson('/api/library/videos?downloaded=1&limit=2000'),
            apiJson('/api/library/outputs'),
        ]);
        const downloads = downloadsRes.status === 'fulfilled' ? (downloadsRes.value?.videos || []) : [];
        const libraryRows = libraryRes.status === 'fulfilled' ? (libraryRes.value?.videos || []) : [];
        const outputs = outputsRes.status === 'fulfilled' ? (outputsRes.value?.outputs || []) : [];

        const outputModesById = new Map();
        for (const out of outputs) {
            const vid = String(out?.video_id || '').trim();
            if (!vid) continue;
            if (!outputModesById.has(vid)) outputModesById.set(vid, new Set());
            outputModesById.get(vid).add(String(out?.mode || 'subtitle'));
        }

        const mergedById = new Map();
        for (const item of [...libraryRows, ...downloads]) {
            const vid = String(item?.video_id || item?.platform_video_id || '').trim();
            if (!vid) continue;
            const prev = mergedById.get(vid) || {};
            const modes = outputModesById.get(vid);
            const fallbackUrl = item.url || item.source_url || prev.url || videoUrlForIdentity(vid);
            mergedById.set(vid, {
                ...prev,
                ...item,
                video_id: vid,
                platform: item.platform || prev.platform || (/^\d+$/.test(vid) ? 'douyin' : 'bilibili'),
                title: (item.title && item.title !== vid ? item.title : '') || (prev.title && prev.title !== vid ? prev.title : '') || vid,
                cover_url: item.cover_url || prev.cover_url || '',
                url: fallbackUrl,
                channel_key: item.channel_key || item.channel || prev.channel_key || 'default',
                downloaded: true,
                has_subtitle_result: Boolean(item.has_subtitle_result || prev.has_subtitle_result || modes?.has('subtitle')),
                has_voice_result: Boolean(item.has_voice_result || prev.has_voice_result || modes?.has('voiceover')),
                has_srt_result: Boolean(item.has_srt_result || prev.has_srt_result || modes?.has('srt')),
            });
        }

        const items = [...mergedById.values()];
        currentView = 'downloads';
        activeSeriesKey = '';
        currentPage = 1;
        for (const key of Object.keys(pageCache)) delete pageCache[key];
        currentVideos = items;
        sourceTotal = items.length;
        totalPages = 1;
        remoteHasMore = false;

        await hydrateCurrentLibraryMeta().catch(() => {});
        renderVideos();
        updateViewLabel('Video đã tải');
        updateSourceInfo(items.length ? `Đã nạp ${items.length} video đã tải trên máy` : 'Chưa có video nào trong thư viện Video đã tải.');
        updateFollowSourceButton();
        saveUiState();
    } catch (error) {
        currentVideos = [];
        renderVideos();
        if (info) {
            info.className = 'info-line warning';
            info.textContent = 'Không lấy được video đã tải: ' + (error?.message || 'Lỗi kết nối Local Engine.');
        }
    } finally {
        if (button) button.disabled = false;
    }
}


async function showFavorites() {

    currentView =
        'favorites';

    const root = (
        document.getElementById(
            'videos'
        )
    );

    if (root) {

        root.classList.remove(
            'tracked-sources-view'
        );
    }

    setTrackedSidebarActive(
        false
    );

    setSidebarFavoriteActive(
        true
    );

    await loadLibraryView(
        {
            favorite:
                true
        },
        'Video yêu thích'
    );
}


async function openCollectionUi() {

    const id = Number(
        document
        .getElementById(
            'collectionSelect'
        )
        .value
        || 0
    );

    if (!id) {

        alert(
            'Chọn danh mục.'
        );

        return;
    }

    const item = (
        collections.find(
            value =>
                Number(
                    value.id
                )
                === id
        )
    );

    currentView =
        'collection';

    await loadLibraryView(
        {
            collection_id:
                id
        },
        (
            ''
            + (
                item?.name
                || 'Danh mục'
            )
        )
    );
}


async function loadSeries() {

    try {

        const data = (
            await apiJson(
                '/api/library/series'
            )
        );

        seriesGroups = (
            data.series
            || []
        );

        librarySeriesGroups = [
            ...seriesGroups
        ];

        const select = (
            document.getElementById(
                'seriesSelect'
            )
        );

        const quickCount = (
            document.getElementById(
                'seriesQuickCount'
            )
        );

        if (quickCount) {
            quickCount.textContent = String(seriesGroups.length);
        }

        if (!select) {
            return;
        }

        const state = (
            readUiState()
        );

        const previous = (
            select.value
            || state
                ?.selectedSeries
            || ''
        );

        select.innerHTML = `
            <option value="">
                Series tự nhận diện
            </option>
        `;

        for (
            const item
            of seriesGroups
        ) {

            const option = (
                document.createElement(
                    'option'
                )
            );

            option.value =
                item.series_key;

            option.textContent =
                (
                    `${item.name}`
                    + ` · ${item.count} phần`
                    + (
                        item.source_label
                        ? ` · ${item.source_label}`
                        : ''
                    )
                );

            select.appendChild(
                option
            );
        }

        if (
            previous
            && Array.from(
                select.options
            ).some(
                option =>
                    option.value
                    === previous
            )
        ) {

            select.value =
                previous;
        }
        syncSaveSeriesButton();

    } catch (
        error
    ) {

        console.warn(
            'loadSeries:',
            error
        );
    }
}


function cleanClientSeriesBase(value) {
    return String(value || '')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/^[\s\-–—:：#|｜/\\]+|[\s\-–—:：#|｜/\\]+$/g, '')
        .trim();
}

function clientSeriesKeyFromName(name) {
    return String(name || '')
        .normalize('NFKC')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\u4e00-\u9fff]+/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function detectClientSeriesFromTitle(rawTitle) {
    const original = String(rawTitle || '').replace(/\s+/g, ' ').trim();
    if (!original) return null;

    const seasonMatch = original.match(/(《[^》]{2,80}》)\s*第?\s*([\d一二三四五六七八九十]{1,3})\s*季\s*(?:第\s*)?(\d{1,4})(?=\D|$)/);
    if (seasonMatch) {
        const name = cleanClientSeriesBase(`${seasonMatch[1]} 第${seasonMatch[2]}季`);
        return { series_name: name, series_key: clientSeriesKeyFromName(name), episode_number: Number(seasonMatch[3]) };
    }

    const patterns = [
        /\bs\d{1,2}\s*[-.]?\s*e(?:p)?\s*(\d{1,4})\b/i,
        /(?:^|[\s\-–—:：|(\[【])(?:phần|phan|part|episode|ep|tập|tap|p)\s*[-:#.]?\s*(\d{1,4})(?=\D|$)/i,
        /第\s*(\d{1,4})\s*[集话話期部章回篇]/,
        /(?<!\d)(\d{1,4})\s*\/\s*\d{1,4}(?!\d)/,
        /(?:[\[【(]\s*(\d{1,3})\s*[\]】)]|#(\d{1,3})(?=\D|$))/,
        /(?<=[^\d\s])\s+(\d{1,3})$/,
    ];
    for (const pattern of patterns) {
        const match = pattern.exec(original);
        if (!match) continue;
        const epNum = Number(match[1] || match[2]);
        if (!Number.isFinite(epNum) || epNum <= 0 || epNum > 5000) continue;
        const before = cleanClientSeriesBase(original.slice(0, match.index));
        const after = cleanClientSeriesBase(original.slice(match.index + match[0].length));
        const tail = original.slice(match.index + match[0].length).trimStart();
        const name = (before.length >= 3 && (!tail || /^[:：\-–—|｜]/.test(tail) || after.length <= 40))
            ? before
            : cleanClientSeriesBase(`${before} ${after}`);
        if (name.length >= 2) {
            return { series_name: name, series_key: clientSeriesKeyFromName(name), episode_number: epNum };
        }
    }

    const quoted = original.match(/《([^》]{2,60})》|【([^】]{2,50})】/);
    if (quoted) {
        const name = cleanClientSeriesBase(quoted[1] || quoted[2]);
        if (name.length >= 2) {
            return { series_name: name, series_key: clientSeriesKeyFromName(name), episode_number: null };
        }
    }
    return null;
}

function clusterUnmatchedSeries(videos) {
    const unmatched = videos.filter(v => !String(v.series_key || '').trim() && String(v.title || '').trim());
    if (unmatched.length < 2) return;
    const entries = unmatched
        .map(v => ({ video: v, clean: cleanClientSeriesBase(String(v.title || '').replace(/\s*\d{1,4}\s*$/, '')) }))
        .filter(e => e.clean.length >= 4)
        .sort((a, b) => a.clean.localeCompare(b.clean));

    const commonPrefix = (a, b) => {
        const len = Math.min(a.length, b.length);
        let i = 0;
        while (i < len && a[i].toLowerCase() === b[i].toLowerCase()) i++;
        return cleanClientSeriesBase(a.slice(0, i));
    };

    const prefixCounts = new Map();
    for (let i = 0; i < entries.length - 1; i++) {
        const pref = commonPrefix(entries[i].clean, entries[i + 1].clean);
        const cjk = (pref.match(/[\u4e00-\u9fff]/g) || []).length;
        if (pref.length >= 6 || cjk >= 4) {
            const key = clientSeriesKeyFromName(pref);
            if (key.length >= 3) {
                prefixCounts.set(key, { name: pref, key });
            }
        }
    }
    for (const { video, clean } of entries) {
        let best = null;
        for (const candidate of prefixCounts.values()) {
            if (clean.toLowerCase().startsWith(candidate.name.toLowerCase())) {
                if (!best || candidate.name.length > best.name.length) best = candidate;
            }
        }
        if (best) {
            const matchCount = entries.filter(e => e.clean.toLowerCase().startsWith(best.name.toLowerCase())).length;
            if (matchCount >= 2) {
                video.series_key = best.key;
                video.series_name = best.name;
            }
        }
    }
}

function mergeCurrentVideoSeries() {

    const localGroups = new Map();

    // Khi đang xem một nguồn cụ thể, chỉ giữ lại series thuộc nguồn đó.
    // Danh sách tổng chỉ dùng cho các màn hình thư viện/tất cả nguồn.
    const savedSource = (
        typeof savedSourceForCurrentUrl === 'function'
            ? savedSourceForCurrentUrl()
            : null
    );

    const firstVid = currentVideos[0];
    const detectedAuthor = firstVid && (firstVid.author_name || firstVid.uploader || firstVid.creator_name || firstVid.owner_name);
    if (detectedAuthor && !isPlaceholderSourceName(detectedAuthor)) {
        const curUrl = typeof currentSourceUrl === 'function' ? currentSourceUrl() : '';
        if (curUrl) {
            try {
                const nameMap = JSON.parse(localStorage.getItem('reupai:channel-names-v1') || '{}');
                nameMap[String(curUrl).trim()] = String(detectedAuthor).trim();
                localStorage.setItem('reupai:channel-names-v1', JSON.stringify(nameMap));
            } catch {}
        }
        if (!isQueueWorkspace && savedSource && isPlaceholderSourceName(savedSource.name) && savedSource.id) {
            const nextName = String(detectedAuthor).trim();
            savedSource.name = nextName;
            apiJson(`/api/library/sources/${encodeURIComponent(savedSource.id)}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name: nextName }),
            }).then(() => loadSavedSources()).catch(() => {});
        }
    }

    const currentSourceId = (
        savedSource?.id
        || currentVideos.find(video => video.source_id)?.source_id
        || null
    );

    const hasCurrentSourceContext = (
        currentView === 'source'
        && typeof currentSourceUrl === 'function'
        && !!currentSourceUrl()
    );

    const seriesCandidates = (
        currentView === 'source'
            ? Object.values(pageCache).flat()
            : currentVideos
    );

    for (const video of seriesCandidates) {
        const playlistName = cleanClientSeriesBase(
            video.playlist_title || video.season_title || video.collection_title || video.mix_name || ''
        );
        if (playlistName.length >= 2) {
            video.series_name = playlistName;
            video.series_key = clientSeriesKeyFromName(playlistName);
        } else if (!String(video.series_key || '').trim() || !String(video.series_name || '').trim()) {
            const detected = detectClientSeriesFromTitle(video.title);
            if (detected?.series_key && detected?.series_name) {
                video.series_key = detected.series_key;
                video.series_name = detected.series_name;
                if (detected.episode_number != null && video.episode_number == null) {
                    video.episode_number = detected.episode_number;
                }
            }
        }
    }
    clusterUnmatchedSeries(seriesCandidates);

    for (const video of seriesCandidates) {

        const key = String(video.series_key || '').trim();
        const name = String(video.series_name || '').trim();

        if (!key || !name) {
            continue;
        }

        const group = localGroups.get(key) || {
            series_key: key,
            name,
            count: 0,
            episodes: [],
            sourceNames: new Set(),
            localOnly: true,
        };

        group.count += 1;

        if (video.episode_number !== null && video.episode_number !== undefined) {
            group.episodes.push(Number(video.episode_number));
        }

        const sourceName = String(
            video.source_name
            || video.channel_name
            || video.platform
            || ''
        ).trim();

        if (sourceName) {
            group.sourceNames.add(sourceName);
        }

        localGroups.set(key, group);
    }

    const scopedLibrarySeries = currentSourceId
        ? librarySeriesGroups.filter(item => (
            item.sources || []
        ).some(source => Number(source.source_id) === Number(currentSourceId)))
        : hasCurrentSourceContext
            ? []
            : librarySeriesGroups;

    const merged = new Map(
        scopedLibrarySeries.map(item => [item.series_key, {
            ...item,
            episodes: [...(item.episodes || [])],
        }])
    );

    for (const [key, local] of localGroups) {

        const existing = merged.get(key);

        if (existing) {
            existing.episodes = Array.from(
                new Set([
                    ...(existing.episodes || []),
                    ...(local.episodes || []),
                ])
            ).sort((a, b) => a - b);

            if (local.sourceNames.size) {
                const names = new Set(
                    String(existing.source_label || '')
                        .split(' / ')
                        .map(value => value.trim())
                        .filter(Boolean)
                );
                local.sourceNames.forEach(name => names.add(name));
                existing.source_label = Array.from(names).join(' / ');
            }
        } else {
            local.episodes = Array.from(
                new Set(local.episodes)
            ).sort((a, b) => a - b);
            local.source_label = Array.from(local.sourceNames).join(' / ');
            delete local.sourceNames;
            merged.set(key, local);
        }
    }

    seriesGroups = Array.from(merged.values()).sort(
        (a, b) => Number(b.count || 0) - Number(a.count || 0)
    );

    try {
        const prevCache = JSON.parse(localStorage.getItem('reupai:detected-series-cache-v1') || '{}');
        const nextGroupsMap = new Map(
            Array.isArray(prevCache?.groups)
                ? prevCache.groups.filter((g) => g?.series_key).map((g) => [g.series_key, g])
                : []
        );
        const nextVideosByKey = { ...(prevCache?.videosByKey || {}) };
        const fallbackSourceName = String(
            savedSource?.name
            || currentVideos[0]?.source_name
            || currentVideos[0]?.channel_name
            || (currentSourceUrl ? currentSourceUrl() : '')
            || 'Nguồn video'
        ).trim();
        const fallbackPlatform = String(
            savedSource?.platform || currentVideos[0]?.platform || 'bilibili'
        ).trim();
        const sourceIdVal = savedSource?.id ?? currentSourceId ?? null;
        const sourceEntryKey = `${sourceIdVal ?? ''}:${fallbackSourceName.toLowerCase()}`;

        for (const item of seriesGroups) {
            if (!item?.series_key) continue;
            const vids = seriesCandidates
                .filter((v) => v && v.video_id && v.series_key === item.series_key)
                .slice(0, 200)
                .map((v) => ({
                    ...videoLibraryPayload(v),
                    source_id: v.source_id ?? sourceIdVal,
                    source_name: v.source_name || fallbackSourceName,
                    channel_name: v.channel_name || fallbackSourceName,
                    platform: v.platform || fallbackPlatform,
                    series_key: item.series_key,
                    series_name: item.name,
                    episode_number: v.episode_number ?? null,
                }));
            const sourcesList = Array.isArray(item.sources) && item.sources.length
                ? item.sources
                : [{ key: sourceEntryKey, name: fallbackSourceName, source_id: sourceIdVal, platform: fallbackPlatform }];
            nextGroupsMap.set(item.series_key, {
                series_key: item.series_key,
                name: item.name,
                count: Math.max(Number(item.count || 0), vids.length),
                episodes: Array.isArray(item.episodes) ? item.episodes : [],
                sources: sourcesList,
                source_label: item.source_label || fallbackSourceName,
            });
            if (vids.length) nextVideosByKey[item.series_key] = vids;
        }
        const trimmedGroups = Array.from(nextGroupsMap.values()).slice(-60);
        const keepKeys = new Set(trimmedGroups.map((g) => g.series_key));
        const trimmedVideosByKey = {};
        for (const k of Object.keys(nextVideosByKey)) {
            if (keepKeys.has(k)) trimmedVideosByKey[k] = nextVideosByKey[k];
        }
        localStorage.setItem('reupai:detected-series-cache-v1', JSON.stringify({
            updatedAt: Date.now(),
            groups: trimmedGroups,
            videosByKey: trimmedVideosByKey,
        }));
    } catch {}

    const select = document.getElementById('seriesSelect');

    if (!select) {
        return;
    }

    const previous = select.value;

    select.innerHTML = `
        <option value="">Chọn series tự nhận diện</option>
    `;

    for (const item of seriesGroups) {
        const option = document.createElement('option');
        option.value = item.series_key;
        option.textContent = `${item.name} · ${item.count} phần${item.source_label ? ` · ${item.source_label}` : ''}`;
        select.appendChild(option);
    }

    if (previous && Array.from(select.options).some(option => option.value === previous)) {
        select.value = previous;
    }

    const quickCount = document.getElementById('seriesQuickCount');

    if (quickCount) {
        quickCount.textContent = String(seriesGroups.length);
    }

    const sourceSeriesButton = document.getElementById('sourceSeriesBtn');

    if (sourceSeriesButton) {
        sourceSeriesButton.innerHTML = `${uiIcon('folder', 16)} Series${seriesGroups.length ? ` (${seriesGroups.length})` : ''}`;
        sourceSeriesButton.disabled = seriesGroups.length === 0;
        sourceSeriesButton.title = seriesGroups.length
            ? 'Xem Series của nguồn hiện tại'
            : 'Nguồn hiện tại chưa có Series tự nhận diện';
    }
}


let savedSeriesKeys = new Set();

let savedSeriesMap = new Map();

function setSeriesDrawerStatus(message = '', tone = 'ok', includeSeriesLink = false) {
    const statusEl = document.getElementById('seriesDrawerStatus');
    if (!statusEl) return;
    const text = String(message || '').trim();
    if (!text) {
        statusEl.hidden = true;
        statusEl.innerHTML = '';
        return;
    }
    statusEl.hidden = false;
    statusEl.className = `source-series-drawer-status is-${tone}`;
    statusEl.innerHTML = `<span>${escapeHtml(text)}</span>${includeSeriesLink ? ' <a href="/series">Xem trang Series →</a>' : ''}`;
}

function prefillSeriesCustomName(force = false) {
    const input = document.getElementById('seriesCustomNameInput');
    const select = document.getElementById('seriesSelect');
    if (!input || !select) return;
    const key = select.value || '';
    const prevKey = input.dataset.lastSeriesKey || '';
    if (!force && key === prevKey) {
        return;
    }
    input.dataset.lastSeriesKey = key;
    if (!key) {
        if (prevKey) input.value = '';
        return;
    }
    const savedEntry = savedSeriesMap.get(key) || _readLocalSavedSeries().find((s) => s.series_key === key);
    const detected = seriesGroups.find((g) => g.series_key === key);
    input.value = savedEntry?.name || detected?.name || '';
}

function syncSaveSeriesButton() {
    const btn = document.getElementById('saveOrDeleteSeriesBtn');
    const namedSaveBtn = document.getElementById('saveSeriesWithNameBtn');
    const delBtn = document.getElementById('deleteSavedSeriesBtn');
    const select = document.getElementById('seriesSelect');
    const key = select?.value || '';
    const hasCheckedVideos = selectedVideos().length > 0;
    const saved = Boolean(key && savedSeriesKeys.has(key));

    if (delBtn) {
        delBtn.hidden = !saved;
    }
    if (namedSaveBtn) {
        namedSaveBtn.disabled = false;
        const label = namedSaveBtn.querySelector('span');
        if (label) {
            label.textContent = saved
                ? 'Cập nhật tên Series'
                : (hasCheckedVideos && !key ? 'Lưu video đã chọn thành Series' : 'Lưu vào Series đã lưu');
        }
    }
    if (!btn) return;
    if (!key && !hasCheckedVideos) {
        btn.disabled = true;
        btn.classList.remove('is-saved-delete');
        btn.innerHTML = uiIcon('plus', 17);
        btn.title = 'Chọn Series hoặc tích chọn video rồi bấm + để đặt tên và lưu';
        btn.setAttribute('aria-label', btn.title);
        return;
    }
    btn.disabled = false;
    btn.classList.remove('is-saved-delete');
    btn.innerHTML = uiIcon('plus', 17);
    btn.title = saved ? 'Cập nhật tên & lưu lại Series' : 'Đặt tên và lưu vào Series đã lưu';
    btn.setAttribute('aria-label', btn.title);
}

function _readLocalSavedSeries() {
    try {
        const raw = localStorage.getItem('reupai:saved-series-v1');
        const list = JSON.parse(raw || '[]');
        return Array.isArray(list) ? list : [];
    } catch {
        return [];
    }
}

function _writeLocalSavedSeries(list) {
    try {
        localStorage.setItem('reupai:saved-series-v1', JSON.stringify(list));
    } catch {
        // ignore storage errors
    }
}

async function _syncSavedSeriesToUiState(list) {
    try {
        await apiJson('/api/library/ui-state/saved_series_v1', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ value: { series: Array.isArray(list) ? list : [] } }),
        });
    } catch {
        // ignore ui-state sync failure
    }
}

async function refreshSavedSeriesKeys() {
    const nextMap = new Map();
    for (const s of _readLocalSavedSeries()) {
        if (s?.series_key) nextMap.set(s.series_key, s);
    }
    try {
        const uiRes = await apiJson('/api/library/ui-state/saved_series_v1');
        for (const s of (uiRes?.value?.series || [])) {
            if (s?.series_key) nextMap.set(s.series_key, s);
        }
    } catch {
        // ignore missing ui-state key
    }
    try {
        const data = await apiJson('/api/library/series/saved');
        for (const s of (data?.series || [])) {
            if (s?.series_key) nextMap.set(s.series_key, s);
        }
    } catch {
        // fallback to ui-state / localStorage when Local Engine lacks /api/library/series/saved
    }
    const merged = Array.from(nextMap.values());
    if (merged.length) _writeLocalSavedSeries(merged);
    savedSeriesMap = nextMap;
    savedSeriesKeys = new Set(nextMap.keys());
    prefillSeriesCustomName();
    syncSaveSeriesButton();
}

async function saveSeriesWithCustomName() {
    const select = document.getElementById('seriesSelect');
    const nameInput = document.getElementById('seriesCustomNameInput');
    const saveBtn = document.getElementById('saveOrDeleteSeriesBtn');
    const namedBtn = document.getElementById('saveSeriesWithNameBtn');

    setSeriesDrawerStatus('');
    let key = select?.value || '';
    const customName = (nameInput?.value || '').trim();
    const detected = key ? seriesGroups.find((value) => value.series_key === key) : null;

    const allLoaded = Array.from(
        new Map(
            [...Object.values(pageCache).flat(), ...currentVideos]
                .filter((v) => v && v.video_id)
                .map((v) => [v.video_id, v])
        ).values()
    );

    let allCandidates = [];
    if (key) {
        allCandidates = allLoaded.filter((v) => v.series_key === key);
        if (!allCandidates.length) {
            allCandidates = selectedVideos();
        }
    } else {
        allCandidates = selectedVideos();
        if (!customName) {
            setSeriesDrawerStatus('Hãy nhập tên Series bạn muốn đặt trước khi lưu.', 'warn');
            nameInput?.focus();
            return;
        }
        if (!allCandidates.length) {
            // If user typed a Series name without ticking checkboxes, save all loaded videos of the current source.
            allCandidates = allLoaded;
        }
        if (!allCandidates.length) {
            setSeriesDrawerStatus('Chưa có video nào đang mở để lưu vào Series. Hãy mở nguồn video hoặc tích chọn video trước.', 'warn');
            return;
        }
        key = clientSeriesKeyFromName(customName) || `custom_${Date.now()}`;
    }

    const finalName = customName || detected?.name || key;
    const videoIds = allCandidates.map((v) => v.video_id);
    const payload = {
        series_key: key,
        name: finalName,
        source_key: detected?.source_key || allCandidates[0]?.source_key || document.getElementById('sourceUrl')?.value?.trim() || '',
        source_label: detected?.source_label || allCandidates[0]?.source_name || document.getElementById('sourceUrl')?.value?.trim() || '',
        sort_mode: 'episode_asc',
        video_ids: videoIds,
        videos: allCandidates.slice(0, 500).map((v) => ({
            ...videoLibraryPayload(v),
            series_key: key,
            series_name: finalName,
        })),
    };

    if (saveBtn) saveBtn.disabled = true;
    if (namedBtn) namedBtn.disabled = true;
    try {
        let savedEntry = null;
        try {
            const res = await apiJson('/api/library/series/saved', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
            });
            savedEntry = res?.series || null;
        } catch {
            // Fall back cleanly to /api/library/ui-state + localStorage on older Local Engine builds
        }
        const { videos: _omitVideos, ...localMeta } = payload;
        const compactVideos = (payload.videos || []).slice(0, 120);
        const entry = {
            ...(savedEntry || localMeta),
            name: finalName,
            total_count: savedEntry?.total_count ?? videoIds.length,
            pending_count: savedEntry?.pending_count ?? videoIds.length,
            videos: compactVideos,
            saved_at: Date.now(),
        };
        const next = _readLocalSavedSeries().filter((s) => s.series_key !== key);
        next.unshift(entry);
        _writeLocalSavedSeries(next);
        await _syncSavedSeriesToUiState(next);
        savedSeriesKeys.add(key);
        savedSeriesMap.set(key, entry);

        // Ensure saved custom series appears in seriesGroups & select dropdown immediately.
        const existingGroup = seriesGroups.find((g) => g.series_key === key);
        if (existingGroup) {
            existingGroup.name = finalName;
            existingGroup.count = Math.max(Number(existingGroup.count || 0), videoIds.length);
        } else {
            seriesGroups.unshift({
                series_key: key,
                name: finalName,
                source_key: payload.source_key,
                source_label: payload.source_label,
                count: videoIds.length,
                episodes: [],
                sources: [],
            });
        }

        // Also update detected series cache so /series displays videos for custom-named series too.
        try {
            const cache = JSON.parse(localStorage.getItem('reupai:detected-series-cache-v1') || '{}');
            const prevGroups = Array.isArray(cache.groups) ? cache.groups.filter((g) => g?.series_key !== key) : [];
            prevGroups.unshift({
                series_key: key,
                name: finalName,
                source_key: payload.source_key,
                source_label: payload.source_label,
                count: videoIds.length,
                episodes: [],
                sources: [],
            });
            const videosByKey = { ...(cache.videosByKey || {}), [key]: payload.videos };
            localStorage.setItem('reupai:detected-series-cache-v1', JSON.stringify({
                updatedAt: Date.now(),
                groups: prevGroups,
                videosByKey,
            }));
        } catch {}

        if (select) {
            let opt = Array.from(select.options).find((o) => o.value === key);
            const optText = `${finalName} · ${videoIds.length} phần${payload.source_label ? ` · ${payload.source_label}` : ''}`;
            if (!opt) {
                opt = document.createElement('option');
                opt.value = key;
                select.appendChild(opt);
            }
            opt.textContent = optText;
            select.value = key;
        }
        const quickCount = document.getElementById('seriesQuickCount');
        if (quickCount) quickCount.textContent = String(seriesGroups.length);
        if (nameInput) nameInput.dataset.lastSeriesKey = key;
        setSeriesDrawerStatus(`Đã lưu Series "${finalName}" (${videoIds.length} tập) vào Series đã lưu.`, 'ok', true);
        updateSourceInfo(`Đã lưu Series "${finalName}" (${videoIds.length} tập) vào Series đã lưu.`);
    } catch (err) {
        const msg = err?.message || 'Không thể lưu Series.';
        setSeriesDrawerStatus(msg, 'warn');
        updateSourceInfo(`Lỗi lưu Series: ${msg}`);
    } finally {
        syncSaveSeriesButton();
    }
}

async function deleteCurrentSavedSeries() {
    const select = document.getElementById('seriesSelect');
    const key = select?.value || '';
    if (!key || !savedSeriesKeys.has(key)) return;
    const delBtn = document.getElementById('deleteSavedSeriesBtn');
    if (delBtn) delBtn.disabled = true;
    try {
        try {
            await apiJson(`/api/library/series/saved/${encodeURIComponent(key)}`, { method: 'DELETE' });
        } catch (err) {
            if (!/not found|404/i.test(String(err?.message || ''))) throw err;
        }
        const nextList = _readLocalSavedSeries().filter((s) => s.series_key !== key);
        _writeLocalSavedSeries(nextList);
        await _syncSavedSeriesToUiState(nextList);
        savedSeriesKeys.delete(key);
        savedSeriesMap.delete(key);
        setSeriesDrawerStatus('Đã xóa Series khỏi danh sách đã lưu.', 'warn');
        updateSourceInfo('Đã xóa Series khỏi danh sách đã lưu.');
    } catch (err) {
        setSeriesDrawerStatus(err?.message || 'Không thể xóa Series đã lưu.', 'warn');
    } finally {
        if (delBtn) delBtn.disabled = false;
        syncSaveSeriesButton();
    }
}

async function toggleSaveCurrentSeries() {
    const nameInput = document.getElementById('seriesCustomNameInput');
    if (nameInput && !nameInput.value.trim()) {
        prefillSeriesCustomName();
        nameInput.focus();
        nameInput.select?.();
        return;
    }
    await saveSeriesWithCustomName();
}

function focusSeriesPicker(toggle = true) {
    const drawer = document.getElementById('sourceSeriesDrawer');
    const select = document.getElementById('seriesSelect');
    const quickBtn = document.getElementById('seriesQuickBtn');
    if (drawer) {
        const nextHidden = toggle ? !drawer.hidden : false;
        drawer.hidden = nextHidden;
        quickBtn?.classList.toggle('active', !nextHidden);
        if (!nextHidden) {
            refreshSavedSeriesKeys();
            select?.focus();
        }
        return;
    }
    if (!select) return;
    const details = select.closest('details');
    if (details) details.open = true;
    refreshSavedSeriesKeys();
    select.focus();
}


async function openSeriesUi() {

    const key = (
        document
        .getElementById(
            'seriesSelect'
        )
        .value
    );

    if (!key) {

        alert(
            'Chọn series.'
        );

        return;
    }

    const item = (
        seriesGroups.find(
            value =>
                value.series_key
                === key
        )
    );

    const localVideos = allCachedPageVideos().filter(
        video => video.series_key === key
    );

    if (currentView === 'source' && (localVideos.length || currentSourceUrl())) {
        activeSeriesKey = key;
        currentPage = 1;
        updateViewLabel(item?.name || 'Series');
        syncClearFiltersButton();
        await searchSourceVideos(1);
        return;
    }

    currentView =
        'series';

    await loadLibraryView(
        {
            series:
                key
        },
        (
            ''
            + (
                item?.name
                || 'Series'
            )
        )
    );
}


async function hydrateCurrentLibraryMeta() {

    const ids = (
        currentVideos
        .map(
            item =>
                item.video_id
        )
        .filter(
            Boolean
        )
    );

    if (!ids.length) {
        return;
    }

    try {

        const data = (
            await apiJson(
                (
                    '/api/library/meta?ids='
                    + encodeURIComponent(
                        ids.join(
                            ','
                        )
                    )
                )
            )
        );

        const meta = (
            data.meta
            || {}
        );

        for (
            const video
            of currentVideos
        ) {

            const item = (
                meta[
                    video.video_id
                ]
                || {}
            );

            video.favorite =
                !!item.favorite;

            video.collection_ids =
                (
                    item.collection_ids
                    || []
                );
        }

    } catch (
        error
    ) {

        console.warn(
            'hydrateCurrentLibraryMeta:',
            error
        );
    }
}



// =========================================================
// V13.1 MULTI SELECT + MANUAL QUEUE
// =========================================================

function ensureBatchBar() {

    if (
        document.getElementById(
            'batchBar'
        )
    ) {
        renderBatchBar();
        return;
    }

    const bar = (
        document.createElement(
            'div'
        )
    );

    bar.id =
        'batchBar';

    bar.className =
        'batch-bar';

    bar.innerHTML = `
        <span
            class="batch-count"
            id="batchCount"
        >
            0 video
        </span>

        <span
            class="batch-progress"
            id="batchProgress"
        ></span>

        <button
            type="button"
            id="batchStop"
            title="Ngừng xử lý hàng loạt và dừng video đang chạy"
        >
            ■ Dừng hàng loạt
        </button>

        <button
            type="button"
            class="green batch-action"
            id="batchSubtitle"
        >
            ${PROCESSING_STAR_BORDER}
            Vietsub
        </button>

        <button
            type="button"
            class="orange batch-action"
            id="batchVoice"
        >
            ${PROCESSING_STAR_BORDER}
            Voice
        </button>

        <button
            type="button"
            class="batch-action batch-auto-publish-trigger"
            id="batchAutoPublishBtn"
            title="Xử lý hàng loạt + AI đề xuất nội dung Tập 1..N + Gắn ảnh bìa từng tập + Tự động đăng MXH 100%"
        >
            ${PROCESSING_STAR_BORDER}
            <span class="three-platform-icons" aria-hidden="true">${threePlatformSvgs(12)}</span>
            <span>Xử lý &amp; Tự động đăng</span>
        </button>

        <button
            type="button"
            class="secondary batch-action"
            id="batchDownload"
        >
            ${PROCESSING_STAR_BORDER}
            Tải
        </button>

        ${isQueueWorkspace ? `
        <button
            type="button"
            class="secondary batch-action"
            id="batchRemoveQueue"
            title="Xóa các video đã chọn khỏi hàng đợi"
        >
            ${PROCESSING_STAR_BORDER}
            Xóa khỏi hàng đợi
        </button>
        ` : `
        <button
            type="button"
            class="secondary batch-action"
            id="batchEnqueue"
            title="Đẩy các video đã chọn vào trang Hàng đợi xử lý"
        >
            ${PROCESSING_STAR_BORDER}
            + Đẩy vào hàng đợi
        </button>
        `}

        <select
            id="batchCollectionSelect"
            class="batch-collection-select"
            aria-label="Chọn Collection để lưu"
        >
            ${collectionOptionsHtml([])}
        </select>

        <button
            type="button"
            class="secondary batch-action"
            id="batchAddCollection"
            title="Lưu các video đã chọn vào Collection"
        >
            ${PROCESSING_STAR_BORDER}
            Lưu Collection
        </button>

        <button
            type="button"
            class="secondary"
            id="batchClear"
        >
            ${PROCESSING_STAR_BORDER}
            Bỏ chọn
        </button>
    `;

    document.body.appendChild(
        bar
    );

    if (collections.length) {
        const batchSelect = document.getElementById('batchCollectionSelect');
        if (batchSelect) {
            batchSelect.innerHTML = collectionOptionsHtml([]);
        }
    }

    document
    .getElementById(
        'batchSubtitle'
    )
    .onclick = () => {

        runSelectedQueue(
            'subtitle'
        );
    };


    document
    .getElementById(
        'batchVoice'
    )
    .onclick = () => {

        runSelectedQueue(
            'voiceover'
        );
    };

    const autoPublishBtn = document.getElementById('batchAutoPublishBtn');
    if (autoPublishBtn) {
        autoPublishBtn.onclick = () => {
            openBatchAutoPublishDialog();
        };
    }


    document
    .getElementById(
        'batchDownload'
    )
    .onclick = () => {

        downloadSelectedVideos();
    };

    const batchEnqueueBtn = document.getElementById('batchEnqueue');
    if (batchEnqueueBtn) {
        batchEnqueueBtn.onclick = async () => {
            const picked = selectedVideos();
            if (!picked.length) return;
            batchEnqueueBtn.disabled = true;
            try {
                await enqueueVideosFromSources(picked, 'voiceover');
                clearSelectedVideos();
                renderVideos();
            } catch (err) {
                alert(err?.message || 'Không đẩy được các video đã chọn vào hàng đợi.');
            } finally {
                batchEnqueueBtn.disabled = false;
            }
        };
    }

    const batchRemoveQueueBtn = document.getElementById('batchRemoveQueue');
    if (batchRemoveQueueBtn) {
        batchRemoveQueueBtn.onclick = async () => {
            const picked = selectedVideos();
            if (!picked.length) return;
            batchRemoveQueueBtn.disabled = true;
            try {
                for (const item of picked) {
                    if (item.queue_status === 'running') continue;
                    await controlQueueFromCard('remove', item.queue_item_id || null, item.video_id);
                }
                clearSelectedVideos();
            } catch (err) {
                alert(err?.message || 'Không xóa được các video đã chọn khỏi hàng đợi.');
            } finally {
                batchRemoveQueueBtn.disabled = false;
            }
        };
    }


    document
    .getElementById(
        'batchAddCollection'
    )
    .onclick = () => {

        addSelectedToCollection();
    };


    document
    .getElementById(
        'batchClear'
    )
    .onclick = () => {

        clearSelectedVideos();
    };

    const batchStopBtn = document.getElementById('batchStop');
    if (batchStopBtn) {
        batchStopBtn.onclick = () => {
            void stopAllBatchProcessing();
        };
    }

    renderBatchBar();
}

async function stopAllBatchProcessing() {
    batchStopRequested = true;
    batchAutoPublishStopRequested = true;
    const stopBtn = document.getElementById('batchStop');
    if (stopBtn) stopBtn.disabled = true;
    if (batchRunning) {
        renderBatchBar('Đang dừng hàng loạt…');
    }
    const runningTargets = currentVideos.filter(
        (v) => v?.processing || v?.queue_status === 'running',
    );
    for (const target of runningTargets) {
        const card = resolveLiveCard(target.video_id, null);
        await stopVideoProcess(target, card).catch(() => {});
    }
}


function selectedVideos() {

    return (
        currentVideos.filter(
            video =>
                selectedVideoIds.has(
                    String(
                        video.video_id
                    )
                )
        )
    );
}


function setVideoSelected(
    videoId,
    selected
) {

    const key = String(
        videoId
    );

    if (selected) {

        selectedVideoIds.add(
            key
        );

    } else {

        selectedVideoIds.delete(
            key
        );
    }

    renderBatchBar();
}


function clearSelectedVideos() {

    selectedVideoIds.clear();

    for (
        const checkbox
        of document.querySelectorAll(
            '.video-select'
        )
    ) {

        checkbox.checked =
            false;
    }

    renderBatchBar();
}


function selectVisibleVideos() {

    const cards = [
        ...document.querySelectorAll(
            '.compact-video-card'
        )
    ];

    if (!cards.length) {
        return;
    }

    const allSelected = (
        cards.every(
            card =>
                selectedVideoIds.has(
                    String(
                        card.dataset.videoId
                    )
                )
        )
    );

    for (
        const card
        of cards
    ) {

        const key = String(
            card.dataset.videoId
        );

        const checkbox = (
            card.querySelector(
                '.video-select'
            )
        );

        if (allSelected) {

            selectedVideoIds.delete(
                key
            );

            if (checkbox) {
                checkbox.checked =
                    false;
            }

        } else {

            selectedVideoIds.add(
                key
            );

            if (checkbox) {
                checkbox.checked =
                    true;
            }
        }
    }

    renderBatchBar();
}


function renderBatchBar(
    message = ''
) {

    const bar = (
        document.getElementById(
            'batchBar'
        )
    );

    if (!bar) {
        return;
    }

    if (!batchRunning) {
        const validIds = new Set(
            currentVideos.map(v => String(v.video_id)),
        );
        for (const id of [...selectedVideoIds]) {
            if (!validIds.has(String(id))) {
                selectedVideoIds.delete(id);
            }
        }
    }

    const count = (
        selectedVideos().length
    );

    bar.classList.toggle(
        'open',
        count > 0 || batchRunning
    );

    bar.classList.toggle(
        'running',
        batchRunning
    );

    const stopBtnEl = document.getElementById('batchStop');
    if (stopBtnEl && !batchRunning) {
        stopBtnEl.disabled = false;
    }

    try {
        window.dispatchEvent(new CustomEvent('reupai:batch-state', { detail: { running: batchRunning } }));
    } catch {}

    const countElement = (
        document.getElementById(
            'batchCount'
        )
    );

    if (countElement) {

        countElement.textContent =
            (
                `${count} video`
            );
    }
    syncSaveSeriesButton();

    const progress = (
        document.getElementById(
            'batchProgress'
        )
    );

    if (progress) {

        progress.textContent =
            message;
    }

    const selectButton = (
        document.getElementById(
            'selectVisibleBtn'
        )
    );

    if (selectButton) {

        const cards = [
            ...document.querySelectorAll(
                '.compact-video-card'
            )
        ];

        const allSelected = (
            cards.length > 0
            && cards.every(
                card =>
                    selectedVideoIds.has(
                        String(
                            card.dataset.videoId
                        )
                    )
            )
        );

        selectButton.textContent =
            (
                allSelected
                ? 'Bỏ chọn trang'
                : 'Chọn trang'
            );
    }
}


function resolveSavedBatchProcessConfig(presetName = '', mode = '') {
    const baseDefaults = {
        ...processConfigDefaults(),
        ...(mode ? { original_volume: 1 } : {}),
    };
    const presets = readPresetsLocal(localStorage);
    if (presetName && presets[presetName]) {
        return buildProcessPayloadFromSavedPreset(presets[presetName], baseDefaults);
    }
    const activePref = readActivePresetPref(localStorage);
    const lastSaved = activePref.autoRemember ? readLastConfigLocal(localStorage) : null;
    if (lastSaved?.config) {
        const cfg = (
            mode && lastSaved.config.process_mode && lastSaved.config.process_mode !== mode
                ? { ...lastSaved.config, processOriginalVolume: undefined }
                : lastSaved.config
        );
        return buildProcessPayloadFromSavedPreset(cfg, baseDefaults);
    }
    if (activePref.name && presets[activePref.name]) {
        return buildProcessPayloadFromSavedPreset(presets[activePref.name], baseDefaults);
    }
    return baseDefaults;
}

async function runSelectedQueue(
    mode
) {

    if (batchRunning) {
        return;
    }

    const videos = (
        selectedVideos()
    );

    if (!videos.length) {
        return;
    }

    batchRunning =
        true;
    batchStopRequested = false;

    renderBatchBar(
        `0/${videos.length}`
    );

    const batchProcessConfig = resolveSavedBatchProcessConfig('', mode);

    try {

        // Co y chay TUAN TU:
        // mot video xong moi den video ke.
        // Tranh CPU/GPU/RAM bi tranh chap.
        for (
            let index = 0;
            index < videos.length;
            index += 1
        ) {
            if (batchStopRequested || signal?.aborted) {
                break;
            }

            const video = (
                videos[
                    index
                ]
            );

            renderBatchBar(
                (
                    `${index + 1}/${videos.length}`
                    + ` · ${video.video_id}`
                )
            );

            let card = (
                document.querySelector(
                    `.compact-video-card[data-video-id="${CSS.escape(String(video.video_id))}"]`
                )
            );

            if (!card) {

                renderVideos();

                card = (
                    document.querySelector(
                        `.compact-video-card[data-video-id="${CSS.escape(String(video.video_id))}"]`
                    )
                );
            }

            if (!card) {
                continue;
            }

            try {

                await processVideo(
                    video,
                    card,
                    mode,
                    batchProcessConfig
                );

            } catch (
                error
            ) {

                console.warn(
                    'Batch process:',
                    video.video_id,
                    error
                );
            }
            if (batchStopRequested || signal?.aborted) {
                break;
            }
        }

    } finally {

        batchRunning =
            false;

        renderBatchBar(
            batchStopRequested ? 'Đã dừng hàng loạt' : 'Hoàn tất'
        );

        setTimeout(
            () => {

                renderBatchBar();

            },
            1200
        );

        await hydrateCurrentLibraryMeta();

        saveUiState();
    }
}

function ensureCopyrightReportDialog() {
    let dialog = document.getElementById('copyrightReportDialog');
    if (dialog) return dialog;

    dialog = document.createElement('dialog');
    dialog.id = 'copyrightReportDialog';
    dialog.className = 'copyright-report-dialog';
    dialog.innerHTML = `
        <div class="copyright-report-shell">
            <header class="batch-ap-header">
                <div class="batch-ap-header-copy">
                    <small class="batch-ap-eyebrow">KIỂM TRA CONTENT ID YOUTUBE</small>
                    <h2 class="cr-dialog-heading">
                        <span class="process-copyright-icon-box" aria-hidden="true">${copyrightIconSvg('shield', 15)}</span>
                        <span>Tra cứu Bản quyền Video &amp; Nhạc</span>
                    </h2>
                    <p id="crDialogTitle"></p>
                </div>
                <button type="button" class="batch-ap-close-btn" id="crDialogCloseBtn" aria-label="Đóng">×</button>
            </header>
            <div class="copyright-report-body">
                <div class="copyright-report-top">
                    <span class="process-copyright-badge" id="crOverallBadge"><i class="cr-status-dot"></i><span>Đang kiểm tra…</span></span>
                    <span class="process-copyright-pill" id="crMusicPill">${copyrightIconSvg('music', 13)}<span>Nhạc: --</span></span>
                    <span class="process-copyright-pill" id="crVisualPill">${copyrightIconSvg('film', 13)}<span>Hình ảnh: --</span></span>
                </div>
                <div class="copyright-report-music-box" id="crDetectedMusic"></div>
                <div class="copyright-report-section">
                    <h4>Cảnh báo &amp; Nguy cơ phát hiện</h4>
                    <ul id="crWarningsList"></ul>
                </div>
                <div class="copyright-report-section">
                    <h4>Khuyến nghị xử lý để né Bản quyền YouTube</h4>
                    <ul id="crRecommendationsList"></ul>
                </div>
                <div id="crApiKeysPanel" class="cr-api-keys-panel" hidden>
                    <label>
                        <span>AudD API Token</span>
                        <input type="password" id="crKeyAudd" placeholder="Tùy chọn (audd.io)">
                    </label>
                    <label>
                        <span>ACRCloud Host</span>
                        <input type="text" id="crKeyAcrHost" placeholder="identify-ap-southeast-1.acrcloud.com">
                    </label>
                    <label>
                        <span>ACRCloud Access Key</span>
                        <input type="text" id="crKeyAcrAccess" placeholder="Access Key">
                    </label>
                    <label>
                        <span>ACRCloud Access Secret</span>
                        <input type="password" id="crKeyAcrSecret" placeholder="Access Secret">
                    </label>
                    <div style="grid-column:1 / -1;display:flex;justify-content:flex-end;gap:8px;margin-top:4px;">
                        <button type="button" class="btn primary" id="crSaveApiKeysBtn" style="padding:5px 12px;font-size:12px;">Lưu API Keys</button>
                    </div>
                </div>
            </div>
            <footer class="batch-ap-footer">
                <span id="crFooterStatus">Phân tích dựa trên metadata, cấu hình âm thanh và AI kiểm tra mẫu nhạc/hình.</span>
                <div class="batch-ap-footer-btns">
                    <button type="button" class="btn secondary" id="crApiKeysBtn" title="Nhập AudD / ACRCloud API key để nhận diện chính xác tên bài hát bản quyền">
                        <span>API Quét Nhạc</span>
                    </button>
                    <button type="button" class="btn secondary" id="crYoutubeCheckBtn" title="Đăng video thành phẩm lên YouTube ở chế độ Riêng tư để lấy kết quả kiểm tra Content ID thật">
                        ${copyrightIconSvg('shield', 14)}<span>Kiểm tra thật YouTube (Riêng tư)</span>
                    </button>
                    <button type="button" class="btn secondary" id="crDeepScanBtn">${copyrightIconSvg('scan', 14)}<span>Quét sâu Nhạc &amp; Hình (AI)</span></button>
                    <button type="button" class="btn primary" id="crOpenSafeConfigBtn">${copyrightIconSvg('bolt', 14)}<span>Mở thiết lập Né Bản Quyền</span></button>
                </div>
            </footer>
        </div>
    `;
    document.body.appendChild(dialog);
    return dialog;
}

async function openCopyrightReportDialog(video, card) {
    if (!video) return;
    const dialog = ensureCopyrightReportDialog();
    const titleEl = dialog.querySelector('#crDialogTitle');
    const overallBadge = dialog.querySelector('#crOverallBadge');
    const musicPill = dialog.querySelector('#crMusicPill');
    const visualPill = dialog.querySelector('#crVisualPill');
    const detectedMusicEl = dialog.querySelector('#crDetectedMusic');
    const warningsList = dialog.querySelector('#crWarningsList');
    const recsList = dialog.querySelector('#crRecommendationsList');
    const footerStatus = dialog.querySelector('#crFooterStatus');
    const deepScanBtn = dialog.querySelector('#crDeepScanBtn');
    const ytCheckBtn = dialog.querySelector('#crYoutubeCheckBtn');
    const apiKeysBtn = dialog.querySelector('#crApiKeysBtn');
    const openSafeBtn = dialog.querySelector('#crOpenSafeConfigBtn');
    const closeBtn = dialog.querySelector('#crDialogCloseBtn');
    const apiKeysPanel = dialog.querySelector('#crApiKeysPanel');
    const saveApiKeysBtn = dialog.querySelector('#crSaveApiKeysBtn');
    if (apiKeysBtn && apiKeysPanel) {
        apiKeysBtn.onclick = () => {
            const cur = readSavedApiKeys();
            const auddEl = dialog.querySelector('#crKeyAudd');
            const hostEl = dialog.querySelector('#crKeyAcrHost');
            const accEl = dialog.querySelector('#crKeyAcrAccess');
            const secEl = dialog.querySelector('#crKeyAcrSecret');
            if (auddEl) auddEl.value = cur.audd_api_token || '';
            if (hostEl) hostEl.value = cur.acrcloud_host || '';
            if (accEl) accEl.value = cur.acrcloud_access_key || '';
            if (secEl) secEl.value = cur.acrcloud_access_secret || '';
            apiKeysPanel.hidden = !apiKeysPanel.hidden;
        };
    }
    if (saveApiKeysBtn && apiKeysPanel) {
        saveApiKeysBtn.onclick = () => {
            const cur = readSavedApiKeys();
            try {
                localStorage.setItem('reupai:api-keys', JSON.stringify({
                    ...cur,
                    audd_api_token: (dialog.querySelector('#crKeyAudd')?.value || '').trim(),
                    acrcloud_host: (dialog.querySelector('#crKeyAcrHost')?.value || '').trim(),
                    acrcloud_access_key: (dialog.querySelector('#crKeyAcrAccess')?.value || '').trim(),
                    acrcloud_access_secret: (dialog.querySelector('#crKeyAcrSecret')?.value || '').trim(),
                }));
                apiKeysPanel.hidden = true;
                footerStatus.textContent = '✓ Đã lưu API Keys quét nhạc (lưu cục bộ trên trình duyệt).';
            } catch {}
        };
    }

    titleEl.textContent = video.title || video.video_id;

    const currentSavedCfg = resolveSavedBatchProcessConfig();
    const readSavedApiKeys = () => {
        try {
            const raw = localStorage.getItem('reupai:api-keys');
            return raw ? JSON.parse(raw) : {};
        } catch {
            return {};
        }
    };
    const buildPayload = () => {
        const keys = readSavedApiKeys();
        return {
            video_id: video.video_id,
            channel: video.channel_key || 'default',
            title: video.title || video.video_id || '',
            description: video.description || '',
            url: video.url || '',
            track: video.track || video.music_title || '',
            artist: video.artist || video.music_author || '',
            license: video.license || '',
            mode: 'voiceover',
            original_volume: Number(currentSavedCfg.original_volume ?? 0.15),
            music_url: currentSavedCfg.music_url || '',
            auto_brand_blur: Boolean(currentSavedCfg.auto_brand_blur),
            has_blur_region: Boolean(currentSavedCfg.blur_region),
            audd_api_token: keys.audd_api_token || '',
            acrcloud_host: keys.acrcloud_host || '',
            acrcloud_access_key: keys.acrcloud_access_key || '',
            acrcloud_access_secret: keys.acrcloud_access_secret || '',
        };
    };

    const renderReport = (report) => {
        const riskVi = (level) => (level === 'high' ? 'Nguy cơ cao' : level === 'medium' ? 'Cần lưu ý' : 'An toàn');
        overallBadge.innerHTML = `<i class="cr-status-dot"></i><span>${escapeHtml(report.badge_label || 'An toàn')}</span>`;
        overallBadge.dataset.risk = report.overall_risk || 'low';
        musicPill.innerHTML = `${copyrightIconSvg('music', 13)}<span>Bản quyền Nhạc: ${escapeHtml(riskVi(report.music_risk))} (${Number(report.music_score || 0)}%)</span>`;
        musicPill.dataset.risk = report.music_risk || 'low';
        visualPill.innerHTML = `${copyrightIconSvg('film', 13)}<span>Bản quyền Hình: ${escapeHtml(riskVi(report.visual_risk))} (${Number(report.visual_score || 0)}%)</span>`;
        visualPill.dataset.risk = report.visual_risk || 'low';
        detectedMusicEl.textContent = `Nhận diện âm thanh/nhạc: ${report.detected_music || 'Chưa phát hiện nhạc thương mại rủi ro cao'}`;

        warningsList.replaceChildren();
        const wItems = [
            ...(Array.isArray(report.warnings) ? report.warnings : []),
            ...(Array.isArray(report.music_reasons) ? report.music_reasons : []),
            ...(Array.isArray(report.visual_reasons) ? report.visual_reasons : []),
        ];
        wItems.forEach((msg) => {
            const li = document.createElement('li');
            li.textContent = msg;
            warningsList.appendChild(li);
        });

        recsList.replaceChildren();
        (Array.isArray(report.recommendations) ? report.recommendations : []).forEach((msg) => {
            const li = document.createElement('li');
            li.textContent = msg;
            recsList.appendChild(li);
        });

        footerStatus.textContent = report.scan_note
            || (report.ai_scanned
                ? 'Đã quét sâu âm thanh & khung hình bằng AI Gemini.'
                : 'Đã kiểm tra nhanh thông tin nguồn. Bấm "Quét sâu Nhạc & Hình (AI)" để phân tích sâu bằng Gemini.');
    };

    renderReport(analyzeVideoCopyrightRisk(buildPayload()));

    closeBtn.onclick = () => dialog.close();
    dialog.onclick = (ev) => {
        if (ev.target === dialog) dialog.close();
    };

    deepScanBtn.onclick = async () => {
        deepScanBtn.disabled = true;
        deepScanBtn.innerHTML = `${copyrightIconSvg('scan', 14)}<span>Đang quét Nhạc &amp; Hình…</span>`;
        footerStatus.textContent = 'Đang gửi AI Gemini phân tích bản quyền Video & Nhạc…';
        try {
            const reqJson = (path, opts) => window.reupEngineClient.json(path, opts);
            let previewUrl = '';
            if (video.downloaded && window.reupEngineClient?.mediaUrl) {
                try {
                    previewUrl = await window.reupEngineClient.mediaUrl(
                        `/api/preview/source/${encodeURIComponent(video.video_id)}?channel=${encodeURIComponent(video.channel || video.channel_key || 'default')}`,
                    );
                } catch {}
            }
            const report = await checkVideoCopyrightWithEngine(reqJson, {
                ...buildPayload(),
                preview_url: previewUrl,
                use_ai: true,
            });
            renderReport(report);
        } finally {
            deepScanBtn.disabled = false;
            deepScanBtn.innerHTML = `${copyrightIconSvg('scan', 14)}<span>Quét sâu Nhạc &amp; Hình (AI)</span>`;
        }
    };

    openSafeBtn.onclick = async () => {
        dialog.close();
        const targetCard = card || document.querySelector(
            `.compact-video-card[data-video-id="${CSS.escape(String(video.video_id))}"]`,
        );
        if (targetCard) {
            await openProcessConfig(video, targetCard, 'voiceover');
            const cfgDialog = document.getElementById('processConfigDialog');
            cfgDialog?.querySelector('#processCopyrightFixBtn')?.click();
        }
    };

    if (ytCheckBtn) {
        ytCheckBtn.onclick = async () => {
            const renderMode = video.has_voice_result ? 'voiceover' : (video.has_subtitle_result ? 'subtitle' : '');
            if (!renderMode) {
                footerStatus.textContent = 'Cần xử lý/render thành phẩm trước khi đăng nháp Riêng tư lên YouTube để kiểm tra.';
                return;
            }
            ytCheckBtn.disabled = true;
            ytCheckBtn.innerHTML = `${copyrightIconSvg('shield', 14)}<span>Đang đăng Riêng tư…</span>`;
            footerStatus.textContent = 'Đang kiểm tra kết nối kênh YouTube…';
            try {
                const conn = await youtubeRequest(window.reupEngineClient, 'connection');
                if (!conn?.connected || !conn?.channel?.id) {
                    footerStatus.textContent = 'Bạn chưa kết nối kênh YouTube. Hãy mở "Đăng MXH" để kết nối kênh trước.';
                    return;
                }
                const requestId = crypto.randomUUID();
                footerStatus.textContent = 'Đang upload video thành phẩm ở chế độ Riêng tư lên YouTube…';
                const uploadInit = await youtubeRequest(window.reupEngineClient, 'uploads', {
                    method: 'POST',
                    body: JSON.stringify({
                        channel: video.channel_key || 'default',
                        video_id: video.video_id,
                        mode: renderMode,
                        channel_id: conn.channel.id,
                        request_id: requestId,
                        title: `[Draft Check] ${String(video.title || video.video_id).slice(0, 80)}`,
                        description: 'Private copyright pre-check via ReupAI',
                        tags: ['reupai', 'check'],
                        privacy: 'private',
                        made_for_kids: false,
                        confirmed: true,
                    }),
                });
                let job = uploadInit;
                for (let attempt = 0; attempt < 40; attempt += 1) {
                    if (job?.state === 'completed' || job?.state === 'failed') break;
                    await new Promise(r => setTimeout(r, 2500));
                    job = await youtubeRequest(
                        window.reupEngineClient,
                        `uploads/${encodeURIComponent(job?.id || requestId)}`,
                    );
                }
                if (job?.state !== 'completed' || !job?.youtube_video_id) {
                    footerStatus.textContent = job?.error || 'Upload kiểm tra YouTube chưa hoàn tất.';
                    return;
                }
                const ytId = job.youtube_video_id;
                const studioUrl = `https://studio.youtube.com/video/${encodeURIComponent(ytId)}/copyright`;
                let statusNote = 'Đã tải lên Riêng tư thành công.';
                try {
                    await new Promise(r => setTimeout(r, 3000));
                    const st = await youtubeRequest(
                        window.reupEngineClient,
                        `videos/${encodeURIComponent(ytId)}/status`,
                    );
                    if (st?.processing_status) {
                        statusNote = `Xử lý YouTube: ${st.processing_status}${st.has_copyright_restriction ? ' · CÓ CẢNH BÁO BẢN QUYỀN' : ' · Chưa thấy chặn bản quyền'}.`;
                    }
                } catch {}
                footerStatus.innerHTML = `${escapeHtml(statusNote)} <a href="${studioUrl}" target="_blank" rel="noopener noreferrer" style="color:#60a5fa;text-decoration:underline;margin-left:6px;">Mở YouTube Studio (Copyright Checks) ↗</a>`;
            } catch (err) {
                footerStatus.textContent = err?.message || 'Lỗi kiểm tra YouTube.';
            } finally {
                ytCheckBtn.disabled = false;
                ytCheckBtn.innerHTML = `${copyrightIconSvg('shield', 14)}<span>Kiểm tra thật YouTube (Riêng tư)</span>`;
            }
        };
    }

    if (!dialog.open) dialog.showModal();
}

function ensureShortsHighlightDialog() {
    let dialog = document.getElementById('shortsHighlightDialog');
    if (dialog) return dialog;
    dialog = document.createElement('dialog');
    dialog.id = 'shortsHighlightDialog';
    dialog.className = 'batch-ap-dialog';
    dialog.style.maxWidth = '680px';
    dialog.innerHTML = `
        <div class="batch-ap-shell" style="padding:20px;">
            <header class="batch-ap-header" style="margin-bottom:14px;">
                <div class="batch-ap-header-copy">
                    <small class="batch-ap-eyebrow">AI VIRAL SHORTS CUTTER (9:16)</small>
                    <h2 id="shortsDialogTitle" style="margin:4px 0;">Gợi ý đoạn Highlight &amp; Cắt Shorts 9:16</h2>
                    <p style="margin:0;opacity:0.78;font-size:13px;">AI tự chọn các đoạn cao trào 15–55 giây từ lời thoại và xuất video dọc 1080×1920.</p>
                </div>
                <button type="button" class="batch-ap-close-btn" id="shortsCloseBtn" aria-label="Đóng">×</button>
            </header>
            <div id="shortsStatusLine" style="font-size:13px;margin-bottom:12px;color:#93c5fd;">Đang phân tích nội dung…</div>
            <div id="shortsListContainer" style="display:flex;flex-direction:column;gap:10px;max-height:55vh;overflow-y:auto;"></div>
            <footer class="batch-ap-footer" style="margin-top:16px;">
                <span style="font-size:12px;opacity:0.75;">Video Shorts cắt ra được lưu trong thư mục <code>shorts/</code> của job.</span>
                <div class="batch-ap-footer-btns">
                    <button type="button" class="btn secondary" id="shortsRefreshBtn">Gợi ý lại (AI)</button>
                    <button type="button" class="btn primary" id="shortsDoneBtn">Đóng</button>
                </div>
            </footer>
        </div>
    `;
    document.body.appendChild(dialog);
    return dialog;
}

async function openShortsHighlightDialog(video, card) {
    if (!video) return;
    const dialog = ensureShortsHighlightDialog();
    const titleEl = dialog.querySelector('#shortsDialogTitle');
    const statusEl = dialog.querySelector('#shortsStatusLine');
    const listEl = dialog.querySelector('#shortsListContainer');
    const refreshBtn = dialog.querySelector('#shortsRefreshBtn');
    const closeBtn = dialog.querySelector('#shortsCloseBtn');
    const doneBtn = dialog.querySelector('#shortsDoneBtn');

    titleEl.textContent = `Shorts 9:16 · ${video.title || video.video_id}`;
    closeBtn.onclick = () => dialog.close();
    doneBtn.onclick = () => dialog.close();
    dialog.onclick = (ev) => { if (ev.target === dialog) dialog.close(); };

    const renderClips = (clips) => {
        listEl.replaceChildren();
        if (!Array.isArray(clips) || !clips.length) {
            listEl.innerHTML = '<div style="padding:16px;text-align:center;opacity:0.75;">Chưa có đoạn highlight gợi ý. Hãy xử lý video trước để có phụ đề SRT.</div>';
            return;
        }
        clips.forEach((clip, idx) => {
            const row = document.createElement('div');
            row.className = 'shorts-clip-card';
            const start = Number(clip.start || 0).toFixed(1);
            const end = Number(clip.end || 30).toFixed(1);
            const dur = Math.max(1, Math.round(Number(end) - Number(start)));
            row.innerHTML = `
                <div style="flex:1;min-width:0;">
                    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                        <span style="font-weight:600;font-size:14px;color:#f8fafc;">#${idx + 1} · ${escapeHtml(clip.hook_title || 'Đoạn cao trào')}</span>
                        <span class="shorts-score-badge">Viral ${Number(clip.score || 85)}/100</span>
                    </div>
                    <div style="font-size:12px;color:#94a3b8;margin-top:4px;">⏱ ${start}s → ${end}s (${dur}s)</div>
                    <div style="font-size:12px;color:#cbd5e1;margin-top:4px;">${escapeHtml(clip.reason || '')}</div>
                </div>
                <div style="display:flex;flex-direction:column;gap:6px;flex-shrink:0;">
                    <button type="button" class="btn primary shorts-cut-btn" style="white-space:nowrap;">Cắt 9:16 &amp; Tải về</button>
                    <button type="button" class="btn secondary shorts-copy-hook-btn" style="white-space:nowrap;font-size:11.5px;padding:4px 8px;">Copy Hook</button>
                </div>
            `;
            const copyHookBtn = row.querySelector('.shorts-copy-hook-btn');
            if (copyHookBtn) {
                copyHookBtn.onclick = async () => {
                    try {
                        await window.navigator.clipboard.writeText(String(clip.hook_title || ''));
                        copyHookBtn.textContent = '✓ Đã copy';
                        setTimeout(() => { copyHookBtn.textContent = 'Copy Hook'; }, 1500);
                    } catch {}
                };
            }
            const cutBtn = row.querySelector('.shorts-cut-btn');
            cutBtn.onclick = async () => {
                cutBtn.disabled = true;
                cutBtn.textContent = 'Đang cắt 9:16…';
                try {
                    const res = await window.reupEngineClient.json('/api/shorts/highlights', {
                        method: 'POST',
                        body: JSON.stringify({
                            video_id: video.video_id,
                            channel: video.channel_key || 'default',
                            mode: video.has_voice_result ? 'voiceover' : 'subtitle',
                            clips: [clip],
                            cut: true,
                            clip_index: 0,
                        }),
                    });
                    const dl = res?.clips?.[0]?.download_url;
                    if (dl && window.reupEngineClient?.mediaUrl) {
                        const url = await window.reupEngineClient.mediaUrl(dl);
                        const a = document.createElement('a');
                        a.href = url;
                        a.download = `${video.video_id}_short_${idx + 1}.mp4`;
                        document.body.appendChild(a);
                        a.click();
                        a.remove();
                        cutBtn.textContent = '✓ Đã tải 9:16';
                    } else {
                        cutBtn.textContent = '✓ Đã cắt xong';
                    }
                } catch (err) {
                    statusEl.textContent = err?.status === 404
                        ? 'Cần cập nhật Local Engine mới để cắt MP4 9:16 tự động (gợi ý AI vẫn hoạt động).'
                        : (err?.message || 'Lỗi cắt Shorts.');
                    cutBtn.textContent = 'Thử lại';
                    cutBtn.disabled = false;
                }
            };
            listEl.appendChild(row);
        });
    };

    const loadHighlights = async () => {
        statusEl.textContent = 'Đang dùng AI phân tích các đoạn có khả năng viral cao nhất…';
        refreshBtn.disabled = true;
        listEl.replaceChildren();
        try {
            const data = await window.reupEngineClient.json('/api/shorts/highlights', {
                method: 'POST',
                body: JSON.stringify({
                    video_id: video.video_id,
                    channel: video.channel_key || 'default',
                    title: video.title || video.video_id || '',
                    duration_seconds: Number(video.duration || 0),
                    max_clips: 4,
                    cut: false,
                }),
            });
            statusEl.textContent = `Đã gợi ý ${data?.clips?.length || 0} đoạn Shorts tiềm năng.`;
            renderClips(data?.clips || []);
        } catch (err) {
            if (err?.status === 404) {
                try {
                    const fallback = await window.reupEngineClient.json('/api/assistant', {
                        method: 'POST',
                        body: JSON.stringify({
                            kind: 'question',
                            mode: 'voiceover',
                            message: `Gợi ý 3 đoạn 20-45 giây hấp dẫn nhất để cắt Shorts 9:16 cho video "${video.title || video.video_id}" (thời lượng ${Number(video.duration || 120)}s). Trả lời ngắn gọn mốc thời gian + tiêu đề Hook.`,
                        }),
                    });
                    statusEl.textContent = 'Gợi ý từ Trợ lý AI (cập nhật Engine để cắt file MP4 9:16 tự động):';
                    listEl.innerHTML = `<div style="padding:12px;border-radius:10px;background:rgba(15,23,42,0.55);white-space:pre-wrap;font-size:13px;line-height:1.5;">${escapeHtml(fallback?.answer || fallback?.reply || JSON.stringify(fallback))}</div>`;
                } catch (e2) {
                    statusEl.textContent = e2?.message || 'Không lấy được gợi ý Shorts.';
                }
            } else {
                statusEl.textContent = err?.message || 'Không phân tích được Shorts.';
            }
        } finally {
            refreshBtn.disabled = false;
        }
    };

    refreshBtn.onclick = loadHighlights;
    if (!dialog.open) dialog.showModal();
    void loadHighlights();
}

let batchAutoPublishStopRequested = false;

function ensureBatchAutoPublishDialog() {
    let dialog = document.getElementById('batchAutoPublishDialog');
    if (dialog) return dialog;

    dialog = document.createElement('dialog');
    dialog.id = 'batchAutoPublishDialog';
    dialog.className = 'batch-auto-publish-dialog';
    dialog.innerHTML = `
        <form id="batchAutoPublishForm" method="dialog" novalidate>
            <header class="batch-ap-header">
                <div class="batch-ap-header-copy">
                    <small class="batch-ap-eyebrow">TỰ ĐỘNG HÓA SERIES 100%</small>
                    <h2>Xử lý hàng loạt &amp; Tự động đăng MXH</h2>
                    <p id="batchApSubtitle">Cấu hình một lần cho cả series (Tập 1, 2, 3…), chọn ảnh bìa hàng loạt và tự động đăng lần lượt sau khi xử lý xong.</p>
                </div>
                <button type="button" class="batch-ap-close-btn" id="batchApCloseBtn" aria-label="Đóng">×</button>
            </header>

            <div class="batch-ap-body">
                <div class="batch-ap-config-col">
                    <section class="batch-ap-section">
                        <div class="batch-ap-sec-head">
                            <h3>1. Chế độ xử lý &amp; cấu hình video</h3>
                            <button type="button" class="batch-ap-open-config-btn" id="batchApOpenConfigBtn" title="Mở bảng Thiết lập video để tự chỉnh Giọng đọc, Phụ đề, Ngôn ngữ, Vùng mờ, Logo cho cả loạt video">
                                ${copyrightIconSvg('sliders', 13)}
                                <span>Mở bảng tự cấu hình</span>
                            </button>
                        </div>
                        <div class="batch-ap-grid-2">
                            <label class="batch-ap-field">
                                <span>Chế độ xuất hàng loạt</span>
                                <select id="batchApMode">
                                    <option value="voiceover">Voice + Phụ đề</option>
                                    <option value="subtitle">Chỉ Phụ đề (Sub)</option>
                                </select>
                            </label>
                            <label class="batch-ap-field">
                                <span>Preset cấu hình</span>
                                <select id="batchApPreset">
                                    <option value="">Cấu hình gần nhất</option>
                                </select>
                            </label>
                        </div>
                        <div id="batchApConfigSummary" class="batch-ap-config-summary"></div>
                        <label class="batch-ap-checkbox">
                            <input type="checkbox" id="batchApSkipProcessed" checked>
                            <span>Bỏ qua bước render nếu tập đó đã có sẵn thành phẩm tương ứng</span>
                        </label>
                        <div class="batch-ap-field" style="margin-top:8px;">
                            <span>Xuất đa ngôn ngữ (tự dịch &amp; lồng tiếng nhiều thứ tiếng)</span>
                            <div id="batchApMultiLangWrap" class="batch-ap-lang-chips">
                                <label class="batch-ap-lang-chip"><input type="checkbox" name="batchApLang" value="vi" checked> Tiếng Việt</label>
                                <label class="batch-ap-lang-chip"><input type="checkbox" name="batchApLang" value="en"> English</label>
                                <label class="batch-ap-lang-chip"><input type="checkbox" name="batchApLang" value="ja"> 日本語</label>
                                <label class="batch-ap-lang-chip"><input type="checkbox" name="batchApLang" value="ko"> 한국어</label>
                                <label class="batch-ap-lang-chip"><input type="checkbox" name="batchApLang" value="es"> Español</label>
                            </div>
                        </div>
                    </section>

                    <section class="batch-ap-section">
                        <h3>2. Prompt Series &amp; Đánh số Tập tự động</h3>
                        <label class="batch-ap-field">
                            <span style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
                                <span>Chủ đề / Prompt chung cho AI (tự tăng Tập 1, 2, 3… hoặc dùng <code>{ep}</code>)</span>
                                <button type="button" class="btn secondary" id="batchApSeoBtn" style="padding:3px 8px;font-size:11px;white-space:nowrap;" title="Quét từ khóa & hashtag đang lên xu hướng trên YouTube cho chủ đề này">Soi Trend SEO YouTube</button>
                            </span>
                            <input
                                type="text"
                                id="batchApBasePrompt"
                                placeholder="Ví dụ: Xuyên không dị giới tập 1 (hoặc Xuyên không làm thần)"
                                maxlength="300"
                            >
                            <small id="batchApSeoResult" style="display:none;margin-top:4px;color:#93c5fd;white-space:pre-wrap;"></small>
                        </label>
                        <div class="batch-ap-grid-ep">
                            <label class="batch-ap-field">
                                <span>Tập bắt đầu</span>
                                <input type="number" id="batchApStartEp" min="1" max="9999" value="1">
                            </label>
                            <label class="batch-ap-field">
                                <span>Thứ tự danh sách tập</span>
                                <select id="batchApOrder">
                                    <option value="selected">Giữ nguyên thứ tự trên danh sách</option>
                                    <option value="reverse">Đảo ngược (Cũ → Mới / Tập 1 → Tập N)</option>
                                </select>
                            </label>
                        </div>
                        <label class="batch-ap-checkbox">
                            <input type="checkbox" id="batchApUseAi" checked>
                            <span>Dùng AI Gemini tự viết Tiêu đề, Mô tả &amp; Hashtag riêng cho từng tập</span>
                        </label>
                    </section>

                    <section class="batch-ap-section">
                        <h3>3. Nền tảng tự động đăng sau khi xử lý xong từng tập</h3>
                        <div class="batch-ap-platforms">
                            <div class="batch-ap-platform-card">
                                <div class="batch-ap-platform-row">
                                    <label class="batch-ap-checkbox">
                                        <input type="checkbox" id="batchApPlatYoutube" checked>
                                        <strong>YouTube</strong>
                                    </label>
                                    <span class="batch-ap-conn-badge" id="batchApYtStatus">Đang kiểm tra…</span>
                                    <select id="batchApYtPrivacy" class="batch-ap-inline-select" aria-label="Chế độ hiển thị YouTube">
                                        <option value="public">Công khai</option>
                                        <option value="unlisted">Không công khai</option>
                                        <option value="private">Riêng tư</option>
                                    </select>
                                </div>
                                <div class="batch-ap-schedule-box">
                                    <label class="batch-ap-checkbox" style="margin:0;">
                                        <input type="checkbox" id="batchApScheduleEnabled">
                                        <span>Hẹn giờ vàng</span>
                                    </label>
                                    <input type="datetime-local" id="batchApScheduleStart" style="flex:1;min-width:155px;padding:4px 6px;border-radius:6px;background:rgba(15,23,42,0.7);color:#f8fafc;border:1px solid rgba(148,163,184,0.25);font-size:12px;" disabled>
                                    <select id="batchApScheduleInterval" class="batch-ap-inline-select" disabled>
                                        <option value="4">Mỗi 4 giờ</option>
                                        <option value="12">Mỗi 12 giờ</option>
                                        <option value="24" selected>Mỗi 24 giờ</option>
                                        <option value="48">Mỗi 48 giờ</option>
                                    </select>
                                </div>
                            </div>

                            <div class="batch-ap-platform-card">
                                <div class="batch-ap-platform-row">
                                    <label class="batch-ap-checkbox">
                                        <input type="checkbox" id="batchApPlatFacebook">
                                        <strong>Facebook Page</strong>
                                    </label>
                                    <span class="batch-ap-conn-badge" id="batchApFbStatus">Chưa lưu</span>
                                </div>
                            </div>

                            <div class="batch-ap-platform-card">
                                <div class="batch-ap-platform-row">
                                    <label class="batch-ap-checkbox">
                                        <input type="checkbox" id="batchApPlatTiktok">
                                        <strong>TikTok</strong>
                                    </label>
                                    <span class="batch-ap-conn-badge" id="batchApTtStatus">Chưa lưu</span>
                                </div>
                            </div>
                        </div>
                        <small class="batch-ap-hint">Mẹo: Kết nối sẵn kênh YouTube / Fanpage / TikTok trong mục Đăng thành phẩm 1 lần, hệ thống sẽ tự đăng 100%.</small>
                    </section>
                </div>

                <div class="batch-ap-episodes-col">
                    <div class="batch-ap-episodes-header">
                        <div>
                            <h3>4. Danh sách tập &amp; Ảnh bìa từng tập (<span id="batchApEpCount">0</span> tập)</h3>
                            <p>Kéo thả <code>⋮⋮</code> giữa các dòng để đổi/thay thế Tập, hoặc kéo video từ kho nguồn thả vào Tập bất kỳ.</p>
                        </div>
                        <div class="batch-ap-thumb-actions">
                            <button type="button" class="btn secondary" id="batchApAutoThumbBtn" title="Tự cắt khung hình nét + chèn chữ Hook tiếng Việt cho các tập chưa có ảnh bìa">
                                <span>Tạo Thumb Hook AI</span>
                            </button>
                            <button type="button" class="btn secondary" id="batchApMergeBtn" title="Gộp các tập đã render thành 1 video Full Bộ kèm mốc YouTube Chapters">
                                <span>Gộp Full Bộ + Chapters</span>
                            </button>
                            <button type="button" class="btn secondary" id="batchApCheckCopyrightBtn" title="Kiểm tra bản quyền Video & Nhạc cho toàn bộ danh sách tập">
                                ${copyrightIconSvg('shield', 14)}
                                <span>Tra bản quyền</span>
                            </button>
                            <button type="button" class="btn secondary" id="batchApToggleSourcePoolBtn" title="Mở kho video nguồn để kéo thả thay thế cho bất kỳ tập nào">
                                ${copyrightIconSvg('swap', 14)}
                                <span>Kho video nguồn</span>
                            </button>
                            <label class="btn secondary batch-ap-multi-upload">
                                ${copyrightIconSvg('folder', 14)}
                                <span>Chọn nhiều ảnh bìa (Tập 1 → N)</span>
                                <input type="file" id="batchApMultiThumbInput" accept="image/jpeg,image/png,image/webp" multiple hidden>
                            </label>
                            <button type="button" class="btn secondary" id="batchApClearThumbsBtn">Xóa ảnh</button>
                        </div>
                    </div>

                    <div id="batchApSourcePoolWrap" class="batch-ap-source-pool-wrap" hidden>
                        <div class="batch-ap-source-pool-head">
                            <span>Kéo một video bên dưới và thả đè vào dòng <strong>Tập 1, Tập 2…</strong> để thay thế tập đó:</span>
                            <button type="button" class="batch-ap-pool-close" id="batchApClosePoolBtn">Ẩn kho nguồn</button>
                        </div>
                        <div id="batchApSourcePoolList" class="batch-ap-source-pool-list"></div>
                    </div>

                    <div id="batchApOverallStatus" class="batch-ap-overall-status" hidden></div>
                    <div id="batchApEpisodeList" class="batch-ap-episode-list"></div>
                </div>
            </div>

            <footer class="batch-ap-footer">
                <span id="batchApFooterHint">Sẵn sàng chạy tuần tự: Xử lý xong Tập 1 → Tự đăng MXH Tập 1 → Chuyển sang Tập 2…</span>
                <div class="batch-ap-footer-btns">
                    <button type="button" class="btn secondary" id="batchApStopBtn" hidden>Dừng sau bước hiện tại</button>
                    <button type="button" class="btn secondary" id="batchApCancelBtn">Đóng</button>
                    <button type="submit" class="btn primary" id="batchApStartBtn">${copyrightIconSvg('bolt', 14)}<span>Bắt đầu tự động 100%</span></button>
                </div>
            </footer>
        </form>
    `;
    document.body.appendChild(dialog);
    return dialog;
}

async function openBatchAutoPublishDialog() {
    const dialog = ensureBatchAutoPublishDialog();
    if (batchRunning) {
        if (!dialog.open) {
            dialog.showModal();
        }
        return;
    }

    const rawVideos = selectedVideos();
    if (!rawVideos.length) {
        alert('Hãy tích chọn ít nhất 1 video trên danh sách trước khi mở Xử lý & Tự động đăng.');
        return;
    }

    const form = dialog.querySelector('#batchAutoPublishForm');
    const modeSelect = dialog.querySelector('#batchApMode');
    const presetSelect = dialog.querySelector('#batchApPreset');
    const skipProcessedInput = dialog.querySelector('#batchApSkipProcessed');
    const basePromptInput = dialog.querySelector('#batchApBasePrompt');
    const startEpInput = dialog.querySelector('#batchApStartEp');
    const orderSelect = dialog.querySelector('#batchApOrder');
    const useAiInput = dialog.querySelector('#batchApUseAi');
    const platYtInput = dialog.querySelector('#batchApPlatYoutube');
    const ytPrivacySelect = dialog.querySelector('#batchApYtPrivacy');
    const platFbInput = dialog.querySelector('#batchApPlatFacebook');
    const platTtInput = dialog.querySelector('#batchApPlatTiktok');
    const ytStatusBadge = dialog.querySelector('#batchApYtStatus');
    const fbStatusBadge = dialog.querySelector('#batchApFbStatus');
    const ttStatusBadge = dialog.querySelector('#batchApTtStatus');
    const multiThumbInput = dialog.querySelector('#batchApMultiThumbInput');
    const clearThumbsBtn = dialog.querySelector('#batchApClearThumbsBtn');
    const epCountEl = dialog.querySelector('#batchApEpCount');
    const epListEl = dialog.querySelector('#batchApEpisodeList');
    const overallStatusEl = dialog.querySelector('#batchApOverallStatus');
    const footerHintEl = dialog.querySelector('#batchApFooterHint');
    const startBtn = dialog.querySelector('#batchApStartBtn');
    const stopBtn = dialog.querySelector('#batchApStopBtn');
    const closeBtn = dialog.querySelector('#batchApCloseBtn');
    const cancelBtn = dialog.querySelector('#batchApCancelBtn');

    // Khôi phục cấu hình lần trước
    const savedPrefs = readBatchAutoPublishPrefs(localStorage);
    if (savedPrefs.mode === 'subtitle' || savedPrefs.mode === 'voiceover') {
        modeSelect.value = savedPrefs.mode;
    }
    if (typeof savedPrefs.basePrompt === 'string') {
        basePromptInput.value = savedPrefs.basePrompt;
    }
    if (Number.isFinite(Number(savedPrefs.startEp)) && Number(savedPrefs.startEp) >= 1) {
        startEpInput.value = String(Math.floor(Number(savedPrefs.startEp)));
    }
    if (savedPrefs.order === 'reverse' || savedPrefs.order === 'selected') {
        orderSelect.value = savedPrefs.order;
    }
    if (typeof savedPrefs.useAi === 'boolean') {
        useAiInput.checked = savedPrefs.useAi;
    }
    if (typeof savedPrefs.ytPrivacy === 'string') {
        ytPrivacySelect.value = savedPrefs.ytPrivacy;
    }

    // Nạp danh sách Preset & tóm tắt cấu hình hiện tại
    const openConfigBtn = dialog.querySelector('#batchApOpenConfigBtn');
    const configSummaryEl = dialog.querySelector('#batchApConfigSummary');

    const refreshBatchPresetListAndSummary = () => {
        const presets = readPresetsLocal(localStorage);
        const activePref = readActivePresetPref(localStorage);
        const previousVal = presetSelect.value;
        presetSelect.innerHTML = `
            <option value="">Cấu hình gần nhất</option>
            <option value="__open_custom__">⚙️ Mở bảng tự cấu hình…</option>
        `;
        Object.keys(presets).sort((a, b) => a.localeCompare(b, 'vi')).forEach((name) => {
            const opt = document.createElement('option');
            opt.value = name;
            opt.textContent = `Preset: ${name}`;
            presetSelect.appendChild(opt);
        });
        if (previousVal && presets[previousVal]) {
            presetSelect.value = previousVal;
        } else if (activePref.name && presets[activePref.name]) {
            presetSelect.value = activePref.name;
        } else {
            presetSelect.value = '';
        }

        if (configSummaryEl) {
            const resolved = resolveSavedBatchProcessConfig(presetSelect.value === '__open_custom__' ? '' : presetSelect.value);
            const langMap = { vi: 'Tiếng Việt', en: 'Tiếng Anh (English)', zh: 'Tiếng Trung', ja: 'Tiếng Nhật', ko: 'Tiếng Hàn' };
            const langLabel = langMap[resolved.target_language || 'vi'] || (resolved.target_language || 'Tiếng Việt');
            const styleLabel = resolved.subtitle_style || 'minimal';
            const voiceLabel = resolved.voice || 'Trúc Ly';
            const logoLabel = resolved.logo_mode && resolved.logo_mode !== 'none'
                ? `Có Logo (${resolved.logo_shape === 'circle' ? 'Tròn' : 'Chữ nhật'})`
                : 'Không Logo';
            const extras = [];
            if (resolved.blur_mode === 'inpaint') extras.push('Inpaint');
            else if (resolved.blur_mode === 'delogo') extras.push('Delogo');
            if (resolved.anti_reuse) extras.push('Anti-Reuse');
            if (resolved.vocal_separation) extras.push('Giữ SFX');
            configSummaryEl.textContent = `Đang áp dụng: ${langLabel} · Giọng ${voiceLabel} · Sub ${styleLabel} · ${logoLabel}${extras.length ? ` · ${extras.join(' · ')}` : ''}`;
        }
    };
    refreshBatchPresetListAndSummary();

    // Trạng thái kết nối MXH
    let youtubeConn = null;
    const fbSaved = readSavedSocialTarget(localStorage, 'facebook');
    const ttSaved = readSavedSocialTarget(localStorage, 'tiktok');

    fbStatusBadge.textContent = fbSaved.connected ? `Đã nối: ${fbSaved.label}` : 'Chưa lưu Fanpage';
    fbStatusBadge.dataset.connected = fbSaved.connected ? '1' : '0';
    platFbInput.checked = Boolean(savedPrefs.platFacebook && fbSaved.connected);

    ttStatusBadge.textContent = ttSaved.connected ? `Đã nối: ${ttSaved.label}` : 'Chưa lưu TikTok';
    ttStatusBadge.dataset.connected = ttSaved.connected ? '1' : '0';
    platTtInput.checked = Boolean(savedPrefs.platTiktok && ttSaved.connected);

    ytStatusBadge.textContent = 'Đang kiểm tra kênh…';
    ytStatusBadge.dataset.connected = '0';

    const scheduleEnabledInput = dialog.querySelector('#batchApScheduleEnabled');
    const scheduleStartInput = dialog.querySelector('#batchApScheduleStart');
    const scheduleIntervalSelect = dialog.querySelector('#batchApScheduleInterval');
    const multiLangWrap = dialog.querySelector('#batchApMultiLangWrap');
    if (scheduleStartInput && !scheduleStartInput.value) {
        const tomorrow = new Date(Date.now() + 24 * 3600 * 1000);
        tomorrow.setHours(19, 0, 0, 0);
        const pad = n => String(n).padStart(2, '0');
        scheduleStartInput.value = `${tomorrow.getFullYear()}-${pad(tomorrow.getMonth() + 1)}-${pad(tomorrow.getDate())}T${pad(tomorrow.getHours())}:${pad(tomorrow.getMinutes())}`;
    }
    if (scheduleEnabledInput) {
        const syncScheduleInputs = () => {
            const on = Boolean(scheduleEnabledInput.checked);
            if (scheduleStartInput) scheduleStartInput.disabled = !on;
            if (scheduleIntervalSelect) scheduleIntervalSelect.disabled = !on;
        };
        scheduleEnabledInput.onchange = syncScheduleInputs;
        syncScheduleInputs();
    }
    if (multiLangWrap) {
        const syncLangHint = () => {
            const checkedCount = multiLangWrap.querySelectorAll('input[name="batchApLang"]:checked').length || 1;
            const epCount = getOrderedVideos().length;
            if (checkedCount > 1) {
                footerHintEl.textContent = `Sẽ xuất ${epCount} tập × ${checkedCount} ngôn ngữ = ${epCount * checkedCount} bản thành phẩm.`;
            } else {
                footerHintEl.textContent = 'Bạn có thể đóng cửa sổ này để làm việc khác — tiến trình vẫn tự chạy ngầm.';
            }
        };
        multiLangWrap.onchange = syncLangHint;
        syncLangHint();
    }
    void (async () => {
        try {
            const conn = await youtubeRequest(window.reupEngineClient, 'connection');
            if (conn?.connected && conn?.channel?.id) {
                youtubeConn = conn;
                ytStatusBadge.textContent = `Kênh: ${conn.channel.title || conn.channel.id}`;
                ytStatusBadge.dataset.connected = '1';
                if (savedPrefs.platYoutube !== false) platYtInput.checked = true;
            } else {
                ytStatusBadge.textContent = 'Chưa kết nối kênh YouTube';
                ytStatusBadge.dataset.connected = '0';
            }
        } catch {
            ytStatusBadge.textContent = 'Chưa kết nối YouTube';
            ytStatusBadge.dataset.connected = '0';
        }
    })();

    // Danh sách video của từng tập (cho phép kéo thả đổi chỗ hoặc kéo video khác vào thay thế)
    let episodeVideos = [...rawVideos];
    if (orderSelect.value === 'reverse') {
        episodeVideos.reverse();
    }
    let lastAppliedOrder = orderSelect.value;

    let thumbnailSlots = Array.from({ length: episodeVideos.length }, () => null);
    let thumbnailDataUrls = Array.from({ length: episodeVideos.length }, () => null);
    const episodeStates = new Map();
    let draggedEpisodeIndex = null;

    const togglePoolBtn = dialog.querySelector('#batchApToggleSourcePoolBtn');
    const closePoolBtn = dialog.querySelector('#batchApClosePoolBtn');
    const poolWrapEl = dialog.querySelector('#batchApSourcePoolWrap');
    const poolListEl = dialog.querySelector('#batchApSourcePoolList');

    const getOrderedVideos = () => episodeVideos;

    const resolveVideoCoverSrc = (video) => {
        const cardImg = document.querySelector(
            `.compact-video-card[data-video-id="${CSS.escape(String(video.video_id))}"] img.cover`,
        );
        return (cardImg?.complete && cardImg?.naturalWidth > 0 && cardImg?.currentSrc)
            ? cardImg.currentSrc
            : (video.thumbnail || '');
    };

    const renderSourcePool = () => {
        if (!poolListEl) return;
        poolListEl.innerHTML = '';
        const assignedIds = new Set(episodeVideos.map((v) => String(v.video_id)));
        const candidates = currentVideos.length ? currentVideos : rawVideos;
        candidates.forEach((srcVideo) => {
            const inUseIdx = episodeVideos.findIndex((v) => String(v.video_id) === String(srcVideo.video_id));
            const startEp = Math.max(1, Number(startEpInput.value || 1));
            const cover = resolveVideoCoverSrc(srcVideo);
            const item = document.createElement('div');
            item.className = `batch-ap-pool-item ${assignedIds.has(String(srcVideo.video_id)) ? 'is-assigned' : ''}`;
            item.draggable = !batchRunning;
            item.dataset.sourceVideoId = String(srcVideo.video_id);
            item.title = 'Kéo thả video này xuống Tập bất kỳ bên dưới để thay thế';
            item.innerHTML = `
                <div class="batch-ap-pool-thumb">
                    ${cover ? `<img src="${escapeHtml(cover)}" alt="">` : `<span>${copyrightIconSvg('film', 16)}</span>`}
                    ${inUseIdx !== -1 ? `<em class="batch-ap-pool-tag">Đang ở Tập ${startEp + inUseIdx}</em>` : '<em class="batch-ap-pool-tag is-free">Kéo để thay</em>'}
                </div>
                <span class="batch-ap-pool-title">${escapeHtml(srcVideo.title || srcVideo.video_id)}</span>
            `;
            item.ondragstart = (ev) => {
                if (batchRunning) {
                    ev.preventDefault();
                    return;
                }
                draggedEpisodeIndex = null;
                ev.dataTransfer.effectAllowed = 'copyMove';
                ev.dataTransfer.setData('text/x-reup-source-video-id', String(srcVideo.video_id));
                item.classList.add('is-dragging');
            };
            item.ondragend = () => {
                item.classList.remove('is-dragging');
            };
            poolListEl.appendChild(item);
        });
    };

    if (togglePoolBtn && poolWrapEl) {
        poolWrapEl.hidden = true;
        togglePoolBtn.onclick = () => {
            poolWrapEl.hidden = !poolWrapEl.hidden;
            if (!poolWrapEl.hidden) renderSourcePool();
        };
    }
    if (closePoolBtn && poolWrapEl) {
        closePoolBtn.onclick = () => {
            poolWrapEl.hidden = true;
        };
    }

    const persistCurrentPrefs = () => {
        writeBatchAutoPublishPrefs(localStorage, {
            mode: modeSelect.value,
            basePrompt: basePromptInput.value.trim(),
            startEp: Number(startEpInput.value || 1),
            order: orderSelect.value,
            useAi: useAiInput.checked,
            platYoutube: platYtInput.checked,
            ytPrivacy: ytPrivacySelect.value,
            platFacebook: platFbInput.checked,
            platTiktok: platTtInput.checked,
        });
    };

    const renderEpisodeRows = () => {
        const ordered = getOrderedVideos();
        const startEp = Math.max(1, Number(startEpInput.value || 1));
        const basePrompt = basePromptInput.value.trim();
        epCountEl.textContent = String(ordered.length);
        epListEl.innerHTML = '';

        const currentResolvedCfg = resolveSavedBatchProcessConfig(
            presetSelect.value === '__open_custom__' ? '' : presetSelect.value,
        );
        const currentBatchMode = modeSelect.value || 'voiceover';

        ordered.forEach((video, idx) => {
            const epNum = startEp + idx;
            const expectedTopic = formatEpisodeTopic(basePrompt, epNum, video.title || video.video_id);
            const fallbackCover = resolveVideoCoverSrc(video);
            const thumbUrl = thumbnailDataUrls[idx] || fallbackCover || '';
            const hasCustomThumb = Boolean(thumbnailDataUrls[idx]);
            const stateInfo = episodeStates.get(video.video_id) || {
                status: 'idle',
                text: 'Chờ chạy',
                links: [],
            };
            const crReport = analyzeVideoCopyrightRisk({
                title: video.title || video.video_id || '',
                description: video.description || '',
                url: video.url || '',
                track: video.track || video.music_title || '',
                artist: video.artist || video.music_author || '',
                license: video.license || '',
                mode: currentBatchMode,
                original_volume: Number(currentResolvedCfg.original_volume ?? 0.15),
                music_url: currentResolvedCfg.music_url || '',
                auto_brand_blur: Boolean(currentResolvedCfg.auto_brand_blur),
                has_blur_region: Boolean(currentResolvedCfg.blur_region),
            });
            const crShortLabel = crReport.overall_risk === 'high'
                ? 'Cảnh báo Bản quyền'
                : (crReport.overall_risk === 'medium' ? 'Lưu ý nhạc/logo' : 'Bản quyền: An toàn');

            const row = document.createElement('div');
            row.className = `batch-ap-ep-row is-${stateInfo.status}`;
            row.dataset.videoId = video.video_id;
            row.dataset.epIndex = String(idx);
            row.draggable = !batchRunning;

            const linksHtml = Array.isArray(stateInfo.links) && stateInfo.links.length
                ? `<div class="batch-ap-ep-links">${stateInfo.links
                    .map((item) => `<a href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(item.label)} ↗</a>`)
                    .join('')}</div>`
                : '';

            row.innerHTML = `
                <div class="batch-ap-ep-left">
                    <span class="batch-ap-drag-handle" title="Kéo thả dòng này sang tập khác để đổi/thay thế Tập">⋮⋮</span>
                    <div class="batch-ap-ep-badge">Tập ${epNum}</div>
                </div>
                <label class="batch-ap-ep-thumb-wrap ${thumbUrl ? 'has-thumb' : 'is-empty'}" title="Chọn/đổi ảnh bìa cho Tập ${epNum}">
                    ${thumbUrl
                        ? `<img src="${escapeHtml(thumbUrl)}" alt="Ảnh bìa Tập ${epNum}" class="batch-ap-ep-thumb"><span class="batch-ap-ep-thumb-btn">${hasCustomThumb ? 'Đổi ảnh' : 'Tự lấy trong video'}</span>`
                        : `<span class="batch-ap-ep-thumb-empty">${copyrightIconSvg('film', 12)}<span>Tự lấy trong video</span></span>`}
                    <input type="file" accept="image/jpeg,image/png,image/webp" data-slot-index="${idx}" hidden>
                </label>
                <div class="batch-ap-ep-info">
                    <strong class="batch-ap-ep-topic">${escapeHtml(expectedTopic)}</strong>
                    <span class="batch-ap-ep-origin" title="${escapeHtml(video.title || video.video_id)}">Video: ${escapeHtml(video.title || video.video_id)}</span>
                    ${hasCustomThumb && thumbnailSlots[idx]?.name
                        ? `<small class="batch-ap-ep-filename">Ảnh bìa riêng: ${escapeHtml(thumbnailSlots[idx].name)}</small>`
                        : '<small class="batch-ap-ep-filename is-muted">Chưa chọn ảnh riêng → Tự lấy đại khung hình trong video khi đăng</small>'}
                    ${linksHtml}
                </div>
                <div class="batch-ap-ep-status">
                    <button type="button" class="batch-ap-cr-pill" data-risk="${escapeHtml(crReport.overall_risk)}" title="${escapeHtml((crReport.warnings[0] || 'Bấm để xem chi tiết kiểm tra bản quyền Video & Nhạc'))}">
                        <i class="cr-status-dot"></i>
                        <span>${escapeHtml(crShortLabel)}</span>
                    </button>
                    <div class="batch-ap-ep-move-btns">
                        <button type="button" class="batch-ap-move-btn" data-dir="-1" title="Đưa lên Tập ${epNum - 1}" ${idx === 0 || batchRunning ? 'disabled' : ''}>↑</button>
                        <button type="button" class="batch-ap-move-btn" data-dir="1" title="Đưa xuống Tập ${epNum + 1}" ${idx === ordered.length - 1 || batchRunning ? 'disabled' : ''}>↓</button>
                    </div>
                    <span class="batch-ap-status-pill is-${stateInfo.status}">${escapeHtml(stateInfo.text)}</span>
                </div>
            `;

            const crPillBtn = row.querySelector('.batch-ap-cr-pill');
            if (crPillBtn) {
                crPillBtn.onclick = () => {
                    openCopyrightReportDialog(video, null);
                };
            }

            const singleInput = row.querySelector('input[type="file"]');
            if (singleInput) {
                singleInput.onchange = async (ev) => {
                    const file = ev.target.files?.[0];
                    if (!file) return;
                    thumbnailSlots[idx] = file;
                    thumbnailDataUrls[idx] = await fileToThumbnailDataUrl(file);
                    renderEpisodeRows();
                };
            }

            row.querySelectorAll('.batch-ap-move-btn').forEach((btn) => {
                btn.onclick = () => {
                    if (batchRunning) return;
                    const dir = Number(btn.dataset.dir || 0);
                    const targetIdx = idx + dir;
                    if (targetIdx < 0 || targetIdx >= episodeVideos.length) return;
                    episodeVideos = reorderEpisodeVideos(episodeVideos, idx, targetIdx, { mode: 'swap' });
                    renderEpisodeRows();
                    if (!poolWrapEl?.hidden) renderSourcePool();
                };
            });

            // Kéo thả đổi chỗ giữa các Tập hoặc nhận video từ Kho nguồn / nhận file ảnh bìa
            row.ondragstart = (ev) => {
                if (batchRunning) {
                    ev.preventDefault();
                    return;
                }
                draggedEpisodeIndex = idx;
                ev.dataTransfer.effectAllowed = 'move';
                ev.dataTransfer.setData('text/x-reup-episode-index', String(idx));
                row.classList.add('is-dragging');
            };
            row.ondragend = () => {
                draggedEpisodeIndex = null;
                row.classList.remove('is-dragging');
                epListEl.querySelectorAll('.batch-ap-ep-row.is-drop-target').forEach((el) => {
                    el.classList.remove('is-drop-target');
                });
            };
            row.ondragover = (ev) => {
                if (batchRunning) return;
                ev.preventDefault();
                row.classList.add('is-drop-target');
            };
            row.ondragleave = () => {
                row.classList.remove('is-drop-target');
            };
            row.ondrop = async (ev) => {
                if (batchRunning) return;
                ev.preventDefault();
                row.classList.remove('is-drop-target');

                // 1. Nếu kéo thả file ảnh từ máy tính vào dòng tập -> gán làm ảnh bìa tập đó
                const droppedFiles = Array.from(ev.dataTransfer?.files || []);
                const imageFile = droppedFiles.find((f) => /^image\//i.test(f.type));
                if (imageFile) {
                    thumbnailSlots[idx] = imageFile;
                    thumbnailDataUrls[idx] = await fileToThumbnailDataUrl(imageFile);
                    overallStatusEl.hidden = false;
                    overallStatusEl.textContent = `✓ Đã cập nhật ảnh bìa cho Tập ${epNum} (${imageFile.name}).`;
                    renderEpisodeRows();
                    return;
                }

                // 2. Nếu kéo thả một video từ Kho video nguồn vào dòng tập -> thay thế video cho tập đó
                const sourceVideoId = ev.dataTransfer?.getData('text/x-reup-source-video-id');
                if (sourceVideoId) {
                    const candidatePool = currentVideos.length ? currentVideos : rawVideos;
                    const foundVideo = candidatePool.find((v) => String(v.video_id) === String(sourceVideoId));
                    if (foundVideo) {
                        episodeVideos = replaceEpisodeVideoAt(episodeVideos, idx, foundVideo);
                        selectedVideoIds.clear();
                        episodeVideos.forEach((v) => selectedVideoIds.add(String(v.video_id)));
                        renderBatchBar();
                        overallStatusEl.hidden = false;
                        overallStatusEl.textContent = `✓ Đã thay thế Tập ${epNum} bằng video: ${foundVideo.title || foundVideo.video_id}`;
                        renderEpisodeRows();
                        if (!poolWrapEl?.hidden) renderSourcePool();
                    }
                    return;
                }

                // 3. Nếu kéo thả trực tiếp giữa các dòng Tập -> hoán đổi/thay thế Tập
                const rawFrom = ev.dataTransfer?.getData('text/x-reup-episode-index');
                const fromIdx = rawFrom !== '' && rawFrom != null ? Number(rawFrom) : draggedEpisodeIndex;
                if (Number.isInteger(fromIdx) && fromIdx !== idx && fromIdx >= 0 && fromIdx < episodeVideos.length) {
                    episodeVideos = reorderEpisodeVideos(episodeVideos, fromIdx, idx, { mode: 'swap' });
                    overallStatusEl.hidden = false;
                    overallStatusEl.textContent = `✓ Đã đổi video Tập ${startEp + fromIdx} ↔ Tập ${epNum}.`;
                    renderEpisodeRows();
                    if (!poolWrapEl?.hidden) renderSourcePool();
                }
            };

            epListEl.appendChild(row);
        });
    };

    const openCustomConfigEditor = async () => {
        if (batchRunning) return;
        const sampleVideo = episodeVideos[0] || rawVideos[0];
        if (!sampleVideo) return;
        let sampleCard = document.querySelector(
            `.compact-video-card[data-video-id="${CSS.escape(String(sampleVideo.video_id))}"]`,
        );
        if (!sampleCard) {
            renderVideos();
            sampleCard = document.querySelector(
                `.compact-video-card[data-video-id="${CSS.escape(String(sampleVideo.video_id))}"]`,
            );
        }
        if (!sampleCard) return;

        dialog.close();
        await openProcessConfig(sampleVideo, sampleCard, modeSelect.value || 'voiceover');
        const configDialog = document.getElementById('processConfigDialog');
        if (configDialog) {
            const onConfigClosed = () => {
                configDialog.removeEventListener('close', onConfigClosed);
                refreshBatchPresetListAndSummary();
                overallStatusEl.hidden = false;
                overallStatusEl.textContent = '✓ Đã cập nhật cấu hình video từ bảng Thiết lập chi tiết.';
                if (!dialog.open) {
                    dialog.showModal();
                }
            };
            configDialog.addEventListener('close', onConfigClosed);
        }
    };

    if (openConfigBtn) {
        openConfigBtn.onclick = () => {
            void openCustomConfigEditor();
        };
    }

    presetSelect.onchange = () => {
        if (presetSelect.value === '__open_custom__') {
            presetSelect.value = '';
            void openCustomConfigEditor();
            return;
        }
        refreshBatchPresetListAndSummary();
    };

    basePromptInput.oninput = () => {
        persistCurrentPrefs();
        renderEpisodeRows();
    };
    startEpInput.oninput = () => {
        persistCurrentPrefs();
        renderEpisodeRows();
        if (!poolWrapEl?.hidden) renderSourcePool();
    };
    orderSelect.onchange = () => {
        if (orderSelect.value !== lastAppliedOrder) {
            episodeVideos.reverse();
            lastAppliedOrder = orderSelect.value;
        }
        persistCurrentPrefs();
        renderEpisodeRows();
        if (!poolWrapEl?.hidden) renderSourcePool();
    };
    modeSelect.onchange = () => {
        persistCurrentPrefs();
        renderEpisodeRows();
    };
    useAiInput.onchange = persistCurrentPrefs;
    platYtInput.onchange = persistCurrentPrefs;
    ytPrivacySelect.onchange = persistCurrentPrefs;
    platFbInput.onchange = persistCurrentPrefs;
    platTtInput.onchange = persistCurrentPrefs;

    const checkBatchCopyrightBtn = dialog.querySelector('#batchApCheckCopyrightBtn');
    const autoThumbBtn = dialog.querySelector('#batchApAutoThumbBtn');
    const mergeSeriesBtn = dialog.querySelector('#batchApMergeBtn');
    const seoTrendBtn = dialog.querySelector('#batchApSeoBtn');
    const seoResultEl = dialog.querySelector('#batchApSeoResult');
    if (seoTrendBtn) {
        seoTrendBtn.onclick = async () => {
            const q = basePromptInput.value.trim() || episodeVideos[0]?.title || 'review phim';
            seoTrendBtn.disabled = true;
            seoTrendBtn.textContent = 'Đang soi…';
            try {
                const res = await window.reupEngineClient.json('/api/youtube/seo-trends', {
                    method: 'POST',
                    body: JSON.stringify({ query: q }),
                });
                const kws = Array.isArray(res?.keywords) ? res.keywords.slice(0, 6).join(', ') : '';
                const tags = Array.isArray(res?.hashtags) ? res.hashtags.join(' ') : '';
                if (seoResultEl) {
                    seoResultEl.style.display = 'block';
                    seoResultEl.textContent = kws
                        ? `Từ khóa Trend: ${kws}${tags ? `\nHashtags: ${tags}` : ''}`
                        : 'Đã quét xong xu hướng YouTube.';
                }
            } catch (err) {
                if (seoResultEl) {
                    seoResultEl.style.display = 'block';
                    seoResultEl.textContent = err?.message || 'Chưa soi được trend YouTube.';
                }
            } finally {
                seoTrendBtn.disabled = false;
                seoTrendBtn.textContent = 'Soi Trend SEO YouTube';
            }
        };
    }

    if (autoThumbBtn) {
        autoThumbBtn.onclick = async () => {
            const ordered = getOrderedVideos();
            if (!ordered.length) return;
            autoThumbBtn.disabled = true;
            autoThumbBtn.textContent = 'Đang tạo Thumb…';
            overallStatusEl.hidden = false;
            try {
                const startEp = Math.max(1, Number(startEpInput.value || 1));
                const base = basePromptInput.value.trim();
                let created = 0;
                for (let idx = 0; idx < ordered.length; idx += 1) {
                    if (thumbnailDataUrls[idx]) continue;
                    const v = ordered[idx];
                    const hookText = formatEpisodeTopic(base, startEp + idx, v.title || v.video_id);
                    try {
                        const res = await window.reupEngineClient.json('/api/thumbnails/auto-hook', {
                            method: 'POST',
                            body: JSON.stringify({
                                video_id: v.video_id,
                                channel: v.channel_key || 'default',
                                mode: modeSelect.value || 'voiceover',
                                hook_text: hookText,
                            }),
                        });
                        if (res?.thumbnail) {
                            thumbnailDataUrls[idx] = res.thumbnail;
                            created += 1;
                        }
                    } catch {}
                }
                renderEpisodeRows();
                overallStatusEl.textContent = created
                    ? `✓ Đã tạo tự động ${created} Thumbnail Hook tiếng Việt.`
                    : 'Chưa tạo được thumbnail mới (hãy chắc chắn video đã tải/render trên máy).';
            } finally {
                autoThumbBtn.disabled = false;
                autoThumbBtn.textContent = 'Tạo Thumb Hook AI';
            }
        };
    }

    if (mergeSeriesBtn) {
        mergeSeriesBtn.onclick = async () => {
            const ordered = getOrderedVideos();
            if (ordered.length < 2) {
                overallStatusEl.hidden = false;
                overallStatusEl.textContent = 'Cần ít nhất 2 tập trong danh sách để gộp Full Bộ.';
                return;
            }
            mergeSeriesBtn.disabled = true;
            mergeSeriesBtn.textContent = 'Đang gộp Full Bộ…';
            overallStatusEl.hidden = false;
            overallStatusEl.textContent = 'Đang ghép các tập đã xử lý thành Video Full Bộ + tạo YouTube Chapters…';
            try {
                const startEp = Math.max(1, Number(startEpInput.value || 1));
                const base = basePromptInput.value.trim() || 'Full Bộ';
                const res = await window.reupEngineClient.json('/api/series/merge', {
                    method: 'POST',
                    body: JSON.stringify({
                        mode: modeSelect.value || 'voiceover',
                        series_name: base,
                        items: ordered.map((v, idx) => ({
                            video_id: v.video_id,
                            channel: v.channel_key || 'default',
                            title: formatEpisodeTopic(base, startEp + idx, v.title || v.video_id),
                        })),
                    }),
                });
                const dlUrl = res?.download_url && window.reupEngineClient?.mediaUrl
                    ? await window.reupEngineClient.mediaUrl(res.download_url)
                    : '';
                overallStatusEl.innerHTML = `✓ Đã gộp ${res.episode_count} tập (${Math.round(res.total_duration || 0)}s)! ${dlUrl ? `<a href="${dlUrl}" download style="color:#60a5fa;text-decoration:underline;margin:0 8px;">Tải Video Full Bộ ↗</a>` : ''} <button type="button" class="btn secondary" id="batchApCopyChaptersBtn" style="padding:3px 8px;font-size:11px;margin-left:4px;">Copy Chapters</button><br><small style="white-space:pre-wrap;color:#cbd5e1;">YouTube Chapters:\n${escapeHtml(res.chapters_text || '')}</small>`;
                const copyChapBtn = overallStatusEl.querySelector('#batchApCopyChaptersBtn');
                if (copyChapBtn) {
                    copyChapBtn.onclick = async () => {
                        try {
                            await window.navigator.clipboard.writeText(String(res.chapters_text || ''));
                            copyChapBtn.textContent = '✓ Đã copy Chapters';
                            setTimeout(() => { copyChapBtn.textContent = 'Copy Chapters'; }, 1800);
                        } catch {}
                    };
                }
            } catch (err) {
                overallStatusEl.textContent = err?.status === 404
                    ? 'Cần cập nhật Local Engine mới để gộp Full Bộ tự động.'
                    : (err?.message || 'Lỗi gộp Full Bộ.');
            } finally {
                mergeSeriesBtn.disabled = false;
                mergeSeriesBtn.textContent = 'Gộp Full Bộ + Chapters';
            }
        };
    }

    if (checkBatchCopyrightBtn) {
        checkBatchCopyrightBtn.onclick = async () => {
            const ordered = getOrderedVideos();
            if (!ordered.length) return;
            checkBatchCopyrightBtn.disabled = true;
            checkBatchCopyrightBtn.innerHTML = `${copyrightIconSvg('scan', 14)}<span>Đang tra bản quyền…</span>`;
            try {
                const currentResolvedCfg = resolveSavedBatchProcessConfig(
                    presetSelect.value === '__open_custom__' ? '' : presetSelect.value,
                );
                const currentBatchMode = modeSelect.value || 'voiceover';
                let highCount = 0;
                let medCount = 0;
                ordered.forEach((video) => {
                    const rep = analyzeVideoCopyrightRisk({
                        title: video.title || video.video_id || '',
                        description: video.description || '',
                        url: video.url || '',
                        track: video.track || video.music_title || '',
                        artist: video.artist || video.music_author || '',
                        license: video.license || '',
                        mode: currentBatchMode,
                        original_volume: Number(currentResolvedCfg.original_volume ?? 0.15),
                        music_url: currentResolvedCfg.music_url || '',
                        auto_brand_blur: Boolean(currentResolvedCfg.auto_brand_blur),
                        has_blur_region: Boolean(currentResolvedCfg.blur_region),
                    });
                    if (rep.overall_risk === 'high') highCount += 1;
                    else if (rep.overall_risk === 'medium') medCount += 1;
                });
                overallStatusEl.hidden = false;
                if (highCount > 0) {
                    overallStatusEl.textContent = `Cảnh báo: Có ${highCount}/${ordered.length} tập có nguy cơ Bản quyền cao (Nhạc/Hình). Hãy chọn chế độ "Voice + Phụ đề" và bấm vào nhãn Bản quyền trên tập đó để xem chi tiết!`;
                } else if (medCount > 0) {
                    overallStatusEl.textContent = `Lưu ý: Có ${medCount}/${ordered.length} tập cần lưu ý nhạc nền/logo gốc. Khuyên dùng Voice + Phụ đề (hạ âm gốc ≤ 8%) và bật làm mờ Logo.`;
                } else {
                    overallStatusEl.textContent = `Đã kiểm tra ${ordered.length}/${ordered.length} tập: Cấu hình hiện tại An toàn (Nguy cơ dính bản quyền thấp).`;
                }
                renderEpisodeRows();
            } finally {
                checkBatchCopyrightBtn.disabled = false;
                checkBatchCopyrightBtn.innerHTML = `${copyrightIconSvg('shield', 14)}<span>Tra bản quyền</span>`;
            }
        };
    }

    multiThumbInput.value = '';
    multiThumbInput.onchange = async (event) => {
        const files = event.target.files;
        if (!files || !files.length) return;
        const total = getOrderedVideos().length;
        thumbnailSlots = mapFilesToEpisodeSlots(files, total, thumbnailSlots);
        overallStatusEl.hidden = false;
        overallStatusEl.textContent = `Đang nạp ${Math.min(files.length, total)} ảnh bìa cho Tập ${startEpInput.value || 1} → Tập ${Number(startEpInput.value || 1) + total - 1}…`;
        thumbnailDataUrls = await Promise.all(
            thumbnailSlots.map((file, idx) => (file ? fileToThumbnailDataUrl(file) : Promise.resolve(thumbnailDataUrls[idx] || null))),
        );
        overallStatusEl.textContent = `✓ Đã gán ${thumbnailDataUrls.filter(Boolean).length}/${total} ảnh bìa theo đúng thứ tự Tập.`;
        renderEpisodeRows();
    };

    clearThumbsBtn.onclick = () => {
        thumbnailSlots = Array.from({ length: rawVideos.length }, () => null);
        thumbnailDataUrls = Array.from({ length: rawVideos.length }, () => null);
        multiThumbInput.value = '';
        overallStatusEl.hidden = true;
        renderEpisodeRows();
    };

    const closeDialog = () => {
        dialog.close();
    };
    closeBtn.onclick = closeDialog;
    cancelBtn.onclick = closeDialog;
    dialog.onclick = (ev) => {
        if (ev.target === dialog) {
            dialog.close();
        }
    };

    stopBtn.onclick = () => {
        batchAutoPublishStopRequested = true;
        stopBtn.disabled = true;
        stopBtn.textContent = 'Đang chờ dừng sau tập hiện tại…';
        footerHintEl.textContent = 'Hệ thống sẽ dừng lại ngay khi hoàn tất bước đang chạy.';
    };

    form.onsubmit = async (event) => {
        event.preventDefault();
        if (batchRunning) return;

        const ordered = getOrderedVideos();
        if (!ordered.length) return;

        const mode = modeSelect.value || 'voiceover';
        const selectedPreset = presetSelect.value === '__open_custom__' ? '' : (presetSelect.value || '');
        const skipProcessed = Boolean(skipProcessedInput.checked);
        const basePrompt = basePromptInput.value.trim();
        const startEp = Math.max(1, Number(startEpInput.value || 1));
        const useAiPrompt = Boolean(useAiInput.checked);
        const platforms = {
            youtube: Boolean(platYtInput.checked),
            facebook: Boolean(platFbInput.checked),
            tiktok: Boolean(platTtInput.checked),
        };
        const hasAnyPlatform = platforms.youtube || platforms.facebook || platforms.tiktok;

        persistCurrentPrefs();

        let accountId = 'local';
        if (hasAnyPlatform || useAiPrompt) {
            try {
                accountId = await getSignedInAccountId();
            } catch (authErr) {
                if (hasAnyPlatform) {
                    overallStatusEl.hidden = false;
                    overallStatusEl.textContent = authErr?.message || 'Hãy đăng nhập tài khoản ReupAI trước khi tự động đăng MXH.';
                    return;
                }
            }
        }

        if (platforms.youtube && (!youtubeConn?.connected || !youtubeConn?.channel?.id)) {
            try {
                const conn = await youtubeRequest(window.reupEngineClient, 'connection');
                if (conn?.connected && conn?.channel?.id) {
                    youtubeConn = conn;
                } else {
                    overallStatusEl.hidden = false;
                    overallStatusEl.textContent = 'Bạn đã tích chọn YouTube nhưng chưa kết nối kênh YouTube. Hãy kết nối kênh hoặc bỏ tích YouTube.';
                    return;
                }
            } catch (err) {
                overallStatusEl.hidden = false;
                overallStatusEl.textContent = err?.message || 'Chưa kết nối được kênh YouTube.';
                return;
            }
        }

        batchRunning = true;
        batchAutoPublishStopRequested = false;
        startBtn.disabled = true;
        startBtn.classList.add('is-processing');
        startBtn.innerHTML = `${copyrightIconSvg('bolt', 14)}<span>Đang xử lý…</span>`;
        cancelBtn.disabled = false;
        cancelBtn.textContent = 'Ẩn chạy ngầm';
        closeBtn.disabled = false;
        stopBtn.hidden = false;
        stopBtn.disabled = false;
        stopBtn.textContent = 'Dừng sau tập hiện tại';
        footerHintEl.textContent = 'Bạn có thể đóng cửa sổ này để làm việc khác — tiến trình vẫn tự chạy ngầm. Bấm lại "Xử lý & Tự động đăng" để mở lại.';
        overallStatusEl.hidden = false;

        const batchProcessConfig = resolveSavedBatchProcessConfig(selectedPreset);
        const youtubeApi = (path, opts) => youtubeRequest(window.reupEngineClient, path, opts);
        const checkedLangs = multiLangWrap
            ? [...multiLangWrap.querySelectorAll('input[name="batchApLang"]:checked')].map(el => el.value)
            : [];
        const targetLanguages = resolveBatchTargetLanguages(checkedLangs, batchProcessConfig?.target_language || 'vi');
        const scheduleEnabled = Boolean(scheduleEnabledInput?.checked);
        const scheduleStartValue = scheduleStartInput?.value || '';
        const scheduleIntervalHours = Number(scheduleIntervalSelect?.value || 24);

        let completedCount = 0;

        try {
            for (let index = 0; index < ordered.length; index += 1) {
                if (batchAutoPublishStopRequested) break;

                const video = ordered[index];
                const epNum = startEp + index;
                const thumbDataUrl = thumbnailDataUrls[index] || null;
                const stepPrefix = `Tập ${epNum} (${index + 1}/${ordered.length})`;
                const episodePublishAt = scheduleEnabled
                    ? computeEpisodeScheduleIso(scheduleStartValue, scheduleIntervalHours, index)
                    : null;

                const updateEpisodeState = (status, text, links = []) => {
                    episodeStates.set(video.video_id, { status, text, links });
                    startBtn.innerHTML = `${copyrightIconSvg('bolt', 14)}<span>Đang xử lý (Tập ${epNum} · ${index + 1}/${ordered.length})…</span>`;
                    renderEpisodeRows();
                    renderBatchBar(`${stepPrefix} · ${text}`);
                    overallStatusEl.textContent = `${stepPrefix}: ${text}`;
                };

                let card = document.querySelector(
                    `.compact-video-card[data-video-id="${CSS.escape(String(video.video_id))}"]`,
                );
                if (!card) {
                    renderVideos();
                    card = document.querySelector(
                        `.compact-video-card[data-video-id="${CSS.escape(String(video.video_id))}"]`,
                    );
                }

                for (let langIdx = 0; langIdx < targetLanguages.length; langIdx += 1) {
                    if (batchAutoPublishStopRequested) break;
                    const langCode = targetLanguages[langIdx];
                    const langSuffix = targetLanguages.length > 1 ? ` [${langCode.toUpperCase()}]` : '';
                    const isPrimaryLang = langIdx === 0 && langCode === (batchProcessConfig?.target_language || 'vi');
                    const langProcessConfig = isPrimaryLang
                        ? batchProcessConfig
                        : {
                            ...batchProcessConfig,
                            target_language: langCode,
                            voice: defaultVoiceForLanguage(langCode),
                        };

                    const alreadyHasOutput = isPrimaryLang && (mode === 'voiceover'
                        ? Boolean(video.has_voice_result)
                        : Boolean(video.has_subtitle_result));

                    if (!(skipProcessed && alreadyHasOutput)) {
                        updateEpisodeState('running', `Đang xử lý video${langSuffix}…`);
                        if (card) {
                            await processVideo(video, card, mode, langProcessConfig);
                        }
                        const finishedOk = mode === 'voiceover'
                            ? Boolean(video.has_voice_result)
                            : Boolean(video.has_subtitle_result);
                        if (!finishedOk) {
                            updateEpisodeState('error', `Xử lý video gặp lỗi${langSuffix}`);
                            continue;
                        }
                    }

                    if (batchAutoPublishStopRequested) {
                        updateEpisodeState('complete', 'Đã xử lý xong (Đã dừng trước khi đăng)');
                        break;
                    }

                    if (hasAnyPlatform && (langIdx === 0 || targetLanguages.length > 1)) {
                        const pubOutcome = await generateAndPublishEpisode({
                            youtubeApi,
                            accountId,
                            video,
                            channel: video.channel_key || 'default',
                            mode,
                            episodeNumber: epNum,
                            totalEpisodes: ordered.length,
                            basePrompt: langSuffix ? `${basePrompt} (${langCode.toUpperCase()})`.trim() : basePrompt,
                            useAiPrompt,
                            thumbnailDataUrl: thumbDataUrl,
                            platforms,
                            youtubeConfig: {
                                channelId: youtubeConn?.channel?.id || '',
                                privacy: ytPrivacySelect.value || 'public',
                                madeForKids: false,
                                publishAt: episodePublishAt,
                            },
                            facebookSaved: readSavedSocialTarget(localStorage, 'facebook'),
                            tiktokSaved: readSavedSocialTarget(localStorage, 'tiktok'),
                            onStage: (stageText) => {
                                updateEpisodeState('running', `${stageText}${langSuffix}`);
                            },
                            onThumbnailResolved: (extractedFrame) => {
                                if (extractedFrame && !thumbnailDataUrls[index]) {
                                    thumbnailDataUrls[index] = extractedFrame;
                                    renderEpisodeRows();
                                }
                            },
                        });

                        const links = [];
                        if (pubOutcome.results.youtube?.url) {
                            links.push({ label: `YouTube${langSuffix}`, url: pubOutcome.results.youtube.url });
                        }
                        if (pubOutcome.results.facebook?.url) {
                            links.push({ label: `Facebook${langSuffix}`, url: pubOutcome.results.facebook.url });
                        }
                        if (pubOutcome.results.tiktok?.url) {
                            links.push({ label: `TikTok${langSuffix}`, url: pubOutcome.results.tiktok.url });
                        }

                        if (pubOutcome.errors.length) {
                            updateEpisodeState(
                                links.length ? 'complete' : 'error',
                                links.length
                                    ? `Đã đăng 1 phần${langSuffix} (${pubOutcome.errors.join('; ')})`
                                    : `${pubOutcome.errors.join(' · ')}${langSuffix}`,
                                links,
                            );
                        } else if (langIdx === targetLanguages.length - 1) {
                            const schedLabel = episodePublishAt ? ' (Đã hẹn giờ)' : '';
                            updateEpisodeState('complete', `Đã xử lý & đăng thành công${langSuffix}${schedLabel}`, links);
                            completedCount += 1;
                        }
                    } else if (langIdx === targetLanguages.length - 1) {
                        updateEpisodeState('complete', `Đã xử lý xong video${langSuffix}`);
                        completedCount += 1;
                    }
                }
            }

            overallStatusEl.textContent = batchAutoPublishStopRequested
                ? `Đã dừng theo yêu cầu. Hoàn tất ${completedCount}/${ordered.length} tập.`
                : `Hoàn tất tự động hóa ${completedCount}/${ordered.length} tập!`;
            footerHintEl.textContent = overallStatusEl.textContent;
        } finally {
            batchRunning = false;
            startBtn.disabled = false;
            startBtn.classList.remove('is-processing');
            startBtn.innerHTML = `${copyrightIconSvg('bolt', 14)}<span>Bắt đầu tự động 100%</span>`;
            cancelBtn.disabled = false;
            cancelBtn.textContent = 'Đóng';
            closeBtn.disabled = false;
            stopBtn.hidden = true;
            renderBatchBar('Hoàn tất');
            setTimeout(() => renderBatchBar(), 2000);
            await hydrateCurrentLibraryMeta();
            saveUiState();
        }
    };

    overallStatusEl.hidden = true;
    renderEpisodeRows();
    dialog.showModal();
}


async function addSelectedToCollection() {

    const batchSelect = document.getElementById('batchCollectionSelect');
    const fallbackSelect = document.getElementById('collectionSelect');
    const collectionId = Number(batchSelect?.value || fallbackSelect?.value || 0);

    if (!collectionId) {
        if (batchSelect) batchSelect.focus();
        alert(
            collections.length
                ? 'Hãy chọn Collection muốn lưu ở thanh chọn nhanh.'
                : 'Chưa có Collection nào. Hãy tạo ở trang Collections trước.'
        );
        return;
    }

    const videos = (
        selectedVideos()
    );

    if (!videos.length) {
        return;
    }

    batchRunning =
        true;

    renderBatchBar(
        `0/${videos.length}`
    );

    let addSucceeded = false;

    try {

        for (let start = 0; start < videos.length; start += 200) {
            const chunk = videos.slice(start, start + 200);
            renderBatchBar(`${Math.min(start + chunk.length, videos.length)}/${videos.length}`);
            try {
                await apiJson(
                    `/api/library/collections/${encodeURIComponent(collectionId)}/videos/batch`,
                    {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ videos: chunk.map(videoLibraryPayload) }),
                    }
                );
                for (const video of chunk) {
                    video.collection_ids = Array.from(
                        new Set([...(video.collection_ids || []), collectionId])
                    );
                }
            } catch (batchErr) {
                if (!/not found|404/i.test(String(batchErr?.message || ''))) {
                    throw batchErr;
                }
                for (let idx = 0; idx < chunk.length; idx += 1) {
                    const video = chunk[idx];
                    renderBatchBar(`${start + idx + 1}/${videos.length}`);
                    await apiJson(
                        `/api/library/collections/${encodeURIComponent(collectionId)}/videos`,
                        {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify(videoLibraryPayload(video)),
                        }
                    );
                    video.collection_ids = Array.from(
                        new Set([...(video.collection_ids || []), collectionId])
                    );
                }
            }
        }

        await loadCollections();
        await loadSeries();
        renderVideos();
        saveUiState();
        addSucceeded = true;

    } catch (
        error
    ) {

        alert(
            error.message
        );

    } finally {

        batchRunning =
            false;

        renderBatchBar(
            addSucceeded ? 'Đã thêm' : 'Lỗi'
        );

        setTimeout(
            () => {

                renderBatchBar();

            },
            1000
        );
    }
}


async function downloadSelectedVideos() {

    const videos = (
        selectedVideos()
    );

    if (!videos.length) {
        return;
    }

    batchRunning =
        true;
    batchStopRequested = false;

    renderBatchBar(
        `0/${videos.length}`
    );

    try {

        for (
            let index = 0;
            index < videos.length;
            index += 1
        ) {
            if (batchStopRequested || signal?.aborted) {
                break;
            }

            const video = (
                videos[
                    index
                ]
            );

            renderBatchBar(
                (
                    `${index + 1}/${videos.length}`
                    + ` · tải gốc`
                )
            );

            const card = (
                document.querySelector(
                    `.compact-video-card[data-video-id="${CSS.escape(String(video.video_id))}"]`
                )
            );

            if (!card) {
                continue;
            }

            await downloadVideo(
                video,
                card
            );

            if (batchStopRequested || signal?.aborted) {
                break;
            }

            // Nghi ngan de browser xu ly lan download truoc.
            await new Promise(
                resolve =>
                    setTimeout(
                        resolve,
                        350
                    )
            );
        }

    } finally {

        batchRunning =
            false;

        renderBatchBar(
            'Hoàn tất'
        );

        setTimeout(
            () => {

                renderBatchBar();

            },
            1000
        );
    }
}


function bindV13Manager() {

    const bind = (
        id,
        event,
        handler
    ) => {

        const element = (
            document.getElementById(
                id
            )
        );

        if (element) {

            element.addEventListener(
                event,
                handler
            );
        }
    };

    bind(
        'selectVisibleBtn',
        'click',
        () => {
            selectVisibleVideos();
        }
    );

    bind(
        'seriesQuickBtn',
        'click',
        () => {
            focusSeriesPicker();
        }
    );

    bind(
        'savedSourceSelect',
        'change',
        () => {
            renderSavedSourceInfo();
            saveUiState();
            const source = selectedSavedSource();
            if (source && !isQueueWorkspace) {
                void openTrackedSource(source);
            }
        }
    );

    bind(
        'openSavedSource',
        'click',
        () => {
            openSavedSource();
        }
    );

    bind(
        'followCurrentSource',
        'click',
        () => {
            followCurrentSource();
        }
    );

    initBoostGpuToggle();

    bind(
        'sourceInputMode',
        'change',
        () => {
            updateFollowSourceButton();
        }
    );

    bind(
        'saveCurrentSource',
        'click',
        () => {
            saveCurrentSource();
        }
    );

    bind(
        'deleteSavedSource',
        'click',
        () => {
            deleteSavedSource();
        }
    );

    bind(
        'openDirectVideo',
        'click',
        () => {
            inspectDirectVideo();
        }
    );

    bind(
        'showFavorites',
        'click',
        () => {
            showFavorites();
        }
    );

    bind(
        'createCollection',
        'click',
        () => {
            createCollectionUi();
        }
    );

    bind(
        'deleteCollection',
        'click',
        () => {
            deleteCollectionUi();
        }
    );

    bind(
        'openCollection',
        'click',
        () => {
            openCollectionUi();
        }
    );

    bind(
        'openSeries',
        'click',
        () => {
            openSeriesUi();
        }
    );

    bind(
        'saveOrDeleteSeriesBtn',
        'click',
        () => {
            toggleSaveCurrentSeries();
        }
    );

    bind(
        'collectionSelect',
        'change',
        () => {
            saveUiState();
        }
    );

    bind(
        'seriesSelect',
        'change',
        () => {
            const select = document.getElementById('seriesSelect');
            activeSeriesKey = select?.value || '';

            if (!activeSeriesKey && currentView === 'series') {
                currentView = 'source';
            }

            syncSaveSeriesButton();
            resetAndRender(true);
            saveUiState();
        }
    );

    for (
        const details
        of document.querySelectorAll(
            '#v13Manager .compact-popover'
        )
    ) {

        details.addEventListener(
            'toggle',
            () => {

                if (!details.open) {
                    return;
                }

                for (
                    const other
                    of document.querySelectorAll(
                        '#v13Manager .compact-popover'
                    )
                ) {

                    if (
                        other !== details
                    ) {

                        other.open =
                            false;
                    }
                }
            }
        );
    }

    document.addEventListener('pointerdown', (event) => {
        const target = event.target;
        if (!(target instanceof window.Element)) return;
        if (target.closest('#v13Manager .compact-popover') || target.closest('#sourceSeriesBtn')) return;
        for (const details of document.querySelectorAll('#v13Manager .compact-popover[open]')) {
            details.open = false;
        }
    });

    document.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape') return;
        for (const details of document.querySelectorAll('#v13Manager .compact-popover[open]')) {
            details.open = false;
        }
    });

    bind(
        'directVideoUrl',
        'change',
        () => {
            saveUiState();
        }
    );

    bind(
        'directVideoChannel',
        'change',
        () => {
            saveUiState();
        }
    );

    const directInput = (
        document.getElementById(
            'directVideoUrl'
        )
    );

    if (directInput) {

        directInput.addEventListener(
            'keydown',
            event => {

                if (
                    event.key
                    === 'Enter'
                ) {

                    event.preventDefault();
                    inspectDirectVideo();
                }
            }
        );
    }
}


// =========================================================
// V13.7 TRACKED SOURCES
// =========================================================

function normalizeSourceUrlClient(value) {
    try {
        const url = new URL(prepareSourceInput(value));
        url.hash = '';
        for (const key of [...url.searchParams.keys()]) {
            if (!['p', 't', 'modal_id', 'vid', 'bvid'].includes(key)) url.searchParams.delete(key);
        }
        url.pathname = url.pathname.replace(/\/+$/, '') || '/';
        return url.toString();
    } catch { return String(value || '').trim(); }
}


function currentSourceUrl() {

    return (
        document
        .getElementById(
            'sourceUrl'
        )
        ?.value
        ?.trim()
        || ''
    );
}


function savedSourceForCurrentUrl() {

    const current = (
        normalizeSourceUrlClient(
            currentSourceUrl()
        )
    );

    if (!current) {
        return null;
    }

    return (
        savedSources.find(
            source =>
                normalizeSourceUrlClient(
                    source.profile_url
                )
                === current
        )
        || null
    );
}


function isPlaceholderSourceName(text) {
    const val = String(text || '').trim();
    if (!val) return true;
    return /^(?:bilibili|douyin)\s+\d+$/i.test(val) || /^nguồn\s+mới$/i.test(val);
}

function sourceDisplayNameFromContext(
    platform,
    url
) {

    const firstVideo = (
        currentVideos[
            0
        ]
        || {}
    );

    const candidates = [
        firstVideo.author_name,
        firstVideo.uploader,
        firstVideo.creator_name,
        firstVideo.owner_name,
        firstVideo.channel_name,
        !isPlaceholderSourceName(firstVideo.source_name) ? firstVideo.source_name : '',
    ];

    for (
        const value
        of candidates
    ) {

        const text = (
            String(
                value
                || ''
            )
            .trim()
        );

        if (text) {
            try {
                if (url && !isPlaceholderSourceName(text)) {
                    const nameMap = JSON.parse(localStorage.getItem('reupai:channel-names-v1') || '{}');
                    nameMap[String(url).trim()] = text;
                    localStorage.setItem('reupai:channel-names-v1', JSON.stringify(nameMap));
                }
            } catch {}
            return text;
        }
    }

    try {

        const parsed = (
            new URL(
                url
            )
        );

        if (
            platform
            === 'bilibili'
        ) {

            const match = (
                parsed.pathname
                .match(
                    /\/(\d{4,})/
                )
            );

            if (match) {

                return (
                    `Bilibili ${match[1]}`
                );
            }
        }

        if (
            platform
            === 'douyin'
        ) {

            const match = (
                parsed.pathname
                .match(
                    /\/user\/([^/?#]+)/
                )
            );

            if (match) {

                const shortId = (
                    decodeURIComponent(
                        match[1]
                    )
                    .slice(
                        0,
                        12
                    )
                );

                return (
                    `Douyin ${shortId}`
                );
            }
        }

    } catch {
        // ignore
    }

    const names = {
        bilibili: 'Kênh Bilibili',
        douyin: 'Kênh Douyin',
        youtube: 'Kênh YouTube',
        tiktok: 'Kênh TikTok',
        facebook: 'Kênh Facebook',
        instagram: 'Kênh Instagram',
        twitter: 'Kênh X',
        xiaohongshu: 'Kênh Xiaohongshu',
    };
    try {
        const host = new URL(url).hostname.replace(/^www\./i, '');
        return names[platform] || `Kênh ${host}`;
    } catch {
        return names[platform] || 'Kênh nguồn';
    }
}


function updateFollowSourceButton() {
    syncQuickDouyinButton();

    const button = (
        document.getElementById(
            'followCurrentSource'
        )
    );

    if (!button) {
        return;
    }

    const url = (
        currentSourceUrl()
    );

    const platform = (
        detectPlatformClient(
            url
        )
    );

    const inputMode = (
        document
        .getElementById(
            'sourceInputMode'
        )
        ?.value
        || 'channel'
    );

    const followed = (
        savedSourceForCurrentUrl()
    );

    const label = (
        button.querySelector(
            'span'
        )
    );

    if (
        !url
        || inputMode !== 'channel'
        || platform === 'unknown'
        || !isChannelSourceUrl(
            url,
            platform
        )
    ) {

        button.hidden = true;

        button.disabled =
            true;

        button.classList.remove(
            'is-following'
        );

        if (label) {
            label.textContent =
                'Theo dõi';
        }

        return;
    }

    button.hidden = false;

    if (followed) {

        button.disabled =
            true;

        button.classList.add(
            'is-following'
        );

        if (label) {
            label.textContent =
                'Đang theo dõi';
        }

    } else {

        button.disabled =
            false;

        button.classList.remove(
            'is-following'
        );

        if (label) {
            label.textContent =
                'Theo dõi';
        }
    }
}


function ensureFollowSourceDialog() {

    if (document.getElementById('followSourceDialog')) {
        return document.getElementById('followSourceDialog');
    }

    const dialog = document.createElement('dialog');
    dialog.id = 'followSourceDialog';
    dialog.innerHTML = `
        <form method="dialog" class="follow-source-dialog">
            <div class="follow-dialog-head">
                <div>
                    <h3>Lưu nguồn theo dõi</h3>
                    <p>Chọn ảnh đại diện và đặt tên để lần sau mở nhanh.</p>
                </div>
                <button type="button" class="dialog-close" id="cancelFollowSource" aria-label="Đóng">${uiIcon('close', 16)}</button>
            </div>

            <label class="dialog-label" for="followSourceName">Tên nguồn</label>
            <input id="followSourceName" autocomplete="off" placeholder="Tên kênh">

            <label class="dialog-label">Thumbnail nguồn</label>
            <div id="followSourceThumbs" class="follow-source-thumbs"></div>

            <div class="follow-dialog-actions">
                <button type="button" class="btn secondary" id="cancelFollowSourceBottom">Hủy</button>
                <button type="button" class="btn primary" id="confirmFollowSource">Lưu theo dõi</button>
            </div>
        </form>
    `;

    document.body.appendChild(dialog);

    const close = () => dialog.close();
    dialog.querySelector('#cancelFollowSource').addEventListener('click', close);
    dialog.querySelector('#cancelFollowSourceBottom').addEventListener('click', close);
    dialog.querySelector('#confirmFollowSource').addEventListener(
        'click',
        submitFollowSource
    );

    return dialog;
}


function openFollowSourceDialog() {

    const url = currentSourceUrl();
    const platform = detectPlatformClient(url);
    const inputMode = document.getElementById('sourceInputMode')?.value || 'channel';

    if (!url || inputMode !== 'channel' || !isChannelSourceUrl(url, platform)) {
        alert('Hãy chọn “Cả kênh” rồi dán link kênh trước.');
        return;
    }

    const dialog = ensureFollowSourceDialog();
    const nameInput = dialog.querySelector('#followSourceName');
    const thumbs = dialog.querySelector('#followSourceThumbs');
    const candidates = currentVideos.filter(video => video.cover_url);

    nameInput.value = sourceDisplayNameFromContext(platform, url);
    thumbs.innerHTML = candidates.length
        ? candidates.slice(0, 8).map((video, index) => `
            <button type="button" class="follow-thumb ${index === 0 ? 'selected' : ''}" data-cover="${escapeHtml(video.cover_url)}">
                <img data-engine-cover="${escapeHtml(coverUrl(video.cover_url))}" alt="">
                <span>${escapeHtml(video.title || `Video ${index + 1}`)}</span>
            </button>
        `).join('')
        : '<div class="follow-thumb-empty">Nguồn chưa có thumbnail. Sẽ dùng ảnh mặc định.</div>';

    thumbs.querySelectorAll('.follow-thumb').forEach(button => {
        button.addEventListener('click', () => {
            thumbs.querySelectorAll('.follow-thumb').forEach(item => item.classList.remove('selected'));
            button.classList.add('selected');
        });
    });

    dialog.showModal();
}


async function submitFollowSource() {

    const dialog = document.getElementById('followSourceDialog');
    const url = currentSourceUrl();
    const platform = detectPlatformClient(url);
    const name = dialog.querySelector('#followSourceName').value.trim()
        || sourceDisplayNameFromContext(platform, url);
    const selectedThumb = dialog.querySelector('.follow-thumb.selected');
    const cover = selectedThumb?.dataset.cover || '';
    const button = dialog.querySelector('#confirmFollowSource');

    button.disabled = true;
    button.textContent = 'Đang lưu...';

    try {
        const data = await apiJson('/api/library/sources', {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({
                platform,
                name,
                url,
                channel: 'default',
                cover_url: cover,
                auto_process: false,
                min_views: 0,
            }),
        });

        dialog.close();
        await loadSavedSources();

        const select = document.getElementById('savedSourceSelect');
        if (data.source && select) {
            select.value = String(data.source.id);
        }

        updateFollowSourceButton();
        renderTrackedSourcesSidebar();
        if (currentView === 'tracked') {
            renderTrackedSourcesView();
        }
    } catch (error) {
        alert(error.message);
    } finally {
        button.disabled = false;
        button.textContent = 'Lưu theo dõi';
    }
}


async function followCurrentSource() {

    openFollowSourceDialog();
    return;

    const url = (
        currentSourceUrl()
    );

    const platform = (
        detectPlatformClient(
            url
        )
    );

    if (
        !url
        || ![
            'bilibili',
            'douyin'
        ].includes(
            platform
        )
    ) {

        alert(
            'Mở một nguồn Bilibili hoặc Douyin trước.'
        );

        return;
    }

    const existing = (
        savedSourceForCurrentUrl()
    );

    if (existing) {

        updateFollowSourceButton();
        return;
    }

    const channel = (
        document
        .getElementById(
            'saveSourceChannel'
        )
        ?.value
        || 'default'
    );

    const name = (
        sourceDisplayNameFromContext(
            platform,
            url
        )
    );

    const button = (
        document.getElementById(
            'followCurrentSource'
        )
    );

    if (button) {

        button.disabled =
            true;
    }

    try {

        const data = (
            await apiJson(
                '/api/library/sources',
                {
                    method:
                        'POST',

                    headers: {
                        'Content-Type':
                            'application/json'
                    },

                    body:
                        JSON.stringify({
                            platform:
                                platform,

                            name:
                                name,

                            url:
                                url,

                            channel:
                                channel,

                            auto_process:
                                false,

                            min_views:
                                0
                        })
                }
            )
        );

        await loadSavedSources();

        const select = (
            document.getElementById(
                'savedSourceSelect'
            )
        );

        if (
            data.source
            && select
        ) {

            select.value =
                String(
                    data.source.id
                );
        }

        updateFollowSourceButton();
        renderTrackedSourcesSidebar();
        if (currentView === 'tracked') {
            renderTrackedSourcesView();
        }

    } catch (
        error
    ) {

        if (button) {

            button.disabled =
                false;
        }

        alert(
            error.message
        );
    }
}


function findTrackedSourcesSidebarItem() {

    const candidates = [
        ...document.querySelectorAll(
            'a, button, div, li'
        )
    ];

    return (
        candidates.find(
            element => {

                const text = (
                    element.textContent
                    || ''
                )
                .replace(
                    /\s+/g,
                    ' '
                )
                .trim()
                .toLowerCase();

                if (
                    !text.startsWith(
                        'nguồn theo dõi'
                    )
                ) {
                    return false;
                }

                const nestedMatch = (
                    [
                        ...element.children
                    ]
                    .some(
                        child =>
                            (
                                child.textContent
                                || ''
                            )
                            .replace(
                                /\s+/g,
                                ' '
                            )
                            .trim()
                            .toLowerCase()
                            .startsWith(
                                'nguồn theo dõi'
                            )
                    )
                );

                return !nestedMatch;
            }
        )
        || null
    );
}


function trackedSourcesIcon() {

    return `
        <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
        >
            <circle cx="12" cy="8" r="3"/>
            <path d="M6.5 19c.8-3.2 2.7-5 5.5-5s4.7 1.8 5.5 5"/>
            <path d="m18.5 5.5 1.5 1.5L22.5 4"/>
        </svg>
    `;
}


function setTrackedSidebarActive(
    active
) {
    document.body.classList.toggle(
        'is-tracked-view',
        !!active
    );

    const nav = (
        document.getElementById(
            'trackedSourcesNav'
        )
    );

    const sourceLink = (
        findSourcesSidebarLink()
    );

    const favoriteLink = (
        document.getElementById(
            'sidebarFavorites'
        )
    );

    if (!nav) {
        return;
    }

    nav.classList.toggle(
        'active',
        !!active
    );

    if (active) {

        nav.setAttribute(
            'aria-current',
            'page'
        );

        if (sourceLink) {
            sourceLink.classList.remove(
                'active'
            );
        }

        if (favoriteLink) {
            favoriteLink.classList.remove(
                'active'
            );
        }

    } else {

        nav.removeAttribute(
            'aria-current'
        );
    }
}


function ensureTrackedSourcesNav() {

    if (
        document.getElementById(
            'trackedSourcesNav'
        )
    ) {
        return;
    }

    const nav = (
        findTrackedSourcesSidebarItem()
    );

    if (!nav) {
        return;
    }

    nav.id =
        'trackedSourcesNav';

    nav.classList.remove(
        'disabled'
    );

    nav.removeAttribute(
        'disabled'
    );

    nav.removeAttribute(
        'aria-disabled'
    );

    nav.style.opacity =
        '1';

    nav.style.pointerEvents =
        'auto';

    nav.style.cursor =
        'pointer';

    if (
        nav.tagName
        .toLowerCase()
        === 'a'
    ) {

        nav.href =
            '/sources?view=tracked';

    } else {

        nav.setAttribute(
            'role',
            'button'
        );

        nav.setAttribute(
            'tabindex',
            '0'
        );
    }

    nav.innerHTML = `
        <span class="tracked-nav-icon">
            ${trackedSourcesIcon()}
        </span>

        <span class="tracked-nav-label">
            Nguồn theo dõi
        </span>

        <span
            class="tracked-nav-count"
            id="trackedSourcesCount"
        >
            ${savedSources.length}
        </span>
    `;

    const openView = event => {

        if (event) {
            event.preventDefault();
        }

        history.pushState(
            {
                view:
                    'tracked'
            },
            '',
            '/sources?view=tracked'
        );

        renderTrackedSourcesView();
    };

    nav.addEventListener(
        'click',
        openView
    );

    nav.addEventListener(
        'keydown',
        event => {

            if (
                event.key
                === 'Enter'
                || event.key
                === ' '
            ) {

                event.preventDefault();
                openView();
            }
        }
    );
}


function updateTrackedSourcesNavCount() {

    const count = (
        document.getElementById(
            'trackedSourcesCount'
        )
    );

    if (count) {

        count.textContent =
            String(
                savedSources.length
            );
    }
}


function renderTrackedSourcesSidebar() {

    ensureTrackedSourcesNav();
    updateTrackedSourcesNavCount();
    updateFollowSourceButton();
}


function requestedTrackedSourceFromUrl() {

    const params = (
        new URLSearchParams(
            window.location.search
        )
    );

    const raw = (
        params.get(
            'source'
        )
    );

    if (!raw) {
        return null;
    }

    const id = Number(
        raw
    );

    return (
        Number.isFinite(
            id
        )
        ? id
        : null
    );
}


async function syncTrackedSourceFromUrl() {

    const sourceId = (
        requestedTrackedSourceFromUrl()
    );

    if (!sourceId) {
        return false;
    }

    const source = (
        savedSources.find(
            item =>
                Number(
                    item.id
                )
                === Number(
                    sourceId
                )
        )
        || null
    );

    if (!source) {
        return false;
    }

    await openTrackedSource(
        source,
        {
            updateUrl:
                false
        }
    );

    return true;
}


async function openTrackedSource(
    source,
    {
        updateUrl = true
    } = {}
) {

    if (!source) {
        return;
    }

    const sourceInput = document.getElementById('sourceUrl');
    if (!sourceInput) {
        return;
    }

    const root = document.getElementById('videos');
    if (root) {
        root.classList.remove('tracked-sources-view');
    }

    resetChannelFilterState();
    hideSourceErrorBanner();
    clearSourceRateLimitCooldown();

    currentPage = 1;
    sourceTotal = null;
    totalPages = null;
    remoteHasMore = true;
    sourceCachedCount = 0;
    for (const key of Object.keys(pageCache)) {
        delete pageCache[key];
    }

    sourceInput.value = source.profile_url;
    const modeEl = document.getElementById('sourceInputMode');
    if (modeEl) modeEl.value = 'channel';

    const select = document.getElementById('savedSourceSelect');
    if (select) {
        select.value = String(source.id);
    }
    renderSavedSourceInfo();

    currentView = 'source';
    setSidebarFavoriteActive(false);
    updateViewLabel(`Nguồn: ${source.name}`);

    if (updateUrl) {
        history.pushState(
            { source: source.id },
            '',
            '/sources?source=' + encodeURIComponent(source.id)
        );
    }

    saveSourceSession();
    await loadVideos();

    setTrackedSidebarActive(true);
    updateFollowSourceButton();
    saveUiState();
}


function trackedSourceCardHtml(
    source
) {

    const platform = (
        String(
            source.platform
            || ''
        )
        .toLowerCase()
    );

    const platformName = (
        platform
        === 'douyin'
        ? 'Douyin'
        : (
            platform
            === 'bilibili'
            ? 'Bilibili'
            : platform
        )
    );

    const rawName = String(source.name || '').trim();
    let displayName = rawName || 'Nguồn không tên';
    if (isPlaceholderSourceName(displayName)) {
        try {
            const nameMap = JSON.parse(localStorage.getItem('reupai:channel-names-v1') || '{}');
            const cached = nameMap[String(source.profile_url || '').trim()];
            if (cached && !isPlaceholderSourceName(cached)) displayName = cached;
        } catch {}
    }

    return `
        <article
            class="tracked-channel-card"
            data-source-id="${escapeHtml(String(source.id))}"
        >

            <div class="tracked-channel-top">
                <div
                    class="tracked-channel-avatar ${escapeHtml(platform)}"
                >
                    ${source.cover_url
                        ? `<img data-engine-cover="${escapeHtml(coverUrl(source.cover_url))}" alt="">`
                        : (
                            platform
                            === 'douyin'
                            ? 'D'
                            : (
                                platform
                                === 'bilibili'
                                ? 'B'
                                : '•'
                            )
                        )
                    }
                </div>

                <div class="tracked-channel-copy">
                    <div class="tracked-channel-name" title="${escapeHtml(displayName)}">
                        ${escapeHtml(displayName)}
                    </div>
                    <div class="tracked-channel-meta">
                        <span class="tracked-platform-pill is-${escapeHtml(platform)}">${escapeHtml(platformName)}</span>
                        <span>${escapeHtml(formatSavedSourceCountLabel(source))}</span>
                    </div>
                </div>

                <div class="tracked-channel-tools">
                    <button
                        type="button"
                        class="tracked-channel-edit"
                        title="Đổi tên kênh"
                        aria-label="Đổi tên kênh"
                    >
                        ${uiIcon('edit', 15)}
                    </button>

                    <button
                        type="button"
                        class="tracked-channel-delete"
                        title="Bỏ theo dõi"
                        aria-label="Bỏ theo dõi"
                    >
                        ${uiIcon('trash', 15)}
                    </button>
                </div>
            </div>

            <div class="tracked-channel-url" title="${escapeHtml(source.profile_url || '')}">
                ${escapeHtml(source.profile_url || '')}
            </div>

            <div class="tracked-channel-actions">

                <button
                    type="button"
                    class="tracked-channel-open"
                >
                    Mở nguồn
                </button>

                <button
                    type="button"
                    class="tracked-channel-series"
                >
                    Xem series
                </button>

            </div>

            <div class="tracked-channel-quick-bar" style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px;padding-top:8px;border-top:1px solid rgba(255,255,255,0.07);">
                <button type="button" class="btn secondary tracked-channel-sync" style="flex:1;min-height:30px;padding:4px 8px;font-size:11.5px;" title="Đồng bộ video mới nhất từ kênh này">
                    ↻ Quét mới
                </button>
                <button type="button" class="btn secondary tracked-channel-autopipe" style="flex:1;min-height:30px;padding:4px 8px;font-size:11.5px;border-color:rgba(239,68,68,0.4);color:#fecaca;" title="Mở Tự động hóa 1 Chạm với kênh này">
                    ⚡ 1 Chạm
                </button>
                <button type="button" class="btn secondary tracked-channel-yt" style="min-height:30px;padding:4px 8px;font-size:11.5px;" title="Đẩy kênh này sang YouTube Studio">
                    ▶ YouTube
                </button>
                <button type="button" class="btn secondary tracked-channel-shorts" style="min-height:30px;padding:4px 8px;font-size:11.5px;" title="Đẩy kênh này sang Shorts Studio">
                    📱 Shorts
                </button>
            </div>

        </article>
    `;
}


async function editTrackedSource(source) {

    const name = window.prompt(
        'Tên mới cho nguồn:',
        source.name || ''
    );

    if (name === null || !name.trim()) {
        return;
    }

    try {
        await apiJson(
            `/api/library/sources/${encodeURIComponent(source.id)}`,
            {
                method: 'PATCH',
                headers: {'Content-Type': 'application/json'},
                body: JSON.stringify({name: name.trim()}),
            }
        );

        await loadSavedSources();
        renderTrackedSourcesView();
    } catch (error) {
        alert(error.message);
    }
}


async function openTrackedSourceSeries(source) {
    await openTrackedSource(source);
    focusSeriesPicker();
}


function startNewTrackedSource() {

    const input = document.getElementById('sourceUrl');
    const mode = document.getElementById('sourceInputMode');
    const root = document.getElementById('videos');

    if (mode) {
        mode.value = 'channel';
    }

    if (input) {
        input.value = '';
        input.focus();
    }

    currentView = 'source';
    activeSeriesKey = '';
    root?.classList.remove('tracked-sources-view');
    if (root) {
        root.innerHTML = '';
    }
    updateViewLabel('Nguồn mới');
    updateSourceInfo('Dán link kênh rồi bấm Đồng bộ nguồn');
    setTrackedSidebarActive(false);
    history.pushState({}, '', '/sources');
}


function renderTrackedSourcesView() {

    const root = (
        document.getElementById(
            'videos'
        )
    );

    if (!root) {
        return;
    }

    currentView =
        'tracked';

    activeSeriesKey = '';

    currentVideos =
        [];

    sourceTotal =
        savedSources.length;

    totalPages =
        1;

    remoteHasMore =
        false;

    root.innerHTML =
        '';

    root.classList.add(
        'tracked-sources-view'
    );

    const bottomPages = document.getElementById('bottomPages');
    if (bottomPages) bottomPages.innerHTML = '';
    const pageInfo = document.getElementById('pageInfo');
    if (pageInfo) pageInfo.textContent = '';

    updateViewLabel(
        'Nguồn theo dõi'
    );

    updateSourceInfo(
        `${savedSources.length} kênh đang theo dõi`
    );

    const header = (
        document.createElement(
            'div'
        )
    );

    header.className =
        'tracked-view-header';

    header.innerHTML = `
        <div>
            <h2>Nguồn theo dõi</h2>
            <p>
                Quản lý kênh, quét video mới, xem series hoặc đẩy thẳng sang Studio 1 chạm.
            </p>
        </div>

        <div class="tracked-view-tools" style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
            <input
                type="search"
                class="tracked-search-input"
                placeholder="Tìm kênh theo tên / nền tảng…"
                aria-label="Tìm kênh theo dõi"
                style="min-height:34px;padding:0 10px;border-radius:8px 2px 8px 2px;border:1px solid rgba(255,255,255,0.14);background:#0d0d10;color:#f8fafc;font-size:12px;min-width:190px;"
            />
            <span class="tracked-view-count">
                ${savedSources.length} kênh
            </span>
            <button type="button" class="btn secondary tracked-sync-all" style="min-height:34px;font-size:12px;">
                ↻ Đồng bộ tất cả
            </button>
            <button type="button" class="btn primary tracked-add-source">
                + Thêm nguồn theo dõi
            </button>
        </div>
    `;

    header
        .querySelector('.tracked-add-source')
        .addEventListener('click', startNewTrackedSource);

    const syncAllBtn = header.querySelector('.tracked-sync-all');
    if (syncAllBtn) {
        syncAllBtn.addEventListener('click', async () => {
            if (!savedSources.length) return;
            syncAllBtn.disabled = true;
            const origText = syncAllBtn.textContent;
            let ok = 0;
            for (let i = 0; i < savedSources.length; i += 1) {
                const src = savedSources[i];
                syncAllBtn.textContent = `↻ Đang quét ${i + 1}/${savedSources.length}…`;
                try {
                    if (src.profile_url) {
                        await apiJson('/api/videos', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ url: src.profile_url, limit: 20, refresh: true }),
                        });
                        ok += 1;
                    }
                } catch {}
            }
            await loadSavedSources();
            syncAllBtn.disabled = false;
            syncAllBtn.textContent = origText;
            updateSourceInfo(`Đã đồng bộ xong ${ok}/${savedSources.length} kênh theo dõi.`);
            renderTrackedSourcesView();
        });
    }

    root.appendChild(
        header
    );

    if (
        !savedSources.length
    ) {

        const empty = (
            document.createElement(
                'div'
            )
        );

        empty.className =
            'tracked-view-empty';

        empty.innerHTML = `
            <div class="tracked-empty-icon">
                ${trackedSourcesIcon()}
            </div>

            <strong>
                Chưa theo dõi kênh nào
            </strong>

            <span>
                Dán link kênh ở phía trên, đồng bộ thumbnail,
                rồi bấm Theo dõi để lưu.
            </span>
        `;

        root.appendChild(
            empty
        );

        setTrackedSidebarActive(
            true
        );

        saveUiState();
        return;
    }

    const grid = (
        document.createElement(
            'div'
        )
    );

    grid.className =
        'tracked-channel-grid';

    for (
        const source
        of savedSources
    ) {

        const holder = (
            document.createElement(
                'div'
            )
        );

        holder.innerHTML =
            trackedSourceCardHtml(
                source
            );

        const card = (
            holder.firstElementChild
        );

        card
        .querySelector(
            '.tracked-channel-open'
        )
        .addEventListener(
            'click',
            () => {

                openTrackedSource(
                    source
                );
            }
        );

        card
        .querySelector(
            '.tracked-channel-delete'
        )
        .addEventListener(
            'click',
            async event => {

                event.stopPropagation();

                if (
                    !confirm(
                        `Bỏ theo dõi "${source.name}"?`
                    )
                ) {
                    return;
                }

                try {

                    await apiJson(
                        (
                            '/api/library/sources/'
                            + encodeURIComponent(
                                source.id
                            )
                        ),
                        {
                            method:
                                'DELETE'
                        }
                    );

                    await loadSavedSources();

                    renderTrackedSourcesView();

                } catch (
                    error
                ) {

                    alert(
                        error.message
                    );
                }
            }
        );

        card
        .querySelector(
            '.tracked-channel-edit'
        )
        .addEventListener(
            'click',
            () => {
                editTrackedSource(source);
            }
        );

        card
        .querySelector(
            '.tracked-channel-series'
        )
        .addEventListener(
            'click',
            () => {
                openTrackedSourceSeries(source);
            }
        );

        const syncOneBtn = card.querySelector('.tracked-channel-sync');
        if (syncOneBtn) {
            syncOneBtn.addEventListener('click', async () => {
                if (!source.profile_url) return;
                syncOneBtn.disabled = true;
                const prev = syncOneBtn.textContent;
                syncOneBtn.textContent = '⏳ Đang quét…';
                try {
                    await apiJson('/api/videos', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ url: source.profile_url, limit: 20, refresh: true }),
                    });
                    await loadSavedSources();
                    renderTrackedSourcesView();
                } catch (err) {
                    alert(err?.message || 'Không quét được kênh này.');
                } finally {
                    syncOneBtn.disabled = false;
                    syncOneBtn.textContent = prev;
                }
            });
        }

        const autoPipeBtn = card.querySelector('.tracked-channel-autopipe');
        if (autoPipeBtn) {
            autoPipeBtn.addEventListener('click', () => {
                window.location.href = '/studio/auto-pipeline';
            });
        }

        const ytBtn = card.querySelector('.tracked-channel-yt');
        if (ytBtn) {
            ytBtn.addEventListener('click', () => {
                try {
                    window.sessionStorage.setItem('reupai:studio-seed', JSON.stringify({ url: source.profile_url || '', sourceId: source.id }));
                } catch {}
                window.location.href = '/studio/youtube';
            });
        }

        const shortsBtn = card.querySelector('.tracked-channel-shorts');
        if (shortsBtn) {
            shortsBtn.addEventListener('click', () => {
                try {
                    window.sessionStorage.setItem('reupai:studio-seed', JSON.stringify({ url: source.profile_url || '', sourceId: source.id }));
                } catch {}
                window.location.href = '/studio/shorts';
            });
        }

        card.dataset.searchText = `${source.name || ''} ${source.platform || ''} ${source.profile_url || ''}`.toLowerCase();

        grid.appendChild(
            card
        );
    }

    root.appendChild(
        grid
    );

    const searchInput = header.querySelector('.tracked-search-input');
    if (searchInput) {
        searchInput.addEventListener('input', () => {
            const q = searchInput.value.trim().toLowerCase();
            grid.querySelectorAll('.tracked-channel-card').forEach((el) => {
                const hay = el.dataset.searchText || el.textContent.toLowerCase();
                el.style.display = !q || hay.includes(q) ? '' : 'none';
            });
        });
    }

    setTrackedSidebarActive(
        true
    );

    saveUiState();
}


function requestedTrackedViewFromUrl() {

    const params = (
        new URLSearchParams(
            window.location.search
        )
    );

    return (
        params.get(
            'view'
        )
        === 'tracked'
    );
}


function injectTrackedSourcesSidebarStyle() {

    if (
        document.getElementById(
            'trackedSourcesSidebarStyle'
        )
    ) {
        return;
    }

    const style = (
        document.createElement(
            'style'
        )
    );

    style.id =
        'trackedSourcesSidebarStyle';

    style.textContent = `
        #trackedSourcesNav {
            display: flex !important;
            align-items: center !important;
            gap: 12px !important;
        }

        #trackedSourcesNav .tracked-nav-icon {
            width: 20px;
            min-width: 20px;
            display: inline-grid;
            place-items: center;
        }

        #trackedSourcesNav .tracked-nav-label {
            flex: 1;
            min-width: 0;
            overflow: hidden;
            white-space: nowrap;
            text-overflow: ellipsis;
        }

        #trackedSourcesNav .tracked-nav-count {
            min-width: 22px;
            height: 20px;
            display: inline-grid;
            place-items: center;
            padding: 0 6px;
            border-radius: 999px;
            background: rgba(148,163,184,.08);
            color: #728197;
            font-size: 9px;
            font-weight: 800;
        }

        #trackedSourcesNav.active
        .tracked-nav-count {
            background: rgba(255,255,255,.14);
            color: #f4f4f5;
        }

        #videos.tracked-sources-view {
            display: block !important;
        }

        .tracked-view-header {
            width: 100%;
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 20px;
            margin-bottom: 14px;
            padding: 4px 2px;
        }

        .tracked-view-header h2 {
            margin: 0;
            color: #f4f7fb;
            font-size: 18px;
            font-weight: 800;
        }

        .tracked-view-header p {
            margin: 5px 0 0;
            color: #718198;
            font-size: 11.5px;
        }

        .tracked-view-count {
            flex: none;
            padding: 6px 9px;
            border: 1px solid rgba(148,163,184,.12);
            border-radius: 999px;
            background: rgba(148,163,184,.05);
            color: #91a0b5;
            font-size: 10.5px;
            font-weight: 700;
        }

        .tracked-channel-grid {
            width: 100%;
            display: grid;
            grid-template-columns:
                repeat(2, minmax(0,1fr));
            gap: 12px;
        }

        .tracked-channel-card {
            min-width: 0;
            display: grid;
            grid-template-columns:
                46px minmax(0,1fr);
            gap: 12px;
            padding: 14px;
            border: 1px solid #26364d;
            border-radius: 14px;
            background: #111a28;
        }

        .tracked-channel-card:hover {
            border-color: #3b4d69;
            background: #131d2c;
        }

        .tracked-channel-avatar {
            width: 44px;
            height: 44px;
            display: grid;
            place-items: center;
            border: 1px solid rgba(148,163,184,.14);
            border-radius: 12px;
            background: #172234;
            color: #aebbd0;
            font-size: 15px;
            font-weight: 900;
        }

        .tracked-channel-avatar.bilibili {
            color: #7dd3fc;
            background: rgba(56,189,248,.08);
            border-color: rgba(56,189,248,.16);
        }

        .tracked-channel-avatar.douyin {
            color: #f0abfc;
            background: rgba(232,121,249,.07);
            border-color: rgba(232,121,249,.15);
        }

        .tracked-channel-main {
            min-width: 0;
        }

        .tracked-channel-head {
            display: flex;
            align-items: flex-start;
            justify-content: space-between;
            gap: 9px;
        }

        .tracked-channel-copy {
            min-width: 0;
        }

        .tracked-channel-name {
            overflow: hidden;
            color: #f4f7fb;
            font-size: 13px;
            font-weight: 800;
            white-space: nowrap;
            text-overflow: ellipsis;
        }

        .tracked-channel-meta {
            display: flex;
            align-items: center;
            gap: 5px;
            margin-top: 4px;
            color: #728197;
            font-size: 10px;
        }

        .tracked-channel-delete {
            width: 32px;
            height: 32px;
            min-width: 32px;
            display: grid;
            place-items: center;
            padding: 0;
            border: 1px solid rgba(255,107,107,.16);
            border-radius: 9px;
            background: rgba(255,107,107,.05);
            color: #9a6e76;
            cursor: pointer;
        }

        .tracked-channel-delete:hover {
            background: rgba(255,107,107,.10);
            color: #ff8989;
        }

        .tracked-channel-url {
            margin-top: 9px;
            overflow: hidden;
            color: #586980;
            font-size: 9.5px;
            white-space: nowrap;
            text-overflow: ellipsis;
        }

        .tracked-channel-actions {
            display: flex;
            align-items: center;
            gap: 8px;
            margin-top: 11px;
        }

        .tracked-channel-open {
            min-height: 32px;
            padding: 0 11px;
            border: 1px solid #ffffff;
            border-radius: 8px;
            background: #f4f4f5;
            color: #09090b;
            font-size: 10.5px;
            font-weight: 750;
            cursor: pointer;
        }

        .tracked-channel-key {
            overflow: hidden;
            color: #687991;
            font-size: 9.5px;
            white-space: nowrap;
            text-overflow: ellipsis;
        }

        .tracked-view-empty {
            min-height: 220px;
            display: flex;
            flex-direction: column;
            align-items: center;
            justify-content: center;
            gap: 7px;
            border: 1px dashed #28374e;
            border-radius: 14px;
            color: #75849a;
            text-align: center;
        }

        .tracked-empty-icon {
            width: 42px;
            height: 42px;
            display: grid;
            place-items: center;
            margin-bottom: 3px;
            border-radius: 12px;
            background: rgba(148,163,184,.06);
        }

        .tracked-view-empty strong {
            color: #cbd5e1;
            font-size: 12px;
        }

        .tracked-view-empty span {
            max-width: 340px;
            font-size: 10.5px;
        }

        #followCurrentSource {
            min-width: 102px;
        }

        #followCurrentSource.is-following {
            border-color:
                rgba(52,211,153,.20) !important;
            background:
                rgba(52,211,153,.07) !important;
            color: #7ee0ba !important;
            opacity: 1 !important;
        }

        @media (max-width: 1100px) {
            .tracked-channel-grid {
                grid-template-columns: 1fr;
            }
        }
    `;

    document.head.appendChild(
        style
    );
}


// =========================================================
// V13.6 SIDEBAR FAVORITES
// =========================================================

function sidebarHeartIcon() {
    return uiIcon('heart', 18);
}


function findSourcesSidebarLink() {

    const links = [
        ...document.querySelectorAll(
            'a[href]'
        )
    ];

    return (
        links.find(
            link => {

                try {

                    const url = (
                        new URL(
                            link.href,
                            window.location.origin
                        )
                    );

                    return (
                        url.pathname
                        === '/sources'
                        && !link.id
                            ?.includes(
                                'sidebarFavorites'
                            )
                    );

                } catch {

                    return false;
                }
            }
        )
        || null
    );
}


function setSidebarFavoriteActive(
    active
) {

    const sourceLink = (
        findSourcesSidebarLink()
    );

    const favoriteLink = (
        document.getElementById(
            'sidebarFavorites'
        )
    );

    if (!favoriteLink) {
        return;
    }

    if (active) {

        setTrackedSidebarActive(
            false
        );

        favoriteLink.classList.add(
            'active'
        );

        favoriteLink.setAttribute(
            'aria-current',
            'page'
        );

        if (sourceLink) {

            sourceLink.classList.remove(
                'active'
            );

            sourceLink.removeAttribute(
                'aria-current'
            );
        }

    } else {

        favoriteLink.classList.remove(
            'active'
        );

        favoriteLink.removeAttribute(
            'aria-current'
        );

        if (
            sourceLink
            && window.location.pathname
            === '/sources'
        ) {

            sourceLink.classList.add(
                'active'
            );
        }
    }
}


function ensureSidebarFavorites() {

    if (
        document.getElementById(
            'sidebarFavorites'
        )
    ) {
        return;
    }

    const links = [
        ...document.querySelectorAll(
            'a[href]'
        )
    ];

    const sourceLink = (
        findSourcesSidebarLink()
    );

    const downloadsLink = (
        links.find(
            link => {

                try {

                    return (
                        new URL(
                            link.href,
                            window.location.origin
                        )
                        .pathname
                        === '/downloads'
                    );

                } catch {

                    return false;
                }
            }
        )
        || null
    );

    const templateLink = (
        downloadsLink
        || sourceLink
    );

    if (
        !templateLink
        || !templateLink.parentElement
    ) {
        return;
    }

    const favoriteLink = (
        templateLink.cloneNode(
            false
        )
    );

    favoriteLink.id =
        'sidebarFavorites';

    favoriteLink.href =
        '/sources?view=favorites';

    favoriteLink.classList.remove(
        'active'
    );

    favoriteLink.removeAttribute(
        'aria-current'
    );

    favoriteLink.innerHTML = `
        <span class="sidebar-favorite-icon">
            ${sidebarHeartIcon()}
        </span>

        <span class="sidebar-favorite-label">
            Video yêu thích
        </span>
    `;

    templateLink.insertAdjacentElement(
        'afterend',
        favoriteLink
    );

    favoriteLink.addEventListener(
        'click',
        async event => {

            event.preventDefault();

            history.pushState(
                {
                    view:
                        'favorites'
                },
                '',
                '/sources?view=favorites'
            );

            await showFavorites();
        }
    );

    const style = (
        document.createElement(
            'style'
        )
    );

    style.id =
        'sidebarFavoritesStyle';

    style.textContent = `
        #sidebarFavorites {
            display: flex !important;
            align-items: center !important;
            gap: 12px !important;
        }

        #sidebarFavorites .sidebar-favorite-icon {
            width: 20px;
            min-width: 20px;
            display: inline-grid;
            place-items: center;
        }

        #sidebarFavorites .sidebar-favorite-icon svg {
            width: 18px;
            height: 18px;
            display: block;
        }

        #sidebarFavorites .sidebar-favorite-label {
            min-width: 0;
            overflow: hidden;
            white-space: nowrap;
            text-overflow: ellipsis;
        }

        #sidebarFavorites.active
        .sidebar-favorite-icon svg {
            fill: currentColor;
        }
    `;

    document.head.appendChild(
        style
    );
}


function requestedViewFromUrl() {

    const params = (
        new URLSearchParams(
            window.location.search
        )
    );

    return (
        params.get(
            'view'
        )
        || ''
    );
}


async function syncSidebarViewFromUrl() {

    const view = (
        requestedViewFromUrl()
    );

    if (
        view
        === 'favorites'
    ) {

        await showFavorites();

        setSidebarFavoriteActive(
            true
        );

        return true;
    }

    setSidebarFavoriteActive(
        false
    );

    return false;
}


window.addEventListener(
    'popstate',
    async () => {

        if (
            requestedTrackedViewFromUrl()
        ) {

            renderTrackedSourcesView();
            return;
        }

        const trackedHandled = (
            await syncTrackedSourceFromUrl()
        );

        if (trackedHandled) {
            return;
        }

        const handled = (
            await syncSidebarViewFromUrl()
        );

        if (!handled) {

            currentView =
                'source';

            const sourceUrl = (
                document
                .getElementById(
                    'sourceUrl'
                )
                ?.value
                ?.trim()
                || ''
            );

            if (sourceUrl) {

                await loadVideos();
            }
        }
    }
);


// =========================================================
// PERSISTENT UI STATE
// =========================================================

function buildUiState() {

    const sourceUrl = (
        document
        .getElementById(
            'sourceUrl'
        )
        ?.value
        ?.trim()
        || ''
    );

    const search = (
        document
        .getElementById(
            'searchInput'
        )
        ?.value
        || ''
    );

    const status = (
        document
        .getElementById(
            'statusFilter'
        )
        ?.value
        || 'all'
    );

    return {
        version:
            13,

        currentView:
            currentView,

        sourceUrl:
            sourceUrl,

        currentPage:
            currentPage,

        sourceTotal:
            sourceTotal,

        totalPages:
            totalPages,

        remoteHasMore:
            remoteHasMore,

        currentSort:
            currentSort,

        search:
            search,

        status:
            status,

        selectedSavedSource:
            (
                document
                .getElementById(
                    'savedSourceSelect'
                )
                ?.value
                || ''
            ),

        selectedCollection:
            (
                document
                .getElementById(
                    'collectionSelect'
                )
                ?.value
                || ''
            ),

        selectedSeries:
            (
                document
                .getElementById(
                    'seriesSelect'
                )
                ?.value
                || ''
            ),

        directVideoUrl:
            (
                document
                .getElementById(
                    'directVideoUrl'
                )
                ?.value
                || ''
            ),

        directVideoChannel:
            (
                document
                .getElementById(
                    'directVideoChannel'
                )
                ?.value
                || 'default'
            ),

        scrollY:
            window.scrollY
            || 0,

        selectedVideoIds: [],

        // Snapshot ngan gon: source page chi 10 video,
        // library view gioi han 100 de localStorage khong phinh.
        currentVideos:
            currentVideos.slice(
                0,
                100
            )
    };
}


function readUiState() {

    try {

        const raw = (
            localStorage.getItem(
                UI_STATE_KEY
            )
        );

        if (!raw) {
            return null;
        }

        return JSON.parse(
            raw
        );

    } catch {

        return null;
    }
}


function queueServerStateSave(
    state
) {

    clearTimeout(
        serverStateTimer
    );

    serverStateTimer = setTimeout(
        () => {

            apiJson(
                '/api/library/ui-state/sources_v13',
                {
                    method:
                        'PUT',

                    headers: {
                        'Content-Type':
                            'application/json'
                    },

                    body:
                        JSON.stringify({
                            value:
                                state
                        })
                }
            )
            .catch(
                () => {}
            );

        },
        900
    );
}


function saveUiState() {

    clearTimeout(
        uiStateTimer
    );

    uiStateTimer = setTimeout(
        () => {

            const state = (
                buildUiState()
            );

            try {

                localStorage.setItem(
                    UI_STATE_KEY,
                    JSON.stringify(
                        state
                    )
                );

            } catch (
                error
            ) {

                console.warn(
                    'localStorage:',
                    error
                );
            }

            queueServerStateSave(
                state
            );

        },
        100
    );
}


async function readUiStateWithServerFallback() {

    const local = (
        readUiState()
    );

    if (local) {
        return local;
    }

    try {

        const data = (
            await apiJson(
                '/api/library/ui-state/sources_v13'
            )
        );

        if (
            data.value
            && typeof data.value
            === 'object'
        ) {

            return (
                data.value
            );
        }

    } catch {
        // ignore
    }

    return null;
}


function applyUiStateFields(
    state
) {

    if (!state) {
        return;
    }

    currentView =
        state.currentView
        || 'source';

    currentPage =
        Math.max(
            1,
            Number(
                state.currentPage
                || 1
            )
        );

    sourceTotal = (
        state.sourceTotal
        ?? null
    );

    totalPages = (
        state.totalPages
        ?? null
    );

    remoteHasMore = (
        state.remoteHasMore
        !== false
    );

    currentSort =
        state.currentSort
        || 'new';

    selectedVideoIds.clear();

    const sourceInput = (
        document.getElementById(
            'sourceUrl'
        )
    );

    if (
        sourceInput
        && state.sourceUrl
    ) {

        sourceInput.value =
            state.sourceUrl;
    }

    const searchInput = (
        document.getElementById(
            'searchInput'
        )
    );

    if (searchInput) {

        searchInput.value =
            state.search
            || '';
    }

    const statusFilter = (
        document.getElementById(
            'statusFilter'
        )
    );

    if (
        statusFilter
        && Array.from(
            statusFilter.options
        ).some(
            option =>
                option.value
                === (
                    state.status
                    || 'all'
                )
        )
    ) {

        statusFilter.value =
            state.status
            || 'all';
    }

    const directUrl = (
        document.getElementById(
            'directVideoUrl'
        )
    );

    if (directUrl) {

        directUrl.value =
            state.directVideoUrl
            || '';
    }

    const directChannel = (
        document.getElementById(
            'directVideoChannel'
        )
    );

    if (
        directChannel
        && state.directVideoChannel
    ) {

        directChannel.value =
            state.directVideoChannel;
    }

    const restoredHasFilter = Boolean(
        String(state.search || '').trim()
        || (state.status && state.status !== 'all')
    );

    if (
        Array.isArray(state.currentVideos)
        && state.currentVideos.length
        && !restoredHasFilter
    ) {
        currentVideos = [...state.currentVideos];
        pageCache[currentPage] = [...currentVideos];
    }
    syncSortButtons();
    syncClearFiltersButton();
}


function resetSourceSessionData() {

    currentVideos = [];
    selectedVideoIds.clear();
    for (const key of Object.keys(pageCache)) {
        delete pageCache[key];
    }

    sourceTotal = null;
    totalPages = null;
    remoteHasMore = true;
    currentPage = 1;
    activeSeriesKey = '';
    lastLoadedSourceUrl = '';
    lastLoadedInputMode = 'channel';
    currentView = 'source';
    renderBatchBar();
}


function saveSourceSession() {

    const sourceUrl = document.getElementById('sourceUrl')?.value?.trim() || '';
    const inputMode = document.getElementById('sourceInputMode')?.value || 'channel';

    try {
        if (!sourceUrl) {
            window.sessionStorage.removeItem(SOURCE_SESSION_KEY);
            return;
        }

        window.sessionStorage.setItem(
            SOURCE_SESSION_KEY,
            JSON.stringify({ sourceUrl, inputMode })
        );
    } catch {
        // Session storage can be unavailable in a privacy-restricted browser.
    }
}


function restoreSourceSession(restoredState = null) {

    try {
        const raw = window.sessionStorage.getItem(SOURCE_SESSION_KEY);
        const state = raw ? JSON.parse(raw) : null;
        const sourceUrl = typeof state?.sourceUrl === 'string' ? state.sourceUrl.trim() : '';

        if (!sourceUrl) {
            return false;
        }

        const alreadyRestoredMatchingVideos = (
            currentVideos.length > 0
            && String(restoredState?.sourceUrl || '').trim() === sourceUrl
        );
        if (!alreadyRestoredMatchingVideos) {
            resetSourceSessionData();
        }

        const sourceInput = document.getElementById('sourceUrl');
        const inputMode = document.getElementById('sourceInputMode');
        if (sourceInput) sourceInput.value = sourceUrl;
        if (inputMode && ['channel', 'video'].includes(state.inputMode)) {
            inputMode.value = state.inputMode;
        }
        return true;
    } catch {
        return false;
    }
}


// A new browser session starts empty; the last pasted source is retained only
// while the current tab session remains open.
function clearSourceSessionState() {

    const sourceInput = (
        document.getElementById(
            'sourceUrl'
        )
    );

    if (sourceInput) {
        sourceInput.value = '';
    }

    const inputMode = (
        document.getElementById(
            'sourceInputMode'
        )
    );

    if (inputMode) {
        inputMode.value = 'channel';
    }

    resetSourceSessionData();

    try {
        window.sessionStorage.removeItem(SOURCE_SESSION_KEY);
    } catch {
        // ignore unavailable storage
    }
}


function labelForCurrentView() {

    if (
        currentView
        === 'downloads'
    ) {
        return 'Video đã tải';
    }

    if (
        currentView
        === 'favorites'
    ) {
        return 'Video đã lưu';
    }

    if (
        currentView
        === 'collection'
    ) {
        return 'Danh mục';
    }

    if (
        currentView
        === 'series'
    ) {
        return 'Series';
    }

    if (
        currentView
        === 'direct'
    ) {
        return 'Link video';
    }

    return 'Nguồn hiện tại';
}


// =========================================================
// RESUME RUNNING JOBS
// =========================================================

let _resumeJobsTimer = 0;
function scheduleResumeActiveJobs() {
    if (_resumeJobsTimer) clearTimeout(_resumeJobsTimer);
    _resumeJobsTimer = setTimeout(() => {
        _resumeJobsTimer = 0;
        resumeActiveJobs();
    }, 250);
}

async function resumeActiveJobs() {

    try {

        const data = (
            await apiJson(
                '/api/jobs/active'
            )
        );

        const jobs = (
            data.jobs
            || []
        );

        for (
            const job
            of jobs
        ) {

            const video = (
                getVideoById(
                    job.platform_video_id
                )
            );

            if (!video) {
                continue;
            }

            const channel = (
                job.channel_key
                || video.channel_key
                || 'default'
            );

            const mode = (
                job.mode
                || 'subtitle'
            );

            const key = (
                `${channel}:`
                + `${video.video_id}:`
                + `${mode}`
            );

            const card = (
                document.querySelector(
                    `.card[data-video-id="${CSS.escape(String(video.video_id))}"]`
                )
            );

            if (!card) {
                continue;
            }

            const alreadyPolling = activePollKeys.has(key);
            if (alreadyPolling && card.classList.contains('is-processing')) {
                continue;
            }

            activePollKeys.add(
                key
            );

            video.processing =
                true;

            video.active_mode =
                mode;

            video.active_channel =
                channel;

            card._activeJob = { videoId: video.video_id, channel, mode };
            card.dataset.activeChannel = channel;
            card.dataset.activeMode = mode;

            const progressWrap = (
                card.querySelector(
                    '.progress-wrap'
                )
            );

            if (progressWrap) {

                progressWrap.style.display =
                    'none';
            }

            const stopBtn = card.querySelector('.stop-process-btn');
            if (stopBtn) {
                stopBtn.style.display = 'inline-grid';
                stopBtn.disabled = job.status === 'stopping';
            }
            const subBtn = card.querySelector('.sub-btn');
            if (subBtn) subBtn.disabled = true;
            const voiceBtn = card.querySelector('.voice-btn');
            if (voiceBtn) voiceBtn.disabled = true;

            card.classList.remove(
                'has-process-error',
                'has-process-complete',
                'has-process-stopped'
            );
            card.classList.add(
                'is-processing'
            );

            updateInlineProcessStatus(
                card,
                job.progress != null ? `${Math.round(Number(job.progress))}%` : '…',
                job.stage || (mode === 'subtitle' ? 'Đang làm Vietsub' : 'Đang tạo Voice')
            );
            syncProcessDetailsPopup(card, {
                stopping: job.status === 'stopping',
            });

            if (!alreadyPolling) {
                pollProcess(
                    video,
                    card,
                    channel,
                    mode
                )
                .catch(
                error => {

                    console.warn(
                        'resume poll:',
                        error
                    );
                }
            )
            .finally(
                () => {

                    activePollKeys.delete(
                        key
                    );

                    saveUiState();
                }
            );
            }
        }

    } catch (
        error
    ) {

        console.warn(
            'resumeActiveJobs:',
            error
        );
    }
}


// Unified handlers (loadVideos, loadPage, renderVideos, setSort) handle library meta hydration,
// UI state persistence, and active card syncing directly without redundant wrapper layers.



document.addEventListener(
    'click',
    event => {

        for (
            const details
            of document.querySelectorAll(
                '.more-menu[open]'
            )
        ) {

            if (
                !details.contains(
                    event.target
                )
            ) {
                details.open =
                    false;
            }
        }
    }
);


// =========================================================
// INIT
// =========================================================

async function initializeV13() {

    window.addEventListener('reupai:queue-stop-batch', () => {
        void stopAllBatchProcessing();
    }, signal ? { signal } : undefined);

    if (isQueueWorkspace) {
        ensureBatchBar();
        await Promise.allSettled([
            loadCollections(),
            loadSeries(),
        ]);
        const [qRes, dlRes] = await Promise.allSettled([
            window.reupEngineClient.json('/api/desktop/queue', { cache: 'no-store' }),
            window.reupEngineClient.json('/api/library/downloads', { cache: 'no-store' }),
        ]);
        const dlIds = new Set(
            (dlRes.status === 'fulfilled' ? (dlRes.value?.videos || []) : [])
                .map((v) => String(v?.video_id || ''))
                .filter(Boolean),
        );
        const initItems = qRes.status === 'fulfilled' ? (qRes.value?.items || []) : [];
        hydrateQueueVideosFromItems(initItems, dlIds);
        document.addEventListener('reupai:queue-hydrate', async (event) => {
            const nextItems = Array.isArray(event?.detail?.items) ? event.detail.items : [];
            hydrateQueueVideosFromItems(nextItems, null);
        });
        return;
    }

    ensureManagerPanel();
    injectTrackedSourcesSidebarStyle();
    ensureTrackedSourcesNav();
    void syncQueuedVideoIds();
    window.addEventListener('reupai:queue-updated', () => {
        void syncQueuedVideoIds();
    });
    const openQueueToolbarBtn = document.getElementById('sourcesOpenQueueBtn');
    if (openQueueToolbarBtn) {
        openQueueToolbarBtn.onclick = () => {
            const navLink = window.document.getElementById('sidebarQueue');
            if (navLink) navLink.click();
            else window.location.assign('/queue');
        };
    }

    const state = (
        await readUiStateWithServerFallback()
    );

    applyUiStateFields(
        state
    );

    // Keep any already-restored downloads/collection/series view or matching
    // session videos intact across remounts instead of wiping them mid-load.
    if (!restoreSourceSession(state) && currentVideos.length === 0) {
        clearSourceSessionState();
    }

    if (currentVideos.length) {
        lastLoadedSourceUrl = (
            document.getElementById('sourceUrl')?.value?.trim() || ''
        );
        lastLoadedInputMode = (
            document.getElementById('sourceInputMode')?.value || 'channel'
        );
    }

    await Promise.allSettled([
        loadSavedSources(),
        loadCollections(),
        loadSeries(),
    ]);

    renderTrackedSourcesSidebar();

    if (
        requestedTrackedViewFromUrl()
    ) {

        renderTrackedSourcesView();

        saveUiState();
        return;
    }

    const trackedSourceHandled = (
        await syncTrackedSourceFromUrl()
    );

    if (
        trackedSourceHandled
    ) {

        saveUiState();
        return;
    }

    const urlViewHandled = (
        await syncSidebarViewFromUrl()
    );

    if (
        urlViewHandled
    ) {

        saveUiState();
        return;
    }

    if (state) {
        syncSavedSourceSelectToCurrentUrl();

        const collectionSelect = document.getElementById('collectionSelect');
        if (collectionSelect && state.selectedCollection) {
            collectionSelect.value = String(state.selectedCollection);
        }

        const seriesSelect = document.getElementById('seriesSelect');
        if (seriesSelect && !activeSeriesKey) {
            seriesSelect.value = '';
        }

        renderSavedSourceInfo();
    } else {
        syncSavedSourceSelectToCurrentUrl();
    }

    syncSortButtons();
    syncClearFiltersButton();

    const restoredSourceUrl = document.getElementById('sourceUrl')?.value?.trim() || '';

    if (currentView === 'source' && hasActiveFilters() && restoredSourceUrl) {
        await searchSourceVideos(currentPage);
        updateViewLabel(labelForCurrentView());
    } else if (currentVideos.length) {
        if (currentView !== 'source') {
            currentPage = 1;
        }
        await hydrateCurrentLibraryMeta();
        renderVideos();
        updateSourceInfo('khôi phục trạng thái trước');
        updateViewLabel(labelForCurrentView());
    } else if (restoredSourceUrl) {
        await loadVideos();
    } else {
        renderVideos();
        updateViewLabel('Nguồn mới');
        updateSourceInfo('Vui lòng nhập link nguồn');
    }

    setTimeout(
        () => {

            if (
                state
                && Number.isFinite(
                    Number(
                        state.scrollY
                    )
                )
            ) {

                window.scrollTo(
                    0,
                    Number(
                        state.scrollY
                    )
                );
            }

        },
        120
    );

    await resumeActiveJobs();

    saveUiState();
}


window.addEventListener(
    'beforeunload',
    () => {

        saveSourceSession();

        const state = (
            buildUiState()
        );

        try {

            localStorage.setItem(
                UI_STATE_KEY,
                JSON.stringify(
                    state
                )
            );

        } catch {
            // ignore
        }
    }
);


document.addEventListener(
    'visibilitychange',
    () => {

        if (
            document.visibilityState
            === 'hidden'
        ) {

            saveUiState();
        } else if (document.visibilityState === 'visible') {
            scheduleResumeActiveJobs();
        }
    }
);


for (
    const id
    of [
        'searchInput',
        'statusFilter',
        'sourceUrl',
            'sourceInputMode',
    ]
) {

    const element = (
        document.getElementById(
            id
        )
    );

    if (element) {

        element.addEventListener(
            (
                id
                === 'searchInput'
                || id
                === 'sourceUrl'
            )
            ? 'input'
            : 'change',
            () => {
                if (
                    id === 'sourceUrl'
                    || id === 'sourceInputMode'
                ) {
                    saveSourceSession();
                }
                saveUiState();
            }
        );
    }
}



// =========================================================
// V13.4 CARD LAYOUT FIX
// =========================================================

function injectV134CardFix() {

    if (
        document.getElementById(
            'v134CardFix'
        )
    ) {
        return;
    }

    const style = (
        document.createElement(
            'style'
        )
    );

    style.id =
        'v134CardFix';

    style.textContent = `
        /* -------------------------------------------------
           VIDEO GRID
           Force 2 columns. The old template's .grid styles
           were still winning and squeezing cards into 3 cols.
           ------------------------------------------------- */

        #videos {
            display: grid !important;
            grid-template-columns:
                repeat(2, minmax(0, 1fr)) !important;
            gap: 14px !important;
            align-items: stretch !important;
            width: 100% !important;
            min-width: 0 !important;
        }

        #videos > .compact-video-card {
            width: 100% !important;
            min-width: 0 !important;
            max-width: none !important;
            height: auto !important;
            min-height: 158px !important;
            max-height: none !important;
            margin: 0 !important;
            padding: 14px !important;
            overflow: visible !important;

            display: grid !important;
            grid-template-columns:
                30px 172px minmax(0, 1fr) !important;
            grid-template-areas:
                "select cover content" !important;
            column-gap: 13px !important;
            align-items: center !important;

            border: 1px solid #26364d !important;
            border-radius: 15px !important;
            background: #111a28 !important;
        }

        /* Reset old card positioning rules. */
        #videos > .compact-video-card > * {
            min-width: 0 !important;
        }

        #videos .select-control {
            grid-area: select !important;
            position: static !important;
            align-self: start !important;
            justify-self: center !important;
            margin: 1px 0 0 0 !important;
            width: 30px !important;
            height: 32px !important;
        }

        #videos .compact-cover {
            grid-area: cover !important;
            position: relative !important;
            inset: auto !important;

            width: 172px !important;
            height: 116px !important;
            min-width: 172px !important;
            min-height: 116px !important;
            max-width: 172px !important;
            max-height: 116px !important;

            margin: 0 !important;
            padding: 0 !important;
            align-self: center !important;

            border-radius: 11px !important;
            overflow: hidden !important;
        }

        #videos .compact-cover img,
        #videos .compact-cover .cover {
            position: absolute !important;
            inset: 0 !important;
            width: 100% !important;
            height: 100% !important;
            max-width: none !important;
            object-fit: cover !important;
            border-radius: inherit !important;
        }

        #videos .cover-fallback {
            position: absolute !important;
            inset: 0 !important;
            display: grid !important;
            place-items: center !important;
        }

        #videos .compact-content {
            grid-area: content !important;
            position: static !important;
            inset: auto !important;

            width: auto !important;
            min-width: 0 !important;
            max-width: none !important;
            height: auto !important;
            min-height: 116px !important;
            max-height: none !important;

            margin: 0 !important;
            padding: 0 !important;

            display: flex !important;
            flex-direction: column !important;
            justify-content: center !important;
            align-self: stretch !important;
            overflow: visible !important;
        }

        /* -------------------------------------------------
           HEADER
           ------------------------------------------------- */

        #videos .card-header-row {
            display: grid !important;
            grid-template-columns:
                minmax(0, 1fr) 38px !important;
            align-items: start !important;
            gap: 10px !important;
            width: 100% !important;
        }

        #videos .compact-title-wrap {
            min-width: 0 !important;
            width: 100% !important;
        }

        #videos .compact-title {
            width: 100% !important;
            min-width: 0 !important;
            max-width: none !important;
            margin: 0 !important;

            color: #f5f7fb !important;
            font-size: 14px !important;
            font-weight: 760 !important;
            line-height: 1.42 !important;

            display: -webkit-box !important;
            -webkit-line-clamp: 2 !important;
            -webkit-box-orient: vertical !important;
            overflow: hidden !important;
            text-overflow: ellipsis !important;
            word-break: break-word !important;
        }

        #videos .compact-meta {
            display: flex !important;
            align-items: center !important;
            flex-wrap: wrap !important;
            gap: 4px !important;

            width: 100% !important;
            margin: 5px 0 0 !important;

            color: #72829a !important;
            font-size: 10.5px !important;
            line-height: 1.35 !important;
        }

        #videos .compact-meta .media-facts {
            gap: 7px;
            margin-left: 3px;
            padding: 2px 7px;
        }

        #videos .favorite-btn {
            position: static !important;
            inset: auto !important;
            justify-self: end !important;
            margin: 0 !important;

            width: 38px !important;
            height: 38px !important;
            min-width: 38px !important;
            min-height: 38px !important;

            border-radius: 11px !important;
        }

        #videos .select-visual {
            width: 21px !important;
            height: 21px !important;
            border-radius: 6px !important;
        }

        /* -------------------------------------------------
           BADGES + ACTIONS
           ------------------------------------------------- */

        #videos .compact-badges {
            width: 100% !important;
            min-height: 19px !important;
            margin: 7px 0 0 !important;

            display: flex !important;
            align-items: center !important;
            gap: 5px !important;
            flex-wrap: wrap !important;

            overflow: visible !important;
        }

        #videos .compact-badges .badge {
            max-width: 190px !important;
            overflow: hidden !important;
            white-space: nowrap !important;
            text-overflow: ellipsis !important;
        }

        #videos .card-action-row {
            width: 100% !important;
            margin: 9px 0 0 !important;

            display: flex !important;
            align-items: center !important;
            gap: 7px !important;
            flex-wrap: wrap !important;

            overflow: visible !important;
        }

        #videos .action-primary,
        #videos .action-secondary {
            position: static !important;
            inset: auto !important;
            margin: 0 !important;

            min-width: 72px !important;
            height: 34px !important;
            min-height: 34px !important;

            padding: 0 13px !important;
        }

        #videos .result-chip-group {
            display: inline-flex !important;
            align-items: center !important;
            gap: 5px !important;
            min-width: 0 !important;
        }

        #videos .more-menu {
            position: relative !important;
            inset: auto !important;
            margin: 0 !important;
        }

        #videos .more-trigger {
            position: static !important;
            inset: auto !important;
            margin: 0 !important;
        }

        /* Keep right-column menu inside the viewport. */
        #videos .compact-video-card:nth-child(2n)
        .more-menu-panel {
            right: 0 !important;
            left: auto !important;
        }

        /* -------------------------------------------------
           PROGRESS PANEL
           ------------------------------------------------- */

        #videos .progress-wrap {
            position: static !important;
            inset: auto !important;

            width: 100% !important;
            min-width: 0 !important;
            max-width: none !important;
            height: auto !important;
            max-height: none !important;

            margin: 10px 0 0 !important;
            padding: 9px 10px !important;

            overflow: visible !important;
            border-radius: 10px !important;
        }

        #videos .progress-head {
            width: 100% !important;
            margin: 0 0 7px !important;

            display: flex !important;
            align-items: center !important;
            justify-content: space-between !important;
            gap: 8px !important;
        }

        #videos .progress-copy {
            min-width: 0 !important;
            flex: 1 !important;

            display: grid !important;
            grid-template-columns:
                minmax(0, 1fr) auto !important;
            gap: 10px !important;
            align-items: center !important;
        }

        #videos .progress-stage {
            min-width: 0 !important;
            overflow: hidden !important;
            white-space: nowrap !important;
            text-overflow: ellipsis !important;
        }

        #videos .progress-text {
            flex: none !important;
            margin: 0 !important;
            white-space: nowrap !important;
        }

        #videos .progress {
            width: 100% !important;
            height: 5px !important;
            margin: 0 !important;
        }

        #videos .progress-footer {
            width: 100% !important;
            min-width: 0 !important;

            margin: 7px 0 0 !important;

            display: flex !important;
            align-items: flex-start !important;
            justify-content: space-between !important;
            gap: 8px !important;
        }

        #videos .process-details {
            min-width: 0 !important;
            max-width: 100% !important;
        }

        #videos .process-details[open] {
            width: 100% !important;
            flex-basis: 100% !important;
        }

        #videos .process-details[open]
        ~ .dynamic-results {
            display: none !important;
        }

        #videos .process-details .log {
            width: 100% !important;
            max-width: 100% !important;
            max-height: 130px !important;
            overflow: auto !important;

            white-space: pre-wrap !important;
            overflow-wrap: anywhere !important;
            word-break: break-word !important;
        }

        /* -------------------------------------------------
           RESPONSIVE
           ------------------------------------------------- */

        @media (max-width: 1280px) {

            #videos {
                grid-template-columns: 1fr !important;
            }

            #videos > .compact-video-card {
                grid-template-columns:
                    30px 190px minmax(0, 1fr) !important;
            }

            #videos .compact-cover {
                width: 190px !important;
                min-width: 190px !important;
                max-width: 190px !important;
                height: 120px !important;
                min-height: 120px !important;
                max-height: 120px !important;
            }
        }

        @media (max-width: 760px) {

            #videos > .compact-video-card {
                grid-template-columns:
                    26px 104px minmax(0, 1fr) !important;
                gap: 9px !important;
                padding: 10px !important;
            }

            #videos .compact-cover {
                width: 104px !important;
                min-width: 104px !important;
                max-width: 104px !important;
                height: 80px !important;
                min-height: 80px !important;
                max-height: 80px !important;
            }

            #videos .compact-meta {
                display: none !important;
            }

            #videos .favorite-btn {
                width: 34px !important;
                height: 34px !important;
                min-width: 34px !important;
                min-height: 34px !important;
            }

            #videos .compact-title {
                font-size: 13px !important;
            }

            #videos .card-action-row {
                gap: 5px !important;
            }

            #videos .action-primary,
            #videos .action-secondary {
                min-width: 62px !important;
                padding: 0 9px !important;
            }
        }
    `;

    document.head.appendChild(
        style
    );
}


injectV134CardFix();


// =========================================================
// V13.5 MORE BUTTON POLISH
// =========================================================

function injectV135MoreButtonFix() {

    if (
        document.getElementById(
            'v135MoreButtonFix'
        )
    ) {
        return;
    }

    const style = (
        document.createElement(
            'style'
        )
    );

    style.id =
        'v135MoreButtonFix';

    style.textContent = `
        #videos .more-menu {
            display: inline-flex !important;
            align-items: center !important;
            position: relative !important;
            margin: 0 !important;
        }

        #videos .more-trigger {
            box-sizing: border-box !important;
            width: 36px !important;
            height: 36px !important;
            min-width: 36px !important;
            min-height: 36px !important;
            max-width: 36px !important;
            max-height: 36px !important;

            display: inline-grid !important;
            place-items: center !important;

            margin: 0 !important;
            padding: 0 !important;

            border: 1px solid #2f3d55 !important;
            border-radius: 10px !important;

            background: #172234 !important;
            color: #91a0b6 !important;

            line-height: 1 !important;
            letter-spacing: 0 !important;
            overflow: hidden !important;

            cursor: pointer !important;
            list-style: none !important;

            transition:
                background .15s ease,
                border-color .15s ease,
                color .15s ease,
                transform .15s ease !important;
        }

        #videos .more-trigger::-webkit-details-marker {
            display: none !important;
        }

        #videos .more-trigger::marker {
            content: "" !important;
        }

        #videos .more-trigger svg {
            display: block !important;
            width: 18px !important;
            height: 18px !important;
            flex: none !important;
            pointer-events: none !important;
        }

        #videos .more-trigger:hover {
            background: #202d42 !important;
            border-color: #43536f !important;
            color: #eef2f8 !important;
            transform: translateY(-1px) !important;
        }

        #videos .more-menu[open] > .more-trigger {
            background: rgba(255, 255, 255, .12) !important;
            border-color: rgba(255, 255, 255, .36) !important;
            color: #ffffff !important;
            transform: none !important;
        }

        #videos .more-menu-panel {
            margin-top: 7px !important;
        }
    `;

    document.head.appendChild(
        style
    );
}


injectV135MoreButtonFix();


// =========================================================
// V13.6 PROCESSING PANEL POLISH
// =========================================================

function injectV136ProcessingPanelPolish() {

    if (document.getElementById('v136ProcessingPanelPolish')) return;

    const style = document.createElement('style');
    style.id = 'v136ProcessingPanelPolish';
    style.textContent = `
        #videos .progress-wrap {
            margin-top: 14px !important;
            padding: 12px 13px !important;
            border: 1px solid rgba(251, 56, 80, .26) !important;
            border-radius: 13px !important;
            background:
                linear-gradient(135deg, rgba(40, 20, 30, .58), rgba(16, 24, 38, .96) 42%, rgba(14, 22, 35, .98)) !important;
            box-shadow: inset 3px 0 0 rgba(251, 56, 80, .9), 0 10px 24px rgba(0, 0, 0, .14) !important;
        }

        #videos .progress-head {
            display: flex !important;
            align-items: flex-start !important;
            justify-content: space-between !important;
            gap: 12px !important;
            margin-bottom: 10px !important;
        }

        #videos .progress-copy {
            display: grid !important;
            grid-template-columns: auto minmax(0, 1fr) !important;
            align-items: center !important;
            gap: 9px !important;
            min-width: 0 !important;
        }

        #videos .progress-state {
            display: inline-flex !important;
            align-items: center !important;
            gap: 6px !important;
            min-height: 22px !important;
            padding: 0 8px !important;
            border: 1px solid rgba(251, 56, 80, .25) !important;
            border-radius: 999px !important;
            background: rgba(251, 56, 80, .11) !important;
            color: #ff9cab !important;
            font-size: 10px !important;
            font-weight: 800 !important;
            letter-spacing: .025em !important;
            white-space: nowrap !important;
        }

        #videos .progress-pulse {
            width: 6px !important;
            height: 6px !important;
            border-radius: 50% !important;
            background: #ff4761 !important;
            box-shadow: 0 0 0 4px rgba(255, 71, 97, .12) !important;
            animation: reup-progress-pulse 1.45s ease-in-out infinite !important;
        }

        #videos .progress-stage {
            color: #e3e9f4 !important;
            font-size: 12px !important;
            font-weight: 650 !important;
            line-height: 1.35 !important;
        }

        #videos .progress-actions {
            display: inline-flex !important;
            align-items: center !important;
            gap: 8px !important;
            flex: none !important;
        }

        #videos .progress-text {
            display: inline-grid !important;
            place-items: center !important;
            min-width: 39px !important;
            height: 28px !important;
            margin: 0 !important;
            padding: 0 7px !important;
            border: 1px solid rgba(148, 163, 184, .18) !important;
            border-radius: 8px !important;
            background: rgba(15, 23, 42, .72) !important;
            color: #f4f7fb !important;
            font-size: 11px !important;
            font-weight: 850 !important;
            font-variant-numeric: tabular-nums !important;
        }

        #videos .stop-process-btn {
            width: 28px !important;
            height: 28px !important;
            min-width: 28px !important;
            border-color: rgba(251, 86, 103, .45) !important;
            border-radius: 8px !important;
            background: rgba(251, 56, 80, .13) !important;
            color: #ff8494 !important;
        }

        #videos .stop-process-btn:hover:not(:disabled) {
            border-color: rgba(255, 128, 143, .78) !important;
            background: rgba(251, 56, 80, .24) !important;
            color: #fff !important;
        }

        #videos .progress {
            position: relative !important;
            height: 7px !important;
            border: 1px solid rgba(148, 163, 184, .10) !important;
            border-radius: 999px !important;
            background: rgba(2, 6, 14, .72) !important;
        }

        #videos .progress-bar {
            position: relative !important;
            border-radius: inherit !important;
            background: linear-gradient(90deg, #ec1838 0%, #ff4e67 62%, #ff8a9a 100%) !important;
            box-shadow: 0 0 14px rgba(251, 56, 80, .34) !important;
            transition: width .45s ease !important;
        }

        #videos .progress-bar::after {
            content: "" !important;
            position: absolute !important;
            inset: 0 !important;
            border-radius: inherit !important;
            background: linear-gradient(90deg, transparent, rgba(255,255,255,.42), transparent) !important;
            transform: translateX(-100%) !important;
            animation: reup-progress-shine 1.8s linear infinite !important;
        }

        #videos .progress-footer {
            min-height: 19px !important;
            margin-top: 9px !important;
            align-items: center !important;
        }

        #videos .progress-live-note {
            color: #71819a !important;
            font-size: 10px !important;
            font-weight: 650 !important;
        }

        #videos .process-details {
            flex: 0 0 auto !important;
        }

        #videos .process-details > summary {
            display: inline-flex !important;
            align-items: center !important;
            gap: 5px !important;
            min-height: 23px !important;
            color: #9aabc4 !important;
            font-size: 10px !important;
            font-weight: 750 !important;
        }

        #videos .process-details > summary::before {
            content: "›" !important;
            color: #ff7285 !important;
            font-size: 15px !important;
            line-height: 1 !important;
            transition: transform .15s ease !important;
        }

        #videos .process-details[open] > summary::before {
            transform: rotate(90deg) !important;
        }

        #videos .process-details[open] .log {
            margin-top: 8px !important;
            border: 1px solid rgba(148,163,184,.12) !important;
        }

        @keyframes reup-progress-pulse {
            50% { opacity: .52; transform: scale(.8); }
        }

        @keyframes reup-progress-shine {
            to { transform: translateX(100%); }
        }

        @media (max-width: 620px) {
            #videos .progress-head { gap: 8px !important; }
            #videos .progress-copy { grid-template-columns: 1fr !important; gap: 5px !important; }
            #videos .progress-state { width: max-content !important; }
            #videos .progress-live-note { display: none !important; }
        }
    `;
    document.head.appendChild(style);
}


injectV136ProcessingPanelPolish();


// =========================================================
// V13.7 COMPACT PROCESSING STATUS + DETAILS POPUP
// =========================================================

function injectV137CompactProcessingPopup() {

    if (document.getElementById('v137CompactProcessingPopup')) return;

    const style = document.createElement('style');
    style.id = 'v137CompactProcessingPopup';
    style.textContent = `
        /* Keep every source card at its normal height while a job runs. */
        #videos .compact-video-card .progress-wrap {
            display: none !important;
        }

        #videos .compact-video-card.is-processing {
            border-color: rgba(251, 56, 80, .46) !important;
            box-shadow: inset 3px 0 0 #ef1d3e, 0 12px 30px rgba(0, 0, 0, .16) !important;
        }

        #videos .process-details-btn {
            display: inline-flex;
            align-items: center;
            gap: 6px;
            min-width: 0;
            max-width: 210px;
            height: 34px;
            padding: 0 9px;
            border: 1px solid rgba(251, 56, 80, .37);
            border-radius: 9px;
            background: linear-gradient(135deg, rgba(251, 56, 80, .18), rgba(28, 36, 53, .82));
            color: #ffdbe1;
            cursor: pointer;
            font-size: 11px;
            font-weight: 750;
            line-height: 1;
            transition: border-color .16s ease, background .16s ease, transform .16s ease;
        }

        #videos .process-details-btn[hidden] {
            display: none !important;
        }

        #videos .process-details-btn:hover {
            border-color: rgba(255, 126, 143, .82);
            background: linear-gradient(135deg, rgba(251, 56, 80, .3), rgba(36, 43, 62, .94));
            transform: translateY(-1px);
        }

        #videos .process-details-btn .ui-icon {
            flex: 0 0 auto;
            animation: process-status-spin 2.2s linear infinite;
        }

        #videos .process-details-btn .process-inline-label {
            min-width: 0;
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
        }

        #videos .process-details-btn .process-inline-percent {
            flex: 0 0 auto;
            margin-left: auto;
            color: #fff;
            font-size: 10px;
            font-variant-numeric: tabular-nums;
        }

        #videos .process-details-btn.is-error {
            border-color: rgba(255, 145, 101, .48);
            background: rgba(127, 50, 32, .24);
            color: #ffc5aa;
        }

        #videos .process-details-btn.is-error .ui-icon,
        #videos .process-details-btn.is-complete .ui-icon {
            animation: none;
        }

        #videos .process-details-btn.is-complete {
            border-color: rgba(62, 205, 147, .34);
            background: rgba(17, 109, 76, .18);
            color: #baf5d8;
        }

        .process-details-popup {
            position: fixed;
            z-index: 2147483000;
            inset: 0;
            display: grid;
            place-items: center;
            padding: 18px;
        }

        .process-details-popup[hidden] {
            display: none !important;
        }

        .process-details-backdrop {
            position: absolute;
            inset: 0;
            background: rgba(2, 6, 14, .78);
            backdrop-filter: blur(8px);
        }

        .process-details-panel {
            position: relative;
            z-index: 1;
            width: min(640px, 100%);
            max-height: min(760px, calc(100vh - 36px));
            overflow: auto;
            border: 1px solid rgba(139, 155, 180, .26);
            border-radius: 16px;
            background: linear-gradient(145deg, #182131 0%, #101724 48%, #0d131d 100%);
            box-shadow: 0 28px 80px rgba(0, 0, 0, .58), inset 0 1px 0 rgba(255,255,255,.04);
            color: #edf2fa;
        }

        .process-details-header {
            display: flex;
            align-items: flex-start;
            justify-content: space-between;
            gap: 16px;
            padding: 20px 22px 17px;
            border-bottom: 1px solid rgba(148, 163, 184, .13);
        }

        .process-details-eyebrow {
            display: inline-flex;
            align-items: center;
            gap: 7px;
            color: #ff9cab;
            font-size: 10px;
            font-weight: 850;
            letter-spacing: .11em;
        }

        .process-details-dot {
            width: 7px;
            height: 7px;
            border-radius: 50%;
            background: #ff4761;
            box-shadow: 0 0 0 4px rgba(255,71,97,.13);
            animation: process-status-pulse 1.5s ease-in-out infinite;
        }

        .process-details-header h2 {
            margin: 8px 0 5px;
            color: #f8fafc;
            font-size: 18px;
            line-height: 1.3;
            font-weight: 780;
            word-break: break-word;
        }

        .process-details-source {
            margin: 0;
            color: #91a0b7;
            font-size: 12px;
        }

        .process-details-close {
            flex: 0 0 auto;
            width: 34px;
            height: 34px;
        }

        .process-details-summary {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 18px;
            padding: 18px 22px 12px;
        }

        .process-details-status {
            display: inline-flex;
            align-items: center;
            min-height: 23px;
            padding: 0 9px;
            border: 1px solid rgba(251,56,80,.3);
            border-radius: 999px;
            background: rgba(251,56,80,.1);
            color: #ffabb8;
            font-size: 10px;
            font-weight: 800;
        }

        .process-details-stage {
            margin: 8px 0 0;
            color: #dde5f2;
            font-size: 14px;
            font-weight: 650;
            line-height: 1.45;
        }

        .process-details-percent {
            flex: 0 0 auto;
            color: #fff;
            font-size: 26px;
            font-variant-numeric: tabular-nums;
        }

        .process-details-track {
            height: 8px;
            margin: 0 22px;
            overflow: hidden;
            border: 1px solid rgba(148,163,184,.13);
            border-radius: 999px;
            background: rgba(2, 6, 14, .72);
        }

        .process-details-bar {
            width: 0%;
            height: 100%;
            border-radius: inherit;
            background: linear-gradient(90deg, #e91a38, #ff6378 68%, #ff9ead);
            box-shadow: 0 0 14px rgba(251, 56, 80, .38);
            transition: width .42s ease;
        }

        .process-details-log-wrap {
            margin: 20px 22px;
            border: 1px solid rgba(148,163,184,.16);
            border-radius: 11px;
            background: rgba(2,6,14,.26);
        }

        .process-details-log-toggle {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 12px;
            padding: 13px 15px;
            color: #c4cedd;
            cursor: pointer;
            font-size: 12px;
            font-weight: 750;
            list-style: none;
        }

        .process-details-log-toggle::-webkit-details-marker { display: none; }
        .process-details-log-toggle::after { content: '+'; margin-left: auto; color: #ff8197; font-size: 19px; line-height: 1; }
        .process-details-log-wrap[open] .process-details-log-toggle::after { content: '−'; }
        .process-details-log-toggle span { color: #8493a9; font-size: 11px; font-weight: 500; }
        .process-details-log-toggle:hover { color: #fff; }
        .process-details-log-toggle:focus-visible { outline: 2px solid #ff6780; outline-offset: -3px; border-radius: 10px; }

        .process-details-log-wrap[open] {
            background: rgba(2,6,14,.42);
        }

        .process-details-log {
            min-height: 110px;
            max-height: 245px;
            margin: 0 12px 12px;
            padding: 13px;
            overflow: auto;
            border: 1px solid rgba(148,163,184,.13);
            border-radius: 10px;
            background: rgba(2, 6, 14, .5);
            color: #b5c2d6;
            font: 11px/1.6 ui-monospace, SFMono-Regular, Consolas, monospace;
            white-space: pre-wrap;
            word-break: break-word;
        }

        .process-details-footer {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 12px;
            padding: 15px 22px;
            border-top: 1px solid rgba(148,163,184,.13);
            color: #8190a6;
            font-size: 11px;
        }

        .process-details-footer > div {
            display: inline-flex;
            align-items: center;
            gap: 8px;
            flex: 0 0 auto;
        }

        .process-details-stop {
            display: inline-flex;
            align-items: center;
            gap: 6px;
            min-height: 34px;
            padding: 0 11px;
            border: 1px solid rgba(255, 126, 143, .42);
            border-radius: 8px;
            background: rgba(251,56,80,.15);
            color: #ffc2cb;
            cursor: pointer;
            font-size: 11px;
            font-weight: 750;
        }

        .process-details-stop:hover:not(:disabled) {
            background: rgba(251,56,80,.28);
            color: #fff;
        }

        .process-details-google-reconnect:not([hidden]) {
            display: inline-flex;
            align-items: center;
            min-height: 34px;
            padding: 0 11px;
            border-radius: 8px;
            background: #e7213b;
            color: #fff;
            font-size: 11px;
            font-weight: 750;
            text-decoration: none;
        }

        .process-details-stop:disabled {
            cursor: wait;
            opacity: .55;
        }

        .process-details-popup.has-error .process-details-status {
            border-color: rgba(255,145,101,.36);
            background: rgba(138,59,35,.2);
            color: #ffc1a6;
        }

        .process-details-popup.has-error .process-details-bar {
            background: linear-gradient(90deg, #c6693c, #ffad76);
        }

        .process-details-popup.is-complete .process-details-status {
            border-color: rgba(62,205,147,.34);
            background: rgba(17,109,76,.18);
            color: #baf5d8;
        }

        .process-details-popup.is-complete .process-details-dot {
            animation: none;
            background: #44db9c;
            box-shadow: 0 0 0 4px rgba(68,219,156,.12);
        }

        @keyframes process-status-spin { to { transform: rotate(360deg); } }
        @keyframes process-status-pulse { 50% { opacity: .55; transform: scale(.8); } }

        @media (max-width: 620px) {
            #videos .process-details-btn { max-width: 155px; }
            .process-details-popup { padding: 10px; }
            .process-details-header,
            .process-details-summary { padding-left: 16px; padding-right: 16px; }
            .process-details-track { margin-left: 16px; margin-right: 16px; }
            .process-details-log-wrap { margin: 16px; }
            .process-details-log-toggle span { display: none; }
            .process-details-footer { align-items: flex-start; flex-direction: column; padding: 14px 16px; }
            .process-details-footer > div { width: 100%; justify-content: flex-end; }
        }
    `;

    document.head.appendChild(style);
}


injectV137CompactProcessingPopup();



const v137SourceInput = (
    document.getElementById(
        'sourceUrl'
    )
);

if (v137SourceInput) {

    v137SourceInput.addEventListener(
        'input',
        () => {

            updateFollowSourceButton();
            syncSavedSourceSelectToCurrentUrl();
        }
    );

    if (!isQueueWorkspace) {
        v137SourceInput.addEventListener(
            'keydown',
            (event) => {
                if (event.key === 'Enter') {
                    event.preventDefault();
                    void loadVideos(true);
                }
            }
        );
    }
}



const ready = initializeV13().then(async () => {
    const params = new URLSearchParams(window.location.search);
    const id = params.get('video');
    if (id) {
        const [data, downloads] = await Promise.all([
            // Search in the maximum range accepted by the Local Engine. The API
            // filters this query after selecting rows, so the default 500 can miss
            // a valid older video when the library has grown beyond that window.
            apiJson('/api/library/videos?q=' + encodeURIComponent(id) + '&limit=2000'),
            apiJson('/api/library/downloads'),
        ]);
        const stored = (data.videos || []).find(item => item.video_id === id);
        const local = (downloads.videos || []).find(item => item.video_id === id);
        let video = stored || local ? {
            ...local, ...stored,
            title: stored?.title && stored.title !== id ? stored.title : local?.title || stored?.title || id,
            cover_url: stored?.cover_url || local?.cover_url || '',
            url: stored?.url || local?.source_url || '',
            downloaded: !!local || !!stored?.downloaded,
        } : null;
        if (!video) {
            // Library cards can outlive their local DB row (or refer to a video
            // that has never been downloaded). Resolve a recognizable platform
            // ID directly instead of failing before the user can process it.
            const directUrl = videoUrlForIdentity(id);
            const sourceInput = document.getElementById('sourceUrl');
            const sourceMode = document.getElementById('sourceInputMode');
            if (directUrl && sourceInput && sourceMode) {
                sourceInput.value = directUrl;
                sourceInput.dispatchEvent(new Event('input', { bubbles: true }));
                sourceMode.value = 'video';
                await loadVideos(true);
                const inspected = currentVideos.find(item => item.video_id === id) || currentVideos[0];
                if (inspected && inspected.video_id === id) video = inspected;
                else {
                    const detail = document.getElementById('info')?.textContent?.trim();
                    throw new Error(detail || `Không nhận diện được ${id}. Video có thể đã bị xóa, giới hạn quyền xem hoặc nguồn đang tạm lỗi.`);
                }
            } else {
                throw new Error(`Không tìm thấy ${id} trong thư viện trên máy. Hãy đồng bộ lại nguồn hoặc mở link video để nhận diện trực tiếp.`);
            }
        }
        currentView = 'source';
        currentVideos = [video]; currentPage = 1; sourceTotal = 1; totalPages = 1; remoteHasMore = false;
        renderVideos(); updateViewLabel(video.downloaded ? 'Video local' : 'Video lẻ'); updateSourceInfo(video.title || id);
        const mode = params.get('mode');
        if (mode === 'subtitle' || mode === 'voiceover') {
            const card = document.querySelector('[data-video-id="' + CSS.escape(id) + '"]');
            if (card) await openProcessConfig(video, card, mode);
        }
        return;
    }

    let pendingUrlData = null;
    try {
        const rawPending = window.sessionStorage?.getItem('reupai:pending-source-url');
        if (rawPending) {
            window.sessionStorage.removeItem('reupai:pending-source-url');
            if (rawPending.trim().startsWith('{')) {
                const parsedPending = JSON.parse(rawPending);
                if (parsedPending && (!parsedPending.createdAt || (Date.now() - Number(parsedPending.createdAt)) < 15 * 60 * 1000)) {
                    pendingUrlData = parsedPending;
                }
            } else {
                pendingUrlData = { url: rawPending.trim(), mode: '', inputMode: '', video: null };
            }
        }
    } catch {
        try { window.sessionStorage?.removeItem('reupai:pending-source-url'); } catch {}
    }

    const urlParam = (params.get('url') || '').trim();
    const rawTargetUrl = String(pendingUrlData?.url || urlParam || '').trim();
    if (!rawTargetUrl) return;

    const preparedUrl = prepareSourceInput(rawTargetUrl);
    const openMode = String(params.get('mode') || pendingUrlData?.mode || '').trim().toLowerCase();
    const reqInputMode = String(params.get('input') || pendingUrlData?.inputMode || '').trim().toLowerCase();
    const resolvedInputMode = reqInputMode === 'channel'
        ? 'channel'
        : (reqInputMode === 'video' || isDirectVideoInput(preparedUrl) ? 'video' : 'channel');
    const seedVideo = pendingUrlData?.video && pendingUrlData.video.video_id ? pendingUrlData.video : null;

    const sourceInput = document.getElementById('sourceUrl');
    const sourceMode = document.getElementById('sourceInputMode');
    if (sourceInput) {
        sourceInput.value = preparedUrl;
        sourceInput.dispatchEvent(new Event('input', { bubbles: true }));
    }
    if (sourceMode) {
        sourceMode.value = resolvedInputMode;
    }

    if (resolvedInputMode === 'video' && seedVideo) {
        const vid = String(seedVideo.video_id).trim();
        const [libRes, dlRes] = await Promise.allSettled([
            apiJson('/api/library/videos?q=' + encodeURIComponent(vid) + '&limit=50'),
            apiJson('/api/library/downloads'),
        ]);
        const stored = libRes.status === 'fulfilled'
            ? (libRes.value?.videos || []).find(item => item.video_id === vid)
            : null;
        const local = dlRes.status === 'fulfilled'
            ? (dlRes.value?.videos || []).find(item => item.video_id === vid)
            : null;
        const hydratedVideo = {
            ...seedVideo,
            ...local,
            ...stored,
            video_id: vid,
            title: stored?.title && stored.title !== vid ? stored.title : (seedVideo.title || local?.title || vid),
            cover_url: seedVideo.cover_url || stored?.cover_url || local?.cover_url || '',
            cover_path: seedVideo.cover_path || stored?.cover_path || '',
            url: preparedUrl || stored?.url || seedVideo.url || '',
            downloaded: Boolean(local || stored?.downloaded),
            channel: 'default',
            channel_key: stored?.channel_key || 'default',
        };
        currentView = 'direct';
        currentVideos = [hydratedVideo];
        lastLoadedSourceUrl = preparedUrl;
        lastLoadedInputMode = 'video';
        sourceTotal = 1;
        totalPages = 1;
        remoteHasMore = false;
        renderVideos();
        updateViewLabel(hydratedVideo.downloaded ? 'Video local' : 'Video lẻ');
        updateSourceInfo(`Đã nạp video: ${hydratedVideo.title}`);
        updateFollowSourceButton();
        saveSourceSession();
        saveUiState();
        if (openMode === 'subtitle' || openMode === 'voiceover') {
            try {
                const nextParams = new URLSearchParams(window.location.search);
                if (nextParams.has('mode')) {
                    nextParams.delete('mode');
                    const nextSearch = nextParams.toString();
                    window.history?.replaceState(null, '', `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}`);
                }
            } catch {}
            const card = document.querySelector('[data-video-id="' + CSS.escape(vid) + '"]');
            if (card) await openProcessConfig(hydratedVideo, card, openMode);
        }
        return;
    }

    await loadVideos(true);
    if ((openMode === 'subtitle' || openMode === 'voiceover') && currentVideos.length > 0) {
        const targetVideo = currentVideos[0];
        try {
            const nextParams = new URLSearchParams(window.location.search);
            if (nextParams.has('mode')) {
                nextParams.delete('mode');
                const nextSearch = nextParams.toString();
                window.history?.replaceState(null, '', `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}`);
            }
        } catch {}
        const card = document.querySelector('[data-video-id="' + CSS.escape(targetVideo.video_id) + '"]');
        if (card) await openProcessConfig(targetVideo, card, openMode);
    }
});

document.addEventListener('reupai:assistant-source', async event => {
    const { url, mode, complete } = event.detail || {};
    const finish = result => { if (typeof complete === 'function') complete(result); };
    try {
        await ready;
        const prepared = prepareSourceInput(url);
        const parsed = new URL(String(prepared || ''));
        const host = parsed.hostname.toLowerCase();
        if (!['https:', 'http:'].includes(parsed.protocol) || !isPublicSourceHost(host)) {
            throw new Error('Link video không hợp lệ hoặc không phải địa chỉ công khai.');
        }
        if (!['subtitle', 'voiceover'].includes(mode)) throw new Error('Hãy chọn Vietsub hoặc Voice.');
        const input = document.getElementById('sourceUrl');
        const inputMode = document.getElementById('sourceInputMode');
        if (!input || !inputMode) throw new Error('Chưa mở được trang Nguồn video.');
        input.value = parsed.href;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        inputMode.value = 'video';
        await loadVideos(true);
        if (!currentVideos.length) {
            throw new Error(document.getElementById('info')?.textContent || 'Chưa nhận diện được video từ link này.');
        }
        const video = currentVideos[0];
        const card = document.querySelector('[data-video-id="' + CSS.escape(video.video_id) + '"]');
        if (!card) throw new Error('Đã nhận diện video nhưng chưa mở được cấu hình.');
        await openProcessConfig(video, card, mode);
        finish({ ok: true, title: video.title || video.video_id });
    } catch (error) {
        finish({ ok: false, message: error?.message || 'Chưa mở được video.' });
    }
});
return {
    ready,
    evaluate(source, event, element) {
        return eval('(function(event){' + source + '\n})').call(element, event);
    },
};

}
