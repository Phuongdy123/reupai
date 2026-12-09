import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SUBTITLE_SAMPLE_LINES,
  SUBTITLE_STYLE_SPECS,
  getSubtitlePreviewData,
} from '../src/lib/subtitle-style-previews.js';

test('subtitle preview exposes all 5 rendered styles and 3 Vietnamese sample lines', () => {
  assert.deepEqual(Object.keys(SUBTITLE_STYLE_SPECS), ['minimal', 'bold', 'cinema', 'neon', 'box']);
  assert.equal(SUBTITLE_SAMPLE_LINES.length, 3);
  for (const styleId of Object.keys(SUBTITLE_STYLE_SPECS)) {
    const data = getSubtitlePreviewData(styleId, '', 1);
    assert.equal(data.spec.id, styleId);
    assert.equal(data.sampleText, SUBTITLE_SAMPLE_LINES[1]);
    assert.ok(data.spec.description.length > 10);
  }
});

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BUILTIN_VOICE_PACK_LANGS,
  TARGET_LANGUAGE_OPTIONS,
  VIETNAMESE_TTS_VOICES,
  defaultVoiceForLanguage,
  installVoicePackLocal,
  isVoiceCompatibleWithLanguage,
  readInstalledVoicePacks,
  renderInstalledTargetLanguageOptionsHtml,
  renderVoiceOptionsHtml,
  voicesForTargetLanguage,
} from '../src/lib/tts-voices.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

test('subtitle preview falls back safely and scales proportionally with font size', () => {
  const unknown = getSubtitlePreviewData('unknown_style', '', 4);
  assert.equal(unknown.spec.id, 'minimal');
  assert.equal(unknown.sampleIndex, 1);

  const small = getSubtitlePreviewData('box', '24', 0);
  const large = getSubtitlePreviewData('box', '36', 0);
  assert.ok(large.previewFontPx > small.previewFontPx);
  assert.ok(large.stageFontPx > small.stageFontPx);

  const englishPreview = getSubtitlePreviewData('cinema', '', 0, 'en');
  assert.ok(englishPreview.sampleText.includes('Welcome back'));
});

test('target language options default to vi and expose English & multi-language dubbing voices', () => {
  assert.equal(TARGET_LANGUAGE_OPTIONS[0].value, 'vi');
  assert.ok(TARGET_LANGUAGE_OPTIONS.some((item) => item.value === 'en'));
  assert.equal(defaultVoiceForLanguage('vi'), 'Trúc Ly');
  assert.equal(defaultVoiceForLanguage('en'), 'en-US-JennyNeural');
  assert.equal(isVoiceCompatibleWithLanguage('en-US-GuyNeural', 'en'), true);
  assert.equal(isVoiceCompatibleWithLanguage('Trúc Ly', 'en'), false);
  assert.ok(renderVoiceOptionsHtml('en').includes('en-US-JennyNeural'));
});

test('every Vietnamese TTS voice slug has a non-empty static preview MP3 in public/audio/voice-previews', () => {
  const previewDir = path.resolve(__dirname, '../public/audio/voice-previews');
  for (const voice of VIETNAMESE_TTS_VOICES) {
    assert.ok(voice.slug, `Missing slug on voice ${voice.value}`);
    const mp3Path = path.join(previewDir, `${voice.slug}.mp3`);
    assert.ok(fs.existsSync(mp3Path), `Missing static preview MP3: ${mp3Path}`);
    assert.ok(fs.statSync(mp3Path).size > 1024, `Empty static preview MP3: ${mp3Path}`);
  }
});

test('all 23 multilingual dubbing language packs provide at least 2 voices and install persistently', () => {
  assert.ok(TARGET_LANGUAGE_OPTIONS.length >= 23);
  for (const opt of TARGET_LANGUAGE_OPTIONS) {
    const voices = voicesForTargetLanguage(opt.value);
    assert.ok(voices.length >= 2, `Expected at least 2 voices for ${opt.value}, got ${voices.length}`);
  }
  const map = new Map();
  const storage = {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
  };
  const initial = readInstalledVoicePacks(storage);
  for (const code of BUILTIN_VOICE_PACK_LANGS) {
    assert.ok(initial.includes(code));
  }
  const afterInstall = installVoicePackLocal(storage, 'hi');
  assert.ok(afterInstall.includes('hi'));
  assert.ok(readInstalledVoicePacks(storage).includes('hi'));
  const html = renderInstalledTargetLanguageOptionsHtml(afterInstall, 'hi');
  assert.ok(html.includes('value="hi" selected'));
});
