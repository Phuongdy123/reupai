"""Finalize a standalone subtitle artifact without starting video rendering."""
from __future__ import annotations

import json
import os
from pathlib import Path
import re

_TIMELINE_RE = re.compile(r"\d{2,}:\d{2}:\d{2}[,.]\d{3}\s+-->\s+\d{2,}:\d{2}:\d{2}[,.]\d{3}")
_ALREADY_LABELED_RE = re.compile(r"^[^:：\n]{1,36}\s*[:：]\s*[\"'“]")


def _parse_srt_blocks(text: str) -> list[dict[str, str]]:
    cleaned = text.replace("\r\n", "\n").replace("\r", "\n").strip()
    if not cleaned:
        return []
    blocks = re.split(r"\n\s*\n", cleaned)
    parsed: list[dict[str, str]] = []
    for block in blocks:
        lines = block.splitlines()
        offset = 1 if lines and lines[0].strip().isdigit() else 0
        if len(lines) <= offset + 1 or not _TIMELINE_RE.fullmatch(lines[offset].strip()):
            raise RuntimeError("Nội dung SRT không hợp lệ; chưa thể xuất phụ đề.")
        cue_text = "\n".join(line.rstrip() for line in lines[offset + 1 :]).strip()
        if cue_text:
            parsed.append({"time": lines[offset].strip(), "text": cue_text})
    return parsed


def format_script_cue(text: str, speaker_name: str = "") -> str:
    """Format a cue into script SRT style: narration stays clean; dialogue gets `Speaker: "..."`."""
    cleaned = str(text or "").strip()
    if not cleaned:
        return ""
    speaker = re.sub(r"[\r\n\t]+", " ", str(speaker_name or "")).strip().strip(":：\"'“”")
    if not speaker or speaker.lower() in {
        "narrator", "narration", "voiceover", "none", "null", "unknown",
        "người dẫn chuyện", "dẫn chuyện", "thuyết minh", "lời dẫn",
    }:
        return cleaned
    if _ALREADY_LABELED_RE.match(cleaned):
        return cleaned
    inner = cleaned
    if len(inner) >= 2 and inner[0] == inner[-1] and inner[0] in {'"', "'", "“"}:
        inner = inner[1:-1].strip()
    elif inner.startswith("“") and inner.endswith("”") and len(inner) >= 2:
        inner = inner[1:-1].strip()
    return f'{speaker}: "{inner}"'


def _load_or_build_speaker_names(
    blocks: list[dict[str, str]],
    job_dir: Path,
    *,
    video_title: str = "",
) -> dict[str, str]:
    names_path = job_dir / "speaker_names.json"
    if names_path.is_file():
        try:
            loaded = json.loads(names_path.read_text(encoding="utf-8"))
            if isinstance(loaded, dict) and loaded:
                return {str(k): str(v or "") for k, v in loaded.items()}
        except Exception:
            pass

    roles: dict[str, str] = {}
    roles_path = job_dir / "speaker_roles.json"
    if roles_path.is_file():
        try:
            raw_roles = json.loads(roles_path.read_text(encoding="utf-8"))
            if isinstance(raw_roles, dict):
                roles = {str(k): str(v) for k, v in raw_roles.items()}
        except Exception:
            pass

    cues = [{"id": idx, "text": blk["text"]} for idx, blk in enumerate(blocks, start=1)]
    try:
        from services.translator import tag_speaker_names_for_cues
        tagged = tag_speaker_names_for_cues(cues, video_title=video_title, speaker_roles=roles)
    except Exception:
        tagged = {}

    if tagged:
        try:
            tmp = names_path.with_name(names_path.name + ".tmp")
            tmp.write_text(json.dumps(tagged, ensure_ascii=False, indent=2), encoding="utf-8")
            os.replace(tmp, names_path)
        except OSError:
            pass
    return tagged


def export_subtitle_file(
    source: Path,
    job_dir: Path,
    *,
    bilingual_source: Path | None = None,
    srt_mode: str = "bilingual",
    speaker_names: dict[str, str] | None = None,
    video_title: str = "",
    output_stem: str = "final_sub",
) -> Path:
    mode = str(srt_mode or "bilingual").strip().lower()
    src_text = source.read_text(encoding="utf-8-sig") if source.is_file() else ""
    src_blocks = _parse_srt_blocks(src_text) if src_text.strip() else []

    orig_blocks: list[dict[str, str]] = []
    if bilingual_source and bilingual_source.is_file():
        orig_raw = bilingual_source.read_text(encoding="utf-8-sig")
        if orig_raw.strip():
            try:
                orig_blocks = _parse_srt_blocks(orig_raw)
            except RuntimeError:
                orig_blocks = []

    resolved_speakers: dict[str, str] = {}
    if mode in {"script", "bilingual_script"} and src_blocks:
        if isinstance(speaker_names, dict):
            resolved_speakers = {str(k): str(v or "") for k, v in speaker_names.items()}
        else:
            resolved_speakers = _load_or_build_speaker_names(src_blocks, job_dir, video_title=video_title)

    if mode == "source" and orig_blocks:
        final_blocks = orig_blocks
    elif mode == "script" and src_blocks:
        final_blocks = []
        for idx, blk in enumerate(src_blocks, start=1):
            sp_name = resolved_speakers.get(str(idx), "")
            final_blocks.append({"time": blk["time"], "text": format_script_cue(blk["text"], sp_name)})
    elif mode == "bilingual_script" and src_blocks:
        final_blocks = []
        for idx, blk in enumerate(src_blocks, start=1):
            sp_name = resolved_speakers.get(str(idx), "")
            vi_formatted = format_script_cue(blk["text"], sp_name)
            orig_line = orig_blocks[idx - 1]["text"] if (idx - 1) < len(orig_blocks) else ""
            if orig_line and orig_line != blk["text"]:
                combined = f"{orig_line}\n{vi_formatted}"
            else:
                combined = vi_formatted
            final_blocks.append({"time": blk["time"], "text": combined})
    elif mode == "bilingual" and src_blocks and orig_blocks:
        final_blocks = []
        for idx, blk in enumerate(src_blocks):
            orig_line = orig_blocks[idx]["text"] if idx < len(orig_blocks) else ""
            if orig_line and orig_line != blk["text"]:
                combined = f"{orig_line}\n{blk['text']}"
            else:
                combined = blk["text"]
            final_blocks.append({"time": blk["time"], "text": combined})
    elif src_blocks:
        final_blocks = src_blocks
    elif orig_blocks:
        final_blocks = orig_blocks
    else:
        raise RuntimeError("Chưa nhận diện được phụ đề để xuất SRT. Hãy kiểm tra nguồn phụ đề hoặc vùng nhận diện.")

    srt_lines: list[str] = []
    for idx, blk in enumerate(final_blocks, start=1):
        srt_lines.append(f"{idx}\r\n{blk['time']}\r\n{blk['text'].replace(chr(10), chr(13) + chr(10))}\r\n")
    out_content = "\r\n".join(srt_lines).rstrip() + "\r\n"

    stem = re.sub(r"[^A-Za-z0-9_-]+", "_", str(output_stem or "final_sub")).strip("_") or "final_sub"
    destination = job_dir / f"{stem}.srt"
    temporary = destination.with_suffix(".srt.tmp")
    # UTF-8 with BOM + CRLF so Windows Notepad, CapCut, Premiere, and VLC open Vietnamese + Chinese cleanly.
    temporary.write_text(out_content, encoding="utf-8-sig")
    temporary.replace(destination)

    # Also write a .txt copy so Windows Notepad opens it directly on double-click
    txt_dest = job_dir / f"{stem}.txt"
    txt_tmp = txt_dest.with_suffix(".txt.tmp")
    txt_tmp.write_text(out_content, encoding="utf-8-sig")
    txt_tmp.replace(txt_dest)

    return destination
