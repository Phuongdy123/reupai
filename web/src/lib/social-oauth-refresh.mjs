export function extractBearerToken(headerValue) {
  const match = String(headerValue || "").match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : "";
}

export function validateRefreshPayload(body) {
  const provider = String(body?.provider || "").trim().toLowerCase();
  const refreshToken = String(body?.refresh_token || "").trim();
  if (provider !== "tiktok") {
    return { ok: false, status: 400, error: "Chỉ hỗ trợ làm mới token TikTok." };
  }
  if (!refreshToken || refreshToken.length > 4096) {
    return { ok: false, status: 400, error: "Thiếu refresh_token hợp lệ." };
  }
  return { ok: true, provider, refreshToken };
}

export async function exchangeTikTokRefreshToken({
  refreshToken,
  clientKey,
  clientSecret,
  fetchFn = fetch,
}) {
  if (!clientKey || !clientSecret) {
    return {
      ok: false,
      status: 400,
      payload: { error: "Chưa cấu hình TIKTOK_CLIENT_KEY và TIKTOK_CLIENT_SECRET trên server." },
    };
  }
  const response = await fetchFn("https://open.tiktokapis.com/v2/oauth/token/", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_key: clientKey,
      client_secret: clientSecret,
      grant_type: "refresh_token",
      refresh_token: refreshToken,
    }).toString(),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.access_token) {
    const status = response.status === 400 || response.status === 401 || response.status === 403 ? 401 : 502;
    return {
      ok: false,
      status,
      payload: { error: data?.error_description || data?.error || "Không làm mới được TikTok token." },
    };
  }
  return {
    ok: true,
    status: 200,
    payload: {
      access_token: String(data.access_token),
      refresh_token: String(data.refresh_token || refreshToken),
      expires_in: Number(data.expires_in) || 0,
    },
  };
}
