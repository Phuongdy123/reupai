"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "./icon";
import { useEngine } from "./engine-provider";
import { ACTIVE_JOBS, EngineGate, ErrorMessage, Loading, Notice, Pager, PreviewDialog, VideoCover, dateText, jobVideoId, modeLabel, outputPath, progressValue, sourceHref, sourcePath, stageLabel } from "./library-ui";
import { openCapCutManualEditor } from "../lib/capcut-events";
import { useYoutubeConnection } from "./youtube-connection";
import { ThreePlatformIcons, UnifiedPublishModal, useSocialConnections } from "./social-platforms";

const OutputEditor = dynamic(() => import("./output-editor").then((m) => m.OutputEditor), { ssr: false });

const PAGE_SIZE = 12;
const isSubtitleFile = (item) => item.asset_type === "subtitle" || item.mode === "srt";
export function FilesPage({ kind }) {
  const { status, client, connect, check } = useEngine();
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [query, setQuery] = useState("");
  const [mode, setMode] = useState("");
  const [page, setPage] = useState(1);
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState(null);
  const [editor, setEditor] = useState(null);
  const isOutputs = kind === "outputs";
  const youtube = useYoutubeConnection(isOutputs);
  const social = useSocialConnections(isOutputs);
  const [publishTarget, setPublishTarget] = useState(null);
  const [activeJobs, setActiveJobs] = useState([]);
  const prevActiveCountRef = useRef(0);
  const title = isOutputs ? "Thành phẩm" : "Video đã tải";
  const load = useCallback(async (refresh = false) => {
    if (status !== "connected") return;
    setLoading(true); setError(null);
    try { const endpoint = isOutputs ? "/api/library/outputs" : "/api/library/downloads"; const data = await client.json(`${endpoint}${refresh ? "?refresh=true" : ""}`, { cache: "no-store" }); setItems(isOutputs ? data.outputs || [] : data.videos || []); }
    catch (requestError) { setError(requestError.message || `Không thể tải ${title.toLowerCase()}.`); }
    finally { setLoading(false); }
  }, [client, isOutputs, status, title]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (!isOutputs || status !== "connected") return undefined;
    let alive = true;
    const pollJobs = async () => {
      try {
        const res = await client.json("/api/jobs", { cache: "no-store" });
        const list = Array.isArray(res?.jobs) ? res.jobs : (Array.isArray(res) ? res : []);
        const running = list.filter((j) => ACTIVE_JOBS.has(String(j?.status || "").toLowerCase()));
        if (!alive) return;
        setActiveJobs(running);
        if (prevActiveCountRef.current > 0 && running.length < prevActiveCountRef.current) {
          load(true);
        }
        prevActiveCountRef.current = running.length;
      } catch {
        // ignore transient polling error
      }
    };
    pollJobs();
    const timer = setInterval(pollJobs, 3000);
    return () => { alive = false; clearInterval(timer); };
  }, [client, isOutputs, status, load]);
  const stopActiveJob = async (job) => {
    const id = jobVideoId(job);
    if (!id) return;
    try {
      const q = new URLSearchParams({ channel: job.channel_key || job.channel || "default", mode: job.mode || "voiceover" });
      await client.json(`/api/jobs/${encodeURIComponent(id)}/stop?${q.toString()}`, { method: "POST" });
      setNotice(`Đã gửi lệnh dừng cho ${id}.`);
    } catch (err) {
      setError(err?.message || "Chưa dừng được job.");
    }
  };
  const parseItemTimestamp = (item) => {
    const rawTs = Number(item?.updated_ts);
    if (Number.isFinite(rawTs) && rawTs > 0) return rawTs * 1000;
    const text = String(item?.updated_at || "").trim();
    if (!text) return 0;
    // Handle DD/MM/YYYY HH:MM(:SS) returned by file_mtime_text()
    const vn = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
    if (vn) {
      const [, dd, mm, yyyy, hh = "0", mi = "0", ss = "0"] = vn;
      return new Date(Number(yyyy), Number(mm) - 1, Number(dd), Number(hh), Number(mi), Number(ss)).getTime() || 0;
    }
    const parsed = Date.parse(text);
    return Number.isFinite(parsed) ? parsed : 0;
  };
  useEffect(() => { setPage(1); }, [mode, query]);
  const filtered = useMemo(
    () => items
      .filter((item) => (!mode || item.mode === mode) && (!query.trim() || `${item.title || ""} ${item.video_id || ""} ${item.channel || ""}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())))
      .sort((a, b) => parseItemTimestamp(b) - parseItemTimestamp(a)),
    [items, mode, query],
  );
  const normalized = (item) => ({ ...item, file_path: isOutputs ? outputPath(item) : sourcePath(item), mode_label: isOutputs ? item.mode_label : "Video gốc" });
  const download = async (item) => {
    const value = normalized(item);
    if (!value.file_path) { setError("Không tìm thấy đường dẫn file video. Làm mới thư viện rồi thử lại."); return; }
    setBusy(`${item.video_id}-${item.mode || "source"}`); setError(null);
    try {
      if (isSubtitleFile(item)) {
        const apiPath = `/api/result/${encodeURIComponent(item.video_id)}?channel=${encodeURIComponent(item.channel || "default")}&mode=${encodeURIComponent(item.mode === "srt" ? "subtitle" : (item.mode || "subtitle"))}&output_format=txt`;
        await client.downloadFile(apiPath, `${item.video_id}_srt.txt`);
        setNotice("Đã gửi file SRT (Text) song ngữ tới trình duyệt.");
      } else {
        await client.downloadFile(value.file_path, `${item.video_id}-${item.mode || "source"}.mp4`);
        setNotice("Đã gửi file tới trình duyệt để tải về.");
      }
    }
    catch (requestError) { setError(requestError.message || "Không thể tải file local."); }
    finally { setBusy(null); }
  };
  const downloadSrt = async (item, { scriptWithSpeaker = false } = {}) => {
    if (!item.srt_file_path && !isSubtitleFile(item)) { setError("Chưa có tệp phụ đề SRT cho video này."); return; }
    const suffix = scriptWithSpeaker ? "-srt-script" : "-srt";
    const key = `${item.video_id}-${item.mode || "source"}${suffix}`;
    setBusy(key); setError(null);
    try {
      const fmt = scriptWithSpeaker ? "script" : "txt";
      const fileName = scriptWithSpeaker ? `${item.video_id}_chu_ngu.srt` : `${item.video_id}_srt.txt`;
      const apiPath = `/api/result/${encodeURIComponent(item.video_id)}?channel=${encodeURIComponent(item.channel || "default")}&mode=${encodeURIComponent(item.mode === "srt" ? "subtitle" : (item.mode || "voiceover"))}&output_format=${fmt}`;
      await client.downloadFile(apiPath, fileName);
      setNotice(scriptWithSpeaker ? "Đã xuất & tải file SRT tiếng Việt kèm chủ ngữ nhân vật." : "Đã gửi file SRT (Text) tới trình duyệt.");
    }
    catch (requestError) { setError(requestError.message || "Không thể tải tệp SRT."); }
    finally { setBusy(null); }
  };
  const openPreview = (item) => { const value = normalized(item); if (!value.file_path) setError("Không tìm thấy file local để xem trước."); else setPreview(value); };
  if (status !== "connected") return <EngineGate status={status} connect={connect} check={check} title={title} />;
  return <>
    <ErrorMessage error={error} retry={load} /><Notice>{notice}</Notice>
    {isOutputs && activeJobs.length > 0 && (
      <section className="panel" style={{ marginBottom: 14, borderColor: "rgba(239, 68, 68, 0.35)" }}>
        <div className="panel-head" style={{ marginBottom: 10 }}>
          <div>
            <h2>Đang xử lý ({activeJobs.length} video)</h2>
            <p>Tiến độ cập nhật trực tiếp mỗi 3 giây — video xong sẽ tự động hiện ngay trong Thành phẩm.</p>
          </div>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          {activeJobs.map((job) => {
            const jid = jobVideoId(job);
            const pct = progressValue(job.progress);
            return (
              <div
                key={job.job_key || `${jid}-${job.mode || "voiceover"}`}
                style={{
                  padding: "10px 12px",
                  borderRadius: 12,
                  border: "1px solid rgba(255,255,255,0.1)",
                  background: "rgba(255,255,255,0.03)",
                  display: "flex",
                  flexDirection: "column",
                  gap: 6,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <strong>{job.title || jid}</strong>
                    <span className="mode-badge">{modeLabel(job.mode)}</span>
                    <span style={{ fontSize: 12, opacity: 0.85 }}>{stageLabel(job.stage)} · {pct}%</span>
                  </div>
                  <button type="button" className="btn secondary" style={{ padding: "4px 10px", fontSize: 11.5 }} onClick={() => stopActiveJob(job)}>
                    Dừng
                  </button>
                </div>
                <div style={{ width: "100%", height: 6, borderRadius: 999, background: "rgba(255,255,255,0.08)", overflow: "hidden" }}>
                  <div style={{ width: `${Math.max(4, pct)}%`, height: "100%", background: "#ef4444", transition: "width 0.35s ease" }} />
                </div>
              </div>
            );
          })}
        </div>
      </section>
    )}
    <section className="panel"><div className="panel-head"><div><h2>{isOutputs ? "Thành phẩm" : "Thư viện video đã tải"}</h2><p>{items.length} {isOutputs ? "file final hiện có." : "video nguồn đang có trên máy."}</p></div><div className="library-actions"><button className="btn secondary" onClick={() => load(true)} disabled={loading}><Icon name="refresh" size={16} />Làm mới</button>{!isOutputs && <Link className="btn primary" href="/sources">Lấy thêm video</Link>}</div></div>
      <div className="control-bar files-control-bar"><label className="files-search-field"><Icon name="search" size={16} /><input aria-label={`Tìm ${title.toLowerCase()}`} value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Tìm theo tên video, ID hoặc kênh..." /></label>{isOutputs && <select aria-label="Lọc chế độ" value={mode} onChange={(event) => setMode(event.target.value)}><option value="">Tất cả thành phẩm</option><option value="subtitle">Vietsub</option><option value="voiceover">Vietsub + Voice</option><option value="srt">Chỉ SRT</option></select>}</div>
      {loading && <Loading label="Đang đọc thư viện trên máy" />}
      {!loading && !items.length && <div className="empty-state">{isOutputs ? <>Chưa tìm thấy thành phẩm. Chạy Vietsub hoặc Voice từ <Link className="text-link" href="/sources">Nguồn video</Link> để tạo video hoàn tất.</> : <>Chưa có video tải về. Vào <Link className="text-link" href="/sources">Nguồn video</Link> để tải video đầu tiên.</>}</div>}
      {!loading && items.length > 0 && !filtered.length && <div className="empty-state">Không có video phù hợp bộ lọc. <button className="text-link" onClick={() => { setQuery(""); setMode(""); }}>Xóa bộ lọc</button></div>}
      {!loading && filtered.length > 0 && <div className={`library-grid${isOutputs ? " outputs-grid" : " downloads-grid"}`}>{filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE).map((item) => <article className={`library-card${isOutputs ? " output-library-card" : " download-library-card"}`} key={`${item.video_id}-${item.mode || "source"}`}><VideoCover client={client} video={item} previewPath={isSubtitleFile(item) ? undefined : normalized(item).file_path}>{isOutputs ? <span className="mode-badge">{item.mode_label || (item.mode === "voiceover" ? "Vietsub + Voice" : "Vietsub")}</span> : <span className="mode-badge is-source-ready">Đã tải sẵn</span>}</VideoCover><div className="library-body"><h3>{item.title || item.video_id}</h3><div className="library-meta"><span>{item.video_id}</span>{item.size_text && <span>{item.size_text}</span>}{item.updated_at && <span>{dateText(item.updated_at)}</span>}</div><div className="library-actions">{!isSubtitleFile(item) && <button className={`btn ${isOutputs ? "primary" : "secondary"}`} onClick={() => openPreview(item)}><Icon name="play" size={16} />Xem</button>}<button className="btn secondary" disabled={busy === `${item.video_id}-${item.mode || "source"}`} onClick={() => download(item)}><Icon name="download" size={16} />{busy === `${item.video_id}-${item.mode || "source"}` ? "Đang tải…" : isSubtitleFile(item) ? "Tải SRT" : "Tải"}</button>{isOutputs && !isSubtitleFile(item) && item.srt_file_path && <button className="btn secondary" disabled={busy === `${item.video_id}-${item.mode || "source"}-srt`} onClick={() => downloadSrt(item)}><Icon name="captions" size={16} />{busy === `${item.video_id}-${item.mode || "source"}-srt` ? "Đang tải SRT…" : "Tải SRT (Text)"}</button>}{isOutputs && (item.srt_file_path || isSubtitleFile(item)) && <button className="btn secondary" disabled={busy === `${item.video_id}-${item.mode || "source"}-srt-script`} title='Xuất file SRT tiếng Việt kèm chủ ngữ / nhân vật (Tôi: "...", Con trai: "...")' onClick={() => downloadSrt(item, { scriptWithSpeaker: true })}><Icon name="captions" size={16} />{busy === `${item.video_id}-${item.mode || "source"}-srt-script` ? "Đang gắn chủ ngữ…" : "Tải SRT (Có chủ ngữ)"}</button>}{isOutputs && !isSubtitleFile(item) && <button className="btn secondary" title="Đăng lên nền tảng liên kết (YouTube · Facebook · TikTok)" onClick={() => setPublishTarget({ item })}><ThreePlatformIcons size={13} />Đăng lên nền tảng liên kết</button>}{isOutputs && !isSubtitleFile(item) && <button className="btn secondary output-edit-result" onClick={() => setEditor(item)}><Icon name="settings" size={15} />Chỉnh sửa kết quả</button>}{!isSubtitleFile(item) && <button className="btn secondary" style={{ borderColor: "rgb(239 68 68 / 45%)", color: "#fecaca" }} title="Chưa ưng bản AI? Mở trình chỉnh sửa thủ công kiểu CapCut (cắt ghép, chữ, màu, làm mờ, logo, nhạc nền)" onClick={() => openCapCutManualEditor({ ...item, mode: item.mode || "voiceover" })}>✂️ Chỉnh tay (CapCut)</button>}{!isOutputs && <Link className="btn primary download-process-cta" href={sourceHref(item)}><Icon name="spark" size={16} />Xử lý AI · Vietsub / Voice</Link>}</div></div></article>)}</div>}
      {!loading && <Pager page={page} total={filtered.length} pageSize={PAGE_SIZE} onChange={setPage} />}
    </section>
    {preview && <PreviewDialog client={client} item={preview} onClose={() => setPreview(null)} onError={setError} onPublish={isOutputs ? item => { setPreview(null); setPublishTarget({ item }); } : undefined} onEdit={isOutputs ? item => { setPreview(null); setEditor(item); } : undefined} />}
    {editor && <OutputEditor client={client} item={editor} onClose={() => setEditor(null)} onError={setError} onQueued={() => { setNotice("Đã vào hàng đợi xuất lại. Theo dõi tiến độ ở Dashboard hoặc Lịch sử."); setEditor(null); }} />}
    {publishTarget && <UnifiedPublishModal client={client} item={publishTarget.item} youtube={youtube} social={social} initialPlatform={publishTarget.platform} onClose={() => setPublishTarget(null)} />}
  </>;
}
