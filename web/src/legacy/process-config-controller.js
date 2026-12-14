// Loaded only when the user opens video processing settings.
import { bindProcessInspectorTabs } from './process-inspector-tabs.js';
import { bindProcessOutputSummary } from './process-output-summary.js';
import {
    TARGET_LANGUAGE_OPTIONS,
    defaultVoiceForLanguage,
    installVoicePackLocal,
    isVoiceCompatibleWithLanguage,
    playVoicePreview,
    readInstalledVoicePacks,
    renderInstalledTargetLanguageOptionsHtml,
    renderVoiceOptionsHtml,
    voicesForTargetLanguage,
} from '../lib/tts-voices.js';
import { getSubtitlePreviewData, sampleLinesForLanguage } from '../lib/subtitle-style-previews.js';
import {
    analyzeVideoCopyrightRisk,
    checkVideoCopyrightWithEngine,
    copyrightIconSvg,
    readCopyrightFingerprintConfig,
} from '../lib/copyright-checker.js';
import {
    clearLastConfig,
    mergeSectionIntoConfig,
    readActivePresetPref,
    readLastConfigLocal,
    readPresetsLocal,
    syncLastConfigFromEngine,
    syncPresetsFromEngine,
    writeActivePresetPref,
    writeLastConfig,
    writePresets,
} from '../lib/process-config-store.js';
import {
    listAvailableStyleTemplates,
    readStyleTemplatesLocal,
    syncStyleTemplatesFromEngine,
} from '../lib/style-templates-store.js';

let logoSessionEnabled = false;

export async function openProcessConfig(video, card, mode, dependencies) {
    const { document, downloadVideo, ensureProcessConfigDialog, formatDuration, formatVideoRatio, localStorage, processConfigDefaults, processVideo, uiIcon, window, runtimeSignal } = dependencies;
    const { setTimeout, clearTimeout, setInterval, clearInterval } = window;
    const dialog = await ensureProcessConfigDialog();
    dialog._configAbort?.abort();
    const resetScrollPositions = () => {
        dialog.querySelectorAll('.process-config-body, .process-editor-main, .process-settings-sidebar, .process-inspector-content')
            .forEach(region => { region.scrollTop = 0; });
    };
    resetScrollPositions();
    const lifetime = new AbortController();
    dialog._configAbort = lifetime;
    const signal = runtimeSignal ? AbortSignal.any([runtimeSignal, lifetime.signal]) : lifetime.signal;
    const isCurrent = () => !signal.aborted && dialog.isConnected && dialog.open;
    const requestJson = (path, options = {}) => {
        const effectiveSignal = options.signal ? AbortSignal.any([signal, options.signal]) : signal;
        return window.reupEngineClient.json(path, { ...options, signal: effectiveSignal });
    };
    const defaults = processConfigDefaults();
    dialog._presetDirtySections = new Set();
    dialog.dataset.presetApplying = '1';
    dialog._logoData = null;
    dialog._logoFilename = null;
    dialog._ocrRegion = null;
    let transcriptConfirmed = false;
    let submitting = false;
    let reviewPaused = false;
    let translationReady = false;
    let autoContinueScheduled = false;
    let skipReviewRequested = false;
    let previewAbortController = null;
    let statusTimer = null;
    let lastConfigSaveTimer = null;
    let hasUserEditedSinceOpen = false;
    signal.addEventListener('abort', () => clearTimeout(lastConfigSaveTimer), { once: true });
    const set = (id, value) => {
        const element = dialog.querySelector(`#${id}`);
        if (element && value !== undefined && value !== null) element.value = value;
        element?.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const isPresetMetaControl = target => {
        const id = target?.id || '';
        return id === 'processPresetSelect' || id === 'processPresetName' || id === 'processAutoRememberConfig';
    };
    const sectionForTarget = target => {
        const id = target?.id || '';
        if (id.startsWith('processOcr') || id === 'processTranscriptSource' || id === 'processSourceLanguage') return 'sub';
        if (id.startsWith('processBlur') || id === 'processBlurPreset' || id === 'processSourceNoSub' || id === 'processAutoBrandBlur') return 'sub';
        if (id.startsWith('processCustomBlur') || target?.classList?.contains('blur-start') || target?.classList?.contains('blur-end')) return 'custom';
        if (id.startsWith('processLogo') || id === 'processLogoFile') return 'logo';
        return 'general';
    };
    const updatePresetDirtyStatus = () => {
        const dirty = [...dialog._presetDirtySections];
        const name = dialog.querySelector('#processPresetSelect')?.value || '';
        const status = dialog.querySelector('#processPresetStatus');
        const updateBtn = dialog.querySelector('#updateProcessPreset');
        if (updateBtn) {
            updateBtn.hidden = !name;
            updateBtn.textContent = name ? `Cập nhật “${name}”` : 'Cập nhật preset đang chọn';
        }
        if (!status) return;
        if (!name) {
            const rememberOn = dialog.querySelector('#processAutoRememberConfig')?.checked !== false;
            status.textContent = rememberOn
                ? 'Tự động lưu thao tác cấu hình gần nhất cho lần mở video sau.'
                : 'Đang dùng cấu hình của riêng video hiện tại.';
            return;
        }
        if (!dirty.length) {
            status.textContent = `Đang dùng preset: ${name}`;
            return;
        }
        status.textContent = `Đã chỉnh sửa từ preset “${name}” — bấm Cập nhật để lưu vào preset, hoặc bấm Xuất ngay cho video này.`;
    };
    dialog._presetMarkDirty = target => {
        if (dialog.dataset.presetApplying === '1' || isPresetMetaControl(target)) return;
        hasUserEditedSinceOpen = true;
        dialog._presetDirtySections.add(sectionForTarget(target));
        updatePresetDirtyStatus();
        dialog._scheduleSaveLastConfig?.();
    };
    const getActiveMode = () => (dialog.dataset.mode === 'subtitle' ? 'subtitle' : 'voiceover');
    const setActiveMode = (nextMode) => {
        const normalized = nextMode === 'subtitle' ? 'subtitle' : 'voiceover';
        dialog.dataset.mode = normalized;
        return normalized;
    };
    setActiveMode(mode);
    const configForm = dialog.querySelector('form');
    const inspector = bindProcessInspectorTabs(dialog, { window, signal });
    // Manual OCR settings are opt-in for every new video, even after editing
    // the previous video's OCR panel.
    inspector.select('video');
    const outputSummary = bindProcessOutputSummary(dialog, { mode: getActiveMode(), signal });
    configForm.addEventListener('input', event => dialog._presetMarkDirty?.(event.target), { signal, capture: true });
    configForm.addEventListener('change', event => dialog._presetMarkDirty?.(event.target), { signal, capture: true });
    dialog.dataset.videoId = video.video_id;
    dialog.dataset.cardId = card.dataset.videoId || '';
    let manualOcrRows = [];
    let secondarySubRows = [];
    let recognitionComplete = false;
    let translatingReview = false;
    const deletedTranscriptIds = new Set();
    let transcriptSignature = '';
    let flowMode = 'quick';
    try {
        flowMode = localStorage.getItem('reupai:process-flow-mode') === 'wizard' ? 'wizard' : 'quick';
    } catch {}
    let wizardStep = 1;
    const reviewDialog = document.getElementById('processTranscriptReviewDialog');
    const reviewPreview = reviewDialog?.querySelector('#processTranscriptReviewPreview');
    const outputFormat = dialog.querySelector('#processOutputFormat');
    const syncModeAndOutputFormat = () => {
        const activeMode = getActiveMode();
        const outputFmt = outputFormat?.value === 'srt' ? 'srt' : 'video';
        const modeBadge = dialog.querySelector('#processConfigMode');
        if (modeBadge) {
            modeBadge.textContent = outputFmt === 'srt'
                ? 'Chỉ file SRT'
                : (activeMode === 'subtitle' ? 'Vietsub' : 'Voice + Vietsub');
        }
        const voiceField = dialog.querySelector('#processVoiceField');
        if (voiceField) {
            voiceField.style.display = (activeMode === 'voiceover' && outputFmt !== 'srt') ? '' : 'none';
        }
        outputSummary?.refresh?.();
        const runButton = dialog.querySelector('#runProcessConfig');
        if (runButton) {
            const isWizardFinal = flowMode === 'wizard' && wizardStep === 5;
            if (isWizardFinal) {
                runButton.textContent = outputFmt === 'srt' ? 'Bước 5 · Xuất file SRT' : 'Bước 5 · Xuất video ngay';
            } else {
                const hasTranscript = manualOcrRows.some(Boolean);
                runButton.textContent = hasTranscript
                    ? (outputFmt === 'srt' ? 'Dịch & xuất SRT' : 'Tiếp tục dịch & xử lý')
                    : (outputFmt === 'srt' ? 'Xuất file SRT' : 'Bắt đầu xử lý');
            }
        }
        dialog._renderSubtitleStylePreview?.();
        dialog._refreshCopyrightEvaluation?.();
    };
    const syncOutputLabel = syncModeAndOutputFormat;
    if (outputFormat) {
        outputFormat.onchange = null;
        outputFormat.addEventListener('change', syncModeAndOutputFormat, { signal });
    }

    dialog.querySelector('#processConfigVideoTitle').textContent = video.title || video.video_id;
    dialog.querySelector('#processConfigVideoTitle').title = video.title || video.video_id;
    dialog.querySelector('#processConfigDuration').textContent = formatDuration(video.duration_seconds || video.duration) || 'Chưa rõ';
    const sourceWidth = Number(video.video_width || video.width || 0);
    const sourceHeight = Number(video.video_height || video.height || 0);
    dialog.querySelector('#processConfigResolution').textContent = sourceWidth && sourceHeight ? `${sourceWidth} × ${sourceHeight}` : 'Chưa rõ';
    dialog.querySelector('#processConfigRatio').textContent = formatVideoRatio(video) || 'Chưa rõ';
    dialog.querySelector('#processConfigStatus').textContent = video.downloaded ? 'Đã tải về máy' : 'Chưa tải về máy';
    syncModeAndOutputFormat();
    set('processPreviewSeconds', defaults.preview_seconds || '');
    set('processFontSize', defaults.subtitle_font_size || '');
    set('processSourceLanguage', defaults.source_language || 'auto');
    set('processTargetLanguage', defaults.target_language || 'vi');
    set('processTranslationModel', defaults.translation_model || 'gemini-3.6-flash');
    set('processTranslationTone', defaults.translation_tone || 'faithful');
    const modelPicker = dialog.querySelector('#processTranslationModel');
    if (modelPicker) {
        modelPicker.disabled = !window.reupEngineClient.health?.capabilities?.translation_model_selection;
        modelPicker.title = modelPicker.disabled ? 'Cập nhật Engine 0.2.54 để chọn model dịch.' : '';
    }
    set('processTranscriptSource', defaults.transcript_source || 'audio');
    set('processOutputFormat', defaults.output_format || 'video');
    set('processSrtLanguageMode', defaults.srt_language_mode || 'bilingual');
    set('processEraseMode', defaults.blur_mode || 'blur');
    set('processCleanVideoMode', defaults.clean_video_mode || 'inpaint');
    set('processCleanVideoScope', defaults.clean_video_scope || 'all');
    set('processCleanVideoModel', defaults.clean_video_model || 'lama');
    ['X', 'Y', 'Width', 'Height'].forEach(s => set(`processSecondarySub${s}`, ''));
    set('processSecondarySubStyle', defaults.secondary_sub_style || 'box');
    set('processSecondarySubFontSize', defaults.secondary_sub_font_size ? String(defaults.secondary_sub_font_size) : '');
    const secSubBlurInitEl = dialog.querySelector('#processSecondarySubBlur');
    if (secSubBlurInitEl) secSubBlurInitEl.checked = defaults.secondary_sub_blur !== false;
    if (dialog.querySelector('#processAntiReuse')) dialog.querySelector('#processAntiReuse').checked = Boolean(defaults.anti_reuse);
    if (dialog.querySelector('#processAntiReuseMirror')) dialog.querySelector('#processAntiReuseMirror').checked = Boolean(defaults.anti_reuse_mirror);
    if (dialog.querySelector('#processAntiReuseColor')) dialog.querySelector('#processAntiReuseColor').checked = Boolean(defaults.anti_reuse_color);
    if (dialog.querySelector('#processTrimSilence')) dialog.querySelector('#processTrimSilence').checked = Boolean(defaults.trim_silence);
    if (dialog.querySelector('#processVocalSeparation')) dialog.querySelector('#processVocalSeparation').checked = Boolean(defaults.vocal_separation);
    if (dialog.querySelector('#processMultiVoice')) dialog.querySelector('#processMultiVoice').checked = Boolean(defaults.multi_voice);
    set('processSecondaryVoice', defaults.secondary_voice || 'Nam Minh');
    set('processBgmMood', defaults.bgm_mood || '');
    set('processFloatingTagText', defaults.floating_tag_text || '');
    if (dialog.querySelector('#processOutroCtaEnabled')) dialog.querySelector('#processOutroCtaEnabled').checked = Boolean(defaults.outro_cta_enabled);
    set('processOutroCtaText', defaults.outro_cta_text || '');
    if (dialog.querySelector('#processAutoThumbEnabled')) dialog.querySelector('#processAutoThumbEnabled').checked = Boolean(defaults.auto_thumb_enabled);
    set('processAutoThumbPreset', defaults.auto_thumb_preset || 'review');
    if (dialog.querySelector('#processAutoGlossary')) dialog.querySelector('#processAutoGlossary').checked = defaults.auto_glossary !== false;
    set('processGlossary', defaults.glossary || '');
    const logoFileInitEl = dialog.querySelector('#processLogoFile');
    if (logoFileInitEl) logoFileInitEl.value = '';
    set('processOcrLanguage', defaults.ocr_language || 'auto');
    set('processOcrFps', defaults.ocr_fps ?? 2);
    set('processOcrConfidence', defaults.ocr_min_confidence ?? 0.45);
    set('processOcrParallelism', defaults.ocr_parallelism ?? (defaults.boost_gpu ? 4 : 2));
    set('processOcrSimilarity', defaults.ocr_similarity_threshold ?? 0.82);
    dialog.querySelector('#processOcrUseGpu').checked = defaults.ocr_use_gpu === true || defaults.boost_gpu === true;
    const modalBoostGpu = dialog.querySelector('#processBoostGpu');
    const boostSlider = dialog.querySelector('#processBoostGpuLevel');
    const boostOutput = dialog.querySelector('#processBoostGpuOutput');
    const boostTier = dialog.querySelector('#processBoostGpuTier');
    const boostHint = dialog.querySelector('#processBoostGpuHint');
    const boostPresetBtns = [...dialog.querySelectorAll('.process-boost-presets button[data-boost-level]')];
    const barBoost = document.getElementById('boostGpuToggle');
    const describeBoostLevel = (level) => {
        if (level <= 0) {
            return {
                tier: 'Ổn định chuẩn nhất',
                tone: 'stable',
                hint: 'Chế độ ổn định tối đa: tái tạo nền chi tiết cao nhất, giảm tải GPU/CPU.',
            };
        }
        if (level <= 40) {
            return {
                tier: 'Nhẹ & Chuẩn',
                tone: 'gentle',
                hint: 'Tăng tốc nhẹ với GPU CUDA, giữ sát từng khung hình chuyển động.',
            };
        }
        if (level <= 75) {
            return {
                tier: 'Nhanh & Chuẩn',
                tone: 'balanced',
                hint: 'Mặc định khuyên dùng: nhanh rõ rệt với CUDA/NVENC mà vẫn sạch & chuẩn từng nét.',
            };
        }
        return {
            tier: 'Tối đa Turbo GPU',
            tone: 'turbo',
            hint: 'Tốc độ tối đa: tối ưu cadence GPU, NVENC p1 & 6 luồng OCR song song.',
        };
    };
    const applyBoostLevel = (rawLevel, { syncStorage = true, syncOcr = true } = {}) => {
        const parsed = Number(rawLevel);
        const level = Number.isFinite(parsed) ? Math.max(0, Math.min(100, Math.round(parsed))) : 50;
        const enabled = level > 0;
        const info = describeBoostLevel(level);
        if (boostSlider) {
            boostSlider.value = String(level);
            boostSlider.style.setProperty('--boost-pct', `${level}%`);
        }
        if (boostOutput) boostOutput.textContent = `${level}%`;
        if (boostTier) {
            boostTier.textContent = info.tier;
            boostTier.dataset.tone = info.tone;
        }
        if (boostHint) boostHint.textContent = info.hint;
        boostPresetBtns.forEach((btn) => {
            const target = Number(btn.dataset.boostLevel);
            btn.classList.toggle('is-active', target === level);
            btn.setAttribute('aria-pressed', target === level ? 'true' : 'false');
        });
        if (modalBoostGpu) modalBoostGpu.checked = enabled;
        if (barBoost) barBoost.checked = enabled;
        if (syncStorage) {
            try {
                localStorage.setItem('reupai:boost-gpu-level', String(level));
                localStorage.setItem('reupai:boost-gpu', enabled ? '1' : '0');
            } catch {
                // ignore storage errors
            }
        }
        if (syncOcr) {
            const ocrGpu = dialog.querySelector('#processOcrUseGpu');
            if (ocrGpu) ocrGpu.checked = enabled;
            set('processOcrParallelism', level >= 76 ? 6 : level > 0 ? 4 : 2);
        }
        return level;
    };
    let storedBoostLevel = null;
    try {
        const rawStored = localStorage.getItem('reupai:boost-gpu-level');
        if (rawStored !== null && rawStored !== '' && Number.isFinite(Number(rawStored))) {
            storedBoostLevel = Number(rawStored);
        }
    } catch {
        // ignore storage errors
    }
    const initialBoostLevel = Number.isFinite(Number(defaults.gpu_boost_level))
        ? Number(defaults.gpu_boost_level)
        : (storedBoostLevel !== null
            ? storedBoostLevel
            : (defaults.boost_gpu === false ? 0 : 50));
    applyBoostLevel(initialBoostLevel, { syncStorage: false, syncOcr: true });
    const boostCard = dialog.querySelector('#processBoostSliderCard');
    const boostHead = dialog.querySelector('#processBoostSliderHead');
    if (boostCard && boostHead) {
        const setBoostPinned = (open) => {
            boostCard.classList.toggle('is-open', open);
            boostHead.setAttribute('aria-expanded', open ? 'true' : 'false');
        };
        boostHead.onclick = () => setBoostPinned(!boostCard.classList.contains('is-open'));
        boostHead.onkeydown = (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                setBoostPinned(!boostCard.classList.contains('is-open'));
            }
        };
        boostCard.addEventListener('pointerleave', () => {
            if (!boostCard.classList.contains('is-dragging') && !boostCard.classList.contains('is-open')) {
                boostHead.setAttribute('aria-expanded', 'false');
            }
        }, { signal });
        boostCard.addEventListener('pointerenter', () => {
            boostHead.setAttribute('aria-expanded', 'true');
        }, { signal });
    }
    if (boostSlider) {
        boostSlider.oninput = () => applyBoostLevel(boostSlider.value, { syncStorage: true, syncOcr: true });
        boostSlider.onchange = () => {
            applyBoostLevel(boostSlider.value, { syncStorage: true, syncOcr: true });
            dialog._scheduleSaveLastConfig?.();
        };
        boostSlider.addEventListener('pointerdown', () => {
            boostCard?.classList.add('is-dragging');
            const endDrag = () => boostCard?.classList.remove('is-dragging');
            window.addEventListener('pointerup', endDrag, { once: true });
            window.addEventListener('pointercancel', endDrag, { once: true });
        }, { signal });
    }
    boostPresetBtns.forEach((btn) => {
        btn.onclick = () => {
            applyBoostLevel(btn.dataset.boostLevel, { syncStorage: true, syncOcr: true });
            dialog._scheduleSaveLastConfig?.();
        };
    });
    if (modalBoostGpu) {
        modalBoostGpu.onchange = () => {
            const enabled = Boolean(modalBoostGpu.checked);
            const currentVal = Number(boostSlider?.value || 0);
            applyBoostLevel(enabled ? (currentVal > 0 ? currentVal : 75) : 0, { syncStorage: true, syncOcr: true });
        };
    }
    // Live GPU/VRAM telemetry inside Boost GPU hover drawer + Batch Queue button
    const boostTelemetryEl = dialog.querySelector('#processBoostTelemetry');
    if (boostTelemetryEl) {
        boostTelemetryEl.hidden = true;
        boostTelemetryEl.innerHTML = '';
    }
    const enqueueBtn = dialog.querySelector('#enqueueProcessConfig');
    const hasPowerSuite = Boolean(window.reupEngineClient?.health?.capabilities?.desktop_power_suite);
    if (boostTelemetryEl && hasPowerSuite) {
        requestJson('/api/desktop/telemetry').then((hw) => {
            if (!isCurrent() || !hw?.ok) return;
            const gpu = hw.gpu || {};
            const rec = Number(hw.recommended_boost_level ?? 50);
            const summary = gpu.available
                ? `${gpu.name} · ${(gpu.vram_used_mb / 1024).toFixed(1)}/${(gpu.vram_total_mb / 1024).toFixed(1)} GB VRAM · ${gpu.temperature_c}°C`
                : `CPU ${hw.cpu_cores || 1} luồng · RAM ${hw.memory?.percent ?? 0}%`;
            boostTelemetryEl.innerHTML = `<span>${summary}</span><button type="button" data-apply-rec="${rec}">Khuyên dùng ${rec}%</button>`;
            boostTelemetryEl.hidden = false;
            const recBtn = boostTelemetryEl.querySelector('button[data-apply-rec]');
            if (recBtn) {
                recBtn.onclick = () => {
                    applyBoostLevel(rec, { syncStorage: true, syncOcr: true });
                    dialog._scheduleSaveLastConfig?.();
                };
            }
        }).catch(() => {});
    }
    if (enqueueBtn) {
        enqueueBtn.hidden = !hasPowerSuite;
        const isEditingQueued = Boolean(video.queue_item_id);
        if (isEditingQueued) {
            enqueueBtn.textContent = 'Lưu cấu hình hàng đợi';
            enqueueBtn.title = 'Lưu toàn bộ thiết lập hiện tại vào mục này trong Hàng đợi';
        }
        enqueueBtn.onclick = async () => {
            enqueueBtn.disabled = true;
            const origText = enqueueBtn.textContent;
            enqueueBtn.textContent = isEditingQueued ? 'Đang lưu cấu hình…' : 'Đang xếp hàng…';
            try {
                const boostLvl = Number(dialog.querySelector('#processBoostGpuLevel')?.value ?? 50);
                const channelName = card.querySelector('.channel')?.value || video.active_channel || video.channel || 'default';
                const val = (id, fallback = '') => dialog.querySelector(`#${id}`)?.value ?? fallback;
                const queueConfig = {
                    url: video.url || '',
                    gpu_boost_level: boostLvl,
                    boost_gpu: boostLvl > 0,
                    output_format: val('processOutputFormat', 'video') || 'video',
                    source_language: val('processSourceLanguage', 'auto') || 'auto',
                    target_language: val('processTargetLanguage', 'vi') || 'vi',
                    translation_model: val('processTranslationModel', 'gemini-3.1-flash-lite') || 'gemini-3.1-flash-lite',
                    translation_tone: val('processTranslationTone', 'faithful') || 'faithful',
                    subtitle_style: val('processSubtitleStyle', 'minimal') || 'minimal',
                    subtitle_box_color: val('processSubtitleBoxColor', '').trim() || null,
                    subtitle_y_pct: val('processSubtitleYPct', '') !== '' ? Number(val('processSubtitleYPct')) : null,
                    voice: val('processVoice', 'Trúc Ly') || 'Trúc Ly',
                    secondary_voice: val('processSecondaryVoice', 'Nam Minh') || 'Nam Minh',
                    multi_voice: !!dialog.querySelector('#processMultiVoice')?.checked,
                    tts_speed: Number(val('processTtsSpeed', '1') || 1),
                    aspect_ratio: val('processAspectRatio', '') || null,
                    blur_mode: val('processEraseMode', 'blur') || 'blur',
                    blur_preset: val('processBlurPreset', '') || null,
                    auto_brand_blur: !!dialog.querySelector('#processAutoBrandBlur')?.checked,
                    anti_reuse: !!dialog.querySelector('#processAntiReuse')?.checked,
                    anti_reuse_mirror: !!dialog.querySelector('#processAntiReuseMirror')?.checked,
                    anti_reuse_color: !!dialog.querySelector('#processAntiReuseColor')?.checked,
                    vocal_separation: !!dialog.querySelector('#processVocalSeparation')?.checked,
            audio_ducking: dialog.querySelector('#processAudioDucking')?.checked !== false,
            voice_loudnorm: !!dialog.querySelector('#processVoiceLoudnorm')?.checked,
            dubbing_length_sync: dialog.querySelector('#processDubbingLengthSync')?.checked !== false,
            auto_character_vision: !!dialog.querySelector('#processAutoCharacterVision')?.checked,
            subtitle_keyword_highlight: !!dialog.querySelector('#processSubtitleKeywordHighlight')?.checked,
            bilingual_burn_in: !!dialog.querySelector('#processBilingualBurnIn')?.checked,
                    trim_silence: !!dialog.querySelector('#processTrimSilence')?.checked,
                    clean_video_mode: val('processCleanVideoMode', 'inpaint') || 'inpaint',
                    clean_video_scope: val('processCleanVideoScope', 'all') || 'all',
                    clean_video_model: val('processCleanVideoModel', 'lama') || 'lama',
                    bgm_mood: val('processBgmMood', '') || null,
                    glossary: String(val('processGlossary', '')).trim() || null,
                    auto_glossary: dialog.querySelector('#processAutoGlossary')?.checked !== false,
                    outro_cta_enabled: !!dialog.querySelector('#processOutroCtaEnabled')?.checked,
                    outro_cta_text: String(val('processOutroCtaText', '')).trim() || null,
                    floating_tag_text: String(val('processFloatingTagText', '')).trim() || null,
                    floating_tag_enabled: Boolean(String(val('processFloatingTagText', '')).trim()),
                };
                let res;
                if (isEditingQueued) {
                    res = await requestJson('/api/desktop/queue/update', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            item_id: video.queue_item_id,
                            channel: channelName,
                            mode: getActiveMode(),
                            boost_level: boostLvl,
                            config: queueConfig,
                        }),
                    });
                } else {
                    res = await requestJson('/api/desktop/queue/enqueue', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            video_id: video.video_id,
                            url: video.url || '',
                            title: video.title || video.video_id,
                            cover_url: video.cover_url || video.thumbnail || '',
                            cover_path: video.cover_path || '',
                            duration: Number(video.duration || video.duration_seconds || 0),
                            play_count: Number(video.play_count || video.view_count || video.views || 0),
                            platform: video.platform || '',
                            channel: channelName,
                            mode: getActiveMode(),
                            boost_level: boostLvl,
                            config: queueConfig,
                        }),
                    });
                }
                const counts = (res?.queue?.counts || res?.counts || {});
                const totalQueued = (counts.running || 0) + (counts.queued || 0) + (counts.scheduled || 0);
                const statusEl = dialog.querySelector('#processAutoBlurStatus');
                if (statusEl) {
                    statusEl.textContent = isEditingQueued
                        ? `Đã lưu cấu hình mới cho “${video.title || video.video_id}” trong Hàng đợi.`
                        : `Đã đẩy “${video.title || video.video_id}” vào Hàng đợi (${totalQueued || 1} video). Bạn có thể chuyển sang trang Hàng đợi để chỉnh hoặc tự xử lý.`;
                }
                window.dispatchEvent(new CustomEvent('reupai:queue-updated', {
                    detail: {
                        showToast: !isEditingQueued,
                        added: 1,
                        totalQueued,
                        title: video.title || video.video_id,
                        message: isEditingQueued
                            ? `Đã cập nhật cấu hình “${video.title || video.video_id}” trong Hàng đợi`
                            : `Đã đẩy “${video.title || video.video_id}” vào Hàng đợi`,
                        ts: Date.now(),
                    },
                }));
                enqueueBtn.textContent = isEditingQueued ? '✓ Đã lưu vào hàng đợi' : '✓ Đã thêm hàng đợi';
                setTimeout(() => {
                    if (isCurrent()) {
                        enqueueBtn.textContent = origText;
                        enqueueBtn.disabled = false;
                    }
                }, 1800);
            } catch (err) {
                window.alert?.(err?.message || 'Không thêm được vào hàng đợi.');
                enqueueBtn.textContent = origText;
                enqueueBtn.disabled = false;
            }
        };
    }
    dialog.querySelector('#processOcrMergeSimilar').checked = defaults.ocr_merge_similar !== false;
    const transcriptSource = dialog.querySelector('#processTranscriptSource');
    const ocrOptions = dialog.querySelector('#processOcrOptions');
    const ocrMergeSimilar = dialog.querySelector('#processOcrMergeSimilar');
    const ocrSimilarityField = dialog.querySelector('#processOcrSimilarityField');
    const ocrNote = dialog.querySelector('#processOcrNote');
    const syncOcrOptions = () => {
        const enabled = transcriptSource?.value === 'video_subtitles';
        if (ocrOptions) ocrOptions.hidden = !enabled;
        const pickButton = dialog.querySelector('#processOcrPickRegion');
        const scanButton = dialog.querySelector('#processOcrScan');
        if (pickButton) pickButton.hidden = !enabled;
        if (scanButton) scanButton.textContent = enabled ? 'Quét chữ trên hình' : 'Quét lời thoại';
        if (ocrSimilarityField) ocrSimilarityField.hidden = !ocrMergeSimilar?.checked;
        if (ocrNote) {
            const fps = Number(dialog.querySelector('#processOcrFps')?.value || 2);
            ocrNote.textContent = `OCR quét ${fps.toLocaleString('vi-VN')} khung hình/giây. Chế độ lời thoại dùng Whisper nhận diện audio, không cần chọn vùng video.`;
        }
    };
    transcriptSource.onchange = syncOcrOptions;
    ocrMergeSimilar.onchange = syncOcrOptions;
    dialog.querySelector('#processOcrFps').oninput = syncOcrOptions;
    syncOcrOptions();
    syncModeAndOutputFormat();
    set('processSubtitleStyle', defaults.subtitle_style || 'minimal');
    set('processSubtitleBoxColor', defaults.subtitle_box_color || '');
    const subYPctSelect = dialog.querySelector('#processSubtitleYPct');
    if (subYPctSelect) {
        const initSubYPct = defaults.subtitle_y_pct !== undefined && defaults.subtitle_y_pct !== null && defaults.subtitle_y_pct !== ''
            ? String(defaults.subtitle_y_pct)
            : '';
        if (initSubYPct && ![...subYPctSelect.options].some(opt => opt.value === initSubYPct)) {
            const customOpt = document.createElement('option');
            customOpt.value = initSubYPct;
            customOpt.textContent = `Tùy chỉnh (${initSubYPct}%)`;
            subYPctSelect.appendChild(customOpt);
        }
        subYPctSelect.value = initSubYPct;
    }
    const bindSubtitleStylePreview = () => {
        const cardRoot = dialog.querySelector('#processSubtitleStylePreview');
        const showcaseBar = dialog.querySelector('#processShowcaseSubBar');
        const showcaseChipsRoot = dialog.querySelector('#processShowcaseStyleChips');
        const showcaseSecChipsRoot = dialog.querySelector('#processShowcaseSecStyleChips');
        const showcaseEraseChipsRoot = dialog.querySelector('#processShowcaseEraseChips');
        const eraseModeSelect = dialog.querySelector('#processEraseMode');
        const syncEraseChips = (modeVal) => {
            const current = modeVal || eraseModeSelect?.value || 'blur';
            showcaseEraseChipsRoot?.querySelectorAll('button[data-erase-mode]').forEach(btn => {
                const active = btn.dataset.eraseMode === current;
                btn.classList.toggle('is-active', active);
                btn.setAttribute('aria-pressed', active ? 'true' : 'false');
            });
        };
        dialog._syncEraseChips = syncEraseChips;
        showcaseEraseChipsRoot?.querySelectorAll('button[data-erase-mode]').forEach(btn => {
            btn.addEventListener('click', () => {
                const nextMode = btn.dataset.eraseMode || 'blur';
                if (eraseModeSelect) {
                    eraseModeSelect.value = nextMode;
                    eraseModeSelect.dispatchEvent(new Event('change', { bubbles: true }));
                }
                syncEraseChips(nextMode);
                outputSummary.refresh?.();
                dialog._scheduleSaveLastConfig?.();
            }, { signal });
        });
        eraseModeSelect?.addEventListener('change', e => syncEraseChips(e.target.value), { signal });
        syncEraseChips();
        const showcaseSampleRoot = dialog.querySelector('#processShowcaseSampleChips');
        const toggleStageBtn = dialog.querySelector('#processToggleStageSubBtn');
        const toggleSecStageBtn = dialog.querySelector('#processToggleStageSecSubBtn');
        const togglePickerBtn = dialog.querySelector('#toggleProcessPicker');
        const styleSelect = dialog.querySelector('#processSubtitleStyle');
        const secStyleSelect = dialog.querySelector('#processSecondarySubStyle');
        const secFontSizeSelect = dialog.querySelector('#processSecondarySubFontSize');
        const targetLangSelect = dialog.querySelector('#processTargetLanguage');
        const fontSizeSelect = dialog.querySelector('#processFontSize');
        const titleEl = dialog.querySelector('#processSubPreviewTitle');
        const descEl = dialog.querySelector('#processSubPreviewDesc');
        const stageEl = dialog.querySelector('#processSubPreviewStage');
        const textEl = dialog.querySelector('#processSubPreviewText');
        const stageOverlay = dialog.querySelector('#processStageSubtitlePreview');
        const stageOverlayText = dialog.querySelector('#processStageSubtitleText');
        const stageSecOverlay = dialog.querySelector('#processStageSecSubPreview');
        const stageSecOverlayText = dialog.querySelector('#processStageSecSubText');
        const chipsRoot = dialog.querySelector('#processSubStyleChips');
        const boxColorWrap = dialog.querySelector('#processSubtitleBoxColorWrap');
        const boxColorInput = dialog.querySelector('#processSubtitleBoxColor');
        const boxColorPicker = dialog.querySelector('#processSubtitleBoxColorPicker');
        const subYSelect = dialog.querySelector('#processSubtitleYPct');
        const sampleListRoot = dialog.querySelector('#processSubSampleList');
        const subPanel = dialog.querySelector('#processInspectorSubtitles');
        if (!styleSelect) return;

        let activeSample = 0;
        let previewHovering = false;
        let showOnVideoStage = false;
        let showSecOnVideoStage = false;
        let renderedSampleLang = null;

        const rebuildSampleButtons = lines => {
            if (sampleListRoot) {
                sampleListRoot.innerHTML = '';
                lines.forEach((line, index) => {
                    const btn = document.createElement('button');
                    btn.type = 'button';
                    btn.className = 'process-sub-sample-item';
                    btn.dataset.subSample = String(index);
                    const badge = document.createElement('b');
                    badge.textContent = `Câu ${index + 1}`;
                    const copy = document.createElement('span');
                    copy.textContent = line;
                    btn.appendChild(badge);
                    btn.appendChild(copy);
                    btn.onclick = () => {
                        activeSample = index;
                        showOnVideoStage = true;
                        renderSubtitlePreview();
                    };
                    sampleListRoot.appendChild(btn);
                });
            }

            if (showcaseSampleRoot) {
                showcaseSampleRoot.innerHTML = '';
                lines.forEach((line, index) => {
                    const btn = document.createElement('button');
                    btn.type = 'button';
                    btn.dataset.subSample = String(index);
                    btn.textContent = `Câu ${index + 1}`;
                    btn.title = line;
                    btn.onclick = () => {
                        activeSample = index;
                        showOnVideoStage = true;
                        renderSubtitlePreview();
                    };
                    showcaseSampleRoot.appendChild(btn);
                });
            }
        };

        const syncChipContainer = (root, selectedStyle) => {
            root?.querySelectorAll('[data-sub-style]').forEach(btn => {
                const selected = btn.dataset.subStyle === selectedStyle;
                btn.classList.toggle('is-active', selected);
                btn.setAttribute('aria-pressed', String(selected));
            });
        };

        const bindChipClicks = root => {
            root?.querySelectorAll('[data-sub-style]').forEach(btn => {
                btn.onclick = () => {
                    const nextStyle = btn.dataset.subStyle || 'minimal';
                    showOnVideoStage = true;
                    if (styleSelect.value !== nextStyle) {
                        styleSelect.value = nextStyle;
                        styleSelect.dispatchEvent(new Event('change', { bubbles: true }));
                    }
                    renderSubtitlePreview();
                };
            });
        };

        const renderSubtitlePreview = () => {
            if (signal.aborted) return;
            const targetLang = targetLangSelect?.value || 'vi';
            const isSrtOnly = outputFormat?.value === 'srt';
            const isPicking = togglePickerBtn?.getAttribute('aria-pressed') === 'true';
            const { spec, lines, sampleIndex, sampleText, previewFontPx, stageFontPx } = getSubtitlePreviewData(
                styleSelect.value,
                fontSizeSelect?.value,
                activeSample,
                targetLang,
            );
            if (renderedSampleLang !== targetLang) {
                renderedSampleLang = targetLang;
                rebuildSampleButtons(lines);
            }

            const resolvedBoxColor = spec.id === 'box' ? (boxColorInput?.value || '').trim() : '';
            if (boxColorWrap) {
                boxColorWrap.hidden = spec.id !== 'box';
            }
            if (boxColorWrap) {
                const activeHex = (resolvedBoxColor || '#101010').toLowerCase();
                boxColorWrap.querySelectorAll('[data-box-color]').forEach(btn => {
                    const match = (btn.dataset.boxColor || '').toLowerCase() === activeHex;
                    btn.classList.toggle('is-active', match);
                    btn.setAttribute('aria-pressed', String(match));
                });
                if (boxColorPicker && /^#[0-9a-f]{6}$/i.test(activeHex)) {
                    boxColorPicker.value = activeHex;
                }
            }
            if (titleEl) titleEl.textContent = spec.label;
            if (descEl) descEl.textContent = spec.description;
            if (stageEl && textEl) {
                stageEl.dataset.style = spec.id;
                textEl.textContent = sampleText;
                textEl.style.fontSize = `${previewFontPx}px`;
                textEl.style.backgroundColor = resolvedBoxColor || '';
            }

            syncChipContainer(chipsRoot, spec.id);
            syncChipContainer(showcaseChipsRoot, spec.id);

            [sampleListRoot, showcaseSampleRoot].forEach(root => {
                root?.querySelectorAll('[data-sub-sample]').forEach(btn => {
                    const selected = Number(btn.dataset.subSample) === sampleIndex;
                    btn.classList.toggle('is-active', selected);
                    btn.setAttribute('aria-selected', String(selected));
                });
            });

            if (showcaseBar) {
                showcaseBar.hidden = isSrtOnly;
            }
            if (showcaseSampleRoot) {
                showcaseSampleRoot.hidden = !showOnVideoStage;
            }
            if (toggleStageBtn) {
                toggleStageBtn.setAttribute('aria-pressed', String(showOnVideoStage));
                toggleStageBtn.textContent = showOnVideoStage ? 'Đang bật trên video · Bấm để ẩn' : 'Xem sub trên video';
            }

            if (stageOverlay && stageOverlayText) {
                const showNow = showOnVideoStage && !isSrtOnly && !isPicking;
                stageOverlay.hidden = !showNow;
                stageOverlay.dataset.style = spec.id;
                stageOverlayText.textContent = sampleText;
                stageOverlayText.style.fontSize = `${stageFontPx}px`;
                stageOverlayText.style.backgroundColor = resolvedBoxColor || '';
                const yPctNum = Number(subYSelect?.value || '');
                if (Number.isFinite(yPctNum) && yPctNum >= 5 && yPctNum <= 95) {
                    stageOverlay.style.top = `${yPctNum}%`;
                    stageOverlay.style.bottom = 'auto';
                    stageOverlay.style.transform = 'translate(-50%, -50%)';
                } else {
                    stageOverlay.style.top = '';
                    stageOverlay.style.bottom = '';
                    stageOverlay.style.transform = '';
                }
            }

            if (secStyleSelect) {
                const secStyle = secStyleSelect.value || 'box';
                showcaseSecChipsRoot?.querySelectorAll('[data-sec-sub-style]').forEach(btn => {
                    const selected = btn.dataset.secSubStyle === secStyle;
                    btn.classList.toggle('is-active', selected);
                    btn.setAttribute('aria-pressed', String(selected));
                });
                if (toggleSecStageBtn) {
                    toggleSecStageBtn.setAttribute('aria-pressed', String(showSecOnVideoStage));
                    toggleSecStageBtn.textContent = showSecOnVideoStage ? 'Đang bật chữ phụ · Bấm để ẩn' : 'Xem chữ phụ trên video';
                }
                if (stageSecOverlay && stageSecOverlayText) {
                    const secData = getSubtitlePreviewData(
                        secStyle,
                        secFontSizeSelect?.value,
                        0,
                        targetLang,
                    );
                    const showSecNow = showSecOnVideoStage && !isSrtOnly && !isPicking;
                    stageSecOverlay.hidden = !showSecNow;
                    stageSecOverlay.dataset.style = secData.spec.id;
                    stageSecOverlayText.textContent = targetLang === 'en'
                        ? 'Floating Note (No Voice)'
                        : 'Chữ phụ / Chú thích (Không Voice)';
                    stageSecOverlayText.style.fontSize = `${Math.max(12, Math.round(secData.stageFontPx * 0.88))}px`;
                }
            }
        };

        bindChipClicks(chipsRoot);
        bindChipClicks(showcaseChipsRoot);

        showcaseSecChipsRoot?.querySelectorAll('[data-sec-sub-style]').forEach(btn => {
            btn.onclick = () => {
                const nextSecStyle = btn.dataset.secSubStyle || 'box';
                showSecOnVideoStage = true;
                if (secStyleSelect && secStyleSelect.value !== nextSecStyle) {
                    secStyleSelect.value = nextSecStyle;
                    secStyleSelect.dispatchEvent(new Event('change', { bubbles: true }));
                }
                renderSubtitlePreview();
            };
        });

        if (toggleStageBtn) {
            toggleStageBtn.onclick = () => {
                showOnVideoStage = !showOnVideoStage;
                renderSubtitlePreview();
            };
        }
        if (toggleSecStageBtn) {
            toggleSecStageBtn.onclick = () => {
                showSecOnVideoStage = !showSecOnVideoStage;
                renderSubtitlePreview();
            };
        }

        const onUserStyleChange = () => {
            if (dialog.dataset.presetApplying !== '1') {
                showOnVideoStage = true;
            }
            renderSubtitlePreview();
        };
        const onUserSecStyleChange = () => {
            if (dialog.dataset.presetApplying !== '1') {
                showSecOnVideoStage = true;
            }
            renderSubtitlePreview();
        };
        styleSelect.addEventListener('change', onUserStyleChange, { signal });
        styleSelect.addEventListener('input', renderSubtitlePreview, { signal });
        boxColorWrap?.querySelectorAll('[data-box-color]').forEach(btn => {
            btn.addEventListener('click', () => {
                const hex = String(btn.dataset.boxColor || '').trim();
                if (boxColorInput) boxColorInput.value = hex === '#101010' ? '' : hex;
                showOnVideoStage = true;
                renderSubtitlePreview();
                outputSummary.refresh?.();
                dialog._scheduleSaveLastConfig?.();
            }, { signal });
        });
        boxColorPicker?.addEventListener('input', () => {
            if (boxColorInput) boxColorInput.value = boxColorPicker.value || '';
            showOnVideoStage = true;
            renderSubtitlePreview();
        }, { signal });
        boxColorPicker?.addEventListener('change', () => {
            outputSummary.refresh?.();
            dialog._scheduleSaveLastConfig?.();
        }, { signal });
        subYSelect?.addEventListener('change', onUserStyleChange, { signal });
        secStyleSelect?.addEventListener('change', onUserSecStyleChange, { signal });
        secFontSizeSelect?.addEventListener('change', onUserSecStyleChange, { signal });
        fontSizeSelect?.addEventListener('change', onUserStyleChange, { signal });
        fontSizeSelect?.addEventListener('input', renderSubtitlePreview, { signal });
        targetLangSelect?.addEventListener('change', renderSubtitlePreview, { signal });
        targetLangSelect?.addEventListener('input', renderSubtitlePreview, { signal });
        outputFormat?.addEventListener('change', renderSubtitlePreview, { signal });
        togglePickerBtn?.addEventListener('click', () => setTimeout(renderSubtitlePreview, 0), { signal });
        dialog.querySelectorAll('.process-inspector-tab').forEach(tab => {
            tab.addEventListener('click', () => setTimeout(renderSubtitlePreview, 0), { signal });
        });
        [cardRoot, showcaseBar].forEach(el => {
            el?.addEventListener('mouseenter', () => { previewHovering = true; }, { signal });
            el?.addEventListener('mouseleave', () => { previewHovering = false; }, { signal });
        });

        const cycleTimer = setInterval(() => {
            const subTabOpen = Boolean(subPanel && !subPanel.hidden);
            if (!isCurrent() || previewHovering || (!showOnVideoStage && !subTabOpen)) return;
            const totalSamples = sampleLinesForLanguage(targetLangSelect?.value || 'vi').length;
            activeSample = (activeSample + 1) % totalSamples;
            renderSubtitlePreview();
        }, 2600);
        signal.addEventListener('abort', () => clearInterval(cycleTimer), { once: true });

        dialog._renderSubtitleStylePreview = renderSubtitlePreview;
        renderSubtitlePreview();
    };
    bindSubtitleStylePreview();
    const defaultOrigVolume = 1;
    set('processOriginalVolume', defaults.original_volume ?? defaultOrigVolume);
    set('processVoiceVolume', defaults.voice_volume ?? 1);
    set('processTtsSpeed', defaults.tts_speed ?? 1.00);
    set('processVoice', defaults.voice || 'Trúc Ly');
    set('processDuckingLevel', defaults.ducking_level ?? 0.65);
    set('processVoiceEnhance', defaults.voice_enhance || 'none');
    set('processVoicePitch', defaults.voice_pitch ?? 0);
    set('processTtsPronunciationDict', defaults.tts_pronunciation_dict || '');
    set('processSubtitleAnimation', defaults.subtitle_animation || 'none');
    set('processSubtitleHighlightColor', defaults.subtitle_highlight_color || '#facc15');
    const dubbingSyncEl = dialog.querySelector('#processDubbingLengthSync');
    if (dubbingSyncEl) dubbingSyncEl.checked = defaults.dubbing_length_sync !== false;
    const kwHighlightEl = dialog.querySelector('#processSubtitleKeywordHighlight');
    if (kwHighlightEl) kwHighlightEl.checked = Boolean(defaults.subtitle_keyword_highlight);
    const bilingualBurnEl = dialog.querySelector('#processBilingualBurnIn');
    if (bilingualBurnEl) bilingualBurnEl.checked = Boolean(defaults.bilingual_burn_in);
    const autoCharVisionEl = dialog.querySelector('#processAutoCharacterVision');
    if (autoCharVisionEl) autoCharVisionEl.checked = Boolean(defaults.auto_character_vision);

    // Direct Video Character & Gender Analyzer UI (Multi-Character Dubbing Foundation)
    dialog._characterRoster = defaults.character_voice_map && typeof defaults.character_voice_map === 'object'
        ? defaults.character_voice_map
        : null;
    const analyzeCharsBtn = dialog.querySelector('#processAnalyzeCharactersBtn');
    const charRosterStatus = dialog.querySelector('#processCharacterRosterStatus');
    const charRosterList = dialog.querySelector('#processCharacterRosterList');
    if (charRosterStatus) {
        charRosterStatus.textContent = 'Bấm quét để AI xem trực tiếp video, tách nhân vật + giới tính + gợi ý giọng riêng.';
    }
    const VOICE_CHOICES = [
        'Hải Đăng',
        'Trúc Ly',
        'Nam Minh',
        'Hoài My',
        'Hải Đăng (Online)',
        'Trúc Ly (Online)',
    ];
    const renderCharacterRoster = () => {
        if (!charRosterList) return;
        const roster = dialog._characterRoster;
        const chars = Array.isArray(roster?.characters) ? roster.characters : [];
        if (!chars.length) {
            charRosterList.hidden = true;
            charRosterList.innerHTML = '';
            return;
        }
        charRosterList.hidden = false;
        charRosterList.innerHTML = '';
        chars.forEach((ch, idx) => {
            const row = document.createElement('div');
            row.className = 'process-character-roster-row';
            const img = document.createElement('img');
            img.src = ch.avatar_data_url || '';
            img.alt = ch.name || `NV ${idx + 1}`;
            img.style.cssText = 'width:56px;height:36px;object-fit:cover;border-radius:5px;background:#09090b;';
            const nameInput = document.createElement('input');
            nameInput.type = 'text';
            nameInput.value = ch.name || '';
            nameInput.title = ch.appearance || 'Tên nhân vật';
            nameInput.placeholder = 'Tên nhân vật';
            nameInput.style.cssText = 'min-height:30px;padding:0 6px;font-size:12px;';
            nameInput.addEventListener('input', () => { ch.name = nameInput.value; });

            const genderSelect = document.createElement('select');
            genderSelect.style.cssText = 'min-height:30px;padding:0 4px;font-size:11.5px;';
            genderSelect.innerHTML = '<option value="male">Nam</option><option value="female">Nữ</option>';
            genderSelect.value = ch.gender === 'female' ? 'female' : 'male';
            genderSelect.addEventListener('change', () => { ch.gender = genderSelect.value; });

            const voiceSelectEl = document.createElement('select');
            voiceSelectEl.style.cssText = 'min-height:30px;padding:0 4px;font-size:11.5px;';
            const activeVoice = ch.voice || ch.suggested_voice || (ch.gender === 'female' ? 'Trúc Ly' : 'Hải Đăng');
            const options = VOICE_CHOICES.includes(activeVoice) ? VOICE_CHOICES : [activeVoice, ...VOICE_CHOICES];
            voiceSelectEl.innerHTML = options.map(v => `<option value="${v}">${v}</option>`).join('');
            voiceSelectEl.value = activeVoice;
            voiceSelectEl.addEventListener('change', () => { ch.voice = voiceSelectEl.value; });

            const pitchInput = document.createElement('input');
            pitchInput.type = 'number';
            pitchInput.min = '-6';
            pitchInput.max = '6';
            pitchInput.step = '0.5';
            pitchInput.title = 'Cao độ giọng (semitones)';
            pitchInput.value = String(ch.pitch_st ?? ch.suggested_pitch_st ?? 0);
            pitchInput.style.cssText = 'min-height:30px;padding:0 4px;font-size:11.5px;text-align:center;';
            pitchInput.addEventListener('input', () => {
                const n = Number(pitchInput.value);
                ch.pitch_st = Number.isFinite(n) ? Math.max(-6, Math.min(6, n)) : 0;
            });

            row.append(img, nameInput, genderSelect, voiceSelectEl, pitchInput);
            charRosterList.appendChild(row);
        });
    };
    renderCharacterRoster();
    if (analyzeCharsBtn) {
        analyzeCharsBtn.onclick = async () => {
            if (!video?.video_id) {
                if (charRosterStatus) charRosterStatus.textContent = 'Hãy chọn 1 video cụ thể để quét nhân vật.';
                return;
            }
            analyzeCharsBtn.disabled = true;
            analyzeCharsBtn.textContent = 'Đang quét video bằng AI Vision…';
            if (charRosterStatus) charRosterStatus.textContent = 'Đang cắt khung hình lưới & phân tích giới tính + tên nhân vật…';
            try {
                const res = await requestJson('/api/studio/analyze-characters', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        video_id: video.video_id,
                        channel: video.channel || video.channel_key || 'default',
                        mode: getActiveMode(),
                        title: video.title || '',
                        max_frames: 9,
                    }),
                });
                if (res?.characters?.length) {
                    dialog._characterRoster = res;
                    if (autoCharVisionEl) autoCharVisionEl.checked = true;
                    renderCharacterRoster();
                    if (charRosterStatus) {
                        charRosterStatus.textContent = `✓ Đã nhận diện ${res.characters.length} nhân vật${res.used_vision ? ' (AI Vision)' : ' (Audio Pitch)'} — có thể sửa tên, giới tính, giọng & Pitch bên dưới!`;
                    }
                } else if (charRosterStatus) {
                    charRosterStatus.textContent = 'Không tìm thấy nhân vật rõ ràng trong video này.';
                }
            } catch (err) {
                if (charRosterStatus) charRosterStatus.textContent = `Lỗi quét nhân vật: ${err?.message || 'Hãy tải video về máy trước.'}`;
            } finally {
                analyzeCharsBtn.disabled = false;
                analyzeCharsBtn.textContent = '🎭 Quét nhân vật từ Video ngay';
            }
        };
    }
    const audioDuckingEl = dialog.querySelector('#processAudioDucking');
    if (audioDuckingEl) audioDuckingEl.checked = defaults.audio_ducking !== false;
    const voiceLoudnormEl = dialog.querySelector('#processVoiceLoudnorm');
    if (voiceLoudnormEl) voiceLoudnormEl.checked = Boolean(defaults.voice_loudnorm);
    const duckingLevelField = dialog.querySelector('#processDuckingLevelField');
    const syncDuckingUi = () => {
        if (duckingLevelField) duckingLevelField.style.opacity = audioDuckingEl?.checked ? '1' : '0.45';
    };
    audioDuckingEl?.addEventListener('change', syncDuckingUi, { signal });
    syncDuckingUi();
    const targetLangSelect = dialog.querySelector('#processTargetLanguage');
    const summaryTargetLangSelect = dialog.querySelector('#processSummaryTargetLang');
    const voiceSelect = dialog.querySelector('#processVoice');
    const summaryVoiceSelect = dialog.querySelector('#processSummaryVoice');
    const voicePackDrawer = dialog.querySelector('#processVoicePackDrawer');
    const voicePackGrid = dialog.querySelector('#processVoicePackGrid');
    const voicePackSearch = dialog.querySelector('#processVoicePackSearch');
    const voicePackStatus = dialog.querySelector('#processVoicePackStatus');
    const openVoicePacksBtn = dialog.querySelector('#processOpenVoicePacksBtn');
    const audioOpenVoicePacksBtn = dialog.querySelector('#processAudioOpenVoicePacksBtn');
    const closeVoicePacksBtn = dialog.querySelector('#processCloseVoicePacksBtn');
    let installedVoicePacks = readInstalledVoicePacks();
    let installingVoicePack = null;

    const syncInstalledLanguageDropdowns = (selectedLang = targetLangSelect?.value || 'vi') => {
        const current = String(selectedLang || 'vi').trim().toLowerCase() || 'vi';
        if (summaryTargetLangSelect) {
            summaryTargetLangSelect.innerHTML = renderInstalledTargetLanguageOptionsHtml(installedVoicePacks, current);
            summaryTargetLangSelect.value = current;
        }
        if (targetLangSelect && targetLangSelect.value !== current) {
            targetLangSelect.value = current;
        }
    };

    const syncTargetLanguageVoices = (targetLang = 'vi', { preferredVoice = null } = {}) => {
        const lang = String(targetLang || 'vi').trim().toLowerCase() || 'vi';
        if (!installedVoicePacks.includes(lang)) {
            installedVoicePacks = installVoicePackLocal(undefined, lang);
        }
        syncInstalledLanguageDropdowns(lang);
        const optionsHtml = renderVoiceOptionsHtml(lang);
        const currentVoice = preferredVoice ?? voiceSelect?.value ?? '';
        const nextVoice = isVoiceCompatibleWithLanguage(currentVoice, lang)
            ? currentVoice
            : defaultVoiceForLanguage(lang);
        if (voiceSelect) {
            voiceSelect.innerHTML = optionsHtml;
            voiceSelect.value = nextVoice;
        }
        if (summaryVoiceSelect) {
            summaryVoiceSelect.innerHTML = optionsHtml;
            summaryVoiceSelect.value = nextVoice;
        }
        dialog._renderSubtitleStylePreview?.();
        outputSummary.refresh();
        renderVoicePackGrid();
    };

    const renderVoicePackGrid = () => {
        if (!voicePackGrid) return;
        const q = String(voicePackSearch?.value || '').trim().toLowerCase();
        const activeLang = String(targetLangSelect?.value || 'vi').trim().toLowerCase() || 'vi';
        const filtered = TARGET_LANGUAGE_OPTIONS.filter((opt) => (
            !q
            || opt.label.toLowerCase().includes(q)
            || opt.value.toLowerCase().includes(q)
            || String(opt.code || '').toLowerCase().includes(q)
        ));
        voicePackGrid.innerHTML = filtered.map((opt) => {
            const installed = installedVoicePacks.includes(opt.value);
            const active = opt.value === activeLang;
            const busy = installingVoicePack === opt.value;
            const count = voicesForTargetLanguage(opt.value).length;
            const btnClass = active ? 'btn secondary is-active' : (installed ? 'btn secondary' : 'btn primary');
            const btnText = busy ? 'Đang tải…' : (active ? '✓ Đang dùng' : (installed ? 'Dùng ngay' : '↓ Tải bộ'));
            return `<div class="process-voice-pack-card${installed ? ' is-installed' : ''}${active ? ' is-active' : ''}">
                <div class="process-voice-pack-meta">
                    <span class="process-voice-pack-code">${opt.code || opt.value.toUpperCase()}</span>
                    <div><strong>${opt.label}</strong><small>${count} giọng AI · ${installed ? (opt.builtin ? 'Có sẵn' : 'Đã tải') : 'Chưa tải'}</small></div>
                </div>
                <button type="button" class="${btnClass} process-voice-pack-btn" data-pack-lang="${opt.value}" ${busy ? 'disabled' : ''}>${btnText}</button>
            </div>`;
        }).join('');
        voicePackGrid.querySelectorAll('button[data-pack-lang]').forEach((btn) => {
            btn.onclick = async () => {
                const lang = btn.dataset.packLang;
                if (!lang) return;
                if (installedVoicePacks.includes(lang)) {
                    if (targetLangSelect) targetLangSelect.value = lang;
                    syncTargetLanguageVoices(lang);
                    if (voicePackStatus) voicePackStatus.textContent = `Đã chuyển sang bộ giọng ${TARGET_LANGUAGE_OPTIONS.find((o) => o.value === lang)?.label || lang}.`;
                    dialog._scheduleSaveLastConfig?.();
                    return;
                }
                installingVoicePack = lang;
                if (voicePackStatus) voicePackStatus.textContent = `Đang tải & kích hoạt bộ ngôn ngữ ${TARGET_LANGUAGE_OPTIONS.find((o) => o.value === lang)?.label || lang}…`;
                renderVoicePackGrid();
                try {
                    const res = await requestJson('/api/tts/language-packs/install', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ language: lang }),
                    });
                    if (Array.isArray(res?.installed)) {
                        res.installed.forEach((c) => { installedVoicePacks = installVoicePackLocal(undefined, c); });
                    }
                } catch {
                    // Graceful local activation when Local Engine hasn't restarted to the latest pack endpoint yet
                } finally {
                    installedVoicePacks = installVoicePackLocal(undefined, lang);
                    installingVoicePack = null;
                    if (targetLangSelect) targetLangSelect.value = lang;
                    syncTargetLanguageVoices(lang);
                    if (voicePackStatus) voicePackStatus.textContent = `Đã tải xong bộ ngôn ngữ ${TARGET_LANGUAGE_OPTIONS.find((o) => o.value === lang)?.label || lang}. Bấm Nghe thử để kiểm tra giọng đọc!`;
                    dialog._scheduleSaveLastConfig?.();
                }
            };
        });
    };

    const toggleVoicePackDrawer = (forceOpen = null) => {
        if (!voicePackDrawer) return;
        const nextOpen = forceOpen === null ? voicePackDrawer.hidden : Boolean(forceOpen);
        voicePackDrawer.hidden = !nextOpen;
        if (nextOpen) {
            renderVoicePackGrid();
            voicePackDrawer.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
    };
    if (voicePackDrawer) voicePackDrawer.hidden = true;
    if (openVoicePacksBtn) openVoicePacksBtn.onclick = () => toggleVoicePackDrawer();
    if (audioOpenVoicePacksBtn) audioOpenVoicePacksBtn.onclick = () => toggleVoicePackDrawer(true);
    if (closeVoicePacksBtn) closeVoicePacksBtn.onclick = () => toggleVoicePackDrawer(false);
    voicePackSearch?.addEventListener('input', () => renderVoicePackGrid(), { signal });
    requestJson('/api/tts/language-packs').then((res) => {
        if (!isCurrent() || !Array.isArray(res?.installed)) return;
        res.installed.forEach((c) => { installedVoicePacks = installVoicePackLocal(undefined, c); });
        syncInstalledLanguageDropdowns(targetLangSelect?.value || 'vi');
        renderVoicePackGrid();
    }).catch(() => {});

    syncTargetLanguageVoices(targetLangSelect?.value || 'vi', { preferredVoice: defaults.voice || 'Trúc Ly' });
    targetLangSelect?.addEventListener('change', () => {
        syncTargetLanguageVoices(targetLangSelect.value);
    }, { signal });
    summaryTargetLangSelect?.addEventListener('change', () => {
        if (targetLangSelect) targetLangSelect.value = summaryTargetLangSelect.value;
        syncTargetLanguageVoices(summaryTargetLangSelect.value);
        dialog._scheduleSaveLastConfig?.();
    }, { signal });
    if (summaryVoiceSelect && voiceSelect) {
        summaryVoiceSelect.value = voiceSelect.value || 'Trúc Ly';
        summaryVoiceSelect.onchange = () => {
            voiceSelect.value = summaryVoiceSelect.value;
            voiceSelect.dispatchEvent(new Event('change', { bubbles: true }));
            if ((targetLangSelect?.value || 'vi') === 'vi') {
                try { localStorage.setItem('reupai:default-voice', voiceSelect.value || 'Trúc Ly'); } catch {}
            }
        };
        voiceSelect.addEventListener('change', () => {
            if (summaryVoiceSelect.value !== voiceSelect.value) {
                summaryVoiceSelect.value = voiceSelect.value;
            }
            if ((targetLangSelect?.value || 'vi') === 'vi') {
                try { localStorage.setItem('reupai:default-voice', voiceSelect.value || 'Trúc Ly'); } catch {}
            }
        }, { signal });
    }
    const wizardBtn = dialog.querySelector('#processFlowWizardBtn');
    const quickBtn = dialog.querySelector('#processFlowQuickBtn');
    const wizardBar = dialog.querySelector('#processWizardBar');
    const wizardPrev = dialog.querySelector('#processWizardPrev');
    const wizardNext = dialog.querySelector('#processWizardNext');
    const runBtn = dialog.querySelector('#runProcessConfig');
    const wizardGuideTitle = dialog.querySelector('#processWizardGuideTitle');
    const wizardGuideText = dialog.querySelector('#processWizardGuideText');
    const wizardReview = dialog.querySelector('#processWizardReview');

    const selectInspectorTab = (tabName) => {
        const tabBtn = dialog.querySelector(`.process-inspector-tab[data-inspector-tab="${tabName}"]`);
        tabBtn?.click();
    };

    const buildWizardReviewHtml = () => {
        const val = (id) => dialog.querySelector(`#${id}`)?.value ?? '';
        const blurCoords = ['processBlurX', 'processBlurY', 'processBlurWidth', 'processBlurHeight'].some((id) => val(id) !== '');
        const customCoords = ['processCustomBlurX', 'processCustomBlurY', 'processCustomBlurWidth', 'processCustomBlurHeight'].some((id) => val(id) !== '');
        const autoWatermark = dialog.querySelector('#processAutoBrandBlur')?.checked;
        const boostGpuLevel = Number(dialog.querySelector('#processBoostGpuLevel')?.value ?? (dialog.querySelector('#processBoostGpu')?.checked ? 50 : 0));
        const boostGpuOn = boostGpuLevel > 0;
        const rawOrig = val('processOriginalVolume');
        const parsedOrig = rawOrig === '' ? defaultOrigVolume : Number(rawOrig);
        const origPct = Math.round((Number.isFinite(parsedOrig) ? parsedOrig : defaultOrigVolume) * 100);
        const rawVoice = val('processVoiceVolume');
        const parsedVoice = rawVoice === '' ? 1 : Number(rawVoice);
        const voicePct = Math.round((Number.isFinite(parsedVoice) ? parsedVoice : 1) * 100);
        const rawMusic = val('processMusicVolume');
        const parsedMusic = rawMusic === '' ? 0.25 : Number(rawMusic);
        const musicPct = Math.round((Number.isFinite(parsedMusic) ? parsedMusic : 0.25) * 100);
        const musicUrl = val('processMusicUrl').trim();
        const musicFile = dialog.querySelector('#processMusicFile')?.files?.[0]?.name || '';
        const blurText = [
            blurCoords ? 'Đã chọn vùng mờ phụ đề' : 'Mờ phụ đề: Tự động / mặc định',
            customCoords ? 'Có thêm vùng mờ phụ' : null,
            autoWatermark ? 'Làm mờ watermark tự động' : null,
        ].filter(Boolean).join(' · ');
        const rows = [
            [1, '1. Video nguồn', video.downloaded ? 'Đã tải sẵn trên máy' : 'Sẽ tự tải khi xuất'],
            [2, '2. Vùng mờ & Giọng', `${blurText} · Giọng ${val('processVoice') || 'Trúc Ly'} (${Number(val('processTtsSpeed') || 1).toFixed(2)}x)${boostGpuOn ? ` · Boost GPU ${boostGpuLevel}%` : ' · Ổn định 0%'}`],
            [3, '3. Âm lượng & Nhạc', `Gốc ${origPct}% · Voice ${voicePct}% · Nhạc nền ${musicFile || musicUrl ? `${musicPct}% (${musicFile || 'Link'})` : 'Không thêm'}`],
            [4, '4. Tỷ lệ & Phụ đề', `Tỷ lệ: ${val('processAspectRatio') || 'Giữ gốc'} · Phong cách: ${val('processSubtitleStyle') || 'minimal'}`],
        ];
        return `
            <div class="process-wizard-review-head"><strong>Kiểm tra lại các thay đổi trước khi xuất video</strong><span>Bấm vào từng bước để sửa lại nếu cần</span></div>
            <div class="process-wizard-review-grid">
                ${rows.map(([s, label, summary]) => `
                    <button type="button" class="process-wizard-review-item" data-jump-step="${s}">
                        <strong>${label}</strong>
                        <span>${summary}</span>
                    </button>
                `).join('')}
            </div>
        `;
    };

    const STEP_COPY = {
        1: ['Bước 1: Tải video nguồn', 'Bấm “Tải video để xem trước” nếu muốn xem khung hình gốc trên máy, hoặc bấm “Bước tiếp” để hệ thống tự tải khi xuất.'],
        2: ['Bước 2: Chọn vùng mờ & Giọng đọc AI', 'Bấm “AI dò vùng mờ” hoặc “Kéo chọn vùng” trên video, sau đó chọn Giọng đọc AI và bấm Nghe thử ngay bên phải.'],
        3: ['Bước 3: Âm lượng video & Nhạc nền', 'Điều chỉnh âm lượng tiếng gốc, âm lượng giọng đọc và gắn link/tệp nhạc nền nếu muốn ở bảng bên phải.'],
        4: ['Bước 4: Xem lại toàn bộ thay đổi trước khi xuất', 'Kiểm tra kỹ thông số bạn đã chỉnh ở Bước 1–3 dưới đây trước khi chuyển sang Bước 5 xuất video.'],
        5: ['Bước 5: Xuất video thành phẩm', 'Mọi thiết lập đã sẵn sàng. Bấm “Xuất video ngay” để ReupAI xử lý video của bạn!'],
    };

    const syncWizardUi = () => {
        const isWizard = flowMode === 'wizard';
        dialog.classList.toggle('is-wizard-mode', isWizard);
        if (wizardBtn) {
            wizardBtn.className = `btn ${isWizard ? 'primary' : 'secondary'}`;
            wizardBtn.setAttribute('aria-pressed', String(isWizard));
        }
        if (quickBtn) {
            quickBtn.className = `btn ${!isWizard ? 'primary' : 'secondary'}`;
            quickBtn.setAttribute('aria-pressed', String(!isWizard));
        }
        if (wizardBar) wizardBar.hidden = !isWizard;
        if (wizardPrev) wizardPrev.hidden = !isWizard || wizardStep <= 1;
        if (wizardNext) wizardNext.hidden = !isWizard || wizardStep >= 5;
        if (runBtn) {
            runBtn.hidden = isWizard && wizardStep < 5;
        }
        syncModeAndOutputFormat();
        if (!isWizard) return;

        dialog.querySelectorAll('.process-wizard-step').forEach((el) => {
            const s = Number(el.dataset.wizardStep);
            el.classList.toggle('is-active', s === wizardStep);
            el.classList.toggle('is-done', s < wizardStep);
        });
        const [title, desc] = STEP_COPY[wizardStep] || STEP_COPY[1];
        if (wizardGuideTitle) wizardGuideTitle.textContent = title;
        if (wizardGuideText) wizardGuideText.textContent = desc;
        if (wizardReview) {
            const showReview = wizardStep === 4 || wizardStep === 5;
            wizardReview.hidden = !showReview;
            if (showReview) {
                wizardReview.innerHTML = buildWizardReviewHtml();
                wizardReview.querySelectorAll('[data-jump-step]').forEach((btn) => {
                    btn.onclick = () => {
                        wizardStep = Number(btn.dataset.jumpStep) || 1;
                        applyWizardStepFocus();
                        syncWizardUi();
                    };
                });
            }
        }
    };

    const applyWizardStepFocus = () => {
        if (flowMode !== 'wizard') return;
        if (wizardStep === 1) {
            selectInspectorTab('video');
        } else if (wizardStep === 2) {
            selectInspectorTab('audio');
        } else if (wizardStep === 3) {
            selectInspectorTab('audio');
            const adv = dialog.querySelector('.process-disclosure:not(.process-ai-disclosure)');
            if (adv) adv.open = true;
        } else if (wizardStep === 4 || wizardStep === 5) {
            selectInspectorTab('video');
        }
    };

    if (wizardBtn) {
        wizardBtn.onclick = () => {
            flowMode = 'wizard';
            wizardStep = 1;
            try { localStorage.setItem('reupai:process-flow-mode', 'wizard'); } catch {}
            applyWizardStepFocus();
            syncWizardUi();
        };
    }
    if (quickBtn) {
        quickBtn.onclick = () => {
            flowMode = 'quick';
            try { localStorage.setItem('reupai:process-flow-mode', 'quick'); } catch {}
            syncWizardUi();
        };
    }

    const bindProcessOnboardingTour = () => {
        const guide = dialog.querySelector('#processTourGuide');
        const toggleBtn = dialog.querySelector('#processTourToggleBtn');
        const autoBtn = dialog.querySelector('#processTourAutoBtn');
        const doneBtn = dialog.querySelector('#processTourDoneBtn');
        if (!guide) return;
        const TOUR_KEY = 'reupai:process-tour-done';
        let spotlightTimer = null;
        const readTourDone = () => {
            try {
                if (typeof window !== 'undefined' && window.localStorage?.getItem(TOUR_KEY) === '1') return true;
            } catch {}
            try {
                return localStorage.getItem(TOUR_KEY) === '1';
            } catch {}
            return false;
        };
        const markTourDone = () => {
            try { localStorage.setItem(TOUR_KEY, '1'); } catch {}
            try {
                if (typeof window !== 'undefined') window.localStorage?.setItem(TOUR_KEY, '1');
            } catch {}
        };

        const clearSpotlight = () => {
            if (spotlightTimer) {
                clearTimeout(spotlightTimer);
                spotlightTimer = null;
            }
            dialog.querySelectorAll('.reupai-tour-spotlight').forEach((el) => {
                el.classList.remove('reupai-tour-spotlight');
            });
        };

        const setTourOpen = (open, persistDone = false) => {
            guide.hidden = !open;
            dialog.classList.toggle('tour-active', open);
            if (toggleBtn) {
                toggleBtn.classList.toggle('active', open);
                toggleBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
            }
            if (!open) clearSpotlight();
            if (persistDone) markTourDone();
        };

        if (toggleBtn) {
            toggleBtn.onclick = () => {
                const nextOpen = guide.hidden;
                setTourOpen(nextOpen, true);
            };
        }
        if (doneBtn) {
            doneBtn.onclick = () => setTourOpen(false, true);
        }
        const tourForm = dialog.querySelector('form');
        if (tourForm) {
            tourForm.addEventListener('submit', markTourDone, { once: true, signal });
        }
        dialog.addEventListener('close', markTourDone, { once: true, signal });
        if (autoBtn) {
            autoBtn.onclick = () => {
                const autoBrand = dialog.querySelector('#processAutoBrandBlur');
                if (autoBrand) {
                    autoBrand.checked = true;
                    autoBrand.dispatchEvent(new Event('change', { bubbles: true }));
                }
                const boostGpu = dialog.querySelector('#processBoostGpu');
                if (boostGpu) {
                    boostGpu.checked = true;
                    boostGpu.dispatchEvent(new Event('change', { bubbles: true }));
                }
                set('processPreviewSeconds', '');
                set('processAspectRatio', '');
                set('processOriginalVolume', 0.15);
                set('processVoiceVolume', 1);
                set('processTtsSpeed', 1);
                syncTargetLanguageVoices(targetLangSelect?.value || 'vi', { preferredVoice: 'Trúc Ly' });
                flowMode = 'quick';
                try {
                    localStorage.setItem('reupai:process-flow-mode', 'quick');
                    localStorage.setItem(TOUR_KEY, '1');
                } catch {}
                syncWizardUi();
                setTourOpen(false, true);
                const statusEl = dialog.querySelector('#processAutoBlurStatus');
                if (statusEl) {
                    statusEl.textContent = `AI đã tự cài đặt tối ưu: Giọng ${voiceSelect?.value || 'Trúc Ly'} · Tự làm mờ watermark · Boost GPU · Xử lý nhanh. Bạn chỉ cần bấm Bắt đầu xử lý!`;
                }
            };
        }

        guide.querySelectorAll('.process-tour-step[data-tour-target]').forEach((stepBtn) => {
            stepBtn.onclick = () => {
                clearSpotlight();
                guide.querySelectorAll('.process-tour-step.is-active').forEach((b) => b.classList.remove('is-active'));
                stepBtn.classList.add('is-active');
                if (stepBtn.dataset.tourTab) {
                    selectInspectorTab(stepBtn.dataset.tourTab);
                }
                const selectors = (stepBtn.dataset.tourTarget || '').split(',').map((s) => s.trim()).filter(Boolean);
                let firstTarget = null;
                selectors.forEach((sel) => {
                    const matched = dialog.querySelector(sel);
                    if (matched) {
                        matched.classList.add('reupai-tour-spotlight');
                        if (!firstTarget) firstTarget = matched;
                    }
                });
                if (firstTarget) {
                    firstTarget.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                    if (typeof firstTarget.focus === 'function' && (firstTarget.tagName === 'INPUT' || firstTarget.tagName === 'SELECT' || firstTarget.tagName === 'BUTTON')) {
                        firstTarget.focus({ preventScroll: true });
                    }
                }
                spotlightTimer = setTimeout(clearSpotlight, 2600);
            };
        });

        const isDone = readTourDone();
        // Auto-open only on the user's very first visit, and mark it seen right away
        // so closing via Esc/Cancel or submitting never causes it to keep popping up.
        setTourOpen(!isDone, !isDone);
    };
    bindProcessOnboardingTour();
    if (wizardPrev) {
        wizardPrev.onclick = () => {
            wizardStep = Math.max(1, wizardStep - 1);
            applyWizardStepFocus();
            syncWizardUi();
        };
    }
    if (wizardNext) {
        wizardNext.onclick = () => {
            wizardStep = Math.min(5, wizardStep + 1);
            applyWizardStepFocus();
            syncWizardUi();
        };
    }
    dialog.querySelectorAll('.process-wizard-step').forEach((btn) => {
        btn.onclick = () => {
            wizardStep = Number(btn.dataset.wizardStep) || 1;
            applyWizardStepFocus();
            syncWizardUi();
        };
    });
    applyWizardStepFocus();
    syncWizardUi();

    const bindVoicePreviewButton = (btn, preferredSelect) => {
        if (!btn) return;
        btn.onclick = () => {
            const pickedVoice = preferredSelect?.value || voiceSelect?.value || summaryVoiceSelect?.value || 'Trúc Ly';
            const speedInput = dialog.querySelector('#processTtsSpeed');
            const pickedSpeed = Number(speedInput?.value) || 1.0;
            playVoicePreview(pickedVoice, {
                button: btn,
                speed: pickedSpeed,
                onError: (msg) => window.alert?.(msg),
            });
        };
    };
    bindVoicePreviewButton(dialog.querySelector('#processVoicePreviewBtn'), voiceSelect);
    bindVoicePreviewButton(dialog.querySelector('#processSummaryVoicePreviewBtn'), summaryVoiceSelect);

    // Nghe thử nhạc nền Mood trong tab Âm thanh.
    const bgmPreviewBtn = dialog.querySelector('#processBgmPreviewBtn');
    if (bgmPreviewBtn) {
        let bgmAudio = null;
        bgmPreviewBtn.onclick = async () => {
            const mood = dialog.querySelector('#processBgmMood')?.value || '';
            if (!mood) { window.alert?.('Hãy chọn một Mood nhạc nền trước khi nghe thử.'); return; }
            if (bgmAudio) { bgmAudio.pause(); bgmAudio = null; }
            const originalLabel = bgmPreviewBtn.textContent;
            bgmPreviewBtn.disabled = true;
            bgmPreviewBtn.textContent = 'Đang tạo nhạc…';
            try {
                const response = await window.reupEngineClient.request('/api/bgm/preview', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ mood }),
                    signal,
                });
                if (!response.ok) throw new Error('Không tạo được nhạc nghe thử.');
                const url = URL.createObjectURL(await response.blob());
                bgmAudio = new window.Audio(url);
                bgmAudio.onended = () => URL.revokeObjectURL(url);
                await bgmAudio.play();
            } catch (error) {
                window.alert?.(error?.message || 'Không phát được nhạc nghe thử.');
            } finally {
                bgmPreviewBtn.disabled = false;
                bgmPreviewBtn.textContent = originalLabel;
            }
        };
        signal.addEventListener('abort', () => { bgmAudio?.pause(); }, { once: true });
    }

    // Lọc video nhiều sub / vùng mờ: AI làm sạch toàn bộ rồi mới xử lý như bình thường.
    const cleanBtn = dialog.querySelector('#processCleanVideoBtn');
    const cleanRestoreBtn = dialog.querySelector('#processCleanVideoRestoreBtn');
    const cleanDownloadBtn = dialog.querySelector('#processCleanVideoDownloadBtn');
    const cleanStatus = dialog.querySelector('#processCleanVideoStatus');
    const cleanProgress = dialog.querySelector('#processCleanVideoProgress');
    const cleanFill = dialog.querySelector('#processCleanVideoProgressFill');
    const cleanModeSelect = dialog.querySelector('#processCleanVideoMode');
    const cleanModelSelect = dialog.querySelector('#processCleanVideoModel');
    const cleanModelWrap = dialog.querySelector('#processCleanVideoModelWrap');
    const syncCleanModelVisibility = () => {
        if (cleanModelWrap && cleanModeSelect) {
            cleanModelWrap.hidden = cleanModeSelect.value !== 'inpaint';
        }
    };
    dialog._syncCleanVideoModelVisibility = syncCleanModelVisibility;
    cleanModeSelect?.addEventListener('change', syncCleanModelVisibility, { signal });
    syncCleanModelVisibility();
    if (cleanRestoreBtn) { cleanRestoreBtn.hidden = true; cleanRestoreBtn.disabled = false; }
    if (cleanDownloadBtn) { cleanDownloadBtn.hidden = true; cleanDownloadBtn.disabled = false; }
    if (cleanProgress) cleanProgress.hidden = true;
    if (cleanFill) cleanFill.style.width = '0%';
    if (cleanBtn) cleanBtn.disabled = false;
    if (cleanStatus) cleanStatus.textContent = 'Bấm “Tải video để xem trước” trước, sau đó bấm nút này để AI quét và xóa mọi vùng chữ trên toàn video.';
    if (cleanBtn) {
        const cleanChannel = () => card.querySelector('.channel')?.value || video.active_channel || 'default';
        const showCleanState = state => {
            if (!isCurrent()) return;
            const status = state?.status || 'idle';
            const pct = Math.max(0, Math.min(100, Number(state?.progress) || 0));
            if (cleanProgress) cleanProgress.hidden = status !== 'processing';
            if (cleanFill) cleanFill.style.width = `${pct}%`;
            if (cleanStatus) cleanStatus.textContent = state?.message || (status === 'completed' ? 'Video đã được làm sạch bằng AI.' : cleanStatus.textContent);
            cleanBtn.disabled = status === 'processing';
            const isCleanedDone = Boolean(state?.cleaned || (state?.has_raw_backup && state?.status === 'completed'));
            if (cleanRestoreBtn) cleanRestoreBtn.hidden = !isCleanedDone;
            if (cleanDownloadBtn) cleanDownloadBtn.hidden = !isCleanedDone;
        };
        const pollClean = async () => {
            for (let i = 0; i < 1800 && isCurrent(); i += 1) {
                let state;
                try {
                    state = await requestJson(`/api/video/clean-status/${encodeURIComponent(video.video_id)}?channel=${encodeURIComponent(cleanChannel())}`);
                } catch { state = null; }
                if (state) showCleanState(state);
                if (state && state.status !== 'processing') return state;
                await new Promise(resolve => setTimeout(resolve, 1500));
            }
            return null;
        };
        cleanBtn.onclick = async () => {
            if (!video.downloaded) {
                window.alert?.('Hãy bấm “Tải video để xem trước” trước khi làm sạch bằng AI.');
                return;
            }
            const selectedMode = cleanModeSelect?.value || 'inpaint';
            const selectedModel = cleanModelSelect?.value || 'lama';
            let cloudAuthToken = '';
            if (selectedMode === 'inpaint' && selectedModel === 'cloud_propainter') {
                try {
                    const { isSupabaseConfigured } = await import('../lib/supabase/config.js');
                    if (isSupabaseConfigured()) {
                        const { createClient } = await import('../lib/supabase/client.js');
                        const { data } = await createClient().auth.getSession();
                        cloudAuthToken = data?.session?.access_token || '';
                    }
                } catch {}
                if (!cloudAuthToken) {
                    if (cleanStatus) cleanStatus.textContent = 'Cần đăng nhập tài khoản ReupAI Pro để dùng ProPainter Cloud API.';
                    window.alert?.('Hãy đăng nhập tài khoản ReupAI Pro để dùng ProPainter Cloud API.');
                    return;
                }
            }
            cleanBtn.disabled = true;
            if (cleanStatus) cleanStatus.textContent = 'Đang khởi động AI quét toàn bộ video…';
            try {
                const payload = {
                    channel: cleanChannel(),
                    mode: selectedMode,
                    scope: dialog.querySelector('#processCleanVideoScope')?.value || 'all',
                    inpaint_model: selectedModel,
                    stroke_aware: true,
                    boost_level: Number(dialog.querySelector('#processBoostGpuLevel')?.value ?? 50),
                };
                if (cloudAuthToken) payload.cloud_auth_token = cloudAuthToken;
                const started = await requestJson(`/api/video/clean-all/${encodeURIComponent(video.video_id)}`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(payload),
                });
                showCleanState(started);
                const finalState = await pollClean();
                if (finalState?.status === 'completed') {
                    // Sub/vùng mờ đã được xóa sạch: không làm mờ chồng lần nữa.
                    const noSub = dialog.querySelector('#processSourceNoSub');
                    if (noSub && finalState.zones_count > 0) noSub.checked = true;
                    const brand = dialog.querySelector('#processAutoBrandBlur');
                    if (brand && finalState.zones_count > 0) brand.checked = false;
                    outputSummary.refresh?.();
                    dialog._scheduleSaveLastConfig?.();
                    const preview = dialog.querySelector('#processConfigPreview');
                    if (preview?.src) { const t = preview.currentTime; preview.load(); preview.currentTime = t; }
                } else if (finalState?.status === 'error') {
                    window.alert?.(finalState.error || 'AI chưa làm sạch được video.');
                }
            } catch (error) {
                if (cleanStatus) cleanStatus.textContent = error?.message || 'Không làm sạch được video.';
                window.alert?.(error?.message || 'Không làm sạch được video bằng AI.');
            } finally {
                if (isCurrent()) cleanBtn.disabled = false;
            }
        };
        if (cleanDownloadBtn) {
            cleanDownloadBtn.onclick = async () => {
                const dlPath = `/api/preview/source/${encodeURIComponent(video.video_id)}?channel=${encodeURIComponent(cleanChannel())}`;
                const fname = `${video.video_id}_clean_ai.mp4`;
                if (window.reupEngineClient?.downloadFile) {
                    cleanDownloadBtn.disabled = true;
                    try {
                        await window.reupEngineClient.downloadFile(dlPath, fname);
                        if (cleanStatus) cleanStatus.textContent = `Đã gửi video sạch (${fname}) tới trình duyệt để tải về (không chèn sub/dịch).`;
                    } catch (err) {
                        window.alert?.(err?.message || 'Không thể tải video sạch.');
                    } finally {
                        if (isCurrent()) cleanDownloadBtn.disabled = false;
                    }
                } else {
                    window.open(dlPath, '_blank', 'noopener');
                }
            };
        }
        if (cleanRestoreBtn) {
            cleanRestoreBtn.onclick = async () => {
                cleanRestoreBtn.disabled = true;
                try {
                    await requestJson(`/api/video/restore-raw/${encodeURIComponent(video.video_id)}`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ channel: cleanChannel() }),
                    });
                    const noSub = dialog.querySelector('#processSourceNoSub');
                    if (noSub) noSub.checked = false;
                    if (cleanStatus) cleanStatus.textContent = 'Đã khôi phục video gốc chưa làm sạch.';
                    cleanRestoreBtn.hidden = true;
                    if (cleanDownloadBtn) cleanDownloadBtn.hidden = true;
                    outputSummary.refresh?.();
                } catch (error) {
                    window.alert?.(error?.message || 'Không khôi phục được video gốc.');
                } finally {
                    cleanRestoreBtn.disabled = false;
                }
            };
        }
        if (video.downloaded) {
            requestJson(`/api/video/clean-status/${encodeURIComponent(video.video_id)}?channel=${encodeURIComponent(cleanChannel())}`)
                .then(state => {
                    if (!state) return;
                    if (state.status === 'processing') { showCleanState(state); void pollClean(); }
                    else if (state.cleaned) {
                        if (cleanRestoreBtn) cleanRestoreBtn.hidden = false;
                        if (cleanDownloadBtn) cleanDownloadBtn.hidden = false;
                        if (cleanStatus) cleanStatus.textContent = state.message || 'Video này đã được AI làm sạch trước đó. Bạn có thể tải video sạch ngay.';
                    } else if (state.has_checkpoint && cleanStatus) {
                        const resumeSec = Math.round(Number(state.checkpoint_resume_seconds || 0));
                        cleanStatus.textContent = resumeSec > 0
                            ? `Đã lưu checkpoint tới ${resumeSec} giây — bấm “Làm sạch tất cả bằng AI” để chạy tiếp không phải quét lại từ đầu.`
                            : 'Đã lưu checkpoint vùng chữ đã quét — bấm “Làm sạch tất cả bằng AI” để chạy tiếp.';
                    }
                })
                .catch(() => {});
        }
    }
    set('processAspectRatio', defaults.aspect_ratio || '');
    set('processMusicUrl', defaults.music_url || '');
    set('processMusicVolume', defaults.music_volume ?? 0.25);
    dialog.querySelector('#processSourceNoSub').checked = defaults.source_subtitle_mode === 'none';
    dialog.querySelector('#processAutoBrandBlur').checked = defaults.auto_brand_blur === true;
    const musicFileInput = dialog.querySelector('#processMusicFile');
    const musicUrlInput = dialog.querySelector('#processMusicUrl');
    const musicHint = dialog.querySelector('#processMusicHint');
    const syncMusicChoice = () => {
        const hasFile = !!musicFileInput?.files?.[0];
        const hasUrl = !!musicUrlInput?.value?.trim();
        if (musicHint) musicHint.textContent = hasFile
            ? `Dùng tệp: ${musicFileInput.files[0].name}.`
            : hasUrl
                ? 'Local Engine sẽ tải, kiểm tra audio và lưu cache theo link này.'
                : 'Không chọn nhạc: video giữ nguyên âm thanh hiện có.';
    };
    if (musicFileInput) {
        musicFileInput.value = '';
        musicFileInput.onchange = () => {
            if (musicFileInput.files?.[0] && musicUrlInput) musicUrlInput.value = '';
            syncMusicChoice();
        };
    }
    if (musicUrlInput) {
        musicUrlInput.oninput = () => {
            musicUrlInput.setCustomValidity('');
            if (musicUrlInput.value.trim() && musicFileInput) musicFileInput.value = '';
            syncMusicChoice();
        };
    }
    syncMusicChoice();
    set('processLogoSize', defaults.logo_size ?? '');
    set('processLogoWidth', defaults.logo_width ?? '');
    set('processLogoHeight', defaults.logo_height ?? '');
    set('processLogoX', defaults.logo_x ?? '');
    set('processLogoY', defaults.logo_y ?? '');
    ['x', 'y', 'width', 'height'].forEach(key => set(`processBlur${key[0].toUpperCase()}${key.slice(1)}`, defaults.blur_region?.[key] ?? ''));
    ['x', 'y', 'width', 'height'].forEach(key => set(`processCustomBlur${key[0].toUpperCase()}${key.slice(1)}`, defaults.custom_blur_region?.[key] ?? ''));

    const blurPreset = dialog.querySelector('#processBlurPreset');
    blurPreset.value = '';
    blurPreset.onchange = () => {
        const preset = blurPreset.value;
        dialog.querySelector('#processBlurPreset').dataset.manual = preset;
    };

    const intervalRoot = dialog.querySelector('#blurIntervals');
    intervalRoot.innerHTML = '';
    const addInterval = (item = {}) => {
        const row = document.createElement('div');
        row.className = 'blur-interval-row';
        row.innerHTML = `
            <label>Từ giây <input class="blur-start" type="number" min="0" step="0.1" value="${item.start ?? ''}" placeholder="1"></label>
            <label>Đến giây <input class="blur-end" type="number" min="0" step="0.1" value="${item.end ?? ''}" placeholder="12"></label>
            <button type="button" class="btn secondary remove-blur-interval" aria-label="Xóa khoảng mờ">${uiIcon('close', 15)}</button>
        `;
        row.querySelector('.remove-blur-interval').onclick = () => {
            row.remove();
            intervalRoot.dispatchEvent(new Event('change', { bubbles: true }));
        };
        intervalRoot.appendChild(row);
    };
    (defaults.blur_intervals || []).forEach(addInterval);
    dialog.querySelector('#addBlurInterval').onclick = () => addInterval();

    let logoAspectRatio = 1;
    const resolveVideoPixelSpace = () => {
        if (preview?.videoWidth > 0 && preview?.videoHeight > 0) {
            return { w: preview.videoWidth, h: preview.videoHeight, isExact: true };
        }
        return {
            w: sourceWidth > 0 ? sourceWidth : 1280,
            h: sourceHeight > 0 ? sourceHeight : 720,
            isExact: sourceWidth > 0 && sourceHeight > 0,
        };
    };

    const probeLogoRatioFromData = (dataUrl, { ensureReasonableSize = false } = {}) => {
        if (!dataUrl || typeof window.Image !== 'function') return;
        const img = new window.Image();
        img.onload = () => {
            if (!isCurrent()) return;
            if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                logoAspectRatio = img.naturalWidth / img.naturalHeight;
                const widthInput = dialog.querySelector('#processLogoWidth');
                const heightInput = dialog.querySelector('#processLogoHeight');
                const sizeInput = dialog.querySelector('#processLogoSize');
                const { w: vidW, h: vidH } = resolveVideoPixelSpace();
                const shortSide = Math.min(vidW, vidH);

                if (ensureReasonableSize) {
                    const maxAutoW = Math.max(72, Math.min(180, Math.round(shortSide * 0.14)));
                    const curW = Number(widthInput?.value || 0);
                    const curH = Number(heightInput?.value || 0);
                    const isEmpty = !curW && !curH;
                    const isOversized = curW > Math.round(vidW * 0.35) || curH > Math.round(vidH * 0.35);
                    if (isEmpty || isOversized) {
                        const targetW = logoAspectRatio >= 1
                            ? maxAutoW
                            : Math.max(48, Math.round(maxAutoW * logoAspectRatio));
                        const targetH = Math.max(24, Math.round(targetW / logoAspectRatio));
                        if (widthInput) widthInput.value = String(targetW);
                        if (heightInput) heightInput.value = String(targetH);
                        if (sizeInput) sizeInput.value = String(Math.max(targetW, targetH));
                    }
                } else if (widthInput && heightInput && !widthInput.value && heightInput.value) {
                    widthInput.value = String(Math.round(Number(heightInput.value) * logoAspectRatio));
                } else if (widthInput && heightInput && widthInput.value && !heightInput.value && logoShape?.value !== 'circle') {
                    heightInput.value = String(Math.round(Number(widthInput.value) / logoAspectRatio));
                }
                dialog._syncLogoOverlay?.();
            }
        };
        img.src = dataUrl;
    };

    const syncLogoSavedBadge = () => {
        const inlineBox = dialog.querySelector('#processLogoInlinePreview');
        const thumbImg = dialog.querySelector('#processLogoThumbImg');
        const badge = dialog.querySelector('#processLogoSavedBadge');
        const mode = dialog.querySelector('#processLogoMode')?.value || 'none';
        const hasImage = Boolean(dialog._logoData && mode === 'custom');
        if (inlineBox) inlineBox.hidden = !hasImage;
        if (thumbImg) {
            if (hasImage) thumbImg.src = dialog._logoData;
            else thumbImg.removeAttribute('src');
        }
        if (badge) {
            badge.textContent = dialog._logoFilename ? `Đã chọn: ${dialog._logoFilename}` : 'Đã chọn logo từ máy';
        }
    };

    const logoMode = dialog.querySelector('#processLogoMode');
    const logoShape = dialog.querySelector('#processLogoShape');
    const updateLogoFields = () => {
        const mode = logoMode.value;
        dialog.querySelector('#processLogoPathField').style.display = mode === 'custom' ? '' : 'none';
        dialog.querySelector('#processLogoFileField').style.display = mode === 'custom' ? '' : 'none';
        dialog.querySelector('#processLogoTextField').style.display = mode === 'text' ? '' : 'none';
        const shapeField = dialog.querySelector('#processLogoShapeField');
        if (shapeField) shapeField.style.display = (mode === 'custom' || mode === 'default') ? '' : 'none';
        syncLogoSavedBadge();
        dialog._syncLogoOverlay?.();
    };
    set('processLogoMode', defaults.logo_mode || 'none');
    if (logoShape) logoShape.value = defaults.logo_shape || 'rect';
    set('processLogoPath', defaults.logo_path || '');
    set('processLogoText', defaults.logo_text || '');
    logoMode.onchange = () => {
        if (logoMode.value && logoMode.value !== 'none') {
            logoSessionEnabled = true;
        }
        updateLogoFields();
    };
    if (logoShape) {
        logoShape.onchange = () => {
            dialog._syncLogoOverlay?.();
            syncSelectionFromFields?.();
        };
    }
    updateLogoFields();

    let previewFallbackTried = false;
    const resolvePreviewChannel = () => video.channel || video.channel_key || video.active_channel || card?.querySelector?.('.channel')?.value || 'default';
    const loadVideoPreviewSource = async ({ fallbackLibrary = false } = {}) => {
        const ch = resolvePreviewChannel();
        const apiPath = fallbackLibrary
            ? `/library/source/${encodeURIComponent(video.video_id)}?_ts=${Date.now()}`
            : `/api/preview/source/${encodeURIComponent(video.video_id)}?channel=${encodeURIComponent(ch)}&_ts=${Date.now()}`;
        const sourceUrl = await window.reupEngineClient.mediaUrl(apiPath, { refresh: true });
        if (!isCurrent()) return;
        preview.crossOrigin = 'anonymous';
        preview.src = sourceUrl;
        preview.load();
    };

    const downloadButton = dialog.querySelector('#processDownloadSource');
    downloadButton.disabled = false;
    downloadButton.innerHTML = `${uiIcon('download', 16)} Tải video để xem trước`;
    downloadButton.hidden = !!video.downloaded;
    downloadButton.onclick = async () => {
        downloadButton.disabled = true;
        downloadButton.textContent = 'Đang tải video...';
        previewFallbackTried = false;
        setPreviewState('downloading');
        try {
            await downloadVideo(video, card, { localOnly: true });
            if (!isCurrent()) return;
            video.downloaded = true;
            setPreviewState('loading');
            await loadVideoPreviewSource({ fallbackLibrary: false });
        } catch (error) {
            if (isCurrent()) {
                setPreviewState('error');
                empty.querySelector('strong').textContent = 'Chưa tải được bản xem trước';
                empty.querySelector('p').textContent = error?.message || 'Chưa tải được video. Hãy kiểm tra kết nối Local Engine rồi thử lại.';
            }
        } finally {
            if (isCurrent()) {
                downloadButton.disabled = false;
                downloadButton.innerHTML = `${uiIcon('download', 16)} Tải video để xem trước`;
            }
        }
    };

    const preview = dialog.querySelector('#processConfigPreview');
    const poster = dialog.querySelector('#processConfigPoster');
    const sourceCover = card.querySelector?.('img');
    poster.hidden = true;
    poster.removeAttribute('src');
    poster.onload = () => { if (isCurrent()) poster.hidden = false; };
    poster.onerror = () => { poster.hidden = true; };
    if (sourceCover?.complete && sourceCover.naturalWidth > 0 && sourceCover.currentSrc) {
        poster.src = sourceCover.currentSrc;
    }
    const empty = dialog.querySelector('#processConfigPreviewEmpty');
    const stage = dialog.querySelector('#processPreviewStage');
    const canvas = dialog.querySelector('#processPreviewCanvas');
    const blurOverlay = dialog.querySelector('#processBlurPreviewOverlay');
    const autoBlurButton = dialog.querySelector('#processAutoBlurPreview');
    autoBlurButton.disabled = false;
    const autoBlurStatus = dialog.querySelector('#processAutoBlurStatus');
    autoBlurStatus.textContent = '';
    const pickButtons = [...dialog.querySelectorAll('.process-pick-btn')];
    const pickerToggle = dialog.querySelector('#toggleProcessPicker');
    let pickMode = 'sub';
    let pickingEnabled = false;
    let dragStart = null;
    let selectedRect = null;
    let blurPreviewEnd = 0;
    let blurPreviewWasMuted = false;
    const syncPickButtons = () => pickButtons.forEach(button => {
        const selected = button.dataset.pickMode === pickMode;
        button.classList.toggle('active', selected);
        button.setAttribute('aria-pressed', String(selected));
    });
    const setPreviewState = state => {
        const ready = state === 'ready';
        dialog.dataset.previewState = state;
        pickButtons.forEach(button => { button.disabled = !ready; });
        const ocrPickButton = dialog.querySelector('#processOcrPickRegion');
        if (ocrPickButton) ocrPickButton.disabled = !ready;
        pickerToggle.disabled = !ready;
        autoBlurButton.disabled = !ready;
        downloadButton.hidden = ready || state === 'loading';
        const manualLoadButton = dialog.querySelector('#processOcrLoadPreview');
        if (manualLoadButton) {
            manualLoadButton.hidden = ready;
            manualLoadButton.disabled = state === 'downloading' || state === 'loading';
            manualLoadButton.textContent = state === 'downloading' ? 'Đang tải video…' : 'Tải video để bắt đầu';
        }
        empty.style.display = ready ? 'none' : '';
        empty.querySelector('strong').textContent = state === 'loading' ? 'Đang mở video…' : state === 'downloading' ? 'Đang tải video…' : 'Xem trước video';
        empty.querySelector('p').textContent = state === 'loading' || state === 'downloading'
            ? 'Bạn có thể tiếp tục điều chỉnh thiết lập bên dưới.'
            : 'Tải video để chọn vùng mờ và đặt logo chính xác.';
        dialog.querySelector('#processPickerHint').textContent = ready
            ? 'Chọn loại vùng rồi bật kéo chọn để chỉnh trực tiếp trên video.'
            : 'Công cụ chỉnh vùng sẽ sẵn sàng sau khi tải video.';
    };
    syncPickButtons();
    canvas.classList.remove('is-picking');
    canvas.style.pointerEvents = 'none';
    pickerToggle.setAttribute('aria-pressed', 'false');
    pickerToggle.classList.remove('active');
    pickerToggle.innerHTML = `${uiIcon('pointer', 16)} Kéo chọn vùng`;
    setPreviewState(video.downloaded ? 'loading' : 'empty');

    const positionBlurOverlay = () => {
        if (!blurOverlay || !preview.videoWidth || !selectedRect) return;
        const rect = preview.getBoundingClientRect();
        const stageRect = stage.getBoundingClientRect();
        blurOverlay.style.left = `${rect.left - stageRect.left + selectedRect.x / preview.videoWidth * rect.width}px`;
        blurOverlay.style.top = `${rect.top - stageRect.top + selectedRect.y / preview.videoHeight * rect.height}px`;
        blurOverlay.style.width = `${selectedRect.width / preview.videoWidth * rect.width}px`;
        blurOverlay.style.height = `${selectedRect.height / preview.videoHeight * rect.height}px`;
    };
    const stopBlurPreview = () => {
        const wasActive = blurPreviewEnd > 0 || !blurOverlay.hidden;
        if (blurPreviewEnd) preview.pause();
        blurPreviewEnd = 0;
        if (wasActive) preview.muted = blurPreviewWasMuted;
        blurOverlay.hidden = true;
        canvas.style.visibility = '';
        drawSelection();
    };
    dialog.onclose = () => {
        if (dialog.open) return;
        lifetime.abort();
        dialog._assistantRequestSeq = (dialog._assistantRequestSeq || 0) + 1;
        stopBlurPreview();
        preview.pause();
        preview.removeAttribute('src');
        preview.load();
    };

    const showcaseEl = dialog.querySelector('#processConfigShowcase');
    const expandStageBtn = dialog.querySelector('#processExpandStageBtn');
    const collapseStageBtn = dialog.querySelector('#processCollapseStageBtn');
    const expandedLogoBar = dialog.querySelector('#processExpandedLogoBar');
    const stageMetricBadge = dialog.querySelector('#processStageMetricBadge');
    const stageLogoOverlay = dialog.querySelector('#processStageLogoOverlay');
    const stageLogoImg = dialog.querySelector('#processStageLogoImg');
    const stageLogoTextPreview = dialog.querySelector('#processStageLogoTextPreview');
    const stageLogoDims = dialog.querySelector('#processStageLogoDims');
    const stageLogoHandle = dialog.querySelector('#processStageLogoHandle');
    const quickLogoScaleInput = dialog.querySelector('#processQuickLogoScale');
    const quickLogoScaleText = dialog.querySelector('#processQuickLogoScaleText');
    const quickLogoKeepRect = dialog.querySelector('#processQuickLogoKeepRect');

    const computeLogoLayoutPixels = (vidW, vidH) => {
        const readNum = id => {
            const raw = dialog.querySelector(`#${id}`)?.value ?? '';
            if (raw === '') return null;
            const n = Number(raw);
            return Number.isFinite(n) ? n : null;
        };
        const clampNum = (v, min, max) => Math.max(min, Math.min(max, v));
        const mode = logoMode.value || 'none';
        const shape = logoShape?.value || 'rect';
        const shortSide = Math.min(vidW, vidH);
        const aspect = mode === 'custom' && logoAspectRatio > 0 ? logoAspectRatio : 1;
        const sizeIn = readNum('processLogoSize');
        const wIn = readNum('processLogoWidth');
        const hIn = readNum('processLogoHeight');
        let w;
        let h;

        if (mode === 'text') {
            const textStr = (dialog.querySelector('#processLogoText')?.value || '').trim() || 'Logo';
            const fontPx = Math.max(18, Math.round((sizeIn || 96) * 0.28));
            w = Math.round(clampNum(textStr.length * fontPx * 0.62 + 24, 60, vidW));
            h = Math.round(clampNum(fontPx + 18, 28, vidH));
        } else if (shape === 'circle') {
            const circleSize = Math.round(clampNum(
                sizeIn || (wIn && hIn ? Math.min(wIn, hIn) : 0) || clampNum(shortSide * 0.10, 72, 140),
                20,
                shortSide,
            ));
            w = circleSize;
            h = circleSize;
        } else {
            if (wIn && hIn) {
                if (mode === 'custom' && dialog._logoData) {
                    const scale = Math.min(wIn / aspect, hIn);
                    w = Math.max(1, Math.round(scale * aspect));
                    h = Math.max(1, Math.round(scale));
                } else {
                    w = Math.max(1, Math.round(wIn));
                    h = Math.max(1, Math.round(hIn));
                }
            } else if (wIn) {
                w = Math.max(1, Math.round(wIn));
                h = Math.max(1, Math.round(w / aspect));
            } else if (sizeIn) {
                if (aspect >= 1) {
                    w = Math.max(1, Math.round(sizeIn));
                    h = Math.max(1, Math.round(sizeIn / aspect));
                } else {
                    h = Math.max(1, Math.round(sizeIn));
                    w = Math.max(1, Math.round(sizeIn * aspect));
                }
            } else {
                const defaultCap = Math.min(180, Math.max(76, Math.round(vidW * 0.24)));
                w = Math.round(clampNum(shortSide * (aspect > 1.25 ? 0.15 : 0.12), 72, defaultCap));
                h = Math.max(1, Math.round(w / aspect));
            }
            if (w > vidW) {
                const s = vidW / w;
                w = Math.round(vidW);
                h = Math.max(1, Math.round(h * s));
            }
            if (h > vidH) {
                const s = vidH / h;
                h = Math.round(vidH);
                w = Math.max(1, Math.round(w * s));
            }
        }

        const xIn = readNum('processLogoX');
        const yIn = readNum('processLogoY');
        const x = Math.round(clampNum(xIn !== null ? xIn : vidW * 0.025, 0, Math.max(0, vidW - w)));
        const y = Math.round(clampNum(yIn !== null ? yIn : vidH * 0.025, 0, Math.max(0, vidH - h)));
        return { x, y, width: w, height: h, shape };
    };

    const syncStageMetricsReadout = (vidW, vidH, layout) => {
        if (!stageMetricBadge) return;
        const videoText = vidW > 0 && vidH > 0 ? `Video thật: ${vidW}×${vidH}` : 'Xem trước video';
        if (layout) {
            stageMetricBadge.textContent = `${videoText} · Logo: ${layout.width}×${layout.height} px (X:${layout.x}, Y:${layout.y}) · ${layout.shape === 'circle' ? 'Tròn' : 'Vuông/Chữ nhật'}`;
        } else {
            stageMetricBadge.textContent = videoText;
        }
    };

    const syncLogoOverlay = () => {
        if (!stageLogoOverlay) return;
        const mode = logoMode.value || 'none';
        const textValue = (dialog.querySelector('#processLogoText')?.value || '').trim();
        const ready = dialog.dataset.previewState === 'ready' && preview.videoWidth > 0 && preview.videoHeight > 0;
        const posterReady = !ready && poster && !poster.hidden && poster.naturalWidth > 0;
        const hasLogoContent = (mode === 'custom' && Boolean(dialog._logoData))
            || (mode === 'text' && Boolean(textValue))
            || mode === 'default';
        const shouldShow = (ready || posterReady) && hasLogoContent;
        stageLogoOverlay.hidden = !shouldShow;

        const { w: vidW, h: vidH } = resolveVideoPixelSpace();
        if (!shouldShow) {
            syncStageMetricsReadout(preview.videoWidth || sourceWidth, preview.videoHeight || sourceHeight, null);
            return;
        }

        const targetEl = ready ? preview : poster;
        const rect = targetEl.getBoundingClientRect();
        const stageRect = stage.getBoundingClientRect();
        if (!rect.width || !rect.height) return;

        const layout = computeLogoLayoutPixels(vidW, vidH);
        stageLogoOverlay.dataset.shape = mode === 'text' ? 'rect' : layout.shape;
        stageLogoOverlay.style.left = `${rect.left - stageRect.left + (layout.x / vidW) * rect.width}px`;
        stageLogoOverlay.style.top = `${rect.top - stageRect.top + (layout.y / vidH) * rect.height}px`;
        stageLogoOverlay.style.width = `${Math.max(18, (layout.width / vidW) * rect.width)}px`;
        stageLogoOverlay.style.height = `${Math.max(18, (layout.height / vidH) * rect.height)}px`;
        stageLogoOverlay.style.pointerEvents = (pickingEnabled && pickMode !== 'logo') ? 'none' : 'auto';

        if (stageLogoDims) {
            stageLogoDims.textContent = `${layout.width}×${layout.height} px`;
        }
        syncStageMetricsReadout(vidW, vidH, layout);

        if (quickLogoScaleInput && quickLogoScaleText) {
            const pct = Math.max(3, Math.min(35, Math.round((layout.width / Math.max(1, Math.min(vidW, vidH))) * 100)));
            quickLogoScaleInput.value = String(pct);
            quickLogoScaleText.textContent = `${pct}%`;
        }
        if (quickLogoKeepRect && logoShape) {
            quickLogoKeepRect.checked = logoShape.value !== 'circle';
        }

        if (stageLogoImg && stageLogoTextPreview) {
            if (mode === 'custom' && dialog._logoData) {
                stageLogoImg.hidden = false;
                if (stageLogoImg.src !== dialog._logoData) stageLogoImg.src = dialog._logoData;
                stageLogoTextPreview.hidden = true;
            } else {
                stageLogoImg.hidden = true;
                stageLogoTextPreview.hidden = false;
                stageLogoTextPreview.textContent = mode === 'text' ? textValue : 'LOGO';
                const displayScale = rect.width / vidW;
                stageLogoTextPreview.style.fontSize = `${Math.max(11, Math.round(Math.max(18, (Number(dialog.querySelector('#processLogoSize')?.value) || 96) * 0.28) * displayScale))}px`;
            }
        }
        if (stageLogoHandle) {
            stageLogoHandle.hidden = mode === 'text';
        }
    };
    dialog._syncLogoOverlay = syncLogoOverlay;

    const fitExpandedPreviewSize = () => {
        if (!showcaseEl || !preview) return;
        const expanded = showcaseEl.classList.contains('is-stage-expanded');
        if (!expanded || !preview.videoWidth || !preview.videoHeight) {
            preview.style.width = '';
            preview.style.height = '';
            return;
        }
        const wrap = dialog.querySelector('#processConfigPreviewWrap');
        if (!wrap) return;
        const availW = Math.max(240, wrap.clientWidth - 16);
        const availH = Math.max(180, wrap.clientHeight - 16);
        const scale = Math.min(availW / preview.videoWidth, availH / preview.videoHeight);
        if (Number.isFinite(scale) && scale > 0) {
            preview.style.width = `${Math.max(1, Math.floor(preview.videoWidth * scale))}px`;
            preview.style.height = `${Math.max(1, Math.floor(preview.videoHeight * scale))}px`;
        }
    };

    const setStageExpanded = (expanded) => {
        if (!showcaseEl) return;
        const next = Boolean(expanded);
        showcaseEl.classList.toggle('is-stage-expanded', next);
        if (expandedLogoBar) expandedLogoBar.hidden = !next;
        if (!next && preview) {
            preview.style.width = '';
            preview.style.height = '';
        }
        if (expandStageBtn) {
            expandStageBtn.innerHTML = next
                ? `${uiIcon('expand', 14)}<span>Thu nhỏ khung</span>`
                : `${uiIcon('expand', 14)}<span>Phóng to chỉnh kích thước thật</span>`;
        }
        window.requestAnimationFrame(() => {
            if (isCurrent()) {
                fitExpandedPreviewSize();
                drawSelection();
                syncLogoOverlay();
            }
        });
    };
    setStageExpanded(false);

    window.addEventListener('resize', () => {
        if (!isCurrent() || !showcaseEl?.classList.contains('is-stage-expanded')) return;
        fitExpandedPreviewSize();
        drawSelection();
        syncLogoOverlay();
    }, { signal });

    if (expandStageBtn) {
        expandStageBtn.onclick = () => {
            setStageExpanded(!showcaseEl?.classList.contains('is-stage-expanded'));
        };
    }
    if (collapseStageBtn) {
        collapseStageBtn.onclick = () => setStageExpanded(false);
    }
    if (quickLogoKeepRect && logoShape) {
        quickLogoKeepRect.onchange = () => {
            logoShape.value = quickLogoKeepRect.checked ? 'rect' : 'circle';
            logoShape.dispatchEvent(new Event('change', { bubbles: true }));
        };
    }
    if (quickLogoScaleInput) {
        quickLogoScaleInput.oninput = () => {
            const pct = Math.max(3, Math.min(35, Number(quickLogoScaleInput.value || 12)));
            if (quickLogoScaleText) quickLogoScaleText.textContent = `${pct}%`;
            const { w: vidW, h: vidH } = resolveVideoPixelSpace();
            const shortSide = Math.min(vidW, vidH);
            const shape = logoShape?.value || 'rect';
            const mode = logoMode.value || 'none';
            const aspect = mode === 'custom' && logoAspectRatio > 0 ? logoAspectRatio : 1;
            const lw = Math.max(24, Math.round((shortSide * pct) / 100));
            const lh = shape === 'circle' ? lw : Math.max(16, Math.round(lw / aspect));
            set('processLogoWidth', lw);
            set('processLogoHeight', lh);
            set('processLogoSize', shape === 'circle' ? lw : Math.max(lw, lh));
            syncLogoOverlay();
            if (pickMode === 'logo') syncSelectionFromFields();
        };
    }
    dialog.querySelectorAll('[data-logo-corner]').forEach(btn => {
        btn.onclick = () => {
            const { w: vidW, h: vidH } = resolveVideoPixelSpace();
            const layout = computeLogoLayoutPixels(vidW, vidH);
            const marginX = Math.max(12, Math.round(vidW * 0.02));
            const marginY = Math.max(12, Math.round(vidH * 0.02));
            const corner = btn.dataset.logoCorner;
            const nx = (corner === 'tr' || corner === 'br') ? Math.max(0, vidW - layout.width - marginX) : marginX;
            const ny = (corner === 'bl' || corner === 'br') ? Math.max(0, vidH - layout.height - marginY) : marginY;
            set('processLogoX', nx);
            set('processLogoY', ny);
            syncLogoOverlay();
            if (pickMode === 'logo') syncSelectionFromFields();
            dialog._presetMarkDirty?.(dialog.querySelector('#processLogoX'));
        };
    });

    if (stageLogoOverlay) {
        let logoDragState = null;
        stageLogoOverlay.onpointerdown = event => {
            if (!preview.videoWidth || !preview.videoHeight || (pickingEnabled && pickMode !== 'logo')) return;
            event.preventDefault();
            event.stopPropagation();
            const rect = preview.getBoundingClientRect();
            const layout = computeLogoLayoutPixels(preview.videoWidth, preview.videoHeight);
            logoDragState = {
                type: event.target === stageLogoHandle ? 'resize' : 'move',
                startX: event.clientX,
                startY: event.clientY,
                initX: layout.x,
                initY: layout.y,
                initW: layout.width,
                initH: layout.height,
                scaleX: preview.videoWidth / Math.max(1, rect.width),
                scaleY: preview.videoHeight / Math.max(1, rect.height),
            };
            stageLogoOverlay.setPointerCapture(event.pointerId);
        };
        stageLogoOverlay.onpointermove = event => {
            if (!logoDragState || !preview.videoWidth) return;
            const dx = (event.clientX - logoDragState.startX) * logoDragState.scaleX;
            const dy = (event.clientY - logoDragState.startY) * logoDragState.scaleY;
            const shape = logoShape?.value || 'rect';
            const mode = logoMode.value || 'none';
            const aspect = (mode === 'custom' && logoAspectRatio > 0) ? logoAspectRatio : (logoDragState.initW / Math.max(1, logoDragState.initH));
            if (logoDragState.type === 'move') {
                const nx = Math.round(Math.max(0, Math.min(preview.videoWidth - logoDragState.initW, logoDragState.initX + dx)));
                const ny = Math.round(Math.max(0, Math.min(preview.videoHeight - logoDragState.initH, logoDragState.initY + dy)));
                set('processLogoX', nx);
                set('processLogoY', ny);
            } else {
                const maxW = Math.max(24, preview.videoWidth - logoDragState.initX);
                const maxH = Math.max(24, preview.videoHeight - logoDragState.initY);
                let nw = Math.round(Math.max(24, Math.min(maxW, logoDragState.initW + dx)));
                let nh = shape === 'circle' ? nw : Math.max(16, Math.round(nw / aspect));
                if (nh > maxH) {
                    nh = Math.round(maxH);
                    nw = shape === 'circle' ? nh : Math.max(16, Math.round(nh * aspect));
                }
                set('processLogoWidth', nw);
                set('processLogoHeight', nh);
                set('processLogoSize', shape === 'circle' ? nw : Math.max(nw, nh));
            }
            syncLogoOverlay();
            if (pickMode === 'logo') syncSelectionFromFields();
        };
        const endLogoDrag = event => {
            if (!logoDragState) return;
            logoDragState = null;
            dialog._presetMarkDirty?.(dialog.querySelector('#processLogoX'));
            try { stageLogoOverlay.releasePointerCapture(event.pointerId); } catch {}
        };
        stageLogoOverlay.onpointerup = endLogoDrag;
        stageLogoOverlay.onpointercancel = endLogoDrag;
    }

    ['processLogoWidth', 'processLogoHeight', 'processLogoSize', 'processLogoX', 'processLogoY', 'processLogoText'].forEach(id => {
        dialog.querySelector(`#${id}`)?.addEventListener('input', syncLogoOverlay, { signal });
    });

    const syncSelectionFromFields = () => {
        const value = id => dialog.querySelector(`#${id}`)?.value || '';
        const prefix = pickMode === 'logo'
            ? 'processLogo'
            : pickMode === 'custom'
                ? 'processCustomBlur'
                : pickMode === 'sub_novoice'
                    ? 'processSecondarySub'
                    : 'processBlur';
        const read = suffix => Number(value(`${prefix}${suffix}`));
        if (pickMode === 'logo') {
            if (preview.videoWidth > 0 && preview.videoHeight > 0 && (value('processLogoWidth') || value('processLogoSize'))) {
                const layout = computeLogoLayoutPixels(preview.videoWidth, preview.videoHeight);
                selectedRect = { x: layout.x, y: layout.y, width: layout.width, height: layout.height };
            } else {
                selectedRect = null;
            }
            drawSelection();
            return;
        }
        const values = ['X', 'Y', 'Width', 'Height'].map(read);
        if (values.every(Number.isFinite) && values[2] > 0 && values[3] > 0) {
            selectedRect = {
                x: Math.max(0, values[0]),
                y: Math.max(0, values[1]),
                width: Math.max(0, values[2]),
                height: Math.max(0, values[3]),
            };
        } else {
            selectedRect = null;
        }
        drawSelection();
    };

    const drawLabeledRegion = (context, regionRect, strokeColor, fillColor, labelText) => {
        if (!regionRect || regionRect.width <= 0 || regionRect.height <= 0) return;
        const lineW = Math.max(2.5, canvas.width / 420);
        context.save();
        context.fillStyle = fillColor;
        context.strokeStyle = strokeColor;
        context.lineWidth = lineW;
        context.fillRect(regionRect.x, regionRect.y, regionRect.width, regionRect.height);
        context.strokeRect(regionRect.x, regionRect.y, regionRect.width, regionRect.height);

        if (labelText) {
            const fontPx = Math.max(13, Math.round(canvas.width / 54));
            context.font = `600 ${fontPx}px system-ui, -apple-system, sans-serif`;
            const padX = Math.round(fontPx * 0.55);
            const boxH = Math.round(fontPx * 1.48);
            const textW = Math.ceil(context.measureText(labelText).width);
            const boxW = textW + padX * 2;
            const lx = Math.max(0, Math.min(canvas.width - boxW, regionRect.x));
            const ly = regionRect.y >= boxH + 4 ? regionRect.y - boxH - 4 : Math.min(canvas.height - boxH, regionRect.y + 4);
            context.fillStyle = strokeColor;
            context.fillRect(lx, ly, boxW, boxH);
            context.fillStyle = '#ffffff';
            context.textBaseline = 'middle';
            context.fillText(labelText, lx + padX, ly + boxH / 2);
        }
        context.restore();
    };

    const readBoxFromPrefix = (prefix) => {
        const vals = ['X', 'Y', 'Width', 'Height'].map(s => Number(dialog.querySelector(`#${prefix}${s}`)?.value || ''));
        if (vals.every(Number.isFinite) && vals[2] > 0 && vals[3] > 0) {
            return { x: Math.max(0, vals[0]), y: Math.max(0, vals[1]), width: vals[2], height: vals[3] };
        }
        return null;
    };

    const drawSelection = () => {
        if (!canvas || !preview.videoWidth || !preview.videoHeight) return;
        const rect = preview.getBoundingClientRect();
        const stageRect = stage.getBoundingClientRect();
        canvas.width = preview.videoWidth;
        canvas.height = preview.videoHeight;
        // Video dọc thường bị giới hạn chiều cao và được căn giữa trong stage.
        // Canvas phải trùng đúng rect của video, nếu không tọa độ kéo sẽ bị
        // co nhỏ hoặc lệch sang trái/phải trước khi gửi sang pipeline.
        canvas.style.left = `${rect.left - stageRect.left}px`;
        canvas.style.top = `${rect.top - stageRect.top}px`;
        canvas.style.right = 'auto';
        canvas.style.bottom = 'auto';
        canvas.style.width = `${rect.width}px`;
        canvas.style.height = `${rect.height}px`;
        const context = canvas.getContext('2d');
        context.clearRect(0, 0, canvas.width, canvas.height);
        if (!blurOverlay.hidden) positionBlurOverlay();
        syncLogoOverlay();

        const mainSubBox = pickMode === 'sub' && selectedRect ? selectedRect : readBoxFromPrefix('processBlur');
        const secSubBox = pickMode === 'sub_novoice' && selectedRect ? selectedRect : readBoxFromPrefix('processSecondarySub');
        const customBox = pickMode === 'custom' && selectedRect ? selectedRect : readBoxFromPrefix('processCustomBlur');

        drawLabeledRegion(context, mainSubBox, '#ef4444', 'rgba(239,68,68,.18)', 'Chữ chính (Phụ đề)');
        drawLabeledRegion(context, secSubBox, '#38bdf8', 'rgba(56,189,248,.20)', 'Chữ phụ (Không Voice)');
        drawLabeledRegion(context, customBox, '#fbbf24', 'rgba(251,191,36,.18)', 'Vùng mờ');

        if (selectedRect && (pickMode === 'logo' || pickMode === 'ocr')) {
            const label = pickMode === 'logo' ? 'Logo' : 'Vùng OCR';
            const color = pickMode === 'logo' ? '#9b91ff' : '#2dd4bf';
            const fill = pickMode === 'logo' ? 'rgba(124,108,255,.20)' : 'rgba(45,212,191,.20)';
            drawLabeledRegion(context, selectedRect, color, fill, label);
        }

        // Draw crisp move/resize handles on the currently active box when picking is enabled
        if (pickingEnabled) {
            const activeBox = pickMode === 'sub'
                ? mainSubBox
                : pickMode === 'sub_novoice'
                    ? secSubBox
                    : pickMode === 'custom'
                        ? customBox
                        : selectedRect;
            if (activeBox && activeBox.width > 8 && activeBox.height > 8) {
                const hs = Math.max(8, Math.round(Math.min(canvas.width, canvas.height) * 0.014));
                const pts = pickMode === 'sub'
                    ? [
                        [activeBox.x + activeBox.width / 2, activeBox.y],
                        [activeBox.x + activeBox.width / 2, activeBox.y + activeBox.height],
                    ]
                    : [
                        [activeBox.x, activeBox.y],
                        [activeBox.x + activeBox.width, activeBox.y],
                        [activeBox.x, activeBox.y + activeBox.height],
                        [activeBox.x + activeBox.width, activeBox.y + activeBox.height],
                    ];
                context.save();
                context.fillStyle = '#ffffff';
                context.strokeStyle = '#ef4444';
                context.lineWidth = Math.max(2, Math.round(hs * 0.22));
                pts.forEach(([px, py]) => {
                    context.fillRect(px - hs / 2, py - hs / 2, hs, hs);
                    context.strokeRect(px - hs / 2, py - hs / 2, hs, hs);
                });
                context.restore();
            }
        }
    };

    // CSS layout changes do not fire the video's intrinsic-size resize event.
    // Keep selection coordinates aligned when the inspector or viewport resizes.
    let resizeFrame = 0;
    const scheduleSelectionResize = () => {
        if (!isCurrent() || dialog.dataset.previewState !== 'ready' || resizeFrame) return;
        resizeFrame = window.requestAnimationFrame(() => {
            resizeFrame = 0;
            if (isCurrent() && dialog.dataset.previewState === 'ready') drawSelection();
        });
    };
    if (!signal.aborted) {
        const resizeObserver = typeof window.ResizeObserver === 'function'
            ? new window.ResizeObserver(scheduleSelectionResize)
            : null;
        if (resizeObserver) {
            resizeObserver.observe(preview);
            resizeObserver.observe(stage);
        } else {
            window.addEventListener('resize', scheduleSelectionResize, { signal });
        }
        signal.addEventListener('abort', () => {
            resizeObserver?.disconnect();
            if (resizeFrame) window.cancelAnimationFrame(resizeFrame);
            resizeFrame = 0;
        }, { once: true });
    }

    const updateSelectionFields = rect => {
        if (!rect) return;
        if (pickMode === 'logo') {
            const shape = logoShape?.value || 'rect';
            const mode = logoMode.value || 'none';
            let lw = Math.round(rect.width);
            let lh = Math.round(rect.height);
            if (shape === 'circle') {
                const s = Math.round(Math.min(rect.width, rect.height));
                lw = s;
                lh = s;
            } else if (mode === 'custom' && dialog._logoData && logoAspectRatio > 0) {
                const scale = Math.min(rect.width / logoAspectRatio, rect.height);
                lw = Math.max(1, Math.round(scale * logoAspectRatio));
                lh = Math.max(1, Math.round(scale));
            }
            set('processLogoWidth', lw);
            set('processLogoHeight', lh);
            set('processLogoSize', shape === 'circle' ? lw : Math.max(lw, lh));
            set('processLogoX', Math.round(rect.x));
            set('processLogoY', Math.round(rect.y));
            syncLogoOverlay();
        } else if (pickMode === 'custom') {
            set('processCustomBlurX', Math.round(rect.x));
            set('processCustomBlurY', Math.round(rect.y));
            set('processCustomBlurWidth', Math.round(rect.width));
            set('processCustomBlurHeight', Math.round(rect.height));
        } else if (pickMode === 'sub_novoice') {
            set('processSecondarySubX', Math.round(rect.x));
            set('processSecondarySubY', Math.round(rect.y));
            set('processSecondarySubWidth', Math.round(rect.width));
            set('processSecondarySubHeight', Math.round(rect.height));
            secondarySubRows = [];
            renderSecondarySubPreview();
        } else if (pickMode === 'ocr') {
            selectedRect = { ...rect };
            dialog._ocrRegion = { ...rect };
        } else {
            rect = { ...rect, x: 0, width: preview.videoWidth || rect.width };
            selectedRect = rect;
            set('processBlurX', 0);
            set('processBlurY', Math.round(rect.y));
            set('processBlurWidth', Math.round(rect.width));
            set('processBlurHeight', Math.round(rect.height));
            set('processBlurPreset', '');
        }
        const dirtyField = pickMode === 'logo' ? '#processLogoX' : pickMode === 'custom' ? '#processCustomBlurX' : '#processBlurY';
        dialog._presetMarkDirty?.(dialog.querySelector(dirtyField));
    };

    pickButtons.forEach(button => {
        button.onclick = () => {
            stopBlurPreview();
            pickMode = button.dataset.pickMode || 'blur';
            // Vùng logo là một lựa chọn chủ động: chỉ lúc đó mới bật logo
            // mặc định cho job này. Các job không chọn logo vẫn không chèn gì.
            if (
                pickMode === 'logo'
                && logoMode.value === 'none'
            ) {
                logoMode.value = dialog._logoData ? 'custom' : 'default';
                logoMode.dispatchEvent(new Event('change'));
            }
            syncPickButtons();
            syncSelectionFromFields();
        };
    });

    const setPickingEnabled = enabled => {
        if (enabled) stopBlurPreview();
        pickingEnabled = !!enabled && dialog.dataset.previewState === 'ready';
        if (canvas) {
            canvas.classList.toggle('is-picking', pickingEnabled);
            canvas.style.pointerEvents = pickingEnabled ? 'auto' : 'none';
        }
        syncLogoOverlay();
        if (pickerToggle) {
            pickerToggle.setAttribute('aria-pressed', pickingEnabled ? 'true' : 'false');
            pickerToggle.classList.toggle('active', pickingEnabled);
            pickerToggle.innerHTML = `${uiIcon('pointer', 16)} ${pickingEnabled ? 'Xong chọn vùng' : 'Kéo chọn vùng'}`;
        }
        const hint = dialog.querySelector('#processPickerHint');
        if (hint) hint.textContent = pickingEnabled
            ? 'Kéo trên video để chọn vùng. Bấm “Xong chọn vùng” để tiếp tục xem.'
            : dialog.dataset.previewState === 'ready'
                ? 'Chọn loại vùng rồi bật kéo chọn để chỉnh trực tiếp trên video.'
                : 'Công cụ chỉnh vùng sẽ sẵn sàng sau khi tải video.';
    };
    if (pickerToggle) pickerToggle.onclick = () => setPickingEnabled(!pickingEnabled);

    const ocrPickButton = dialog.querySelector('#processOcrPickRegion');
    const ocrStatus = dialog.querySelector('#processOcrManualStatus');
    if (ocrStatus) ocrStatus.textContent = '';
    if (ocrPickButton) ocrPickButton.onclick = () => {
        if (dialog.dataset.previewState !== 'ready') {
            if (ocrStatus) ocrStatus.textContent = 'Tải video về máy trước để chọn vùng phụ đề.';
            downloadButton.click();
            return;
        }
        stopBlurPreview();
        pickMode = 'ocr';
        syncPickButtons();
        setPickingEnabled(true);
        if (ocrStatus) ocrStatus.textContent = 'Kéo khung quanh phụ đề trên video, rồi bấm “Bắt đầu xử lý” để quét và duyệt câu.';
    };

    if (stage && canvas) {
        let dragAction = null; // 'create' | 'move' | 'n' | 's' | 'w' | 'e' | 'nw' | 'ne' | 'sw' | 'se'
        let dragOriginRect = null;

        const getActiveEditableBox = () => {
            if (pickMode === 'sub') return selectedRect || readBoxFromPrefix('processBlur');
            if (pickMode === 'sub_novoice') return selectedRect || readBoxFromPrefix('processSecondarySub');
            if (pickMode === 'custom') return selectedRect || readBoxFromPrefix('processCustomBlur');
            return selectedRect;
        };

        const hitTestBox = (pt, box, tolX, tolY) => {
            if (!box || box.width < 8 || box.height < 8) return null;
            const left = box.x;
            const right = box.x + box.width;
            const top = box.y;
            const bottom = box.y + box.height;
            const nearTop = Math.abs(pt.y - top) <= tolY && pt.x >= left - tolX && pt.x <= right + tolX;
            const nearBottom = Math.abs(pt.y - bottom) <= tolY && pt.x >= left - tolX && pt.x <= right + tolX;
            if (pickMode === 'sub') {
                if (nearTop) return 'n';
                if (nearBottom) return 's';
                if (pt.y >= top && pt.y <= bottom && pt.x >= left && pt.x <= right) return 'move';
                return null;
            }
            const nearLeft = Math.abs(pt.x - left) <= tolX && pt.y >= top - tolY && pt.y <= bottom + tolY;
            const nearRight = Math.abs(pt.x - right) <= tolX && pt.y >= top - tolY && pt.y <= bottom + tolY;
            if (nearTop && nearLeft) return 'nw';
            if (nearTop && nearRight) return 'ne';
            if (nearBottom && nearLeft) return 'sw';
            if (nearBottom && nearRight) return 'se';
            if (nearTop) return 'n';
            if (nearBottom) return 's';
            if (nearLeft) return 'w';
            if (nearRight) return 'e';
            if (pt.x >= left && pt.x <= right && pt.y >= top && pt.y <= bottom) return 'move';
            return null;
        };

        const cursorForAction = action => {
            if (action === 'move') return 'move';
            if (action === 'n' || action === 's') return 'ns-resize';
            if (action === 'w' || action === 'e') return 'ew-resize';
            if (action === 'nw' || action === 'se') return 'nwse-resize';
            if (action === 'ne' || action === 'sw') return 'nesw-resize';
            return 'crosshair';
        };

        canvas.onpointerdown = event => {
            if (!pickingEnabled || !preview.videoWidth) return;
            const bounds = canvas.getBoundingClientRect();
            const scaleX = preview.videoWidth / bounds.width;
            const scaleY = preview.videoHeight / bounds.height;
            const pt = {
                x: Math.max(0, Math.min(preview.videoWidth, (event.clientX - bounds.left) * scaleX)),
                y: Math.max(0, Math.min(preview.videoHeight, (event.clientY - bounds.top) * scaleY)),
            };
            dragStart = pt;
            const activeBox = getActiveEditableBox();
            const hit = hitTestBox(pt, activeBox, 14 * scaleX, 14 * scaleY);
            if (hit && activeBox) {
                dragAction = hit;
                dragOriginRect = { ...activeBox };
                selectedRect = { ...activeBox };
            } else {
                dragAction = 'create';
                dragOriginRect = null;
            }
            canvas.setPointerCapture(event.pointerId);
        };
        canvas.onpointermove = event => {
            if (!pickingEnabled || !preview.videoWidth) return;
            const bounds = canvas.getBoundingClientRect();
            const scaleX = preview.videoWidth / bounds.width;
            const scaleY = preview.videoHeight / bounds.height;
            const current = {
                x: Math.max(0, Math.min(preview.videoWidth, (event.clientX - bounds.left) * scaleX)),
                y: Math.max(0, Math.min(preview.videoHeight, (event.clientY - bounds.top) * scaleY)),
            };
            if (!dragStart) {
                const hit = hitTestBox(current, getActiveEditableBox(), 14 * scaleX, 14 * scaleY);
                canvas.style.cursor = cursorForAction(hit);
                return;
            }
            const vw = preview.videoWidth;
            const vh = preview.videoHeight;
            const minSize = 18;
            if (dragAction === 'move' && dragOriginRect) {
                const dx = current.x - dragStart.x;
                const dy = current.y - dragStart.y;
                const nextX = pickMode === 'sub' ? 0 : Math.max(0, Math.min(vw - dragOriginRect.width, dragOriginRect.x + dx));
                const nextY = Math.max(0, Math.min(vh - dragOriginRect.height, dragOriginRect.y + dy));
                selectedRect = {
                    x: nextX,
                    y: nextY,
                    width: pickMode === 'sub' ? vw : dragOriginRect.width,
                    height: dragOriginRect.height,
                };
            } else if (dragAction && dragAction !== 'create' && dragOriginRect) {
                let left = dragOriginRect.x;
                let top = dragOriginRect.y;
                let right = dragOriginRect.x + dragOriginRect.width;
                let bottom = dragOriginRect.y + dragOriginRect.height;
                if (dragAction.includes('n')) top = Math.max(0, Math.min(bottom - minSize, current.y));
                if (dragAction.includes('s')) bottom = Math.min(vh, Math.max(top + minSize, current.y));
                if (dragAction.includes('w') && pickMode !== 'sub') left = Math.max(0, Math.min(right - minSize, current.x));
                if (dragAction.includes('e') && pickMode !== 'sub') right = Math.min(vw, Math.max(left + minSize, current.x));
                selectedRect = {
                    x: pickMode === 'sub' ? 0 : left,
                    y: top,
                    width: pickMode === 'sub' ? vw : (right - left),
                    height: bottom - top,
                };
            } else {
                selectedRect = {
                    x: pickMode === 'sub' ? 0 : Math.max(0, Math.min(dragStart.x, current.x)),
                    y: Math.max(0, Math.min(dragStart.y, current.y)),
                    width: pickMode === 'sub' ? vw : Math.abs(current.x - dragStart.x),
                    height: Math.abs(current.y - dragStart.y),
                };
            }
            drawSelection();
        };
        canvas.onpointerup = event => {
            if (!pickingEnabled || !dragStart) return;
            dragStart = null;
            dragAction = null;
            dragOriginRect = null;
            if (selectedRect && selectedRect.width > 4 && selectedRect.height > 4) {
                updateSelectionFields(selectedRect);
                if (pickMode === 'ocr' && ocrStatus) ocrStatus.textContent = 'Đã chọn vùng. Bấm “Bắt đầu xử lý” để nhận diện và mở bước duyệt phụ đề.';
            }
            try { canvas.releasePointerCapture(event.pointerId); } catch {}
        };
    }

    const ocrLines = reviewDialog?.querySelector('#processTranscriptReviewLines');
    const reviewStatus = reviewDialog?.querySelector('#processTranscriptReviewStatus');
    const reviewConfirm = reviewDialog?.querySelector('#processTranscriptReviewConfirm');
    const reviewSkip = reviewDialog?.querySelector('#processTranscriptReviewSkip');
    const reviewPause = reviewDialog?.querySelector('#processTranscriptReviewPause');
    const reviewFootnote = reviewDialog?.querySelector('.process-transcript-review-footnote');
    if (reviewConfirm) reviewConfirm.hidden = true;
    if (reviewPause) reviewPause.hidden = false;
    if (reviewFootnote) reviewFootnote.textContent = 'Tự tiếp tục xuất khi dịch xong. Bạn có thể tạm dừng để chỉnh bản dịch.';
    const pauseReviewForEditing = () => {
        reviewPaused = true;
        if (reviewPause) reviewPause.hidden = true;
        if (reviewConfirm) reviewConfirm.hidden = false;
        if (reviewFootnote) reviewFootnote.textContent = 'Đã tạm dừng tự xuất. Sửa câu hoặc thời gian, rồi bấm “Tiếp tục xuất”.';
    };
    if (reviewPause) reviewPause.onclick = pauseReviewForEditing;
    const maybeAutoContinueReview = () => {
        if (autoContinueScheduled || reviewPaused || !translationReady || translatingReview || submitting || !isCurrent() || !reviewDialog?.open) return;
        autoContinueScheduled = true;
        // Leave the current form submission before requesting the next one.
        window.setTimeout(() => {
            autoContinueScheduled = false;
            if (!reviewPaused && translationReady && !submitting && isCurrent() && reviewDialog?.open) reviewConfirm.onclick?.();
        }, 0);
    };
    const reviewPreviewLoading = reviewDialog?.querySelector('#processTranscriptPreviewLoading');
    const reviewPreviewRetry = reviewDialog?.querySelector('#processTranscriptPreviewRetry');
    const translationRetry = reviewDialog?.querySelector('#processTranscriptTranslationRetry');
    if (translationRetry) translationRetry.hidden = true;
    const reviewEngineUpdate = reviewDialog?.querySelector('#processTranscriptEngineUpdate');
    if (reviewEngineUpdate) reviewEngineUpdate.hidden = true;
    const reviewStages = [
        reviewDialog?.querySelector('#processTranscriptStepRecognize'),
        reviewDialog?.querySelector('#processTranscriptStepReview'),
        reviewDialog?.querySelector('#processTranscriptStepExport'),
    ];
    const reviewProgressFill = reviewDialog?.querySelector('#processTranscriptProgressFill');
    const setReviewProgress = (index, percent) => {
        const stage = reviewStages[index];
        const label = stage?.querySelector('small');
        const value = Math.max(0, Math.min(100, Math.round(Number(percent) || 0)));
        if (label) label.textContent = `${value}%`;
        if (index === 0 && reviewProgressFill) {
            reviewProgressFill.style.width = `${value}%`;
            reviewDialog?.querySelector('.process-transcript-progress')?.setAttribute('aria-valuenow', String(value));
        }
    };
    const setReviewStage = currentIndex => reviewStages.forEach((stage, index) => {
        if (!stage) return;
        stage.classList.toggle('is-complete', index < currentIndex);
        stage.classList.toggle('is-current', index === currentIndex);
        stage.classList.toggle('is-error', currentIndex < 0 && index === 0);
        if (index === currentIndex) stage.setAttribute('aria-current', 'step');
        else stage.removeAttribute('aria-current');
        if (index < currentIndex) setReviewProgress(index, 100);
    });
    if (reviewPreview) {
        reviewPreview.crossOrigin = 'anonymous';
        reviewPreview.onloadeddata = () => {
            if (reviewPreviewLoading) reviewPreviewLoading.hidden = true;
            if (reviewPreviewRetry) reviewPreviewRetry.hidden = true;
        };
        reviewPreview.onerror = () => {
            if (reviewPreviewLoading) {
                reviewPreviewLoading.hidden = false;
                reviewPreviewLoading.textContent = 'Chưa mở được video xem trước. Bấm thử tải lại để kết nối lại với file trên máy.';
            }
            if (reviewPreviewRetry) reviewPreviewRetry.hidden = false;
        };
    }
    const currentTranscriptSignature = () => JSON.stringify({
        model: dialog.querySelector('#processTranslationModel')?.value || 'gemini-3.1-flash-lite',
        source: transcriptSource?.value || 'audio',
        language: transcriptSource?.value === 'video_subtitles'
            ? dialog.querySelector('#processOcrLanguage')?.value || 'auto'
            : dialog.querySelector('#processSourceLanguage')?.value || 'auto',
        region: selectedRect ? [selectedRect.x, selectedRect.y, selectedRect.width, selectedRect.height].map(value => Math.round(value)) : null,
        fps: Number(dialog.querySelector('#processOcrFps')?.value || 2),
        confidence: Number(dialog.querySelector('#processOcrConfidence')?.value || .45),
    });
    const syncReviewPreview = async (refresh = false) => {
        let source;
        try {
            source = await window.reupEngineClient.mediaUrl(`/api/preview/source/${encodeURIComponent(video.video_id)}?channel=${encodeURIComponent(video.channel || 'default')}`, { refresh });
        } catch { reviewPreview?.onerror?.(); return; }
        if (!isCurrent()) return;
        if (reviewPreview && source && reviewPreview.dataset.sourceUrl !== source) {
            reviewPreview.dataset.sourceUrl = source;
            if (reviewPreviewLoading) {
                reviewPreviewLoading.hidden = false;
                reviewPreviewLoading.textContent = 'Đang mở video xem trước…';
            }
            reviewPreview.src = source;
            reviewPreview.load();
        }
    };
    if (reviewPreviewRetry) reviewPreviewRetry.onclick = () => { void syncReviewPreview(true); };
    if (reviewPreview) {
        reviewPreview.addEventListener('loadedmetadata', () => {
            const pending = Number(reviewPreview.dataset.seekTo);
            if (Number.isFinite(pending)) {
                try { reviewPreview.currentTime = Math.max(0, pending); } catch {}
                delete reviewPreview.dataset.seekTo;
            }
        }, { signal });
    }
    const ocrErrorMessage = error => {
        const detail = String(error?.message || '').trim();
        if (error?.status === 404 && /^not found$/i.test(detail)) {
            return 'Local Engine đang dùng chưa hỗ trợ mục này. Hãy thoát hẳn Local Engine, cập nhật bản mới rồi mở lại.';
        }
        if (error?.status === 422) {
            return `Local Engine không thể hoàn tất yêu cầu quét${detail && !/^Local Engine HTTP 422$/i.test(detail) ? `: ${detail}` : '. Kiểm tra video đã tải về và ngôn ngữ nguồn, sau đó thử lại.'}`;
        }
        if (error?.name === 'AbortError') return 'Đã dừng thao tác quét.';
        return detail || 'Không hoàn tất được thao tác OCR.';
    };
    const renderManualOcrRows = (emptyMessage = '') => {
        const lines = manualOcrRows.map((line, index) => line ? { line, index } : null).filter(Boolean);
        if (!lines.length) {
            const empty = document.createElement('tr'); empty.className = 'process-ocr-empty';
            const cell = document.createElement('td'); cell.colSpan = 4; cell.textContent = emptyMessage || (transcriptSource?.value === 'video_subtitles'
                ? 'Chưa có phụ đề. Khoanh vùng trên video rồi bắt đầu xử lý để nhận diện.'
                : 'Chưa có lời thoại. Bắt đầu xử lý để nhận diện bằng Whisper.');
            empty.append(cell); ocrLines.replaceChildren(empty);
            const tableWrap = reviewDialog?.querySelector('.process-ocr-table-wrap');
            if (tableWrap) tableWrap.scrollTop = 0;
            return;
        }
        ocrLines.replaceChildren(...lines.map(({ line, index }, visibleIndex) => {
            const row = document.createElement('tr'); row.className = 'process-ocr-line'; row.dataset.index = String(index); row.dataset.id = String(line.id);
            const seekToLine = () => {
                const start = Number(row.querySelector('.ocr-line-start')?.value);
                if (reviewPreview && Number.isFinite(start)) {
                    if (reviewPreview.readyState >= 1) {
                        try { reviewPreview.currentTime = Math.max(0, start); } catch {}
                    } else {
                        reviewPreview.dataset.seekTo = String(Math.max(0, start));
                    }
                }
            };
            const number = document.createElement('td'); number.className = 'process-ocr-row-number'; number.textContent = String(visibleIndex + 1);
            const timing = document.createElement('td'); timing.className = 'process-ocr-line-timing';
            const timeFields = document.createElement('div'); timeFields.className = 'process-ocr-line-time-fields';
            const startInput = document.createElement('input'); startInput.className = 'ocr-line-start'; startInput.type = 'number'; startInput.min = '0'; startInput.step = '0.01'; startInput.value = Number(line.start).toFixed(2); startInput.setAttribute('aria-label', 'Thời gian bắt đầu, giây');
            const endInput = document.createElement('input'); endInput.className = 'ocr-line-end'; endInput.type = 'number'; endInput.min = '0'; endInput.step = '0.01'; endInput.value = Number(line.end).toFixed(2); endInput.setAttribute('aria-label', 'Thời gian kết thúc, giây');
            startInput.addEventListener('focus', seekToLine);
            startInput.oninput = () => { line.start = Number(startInput.value); pauseReviewForEditing(); };
            endInput.oninput = () => { line.end = Number(endInput.value); pauseReviewForEditing(); };
            row.addEventListener('click', event => {
                if (!event.target.closest('input, textarea, button')) seekToLine();
            });
            timeFields.append(startInput, endInput); timing.append(timeFields);
            const sourceCell = document.createElement('td');
            const sourceInput = document.createElement('textarea'); sourceInput.className = 'ocr-line-translation'; sourceInput.rows = 2;
            sourceInput.value = String(line.translated_text ?? ''); sourceInput.readOnly = line.translated_text == null;
            sourceInput.setAttribute('aria-label', 'Bản dịch tiếng Việt'); sourceInput.placeholder = 'Đang chờ dịch sang tiếng Việt…';
            sourceInput.oninput = () => { line.translated_text = sourceInput.value; pauseReviewForEditing(); };
            const original = document.createElement('details'); original.className = 'process-transcript-original';
            const originalLabel = document.createElement('summary'); originalLabel.textContent = 'Câu gốc';
            const originalText = document.createElement('p'); originalText.textContent = line.text || '';
            original.append(originalLabel, originalText); sourceCell.append(sourceInput, original);
            const actions = document.createElement('td'); actions.className = 'process-ocr-line-actions';
            const remove = document.createElement('button'); remove.type = 'button'; remove.textContent = '×'; remove.title = 'Xóa câu phụ đề'; remove.setAttribute('aria-label', 'Xóa câu phụ đề');
            remove.onclick = () => { pauseReviewForEditing(); deletedTranscriptIds.add(String(line.id)); manualOcrRows[index] = null; renderManualOcrRows(); };
            actions.append(remove); row.append(number, timing, sourceCell, actions);
            return row;
        }));
        const tableWrap = reviewDialog?.querySelector('.process-ocr-table-wrap');
        if (tableWrap && !renderManualOcrRows.followTail) tableWrap.scrollTop = 0;
        if (tableWrap) renderManualOcrRows.followTail = false;
    };
    const mergeLiveTranscriptLines = incoming => {
        if (!Array.isArray(incoming) || !incoming.length) return;
        const tableWrap = reviewDialog?.querySelector('.process-ocr-table-wrap');
        const followTail = !tableWrap || tableWrap.scrollHeight - tableWrap.scrollTop - tableWrap.clientHeight < 90;
        const previousLines = new Map(manualOcrRows.filter(Boolean).map(line => [String(line.id), line]));
        for (const row of ocrLines?.querySelectorAll('.process-ocr-line') || []) {
            const line = previousLines.get(String(row.dataset.id));
            if (!line) continue;
            line.start = Number(row.querySelector('.ocr-line-start')?.value ?? line.start);
            line.end = Number(row.querySelector('.ocr-line-end')?.value ?? line.end);
            const edited = row.querySelector('.ocr-line-translation');
            if (edited && !edited.readOnly) line.translated_text = edited.value;
        }
        const merged = [...manualOcrRows];
        let added = false;
        incoming.forEach((line, index) => {
            const id = Number(line.id ?? index + 1);
            if (deletedTranscriptIds.has(String(id))) return;
            const previous = previousLines.get(String(id));
            if (!previous) added = true;
            merged[id - 1] = { ...line, ...previous, id };
        });
        if (!added) return;
        manualOcrRows = merged;
        renderManualOcrRows.followTail = followTail;
        renderManualOcrRows();
        if (followTail && tableWrap) tableWrap.scrollTop = tableWrap.scrollHeight;
    };
    const translateReviewRows = async () => {
        if (translatingReview || !recognitionComplete) return;
        translatingReview = true;
        translationReady = false;
        reviewConfirm.disabled = true;
        if (translationRetry) translationRetry.hidden = true;
        setReviewStage(1);
        try {
            const lines = manualOcrRows.filter(Boolean);
            const pending = lines.filter(line => line.translated_text == null);
            const sourceLanguage = transcriptSource?.value === 'video_subtitles'
                ? dialog.querySelector('#processOcrLanguage')?.value || 'auto'
                : dialog.querySelector('#processSourceLanguage')?.value || 'auto';
            const targetLanguage = dialog.querySelector('#processTargetLanguage')?.value || 'vi';
            const targetLanguageLabel = dialog.querySelector('#processTargetLanguage')?.selectedOptions?.[0]?.textContent?.replace(/\s*\(Mặc định\)\s*/gi, '').trim() || 'Tiếng Việt';
            const translationTone = dialog.querySelector('#processTranslationTone')?.value || 'faithful';
            const glossaryText = dialog.querySelector('#processGlossary')?.value || '';
            const videoTitleText = String(video?.title || '').trim();
            for (let offset = 0; offset < pending.length; offset += 6) {
                if (!isCurrent() || skipReviewRequested) return;
                const batch = pending.slice(offset, offset + 6);
                const done = lines.filter(line => line.translated_text != null).length;
                const prevCtx = lines
                    .filter(line => line.translated_text != null && Number(line.id) < Number(batch[0]?.id || 0))
                    .slice(-4)
                    .map(line => `${line.id}: ${line.translated_text}`)
                    .join('\n');
                const lastBatchId = Number(batch[batch.length - 1]?.id || 0);
                const nextCtx = lines
                    .filter(line => Number(line.id) > lastBatchId)
                    .slice(0, 4)
                    .map(line => `${line.id}: ${line.text}`)
                    .join('\n');
                reviewStatus.textContent = `Đang dịch sang ${targetLanguageLabel} · ${done}/${lines.length} câu. Bạn có thể sửa các câu đã dịch.`;
                setReviewProgress(1, done / lines.length * 100);
                const result = (sourceLanguage !== 'auto' && sourceLanguage === targetLanguage)
                    ? { translations: batch.map(line => ({ id: line.id, text: line.text })) }
                    : await requestJson('/api/preview/subtitle-translation', {
                        method: 'POST', timeoutMs: 180000, headers: { 'Content-Type': 'application/json' },
                        signal: previewAbortController?.signal,
                        body: JSON.stringify({
                            source_language: sourceLanguage,
                            target_language: targetLanguage,
                            translation_model: dialog.querySelector('#processTranslationModel')?.value || 'gemini-3.6-flash',
                            translation_tone: translationTone,
                            video_title: videoTitleText,
                            glossary: glossaryText,
                            previous_context: prevCtx,
                            next_context: nextCtx,
                            lines: batch.map(line => ({ id: line.id, text: line.text })),
                        }),
                    });
                if (!isCurrent() || skipReviewRequested) return;
                const translated = new Map((result.translations || []).map(item => [String(item.id), {
                    text: String(item.text || '').trim(),
                    suspect_asr: Boolean(item.suspect_asr),
                }]));
                for (const line of batch) {
                    const entry = translated.get(String(line.id));
                    if (!entry?.text) throw new Error('Có câu chưa dịch được. Bấm “Thử dịch lại” để hoàn tất các câu còn lại.');
                    line.translated_text = entry.text;
                    line.suspect_asr = entry.suspect_asr;
                    const input = ocrLines.querySelector(`.process-ocr-line[data-id="${line.id}"] .ocr-line-translation`);
                    if (input) {
                        input.value = entry.text;
                        input.readOnly = false;
                        if (entry.suspect_asr) {
                            input.style.borderColor = '#f59e0b';
                            input.title = 'AI nghi ngờ Whisper nghe nhầm câu gốc và đã tự sửa theo ngữ cảnh — bạn có thể kiểm tra lại.';
                        }
                    }
                }
            }
            if (skipReviewRequested) return;
            setReviewProgress(1, 100);
            translationReady = true;
            reviewStatus.textContent = reviewPaused
                ? `${lines.length} câu đã dịch sang tiếng Việt. Sửa nếu cần, rồi bấm “Tiếp tục xuất”.`
                : `${lines.length} câu đã dịch sang tiếng Việt. Đang tiếp tục xuất thành phẩm…`;
            reviewConfirm.disabled = false;
        } catch (error) {
            if (!isCurrent() || skipReviewRequested) return;
            reviewStatus.textContent = `Chưa dịch xong: ${ocrErrorMessage(error)}`;
            if (translationRetry) translationRetry.hidden = false;
        } finally { translatingReview = false; if (!skipReviewRequested) maybeAutoContinueReview(); }
    };
    if (translationRetry) translationRetry.onclick = () => { void translateReviewRows(); };
    if (reviewDialog) {
        reviewDialog.oncancel = pauseReviewForEditing;
        reviewDialog.querySelector('#processTranscriptReviewClose').onclick = () => { pauseReviewForEditing(); reviewDialog.close(); };
        reviewSkip.onclick = () => {
            reviewPaused = false;
            if (reviewPause) reviewPause.hidden = false;
            if (reviewConfirm) reviewConfirm.hidden = true;
            if (translationReady) {
                reviewConfirm.onclick?.();
                return;
            }
            skipReviewRequested = true;
            if (previewAbortController) {
                try { previewAbortController.abort(); } catch {}
            }
            if (statusTimer) window.clearInterval(statusTimer);
            transcriptConfirmed = true;
            if (!recognitionComplete) {
                manualOcrRows = [];
            }
            submitting = false;
            reviewDialog.close();
            window.setTimeout(() => {
                if (isCurrent()) {
                    configForm.requestSubmit();
                }
            }, 0);
        };
        reviewConfirm.onclick = () => {
            const validRows = [...ocrLines.querySelectorAll('.process-ocr-line')].filter(row => {
                const start = Number(row.querySelector('.ocr-line-start')?.value);
                const end = Number(row.querySelector('.ocr-line-end')?.value);
                const text = row.querySelector('.ocr-line-translation')?.value.trim();
                return text && Number.isFinite(start) && Number.isFinite(end) && end > start;
            });
            if (!validRows.length || validRows.length !== manualOcrRows.filter(Boolean).length) {
                pauseReviewForEditing();
                reviewStatus.textContent = 'Mỗi câu cần có bản dịch tiếng Việt và thời gian kết thúc lớn hơn thời gian bắt đầu.';
                return;
            }
            if (!window.reupEngineClient.health?.capabilities?.reviewed_translations) {
                pauseReviewForEditing();
                reviewStatus.textContent = 'Cần cập nhật Local Engine 0.2.51 trở lên để xuất đúng bản dịch bạn đã sửa. Bản dịch vẫn được giữ ở đây.';
                if (reviewEngineUpdate) reviewEngineUpdate.hidden = false;
                return;
            }
            setReviewProgress(1, 100); setReviewProgress(2, 0);
            transcriptConfirmed = true;
            reviewDialog.close();
            configForm.requestSubmit();
        };
    }
    preview.onerror = () => {
        if (!isCurrent()) return;
        if (video.downloaded && !previewFallbackTried) {
            previewFallbackTried = true;
            loadVideoPreviewSource({ fallbackLibrary: true }).catch(() => {
                if (!isCurrent()) return;
                setPreviewState('error');
                preview.style.display = 'none';
                canvas.style.display = 'none';
                stage.dataset.aspect = '';
                empty.querySelector('strong').textContent = 'Không phát được video xem trước';
                empty.querySelector('p').textContent = 'Tệp video đã tải về máy nhưng trình duyệt không giải mã được codec xem trước. Bạn vẫn có thể bấm Bắt đầu xử lý trực tiếp.';
                dialog.querySelector('#processConfigStatus').textContent = 'Đã tải (không phát xem trước)';
            });
            return;
        }
        setPreviewState('error');
        preview.style.display = 'none';
        canvas.style.display = 'none';
        stage.dataset.aspect = '';
        if (video.downloaded) {
            empty.querySelector('strong').textContent = 'Không phát được video xem trước';
            empty.querySelector('p').textContent = 'Tệp video đã tải về máy nhưng trình duyệt không giải mã được codec xem trước. Bạn vẫn có thể bấm Bắt đầu xử lý trực tiếp.';
        }
        dialog.querySelector('#processConfigStatus').textContent = 'Chưa có bản xem trước';
    };
    preview.onloadedmetadata = () => {
        if (!isCurrent()) return;
        if (!preview.videoWidth || !preview.videoHeight) { preview.onerror(); return; }
        setPreviewState('ready');
        video.downloaded = true;
        downloadButton.hidden = true;
        const ratio = preview.videoWidth / Math.max(1, preview.videoHeight);
        stage.dataset.aspect = ratio > 1.12 ? 'landscape' : ratio < .89 ? 'portrait' : 'square';
        preview.style.display = 'block';
        canvas.style.display = 'block';
        empty.style.display = 'none';
        dialog.querySelector('#processConfigStatus').textContent = 'Sẵn sàng xem trước';
        dialog.querySelector('#processConfigDuration').textContent = formatDuration(preview.duration) || dialog.querySelector('#processConfigDuration').textContent;
        dialog.querySelector('#processConfigResolution').textContent = `${preview.videoWidth} × ${preview.videoHeight}`;
        dialog.querySelector('#processConfigRatio').textContent = formatVideoRatio({ width: preview.videoWidth, height: preview.videoHeight }) || 'Chưa rõ';
        fitExpandedPreviewSize();
        drawSelection();
        dialog._renderSubtitleStylePreview?.();
    };
    preview.onresize = drawSelection;
    preview.ontimeupdate = () => {
        if (blurPreviewEnd && preview.currentTime >= blurPreviewEnd) {
            stopBlurPreview();
            autoBlurStatus.textContent = 'Đã xem thử 8 giây. Dải mờ chạy hết chiều ngang video; bạn có thể chỉnh chiều cao và vị trí bên dưới.';
        }
    };
    autoBlurButton.onclick = async () => {
        if (!preview.videoWidth || !video.downloaded) {
            autoBlurStatus.textContent = 'Hãy tải video về máy trước khi AI dò vùng mờ.';
            return;
        }
        autoBlurButton.disabled = true;
        autoBlurStatus.textContent = 'AI đang tìm vị trí phụ đề gốc trên video…';
        try {
            const channel = encodeURIComponent(video.channel || 'default');
            const result = await requestJson(
                `/api/preview/subtitle-region/${encodeURIComponent(video.video_id)}?channel=${channel}`,
                { timeoutMs: 180000 },
            );
            if (!isCurrent() || !dialog.open) return;
            const detected = result.blur || {};
            const scaleY = preview.videoHeight / Math.max(1, Number(result.video?.height || preview.videoHeight));
            selectedRect = {
                x: 0,
                y: Math.round(Number(detected.y || 0) * scaleY),
                width: preview.videoWidth,
                height: Math.max(1, Math.round(Number(detected.height || 0) * scaleY)),
            };
            pickMode = 'sub';
            syncPickButtons();
            updateSelectionFields(selectedRect);
            dialog.querySelector('#processSourceNoSub').checked = false;
            outputSummary.refresh();
            setPickingEnabled(false);
            const length = 8;
            const start = Math.max(0, Math.min(Math.max(0, preview.duration - length), Number(result.preview_time_seconds || 0) - 1));
            preview.currentTime = start;
            blurPreviewEnd = Math.min(preview.duration, start + length);
            blurPreviewWasMuted = preview.muted;
            preview.muted = true;
            blurOverlay.hidden = false;
            canvas.style.visibility = 'hidden';
            positionBlurOverlay();
            autoBlurStatus.textContent = 'Đang xem thử mô phỏng dải mờ trên video trong 8 giây…';
            await preview.play();
        } catch (error) {
            if (!isCurrent()) return;
            stopBlurPreview();
            autoBlurStatus.textContent = error?.status === 404
                ? 'Cần cập nhật Local Engine để dùng chức năng xem thử vùng mờ AI.'
                : (error?.message || 'Chưa xem thử được. Bạn có thể tự kéo vùng mờ trên video.');
        } finally {
            if (isCurrent()) autoBlurButton.disabled = false;
        }
    };
    preview.crossOrigin = 'anonymous';
    if (video.downloaded) {
        window.reupEngineClient.mediaUrl(`/api/preview/source/${encodeURIComponent(video.video_id)}?channel=${encodeURIComponent(video.channel || 'default')}`)
            .then(url => { if (isCurrent()) preview.src = url; })
            .catch(() => { if (isCurrent()) preview.onerror(); });
    }

    dialog.querySelector('#resetProcessConfig').onclick = () => {
        dialog.dataset.presetApplying = '1';
        try {
            manualOcrRows = [];
            recognitionComplete = false;
            translationReady = false;
            reviewPaused = false;
            if (reviewPause) reviewPause.hidden = false;
            if (reviewConfirm) reviewConfirm.hidden = true;
            if (reviewFootnote) reviewFootnote.textContent = 'Tự tiếp tục xuất khi dịch xong. Bạn có thể tạm dừng để chỉnh bản dịch.';
            transcriptConfirmed = false;
            transcriptSignature = '';
            if (reviewConfirm) reviewConfirm.disabled = true;
            if (reviewStatus) reviewStatus.textContent = 'Đang nhận diện lời thoại…';
            renderManualOcrRows();
            set('processPreviewSeconds', '');
            set('processFontSize', '');
            set('processSourceLanguage', 'auto');
            set('processTargetLanguage', 'vi');
            set('processTranslationModel', 'gemini-3.6-flash');
            set('processTranslationTone', 'faithful');
            set('processTranscriptSource', 'audio');
            set('processOutputFormat', 'video');
            set('processSrtLanguageMode', defaults.srt_language_mode || 'bilingual');
            set('processOcrLanguage', 'auto');
            set('processOcrFps', 2);
            set('processOcrConfidence', 0.45);
            set('processOcrParallelism', 2);
            set('processOcrSimilarity', 0.82);
            applyBoostLevel(50, { syncStorage: true, syncOcr: true });
            dialog.querySelector('#processOcrMergeSimilar').checked = true;
            syncOcrOptions();
            set('processSubtitleStyle', 'minimal');
            set('processSubtitleBoxColor', '');
            set('processSubtitleYPct', '');
            set('processSubtitleAnimation', 'none');
            set('processSubtitleHighlightColor', '#facc15');
            if (kwHighlightEl) kwHighlightEl.checked = false;
            if (bilingualBurnEl) bilingualBurnEl.checked = false;
            set('processOriginalVolume', defaultOrigVolume);
            set('processVoiceVolume', 1);
            set('processTtsSpeed', 1.00);
            syncTargetLanguageVoices('vi', { preferredVoice: 'Trúc Ly' });
            if (audioDuckingEl) audioDuckingEl.checked = true;
            set('processDuckingLevel', 0.65);
            set('processVoiceEnhance', 'none');
            if (voiceLoudnormEl) voiceLoudnormEl.checked = false;
            set('processVoicePitch', 0);
            if (dubbingSyncEl) dubbingSyncEl.checked = true;
            set('processTtsPronunciationDict', '');
            if (autoCharVisionEl) autoCharVisionEl.checked = false;
            syncDuckingUi();
            set('processAspectRatio', '');
            set('processMusicUrl', '');
            set('processMusicVolume', 0.25);
            dialog.querySelector('#processMusicFile').value = '';
            syncMusicChoice();
            dialog.querySelector('#processAutoBrandBlur').checked = false;
            dialog.querySelector('#processSourceNoSub').checked = false;
            if (dialog.querySelector('#processAntiReuse')) dialog.querySelector('#processAntiReuse').checked = false;
            if (dialog.querySelector('#processAntiReuseMirror')) dialog.querySelector('#processAntiReuseMirror').checked = false;
            if (dialog.querySelector('#processAntiReuseColor')) dialog.querySelector('#processAntiReuseColor').checked = false;
            if (dialog.querySelector('#processVocalSeparation')) dialog.querySelector('#processVocalSeparation').checked = false;
            if (dialog.querySelector('#processTrimSilence')) dialog.querySelector('#processTrimSilence').checked = false;
            if (dialog.querySelector('#processMultiVoice')) dialog.querySelector('#processMultiVoice').checked = false;
            if (dialog.querySelector('#processOutroCtaEnabled')) dialog.querySelector('#processOutroCtaEnabled').checked = false;
            if (dialog.querySelector('#processAutoThumbEnabled')) dialog.querySelector('#processAutoThumbEnabled').checked = false;
            set('processAutoThumbPreset', 'review');
            if (dialog.querySelector('#processAutoGlossary')) dialog.querySelector('#processAutoGlossary').checked = true;
            set('processSecondaryVoice', 'Nam Minh');
            set('processBgmMood', '');
            set('processFloatingTagText', '');
            set('processOutroCtaText', '');
            set('processEraseMode', 'blur');
            set('processGlossary', '');
            set('processCleanVideoMode', 'inpaint');
            set('processCleanVideoScope', 'all');
            set('processCleanVideoModel', 'lama');
            dialog._syncCleanVideoModelVisibility?.();
            set('processSecondarySubStyle', 'box');
            set('processSecondarySubFontSize', '');
            if (dialog.querySelector('#processSecondarySubBlur')) dialog.querySelector('#processSecondarySubBlur').checked = true;
            ['processSecondarySubX', 'processSecondarySubY', 'processSecondarySubWidth', 'processSecondarySubHeight'].forEach(id => set(id, ''));
            secondarySubRows = [];
            renderSecondarySubPreview();
            dialog._syncEraseChips?.('blur');
            set('processBlurPreset', '');
            ['processBlurX', 'processBlurY', 'processBlurWidth', 'processBlurHeight',
                'processCustomBlurX', 'processCustomBlurY', 'processCustomBlurWidth', 'processCustomBlurHeight',
                'processLogoWidth', 'processLogoHeight', 'processLogoSize', 'processLogoX', 'processLogoY', 'processLogoPath', 'processLogoText']
                .forEach(id => set(id, ''));
            set('processLogoMode', 'none');
            if (logoShape) logoShape.value = 'rect';
            logoAspectRatio = 1;
            intervalRoot.innerHTML = '';
            dialog.querySelector('#processLogoFile').value = '';
            dialog._logoData = null;
            dialog._logoFilename = null;
            dialog._ocrRegion = null;
            dialog._characterRoster = null;
            renderCharacterRoster();
            if (charRosterStatus) {
                charRosterStatus.textContent = 'Bấm quét để AI xem trực tiếp video, tách nhân vật + giới tính + gợi ý giọng riêng.';
            }
            if (styleTplSelect) styleTplSelect.value = '';
            if (styleTplApplyBtn) styleTplApplyBtn.hidden = true;
            if (styleTplHint) {
                styleTplHint.textContent = 'Chọn mẫu đã lưu ở trang Mẫu Video AI để áp ngay bố cục, màu sub bo góc, giọng đọc & logo.';
            }
            updateLogoFields();
            pickMode = 'sub';
            syncPickButtons();
            setPickingEnabled(false);
            selectedRect = null;
            drawSelection();
            syncModeAndOutputFormat();
            if (presetSelect) presetSelect.value = '';
            dialog._presetDirtySections.clear();
            hasUserEditedSinceOpen = true;
            const rememberOn = autoRememberCheckbox?.checked !== false;
            writeActivePresetPref(localStorage, { name: '', autoRemember: rememberOn });
            clearTimeout(lastConfigSaveTimer);
            void clearLastConfig(localStorage, requestJson);
            updatePresetDirtyStatus();
            if (presetStatus) presetStatus.textContent = 'Đã khôi phục cấu hình mặc định sạch.';
        } finally {
            dialog.dataset.presetApplying = '0';
        }
    };

    // Hydrate saved Thumbnail Studio layouts into #processAutoThumbPreset
    const autoThumbSelect = dialog.querySelector('#processAutoThumbPreset');
    if (autoThumbSelect && !autoThumbSelect.dataset.thumbHydrated) {
        autoThumbSelect.dataset.thumbHydrated = '1';
        try {
            const savedLayouts = JSON.parse(localStorage.getItem('reupai:thumb-layouts-v1') || '[]');
            if (Array.isArray(savedLayouts)) {
                savedLayouts.forEach((lay) => {
                    if (!lay?.id || !lay?.name) return;
                    const opt = document.createElement('option');
                    opt.value = lay.id;
                    opt.textContent = `★ Mẫu của bạn: ${lay.name}`;
                    autoThumbSelect.appendChild(opt);
                });
            }
        } catch {}
    }

    // AI Auto Glossary: trích xuất nhân vật từ thoại/tiêu đề & tự đặt tên Hán Việt
    const autoExtractGlossaryBtn = dialog.querySelector('#processAutoExtractGlossaryBtn');
    const autoGlossaryStatus = dialog.querySelector('#processAutoGlossaryStatus');
    const glossaryTextarea = dialog.querySelector('#processGlossary');
    if (autoGlossaryStatus) {
        autoGlossaryStatus.textContent = 'Mẹo: Bấm "AI tự trích xuất Hán Việt" để xem & chỉnh tên nhân vật trước, hoặc để AI tự nhận diện từ toàn bộ lời thoại lúc xử lý.';
    }
    if (autoExtractGlossaryBtn) {
        autoExtractGlossaryBtn.disabled = false;
        autoExtractGlossaryBtn.onclick = async () => {
            const origHtml = autoExtractGlossaryBtn.innerHTML;
            autoExtractGlossaryBtn.disabled = true;
            autoExtractGlossaryBtn.textContent = '⏳ Đang nhận diện thoại…';
            if (autoGlossaryStatus) {
                autoGlossaryStatus.textContent = 'AI đang phân tích thoại / tiêu đề video để trích xuất nhân vật & đặt tên Hán Việt…';
            }
            try {
                const payload = {
                    video_id: video.video_id || null,
                    channel: resolvePreviewChannel(),
                    title: video.title || video.video_id || '',
                    source_language: dialog.querySelector('#processSourceLanguage')?.value || 'auto',
                    target_language: dialog.querySelector('#processTargetLanguage')?.value || 'vi',
                    translation_model: dialog.querySelector('#processTranslationModel')?.value || 'gemini-3.1-flash-lite',
                    existing_glossary: glossaryTextarea?.value || '',
                };
                const res = await requestJson('/api/glossary/auto-extract', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(payload),
                });
                if (glossaryTextarea && typeof res?.glossary_text === 'string' && res.glossary_text.trim()) {
                    glossaryTextarea.value = res.glossary_text;
                    glossaryTextarea.dispatchEvent(new Event('input', { bubbles: true }));
                }
                if (autoGlossaryStatus) {
                    autoGlossaryStatus.textContent = res?.message || 'Đã hoàn tất trích xuất từ điển Hán Việt.';
                }
            } catch (err) {
                if (autoGlossaryStatus) {
                    autoGlossaryStatus.textContent = `Không trích xuất được từ điển tự động: ${err?.message || 'Kiểm tra kết nối Local Engine / Gemini.'}`;
                }
            } finally {
                autoExtractGlossaryBtn.disabled = false;
                autoExtractGlossaryBtn.innerHTML = origHtml;
            }
        };
    }

    // Preset & Auto-remember: tự lưu thao tác gần nhất và đồng bộ với Engine.
    const presetSelect = dialog.querySelector('#processPresetSelect');
    const presetNameInput = dialog.querySelector('#processPresetName');
    const presetStatus = dialog.querySelector('#processPresetStatus');
    const updatePresetBtn = dialog.querySelector('#updateProcessPreset');
    const autoRememberCheckbox = dialog.querySelector('#processAutoRememberConfig');
    if (presetNameInput) presetNameInput.value = '';
    let activePref = readActivePresetPref(localStorage);
    if (autoRememberCheckbox) {
        autoRememberCheckbox.checked = activePref.autoRemember;
    }

    const collectPresetConfig = () => {
        const value = id => dialog.querySelector(`#${id}`)?.value || '';
        const fields = [
            'processPreviewSeconds', 'processFontSize', 'processSourceLanguage', 'processTargetLanguage', 'processTranslationModel', 'processTranslationTone', 'processTranscriptSource', 'processOutputFormat', 'processSrtLanguageMode',
            'processOcrLanguage', 'processOcrFps', 'processOcrConfidence', 'processOcrParallelism', 'processOcrSimilarity', 'processSubtitleStyle', 'processSubtitleBoxColor', 'processSubtitleYPct', 'processOriginalVolume',
            'processVoiceVolume', 'processTtsSpeed', 'processVoice',
            'processDuckingLevel', 'processVoiceEnhance', 'processVoicePitch', 'processTtsPronunciationDict',
            'processSubtitleAnimation', 'processSubtitleHighlightColor',
            'processAspectRatio', 'processMusicUrl', 'processMusicVolume',
            'processBlurPreset', 'processLogoMode', 'processLogoShape', 'processLogoPath',
            'processLogoText', 'processLogoWidth', 'processLogoHeight', 'processLogoSize', 'processLogoX', 'processLogoY',
            'processCustomBlurX', 'processCustomBlurY', 'processCustomBlurWidth',
            'processCustomBlurHeight', 'processBlurX', 'processBlurY',
            'processBlurWidth', 'processBlurHeight',
            'processSecondarySubX', 'processSecondarySubY', 'processSecondarySubWidth', 'processSecondarySubHeight',
            'processSecondarySubStyle', 'processSecondarySubFontSize', 'processEraseMode', 'processGlossary',
            'processSecondaryVoice', 'processBgmMood', 'processOutroCtaText', 'processFloatingTagText',
            'processAutoThumbPreset',
            'processCleanVideoMode', 'processCleanVideoScope', 'processCleanVideoModel',
        ];
        return {
            ...Object.fromEntries(fields.map(id => [id, value(id)])),
            process_mode: getActiveMode(),
            boost_gpu: Number(dialog.querySelector('#processBoostGpuLevel')?.value ?? 50) > 0,
            gpu_boost_level: Number(dialog.querySelector('#processBoostGpuLevel')?.value ?? 50),
            auto_brand_blur: !!dialog.querySelector('#processAutoBrandBlur')?.checked,
            anti_reuse: !!dialog.querySelector('#processAntiReuse')?.checked,
            anti_reuse_mirror: !!dialog.querySelector('#processAntiReuseMirror')?.checked,
            anti_reuse_color: !!dialog.querySelector('#processAntiReuseColor')?.checked,
            vocal_separation: !!dialog.querySelector('#processVocalSeparation')?.checked,
            audio_ducking: dialog.querySelector('#processAudioDucking')?.checked !== false,
            voice_loudnorm: !!dialog.querySelector('#processVoiceLoudnorm')?.checked,
            dubbing_length_sync: dialog.querySelector('#processDubbingLengthSync')?.checked !== false,
            auto_character_vision: !!dialog.querySelector('#processAutoCharacterVision')?.checked,
            subtitle_keyword_highlight: !!dialog.querySelector('#processSubtitleKeywordHighlight')?.checked,
            bilingual_burn_in: !!dialog.querySelector('#processBilingualBurnIn')?.checked,
            trim_silence: !!dialog.querySelector('#processTrimSilence')?.checked,
            multi_voice: !!dialog.querySelector('#processMultiVoice')?.checked,
            outro_cta_enabled: !!dialog.querySelector('#processOutroCtaEnabled')?.checked,
            auto_thumb_enabled: !!dialog.querySelector('#processAutoThumbEnabled')?.checked,
            auto_glossary: dialog.querySelector('#processAutoGlossary')?.checked !== false,
            secondary_sub_blur: dialog.querySelector('#processSecondarySubBlur')?.checked !== false,
            ocr_use_gpu: !!dialog.querySelector('#processOcrUseGpu')?.checked,
            ocr_merge_similar: !!dialog.querySelector('#processOcrMergeSimilar')?.checked,
            source_subtitle_mode: dialog.querySelector('#processSourceNoSub')?.checked ? 'none' : 'auto',
            active_pick_mode: pickMode,
            logo_data: dialog._logoData || null,
            logo_filename: dialog._logoFilename || null,
            blur_intervals: [...dialog.querySelectorAll('.blur-interval-row')].map(row => ({
                start: row.querySelector('.blur-start')?.value || '',
                end: row.querySelector('.blur-end')?.value || '',
            })),
        };
    };

    const normalizeConfigForLastSaved = (cfg) => ({
        ...cfg,
        processOutputFormat: 'video',
        processTranscriptSource: 'audio',
        source_subtitle_mode: 'auto',
    });

    const persistLastConfigNow = async (syncRemote = true) => {
        if (!isCurrent() || autoRememberCheckbox?.checked === false) return;
        await writeLastConfig(localStorage, requestJson, {
            config: normalizeConfigForLastSaved(collectPresetConfig()),
            presetName: presetSelect?.value || '',
        }, { syncRemote });
    };

    dialog._scheduleSaveLastConfig = () => {
        if (dialog.dataset.presetApplying === '1' || autoRememberCheckbox?.checked === false) return;
        clearTimeout(lastConfigSaveTimer);
        lastConfigSaveTimer = setTimeout(() => {
            void persistLastConfigNow(true);
        }, 400);
    };

    const REGION_FIELD_IDS = new Set([
        'processBlurPreset', 'processBlurX', 'processBlurY', 'processBlurWidth', 'processBlurHeight',
        'processCustomBlurX', 'processCustomBlurY', 'processCustomBlurWidth', 'processCustomBlurHeight',
        'processSecondarySubX', 'processSecondarySubY', 'processSecondarySubWidth', 'processSecondarySubHeight',
    ]);

    const applyPresetConfig = (preset, name = '', { statusText = '', markClean = true, restoreLogo = false, restoreRegions = false, preserveTransientDefaults = !name } = {}) => {
        if (!preset || typeof preset !== 'object') return;
        const allowLogoRestore = Boolean(restoreLogo || logoSessionEnabled);
        if (restoreLogo && (preset.processLogoMode && preset.processLogoMode !== 'none')) {
            logoSessionEnabled = true;
        }
        dialog.dataset.presetApplying = '1';
        try {
            if (!restoreRegions) {
                REGION_FIELD_IDS.forEach(fid => set(fid, ''));
            }
            Object.entries(preset).forEach(([id, value]) => {
                if (id === 'process_mode') return;
                if (preserveTransientDefaults && (id === 'processOutputFormat' || id === 'processTranscriptSource')) {
                    return;
                }
                if (!name && id === 'processOriginalVolume' && preset.process_mode && preset.process_mode !== getActiveMode()) {
                    return;
                }
                if (!allowLogoRestore && (id.startsWith('processLogo') || id === 'logo_data' || id === 'logo_filename')) {
                    return;
                }
                if (!restoreRegions && REGION_FIELD_IDS.has(id)) {
                    return;
                }
                if (id === 'auto_brand_blur') {
                    const el = dialog.querySelector('#processAutoBrandBlur');
                    if (el) el.checked = !!value;
                } else if (id === 'secondary_sub_blur') {
                    const el = dialog.querySelector('#processSecondarySubBlur');
                    if (el) el.checked = value !== false;
                } else if (id === 'gpu_boost_level') {
                    applyBoostLevel(value, { syncStorage: true, syncOcr: false });
                } else if (id === 'boost_gpu') {
                    if (preset.gpu_boost_level === undefined) {
                        applyBoostLevel(value ? 75 : 0, { syncStorage: true, syncOcr: false });
                    }
                } else if (id === 'ocr_use_gpu') {
                    const el = dialog.querySelector('#processOcrUseGpu');
                    if (el) el.checked = !!value;
                } else if (id === 'ocr_merge_similar') {
                    const el = dialog.querySelector('#processOcrMergeSimilar');
                    if (el) el.checked = !!value;
                } else if (id === 'anti_reuse') {
                    const el = dialog.querySelector('#processAntiReuse');
                    if (el) el.checked = !!value;
                } else if (id === 'anti_reuse_mirror') {
                    const el = dialog.querySelector('#processAntiReuseMirror');
                    if (el) el.checked = !!value;
                } else if (id === 'anti_reuse_color') {
                    const el = dialog.querySelector('#processAntiReuseColor');
                    if (el) el.checked = !!value;
                } else if (id === 'vocal_separation') {
                    const el = dialog.querySelector('#processVocalSeparation');
                    if (el) el.checked = !!value;
                } else if (id === 'audio_ducking') {
                    const el = dialog.querySelector('#processAudioDucking');
                    if (el) el.checked = value !== false;
                } else if (id === 'voice_loudnorm') {
                    const el = dialog.querySelector('#processVoiceLoudnorm');
                    if (el) el.checked = !!value;
                } else if (id === 'dubbing_length_sync') {
                    const el = dialog.querySelector('#processDubbingLengthSync');
                    if (el) el.checked = value !== false;
                } else if (id === 'auto_character_vision') {
                    const el = dialog.querySelector('#processAutoCharacterVision');
                    if (el) el.checked = !!value;
                } else if (id === 'subtitle_keyword_highlight') {
                    const el = dialog.querySelector('#processSubtitleKeywordHighlight');
                    if (el) el.checked = !!value;
                } else if (id === 'bilingual_burn_in') {
                    const el = dialog.querySelector('#processBilingualBurnIn');
                    if (el) el.checked = !!value;
                } else if (id === 'trim_silence') {
                    const el = dialog.querySelector('#processTrimSilence');
                    if (el) el.checked = !!value;
                } else if (id === 'multi_voice') {
                    const el = dialog.querySelector('#processMultiVoice');
                    if (el) el.checked = !!value;
                } else if (id === 'outro_cta_enabled') {
                    const el = dialog.querySelector('#processOutroCtaEnabled');
                    if (el) el.checked = !!value;
                } else if (id === 'auto_thumb_enabled') {
                    const el = dialog.querySelector('#processAutoThumbEnabled');
                    if (el) el.checked = !!value;
                } else if (id === 'auto_glossary') {
                    const el = dialog.querySelector('#processAutoGlossary');
                    if (el) el.checked = value !== false;
                } else if (id === 'source_subtitle_mode') {
                    const el = dialog.querySelector('#processSourceNoSub');
                    if (el) el.checked = value === 'none';
                } else if (id === 'processSubtitleYPct') {
                    const subYSel = dialog.querySelector('#processSubtitleYPct');
                    const yStr = value === undefined || value === null ? '' : String(value);
                    if (subYSel && yStr && ![...subYSel.options].some((o) => o.value === yStr)) {
                        const opt = document.createElement('option');
                        opt.value = yStr;
                        opt.textContent = `Tùy chỉnh (${yStr}%)`;
                        subYSel.appendChild(opt);
                    }
                    set('processSubtitleYPct', yStr);
                } else if (id === 'logo_data') {
                    dialog._logoData = value || null;
                } else if (id === 'logo_filename') {
                    dialog._logoFilename = value || null;
                } else if (id === 'active_pick_mode' || id === 'blur_intervals') {
                    return;
                } else {
                    set(id, value);
                }
            });
            if (preserveTransientDefaults) {
                set('processOutputFormat', defaults.output_format || 'video');
                set('processTranscriptSource', defaults.transcript_source || 'audio');
            }
            syncTargetLanguageVoices(
                preset.processTargetLanguage || targetLangSelect?.value || 'vi',
                { preferredVoice: preset.processVoice },
            );
            intervalRoot.innerHTML = '';
            if (restoreRegions) {
                (Array.isArray(preset.blur_intervals) ? preset.blur_intervals : []).forEach(addInterval);
            }
            if (['sub', 'sub_novoice', 'custom', 'logo'].includes(preset.active_pick_mode)) {
                pickMode = preset.active_pick_mode;
                syncPickButtons();
            }
            logoMode.dispatchEvent(new Event('change'));
            if (dialog._logoData) probeLogoRatioFromData(dialog._logoData);
            syncLogoSavedBadge();
            syncDuckingUi();
            syncOcrOptions();
            syncSelectionFromFields();
            syncLogoOverlay();
            if (markClean) {
                dialog._presetDirtySections.clear();
            }
            updatePresetDirtyStatus();
            if (statusText && presetStatus) {
                presetStatus.textContent = statusText;
            } else if (presetStatus) {
                presetStatus.textContent = name
                    ? `Đang dùng preset: ${name}`
                    : 'Đã khôi phục cấu hình thao tác gần nhất.';
            }
            dialog._syncEraseChips?.();
            dialog._syncCleanVideoModelVisibility?.();
            syncModeAndOutputFormat();
        } finally {
            dialog.dataset.presetApplying = '0';
        }
    };

    const refreshPresetOptions = (presetMap, selected = '') => {
        if (!presetSelect) return;
        presetSelect.innerHTML = '<option value="">Không dùng preset</option>';
        Object.keys(presetMap).sort((a, b) => a.localeCompare(b, 'vi')).forEach(name => {
            const option = document.createElement('option');
            option.value = name;
            option.textContent = name;
            presetSelect.appendChild(option);
        });
        presetSelect.value = selected && presetMap[selected] ? selected : '';
        updatePresetDirtyStatus();
    };

    let presets = readPresetsLocal(localStorage);
    const initialLastSaved = activePref.autoRemember ? readLastConfigLocal(localStorage) : null;
    const initialSelectedPreset = (activePref.name && presets[activePref.name])
        ? activePref.name
        : (initialLastSaved?.presetName && presets[initialLastSaved.presetName] ? initialLastSaved.presetName : '');
    refreshPresetOptions(presets, initialSelectedPreset);

    if (activePref.autoRemember) {
        if (initialSelectedPreset && (!initialLastSaved || initialLastSaved.presetName === initialSelectedPreset)) {
            const useLastSnapshot = initialLastSaved && initialLastSaved.config;
            applyPresetConfig(
                useLastSnapshot ? initialLastSaved.config : presets[initialSelectedPreset],
                initialSelectedPreset,
                {
                    statusText: `Đã tự khôi phục preset “${initialSelectedPreset}” từ lần trước.`,
                    preserveTransientDefaults: true,
                },
            );
        } else if (initialLastSaved?.config) {
            applyPresetConfig(
                initialLastSaved.config,
                initialSelectedPreset,
                {
                    statusText: 'Đã tự khôi phục cấu hình thao tác gần nhất.',
                    preserveTransientDefaults: true,
                },
            );
        } else {
            dialog.dataset.presetApplying = '0';
            updatePresetDirtyStatus();
        }
    } else {
        dialog.dataset.presetApplying = '0';
        updatePresetDirtyStatus();
    }

    // Mẫu Video AI đã lưu (từ trang /studio/templates) — hiện ngay trong tab Cấu hình.
    const styleTplSelect = dialog.querySelector('#processStyleTemplateSelect');
    const styleTplApplyBtn = dialog.querySelector('#applyProcessStyleTemplate');
    const styleTplHint = dialog.querySelector('#processStyleTemplateHint');
    if (styleTplSelect) styleTplSelect.value = '';
    if (styleTplApplyBtn) styleTplApplyBtn.hidden = true;
    if (styleTplHint) styleTplHint.textContent = 'Chọn mẫu đã lưu ở trang Mẫu Video AI để áp ngay bố cục, màu sub bo góc, giọng đọc & logo.';
    let savedUserStyleTemplates = readStyleTemplatesLocal(localStorage);
    let savedStyleTemplates = listAvailableStyleTemplates(savedUserStyleTemplates);

    const refreshStyleTemplateSelect = (userList = []) => {
        savedUserStyleTemplates = Array.isArray(userList) ? userList : [];
        savedStyleTemplates = listAvailableStyleTemplates(savedUserStyleTemplates);
        if (!styleTplSelect) return;
        const prev = styleTplSelect.value;
        styleTplSelect.replaceChildren();
        const placeholder = document.createElement('option');
        placeholder.value = '';
        placeholder.textContent = `Chọn Mẫu Video AI (${savedStyleTemplates.length})...`;
        styleTplSelect.appendChild(placeholder);

        const userTemplates = savedStyleTemplates.filter((t) => !t.is_builtin);
        const builtinTemplates = savedStyleTemplates.filter((t) => t.is_builtin);
        const appendTemplateOptions = (parent, items) => {
            items.forEach((tpl) => {
                const opt = document.createElement('option');
                opt.value = tpl.id;
                const ratioLabel = tpl.config?.aspect_ratio === 'youtube'
                    ? '16:9'
                    : (tpl.config?.aspect_ratio || 'Gốc');
                opt.textContent = `${tpl.name} · ${ratioLabel} · ${tpl.config?.subtitle_style || 'box'}`;
                parent.appendChild(opt);
            });
        };

        if (userTemplates.length) {
            const userGroup = document.createElement('optgroup');
            userGroup.label = 'Mẫu của bạn';
            appendTemplateOptions(userGroup, userTemplates);
            styleTplSelect.appendChild(userGroup);
        }
        if (builtinTemplates.length) {
            const builtinGroup = document.createElement('optgroup');
            builtinGroup.label = 'Mẫu dựng sẵn (ReupAI)';
            appendTemplateOptions(builtinGroup, builtinTemplates);
            styleTplSelect.appendChild(builtinGroup);
        }

        if (prev && savedStyleTemplates.some((t) => t.id === prev)) {
            styleTplSelect.value = prev;
        }
        if (styleTplApplyBtn) styleTplApplyBtn.hidden = !styleTplSelect.value;
    };

    const applySavedStyleTemplate = (tpl) => {
        if (!tpl?.config) return;
        const cfg = tpl.config;
        const setAndNotify = (id, value) => {
            if (value === undefined || value === null) return;
            set(id, value);
            dialog.querySelector(`#${id}`)?.dispatchEvent(new Event('change', { bubbles: true }));
        };
        if (cfg.mode) setActiveMode(cfg.mode);
        setAndNotify('processOutputFormat', 'video');
        setAndNotify('processAspectRatio', cfg.aspect_ratio ?? '');
        setAndNotify('processSubtitleStyle', cfg.subtitle_style || 'box');
        if (cfg.subtitle_box_color) {
            set('processSubtitleBoxColor', cfg.subtitle_box_color);
            dialog.querySelector('#processSubtitleStyle')?.dispatchEvent(new Event('change', { bubbles: true }));
        }
        if (cfg.subtitle_y_pct !== undefined && cfg.subtitle_y_pct !== null) {
            const subYSel = dialog.querySelector('#processSubtitleYPct');
            const yStr = String(cfg.subtitle_y_pct);
            if (subYSel) {
                if (![...subYSel.options].some((o) => o.value === yStr)) {
                    const opt = document.createElement('option');
                    opt.value = yStr;
                    opt.textContent = `Theo mẫu (${yStr}%)`;
                    subYSel.appendChild(opt);
                }
                subYSel.value = yStr;
                subYSel.dispatchEvent(new Event('change', { bubbles: true }));
            }
        }
        if (cfg.font_size) {
            setAndNotify('processFontSize', String(cfg.font_size));
        } else {
            setAndNotify('processFontSize', defaults.subtitle_font_size ? String(defaults.subtitle_font_size) : '');
        }
        if (cfg.translation_model) setAndNotify('processTranslationModel', cfg.translation_model);
        if (cfg.blur_mode) setAndNotify('processEraseMode', cfg.blur_mode);
        if (typeof cfg.boost_gpu === 'boolean') {
            const currentLvl = Number(boostSlider?.value || 0);
            applyBoostLevel(cfg.boost_gpu ? (currentLvl > 0 ? currentLvl : 75) : 0, { syncStorage: true, syncOcr: true });
        }
        if (cfg.source_subtitle_mode) {
            const noSub = dialog.querySelector('#processSourceNoSub');
            if (noSub) {
                noSub.checked = cfg.source_subtitle_mode === 'none';
                noSub.dispatchEvent(new Event('change', { bubbles: true }));
            }
            if (cfg.source_subtitle_mode === 'none') {
                ['X', 'Y', 'Width', 'Height'].forEach((s) => set(`processBlur${s}`, ''));
                set('processBlurPreset', '');
            }
        }
        if (typeof cfg.auto_brand_blur === 'boolean') {
            const brand = dialog.querySelector('#processAutoBrandBlur');
            if (brand) {
                brand.checked = cfg.auto_brand_blur;
                brand.dispatchEvent(new Event('change', { bubbles: true }));
            }
        }
        if (cfg.voice) {
            const currentLang = targetLangSelect?.value || 'vi';
            const nextLang = (currentLang !== 'vi' && !isVoiceCompatibleWithLanguage(cfg.voice, currentLang) && isVoiceCompatibleWithLanguage(cfg.voice, 'vi'))
                ? 'vi'
                : currentLang;
            syncTargetLanguageVoices(nextLang, { preferredVoice: cfg.voice });
            voiceSelect?.dispatchEvent(new Event('change', { bubbles: true }));
        }
        if (cfg.tts_speed !== undefined) setAndNotify('processTtsSpeed', cfg.tts_speed);
        if (cfg.original_volume !== undefined) setAndNotify('processOriginalVolume', cfg.original_volume);
        if (cfg.voice_volume !== undefined) setAndNotify('processVoiceVolume', cfg.voice_volume);
        if (cfg.audio_ducking !== undefined) {
            const el = dialog.querySelector('#processAudioDucking');
            if (el) { el.checked = Boolean(cfg.audio_ducking); el.dispatchEvent(new Event('change', { bubbles: true })); }
        }
        if (cfg.ducking_level !== undefined) setAndNotify('processDuckingLevel', cfg.ducking_level);
        if (cfg.voice_enhance) setAndNotify('processVoiceEnhance', cfg.voice_enhance);
        if (cfg.voice_loudnorm !== undefined) {
            const el = dialog.querySelector('#processVoiceLoudnorm');
            if (el) { el.checked = Boolean(cfg.voice_loudnorm); el.dispatchEvent(new Event('change', { bubbles: true })); }
        }
        if (cfg.voice_pitch !== undefined) setAndNotify('processVoicePitch', cfg.voice_pitch);
        if (cfg.dubbing_length_sync !== undefined) {
            const el = dialog.querySelector('#processDubbingLengthSync');
            if (el) { el.checked = Boolean(cfg.dubbing_length_sync); el.dispatchEvent(new Event('change', { bubbles: true })); }
        }
        if (cfg.subtitle_animation) setAndNotify('processSubtitleAnimation', cfg.subtitle_animation);
        if (cfg.subtitle_highlight_color) setAndNotify('processSubtitleHighlightColor', cfg.subtitle_highlight_color);
        if (cfg.subtitle_keyword_highlight !== undefined) {
            const el = dialog.querySelector('#processSubtitleKeywordHighlight');
            if (el) { el.checked = Boolean(cfg.subtitle_keyword_highlight); el.dispatchEvent(new Event('change', { bubbles: true })); }
        }
        if (cfg.bilingual_burn_in !== undefined) {
            const el = dialog.querySelector('#processBilingualBurnIn');
            if (el) { el.checked = Boolean(cfg.bilingual_burn_in); el.dispatchEvent(new Event('change', { bubbles: true })); }
        }
        if (cfg.logo_enabled && cfg.logo_data) {
            dialog._logoData = cfg.logo_data;
            dialog._logoFilename = cfg.logo_filename || 'template_logo.png';
            logoSessionEnabled = true;
            set('processLogoMode', 'custom');
            set('processLogoShape', cfg.logo_shape === 'circle' ? 'circle' : 'rect');
            updateLogoFields();
            const vidW = preview.videoWidth || sourceWidth || 1920;
            const vidH = preview.videoHeight || sourceHeight || 1080;
            const box = cfg.logo_region_pct || { x: 81, y: 88, width: 15, height: 9 };
            const maxSide = Math.max(48, Math.round(Math.min(vidW, vidH) * 0.16));
            const lw = Math.min(maxSide, Math.max(24, Math.round((box.width / 100) * vidW)));
            const lh = Math.min(maxSide, Math.max(24, Math.round((box.height / 100) * vidH)));
            const marginX = Math.max(12, Math.round(vidW * 0.03));
            const marginY = Math.max(12, Math.round(vidH * 0.03));
            const lx = box.x >= 50 ? Math.max(0, vidW - lw - marginX) : Math.max(0, Math.round((box.x / 100) * vidW));
            const ly = box.y >= 60 ? Math.max(0, vidH - lh - marginY) : Math.max(0, Math.round((box.y / 100) * vidH));
            set('processLogoX', lx);
            set('processLogoY', ly);
            set('processLogoWidth', lw);
            set('processLogoHeight', lh);
            set('processLogoSize', '');
            syncLogoSavedBadge();
            syncLogoOverlay();
        }
        syncDuckingUi();
        syncSelectionFromFields();
        drawSelection();
        syncModeAndOutputFormat();
        dialog._scheduleSaveLastConfig?.();
        if (styleTplHint) styleTplHint.textContent = `Đã áp dụng Mẫu Video AI “${tpl.name}” vào video này!`;
    };

    refreshStyleTemplateSelect(savedUserStyleTemplates);
    if (styleTplSelect) {
        styleTplSelect.onchange = () => {
            const tpl = savedStyleTemplates.find((t) => t.id === styleTplSelect.value);
            if (styleTplApplyBtn) styleTplApplyBtn.hidden = !tpl;
            if (tpl) applySavedStyleTemplate(tpl);
        };
    }
    if (styleTplApplyBtn) {
        styleTplApplyBtn.onclick = () => {
            const tpl = savedStyleTemplates.find((t) => t.id === styleTplSelect?.value);
            if (tpl) applySavedStyleTemplate(tpl);
        };
    }

    // Đồng bộ ngầm từ Local Engine để giữ cấu hình qua mọi phiên/trình duyệt.
    void (async () => {
        const [{ presets: syncedPresets, updated }, syncedLast, syncedStyleTpls] = await Promise.all([
            syncPresetsFromEngine(localStorage, requestJson),
            activePref.autoRemember ? syncLastConfigFromEngine(localStorage, requestJson) : Promise.resolve(null),
            syncStyleTemplatesFromEngine(localStorage, requestJson).catch(() => ({ templates: savedUserStyleTemplates })),
        ]);
        if (!isCurrent()) return;
        if (Array.isArray(syncedStyleTpls?.templates)) {
            refreshStyleTemplateSelect(syncedStyleTpls.templates);
        }
        presets = syncedPresets;
        const currentName = presetSelect?.value || activePref.name || syncedLast?.presetName || '';
        const resolvedName = currentName && presets[currentName] ? currentName : '';
        if (updated || resolvedName !== (presetSelect?.value || '')) {
            refreshPresetOptions(presets, resolvedName);
        }
        if (hasUserEditedSinceOpen || !activePref.autoRemember) return;
        const initialTs = Number(initialLastSaved?.savedAt || 0);
        if (syncedLast?.config && Number(syncedLast.savedAt || 0) > initialTs) {
            applyPresetConfig(
                syncedLast.config,
                resolvedName,
                {
                    statusText: 'Đã đồng bộ cấu hình gần nhất từ Local Engine.',
                    preserveTransientDefaults: true,
                },
            );
        } else if (!initialSelectedPreset && resolvedName && presets[resolvedName]) {
            applyPresetConfig(
                presets[resolvedName],
                resolvedName,
                {
                    statusText: `Đã đồng bộ preset “${resolvedName}” từ Local Engine.`,
                    preserveTransientDefaults: true,
                },
            );
        }
    })();

    if (autoRememberCheckbox) {
        autoRememberCheckbox.onchange = () => {
            const enabled = !!autoRememberCheckbox.checked;
            activePref = writeActivePresetPref(localStorage, {
                name: presetSelect?.value || '',
                autoRemember: enabled,
            });
            if (enabled) {
                void persistLastConfigNow(true);
            }
            updatePresetDirtyStatus();
        };
    }

    presetSelect.onchange = () => {
        const name = presetSelect.value;
        activePref = writeActivePresetPref(localStorage, {
            name,
            autoRemember: autoRememberCheckbox?.checked !== false,
        });
        if (!name || !presets[name]) {
            dialog._presetDirtySections.clear();
            updatePresetDirtyStatus();
            void persistLastConfigNow(true);
            return;
        }
        applyPresetConfig(presets[name], name, { restoreLogo: true, restoreRegions: true, preserveTransientDefaults: false });
        void persistLastConfigNow(true);
    };

    const persistPresetByName = async (name, { clearNameInput = false } = {}) => {
        presets[name] = collectPresetConfig();
        const result = await writePresets(localStorage, requestJson, presets);
        refreshPresetOptions(presets, name);
        activePref = writeActivePresetPref(localStorage, {
            name,
            autoRemember: autoRememberCheckbox?.checked !== false,
        });
        applyPresetConfig(presets[name], name, {
            statusText: result.synced
                ? `Đã lưu preset “${name}” lên máy & Engine.`
                : `Đã lưu preset “${name}” trên trình duyệt.`,
            preserveTransientDefaults: false,
            restoreLogo: true,
            restoreRegions: true,
        });
        void persistLastConfigNow(result.synced);
        if (clearNameInput) presetNameInput.value = '';
    };

    if (updatePresetBtn) {
        updatePresetBtn.onclick = async () => {
            const name = presetSelect.value;
            if (!name) return;
            await persistPresetByName(name);
        };
    }

    dialog.querySelector('#saveProcessPreset').onclick = async () => {
        const name = presetNameInput.value.trim();
        if (!name) {
            presetStatus.textContent = 'Hãy nhập tên preset mới trước.';
            presetNameInput.focus();
            return;
        }
        await persistPresetByName(name, { clearNameInput: true });
    };

    dialog.querySelector('#deleteProcessPreset').onclick = async () => {
        const name = presetSelect.value;
        if (!name || !presets[name]) return;
        delete presets[name];
        const result = await writePresets(localStorage, requestJson, presets);
        activePref = writeActivePresetPref(localStorage, {
            name: '',
            autoRemember: autoRememberCheckbox?.checked !== false,
        });
        refreshPresetOptions(presets);
        dialog._presetDirtySections.clear();
        presetStatus.textContent = result.synced
            ? `Đã xóa preset: ${name}`
            : `Đã xóa preset trên trình duyệt: ${name}`;
    };

    const saveSection = async (section, label) => {
        const name = presetSelect.value;
        const current = collectPresetConfig();
        if (name && presets[name]) {
            presets[name] = mergeSectionIntoConfig(presets[name], current, section);
            await writePresets(localStorage, requestJson, presets);
        }
        await writeLastConfig(localStorage, requestJson, {
            config: normalizeConfigForLastSaved(current),
            presetName: name,
        });
        dialog._presetDirtySections.delete(section);
        updatePresetDirtyStatus();
        presetStatus.textContent = name
            ? `Đã lưu ${label} vào preset “${name}”.`
            : `Đã nhớ ${label} cho lần mở video sau.`;
    };
    dialog.querySelector('#saveSubSelection').onclick = () => saveSection('sub', 'vùng mờ sub');
    dialog.querySelector('#saveCustomSelection').onclick = () => saveSection('custom', 'vùng mờ tùy chỉnh');
    dialog.querySelector('#saveLogoSelection').onclick = () => saveSection('logo', 'logo');
    const rasterizeSvgToPngDataUrl = (svgDataUrl, targetSize = 512) => {
        if (!svgDataUrl || !/^data:image\/svg\+xml/i.test(svgDataUrl) || typeof window.Image !== 'function') {
            return Promise.resolve(svgDataUrl);
        }
        return new Promise((resolve) => {
            const img = new window.Image();
            img.onload = () => {
                try {
                    const w = img.naturalWidth > 0 ? img.naturalWidth : targetSize;
                    const h = img.naturalHeight > 0 ? img.naturalHeight : targetSize;
                    const scale = Math.max(1, Math.min(8, targetSize / Math.max(w, h)));
                    const c = document.createElement('canvas');
                    c.width = Math.max(64, Math.round(w * scale));
                    c.height = Math.max(64, Math.round(h * scale));
                    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
                    resolve(c.toDataURL('image/png'));
                } catch {
                    resolve(svgDataUrl);
                }
            };
            img.onerror = () => resolve(svgDataUrl);
            img.src = svgDataUrl;
        });
    };

    dialog.querySelector('#processLogoFile').onchange = async event => {
        const file = event.target.files?.[0];
        if (!file) {
            dialog._logoData = null;
            dialog._logoFilename = null;
            dialog._ocrRegion = null;
            logoAspectRatio = 1;
            syncLogoSavedBadge();
            syncLogoOverlay();
            dialog._scheduleSaveLastConfig?.();
            return;
        }
        let logoData = await new Promise(resolve => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result || ''));
            reader.onerror = () => resolve(null);
            reader.readAsDataURL(file);
        });
        if (!isCurrent()) return;
        let logoFilename = file.name;
        if (logoData && /^data:image\/svg\+xml/i.test(logoData)) {
            logoData = await rasterizeSvgToPngDataUrl(logoData);
            if (!isCurrent()) return;
            logoFilename = logoFilename.replace(/\.svg$/i, '.png');
        }
        dialog._logoData = logoData;
        dialog._logoFilename = logoFilename;
        logoSessionEnabled = true;
        if (logoMode.value !== 'custom') logoMode.value = 'custom';
        if (logoShape && logoShape.value !== 'rect') logoShape.value = 'rect';
        updateLogoFields();
        probeLogoRatioFromData(logoData, { ensureReasonableSize: true });
        dialog._scheduleSaveLastConfig?.();
    };

    const aiPrompt = dialog.querySelector('#processAiPrompt');
    const aiImage = dialog.querySelector('#processAiImage');
    const aiImageName = dialog.querySelector('#processAiImageName');
    const aiSampleWrap = dialog.querySelector('#processAiSamplePreviewWrap');
    const aiSampleImg = dialog.querySelector('#processAiSamplePreviewImg');
    const aiSampleBoxes = dialog.querySelector('#processAiSampleBoxes');
    const aiSampleCaption = dialog.querySelector('#processAiSampleCaption');
    const aiResult = dialog.querySelector('#processAiResult');
    const aiAnswer = dialog.querySelector('#processAiAnswer');
    const aiSettings = dialog.querySelector('#processAiSettings');
    const aiApply = dialog.querySelector('#processAiApply');
    const aiGenerate = dialog.querySelector('#processAiGenerate');
    const aiAnalyzeBlur = dialog.querySelector('#processAiAnalyzeBlur');
    aiGenerate.disabled = false;
    aiGenerate.textContent = 'Gợi ý cấu hình';
    if (aiAnalyzeBlur) {
        aiAnalyzeBlur.disabled = false;
        aiAnalyzeBlur.textContent = 'Phân tích làm mờ mẫu';
    }
    dialog._assistantRequestSeq = (dialog._assistantRequestSeq || 0) + 1;
    let aiImageData = null;
    let aiImageSource = null; // 'upload' | 'video_frame' | null
    let aiLastComparedTarget = false;
    let aiSuggestion = null;
    aiPrompt.value = '';
    aiImage.value = '';
    aiImageName.textContent = '';
    aiResult.hidden = true;
    aiApply.hidden = true;
    if (aiSampleWrap) aiSampleWrap.hidden = true;
    if (aiSampleBoxes) aiSampleBoxes.replaceChildren();

    const captureTargetVideoFrameForAi = () => {
        if (!preview || !preview.videoWidth || !preview.videoHeight) return null;
        try {
            const frame = document.createElement('canvas');
            const scale = Math.min(1, 960 / preview.videoWidth);
            frame.width = Math.max(1, Math.round(preview.videoWidth * scale));
            frame.height = Math.max(1, Math.round(preview.videoHeight * scale));
            frame.getContext('2d').drawImage(preview, 0, 0, frame.width, frame.height);
            return frame.toDataURL('image/jpeg', 0.78);
        } catch {
            return null;
        }
    };

    const renderAiSampleOverlay = (settingsObj = null) => {
        if (!aiSampleWrap || !aiSampleImg || !aiSampleBoxes) return;
        if (!aiImageData) {
            aiSampleWrap.hidden = true;
            aiSampleBoxes.replaceChildren();
            return;
        }
        aiSampleImg.src = aiImageData;
        aiSampleWrap.hidden = false;
        aiSampleBoxes.replaceChildren();
        const boxes = [];
        // When comparing an external sample against the real target video, blur boxes belong to the target video
        // (not the sample image), so only draw sample-space logo box on the sample thumbnail to avoid confusion.
        if (settingsObj?.logo_region_pct) boxes.push({ label: 'Vùng đặt Logo', box: settingsObj.logo_region_pct, kind: 'logo' });
        if (!aiLastComparedTarget) {
            if (settingsObj?.blur_region_pct) boxes.push({ label: 'Vùng sub/chữ chính', box: settingsObj.blur_region_pct, kind: 'main' });
            if (settingsObj?.custom_blur_region_pct) boxes.push({ label: 'Vùng mờ thêm', box: settingsObj.custom_blur_region_pct, kind: 'custom' });
        }
        boxes.forEach(({ label, box, kind }) => {
            const el = document.createElement('div');
            el.className = `process-ai-sample-box is-${kind}`;
            el.style.left = `${box.x}%`;
            el.style.top = `${box.y}%`;
            el.style.width = `${box.width}%`;
            el.style.height = `${box.height}%`;
            el.innerHTML = `<span>${label}</span>`;
            aiSampleBoxes.appendChild(el);
        });
        if (aiSampleCaption) {
            if (aiLastComparedTarget && settingsObj) {
                const hasTargetBlur = Boolean(settingsObj.blur_region_pct || settingsObj.custom_blur_region_pct);
                aiSampleCaption.textContent = hasTargetBlur
                    ? 'Đã đối chiếu ảnh mẫu với video gốc: chỉ làm mờ đúng vùng chữ/logo có thật trên video gốc.'
                    : 'Đã đối chiếu video gốc: không có tiêu đề CTR hay sub gốc cần làm mờ — chỉ áp dụng kiểu chữ, màu nền & vị trí Logo từ ảnh mẫu.';
            } else {
                aiSampleCaption.textContent = boxes.length
                    ? `AI đã định vị ${boxes.length} vùng trên ảnh mẫu. Bấm “Áp dụng” để đưa vào video.`
                    : 'Ảnh mẫu sẵn sàng — tải video xem trước rồi bấm phân tích để AI đối chiếu trực tiếp với video gốc.';
            }
        }
    };

    dialog.querySelectorAll('[data-ai-blur-preset]').forEach((btn) => {
        btn.onclick = () => {
            aiPrompt.value = btn.dataset.aiBlurPreset || '';
            aiPrompt.focus();
        };
    });

    const captureCurrentFrameToAiSample = () => {
        if (!preview.videoWidth) return false;
        try {
            const frame = document.createElement('canvas');
            const scale = Math.min(1, 1280 / preview.videoWidth);
            frame.width = Math.round(preview.videoWidth * scale);
            frame.height = Math.round(preview.videoHeight * scale);
            frame.getContext('2d').drawImage(preview, 0, 0, frame.width, frame.height);
            aiImageData = frame.toDataURL('image/jpeg', 0.82);
            aiImageSource = 'video_frame';
            aiLastComparedTarget = false;
            aiImage.value = '';
            aiImageName.textContent = 'Khung hình hiện tại';
            renderAiSampleOverlay(aiSuggestion);
            return true;
        } catch {
            return false;
        }
    };

    aiImage.onchange = async () => {
        const file = aiImage.files?.[0];
        if (!file) return;
        if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 4 * 1024 * 1024) {
            aiImage.value = '';
            aiImageName.textContent = 'Chọn ảnh PNG, JPEG hoặc WebP dưới 4 MB.';
            return;
        }
        aiImageData = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result || ''));
            reader.onerror = () => reject(new Error('Không đọc được ảnh.'));
            reader.readAsDataURL(file);
        }).catch(() => null);
        if (!isCurrent()) return;
        aiImageSource = aiImageData ? 'upload' : null;
        aiLastComparedTarget = false;
        aiImageName.textContent = aiImageData ? file.name : 'Không đọc được ảnh.';
        renderAiSampleOverlay(null);
    };
    dialog.querySelector('#processAiFrame').onclick = () => {
        if (!preview.videoWidth) {
            aiImageName.textContent = 'Tải video để chụp khung hình.';
            return;
        }
        if (!captureCurrentFrameToAiSample()) {
            aiImageName.textContent = 'Không chụp được khung hình; hãy đính kèm ảnh từ máy.';
        }
    };

    const runAiAssistantRequest = async ({ kind = 'config' } = {}) => {
        let message = aiPrompt.value.trim();
        if (kind === 'blur_sample') {
            if (!aiImageData && preview.videoWidth) captureCurrentFrameToAiSample();
            if (!message) {
                message = 'Phân tích ảnh mẫu này và xác định tọa độ vùng phụ đề gốc, chữ hoặc logo/watermark cần làm mờ tối ưu.';
                aiPrompt.value = message;
            }
        } else if (!message) {
            aiPrompt.focus();
            return;
        }
        const targetImageData = (aiImageSource === 'video_frame') ? null : captureTargetVideoFrameForAi();
        const comparingSampleWithVideo = Boolean(aiImageData && aiImageSource === 'upload' && targetImageData);
        aiLastComparedTarget = comparingSampleWithVideo;
        const requestSeq = dialog._assistantRequestSeq;
        aiGenerate.disabled = true;
        if (aiAnalyzeBlur) aiAnalyzeBlur.disabled = true;
        aiGenerate.textContent = kind === 'blur_sample' ? 'Gợi ý cấu hình' : 'Đang hỏi Gemini…';
        if (aiAnalyzeBlur) aiAnalyzeBlur.textContent = kind === 'blur_sample' ? 'Đang phân tích vùng mờ…' : 'Phân tích làm mờ mẫu';
        aiResult.hidden = false;
        aiAnswer.textContent = comparingSampleWithVideo
            ? 'AI đang đối chiếu ảnh mẫu với khung hình video gốc để chỉ làm mờ phần có thật…'
            : (kind === 'blur_sample' ? 'AI đang phân tích ảnh mẫu và vị trí cần làm mờ…' : 'Đang phân tích yêu cầu…');
        aiSettings.replaceChildren();
        aiApply.hidden = true;
        aiSuggestion = null;
        try {
            const bodyPayload = {
                message,
                kind,
                mode: getActiveMode(),
                image_data: aiImageData,
                target_image_data: targetImageData,
                video_context: {
                    title: video.title || video.video_id,
                    duration_seconds: Number(video.duration_seconds || video.duration || preview.duration || 0),
                    width: preview.videoWidth || sourceWidth,
                    height: preview.videoHeight || sourceHeight,
                    has_target_frame: Boolean(targetImageData),
                    sample_is_video_frame: aiImageSource === 'video_frame',
                },
            };
            let response;
            try {
                response = await requestJson('/api/assistant', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(bodyPayload),
                    timeoutMs: 70000,
                });
            } catch (firstErr) {
                if (kind === 'blur_sample' && (firstErr?.status === 400 || firstErr?.status === 422)) {
                    response = await requestJson('/api/assistant', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ ...bodyPayload, kind: 'config' }),
                        timeoutMs: 70000,
                    });
                } else {
                    throw firstErr;
                }
            }
            if (!isCurrent() || dialog._assistantRequestSeq !== requestSeq) return;
            aiAnswer.textContent = response.answer || 'Gemini chưa có gợi ý.';
            aiSuggestion = response.settings || {};
            renderAiSampleOverlay(aiSuggestion);
            const labels = {
                aspect_ratio: 'Tỷ lệ đầu ra',
                subtitle_style: 'Kiểu chữ phụ đề',
                subtitle_box_color: 'Màu nền hộp phụ đề',
                subtitle_y_pct: 'Vị trí phụ đề dịch',
                blur_preset: 'Vị trí phụ đề cũ',
                blur_mode: 'Kiểu xóa chữ/logo',
                source_subtitle_mode: 'Phụ đề nguồn',
                original_volume: 'Âm lượng gốc',
                voice_volume: 'Âm lượng Voice',
                tts_speed: 'Tốc độ Voice',
                voice: 'Giọng đọc',
                audio_ducking: 'Tự hạ nhỏ nhạc (Auto-Ducking)',
                ducking_level: 'Mức hạ nhạc nền',
                voice_enhance: 'Tối ưu chất âm giọng AI',
                voice_loudnorm: 'Chuẩn hóa âm lượng (-14 LUFS)',
                auto_brand_blur: 'Làm mờ watermark',
                blur_region_pct: 'Vùng mờ chữ/sub chính',
                logo_region_pct: 'Vùng đặt Logo',
                custom_blur_region_pct: 'Vùng mờ logo/thêm',
            };
            Object.entries(aiSuggestion).forEach(([key, value]) => {
                if (!labels[key]) return;
                const item = document.createElement('li');
                let textValue = value;
                if (typeof value === 'boolean') textValue = value ? 'Bật' : 'Tắt';
                else if (key === 'subtitle_y_pct') textValue = `${value}% chiều cao video`;
                else if (value && typeof value === 'object' && 'x' in value && 'y' in value) {
                    textValue = `X ${value.x}% · Y ${value.y}% · Rộng ${value.width}% · Cao ${value.height}%`;
                }
                item.textContent = `${labels[key]}: ${textValue}`;
                aiSettings.appendChild(item);
            });
            aiApply.hidden = !aiSettings.childElementCount;
        } catch (error) {
            if (!isCurrent() || dialog._assistantRequestSeq !== requestSeq) return;
            aiAnswer.textContent = error?.status === 404
                ? 'Local Engine hiện tại chưa có Trợ lý AI. Hãy cập nhật ứng dụng trên máy.'
                : (error?.message || 'Chưa thể hỏi Gemini. Kiểm tra kết nối trong Cài đặt.');
        } finally {
            if (isCurrent() && dialog._assistantRequestSeq === requestSeq) {
                aiGenerate.disabled = false;
                aiGenerate.textContent = 'Gợi ý cấu hình';
                if (aiAnalyzeBlur) {
                    aiAnalyzeBlur.disabled = false;
                    aiAnalyzeBlur.textContent = 'Phân tích làm mờ mẫu';
                }
            }
        }
    };

    aiGenerate.onclick = () => { if (aiPrompt) aiPrompt.dataset.lastKind = 'config'; runAiAssistantRequest({ kind: 'config' }); };
    if (aiAnalyzeBlur) aiAnalyzeBlur.onclick = () => { if (aiPrompt) aiPrompt.dataset.lastKind = 'blur_sample'; runAiAssistantRequest({ kind: 'blur_sample' }); };
    aiApply.onclick = () => {
        if (!aiSuggestion) return;
        const fields = {
            aspect_ratio: 'processAspectRatio',
            subtitle_style: 'processSubtitleStyle',
            blur_preset: 'processBlurPreset',
            blur_mode: 'processEraseMode',
            original_volume: 'processOriginalVolume',
            voice_volume: 'processVoiceVolume',
            tts_speed: 'processTtsSpeed',
            ducking_level: 'processDuckingLevel',
            voice_enhance: 'processVoiceEnhance',
        };
        Object.entries(fields).forEach(([key, id]) => {
            if (aiSuggestion[key] === undefined) return;
            set(id, aiSuggestion[key]);
            dialog.querySelector(`#${id}`)?.dispatchEvent(new Event('change', { bubbles: true }));
        });
        if (aiSuggestion.voice) {
            const currentLang = targetLangSelect?.value || 'vi';
            const nextLang = (currentLang !== 'vi' && !isVoiceCompatibleWithLanguage(aiSuggestion.voice, currentLang) && isVoiceCompatibleWithLanguage(aiSuggestion.voice, 'vi'))
                ? 'vi'
                : currentLang;
            syncTargetLanguageVoices(nextLang, { preferredVoice: aiSuggestion.voice });
            voiceSelect?.dispatchEvent(new Event('change', { bubbles: true }));
        }
        if (typeof aiSuggestion.audio_ducking === 'boolean') {
            const el = dialog.querySelector('#processAudioDucking');
            if (el) { el.checked = aiSuggestion.audio_ducking; el.dispatchEvent(new Event('change', { bubbles: true })); }
        }
        if (typeof aiSuggestion.voice_loudnorm === 'boolean') {
            const el = dialog.querySelector('#processVoiceLoudnorm');
            if (el) { el.checked = aiSuggestion.voice_loudnorm; el.dispatchEvent(new Event('change', { bubbles: true })); }
        }
        if (aiSuggestion.subtitle_box_color) {
            set('processSubtitleStyle', 'box');
            set('processSubtitleBoxColor', aiSuggestion.subtitle_box_color);
            dialog.querySelector('#processSubtitleStyle')?.dispatchEvent(new Event('change', { bubbles: true }));
        }
        if (aiSuggestion.subtitle_y_pct !== undefined && aiSuggestion.subtitle_y_pct !== null) {
            const subYSel = dialog.querySelector('#processSubtitleYPct');
            const yStr = String(aiSuggestion.subtitle_y_pct);
            if (subYSel) {
                if (![...subYSel.options].some(opt => opt.value === yStr)) {
                    const opt = document.createElement('option');
                    opt.value = yStr;
                    opt.textContent = `Theo ảnh mẫu (${yStr}%)`;
                    subYSel.appendChild(opt);
                }
                subYSel.value = yStr;
                subYSel.dispatchEvent(new Event('change', { bubbles: true }));
            }
        }
        if (aiSuggestion.source_subtitle_mode) {
            const noSub = dialog.querySelector('#processSourceNoSub');
            noSub.checked = aiSuggestion.source_subtitle_mode === 'none';
            noSub.dispatchEvent(new Event('change', { bubbles: true }));
            if (aiSuggestion.source_subtitle_mode === 'none') {
                ['X', 'Y', 'Width', 'Height'].forEach(s => set(`processBlur${s}`, ''));
                set('processBlurPreset', '');
            }
        }
        if (typeof aiSuggestion.auto_brand_blur === 'boolean') {
            const brand = dialog.querySelector('#processAutoBrandBlur');
            brand.checked = aiSuggestion.auto_brand_blur;
            brand.dispatchEvent(new Event('change', { bubbles: true }));
        }
        const vidW = preview.videoWidth || sourceWidth || 1920;
        const vidH = preview.videoHeight || sourceHeight || 1080;
        const blurVerifiedOnTarget = aiLastComparedTarget || aiImageSource === 'video_frame';
        const isLastAiBlurSample = aiPrompt?.dataset?.lastKind === 'blur_sample' || aiImageSource === 'video_frame';
        const hasManualOrDetectedBlur = ['X', 'Y', 'Width', 'Height'].every(s => String(dialog.querySelector(`#processBlur${s}`)?.value || '').trim() !== '');
        if (aiSuggestion.blur_region_pct && aiSuggestion.source_subtitle_mode !== 'none' && (blurVerifiedOnTarget || isLastAiBlurSample || !hasManualOrDetectedBlur)) {
            const b = aiSuggestion.blur_region_pct;
            set('processBlurX', Math.round((b.x / 100) * vidW));
            set('processBlurY', Math.round((b.y / 100) * vidH));
            set('processBlurWidth', Math.max(16, Math.round((b.width / 100) * vidW)));
            set('processBlurHeight', Math.max(12, Math.round((b.height / 100) * vidH)));
            const noSub = dialog.querySelector('#processSourceNoSub');
            if (noSub) noSub.checked = false;
        }
        const activeLogoMode = dialog.querySelector('#processLogoMode')?.value || 'none';
        const targetLogoBox = aiSuggestion.logo_region_pct
            || (activeLogoMode !== 'none' ? aiSuggestion.custom_blur_region_pct : null);
        if (targetLogoBox) {
            const shortSide = Math.min(vidW, vidH);
            const maxLogoSide = Math.max(48, Math.round(shortSide * 0.16));
            const rawW = Math.max(24, Math.round((targetLogoBox.width / 100) * vidW));
            const rawH = Math.max(24, Math.round((targetLogoBox.height / 100) * vidH));
            const ratio = (Number.isFinite(logoAspectRatio) && logoAspectRatio > 0) ? logoAspectRatio : (rawW / Math.max(1, rawH));
            let lw = Math.min(rawW, maxLogoSide);
            let lh = Math.max(24, Math.round(lw / ratio));
            if (lh > maxLogoSide) {
                lh = maxLogoSide;
                lw = Math.max(24, Math.round(lh * ratio));
            }
            const marginX = Math.max(12, Math.round(vidW * 0.03));
            const marginY = Math.max(12, Math.round(vidH * 0.03));
            const lx = targetLogoBox.x >= 50
                ? Math.max(0, vidW - lw - marginX)
                : Math.max(0, Math.round((targetLogoBox.x / 100) * vidW));
            let ly = targetLogoBox.y >= 60
                ? Math.max(0, vidH - lh - marginY)
                : Math.max(0, Math.round((targetLogoBox.y / 100) * vidH));
            // Keep bottom corner logo cleanly below the subtitle band when subtitle_y_pct is set
            if (targetLogoBox.y >= 60 && aiSuggestion.subtitle_y_pct) {
                const minBelowSubY = Math.round(((Number(aiSuggestion.subtitle_y_pct) + 6) / 100) * vidH);
                ly = Math.min(vidH - lh - marginY, Math.max(ly, minBelowSubY));
                ly = Math.max(0, ly);
            }
            set('processLogoX', lx);
            set('processLogoY', ly);
            set('processLogoWidth', lw);
            set('processLogoHeight', lh);
            set('processLogoSize', '');
            dialog._presetMarkDirty?.(dialog.querySelector('#processLogoX'));
            syncLogoOverlay();
        }
        if (aiSuggestion.custom_blur_region_pct && (aiSuggestion.logo_region_pct || activeLogoMode === 'none')) {
            const cb = aiSuggestion.custom_blur_region_pct;
            set('processCustomBlurX', Math.round((cb.x / 100) * vidW));
            set('processCustomBlurY', Math.round((cb.y / 100) * vidH));
            set('processCustomBlurWidth', Math.max(16, Math.round((cb.width / 100) * vidW)));
            set('processCustomBlurHeight', Math.max(12, Math.round((cb.height / 100) * vidH)));
        }
        syncDuckingUi();
        syncSelectionFromFields();
        drawSelection();
        syncModeAndOutputFormat();
        dialog._scheduleSaveLastConfig?.();
        aiAnswer.textContent += ' Đã áp dụng vùng mờ, vị trí logo, màu nền sub & cấu hình vào video; hãy kiểm tra lại trước khi xử lý.';
        aiApply.hidden = true;
    };

    const copyrightCard = dialog.querySelector('#processCopyrightCard');
    const copyrightBadge = dialog.querySelector('#processCopyrightBadge');
    const copyrightMusicPill = dialog.querySelector('#processCopyrightMusicPill');
    const copyrightVisualPill = dialog.querySelector('#processCopyrightVisualPill');
    const copyrightMusicNote = dialog.querySelector('#processCopyrightMusicNote');
    const copyrightWarnings = dialog.querySelector('#processCopyrightWarnings');
    const copyrightScanBtn = dialog.querySelector('#processCopyrightScanBtn');
    const copyrightFixBtn = dialog.querySelector('#processCopyrightFixBtn');
    let latestAiCopyrightReport = null;

    const captureCopyrightPreviewFrame = () => {
        if (!preview || !preview.videoWidth || !preview.videoHeight) return null;
        try {
            const frame = document.createElement('canvas');
            const scale = Math.min(1, 960 / preview.videoWidth);
            frame.width = Math.max(1, Math.round(preview.videoWidth * scale));
            frame.height = Math.max(1, Math.round(preview.videoHeight * scale));
            frame.getContext('2d').drawImage(preview, 0, 0, frame.width, frame.height);
            return frame.toDataURL('image/jpeg', 0.78);
        } catch {
            return null;
        }
    };

    const collectCopyrightCheckPayload = ({ includeFrame = false } = {}) => {
        const rawOrig = dialog.querySelector('#processOriginalVolume')?.value;
        const parsedOrig = rawOrig === '' || rawOrig === undefined || rawOrig === null ? Number.NaN : Number(rawOrig);
        const hasBlurCoords = ['X', 'Y', 'Width', 'Height'].some(
            suffix => String(dialog.querySelector(`#processBlur${suffix}`)?.value || '').trim() !== '',
        );
        return {
            video_id: video.video_id,
            channel: video.channel || video.channel_key || 'default',
            title: video.title || video.video_id || '',
            description: video.description || '',
            url: video.url || '',
            track: video.track || video.music_title || '',
            artist: video.artist || video.music_author || '',
            license: video.license || '',
            mode: getActiveMode(),
            output_format: outputFormat?.value === 'srt' ? 'srt' : 'video',
            original_volume: Number.isFinite(parsedOrig) ? parsedOrig : 0.15,
            music_url: dialog.querySelector('#processMusicUrl')?.value || '',
            auto_brand_blur: Boolean(dialog.querySelector('#processAutoBrandBlur')?.checked),
            has_blur_region: hasBlurCoords,
            aspect_ratio: dialog.querySelector('#processAspectRatio')?.value || '',
            duration_seconds: Number(video.duration_seconds || video.duration || preview.duration || 0) || undefined,
            width: preview.videoWidth || sourceWidth || undefined,
            height: preview.videoHeight || sourceHeight || undefined,
            image_data: includeFrame ? captureCopyrightPreviewFrame() : null,
            preview_url: includeFrame ? (preview?.currentSrc || preview?.src || '') : '',
            fingerprintConfig: readCopyrightFingerprintConfig(localStorage),
        };
    };

    const renderCopyrightReport = (report) => {
        if (!copyrightCard || !report) return;
        copyrightCard.dataset.risk = report.overall_risk || 'low';
        if (copyrightBadge) {
            copyrightBadge.dataset.risk = report.overall_risk || 'low';
            copyrightBadge.innerHTML = `<i class="cr-status-dot"></i><span>${report.badge_label || 'An toàn'}</span>`;
        }
        const riskVi = level => (level === 'high' ? 'Nguy cơ cao' : level === 'medium' ? 'Cần lưu ý' : 'An toàn');
        if (copyrightMusicPill) {
            copyrightMusicPill.dataset.risk = report.music_risk || 'low';
            copyrightMusicPill.innerHTML = `${copyrightIconSvg('music', 13)}<span>Nhạc: ${riskVi(report.music_risk)} (${report.music_score || 0}%)</span>`;
        }
        if (copyrightVisualPill) {
            copyrightVisualPill.dataset.risk = report.visual_risk || 'low';
            copyrightVisualPill.innerHTML = `${copyrightIconSvg('film', 13)}<span>Hình ảnh: ${riskVi(report.visual_risk)} (${report.visual_score || 0}%)</span>`;
        }
        if (copyrightMusicNote) {
            const noteText = report.scan_note || report.detected_music || '';
            copyrightMusicNote.textContent = noteText ? `· ${noteText}` : '';
        }
        if (copyrightWarnings) {
            copyrightWarnings.replaceChildren();
            const items = [
                ...(Array.isArray(report.warnings) ? report.warnings : []),
                ...(Array.isArray(report.recommendations) ? report.recommendations.slice(0, 2) : []),
            ];
            items.slice(0, 4).forEach(msg => {
                const li = document.createElement('li');
                li.textContent = msg;
                copyrightWarnings.appendChild(li);
            });
        }
        if (copyrightFixBtn) {
            const isSrt = outputFormat?.value === 'srt';
            copyrightFixBtn.hidden = isSrt || (report.overall_risk === 'low' && getActiveMode() === 'voiceover');
        }
    };

    const refreshCopyrightEvaluation = () => {
        const payload = collectCopyrightCheckPayload();
        const localReport = analyzeVideoCopyrightRisk(payload);
        if (payload.output_format !== 'srt' && latestAiCopyrightReport?.ai_scanned) {
            const isVolumeOrModeWarning = (msg) => (
                /Âm lượng gốc đang để khá cao|Chỉ Phụ đề \(Sub\)|giảm âm gốc|audio fingerprint/i.test(String(msg || ''))
                || (localReport.music_risk === 'low' && /Nguy cơ cao dính bản quyền Âm nhạc/i.test(String(msg || '')))
            );
            const aiNotes = (Array.isArray(latestAiCopyrightReport.warnings) ? latestAiCopyrightReport.warnings : [])
                .filter(w => w && !isVolumeOrModeWarning(w) && !localReport.warnings.includes(w))
                .slice(0, 1);
            renderCopyrightReport({
                ...localReport,
                detected_music: latestAiCopyrightReport.detected_music || localReport.detected_music,
                scan_note: latestAiCopyrightReport.scan_note || '',
                warnings: [
                    ...localReport.warnings,
                    ...aiNotes,
                ],
            });
        } else {
            renderCopyrightReport(localReport);
        }
    };
    dialog._refreshCopyrightEvaluation = refreshCopyrightEvaluation;

    const secondarySubStatus = dialog.querySelector('#processSecondarySubStatus');
    const secondarySubPreviewList = dialog.querySelector('#processSecondarySubPreviewList');
    const autoSecondarySubBtn = dialog.querySelector('#processAutoSecondarySubBtn');
    const scanSecondarySubBtn = dialog.querySelector('#processScanSecondarySubBtn');
    const clearSecondarySubBtn = dialog.querySelector('#processClearSecondarySubBtn');
    if (secondarySubStatus) secondarySubStatus.textContent = '';

    const readSecondarySubRegion = () => {
        const read = suffix => Number(dialog.querySelector(`#processSecondarySub${suffix}`)?.value || '');
        const raw = ['X', 'Y', 'Width', 'Height'].map(read);
        if (!raw.every(Number.isFinite) || raw[2] <= 0 || raw[3] <= 0) return null;
        return { x: Math.max(0, raw[0]), y: Math.max(0, raw[1]), width: raw[2], height: raw[3] };
    };

    const renderSecondarySubPreview = () => {
        if (!secondarySubPreviewList) return;
        if (!secondarySubRows.length) {
            secondarySubPreviewList.hidden = true;
            secondarySubPreviewList.replaceChildren();
            return;
        }
        secondarySubPreviewList.hidden = false;
        secondarySubPreviewList.replaceChildren(
            ...secondarySubRows.slice(0, 20).map((row, idx) => {
                const item = document.createElement('div');
                item.className = 'process-secondary-sub-row';
                const time = document.createElement('small');
                time.textContent = `${Number(row.start || 0).toFixed(1)}s–${Number(row.end || 0).toFixed(1)}s`;
                const textInput = document.createElement('input');
                textInput.type = 'text';
                textInput.value = String(row.translated_text || row.text || '');
                textInput.setAttribute('aria-label', `Chữ phụ ${idx + 1}`);
                textInput.oninput = () => {
                    secondarySubRows[idx].translated_text = textInput.value;
                };
                item.append(time, textInput);
                return item;
            }),
        );
    };
    renderSecondarySubPreview();

    const scanSecondarySubRegion = async () => {
        const secRegion = readSecondarySubRegion();
        const { w: vidW, h: vidH } = resolveVideoPixelSpace();
        if (!secRegion || !vidW || !vidH) {
            if (secondarySubStatus) secondarySubStatus.textContent = 'Hãy kéo chọn vùng chữ phụ (No Voice) hoặc bấm AI dò vùng chữ phụ trước.';
            return [];
        }
        if (!video.downloaded) {
            if (secondarySubStatus) secondarySubStatus.textContent = 'Hãy bấm "Tải video để xem trước" trước khi quét chữ phụ.';
            return [];
        }
        if (scanSecondarySubBtn) {
            scanSecondarySubBtn.disabled = true;
            scanSecondarySubBtn.textContent = 'Đang quét & dịch…';
        }
        if (secondarySubStatus) secondarySubStatus.textContent = 'Đang đọc chữ phụ trong vùng đã chọn (chỉ tạo chữ dịch, không đọc Voice)…';
        try {
            const ocrRes = await requestJson(`/api/preview/subtitles/${encodeURIComponent(video.video_id)}`, {
                method: 'POST',
                timeoutMs: 15 * 60 * 1000,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    channel: video.channel || 'default',
                    region: {
                        x: Math.min(1, Math.max(0, secRegion.x / vidW)),
                        y: Math.min(1, Math.max(0, secRegion.y / vidH)),
                        width: Math.min(1, Math.max(0.02, secRegion.width / vidW)),
                        height: Math.min(1, Math.max(0.02, secRegion.height / vidH)),
                    },
                    language: dialog.querySelector('#processOcrLanguage')?.value || 'auto',
                    fps: Number(dialog.querySelector('#processOcrFps')?.value || 2),
                    min_confidence: Number(dialog.querySelector('#processOcrConfidence')?.value || 0.45),
                    parallelism: Number(dialog.querySelector('#processOcrParallelism')?.value || 2),
                    use_gpu: !!dialog.querySelector('#processOcrUseGpu')?.checked,
                }),
            });
            const lines = Array.isArray(ocrRes?.lines) ? ocrRes.lines.filter(l => l && String(l.text || '').trim()) : [];
            if (!lines.length) {
                secondarySubRows = [];
                renderSecondarySubPreview();
                if (secondarySubStatus) secondarySubStatus.textContent = 'Không thấy chữ nào trong vùng đã chọn.';
                return [];
            }
            const normalizedLines = lines.map((line, index) => ({
                ...line,
                id: Number.isInteger(Number(line.id)) && Number(line.id) > 0 ? Number(line.id) : (index + 1),
            }));
            const sourceLanguage = dialog.querySelector('#processOcrLanguage')?.value || 'auto';
            const targetLanguage = dialog.querySelector('#processTargetLanguage')?.value || 'vi';
            const translatedRows = [];
            for (let offset = 0; offset < normalizedLines.length; offset += 16) {
                const batch = normalizedLines.slice(offset, offset + 16);
                const transRes = (sourceLanguage !== 'auto' && sourceLanguage === targetLanguage)
                    ? { translations: batch.map(l => ({ id: l.id, text: l.text })) }
                    : await requestJson('/api/preview/subtitle-translation', {
                        method: 'POST',
                        timeoutMs: 180000,
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            source_language: sourceLanguage,
                            target_language: targetLanguage,
                            translation_model: dialog.querySelector('#processTranslationModel')?.value || 'gemini-3.1-flash-lite',
                            lines: batch.map(l => ({ id: l.id, text: l.text })),
                        }),
                    });
                const map = new Map((transRes?.translations || []).map(item => [String(item.id), String(item.text || '').trim()]));
                batch.forEach(line => {
                    translatedRows.push({
                        start: Number(line.start || 0),
                        end: Number(line.end || 0),
                        text: String(line.text || '').trim(),
                        translated_text: map.get(String(line.id)) || String(line.text || '').trim(),
                    });
                });
            }
            secondarySubRows = translatedRows;
            renderSecondarySubPreview();
            if (secondarySubStatus) {
                secondarySubStatus.textContent = `Đã dịch ${translatedRows.length} câu chữ phụ (chỉ hiện chữ, không đọc Voice).`;
            }
            return translatedRows;
        } catch (err) {
            if (secondarySubStatus) secondarySubStatus.textContent = err?.message || 'Chưa quét được vùng chữ phụ.';
            return [];
        } finally {
            if (scanSecondarySubBtn) {
                scanSecondarySubBtn.disabled = false;
                scanSecondarySubBtn.innerHTML = `${uiIcon('captions', 15)} Quét &amp; dịch thử`;
            }
        }
    };

    if (autoSecondarySubBtn) {
        autoSecondarySubBtn.onclick = async () => {
            if (!preview.videoWidth || !video.downloaded) {
                if (secondarySubStatus) secondarySubStatus.textContent = 'Hãy tải video về máy trước khi AI dò vùng chữ phụ.';
                return;
            }
            const frameData = captureCopyrightPreviewFrame();
            if (!frameData) {
                if (secondarySubStatus) secondarySubStatus.textContent = 'Chưa chụp được khung hình. Hãy phát video tới đoạn có chữ phụ rồi thử lại.';
                return;
            }
            autoSecondarySubBtn.disabled = true;
            autoSecondarySubBtn.textContent = 'AI đang dò chữ phụ…';
            if (secondarySubStatus) secondarySubStatus.textContent = 'Đang nhờ Gemini Vision loại trừ vùng chữ chính và tìm vùng chữ phụ / chữ bay…';
            try {
                const mainBox = readBoxFromPrefix('processBlur');
                const mainZonePct = mainBox
                    ? {
                        x: Math.round((mainBox.x / preview.videoWidth) * 100),
                        y: Math.round((mainBox.y / preview.videoHeight) * 100),
                        w: Math.round((mainBox.width / preview.videoWidth) * 100),
                        h: Math.round((mainBox.height / preview.videoHeight) * 100),
                    }
                    : { x: 5, y: 70, w: 90, h: 26 };

                const res = await requestJson('/api/assistant', {
                    method: 'POST',
                    timeoutMs: 45000,
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        message: `Vùng CHỮ CHÍNH (phụ đề chính) ĐÃ ĐƯỢC XÁC ĐỊNH ở vùng: x=${mainZonePct.x}%, y=${mainZonePct.y}%, width=${mainZonePct.w}%, height=${mainZonePct.h}%.\nHÃY BỎ QUA HOÀN TOÀN chữ nằm trong vùng chữ chính đó!\nChỉ tìm DÒNG CHỮ PHỤ / CHÚ THÍCH / THOẠI BAY CÒN LẠI nằm NGOÀI vùng chữ chính (ví dụ: ở góc trên, giữa màn hình, bên trái/phải, bảng hiệu, chú thích nhân vật). Trả về đúng 4 số phần trăm: x%, y%, width%, height% (ví dụ: 12, 10, 45, 12). Nếu ngoài vùng chữ chính ra không còn chữ nào khác, trả lời đúng chữ "khong_co".`,
                        kind: 'question',
                        mode: 'subtitle',
                        image_data: frameData,
                        video_context: {
                            title: video.title || video.video_id,
                            width: preview.videoWidth,
                            height: preview.videoHeight,
                        },
                    }),
                });
                const answer = String(res?.answer || '');
                const nums = answer.match(/\d+(?:\.\d+)?/g)?.map(Number) || [];
                if (nums.length >= 4 && !/khong_co|không có/i.test(answer)) {
                    const [xp, yp, wp, hp] = nums;
                    const overlapX = Math.max(0, Math.min(xp + wp, mainZonePct.x + mainZonePct.w) - Math.max(xp, mainZonePct.x));
                    const overlapY = Math.max(0, Math.min(yp + hp, mainZonePct.y + mainZonePct.h) - Math.max(yp, mainZonePct.y));
                    const overlapRatio = (overlapX * overlapY) / Math.max(1, wp * hp);
                    if (overlapRatio > 0.55) {
                        if (secondarySubStatus) secondarySubStatus.textContent = 'AI chỉ thấy chữ nằm trong vùng chữ chính phía dưới, chưa thấy chữ phụ ở vị trí khác. Hãy tua tới đoạn có chữ bay rồi thử lại hoặc tự kéo vùng.';
                        return;
                    }
                    const rx = Math.round((Math.max(0, Math.min(95, xp)) / 100) * preview.videoWidth);
                    const ry = Math.round((Math.max(0, Math.min(95, yp)) / 100) * preview.videoHeight);
                    const rw = Math.round((Math.max(5, Math.min(100 - xp, wp)) / 100) * preview.videoWidth);
                    const rh = Math.round((Math.max(4, Math.min(100 - yp, hp)) / 100) * preview.videoHeight);
                    set('processSecondarySubX', rx);
                    set('processSecondarySubY', ry);
                    set('processSecondarySubWidth', rw);
                    set('processSecondarySubHeight', rh);
                    pickMode = 'sub_novoice';
                    syncPickButtons();
                    syncSelectionFromFields();
                    if (secondarySubStatus) secondarySubStatus.textContent = `AI đã chọn vùng chữ phụ ngoài vùng chính (${rx}, ${ry}, ${rw}×${rh}). Bấm "Quét & dịch thử" hoặc kéo chỉnh lại khung xanh dương.`;
                } else {
                    if (secondarySubStatus) secondarySubStatus.textContent = 'Ngoài vùng chữ chính ra AI chưa thấy chữ phụ ở khung hình này. Tua tới đoạn có chữ bay rồi thử lại hoặc tự kéo vùng.';
                }
            } catch (err) {
                if (secondarySubStatus) secondarySubStatus.textContent = err?.message || 'Chưa kết nối Gemini để AI tự dò vùng.';
            } finally {
                autoSecondarySubBtn.disabled = false;
                autoSecondarySubBtn.innerHTML = `${uiIcon('sparkles', 15)} AI dò vùng chữ phụ`;
            }
        };
    }

    if (scanSecondarySubBtn) {
        scanSecondarySubBtn.onclick = () => { void scanSecondarySubRegion(); };
    }
    if (clearSecondarySubBtn) {
        clearSecondarySubBtn.onclick = () => {
            ['X', 'Y', 'Width', 'Height'].forEach(s => set(`processSecondarySub${s}`, ''));
            secondarySubRows = [];
            renderSecondarySubPreview();
            if (pickMode === 'sub_novoice') {
                selectedRect = null;
                drawSelection();
            }
            if (secondarySubStatus) secondarySubStatus.textContent = 'Đã xóa vùng chữ phụ.';
        };
    }

    if (copyrightScanBtn) {
        copyrightScanBtn.onclick = async () => {
            if (!isCurrent()) return;
            copyrightScanBtn.disabled = true;
            copyrightScanBtn.innerHTML = `${copyrightIconSvg('scan', 14)}<span>Đang quét Nhạc &amp; Hình…</span>`;
            if (copyrightMusicNote) {
                copyrightMusicNote.textContent = '· Đang gửi AI Gemini phân tích bản quyền…';
            }
            try {
                const report = await checkVideoCopyrightWithEngine(requestJson, {
                    ...collectCopyrightCheckPayload({ includeFrame: true }),
                    use_ai: true,
                });
                if (!isCurrent()) return;
                latestAiCopyrightReport = report;
                renderCopyrightReport(report);
            } finally {
                if (isCurrent()) {
                    copyrightScanBtn.disabled = false;
                    copyrightScanBtn.innerHTML = `${copyrightIconSvg('scan', 14)}<span>Quét sâu Nhạc &amp; Hình (AI)</span>`;
                }
            }
        };
    }

    if (copyrightFixBtn) {
        copyrightFixBtn.onclick = () => {
            setActiveMode('voiceover');
            set('processOutputFormat', 'video');
            outputFormat?.dispatchEvent(new Event('change', { bubbles: true }));
            set('processOriginalVolume', 0.05);
            dialog.querySelector('#processOriginalVolume')?.dispatchEvent(new Event('change', { bubbles: true }));
            set('processVoiceVolume', 1.15);
            dialog.querySelector('#processVoiceVolume')?.dispatchEvent(new Event('change', { bubbles: true }));
            const brandBlur = dialog.querySelector('#processAutoBrandBlur');
            if (brandBlur) {
                brandBlur.checked = true;
                brandBlur.dispatchEvent(new Event('change', { bubbles: true }));
            }
            const antiReuse = dialog.querySelector('#processAntiReuse');
            if (antiReuse) {
                antiReuse.checked = true;
                antiReuse.dispatchEvent(new Event('change', { bubbles: true }));
            }
            const vocalSep = dialog.querySelector('#processVocalSeparation');
            if (vocalSep) {
                vocalSep.checked = true;
                vocalSep.dispatchEvent(new Event('change', { bubbles: true }));
            }
            const eraseSel = dialog.querySelector('#processEraseMode');
            if (eraseSel && eraseSel.value === 'blur') {
                eraseSel.value = 'delogo';
                eraseSel.dispatchEvent(new Event('change', { bubbles: true }));
            }
            syncModeAndOutputFormat();
            if (copyrightMusicNote) {
                copyrightMusicNote.textContent = '· Đã bật Né Bản Quyền (Âm gốc 5% · Tách SFX · Delogo không mờ · Anti-Reuse).';
            }
            dialog._scheduleSaveLastConfig?.();
        };
    }

    const shortsQuickBtn = dialog.querySelector('#processShortsQuickBtn');
    if (shortsQuickBtn) {
        shortsQuickBtn.onclick = () => {
            set('processOutputFormat', 'video');
            set('processAspectRatio', 'shorts');
            set('processSubtitleStyle', 'bold');
            set('processEraseMode', 'delogo');
            const antiReuse = dialog.querySelector('#processAntiReuse');
            if (antiReuse) {
                antiReuse.checked = true;
                antiReuse.dispatchEvent(new Event('change', { bubbles: true }));
            }
            ['processOutputFormat', 'processAspectRatio', 'processSubtitleStyle', 'processEraseMode'].forEach(id => {
                dialog.querySelector(`#${id}`)?.dispatchEvent(new Event('change', { bubbles: true }));
            });
            syncModeAndOutputFormat();
            dialog._scheduleSaveLastConfig?.();
            if (copyrightMusicNote) {
                copyrightMusicNote.textContent = '· Đã áp dụng nhanh Preset Shorts 9:16 Viral (Chữ Bold · Delogo · Anti-Reuse).';
            }
        };
    }

    configForm.addEventListener('change', refreshCopyrightEvaluation, { signal });
    configForm.addEventListener('input', refreshCopyrightEvaluation, { signal });
    syncModeAndOutputFormat();

    dialog.querySelector('form').onsubmit = async event => {
        event.preventDefault();
        if (submitting || !isCurrent()) return;
        submitting = true;
        const submitButton = dialog.querySelector('#runProcessConfig');
        submitButton.disabled = true;
        configForm.setAttribute('aria-busy', 'true');
        try {
        if (!transcriptConfirmed) {
            const scanVideoSubtitles = transcriptSource?.value === 'video_subtitles';
            if (manualOcrRows.length && (!recognitionComplete || transcriptSignature !== currentTranscriptSignature())) { manualOcrRows = []; recognitionComplete = false; }
            if (scanVideoSubtitles && (dialog.dataset.previewState !== 'ready' || !preview.videoWidth || !selectedRect)) {
                inspector.select('ocr');
                if (ocrStatus) ocrStatus.textContent = 'Để quét phụ đề gắn trên hình, hãy tải video, chọn “Chọn vùng phụ đề trên video” và khoanh vùng trước.';
                return;
            }
            if (!manualOcrRows.length) {
                deletedTranscriptIds.clear();
                skipReviewRequested = false;
                previewAbortController = new AbortController();
                const originalButtonLabel = submitButton.textContent;
                submitButton.textContent = 'Đang nhận diện…';
                setReviewProgress(0, 0); setReviewProgress(1, 0); setReviewProgress(2, 0);
                if (reviewStatus) reviewStatus.textContent = scanVideoSubtitles
                    ? 'Đang đọc chữ phụ đề trong vùng đã chọn…'
                    : 'Đang nhận diện lời thoại từ âm thanh. Video dài có thể mất vài phút…';
                if (reviewConfirm) reviewConfirm.disabled = true;
                if (reviewSkip) reviewSkip.hidden = false;
                setReviewStage(0);
                translationReady = false;
                renderManualOcrRows('Đang nhận diện. Bản dịch tiếng Việt sẽ xuất hiện sau bước này.');
                void syncReviewPreview();
                reviewDialog.showModal();
                const recognitionStartedAt = Date.now();
                statusTimer = window.setInterval(() => {
                    if (!reviewStatus) return;
                    const elapsedSeconds = Math.floor((Date.now() - recognitionStartedAt) / 1000);
                    const elapsed = elapsedSeconds >= 60
                        ? `${Math.floor(elapsedSeconds / 60)} phút ${elapsedSeconds % 60} giây`
                        : `${elapsedSeconds} giây`;
                    reviewStatus.textContent = scanVideoSubtitles
                        ? `Local Engine đang quét phụ đề bằng OCR · ${elapsed}. Thời gian tùy độ dài video và FPS.`
                        : `Local Engine đang nhận diện lời thoại bằng Whisper · ${elapsed}. Các câu sẽ hiện dần khi được quét.`;
                }, 5000);
                try {
                    let result;
                    if (scanVideoSubtitles) {
                        result = await requestJson(`/api/preview/subtitles/${encodeURIComponent(video.video_id)}`, {
                            method: 'POST', timeoutMs: 30 * 60 * 1000,
                            signal: previewAbortController.signal,
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({
                                channel: video.channel || 'default',
                                region: { x: selectedRect.x / preview.videoWidth, y: selectedRect.y / preview.videoHeight,
                                    width: selectedRect.width / preview.videoWidth, height: selectedRect.height / preview.videoHeight },
                                language: dialog.querySelector('#processOcrLanguage')?.value || 'auto',
                                fps: Number(dialog.querySelector('#processOcrFps')?.value || 2),
                                min_confidence: Number(dialog.querySelector('#processOcrConfidence')?.value || .45),
                                parallelism: Number(dialog.querySelector('#processOcrParallelism')?.value || 2),
                                use_gpu: !!dialog.querySelector('#processOcrUseGpu')?.checked,
                            }),
                        });
                        if (skipReviewRequested) return;
                        setReviewProgress(0, 100);
                    } else {
                        result = await requestJson(`/api/preview/transcript/${encodeURIComponent(video.video_id)}`, {
                            method: 'POST', timeoutMs: 30 * 60 * 1000,
                            signal: previewAbortController.signal,
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ channel: video.channel || 'default', source_language: dialog.querySelector('#processSourceLanguage')?.value || 'auto' }),
                        });
                        if (skipReviewRequested) return;
                        if (result.task_id) {
                            const taskPath = `/api/preview/transcript/${encodeURIComponent(video.video_id)}/${encodeURIComponent(result.task_id)}`;
                            let task = result;
                            while (task.status === 'processing') {
                                if (skipReviewRequested) return;
                                mergeLiveTranscriptLines(task.lines);
                                const percent = Number(task.progress) || 0;
                                setReviewProgress(0, percent);
                                const processed = Number(task.processed_seconds) || 0;
                                const total = Number(task.total_seconds) || Number(video.duration_seconds || video.duration) || 0;
                                const formatClock = seconds => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
                                const positionText = total > 0 ? `Đã quét ${formatClock(processed)} / ${formatClock(total)}` : 'Đang đọc audio';
                                const lineCount = Number(task.line_count ?? task.lines?.length) || 0;
                                const elapsedSeconds = Math.floor((Date.now() - recognitionStartedAt) / 1000);
                                const elapsed = elapsedSeconds >= 60 ? `${Math.floor(elapsedSeconds / 60)} phút ${elapsedSeconds % 60} giây` : `${elapsedSeconds} giây`;
                                if (reviewStatus) reviewStatus.textContent = `${task.message || 'Đang nhận diện lời thoại'} · ${percent}% · ${lineCount} câu · ${positionText} · ${elapsed}`;
                                const positionLabel = reviewDialog?.querySelector('#processTranscriptScanPosition');
                                if (positionLabel) positionLabel.textContent = `${positionText} · ${percent}%`;
                                if (reviewPreview?.readyState >= 1 && processed > 1 && Math.abs(reviewPreview.currentTime - processed) > 3) {
                                    try { reviewPreview.currentTime = Math.max(0, processed - 0.2); } catch {}
                                }
                                task = await requestJson(taskPath, { method: 'GET', timeoutMs: 15000, signal: previewAbortController.signal });
                            }
                            if (skipReviewRequested) return;
                            mergeLiveTranscriptLines(task.lines);
                            if (task.status === 'error') throw new Error(task.error || 'Không nhận diện được lời thoại.');
                            result = task;
                        } else {
                            // Older Local Engine versions return all recognized lines in one response.
                            setReviewProgress(0, 100);
                        }
                    }
                    if (skipReviewRequested) return;
                    if (Array.isArray(result.lines) && !manualOcrRows.length) {
                        manualOcrRows = result.lines.map((line, index) => ({ ...line, id: Number(line.id ?? index + 1) }));
                    }
                    transcriptSignature = currentTranscriptSignature();
                    renderManualOcrRows();
                    if (!manualOcrRows.length) throw new Error('Không tìm thấy câu thoại/phụ đề để duyệt. Kiểm tra âm thanh hoặc thử OCR.');
                    setReviewProgress(0, 100); setReviewProgress(1, 0);
                    if (statusTimer) window.clearInterval(statusTimer);
                    recognitionComplete = true;
                    if (reviewStatus) reviewStatus.textContent = `${manualOcrRows.length} câu đã nhận diện bằng ${scanVideoSubtitles ? 'OCR' : 'Whisper'}. Đang chuẩn bị bản dịch tiếng Việt…`;
                    setReviewStage(1);
                    if (ocrStatus) ocrStatus.textContent = `Đã nhận diện ${manualOcrRows.length} câu. Bạn có thể sửa ở bước kiểm tra phụ đề.`;
                    await translateReviewRows();
                } catch (error) {
                    if (skipReviewRequested) return;
                    const message = ocrErrorMessage(error);
                    renderManualOcrRows('Chưa có câu thoại để duyệt. Kiểm tra lỗi phía trên, rồi thử lại hoặc bỏ qua bước kiểm tra.');
                    setReviewStage(-1);
                    if (reviewStatus) reviewStatus.textContent = `Chưa nhận diện được: ${message}`;
                    if (ocrStatus) ocrStatus.textContent = message;
                    if (reviewSkip) reviewSkip.hidden = false;
                } finally {
                    if (statusTimer) window.clearInterval(statusTimer);
                    submitButton.textContent = originalButtonLabel;
                }
                if (!manualOcrRows.length) return;
                return;
            }
            renderManualOcrRows();
            setReviewStage(1);
            if (reviewStatus) reviewStatus.textContent = `${manualOcrRows.length} câu đã nhận diện. Đang mở bản dịch để duyệt.`;
            void syncReviewPreview();
            reviewDialog.showModal();
            await translateReviewRows();
            return;
        }
        clearTimeout(lastConfigSaveTimer);
        if (autoRememberCheckbox?.checked !== false) {
            void writeLastConfig(localStorage, requestJson, {
                config: normalizeConfigForLastSaved(collectPresetConfig()),
                presetName: presetSelect?.value || '',
            });
        }
        const value = id => dialog.querySelector(`#${id}`)?.value || '';
        const blur = {};
        [['x', 'X'], ['y', 'Y'], ['width', 'Width'], ['height', 'Height']].forEach(([key, suffix]) => {
            if (value(`processBlur${suffix}`) !== '') blur[key] = Number(value(`processBlur${suffix}`));
        });
        const blur_intervals = [...dialog.querySelectorAll('.blur-interval-row')]
            .map(row => ({
                start: Number(row.querySelector('.blur-start').value),
                end: Number(row.querySelector('.blur-end').value),
                x: Number(value('processCustomBlurX') || 0),
                y: Number(value('processCustomBlurY') || 0),
                width: Number(value('processCustomBlurWidth') || 0),
                height: Number(value('processCustomBlurHeight') || 0),
            }))
            .filter(item => Number.isFinite(item.start) && Number.isFinite(item.end) && item.end > item.start);
        const logoFile = dialog.querySelector('#processLogoFile')?.files?.[0];
        let logoData = dialog._logoData || null;
        if (logoFile) {
            logoData = await new Promise(resolve => {
                const reader = new FileReader();
                reader.onload = () => resolve(String(reader.result || ''));
                reader.onerror = () => resolve(null);
                reader.readAsDataURL(logoFile);
            });
            if (!isCurrent()) return;
            dialog._logoData = logoData;
            dialog._logoFilename = logoFile.name;
        }
        let logoFilename = logoFile?.name || dialog._logoFilename || null;
        if (logoData && /^data:image\/svg\+xml/i.test(logoData)) {
            logoData = await rasterizeSvgToPngDataUrl(logoData);
            if (!isCurrent()) return;
            dialog._logoData = logoData;
            if (logoFilename) logoFilename = logoFilename.replace(/\.svg$/i, '.png');
            dialog._logoFilename = logoFilename;
        }
        const musicUrl = value('processMusicUrl').trim();
        if (musicUrl && !/^https?:\/\/\S+$/i.test(musicUrl)) {
            musicUrlInput?.setCustomValidity('Link nhạc phải bắt đầu bằng http:// hoặc https://.');
            musicUrlInput?.reportValidity();
            return;
        }
        const musicFile = dialog.querySelector('#processMusicFile')?.files?.[0];
        let musicData = null;
        if (musicFile) {
            musicData = await new Promise(resolve => {
                const reader = new FileReader();
                reader.onload = () => resolve(String(reader.result || ''));
                reader.onerror = () => resolve(null);
                reader.readAsDataURL(musicFile);
            });
        }
        const reviewedTranscript = manualOcrRows.length ? [...ocrLines.querySelectorAll('.process-ocr-line')].map(row => ({
            start: Number(row.querySelector('.ocr-line-start')?.value),
            end: Number(row.querySelector('.ocr-line-end')?.value),
            text: manualOcrRows[Number(row.dataset.index)]?.text || '',
            translated_text: row.querySelector('.ocr-line-translation')?.value.trim() || '',
        })).filter(line => line.text && line.translated_text && Number.isFinite(line.start) && Number.isFinite(line.end) && line.end > line.start) : [];
        const secSubRegion = readSecondarySubRegion();
        let finalSecondarySubtitles = secondarySubRows.filter(line => line && (line.translated_text || line.text));
        if (secSubRegion && !finalSecondarySubtitles.length && video.downloaded && (value('processOutputFormat') || 'video') !== 'srt') {
            finalSecondarySubtitles = await scanSecondarySubRegion();
        }
        const config = {
            preview_seconds: value('processPreviewSeconds') ? Number(value('processPreviewSeconds')) : null,
            subtitle_font_size: value('processFontSize') ? Number(value('processFontSize')) : null,
            source_language: value('processSourceLanguage') || 'auto',
            target_language: value('processTargetLanguage') || 'vi',
            translation_model: value('processTranslationModel') || 'gemini-3.6-flash',
            translation_tone: value('processTranslationTone') || 'faithful',
            transcript_source: value('processTranscriptSource') || 'audio',
            manual_transcript: reviewedTranscript.length ? reviewedTranscript : null,
            output_format: value('processOutputFormat') || 'video',
            srt_language_mode: value('processSrtLanguageMode') || 'bilingual',
            ocr_region: dialog._ocrRegion || null,
            ocr_language: value('processOcrLanguage') || 'auto',
            ocr_fps: Number(value('processOcrFps') || 2),
            ocr_min_confidence: Number(value('processOcrConfidence') || 0.45),
            ocr_parallelism: Number(value('processOcrParallelism') || 2),
            ocr_use_gpu: !!dialog.querySelector('#processOcrUseGpu')?.checked,
            gpu_boost_level: Number(value('processBoostGpuLevel') === '' ? 50 : value('processBoostGpuLevel')),
            boost_gpu: Number(value('processBoostGpuLevel') === '' ? 50 : value('processBoostGpuLevel')) > 0,
            stability_mode: true,
            ocr_merge_similar: !!dialog.querySelector('#processOcrMergeSimilar')?.checked,
            ocr_similarity_threshold: Number(value('processOcrSimilarity') || 0.82),
            subtitle_style: value('processSubtitleStyle') || 'minimal',
            subtitle_box_color: (value('processSubtitleBoxColor') || '').trim() || null,
            subtitle_animation: value('processSubtitleAnimation') || 'none',
            subtitle_highlight_color: (value('processSubtitleHighlightColor') || '#facc15').trim() || '#facc15',
            subtitle_keyword_highlight: !!dialog.querySelector('#processSubtitleKeywordHighlight')?.checked,
            bilingual_burn_in: !!dialog.querySelector('#processBilingualBurnIn')?.checked,
            subtitle_y_pct: value('processSubtitleYPct') !== '' ? Number(value('processSubtitleYPct')) : null,
            original_volume: (() => {
                const rawOrig = value('processOriginalVolume');
                const parsed = Number(rawOrig);
                return rawOrig !== '' && Number.isFinite(parsed)
                    ? Math.min(2, Math.max(0, parsed))
                    : defaultOrigVolume;
            })(),
            voice_volume: Number(value('processVoiceVolume') || 1),
            tts_speed: Number(value('processTtsSpeed') || 1.00),
            voice: value('processVoice'),
            music_url: musicUrl || null,
            music_data: musicData,
            music_filename: musicFile?.name || null,
            music_volume: (() => {
                const selected = Number(value('processMusicVolume'));
                return Number.isFinite(selected) ? Math.min(2, Math.max(0, selected)) : 0.25;
            })(),
            audio_ducking: dialog.querySelector('#processAudioDucking')?.checked !== false,
            ducking_level: (() => {
                const d = Number(value('processDuckingLevel'));
                return Number.isFinite(d) ? Math.min(0.95, Math.max(0.15, d)) : 0.65;
            })(),
            voice_enhance: value('processVoiceEnhance') || 'none',
            voice_loudnorm: !!dialog.querySelector('#processVoiceLoudnorm')?.checked,
            dubbing_length_sync: dialog.querySelector('#processDubbingLengthSync')?.checked !== false,
            voice_pitch: (() => {
                const p = Number(value('processVoicePitch'));
                return Number.isFinite(p) ? Math.min(6, Math.max(-6, p)) : 0;
            })(),
            tts_pronunciation_dict: (value('processTtsPronunciationDict') || '').trim() || null,
            auto_character_vision: !!dialog.querySelector('#processAutoCharacterVision')?.checked,
            character_voice_map: dialog._characterRoster && Array.isArray(dialog._characterRoster.characters) && dialog._characterRoster.characters.length
                ? {
                    characters: dialog._characterRoster.characters.map(({ avatar_data_url, ...rest }) => rest),
                    cue_map: dialog._characterRoster.cue_map || {},
                }
                : null,
            auto_brand_blur: !!dialog.querySelector('#processAutoBrandBlur')?.checked,
            anti_reuse: !!dialog.querySelector('#processAntiReuse')?.checked,
            anti_reuse_zoom: 1.04,
            anti_reuse_speed: 1.03,
            anti_reuse_mirror: !!dialog.querySelector('#processAntiReuseMirror')?.checked,
            anti_reuse_color: !!dialog.querySelector('#processAntiReuseColor')?.checked,
            vocal_separation: !!dialog.querySelector('#processVocalSeparation')?.checked,
            trim_silence: !!dialog.querySelector('#processTrimSilence')?.checked,
            multi_voice: !!dialog.querySelector('#processMultiVoice')?.checked,
            secondary_voice: value('processSecondaryVoice') || 'Nam Minh',
            bgm_mood: value('processBgmMood') || null,
            outro_cta_enabled: !!dialog.querySelector('#processOutroCtaEnabled')?.checked,
            outro_cta_text: value('processOutroCtaText')?.trim() || null,
            floating_tag_enabled: Boolean(value('processFloatingTagText')?.trim()),
            floating_tag_text: value('processFloatingTagText')?.trim() || null,
            clean_video_mode: value('processCleanVideoMode') || 'inpaint',
            clean_video_scope: value('processCleanVideoScope') || 'all',
            clean_video_model: value('processCleanVideoModel') || 'lama',
            blur_mode: value('processEraseMode') || 'blur',
            glossary: value('processGlossary')?.trim() || null,
            auto_glossary: dialog.querySelector('#processAutoGlossary')?.checked !== false,
            thumbnail_template: (() => {
                if (!dialog.querySelector('#processAutoThumbEnabled')?.checked) return null;
                const presetVal = value('processAutoThumbPreset') || 'review';
                try {
                    const saved = JSON.parse(localStorage.getItem('reupai:thumb-layouts-v1') || '[]');
                    const custom = Array.isArray(saved) ? saved.find((x) => x?.id === presetVal) : null;
                    if (custom) return { ...custom, enabled: true, auto_ctr: true };
                } catch {}
                return { enabled: true, preset: presetVal, auto_ctr: true };
            })(),
            source_subtitle_mode: dialog.querySelector('#processSourceNoSub')?.checked ? 'none' : 'auto',
            aspect_ratio: value('processAspectRatio') || null,
            blur_preset: value('processBlurPreset') || null,
            logo_size: value('processLogoSize') ? Number(value('processLogoSize')) : null,
            logo_width: value('processLogoWidth') ? Number(value('processLogoWidth')) : null,
            logo_height: value('processLogoHeight') ? Number(value('processLogoHeight')) : null,
            logo_x: value('processLogoX') ? Number(value('processLogoX')) : null,
            logo_y: value('processLogoY') ? Number(value('processLogoY')) : null,
            blur_region: Object.keys(blur).length ? blur : null,
            custom_blur_region: ['x', 'y', 'width', 'height'].every(key => value(`processCustomBlur${key[0].toUpperCase()}${key.slice(1)}`) !== '')
                ? {
                    x: Number(value('processCustomBlurX')),
                    y: Number(value('processCustomBlurY')),
                    width: Number(value('processCustomBlurWidth')),
                    height: Number(value('processCustomBlurHeight')),
                }
                : null,
            secondary_sub_region: secSubRegion,
            secondary_sub_blur: !!dialog.querySelector('#processSecondarySubBlur')?.checked,
            secondary_sub_style: value('processSecondarySubStyle') || 'box',
            secondary_sub_font_size: value('processSecondarySubFontSize') ? Number(value('processSecondarySubFontSize')) : null,
            secondary_subtitles: finalSecondarySubtitles.length ? finalSecondarySubtitles : null,
            blur_intervals,
            logo_mode: value('processLogoMode') || 'none',
            logo_shape: value('processLogoShape') || 'rect',
            logo_path: value('processLogoPath') || null,
            logo_text: value('processLogoText') || null,
            logo_data: logoData,
            logo_filename: logoFilename,
            regenerate_voice: Boolean(video.has_voice_result && getActiveMode() === 'voiceover'),
        };
        if (!isCurrent()) return;
        dialog.close();
        processVideo(video, card, config.output_format === 'srt' ? 'subtitle' : getActiveMode(), config);
        } finally {
            submitting = false;
            submitButton.disabled = false;
            configForm.removeAttribute('aria-busy');
            maybeAutoContinueReview();
        }
    };
    syncModeAndOutputFormat();
    dialog.showModal();
    resetScrollPositions();
}
