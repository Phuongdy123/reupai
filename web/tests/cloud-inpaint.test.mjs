import assert from "node:assert/strict";
import test from "node:test";
import {
  buildReplicatePayload,
  buildRunpodPayload,
  isSafeJobId,
  normalizeReplicateStatus,
  normalizeRunpodStatus,
  resolveCloudInpaintProvider,
  validateCloudInpaintRequest,
} from "../src/lib/cloud-inpaint.mjs";

test("resolveCloudInpaintProvider prefers Replicate over RunPod and handles unset", () => {
  assert.equal(resolveCloudInpaintProvider({}), null);
  assert.deepEqual(
    resolveCloudInpaintProvider({ RUNPOD_API_KEY: "rk", RUNPOD_PROPAINTER_ENDPOINT_ID: "ep1" }),
    { name: "runpod", apiKey: "rk", endpointId: "ep1" },
  );
  assert.deepEqual(
    resolveCloudInpaintProvider({
      REPLICATE_API_TOKEN: "rep_tok",
      REPLICATE_PROPAINTER_VERSION: "ver123",
      RUNPOD_API_KEY: "rk",
      RUNPOD_PROPAINTER_ENDPOINT_ID: "ep1",
    }),
    { name: "replicate", token: "rep_tok", version: "ver123" },
  );
});

test("isSafeJobId blocks path traversal and query injection", () => {
  assert.equal(isSafeJobId("pred_abc123-XYZ"), true);
  assert.equal(isSafeJobId("../secret"), false);
  assert.equal(isSafeJobId("abc?foo=bar"), false);
  assert.equal(isSafeJobId("short"), true);
  assert.equal(isSafeJobId("ab"), false);
  assert.equal(isSafeJobId("has space"), false);
});

test("validateCloudInpaintRequest validates submit and poll payloads", () => {
  assert.equal(validateCloudInpaintRequest(null).ok, false);
  assert.equal(validateCloudInpaintRequest({ action: "delete" }).ok, false);

  const badMime = validateCloudInpaintRequest({
    action: "submit",
    video_data_url: "http://evil.local/x.mp4",
    mask_data_url: "data:video/mp4;base64,AAAA",
    width: 360,
    height: 120,
  });
  assert.equal(badMime.ok, false);

  const goodSubmit = validateCloudInpaintRequest({
    action: "submit",
    video_data_url: "data:video/mp4;base64,AAAA",
    mask_data_url: "data:video/mp4;base64,BBBB",
    width: 360,
    height: 120,
    fps: 30,
  });
  assert.equal(goodSubmit.ok, true);
  assert.equal(goodSubmit.fps, 30);

  const badPoll = validateCloudInpaintRequest({ action: "poll", job_id: "../etc/passwd" });
  assert.equal(badPoll.ok, false);

  const goodPoll = validateCloudInpaintRequest({ action: "poll", provider: "replicate", job_id: "job-9988_ok" });
  assert.equal(goodPoll.ok, true);
  assert.equal(goodPoll.provider, "replicate");
});

test("payload builders and status normalizers map Replicate and RunPod shapes", () => {
  const repPayload = buildReplicatePayload(
    { videoDataUrl: "data:video/mp4;base64,AA", maskDataUrl: "data:video/mp4;base64,BB", fps: 24 },
    { REPLICATE_PROPAINTER_VERSION: "v1" },
  );
  assert.equal(repPayload.version, "v1");
  assert.equal(repPayload.input.save_fps, 24);

  const rpPayload = buildRunpodPayload({
    videoDataUrl: "https://cdn.example/v.mp4",
    maskDataUrl: "https://cdn.example/m.mp4",
    fps: 30,
  });
  assert.equal(rpPayload.input.fps, 30);

  assert.deepEqual(
    normalizeReplicateStatus({ id: "r1", status: "succeeded", output: ["https://cdn.replicate.dev/out.mp4"] }),
    { provider: "replicate", job_id: "r1", status: "succeeded", output_url: "https://cdn.replicate.dev/out.mp4", error: null },
  );
  assert.deepEqual(
    normalizeRunpodStatus({ id: "p1", status: "COMPLETED", output: { video_url: "https://cdn.runpod.io/clean.mp4" } }),
    { provider: "runpod", job_id: "p1", status: "succeeded", output_url: "https://cdn.runpod.io/clean.mp4", error: null },
  );
  assert.equal(normalizeRunpodStatus({ id: "p2", status: "FAILED", error: "OOM" }).status, "failed");
});
