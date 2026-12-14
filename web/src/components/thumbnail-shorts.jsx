"use client";

import { useEffect, useState } from "react";
import { drawShorts, SHORTS_PATTERNS, SHORTS_SLOTS } from "../lib/thumbnail-shorts";
import { PLATFORM_META, PLATFORM_ORDER, PlatformLogoIcon, UnifiedPublishModal, useSocialConnections } from "./social-platforms";
import { useYoutubeConnection } from "./youtube-connection";

export function PanelDesigner({ panels, onChange, showSafeZone, onToggleSafeZone }) {
  const update = (changes) => onChange({ ...panels, ...changes });
  return <div className="ts-panels">
    {["top", "bottom"].map(side => {
      const name = side === "top" ? "Nền trên" : "Nền dưới";
      return <div key={side} role="group" aria-label={name}>
        <label className="ts-panel-heading">
          <strong>{name}</strong>
          <span>{panels[side + "Color"].toUpperCase()}</span>
          <input type="color" aria-label={"Màu " + name.toLowerCase()} value={panels[side + "Color"]}
            onChange={e => update({ [side + "Color"]: e.target.value })} />
        </label>
        <div className="ts-patterns">
          {Object.entries(SHORTS_PATTERNS).map(([key, label]) => <button key={key} type="button"
            aria-pressed={panels[side] === key} onClick={() => update({ [side]: key })}>
            <span className={"ts-swatch ts-" + key} style={{ backgroundColor: panels[side + "Color"] }} />
            {label}
          </button>)}
        </div>
      </div>;
    })}
    <label>Độ đậm họa tiết · {panels.strength}%
      <input type="range" min="0" max="35" value={panels.strength} onChange={e => update({ strength: Number(e.target.value) })} />
    </label>
    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
      <label className="ts-fit" style={{ margin: 0 }}>
        <input type="checkbox" checked={panels.accentBorder !== false} onChange={e => update({ accentBorder: e.target.checked })} />
        Viền sáng tách khung video
      </label>
      <input type="color" aria-label="Màu viền sáng" value={panels.accentColor || "#ef4444"}
        onChange={e => update({ accentColor: e.target.value })}
        style={{ width: 32, height: 26, border: "none", borderRadius: 6, cursor: "pointer" }} />
    </div>
    <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
      <span>Tag thương hiệu cuối video (VD: @ReupAI · Xem Full)</span>
      <input type="text" value={panels.channelTag || ""} maxLength={48}
        placeholder="Để trống nếu không cần…"
        onChange={e => update({ channelTag: e.target.value })}
        style={{ minHeight: 32, padding: "0 8px", borderRadius: 7, border: "1px solid rgba(255,255,255,0.14)", background: "#0d0d10", color: "#f8fafc", fontSize: 12 }} />
    </label>
    <div role="group" aria-label="Khung video ở giữa">
      <strong>Khung video ở giữa</strong>
      <div className="ts-switch">{SHORTS_SLOTS.map(([value, label]) =>
        <button type="button" key={value} aria-pressed={panels.slot === value} onClick={() => update({ slot: value })}>{label}</button>)}</div>
      <label className="ts-fit"><input type="checkbox" checked={panels.fit} onChange={e => update({ fit: e.target.checked })} />Giữ trọn hình, thêm viền nếu cần</label>
      {typeof onToggleSafeZone === "function" && (
        <label className="ts-fit"><input type="checkbox" checked={Boolean(showSafeZone)} onChange={e => onToggleSafeZone(e.target.checked)} />Hiện khung an toàn TikTok / Shorts</label>
      )}
    </div>
  </div>;
}

async function renderShort(client, source, design, title, trim = null) {
  const canvas = document.createElement("canvas");
  canvas.width = 1080;
  canvas.height = 1920;
  drawShorts(canvas, design, null, { overlay: true });
  const overlay = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
  if (!overlay) throw new Error("Chưa tạo được nền Shorts.");
  const body = new FormData();
  body.set("panels", overlay, "panels.png");
  body.set("source", source.source);
  body.set("title", title);
  body.set("slot_height", String(design.panels.slot));
  body.set("fit", String(design.panels.fit));
  if (trim && trim.enabled && Number(trim.end) > Number(trim.start) + 0.5) {
    body.set("trim_start", String(Math.max(0, Number(trim.start) || 0)));
    body.set("trim_end", String(Number(trim.end)));
  }
  if (source.source === "local") {
    body.set("video", source.file);
  } else {
    body.set("video_id", source.video_id);
    body.set("channel", source.channel);
    body.set("mode", source.mode);
  }
  return client.json("/api/studio/thumbnail/shorts", { method: "POST", body, timeoutMs: 180000 });
}

export function ThumbnailDelivery({ client, connected, shorts, source, duration = 0, trimRange, onTrimChange, target, design, makeJpeg, busy, canRender, onRendered }) {
  const youtube = useYoutubeConnection(connected);
  const social = useSocialConnections(connected);
  const [publishing, setPublishing] = useState(null);
  const [pending, setPending] = useState(false);
  const [job, setJob] = useState(null);
  const [progress, setProgress] = useState(0);
  const [result, setResult] = useState(null);
  const [previewUrl, setPreviewUrl] = useState("");
  const [error, setError] = useState("");
  const [localTrim, setLocalTrim] = useState({ enabled: false, start: 0, end: 60 });
  const trim = trimRange || localTrim;
  const setTrim = (next) => {
    const merged = typeof next === "function" ? next(trim) : { ...trim, ...next };
    if (onTrimChange) onTrimChange(merged);
    else setLocalTrim(merged);
  };
  const trimEnabled = Boolean(trim.enabled);
  const trimStart = Number(trim.start) || 0;
  const trimEnd = Number(trim.end) || 60;
  const key = JSON.stringify({ ...design, logoImage: Boolean(design?.logoImage), trimEnabled, trimStart, trimEnd });
  const ready = result && result.key === key && result.source === source;
  const title = [design.line1, design.line2].map(t => t.trim()).filter(Boolean).join(" — ")
    || (shorts ? source?.title : target?.title) || (shorts ? "Shorts" : target?.video_id);
  const item = shorts ? (ready ? result.item : null) : target;

  useEffect(() => {
    if (!job) return;
    let timer, stopped = false, retries = 0;
    async function poll() {
      try {
        const task = await client.json("/api/studio/manual-edit/status/" + job.task_id);
        if (stopped) return;
        retries = 0;
        setProgress(task.progress || 0);
        if (task.status === "done") {
          setResult({ ...job, url: task.stream_url });
          setJob(null);
          onRendered(prev => [job.item, ...prev.filter(x => x.video_id !== job.item.video_id)]);
          return;
        }
        if (task.status === "error") {
          setJob(null);
          setError(task.error || "Không xuất được video.");
          return;
        }
      } catch (err) {
        if (stopped) return;
        if (++retries >= 4) {
          setError("Mất kết nối khi kiểm tra tiến độ. Hãy xem lại trong Thành phẩm. " + err.message);
          setJob(null);
          return;
        }
      }
      timer = window.setTimeout(poll, 1100);
    }
    poll();
    return () => { stopped = true; window.clearTimeout(timer); };
  }, [job, client, onRendered]);

  useEffect(() => {
    let stopped = false;
    setPreviewUrl("");
    if (shorts && ready) client.mediaUrl(result.url).then(url => {
      if (!stopped) setPreviewUrl(url);
    }).catch(err => { if (!stopped) setError(err.message); });
    return () => { stopped = true; };
  }, [client, result, shorts, ready]);

  const start = async () => {
    setError("");
    setProgress(0);
    setPending(true);
    try {
      const next = await renderShort(client, source, design, title, { enabled: trimEnabled, start: trimStart, end: trimEnd });
      setJob({ ...next, key, source });
    } catch (err) {
      setError(err.status === 404 ? "Cần khởi động Local Engine có hỗ trợ xuất Shorts từ Thumbnail Studio." : err.message);
    } finally {
      setPending(false);
    }
  };
  const publish = (platform) => {
    if (!item) return;
    setError("");
    try {
      setPublishing({ platform, item: { ...item, studioTitle: title, studioThumbnail: shorts ? "" : makeJpeg(), studioShort: shorts } });
    } catch (err) { setError(err.message); }
  };
  return <div className="ts-delivery">
    {shorts && <div className="ts-render">
      {ready && previewUrl && <video controls src={previewUrl} playsInline aria-label="Shorts đã xuất" />}
      <div>
        <strong>{ready ? "Đã lưu Shorts vào Thành phẩm" : "Xuất video Shorts 1080 × 1920"}</strong>
        <p className="muted">{!connected ? "Kết nối Local Engine để xuất video."
          : !canRender ? "Engine hiện tại chỉ hỗ trợ tải ảnh. Mở Engine có tính năng xuất Shorts để tạo MP4."
          : !source ? "Chọn video thành phẩm, video đã tải hoặc tệp từ máy."
          : ready ? "Kiểm tra video trước khi chọn nền tảng đăng."
          : "Nền và chữ hiển thị suốt video. Có thể giữ nguyên hoặc cắt đoạn ngắn 30s/45s/60s."}</p>
        {source && !ready && (
          <div style={{ display: "flex", flexDirection: "column", gap: 6, margin: "6px 0 8px", padding: "8px 10px", borderRadius: 8, border: "1px solid rgba(255,255,255,0.10)", background: "rgba(255,255,255,0.025)" }}>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
              <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 11.5, cursor: "pointer" }}>
                <input type="checkbox" checked={trimEnabled} onChange={e => setTrim({ enabled: e.target.checked })} />
                <strong>✂️ Cắt đoạn ngắn Shorts</strong>
              </label>
              <button type="button" className="btn secondary" style={{ padding: "2px 7px", fontSize: 10.5 }} onClick={() => setTrim({ enabled: false })}>Toàn video</button>
              <button type="button" className="btn secondary" style={{ padding: "2px 7px", fontSize: 10.5 }} onClick={() => setTrim({ enabled: true, start: 0, end: Math.min(60, Math.max(5, Math.floor(duration || 60))) })}>60s đầu</button>
              <button type="button" className="btn secondary" style={{ padding: "2px 7px", fontSize: 10.5 }} onClick={() => { const mid = Math.max(0, Math.floor((duration || 90) / 2 - 22)); setTrim({ enabled: true, start: mid, end: mid + 45 }); }}>45s giữa</button>
            </div>
            {trimEnabled && (
              <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", fontSize: 11.5 }}>
                <label style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                  Từ (giây):
                  <input type="number" min={0} max={Math.max(3600, Math.ceil(duration || 3600))} step={1} value={trimStart}
                    onChange={e => setTrim({ start: Math.max(0, Number(e.target.value) || 0) })}
                    style={{ width: 64, padding: "2px 6px", borderRadius: 6, border: "1px solid rgba(255,255,255,0.14)", background: "#0d0d10", color: "#f8fafc" }} />
                </label>
                <label style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                  Đến (giây):
                  <input type="number" min={1} max={Math.max(3600, Math.ceil(duration || 3600))} step={1} value={trimEnd}
                    onChange={e => setTrim({ end: Math.max(1, Number(e.target.value) || 1) })}
                    style={{ width: 64, padding: "2px 6px", borderRadius: 6, border: "1px solid rgba(255,255,255,0.14)", background: "#0d0d10", color: "#f8fafc" }} />
                </label>
                <span className="muted">({Math.max(0, trimEnd - trimStart)}s)</span>
              </div>
            )}
          </div>
        )}
        {job && <progress max="100" value={progress} aria-label="Đang xuất Shorts" />}
        {ready ? <button type="button" className="btn secondary"
          onClick={() => client.downloadFile(result.url, result.item.video_id + ".mp4").catch(err => setError(err.message))}>Tải MP4</button> :
          <button type="button" className="btn primary" disabled={!canRender || !source || !connected || pending || !!job || busy} onClick={start}>
            {pending ? "Đang chuẩn bị…" : job ? "Đang xuất " + progress + "%" : "Xuất Shorts 9:16"}
          </button>}
      </div>
    </div>}
    <div className="ts-destination">
      <strong>Đăng lên nền tảng</strong>
      {item && <span title={item.title || item.video_id}>{item.title || item.video_id}</span>}
    </div>
    <div className="ts-platforms">{PLATFORM_ORDER.map(platform =>
      <button className="btn secondary" key={platform} type="button" disabled={!connected || !item || busy || pending || !!job} onClick={() => publish(platform)}>
        <PlatformLogoIcon platform={platform} size={17} />{PLATFORM_META[platform].label}
      </button>)}</div>
    <small className="muted">{shorts ? (ready ? "Chọn kênh để xem lại trước khi đăng." : "Xuất Shorts để mở các nút đăng.")
      : (item ? "Ảnh bìa đi kèm khi đăng YouTube." : "Chọn video trong Thành phẩm để đăng.")} TikTok gửi vào bản nháp.</small>
    {error && <small role="alert">{error}</small>}
    {publishing && <UnifiedPublishModal client={client} item={publishing.item} youtube={youtube} social={social}
      initialPlatform={publishing.platform} onClose={() => setPublishing(null)} />}
  </div>;
}
