"""Finalize a standalone subtitle artifact without starting video rendering."""
from __future__ import annotations

from pathlib import Path
import re

_TIMELINE_RE = re.compile(r"\d{2,}:\d{2}:\d{2}[,.]\d{3}\s+-->\s+\d{2,}:\d{2}:\d{2}[,.]\d{3}")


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


def export_subtitle_file(
    source: Path,
    job_dir: Path,
    *,
    bilingual_source: Path | None = None,
    srt_mode: str = "bilingual",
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

    if mode == "source" and orig_blocks:
        final_blocks = orig_blocks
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

    destination = job_dir / "final_sub.srt"
    temporary = destination.with_suffix(".srt.tmp")
    # UTF-8 with BOM + CRLF so Windows Notepad, CapCut, Premiere, and VLC open Vietnamese + Chinese cleanly.
    temporary.write_text(out_content, encoding="utf-8-sig")
    temporary.replace(destination)

    # Also write a plain-text (.txt) file (clean readable lines, opens directly in Notepad on double-click)
    txt_blocks = [blk["text"].replace("\n", "\r\n") for blk in final_blocks]
    txt_content = "\r\n\r\n".join(txt_blocks).rstrip() + "\r\n"
    txt_dest = job_dir / "final_sub.txt"
    txt_tmp = txt_dest.with_suffix(".txt.tmp")
    txt_tmp.write_text(txt_content, encoding="utf-8-sig")
    txt_tmp.replace(txt_dest)

    return destination
