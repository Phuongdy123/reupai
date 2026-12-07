import assert from "node:assert/strict";
import test from "node:test";
import {
  DESKTOP_MODE_KEY,
  getClientMode,
  isDesktopClient,
  syncClientModeFromLocation,
} from "../src/lib/client-runtime.js";
import {
  exchangeTikTokRefreshToken,
  extractBearerToken,
  validateRefreshPayload,
} from "../src/lib/social-oauth-refresh.mjs";

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
  };
}

test("TC-A06: ?client=desktop persists desktop mode across navigation while ?client=web resets to web", () => {
  const storage = memoryStorage();
  assert.equal(getClientMode({ search: "", storage }), "web");
  assert.equal(isDesktopClient({ search: "", storage }), false);

  assert.equal(syncClientModeFromLocation({ search: "?client=desktop", storage }), "desktop");
  assert.equal(storage.getItem(DESKTOP_MODE_KEY), "desktop");
  assert.equal(getClientMode({ search: "", storage }), "desktop");
  assert.equal(isDesktopClient({ search: "", storage }), true);

  assert.equal(syncClientModeFromLocation({ search: "?client=web", storage }), "web");
  assert.equal(storage.getItem(DESKTOP_MODE_KEY), null);
  assert.equal(getClientMode({ search: "", storage }), "web");
});

test("TC-C03: social oauth refresh validates bearer token, provider, and exchanges refresh_token safely", async () => {
  assert.equal(extractBearerToken("Bearer abc.def.ghi"), "abc.def.ghi");
  assert.equal(extractBearerToken(""), "");

  assert.equal(validateRefreshPayload({ provider: "facebook", refresh_token: "rt" }).ok, false);
  assert.equal(validateRefreshPayload({ provider: "tiktok", refresh_token: "" }).ok, false);
  assert.deepEqual(validateRefreshPayload({ provider: "tiktok", refresh_token: "rt-123" }), {
    ok: true,
    provider: "tiktok",
    refreshToken: "rt-123",
  });

  const unconfigured = await exchangeTikTokRefreshToken({
    refreshToken: "rt-123",
    clientKey: "",
    clientSecret: "",
  });
  assert.equal(unconfigured.ok, false);
  assert.equal(unconfigured.status, 400);

  let sentBody = "";
  const okRes = await exchangeTikTokRefreshToken({
    refreshToken: "rt-123",
    clientKey: "tt-key",
    clientSecret: "tt-secret",
    fetchFn: async (_url, opts) => {
      sentBody = opts.body;
      return new Response(
        JSON.stringify({ access_token: "new-at", refresh_token: "new-rt", expires_in: 86400 }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    },
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.status, 200);
  assert.deepEqual(okRes.payload, {
    access_token: "new-at",
    refresh_token: "new-rt",
    expires_in: 86400,
  });
  assert.match(sentBody, /grant_type=refresh_token/);
  assert.match(sentBody, /client_secret=tt-secret/);

  const expiredRes = await exchangeTikTokRefreshToken({
    refreshToken: "rt-expired",
    clientKey: "tt-key",
    clientSecret: "tt-secret",
    fetchFn: async () =>
      new Response(JSON.stringify({ error: "invalid_grant", error_description: "Token expired" }), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      }),
  });
  assert.equal(expiredRes.ok, false);
  assert.equal(expiredRes.status, 401);
});
