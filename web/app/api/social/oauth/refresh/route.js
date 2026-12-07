import { NextResponse } from "next/server";
import { createServerSupabaseClient } from "../../../../../src/lib/supabase/server";
import {
  exchangeTikTokRefreshToken,
  extractBearerToken,
  validateRefreshPayload,
} from "../../../../../src/lib/social-oauth-refresh.mjs";

export const dynamic = "force-dynamic";

export async function POST(request) {
  const token = extractBearerToken(request.headers.get("authorization"));
  if (!token) {
    return NextResponse.json({ error: "Hãy đăng nhập ReupAI." }, { status: 401 });
  }

  try {
    const { data, error } = await createServerSupabaseClient().auth.getUser(token);
    if (error || !data?.user) {
      return NextResponse.json({ error: "Phiên ReupAI đã hết hạn." }, { status: 401 });
    }
  } catch {
    return NextResponse.json({ error: "Chưa xác minh được tài khoản." }, { status: 503 });
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Dữ liệu yêu cầu không hợp lệ." }, { status: 400 });
  }

  const checked = validateRefreshPayload(body);
  if (!checked.ok) {
    return NextResponse.json({ error: checked.error }, { status: checked.status });
  }

  try {
    const result = await exchangeTikTokRefreshToken({
      refreshToken: checked.refreshToken,
      clientKey: (process.env.TIKTOK_CLIENT_KEY || "").trim(),
      clientSecret: (process.env.TIKTOK_CLIENT_SECRET || "").trim(),
    });
    return NextResponse.json(result.payload, {
      status: result.status,
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch {
    return NextResponse.json({ error: "Không thể kết nối TikTok để làm mới token." }, { status: 502 });
  }
}
