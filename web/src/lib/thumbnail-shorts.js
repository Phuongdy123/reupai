export const SHORTS_DEFAULTS = {
  top: "check", bottom: "stripe", topColor: "#751421", bottomColor: "#191a22",
  strength: 12, slot: 608, fit: false,
};

export const SHORTS_PATTERNS = { check: "Caro", stripe: "Sọc chéo", dots: "Chấm", plain: "Nhẵn" };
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
export function drawShorts(canvas, design, image, { overlay = false, guide = false } = {}) {
  const ctx = canvas.getContext("2d");
  const { panels: p, line1, line2, line1Color, line2Color, badge, badgeBg, episodeBadge, episodeBg, fontSize } = design;
  const h = (1920 - p.slot) / 2;
  ctx.save();
  ctx.clearRect(0, 0, 1080, 1920);
  drawBand(ctx, 0, h, p.topColor, p.top, p.strength);
  drawBand(ctx, h + p.slot, h, p.bottomColor, p.bottom, p.strength);
  drawLabel(ctx, badge, badgeBg, false);
  drawLabel(ctx, episodeBadge.toUpperCase(), episodeBg, true);
  const head = badge.trim() || episodeBadge.trim() ? 136 : 28;
  drawText(ctx, line1, line1Color, fontSize, (head + h - 16) / 2, h - head - 28);
  drawText(ctx, line2, line2Color, Math.round(fontSize * 0.8), h + p.slot + h * 0.39, h * 0.65);
  if (!overlay) {
    ctx.fillStyle = "#09090b";
    ctx.fillRect(0, h, 1080, p.slot);
    if (image) {
      const scale = (p.fit ? Math.min : Math.max)(1080 / image.width, p.slot / image.height);
      const w = image.width * scale, height = image.height * scale;
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, h, 1080, p.slot);
      ctx.clip();
      ctx.drawImage(image, (1080 - w) / 2, (1920 - height) / 2, w, height);
      ctx.restore();
    } else if (guide) {
      ctx.fillStyle = "#9ca3af";
      ctx.textAlign = "center";
      ctx.font = "600 44px 'Segoe UI',sans-serif";
      ctx.fillText("Chọn video để xem trước", 540, 960);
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
