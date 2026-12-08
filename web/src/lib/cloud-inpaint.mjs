const SAFE_JOB_ID_RE = /^[A-Za-z0-9_-]{4,128}$/;
const MAX_VIDEO_URI_CHARS = 25_000_000;

export function resolveCloudInpaintProvider(env = process.env) {
  const replicateToken = String(env?.REPLICATE_API_TOKEN || "").trim();
  if (replicateToken) {
    return {
      name: "replicate",
      token: replicateToken,
      version: String(env?.REPLICATE_PROPAINTER_VERSION || "").trim(),
    };
  }
  const runpodKey = String(env?.RUNPOD_API_KEY || "").trim();
  const runpodEndpointId = String(env?.RUNPOD_PROPAINTER_ENDPOINT_ID || "").trim();
  if (runpodKey && runpodEndpointId) {
    return {
      name: "runpod",
      apiKey: runpodKey,
      endpointId: runpodEndpointId,
    };
  }
  return null;
}

export function isSafeJobId(value) {
  return typeof value === "string" && SAFE_JOB_ID_RE.test(value.trim());
}

function isAllowedMediaRef(value) {
  if (typeof value !== "string" || !value || value.length > MAX_VIDEO_URI_CHARS) return false;
  return value.startsWith("data:video/mp4;base64,") || value.startsWith("https://");
}

export function validateCloudInpaintRequest(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, status: 400, error: "Dữ liệu yêu cầu không hợp lệ." };
  }
  const action = String(body.action || "").trim().toLowerCase();
  if (action === "submit") {
    const videoUrl = body.video_data_url;
    const maskUrl = body.mask_data_url;
    if (!isAllowedMediaRef(videoUrl) || !isAllowedMediaRef(maskUrl)) {
      return { ok: false, status: 400, error: "Dải video hoặc mask không hợp lệ hoặc vượt giới hạn dung lượng." };
    }
    if (videoUrl.length + maskUrl.length > MAX_VIDEO_URI_CHARS) {
      return { ok: false, status: 400, error: "Tổng dung lượng dải video vượt quá giới hạn 18 MB." };
    }
    const width = Number(body.width || 0);
    const height = Number(body.height || 0);
    const fps = Number(body.fps || 25);
    if (!Number.isFinite(width) || width < 2 || !Number.isFinite(height) || height < 2) {
      return { ok: false, status: 400, error: "Kích thước vùng xử lý không hợp lệ." };
    }
    return {
      ok: true,
      action: "submit",
      videoDataUrl: videoUrl,
      maskDataUrl: maskUrl,
      width: Math.round(width),
      height: Math.round(height),
      fps: Number.isFinite(fps) ? Math.max(1, Math.min(60, Math.round(fps))) : 25,
    };
  }
  if (action === "poll") {
    const jobId = String(body.job_id || "").trim();
    if (!isSafeJobId(jobId)) {
      return { ok: false, status: 400, error: "Mã tác vụ Cloud Inpaint không hợp lệ." };
    }
    const provider = String(body.provider || "").trim().toLowerCase();
    if (provider && provider !== "replicate" && provider !== "runpod") {
      return { ok: false, status: 400, error: "Nhà cung cấp Cloud Inpaint không hợp lệ." };
    }
    return { ok: true, action: "poll", jobId, provider };
  }
  return { ok: false, status: 400, error: "Hành động Cloud Inpaint không hợp lệ." };
}

export function buildReplicatePayload(input, env = process.env) {
  const version = String(env?.REPLICATE_PROPAINTER_VERSION || "").trim();
  const payload = {
    input: {
      video: input.videoDataUrl,
      mask: input.maskDataUrl,
      fp16: true,
      save_fps: input.fps,
    },
  };
  if (version) payload.version = version;
  return payload;
}

export function buildRunpodPayload(input) {
  return {
    input: {
      video: input.videoDataUrl,
      mask: input.maskDataUrl,
      fps: input.fps,
    },
  };
}

export function normalizeReplicateStatus(data) {
  const status = String(data?.status || "").toLowerCase();
  const rawOut = data?.output;
  const outputUrl = Array.isArray(rawOut) ? rawOut[rawOut.length - 1] || null : (typeof rawOut === "string" ? rawOut : null);
  return {
    provider: "replicate",
    job_id: String(data?.id || ""),
    status: status === "succeeded" ? "succeeded" : (status === "failed" || status === "canceled" ? status : "processing"),
    output_url: outputUrl,
    error: data?.error ? String(data.error) : null,
  };
}

export function normalizeRunpodStatus(data) {
  const status = String(data?.status || "").toUpperCase();
  const rawOut = data?.output;
  let outputUrl = null;
  if (typeof rawOut === "string") outputUrl = rawOut;
  else if (rawOut && typeof rawOut === "object") outputUrl = rawOut.video_url || rawOut.output_url || null;
  let mapped = "processing";
  if (status === "COMPLETED") mapped = "succeeded";
  else if (status === "FAILED" || status === "CANCELLED" || status === "TIMED_OUT") mapped = "failed";
  return {
    provider: "runpod",
    job_id: String(data?.id || ""),
    status: mapped,
    output_url: outputUrl,
    error: data?.error ? String(data.error) : null,
  };
}
