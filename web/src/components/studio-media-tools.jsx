"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ErrorMessage, Notice } from "./library-ui";
import { youtubeRequest } from "../lib/youtube-client";

export function studioPost(client, path, payload, options = {}) {
  return client.json(path, {
    ...options,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

function timestamp(seconds) {
  const total = Math.floor(Math.max(0, Number(seconds) || 0));
  const minutes = Math.floor(total / 60);
  return `${minutes}:${String(total % 60).padStart(2, "0")}`;
}

function StudioDialog({ title, busy, onClose, children }) {
  const dialog = useRef(null);
  const titleId = useId();
  useEffect(() => {
    dialog.current.showModal();
  }, []);

  return (
    <dialog
      ref={dialog}
      className="studio-tool-dialog"
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
    >
      <header className="studio-tool-head">
        <h2 id={titleId}>{title}</h2>
        <button type="button" className="btn secondary" onClick={onClose} disabled={busy}>Đóng</button>
      </header>
      {children}
    </dialog>
  );
}

function LocalMedia({ client, path, onDuration }) {
  const [url, setUrl] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    setUrl("");
    setError("");
    client.mediaUrl(path).then((value) => {
      if (live) setUrl(value);
    }).catch(() => {
      if (live) setError("Không mở được video xem trước.");
    });
    return () => { live = false; };
  }, [client, path]);
  if (error) return <ErrorMessage error={error} />;
  if (!url) return <p role="status">Đang mở video…</p>;
  return <video className="studio-tool-video" src={url} crossOrigin="anonymous" controls playsInline preload="metadata"
    onLoadedMetadata={(event) => onDuration?.(event.currentTarget.duration)}
    onError={() => setError("Không phát được video xem trước.")} />;
}

async function downloadMedia(client, resource) {
  await client.downloadFile(resource, decodeURIComponent(resource.split("/").pop()));
}

export function ShortsHighlightsDialog({ client, item, onClose }) {
  const [duration, setDuration] = useState(Number(item.duration || 0));
  const [maxClips, setMaxClips] = useState(4);
  const [clips, setClips] = useState([]);
  const [selected, setSelected] = useState([]);
  const [results, setResults] = useState({});
  const [failure, setFailure] = useState({});
  const [previewPath, setPreviewPath] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const path = "/api/shorts/highlights";
  const identity = { video_id: item.video_id, channel: item.channel, mode: item.mode, title: item.title };
  const pending = selected.filter((index) => !results[index]);

  async function suggest() {
    setBusy("Đang tìm đoạn nổi bật…");
    setError("");
    try {
      const result = await studioPost(client, path, { ...identity, duration_seconds: duration, max_clips: maxClips }, { timeoutMs: 120000 });
      const next = (result.clips || []).map((clip) => ({
        ...clip,
        start: Math.max(0, Number(clip.start)),
        end: Math.min(duration, Number(clip.end)),
      })).filter((clip) => Number.isFinite(clip.start) && Number.isFinite(clip.end) && clip.end - clip.start >= 5);
      setClips(next);
      setSelected(next.map((_, index) => index));
      setResults({});
      setFailure({});
      setPreviewPath("");
      if (!next.length) setError("Chưa tìm được đoạn hợp lệ từ 5 giây trở lên.");
    } catch (err) {
      setError(err.message || "Không tìm được đoạn nổi bật.");
    } finally {
      setBusy("");
    }
  }

  async function cutSelected() {
    setError("");
    for (const [position, index] of pending.entries()) {
      setBusy(`Đang cắt đoạn ${position + 1}/${pending.length}…`);
      setFailure((previous) => ({ ...previous, [index]: "" }));
      try {
        const result = await studioPost(client, path, { ...identity, clips, cut: true, clip_index: index }, { timeoutMs: 200000 });
        const resource = result.clips?.[index]?.download_url;
        if (!resource) throw new Error("Engine chưa tạo được tệp video.");
        setResults((previous) => ({ ...previous, [index]: resource }));
      } catch (err) {
        setFailure((previous) => ({ ...previous, [index]: err.message || "Không cắt được đoạn này." }));
      }
    }
    setBusy("");
  }

  return (
    <StudioDialog title="Cắt highlight 9:16" busy={Boolean(busy)} onClose={onClose}>
      <p>{item.title || item.video_id}</p>
      <LocalMedia key={previewPath || item.file_path} client={client} path={previewPath || item.file_path}
        onDuration={previewPath ? undefined : (seconds) => { if (Number.isFinite(seconds)) setDuration(seconds); }} />
      <div className="library-actions">
        {previewPath && <button type="button" className="btn secondary" onClick={() => setPreviewPath("")}>Xem video gốc</button>}
        <label>Số đoạn <select value={maxClips} onChange={(event) => setMaxClips(Number(event.target.value))} disabled={Boolean(busy)}>
          {[3, 4, 5, 6, 8, 10].map((count) => <option key={count} value={count}>{count}</option>)}
        </select></label>
        <button type="button" className="btn secondary" onClick={suggest} disabled={Boolean(busy) || duration < 5}>Tìm đoạn nổi bật</button>
        {clips.length > 0 && <button type="button" className="btn primary" onClick={cutSelected} disabled={Boolean(busy) || !pending.length}>Cắt {pending.length} đoạn đã chọn</button>}
      </div>
      <ErrorMessage error={error} />
      <Notice>{busy}</Notice>
      {clips.length > 0 && <ol className="studio-tool-list">
        {clips.map((clip, index) => (
          <li key={index}>
            <label><input type="checkbox" checked={selected.includes(index)} disabled={Boolean(busy) || Boolean(results[index])}
              onChange={(event) => setSelected((current) => event.target.checked ? [...current, index] : current.filter((value) => value !== index))} />
              <strong>{clip.hook_title || `Đoạn ${index + 1}`}</strong>
            </label>
            <small>{timestamp(clip.start)}–{timestamp(clip.end)}{Number.isFinite(clip.score) && ` · Điểm gợi ý ${clip.score}/100`}</small>
            {clip.reason && <small>{clip.reason}</small>}
            <ErrorMessage error={failure[index]} />
            {results[index] && <div className="library-actions">
              <button type="button" className="btn secondary" onClick={() => setPreviewPath(results[index])}>Xem đoạn</button>
              <button type="button" className="btn secondary" onClick={() => downloadMedia(client, results[index]).catch((err) => setError(err.message))}>Tải đoạn</button>
            </div>}
          </li>
        ))}
      </ol>}
    </StudioDialog>
  );
}

export function MergeStudioDialog({ client, episodes, modes, onClose }) {
  const router = useRouter();
  const [items, setItems] = useState(episodes);
  const [mode, setMode] = useState(modes[0]);
  const [name, setName] = useState(episodes[0].series_name || "Full Bộ");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const [playing, setPlaying] = useState(false);
  const [copiedChapters, setCopiedChapters] = useState(false);
  const [error, setError] = useState("");

  function move(index, shift) {
    setItems((previous) => {
      const next = [...previous];
      [next[index], next[index + shift]] = [next[index + shift], next[index]];
      return next;
    });
  }

  async function merge() {
    setBusy(true);
    setError("");
    setPlaying(false);
    setResult(null);
    try {
      const uniqueName = `${name.trim().slice(0, 34)}-${Date.now().toString(36)}`;
      const merged = await studioPost(client, "/api/series/merge", {
        series_name: uniqueName,
        mode,
        items: items.map(({ outputs, title }) => ({
          video_id: outputs.get(mode).video_id,
          channel: outputs.get(mode).channel,
          title,
        })),
      }, { timeoutMs: 2850000 });
      setResult(merged);
      if (merged.episode_count !== items.length) {
        setError(`Engine chỉ gộp được ${merged.episode_count} / ${items.length} tập. Kiểm tra lại các tệp thành phẩm.`);
      }
    } catch (err) {
      setError(err.message || "Không gộp được các tập đã chọn.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <StudioDialog title="Gộp Full Bộ" busy={busy} onClose={onClose}>
      <div className="studio-tool-fields">
        <label>Tên bộ <input value={name} onChange={(event) => setName(event.target.value)} disabled={busy} maxLength={80} /></label>
        <label>Bản thành phẩm <select value={mode} onChange={(event) => setMode(event.target.value)} disabled={busy}>
          {modes.map((value) => <option key={value} value={value}>{value === "voiceover" ? "Vietsub + Voice" : "Vietsub"}</option>)}
        </select></label>
      </div>
      <p>Gộp theo thứ tự dưới đây và giữ khung hình của các tập đã xuất. Dùng các tập cùng tỷ lệ 16:9 để có Full Bộ ngang.</p>
      <ol className="studio-tool-list">{items.map((item, index) => (
        <li key={item.videoId}>
          <strong>{item.title}</strong>
          <div className="library-actions">
            <button type="button" className="btn secondary" disabled={busy || index === 0} onClick={() => move(index, -1)} aria-label={`Đưa tập ${index + 1} lên`}>↑</button>
            <button type="button" className="btn secondary" disabled={busy || index === items.length - 1} onClick={() => move(index, 1)} aria-label={`Đưa tập ${index + 1} xuống`}>↓</button>
          </div>
        </li>
      ))}</ol>
      <div className="library-actions">
        <button type="button" className="btn primary" disabled={busy || !name.trim()} onClick={merge}>{busy ? "Đang gộp…" : `Gộp ${items.length} tập`}</button>
        {result?.download_url && <>
          <button type="button" className="btn secondary" onClick={() => setPlaying((value) => !value)}>{playing ? "Ẩn xem trước" : "Xem Full Bộ"}</button>
          <button type="button" className="btn secondary" onClick={() => downloadMedia(client, result.download_url).catch((err) => setError(err.message))}>Tải Full Bộ</button>
        </>}
      </div>
      <ErrorMessage error={error} />
      {playing && result?.download_url && <LocalMedia client={client} path={result.download_url} />}
      {result?.chapters_text && (
        <div className="studio-tool-fields" style={{ flexDirection: "column", alignItems: "stretch" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
            <strong style={{ fontSize: "12.5px" }}>Mốc chương YouTube (Chapters)</strong>
            <div style={{ display: "flex", gap: "6px" }}>
              <button
                type="button"
                className="btn secondary"
                onClick={() => {
                  navigator.clipboard?.writeText(result.chapters_text).then(() => {
                    setCopiedChapters(true);
                    setTimeout(() => setCopiedChapters(false), 1600);
                  }).catch(() => {});
                }}
              >
                {copiedChapters ? "Đã copy Chapters ✓" : "Copy Chapters"}
              </button>
              <button
                type="button"
                className="btn secondary"
                onClick={() => {
                  try {
                    window.sessionStorage.setItem("reupai:thumb-prefill", JSON.stringify({ line1: "TRỌN BỘ FULL SERIES", line2: name.trim() || "Vietsub + Thuyết Minh" }));
                  } catch {}
                  onClose();
                  router.push("/studio/thumbnail");
                }}
              >
                Tạo Thumbnail Bộ Full →
              </button>
            </div>
          </div>
          <textarea readOnly rows={5} value={result.chapters_text} onFocus={(event) => event.currentTarget.select()} />
        </div>
      )}
    </StudioDialog>
  );
}

export function HookStudioDialog({ client, item, initialTitle, connected, onPublish, onClose }) {
  const router = useRouter();
  const [hook, setHook] = useState(initialTitle);
  const [seconds, setSeconds] = useState(Number(item.duration) > 1 ? Math.max(1, Math.min(12, Math.floor(item.duration / 3))) : 1);
  const [keyword, setKeyword] = useState(initialTitle);
  const [thumbnail, setThumbnail] = useState("");
  const [trends, setTrends] = useState(null);
  const [copyright, setCopyright] = useState(null);
  const [copiedSeo, setCopiedSeo] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  async function checkCopyright() {
    setBusy("Đang quét an toàn bản quyền…");
    setError("");
    try {
      const res = await studioPost(client, "/api/copyright/check", {
        video_id: item.video_id,
        channel: item.channel || "default",
        mode: item.mode || "voiceover",
        title: item.title || hook.trim(),
        use_ai: true,
      }, { timeoutMs: 45000 });
      setCopyright(res);
    } catch (err) {
      setError(err.message || "Không quét được bản quyền video.");
    } finally {
      setBusy("");
    }
  }

  async function createImage() {
    setBusy("Đang tạo ảnh bìa…");
    setError("");
    setThumbnail("");
    try {
      const result = await studioPost(client, "/api/thumbnails/auto-hook", {
        video_id: item.video_id,
        channel: item.channel,
        mode: item.mode,
        hook_text: hook.trim(),
        timestamp_seconds: Number(seconds),
      }, { timeoutMs: 40000 });
      if (!/^data:image\/jpeg;base64,/i.test(result.thumbnail || "")) throw new Error("Engine chưa trả về ảnh bìa.");
      setThumbnail(result.thumbnail);
    } catch (err) {
      setError(err.message || "Không tạo được ảnh bìa.");
    } finally {
      setBusy("");
    }
  }

  async function fetchTrends() {
    setBusy("Đang tìm từ khóa…");
    setError("");
    setTrends(null);
    try {
      const payload = { query: keyword.trim() };
      const result = connected
        ? await youtubeRequest(client, "seo-trends", { method: "POST", body: JSON.stringify(payload) })
        : await studioPost(client, "/api/youtube/seo-trends", payload);
      setTrends(result);
    } catch (err) {
      setError(err.message || "Không tìm được gợi ý từ khóa.");
    } finally {
      setBusy("");
    }
  }

  return (
    <StudioDialog title="Ảnh bìa Hook YouTube" busy={Boolean(busy)} onClose={onClose}>
      <div className="studio-tool-fields">
        <label>Chữ trên ảnh <input value={hook} onChange={(event) => setHook(event.target.value)} maxLength={80} disabled={Boolean(busy)} /></label>
        <label>Khung hình (giây) <input type="number" min="1" step="0.1" value={seconds} onChange={(event) => setSeconds(event.target.value)} disabled={Boolean(busy)} /></label>
      </div>
      <div className="library-actions">
        <button type="button" className="btn primary" onClick={createImage} disabled={Boolean(busy) || !hook.trim() || Number(seconds) < 1}>Tạo ảnh 1280 × 720</button>
        <button type="button" className="btn secondary" onClick={checkCopyright} disabled={Boolean(busy)}>Check Bản Quyền AI</button>
        <button
          type="button"
          className="btn secondary"
          onClick={() => {
            try {
              window.sessionStorage.setItem("reupai:thumb-prefill", JSON.stringify({ line1: hook.trim().slice(0, 32).toUpperCase(), line2: item.title || "" }));
            } catch {}
            onClose();
            router.push("/studio/thumbnail");
          }}
        >
          Mở Thumbnail Studio →
        </button>
        {thumbnail && <a className="btn secondary" href={thumbnail} download={`${item.video_id}-hook.jpg`}>Tải ảnh bìa</a>}
        {thumbnail && connected && <button type="button" className="btn secondary" onClick={() => onPublish({
          ...item, studioThumbnail: thumbnail, studioTitle: hook.trim(), studioTags: trends?.keywords || [],
        })}>Chuẩn bị đăng YouTube</button>}
      </div>
      {copyright && (
        <div className="studio-hook-box" style={{ gap: "4px" }}>
          <strong>An toàn bản quyền: Rủi ro {String(copyright.overall_risk || "low").toUpperCase()} ({copyright.overall_score ?? 0}/100)</strong>
          {copyright.detected_music && <small>Nhạc phát hiện: {copyright.detected_music}</small>}
          {(copyright.recommendations || []).slice(0, 2).map((r, i) => <small key={i}>• {r}</small>)}
        </div>
      )}
      {thumbnail && <img className="studio-tool-image" src={thumbnail} alt="Ảnh bìa Hook đã tạo" />}
      <div className="studio-tool-fields">
        <label>Chủ đề YouTube <input value={keyword} onChange={(event) => setKeyword(event.target.value)} maxLength={120} /></label>
        <button type="button" className="btn secondary" disabled={Boolean(busy) || !keyword.trim()} onClick={fetchTrends}>Gợi ý từ khóa</button>
      </div>
      {trends && (
        <div style={{ display: "grid", gap: "6px" }}>
          <p>{trends.keywords?.length ? trends.keywords.join(" · ") : "Chưa có gợi ý cho chủ đề này."}</p>
          {(trends.hashtags || []).length > 0 && (
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", flexWrap: "wrap" }}>
              <small style={{ color: "#fca5a5" }}>{trends.hashtags.join(" ")}</small>
              <button
                type="button"
                className="btn secondary"
                onClick={() => {
                  navigator.clipboard?.writeText(`${hook.trim()}\n\n${trends.hashtags.join(" ")}`).then(() => {
                    setCopiedSeo(true);
                    setTimeout(() => setCopiedSeo(false), 1600);
                  }).catch(() => {});
                }}
              >
                {copiedSeo ? "Đã copy SEO ✓" : "Copy Tiêu đề + Hashtag"}
              </button>
            </div>
          )}
        </div>
      )}
      {trends?.top_videos?.length > 0 && <ol className="studio-tool-list">
        {trends.top_videos.map((video, index) => <li key={video.video_id || index}>{video.title}</li>)}
      </ol>}
      <ErrorMessage error={error} />
      <Notice>{busy}</Notice>
    </StudioDialog>
  );
}
