"use client";

import { useEffect, useState } from "react";
import { useYoutubeConnection } from "./youtube-connection";
import { googleConsentUrl, youtubeRequest } from "../lib/youtube-client";
import { ThreePlatformIcons, UnifiedPublishModal, useSocialConnections } from "./social-platforms";
import { createClient } from "../lib/supabase/client";

export function OutputYoutubeActions({ item, hasChanges = false }) {
  const youtube = useYoutubeConnection();
  const social = useSocialConnections();
  const [publishing, setPublishing] = useState(false);

  const ytReady = Boolean(youtube.connection?.connected && youtube.connection?.channel?.id);
  const fbReady = Boolean(social.facebook?.connected);
  const ttReady = Boolean(social.tiktok?.connected);

  const [selectedPlatforms, setSelectedPlatforms] = useState([]);
  const [title, setTitle] = useState((item.title || item.video_id || "").slice(0, 100));
  const [description, setDescription] = useState("");
  const [privacy, setPrivacy] = useState("public");
  const [scheduleAt, setScheduleAt] = useState("");
  const [ctrTitles, setCtrTitles] = useState([]);
  const [ctrSeo, setCtrSeo] = useState(null);
  const [ctrBusy, setCtrBusy] = useState(false);
  const [fastBusy, setFastBusy] = useState(false);
  const [fastStatus, setFastStatus] = useState("");
  const [fastResults, setFastResults] = useState([]);
  const [fastError, setFastError] = useState("");

  useEffect(() => {
    setSelectedPlatforms((prev) => {
      if (prev.length > 0) return prev;
      if (ytReady) return ["youtube"];
      if (fbReady) return ["facebook"];
      if (ttReady) return ["tiktok"];
      return [];
    });
  }, [ytReady, fbReady, ttReady]);

  const togglePlat = (key) => {
    setSelectedPlatforms((prev) => (prev.includes(key) ? prev.filter((x) => x !== key) : [...prev, key]));
  };

  const url = googleConsentUrl(youtube.connection?.authorization_url);
  const linked = [
    ytReady ? `YouTube (${youtube.connection.channel?.title || "Đã kết nối"})` : null,
    fbReady ? `Facebook (${social.facebook.target?.name || "Đã liên kết"})` : null,
    ttReady ? `TikTok (${social.tiktok.target?.name || "Đã liên kết"})` : null,
  ].filter(Boolean);

  const generateCtr = async () => {
    if (!youtube.client) return;
    setCtrBusy(true);
    setFastError("");
    try {
      const res = await youtube.client.json("/api/studio/ctr-titles", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: title || item.title || item.video_id,
          video_id: item.video_id,
          channel: item.channel || "default",
        }),
      });
      const list = Array.isArray(res?.titles) ? res.titles.filter(Boolean) : [];
      setCtrTitles(list);
      setCtrSeo(res || null);
      if (list[0]) {
        setTitle(list[0].slice(0, 100));
        const hashLine = (res?.hashtags || []).join(" ");
        const desc = [res?.seo_description || "", hashLine].filter(Boolean).join("\n\n");
        if (desc) setDescription(desc.slice(0, 4800));
      }
    } catch (err) {
      setFastError(err?.message || "Chưa tạo được 3 tiêu đề CTR cao.");
    } finally {
      setCtrBusy(false);
    }
  };

  const applyCtr = (chosen) => {
    setTitle(String(chosen || "").slice(0, 100));
    if (ctrSeo?.seo_description || ctrSeo?.hashtags?.length) {
      const hashLine = (ctrSeo.hashtags || []).join(" ");
      const desc = [ctrSeo.seo_description || "", hashLine].filter(Boolean).join("\n\n");
      if (desc) setDescription(desc.slice(0, 4800));
    }
  };

  const runOneClickPublish = async () => {
    if (!youtube.client) {
      setFastError("Chưa kết nối Local Engine.");
      return;
    }
    if (hasChanges) {
      setFastError("Hãy bấm Xuất lại video để lưu chỉnh sửa trước khi đăng.");
      return;
    }
    if (!selectedPlatforms.length) {
      setFastError("Hãy chọn ít nhất 1 nền tảng đã liên kết bên trên.");
      return;
    }

    setFastBusy(true);
    setFastError("");
    setFastResults([]);
    setFastStatus("Đang chuẩn bị nội dung CTR & gửi đăng 1 chạm…");

    try {
      let finalTitle = title.trim() || item.title || item.video_id;
      let finalDesc = description.trim();
      let finalTags = (ctrSeo?.hashtags || []).map((h) => String(h).replace(/^#/, "")).filter(Boolean);
      let activeCtr = ctrSeo;

      // Auto-generate CTR title & SEO if description is still empty
      if (!finalDesc) {
        try {
          const res = await youtube.client.json("/api/studio/ctr-titles", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ title: finalTitle, video_id: item.video_id, channel: item.channel || "default" }),
          });
          activeCtr = res || activeCtr;
          if (res?.titles?.[0] && (!title.trim() || title.trim() === (item.title || "").trim())) {
            finalTitle = String(res.titles[0]).slice(0, 100);
            setTitle(finalTitle);
          }
          const hashLine = (res?.hashtags || []).join(" ");
          finalDesc = [res?.seo_description || "", hashLine].filter(Boolean).join("\n\n").slice(0, 4800);
          if (finalDesc) setDescription(finalDesc);
          if (res?.hashtags?.length) {
            finalTags = res.hashtags.map((h) => String(h).replace(/^#/, "")).filter(Boolean);
          }
        } catch {}
      }

      const vidIdentity = {
        video_id: item.video_id || item.platform_video_id,
        channel: item.channel || item.channel_key || "default",
        mode: item.mode || "voiceover",
      };
      const results = [];

      // 1. YouTube (tự cắt khung & vẽ Thumbnail CTR 1280x720 theo bố cục Thumbnail Studio)
      if (selectedPlatforms.includes("youtube")) {
        if (!ytReady) {
          results.push({ platform: "YouTube", ok: false, detail: "Chưa kết nối kênh YouTube." });
        } else {
          setFastStatus("Đang tạo Thumbnail CTR & đăng lên YouTube…");
          let autoThumbDataUrl = null;
          try {
            let tpl = { enabled: true, preset: "review" };
            try {
              const savedRaw = window.localStorage.getItem("reupai:thumb-layouts-v1");
              const savedList = savedRaw ? JSON.parse(savedRaw) : [];
              if (Array.isArray(savedList) && savedList[0]) tpl = { ...savedList[0], enabled: true };
            } catch {}
            if (!tpl.badge && activeCtr?.badge) tpl.badge = activeCtr.badge;
            const thRes = await youtube.client.json("/api/outputs/auto-thumbnail", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                ...vidIdentity,
                title: finalTitle,
                hook_text: String(activeCtr?.line1 || "").slice(0, 34),
                sub_text: String(activeCtr?.line2 || activeCtr?.hook_3s || "").slice(0, 46),
                episode_badge: String(activeCtr?.episode_badge || ""),
                auto_ctr: !activeCtr?.line1,
                template: tpl,
              }),
            });
            if (thRes?.data_url) autoThumbDataUrl = thRes.data_url;
          } catch {}
          try {
            const publishAtIso = scheduleAt ? new Date(scheduleAt).toISOString() : null;
            const ytRes = await youtubeRequest(youtube.client, "uploads", {
              method: "POST",
              body: JSON.stringify({
                ...vidIdentity,
                account_id: youtube.connection.account_id,
                channel_id: youtube.connection.channel.id,
                request_id: crypto.randomUUID(),
                title: finalTitle.slice(0, 100),
                description: finalDesc,
                tags: finalTags,
                thumbnail: autoThumbDataUrl,
                privacy: publishAtIso ? "private" : privacy,
                made_for_kids: false,
                confirmed: true,
                publish_at: publishAtIso,
              }),
            });
            results.push({
              platform: "YouTube",
              ok: true,
              detail: publishAtIso ? `Đã hẹn đăng (${new Date(publishAtIso).toLocaleString("vi-VN")})` : "Đã bắt đầu tải lên YouTube",
              url: ytRes?.url || "",
            });
          } catch (err) {
            results.push({ platform: "YouTube", ok: false, detail: err?.message || "Lỗi tải lên YouTube." });
          }
        }
      }

      // 2. Facebook & TikTok
      let accountId = "";
      if (selectedPlatforms.includes("facebook") || selectedPlatforms.includes("tiktok")) {
        try {
          const { data } = await createClient().auth.getSession();
          accountId = data.session?.user?.id || "";
        } catch {}
      }

      for (const prov of ["facebook", "tiktok"]) {
        if (!selectedPlatforms.includes(prov)) continue;
        const pLabel = prov === "facebook" ? "Facebook" : "TikTok";
        const conn = prov === "facebook" ? social.facebook : social.tiktok;
        if (!conn?.connected) {
          results.push({ platform: pLabel, ok: false, detail: `Chưa liên kết ${pLabel}.` });
          continue;
        }
        setFastStatus(`Đang gửi đăng lên ${pLabel}…`);
        try {
          const caption = [finalTitle, finalDesc].filter(Boolean).join("\n\n").slice(0, prov === "tiktok" ? 2200 : 5000);
          const pubRes = await youtubeRequest(youtube.client, `social/${prov}/publish`, {
            method: "POST",
            body: JSON.stringify({
              ...vidIdentity,
              account_id: accountId || conn.target?.accountId || "",
              request_id: crypto.randomUUID(),
              message: caption,
              include_video: true,
              confirmed: true,
            }),
          });
          results.push({
            platform: pLabel,
            ok: true,
            detail: prov === "tiktok" ? "Đã gửi vào Hộp thư TikTok" : "Đã đăng lên Facebook Page",
            url: pubRes?.url || "",
          });
        } catch (err) {
          results.push({ platform: pLabel, ok: false, detail: err?.message || `Lỗi đăng ${pLabel}.` });
        }
      }

      setFastResults(results);
      const okCount = results.filter((r) => r.ok).length;
      setFastStatus(okCount > 0 ? `✓ Hoàn tất đăng nhanh 1 chạm (${okCount}/${results.length} nền tảng)!` : "Chưa đăng được — kiểm tra chi tiết bên dưới.");
    } catch (err) {
      setFastError(err?.message || "Lỗi khi đăng nhanh 1 chạm.");
    } finally {
      setFastBusy(false);
    }
  };

  const chipStyle = (active, disabled) => ({
    padding: "4px 10px",
    borderRadius: "7px 2px 7px 2px",
    border: `1px solid ${active ? "rgb(239 68 68 / 65%)" : "rgb(255 255 255 / 12%)"}`,
    background: active ? "rgb(220 38 38 / 20%)" : "rgba(255,255,255,0.03)",
    color: disabled ? "#64748b" : active ? "#fecaca" : "#cbd5e1",
    fontSize: "11.5px",
    fontWeight: active ? 700 : 500,
    cursor: disabled ? "not-allowed" : "pointer",
    opacity: disabled ? 0.55 : 1,
  });

  return (
    <section className="output-youtube-actions" style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
      <div>
        <strong style={{ fontSize: "13.5px" }}>⚡ Đăng nhanh 1 Chạm</strong>
        <p style={{ margin: "2px 0 0", fontSize: "11.5px" }}>
          {linked.length ? `Đã sẵn sàng: ${linked.join(" · ")}` : "Chưa liên kết kênh nào — bấm Đăng chi tiết bên dưới để kết nối YouTube, Facebook hoặc TikTok."}
        </p>
      </div>

      {/* Platform Picker */}
      <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", alignItems: "center" }}>
        {[
          ["youtube", "YouTube", ytReady],
          ["facebook", "Facebook", fbReady],
          ["tiktok", "TikTok", ttReady],
        ].map(([k, lbl, ready]) => (
          <button
            key={k}
            type="button"
            disabled={!ready}
            style={chipStyle(selectedPlatforms.includes(k), !ready)}
            onClick={() => togglePlat(k)}
            title={ready ? `Chọn/bỏ đăng lên ${lbl}` : `Chưa liên kết ${lbl}`}
          >
            {selectedPlatforms.includes(k) ? "✓ " : ""}{lbl}
          </button>
        ))}
        <button
          type="button"
          className="btn secondary"
          disabled={ctrBusy}
          onClick={generateCtr}
          style={{ minHeight: "28px", padding: "3px 9px", fontSize: "11px", marginLeft: "auto" }}
        >
          {ctrBusy ? "Đang tạo CTR…" : "🔥 Tạo 3 tiêu đề CTR"}
        </button>
      </div>

      {ctrTitles.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
          {ctrTitles.map((t, i) => (
            <button
              key={i}
              type="button"
              onClick={() => applyCtr(t)}
              style={{
                textAlign: "left",
                padding: "5px 8px",
                borderRadius: "6px 2px 6px 2px",
                border: `1px solid ${title === t.slice(0, 100) ? "rgb(239 68 68 / 65%)" : "rgb(255 255 255 / 11%)"}`,
                background: title === t.slice(0, 100) ? "rgb(220 38 38 / 18%)" : "rgba(255,255,255,0.03)",
                color: "#f8fafc",
                fontSize: "11.5px",
                cursor: "pointer",
              }}
            >
              {i + 1}. {t}
            </button>
          ))}
        </div>
      )}

      {/* Title & Description */}
      <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "11.5px" }}>
        <span>Tiêu đề đăng ({title.length}/100)</span>
        <input
          value={title}
          maxLength={100}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Nhập tiêu đề hoặc bấm Tạo 3 tiêu đề CTR…"
          style={{ minHeight: "34px", padding: "0 9px", borderRadius: "7px 2px 7px 2px", border: "1px solid rgb(255 255 255 / 14%)", background: "#0d0d10", color: "#f8fafc", fontSize: "12px" }}
        />
      </label>

      <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "11.5px" }}>
        <span>Mô tả &amp; Hashtag (để trống = AI tự viết khi bấm Đăng 1 chạm)</span>
        <textarea
          rows={3}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="Mô tả SEO & hashtag sẽ tự điền khi tạo CTR hoặc khi bấm Đăng nhanh 1 chạm…"
          style={{ padding: "7px 9px", borderRadius: "7px 2px 7px 2px", border: "1px solid rgb(255 255 255 / 14%)", background: "#0d0d10", color: "#f8fafc", fontSize: "11.5px", resize: "vertical" }}
        />
      </label>

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px", fontSize: "11.5px" }}>
        <label style={{ display: "flex", flexDirection: "column", gap: "3px" }}>
          <span>Chế độ YouTube</span>
          <select
            value={privacy}
            onChange={(e) => setPrivacy(e.target.value)}
            style={{ minHeight: "32px", padding: "0 8px", borderRadius: "7px 2px 7px 2px", border: "1px solid rgb(255 255 255 / 14%)", background: "#0d0d10", color: "#f8fafc", fontSize: "11.5px" }}
          >
            <option value="public">Công khai</option>
            <option value="unlisted">Không công khai</option>
            <option value="private">Riêng tư</option>
          </select>
        </label>
        <label style={{ display: "flex", flexDirection: "column", gap: "3px" }}>
          <span>Hẹn giờ đăng (tùy chọn)</span>
          <input
            type="datetime-local"
            value={scheduleAt}
            onChange={(e) => setScheduleAt(e.target.value)}
            style={{ minHeight: "32px", padding: "0 7px", borderRadius: "7px 2px 7px 2px", border: "1px solid rgb(255 255 255 / 14%)", background: "#0d0d10", color: "#f8fafc", fontSize: "11px" }}
          />
        </label>
      </div>

      {fastError && <p style={{ color: "#fda4af", margin: 0, fontSize: "11.5px" }} role="alert">{fastError}</p>}
      {fastStatus && <p style={{ color: "#fca5a5", margin: 0, fontSize: "11.5px" }} role="status">{fastStatus}</p>}

      {fastResults.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: "5px" }}>
          {fastResults.map((r, idx) => (
            <div key={idx} style={{ padding: "6px 9px", borderRadius: "7px 2px 7px 2px", background: r.ok ? "rgba(220,38,38,0.14)" : "rgba(244,63,94,0.16)", border: `1px solid ${r.ok ? "rgba(239,68,68,0.45)" : "rgba(244,63,94,0.5)"}`, fontSize: "11.5px", display: "flex", justifyContent: "space-between", gap: "8px", alignItems: "center" }}>
              <span><strong>{r.ok ? "✓" : "✕"} {r.platform}:</strong> {r.detail}</span>
              {r.url && <a href={r.url} target="_blank" rel="noopener noreferrer" style={{ color: "#fecaca", fontWeight: 700 }}>Mở ↗</a>}
            </div>
          ))}
        </div>
      )}

      <div className="library-actions" style={{ marginTop: 2, display: "flex", gap: "8px", flexWrap: "wrap" }}>
        <button
          type="button"
          className="btn primary"
          disabled={hasChanges || fastBusy || !selectedPlatforms.length}
          onClick={runOneClickPublish}
          style={{ flex: "1 1 180px", minHeight: "38px", fontWeight: 800 }}
        >
          {fastBusy ? "Đang đăng 1 chạm…" : scheduleAt ? "🕒 Hẹn đăng 1 Chạm" : "⚡ Đăng nhanh 1 Chạm"}
        </button>
        <button type="button" className="btn secondary" disabled={hasChanges} onClick={() => setPublishing(true)} style={{ minHeight: "38px" }}>
          <ThreePlatformIcons size={14} />
          Đăng chi tiết
        </button>
        {url && <a className="btn secondary" href={url} target="_blank" rel="noopener noreferrer">Mở Google</a>}
      </div>

      {hasChanges && <small>Xuất lại video để áp dụng chỉnh sửa trước khi đăng.</small>}
      {publishing && (
        <UnifiedPublishModal
          client={youtube.client}
          item={item}
          youtube={youtube}
          social={social}
          onClose={() => setPublishing(false)}
        />
      )}
    </section>
  );
}
