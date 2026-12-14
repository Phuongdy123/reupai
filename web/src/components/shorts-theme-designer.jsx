"use client";

import { useEffect, useState } from "react";

const STORAGE_KEY = "reupai:shorts-themes-v1";

export const BUILTIN_SHORTS_THEMES = [
  {
    id: "cinema_red",
    name: "Đỏ Đen Cinema",
    preset_id: "cinema_red",
    top_bg_start: "#1a070b",
    top_bg_end: "#0c0a0f",
    bottom_bg_start: "#0c0a0f",
    bottom_bg_end: "#1e090e",
    accent_color: "#ef4444",
    title_color: "#ffffff",
    caption_color: "#fde68a",
    top_badge: "REVIEW PHIM HOT",
    top_title: "CỰC PHẨM KHÔNG THỂ BỎ LỠ",
    bottom_caption: "Theo dõi kênh để xem trọn bộ & phần tiếp theo!",
    bottom_sub: "@ReupAI.Studio",
    video_height: 700,
  },
  {
    id: "gaming_gold",
    name: "Gaming Vàng Neon",
    preset_id: "gaming_gold",
    top_bg_start: "#0b1938",
    top_bg_end: "#130f26",
    bottom_bg_start: "#130f26",
    bottom_bg_end: "#1c1230",
    accent_color: "#f59e0b",
    title_color: "#fef08a",
    caption_color: "#ffffff",
    top_badge: "HIGHLIGHT GAME",
    top_title: "PHA XỬ LÝ ĐỈNH CAO GÂY BÃO",
    bottom_caption: "Comment đội hình bạn thích nhất bên dưới!",
    bottom_sub: "@GameShortsVN",
    video_height: 700,
  },
  {
    id: "boss_luxury",
    name: "Tổng Tài Sang Trọng",
    preset_id: "boss_luxury",
    top_bg_start: "#1b130a",
    top_bg_end: "#0a0a0d",
    bottom_bg_start: "#0a0a0d",
    bottom_bg_end: "#1c1309",
    accent_color: "#eab308",
    title_color: "#fef9c3",
    caption_color: "#f8fafc",
    top_badge: "TỔNG TÀI BÁ ĐẠO",
    top_title: "CHỦ TỊCH GIẢ NGHÈO VÀ CÁI KẾT",
    bottom_caption: "Bấm đăng ký để đón xem tập mới mỗi ngày!",
    bottom_sub: "@PhimTongTai",
    video_height: 700,
  },
  {
    id: "xianxia_jade",
    name: "Tiên Hiệp Huyền Ảo",
    preset_id: "xianxia_jade",
    top_bg_start: "#062126",
    top_bg_end: "#0a1019",
    bottom_bg_start: "#0a1019",
    bottom_bg_end: "#09232c",
    accent_color: "#14b8a6",
    title_color: "#ecfeff",
    caption_color: "#99f6e4",
    top_badge: "HOẠT HÌNH 3D",
    top_title: "PHẾ VẬT NGHỊCH THIÊN THÀNH ĐẾ",
    bottom_caption: "Xem trọn bộ Vietsub Full HD trên kênh!",
    bottom_sub: "@TienHiep3D",
    video_height: 700,
  },
  {
    id: "anime_pop",
    name: "Anime Tím Hồng",
    preset_id: "anime_pop",
    top_bg_start: "#260a2e",
    top_bg_end: "#0f0a1a",
    bottom_bg_start: "#0f0a1a",
    bottom_bg_end: "#2b0b26",
    accent_color: "#ec4899",
    title_color: "#ffffff",
    caption_color: "#fbcfe8",
    top_badge: "ANIME TRENDING",
    top_title: "KHOẢNH KHẮC ĐỈNH NHẤT TẬP MỚI",
    bottom_caption: "Thả tim & lưu lại nếu bạn mê bộ này!",
    bottom_sub: "@AnimeShorts",
    video_height: 700,
  },
];

export const DEFAULT_SHORTS_THEME = {
  enabled: false,
  ...BUILTIN_SHORTS_THEMES[0],
  top_image_data: "",
  bottom_image_data: "",
};

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("Không đọc được file ảnh."));
    reader.readAsDataURL(file);
  });
}

export function ShortsThemeDesigner({ value, onChange, client, connected }) {
  const theme = value || DEFAULT_SHORTS_THEME;
  const [open, setOpen] = useState(true);
  const [savedTemplates, setSavedTemplates] = useState([]);
  const [templateName, setTemplateName] = useState("");
  const [selectedSavedId, setSelectedSavedId] = useState("");
  const [aiPrompt, setAiPrompt] = useState("");
  const [aiBusy, setAiBusy] = useState(false);
  const [showSafeZone, setShowSafeZone] = useState(true);
  const [statusMsg, setStatusMsg] = useState("");

  useEffect(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) setSavedTemplates(parsed);
      }
    } catch {}
    if (connected && client) {
      client.json("/api/library/ui-state/shorts_themes_v1").then((res) => {
        const remote = res?.value?.templates;
        if (Array.isArray(remote) && remote.length > 0) {
          setSavedTemplates((prev) => {
            const byId = new Map(prev.map((t) => [t.id, t]));
            remote.forEach((t) => { if (t?.id) byId.set(t.id, t); });
            const merged = Array.from(byId.values());
            try { localStorage.setItem(STORAGE_KEY, JSON.stringify(merged)); } catch {}
            return merged;
          });
        }
      }).catch(() => {});
    }
  }, [connected, client]);

  const persistTemplates = (nextList) => {
    setSavedTemplates(nextList);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(nextList));
    } catch {}
    if (connected && client) {
      void client.json("/api/library/ui-state/shorts_themes_v1", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ value: { templates: nextList } }),
      }).catch(() => {});
    }
  };

  const patch = (updates) => {
    onChange({ ...theme, ...updates });
  };

  const applyTemplate = (tpl, keepCurrentText = false) => {
    if (!tpl) return;
    patch({
      enabled: true,
      preset_id: tpl.preset_id || "cinema_red",
      top_bg_start: tpl.top_bg_start || "#1a070b",
      top_bg_end: tpl.top_bg_end || "#0c0a0f",
      bottom_bg_start: tpl.bottom_bg_start || "#0c0a0f",
      bottom_bg_end: tpl.bottom_bg_end || "#1e090e",
      accent_color: tpl.accent_color || "#ef4444",
      title_color: tpl.title_color || "#ffffff",
      caption_color: tpl.caption_color || "#fde68a",
      top_image_data: tpl.top_image_data || "",
      bottom_image_data: tpl.bottom_image_data || "",
      video_height: tpl.video_height || 700,
      ...(keepCurrentText
        ? {}
        : {
            top_badge: tpl.top_badge ?? theme.top_badge,
            top_title: tpl.top_title ?? theme.top_title,
            bottom_caption: tpl.bottom_caption ?? theme.bottom_caption,
            bottom_sub: tpl.bottom_sub ?? theme.bottom_sub,
          }),
    });
    setStatusMsg(`Đã áp dụng mẫu “${tpl.name}” — bạn chỉ cần sửa Tiêu đề & Nội dung bên dưới.`);
  };

  const saveCurrentTemplate = () => {
    const cleanName = templateName.trim() || `Mẫu Shorts ${savedTemplates.length + 1}`;
    const newTpl = {
      id: `tpl_${Date.now()}`,
      name: cleanName,
      preset_id: theme.preset_id || "cinema_red",
      top_bg_start: theme.top_bg_start,
      top_bg_end: theme.top_bg_end,
      bottom_bg_start: theme.bottom_bg_start,
      bottom_bg_end: theme.bottom_bg_end,
      accent_color: theme.accent_color,
      title_color: theme.title_color,
      caption_color: theme.caption_color,
      top_badge: theme.top_badge,
      top_title: theme.top_title,
      bottom_caption: theme.bottom_caption,
      bottom_sub: theme.bottom_sub,
      top_image_data: theme.top_image_data || "",
      bottom_image_data: theme.bottom_image_data || "",
      video_height: theme.video_height || 700,
    };
    const next = [newTpl, ...savedTemplates.filter((t) => t.name !== cleanName)].slice(0, 20);
    persistTemplates(next);
    setSelectedSavedId(newTpl.id);
    setTemplateName("");
    setStatusMsg(`Đã lưu mẫu “${cleanName}” — lần sau chỉ cần chọn mẫu và dán tiêu đề mới!`);
  };

  const deleteSavedTemplate = () => {
    if (!selectedSavedId) return;
    const next = savedTemplates.filter((t) => t.id !== selectedSavedId);
    persistTemplates(next);
    setSelectedSavedId("");
    setStatusMsg("Đã xóa mẫu đã lưu.");
  };

  const handleUploadBanner = async (slot, file) => {
    if (!file) return;
    try {
      const dataUrl = await readFileAsDataUrl(file);
      if (slot === "top") {
        patch({ enabled: true, top_image_data: dataUrl });
        setStatusMsg(`Đã nạp ảnh bìa Trên (${file.name}).`);
      } else {
        patch({ enabled: true, bottom_image_data: dataUrl });
        setStatusMsg(`Đã nạp ảnh bìa Dưới (${file.name}).`);
      }
    } catch (err) {
      setStatusMsg(err?.message || "Không đọc được file ảnh.");
    }
  };

  const runAiGenerate = async () => {
    if (!connected || !client) {
      setStatusMsg("Hãy kết nối Local Engine để AI tự thiết kế mẫu theme.");
      return;
    }
    setAiBusy(true);
    setStatusMsg("AI đang thiết kế mẫu khung bìa 9:16, phối màu & tiêu đề…");
    try {
      const res = await client.json("/api/studio/shorts-theme/ai-generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          prompt: aiPrompt.trim() || theme.top_title || "Shorts nổi bật thu hút",
          video_title: theme.top_title || "",
        }),
        timeoutMs: 45000,
      });
      if (res?.theme) {
        patch({ ...res.theme, enabled: true });
        setStatusMsg(`AI đã thiết kế xong mẫu “${res.theme.name || "Shorts Theme"}”! Bạn có thể bấm Lưu mẫu để dùng lại.`);
      }
    } catch (err) {
      setStatusMsg(`Không tạo được mẫu AI: ${err?.message || "Thử lại sau."}`);
    } finally {
      setAiBusy(false);
    }
  };

  const topBgStyle = theme.top_image_data
    ? { backgroundImage: `linear-gradient(rgba(0,0,0,0.32), rgba(0,0,0,0.42)), url(${theme.top_image_data})`, backgroundSize: "cover", backgroundPosition: "center" }
    : { background: `linear-gradient(180deg, ${theme.top_bg_start || "#1a070b"}, ${theme.top_bg_end || "#0c0a0f"})` };

  const bottomBgStyle = theme.bottom_image_data
    ? { backgroundImage: `linear-gradient(rgba(0,0,0,0.35), rgba(0,0,0,0.48)), url(${theme.bottom_image_data})`, backgroundSize: "cover", backgroundPosition: "center" }
    : { background: `linear-gradient(180deg, ${theme.bottom_bg_start || "#0c0a0f"}, ${theme.bottom_bg_end || "#1e090e"})` };

  return (
    <section
      style={{
        marginTop: "10px",
        padding: "12px 14px",
        borderRadius: "10px 3px 10px 3px",
        border: `1px solid ${theme.enabled ? "rgb(239 68 68 / 52%)" : "rgb(255 255 255 / 12%)"}`,
        background: theme.enabled ? "rgba(220, 38, 38, 0.07)" : "rgba(15, 15, 20, 0.55)",
        display: "flex",
        flexDirection: "column",
        gap: "10px",
      }}
    >
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
        <label style={{ display: "inline-flex", alignItems: "center", gap: "8px", cursor: "pointer", fontSize: "13px", fontWeight: 700 }}>
          <input
            type="checkbox"
            checked={Boolean(theme.enabled)}
            onChange={(e) => patch({ enabled: e.target.checked })}
            style={{ accentColor: "#ef4444" }}
          />
          <span>🎨 Thiết kế Theme 9:16 (Bìa Trên &amp; Dưới + Chữ nổi bật)</span>
        </label>
        <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
          <small className="muted" style={{ fontSize: "11px" }}>
            {theme.enabled ? "Đang bật — tự áp vào mọi video Shorts xuất ra" : "Tắt — xuất full khung 9:16 mặc định"}
          </small>
          <button type="button" className="btn secondary" style={{ padding: "3px 9px", fontSize: "11px" }} onClick={() => setOpen((v) => !v)}>
            {open ? "Thu gọn ▴" : "Mở thiết kế ▾"}
          </button>
        </div>
      </div>

      {open && (
        <div style={{ display: "grid", gridTemplateColumns: "196px minmax(0, 1fr)", gap: "14px", alignItems: "start" }}>
          {/* LIVE 9:16 PHONE FRAME PREVIEW */}
          <div
            style={{
              position: "relative",
              width: "196px",
              height: "348px",
              borderRadius: "14px",
              overflow: "hidden",
              border: `2px solid ${theme.accent_color || "#ef4444"}`,
              background: "#09090d",
              display: "flex",
              flexDirection: "column",
              boxShadow: "0 12px 28px rgba(0,0,0,0.45)",
            }}
          >
            {/* Top Cover Band */}
            <div
              style={{
                flex: "0 0 31%",
                ...topBgStyle,
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center",
                padding: "8px 10px",
                textAlign: "center",
                gap: "5px",
                borderBottom: `2px solid ${theme.accent_color || "#ef4444"}`,
              }}
            >
              {theme.top_badge && (
                <span style={{ padding: "2px 7px", borderRadius: "5px", background: theme.accent_color || "#ef4444", color: "#fff", fontSize: "8.5px", fontWeight: 800, letterSpacing: "0.04em" }}>
                  {theme.top_badge}
                </span>
              )}
              <div style={{ color: theme.title_color || "#fff", fontSize: "12px", fontWeight: 900, lineHeight: 1.2, textShadow: "0 2px 6px rgba(0,0,0,0.9)" }}>
                {theme.top_title || "TIÊU ĐỀ NỔI BẬT PHÍA TRÊN"}
              </div>
            </div>

            {/* Center Video Slot */}
            <div
              style={{
                flex: "1 1 auto",
                background: "linear-gradient(135deg, #161822, #0d0f16)",
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center",
                color: "#94a3b8",
                fontSize: "10.5px",
                textAlign: "center",
                padding: "8px",
              }}
            >
              <strong style={{ color: "#e2e8f0", fontSize: "11px" }}>▶ Khung Video Chính</strong>
              <small style={{ fontSize: "9.5px", marginTop: "2px" }}>Tự canh giữa 1080×{theme.video_height || 700}</small>
            </div>

            {/* Bottom Cover Band */}
            <div
              style={{
                flex: "0 0 31%",
                ...bottomBgStyle,
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center",
                padding: "8px 10px",
                textAlign: "center",
                gap: "5px",
                borderTop: `2px solid ${theme.accent_color || "#ef4444"}`,
              }}
            >
              <div style={{ color: theme.caption_color || "#fde68a", fontSize: "10.5px", fontWeight: 700, lineHeight: 1.25, textShadow: "0 1px 4px rgba(0,0,0,0.9)" }}>
                {theme.bottom_caption || "Nội dung / CTA phía dưới"}
              </div>
              {theme.bottom_sub && (
                <span style={{ padding: "2px 8px", borderRadius: "6px", background: "rgba(10,10,16,0.75)", border: `1px solid ${theme.accent_color || "#ef4444"}`, color: "#f8fafc", fontSize: "9px", fontWeight: 700 }}>
                  {theme.bottom_sub}
                </span>
              )}
            </div>
            {showSafeZone && (
              <>
                <div title="Vùng nút Like/Comment/Share TikTok & Shorts" style={{ position: "absolute", right: 4, top: "50%", width: 26, height: 118, borderRadius: 6, border: "1.5px dashed rgba(250,204,21,0.85)", background: "rgba(250,204,21,0.12)", pointerEvents: "none", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 7.5, color: "#fde047", fontWeight: 700, writingMode: "vertical-rl" }}>
                  LIKE / SHARE
                </div>
                <div title="Vùng mô tả đáy TikTok & Shorts" style={{ position: "absolute", left: 4, right: 4, bottom: 4, height: 42, borderRadius: 6, border: "1.5px dashed rgba(250,204,21,0.85)", background: "rgba(250,204,21,0.12)", pointerEvents: "none", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 7.5, color: "#fde047", fontWeight: 700 }}>
                  SAFE-ZONE MÔ TẢ
                </div>
              </>
            )}
          </div>

          {/* RIGHT DESIGN CONTROLS */}
          <div style={{ display: "flex", flexDirection: "column", gap: "9px", fontSize: "12px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 11.5, cursor: "pointer" }}>
                <input type="checkbox" checked={showSafeZone} onChange={(e) => setShowSafeZone(e.target.checked)} />
                <span>Khung an toàn TikTok / Shorts</span>
              </label>
              <a href="/studio/thumbnail" className="btn secondary" style={{ padding: "3px 9px", fontSize: 11, textDecoration: "none" }}>
                ✨ Mở trong Thumbnail Studio 9:16
              </a>
            </div>
            {/* Built-in & Saved Templates */}
            <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", alignItems: "center" }}>
              <span className="muted" style={{ fontSize: "11.5px", fontWeight: 700 }}>Mẫu nhanh:</span>
              {BUILTIN_SHORTS_THEMES.map((tpl) => (
                <button
                  key={tpl.id}
                  type="button"
                  onClick={() => applyTemplate(tpl, false)}
                  style={{
                    padding: "4px 9px",
                    borderRadius: "6px 2px 6px 2px",
                    border: `1px solid ${theme.preset_id === tpl.id ? tpl.accent_color : "rgba(255,255,255,0.14)"}`,
                    background: theme.preset_id === tpl.id ? "rgba(220,38,38,0.18)" : "rgba(255,255,255,0.03)",
                    color: "#f8fafc",
                    fontSize: "11px",
                    fontWeight: theme.preset_id === tpl.id ? 700 : 500,
                    cursor: "pointer",
                  }}
                >
                  {tpl.name}
                </button>
              ))}
            </div>

            {/* Saved Reusable Templates Row */}
            <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", alignItems: "center" }}>
              <select
                aria-label="Chọn mẫu theme đã lưu"
                value={selectedSavedId}
                onChange={(e) => {
                  const id = e.target.value;
                  setSelectedSavedId(id);
                  const found = savedTemplates.find((t) => t.id === id);
                  if (found) applyTemplate(found, false);
                }}
                style={{ minHeight: "32px", padding: "0 8px", borderRadius: "7px 2px 7px 2px", border: "1px solid rgba(255,255,255,0.14)", background: "#0d0d10", color: "#f8fafc", fontSize: "11.5px", minWidth: "170px" }}
              >
                <option value="">Mẫu của bạn đã lưu ({savedTemplates.length})</option>
                {savedTemplates.map((t) => (
                  <option key={t.id} value={t.id}>★ {t.name}</option>
                ))}
              </select>
              <input
                type="text"
                value={templateName}
                onChange={(e) => setTemplateName(e.target.value)}
                placeholder="Đặt tên mẫu để lưu dùng lại…"
                style={{ minHeight: "32px", padding: "0 9px", borderRadius: "7px 2px 7px 2px", border: "1px solid rgba(255,255,255,0.14)", background: "#0d0d10", color: "#f8fafc", fontSize: "11.5px", flex: "1 1 150px" }}
              />
              <button type="button" className="btn primary" style={{ minHeight: "32px", padding: "0 10px", fontSize: "11.5px" }} onClick={saveCurrentTemplate}>
                💾 Lưu mẫu
              </button>
              {selectedSavedId && (
                <button type="button" className="btn secondary" style={{ minHeight: "32px", padding: "0 9px", fontSize: "11.5px" }} onClick={deleteSavedTemplate}>
                  Xóa mẫu
                </button>
              )}
            </div>

            {/* Quick Text Paste Inputs (Title & Content) */}
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1.6fr", gap: "8px" }}>
              <label style={{ display: "flex", flexDirection: "column", gap: "3px" }}>
                <span className="muted" style={{ fontSize: "11px" }}>Nhãn góc trên (Badge)</span>
                <input
                  type="text"
                  value={theme.top_badge || ""}
                  onChange={(e) => patch({ enabled: true, top_badge: e.target.value })}
                  placeholder="VD: REVIEW PHIM HOT"
                  style={{ minHeight: "32px", padding: "0 9px", borderRadius: "7px 2px 7px 2px", border: "1px solid rgba(255,255,255,0.14)", background: "#0d0d10", color: "#f8fafc", fontSize: "12px" }}
                />
              </label>
              <label style={{ display: "flex", flexDirection: "column", gap: "3px" }}>
                <span className="muted" style={{ fontSize: "11px" }}>Tiêu đề lớn phía trên (Dán Title)</span>
                <input
                  type="text"
                  value={theme.top_title || ""}
                  onChange={(e) => patch({ enabled: true, top_title: e.target.value })}
                  placeholder="VD: TỔNG TÀI LẠNH LÙNG VÀ CÁI KẾT"
                  style={{ minHeight: "32px", padding: "0 9px", borderRadius: "7px 2px 7px 2px", border: "1px solid rgba(239,68,68,0.4)", background: "#0d0d10", color: "#f8fafc", fontSize: "12px", fontWeight: 600 }}
                />
              </label>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "1.6fr 1fr", gap: "8px" }}>
              <label style={{ display: "flex", flexDirection: "column", gap: "3px" }}>
                <span className="muted" style={{ fontSize: "11px" }}>Nội dung / CTA phía dưới (Dán Nội dung)</span>
                <input
                  type="text"
                  value={theme.bottom_caption || ""}
                  onChange={(e) => patch({ enabled: true, bottom_caption: e.target.value })}
                  placeholder="VD: Theo dõi kênh để xem tập tiếp theo!"
                  style={{ minHeight: "32px", padding: "0 9px", borderRadius: "7px 2px 7px 2px", border: "1px solid rgba(255,255,255,0.14)", background: "#0d0d10", color: "#f8fafc", fontSize: "12px" }}
                />
              </label>
              <label style={{ display: "flex", flexDirection: "column", gap: "3px" }}>
                <span className="muted" style={{ fontSize: "11px" }}>Tên kênh / @Handle dưới cùng</span>
                <input
                  type="text"
                  value={theme.bottom_sub || ""}
                  onChange={(e) => patch({ enabled: true, bottom_sub: e.target.value })}
                  placeholder="@TenKenhCuaBan"
                  style={{ minHeight: "32px", padding: "0 9px", borderRadius: "7px 2px 7px 2px", border: "1px solid rgba(255,255,255,0.14)", background: "#0d0d10", color: "#f8fafc", fontSize: "12px" }}
                />
              </label>
            </div>

            {/* Upload Custom Top & Bottom Cover Images */}
            <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", alignItems: "center" }}>
              <label className="btn secondary" style={{ minHeight: "30px", padding: "4px 10px", fontSize: "11.5px", cursor: "pointer", display: "inline-flex", alignItems: "center", gap: "5px" }}>
                🖼 Tải ảnh bìa Trên
                <input type="file" accept="image/*" hidden onChange={(e) => void handleUploadBanner("top", e.target.files?.[0])} />
              </label>
              {theme.top_image_data && (
                <button type="button" className="btn secondary" style={{ minHeight: "30px", padding: "3px 8px", fontSize: "11px" }} onClick={() => patch({ top_image_data: "" })}>
                  ✕ Bỏ ảnh trên
                </button>
              )}
              <label className="btn secondary" style={{ minHeight: "30px", padding: "4px 10px", fontSize: "11.5px", cursor: "pointer", display: "inline-flex", alignItems: "center", gap: "5px" }}>
                🖼 Tải ảnh bìa Dưới
                <input type="file" accept="image/*" hidden onChange={(e) => void handleUploadBanner("bottom", e.target.files?.[0])} />
              </label>
              {theme.bottom_image_data && (
                <button type="button" className="btn secondary" style={{ minHeight: "30px", padding: "3px 8px", fontSize: "11px" }} onClick={() => patch({ bottom_image_data: "" })}>
                  ✕ Bỏ ảnh dưới
                </button>
              )}
              <label style={{ display: "inline-flex", alignItems: "center", gap: "5px", fontSize: "11px" }} className="muted">
                Màu viền:
                <input type="color" value={theme.accent_color || "#ef4444"} onChange={(e) => patch({ enabled: true, accent_color: e.target.value })} style={{ width: "24px", height: "24px", padding: 0, border: "none", background: "none", cursor: "pointer" }} />
              </label>
            </div>

            {/* AI Auto Theme Generator */}
            <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", alignItems: "center" }}>
              <input
                type="text"
                value={aiPrompt}
                onChange={(e) => setAiPrompt(e.target.value)}
                placeholder="Mô tả ý tưởng cho AI thiết kế mẫu (vd: Game TFT xanh vàng nổi bật, Review tổng tài đỏ đen…)"
                style={{ minHeight: "32px", padding: "0 9px", borderRadius: "7px 2px 7px 2px", border: "1px solid rgba(255,255,255,0.14)", background: "#0d0d10", color: "#f8fafc", fontSize: "11.5px", flex: "1 1 220px" }}
              />
              <button
                type="button"
                className="btn primary"
                disabled={aiBusy || !connected}
                onClick={runAiGenerate}
                style={{ minHeight: "32px", padding: "0 12px", fontSize: "11.5px", fontWeight: 700 }}
              >
                {aiBusy ? "⏳ AI đang thiết kế…" : "✨ AI thiết kế mẫu"}
              </button>
            </div>

            {statusMsg && <small style={{ color: "#fca5a5", fontSize: "11px" }}>{statusMsg}</small>}
          </div>
        </div>
      )}
    </section>
  );
}
