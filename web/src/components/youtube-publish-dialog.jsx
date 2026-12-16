"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { youtubeRequest } from "../lib/youtube-client";
import { Icon } from "./icon";
import { recordChannelActivity } from "../lib/channel-activity";
import { ThumbnailDesigner } from "./thumbnail-designer";

export function YoutubePublishDialog({ client, item, connection, platformTabs, onClose }) {
  const dialog = useRef(null);
  const live = useRef(false);
  const requestId = useRef(null);
  const [title, setTitle] = useState((item.studioTitle || item.title || item.video_id).slice(0, 100));
  const [description, setDescription] = useState(String(item.studioDescription || "").slice(0, 5000));
  const [tags, setTags] = useState((item.studioTags || []).join(", "));
  const [ctrTitles, setCtrTitles] = useState([]);
  const [ctrSeo, setCtrSeo] = useState(null);
  const [thumbPreset, setThumbPreset] = useState("review");
  const [savedThumbLayouts, setSavedThumbLayouts] = useState([]);
  useEffect(() => {
    try {
      const raw = localStorage.getItem("reupai:thumb-layouts-v1");
      if (raw) {
        const list = JSON.parse(raw);
        if (Array.isArray(list)) setSavedThumbLayouts(list);
      }
    } catch {}
  }, []);
  const [instructions, setInstructions] = useState("");
  const [images, setImages] = useState([]);
  const [thumbnail, setThumbnail] = useState(item.studioThumbnail || "");
  const [designerSource, setDesignerSource] = useState("");
  const [referenceMode, setReferenceMode] = useState(false);
  const closeDesigner = () => { setDesignerSource(""); setReferenceMode(false); };
  const selectThumbnail = source => { setThumbnail(source); closeDesigner(); setConfirmed(false); };
  const [privacy, setPrivacy] = useState("private");
  const [audience, setAudience] = useState("");
  const [scheduleMode, setScheduleMode] = useState(item.initialScheduleMode === "scheduled" ? "scheduled" : "now");
  const [scheduleDate, setScheduleDate] = useState("");
  const [scheduleTime, setScheduleTime] = useState("09:00");
  const [previewUrl, setPreviewUrl] = useState(null);
  const publishAt = scheduleMode === "scheduled" && scheduleDate && scheduleTime ? `${scheduleDate}T${scheduleTime}` : "";
  const scheduleValid = scheduleMode === "now" || Boolean(publishAt && Number.isFinite(new Date(publishAt).getTime()) && new Date(publishAt).getTime() > Date.now() + 60000);
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  useEffect(() => {
    let active = true;
    client.mediaUrl(`/api/stream/${encodeURIComponent(item.video_id)}?channel=${encodeURIComponent(item.channel || "default")}&mode=${encodeURIComponent(item.mode || "subtitle")}`).then(url => { if (active) setPreviewUrl(url); }).catch(() => {});
    return () => { active = false; };
  }, [client, item.video_id, item.channel, item.mode]);
  const chooseSchedule = hours => {
    const date = new Date(Date.now() + hours * 3600000);
    const pad = n => String(n).padStart(2, "0");
    setScheduleDate(`${date.getFullYear()}-${pad(date.getMonth()+1)}-${pad(date.getDate())}`);
    setScheduleTime(`${pad(date.getHours())}:${pad(date.getMinutes())}`);
    setScheduleMode("scheduled"); setConfirmed(false);
  };
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [job, setJob] = useState(null);
  const identity = { video_id: item.video_id, channel: item.channel || "default", mode: item.mode || "subtitle", account_id: connection.account_id, channel_id: connection.channel.id };
  const storageKey = `reupai:youtube-upload:${connection.account_id}:${connection.channel.id}:${item.video_id}:${item.mode}`;
  const uploading = job && ["queued", "uploading"].includes(job.state);
  useEffect(() => {
    if (job?.state === "completed") recordChannelActivity(connection.account_id, "youtube", connection.channel, job.id);
  }, [connection.account_id, connection.channel, job?.id, job?.state]);
  const locked = Boolean(busy || uploading || job?.state === "completed");

  useEffect(() => {
    live.current = true;
    const previousFocus = document.activeElement;
    dialog.current?.showModal();
    const previous = sessionStorage.getItem(storageKey);
    requestId.current = previous || crypto.randomUUID();
    if (previous) youtubeRequest(client, `uploads/${encodeURIComponent(previous)}`).then(result => { if (live.current) setJob(result); }).catch(() => {});
    return () => { live.current = false; previousFocus?.focus?.({ preventScroll: true }); };
  }, [client, storageKey]);
  useEffect(() => {
    if (!uploading) return;
    let active = true; let timer;
    const poll = async () => {
      try {
        const result = await youtubeRequest(client, `uploads/${encodeURIComponent(job.id)}`);
        if (active) { setJob(result); setError(""); }
      } catch (requestError) { if (active) setError(requestError.message); }
      if (active) timer = setTimeout(poll, 2000);
    };
    timer = setTimeout(poll, 1000);
    return () => { active = false; clearTimeout(timer); };
  }, [client, uploading, job?.id]);

  const fetchThumbnailFrames = async () => {
    const result = await youtubeRequest(client, "thumbnails", { method: "POST", body: JSON.stringify(identity), timeoutMs: 100000 });
    return result.images || [];
  };
  const loadImages = async () => {
    setBusy("images"); setError("");
    try {
      const frames = await fetchThumbnailFrames();
      if (live.current) { setImages(frames); if (!frames.length) setError("Chưa lấy được khung hình. Bạn có thể chọn ảnh bìa trên máy."); }
    } catch (requestError) { if (live.current) setError(requestError.message); }
    finally { if (live.current) setBusy(""); }
  };
  const startThumbnailDesign = async () => {
    setConfirmed(false);
    setError("");
    setDesignerSource("");
    setReferenceMode(true);
    if (!images.length) await loadImages();
  };
  const suggest = async () => {
    setBusy("ai"); setError("");
    try {
      const result = await youtubeRequest(client, "suggest", { method: "POST", body: JSON.stringify({ ...identity, title: item.title, instructions, images }), timeoutMs: 100000 });
      if (live.current) {
        const creditFooter = "\n\n🎬 Phụ đề Vietsub & thuyết minh tự động bởi ReupAI: https://www.reupai.cloud #ReupAI #ReupVideoTuDong #VietsubAI";
        const baseDesc = String(result.description || "").trim();
        const nextDesc = baseDesc.includes("reupai.cloud") ? baseDesc : `${baseDesc}${creditFooter}`.slice(0, 5000);
        setTitle(result.title); setDescription(nextDesc); setTags(result.tags.join(", "));
        if (Number.isInteger(result.thumbnail_index) && images[result.thumbnail_index]) selectThumbnail(images[result.thumbnail_index]);
        setConfirmed(false);
      }
    } catch (requestError) { if (live.current) setError(requestError.message); }
    finally { if (live.current) setBusy(""); }
  };
  const [seoTrendNote, setSeoTrendNote] = useState("");
  const generateCtrTitles = async () => {
    const baseTitle = String(title || item.title || item.video_id || "").trim();
    if (!baseTitle) return;
    setBusy("ctr"); setError("");
    try {
      const res = await client.json("/api/studio/ctr-titles", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: baseTitle,
          video_id: item.video_id,
          channel: item.channel || "default",
          instructions: instructions.trim(),
        }),
      });
      if (!live.current) return;
      const list = Array.isArray(res?.titles) ? res.titles.filter(Boolean) : [];
      setCtrTitles(list);
      setCtrSeo(res || null);
      if (list.length === 1) {
        setTitle(list[0].slice(0, 100));
        setConfirmed(false);
      }
    } catch (requestError) {
      if (live.current) setError(requestError?.message || "Chưa tạo được 3 tiêu đề CTR cao.");
    } finally {
      if (live.current) setBusy("");
    }
  };
  const applyCtrTitle = (chosenTitle) => {
    setTitle(String(chosenTitle || "").slice(0, 100));
    if (ctrSeo?.seo_description || ctrSeo?.hashtags?.length) {
      const hashLine = (ctrSeo.hashtags || []).join(" ");
      const descText = [ctrSeo.seo_description || "", hashLine].filter(Boolean).join("\n\n");
      if (descText && !description.trim()) {
        setDescription(descText.slice(0, 5000));
      }
      if (ctrSeo.hashtags?.length && !tags.trim()) {
        setTags(ctrSeo.hashtags.map((h) => String(h).replace(/^#/, "")).join(", "));
      }
    }
    setConfirmed(false);
  };
  const autoFillAllAndPublish = async (autoPublishNow = false) => {
    setBusy(autoPublishNow ? "autopublish" : "autofill");
    setError("");
    try {
      const baseTitle = String(title || item.title || item.video_id || "Video ReupAI").trim();
      const ctrRes = await client.json("/api/studio/ctr-titles", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: baseTitle,
          video_id: item.video_id,
          channel: item.channel || "default",
          instructions: instructions.trim(),
        }),
      });
      if (!live.current) return;
      const list = Array.isArray(ctrRes?.titles) ? ctrRes.titles.filter(Boolean) : [];
      setCtrTitles(list);
      setCtrSeo(ctrRes || null);

      const nextTitle = (list[0] || baseTitle).slice(0, 100);
      const hashLine = (ctrRes?.hashtags || []).join(" ");
      const creditFooter = "\n\n🎬 Phụ đề Vietsub & thuyết minh tự động bởi ReupAI: https://www.reupai.cloud #ReupAI #VietsubAI";
      const nextDesc = [ctrRes?.seo_description || "", hashLine].filter(Boolean).join("\n\n") + creditFooter;
      const nextTagsArr = (ctrRes?.hashtags || []).map((h) => String(h).replace(/^#/, "")).filter(Boolean);

      setTitle(nextTitle);
      setDescription(nextDesc.slice(0, 5000));
      if (nextTagsArr.length) setTags(nextTagsArr.join(", "));
      if (!audience) setAudience("no");

      // Generate real 1280x720 CTR Thumbnail from rendered video using selected Thumbnail Studio layout
      let nextThumb = thumbnail;
      try {
        const customLay = savedThumbLayouts.find((x) => x.id === thumbPreset);
        const tpl = customLay ? { ...customLay, enabled: true } : { enabled: true, preset: thumbPreset };
        if (!tpl.badge && ctrRes?.badge) tpl.badge = ctrRes.badge;
        const thRes = await client.json("/api/outputs/auto-thumbnail", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            video_id: item.video_id,
            channel: item.channel || "default",
            mode: item.mode || "voiceover",
            title: nextTitle,
            hook_text: String(ctrRes?.line1 || nextTitle).slice(0, 34),
            sub_text: String(ctrRes?.line2 || ctrRes?.hook_3s || "").slice(0, 46),
            episode_badge: String(ctrRes?.episode_badge || ""),
            template: tpl,
          }),
        });
        if (live.current && thRes?.data_url) {
          nextThumb = thRes.data_url;
          setThumbnail(thRes.data_url);
        }
      } catch {}

      if (autoPublishNow) {
        if (!scheduleValid) {
          setError("Chọn ngày và giờ đăng cách hiện tại ít nhất 1 phút.");
          return;
        }
        setConfirmed(true);
        sessionStorage.setItem(storageKey, requestId.current);
        const result = await youtubeRequest(client, "uploads", {
          method: "POST",
          body: JSON.stringify({
            ...identity,
            request_id: requestId.current,
            title: nextTitle,
            description: nextDesc.slice(0, 5000),
            tags: nextTagsArr,
            thumbnail: nextThumb || null,
            privacy: scheduleMode === "scheduled" ? "private" : privacy,
            made_for_kids: (audience || "no") === "yes",
            confirmed: true,
            publish_at: publishAt ? new Date(publishAt).toISOString() : null,
          }),
        });
        if (live.current) setJob(result);
      } else {
        setConfirmed(false);
      }
    } catch (requestError) {
      if (live.current) setError(requestError?.message || "Không thể tự điền nội dung AI.");
    } finally {
      if (live.current) setBusy("");
    }
  };
  const fetchSeoTrends = async () => {
    const q = String(title || video?.title || instructions || "review phim").trim();
    if (!q) return;
    setBusy("seo"); setError("");
    try {
      const res = await client.json("/api/youtube/seo-trends", {
        method: "POST",
        body: JSON.stringify({ query: q }),
      });
      if (!live.current) return;
      const kws = Array.isArray(res?.keywords) ? res.keywords.filter(Boolean) : [];
      const hashtags = Array.isArray(res?.hashtags) ? res.hashtags.filter(Boolean) : [];
      if (kws.length) {
        const mergedTags = Array.from(new Set([...tags.split(",").map(t => t.trim()).filter(Boolean), ...kws])).slice(0, 15);
        setTags(mergedTags.join(", "));
      }
      if (hashtags.length) {
        const missingHashes = hashtags.filter(h => !description.includes(h));
        if (missingHashes.length) {
          setDescription(prev => `${String(prev || "").trim()}\n\n${missingHashes.join(" ")}`.trim().slice(0, 5000));
        }
      }
      setSeoTrendNote(kws.length ? `Đã gắn ${kws.length} từ khóa Trend: ${kws.slice(0, 5).join(", ")}` : "Đã kiểm tra xu hướng YouTube.");
      setConfirmed(false);
    } catch (requestError) {
      if (live.current) setError(requestError?.message || "Chưa soi được xu hướng từ khóa YouTube.");
    } finally {
      if (live.current) setBusy("");
    }
  };
  const translateThumbnailTitle = async () => {
    setConfirmed(false);
    if (!/[\p{Script=Han}]/u.test(title)) return title;
    setBusy("thumbnail-title"); setError("");
    try {
      const result = await youtubeRequest(client, "suggest", { method: "POST", body: JSON.stringify({ ...identity, title, images: [], instructions: "Dịch tiêu đề nguồn sang tiếng Việt tự nhiên, ngắn gọn để làm ảnh bìa. Chỉ dùng tiếng Việt cho title, giữ đúng nội dung, không thêm tình tiết. Không dùng chữ Hán." }), timeoutMs: 100000 });
      if (!live.current) return;
      const translated = String(result.title || "").trim().slice(0, 100);
      if (!translated || /[\p{Script=Han}]/u.test(translated)) throw new Error("Chưa dịch được tiêu đề sang tiếng Việt. Bấm AI gợi ý nội dung hoặc nhập tiêu đề tiếng Việt rồi thử lại.");
      setTitle(translated);
      return translated;
    } catch (requestError) { if (live.current) setError(requestError.message || "Chưa dịch được tiêu đề ảnh bìa."); }
    finally { if (live.current) setBusy(""); }
  };
  const generateThumbnailCaption = async instructions => {
    setBusy("thumbnail-caption");
    setError("");
    try {
      const result = await youtubeRequest(client, "suggest", {
        method: "POST",
        body: JSON.stringify({ ...identity, title, images: [], instructions: `Viết chữ bìa bằng tiếng Việt, tối đa 9 từ, dựa trên nội dung video. Trả câu này trong trường title. Yêu cầu: ${instructions}` }),
        timeoutMs: 100000,
      });
      return result.title;
    } finally { if (live.current) setBusy(""); }
  };
  const chooseImage = async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    if (!["image/jpeg", "image/png"].includes(file.type) || file.size > 2 * 1024 * 1024) { setError("Chọn ảnh JPEG hoặc PNG dưới 2 MB."); return; }
    const reader = new FileReader();
    reader.onload = () => {
      if (!live.current) return;
      const source = String(reader.result);
      if (referenceMode) setDesignerSource(source);
      else selectThumbnail(source);
    };
    reader.onerror = () => { if (live.current) setError("Không đọc được ảnh bìa."); };
    reader.readAsDataURL(file);
  };
  const submit = async (event) => {
    event.preventDefault();
    if (locked || !confirmed || !audience || designerSource || referenceMode) return;
    if (!scheduleValid) { setError("Chọn ngày và giờ đăng cách hiện tại ít nhất 1 phút."); return; }
    setBusy("upload"); setError("");
    try {
      sessionStorage.setItem(storageKey, requestId.current);
      const result = await youtubeRequest(client, "uploads", { method: "POST", body: JSON.stringify({ ...identity,
        request_id: requestId.current, title, description, tags: tags.split(",").map(t => t.trim()).filter(Boolean),
        thumbnail: thumbnail || null, privacy, made_for_kids: audience === "yes", confirmed: true,
        publish_at: publishAt ? new Date(publishAt).toISOString() : null }) });
      if (live.current) setJob(result);
    } catch (requestError) {
      if (live.current) setError(requestError.message);
      // Recover the same request ID after a lost response; never insert a second video automatically.
      try { const existing = await youtubeRequest(client, `uploads/${encodeURIComponent(requestId.current)}`); if (live.current) setJob(existing); } catch {}
    } finally { if (live.current) setBusy(""); }
  };
  if (typeof document === "undefined") return null;
  return createPortal(<dialog ref={dialog} className="youtube-publish-dialog" onCancel={onClose}>
    <form onSubmit={submit}>
      <header><div><small>ĐĂNG THÀNH PHẨM</small><h2>{platformTabs ? "Đăng lên nền tảng liên kết" : "Chuẩn bị đăng YouTube"}</h2><p>Kênh: <strong>{connection.channel.title}</strong></p></div><button type="button" className="modern-icon-btn" onClick={onClose} aria-label="Đóng">×</button></header>
      <div className="youtube-publish-workspace"><aside className="youtube-publish-preview"><small>VIDEO SẮP ĐĂNG</small><div className="youtube-publish-stage">{previewUrl ? <video crossOrigin="anonymous" src={previewUrl} controls playsInline /> : <p>Chưa mở được bản xem trước. Bạn vẫn có thể chuẩn bị nội dung đăng.</p>}</div><strong>{item.title || item.video_id}</strong><div className="youtube-publish-target"><span>ĐĂNG LÊN KÊNH</span><strong>{connection.channel.title}</strong><p>{scheduleMode === "scheduled" ? 'Hẹn giờ · Tải lên riêng tư trước' : privacy === "public" ? 'Công khai' : privacy === "unlisted" ? 'Không công khai' : 'Riêng tư'}</p>{publishAt && <p>{new Date(publishAt).toLocaleString("vi-VN")} · {timezone}</p>}</div></aside><div className="youtube-publish-body">
        {platformTabs}
        <p className="muted">AI chỉ chuẩn bị nội dung. Bạn kiểm tra và xác nhận trước khi đăng.</p>
        {error && <p className="youtube-error" role="alert">{error}</p>}
        {job && <section className="youtube-upload-status" role="status"><strong>{job.state === "completed" ? "Đã tải lên YouTube" : job.state === "failed" ? "Chưa hoàn tất lượt đăng" : "Đang tải lên YouTube"}</strong><progress aria-label="Tiến độ tải lên YouTube" value={job.percent || 0} max="100" /><span>{job.percent || 0}%</span>{job.error && <p>{job.error}</p>}{job.warning && <p>{job.warning}</p>}{job.url && <a href={job.url} target="_blank" rel="noopener noreferrer">Mở video trên YouTube ↗</a>}{job.state === "completed" && <p>YouTube có thể cần thêm thời gian xử lý video. Chế độ: {job.privacy === "private" ? "Riêng tư" : job.privacy === "unlisted" ? "Không công khai" : job.privacy === "public" ? "Công khai" : "Chưa xác nhận; kiểm tra trong YouTube Studio"}.</p>}</section>}
        <fieldset disabled={locked} className="youtube-publish-fields">
          <section className="youtube-ai-draft">
            {item.studioShort ? <p>Video Shorts đã có nền và chữ. Xem lại video trước khi xác nhận đăng.</p> :
            <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", alignItems: "center", marginBottom: "8px", paddingBottom: "8px", borderBottom: "1px solid rgba(255,255,255,0.08)" }}>
              <button type="button" className="btn primary" onClick={() => autoFillAllAndPublish(false)} style={{ fontWeight: 700 }}>
                {busy === "autofill" ? "⏳ AI đang điền toàn bộ…" : "✨ AI điền hết + Thumbnail AI"}
              </button>
              <button type="button" className="btn primary" onClick={() => autoFillAllAndPublish(true)} style={{ fontWeight: 800, background: "linear-gradient(135deg, #dc2626, #b91c1c)" }}>
                {busy === "autopublish" ? "⏳ Đang AI điền & tự đăng…" : "⚡ AI điền hết & Tự đăng luôn"}
              </button>
              <select
                aria-label="Bố cục Thumbnail AI"
                value={thumbPreset}
                onChange={(e) => setThumbPreset(e.target.value)}
                style={{ minHeight: "32px", padding: "0 8px", borderRadius: "7px 2px 7px 2px", border: "1px solid rgba(255,255,255,0.14)", background: "#0d0d10", color: "#f8fafc", fontSize: "11.5px" }}
              >
                <option value="review">Bố cục Thumb: Review phim</option>
                <option value="shock">Bố cục Thumb: Sốc / Drama</option>
                <option value="top">Bố cục Thumb: Top danh sách</option>
                <option value="mystery">Bố cục Thumb: Bí ẩn</option>
                <option value="breaking">Bố cục Thumb: Tin nóng</option>
                <option value="minimal">Bố cục Thumb: Tối giản</option>
                {savedThumbLayouts.map((lay) => <option key={lay.id} value={lay.id}>★ Mẫu: {lay.name}</option>)}
              </select>
            </div>}
            <label>Yêu cầu cho AI (tùy chọn)<input value={instructions} onChange={e => setInstructions(e.target.value)} placeholder="Ví dụ: Tiêu đề ngắn, mô tả tiếng Việt, nhấn vào tập 3" maxLength={2000} /></label><small>Khi dùng AI, tiêu đề, phụ đề và ảnh đã chọn được gửi tới Gemini bằng project của bạn.</small><div className="library-actions"><button type="button" className="btn secondary" onClick={generateCtrTitles}>{busy === "ctr" ? "Đang tạo 3 tiêu đề CTR…" : "🔥 Tạo 3 tiêu đề CTR cao"}</button><button type="button" className="btn secondary" onClick={suggest}><Icon name="sparkles" size={16} />{busy === "ai" ? "AI đang chuẩn bị…" : "AI gợi ý nội dung"}</button><button type="button" className="btn secondary" onClick={fetchSeoTrends}>{busy === "seo" ? "Đang soi Trend…" : "Soi Trend & Gắn Tag SEO"}</button></div>{ctrTitles.length > 0 && <div style={{ display: "flex", flexDirection: "column", gap: "5px", marginTop: "8px" }}><small style={{ color: "#fca5a5", fontWeight: 700 }}>Bấm chọn 1 trong 3 tiêu đề CTR cao để áp dụng ngay:</small>{ctrTitles.map((t, i) => <button key={i} type="button" onClick={() => applyCtrTitle(t)} style={{ textAlign: "left", padding: "6px 9px", borderRadius: "7px 2px 7px 2px", border: `1px solid ${title === t.slice(0, 100) ? "rgb(239 68 68 / 65%)" : "rgb(255 255 255 / 12%)"}`, background: title === t.slice(0, 100) ? "rgb(220 38 38 / 18%)" : "rgba(255,255,255,0.03)", color: "#f8fafc", fontSize: "12px", cursor: "pointer" }}>{i + 1}. {t}</button>)}</div>}{seoTrendNote && <small style={{ color: "#60a5fa", display: "block", marginTop: "6px" }}>{seoTrendNote}</small>}</section>
          <label>Tiêu đề <small>{title.length}/100</small><input required maxLength={100} value={title} onChange={e => { setTitle(e.target.value); setConfirmed(false); }} /></label>
          <label>Mô tả và hashtag<textarea rows={6} value={description} onChange={e => { setDescription(e.target.value); setConfirmed(false); }} maxLength={5000} /></label>
          <label>Tag / từ khóa<input value={tags} onChange={e => { setTags(e.target.value); setConfirmed(false); }} placeholder="Các từ khóa, ngăn cách bằng dấu phẩy" /></label>
          {!item.studioShort && <section className="youtube-thumbnails">
            <div className="library-actions">
              <strong>Ảnh bìa</strong>
              {referenceMode ? <button type="button" className="btn secondary" onClick={closeDesigner}>Thoát tạo ảnh mới</button> : <button type="button" className="btn primary" onClick={startThumbnailDesign}>Tạo ảnh mới bằng AI</button>}
              <button type="button" className="btn secondary" onClick={loadImages}>{busy === "images" ? "Đang lấy khung hình…" : "Lấy ảnh từ video"}</button>
              <label className="btn secondary youtube-file-label">{referenceMode ? "Tải ảnh tham chiếu" : "Chọn ảnh trên máy"}<input key={String(referenceMode)} type="file" accept="image/jpeg,image/png" onChange={chooseImage} /></label>
            </div>
            {referenceMode && <small>Chọn khung hình tham chiếu để Gemini dựng một cảnh mới. Ảnh bìa chỉ đổi khi bạn áp dụng kết quả.</small>}
            {images.length > 0 && <div className="youtube-thumbnail-grid">{images.map((src, index) => {
              const selected = (referenceMode ? designerSource : thumbnail) === src;
              return <button key={index} type="button" className={selected ? "selected" : ""} aria-label={`${referenceMode ? "Chọn ảnh tham chiếu" : "Chọn ảnh bìa"} ${index + 1}`} aria-pressed={selected} onClick={() => referenceMode ? setDesignerSource(src) : selectThumbnail(src)}><img src={src} alt={`Khung hình ${index + 1}`} /></button>;
            })}</div>}
            {thumbnail && !referenceMode && <div className="youtube-chosen-thumbnail"><img src={thumbnail} alt="Ảnh bìa đã chọn" /><div className="library-actions"><button type="button" className="btn secondary" onClick={() => setDesignerSource(thumbnail)}>Chỉnh ảnh đã chọn</button><button type="button" className="btn secondary" onClick={() => selectThumbnail("")}>Bỏ ảnh bìa</button></div></div>}
            {designerSource && <ThumbnailDesigner key={designerSource} source={designerSource} artworkOnly={referenceMode} title={title} accountId={connection.account_id} channelId={connection.channel.id} onTranslateTitle={translateThumbnailTitle} onGenerateCaption={generateThumbnailCaption} onGenerateArtwork={(reference, prompt, signal) => youtubeRequest(client, "thumbnail-artwork", { method: "POST", body: JSON.stringify({ ...identity, reference, prompt }), timeoutMs: 125000, signal })} onClose={closeDesigner} onApply={selectThumbnail} />}
          </section>}
          <div className="youtube-publish-grid"><label>Chế độ hiển thị<select disabled={scheduleMode === "scheduled"} value={scheduleMode === "scheduled" ? "private" : privacy} onChange={e => { setPrivacy(e.target.value); setConfirmed(false); }}><option value="private">Riêng tư · Nên dùng khi thử</option><option value="unlisted">Không công khai</option><option value="public">Công khai</option></select></label><label>Video có dành cho trẻ em không?<select required value={audience} onChange={e => { setAudience(e.target.value); setConfirmed(false); }}><option value="">Bạn cần chọn</option><option value="no">Không dành riêng cho trẻ em</option><option value="yes">Có, dành cho trẻ em</option></select></label></div>
          <section className="youtube-schedule"><div><strong>Thời điểm đăng</strong><p>Chọn đăng ngay hoặc đặt lịch công khai.</p></div><div className="youtube-schedule-toggle"><button type="button" aria-pressed={scheduleMode === "now"} className={`btn ${scheduleMode === "now" ? "primary" : "secondary"}`} onClick={() => { setScheduleMode("now"); setConfirmed(false); }}>Đăng ngay</button><button type="button" aria-pressed={scheduleMode === "scheduled"} className={`btn ${scheduleMode === "scheduled" ? "primary" : "secondary"}`} onClick={() => { setScheduleMode("scheduled"); setConfirmed(false); }}>Hẹn giờ đăng</button></div>{scheduleMode === "scheduled" && <><div className="youtube-publish-grid"><label>Ngày đăng<input type="date" required value={scheduleDate} onChange={e => { setScheduleDate(e.target.value); setConfirmed(false); }} /></label><label>Giờ đăng<input type="time" required value={scheduleTime} onChange={e => { setScheduleTime(e.target.value); setConfirmed(false); }} /></label></div><div className="library-actions"><button type="button" className="btn secondary" onClick={()=>chooseSchedule(1)}>Sau 1 giờ</button><button type="button" className="btn secondary" onClick={()=>chooseSchedule(24)}>Ngày mai, giờ này</button></div><small>Múi giờ: {timezone}. Video được tải lên riêng tư trước và công khai theo lịch.</small>{!scheduleValid && <p className="youtube-schedule-warning" role="status">Chọn lịch đăng cách hiện tại ít nhất 1 phút.</p>}{scheduleValid && <p className="youtube-schedule-summary">Dự kiến công khai: {new Date(publishAt).toLocaleString("vi-VN")}</p>}</>}</section>
          <label className="youtube-publish-confirm"><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />Tôi đã xem lại video và nội dung, đồng ý đăng lên kênh {connection.channel.title}.</label>
        </fieldset>
      </div></div>
      <footer><button type="button" className="btn secondary" onClick={onClose}>Đóng</button><button type="submit" className="btn primary" disabled={locked || !confirmed || !audience || !scheduleValid || Boolean(designerSource) || referenceMode}>{busy === "upload" ? "Đang bắt đầu…" : scheduleMode === "scheduled" ? "Xác nhận hẹn đăng" : privacy === "private" ? "Đăng thử riêng tư" : "Xác nhận đăng YouTube"}</button></footer>
    </form>
  </dialog>, document.body);
}
