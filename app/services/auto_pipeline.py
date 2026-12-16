"""1-Click End-to-End Auto-Pipeline Orchestrator for Saved Sources & Series:
Pick Videos from Saved Source / Series / Library -> Real Download + AI Clean + Translate + Voice + Render
-> Real Frame Thumbnail 1280x720 -> SEO Pack -> Multi-Platform Publish / Schedule.
"""

from __future__ import annotations

import base64
import json
import os
import secrets
import threading
import time
from pathlib import Path
from typing import Any, Callable

from runtime_paths import get_data_dir, get_output_dir, get_runtime_root
from services.desktop_notifications import notify_desktop

_RUNS_LOCK = threading.Lock()
_RUNS: dict[str, dict[str, Any]] = {}


def _runs_store_path() -> Path:
    p = get_data_dir() / "auto_pipeline_runs.json"
    p.parent.mkdir(parents=True, exist_ok=True)
    return p


def _load_runs() -> None:
    path = _runs_store_path()
    try:
        if path.is_file():
            data = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(data, list):
                with _RUNS_LOCK:
                    for r in data[-30:]:
                        if isinstance(r, dict) and r.get("run_id"):
                            _RUNS[r["run_id"]] = r
    except Exception:
        pass


def _save_runs_locked() -> None:
    try:
        path = _runs_store_path()
        tmp = path.with_suffix(".tmp")
        ordered = sorted(_RUNS.values(), key=lambda x: float(x.get("created_at") or 0), reverse=True)[:30]
        tmp.write_text(json.dumps(ordered, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(tmp, path)
    except OSError:
        pass


_load_runs()


def _set_stage(run_id: str, stage_key: str, status: str, detail: str = "", progress: int | None = None) -> None:
    with _RUNS_LOCK:
        run = _RUNS.get(run_id)
        if not run:
            return
        for st in run["stages"]:
            if st["key"] == stage_key:
                st["status"] = status
                if detail:
                    st["detail"] = detail
                break
        if progress is not None:
            run["progress"] = max(0, min(100, int(progress)))
        if detail:
            run["message"] = detail
        _save_runs_locked()


def _generate_seo_for_video(title: str) -> dict[str, Any]:
    clean = (title or "Video ReupAI").strip()
    try:
        from services.thumbnail_generator import generate_ctr_copy

        res = generate_ctr_copy(clean)
        return {
            "hook_3s": res.get("hook_3s") or res.get("line2") or clean[:42],
            "titles": res.get("titles") or [clean],
            "description": res.get("seo_description") or f"{clean} — Vietsub & Lồng tiếng bởi ReupAI.",
            "hashtags": res.get("hashtags") or ["#reupai", "#vietsub", "#shorts"],
            "thumbnail_hook": res.get("line1") or clean[:32].upper(),
            "line1": res.get("line1") or clean[:32].upper(),
            "line2": res.get("line2") or res.get("hook_3s") or "",
            "badge": res.get("badge") or "",
            "episode_badge": res.get("episode_badge") or "",
        }
    except Exception:
        return {
            "hook_3s": clean[:42],
            "titles": [clean, f"[Vietsub] {clean}", f"{clean} · Full HD"],
            "description": f"{clean} — Vietsub & Lồng tiếng AI chất lượng cao.",
            "hashtags": ["#reupai", "#vietsub", "#longtieng", "#shorts"],
            "thumbnail_hook": clean[:28].upper(),
            "line1": clean[:28].upper(),
            "line2": clean[:42],
            "badge": "",
            "episode_badge": "",
        }


def start_auto_pipeline_run(
    config: dict[str, Any],
    *,
    resolve_videos_fn: Callable[[dict[str, Any]], list[dict[str, Any]]],
    run_video_fn: Callable[[dict[str, Any], dict[str, Any], Callable[[int, str], None]], dict[str, Any]],
) -> dict[str, Any]:
    """Run real 1-click Auto-Pipeline over Saved Source / Series / Library videos."""
    target_kind = str(config.get("target_kind") or "source").strip().lower()
    target_label = str(config.get("target_label") or config.get("series_name") or config.get("source_id") or "Nguồn đã lưu").strip()
    max_videos = max(1, min(20, int(config.get("max_videos") or 1)))
    mode = str(config.get("mode") or "voice").strip().lower()
    if mode not in {"voice", "subtitle"}:
        mode = "voice"
    boost_level = max(0, min(100, int(config.get("gpu_boost_level", 50))))
    aspect_ratio = str(config.get("aspect_ratio") or "") or None
    voice = str(config.get("voice") or "Trúc Ly")
    blur_mode = str(config.get("blur_mode") or "delogo")
    auto_brand_blur = bool(config.get("auto_brand_blur", True))
    raw_platforms = config.get("platforms")
    if isinstance(raw_platforms, list):
        platforms = [str(p).strip().lower() for p in raw_platforms if str(p).strip()]
    else:
        platforms = ["youtube"]
    schedule_time = str(config.get("schedule_time") or "").strip()
    preview_cover = str(config.get("cover_path") or config.get("thumbnail") or "").strip()

    run_id = f"auto_{secrets.token_hex(5)}"
    run_record: dict[str, Any] = {
        "ok": True,
        "run_id": run_id,
        "topic": target_label,
        "target_kind": target_kind,
        "max_videos": max_videos,
        "mode": mode,
        "boost_level": boost_level,
        "aspect_ratio": aspect_ratio or "original",
        "voice": voice,
        "platforms": platforms,
        "schedule_time": schedule_time or ("Chỉ xuất máy" if not platforms else "Ngay khi xong"),
        "status": "running",
        "progress": 3,
        "message": f"Đang nạp danh sách video từ {target_label}…",
        "created_at": time.time(),
        "finished_at": None,
        "current_video": {
            "title": target_label,
            "video_id": str(config.get("video_id") or ""),
            "cover_path": preview_cover,
            "thumbnail": str(config.get("thumbnail") or ""),
            "percent": 3,
            "message": f"Đang nạp {target_label}…",
        },
        "stages": [
            {"key": "fetch", "label": "1. Nạp nguồn / Series / Video", "status": "running", "detail": "Đang lấy danh sách video…"},
            {"key": "process", "label": "2. Tải · Xóa chữ AI · Dịch · Lồng tiếng", "status": "pending", "detail": ""},
            {"key": "thumbnail", "label": "3. Cắt khung & Tạo Thumbnail 1280×720", "status": "pending", "detail": ""},
            {"key": "seo", "label": "4. Viết Tiêu đề CTR, Mô tả & Hashtag", "status": "pending", "detail": ""},
            {"key": "publish", "label": "5. Đóng gói & Hẹn đăng nền tảng đã chọn", "status": "pending", "detail": ""},
        ],
        "processed_videos": [],
        "video": None,
        "thumbnail": None,
        "seo": None,
        "error": "",
    }
    with _RUNS_LOCK:
        _RUNS[run_id] = run_record
        _save_runs_locked()

    def _worker() -> None:
        out_dir = get_output_dir() / "auto_pipeline" / run_id
        out_dir.mkdir(parents=True, exist_ok=True)
        try:
            # --- Stage 1: Resolve real videos from Saved Source / Series ---
            videos = resolve_videos_fn(config)[:max_videos]
            if not videos:
                raise RuntimeError("Không tìm thấy video nào trong Nguồn/Series đã chọn. Hãy đồng bộ nguồn trước!")
            _set_stage(
                run_id,
                "fetch",
                "done",
                f"Đã chọn {len(videos)} video từ {target_label} (đầu tiên: {videos[0].get('title', '')[:48]})",
                12,
            )

            # --- Stage 2: Run REAL ReupAI Download + Clean + Translate + Voice + Render ---
            _set_stage(run_id, "process", "running", f"Bắt đầu xử lý 1/{len(videos)}…", 16)
            process_cfg = {
                "mode": mode,
                "voice": voice,
                "aspect_ratio": aspect_ratio,
                "blur_mode": blur_mode,
                "auto_brand_blur": auto_brand_blur,
                "gpu_boost_level": boost_level,
                "boost_gpu": boost_level > 0,
            }
            completed_items: list[dict[str, Any]] = []
            for idx, v in enumerate(videos, start=1):
                v_title = str(v.get("title") or v.get("video_id") or f"Video {idx}")
                v_cover = str(v.get("cover_path") or v.get("thumbnail") or preview_cover or "")
                v_thumb = str(v.get("thumbnail") or "")
                base_p = 16 + int(((idx - 1) / len(videos)) * 58)
                span_p = max(10, int(58 / len(videos)))
                with _RUNS_LOCK:
                    if run_id in _RUNS:
                        _RUNS[run_id]["current_video"] = {
                            "title": v_title,
                            "video_id": str(v.get("video_id") or ""),
                            "channel": str(v.get("active_channel") or v.get("channel") or "default"),
                            "cover_path": v_cover,
                            "thumbnail": v_thumb,
                            "index": idx,
                            "total": len(videos),
                            "percent": 0,
                            "message": f"Đang khởi động xử lý {v_title[:40]}…",
                        }

                def _on_v_prog(vpct: int, vmsg: str, _i=idx, _t=v_title, _b=base_p, _s=span_p):
                    overall = min(74, _b + int((max(0, min(100, vpct)) / 100.0) * _s))
                    with _RUNS_LOCK:
                        if run_id in _RUNS and isinstance(_RUNS[run_id].get("current_video"), dict):
                            _RUNS[run_id]["current_video"]["percent"] = max(0, min(100, int(vpct)))
                            _RUNS[run_id]["current_video"]["message"] = vmsg
                    _set_stage(run_id, "process", "running", f"[{_i}/{len(videos)}] {_t[:32]}: {vmsg}", overall)

                res = run_video_fn(v, process_cfg, _on_v_prog)
                if not res.get("cover_path") and v_cover:
                    res["cover_path"] = v_cover
                completed_items.append(res)
                with _RUNS_LOCK:
                    _RUNS[run_id]["processed_videos"] = list(completed_items)

            last_done = completed_items[-1]
            with _RUNS_LOCK:
                _RUNS[run_id]["video"] = last_done
            _set_stage(run_id, "process", "done", f"Đã xử lý xong {len(completed_items)}/{len(videos)} video thành phẩm!", 76)

            # --- Stage 3: Extract REAL frame Thumbnail 1280x720 from rendered output video ---
            _set_stage(run_id, "thumbnail", "running", "Đang cắt khung hình đẹp từ video thành phẩm & chèn chữ CTR…", 82)
            seo_pack = _generate_seo_for_video(str(last_done.get("title") or target_label))
            thumb_rel = ""
            thumb_data_url = ""
            thumb_tpl = config.get("thumbnail_template") if isinstance(config.get("thumbnail_template"), dict) else None
            want_thumb = True if thumb_tpl is None else bool(thumb_tpl.get("enabled", True))
            if want_thumb:
                try:
                    from services.thumbnail_generator import generate_hook_thumbnail, save_output_thumbnail_from_data_url

                    for item in completed_items:
                        item_mp4 = Path(str(item.get("output_path") or ""))
                        if not item_mp4.is_file():
                            continue
                        item_seo = seo_pack if item is last_done else _generate_seo_for_video(str(item.get("title") or target_label))
                        effective_tpl = dict(thumb_tpl) if thumb_tpl else {}
                        if not effective_tpl.get("badge") and item_seo.get("badge"):
                            effective_tpl["badge"] = item_seo["badge"]
                        ctr_hook = str(item_seo.get("line1") or item_seo.get("thumbnail_hook") or (item_seo.get("titles") or [""])[0] or "").strip()
                        sub_hook = str(item_seo.get("line2") or item_seo.get("hook_3s") or "")[:48]
                        ep_badge = str(item_seo.get("episode_badge") or "").strip()
                        data_url = generate_hook_thumbnail(
                            item_mp4,
                            ctr_hook,
                            timestamp_seconds=8.0,
                            template=effective_tpl or None,
                            sub_text=sub_hook,
                            episode_badge=ep_badge,
                        )
                        try:
                            save_output_thumbnail_from_data_url(item_mp4, data_url)
                        except Exception:
                            pass
                        if item is last_done:
                            b64_part = data_url.split(",", 1)[1] if "," in data_url else data_url
                            thumb_file = out_dir / "thumbnail.jpg"
                            thumb_file.write_bytes(base64.b64decode(b64_part))
                            thumb_data_url = data_url if data_url.startswith("data:image/") else f"data:image/jpeg;base64,{b64_part}"
                            try:
                                thumb_rel = thumb_file.resolve().relative_to(get_runtime_root().resolve()).as_posix()
                            except Exception:
                                thumb_rel = f"output/auto_pipeline/{run_id}/{thumb_file.name}"
                except Exception:
                    thumb_rel = ""
                    thumb_data_url = ""
            with _RUNS_LOCK:
                _RUNS[run_id]["thumbnail"] = (
                    {"filename": "thumbnail.jpg", "relative_path": thumb_rel, "data_url": thumb_data_url}
                    if (thumb_rel or thumb_data_url)
                    else None
                )
                if thumb_data_url and isinstance(_RUNS[run_id].get("current_video"), dict):
                    _RUNS[run_id]["current_video"]["thumbnail_data_url"] = thumb_data_url
                    _RUNS[run_id]["current_video"]["percent"] = 100
            _set_stage(
                run_id,
                "thumbnail",
                "done",
                "Đã cắt khung & tạo Thumbnail 1280×720 từ video thật" if thumb_rel else "Hoàn tất video (chưa trích được khung thumbnail)",
                88,
            )

            # --- Stage 4: SEO Pack ---
            with _RUNS_LOCK:
                _RUNS[run_id]["seo"] = seo_pack
            _set_stage(run_id, "seo", "done", f"Đã tạo {len(seo_pack.get('titles') or [])} tiêu đề CTR & bộ hashtag SEO", 94)

            # --- Stage 5: Publish manifest & notification ---
            manifest = {
                "run_id": run_id,
                "target": target_label,
                "videos": completed_items,
                "thumbnail": thumb_rel,
                "seo": seo_pack,
                "platforms": platforms,
                "schedule_time": schedule_time or "ready_now",
                "created_at": time.time(),
            }
            (out_dir / "publish_manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
            plat_str = ", ".join(p.upper() for p in platforms) if platforms else "Chỉ xuất file (không tự đăng)"
            _set_stage(
                run_id,
                "publish",
                "done",
                (f"Xong {len(completed_items)} video · Sẵn sàng đăng {plat_str}" + (f" ({schedule_time})" if schedule_time else ""))
                if platforms
                else f"Xong {len(completed_items)} video · Đã lưu thành phẩm trên máy (không tự đăng)",
                100,
            )
            with _RUNS_LOCK:
                _RUNS[run_id]["status"] = "completed"
                _RUNS[run_id]["finished_at"] = time.time()
                _save_runs_locked()
            notify_desktop(
                "ReupAI Tự động hóa 1 Chạm Hoàn Tất!",
                f"Đã xong {len(completed_items)} video từ “{target_label}” kèm Thumbnail & SEO ({plat_str}).",
            )
        except Exception as exc:
            with _RUNS_LOCK:
                run = _RUNS.get(run_id)
                if run:
                    run["status"] = "error"
                    run["error"] = str(exc)[:280]
                    run["message"] = f"Lỗi: {str(exc)[:180]}"
                    run["finished_at"] = time.time()
                    for st in run["stages"]:
                        if st["status"] == "running":
                            st["status"] = "error"
                            st["detail"] = str(exc)[:140]
                    _save_runs_locked()
            notify_desktop("ReupAI Tự động hóa gặp lỗi", f"{target_label}: {str(exc)[:140]}")

    threading.Thread(target=_worker, name=f"reupai-autopipe-{run_id}", daemon=True).start()
    return dict(run_record)


def get_auto_pipeline_run(run_id: str) -> dict[str, Any] | None:
    with _RUNS_LOCK:
        run = _RUNS.get(run_id)
        return dict(run) if run else None


def stop_auto_pipeline_run(run_id: str) -> dict[str, Any] | None:
    with _RUNS_LOCK:
        run = _RUNS.get(run_id)
        if not run:
            return None
        if run.get("status") not in {"completed", "error", "stopped"}:
            run["status"] = "stopped"
            run["message"] = "Đã dừng theo yêu cầu."
            run["finished_at"] = time.time()
            for st in run.get("stages") or []:
                if st.get("status") == "running":
                    st["status"] = "error"
                    st["detail"] = "Đã dừng"
            _save_runs_locked()
        return dict(run)


def list_auto_pipeline_runs() -> list[dict[str, Any]]:
    with _RUNS_LOCK:
        return sorted((dict(r) for r in _RUNS.values()), key=lambda x: float(x.get("created_at") or 0), reverse=True)[:20]
