import gc
import hashlib
from pathlib import Path
import json
import os
import shutil
import re
import threading
import time

from dotenv import dotenv_values, load_dotenv
from google import genai
from runtime_paths import get_config_dir
from google.genai import types
import requests
from services.gemini_oauth import (
    authorized_request,
    get_credentials,
    get_project_id,
    status as google_oauth_status,
)
try:
    from services import dubbing_context
except ImportError:
    from app.services import dubbing_context


# =========================================================
# CONFIG
# =========================================================

# The packaged Local Engine stores user configuration outside the install folder.
# Load it explicitly because pipeline child processes do not inherit the desktop
# process environment on every Windows launch.
def _engine_env_candidates() -> list[Path]:
    """Return local-only config locations in order of preference.

    A frozen pipeline child may lose its inherited ``REUP_ENGINE_CONFIG_PATH``
    even though the desktop Engine is running.  The LocalAppData fallback is
    therefore explicit instead of relying only on its parent environment.
    """

    candidates = [
        Path(os.getenv("REUP_ENGINE_CONFIG_PATH", "").strip())
        if os.getenv("REUP_ENGINE_CONFIG_PATH", "").strip()
        else None,
        get_config_dir() / "engine.env",
    ]
    local_app_data = os.getenv("LOCALAPPDATA", "").strip()
    if local_app_data:
        candidates.append(Path(local_app_data) / "ReupAI" / "config" / "engine.env")

    unique: list[Path] = []
    for candidate in candidates:
        if candidate and candidate not in unique:
            unique.append(candidate)
    return unique


ENGINE_ENV_PATH = get_config_dir() / "engine.env"
engine_api_key = ""
for candidate in _engine_env_candidates():
    engine_values = dotenv_values(candidate)
    candidate_key = (engine_values.get("GEMINI_API_KEY") or "").strip()
    if candidate_key:
        ENGINE_ENV_PATH = candidate
        engine_api_key = candidate_key
        os.environ["REUP_ENGINE_CONFIG_PATH"] = str(candidate.resolve())
        os.environ["GEMINI_API_KEY"] = candidate_key
        break

load_dotenv(ENGINE_ENV_PATH, override=True)

# Preserve the existing development workflow where the project .env is used.
if not os.getenv("GEMINI_API_KEY"):
    load_dotenv(Path(__file__).resolve().parents[2] / ".env", override=False)

API_KEY = os.getenv("GEMINI_API_KEY")
SOURCE_LANGUAGE = "auto"
TARGET_LANGUAGE = "vi"
TRANSLATION_TONE = "faithful"
GLOSSARY_TEXT = ""
DUBBING_LENGTH_SYNC = False
STORY_BRIEF = ""
LAST_STORY_BRIEF = ""
DETECTED_GENRE = ""
LAST_DETECTED_GENRE = ""
VIDEO_TITLE = ""
PROGRESS_CALLBACK = None
OAUTH_CREDENTIALS = get_credentials() if not API_KEY else None

TONE_PRESET_PROMPTS = {
    "faithful": "CHẾ ĐỘ SÁT NGHĨA CHUẨN 100% (TỰ NHIÊN NHƯ LỜI THOẠI NGƯỜI VIỆT BẢN XỨ, KHÔNG DỊCH TỪNG CHỮ KIỂU MÁY): Dịch trung thực, chính xác tuyệt đối ý nghĩa ngữ cảnh của câu gốc bằng khẩu ngữ tiếng Việt tự nhiên, trôi chảy, thuận miệng khi lồng tiếng. TUYỆT ĐỐI KHÔNG phóng tác, KHÔNG thêm bớt chi tiết không có trong mạch thoại; tự suy luận sửa lỗi nghe nhầm đồng âm/lẫn chữ của Whisper trước khi dịch.",
    "auto": "Tự nhận diện theo tiêu đề/ngữ cảnh video, ưu tiên bám sát nghĩa gốc và dùng văn phong tiếng Việt tự nhiên.",
    "comedy": "VĂN PHONG HÀI HƯỚC / MEME / KÝ TÚC XÁ: Dùng khẩu ngữ đời thường, tự nhiên, dí dỏm ('mày/tao', 'ông/tôi') nhưng vẫn bám sát ý gốc.",
    "drama": "VĂN PHONG TỔNG TÀI / NGÔN TÌNH / KỊCH TÍNH: Dùng đại từ đúng ngôi thứ ('anh/em', 'tổng giám đốc', 'cô', 'tôi'), câu thoại gãy gọn, giàu cảm xúc.",
    "xianxia": "VĂN PHONG TIÊN HIỆP / CỔ TRANG / HUYỀN HUYỄN: Dùng từ Hán Việt chuẩn ('sư huynh', 'tiền bối', 'công tử', 'tại hạ', 'bản tọa'), giữ khí chất cổ phong.",
    "review": "VĂN PHONG REVIEW PHIM / THUYẾT MINH: Mạch lạc, rõ ràng, sát nội dung, dễ nghe khi đọc giọng AI tốc độ nhanh.",
}

BUILTIN_VI_NATURAL_GLOSSARY = (
    "火鸡面=mì cay | 外卖=đồ ăn ship/đồ ăn đặt | 宿舍=ký túc xá | 室友=bạn cùng phòng | "
    "大排档=quán nhậu vỉa hè | 奶茶=trà sữa | 社死=quê độ/đội quần | 离谱=vô lý hết sức | "
    "破防=tức điên/vỡ trận | 救大命=trời ơi cứu mạng | 霸总=tổng tài | "
    "白菜=cải thảo | 包菜/卷心菜=bắp cải | 生瓜蛋/生瓜蛋子=dưa non/dưa sống | "
    "吸铁石=nam châm | 太客气了=khách sáo quá rồi/chu đáo quá rồi"
)

GENRE_DOMAIN_PROFILES: dict[str, dict] = {
    "xianxia": {
        "label": "Tu tiên · Tiên hiệp · Huyền huyễn",
        "strong_keywords": (
            "修仙", "修真", "师尊", "宗门", "宗主", "筑基", "金丹", "元婴", "化神",
            "渡劫", "飞升", "灵气", "灵石", "丹药", "功法", "秘境", "道友", "法宝",
            "魔尊", "妖兽", "修为", "闭关", "老祖", "圣子", "圣女", "剑气", "机缘",
        ),
        "keywords": (
            "师父", "师兄", "师姐", "师弟", "师妹", "小弟", "弟子", "长老", "境界",
            "突破", "前辈", "晚辈", "仙人", "飞剑", "灵根", "宗派", "炼丹", "历练",
            "仙界", "魔界", "天劫", "护法", "师叔", "师伯", "仙子",
        ),
        "vocabulary": (
            "师父/师尊=sư phụ/sư tôn | 师兄=sư huynh | 师姐=sư tỷ | 师弟/小弟=sư đệ/tiểu đệ | "
            "师妹=sư muội | 弟子=đệ tử | 宗门=tông môn | 宗主=tông chủ | 长老=trưởng lão | "
            "机缘=cơ duyên | 秘境=bí cảnh | 功法=công pháp | 丹药=đan dược | 灵气=linh khí | "
            "灵石=linh thạch | 修为=tu vi | 境界=cảnh giới | 筑基=Trúc Cơ | 金丹=Kim Đan | "
            "元婴=Nguyên Anh | 化神=Hóa Thần | 渡劫=độ kiếp | 飞升=phi thăng | 道友=đạo hữu | "
            "老祖=lão tổ | 闭关=bế quan | 突破=đột phá | 法宝=pháp bảo | 前辈=tiền bối | "
            "晚辈/在下=vãn bối/tại hạ | 灵根=linh căn | 历练=lịch luyện"
        ),
        "style_note": "Dùng chuẩn hệ xưng hô & thuật ngữ tu tiên Hán Việt (sư phụ/thầy, sư huynh, sư tỷ, tiểu đệ, sư muội, cơ duyên, đệ tử, tông môn, tiền bối, đạo hữu) nhưng vẫn dịch sát nghĩa gốc từng vế.",
    },
    "drama": {
        "label": "Tổng tài · Hào môn · Ngôn tình đô thị",
        "strong_keywords": (
            "霸总", "总裁", "豪门", "白月光", "未婚夫", "未婚妻", "董事会", "继承人", "首富",
        ),
        "keywords": (
            "夫人", "少爷", "小姐", "集团", "离婚", "婚约", "替身", "秘书", "千金",
            "公司", "总裁办", "合约", "订婚", "管家", "少奶奶",
        ),
        "vocabulary": (
            "总裁=tổng giám đốc/tổng tài | 夫人=phu nhân | 少爷=thiếu gia | 小姐=tiểu thư | "
            "集团=tập đoàn | 白月光=bạch nguyệt quang | 替身=người thế thân | 未婚夫=vị hôn phu | "
            "未婚妻=vị hôn thê | 秘书=thư ký | 千金=thiên kim | 首富=người giàu nhất | 少奶奶=thiếu phu nhân"
        ),
        "style_note": "Dùng xưng hô chuẩn phim tổng tài/đô thị (tổng giám đốc, phu nhân, thiếu gia, tiểu thư, anh/em, tôi/cô), giữ sát nghĩa gốc.",
    },
    "system_reborn": {
        "label": "Hệ thống · Trọng sinh · Xuyên không · Mạt thế",
        "strong_keywords": (
            "系统", "绑定", "签到", "重生", "穿越", "末世", "丧尸", "异能", "爽文", "神豪",
        ),
        "keywords": (
            "副本", "属性", "面板", "奖励", "任务", "觉醒", "反派", "主角", "升级",
            "宿主", "积分", "新手礼包", "技能",
        ),
        "vocabulary": (
            "系统=hệ thống | 宿主=ký chủ | 绑定=liên kết | 签到=điểm danh | 重生=trọng sinh | "
            "穿越=xuyên không | 末世=mạt thế | 丧尸=tang thi | 异能=dị năng | 副本=phó bản | "
            "面板=bảng trạng thái | 觉醒=thức tỉnh | 反派=phản diện | 主角=nhân vật chính | 积分=điểm tích lũy"
        ),
        "style_note": "Dùng chuẩn thuật ngữ truyện hệ thống/trọng sinh/mạt thế (ký chủ, hệ thống, dị năng, tang thi, phó bản, phản diện), dịch sát nghĩa gốc.",
    },
    "historical_palace": {
        "label": "Cổ trang · Cung đấu · Kiếm hiệp giang hồ",
        "strong_keywords": (
            "皇上", "陛下", "臣妾", "娘娘", "王爷", "太监", "皇宫", "武林", "圣旨", "大侠",
        ),
        "keywords": (
            "朕", "太子", "公公", "江湖", "帮主", "朝廷", "将军", "公主", "皇后",
            "太后", "奴才", "奴婢", "微臣", "大人", "公子", "姑娘",
        ),
        "vocabulary": (
            "陛下/皇上=bệ hạ/hoàng thượng | 朕=trẫm | 臣妾=thần thiếp | 娘娘=nương nương | "
            "王爷=vương gia | 太子=thái tử | 公子=công tử | 姑娘=cô nương | 江湖=giang hồ | "
            "大侠=đại hiệp | 武林=võ lâm | 圣旨=thánh chỉ | 将军=tướng quân | 奴才/奴婢=nô tài/nô tỳ"
        ),
        "style_note": "Dùng đúng xưng hô cổ trang/cung đình/giang hồ (bệ hạ, thần thiếp, vương gia, công tử, cô nương, tại hạ), dịch sát nghĩa gốc.",
    },
    "campus_daily": {
        "label": "Học đường · Ký túc xá · Đời thường",
        "strong_keywords": (
            "同桌", "宿舍", "室友", "班主任", "转学", "火鸡面",
        ),
        "keywords": (
            "同学", "作业", "老师", "外卖", "学校", "食堂", "奶茶", "考试", "操场", "教室",
        ),
        "vocabulary": (
            "同桌=bạn cùng bàn | 室友=bạn cùng phòng | 宿舍=ký túc xá | 外卖=đồ ăn đặt/đồ ăn ship | "
            "火鸡面=mì cay | 班主任=giáo viên chủ nhiệm | 食堂=căng tin | 抄作业=chép bài | 告老师=mách thầy cô"
        ),
        "style_note": "Dùng từ ngữ học đường/đời thường tự nhiên (bạn cùng bàn, ký túc xá, mì cay, thầy cô), xưng hô nhất quán theo ngữ cảnh.",
    },
}


def detect_video_genre_profile(sample_text: str = "", explicit_genre: str = "") -> tuple[str, dict | None]:
    """Detect video content genre from explicit tag or title+dialogue keywords (0ms, no API call)."""
    exp = str(explicit_genre or "").strip().lower()
    if exp in GENRE_DOMAIN_PROFILES:
        return exp, GENRE_DOMAIN_PROFILES[exp]
    haystack = str(sample_text or "")
    if not haystack.strip():
        return "", None
    best_key = ""
    best_score = 0
    for key, cfg in GENRE_DOMAIN_PROFILES.items():
        score = 0
        for kw in cfg["strong_keywords"]:
            if kw in haystack:
                score += 3
        for kw in cfg["keywords"]:
            if kw in haystack:
                score += 1
        if score > best_score:
            best_score = score
            best_key = key
    if best_score >= 3 and best_key:
        return best_key, GENRE_DOMAIN_PROFILES[best_key]
    return "", None


def _env_flag(name: str, default: bool = False) -> bool:
    raw = os.getenv(name)
    if raw is None:
        return default
    return str(raw).strip().lower() in {"1", "true", "yes", "on"}


def _is_offline_mode() -> bool:
    return _env_flag("REUP_OFFLINE_MODE", False)


def _is_stability_mode() -> bool:
    return _env_flag("REUP_STABILITY_MODE", False)


def _local_fallback_active() -> bool:
    return bool(LOCAL_FALLBACK_ENABLED or _env_flag("LOCAL_TRANSLATION_FALLBACK", False) or _is_offline_mode())


def _require_gemini_credentials_error() -> Exception:
    oauth_health = google_oauth_status()
    if oauth_health.get("needs_reauthorization"):
        return ValueError("Phiên Google đã hết hạn hoặc cần quyền mới. Mở Cài đặt Local Engine và chọn Kết nối lại Google.")
    if oauth_health.get("temporary_error"):
        return RuntimeError("Tạm thời không làm mới được phiên Google. Kiểm tra Internet rồi thử lại; chưa cần đăng nhập lại.")
    return ValueError(
        "Chưa kết nối Google cho Gemini. Mở Cài đặt Local Engine, chọn Kết nối Google rồi thử lại."
    )


if not API_KEY and not OAUTH_CREDENTIALS and not _env_flag("LOCAL_TRANSLATION_FALLBACK", False) and not _env_flag("REUP_OFFLINE_MODE", False):
    raise _require_gemini_credentials_error()

# google-genai 2.x only applies ``credentials=`` to its Vertex AI transport.
# ReupAI uses Gemini Developer API OAuth, whose REST API takes an OAuth bearer
# token plus the quota project. Keep the SDK for API-key installs and call the
# documented REST endpoint for OAuth installs.
client = genai.Client(api_key=API_KEY) if API_KEY else None


class GeminiSetupError(RuntimeError):
    """A permanent customer setup issue that should never trigger fallbacks."""


def _gemini_enable_url(project_id: str | None) -> str:
    if project_id:
        return (
            "https://console.cloud.google.com/apis/library/"
            f"generativelanguage.googleapis.com?project={project_id}"
        )
    return "https://console.cloud.google.com/apis/library/generativelanguage.googleapis.com"


def _gemini_api_disabled_message(project_id: str | None) -> str:
    return (
        "Gemini API chưa được bật cho Google Cloud project "
        f"{project_id or 'này'}. Mở {_gemini_enable_url(project_id)}, "
        "chọn Enable, chờ 2-5 phút rồi chạy lại. Không cần Gemini API key."
    )


def _is_gemini_api_disabled(error: Exception) -> bool:
    value = _error_text(error).lower()
    # Timeout exceptions include the request host
    # "generativelanguage.googleapis.com" even while the API is enabled.
    # Require an explicit disabled-service message from Google instead.
    return any(
        phrase in value
        for phrase in (
            "has not been used in project",
            "service_disabled",
            "service disabled",
            "gemini api is disabled",
            "gemini api has not been used",
        )
    )


def _local_nllb_cached() -> bool:
    """Return True when local NLLB weights + libraries are already cached on disk."""
    try:
        from transformers import AutoTokenizer  # noqa: F401
        import torch  # noqa: F401
        AutoTokenizer.from_pretrained(LOCAL_MODEL_NAME, local_files_only=True)
        return True
    except Exception:
        return False


def ensure_translation_ready() -> None:
    """Fail before download/transcription when Google API access is unavailable."""
    if _is_offline_mode():
        print("[translator] Che do Offline dang bat -> bo qua kiem tra Gemini online.")
        return
    if not API_KEY and not OAUTH_CREDENTIALS:
        if _local_fallback_active() and _local_nllb_cached():
            print("[translator] Khong co Gemini key/OAuth -> tu dong dung NLLB Offline da tai san.")
            os.environ["REUP_OFFLINE_MODE"] = "1"
            return
        if _local_fallback_active():
            return
        raise GeminiSetupError(str(_require_gemini_credentials_error()))
    if not OAUTH_CREDENTIALS:
        return
    credentials = get_credentials()
    if not credentials or not credentials.token:
        if google_oauth_status().get("temporary_error"):
            if _local_fallback_active() and _local_nllb_cached():
                print("[translator] Mat mang tam thoi -> tu dong chuyen sang NLLB Offline.")
                os.environ["REUP_OFFLINE_MODE"] = "1"
                return
            raise GeminiSetupError("Tạm thời không làm mới được phiên Google. Kiểm tra Internet rồi thử lại; chưa cần đăng nhập lại.")
        raise GeminiSetupError(
            "Phiên đăng nhập Google đã hết hạn. Mở Cài đặt Local Engine và kết nối Google lại."
        )
    project_id = get_project_id()
    if not project_id:
        raise GeminiSetupError("Chưa chọn Google Cloud project. Mở Cài đặt Local Engine, nhập Project ID của bạn rồi kiểm tra Gemini.")
    response = None
    for attempt in range(3):
        try:
            response = authorized_request(
                "GET",
                "https://generativelanguage.googleapis.com/v1beta/models",
                project_id=project_id,
                timeout=15,
            )
        except requests.RequestException:
            if attempt == 2:
                if _local_fallback_active() and _local_nllb_cached():
                    print("[translator] Khong ket noi duoc Internet/Gemini -> tu dong dung NLLB Offline.")
                    os.environ["REUP_OFFLINE_MODE"] = "1"
                    return
                raise GeminiSetupError("Chưa liên lạc được với Gemini. Kiểm tra Internet rồi thử lại; không cần kết nối Google lại.")
        if response is not None and response.status_code not in {429, 500, 502, 503, 504}:
            break
        if attempt < 2:
            time.sleep(2 * (attempt + 1))
    if response is None or response.status_code in {429, 500, 502, 503, 504}:
        raise GeminiSetupError("Gemini đang bận hoặc giới hạn tạm thời. Hãy thử lại sau ít phút; không cần kết nối Google lại.")
    if response.ok:
        return
    try:
        details = response.json().get("error", {}).get("message", "")
    except ValueError:
        details = ""
    error = RuntimeError(f"Gemini OAuth trả lỗi HTTP {response.status_code}: {details}")
    if _is_gemini_api_disabled(error):
        raise GeminiSetupError(_gemini_api_disabled_message(project_id)) from error
    if response.status_code == 401:
        raise GeminiSetupError("Phiên Google đã hết hạn. Mở Cài đặt Local Engine và chọn Kết nối lại Google.") from error
    if response.status_code == 403:
        if "serviceusage.services.use" in details.lower() or "service usage consumer" in details.lower():
            raise GeminiSetupError("Tài khoản Google cần quyền Service Usage Consumer trên project đã chọn để dùng quota Gemini.") from error
        raise GeminiSetupError("Tài khoản Google hoặc project chưa được cấp quyền Gemini. Kiểm tra quyền truy cập, Gemini API và billing của project.") from error
    raise GeminiSetupError(
        "Không thể xác nhận Gemini lúc này. Kiểm tra kết nối và thử lại; không cần đăng xuất Google."
    ) from error


def _oauth_generate_content(model_name: str, prompt: str) -> str:
    """Generate content through Gemini Developer API with local OAuth token."""
    credentials = get_credentials()
    if not credentials or not credentials.token:
        if google_oauth_status().get("temporary_error"):
            raise GeminiSetupError("Tạm thời không làm mới được phiên Google. Kiểm tra Internet rồi thử lại; chưa cần đăng nhập lại.")
        raise GeminiSetupError("Phiên Google đã hết hạn. Mở Cài đặt Local Engine và chọn Kết nối lại Google.")
    project_id = get_project_id()
    if not project_id:
        raise GeminiSetupError("Chưa chọn Google Cloud project. Mở Cài đặt Local Engine, nhập Project ID của bạn rồi kiểm tra Gemini.")

    response = authorized_request(
        "POST",
        f"https://generativelanguage.googleapis.com/v1beta/models/{model_name}:generateContent",
        project_id=project_id,
        headers={"Content-Type": "application/json"},
        json={
            "contents": [{"role": "user", "parts": [{"text": prompt}]}],
            "generationConfig": {
                "temperature": 0.1,
                "responseMimeType": "application/json",
            },
        },
        timeout=90,
    )
    if not response.ok:
        try:
            details = response.json().get("error", {}).get("message", "")
        except ValueError:
            details = ""
        suffix = f": {details}" if details else ""
        error = RuntimeError(f"Gemini OAuth trả lỗi HTTP {response.status_code}{suffix}")
        if _is_gemini_api_disabled(error):
            raise GeminiSetupError(_gemini_api_disabled_message(project_id)) from error
        if response.status_code == 401:
            raise GeminiSetupError("Phiên Google đã hết hạn. Mở Cài đặt Local Engine và chọn Kết nối lại Google.") from error
        if response.status_code == 403:
            if "serviceusage.services.use" in details.lower() or "service usage consumer" in details.lower():
                raise GeminiSetupError("Tài khoản Google cần quyền Service Usage Consumer trên project đã chọn để dùng quota Gemini.") from error
            raise GeminiSetupError("Tài khoản Google hoặc project chưa được cấp quyền Gemini. Kiểm tra quyền truy cập, Gemini API và billing của project.") from error
        raise error

    try:
        parts = response.json()["candidates"][0]["content"]["parts"]
        text = "".join(str(part.get("text", "")) for part in parts).strip()
    except (IndexError, KeyError, TypeError, ValueError) as error:
        raise RuntimeError("Gemini OAuth trả về dữ liệu không hợp lệ.") from error
    if not text:
        raise RuntimeError("Gemini OAuth trả về nội dung rỗng.")
    return text


# =========================================================
# JOB CONFIG
# pipeline.py se override cac bien nay theo tung video
# =========================================================

JOB_NAME = "default"

INPUT_SRT = "app/output/chinese.srt"

OUTPUT_SRT = "app/output/vietnamese.srt"

CHECKPOINT_FILE = (
    "app/output/translation_checkpoint.json"
)

DEBUG_FILE = (
    "app/output/translation_debug.json"
)


# =========================================================
# TRANSLATION CONFIG
# =========================================================

# Thu lan luot. Model nao het quota / khong co quyen truy cap
# thi bo qua model do trong phien chay hien tai.
GEMINI_MODELS = [
    os.getenv(
        "GEMINI_PRIMARY_MODEL",
        "gemini-3.6-flash",
    ),
    "gemini-3.5-flash",
    "gemini-3.8-flash",
    "gemini-3.1-flash-lite",
    "gemini-3.5-flash-lite",
    "gemini-2.5-flash-lite",
]

# Cho phep them model bang .env, vi du:
# GEMINI_EXTRA_MODELS=gemini-3.7-flash,gemini-3.6-flash
EXTRA_MODELS = [
    value.strip()
    for value in os.getenv(
        "GEMINI_EXTRA_MODELS",
        "",
    ).split(",")
    if value.strip()
]

GEMINI_MODELS.extend(
    EXTRA_MODELS
)

# Xoa model trung lap nhung giu nguyen thu tu.
GEMINI_MODELS = list(
    dict.fromkeys(
        GEMINI_MODELS
    )
)

# Giu bien nay de pipeline / code cu van tuong thich.
PRIMARY_MODEL = (
    GEMINI_MODELS[0]
)

DISABLED_MODELS = set()
_MODEL_COOLDOWN_LOCK = threading.Lock()
_MODEL_COOLDOWN_UNTIL: dict[str, float] = {}
MODEL_EXHAUSTED_TTL_SECONDS = 900
_SHARED_COOLDOWN_CACHE_MTIME = 0.0


def _shared_cooldown_path() -> Path:
    return get_config_dir() / "model_cooldown.json"


def _sync_shared_cooldowns_locked() -> None:
    """Load unexpired model cooldowns persisted by sibling pipeline/engine processes."""
    global _SHARED_COOLDOWN_CACHE_MTIME
    path = _shared_cooldown_path()
    try:
        if not path.is_file():
            return
        mtime = path.stat().st_mtime
        if mtime == _SHARED_COOLDOWN_CACHE_MTIME:
            return
        data = json.loads(path.read_text(encoding="utf-8"))
        _SHARED_COOLDOWN_CACHE_MTIME = mtime
        if not isinstance(data, dict):
            return
        now_wall = time.time()
        now_mono = time.monotonic()
        for m, exp_wall in data.items():
            try:
                rem = float(exp_wall) - now_wall
            except (TypeError, ValueError):
                continue
            if rem > 1.0:
                target_mono = now_mono + min(rem, float(MODEL_EXHAUSTED_TTL_SECONDS))
                if target_mono > _MODEL_COOLDOWN_UNTIL.get(str(m), 0.0):
                    _MODEL_COOLDOWN_UNTIL[str(m)] = target_mono
    except Exception:
        pass


def _persist_shared_cooldowns_locked() -> None:
    """Atomically persist active cooldowns so sibling processes skip 503/429 models immediately."""
    global _SHARED_COOLDOWN_CACHE_MTIME
    path = _shared_cooldown_path()
    try:
        now_wall = time.time()
        now_mono = time.monotonic()
        active: dict[str, float] = {}
        for m, until_mono in list(_MODEL_COOLDOWN_UNTIL.items()):
            rem = until_mono - now_mono
            if rem > 1.0:
                active[m] = round(now_wall + rem, 2)
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".json.tmp")
        with tmp.open("w", encoding="utf-8") as fh:
            json.dump(active, fh, ensure_ascii=False)
            fh.flush()
        os.replace(tmp, path)
        _SHARED_COOLDOWN_CACHE_MTIME = path.stat().st_mtime
    except Exception:
        pass


def _is_model_exhausted(model_name: str) -> bool:
    if model_name in DISABLED_MODELS:
        return True
    with _MODEL_COOLDOWN_LOCK:
        _sync_shared_cooldowns_locked()
        until = _MODEL_COOLDOWN_UNTIL.get(model_name, 0.0)
        if until and time.monotonic() < until:
            return True
        if model_name in _MODEL_COOLDOWN_UNTIL:
            _MODEL_COOLDOWN_UNTIL.pop(model_name, None)
    return False


def _mark_model_exhausted(model_name: str, ttl: int = MODEL_EXHAUSTED_TTL_SECONDS, *, permanent: bool = False) -> None:
    if permanent:
        DISABLED_MODELS.add(model_name)
    with _MODEL_COOLDOWN_LOCK:
        _MODEL_COOLDOWN_UNTIL[model_name] = time.monotonic() + ttl
        _persist_shared_cooldowns_locked()


# 40 subtitle / request de giam 50% so vong mang Gemini tren video dai ma van luu checkpoint day du.
BATCH_SIZE = max(
    10,
    int(os.getenv("REUP_TRANSLATION_BATCH_SIZE", "40") or "40"),
)

MAX_RETRIES = 2

WAIT_TIMES = [
    1,
    2,
]

# Local fallback uses a Chinese source model, so only enable it for explicit Chinese input.
# Model chi duoc load khi tat ca Gemini deu that bai / het quota.
LOCAL_FALLBACK_ENABLED = (
    os.getenv(
        "LOCAL_TRANSLATION_FALLBACK",
        "1",
    ).strip().lower()
    not in {
        "0",
        "false",
        "no",
        "off",
    }
)

LOCAL_MODEL_NAME = os.getenv(
    "LOCAL_TRANSLATION_MODEL",
    "facebook/nllb-200-distilled-600M",
)

LOCAL_SOURCE_LANG = os.getenv(
    "LOCAL_SOURCE_LANG",
    "zho_Hans",
)

LOCAL_TARGET_LANG = os.getenv(
    "LOCAL_TARGET_LANG",
    "vie_Latn",
)

LOCAL_BATCH_SIZE = max(
    1,
    int(
        os.getenv(
            "LOCAL_TRANSLATION_BATCH_SIZE",
            "8",
        )
    ),
)

_LOCAL_TOKENIZER = None
_LOCAL_MODEL = None
_LOCAL_TORCH = None
_LOCAL_DEVICE = None


# =========================================================
# FILE HELPERS
# =========================================================

def ensure_parent(file_path):
    parent = os.path.dirname(
        str(file_path)
    )

    if parent:
        os.makedirs(
            parent,
            exist_ok=True
        )


def get_file_hash(file_path):
    sha256 = hashlib.sha256()

    with open(
        file_path,
        "rb"
    ) as file:
        while True:
            chunk = file.read(
                1024 * 1024
            )

            if not chunk:
                break

            sha256.update(
                chunk
            )

    return sha256.hexdigest()


# =========================================================
# READ SRT
# =========================================================

def read_srt(file_path):
    """
    Doc file SRT va tra ve list:
    [
        {
            "id": 1,
            "start": "00:00:01,000",
            "end": "00:00:03,000",
            "text": "..."
        }
    ]

    Ho tro:
    - UTF-8 / UTF-8 BOM
    - timeline dung dau , hoac .
    - SRT co ID
    - fallback neu block khong co ID
    """

    if not os.path.exists(
        file_path
    ):
        raise FileNotFoundError(
            f"Khong tim thay file: {file_path}"
        )

    with open(
        file_path,
        "r",
        encoding="utf-8-sig"
    ) as file:
        content = file.read()

    if not content.strip():
        return []

    blocks = re.split(
        r"\r?\n\s*\r?\n",
        content.strip()
    )

    results = []
    auto_id = 1

    time_pattern = re.compile(
        r"(\d{1,2}:\d{2}:\d{2}[,.]\d{3})"
        r"\s*-->\s*"
        r"(\d{1,2}:\d{2}:\d{2}[,.]\d{3})"
    )

    for block in blocks:
        lines = [
            line.strip()
            for line in block.splitlines()
            if line.strip()
        ]

        if len(lines) < 2:
            continue

        if lines[0].isdigit():
            subtitle_id = int(
                lines[0]
            )
            time_index = 1
        else:
            subtitle_id = auto_id
            time_index = 0

        if time_index >= len(lines):
            continue

        match = time_pattern.search(
            lines[time_index]
        )

        if not match:
            print(
                "Bo qua timeline loi:",
                lines[time_index]
            )
            continue

        start = (
            match.group(1)
            .replace(".", ",")
        )

        end = (
            match.group(2)
            .replace(".", ",")
        )

        text = " ".join(
            lines[
                time_index + 1:
            ]
        ).strip()

        if not text:
            continue

        results.append({
            "id":
                subtitle_id,

            "start":
                start,

            "end":
                end,

            "text":
                text,
        })

        auto_id = max(
            auto_id + 1,
            subtitle_id + 1
        )

    return results


# =========================================================
# PROMPT
# =========================================================

TARGET_LANGUAGE_NAMES = {
    "vi": "tiếng Việt",
    "en": "tiếng Anh (English)",
    "zh": "tiếng Trung (简体中文)",
    "ja": "tiếng Nhật (日本語)",
    "ko": "tiếng Hàn (한국어)",
    "th": "tiếng Thái",
    "id": "tiếng Indonesia",
    "ms": "tiếng Malaysia (Bahasa Melayu)",
    "fil": "tiếng Philippines (Filipino)",
    "hi": "tiếng Hindi (हिन्दी)",
    "km": "tiếng Campuchia (Khmer)",
    "my": "tiếng Myanmar (Burmese)",
    "lo": "tiếng Lào (Lao)",
    "fr": "tiếng Pháp",
    "es": "tiếng Tây Ban Nha",
    "de": "tiếng Đức",
    "ru": "tiếng Nga",
    "pt": "tiếng Bồ Đào Nha",
    "it": "tiếng Ý (Italiano)",
    "tr": "tiếng Thổ Nhĩ Kỳ (Türkçe)",
    "ar": "tiếng Ả Rập (العربية)",
    "pl": "tiếng Ba Lan (Polski)",
    "nl": "tiếng Hà Lan (Nederlands)",
}


def build_prompt(
    batch,
    previous_context="",
    source_language=None,
    target_language=None,
    translation_tone=None,
    next_context="",
):
    data = []
    for item in batch:
        entry = {
            "id": int(item["id"]),
            "text": str(item["text"]),
        }
        if item.get("pitch_hz") is not None:
            entry["pitch_hz"] = item["pitch_hz"]
        if item.get("duration_sec") is not None:
            entry["duration_sec"] = item["duration_sec"]
        if item.get("target_syllables") is not None:
            entry["target_syllables"] = item["target_syllables"]
        group_role = item.get("group_role")
        if item.get("group_id") is not None and group_role not in (None, "solo"):
            entry["group_id"] = item["group_id"]
            entry["group_role"] = group_role
            if group_role == "start" and item.get("full_utterance"):
                entry["full_utterance"] = item["full_utterance"]
        if item.get("asr_signals"):
            entry["asr_signals"] = list(item["asr_signals"])
        data.append(entry)

    context = (
        previous_context.strip()
        if previous_context
        else "Khong co. Day la doan dau."
    )

    source_name = {
        "auto": "ngôn ngữ được tự động nhận diện",
        "zh": "tiếng Trung", "en": "tiếng Anh", "ja": "tiếng Nhật",
        "ko": "tiếng Hàn", "th": "tiếng Thái", "id": "tiếng Indonesia",
        "es": "tiếng Tây Ban Nha", "pt": "tiếng Bồ Đào Nha", "fr": "tiếng Pháp",
        "de": "tiếng Đức", "ru": "tiếng Nga", "it": "tiếng Ý", "hi": "tiếng Hindi",
        "ar": "tiếng Ả Rập", "tr": "tiếng Thổ Nhĩ Kỳ", "ms": "tiếng Mã Lai",
        "vi": "tiếng Việt",
    }.get(source_language or SOURCE_LANGUAGE, "ngôn ngữ được tự động nhận diện")
    effective_target = str(target_language or TARGET_LANGUAGE or "vi").strip().lower()
    target_name = TARGET_LANGUAGE_NAMES.get(effective_target, "tiếng Việt")
    effective_tone = str(translation_tone or TRANSLATION_TONE or "faithful").strip().lower()
    tone_instruction = TONE_PRESET_PROMPTS.get(effective_tone, TONE_PRESET_PROMPTS["faithful"])
    title_block = (
        f"\nTIÊU ĐỀ / NGỮ CẢNH VIDEO (dùng để hiểu đúng chủ đề, sửa lỗi Whisper nghe nhầm và chọn văn phong phù hợp):\n{VIDEO_TITLE.strip()}\n"
        if VIDEO_TITLE and str(VIDEO_TITLE).strip()
        else ""
    )
    story_brief_block = (
        f"\nHỒ SƠ CỐT TRUYỆN, GIỚI TÍNH NHÂN VẬT & XƯNG HÔ TOÀN VIDEO (BẮT BUỘC GIỮ ĐỒNG BỘ TỪ CÂU 1 ĐẾN CÂU CUỐI):\n{STORY_BRIEF.strip()}\n"
        if STORY_BRIEF and str(STORY_BRIEF).strip()
        else ""
    )
    batch_sample = " ".join(str(item.get("text") or "") for item in batch)
    genre_hint = DETECTED_GENRE or (effective_tone if effective_tone in GENRE_DOMAIN_PROFILES else "")
    genre_key, genre_profile = detect_video_genre_profile(
        f"{VIDEO_TITLE} {STORY_BRIEF} {batch_sample}",
        explicit_genre=genre_hint,
    )
    genre_block = (
        f"\nTHỂ LOẠI NỘI DUNG TỰ NHẬN DIỆN ({genre_profile['label']}):\n"
        f"- Cách dùng từ: {genre_profile['style_note']}\n"
        f"- Từ vựng & xưng hô chuẩn thể loại (áp dụng nhất quán khi gặp): {genre_profile['vocabulary']}\n"
        if genre_profile and effective_target == "vi"
        else ""
    )
    next_block = (
        f"\nNGỮ CẢNH CÁC CÂU SẮP TỚI (chỉ để tham khảo mạch truyện, KHÔNG dịch lại các câu này):\n{next_context.strip()}\n"
        if next_context and str(next_context).strip()
        else ""
    )
    vi_extra_rules = (
        f"""
QUY TẮC NÂNG CAO CHẤT LƯỢNG DỊCH TIẾNG VIỆT (CỰC QUAN TRỌNG):
A. SỬA LỖI NGHE NHẦM ĐỒNG ÂM CỦA WHISPER (ASR HOMOPHONE REPAIR):
   - Whisper thường phiên âm nhầm chữ Hán đồng âm/gần âm thành cụm vô lý theo ngữ cảnh:
     * Cụm từ cố định & meme/hoạt hình: "撇了你一夜" -> "瞥了你一眼" ("liếc nhìn cậu một cái", TUYỆT ĐỐI không dịch "cả đêm"); "伸出元首" -> "伸出援手" ("giúp đỡ"); "长相初衷" -> "长相出众" ("ngoại hình nổi bật"); "深厚的优异" -> "深厚的友谊" ("tình bạn sâu sắc"); "心挥意冷" -> "心灰意冷" ("nguội lạnh"); "恶欲相向" -> "恶语相向" ("buông lời cay nghiệt"); "气喘虚虚" -> "气喘吁吁" ("thở hồng hộc"); "不过一切" -> "不顾一切" ("bất chấp tất cả"); "捡的外卖" khi gọi đồ -> "点的外卖" ("đồ ăn đặt"); "豆角的味道" -> "臭脚的味道" ("mùi hôi chân"); "祝大明" -> "救大命" ("trời ơi cứu mạng!"); "生女下班" -> "仙女下凡" ("Tiên nữ hạ phàm"); "早辦/小巴" khi gọi nhân vật Chiikawa -> "小八" ("Tiểu Bát") hoặc "怎么办" ("Phải làm sao đây") tùy mạch câu; "金色" -> "Màu vàng kim / Ánh kim"; "琴鼓/情谷" -> "情蛊" ("Tình Cổ", không dịch "Cầm Cổ"); "迷琴骨" -> "迷情蛊" ("Mê Tình Cổ"); "骨虫" -> "蛊虫" ("Cổ Trùng"); "苗江" -> "苗疆" ("Miêu Cương").
     * Lời nhạc nền / meme tiếng Anh bị Whisper nghe nhầm lẫn vào video tiếng Trung (vd: "But it you come from", "Cutting a dough" từ nhạc Cotton Eye Joe): KHÔNG dịch máy móc vô nghĩa kiểu "Cắt một miếng bột"; hãy nhận diện đúng ngữ cảnh nhạc nền và dịch gọn tự nhiên hoặc giữ cue nhạc ngắn phù hợp.
     * Tên riêng/thuật ngữ bị lệch chữ theo âm đọc (vd: "龙小满 / 龙小曼 / 龙小们", "灭建国 / 密箭国", "下蛊 / 下骨 / 下股 / 下谷", "情蛊 / 琴鼓 / 情谷"): BẮT BUỘC nhận ra là cùng 1 tên/thuật ngữ và dịch thống nhất 100%!
   - BẮT BUỘC đọc tiêu đề + hồ sơ cốt truyện + ngữ cảnh trước/sau trước khi dịch từng câu. Nếu câu gốc có chữ Hán vô lý so với ngữ cảnh hoặc có `asr_signals` (`mixed_script_artifact`, `numeric_homophone_candidate`, `abnormal_duration_span`, `broken_syntax_candidate`), hãy tái dựng lại câu gốc hợp lý theo âm đọc (pinyin) và ngữ cảnh cảnh quay trước khi dịch; TUYỆT ĐỐI KHÔNG chép lại từ nhiễu tiếng Anh, con số vô nghĩa hay dịch máy móc theo chữ bị nghe sai! Có thể gắn `"suspect_asr": true` và `"repaired_source": "câu gốc đã suy luận sửa"` cho ID đó.
B. DỊCH CHUẨN SÁT NGHĨA & TỰ NHIÊN (CHUẨN VIETSUB / LỒNG TIẾNG):
   - {tone_instruction}
   - Từ điển Việt hóa mặc định (tránh dịch sai nghĩa): {BUILTIN_VI_NATURAL_GLOSSARY}
   - Dịch đủ ý theo ngữ cảnh hội thoại, dùng khẩu ngữ tiếng Việt tự nhiên (hội thoại đời thường dùng từ ngữ/tiểu từ giao tiếp hợp vai vế, tránh cấu trúc cứng chữ Hán-Việt hay dịch từng chữ kiểu máy); KHÔNG thêm thắt tình tiết, KHÔNG chêm tiếng lóng hoặc lời bình không tồn tại trong câu gốc; TRÁNH lặp từ dư thừa (vd: không viết "tôi mới khó khăn lắm mới..." -> viết "khó khăn lắm tôi mới..."), và tôn trọng nhịp `target_syllables` (nếu có) để giọng lồng tiếng vừa vặn, không bị vội.
   - ĐỒNG BỘ CÂU BỊ TÁCH (`group_id` với `start`/`cont`/`end`): Khi các ID liên tiếp có cùng `group_id`, hãy đọc `full_utterance` ở câu `start` và dịch trọn vẹn thành MỘT câu tiếng Việt hoàn chỉnh, tự nhiên trước; sau đó chia đều các vế sang từng ID theo ranh giới cụm từ tự nhiên sao cho nối lại trôi chảy thành 1 câu mượt mà — TUYỆT ĐỐI KHÔNG đặt dấu chấm kết thúc sớm hay tự bịa thêm tân ngữ/động từ ở vế `start`/`cont`, và CẤM LẶP VẾ/LẶP TỪ ở ranh giới giữa 2 ID liên tiếp (vd ID 11 "我就要把这只情蛊" và ID 12 "从嘴巴里塞进去", mỗi ID chỉ giữ đúng phần nghĩa của mình để ghép nối tự nhiên).
   - Thán từ ngắn ("哇", "啊", "喂", "哦") dịch gọn và đúng sắc thái gốc ("Oa", "Á", "Này", "Ồ"), không thêm câu dài dòng.
"""
        if effective_target == "vi"
        else ""
    )
    return f"""
Bạn là biên dịch viên chuyên nghiệp dịch phim/video sang {target_name} (chuẩn Vietsub & lồng tiếng tự nhiên như người bản xứ).

Đây là transcript được Whisper nhận diện từ lời thoại bằng {source_name}.
Nếu transcript đã là {target_name}, hãy biên tập lại câu chữ tự nhiên, đúng ngữ pháp và dễ nghe.
{title_block}{story_brief_block}{genre_block}
NHIỆM VỤ:
Dịch toàn bộ nội dung sang {target_name} tự nhiên, súc tích, đúng ngữ cảnh để dùng cho:
- subtitle
- giọng đọc AI TTS

QUY TẮC BẮT BUỘC:
1. Đọc lướt toàn bộ các câu trong DỮ LIỆU + NGỮ CẢNH trước khi dịch để hiểu đúng mạch truyện và ngữ cảnh.
2. Dịch CHUẨN SÁT NGHĨA GỐC 100% (đủ ý, đúng chủ ngữ/động từ/tân ngữ), viết bằng tiếng Việt tự nhiên đúng ngữ pháp — TUYỆT ĐỐI KHÔNG phóng tác, KHÔNG thêm bớt ý hay tự ý đổi nội dung câu.
3. Câu rõ nghĩa, súc tích, thuận miệng khi hiển thị phụ đề hoặc đọc bằng giọng AI TTS.
4. Không bịa thêm bất kỳ tình tiết, cảm thán hay từ lóng nào ngoài nội dung thật của câu gốc.
5. Tự động sửa lỗi Whisper nhận diện sai đồng âm dựa trên ngữ cảnh & tiêu đề video, sau đó dịch sát nghĩa của từ đúng.
6. Giữ nguyên ID.
7. Không bỏ ID.
8. Không gộp ID.
9. Mỗi ID đúng 1 bản dịch bằng {target_name}.
10. Chỉ trả JSON.
11. Không Markdown.
12. Không giải thích.
13. Không đưa nhiều phương án.
14. Giữ xưng hô nhân vật nhất quán xuyên suốt các lượt thoại (ví dụ tao–mày / ông–tôi giữa bạn cùng phòng, chú–con, anh–em) dựa vào ngữ cảnh trước đó; với mỗi câu, xác định giới tính người nói (`"speaker": "male"` hoặc `"female"`) theo ngữ cảnh hội thoại và gợi ý `pitch_hz` nếu có (giọng nam thường <170Hz, giọng nữ/trẻ em thường >190Hz).
15. Với mỗi câu, xác định thêm trường `"speaker_name"` — tên/vai chủ ngữ người nói ngắn gọn bằng tiếng Việt (ví dụ: `"Tôi"`, `"Con trai"`, `"Bố"`, `"Mẹ"`, `"Thầy"`, `"Sư phụ"`, `"Long Tiểu Mãn"`, `"Bạn cùng phòng"`). Nếu là câu dẫn chuyện / thuyết minh (không phải lời nhân vật nói trực tiếp) thì để chuỗi rỗng `""`. KHÔNG chèn tiền tố `Tên: "..."` vào trong trường `"text"` (giữ `"text"` thuần lời thoại sạch cho phụ đề và giọng đọc TTS).
{vi_extra_rules}{f"\nCHẾ ĐỘ KHỚP NHỊP LỒNG TIẾNG (BẮT BUỘC): Video đang ở chế độ lồng giọng AI — hãy dịch thật súc tích, gọn gàng, thuận miệng để vừa khớp thời lượng nói tự nhiên (~4 từ tiếng Việt/giây), tránh dài dòng lê thê làm giọng AI phải tua nhanh.\n" if DUBBING_LENGTH_SYNC else ""}{f"\nTỪ ĐIỂN THUẬT NGỮ / TÊN NHÂN VẬT BẮT BUỘC (dịch thống nhất 100% theo bảng):\n{GLOSSARY_TEXT.strip()}\n" if GLOSSARY_TEXT and str(GLOSSARY_TEXT).strip() else ""}
NGỮ CẢNH CÁC CÂU TRƯỚC:
{context}
{next_block}
DỮ LIỆU:
{json.dumps(
    data,
    ensure_ascii=False
)}

OUTPUT:
{{
    "translations": [
        {{
            "id": 1,
            "text": "Translated line in {target_name}",
            "speaker": "female",
            "speaker_name": "Tôi"
        }}
    ]
}}
""".strip()


# =========================================================
# VALIDATE GEMINI
# =========================================================

def validate_translations(
    translations,
    batch
):
    if not isinstance(
        translations,
        list
    ):
        raise ValueError(
            "translations khong phai list."
        )

    if len(translations) != len(batch):
        raise ValueError(
            f"Can {len(batch)} cau "
            f"nhung Gemini tra "
            f"{len(translations)} cau."
        )

    expected_ids = [
        int(
            item["id"]
        )
        for item in batch
    ]

    returned_ids = []

    for item in translations:
        if not isinstance(
            item,
            dict
        ):
            raise ValueError(
                "Translation item "
                "khong phai object."
            )

        if (
            "id" not in item
            or
            "text" not in item
        ):
            raise ValueError(
                "Translation thieu id/text."
            )

        item_id = int(
            item["id"]
        )

        translated_text = str(
            item["text"]
        ).strip()

        if not translated_text:
            raise ValueError(
                f"ID {item_id} bi rong."
            )

        returned_ids.append(
            item_id
        )

    if returned_ids != expected_ids:
        raise ValueError(
            "Thu tu ID Gemini "
            "tra ve khong khop."
        )


# =========================================================
# TRANSLATION ERROR HELPERS
# =========================================================

def _error_text(error):
    return str(
        error
    )


def _is_quota_error(error):
    value = _error_text(
        error
    ).lower()

    return any(
        token in value
        for token in (
            "resource_exhausted",
            "resource exhausted",
            "quota exceeded",
            "rate limit exceeded",
            "too many requests",
            "429",
        )
    )


def _is_daily_quota_error(error):
    value = _error_text(
        error
    ).lower()

    return any(
        token in value
        for token in (
            "perday",
            "requestsperday",
            "generate requests per day",
            "generate_requests_per_day",
            "rpd",
        )
    )


def _is_model_unavailable_error(error):
    value = _error_text(
        error
    ).lower()

    return (
        "not_found" in value
        or "404" in value
        or "model not found" in value
        or "is not found" in value
        or "does not exist" in value
        or "unsupported model" in value
        or "not supported" in value
    )


def _is_transient_error(error):
    value = _error_text(
        error
    ).lower()

    return any(
        token in value
        for token in (
            "unavailable",
            "503",
            "deadline_exceeded",
            "deadline exceeded",
            "timeout",
            "timed out",
            "connection",
            "temporarily",
            "internal",
            "500",
            "502",
            "504",
        )
    )


# =========================================================
# LOCAL NLLB FALLBACK
# =========================================================

NLLB_SOURCE_LANG_MAP = {
    "auto": "zho_Hans",
    "zh": "zho_Hans",
    "en": "eng_Latn",
    "ja": "jpn_Jpan",
    "ko": "kor_Hang",
    "th": "tha_Thai",
    "id": "ind_Latn",
    "es": "spa_Latn",
    "pt": "por_Latn",
    "fr": "fra_Latn",
    "de": "deu_Latn",
    "ru": "rus_Cyrl",
    "it": "ita_Latn",
    "hi": "hin_Deva",
    "ar": "arb_Arab",
    "tr": "tur_Latn",
    "ms": "zsm_Latn",
}


NLLB_TARGET_LANG_MAP = {
    **NLLB_SOURCE_LANG_MAP,
    "vi": "vie_Latn",
    "pt": "por_Latn",
    "fil": "tgl_Latn",
    "km": "khm_Khmr",
    "my": "mya_Mymr",
    "lo": "lao_Laoo",
    "pl": "pol_Latn",
    "nl": "nld_Latn",
}


def _nllb_source_lang(source_language: str | None) -> str:
    code = str(source_language or SOURCE_LANGUAGE or "auto").strip().lower()
    return NLLB_SOURCE_LANG_MAP.get(code, LOCAL_SOURCE_LANG)


def _nllb_target_lang(target_language: str | None) -> str:
    code = str(target_language or TARGET_LANGUAGE or "vi").strip().lower()
    return NLLB_TARGET_LANG_MAP.get(code, LOCAL_TARGET_LANG)


def _load_local_translator(source_language: str | None = None):
    global _LOCAL_TOKENIZER
    global _LOCAL_MODEL
    global _LOCAL_TORCH
    global _LOCAL_DEVICE

    nllb_src = _nllb_source_lang(source_language)
    if (
        _LOCAL_TOKENIZER is not None
        and _LOCAL_MODEL is not None
    ):
        if hasattr(_LOCAL_TOKENIZER, "src_lang"):
            _LOCAL_TOKENIZER.src_lang = nllb_src
        return (
            _LOCAL_TOKENIZER,
            _LOCAL_MODEL,
            _LOCAL_TORCH,
            _LOCAL_DEVICE,
        )

    try:
        import torch
        from transformers import (
            AutoModelForSeq2SeqLM,
            AutoTokenizer,
        )

    except ImportError as error:
        if _is_offline_mode():
            raise RuntimeError(
                "Che do Offline chua co thu vien dich cuc bo (transformers/torch). "
                "Vui long dung video tieng Viet, duyet/luu san ban dich, hoac cai transformers + torch."
            ) from error
        raise RuntimeError(
            "Tat ca Gemini deu khong dung duoc va local fallback "
            "chua duoc cai. Chay: "
            "python -m pip install -U transformers sentencepiece torch"
        ) from error

    device = (
        "cuda"
        if torch.cuda.is_available() and not _is_stability_mode()
        else "cpu"
    )

    print(
        "\n=============================="
    )
    print(
        "LOCAL FALLBACK - NLLB"
    )
    print(
        "=============================="
    )
    print(
        f"Model: {LOCAL_MODEL_NAME}"
    )
    print(
        f"Source: {nllb_src} | Device: {device}"
    )
    if not _is_offline_mode():
        print(
            "Lan dau co the mat thoi gian tai model ve may."
        )

    offline_only = _is_offline_mode()
    try:
        tokenizer = AutoTokenizer.from_pretrained(
            LOCAL_MODEL_NAME,
            src_lang=nllb_src,
            local_files_only=offline_only,
        )
        model_kwargs = {"local_files_only": offline_only}
        if device == "cuda":
            model_kwargs["torch_dtype"] = torch.float16
        model = AutoModelForSeq2SeqLM.from_pretrained(
            LOCAL_MODEL_NAME,
            **model_kwargs,
        )
    except Exception as error:
        if offline_only:
            raise RuntimeError(
                "Chua co san model dich Offline NLLB trong cache may. "
                "Hay ket noi mang 1 lan de tai model hoac dung ban dich da luu/duyet san."
            ) from error
        raise

    model.to(
        device
    )
    model.eval()

    _LOCAL_TOKENIZER = tokenizer
    _LOCAL_MODEL = model
    _LOCAL_TORCH = torch
    _LOCAL_DEVICE = device

    return (
        tokenizer,
        model,
        torch,
        device,
    )


def translate_batch_local(
    batch,
    previous_context="",
    source_language=None,
    target_language=None,
):
    del previous_context

    (
        tokenizer,
        model,
        torch,
        device,
    ) = _load_local_translator(source_language=source_language)

    target_token = _nllb_target_lang(target_language)
    forced_bos_token_id = (
        tokenizer.convert_tokens_to_ids(
            target_token
        )
    )

    if (
        forced_bos_token_id is None
        or forced_bos_token_id < 0
    ):
        raise RuntimeError(
            "Khong tim thay NLLB target language token: "
            f"{target_token}"
        )

    results = []

    for start_index in range(
        0,
        len(batch),
        LOCAL_BATCH_SIZE,
    ):
        chunk = batch[
            start_index:
            start_index
            + LOCAL_BATCH_SIZE
        ]

        texts = [
            str(
                item.get(
                    "text",
                    "",
                )
            ).strip()
            for item in chunk
        ]

        encoded = tokenizer(
            texts,
            return_tensors="pt",
            padding=True,
            truncation=True,
            max_length=384,
        )

        encoded = {
            key:
                value.to(
                    device
                )
            for key, value
            in encoded.items()
        }

        if device == "cpu":
            try:
                torch.set_num_threads(min(8, max(2, (os.cpu_count() or 4) - 1)))
            except Exception:
                pass
        with torch.inference_mode():
            generated = model.generate(
                **encoded,
                forced_bos_token_id=
                    forced_bos_token_id,
                max_new_tokens=160,
                num_beams=1,
                do_sample=False,
            )

        translated_texts = (
            tokenizer.batch_decode(
                generated,
                skip_special_tokens=True,
            )
        )

        if (
            len(translated_texts)
            != len(chunk)
        ):
            raise RuntimeError(
                "Local NLLB tra ve sai so cau."
            )

        for original, translated_text in zip(
            chunk,
            translated_texts,
        ):
            value = str(
                translated_text
            ).strip()

            if not value:
                # Khong de pipeline vo o subtitle.
                value = str(
                    original.get(
                        "text",
                        "",
                    )
                ).strip()

            results.append({
                "id":
                    int(
                        original["id"]
                    ),
                "text":
                    value,
            })

    validate_translations(
        results,
        batch,
    )

    print(
        f"Local NLLB OK: {len(results)} cau."
    )

    return results


# =========================================================
# TRANSLATE ONE BATCH
# =========================================================

def _get_groq_api_key() -> str:
    key = (os.getenv("GROQ_API_KEY") or "").strip()
    if key:
        return key
    for candidate in _engine_env_candidates():
        if candidate.is_file():
            val = (dotenv_values(candidate).get("GROQ_API_KEY") or "").strip()
            if val:
                return val
    return ""


def _is_groq_model(model_name: str | None) -> bool:
    return str(model_name or "").strip().lower().startswith("groq:")


def _groq_generate_content(prompt: str, preferred_model: str | None = None) -> str:
    api_key = _get_groq_api_key()
    if not api_key:
        raise RuntimeError("GROQ_API_KEY chua duoc cau hinh. Hay nhap Groq API Key trong Cai dat.")
    default_groq_models = ["llama-3.3-70b-versatile", "qwen/qwen3-32b"]
    pref = str(preferred_model or "").strip()
    if pref.lower().startswith("groq:"):
        pref = pref[5:].strip()
    groq_models = (
        list(dict.fromkeys([pref, *default_groq_models]))
        if pref and pref.lower() != "auto"
        else default_groq_models
    )
    last_err: Exception | None = None
    for model_id in groq_models:
        try:
            resp = requests.post(
                "https://api.groq.com/openai/v1/chat/completions",
                headers={
                    "Authorization": f"Bearer {api_key}",
                    "Content-Type": "application/json",
                },
                json={
                    "model": model_id,
                    "temperature": 0.1,
                    "response_format": {"type": "json_object"},
                    "messages": [{"role": "user", "content": prompt}],
                },
                timeout=45,
            )
            if resp.status_code >= 400:
                raise RuntimeError(f"Groq HTTP {resp.status_code}: {resp.text[:240]}")
            data = resp.json()
            content = data["choices"][0]["message"]["content"]
            if content and str(content).strip():
                print(f"Groq OK: {model_id}")
                return str(content)
        except Exception as err:
            last_err = err
            print(f"[GROQ FALLBACK] {model_id} loi: {err}")
    raise last_err or RuntimeError("Groq khong kha dung.")


def translate_batch(
    batch,
    previous_context="",
    source_language=None,
    translation_model=None,
    target_language=None,
    translation_tone=None,
    next_context="",
    _cooldown_round=0,
):
    effective_source = source_language or SOURCE_LANGUAGE
    effective_target = target_language or TARGET_LANGUAGE
    if _is_offline_mode():
        print("\n[OFFLINE] Dich cuc bo bang model NLLB noi bo...")
        try:
            return translate_batch_local(
                batch,
                previous_context,
                source_language=effective_source,
                target_language=effective_target,
            )
        except Exception as offline_err:
            has_online = bool(OAUTH_CREDENTIALS or client is not None or _get_groq_api_key())
            if not has_online:
                raise
            print(f"[OFFLINE FALLBACK] Chuyen sang dich online (Gemini/Groq) do chua co NLLB local: {offline_err}")

    groq_primary = _is_groq_model(translation_model)
    if not OAUTH_CREDENTIALS and client is None and not (groq_primary and _get_groq_api_key()):
        if _local_fallback_active():
            return translate_batch_local(
                batch,
                previous_context,
                source_language=effective_source,
                target_language=effective_target,
            )
        raise _require_gemini_credentials_error()

    prompt = build_prompt(
        batch,
        previous_context,
        source_language=source_language,
        target_language=effective_target,
        translation_tone=translation_tone,
        next_context=next_context,
    )

    last_error = None

    selected_models = list(dict.fromkeys([translation_model, *GEMINI_MODELS])) if translation_model else list(GEMINI_MODELS)
    for model_name in selected_models:
        if _is_model_exhausted(model_name):
            continue

        print(
            f"\nModel: {model_name}"
        )

        for attempt in range(
            MAX_RETRIES
        ):
            try:
                print(
                    f"Request "
                    f"{attempt + 1}/"
                    f"{MAX_RETRIES}"
                )

                if _is_groq_model(model_name):
                    response_text = _groq_generate_content(prompt, preferred_model=model_name)
                elif OAUTH_CREDENTIALS:
                    response_text = _oauth_generate_content(model_name, prompt)
                elif client is not None:
                    response_text = client.models.generate_content(
                        model=model_name,
                        contents=prompt,
                        config=types.GenerateContentConfig(
                            temperature=0.1,
                            response_mime_type="application/json",
                        ),
                    ).text
                else:
                    raise _require_gemini_credentials_error()

                if not response_text:
                    raise ValueError(
                        "Gemini tra ve rong."
                    )

                raw_text = (
                    response_text
                    .strip()
                )

                if raw_text.startswith(
                    "```"
                ):
                    raw_text = re.sub(
                        r"^```(?:json)?\s*",
                        "",
                        raw_text,
                        flags=
                            re.IGNORECASE
                    )

                    raw_text = re.sub(
                        r"\s*```$",
                        "",
                        raw_text
                    )

                result = json.loads(
                    raw_text
                )

                if isinstance(
                    result,
                    list
                ):
                    translations = result

                elif isinstance(
                    result,
                    dict
                ):
                    translations = (
                        result.get(
                            "translations"
                        )
                    )

                else:
                    translations = None

                validate_translations(
                    translations,
                    batch
                )

                print(
                    f"Gemini OK: {model_name}"
                )

                return translations

            except Exception as error:
                last_error = error

                print(
                    "\nGemini loi:"
                )
                print(
                    _error_text(
                        error
                    )
                )

                if isinstance(error, GeminiSetupError):
                    raise

                # Enabling the API is a project-level prerequisite. Trying
                # every model and then a missing local fallback only makes the
                # customer wait and hides the action they need to take.
                if _is_gemini_api_disabled(error):
                    raise GeminiSetupError(
                        _gemini_api_disabled_message(
                            get_project_id()
                        )
                    ) from error

                # Model khong ton tai / project khong duoc dung model.
                # Khong retry cung model, ghi nho khong kha dung -> chuyen model tiep theo ngay.
                if _is_model_unavailable_error(error):
                    _mark_model_exhausted(model_name, permanent=True)
                    print(f"[MODEL OFF] {model_name} khong kha dung -> chuyen ngay sang model du phong.")
                    break

                # Quota / 429 RPM: cooldown tam 45s (khong cam vinh vien) de tu hoi phuc tren video dai 2h+.
                if _is_quota_error(error):
                    _mark_model_exhausted(model_name, ttl=45, permanent=False)
                    print(f"[QUOTA 429] {model_name} cham gioi han phut -> tam nghi 45s va chuyen model du phong.")
                    break

                err_low = _error_text(error).lower()
                if "503" in err_low or "unavailable" in err_low or "high demand" in err_low or "overloaded" in err_low:
                    _mark_model_exhausted(model_name, ttl=90, permanent=False)
                    print(f"[503 OVERLOAD] {model_name} dang qua tai -> tam nghi 90s va chuyen ngay sang model du phong.")
                    break

                # Loi 5xx / timeout: retry cung model, sau do fallback.
                if (
                    attempt
                    < MAX_RETRIES - 1
                ):
                    wait_time = (
                        WAIT_TIMES[
                            min(
                                attempt,
                                len(
                                    WAIT_TIMES
                                ) - 1
                            )
                        ]
                    )

                    if (
                        _is_transient_error(
                            error
                        )
                        or _is_quota_error(
                            error
                        )
                        or isinstance(
                            error,
                            (
                                ValueError,
                                json.JSONDecodeError,
                            )
                        )
                    ):
                        print(
                            f"Thu lai sau "
                            f"{wait_time}s..."
                        )

                        time.sleep(
                            wait_time
                        )
                        continue

                # Het retry cua model hien tai -> model tiep theo.
                print(
                    f"[FALLBACK] {model_name} "
                    "khong dung duoc -> model tiep theo."
                )
                break

    # If free Groq fallback key is configured, switch immediately instead of sleeping 30s on Gemini 503/429
    if _get_groq_api_key():
        try:
            raw_groq = _groq_generate_content(prompt)
            cleaned_groq = raw_groq.strip()
            if cleaned_groq.startswith("```"):
                cleaned_groq = re.sub(r"^```(?:json)?|```$", "", cleaned_groq, flags=re.IGNORECASE | re.MULTILINE).strip()
            parsed_groq = json.loads(cleaned_groq)
            groq_items = parsed_groq if isinstance(parsed_groq, list) else parsed_groq.get("translations")
            validate_translations(groq_items, batch)
            return groq_items
        except Exception as groq_err:
            print(f"[GROQ] Khong dung duoc Groq du phong: {groq_err}")

    # If models were only temporarily rate-limited (429 RPM), wait for minute bucket reset and retry
    recoverable_models = [m for m in selected_models if m not in DISABLED_MODELS]
    if recoverable_models and _cooldown_round < 2 and (last_error is None or _is_quota_error(last_error) or _is_transient_error(last_error)):
        wait_sec = 30 * (_cooldown_round + 1)
        print(f"[COOLDOWN] Tat ca model Gemini tam cham gioi han phut -> cho {wait_sec}s roi tu dong dich tiep (vong {_cooldown_round + 1}/2)...")
        time.sleep(wait_sec)
        with _MODEL_COOLDOWN_LOCK:
            for m in recoverable_models:
                _MODEL_COOLDOWN_UNTIL.pop(m, None)
            _persist_shared_cooldowns_locked()
        return translate_batch(
            batch,
            previous_context=previous_context,
            source_language=effective_source,
            translation_model=translation_model,
            target_language=effective_target,
            translation_tone=translation_tone,
            next_context=next_context,
            _cooldown_round=_cooldown_round + 1,
        )

    if _local_fallback_active():
        print(
            "\nTat ca Gemini hien tai deu khong dung duoc."
        )
        print(
            "Chuyen sang local NLLB..."
        )

        return translate_batch_local(
            batch,
            previous_context,
            source_language=effective_source,
            target_language=effective_target,
        )

    raise RuntimeError(
        "Tat ca Gemini deu khong kha dung va "
        "LOCAL_TRANSLATION_FALLBACK dang tat."
    ) from last_error


# =========================================================
# CHECKPOINT
# =========================================================

def _read_checkpoint_json(path):
    if not path or not os.path.exists(path):
        return None
    try:
        with open(path, "r", encoding="utf-8") as file:
            data = json.load(file)
        return data if isinstance(data, dict) else None
    except Exception as error:
        print(f"Checkpoint doc loi ({path}): {error}")
        return None


def load_checkpoint(
    source_hash,
    subtitles=None,
    target_language=None,
):
    data = _read_checkpoint_json(CHECKPOINT_FILE)
    if data is None:
        bak_path = f"{CHECKPOINT_FILE}.bak"
        data = _read_checkpoint_json(bak_path)
        if data is not None:
            print(f"[CHECKPOINT RECOVERY] Phuc hoi tu ban sao luu: {bak_path}")
    if data is None:
        return []

    effective_target = str(target_language or TARGET_LANGUAGE or "vi").strip().lower()
    saved_target = str(data.get("target_language") or "").strip().lower()
    if saved_target and saved_target != effective_target:
        print(f"Ngon ngu dich thay doi ({saved_target} -> {effective_target}) -> tao checkpoint moi.")
        return []

    items = data.get("translations", [])
    if not isinstance(items, list) or not items:
        return []

    if data.get("source_hash") == source_hash:
        print(f"Checkpoint hop le (khop hash): {len(items)} cau")
        return items

    # Smart partial recovery: keep every previously translated line whose original_text matches!
    if subtitles:
        by_text = {}
        for item in items:
            if not isinstance(item, dict):
                continue
            orig = " ".join(str(item.get("original_text") or "").strip().split())
            trans = str(item.get("translated_text") or "").strip()
            if orig and trans:
                by_text[orig] = trans
        recovered = []
        for sub in subtitles:
            orig = " ".join(str(sub.get("text") or "").strip().split())
            if orig in by_text:
                recovered.append({
                    "id": int(sub["id"]),
                    "start": sub.get("start", ""),
                    "end": sub.get("end", ""),
                    "original_text": sub.get("text", ""),
                    "translated_text": by_text[orig],
                })
        if recovered:
            print(f"[CHECKPOINT SMART RESUME] Giu lai {len(recovered)}/{len(subtitles)} cau da dich truoc do.")
            return recovered

    print("Input SRT da thay doi va khong co cau trung -> tao checkpoint moi.")
    return []


def save_checkpoint(
    translations,
    source_hash,
    target_language=None,
):
    ensure_parent(
        CHECKPOINT_FILE
    )

    effective_target = str(target_language or TARGET_LANGUAGE or "vi").strip().lower()
    data = {
        "job": JOB_NAME,
        "source_file": INPUT_SRT,
        "source_hash": source_hash,
        "target_language": effective_target,
        "model": "mixed-fallback",
        "gemini_models": GEMINI_MODELS,
        "local_fallback": LOCAL_FALLBACK_ENABLED,
        "translations": translations,
    }

    # Backup previous valid checkpoint before replacing (survives power cut)
    bak_file = f"{CHECKPOINT_FILE}.bak"
    if os.path.isfile(CHECKPOINT_FILE) and os.path.getsize(CHECKPOINT_FILE) > 10:
        try:
            shutil.copy2(CHECKPOINT_FILE, bak_file)
        except OSError:
            pass

    # Write + flush + fsync + atomic replace so sudden PC shutdown never corrupts progress
    temporary_file = f"{CHECKPOINT_FILE}.tmp"
    with open(
        temporary_file,
        "w",
        encoding="utf-8"
    ) as file:
        json.dump(
            data,
            file,
            ensure_ascii=False,
            separators=(",", ":")
        )
        file.flush()
        try:
            os.fsync(file.fileno())
        except OSError:
            pass

    os.replace(
        temporary_file,
        CHECKPOINT_FILE
    )


# =========================================================
# TRANSLATE ALL
# =========================================================


def _clean_speaker_label(raw: str) -> str:
    label = re.sub(r"[\r\n\t]+", " ", str(raw or "")).strip().strip(":：\"'“”")
    if not label:
        return ""
    low = label.lower()
    if low in {
        "narrator", "narration", "voiceover", "none", "null", "unknown", "n/a",
        "người dẫn chuyện", "dẫn chuyện", "thuyết minh", "lời dẫn", "kể chuyện",
    }:
        return ""
    return label[:36]


def _save_speaker_roles(translated):
    roles_out = {
        str(int(item["id"])): item["speaker"]
        for item in (translated or [])
        if isinstance(item, dict) and item.get("speaker") in {"male", "female"}
    }
    names_out = {}
    for item in (translated or []):
        if isinstance(item, dict) and "speaker_name" in item:
            names_out[str(int(item["id"]))] = _clean_speaker_label(item.get("speaker_name") or "")
    try:
        base_dir = Path(OUTPUT_SRT).resolve().parent
        if roles_out:
            roles_path = base_dir / "speaker_roles.json"
            ensure_parent(str(roles_path))
            tmp_roles = roles_path.with_name(roles_path.name + ".tmp")
            tmp_roles.write_text(json.dumps(roles_out, ensure_ascii=False, indent=2), encoding="utf-8")
            os.replace(tmp_roles, roles_path)
        if names_out:
            names_path = base_dir / "speaker_names.json"
            ensure_parent(str(names_path))
            tmp_names = names_path.with_name(names_path.name + ".tmp")
            tmp_names.write_text(json.dumps(names_out, ensure_ascii=False, indent=2), encoding="utf-8")
            os.replace(tmp_names, names_path)
    except OSError:
        pass


def _heuristic_speaker_names(cues: list[dict], speaker_roles: dict[str, str] | None = None) -> dict[str, str]:
    """Deterministic fallback speaker-name tagging when AI API is offline."""
    roles = speaker_roles or {}
    out: dict[str, str] = {}
    narration_re = re.compile(
        r"^(nhiều năm sau|sau đó|vài năm sau|cho đến khi|giờ lại|bỗng nhiên|từ đó|"
        r"ngày xưa|một hôm|hóa ra|kết quả là|cuối cùng|trong lúc đó|lúc này|"
        r"trên đường đi|nhìn thấy|cậu ấy|cô ấy|anh ấy|họ đã|người đó)\b",
        re.IGNORECASE,
    )
    for idx, cue in enumerate(cues, start=1):
        cid = str(cue.get("id") or idx)
        text = str(cue.get("text") or "").strip()
        if not text:
            out[cid] = ""
            continue
        # Already has explicit "Name: ..." prefix -> leave empty so formatter doesn't duplicate
        if re.match(r"^[^:：\n]{1,28}\s*[:：]\s*[\"'“]", text):
            out[cid] = ""
            continue
        if narration_re.match(text):
            out[cid] = ""
            continue
        low = text.lower()
        if re.search(r"\b(bố ơi|ba ơi|cha ơi|mẹ ơi|má ơi|dạ\b|vâng ạ|con với|con xin|con không)", low):
            out[cid] = "Con"
        elif re.search(r"\b(con trai|con gái|các con|đi thôi.*ông nội|con ơi)\b", low):
            out[cid] = "Tôi"
        elif re.search(r"\b(sư phụ|thầy ơi|thưa thầy|đệ tử|tiểu đệ)\b", low):
            out[cid] = "Đệ tử"
        elif re.search(r"\b(tao|tôi|mình|em|anh|cháu)\b", low):
            out[cid] = "Tôi"
        elif roles.get(cid) == "female":
            out[cid] = "Nhân vật nữ"
        elif roles.get(cid) == "male":
            out[cid] = "Nhân vật nam"
        else:
            out[cid] = ""
    return out


def tag_speaker_names_for_cues(
    cues: list[dict],
    *,
    video_title: str = "",
    speaker_roles: dict[str, str] | None = None,
) -> dict[str, str]:
    """Tag Vietnamese SRT cues with concise speaker/subject labels (Tôi, Con trai, Bố...) or '' for narration."""
    if not cues:
        return {}
    if _is_offline_mode():
        return _heuristic_speaker_names(cues, speaker_roles)
    if not OAUTH_CREDENTIALS and client is None and not _get_groq_api_key():
        return _heuristic_speaker_names(cues, speaker_roles)

    roles = speaker_roles or {}
    result_map: dict[str, str] = {}
    chunk_size = 100
    for start in range(0, len(cues), chunk_size):
        chunk = cues[start : start + chunk_size]
        payload = [
            {
                "id": int(c.get("id") or (start + i + 1)),
                "text": str(c.get("text") or "").strip(),
                **({"gender_hint": roles[str(c.get("id") or (start + i + 1))]} if str(c.get("id") or (start + i + 1)) in roles else {}),
            }
            for i, c in enumerate(chunk)
        ]
        prompt = f"""Bạn là biên tập viên phụ đề kịch bản tiếng Việt.
Đọc danh sách các câu phụ đề theo thứ tự thời gian dưới đây và gắn chủ ngữ / vai nhân vật nói cho từng câu để xuất SRT dạng kịch bản tự nhiên giống ví dụ:
- Câu dẫn chuyện / thuyết minh: "speaker_name": "" (để rỗng)
- Câu thoại trực tiếp của nhân vật: "speaker_name": tên hoặc vai ngắn gọn nhất quán xuyên suốt video (ví dụ: "Tôi", "Con trai", "Bố", "Mẹ", "Long Tiểu Mãn", "Bạn cùng bàn", "Sư phụ", "Đệ tử").

TIÊU ĐỀ VIDEO: {video_title or "(Không có)"}

DANH SÁCH CÂU:
{json.dumps(payload, ensure_ascii=False)}

QUY TẮC:
- Trả về đúng đủ tất cả ID, chỉ trả JSON hợp lệ, không Markdown, không giải thích.
- Tên vai/chủ ngữ ngắn gọn 1–4 từ tiếng Việt, thống nhất xuyên suốt các câu.
- Nếu 1 câu là lời kể / dẫn truyện ở ngôi thứ 3 hoặc dòng chuyển cảnh ("Nhiều năm sau", "Cho đến khi...", "Giờ lại trở thành..."), để "speaker_name": "".

OUTPUT JSON:
{{"speakers": [{{"id": 1, "speaker_name": ""}}, {{"id": 2, "speaker_name": "Tôi"}}]}}
""".strip()

        parsed_list = None
        for model_name in list(GEMINI_MODELS):
            if not model_name or _is_model_exhausted(model_name):
                continue
            try:
                raw_txt = (
                    _oauth_generate_content(model_name, prompt)
                    if OAUTH_CREDENTIALS
                    else client.models.generate_content(
                        model=model_name,
                        contents=prompt,
                        config=types.GenerateContentConfig(temperature=0.1, response_mime_type="application/json"),
                    ).text
                )
                cleaned = (raw_txt or "").strip()
                if cleaned.startswith("```"):
                    cleaned = re.sub(r"^```(?:json)?\s*", "", cleaned)
                    cleaned = re.sub(r"\s*```$", "", cleaned)
                data = json.loads(cleaned)
                items = data.get("speakers") if isinstance(data, dict) else data
                if isinstance(items, list):
                    parsed_list = items
                    break
            except Exception:
                continue

        if parsed_list is None and _get_groq_api_key():
            try:
                raw_groq = _groq_generate_content(prompt)
                cleaned = (raw_groq or "").strip()
                if cleaned.startswith("```"):
                    cleaned = re.sub(r"^```(?:json)?\s*", "", cleaned)
                    cleaned = re.sub(r"\s*```$", "", cleaned)
                data = json.loads(cleaned)
                items = data.get("speakers") if isinstance(data, dict) else data
                if isinstance(items, list):
                    parsed_list = items
            except Exception:
                pass

        if parsed_list:
            for row in parsed_list:
                if isinstance(row, dict) and "id" in row:
                    result_map[str(int(row["id"]))] = _clean_speaker_label(row.get("speaker_name") or "")
        else:
            result_map.update(_heuristic_speaker_names(chunk, roles))

    return result_map

_SUSPECT_ASR_SOURCE_RE = re.compile(
    r"(撇.{0,3}一夜|看.{0,3}一夜|伸出元首|长相初衷|深厚的优异|心挥意冷|气喘虚虚|恶欲相向|不过一切|捡的外卖|豆角的味道|拉鸡的味道|祝大明)"
)


def _polish_translated_line(text: str, original_text: str = "", target_language: str = "vi") -> str:
    """Fast deterministic post-translation cleanup (0ms, 0 API tokens)."""
    cleaned = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", "", str(text or "")).strip()
    # Strip accidental echoed line prefix such as "12: " or "12) "
    cleaned = re.sub(r"^\d{1,4}\s*[:)\]]\s+", "", cleaned)
    cleaned = re.sub(r"[ \t]{2,}", " ", cleaned).strip()
    if len(cleaned) >= 2 and cleaned[0] == cleaned[-1] and cleaned[0] in {'"', "'"} and cleaned.count(cleaned[0]) == 2:
        cleaned = cleaned[1:-1].strip()
    if str(target_language or "vi").strip().lower() == "vi":
        # Unambiguous natural Vietnamese fixes
        cleaned = re.sub(r"\bmì gà cay\b", "mì cay", cleaned)
        cleaned = re.sub(r"\bMì gà cay\b", "Mì cay", cleaned)
        if original_text and re.search(r"撇.{0,3}一夜", original_text):
            cleaned = re.sub(r"cả đêm\b", "một cái", cleaned, flags=re.IGNORECASE)
        if original_text and ("琴鼓" in original_text or "迷琴骨" in original_text or "琴骨" in original_text):
            cleaned = re.sub(r"\bCầm Cổ\b", "Tình Cổ", cleaned)
            cleaned = re.sub(r"\bcầm cổ\b", "tình cổ", cleaned)
        # Fix common Chinese-to-Vietnamese meme/food mistranslations
        if original_text and "生瓜蛋" in original_text:
            cleaned = re.sub(r"\bdưa chuột muối\b", "dưa non", cleaned)
            cleaned = re.sub(r"\bDưa chuột muối\b", "Dưa non", cleaned)
        if original_text and "白菜" in original_text and "包菜" not in original_text and "卷心菜" not in original_text:
            cleaned = re.sub(r"\bbắp cải\b", "cải thảo", cleaned)
            cleaned = re.sub(r"\bBắp cải\b", "Cải thảo", cleaned)
        # Fix mechanical Vietnamese LLM stutters (e.g. "Tôi mới khó khăn lắm mới...")
        cleaned = re.sub(
            r"\b(tôi|anh|em|cậu|bạn|tao|mình|hắn|nó|cô ấy|anh ấy)\s+mới\s+(khó khăn lắm|vất vả lắm|chật vật lắm)\s+mới\b",
            r"\1 \2 mới",
            cleaned,
            flags=re.IGNORECASE,
        )
        cleaned = re.sub(r"\b(mới|đã|là|của)\s+\1\b", r"\1", cleaned, flags=re.IGNORECASE)
    return cleaned


def _dedupe_adjacent_overlap(translated: list[dict]) -> int:
    """Trim duplicated trailing phrase on line k when line k+1 repeats that exact suffix."""
    fixed = 0
    for idx in range(len(translated) - 1):
        cur = str(translated[idx].get("translated_text") or "").strip()
        nxt = str(translated[idx + 1].get("translated_text") or "").strip()
        nxt_core = nxt.rstrip(".,!?… ").strip()
        if len(nxt_core) < 10 or len(cur) <= len(nxt_core) + 4:
            continue
        cur_core = cur.rstrip(".,!?… ").strip()
        if cur_core.casefold().endswith(nxt_core.casefold()):
            trimmed = cur_core[: len(cur_core) - len(nxt_core)].rstrip(" ,;:-—")
            if len(trimmed) >= 4:
                translated[idx]["translated_text"] = trimmed + ","
                fixed += 1
    return fixed


_QA_CJK_RE = re.compile(r"[\u4e00-\u9fff]")
_QA_STUTTER_RE = re.compile(
    r"\b(mới|lại|cũng|vẫn|đã|sẽ|đang)\s+\S+(?:\s+\S+){0,3}\s+\1\b|\b(mới|đã|là|của)\s+\1\b",
    re.IGNORECASE,
)
_QA_CALQUE_RE = re.compile(
    r"(?:\b(?:tổng cộng|toàn bộ|tất cả)\s+(?:cậu|anh|em|bạn|tôi|ông|bà|họ)\b"
    r"|\bai\s+.{1,25}\s+bao nhiêu\s+(?:thế|vậy)\b"
    r"|\b(?:món|cái|thứ|đồ)\s+\S+\s+này\s+khách sáo\b)",
    re.IGNORECASE,
)


def _has_suspicious_vi_qa_pattern(orig: str, tr: str) -> bool:
    if orig and tr and len(tr) > max(90, len(orig) * 6):
        return True
    if orig and tr and len(_QA_CJK_RE.findall(orig)) >= 5 and len(tr.split()) <= 1:
        return True
    if tr and (_QA_STUTTER_RE.search(tr) or _QA_CALQUE_RE.search(tr)):
        return True
    return False


def _call_qa_llm(qa_prompt: str, translation_model: str | None = None) -> str:
    raw_text = ""
    selected_models = (
        list(dict.fromkeys([translation_model, *GEMINI_MODELS]))
        if translation_model
        else list(GEMINI_MODELS)
    )
    for model_name in selected_models:
        if not model_name or _is_model_exhausted(model_name):
            continue
        try:
            if _is_groq_model(model_name):
                raw_text = _groq_generate_content(qa_prompt, preferred_model=model_name)
            elif OAUTH_CREDENTIALS:
                raw_text = _oauth_generate_content(model_name, qa_prompt)
            elif client is not None:
                raw_text = client.models.generate_content(
                    model=model_name,
                    contents=qa_prompt,
                    config=types.GenerateContentConfig(
                        temperature=0.1,
                        response_mime_type="application/json",
                    ),
                ).text
            else:
                continue
            if raw_text and raw_text.strip():
                return raw_text
        except Exception:
            continue
    if _get_groq_api_key():
        try:
            return _groq_generate_content(qa_prompt)
        except Exception:
            return ""
    return ""


def _qa_review_dubbing_dialogue(
    translated: list[dict],
    *,
    translation_model: str | None = None,
    target_language: str = "vi",
) -> int:
    """Contextual dubbing QA review for split groups, ASR suspect lines, calques, and short dialogues.
    Returns number of updated lines; never raises.
    """
    eff_target = str(target_language or TARGET_LANGUAGE or "vi").strip().lower()
    if _is_offline_mode() or (not OAUTH_CREDENTIALS and client is None and not _get_groq_api_key()):
        return 0
    if len(translated) < 2:
        return 0

    non_sfx_indices = [
        idx for idx, item in enumerate(translated)
        if not item.get("is_sfx")
    ]
    if not non_sfx_indices:
        return 0

    if eff_target == "vi" and len(non_sfx_indices) <= 50:
        selected_indices = list(non_sfx_indices)
    else:
        flagged_indices: set[int] = set()
        flagged_group_ids: set = set()
        for idx in non_sfx_indices:
            item = translated[idx]
            orig = str(item.get("original_text") or "")
            tr = str(item.get("translated_text") or "")
            is_split = item.get("group_role") not in (None, "solo")
            target_syl = item.get("target_syllables")
            is_overlong = (
                eff_target == "vi"
                and isinstance(target_syl, (int, float))
                and target_syl > 0
                and len(tr.split()) > max(int(target_syl) + 4, int(round(float(target_syl) * 1.65)))
            )
            if (
                is_split
                or is_overlong
                or item.get("asr_signals")
                or item.get("suspect_asr")
                or _SUSPECT_ASR_SOURCE_RE.search(orig)
                or (eff_target == "vi" and _has_suspicious_vi_qa_pattern(orig, tr))
            ):
                flagged_indices.add(idx)
                if item.get("group_id") is not None:
                    flagged_group_ids.add(item["group_id"])
        selected_indices = [
            idx for idx in non_sfx_indices
            if idx in flagged_indices or translated[idx].get("group_id") in flagged_group_ids
        ]

    if not selected_indices:
        return 0

    qa_queue = []
    for idx in selected_indices:
        cur = translated[idx]
        qa_queue.append({
            "_translated_idx": idx,
            "id": int(cur["id"]),
            "group_id": cur.get("group_id"),
            "group_role": cur.get("group_role", "solo"),
            "asr_signals": list(cur.get("asr_signals") or []),
        })

    qa_chunks = dubbing_context.slice_batches_preserving_groups(qa_queue, batch_size=40)
    target_name = TARGET_LANGUAGE_NAMES.get(eff_target, "tiếng Việt")
    brief_ctx = f"\nHỒ SƠ CỐT TRUYỆN & XƯNG HÔ:\n{STORY_BRIEF}\n" if STORY_BRIEF else ""
    gloss_ctx = f"\nTỪ ĐIỂN BẮT BUỘC:\n{GLOSSARY_TEXT}\n" if GLOSSARY_TEXT else ""
    updated = 0

    for chunk in qa_chunks:
        review_items = []
        valid_ids: dict[int, int] = {}
        for q_item in chunk:
            idx = int(q_item["_translated_idx"])
            cur = translated[idx]
            sid = int(cur["id"])
            valid_ids[sid] = idx
            prev_line = translated[idx - 1]["translated_text"] if idx > 0 else ""
            next_line = translated[idx + 1]["translated_text"] if idx + 1 < len(translated) else ""
            row = {
                "id": sid,
                "prev": prev_line,
                "orig": str(cur.get("original_text") or ""),
                "draft": str(cur.get("translated_text") or ""),
                "next": next_line,
            }
            if cur.get("group_role") and cur.get("group_role") != "solo":
                row["group_id"] = cur.get("group_id")
                row["group_role"] = cur.get("group_role")
            if cur.get("asr_signals"):
                row["asr_signals"] = list(cur["asr_signals"])
            if cur.get("target_syllables"):
                row["target_syllables"] = int(cur["target_syllables"])
            review_items.append(row)

        qa_prompt = f"""Bạn là biên tập viên hậu kiểm phụ đề lồng tiếng chuyên nghiệp ({target_name}).
Hãy rà soát kỹ từng câu dựa trên mạch thoại (`prev` / `orig` / `draft` / `next`) để đảm bảo bản dịch chính xác theo ngữ cảnh và tự nhiên như lời nói thật.
{brief_ctx}{gloss_ctx}
NHIỆM VỤ HẬU KIỂM:
1. Kiểm tra độ chính xác ngữ cảnh & sửa lỗi Whisper nghe nhầm: phát hiện từ đồng âm/gần âm vô lý, chữ Latinh lẫn vào thoại (`mixed_script_artifact`), con số vô lý (`numeric_homophone_candidate`), hoặc cấu trúc gãy (`broken_syntax_candidate`), suy luận lại nghĩa thật theo ngữ cảnh rồi sửa `draft`.
2. Kiểm tra tính liền mạch của các câu bị tách (`group_id` với `group_role` = `start`/`cont`/`end`): các vế trong cùng `group_id` khi nối lại phải thành một câu hoàn chỉnh tự nhiên, không bị lặp từ ở điểm nối, không kết thúc bằng dấu chấm sớm hay tự bịa động từ/tân ngữ ở vế `start`/`cont`.
3. Chuẩn hóa khẩu ngữ tiếng Việt để lồng tiếng: loại bỏ cách dịch từng chữ cứng nhắc/kiểu máy, lặp từ dư thừa, giữ nhất quán xưng hô & giới tính nhân vật.
4. Nếu câu có `target_syllables` và `draft` quá dài (vượt xa `target_syllables`, dễ làm voice lồng tiếng bị trễ nhịp/cắt cụt so với chữ trên màn hình), hãy rút gọn `draft` cho súc tích tự nhiên mà vẫn giữ đủ ý chính.
5. Nếu câu `draft` đã chuẩn xác, gọn khớp nhịp và tự nhiên rồi, giữ nguyên `draft`.
6. Chỉ trả JSON hợp lệ, không Markdown, không giải thích.

DỮ LIỆU:
{json.dumps(review_items, ensure_ascii=False)}

OUTPUT JSON:
{{"polished": [{{"id": 1, "text": "Bản dịch chuẩn nhất"}}]}}""".strip()

        raw_text = _call_qa_llm(qa_prompt, translation_model=translation_model)
        if not raw_text:
            continue

        try:
            cleaned = raw_text.strip()
            if cleaned.startswith("```"):
                cleaned = re.sub(r"^```(?:json)?\s*", "", cleaned)
                cleaned = re.sub(r"\s*```$", "", cleaned)
            parsed = json.loads(cleaned)
            items = parsed.get("polished") if isinstance(parsed, dict) else parsed
            if not isinstance(items, list):
                continue
            for row in items:
                if not isinstance(row, dict) or "id" not in row or "text" not in row:
                    continue
                sid = int(row["id"])
                if sid not in valid_ids:
                    continue
                t_idx = valid_ids[sid]
                new_txt = _polish_translated_line(
                    str(row["text"]),
                    original_text=str(translated[t_idx].get("original_text") or ""),
                    target_language=eff_target,
                )
                if not new_txt:
                    continue
                if eff_target not in ("zh", "ja") and _QA_CJK_RE.search(new_txt):
                    continue
                rep_src = str(row.get("repaired_source") or "").strip()
                if rep_src:
                    translated[t_idx]["repaired_source"] = rep_src
                if new_txt != translated[t_idx]["translated_text"]:
                    translated[t_idx]["translated_text"] = new_txt
                    updated += 1
        except Exception:
            continue

    return updated


def _qa_polish_suspect_lines(
    translated: list[dict],
    *,
    translation_model: str | None = None,
    target_language: str = "vi",
) -> int:
    """Contextual dubbing QA pass delegating to _qa_review_dubbing_dialogue.
    Returns number of updated lines; never raises.
    """
    return _qa_review_dubbing_dialogue(
        translated,
        translation_model=translation_model,
        target_language=target_language,
    )


def _enrich_entry_with_analysis(entry: dict, meta: dict | None) -> None:
    if not meta:
        return
    entry.setdefault("group_id", meta.get("group_id"))
    entry.setdefault("group_role", meta.get("group_role", "solo"))
    entry.setdefault("is_sfx", bool(meta.get("is_sfx", False)))
    if "asr_signals" not in entry:
        entry["asr_signals"] = list(meta.get("asr_signals") or [])
    if meta.get("full_utterance") and meta.get("group_role") not in (None, "solo"):
        entry.setdefault("full_utterance", meta["full_utterance"])


def translate_all(
    subtitles,
    source_hash=None,
    translation_model=None,
    target_language=None,
    translation_tone=None,
    auto_context: bool = False,
):
    global STORY_BRIEF, LAST_STORY_BRIEF, DETECTED_GENRE, LAST_DETECTED_GENRE, GLOSSARY_TEXT

    effective_target = str(target_language or TARGET_LANGUAGE or "vi").strip().lower() or "vi"
    if source_hash is None:
        if os.path.exists(
            INPUT_SRT
        ):
            source_hash = (
                get_file_hash(
                    INPUT_SRT
                )
            )
        else:
            raw = json.dumps(
                subtitles,
                ensure_ascii=False,
                sort_keys=True
            )

            source_hash = (
                hashlib.sha256(
                    raw.encode(
                        "utf-8"
                    )
                )
                .hexdigest()
            )

    orig_story_brief = STORY_BRIEF
    orig_last_story_brief = LAST_STORY_BRIEF
    orig_detected_genre = DETECTED_GENRE
    orig_last_detected_genre = LAST_DETECTED_GENRE
    orig_glossary_text = GLOSSARY_TEXT
    restore_context_globals = False

    try:
        has_online_llm = (
            not _is_offline_mode()
            and bool(OAUTH_CREDENTIALS or client is not None or _get_groq_api_key())
        )
        if auto_context and not STORY_BRIEF and len(subtitles) >= 4 and has_online_llm:
            restore_context_globals = True
            try:
                auto_entries = extract_auto_glossary(
                    subtitles,
                    source_language=SOURCE_LANGUAGE,
                    target_language=effective_target,
                    translation_model=translation_model,
                    title=VIDEO_TITLE,
                    existing_glossary=GLOSSARY_TEXT,
                )
                if LAST_STORY_BRIEF:
                    STORY_BRIEF = LAST_STORY_BRIEF
                if LAST_DETECTED_GENRE and not DETECTED_GENRE:
                    DETECTED_GENRE = LAST_DETECTED_GENRE
                if auto_entries:
                    GLOSSARY_TEXT = merge_glossary_entries(GLOSSARY_TEXT, auto_entries)
            except Exception as ctx_err:
                print(f"[AUTO CONTEXT WARN] {ctx_err}")

        analyzed_subtitles = dubbing_context.analyze_and_group_cues(
            subtitles,
            target_language=effective_target,
        )
        analyzed_by_id = {int(item["id"]): item for item in analyzed_subtitles}

        translated = (
            load_checkpoint(
                source_hash,
                subtitles=subtitles,
                target_language=target_language,
            )
        )

        translated.sort(
            key=lambda item:
                int(
                    item["id"]
                )
        )
        for item in translated:
            _enrich_entry_with_analysis(item, analyzed_by_id.get(int(item["id"])))

        completed_ids = {
            int(
                item["id"]
            )
            for item in translated
        }

        remaining = [
            item
            for item in analyzed_subtitles
            if int(
                item["id"]
            )
            not in completed_ids
        ]

        sfx_remaining = [item for item in remaining if item.get("is_sfx")]
        dialogue_remaining = [item for item in remaining if not item.get("is_sfx")]

        total = len(
            subtitles
        )

        print(
            f"\nTong subtitle: {total}"
        )

        print(
            f"Da dich: {len(translated)}"
        )

        print(
            f"Con lai: {len(remaining)}"
        )

        if not remaining:
            _save_speaker_roles(translated)
            return translated

        sfx_label = "[Tiếng động]" if effective_target == "vi" else "[SFX]"
        sfx_entries = []
        for sfx_item in sfx_remaining:
            sfx_entry = {
                "id": int(sfx_item["id"]),
                "start": sfx_item.get("start", ""),
                "end": sfx_item.get("end", ""),
                "original_text": sfx_item.get("text", ""),
                "translated_text": sfx_label,
                "speaker": "",
                "speaker_name": "",
                "is_sfx": True,
                "group_id": sfx_item.get("group_id"),
                "group_role": sfx_item.get("group_role", "solo"),
                "asr_signals": list(sfx_item.get("asr_signals") or []),
            }
            sfx_entries.append(sfx_entry)

        if dialogue_remaining:
            try:
                audio_candidate = Path(OUTPUT_SRT).resolve().parent / "source_16k.wav"
                if audio_candidate.is_file():
                    from services import tts as _tts_pitch

                    pitches = _tts_pitch.estimate_subtitle_pitches(dialogue_remaining, audio_candidate)
                    for item in dialogue_remaining:
                        hz = pitches.get(int(item["id"]))
                        if hz is not None:
                            item["pitch_hz"] = hz
            except Exception:
                pass

            effective_batch_size = min(BATCH_SIZE, 40) if _is_stability_mode() else BATCH_SIZE
            batches = dubbing_context.slice_batches_preserving_groups(
                dialogue_remaining,
                effective_batch_size,
            )
            total_batches = len(batches)

            batch_windows = []
            cursor = 0
            for batch_num, batch in enumerate(batches, start=1):
                end_cursor = cursor + len(batch)
                batch_windows.append((batch, batch_num, cursor, end_cursor))
                cursor = end_cursor

            # Controlled 2-worker parallel pair dispatch on long videos (>= 120 remaining lines) once global story/glossary is locked
            use_parallel_pairs = (
                len(dialogue_remaining) >= 120
                and total_batches >= 3
                and not _is_offline_mode()
                and (bool(STORY_BRIEF) or bool(GLOSSARY_TEXT))
                and os.getenv("REUP_TRANSLATION_PARALLEL", "1").strip().lower() not in {"0", "false", "no", "off"}
            )
            idx_pos = 0
            while idx_pos < len(batch_windows):
                if use_parallel_pairs and idx_pos + 1 < len(batch_windows):
                    selected_windows = [batch_windows[idx_pos], batch_windows[idx_pos + 1]]
                    idx_pos += 2
                else:
                    selected_windows = [batch_windows[idx_pos]]
                    idx_pos += 1

                previous = translated[-10:]
                base_context = "\n".join(
                    f"{item['id']}"
                    + (f" [{item['speaker']}]" if item.get("speaker") in {"male", "female"} else "")
                    + f": {item['translated_text']}"
                    for item in previous
                )

                batch_jobs = []
                for slot, (batch, batch_number, slice_start, slice_end) in enumerate(selected_windows):
                    print("\n==============================")
                    print(f"BATCH {batch_number}/{total_batches}")
                    print(f"ID {batch[0]['id']} -> {batch[-1]['id']}")
                    print("==============================")
                    prev_ctx = base_context
                    if slot == 1:
                        prev_raw = dialogue_remaining[max(0, slice_start - 6) : slice_start]
                        prev_ctx = "\n".join(f"{u['id']}: {u['text']}" for u in prev_raw) or base_context
                    upcoming = dialogue_remaining[slice_end : slice_end + 4]
                    next_ctx = "\n".join(f"{u['id']}: {u['text']}" for u in upcoming)
                    batch_jobs.append((batch, batch_number, prev_ctx, next_ctx))

                try:
                    if len(batch_jobs) == 2:
                        from concurrent.futures import ThreadPoolExecutor

                        def _run_slot(slot_idx: int, job_tuple):
                            if slot_idx == 1:
                                time.sleep(0.35)
                            b, _, pctx, nctx = job_tuple
                            return translate_batch(
                                b,
                                pctx,
                                translation_model=translation_model,
                                target_language=target_language,
                                translation_tone=translation_tone,
                                next_context=nctx,
                            )

                        with ThreadPoolExecutor(max_workers=2) as pool:
                            futs = [pool.submit(_run_slot, s, j) for s, j in enumerate(batch_jobs)]
                            pair_results = [f.result() for f in futs]
                    else:
                        b, _, pctx, nctx = batch_jobs[0]
                        pair_results = [
                            translate_batch(
                                b,
                                pctx,
                                translation_model=translation_model,
                                target_language=target_language,
                                translation_tone=translation_tone,
                                next_context=nctx,
                            )
                        ]
                except Exception:
                    # Giu lai tat ca batch da dich truoc do.
                    save_checkpoint(translated, source_hash, target_language=target_language)
                    raise

                for (batch, batch_number, _, _), translations in zip(batch_jobs, pair_results):
                    translation_map = {
                        int(item["id"]): str(item["text"]).strip()
                        for item in translations
                    }
                    speaker_map = {
                        int(item["id"]): str(item.get("speaker") or "").strip().lower()
                        for item in translations
                        if str(item.get("speaker") or "").strip().lower() in {"male", "female"}
                    }
                    speaker_name_map = {
                        int(item["id"]): _clean_speaker_label(item.get("speaker_name") or "")
                        for item in translations
                        if "speaker_name" in item
                    }
                    suspect_map = {
                        int(item["id"]): bool(item.get("suspect_asr"))
                        for item in translations
                        if item.get("suspect_asr")
                    }
                    repaired_source_map = {
                        int(item["id"]): str(item.get("repaired_source") or "").strip()
                        for item in translations
                        if str(item.get("repaired_source") or "").strip()
                    }

                    for original in batch:
                        subtitle_id = int(original["id"])
                        vietnamese = _polish_translated_line(
                            translation_map[subtitle_id],
                            original_text=str(original.get("text") or ""),
                            target_language=target_language or TARGET_LANGUAGE,
                        )
                        entry = {
                            "id": subtitle_id,
                            "start": original.get("start", ""),
                            "end": original.get("end", ""),
                            "original_text": original["text"],
                            "translated_text": vietnamese,
                            "group_id": original.get("group_id"),
                            "group_role": original.get("group_role", "solo"),
                            "is_sfx": False,
                            "asr_signals": list(original.get("asr_signals") or []),
                        }
                        if original.get("full_utterance") and original.get("group_role") not in (None, "solo"):
                            entry["full_utterance"] = original["full_utterance"]
                        if subtitle_id in repaired_source_map:
                            entry["repaired_source"] = repaired_source_map[subtitle_id]
                        if subtitle_id in speaker_map:
                            entry["speaker"] = speaker_map[subtitle_id]
                        if subtitle_id in speaker_name_map:
                            entry["speaker_name"] = speaker_name_map[subtitle_id]
                        if subtitle_id in suspect_map:
                            entry["suspect_asr"] = True
                        translated.append(entry)

                translated.sort(key=lambda item: int(item["id"]))

                # Save sau moi batch/cap batch de co the resume.
                save_checkpoint(
                    translated,
                    source_hash,
                    target_language=target_language,
                )
                if callable(PROGRESS_CALLBACK):
                    try:
                        PROGRESS_CALLBACK(len(translated), total)
                    except Exception:
                        pass

                print(f"Tien do: {len(translated)}/{total}")

                if batch_jobs[-1][1] % 20 == 0:
                    gc.collect()
                time.sleep(0.08)

        if sfx_entries:
            translated.extend(sfx_entries)
            translated.sort(key=lambda item: int(item["id"]))
            save_checkpoint(
                translated,
                source_hash,
                target_language=target_language,
            )

        # Second-pass guard: retry any empty line or line still containing CJK characters
        if effective_target not in ("zh", "ja"):
            cjk_re = re.compile(r"[\u4e00-\u9fff]")
            broken = [
                {
                    "id": int(item["id"]),
                    "start": item.get("start", ""),
                    "end": item.get("end", ""),
                    "text": item["original_text"],
                    **({"group_id": item["group_id"], "group_role": item.get("group_role", "solo")} if item.get("group_id") is not None else {}),
                    **({"asr_signals": list(item["asr_signals"])} if item.get("asr_signals") else {}),
                }
                for item in translated
                if not item.get("is_sfx")
                and (
                    not str(item.get("translated_text") or "").strip()
                    or cjk_re.search(str(item.get("translated_text") or ""))
                )
            ]
            if broken:
                print(f"[TRANSLATE REPAIR] Retrying {len(broken)} untranslated/CJK line(s)...")
                try:
                    repaired = translate_batch(
                        broken[:25],
                        "",
                        translation_model=translation_model,
                        target_language=target_language,
                    )
                    repaired_map = {int(r["id"]): str(r["text"]).strip() for r in repaired if str(r.get("text") or "").strip()}
                    repaired_src_map = {
                        int(r["id"]): str(r.get("repaired_source") or "").strip()
                        for r in repaired
                        if str(r.get("repaired_source") or "").strip()
                    }
                    for item in translated:
                        sid = int(item["id"])
                        if sid in repaired_map and not cjk_re.search(repaired_map[sid]):
                            item["translated_text"] = repaired_map[sid]
                            if sid in repaired_src_map:
                                item["repaired_source"] = repaired_src_map[sid]
                    save_checkpoint(translated, source_hash, target_language=target_language)
                except Exception as repair_err:
                    print(f"[TRANSLATE REPAIR WARN] {repair_err}")

        # Third-pass contextual QA: review split groups, ASR signals, calques, and short dialogues
        try:
            polished_count = _qa_polish_suspect_lines(
                translated,
                translation_model=translation_model,
                target_language=effective_target,
            )
            if polished_count:
                print(f"[TRANSLATE QA] Da hau kiem va chuan hoa {polished_count} cau nghi ngo.")
                save_checkpoint(translated, source_hash, target_language=target_language)
        except Exception as qa_err:
            print(f"[TRANSLATE QA WARN] {qa_err}")

        try:
            continuity_fixed = dubbing_context.polish_split_group_continuity(translated)
            deduped = _dedupe_adjacent_overlap(translated)
            if continuity_fixed or deduped:
                print(
                    f"[TRANSLATE QA] Da chuan hoa lien mach {continuity_fixed} doan, "
                    f"loai bo {deduped} ve lap."
                )
                save_checkpoint(translated, source_hash, target_language=target_language)
        except Exception:
            pass

        _save_speaker_roles(translated)
        return translated
    finally:
        if restore_context_globals:
            STORY_BRIEF = orig_story_brief
            LAST_STORY_BRIEF = orig_last_story_brief
            DETECTED_GENRE = orig_detected_genre
            LAST_DETECTED_GENRE = orig_last_detected_genre
            GLOSSARY_TEXT = orig_glossary_text


# =========================================================
# SAVE SRT
# =========================================================

def save_srt(
    subtitles,
    output_path
):
    ensure_parent(
        output_path
    )

    subtitles = sorted(
        subtitles,
        key=lambda item:
            int(
                item["id"]
            )
    )

    with open(
        output_path,
        "w",
        encoding="utf-8-sig"
    ) as file:
        for index, item in enumerate(
            subtitles,
            start=1
        ):
            file.write(
                f"{index}\n"
            )

            file.write(
                f"{item.get('start', '')} --> "
                f"{item.get('end', '')}\n"
            )

            file.write(
                f"{item['translated_text']}"
                f"\n\n"
            )

    print(
        "\nDa tao Vietnamese SRT:"
    )

    print(
        output_path
    )


# =========================================================
# SAVE DEBUG JSON
# =========================================================

def save_json(
    subtitles,
    output_path
):
    ensure_parent(
        output_path
    )

    with open(
        output_path,
        "w",
        encoding="utf-8"
    ) as file:
        json.dump(
            subtitles,
            file,
            ensure_ascii=False,
            indent=2
        )


# =========================================================
# AUTO CHARACTER / HÁN VIỆT GLOSSARY EXTRACTION
# =========================================================

def parse_glossary_lines(glossary: str | list | None) -> list[dict[str, str]]:
    """Parse user or AI glossary into normalized [{source, target}] entries."""
    entries: list[dict[str, str]] = []
    seen: set[str] = set()
    if not glossary:
        return entries
    if isinstance(glossary, list):
        raw_items = glossary
    else:
        raw_items = [line.strip() for line in str(glossary).splitlines() if line.strip()]
    for item in raw_items:
        src = ""
        tgt = ""
        if isinstance(item, dict):
            src = str(item.get("source") or "").strip()
            tgt = str(item.get("target") or "").strip()
        else:
            line = str(item).strip()
            if not line or line.startswith("#"):
                continue
            for sep in ("=>", "->", "=", ":", "＝"):
                if sep in line:
                    left, right = line.split(sep, 1)
                    src = left.strip()
                    tgt = right.strip()
                    break
        if not src or not tgt:
            continue
        key = src.casefold()
        if key in seen:
            continue
        seen.add(key)
        entries.append({"source": src, "target": tgt})
    return entries


def merge_glossary_entries(
    user_glossary: str | list | None,
    auto_entries: list[dict[str, str]] | None,
) -> str:
    """Merge user-defined glossary with AI-detected entries (user entries win)."""
    merged = parse_glossary_lines(user_glossary)
    seen = {item["source"].casefold() for item in merged}
    for item in auto_entries or []:
        if not isinstance(item, dict):
            continue
        src = str(item.get("source") or "").strip()
        tgt = str(item.get("target") or "").strip()
        if not src or not tgt or src.casefold() in seen:
            continue
        seen.add(src.casefold())
        merged.append({"source": src, "target": tgt})
    return "\n".join(f"{item['source']} = {item['target']}" for item in merged)


def _sample_dialogue_for_glossary(subtitles, max_lines: int = 120, max_chars: int = 5800) -> str:
    """Sample beginning, middle, and end lines from subtitles so late-introduced characters are caught too."""
    lines: list[str] = []
    for sub in subtitles or []:
        if isinstance(sub, dict):
            txt = str(sub.get("text") or "").strip()
        else:
            txt = str(sub or "").strip()
        if txt:
            lines.append(txt)
    if not lines:
        return ""
    if len(lines) <= max_lines:
        chosen = lines
    else:
        head_n = max_lines // 2
        mid_n = max_lines // 4
        tail_n = max_lines - head_n - mid_n
        mid_start = max(head_n, (len(lines) - mid_n) // 2)
        chosen = lines[:head_n] + lines[mid_start : mid_start + mid_n] + lines[-tail_n:]
    out: list[str] = []
    total = 0
    for idx, line in enumerate(chosen, 1):
        piece = f"{idx}. {line}"
        if total + len(piece) > max_chars and out:
            break
        out.append(piece)
        total += len(piece) + 1
    return "\n".join(out)


def extract_auto_glossary(
    subtitles,
    *,
    source_language: str | None = None,
    target_language: str | None = None,
    translation_model: str | None = None,
    title: str = "",
    existing_glossary: str | list | None = None,
) -> list[dict[str, str]]:
    """Use Gemini to auto-detect character names, titles, sects, and terms from dialogue
    and automatically assign natural, consistent Hán Việt (or target language) names.
    Never raises on network/offline failure — returns [] safely.
    """
    global LAST_STORY_BRIEF, LAST_DETECTED_GENRE
    LAST_STORY_BRIEF = ""
    LAST_DETECTED_GENRE = ""
    dialogue_sample = _sample_dialogue_for_glossary(subtitles)
    clean_title = str(title or "").strip()
    if not dialogue_sample and not clean_title:
        return []
    kw_genre, _ = detect_video_genre_profile(f"{clean_title}\n{dialogue_sample}")
    if kw_genre:
        LAST_DETECTED_GENRE = kw_genre
    if _is_offline_mode():
        return []
    if not OAUTH_CREDENTIALS and client is None and not _get_groq_api_key():
        return []

    effective_target = str(target_language or TARGET_LANGUAGE or "vi").strip().lower() or "vi"
    target_name = TARGET_LANGUAGE_NAMES.get(effective_target, "tiếng Việt")
    existing_entries = parse_glossary_lines(existing_glossary)
    existing_block = (
        "\nTỪ ĐIỂN NGƯỜI DÙNG ĐÃ NHẬP (giữ nguyên, không ghi đè):\n"
        + "\n".join(f"{e['source']} = {e['target']}" for e in existing_entries)
        if existing_entries
        else ""
    )

    han_viet_rule = (
        "- Với tiếng Việt: TỰ ĐỘNG đặt tên theo âm Hán Việt chuẩn, hay, đúng văn phong phim/truyện Trung (ví dụ: 萧炎 = Tiêu Viêm, 林凡 = Lâm Phàm, 顾总 = Cố Tổng, 沈小姐 = Thẩm Tiểu Thư, 斗气 = Đấu Khí, 筑基 = Trúc Cơ).\n"
        "- Nếu Whisper phiên âm sai nhẹ hoặc ra âm đồng âm (vd tên nhân vật bị nhận sai chữ Hán), vẫn nhận diện tên gốc xuất hiện trong thoại và gán đúng 1 tên Hán Việt thống nhất.\n"
        "- Nếu thoại không có tên riêng tiếng Trung mà chỉ có biệt danh/tên nước ngoài, giữ tên chuẩn hoặc đặt tên Hán Việt/Việt hóa phù hợp nhất quán."
        if effective_target == "vi"
        else f"- Translate or transliterate character names, titles, and series terms consistently into natural {target_name}."
    )

    prompt = f"""Bạn là chuyên gia biên tập phim & từ điển nhân vật (Series Glossary) sang {target_name}.

NHIỆM VỤ:
Đọc tiêu đề và lời thoại đầu-giữa-cuối dưới đây, thực hiện đồng thời 3 việc:
1. Phân loại trường `"genre"` đúng nội dung video (chọn 1 trong: `"xianxia"` [tu tiên/tiên hiệp/huyền huyễn], `"drama"` [tổng tài/hào môn/ngôn tình], `"system_reborn"` [hệ thống/trọng sinh/xuyên không/mạt thế], `"historical_palace"` [cổ trang/cung đấu/giang hồ], `"campus_daily"` [học đường/ký túc xá/đời thường], `"general"` [khác]).
2. Trích xuất tên nhân vật (kể cả biến thể bị Whisper phiên âm lệch âm như 龙小满/龙小曼/龙小们 gom về cùng 1 tên chuẩn), danh xưng (như sư phụ, sư huynh, tiểu đệ, trưởng lão, tổng tài...), địa danh, tông môn, cơ duyên, công pháp, thuật ngữ riêng.
3. Viết trường `"story_brief"` thật ngắn gọn (2-3 dòng bằng {target_name}) nêu rõ:
   - Ngôi kể (POV ngôi 2 'cậu/bạn' hay ngôi 1 'tôi' hay ngôi 3), thể loại nội dung & hệ từ vựng tương ứng.
   - Giới tính thật của từng nhân vật chính (kiểm tra cả đoạn giữa và cuối để biết chính xác nam/nữ, tránh gọi nhầm ở đoạn đầu!).
   - Cặp xưng hô cố định giữa các nhân vật (ví dụ: đồ đệ gọi thầy là 'sư phụ', xưng 'đệ tử/tiểu đệ'; hoặc bạn cùng lớp xưng tôi-cậu).

QUY TẮC:
{han_viet_rule}
- Chỉ trích xuất tên riêng & thuật ngữ thật sự xuất hiện trong lời thoại hoặc tiêu đề (tối đa 35 mục quan trọng nhất).
- KHÔNG đưa từ thông dụng bình thường (như 你好, 谢谢, 妈妈, 爸爸, 老板 nếu không gắn tên riêng).
- Chỉ trả JSON hợp lệ, không Markdown, không giải thích.
{existing_block}

TIÊU ĐỀ VIDEO:
{clean_title or "(Không có)"}

MẪU LỜI THOẠI:
{dialogue_sample or "(Chưa có lời thoại, hãy phân tích từ tiêu đề)"}

OUTPUT JSON:
{{
  "genre": "xianxia",
  "story_brief": "Truyện tu tiên. Nhân vật chính xưng 'đệ tử/tiểu đệ' với thầy ('sư phụ'), gọi đồng môn là 'sư huynh/sư tỷ'.",
  "entries": [
    {{"source": "萧炎", "target": "Tiêu Viêm", "type": "character"}},
    {{"source": "机缘", "target": "cơ duyên", "type": "term"}}
  ]
}}
""".strip()

    selected_models = (
        list(dict.fromkeys([translation_model, *GEMINI_MODELS]))
        if translation_model
        else list(GEMINI_MODELS)
    )
    for model_name in selected_models:
        if not model_name or _is_model_exhausted(model_name):
            continue
        try:
            if _is_groq_model(model_name):
                response_text = _groq_generate_content(prompt, preferred_model=model_name)
            elif OAUTH_CREDENTIALS:
                response_text = _oauth_generate_content(model_name, prompt)
            elif client is not None:
                response_text = client.models.generate_content(
                    model=model_name,
                    contents=prompt,
                    config=types.GenerateContentConfig(
                        temperature=0.1,
                        response_mime_type="application/json",
                    ),
                ).text
            else:
                continue
            cleaned = (response_text or "").strip()
            if cleaned.startswith("```"):
                cleaned = re.sub(r"^```(?:json)?\s*", "", cleaned)
                cleaned = re.sub(r"\s*```$", "", cleaned)
            parsed = json.loads(cleaned)
            if isinstance(parsed, dict):
                brief_val = str(parsed.get("story_brief") or "").strip()
                if brief_val:
                    LAST_STORY_BRIEF = brief_val[:600]
                ai_genre = str(parsed.get("genre") or "").strip().lower()
                if ai_genre in GENRE_DOMAIN_PROFILES:
                    LAST_DETECTED_GENRE = ai_genre
            raw_entries = parsed.get("entries") if isinstance(parsed, dict) else parsed
            if not isinstance(raw_entries, list):
                continue
            results: list[dict[str, str]] = []
            seen: set[str] = {e["source"].casefold() for e in existing_entries}
            for item in raw_entries[:40]:
                if not isinstance(item, dict):
                    continue
                src = str(item.get("source") or "").strip()
                tgt = str(item.get("target") or "").strip()
                entry_type = str(item.get("type") or "character").strip().lower()
                if entry_type not in {"character", "term", "title", "place"}:
                    entry_type = "character"
                if not src or not tgt or src.casefold() in seen:
                    continue
                seen.add(src.casefold())
                results.append({"source": src, "target": tgt, "type": entry_type})
            return results
        except Exception as exc:
            print(f"[AUTO GLOSSARY] Model {model_name} bo qua: {exc}")
            continue
    if _get_groq_api_key():
        try:
            raw_groq = _groq_generate_content(prompt)
            cleaned = (raw_groq or "").strip()
            if cleaned.startswith("```"):
                cleaned = re.sub(r"^```(?:json)?\s*", "", cleaned)
                cleaned = re.sub(r"\s*```$", "", cleaned)
            parsed = json.loads(cleaned)
            if isinstance(parsed, dict):
                brief_val = str(parsed.get("story_brief") or "").strip()
                if brief_val:
                    LAST_STORY_BRIEF = brief_val[:600]
                ai_genre = str(parsed.get("genre") or "").strip().lower()
                if ai_genre in GENRE_DOMAIN_PROFILES:
                    LAST_DETECTED_GENRE = ai_genre
            raw_entries = parsed.get("entries") if isinstance(parsed, dict) else parsed
            if isinstance(raw_entries, list):
                results: list[dict[str, str]] = []
                seen: set[str] = {e["source"].casefold() for e in existing_entries}
                for item in raw_entries[:40]:
                    if not isinstance(item, dict):
                        continue
                    src = str(item.get("source") or "").strip()
                    tgt = str(item.get("target") or "").strip()
                    entry_type = str(item.get("type") or "character").strip().lower()
                    if entry_type not in {"character", "term", "title", "place"}:
                        entry_type = "character"
                    if not src or not tgt or src.casefold() in seen:
                        continue
                    seen.add(src.casefold())
                    results.append({"source": src, "target": tgt, "type": entry_type})
                return results
        except Exception as exc:
            print(f"[AUTO GLOSSARY] Groq bo qua: {exc}")
    return []


# =========================================================
# MAIN
# =========================================================

if __name__ == "__main__":
    print(
        "\n=============================="
    )

    print(
        "BAT DAU DICH LOI THOAI -> TIENG VIET"
    )

    print(
        "=============================="
    )

    print(
        "Models: "
        + " -> ".join(
            GEMINI_MODELS
        )
        + " -> local NLLB"
    )

    print(
        f"Batch: {BATCH_SIZE}"
    )

    subtitles = read_srt(
        INPUT_SRT
    )

    if not subtitles:
        raise RuntimeError(
            "Khong co subtitle Trung."
        )

    source_hash = (
        get_file_hash(
            INPUT_SRT
        )
    )

    translated = (
        translate_all(
            subtitles,
            source_hash
        )
    )

    if (
        len(translated)
        != len(subtitles)
    ):
        raise RuntimeError(
            "So cau dich "
            "khong khop source."
        )

    save_srt(
        translated,
        OUTPUT_SRT
    )

    save_json(
        translated,
        DEBUG_FILE
    )

    print(
        "\nHOAN THANH"
    )
