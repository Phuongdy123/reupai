from __future__ import annotations

import math
import re
from typing import Any

TARGET_SYLLABLES_PER_SEC_VI = 4.2

LAUGHTER_OR_EXCLAMATION_CHARS = frozenset("哈嘻嘿呵呜哇啊哦诶嗯")

COMMON_ASCII_ABBREVIATIONS = frozenset({
    "OK",
    "APP",
    "VIP",
    "PK",
    "CEO",
    "BGM",
    "MV",
    "TV",
    "KTV",
    "DJ",
    "AI",
    "3D",
    "2D",
})

INCOMPLETE_CLAUSE_TAIL_PARTICLES: tuple[str, ...] = (
    # Check 2-char markers before 1-char markers
    "这么",
    "那么",
    "怎么",
    "如果",
    "因为",
    "所以",
    "虽然",
    "但是",
    "不过",
    "然后",
    "而且",
    "的",
    "得",
    "地",
    "了",
    "着",
    "过",
    "把",
    "被",
    "给",
    "让",
    "使",
    "将",
    "在",
    "向",
    "往",
    "对",
    "和",
    "跟",
    "与",
    "或",
    "而",
    "但",
    "却",
    "就",
    "才",
    "都",
    "也",
    "还",
    "很",
    "太",
    "更",
    "最",
    "挺",
)

_TERMINAL_PUNCT_CHARS = frozenset("。！？.!?…")
_SENTENCE_FINAL_MODAL_CHARS = frozenset("吗呢吧啊啦嘛呗呀哇")
_STANDALONE_COMPLETE_SHORT_CUES = frozenset({
    "好的",
    "是的",
    "对的",
    "算了",
    "好了",
    "行了",
    "罢了",
})

_HANZI_RE = re.compile(r"[\u4e00-\u9fff]")
_CJK_CHAR_RE = re.compile(r"[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]")
_CJK_OR_ALNUM_RE = re.compile(r"[A-Za-z0-9\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]")
_WORD_OR_CHAR_RE = re.compile(r"[A-Za-z0-9\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\u00c0-\u024f\u1e00-\u1eff]")
_ASCII_WORD_RE = re.compile(r"[A-Za-z]+")

_REPEATED_1CHAR_CJK_RE = re.compile(r"^([\u4e00-\u9fff])\1{3,}$")
_REPEATED_2CHAR_CJK_RE = re.compile(r"^([\u4e00-\u9fff]{2})\1{2,}$")
_BRACKETED_CUE_RE = re.compile(r"^([\[\(（【])\s*([^\]\)）】]{1,40})\s*([\]\)）】])$")
_SFX_INNER_EXACT_RE = re.compile(
    r"(?:(?:sfx|bgm)\s*[:\-]\s*)?"
    r"(?:"
    r"music|background\s+music|bgm|sfx|sound(?:\s+effects?)?|audio|noise|"
    r"applause|laugh(?:ter|ing)?|chuckle|sigh|gasp|cry|crying|sob(?:bing)?|"
    r"cough|groan|scream|cheer(?:ing)?|bell|ring(?:ing)?|thud|bang|boom|crash|beep|silence|pause|"
    r"nhạc(?:\s+nền)?|âm\s+nhạc|âm\s+thanh|"
    r"tiếng\s+(?:động|bước\s+chân|chuông|gõ\s+cửa|nổ|súng|mưa|gió|xe|kêu)|"
    r"(?:tiếng\s+)?(?:cười|khóc|thở\s+dài|vỗ\s+tay)(?:\s+(?:nhẹ|lớn|nhỏ|thầm|khẽ|to|khúc\s+khích|nức\s+nở|phá\s+lên))?|"
    r"rên\s+rỉ|ho|la\s+hét|im\s+lặng|tạm\s+dừng|"
    r"音乐|背景音乐|音效|掌声|笑声|笑|轻笑|大笑|叹气|哭|哭声|鼓掌|背景音|环境音|杂音|尖叫|咳嗽|敲门声|脚步声|铃声|沉默|静音"
    r")",
    re.IGNORECASE,
)

_MIXED_LEFT_RE = re.compile(r"([A-Za-z]{2,})(?=[\u4e00-\u9fff])")
_MIXED_RIGHT_RE = re.compile(r"(?<=[\u4e00-\u9fff])([A-Za-z]{2,})")

_CLOCK_OR_SCHEDULE_CONTEXT_RE = re.compile(
    r"(?:几点|点钟|点半|小时|分钟|秒钟|早上|上午|中午|下午|晚上|凌晨|半夜|"
    r"明天|今天|昨天|后天|时间|迟到|出发|集合|约好|预约|日程|闹钟|开会|下班|上班|"
    r"营业|关门|开门|块钱|多少钱|几块|价格|\d+:\d+)"
)

_BROKEN_PARTICLE_CLUSTER_RE = re.compile(r"(?:的{2,}|地{2,}|的[得地]|得的|地[的得]|着的了)")
_STRAY_INITIAL_PARTICLE_RE = re.compile(r"^(?:的|地(?![方下球铁图位区面步震狱])|得(?![到以分罪知意力]))")
_ADVERB_PRONOUN_COLLISION_RE = re.compile(r"^(?:一共|总共|统共|合计)[你我他她您]")
_UNPUNCTUATED_RUNON_RE = re.compile(r"[\u4e00-\u9fff]{1,6}[吃喝拿来去说看]点(?:都|就|全)是[\u4e00-\u9fff]")
_CONTRASTING_NEW_CLAUSE_RE = re.compile(r"^(?:[你我他她它咱]却|可是|但是|不过|然而|结果|谁知道)")

_SRT_TS_RE = re.compile(r"^(\d{1,3}):(\d{2}):(\d{2})[,.](\d{3})$")

_VI_STUTTER_M_RE = re.compile(
    r"\b(tôi|anh|em|cậu|bạn|tao|mình|hắn|nó|cô ấy|anh ấy|ông ấy|bà ấy|chúng tôi|chúng ta)"
    r"\s+mới\s+(khó khăn lắm|vất vả lắm|chật vật lắm|gian nan lắm|khổ sở lắm)\s+mới\b",
    flags=re.IGNORECASE,
)
_VI_DUP_PARTICLE_RE = re.compile(
    r"\b(tôi|anh|em|cậu|bạn|mình|nó|hắn|mới|đã|sẽ|đang|là|của|thì|mà|và|hay|hoặc|nếu|vì|nên|"
    r"nhưng|rất|quá|cũng|đều|lại|vẫn|bị|được|cho|với|tại|ở|trong|ngoài|trên|dưới)\s+\1\b",
    flags=re.IGNORECASE,
)


def _parse_timestamp_seconds(value: Any) -> float | None:
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        fval = float(value)
        return fval if math.isfinite(fval) and fval >= 0.0 else None
    if isinstance(value, str):
        raw = value.strip()
        if not raw:
            return None
        match = _SRT_TS_RE.match(raw)
        if match:
            h, m, s, ms = (int(part) for part in match.groups())
            if m < 60 and s < 60:
                return h * 3600.0 + m * 60.0 + s + ms / 1000.0
            return None
        try:
            fval = float(raw)
            return fval if math.isfinite(fval) and fval >= 0.0 else None
        except ValueError:
            return None
    return None


def _clean_cjk_chars(text: str) -> str:
    return "".join(_CJK_CHAR_RE.findall(str(text or "")))


def _is_cjk_cue(text: str) -> bool:
    raw = str(text or "").strip()
    if not raw or is_non_speech_sfx_cue(raw):
        return False
    cjk_count = len(_CJK_CHAR_RE.findall(raw))
    if cjk_count == 0:
        return False
    ascii_words = _ASCII_WORD_RE.findall(raw)
    ascii_letters = sum(len(w) for w in ascii_words)
    # Mixed-script Chinese ASR glitch like "Number白菜" still counts as a CJK cue.
    if cjk_count >= 2 and (len(ascii_words) <= 1 or cjk_count >= ascii_letters):
        return True
    return cjk_count >= ascii_letters


def _ends_with_terminal_punct(text: str) -> bool:
    stripped = str(text or "").strip()
    return bool(stripped) and stripped[-1] in _TERMINAL_PUNCT_CHARS


def _ends_with_utterance_boundary(text: str) -> bool:
    stripped = str(text or "").strip()
    if not stripped:
        return False
    if stripped[-1] in _TERMINAL_PUNCT_CHARS:
        return True
    body = stripped.rstrip(" \t\r\n，,、；;：:~—-")
    return bool(body) and body[-1] in _SENTENCE_FINAL_MODAL_CHARS


def _join_group_texts(parts: list[str]) -> str:
    joined = ""
    for part in parts:
        piece = str(part or "").strip()
        if not piece:
            continue
        if not joined:
            joined = piece
            continue
        if joined[-1].isascii() and joined[-1].isalnum() and piece[0].isascii() and piece[0].isalnum():
            joined += " " + piece
        else:
            joined += piece
    return joined


def is_non_speech_sfx_cue(text: str) -> bool:
    """Return True for non-speech SFX, beat loops, music notes, and symbol-only lines."""
    raw = str(text or "").strip()
    if not raw:
        return False
    if "♪" in raw or "♫" in raw:
        return True

    bracket_match = _BRACKETED_CUE_RE.match(raw)
    if bracket_match:
        left_b, inner, _ = bracket_match.groups()
        if left_b in {"[", "【"}:
            return True
        if not _WORD_OR_CHAR_RE.search(inner):
            return True
        inner_clean = re.sub(r"^[\s.,!?~。，！？、…—\-:：♪♫]+|[\s.,!?~。，！？、…—\-:：♪♫]+$", "", inner)
        inner_clean = re.sub(r"\s+", " ", inner_clean).strip()
        if inner_clean and _SFX_INNER_EXACT_RE.fullmatch(inner_clean):
            return True

    if not _WORD_OR_CHAR_RE.search(raw):
        return True

    compact = re.sub(r"[\s.,!?~。，！？、…—\-]+", "", raw)
    if not compact:
        return True

    rep1 = _REPEATED_1CHAR_CJK_RE.match(compact)
    if rep1:
        return rep1.group(1) not in LAUGHTER_OR_EXCLAMATION_CHARS

    rep2 = _REPEATED_2CHAR_CJK_RE.match(compact)
    if rep2:
        pair = rep2.group(1)
        return not all(ch in LAUGHTER_OR_EXCLAMATION_CHARS for ch in pair)

    return False


def detect_asr_suspect_signals(
    cue: dict,
    prev_cue: dict | None = None,
    next_cue: dict | None = None,
) -> list[str]:
    """Emit general structural ASR suspect signals for a subtitle cue."""
    text = str((cue or {}).get("text") or "").strip()
    if not text or is_non_speech_sfx_cue(text):
        return []

    signals: list[str] = []

    # 1. Mixed-script Whisper glitch (e.g. Latin word glued to CJK)
    mixed_tokens = _MIXED_LEFT_RE.findall(text) + _MIXED_RIGHT_RE.findall(text)
    if any(tok.upper() not in COMMON_ASCII_ABBREVIATIONS for tok in mixed_tokens):
        signals.append("mixed_script_artifact")

    # 2. Numeric homophone candidate inside non-schedule CJK dialogue
    prev_text = str((prev_cue or {}).get("text") or "").strip()
    next_text = str((next_cue or {}).get("text") or "").strip()
    cue_has_cjk = bool(_CJK_CHAR_RE.search(text))
    in_cjk_dialogue = cue_has_cjk or bool(_CJK_CHAR_RE.search(prev_text)) or bool(_CJK_CHAR_RE.search(next_text))
    compact = re.sub(r"[\s.,!?~。，！？、…]+", "", text)
    if (
        in_cjk_dialogue
        and compact
        and len(compact) <= 6
        and re.search(r"\d", compact)
        and (cue_has_cjk or bool(_CJK_CHAR_RE.search(prev_text)) or bool(_CJK_CHAR_RE.search(next_text)))
    ):
        neighbors_are_schedule = bool(
            _CLOCK_OR_SCHEDULE_CONTEXT_RE.search(prev_text)
            or _CLOCK_OR_SCHEDULE_CONTEXT_RE.search(next_text)
        )
        if not neighbors_are_schedule:
            signals.append("numeric_homophone_candidate")

    # 3. Abnormal duration span when valid timestamps are present
    start_sec = _parse_timestamp_seconds((cue or {}).get("start"))
    end_sec = _parse_timestamp_seconds((cue or {}).get("end"))
    if start_sec is not None and end_sec is not None and end_sec >= start_sec:
        duration_sec = end_sec - start_sec
        alnum_or_cjk_len = len(_CJK_OR_ALNUM_RE.findall(text))
        if duration_sec >= 8.0 and 1 <= alnum_or_cjk_len <= 10:
            signals.append("abnormal_duration_span")

    # 4 & 5. CJK-gated structural continuation & syntax checks
    has_hanzi = bool(_HANZI_RE.search(text))
    is_cjk = _is_cjk_cue(text)
    if is_cjk and has_hanzi:
        # 4. Incomplete clause tail
        if not _ends_with_terminal_punct(text):
            body = text.rstrip(" \t\r\n，,、；;：:~—-")
            cjk_body_len = len(_clean_cjk_chars(body))
            if (
                cjk_body_len >= 2
                and body not in _STANDALONE_COMPLETE_SHORT_CUES
                and any(body.endswith(marker) for marker in INCOMPLETE_CLAUSE_TAIL_PARTICLES)
            ):
                signals.append("incomplete_clause_tail")

        # 5. Broken syntax candidate
        compact_cjk = re.sub(r"[\s。！？.!?…]+", "", text)
        has_internal_pause = bool(re.search(r"[，,、；;]", text))
        if (
            _BROKEN_PARTICLE_CLUSTER_RE.search(compact_cjk)
            or (len(_clean_cjk_chars(compact_cjk)) >= 2 and _STRAY_INITIAL_PARTICLE_RE.search(compact_cjk))
            or _ADVERB_PRONOUN_COLLISION_RE.search(compact_cjk)
            or (not has_internal_pause and _UNPUNCTUATED_RUNON_RE.search(compact_cjk))
        ):
            signals.append("broken_syntax_candidate")

    return signals


def analyze_and_group_cues(subtitles: list[dict], target_language: str = "vi") -> list[dict]:
    """Analyze cues for SFX, ASR signals, duration budget, and CJK split-sentence groups."""
    if not subtitles:
        return []

    eff_target = str(target_language or "vi").strip().lower() or "vi"
    rate = TARGET_SYLLABLES_PER_SEC_VI if eff_target == "vi" else TARGET_SYLLABLES_PER_SEC_VI

    enriched: list[dict] = []
    parsed_times: list[tuple[float | None, float | None]] = []
    cjk_flags: list[bool] = []

    n = len(subtitles)
    for idx, raw_cue in enumerate(subtitles):
        cue = dict(raw_cue)
        text = str(cue.get("text") or "").strip()
        prev_cue = subtitles[idx - 1] if idx > 0 else None
        next_cue = subtitles[idx + 1] if idx + 1 < n else None

        start_sec = _parse_timestamp_seconds(cue.get("start"))
        end_sec = _parse_timestamp_seconds(cue.get("end"))
        parsed_times.append((start_sec, end_sec))

        if start_sec is not None and end_sec is not None and end_sec >= start_sec:
            duration_sec: float | None = round(max(0.0, end_sec - start_sec), 3)
            target_syllables: int | None = max(2, round(duration_sec * rate))
        else:
            duration_sec = None
            target_syllables = None

        sfx = is_non_speech_sfx_cue(text)
        signals = [] if sfx else detect_asr_suspect_signals(cue, prev_cue, next_cue)
        is_cjk = (not sfx) and _is_cjk_cue(text)
        cjk_flags.append(is_cjk)

        cue["is_sfx"] = sfx
        cue["asr_signals"] = signals
        cue["duration_sec"] = duration_sec
        cue["target_syllables"] = target_syllables
        enriched.append(cue)

    group_id = 0
    i = 0
    while i < n:
        group_id += 1
        group_indices = [i]
        while len(group_indices) < 4 and (group_indices[-1] + 1) < n:
            k = group_indices[-1]
            nxt = k + 1
            if not cjk_flags[k] or not cjk_flags[nxt]:
                break

            k_text = str(enriched[k].get("text") or "").strip()
            nxt_text = str(enriched[nxt].get("text") or "").strip()

            k_end = parsed_times[k][1]
            nxt_start = parsed_times[nxt][0]
            if k_end is not None and nxt_start is not None:
                raw_gap = nxt_start - k_end
                gap_sec: float | None = raw_gap if raw_gap >= -0.5 else None
            else:
                gap_sec = None

            has_incomplete_tail = "incomplete_clause_tail" in enriched[k]["asr_signals"]
            short_contiguous_split = (
                gap_sec is not None
                and gap_sec <= 0.35
                and not _ends_with_utterance_boundary(k_text)
                and "abnormal_duration_span" not in enriched[k]["asr_signals"]
                and (enriched[k]["duration_sec"] is None or enriched[k]["duration_sec"] < 5.0)
                and not _CONTRASTING_NEW_CLAUSE_RE.match(nxt_text)
                and len(_clean_cjk_chars(k_text)) <= 7
                and len(_clean_cjk_chars(nxt_text)) <= 6
            )
            if has_incomplete_tail or short_contiguous_split:
                group_indices.append(nxt)
            else:
                break

        if len(group_indices) == 1:
            idx0 = group_indices[0]
            enriched[idx0]["group_id"] = group_id
            enriched[idx0]["group_role"] = "solo"
            enriched[idx0]["full_utterance"] = str(enriched[idx0].get("text") or "").strip()
        else:
            full_utt = _join_group_texts([str(enriched[idx].get("text") or "").strip() for idx in group_indices])
            last_pos = len(group_indices) - 1
            for pos, idx in enumerate(group_indices):
                enriched[idx]["group_id"] = group_id
                if pos == 0:
                    enriched[idx]["group_role"] = "start"
                elif pos == last_pos:
                    enriched[idx]["group_role"] = "end"
                else:
                    enriched[idx]["group_role"] = "cont"
                enriched[idx]["full_utterance"] = full_utt

        i = group_indices[-1] + 1

    return enriched


def slice_batches_preserving_groups(items: list[dict], batch_size: int) -> list[list[dict]]:
    """Slice items into batches near batch_size without splitting any group_id across slices."""
    if not items:
        return []
    limit = max(1, int(batch_size))

    units: list[list[dict]] = []
    i = 0
    n = len(items)
    while i < n:
        gid = items[i].get("group_id")
        if gid is None:
            units.append([items[i]])
            i += 1
            continue
        j = i + 1
        while j < n and items[j].get("group_id") == gid:
            j += 1
        units.append(list(items[i:j]))
        i = j

    batches: list[list[dict]] = []
    current: list[dict] = []
    for unit in units:
        if current and (len(current) + len(unit) > limit):
            batches.append(current)
            current = list(unit)
        else:
            current.extend(unit)
    if current:
        batches.append(current)
    return batches


def _get_entry_text_key(entry: dict) -> str:
    return "translated_text" if "translated_text" in entry else "text"


def _strip_vietnamese_stutters(text: str) -> str:
    cleaned = _VI_STUTTER_M_RE.sub(r"\1 \2 mới", text)
    cleaned = _VI_DUP_PARTICLE_RE.sub(r"\1", cleaned)
    cleaned = re.sub(r"[ \t]{2,}", " ", cleaned).strip()
    return cleaned


def _should_keep_capitalized(tokens: list[str]) -> bool:
    if not tokens:
        return True
    first_raw = tokens[0]
    first_core = first_raw.strip(".,!?;:\"'()[]«»“”‘’")
    if not first_core:
        return True
    # Preserve exact acronyms (VIP, BGM, AI) and English pronoun "I"
    if len(first_core) >= 2 and first_core.isupper():
        return True
    if first_core in {"I", "I'm", "I've", "I'll", "I'd"}:
        return True
    # Preserve likely multi-word proper names (e.g. "Tiêu Viêm", "Việt Nam")
    if len(tokens) >= 2:
        second_core = tokens[1].strip(".,!?;:\"'()[]«»“”‘’")
        if (
            first_core[0].isupper()
            and second_core
            and second_core[0].isupper()
            and not first_core.isupper()
        ):
            return True
    return False


def _lowercase_leading_char(text: str) -> str:
    tokens = text.split()
    if not tokens or _should_keep_capitalized(tokens):
        return text
    for idx, ch in enumerate(text):
        if ch.isalpha():
            if ch.isupper():
                return text[:idx] + ch.lower() + text[idx + 1:]
            return text
    return text


def polish_split_group_continuity(entries: list[dict]) -> int:
    """Clean split-sentence boundaries and Vietnamese stutters in translated entries."""
    if not entries:
        return 0

    original_texts = [str(entry.get(_get_entry_text_key(entry)) or "") for entry in entries]

    # 1. Per-entry deterministic Vietnamese stutter cleanup
    for entry in entries:
        if entry.get("is_sfx"):
            continue
        key = _get_entry_text_key(entry)
        raw = str(entry.get(key) or "").strip()
        if raw:
            entry[key] = _strip_vietnamese_stutters(raw)

    # 2. Adjacent split-group boundary continuity cleanup
    for idx in range(len(entries) - 1):
        cur_entry = entries[idx]
        nxt_entry = entries[idx + 1]
        if cur_entry.get("is_sfx") or nxt_entry.get("is_sfx"):
            continue

        cur_gid = cur_entry.get("group_id")
        nxt_gid = nxt_entry.get("group_id")
        if cur_gid is None or cur_gid != nxt_gid:
            continue
        if cur_entry.get("group_role") not in {"start", "cont"}:
            continue
        if nxt_entry.get("group_role") not in {"cont", "end"}:
            continue

        cur_key = _get_entry_text_key(cur_entry)
        nxt_key = _get_entry_text_key(nxt_entry)
        cur = str(cur_entry.get(cur_key) or "").strip()
        nxt = str(nxt_entry.get(nxt_key) or "").strip()
        if not cur or not nxt:
            continue

        # a. Strip erroneous terminal .?!… from non-final fragment
        cur = re.sub(r"[.?!…]+\s*$", "", cur).strip()

        # b. Remove 1-4 overlapping boundary words (case-insensitive)
        cur_core = cur.rstrip(" ,;:-—").strip()
        nxt_core = nxt.lstrip(" ,;:-—").strip()
        cur_words = cur_core.split()
        nxt_words = nxt_core.split()
        if cur_words and nxt_words:
            max_overlap = min(4, len(cur_words), len(nxt_words))
            for overlap_len in range(max_overlap, 0, -1):
                tail_norm = [w.strip(".,!?;:\"'()").casefold() for w in cur_words[-overlap_len:]]
                head_norm = [w.strip(".,!?;:\"'()").casefold() for w in nxt_words[:overlap_len]]
                if tail_norm == head_norm and all(tail_norm):
                    if len(nxt_words) > overlap_len:
                        nxt = " ".join(nxt_words[overlap_len:]).lstrip(" ,;:-—").strip()
                    elif len(cur_words) > overlap_len:
                        cur = " ".join(cur_words[:-overlap_len]).rstrip(" ,;:-—").strip()
                    break

        # c. Lowercase erroneously capitalized continuation start when cur ends mid-clause
        if cur and not _ends_with_terminal_punct(cur):
            nxt = _lowercase_leading_char(nxt)

        cur_entry[cur_key] = cur
        nxt_entry[nxt_key] = nxt

    modified = 0
    for idx, entry in enumerate(entries):
        key = _get_entry_text_key(entry)
        if str(entry.get(key) or "") != original_texts[idx]:
            modified += 1
    return modified


__all__ = [
    "COMMON_ASCII_ABBREVIATIONS",
    "INCOMPLETE_CLAUSE_TAIL_PARTICLES",
    "LAUGHTER_OR_EXCLAMATION_CHARS",
    "TARGET_SYLLABLES_PER_SEC_VI",
    "analyze_and_group_cues",
    "detect_asr_suspect_signals",
    "is_non_speech_sfx_cue",
    "polish_split_group_continuity",
    "slice_batches_preserving_groups",
]
