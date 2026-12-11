import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_TEMPLATE_CONFIG,
  normalizeTemplateConfig,
  mergeAiSettingsIntoTemplateConfig,
  buildTemplateProcessPayload,
  saveStyleTemplates,
  syncStyleTemplatesFromEngine,
  readStyleTemplatesLocal,
} from "../src/lib/style-templates-store.js";

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem(key) { return map.has(key) ? map.get(key) : null; },
    setItem(key, val) { map.set(key, String(val)); },
    removeItem(key) { map.delete(key); },
  };
}

test("style templates save locally, sync with engine, and preserve purple pill + logo settings", async () => {
  const storage = createMemoryStorage();
  const remoteState = {};
  const requestJson = async (url, opts = {}) => {
    if (opts.method === "PUT") {
      remoteState[url] = JSON.parse(opts.body).value;
      return { ok: true };
    }
    return { value: remoteState[url] || { templates: [] } };
  };

  const mergedConfig = mergeAiSettingsIntoTemplateConfig(DEFAULT_TEMPLATE_CONFIG, {
    aspect_ratio: "shorts",
    subtitle_style: "box",
    subtitle_box_color: "#7c3aed",
    subtitle_y_pct: 82,
    source_subtitle_mode: "none",
    logo_region_pct: { x: 78, y: 88, width: 16, height: 10 },
  });
  const saved = await saveStyleTemplates(storage, requestJson, [
    { id: "tpl_purple", name: "Chiikawa Tím 9:16", config: mergedConfig },
  ]);
  assert.equal(saved.ok, true);
  assert.equal(saved.synced, true);

  const localList = readStyleTemplatesLocal(storage);
  assert.equal(localList.length, 1);
  assert.equal(localList[0].config.subtitle_box_color, "#7c3aed");
  assert.equal(localList[0].config.subtitle_y_pct, 82);

  // Fresh storage syncs from Engine
  const storage2 = createMemoryStorage();
  const synced = await syncStyleTemplatesFromEngine(storage2, requestJson);
  assert.equal(synced.synced, true);
  assert.equal(synced.templates.length, 1);
  assert.equal(synced.templates[0].name, "Chiikawa Tím 9:16");
});

test("buildTemplateProcessPayload omits blur_region when source_subtitle_mode is none and keeps corner logo compact below subtitle", () => {
  const cfg = normalizeTemplateConfig({
    mode: "voiceover",
    aspect_ratio: "shorts",
    subtitle_style: "box",
    subtitle_box_color: "#7c3aed",
    subtitle_y_pct: 82,
    source_subtitle_mode: "none",
    logo_enabled: true,
    logo_data: "data:image/png;base64,iVBORw0KGgo=",
    logo_filename: "brand.png",
    logo_region_pct: { x: 65, y: 80, width: 28, height: 18 },
  });

  const payload = buildTemplateProcessPayload(
    cfg,
    { video_id: "BV1test", channel_key: "default", url: "https://www.bilibili.com/video/BV1test/" },
    {
      videoWidth: 1080,
      videoHeight: 1920,
      logoAspectRatio: 1,
      targetBlurRegionPct: { x: 10, y: 80, width: 80, height: 12 },
    },
  );

  assert.equal(payload.subtitle_style, "box");
  assert.equal(payload.subtitle_box_color, "#7c3aed");
  assert.equal(payload.subtitle_y_pct, 82);
  assert.equal(payload.source_subtitle_mode, "none");
  assert.equal(payload.blur_region, undefined);
  assert.equal(payload.logo_mode, "custom");
  // Max side capped to <= 16% of short side (1080 * 0.16 = 173)
  assert.ok(payload.logo_width <= 173);
  assert.ok(payload.logo_height <= 173);
  // Placed cleanly in bottom-right corner below subtitle_y_pct (82% * 1920 = 1574)
  assert.ok(payload.logo_x > 850);
  assert.ok(payload.logo_y >= 1650);
});
