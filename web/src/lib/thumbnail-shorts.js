export const SHORTS_DEFAULTS = {
  top: "check", bottom: "stripe", topColor: "#751421", bottomColor: "#191a22",
  strength: 12, slot: 608, fit: false,
  accentBorder: true, accentColor: "#ef4444", channelTag: "",
};

export const SHORTS_PATTERNS = {
  check: "Caro",
  stripe: "Sọc chéo",
  dots: "Chấm",
  gradient: "Gradient",
  glow: "Ánh sáng",
  plain: "Nhẵn",
};
export const SHORTS_SLOTS = [[608, "16:9"], [1080, "1:1"], [1352, "4:5"]];

export function normalizePanels(value = {}) {
  const cfg = { ...SHORTS_DEFAULTS };
  for (const key of ["top", "bottom"]) {
    if (Object.hasOwn(SHORTS_PATTERNS, value[key])) cfg[key] = value[key];
    const color = value[key + "Color"];
    if (/^#[0-9a-f]{6}$/i.test(color)) cfg[key + "Color"] = color;
  }
  if (SHORTS_SLOTS.some(([h]) => value.slot === h)) cfg.slot = value.slot;
  cfg.fit = value.fit === true;
  if (Number.isFinite(value.strength)) cfg.strength = Math.min(35, Math.max(0, value.strength));
  if (typeof value.accentBorder === "boolean") cfg.accentBorder = value.accentBorder;
  if (/^#[0-9a-f]{6}$/i.test(value.accentColor)) cfg.accentColor = value.accentColor;
  if (typeof value.channelTag === "string") cfg.channelTag = value.channelTag.slice(0, 48);
  return cfg;
}

export function thumbnailVideoOutput(item) {
  return Boolean(item?.video_id && item.asset_type !== "subtitle" && ["subtitle", "voiceover"].includes(item.mode));
}

export function wholeWords(text, limit) {
  const clean = String(text || "").normalize("NFC").replace(/\s+/g, " ").trim();
  if (clean.length <= limit) return clean;
  const cut = clean.lastIndexOf(" ", limit);
  return (cut > 0 ? clean.slice(0, cut) : clean.split(" ")[0]).replace(/[\s,;:\-–—/]+$/, "");
}

function drawBand(ctx, y, h, color, pattern, strength) {
  ctx.save();
  ctx.translate(0, y);
  ctx.beginPath();
  ctx.rect(0, 0, 1080, h);
  ctx.clip();
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, 1080, h);
  ctx.globalAlpha = strength / 100;
  ctx.fillStyle = ctx.strokeStyle = "#ffffff";
  if (pattern === "stripe") {
    ctx.lineWidth = 22;
    ctx.beginPath();
    for (let x = 0; x < 1080 + h + 80; x += 74) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x - h, h);
    }
    ctx.stroke();
  } else if (pattern === "check") {
    for (let i = 0; i < h; i += 72) {
      for (let x = i % 144; x < 1080; x += 144) ctx.fillRect(x, i, 72, 72);
    }
  } else if (pattern === "dots") {
    for (let i = 20; i < h; i += 46) {
      for (let x = 20; x < 1080; x += 46) {
        ctx.beginPath();
        ctx.arc(x, i, 6, 0, 2 * Math.PI);
        ctx.fill();
      }
    }
  } else if (pattern === "gradient") {
    ctx.globalAlpha = 1;
    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, "rgba(255,255,255," + (strength / 140).toFixed(2) + ")");
    g.addColorStop(0.55, "rgba(0,0,0,0)");
    g.addColorStop(1, "rgba(0,0,0," + Math.min(0.75, 0.28 + strength / 80).toFixed(2) + ")");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 1080, h);
  } else if (pattern === "glow") {
    ctx.globalAlpha = 1;
    const rg = ctx.createRadialGradient(540, h * 0.45, 24, 540, h * 0.45, Math.max(540, h));
    rg.addColorStop(0, "rgba(255,255,255," + Math.min(0.42, (strength + 8) / 90).toFixed(2) + ")");
    rg.addColorStop(0.65, "rgba(0,0,0,0)");
    rg.addColorStop(1, "rgba(0,0,0,0.48)");
    ctx.fillStyle = rg;
    ctx.fillRect(0, 0, 1080, h);
  }
  ctx.restore();
}

function drawText(ctx, text, color, size, center, height) {
  if (!text.trim()) return;
  const words = text.trim().split(/\s+/);
  let lines;
  for (; ; size -= 2) {
    ctx.font = "900 " + size + "px 'Segoe UI',Arial,sans-serif";
    lines = [];
    let line = "";
    for (const word of words) {
      const next = line ? line + " " + word : word;
      if (line && ctx.measureText(next).width > 930) {
        lines.push(line);
        line = word;
      } else line = next;
    }
    lines.push(line);
    if (lines.length * size * 1.23 <= height || size <= 30) break;
  }
  ctx.save();
  ctx.translate(540, center);
  ctx.scale(1, Math.min(1, height / (lines.length * size * 1.23)));
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.lineJoin = "round";
  ctx.strokeStyle = "#09090bf2";
  ctx.lineWidth = Math.max(4, size * 0.115);
  ctx.fillStyle = color;
  lines.forEach((line, index) => {
    const y = (index - (lines.length - 1) / 2) * size * 1.23;
    ctx.strokeText(line, 0, y, 942);
    ctx.fillText(line, 0, y, 942);
  });
  ctx.restore();
}

function drawLabel(ctx, text, bg, right) {
  if (!text.trim()) return;
  ctx.font = "900 39px 'Segoe UI',Arial,sans-serif";
  const w = Math.min(440, ctx.measureText(text).width + 50);
  const x = right ? 1020 - w : 60;
  ctx.fillStyle = bg;
  ctx.beginPath();
  ctx.roundRect(x, 55, w, 68, [15, 4, 15, 4]);
  ctx.fill();
  const [r, g, b] = bg.slice(1).match(/../g).map(v => parseInt(v, 16));
  ctx.fillStyle = (r * 299 + g * 587 + b * 114) > 150000 ? "#09090b" : "#fff";
  ctx.textBaseline = "middle";
  ctx.fillText(text, x + 25, 89, w - 50);
}

// The same artwork feeds the preview, image export and transparent FFmpeg overlay.
export function drawShorts(canvas, design, image, { overlay = false, guide = false, safeZone = false } = {}) {
  const ctx = canvas.getContext("2d");
  const { panels: p, line1, line2, line1Color, line2Color, badge, badgeBg, episodeBadge, episodeBg, fontSize, logoImage, logoSize } = design;
  const h = (1920 - p.slot) / 2;
  ctx.save();
  ctx.clearRect(0, 0, 1080, 1920);
  drawBand(ctx, 0, h, p.topColor, p.top, p.strength);
  drawBand(ctx, h + p.slot, h, p.bottomColor, p.bottom, p.strength);
  drawLabel(ctx, badge, badgeBg, false);
  drawLabel(ctx, episodeBadge.toUpperCase(), episodeBg, true);
  const head = badge.trim() || episodeBadge.trim() ? 136 : 28;
  drawText(ctx, line1, line1Color, fontSize, (head + h - 16) / 2, h - head - 28);
  drawText(ctx, line2, line2Color, Math.round(fontSize * 0.8), h + p.slot + h * 0.36, h * 0.56);
  if (p.channelTag && p.channelTag.trim()) {
    ctx.save();
    ctx.font = "700 34px 'Segoe UI',Arial,sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = "rgba(255,255,255,0.78)";
    ctx.fillText(p.channelTag.trim(), 540, h + p.slot + h * 0.78, 920);
    ctx.restore();
  }
  if (p.accentBorder) {
    ctx.save();
    ctx.fillStyle = p.accentColor || "#ef4444";
    ctx.shadowColor = p.accentColor || "#ef4444";
    ctx.shadowBlur = 18;
    ctx.fillRect(0, h - 6, 1080, 6);
    ctx.fillRect(0, h + p.slot, 1080, 6);
    ctx.restore();
  }
  if (logoImage) {
    const lSize = Math.max(60, Math.min(200, Number(logoSize) || 110));
    const ratio = logoImage.width / Math.max(1, logoImage.height);
    const lw = ratio >= 1 ? lSize : lSize * ratio;
    const lh = ratio >= 1 ? lSize / ratio : lSize;
    ctx.save();
    ctx.drawImage(logoImage, 1080 - lw - 44, h + p.slot + h - lh - 44, lw, lh);
    ctx.restore();
  }
  if (!overlay) {
    ctx.fillStyle = "#09090b";
    ctx.fillRect(0, h, 1080, p.slot);
    if (image) {
      const zoom = Math.max(1, Math.min(2.2, Number(design.bgZoom) || 1));
      const panX = Math.max(-50, Math.min(50, Number(design.bgPanX) || 0));
      const panY = Math.max(-50, Math.min(50, Number(design.bgPanY) || 0));
      const scale = (p.fit ? Math.min : Math.max)(1080 / image.width, p.slot / image.height) * zoom;
      const w = image.width * scale, height = image.height * scale;
      const ox = (panX / 100) * 1080 * (zoom - 1);
      const oy = (panY / 100) * p.slot * (zoom - 1);
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, h, 1080, p.slot);
      ctx.clip();
      ctx.drawImage(image, (1080 - w) / 2 + ox, (1920 - height) / 2 + oy, w, height);
      ctx.restore();
    } else if (guide) {
      ctx.fillStyle = "#9ca3af";
      ctx.textAlign = "center";
      ctx.font = "600 44px 'Segoe UI',sans-serif";
      ctx.fillText("Chọn video để xem trước", 540, 960);
    }
    if (guide && safeZone) {
      ctx.save();
      ctx.strokeStyle = "rgba(250,204,21,0.75)";
      ctx.fillStyle = "rgba(250,204,21,0.10)";
      ctx.setLineDash([12, 8]);
      ctx.lineWidth = 3;
      // Right-side TikTok / Shorts action buttons column
      ctx.fillRect(910, 960, 148, 660);
      ctx.strokeRect(910, 960, 148, 660);
      // Bottom caption / navigation bar zone
      ctx.fillRect(24, 1650, 1032, 240);
      ctx.strokeRect(24, 1650, 1032, 240);
      ctx.setLineDash([]);
      ctx.fillStyle = "rgba(250,204,21,0.92)";
      ctx.font = "700 26px 'Segoe UI',sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("VÙNG NÚT LIKE / SHARE", 984, 942);
      ctx.fillText("VÙNG MÔ TẢ TIKTOK / SHORTS (TRÁNH ĐẶT CHỮ CHÍNH)", 540, 1775);
      ctx.restore();
    }
  }
  ctx.restore();
}

export function imageForPublish(canvas) {
  for (const quality of [0.94, 0.86, 0.76, 0.64, 0.5]) {
    const data = canvas.toDataURL("image/jpeg", quality);
    if (data.length * 0.75 < 2 * 1024 * 1024) return data;
  }
  throw new Error("Ảnh quá lớn để đăng. Hãy giảm độ đậm của họa tiết hoặc chọn khung hình khác.");
}
