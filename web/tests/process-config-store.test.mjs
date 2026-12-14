import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {
  buildProcessPayloadFromSavedPreset,
  clearLastConfig,
  LAST_CONFIG_STORAGE_KEY,
  mergeSectionIntoConfig,
  PRESETS_STORAGE_KEY,
  readActivePresetPref,
  readLastConfigLocal,
  readPresetsLocal,
  syncLastConfigFromEngine,
  syncPresetsFromEngine,
  writeActivePresetPref,
  writeLastConfig,
  writePresets,
} from '../src/lib/process-config-store.js';

function createMemoryStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem(key) { return data.has(key) ? data.get(key) : null; },
    setItem(key, value) { data.set(key, String(value)); },
    removeItem(key) { data.delete(key); },
  };
}

test('presets save locally even when Engine is offline, and sync cleanly when online', async () => {
  const storage = createMemoryStorage();
  const offlineRes = await writePresets(storage, async () => { throw new Error('offline'); }, {
    News: { processVoice: 'Hoài My', processTtsSpeed: '1.15', boost_gpu: true },
  });
  assert.equal(offlineRes.ok, true);
  assert.equal(offlineRes.synced, false);
  assert.equal(readPresetsLocal(storage).News.processVoice, 'Hoài My');

  const putCalls = [];
  const onlineRes = await writePresets(storage, async (path, options) => {
    putCalls.push({ path, body: JSON.parse(options.body) });
    return { ok: true };
  }, {
    News: { processVoice: 'Hoài My', processTtsSpeed: '1.15', boost_gpu: true },
  });
  assert.equal(onlineRes.synced, true);
  assert.equal(putCalls[0].path, '/api/library/ui-state/process_presets_v2');
  assert.equal(putCalls[0].body.value.News.boost_gpu, true);
});

test('syncPresetsFromEngine merges remote presets with local presets', async () => {
  const storage = createMemoryStorage({
    [PRESETS_STORAGE_KEY]: JSON.stringify({ LocalOnly: { processVoice: 'Trúc Ly' } }),
  });
  const result = await syncPresetsFromEngine(storage, async () => ({
    value: { CloudPreset: { processVoice: 'Nam Minh', processAspectRatio: '9:16' } },
  }));
  assert.equal(result.updated, true);
  assert.deepEqual(Object.keys(result.presets).sort(), ['CloudPreset', 'LocalOnly']);
  assert.equal(readPresetsLocal(storage).CloudPreset.processAspectRatio, '9:16');
});

test('lastConfig persists locally, chooses newer timestamp from Engine, and clears cleanly', async () => {
  const storage = createMemoryStorage();
  const saved = await writeLastConfig(storage, null, {
    config: { processVoice: 'Nam Minh', processSubtitleStyle: 'bold' },
    savedAt: 1000,
    presetName: 'TikTok Vertical',
  });
  assert.equal(saved.ok, true);
  assert.equal(readLastConfigLocal(storage).presetName, 'TikTok Vertical');

  const olderEngine = await syncLastConfigFromEngine(storage, async () => ({
    value: { config: { processVoice: 'Old' }, savedAt: 500, presetName: '' },
  }));
  assert.equal(olderEngine.config.processVoice, 'Nam Minh');

  const newerEngine = await syncLastConfigFromEngine(storage, async () => ({
    value: { config: { processVoice: 'SyncedNew' }, savedAt: 2000, presetName: 'YouTube' },
  }));
  assert.equal(newerEngine.config.processVoice, 'SyncedNew');
  assert.equal(readLastConfigLocal(storage).presetName, 'YouTube');

  await clearLastConfig(storage, null);
  assert.equal(readLastConfigLocal(storage), null);
});

test('writeLastConfig falls back gracefully when logo_data triggers storage quota error', async () => {
  let attempts = 0;
  const quotaStorage = {
    store: new Map(),
    getItem(k) { return this.store.get(k) ?? null; },
    setItem(k, v) {
      attempts += 1;
      if (attempts === 1) throw new Error('QuotaExceededError');
      this.store.set(k, String(v));
    },
    removeItem(k) { this.store.delete(k); },
  };
  const result = await writeLastConfig(quotaStorage, null, {
    config: { processVoice: 'Trúc Ly', logo_data: 'data:image/png;base64,HUGE', logo_filename: 'logo.png' },
    savedAt: 1234,
  });
  assert.equal(result.ok, true);
  const restored = readLastConfigLocal(quotaStorage);
  assert.equal(restored.config.processVoice, 'Trúc Ly');
  assert.equal(restored.config.logo_data, null);
  assert.equal(restored.config.logo_filename, 'logo.png');
});

test('active preset preference defaults autoRemember=true and merges sections accurately', () => {
  const storage = createMemoryStorage();
  assert.deepEqual(readActivePresetPref(storage), { name: '', autoRemember: true });
  writeActivePresetPref(storage, { name: 'Shorts', autoRemember: false });
  assert.deepEqual(readActivePresetPref(storage), { name: 'Shorts', autoRemember: false });

  const base = { processVoice: 'Trúc Ly', processLogoMode: 'none', processLogoText: '' };
  const current = { processVoice: 'Nam Minh', processLogoMode: 'text', processLogoText: '@ReupAI', processLogoSize: '40', processLogoX: '10', processLogoY: '20', logo_data: null, logo_filename: null };
  const merged = mergeSectionIntoConfig(base, current, 'logo');
  assert.equal(merged.processVoice, 'Trúc Ly');
  assert.equal(merged.processLogoMode, 'text');
  assert.equal(merged.processLogoText, '@ReupAI');
});

test('buildProcessPayloadFromSavedPreset preserves explicit zero original_volume and respects base default when omitted', () => {
  const zeroPayload = buildProcessPayloadFromSavedPreset({ processOriginalVolume: '0' }, { original_volume: 0.15 });
  assert.equal(zeroPayload.original_volume, 0);

  const subPayload = buildProcessPayloadFromSavedPreset({}, { original_volume: 1 });
  assert.equal(subPayload.original_volume, 1);

  const halfPayload = buildProcessPayloadFromSavedPreset({ processOriginalVolume: '0.5' }, { original_volume: 0.15 });
  assert.equal(halfPayload.original_volume, 0.5);
});

test('video settings cluster maps preview duration, aspect ratio, delogo/blur mode, auto watermark, boost GPU 0-100%, and AI clean options', () => {
  const turboPreset = buildProcessPayloadFromSavedPreset({
    processPreviewSeconds: '30',
    processAspectRatio: 'shorts',
    processEraseMode: 'delogo',
    auto_brand_blur: true,
    processBoostGpuLevel: '100',
    boost_gpu: true,
    processCleanVideoMode: 'inpaint',
    processCleanVideoScope: 'subtitles',
    processCleanVideoModel: 'migan',
    clean_video_ai: false,
  });
  assert.equal(turboPreset.preview_seconds, 30);
  assert.equal(turboPreset.aspect_ratio, 'shorts');
  assert.equal(turboPreset.blur_mode, 'delogo');
  assert.equal(turboPreset.auto_brand_blur, true);
  assert.equal(turboPreset.boost_gpu, true);
  assert.equal(turboPreset.gpu_boost_level, 100);
  assert.equal(turboPreset.ocr_use_gpu, true);
  assert.equal(turboPreset.ocr_parallelism, 6);
  assert.equal(turboPreset.clean_video_ai, false);
  assert.equal(turboPreset.clean_video_mode, 'inpaint');
  assert.equal(turboPreset.clean_video_scope, 'subtitles');
  assert.equal(turboPreset.clean_video_model, 'migan');

  const stableZero = buildProcessPayloadFromSavedPreset({
    processPreviewSeconds: '',
    processAspectRatio: '',
    processEraseMode: 'blur',
    auto_brand_blur: false,
    processBoostGpuLevel: '0',
    boost_gpu: false,
  });
  assert.equal(stableZero.preview_seconds, null);
  assert.equal(stableZero.aspect_ratio, null);
  assert.equal(stableZero.blur_mode, 'blur');
  assert.equal(stableZero.auto_brand_blur, false);
  assert.equal(stableZero.boost_gpu, false);
  assert.equal(stableZero.gpu_boost_level, 0);
  assert.equal(stableZero.ocr_parallelism, 2);

  const clamped = buildProcessPayloadFromSavedPreset({ processBoostGpuLevel: '160' });
  assert.equal(clamped.gpu_boost_level, 100);
  assert.equal(clamped.boost_gpu, true);
});

test('process-config-dialog Video Settings inspector exposes expected control IDs and options', () => {
  const html = fs.readFileSync(new URL('../src/legacy/process-config-dialog.js', import.meta.url), 'utf8');
  for (const id of [
    'processPreviewSeconds',
    'processAspectRatio',
    'processEraseMode',
    'processAutoBrandBlur',
    'processBoostGpu',
    'processBoostGpuLevel',
    'processCleanVideoMode',
    'processCleanVideoScope',
    'processCleanVideoModel',
  ]) {
    assert.match(html, new RegExp(`id="${id}"`), `Missing control #${id} in process-config-dialog.js`);
  }
  for (const eraseMode of ['value="blur"', 'value="delogo"', 'value="inpaint"']) {
    assert.ok(html.includes(eraseMode), `Missing ${eraseMode} option`);
  }
  for (const aspect of ['value=""', 'value="shorts"', 'value="youtube"', 'value="facebook"', 'value="tiktok"']) {
    assert.ok(html.includes(aspect), `Missing aspect ${aspect} option`);
  }
});

test('Cấu hình (Presets) tab supports full create/update/delete, auto-remember toggle, and dialog markup contract', async () => {
  const html = fs.readFileSync(new URL('../src/legacy/process-config-dialog.js', import.meta.url), 'utf8');
  assert.ok(html.includes('<span>Cấu hình</span>'), 'Expected Cấu hình tab label');
  assert.ok(html.includes('<strong>Cấu hình xử lý video</strong>'), 'Expected Cấu hình xử lý video heading');
  for (const id of [
    'processStyleTemplateSelect',
    'applyProcessStyleTemplate',
    'processStyleTemplateHint',
    'processAutoRememberConfig',
    'processPresetSelect',
    'processPresetName',
    'updateProcessPreset',
    'saveProcessPreset',
    'deleteProcessPreset',
    'processPresetStatus',
  ]) {
    assert.match(html, new RegExp(`id="${id}"`), `Missing Ghi lại control #${id}`);
  }

  const storage = createMemoryStorage();
  const syncedPayloads = [];
  const fakeRequest = async (path, options) => {
    syncedPayloads.push({ path, body: JSON.parse(options.body) });
    return { ok: true };
  };

  // Create & update preset
  const initial = { 'Shorts Viral': { processVoice: 'Trúc Ly', anti_reuse: true } };
  await writePresets(storage, fakeRequest, initial);
  assert.equal(readPresetsLocal(storage)['Shorts Viral'].anti_reuse, true);

  const updated = {
    ...readPresetsLocal(storage),
    'Shorts Viral': { processVoice: 'Hải Đăng', anti_reuse: true, trim_silence: true },
    'Review Full': { processVoice: 'Trúc Ly', vocal_separation: true },
  };
  await writePresets(storage, fakeRequest, updated);
  assert.equal(readPresetsLocal(storage)['Shorts Viral'].processVoice, 'Hải Đăng');
  assert.equal(readPresetsLocal(storage)['Review Full'].vocal_separation, true);

  // Delete preset
  const afterDelete = { ...readPresetsLocal(storage) };
  delete afterDelete['Shorts Viral'];
  await writePresets(storage, fakeRequest, afterDelete);
  assert.equal(readPresetsLocal(storage)['Shorts Viral'], undefined);
  assert.deepEqual(Object.keys(readPresetsLocal(storage)), ['Review Full']);

  // Clear lastConfig syncs empty state to Engine as well
  await writeLastConfig(storage, fakeRequest, { config: { processVoice: 'Hải Đăng' }, savedAt: 999 });
  await clearLastConfig(storage, fakeRequest);
  assert.equal(readLastConfigLocal(storage), null);
  assert.equal(syncedPayloads.at(-1).path, '/api/library/ui-state/process_last_config_v1');
  assert.deepEqual(syncedPayloads.at(-1).body.value, {});
});

test('Nâng cao (Advanced) tab maps every anti-reuse, audio, floating tag, CTA, and glossary option accurately', () => {
  const html = fs.readFileSync(new URL('../src/legacy/process-config-dialog.js', import.meta.url), 'utf8');
  for (const id of [
    'processAntiReuse',
    'processAntiReuseMirror',
    'processAntiReuseColor',
    'processTrimSilence',
    'processVocalSeparation',
    'processMultiVoice',
    'processSecondaryVoice',
    'processFloatingTagText',
    'processOutroCtaEnabled',
    'processOutroCtaText',
    'processAutoGlossary',
    'processAutoExtractGlossaryBtn',
    'processAutoGlossaryStatus',
    'processGlossary',
  ]) {
    assert.match(html, new RegExp(`id="${id}"`), `Missing Nâng cao control #${id}`);
  }

  const fullAdvanced = buildProcessPayloadFromSavedPreset({
    anti_reuse: true,
    anti_reuse_mirror: true,
    anti_reuse_color: true,
    trim_silence: true,
    vocal_separation: true,
    multi_voice: true,
    processSecondaryVoice: 'Hoài My',
    processFloatingTagText: '  @KenhReviewPhim  ',
    outro_cta_enabled: true,
    processOutroCtaText: '  Đăng ký kênh ngay!  ',
    auto_glossary: true,
    processGlossary: '  萧炎 = Tiêu Viêm\n斗气 = Đấu Khí  ',
  });
  assert.equal(fullAdvanced.anti_reuse, true);
  assert.equal(fullAdvanced.anti_reuse_zoom, 1.04);
  assert.equal(fullAdvanced.anti_reuse_speed, 1.03);
  assert.equal(fullAdvanced.anti_reuse_mirror, true);
  assert.equal(fullAdvanced.anti_reuse_color, true);
  assert.equal(fullAdvanced.trim_silence, true);
  assert.equal(fullAdvanced.vocal_separation, true);
  assert.equal(fullAdvanced.multi_voice, true);
  assert.equal(fullAdvanced.secondary_voice, 'Hoài My');
  assert.equal(fullAdvanced.floating_tag_enabled, true);
  assert.equal(fullAdvanced.floating_tag_text, '@KenhReviewPhim');
  assert.equal(fullAdvanced.outro_cta_enabled, true);
  assert.equal(fullAdvanced.outro_cta_text, 'Đăng ký kênh ngay!');
  assert.equal(fullAdvanced.auto_glossary, true);
  assert.equal(fullAdvanced.glossary, '萧炎 = Tiêu Viêm\n斗气 = Đấu Khí');

  const disabledAdvanced = buildProcessPayloadFromSavedPreset({
    anti_reuse: false,
    anti_reuse_mirror: false,
    anti_reuse_color: false,
    trim_silence: false,
    vocal_separation: false,
    multi_voice: false,
    processFloatingTagText: '   ',
    outro_cta_enabled: false,
    processOutroCtaText: '',
    auto_glossary: false,
    processGlossary: '   ',
  });
  assert.equal(disabledAdvanced.anti_reuse, false);
  assert.equal(disabledAdvanced.anti_reuse_mirror, false);
  assert.equal(disabledAdvanced.anti_reuse_color, false);
  assert.equal(disabledAdvanced.trim_silence, false);
  assert.equal(disabledAdvanced.vocal_separation, false);
  assert.equal(disabledAdvanced.multi_voice, false);
  assert.equal(disabledAdvanced.floating_tag_enabled, false);
  assert.equal(disabledAdvanced.floating_tag_text, null);
  assert.equal(disabledAdvanced.outro_cta_enabled, false);
  assert.equal(disabledAdvanced.outro_cta_text, null);
  assert.equal(disabledAdvanced.auto_glossary, false);
  assert.equal(disabledAdvanced.glossary, null);

  // Default auto_glossary is true when omitted
  const defaultAuto = buildProcessPayloadFromSavedPreset({});
  assert.equal(defaultAuto.auto_glossary, true);
});

test('buildProcessPayloadFromSavedPreset preserves output_format srt when explicitly saved and defaults to video otherwise', () => {
  const srtPayload = buildProcessPayloadFromSavedPreset({ processOutputFormat: 'srt' });
  assert.equal(srtPayload.output_format, 'srt');

  const videoPayload = buildProcessPayloadFromSavedPreset({ processOutputFormat: 'video' });
  assert.equal(videoPayload.output_format, 'video');

  const omittedPayload = buildProcessPayloadFromSavedPreset({});
  assert.equal(omittedPayload.output_format, 'video');

  const invalidPayload = buildProcessPayloadFromSavedPreset({ processOutputFormat: 'mp3' });
  assert.equal(invalidPayload.output_format, 'video');
});

test('readLastConfigLocal and syncLastConfigFromEngine strip legacy srt, video_subtitles, and source_subtitle_mode none while explicit named preset preserves them', async () => {
  const storage = createMemoryStorage({
    [LAST_CONFIG_STORAGE_KEY]: JSON.stringify({
      config: {
        processVoice: 'Hải Đăng',
        processOutputFormat: 'srt',
        processTranscriptSource: 'video_subtitles',
        source_subtitle_mode: 'none',
        audio_ducking: false,
      },
      savedAt: 1000,
      presetName: '',
    }),
  });

  const localRestored = readLastConfigLocal(storage);
  assert.equal(localRestored.config.processVoice, 'Hải Đăng');
  assert.equal(localRestored.config.audio_ducking, false);
  assert.equal(localRestored.config.processOutputFormat, 'video');
  assert.equal(localRestored.config.processTranscriptSource, 'audio');
  assert.equal(localRestored.config.source_subtitle_mode, 'auto');

  const synced = await syncLastConfigFromEngine(storage, async () => ({
    value: {
      config: {
        processVoice: 'Nam Minh',
        processOutputFormat: 'srt',
        processTranscriptSource: 'video_subtitles',
        source_subtitle_mode: 'none',
        voice_loudnorm: true,
      },
      savedAt: 2000,
      presetName: 'Legacy',
    },
  }));
  assert.equal(synced.config.processVoice, 'Nam Minh');
  assert.equal(synced.config.voice_loudnorm, true);
  assert.equal(synced.config.processOutputFormat, 'video');
  assert.equal(synced.config.processTranscriptSource, 'audio');
  assert.equal(synced.config.source_subtitle_mode, 'auto');

  const persisted = readLastConfigLocal(storage);
  assert.equal(persisted.config.processOutputFormat, 'video');
  assert.equal(persisted.config.processTranscriptSource, 'audio');
  assert.equal(persisted.config.source_subtitle_mode, 'auto');

  // Explicit named preset still honors 'srt', 'video_subtitles', and 'none' when passed to buildProcessPayloadFromSavedPreset
  const namedPresetPayload = buildProcessPayloadFromSavedPreset({
    processOutputFormat: 'srt',
    processTranscriptSource: 'video_subtitles',
    source_subtitle_mode: 'none',
    processVoice: 'Nam Minh',
  });
  assert.equal(namedPresetPayload.output_format, 'srt');
  assert.equal(namedPresetPayload.transcript_source, 'video_subtitles');
  assert.equal(namedPresetPayload.source_subtitle_mode, 'none');
});
