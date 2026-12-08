import { NextResponse } from "next/server";
import { createAdminSupabaseClient, createServerSupabaseClient } from "../../../../src/lib/supabase/server";
import { extractBearerToken } from "../../../../src/lib/social-oauth-refresh.mjs";
import {
  buildReplicatePayload,
  buildRunpodPayload,
  normalizeReplicateStatus,
  normalizeRunpodStatus,
  resolveCloudInpaintProvider,
  validateCloudInpaintRequest,
} from "../../../../src/lib/cloud-inpaint.mjs";

export const dynamic = "force-dynamic";

async function authenticateProUser(request) {
  const token = extractBearerToken(request.headers.get("authorization"));
  let supabase;
  try {
    supabase = createServerSupabaseClient();
  } catch {
    return { error: NextResponse.json({ error: "Chưa cấu hình xác thực máy chủ." }, { status: 503 }) };
  }

  let user = null;
  try {
    const authRes = token
      ? await supabase.auth.getUser(token)
      : await supabase.auth.getUser();
    if (!authRes.error && authRes.data?.user) {
      user = authRes.data.user;
    }
  } catch {
    return { error: NextResponse.json({ error: "Chưa xác minh được tài khoản." }, { status: 503 }) };
  }
  if (!user) {
    return { error: NextResponse.json({ error: "Hãy đăng nhập ReupAI." }, { status: 401 }) };
  }

  let admin;
  try {
    admin = createAdminSupabaseClient();
  } catch {
    return { error: NextResponse.json({ error: "Quản trị tài khoản chưa được cấu hình trên server." }, { status: 503 }) };
  }

  const [{ data: profile, error: profileErr }, { data: account, error: accountErr }] = await Promise.all([
    admin.from("profiles").select("status,role").eq("id", user.id).maybeSingle(),
    admin.from("billing_accounts").select("quota_unlimited,pro_until").eq("user_id", user.id).maybeSingle(),
  ]);
  if (profileErr || accountErr) {
    return { error: NextResponse.json({ error: "Máy chủ chưa kiểm tra được quyền gói." }, { status: 503 }) };
  }
  if (profile?.status !== "approved") {
    return { error: NextResponse.json({ error: "Tài khoản chưa được kích hoạt." }, { status: 403 }) };
  }
  const isAdmin = profile?.role === "admin";
  const isPro = Boolean(account?.pro_until && Date.parse(account.pro_until) > Date.now());
  const unlimited = Boolean(account?.quota_unlimited) || isAdmin || isPro;
  if (!unlimited) {
    return {
      error: NextResponse.json(
        { error: "Tính năng ProPainter Cloud API dành cho gói Pro. Bạn có thể dùng LaMa AI HD miễn phí trên máy." },
        { status: 403 },
      ),
    };
  }
  return { user };
}

export async function GET() {
  const provider = resolveCloudInpaintProvider(process.env);
  return NextResponse.json(
    { configured: Boolean(provider), provider: provider?.name || null },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}

export async function POST(request) {
  const auth = await authenticateProUser(request);
  if (auth.error) return auth.error;

  const provider = resolveCloudInpaintProvider(process.env);
  if (!provider) {
    return NextResponse.json(
      {
        error:
          "ProPainter Cloud API chưa được cấu hình khóa dịch vụ trên Vercel (REPLICATE_API_TOKEN hoặc RUNPOD_API_KEY). Vui lòng dùng LaMa AI HD trên máy.",
      },
      { status: 503, headers: { "Cache-Control": "private, no-store" } },
    );
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Dữ liệu yêu cầu không hợp lệ." }, { status: 400 });
  }

  const checked = validateCloudInpaintRequest(body);
  if (!checked.ok) {
    return NextResponse.json({ error: checked.error }, { status: checked.status });
  }

  try {
    if (provider.name === "replicate") {
      if (checked.action === "submit") {
        if (!provider.version) {
          return NextResponse.json(
            { error: "Chưa cấu hình REPLICATE_PROPAINTER_VERSION trên máy chủ." },
            { status: 503 },
          );
        }
        const upstream = await fetch("https://api.replicate.com/v1/predictions", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${provider.token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(buildReplicatePayload(checked, process.env)),
          cache: "no-store",
          signal: AbortSignal.timeout(30000),
        });
        const data = await upstream.json().catch(() => ({}));
        if (!upstream.ok) {
          return NextResponse.json(
            { error: data?.detail || data?.error || "Replicate ProPainter từ chối yêu cầu." },
            { status: upstream.status },
          );
        }
        return NextResponse.json(normalizeReplicateStatus(data), {
          headers: { "Cache-Control": "private, no-store" },
        });
      }

      const upstream = await fetch(`https://api.replicate.com/v1/predictions/${encodeURIComponent(checked.jobId)}`, {
        method: "GET",
        headers: { Authorization: `Bearer ${provider.token}` },
        cache: "no-store",
        signal: AbortSignal.timeout(20000),
      });
      const data = await upstream.json().catch(() => ({}));
      if (!upstream.ok) {
        return NextResponse.json(
          { error: data?.detail || data?.error || "Không kiểm tra được trạng thái ProPainter." },
          { status: upstream.status },
        );
      }
      return NextResponse.json(normalizeReplicateStatus(data), {
        headers: { "Cache-Control": "private, no-store" },
      });
    }

    const base = `https://api.runpod.ai/v2/${encodeURIComponent(provider.endpointId)}`;
    if (checked.action === "submit") {
      const upstream = await fetch(`${base}/run`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${provider.apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(buildRunpodPayload(checked)),
        cache: "no-store",
        signal: AbortSignal.timeout(30000),
      });
      const data = await upstream.json().catch(() => ({}));
      if (!upstream.ok) {
        return NextResponse.json(
          { error: data?.error || "RunPod ProPainter từ chối yêu cầu." },
          { status: upstream.status },
        );
      }
      return NextResponse.json(normalizeRunpodStatus(data), {
        headers: { "Cache-Control": "private, no-store" },
      });
    }

    const upstream = await fetch(`${base}/status/${encodeURIComponent(checked.jobId)}`, {
      method: "GET",
      headers: { Authorization: `Bearer ${provider.apiKey}` },
      cache: "no-store",
      signal: AbortSignal.timeout(20000),
    });
    const data = await upstream.json().catch(() => ({}));
    if (!upstream.ok) {
      return NextResponse.json(
        { error: data?.error || "Không kiểm tra được trạng thái RunPod ProPainter." },
        { status: upstream.status },
      );
    }
    return NextResponse.json(normalizeRunpodStatus(data), {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch {
    return NextResponse.json(
      { error: "Không thể kết nối tới ProPainter Cloud API." },
      { status: 502, headers: { "Cache-Control": "private, no-store" } },
    );
  }
}
