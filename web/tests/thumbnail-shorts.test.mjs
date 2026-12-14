import test from "node:test";
import assert from "node:assert/strict";
import { normalizePanels, SHORTS_DEFAULTS, thumbnailVideoOutput, wholeWords, imageForPublish } from "../src/lib/thumbnail-shorts.js";

test("Shorts restores both backgrounds and the central video slot independently", () => {
  const saved = { top: "gradient", bottom: "glow", topColor: "#123456", bottomColor: "#CECECE", strength: 0, slot: 1352, fit: true, accentBorder: false, accentColor: "#22c55e", channelTag: "@ReupAI" };
  assert.deepEqual(normalizePanels(saved), saved);
  assert.deepEqual(normalizePanels({ top: "constructor", bottom: "invalid", topColor: "red", slot: 1920, fit: "false" }), SHORTS_DEFAULTS);
  assert.equal(normalizePanels({ strength: 67 }).strength, 35);
});

test("Publishing excludes standalone subtitles, incomplete records and unknown modes", () => {
  const video = { video_id: "clip", mode: "subtitle", asset_type: "video" };
  assert.ok(thumbnailVideoOutput(video));
  assert.ok(thumbnailVideoOutput({ ...video, mode: "voiceover" }));
  assert.ok(!thumbnailVideoOutput({ ...video, asset_type: "subtitle" }));
  assert.ok(!thumbnailVideoOutput({ ...video, mode: "srt" }));
  assert.ok(!thumbnailVideoOutput({ mode: "voiceover" }));
});

test("Vietnamese titles wrap at entire words", () => {
  assert.equal(wholeWords("  Một  câu chuyện lạ ", 10), "Một câu");
  assert.equal(wholeWords("Trường học", 6), "Trường");
});

test("Publishing reduces JPEG size or rejects an oversized image", () => {
  const tooLarge = "x".repeat(3 * 1024 ** 2);
  assert.equal(imageForPublish({toDataURL: (mime, quality) => quality < 0.8 ? "small" : tooLarge}), "small");
  assert.throws(() => imageForPublish({toDataURL: () => tooLarge}), /Ảnh quá lớn/);
});
