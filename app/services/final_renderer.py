import gc
import hashlib
import json



import math



import os



import re
import shutil



import subprocess
from functools import lru_cache



from pathlib import Path

try:
    from services import gpu_boost as _gpu_boost
except ImportError:
    from . import gpu_boost as _gpu_boost



def _detached_media_process_kwargs():
    """Keep ffmpeg/ffprobe isolated from the packaged app console on Windows."""
    kwargs = {
        "stdin": subprocess.DEVNULL,
    }
    if os.name == "nt":
        kwargs["creationflags"] = (
            getattr(subprocess, "CREATE_NO_WINDOW", 0)
            | getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)
        )
    return kwargs











# =========================================================



# CONFIG



# pipeline.py se override cac bien nay theo tung job



# =========================================================







VIDEO_PATH = (



    "app/downloads/test2.mp4"



)







VOICE_PATH = (



    "app/output/vietnamese_voice.wav"



)







SRT_PATH = (



    "app/output/vietnamese.srt"



)

RENDER_PROGRESS_CALLBACK = None







REGION_PATH = (



    "app/output/subtitle_region.json"



)







ASS_PATH = (



    "app/output/final.ass"



)







OUTPUT_PATH = (



    "app/output/final.mp4"



)







ORIGINAL_VOLUME = 1.0



ORIGINAL_AUDIO_PATH = None



VOICE_VOLUME = 1.0



PREVIEW_SECONDS = None







# "subtitle" / "voiceover".



# pipeline.py se set bien nay.



RENDER_MODE = None











# =========================================================



# RENDER CONFIG



# =========================================================







NVENC_PRESET = "p1"



NVENC_TUNE = "ll"



NVENC_QP = "23"



NVENC_BFRAMES = "0"







# Vi tri sub Viet trong vung blur.



# 0.50 = chinh giua



# 0.55 = hoi thap hon giua mot chut



SUB_Y_RATIO_IN_BLUR = 0.55







# Subtitle chi duoc chiem toi da bao nhieu % vung blur theo chieu ngang.



SUB_MAX_WIDTH_RATIO = 0.92







# Toi da bao nhieu dong.



MAX_SUB_LINES = 2

# Gioi han ky tu toi da tren moi dong de chu khong bi ep nho hay tran man hinh.
try:
    SUB_MAX_LINE_CHARS = min(60, max(24, int(os.getenv("REUP_SUB_MAX_LINE_CHARS", "38") or 38)))
except (TypeError, ValueError):
    SUB_MAX_LINE_CHARS = 38







# Font.



FONT_NAME = "Arial"



FONT_BOLD = True

# Web jobs may override this while keeping automatic sizing as the default.
FONT_SIZE_OVERRIDE = None
SUBTITLE_STYLE = "minimal"
SUBTITLE_BOX_COLOR = None
SUBTITLE_ANIMATION = "none"
SUBTITLE_HIGHLIGHT_COLOR = "#facc15"
SUBTITLE_KEYWORD_HIGHLIGHT = False
BILINGUAL_BURN_IN = False
BILINGUAL_SOURCE_SRT = None

OUTPUT_ASPECT_RATIO = None
SHORTS_THEME = None
LOGO_SIZE_OVERRIDE = None
LOGO_WIDTH_OVERRIDE = None
LOGO_HEIGHT_OVERRIDE = None
LOGO_X_OVERRIDE = None
LOGO_Y_OVERRIDE = None
LOGO_MODE = "none"
LOGO_SHAPE = "rect"
LOGO_TEXT = None
LOGO_PATH_OVERRIDE = None
BLUR_INTERVALS = []
SECONDARY_SUB_REGION = None
SECONDARY_SUB_BLUR = True
SECONDARY_SUB_STYLE = "box"
SECONDARY_SUB_FONT_SIZE = None
SECONDARY_SUBTITLES = []
MUSIC_PATH = None
MUSIC_VOLUME = 0.25
AUDIO_DUCKING = False
DUCKING_LEVEL = 0.65
VOICE_ENHANCE = "none"
VOICE_LOUDNORM = False
ANTI_REUSE_ENABLED = False
ANTI_REUSE_ZOOM = 1.04
ANTI_REUSE_SPEED = 1.03
ANTI_REUSE_MIRROR = False
ANTI_REUSE_COLOR = False
BLUR_MODE = "blur"
OUTRO_CTA_ENABLED = False
OUTRO_CTA_TEXT = "Đăng ký kênh để xem tập tiếp theo!"
OUTRO_CTA_START = None
FLOATING_TAG_ENABLED = False
FLOATING_TAG_TEXT = None







# Blur subtitle goc.



BLUR_RADIUS = 20

BLUR_POWER = 3





# =========================================================

# BILIBILI WATERMARK CLEANUP

# =========================================================

#

# Muc tieu moi:

# - KHONG them nen den nua.

# - Lam mo cac vung watermark / id / @name cua Bilibili.

# - Sau khi lam mo, overlay text thuong "Lật Chuyện Vietsub"

#   len goc tren trai bang ASS, nen trong suot.

#

# Chi ap dung cho Bilibili. Douyin khong bi anh huong.

# =========================================================



BILIBILI_BRAND_ENABLED = True
# Tự động che ID/watermark độc lập với logo chèn lên video.
AUTO_BRAND_BLUR_ENABLED = False

BILIBILI_BRAND_TEXT = ""

# Logo kenh. Dat tai D:\reup-ai\app\assets\lat_chuyen_logo.png
BILIBILI_LOGO_PATH = "app/assets/lat_chuyen_logo.png"
BILIBILI_LOGO_SIZE_RATIO = 0.10
BILIBILI_LOGO_MIN_SIZE = 82
BILIBILI_LOGO_MAX_SIZE = 150
BILIBILI_LOGO_X_RATIO = 0.025
BILIBILI_LOGO_Y_RATIO = 0.025



# Vi tri dat chu branding (khong phai vung nen den).

BILIBILI_BRAND_REGION = (

    0.040,

    0.035,

    0.26,

    0.080,

)



# Cac vung watermark / ID / @name can lam mo.

# Format: (x, y, width, height) theo ti le frame.

# Các vùng watermark/ID chỉ được dùng khi người dùng bật chế độ tự động.
# Watermark rectangles are measured from the source by watermark_detector.



# Mau chu branding (ASS outline se giup de doc).

BILIBILI_BRAND_FONT_MIN = 24

BILIBILI_BRAND_FONT_MAX = 52











# =========================================================



# HELPERS



# =========================================================







def file_ok(path):



    try:



        path = Path(



            path



        )







        return (



            path.exists()



            and path.is_file()



            and path.stat().st_size > 0



        )







    except Exception:



        return False











@lru_cache(maxsize=1)
def ffmpeg_has_nvenc():
    from services.gpu_boost import probe_h264_encoder

    return probe_h264_encoder("h264_nvenc")


@lru_cache(maxsize=1)
def _ffmpeg_encoders_text() -> str:
    try:
        result = subprocess.run(
            ["ffmpeg", "-hide_banner", "-encoders"],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            check=False,
            **_detached_media_process_kwargs(),
        )
        stdout = getattr(result, "stdout", "") or ""
        stderr = getattr(result, "stderr", "") or ""
        return f"{stdout}{stderr}"
    except OSError:
        return ""


@lru_cache(maxsize=1)
def ffmpeg_has_qsv() -> bool:
    from services.gpu_boost import probe_h264_encoder

    return probe_h264_encoder("h264_qsv")


@lru_cache(maxsize=1)
def ffmpeg_has_amf() -> bool:
    from services.gpu_boost import probe_h264_encoder

    return probe_h264_encoder("h264_amf")


def select_best_h264_encoder() -> str:
    """Choose fastest available H.264 encoder: NVENC > Intel QSV > AMD AMF > CPU libx264."""
    if ffmpeg_has_nvenc():
        return "h264_nvenc"
    if ffmpeg_has_qsv():
        return "h264_qsv"
    if ffmpeg_has_amf():
        return "h264_amf"
    return "libx264"











@lru_cache(maxsize=1)
def ffmpeg_has_cuda_hwaccel():
    """Check whether the selected FFmpeg build advertises CUDA decode support."""
    try:
        result = subprocess.run(
            ["ffmpeg", "-hide_banner", "-hwaccels"],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            check=False,
            **_detached_media_process_kwargs(),
        )
    except OSError:
        return False
    output = (result.stdout or "") + (result.stderr or "")
    return any(line.strip().lower() == "cuda" for line in output.splitlines())


def _with_cuda_video_decode(command):
    """Use NVDEC on the source input; filters can download frames to system RAM."""
    if not ffmpeg_has_cuda_hwaccel() or "-hwaccel" in command:
        return None
    try:
        input_index = command.index("-i")
    except ValueError:
        return None
    accelerated = list(command)
    accelerated[input_index:input_index] = ["-hwaccel", "cuda"]
    return accelerated


def ffmpeg_filter_path(path):



    """

    Tao path an toan cho filter subtitles cua FFmpeg tren Windows.



    QUAN TRONG:

    - Uu tien path relative de tranh drive colon D:

    - Dung forward slash /

    - Neu bat buoc dung absolute Windows path thi chi escape colon 1 lan.



    Loi cu:

        D:\\\reup-ai\\\app\\\\...

    bi FFmpeg tach ':' thanh tham so original_size.

    """



    path_obj = Path(

        path

    )



    # Pipeline cua project truyen ASS_PATH dang relative:

    # app/channels/.../final_voice.ass

    # Giu relative la an toan nhat cho FFmpeg filter parser.

    if not path_obj.is_absolute():



        value = (

            path_obj

            .as_posix()

        )



    else:



        # Neu absolute nam trong cwd, chuyen ve relative.

        # Vi du:

        # D:\reup-ai\app\\... -> app/...

        try:



            value = (

                path_obj

                .resolve()

                .relative_to(

                    Path.cwd().resolve()

                )

                .as_posix()

            )



        except Exception:



            # Truong hop bat buoc phai dung absolute.

            value = str(

                path_obj

            ).replace(

                "\\",

                "/",

            )



            # Windows drive:

            # D:/abc/file.ass -> D\\:/abc/file.ass

            if re.match(

                r"^[A-Za-z]:/",

                value,

            ):



                value = (

                    value[0]

                    + r"\:"

                    + value[2:]

                )



    # Escape quote neu ten folder/file co dau '.

    value = value.replace(

        "'",

        r"\'",

    )



    return value







def get_render_mode():







    if RENDER_MODE in {



        "subtitle",



        "voiceover",



    }:



        return RENDER_MODE







    name = (



        Path(



            OUTPUT_PATH



        )



        .name



        .lower()



    )







    if (



        "voice"



        in name



        or



        "dub"



        in name



    ):



        return "voiceover"







    return "subtitle"











def detect_source_platform():



    """

    Pipeline hien tai khong can sua.



    Bilibili job thuong co BV id trong VIDEO_PATH /

    OUTPUT_PATH / REGION_PATH. Douyin thuong dung numeric aweme id.

    """



    joined = " | ".join(

        [

            str(VIDEO_PATH),

            str(OUTPUT_PATH),

            str(REGION_PATH),

        ]

    )



    if re.search(

        r"(^|[\\\\/])BV[0-9A-Za-z]{6,24}([\\\\/]|$)",

        joined,

        flags=re.IGNORECASE,

    ):

        return "bilibili"



    if re.search(

        r"(^|[\\\\/])\d{12,25}([\\\\/]|$)",

        joined,

    ):

        return "douyin"



    return "unknown"





def get_bilibili_brand_box(

    width,

    height,

):



    if (

        not BILIBILI_BRAND_ENABLED

        or detect_source_platform()

        != "bilibili"

    ):

        return None



    rx, ry, rw, rh = (

        BILIBILI_BRAND_REGION

    )



    x = int(

        round(

            width * rx

        )

    )



    y = int(

        round(

            height * ry

        )

    )



    w = int(

        round(

            width * rw

        )

    )



    h = int(

        round(

            height * rh

        )

    )



    x = int(

        clamp(

            x,

            0,

            max(

                0,

                width - 2,

            ),

        )

    )



    y = int(

        clamp(

            y,

            0,

            max(

                0,

                height - 2,

            ),

        )

    )



    w = int(

        clamp(

            w,

            2,

            width - x,

        )

    )



    h = int(

        clamp(

            h,

            2,

            height - y,

        )

    )



    return {

        "x": x,

        "y": y,

        "width": w,

        "height": h,

    }





def get_bilibili_text_blur_boxes(width, height):
    if not AUTO_BRAND_BLUR_ENABLED:
        return []
    try:
        from services.watermark_detector import detect_watermark_regions
        detected = detect_watermark_regions(VIDEO_PATH)
        source = detected["video"]
        sx = width / source["width"]
        sy = height / source["height"]
        result = []
        for box in detected["boxes"]:
            # Even crop dimensions keep software and GPU encoding paths aligned.
            x = max(0, min(width - 2, int(box["x"] * sx) // 2 * 2))
            y = max(0, min(height - 2, int(box["y"] * sy) // 2 * 2))
            right = min(width // 2 * 2, math.ceil((box["x"] + box["width"]) * sx / 2) * 2)
            bottom = min(height // 2 * 2, math.ceil((box["y"] + box["height"]) * sy / 2) * 2)
            if right > x and bottom > y:
                result.append({"x": x, "y": y, "width": right - x, "height": bottom - y})
        if not result:
            print("[watermark] Khong du bang chung ve ID/watermark o goc tren; bo qua tu dong che.")
        return result
    except Exception as error:
        print(f"[watermark] Chua do duoc ID/watermark, bo qua de tranh che nham: {error}")
        return []


def get_bilibili_logo_path():

    if LOGO_MODE in {"none", "text"}:
        return None

    path = Path(
        BILIBILI_LOGO_PATH
        if LOGO_MODE != "custom"
        else str(LOGO_PATH_OVERRIDE or BILIBILI_LOGO_PATH)
    )

    if path.is_absolute():
        return path

    candidate = Path.cwd() / path
    if file_ok(candidate):
        return candidate

    try:
        project_root = Path(__file__).resolve().parents[2]
        candidate = project_root / path
        if file_ok(candidate):
            return candidate
    except Exception:
        pass

    return Path.cwd() / path


def _probe_logo_dimensions(logo_path):
    if not logo_path:
        return None
    try:
        from PIL import Image
        with Image.open(logo_path) as img:
            if img.width > 0 and img.height > 0:
                return int(img.width), int(img.height)
    except Exception:
        pass
    return None


def _ass_color_from_hex(value, alpha_hex="14"):
    text = str(value or "").strip()
    if len(text) != 7 or not text.startswith("#"):
        return None
    try:
        int(text[1:], 16)
    except ValueError:
        return None
    rr, gg, bb = text[1:3].upper(), text[3:5].upper(), text[5:7].upper()
    return f"&H{alpha_hex}{bb}{gg}{rr}"


_PILL_FONT_CACHE = {}


def _ass_rounded_rect_path(width_px, height_px, radius_px):
    w = max(24, int(round(width_px)))
    h = max(24, int(round(height_px)))
    r = max(6, min(int(round(radius_px)), w // 2, h // 2))
    c = int(round(r * 0.5523))
    return (
        f"m {r} 0 "
        f"l {w - r} 0 "
        f"b {w - r + c} 0 {w} {r - c} {w} {r} "
        f"l {w} {h - r} "
        f"b {w} {h - r + c} {w - r + c} {h} {w - r} {h} "
        f"l {r} {h} "
        f"b {r - c} {h} 0 {h - r + c} 0 {h - r} "
        f"l 0 {r} "
        f"b 0 {r - c} {r - c} 0 {r} 0"
    )


def _measure_pill_box_px(lines, font_size, max_video_w):
    fs = max(16, int(round(font_size)))
    pil_font = _PILL_FONT_CACHE.get(fs)
    if pil_font is None and fs not in _PILL_FONT_CACHE:
        try:
            from PIL import ImageFont
            for candidate in (
                "C:/Windows/Fonts/arialbd.ttf",
                "C:/Windows/Fonts/segoeuib.ttf",
                "C:/Windows/Fonts/arial.ttf",
            ):
                if Path(candidate).is_file():
                    pil_font = ImageFont.truetype(candidate, fs)
                    break
        except Exception:
            pil_font = None
        _PILL_FONT_CACHE[fs] = pil_font

    max_line_w = 0.0
    for line in (lines or [""]):
        raw = str(line or "").strip()
        if not raw:
            continue
        if pil_font is not None:
            try:
                bbox = pil_font.getbbox(raw)
                w = float(bbox[2] - bbox[0])
            except Exception:
                w = float(estimate_text_width(raw, fs)) * 1.05
        else:
            w = float(estimate_text_width(raw, fs)) * 1.05
        if w > max_line_w:
            max_line_w = w

    pad_x = max(24, int(round(fs * 0.62)))
    pad_y = max(14, int(round(fs * 0.34)))
    pill_w = min(int(max_video_w * 0.92), max(int(fs * 3.2), int(round(max_line_w + pad_x * 2))))
    line_h = int(round(fs * 1.18))
    pill_h = int(round(max(1, len(lines or [""])) * line_h + pad_y * 2))
    radius = max(12, min(24, int(round(pill_h * 0.28))))
    return pill_w, pill_h, radius


def _scale_override(val, src_dim, dst_dim):
    if val is None or src_dim <= 0 or dst_dim <= 0 or src_dim == dst_dim:
        return val
    return float(val) * (float(dst_dim) / float(src_dim))


def _get_output_logo_layout(src_width, src_height, out_geom, logo_path=None):
    eff_w = out_geom["target_w"] if out_geom else src_width
    eff_h = out_geom["target_h"] if out_geom else src_height
    if not out_geom or (eff_w == src_width and eff_h == src_height):
        return get_bilibili_logo_layout(eff_w, eff_h, logo_path=logo_path)
    global LOGO_X_OVERRIDE, LOGO_Y_OVERRIDE, LOGO_WIDTH_OVERRIDE, LOGO_HEIGHT_OVERRIDE, LOGO_SIZE_OVERRIDE
    saved = (LOGO_X_OVERRIDE, LOGO_Y_OVERRIDE, LOGO_WIDTH_OVERRIDE, LOGO_HEIGHT_OVERRIDE, LOGO_SIZE_OVERRIDE)
    try:
        LOGO_X_OVERRIDE = _scale_override(saved[0], src_width, eff_w)
        LOGO_Y_OVERRIDE = _scale_override(saved[1], src_height, eff_h)
        LOGO_WIDTH_OVERRIDE = _scale_override(saved[2], src_width, eff_w)
        LOGO_HEIGHT_OVERRIDE = _scale_override(saved[3], src_height, eff_h)
        LOGO_SIZE_OVERRIDE = _scale_override(saved[4], min(src_width, src_height), min(eff_w, eff_h))
        return get_bilibili_logo_layout(eff_w, eff_h, logo_path=logo_path)
    finally:
        LOGO_X_OVERRIDE, LOGO_Y_OVERRIDE, LOGO_WIDTH_OVERRIDE, LOGO_HEIGHT_OVERRIDE, LOGO_SIZE_OVERRIDE = saved


def get_bilibili_logo_layout(width, height, logo_path=None):
    shape = str(LOGO_SHAPE or "rect").strip().lower()
    if shape not in {"rect", "circle"}:
        shape = "rect"
    short_side = min(width, height)

    if shape == "circle":
        if LOGO_SIZE_OVERRIDE:
            size = int(round(float(LOGO_SIZE_OVERRIDE)))
            size = int(clamp(size, 1, max(1, short_side)))
        elif LOGO_WIDTH_OVERRIDE and LOGO_HEIGHT_OVERRIDE:
            size = int(round(min(float(LOGO_WIDTH_OVERRIDE), float(LOGO_HEIGHT_OVERRIDE))))
            size = int(clamp(size, 1, max(1, short_side)))
        else:
            size = int(round(short_side * BILIBILI_LOGO_SIZE_RATIO))
            size = int(clamp(size, BILIBILI_LOGO_MIN_SIZE, BILIBILI_LOGO_MAX_SIZE))
        logo_w = size
        logo_h = size
    else:
        dims = _probe_logo_dimensions(logo_path)
        aspect = (dims[0] / dims[1]) if dims else 1.0
        if LOGO_WIDTH_OVERRIDE and LOGO_HEIGHT_OVERRIDE:
            box_w = float(LOGO_WIDTH_OVERRIDE)
            box_h = float(LOGO_HEIGHT_OVERRIDE)
            if dims:
                scale = min(box_w / dims[0], box_h / dims[1])
                logo_w = max(1, int(round(dims[0] * scale)))
                logo_h = max(1, int(round(dims[1] * scale)))
            else:
                logo_w = max(1, int(round(box_w)))
                logo_h = max(1, int(round(box_h)))
        elif LOGO_WIDTH_OVERRIDE:
            logo_w = max(1, int(round(float(LOGO_WIDTH_OVERRIDE))))
            logo_h = max(1, int(round(logo_w / aspect)))
        elif LOGO_SIZE_OVERRIDE:
            target = float(LOGO_SIZE_OVERRIDE)
            if aspect >= 1.0:
                logo_w = max(1, int(round(target)))
                logo_h = max(1, int(round(target / aspect)))
            else:
                logo_h = max(1, int(round(target)))
                logo_w = max(1, int(round(target * aspect)))
        else:
            default_w = clamp(int(round(short_side * BILIBILI_LOGO_SIZE_RATIO * (1.5 if aspect > 1.25 else 1.0))), BILIBILI_LOGO_MIN_SIZE, max(BILIBILI_LOGO_MIN_SIZE, int(width * 0.38)))
            logo_w = max(1, int(default_w))
            logo_h = max(1, int(round(logo_w / aspect)))

        if logo_w > width:
            scale = width / logo_w
            logo_w = max(1, int(width))
            logo_h = max(1, int(round(logo_h * scale)))
        if logo_h > height:
            scale = height / logo_h
            logo_h = max(1, int(height))
            logo_w = max(1, int(round(logo_w * scale)))
        size = max(logo_w, logo_h)

    x = (
        int(round(float(LOGO_X_OVERRIDE)))
        if LOGO_X_OVERRIDE is not None
        else int(round(width * BILIBILI_LOGO_X_RATIO))
    )
    y = (
        int(round(float(LOGO_Y_OVERRIDE)))
        if LOGO_Y_OVERRIDE is not None
        else int(round(height * BILIBILI_LOGO_Y_RATIO))
    )

    x = int(clamp(x, 0, max(0, width - logo_w)))
    y = int(clamp(y, 0, max(0, height - logo_h)))

    return {
        "x": x,
        "y": y,
        "size": size,
        "width": logo_w,
        "height": logo_h,
        "shape": shape,
    }


def get_bilibili_brand_font_size(

    video_width,

    video_height,

    box_height,

):



    short_side = min(

        video_width,

        video_height,

    )



    size = min(

        short_side * 0.042,

        box_height * 0.42,

    )



    size = clamp(

        size,

        BILIBILI_BRAND_FONT_MIN,

        BILIBILI_BRAND_FONT_MAX,

    )



    return int(

        round(

            size

        )

    )





def clamp(



    value,



    minimum,



    maximum,



):







    return max(



        minimum,



        min(



            value,



            maximum,



        ),



    )











def even_int(value):







    value = int(



        round(



            float(value)



        )



    )







    if value % 2:



        value -= 1







    return max(



        2,



        value,



    )











def ffprobe_video_size(



    path,



):







    try:







        result = subprocess.run(



            [



                "ffprobe",



                "-v",



                "error",



                "-select_streams",



                "v:0",



                "-show_entries",



                "stream=width,height",



                "-of",



                "csv=s=x:p=0",



                str(path),



            ],



            capture_output=True,



            text=True,



            encoding="utf-8",



            errors="replace",



            **_detached_media_process_kwargs(),



            check=True,



        )







        text = (



            result.stdout



            .strip()



        )







        match = re.fullmatch(



            r"(\d+)x(\d+)",



            text,



        )







        if not match:



            return None







        width = int(



            match.group(1)



        )







        height = int(



            match.group(2)



        )







        if (



            width > 0



            and height > 0



        ):



            return (



                width,



                height,



            )







    except Exception:



        pass







    return None











# =========================================================



# SRT



# =========================================================







def read_srt(path):







    text = (



        Path(path)



        .read_text(



            encoding="utf-8-sig"



        )



    )







    blocks = re.split(



        r"\r?\n\s*\r?\n",



        text.strip(),



    )







    results = []







    for block in blocks:







        lines = [



            line.strip()



            for line



            in block.splitlines()



            if line.strip()



        ]







        if len(lines) < 3:



            continue







        # Ho tro ca SRT co index va SRT khong co index.



        time_index = None







        for index, line in enumerate(



            lines



        ):



            if "-->" in line:



                time_index = index



                break







        if time_index is None:



            continue







        if (



            time_index + 1



            >= len(lines)



        ):



            continue







        start, end = (



            lines[



                time_index



            ]



            .split(



                "-->",



                1,



            )



        )







        subtitle_text = (



            " ".join(



                lines[



                    time_index + 1:



                ]



            )



            .strip()



        )







        if not subtitle_text:



            continue







        results.append({



            "start":



                start.strip(),







            "end":



                end.strip(),







            "text":



                subtitle_text,



        })







    return results











def srt_time_to_seconds(value):
    match = re.match(
        r"(\d+):(\d+):(\d+)[,.](\d+)",
        str(value or "").strip(),
    )
    if not match:
        raise ValueError("SRT time khong hop le: " + str(value))
    hours, minutes, seconds = (int(match.group(1)), int(match.group(2)), int(match.group(3)))
    milliseconds = int(match.group(4).ljust(3, "0")[:3])
    return hours * 3600.0 + minutes * 60.0 + seconds + milliseconds / 1000.0


def srt_to_ass_time(value):
    return _format_ass_time(srt_time_to_seconds(value))


def escape_ass_text(value):







    value = str(



        value



    )







    value = value.replace(



        "\\\\\\\\",



        r"\\\\\\\\",



    )







    value = value.replace(



        "{",



        r"\\\\{",



    )







    value = value.replace(



        "}",



        r"\\\\}",



    )







    value = re.sub(



        r"\s+",



        " ",



        value,



    )







    return value.strip()











# =========================================================



# REGION / VIDEO GEOMETRY



# =========================================================







def get_video_geometry(



    region,



):







    video = (



        region.get(



            "video",



            {},



        )



        if isinstance(



            region,



            dict,



        )



        else {}



    )







    width = int(



        video.get(



            "width",



            0,



        )



        or 0



    )







    height = int(



        video.get(



            "height",



            0,



        )



        or 0



    )







    actual = (



        ffprobe_video_size(



            VIDEO_PATH



        )



        if file_ok(



            VIDEO_PATH



        )



        else None



    )







    if actual:







        actual_width, actual_height = (



            actual



        )







        # Uu tien kich thuoc source that.



        # Neu detector luu region theo kich thuoc khac thi scale region o normalize_region().



        if (



            width <= 0



            or height <= 0



        ):



            width = actual_width



            height = actual_height







        return (



            width,



            height,



            actual_width,



            actual_height,



        )







    if width <= 0:



        width = 1920







    if height <= 0:



        height = 1080







    return (



        width,



        height,



        width,



        height,



    )











def normalize_region(



    region,



):







    (



        region_width,



        region_height,



        actual_width,



        actual_height,



    ) = get_video_geometry(



        region



    )







    blur = dict(



        (



            region.get(



                "blur",



                {},



            )



            if isinstance(



                region,



                dict,



            )



            else {}



        )



    )







    x = float(



        blur.get(



            "x",



            0,



        )



        or 0



    )







    y = float(



        blur.get(



            "y",



            0,



        )



        or 0



    )







    width = float(



        blur.get(



            "width",



            0,



        )



        or 0



    )







    height = float(



        blur.get(



            "height",



            0,



        )



        or 0



    )







    # Neu region duoc detect tren kich thuoc khac source that,



    # scale tat ca toa do theo source.



    scale_x = (



        actual_width



        / region_width



        if region_width > 0



        else 1.0



    )







    scale_y = (



        actual_height



        / region_height



        if region_height > 0



        else 1.0



    )







    x *= scale_x



    width *= scale_x







    y *= scale_y



    height *= scale_y







    # Fallback neu blur region bi rong.



    if width <= 0:







        width = (



            actual_width



            * 0.86



        )







        x = (



            (



                actual_width



                - width



            )



            / 2



        )







    if height <= 0:







        height = max(



            actual_height



            * 0.10,



            72,



        )







        y = (



            actual_height



            * 0.80



        )







    # Clamp vao frame.



    x = clamp(



        x,



        0,



        max(



            0,



            actual_width - 2,



        ),



    )







    y = clamp(



        y,



        0,



        max(



            0,



            actual_height - 2,



        ),



    )







    width = clamp(



        width,



        2,



        actual_width - x,



    )







    height = clamp(



        height,



        2,



        actual_height - y,



    )







    # FFmpeg crop thich so chan hon.



    x = int(



        round(



            x



        )



    )







    y = int(



        round(



            y



        )



    )







    width = even_int(



        width



    )







    height = even_int(



        height



    )







    if (



        x + width



        > actual_width



    ):



        width = even_int(



            actual_width



            - x



        )







    if (



        y + height



        > actual_height



    ):



        height = even_int(



            actual_height



            - y



        )







    sub_x = int(



        round(



            x



            + width / 2



        )



    )







    sub_y = int(
        round(
            y
            + height
            * SUB_Y_RATIO_IN_BLUR
        )
    )
    raw_sub = region.get("subtitle") if isinstance(region, dict) else None
    if isinstance(raw_sub, dict) and raw_sub.get("independent") and raw_sub.get("y") is not None:
        try:
            scale_x = actual_width / region_width
            scale_y = actual_height / region_height
            if raw_sub.get("x") is not None:
                sub_x = int(round(clamp(float(raw_sub["x"]) * scale_x, 24, max(24, actual_width - 24))))
            sub_y = int(round(clamp(float(raw_sub["y"]) * scale_y, 24, max(24, actual_height - 24))))
        except (TypeError, ValueError):
            pass







    result = {
        "blur_enabled": bool(
            region.get("blur_enabled", True)
            if isinstance(region, dict)
            else True
        ),

        "video": {



            "width":



                int(



                    actual_width



                ),







            "height":



                int(



                    actual_height



                ),



        },







        "blur": {



            "x":



                int(



                    x



                ),







            "y":



                int(



                    y



                ),







            "width":



                int(



                    width



                ),







            "height":



                int(



                    height



                ),



        },







        "subtitle": {



            "x":



                int(



                    sub_x



                ),







            "y":



                int(



                    sub_y



                ),



        },



    }







    return result











# =========================================================



# SUBTITLE LAYOUT



# =========================================================







def base_font_size(



    video_width,



    video_height,



    blur_width,



    blur_height,



):







    # Scale theo canh ngan de khong bi qua to voi video doc/vuong.



    short_side = min(



        video_width,



        video_height,



    )







    size = (



        short_side



        * 0.050



    )







    # Neu vung blur thap thi font phai nho theo.



    size = min(



        size,



        blur_height



        * 0.48,



    )







    # Gioi han hop ly.



    size = clamp(



        size,



        24,



        60,



    )







    return int(



        round(



            size



        )



    )











def estimate_text_width(



    text,



    font_size,



):







    """



    Uoc luong chieu rong text ASS.



    Khong can pixel-perfect; muc dich de wrap truoc khi libass render.



    """







    width_units = 0.0







    for char in str(



        text



    ):







        if char.isspace():



            width_units += 0.33







        elif ord(



            char



        ) > 0x2E80:



            # CJK.



            width_units += 1.00







        elif char in (



            "i",



            "l",



            "I",



            ".",



            ",",



            ":",



            ";",



            "'",



            "!",



            "|",



        ):



            width_units += 0.30







        elif char in (



            "m",



            "w",



            "M",



            "W",



            "@",



            "%",



        ):



            width_units += 0.90







        else:



            width_units += 0.56







    return (



        width_units



        * font_size



    )











def split_words_to_lines(



    text,



    font_size,



    max_width,



):







    words = (



        str(text)



        .strip()



        .split()



    )







    if not words:



        return [



            ""



        ]







    lines = []



    current = ""







    for word in words:







        candidate = (



            word



            if not current



            else current



            + " "



            + word



        )







        if (



            not current



            or estimate_text_width(



                candidate,



                font_size,



            )



            <= max_width



        ):



            current = candidate







        else:



            lines.append(



                current



            )







            current = word







    if current:



        lines.append(



            current



        )







    return lines











def fit_subtitle(



    text,



    *,



    base_size,



    max_width,



    blur_height,



):







    """



    Fit text vao vung blur:



    - uu tien 1 dong



    - neu dai thi 2 dong



    - neu van dai thi giam font



    """







    font_size = int(



        base_size



    )







    min_font = max(



        20,



        int(



            base_size



            * 0.66



        ),



    )







    while (



        font_size



        >= min_font



    ):







        lines = (



            split_words_to_lines(



                text,



                font_size,



                max_width,



            )



        )







        # Chieu cao thuc te cua 2 dong co line spacing.



        estimated_height = (



            len(lines)



            * font_size



            * 1.10



        )







        if (



            len(lines)



            <= MAX_SUB_LINES



            and estimated_height



                <= blur_height * 0.96



        ):



            return (



                font_size,



                lines,



            )







        font_size -= 2







    # Cuoi cung van uu tien khong tran ngang.



    lines = (



        split_words_to_lines(



            text,



            min_font,



            max_width,



        )



    )







    if (



        len(lines)



        > MAX_SUB_LINES



    ):



        # Gom thanh 2 dong can bang so tu,



        # tranh tao 3-4 dong tren video ngang/thap.



        words = (



            str(text)



            .strip()



            .split()



        )







        if len(words) >= 2:







            best = None



            best_score = None







            for index in range(



                1,



                len(words),



            ):







                left = (



                    " ".join(



                        words[:index]



                    )



                )







                right = (



                    " ".join(



                        words[index:]



                    )



                )







                left_width = (



                    estimate_text_width(



                        left,



                        min_font,



                    )



                )







                right_width = (



                    estimate_text_width(



                        right,



                        min_font,



                    )



                )







                overflow = max(



                    0,



                    left_width



                    - max_width,



                ) + max(



                    0,



                    right_width



                    - max_width,



                )







                balance = abs(



                    left_width



                    - right_width



                )







                score = (



                    overflow



                    * 10



                    + balance



                )







                if (



                    best_score is None



                    or score



                    < best_score



                ):



                    best_score = (



                        score



                    )







                    best = [



                        left,



                        right,



                    ]







            if best:



                lines = best







    return (



        min_font,



        lines[



            :MAX_SUB_LINES



        ],



    )


_PAGE_BREAK_PUNCT = (".", "!", "?", ";", ":", "…", ",", "—")


def _max_sub_lines_for_layout(font_size: int, blur_height: float) -> int:
    if blur_height > 0 and MAX_SUB_LINES > 1 and (2 * font_size * 1.10) > (blur_height * 0.98):
        return 1
    return max(1, MAX_SUB_LINES)


def subtitle_page_char_limit(font_size: int, max_width: float, max_lines: int) -> int:
    """Cap rendered characters per subtitle screen so font size stays fixed and readable."""
    width_chars = max(14, int(max_width / max(font_size * 0.58, 1.0)))
    per_line_chars = min(width_chars, SUB_MAX_LINE_CHARS if max_lines > 1 else SUB_MAX_LINE_CHARS + 4)
    return max(14, per_line_chars * max(1, max_lines))


def _balance_two_lines(words: list[str], font_size: int, max_width: float, per_line_chars: int) -> list[str]:
    joined = " ".join(words)
    if (
        len(words) <= 1
        or (
            len(joined) <= per_line_chars
            and estimate_text_width(joined, font_size) <= max_width
        )
    ):
        return [joined]

    best = None
    best_score = None
    for index in range(1, len(words)):
        left = " ".join(words[:index])
        right = " ".join(words[index:])
        left_w = estimate_text_width(left, font_size)
        right_w = estimate_text_width(right, font_size)
        overflow = max(0.0, left_w - max_width) + max(0.0, right_w - max_width)
        char_overflow = max(0, len(left) - per_line_chars) + max(0, len(right) - per_line_chars)
        balance = abs(left_w - right_w)
        punct_bonus = 36.0 if words[index - 1].endswith(_PAGE_BREAK_PUNCT) else 0.0
        score = overflow * 20.0 + char_overflow * 40.0 + balance - punct_bonus
        if best_score is None or score < best_score:
            best_score = score
            best = [left, right]
    return best or [joined]


def _page_fits(words: list[str], font_size: int, max_width: float, max_lines: int, char_limit: int) -> bool:
    candidate = " ".join(words)
    if len(candidate) > char_limit:
        return False
    return len(split_words_to_lines(candidate, font_size, max_width)) <= max_lines


def _split_words_into_pages(
    words: list[str],
    font_size: int,
    max_width: float,
    max_lines: int,
    char_limit: int,
) -> list[list[str]]:
    pages: list[list[str]] = []
    idx = 0
    total = len(words)
    while idx < total:
        end = idx + 1
        while end < total and _page_fits(words[idx : end + 1], font_size, max_width, max_lines, char_limit):
            end += 1
        # When more text follows, break cleanly at a clause/sentence punctuation mark
        # inside the back half of the page if available.
        if end < total and end - idx >= 4:
            min_cut = idx + max(2, (end - idx) // 2)
            for probe in range(end - 1, min_cut - 1, -1):
                if words[probe].endswith(_PAGE_BREAK_PUNCT):
                    end = probe + 1
                    break
        pages.append(words[idx:end])
        idx = end

    # Avoid an awkward 1-2 word orphan on the final flash by rebalancing from the prior page.
    if len(pages) >= 2 and len(pages[-1]) <= 2:
        prev_words = pages[-2]
        last_words = pages[-1]
        while len(prev_words) > 3 and len(last_words) < len(prev_words) - 1:
            candidate_last = [prev_words[-1], *last_words]
            if not _page_fits(candidate_last, font_size, max_width, max_lines, char_limit):
                break
            last_words = candidate_last
            prev_words = prev_words[:-1]
            if len(last_words) >= 3:
                break
        pages[-2] = prev_words
        pages[-1] = last_words

    return pages


def paginate_subtitle_cue(
    raw_text: str,
    start_seconds: float,
    end_seconds: float,
    *,
    font_size: int,
    max_width: float,
    blur_height: float,
) -> list[dict]:
    """Keep font size fixed and split dense cues into sequential rapid pages."""
    start_cs = max(0, int(round(float(start_seconds) * 100)))
    end_cs = max(start_cs + 1, int(round(float(end_seconds) * 100)))
    max_lines = _max_sub_lines_for_layout(font_size, blur_height)
    char_limit = subtitle_page_char_limit(font_size, max_width, max_lines)
    per_line_chars = max(14, char_limit // max(1, max_lines))

    explicit_lines = [" ".join(line.split()) for line in str(raw_text or "").splitlines() if line.strip()]
    normalized = " ".join(explicit_lines)
    if not normalized:
        return []

    if (
        1 <= len(explicit_lines) <= max_lines
        and len(normalized) <= char_limit
        and all(
            len(line) <= per_line_chars and estimate_text_width(line, font_size) <= max_width
            for line in explicit_lines
        )
    ):
        return [{"start": start_cs / 100.0, "end": end_cs / 100.0, "lines": explicit_lines}]

    words = normalized.split()
    pages = _split_words_into_pages(words, font_size, max_width, max_lines, char_limit)

    total_cs = end_cs - start_cs
    if len(pages) == 1 or total_cs < len(pages):
        # Too short to split into distinct centisecond frames; emit as one chunk safely.
        lines = (
            _balance_two_lines(words, font_size, max_width, per_line_chars)
            if max_lines >= 2
            else [normalized]
        )
        return [{"start": start_cs / 100.0, "end": end_cs / 100.0, "lines": lines}]

    weights = [max(1, sum(len(w) for w in page)) for page in pages]
    total_weight = sum(weights)
    cursor_cs = start_cs
    accum_weight = 0
    chunks = []
    for index, page_words in enumerate(pages):
        accum_weight += weights[index]
        if index == len(pages) - 1:
            chunk_end_cs = end_cs
        else:
            remaining_pages = len(pages) - 1 - index
            target_cs = start_cs + int(round(total_cs * (accum_weight / total_weight)))
            chunk_end_cs = max(cursor_cs + 1, min(end_cs - remaining_pages, target_cs))
        lines = (
            _balance_two_lines(page_words, font_size, max_width, per_line_chars)
            if max_lines >= 2
            else [" ".join(page_words)]
        )
        chunks.append({
            "start": cursor_cs / 100.0,
            "end": chunk_end_cs / 100.0,
            "lines": lines,
        })
        cursor_cs = chunk_end_cs
    return chunks











# =========================================================



# ASS



# =========================================================







def create_ass(region):







    subtitles = (



        read_srt(



            SRT_PATH



        )



    )







    if not subtitles:



        print("[SKIP] Khong co subtitle Viet, tao ASS rong de giu video goc.")







    layout = (



        normalize_region(



            region



        )



    )







    video = (



        layout[



            "video"



        ]



    )







    blur = (



        layout[



            "blur"



        ]



    )







    subtitle = (



        layout[



            "subtitle"



        ]



    )







    src_width = int(video["width"])
    src_height = int(video["height"])
    raw_blur_x = int(blur["x"])
    raw_blur_y = int(blur["y"])
    raw_blur_width = int(blur["width"])
    raw_blur_height = int(blur["height"])
    raw_sub_x = int(subtitle["x"])
    raw_sub_y = int(subtitle["y"])
    if ANTI_REUSE_MIRROR:
        raw_sub_x = src_width - raw_sub_x

    out_geom = _resolve_output_target_geometry(src_width, src_height)
    if out_geom:
        width = out_geom["target_w"]
        height = out_geom["target_h"]
        inter_x0 = max(out_geom["crop_x"], raw_blur_x)
        inter_x1 = min(out_geom["crop_x"] + out_geom["crop_w"], raw_blur_x + raw_blur_width)
        eff_crop_bw = (inter_x1 - inter_x0) if inter_x1 > inter_x0 else out_geom["crop_w"]
        blur_width = max(120, min(width, int(round(eff_crop_bw * out_geom["scale_x"]))))
        inter_y0 = max(out_geom["crop_y"], raw_blur_y)
        inter_y1 = min(out_geom["crop_y"] + out_geom["crop_h"], raw_blur_y + raw_blur_height)
        eff_crop_bh = (inter_y1 - inter_y0) if inter_y1 > inter_y0 else raw_blur_height
        blur_height = max(48, min(height, int(round(eff_crop_bh * out_geom["scale_y"]))))
    else:
        width = src_width
        height = src_height
        blur_width = raw_blur_width
        blur_height = raw_blur_height

    font_size = (
        int(FONT_SIZE_OVERRIDE)
        if FONT_SIZE_OVERRIDE
        else base_font_size(width, height, blur_width, blur_height)
    )

    if out_geom:
        sub_x = int(
            clamp(
                round((raw_sub_x - out_geom["crop_x"]) * out_geom["scale_x"]),
                40,
                max(40, width - 40),
            )
        )
        min_sub_y = max(56, int(round(height * 0.08)), int(round(font_size * 1.15)))
        max_sub_y = max(min_sub_y, height - max(68, int(round(font_size * 1.45))))
        sub_y = int(
            clamp(
                round((raw_sub_y - out_geom["crop_y"]) * out_geom["scale_y"]),
                min_sub_y,
                max_sub_y,
            )
        )
    else:
        sub_x = raw_sub_x
        sub_y = raw_sub_y







    outline = max(



        2,



        min(



            5,



            int(



                round(



                    min(



                        width,



                        height,



                    )



                    / 360



                )



            ),



        ),



    )







    max_text_width = blur_width * SUB_MAX_WIDTH_RATIO
    if out_geom:
        max_text_width = min(max_text_width, width * 0.88)







    bold = (



        -1



        if FONT_BOLD



        else 0



    )







    brand_box = (



        get_bilibili_brand_box(



            width,



            height,



        )



    )







    if brand_box:



        brand_x = int(



            brand_box["x"]



            + 18



        )







        brand_y = int(



            brand_box["y"]



            + max(14, int(brand_box["height"] * 0.18))



        )







        brand_font_size = (



            get_bilibili_brand_font_size(



                width,



                height,



                brand_box["height"],



            )



        )



    else:



        brand_x = 0



        brand_y = 0



        brand_font_size = 36







    style_profiles = {
        "minimal": ("&H00FFFFFF", "&H00101010", "&H80000000", 1, outline, 0, bold),
        "bold": ("&H00FFFFFF", "&H000A0A0A", "&H80000000", 1, max(3, outline + 1), 0, -1),
        "cinema": ("&H00E9F3FF", "&H00181818", "&H80000000", 1, max(2, outline - 1), 2, 0),
        "neon": ("&H007346FF", "&H0020102A", "&H80000000", 1, outline, 2, -1),
        "box": ("&H00FFFFFF", "&H00180826", "&H99101010", 1, 2.4, 1.2, -1),
    }
    style_profile = style_profiles.get(SUBTITLE_STYLE, style_profiles["minimal"])
    primary_color, outline_color, back_color, border_style, style_outline, shadow, style_bold = style_profile
    sub_anim = normalize_subtitle_animation(SUBTITLE_ANIMATION)
    highlight_ass = _ass_color_from_hex(SUBTITLE_HIGHLIGHT_COLOR, "00") or "&H0015CCFA"
    # For ASS karaoke (\kf), libass transitions from SecondaryColour -> PrimaryColour
    default_primary = highlight_ass if sub_anim == "karaoke" else primary_color
    default_secondary = primary_color if sub_anim == "karaoke" else "&H000000FF"
    bilingual_font_size = max(16, int(round(font_size * 0.62)))
    use_rounded_pill = SUBTITLE_STYLE == "box"
    pill_fill_color = "&H26101010"
    if use_rounded_pill:
        if not FONT_SIZE_OVERRIDE:
            font_size = max(font_size, int(round(min(width, height) * 0.052)))
        custom_box = _ass_color_from_hex(SUBTITLE_BOX_COLOR, "14")
        if custom_box:
            back_color = custom_box
            pill_fill_color = _ass_color_from_hex(SUBTITLE_BOX_COLOR, "0A") or custom_box
            outline_color = "&H00180826"
            border_style = 1
            style_outline = 2.4
            shadow = 1.2
            style_bold = -1

    sec_style_profile = style_profiles.get(SECONDARY_SUB_STYLE, style_profiles["box"])
    sec_primary, sec_outline_col, sec_back, sec_border_style, sec_outline, sec_shadow, sec_bold = sec_style_profile
    sec_font_size = int(SECONDARY_SUB_FONT_SIZE) if SECONDARY_SUB_FONT_SIZE else max(16, int(font_size * 0.85))

    header = f"""[Script Info]



Title: Reup AI Vietnamese Subtitle



ScriptType: v4.00+



PlayResX: {width}



PlayResY: {height}



ScaledBorderAndShadow: yes



WrapStyle: 0



YCbCr Matrix: TV.709







[V4+ Styles]



Format: Name,Fontname,Fontsize,PrimaryColour,SecondaryColour,OutlineColour,BackColour,Bold,Italic,Underline,StrikeOut,ScaleX,ScaleY,Spacing,Angle,BorderStyle,Outline,Shadow,Alignment,MarginL,MarginR,MarginV,Encoding



Style: Default,{FONT_NAME},{font_size},{default_primary},{default_secondary},{outline_color},{back_color},{style_bold},0,0,0,100,100,0,0,{border_style},{style_outline},{shadow},5,24,24,10,1



Style: Brand,{FONT_NAME},{brand_font_size},&H00FFFFFF,&H000000FF,&H00202020,&H00000000,-1,0,0,0,100,100,0,0,1,3,0,7,10,10,10,1



Style: SecondarySub,{FONT_NAME},{sec_font_size},{sec_primary},&H000000FF,{sec_outline_col},{sec_back},{sec_bold},0,0,0,100,100,0,0,{sec_border_style},{sec_outline},{sec_shadow},5,16,16,10,1

Style: PillBg,{FONT_NAME},{font_size},{pill_fill_color},&H000000FF,&H00000000,&H99000000,0,0,0,0,100,100,0,0,1,0,3,5,0,0,0,1

Style: BilingualOrig,{FONT_NAME},{bilingual_font_size},&H00E2E8F0,&H000000FF,&H00101010,&H80000000,0,0,0,0,100,100,0,0,1,2,1,5,24,24,10,1







[Events]



Format: Layer,Start,End,Style,Name,MarginL,MarginR,MarginV,Effect,Text



"""







    events = []







    if brand_box and BILIBILI_BRAND_TEXT:



        brand_text = (



            escape_ass_text(



                BILIBILI_BRAND_TEXT



            )



        )







        # Layer 10 de brand nam tren panel, nhung van tach voi sub Viet.



        events.append(



            "Dialogue: 10,"



            "0:00:00.00,"



            "99:59:59.99,"



            "Brand,,0,0,0,,"



            r"{\an7"



            f"\\pos("



            f"{brand_x},"



            f"{brand_y}"



            f")"



            r"}"



            f"{brand_text}"



        )







    print()



    print(



        "=================================="



    )



    print(



        "AUTO SUBTITLE LAYOUT"



    )



    print(



        "=================================="



    )



    print(



        f"Video      : "



        f"{width}x{height}"



    )



    print(



        f"Blur       : "



        f"x={blur['x']} "



        f"y={blur['y']} "



        f"w={blur_width} "



        f"h={blur_height}"



    )



    print(



        f"Subtitle   : "



        f"x={sub_x} "



        f"y={sub_y}"



    )



    print(



        f"Base font  : "



        f"{font_size}"



    )



    print(



        f"Max width  : "



        f"{int(max_text_width)}"



    )



    print(



        f"Sub count  : "



        f"{len(subtitles)}"



    )







    if brand_box:



        print(



            f"Brand      : "



            f"{BILIBILI_BRAND_TEXT}"



        )



        print(



            f"Brand text : "



            f"x={brand_box['x']} "



            f"y={brand_box['y']} "



            f"w={brand_box['width']} "



            f"h={brand_box['height']}"



        )







    print(



        "=================================="



    )







    for idx_sub, item in enumerate(subtitles):
        start_seconds = srt_time_to_seconds(item["start"])
        end_seconds = srt_time_to_seconds(item["end"])
        # Strict non-overlap: previous subtitle must clear cleanly before next subtitle jumps
        if idx_sub + 1 < len(subtitles):
            next_start_sec = srt_time_to_seconds(subtitles[idx_sub + 1]["start"])
            if next_start_sec > start_seconds:
                end_seconds = min(end_seconds, max(start_seconds + 0.08, next_start_sec - 0.02))
        raw_text = item["text"]
        pages = paginate_subtitle_cue(
            raw_text,
            start_seconds,
            end_seconds,
            font_size=font_size,
            max_width=max_text_width,
            blur_height=blur_height,
        )
        for page in pages:
            start = _format_ass_time(page["start"])
            end = _format_ass_time(page["end"])
            page_dur = max(0.12, float(page["end"]) - float(page["start"]))
            escaped_lines = [escape_ass_text(line) for line in page["lines"]]
            if sub_anim == "karaoke":
                text = _build_karaoke_ass_lines(escaped_lines, page_dur)
            elif bool(SUBTITLE_KEYWORD_HIGHLIGHT):
                text = r"\N".join(
                    _highlight_ass_keywords(line, highlight_ass, primary_color)
                    for line in escaped_lines
                )
            else:
                text = r"\N".join(escaped_lines)
            anim_tags = ""
            if sub_anim == "pop":
                anim_tags = r"\fscx86\fscy86\t(0,110,\fscx104\fscy104)\t(110,180,\fscx100\fscy100)"
            elif sub_anim == "fade":
                anim_tags = r"\fad(120,100)"
            if use_rounded_pill:
                pill_w, pill_h, pill_r = _measure_pill_box_px(page["lines"], font_size, width)
                pill_path = _ass_rounded_rect_path(pill_w, pill_h, pill_r)
                events.append(
                    f"Dialogue: 0,{start},{end},PillBg,,0,0,0,,"
                    f"{{\\an5\\pos({sub_x},{sub_y}){anim_tags}\\p1}}{pill_path}{{\\p0}}"
                )
            # \an5 = center, \q2 = explicit balanced wrapping at fixed \fs{font_size}.
            override = (
                r"{\an5"
                f"\\pos({sub_x},{sub_y})"
                f"\\fs{font_size}"
                f"{anim_tags}"
                r"\q2}"
            )
            layer = 1 if use_rounded_pill else 0
            events.append(f"Dialogue: {layer},{start},{end},Default,,0,0,0,,{override}{text}")

    if bool(BILINGUAL_BURN_IN) and BILINGUAL_SOURCE_SRT and Path(str(BILINGUAL_SOURCE_SRT)).is_file():
        try:
            orig_cues = read_srt(str(BILINGUAL_SOURCE_SRT))
        except Exception:
            orig_cues = []
        if orig_cues:
            biling_offset = max(int(round(font_size * 1.15)), 34)
            biling_y = (
                sub_y - biling_offset
                if sub_y + biling_offset > height - 24
                else sub_y + biling_offset
            )
            biling_y = int(clamp(biling_y, 24, max(24, height - 24)))
            for o_idx, o_item in enumerate(orig_cues):
                o_start = srt_time_to_seconds(o_item["start"])
                o_end = srt_time_to_seconds(o_item["end"])
                if o_idx + 1 < len(orig_cues):
                    next_o = srt_time_to_seconds(orig_cues[o_idx + 1]["start"])
                    if next_o > o_start:
                        o_end = min(o_end, max(o_start + 0.08, next_o - 0.02))
                o_txt = str(o_item.get("text") or "").replace("\n", " ").strip()
                if not o_txt or o_end <= o_start:
                    continue
                if len(o_txt) > 64:
                    o_txt = o_txt[:63].rstrip() + "…"
                events.append(
                    f"Dialogue: 2,{_format_ass_time(o_start)},{_format_ass_time(o_end)},BilingualOrig,,0,0,0,,"
                    f"{{\\an5\\pos({sub_x},{biling_y})\\fs{bilingual_font_size}\\q2}}{escape_ass_text(o_txt)}"
                )

    if SECONDARY_SUBTITLES:
        sec_reg = SECONDARY_SUB_REGION if isinstance(SECONDARY_SUB_REGION, dict) else {}
        sec_w = float(sec_reg.get("width") or 0)
        sec_h = float(sec_reg.get("height") or 0)
        sec_x = float(sec_reg.get("x") or 0)
        sec_y = float(sec_reg.get("y") or 0)
        if sec_w > 0 and sec_h > 0:
            if 0 < sec_w <= 1.0 and 0 < sec_h <= 1.0 and sec_x <= 1.0 and sec_y <= 1.0:
                sec_x *= src_width
                sec_y *= src_height
                sec_w *= src_width
                sec_h *= src_height
            raw_cx = sec_x + sec_w / 2.0
            raw_cy = sec_y + sec_h / 2.0
            if ANTI_REUSE_ENABLED:
                try:
                    ar_zoom = max(1.0, min(1.25, float(ANTI_REUSE_ZOOM or 1.0)))
                except (TypeError, ValueError):
                    ar_zoom = 1.0
                if ar_zoom > 1.001:
                    zw = max(2, int(round(src_width / ar_zoom)) & ~1)
                    zh = max(2, int(round(src_height / ar_zoom)) & ~1)
                    zx = max(0, (src_width - zw) // 2)
                    zy = max(0, (src_height - zh) // 2)
                    raw_cx = (raw_cx - zx) * (src_width / zw)
                    raw_cy = (raw_cy - zy) * (src_height / zh)
            if ANTI_REUSE_MIRROR:
                raw_cx = src_width - raw_cx
            if out_geom:
                raw_cx = (raw_cx - out_geom["crop_x"]) * out_geom["scale_x"]
                raw_cy = (raw_cy - out_geom["crop_y"]) * out_geom["scale_y"]
            sec_cx = int(clamp(round(raw_cx), 40, max(40, width - 40)))
            sec_cy = int(clamp(round(raw_cy), 28, max(28, height - 28)))
        else:
            sec_cx = width // 2
            sec_cy = max(36, int(round(height * 0.14)))

        for sec_item in SECONDARY_SUBTITLES:
            if not isinstance(sec_item, dict):
                continue
            sec_text = str(sec_item.get("translated_text") or sec_item.get("text") or "").strip()
            if not sec_text:
                continue
            try:
                sec_start = max(0.0, float(sec_item.get("start") or 0.0))
                sec_end = float(sec_item.get("end") or 0.0)
            except (TypeError, ValueError):
                continue
            if sec_end <= sec_start:
                continue
            events.append(
                f"Dialogue: 1,{_format_ass_time(sec_start)},{_format_ass_time(sec_end)},SecondarySub,,0,0,0,,"
                f"{{\\pos({sec_cx},{sec_cy})}}{escape_ass_text(sec_text)}"
            )

    ass_path = Path(



        ASS_PATH



    )







    ass_path.parent.mkdir(



        parents=True,



        exist_ok=True,



    )







    ass_path.write_text(



        header



        + "\n".join(



            events



        )



        + "\n",



        encoding="utf-8",



    )







    print(



        "\nASS:"



    )







    print(



        ASS_PATH



    )







    return layout











# =========================================================



# VIDEO FILTER



# =========================================================







def _safe_boxblur_filter(width, height, requested_radius, power=3):
    """Return a boxblur filter that maximizes luma hiding while keeping chroma planes valid."""
    try:
        minimum_dimension = min(int(width), int(height))
        requested = max(0, int(requested_radius))
        blur_power = max(1, int(power))
    except (TypeError, ValueError):
        return "boxblur=0:1"

    luma_cap = max(1, (minimum_dimension // 2) - 1)
    chroma_cap = max(0, (minimum_dimension // 4) - 1)
    luma_radius = min(requested, luma_cap)
    chroma_radius = min(luma_radius, chroma_cap)
    return f"boxblur={luma_radius}:{blur_power}:{chroma_radius}:{blur_power}"


def _delogo_expr(bx, by, bw, bh, video_width, video_height, enable_between=None, enable_expr=None):
    vw, vh = int(video_width), int(video_height)
    # Keep 2px margin off frame edges on tall boxes so border black/compression lines do not streak vertically.
    margin_x = 2 if vw >= 16 and int(bx) <= 1 and int(bw) < vw - 4 else 1
    margin_y = 2 if vh >= 16 and int(bh) >= 12 else 1
    dx = max(margin_x, min(int(bx), vw - margin_x - 2))
    dy = max(margin_y, min(int(by), vh - margin_y - 2))
    dw = max(2, min(int(bw), vw - dx - margin_x))
    dh = max(2, min(int(bh), vh - dy - margin_y))
    if dw <= 2 or dh <= 2:
        return None
    expr = f"delogo=x={dx}:y={dy}:w={dw}:h={dh}"
    if enable_expr:
        expr += f":enable='{enable_expr}'"
    elif enable_between is not None:
        start, end = enable_between
        expr += f":enable='between(t,{start},{end})'"
    return expr


def _append_erase_region_ops(
    parts: list[str],
    current: str,
    *,
    erase_mode: str,
    bx: int,
    by: int,
    bw: int,
    bh: int,
    video_width: int,
    video_height: int,
    blur_radius: int,
    blur_power: int,
    prefix: str,
    out_label: str,
    format_first_input: bool = False,
    enable_between: tuple[float, float] | None = None,
    enable_expr: str | None = None,
    patch_input: str | None = None,
) -> str:
    """Apply blur, delogo, or clean padded-inpaint removal uniformly for any region."""
    timed_non_permanent = enable_between is not None and not (enable_between[0] <= 0.05 and enable_between[1] >= 86000)
    custom_enable = str(enable_expr or "").strip()
    if erase_mode == "delogo":
        dl = _delogo_expr(
            bx, by, bw, bh, video_width, video_height,
            enable_between=enable_between if timed_non_permanent else None,
            enable_expr=custom_enable or None,
        )
        if dl:
            fmt = "format=yuv420p," if format_first_input else ""
            parts.append(f"[{current}]{fmt}{dl}[{out_label}]")
            return out_label

    src_label = current if patch_input else f"{prefix}_src"
    crop_label = patch_input or f"{prefix}_crop"
    fmt_prefix = "format=yuv420p," if format_first_input else ""
    split = [] if patch_input else [f"[{current}]{fmt_prefix}split=2[{src_label}][{crop_label}]"]
    patch_label = f"{prefix}_patch"
    if custom_enable:
        enable_opt = f":enable='{custom_enable}'"
    elif timed_non_permanent:
        enable_opt = f":enable='between(t,{enable_between[0]},{enable_between[1]})'"
    else:
        enable_opt = ""

    if erase_mode == "inpaint":
        pad_l = min(6, bx)
        pad_t = min(6, by)
        pad_r = min(6, max(0, video_width - (bx + bw)))
        pad_b = min(6, max(0, video_height - (by + bh)))
        crop_x = bx - pad_l
        crop_y = by - pad_t
        crop_w = bw + pad_l + pad_r
        crop_h = bh + pad_t + pad_b
        inner_dl = _delogo_expr(pad_l, pad_t, bw, bh, crop_w, crop_h)
        if inner_dl:
            sigma_h = 9.0 if bw > bh * 2.5 else 5.5
            sigma_v = 3.0 if bw > bh * 2.5 else 2.5
            parts.extend([
                *split,
                f"[{crop_label}]crop={crop_w}:{crop_h}:{crop_x}:{crop_y},"
                f"{inner_dl}{enable_opt},gblur=sigma={sigma_h:.1f}:sigmaV={sigma_v:.1f}{enable_opt},"
                f"crop={bw}:{bh}:{pad_l}:{pad_t}[{patch_label}]",
                f"[{src_label}][{patch_label}]overlay={bx}:{by}:format=yuv420{enable_opt}[{out_label}]",
            ])
            return out_label

    parts.extend([
        *split,
        f"[{crop_label}]crop={bw}:{bh}:{bx}:{by},"
        f"{_safe_boxblur_filter(bw, bh, blur_radius, blur_power)}{enable_opt}[{patch_label}]",
        f"[{src_label}][{patch_label}]overlay={bx}:{by}:format=yuv420{enable_opt}[{out_label}]",
    ])
    return out_label


def _anti_reuse_speed_factor():
    if not ANTI_REUSE_ENABLED:
        return 1.0
    try:
        speed = float(ANTI_REUSE_SPEED or 1.0)
    except (TypeError, ValueError):
        return 1.0
    return max(0.8, min(1.25, speed))


def _anti_reuse_atempo_filter():
    speed = _anti_reuse_speed_factor()
    if abs(speed - 1.0) <= 0.001:
        return ""
    return f"atempo={speed:.4f}"


def _resolve_output_target_geometry(video_width: int, video_height: int) -> dict | None:
    """Return crop/scale geometry for OUTPUT_ASPECT_RATIO, or None when native frame aspect is kept."""
    vw, vh = max(2, int(video_width)), max(2, int(video_height))
    if OUTPUT_ASPECT_RATIO in {"shorts", "tiktok", "9:16"}:
        tw, th = 1080, 1920
    elif OUTPUT_ASPECT_RATIO == "facebook":
        tw, th = 1080, 1350
    elif OUTPUT_ASPECT_RATIO in {"youtube", "16:9"}:
        tw, th = 1920, 1080
    else:
        return None
    if vw == tw and vh == th:
        return None
    target_ratio = tw / th
    source_ratio = vw / vh
    if source_ratio > target_ratio:
        crop_w = max(2, min(vw, int(vh * target_ratio) & ~1))
        crop_h = vh
        crop_x = max(0, (vw - crop_w) // 2)
        crop_y = 0
    else:
        crop_w = vw
        crop_h = max(2, min(vh, int(vw / target_ratio) & ~1))
        crop_x = 0
        crop_y = max(0, (vh - crop_h) // 2)
    return {
        "target_w": tw,
        "target_h": th,
        "crop_w": crop_w,
        "crop_h": crop_h,
        "crop_x": crop_x,
        "crop_y": crop_y,
        "scale_x": tw / max(1, crop_w),
        "scale_y": th / max(1, crop_h),
    }


def _drawtext_font_arg() -> str:
    """Return an explicit fontfile=... prefix so FFmpeg drawtext never relies on Fontconfig on Windows."""
    for candidate in (
        r"C:\Windows\Fonts\arialbd.ttf",
        r"C:\Windows\Fonts\arial.ttf",
        r"C:\Windows\Fonts\segoeui.ttf",
        r"C:\Windows\Fonts\tahoma.ttf",
    ):
        if Path(candidate).is_file():
            return f"fontfile='{ffmpeg_filter_path(candidate)}':"
    return ""


_UNSET = object()


def build_video_filter(
    region,
    logo_input_index=None,
    logo_is_prepared=False,
    *,
    ass_path_override=None,
    blur_intervals_override=None,
    outro_cta_start_override=_UNSET,
    seg_time_offset: float = 0.0,
):

    layout = normalize_region(region)
    video = layout["video"]
    blur = layout["blur"]

    video_width = int(video["width"])
    video_height = int(video["height"])

    x = int(blur["x"])
    y = int(blur["y"])
    width = int(blur["width"])
    height = int(blur["height"])

    effective_ass_path = ASS_PATH if ass_path_override is None else ass_path_override
    effective_blur_intervals = BLUR_INTERVALS if blur_intervals_override is None else blur_intervals_override
    effective_outro_cta_start = OUTRO_CTA_START if outro_cta_start_override is _UNSET else outro_cta_start_override

    ass = ffmpeg_filter_path(effective_ass_path)
    platform = detect_source_platform()

    brand_blur_boxes = get_bilibili_text_blur_boxes(
        video_width,
        video_height,
    )

    resolved_logo_path = get_bilibili_logo_path()
    out_geom = _resolve_output_target_geometry(video_width, video_height)
    if out_geom:
        eff_width = int(out_geom["target_w"])
        eff_height = int(out_geom["target_h"])
    elif min(video_width, video_height) < 720:
        if video_width >= video_height:
            eff_height = 720
            eff_width = max(2, int(round(video_width * (720.0 / max(1, video_height)))) & ~1)
        else:
            eff_width = 720
            eff_height = max(2, int(round(video_height * (720.0 / max(1, video_width)))) & ~1)
    else:
        eff_width = video_width
        eff_height = video_height
    logo_layout = _get_output_logo_layout(
        video_width,
        video_height,
        out_geom,
        logo_path=resolved_logo_path,
    )

    input_stream = "0:v"
    parts = [f"[{input_stream}]format=yuv420p[src_420]"]
    current = "src_420"
    erase_mode = str(BLUR_MODE or "blur").strip().lower()

    erase_ops: list[tuple[str, str, int, int, int, int, int, int, tuple[float, float] | None]] = []

    # 1) Blur / Erase subtitle Trung goc
    if layout.get("blur_enabled", True) and width > 0 and height > 0:
        erase_ops.append(("sub_main", "clean_sub", x, y, width, height, BLUR_RADIUS, BLUR_POWER, None))

    # 2) Blur / Erase watermark / UID / @username
    if brand_blur_boxes:
        for index, box in enumerate(brand_blur_boxes, start=1):
            bx = int(box["x"])
            by = int(box["y"])
            bw = int(box["width"])
            bh = int(box["height"])
            erase_ops.append((f"wm_{index}", f"wm_out_{index}", bx, by, bw, bh, 20, 3, None))

    # 2a) Blur / Erase secondary subtitle region (e.g. top-screen Chinese captions)
    if SECONDARY_SUB_BLUR and isinstance(SECONDARY_SUB_REGION, dict):
        try:
            sbx = float(SECONDARY_SUB_REGION.get("x", 0))
            sby = float(SECONDARY_SUB_REGION.get("y", 0))
            sbw = float(SECONDARY_SUB_REGION.get("width", 0))
            sbh = float(SECONDARY_SUB_REGION.get("height", 0))
            if 0 <= sbx <= 1.0 and 0 <= sby <= 1.0 and 0 < sbw <= 1.0 and 0 < sbh <= 1.0:
                sbx *= video_width
                sby *= video_height
                sbw *= video_width
                sbh *= video_height
            sbx_i = max(0, int(round(sbx)))
            sby_i = max(0, int(round(sby)))
            sbw_i = min(video_width - sbx_i, max(0, int(round(sbw))))
            sbh_i = min(video_height - sby_i, max(0, int(round(sbh))))
        except (TypeError, ValueError):
            sbx_i = sby_i = sbw_i = sbh_i = 0
        if sbw_i > 2 and sbh_i > 2:
            erase_ops.append(("sec_sub", "sec_sub_out", sbx_i, sby_i, sbw_i, sbh_i, BLUR_RADIUS, BLUR_POWER, None))

    # 2b) Additional blur/delogo intervals selected in the web editor.
    for interval_index, interval in enumerate(effective_blur_intervals or [], start=1):
        try:
            start = max(0.0, float(interval.get("start", 0)))
            end = max(start, float(interval.get("end", 0)))
            bx = max(0, int(float(interval.get("x", 0))))
            by = max(0, int(float(interval.get("y", 0))))
            bw = max(1, int(float(interval.get("width", video_width))))
            bh = max(1, int(float(interval.get("height", video_height))))
        except (TypeError, ValueError):
            continue
        bw = min(bw, video_width - bx)
        bh = min(bh, video_height - by)
        if end <= start or bw <= 0 or bh <= 0:
            continue
        erase_ops.append((f"interval_{interval_index}", f"interval_out_{interval_index}", bx, by, bw, bh, 24, 3, (start, end)))

    if erase_ops:
        can_parallel_split = erase_mode != "delogo" and len(erase_ops) >= 2
        if can_parallel_split:
            pad = 6 if erase_mode == "inpaint" else 0
            for i in range(len(erase_ops)):
                ax = erase_ops[i][2] - pad
                ay = erase_ops[i][3] - pad
                aw = erase_ops[i][4] + 2 * pad
                ah = erase_ops[i][5] + 2 * pad
                for j in range(i + 1, len(erase_ops)):
                    bx_ = erase_ops[j][2] - pad
                    by_ = erase_ops[j][3] - pad
                    bw_ = erase_ops[j][4] + 2 * pad
                    bh_ = erase_ops[j][5] + 2 * pad
                    if ax < bx_ + bw_ and ax + aw > bx_ and ay < by_ + bh_ and ay + ah > by_:
                        can_parallel_split = False
                        break
                if not can_parallel_split:
                    break

        if can_parallel_split:
            patch_inputs = [f"erase_patch_in_{idx}" for idx in range(len(erase_ops))]
            parts.append(
                f"[{current}]split={len(erase_ops) + 1}[erase_base]{''.join(f'[{lbl}]' for lbl in patch_inputs)}"
            )
            current = "erase_base"
            for (prefix, out_label, bx, by, bw, bh, br, bp, eb), patch_in in zip(erase_ops, patch_inputs):
                current = _append_erase_region_ops(
                    parts,
                    current,
                    erase_mode=erase_mode,
                    bx=bx,
                    by=by,
                    bw=bw,
                    bh=bh,
                    video_width=video_width,
                    video_height=video_height,
                    blur_radius=br,
                    blur_power=bp,
                    prefix=prefix,
                    out_label=out_label,
                    format_first_input=False,
                    enable_between=eb,
                    patch_input=patch_in,
                )
        else:
            for prefix, out_label, bx, by, bw, bh, br, bp, eb in erase_ops:
                current = _append_erase_region_ops(
                    parts,
                    current,
                    erase_mode=erase_mode,
                    bx=bx,
                    by=by,
                    bw=bw,
                    bh=bh,
                    video_width=video_width,
                    video_height=video_height,
                    blur_radius=br,
                    blur_power=bp,
                    prefix=prefix,
                    out_label=out_label,
                    format_first_input=False,
                    enable_between=eb,
                )

    # 2c) Anti-Reused Content transforms (AFTER blur/watermark so coordinates match original preview, BEFORE logo/subtitles!)
    if ANTI_REUSE_ENABLED or ANTI_REUSE_MIRROR or ANTI_REUSE_COLOR:
        ar_ops = []
        if ANTI_REUSE_ENABLED:
            try:
                zoom = float(ANTI_REUSE_ZOOM or 1.0)
            except (TypeError, ValueError):
                zoom = 1.0
            zoom = max(1.0, min(1.25, zoom))
            if zoom > 1.001:
                zw = max(2, int(round(video_width / zoom)) & ~1)
                zh = max(2, int(round(video_height / zoom)) & ~1)
                zx = max(0, (video_width - zw) // 2)
                zy = max(0, (video_height - zh) // 2)
                ar_ops.append(f"crop={zw}:{zh}:{zx}:{zy}")
                ar_ops.append(f"scale={video_width}:{video_height}:flags=fast_bilinear")
        if ANTI_REUSE_MIRROR:
            ar_ops.append("hflip")
        if ANTI_REUSE_COLOR:
            ar_ops.append("eq=contrast=1.03:saturation=1.06:brightness=0.01")
        if ar_ops:
            parts.append(f"[{current}]{','.join(ar_ops)}[ar_clean]")
            current = "ar_clean"

    # 3) Resize/Crop OUTPUT_ASPECT_RATIO BEFORE logo & subtitles so logo/subtitles always fit inside output frame!
    needs_output_resize = bool(out_geom)
    if out_geom:
        shorts_theme_applied = False
        if (
            OUTPUT_ASPECT_RATIO in {"shorts", "tiktok", "9:16"}
            and isinstance(SHORTS_THEME, dict)
            and SHORTS_THEME.get("enabled")
        ):
            try:
                import tempfile
                from services.shorts_theme_renderer import render_shorts_theme_canvas

                sig_raw = json.dumps(SHORTS_THEME, sort_keys=True, ensure_ascii=False, default=str)
                sig_hash = hashlib.sha1(sig_raw.encode("utf-8")).hexdigest()[:12]
                theme_png = Path(tempfile.gettempdir()) / f"reup_shorts_theme_{sig_hash}.png"
                if not theme_png.is_file():
                    theme_info = render_shorts_theme_canvas(SHORTS_THEME, theme_png)
                else:
                    vh_cfg = max(560, min(920, int(SHORTS_THEME.get("video_height") or 700)))
                    vh_cfg = (vh_cfg // 2) * 2
                    vy_cfg = ((1920 - vh_cfg) // 2 // 2) * 2
                    theme_info = {"canvas_path": str(theme_png), "video_h": vh_cfg, "video_y": vy_cfg}
                escaped_theme = str(theme_info["canvas_path"]).replace("\\", "/").replace(":", "\\:").replace("'", "\\'")
                vh = int(theme_info["video_h"])
                vy = int(theme_info["video_y"])
                parts.append(f"movie='{escaped_theme}',format=rgba[shorts_theme_bg]")
                parts.append(
                    f"[{current}]scale=1080:{vh}:force_original_aspect_ratio=decrease,"
                    f"pad=1080:{vh}:(ow-iw)/2:(oh-ih)/2:black[shorts_mid]"
                )
                parts.append(f"[shorts_theme_bg][shorts_mid]overlay=x=0:y={vy}:format=auto[resized]")
                current = "resized"
                shorts_theme_applied = True
            except Exception as exc:
                print(f"[SHORTS THEME] Khong the render canvas theme ({exc}), dung crop 9:16 mac dinh.")
        if not shorts_theme_applied:
            parts.append(
                f"[{current}]crop={out_geom['crop_w']}:{out_geom['crop_h']}:{out_geom['crop_x']}:{out_geom['crop_y']},"
                f"scale={out_geom['target_w']}:{out_geom['target_h']}[resized]"
            )
            current = "resized"

    # 3b) Chen logo kenh (hinh chu nhat / vuong / tron tuy chon)
    if logo_input_index is not None:
        lx = int(logo_layout["x"])
        ly = int(logo_layout["y"])
        logo_size = int(logo_layout["size"])
        logo_w = int(logo_layout["width"])
        logo_h = int(logo_layout["height"])
        logo_shape = logo_layout.get("shape", "rect")

        if logo_is_prepared:
            parts.append(
                f"[{logo_input_index}:v]format=rgba[channel_logo]"
            )
        elif logo_shape == "circle":
            parts.append(
                f"[{logo_input_index}:v]"
                f"scale={logo_size}:{logo_size}:force_original_aspect_ratio=increase,"
                f"crop={logo_size}:{logo_size},format=rgba,"
                f"geq="
                f"r='r(X,Y)':"
                f"g='g(X,Y)':"
                f"b='b(X,Y)':"
                f"a='if(lte((X-W/2)*(X-W/2)+(Y-H/2)*(Y-H/2),(W/2)*(W/2)),255,0)'"
                f"[channel_logo]"
            )
        else:
            parts.append(
                f"[{logo_input_index}:v]"
                f"scale={logo_w}:{logo_h}:force_original_aspect_ratio=decrease,"
                f"format=rgba[channel_logo]"
            )

        parts.append(
            f"[{current}][channel_logo]"
            f"overlay=x={lx}:y={ly}:format=auto:shortest=1[with_logo]"
        )
        current = "with_logo"

    if LOGO_MODE == "text" and LOGO_TEXT:
        text_value = str(LOGO_TEXT).replace("\\", "\\\\").replace(":", "\\:").replace("'", "\\'")
        text_label = "with_text_logo"
        font_arg = _drawtext_font_arg()
        parts.append(
            f"[{current}]drawtext={font_arg}text='{text_value}':"
            f"x={logo_layout['x']}:y={logo_layout['y']}:"
            f"fontsize={max(18, int(logo_layout['size'] * 0.28))}:"
            f"fontcolor=white:box=1:boxcolor=black@0.45:boxborderw=8[{text_label}]"
        )
        current = text_label

    # 4) Upscale low-resolution sources (< 720p) before burning ASS subtitles when native ratio is kept.
    if not needs_output_resize and min(video_width, video_height) < 720:
        hd_label = "hd_sub_base"
        if video_width >= video_height:
            parts.append(f"[{current}]scale=-2:720:flags=bicubic,setsar=1[{hd_label}]")
        else:
            parts.append(f"[{current}]scale=720:-2:flags=bicubic,setsar=1[{hd_label}]")
        current = hd_label

    subtitle_label = "subtitled"
    parts.append(
        f"[{current}]subtitles=filename='{ass}'[{subtitle_label}]"
    )

    stage_label = subtitle_label

    # 4b) Floating anti-reup tag: semi-transparent text drifting unpredictably across the whole video.
    floating_tag_clean = str(FLOATING_TAG_TEXT or "").strip()
    if floating_tag_clean and (FLOATING_TAG_ENABLED or FLOATING_TAG_TEXT):
        tag_esc = (
            floating_tag_clean
            .replace("\\", "\\\\")
            .replace(":", "\\:")
            .replace("'", "\\'")
            .replace("%", "\\%")
        )
        seed_bytes = hashlib.sha256(f"{VIDEO_PATH}:{floating_tag_clean}".encode("utf-8", errors="ignore")).digest()
        p1 = (seed_bytes[0] / 255.0) * 6.283
        p2 = (seed_bytes[1] / 255.0) * 6.283
        p3 = (seed_bytes[2] / 255.0) * 6.283
        p4 = (seed_bytes[3] / 255.0) * 6.283
        t_offset = max(0.0, float(seg_time_offset or 0.0))
        t_expr = f"(t+{t_offset:.3f})" if t_offset > 0.001 else "t"
        x_expr = f"24+(w-text_w-48)*0.5*(1+0.62*sin(0.47*{t_expr}+{p1:.3f})+0.38*cos(1.13*{t_expr}+{p2:.3f}))"
        y_expr = f"36+(h-text_h-120)*0.5*(1+0.58*cos(0.37*{t_expr}+{p3:.3f})+0.42*sin(0.89*{t_expr}+{p4:.3f}))"
        tag_font = max(22, min(42, int(round(min(eff_width, eff_height) * 0.036))))
        font_arg = _drawtext_font_arg()
        parts.append(
            f"[{stage_label}]drawtext={font_arg}text='{tag_esc}':"
            f"fontsize={tag_font}:fontcolor=white@0.48:"
            f"borderw=2:bordercolor=black@0.36:shadowx=1:shadowy=1:shadowcolor=black@0.28:"
            f"x='{x_expr}':y='{y_expr}'[with_floating_tag]"
        )
        stage_label = "with_floating_tag"

    # Outro CTA renders inside final output dimensions (eff_h).
    if OUTRO_CTA_ENABLED and effective_outro_cta_start is not None:
        out_h = int(eff_height)
        cta_raw = str(OUTRO_CTA_TEXT or "Đăng ký kênh để xem tập tiếp theo!").strip() or "Đăng ký kênh để xem tập tiếp theo!"
        cta_esc = cta_raw.replace("\\", "\\\\").replace(":", "\\:").replace("'", "\\'")
        cta_start = max(0.0, float(effective_outro_cta_start))
        cta_font = min(32, max(16, int(round(out_h * 0.028))))
        cta_box_h = cta_font + 24
        cta_y = max(20, int(round(out_h * 0.045)))
        font_arg = _drawtext_font_arg()
        parts.append(
            f"[{stage_label}]drawbox=x=iw*0.08:y={cta_y}:w=iw*0.84:h={cta_box_h}:color=0x0f172a@0.84:t=fill:enable='gte(t,{cta_start:.2f})',"
            f"drawtext={font_arg}text='{cta_esc}':fontcolor=0xfde047:fontsize={cta_font}:x=(w-text_w)/2:y={cta_y + 12}:enable='gte(t,{cta_start:.2f})'[with_cta]"
        )
        stage_label = "with_cta"

    speed = _anti_reuse_speed_factor()
    if abs(speed - 1.0) > 0.001:
        parts.append(f"[{stage_label}]setpts=PTS/{speed:.4f}[vout]")
    else:
        parts.append(f"[{stage_label}]null[vout]")

    print()
    print("==================================")
    print("VIDEO CLEANUP")
    print("==================================")
    print(f"Platform   : {platform}")
    print(f"Sub blur   : x={x} y={y} w={width} h={height}")

    if brand_blur_boxes:
        print(f"Watermark  : {len(brand_blur_boxes)} vung blur")

    if logo_input_index is not None:
        print(f"Logo       : {LOGO_PATH_OVERRIDE or BILIBILI_LOGO_PATH}")
        print(
            f"Logo pos   : x={logo_layout['x']} y={logo_layout['y']} "
            f"{logo_layout['width']}x{logo_layout['height']} ({logo_layout.get('shape', 'rect')})"
        )

    print("==================================")
    return ";".join(parts)


def prepare_round_logo(source_path, output_dir, size, *, width=None, height=None, shape="rect"):
    """Resize (and optionally circle-mask) a logo once instead of running geq per frame."""
    from PIL import Image, ImageChops, ImageDraw, ImageOps

    source = Path(source_path)
    normalized_shape = "circle" if str(shape or "rect").strip().lower() == "circle" else "rect"
    target_w = max(1, int(width or size))
    target_h = max(1, int(height or size))
    target = Path(output_dir) / f".reupai_logo_{normalized_shape}_{target_w}x{target_h}.png"
    if (
        target.exists()
        and target.stat().st_size > 0
        and target.stat().st_mtime_ns >= source.stat().st_mtime_ns
    ):
        return target

    with Image.open(source) as image:
        rgba = image.convert("RGBA")
        if normalized_shape == "circle":
            circle_size = max(1, int(size or min(target_w, target_h)))
            fitted = ImageOps.fit(
                rgba,
                (circle_size, circle_size),
                method=Image.Resampling.LANCZOS,
                centering=(0.5, 0.5),
            )
            circle = Image.new("L", fitted.size, 0)
            ImageDraw.Draw(circle).ellipse(
                (0, 0, fitted.width - 1, fitted.height - 1),
                fill=255,
            )
            circle = ImageChops.multiply(fitted.getchannel("A"), circle)
            fitted.putalpha(circle)
        else:
            fitted = ImageOps.contain(
                rgba,
                (target_w, target_h),
                method=Image.Resampling.LANCZOS,
            )
        fitted.save(target, "PNG", optimize=True)
    return target


# =========================================================

# FFMPEG FALLBACK

# =========================================================



def _replace_video_encoder_with_cpu(command):



    command = list(command)



    try:
        start = command.index("-c:v")
        end = None
        for marker in ("-c:a", "-an", "-movflags", "-t", "-video_track_timescale"):
            try:
                pos = command.index(marker, start + 2)
                if end is None or pos < end:
                    end = pos
            except ValueError:
                continue
        if end is None:
            return command
    except ValueError:
        return command

    cpu_args = [
        "-c:v",
        "libx264",
        "-preset",
        "superfast" if os.getenv("REUP_BOOST_GPU", "").strip() == "1" or not _is_stability_mode() else "veryfast",
        "-crf",
        "19",
        "-threads",
        "0",
        "-pix_fmt",
        "yuv420p",
    ]



    return (

        command[:start]

        + cpu_args

        + command[end:]

    )





def _replace_audio_copy_with_aac(command):



    command = list(command)



    try:



        index = command.index(

            "-c:a"

        )



    except ValueError:



        return command



    if (

        index + 1

        >= len(command)

        or command[index + 1]

        != "copy"

    ):



        return command



    return (

        command[:index]

        + [

            "-c:a",

            "aac",



            "-b:a",

            "160k",



            "-ar",

            "44100",

        ]

        + command[index + 2:]

    )





def _ffmpeg_error_tail(text, lines=35):



    text = str(

        text

        or ""

    ).strip()



    if not text:



        return "(FFmpeg khong tra stderr.)"



    rows = text.splitlines()



    return "\n".join(

        rows[-lines:]

    )





def run_ffmpeg_with_fallback(

    command,

    *,

    use_voice,

):



    """

    Thu theo thu tu:

    1. Command hien tai.

    2. Neu NVENC loi -> CPU libx264.

    3. Neu subtitle mode + audio copy loi -> encode AAC.



    Nhờ vậy UI không chỉ trả CalledProcessError mơ hồ.

    """



    attempts = []

    # The filter graph below uses software filters (crop, boxblur, overlay,
    # libass). Decoding into CUDA surfaces and implicitly downloading them can
    # corrupt the second half of an overlaid crop on some driver/FFmpeg pairs,
    # producing a bright green rectangle behind subtitles. Decode in software
    # and keep NVENC for the expensive encoding stage.



    def add_attempt(

        name,

        cmd,

    ):



        signature = tuple(

            str(value)

            for value in cmd

        )



        for _, old in attempts:



            if tuple(

                str(value)

                for value in old

            ) == signature:



                return



        attempts.append(

            (

                name,

                list(cmd),

            )

        )



    add_attempt(

        "original",

        command,

    )



    if any(enc in command for enc in ("h264_nvenc", "h264_qsv", "h264_amf")):
        software_decode_command = list(command)
        try:
            hwaccel_index = software_decode_command.index("-hwaccel")
            if software_decode_command[hwaccel_index + 1] == "cuda":
                del software_decode_command[hwaccel_index:hwaccel_index + 2]
        except (ValueError, IndexError):
            pass
        if "h264_nvenc" in command:
            add_attempt("software_decode_nvenc", software_decode_command)

        cpu_command = _replace_video_encoder_with_cpu(software_decode_command)
        add_attempt("cpu_fallback", cpu_command)



    else:



        cpu_command = list(

            command

        )



    if not use_voice:



        # MP4 khong phai luc nao cung copy duoc audio codec nguon

        # (vi du Opus). Neu copy fail thi encode AAC.

        add_attempt(

            "audio_aac_fallback",

            _replace_audio_copy_with_aac(

                cpu_command

            ),

        )



    errors = []



    for attempt_index, (

        name,

        current_command,

    ) in enumerate(

        attempts,

        start=1,

    ):



        current_command = list(current_command)
        if "-nostdin" not in current_command:
            current_command.insert(1, "-nostdin")



        print()

        print(

            "=================================="

        )

        print(

            f"FFMPEG ATTEMPT "

            f"{attempt_index}/"

            f"{len(attempts)}"

            f" - {name}"

        )

        print(

            "=================================="

        )



        print(

            " ".join(

                str(value)

                for value

                in current_command

            )

        )



        result = subprocess.run(

            current_command,

            stdout=subprocess.PIPE,

            stderr=subprocess.PIPE,

            text=True,

            encoding="utf-8",

            errors="replace",

            check=False,



            **_detached_media_process_kwargs(),

        )



        if result.returncode == 0:



            if attempt_index > 1:



                print()

                print(

                    "[RECOVERED] "

                    f"FFmpeg thanh cong bang "

                    f"{name}."

                )



            return



        error_text = (

            _ffmpeg_error_tail(

                result.stderr

            )

        )



        errors.append(

            (

                name,

                result.returncode,

                error_text,

            )

        )



        print()

        print(

            f"[FFMPEG ERROR] "

            f"{name} "

            f"return code "

            f"{result.returncode}"

        )

        print(

            error_text

        )



    summary = []



    for name, return_code, error_text in errors:



        summary.append(

            "\n"

            + "=" * 60

            + "\n"

            + f"{name} "

            + f"(code={return_code})"

            + "\n"

            + error_text

        )



    raise RuntimeError(

        "FFmpeg render that bai sau "

        "tat ca fallback:"

        + "".join(

            summary

        )

    )





# =========================================================



# RENDER



# =========================================================







def _is_stability_mode():
    return str(os.getenv("REUP_STABILITY_MODE", "")).strip().lower() in {"1", "true", "yes", "on"}


def _probe_media_duration(path):
    try:
        result = subprocess.run(
            [
                "ffprobe",
                "-v",
                "error",
                "-show_entries",
                "format=duration",
                "-of",
                "default=noprint_wrappers=1:nokey=1",
                str(path),
            ],
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=25,
            check=False,
            **_detached_media_process_kwargs(),
        )
        value = float((result.stdout or "").strip())
        return value if math.isfinite(value) and value > 0 else 0.0
    except (OSError, subprocess.SubprocessError, ValueError):
        return 0.0


def _probe_has_audio(path):
    try:
        result = subprocess.run(
            [
                "ffprobe",
                "-v",
                "error",
                "-select_streams",
                "a:0",
                "-show_entries",
                "stream=codec_type",
                "-of",
                "csv=p=0",
                str(path),
            ],
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=20,
            check=False,
            **_detached_media_process_kwargs(),
        )
        return result.returncode == 0 and "audio" in (result.stdout or "")
    except (OSError, subprocess.SubprocessError):
        return True


def _parse_ass_time(text: str) -> float | None:
    match = re.match(r"^\s*(\d+):(\d{1,2}):(\d{1,2})[.,](\d{1,2})\s*$", text or "")
    if not match:
        return None
    hours, minutes, seconds, centis = (int(group) for group in match.groups())
    return hours * 3600.0 + minutes * 60.0 + seconds + centis / 100.0


def _format_ass_time(seconds: float) -> str:
    clamped = max(0.0, float(seconds))
    total_centis = int(round(clamped * 100))
    centis = total_centis % 100
    total_secs = total_centis // 100
    secs = total_secs % 60
    mins = (total_secs // 60) % 60
    hours = total_secs // 3600
    return f"{hours}:{mins:02d}:{secs:02d}.{centis:02d}"


def _slice_ass_file(source_ass: str | Path, target_ass: str | Path, seg_start: float, seg_end: float) -> None:
    """Copy ASS headers/styles and emit events overlapping [seg_start, seg_end) shifted to 0."""
    lines = Path(source_ass).read_text(encoding="utf-8-sig").splitlines()
    out_lines: list[str] = []
    seg_dur = max(0.05, seg_end - seg_start)
    for line in lines:
        if line.startswith("Dialogue:"):
            parts = line[9:].split(",", 9)
            if len(parts) < 10:
                continue
            ev_start = _parse_ass_time(parts[1])
            ev_end = _parse_ass_time(parts[2])
            if ev_start is None or ev_end is None:
                continue
            if ev_end <= seg_start or ev_start >= seg_end:
                continue
            parts[1] = _format_ass_time(max(0.0, ev_start - seg_start))
            parts[2] = _format_ass_time(min(seg_dur, ev_end - seg_start))
            out_lines.append("Dialogue:" + ",".join(parts))
        else:
            out_lines.append(line)
    Path(target_ass).write_text("\n".join(out_lines) + "\n", encoding="utf-8-sig")


def _render_checkpoint_signature(region, mode: str, use_voice: bool, use_music: bool, use_logo: bool) -> str:
    def _file_sig(path_value) -> str:
        if not path_value:
            return ""
        try:
            st = Path(path_value).stat()
            return f"{Path(path_value).name}:{st.st_size}:{st.st_mtime_ns}"
        except OSError:
            return ""

    ass_digest = ""
    try:
        ass_digest = hashlib.sha256(Path(ASS_PATH).read_bytes()).hexdigest()[:16]
    except OSError:
        pass

    payload = {
        "schema": 3,
        "video": _file_sig(VIDEO_PATH),
        "orig_audio": _file_sig(ORIGINAL_AUDIO_PATH),
        "voice": _file_sig(VOICE_PATH) if use_voice else "",
        "music": _file_sig(MUSIC_PATH) if use_music else "",
        "ass": ass_digest,
        "subtitle_style": SUBTITLE_STYLE,
        "subtitle_animation": normalize_subtitle_animation(SUBTITLE_ANIMATION),
        "subtitle_highlight_color": str(SUBTITLE_HIGHLIGHT_COLOR or "#facc15"),
        "subtitle_keyword_highlight": bool(SUBTITLE_KEYWORD_HIGHLIGHT),
        "bilingual_burn_in": bool(BILINGUAL_BURN_IN),
        "subtitle_box_color": SUBTITLE_BOX_COLOR,
        "mode": mode,
        "region": normalize_region(region),
        "aspect": OUTPUT_ASPECT_RATIO,
        "shorts_theme": SHORTS_THEME if isinstance(SHORTS_THEME, dict) and SHORTS_THEME.get("enabled") else None,
        "orig_vol": round(_original_volume_gain(ORIGINAL_VOLUME), 4),
        "voice_vol": float(VOICE_VOLUME),
        "music_vol": float(MUSIC_VOLUME),
        "audio_ducking": bool(AUDIO_DUCKING),
        "ducking_level": normalize_ducking_level(DUCKING_LEVEL),
        "voice_enhance": normalize_voice_enhance(VOICE_ENHANCE),
        "voice_loudnorm": bool(VOICE_LOUDNORM),
        "blur_intervals": BLUR_INTERVALS or [],
        "blur_mode": str(BLUR_MODE or "blur"),
        "secondary_sub_region": SECONDARY_SUB_REGION,
        "secondary_sub_blur": bool(SECONDARY_SUB_BLUR),
        "anti_reuse_enabled": bool(ANTI_REUSE_ENABLED),
        "anti_reuse_speed": float(_anti_reuse_speed_factor()),
        "anti_reuse_zoom": float(ANTI_REUSE_ZOOM or 1.0),
        "anti_reuse_mirror": bool(ANTI_REUSE_MIRROR),
        "anti_reuse_color": bool(ANTI_REUSE_COLOR),
        "outro_cta_enabled": bool(OUTRO_CTA_ENABLED),
        "outro_cta_text": str(OUTRO_CTA_TEXT or ""),
        "outro_cta_start": OUTRO_CTA_START,
        "floating_tag_enabled": bool(FLOATING_TAG_ENABLED),
        "floating_tag_text": str(FLOATING_TAG_TEXT or ""),
        "auto_brand": bool(AUTO_BRAND_BLUR_ENABLED),
        "logo_mode": LOGO_MODE,
        "logo_shape": LOGO_SHAPE,
        "logo_size": LOGO_SIZE_OVERRIDE,
        "logo_width": LOGO_WIDTH_OVERRIDE,
        "logo_height": LOGO_HEIGHT_OVERRIDE,
        "logo_x": LOGO_X_OVERRIDE,
        "logo_y": LOGO_Y_OVERRIDE,
        "logo_text": LOGO_TEXT,
        "use_logo": bool(use_logo),
    }
    return hashlib.sha256(
        json.dumps(payload, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    ).hexdigest()


def _segment_video_ok(path: Path) -> bool:
    if not file_ok(path) or path.stat().st_size < 1024:
        return False
    return _probe_media_duration(path) > 0.05


def _original_volume_gain(value) -> float:
    """Map UI slider [0..1+] to perceptual loudness gain (0%=0.0, 50%≈-8.8dB half, 80%≈-3dB, 100%=1.0)."""
    try:
        v = float(value)
    except (TypeError, ValueError):
        return 1.0
    if v <= 0.001:
        return 0.0
    if v >= 1.0:
        return round(min(2.0, v), 4)
    return round(v * (0.45 + 0.55 * v), 4)


VOICE_ENHANCE_PRESETS = {
    "none": "",
    "studio": (
        "highpass=f=80,"
        "equalizer=f=280:t=q:w=1.2:g=-2,"
        "equalizer=f=3200:t=q:w=1.2:g=2.5,"
        "highshelf=f=9500:g=1.5,"
        "acompressor=threshold=-20dB:ratio=3:attack=10:release=120:makeup=1.5"
    ),
    "warm": (
        "highpass=f=75,"
        "equalizer=f=180:t=q:w=1.0:g=2.2,"
        "equalizer=f=2800:t=q:w=1.3:g=1.5,"
        "highshelf=f=7500:g=-1.5,"
        "acompressor=threshold=-22dB:ratio=2.5:attack=15:release=150:makeup=1.3"
    ),
    "crisp": (
        "highpass=f=100,"
        "equalizer=f=300:t=q:w=1.2:g=-2.5,"
        "equalizer=f=3800:t=q:w=1.1:g=3.5,"
        "highshelf=f=9000:g=2.5,"
        "acompressor=threshold=-18dB:ratio=3.5:attack=8:release=100:makeup=1.8"
    ),
}


def normalize_subtitle_animation(value) -> str:
    key = str(value or "none").strip().lower()
    return key if key in {"none", "karaoke", "pop", "fade"} else "none"


def _build_karaoke_ass_lines(escaped_lines: list[str], duration_seconds: float) -> str:
    """Distribute ASS \\kf karaoke centiseconds smoothly across Vietnamese words."""
    total_cs = max(20, int(round(max(0.2, duration_seconds) * 100)))
    line_tokens = [line.split(" ") for line in escaped_lines]
    flat_weights: list[int] = []
    for tokens in line_tokens:
        for tok in tokens:
            if tok:
                flat_weights.append(max(2, len(tok) + (2 if tok.endswith((",", ".", "!", "?", "…")) else 0)))
    weight_sum = sum(flat_weights) or 1
    out_lines: list[str] = []
    idx = 0
    remaining_cs = total_cs
    total_words = len(flat_weights)
    for tokens in line_tokens:
        parts: list[str] = []
        for t_i, tok in enumerate(tokens):
            if not tok:
                continue
            if idx == total_words - 1:
                cs = max(5, remaining_cs)
            else:
                cs = max(5, int(round(total_cs * (flat_weights[idx] / weight_sum))))
                remaining_cs = max(5, remaining_cs - cs)
            idx += 1
            suffix = " " if t_i < len(tokens) - 1 else ""
            parts.append(f"{{\\kf{cs}}}{tok}{suffix}")
        out_lines.append("".join(parts))
    return r"\N".join(out_lines)


_KEYWORD_HIGHLIGHT_RE = re.compile(
    r"(\b\d+(?:[.,]\d+)?(?:\s*(?:%|tỷ|triệu|nghìn|vạn|năm|giờ|phút|giây|tập))?\b"
    r"|\b(?:bí mật|sự thật|không ngờ|chấn động|tuyệt đối|phản bội|thiên tài|tổng tài|chủ tịch|cái kết|sốc|nguy hiểm)\b)",
    flags=re.IGNORECASE,
)


def _highlight_ass_keywords(escaped_line: str, highlight_ass: str, base_ass: str) -> str:
    if not escaped_line:
        return escaped_line
    return _KEYWORD_HIGHLIGHT_RE.sub(
        lambda m: f"{{\\c{highlight_ass}\\b1}}{m.group(0)}{{\\c{base_ass}\\b0}}",
        escaped_line,
    )


def normalize_ducking_level(value, default: float = 0.65) -> float:
    """Clamp auto-ducking depth to [0.15, 0.95] (0.65 ≈ -8 to -10 dB bed reduction)."""
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return default
    if math.isnan(parsed) or math.isinf(parsed):
        return default
    return round(min(0.95, max(0.15, parsed)), 2)


def normalize_voice_enhance(value) -> str:
    key = str(value or "none").strip().lower()
    return key if key in VOICE_ENHANCE_PRESETS else "none"


def _voice_enhance_filter_chain(preset) -> str:
    return VOICE_ENHANCE_PRESETS[normalize_voice_enhance(preset)]


def _sidechain_duck_filter(ducking_level: float) -> str:
    """Build calibrated FFmpeg sidechaincompress filter for smooth broadcast auto-ducking."""
    level = normalize_ducking_level(ducking_level)
    ratio = round(min(20.0, 2.0 + level * 14.0), 2)
    threshold = round(max(0.008, 0.035 - level * 0.025), 4)
    return (
        f"sidechaincompress=threshold={threshold:.4f}:ratio={ratio:.2f}:"
        f"attack=25:release=320:makeup=1:knee=2.82843:detection=rms:level_sc=1"
    )


def _configure_render_audio_graph(
    command: list,
    video_filter: str,
    *,
    use_voice: bool,
    use_music: bool,
    use_logo: bool,
    logo_path,
    source_has_audio: bool,
    seg_start: float | None = None,
    seg_dur: float | None = None,
    music_is_aligned_stem: bool = False,
    filter_threads: str = "0",
) -> tuple[bool, bool]:
    """Attach optional separated original audio, voice, music, logo inputs and build audio filter graph.

    Returns (has_output_audio, audio_needs_reencode).
    """
    orig_gain = _original_volume_gain(ORIGINAL_VOLUME)
    use_custom_orig = bool(ORIGINAL_AUDIO_PATH and file_ok(ORIGINAL_AUDIO_PATH) and orig_gain > 0.0)
    effective_source_audio = (use_custom_orig or source_has_audio) and orig_gain > 0.0

    input_idx = 1
    voice_idx = None
    if use_voice:
        if seg_start is not None and seg_dur is not None:
            command.extend(["-ss", f"{seg_start:.3f}", "-t", f"{seg_dur:.3f}", "-i", str(VOICE_PATH)])
        else:
            command.extend(["-i", str(VOICE_PATH)])
        voice_idx = input_idx
        input_idx += 1

    orig_audio_idx = None
    if use_custom_orig:
        if seg_start is not None and seg_dur is not None:
            command.extend(["-ss", f"{seg_start:.3f}", "-t", f"{seg_dur:.3f}", "-i", str(ORIGINAL_AUDIO_PATH)])
        else:
            command.extend(["-i", str(ORIGINAL_AUDIO_PATH)])
        orig_audio_idx = input_idx
        input_idx += 1

    music_idx = None
    if use_music:
        if seg_start is not None and seg_dur is not None and music_is_aligned_stem:
            command.extend(["-ss", f"{seg_start:.3f}", "-t", f"{seg_dur:.3f}", "-i", str(MUSIC_PATH)])
        else:
            command.extend(["-stream_loop", "-1", "-i", str(MUSIC_PATH)])
        music_idx = input_idx
        input_idx += 1

    if use_logo:
        command.extend(["-loop", "1", "-i", str(logo_path)])

    orig_stream = f"{orig_audio_idx}:a" if orig_audio_idx is not None else "0:a"
    atempo = _anti_reuse_atempo_filter()
    atempo_suffix = f",{atempo}" if atempo else ""
    voice_enhance_chain = _voice_enhance_filter_chain(VOICE_ENHANCE) if (use_voice and voice_idx is not None) else ""
    loudnorm_prefix = "loudnorm=I=-14:TP=-1.5:LRA=11," if bool(VOICE_LOUDNORM) else ""

    bed_specs: list[tuple[str, str, float]] = []
    if effective_source_audio:
        bed_specs.append(("original", orig_stream, orig_gain))
    if use_music and music_idx is not None:
        bed_specs.append(("music", f"{music_idx}:a", float(MUSIC_VOLUME)))

    ducking_active = (
        bool(AUDIO_DUCKING)
        and use_voice
        and voice_idx is not None
        and float(VOICE_VOLUME) > 0.001
        and len(bed_specs) > 0
    )

    audio_streams: list[str] = []
    audio_prep: list[str] = []

    if ducking_active:
        voice_chain = f"volume={float(VOICE_VOLUME):.4f}"
        if voice_enhance_chain:
            voice_chain = f"{voice_chain},{voice_enhance_chain}"
        sc_labels = [f"[voice_sc_{i}]" for i in range(len(bed_specs))]
        audio_prep.append(
            f"[{voice_idx}:a]{voice_chain},asplit={1 + len(bed_specs)}[voice_mix]{''.join(sc_labels)}"
        )
        duck_filter = _sidechain_duck_filter(DUCKING_LEVEL)
        orig_label = None
        music_label = None
        for idx, (kind, stream_ref, gain) in enumerate(bed_specs):
            raw_label = f"[{kind}_raw]"
            pad_label = f"[voice_sc_{idx}_pad]"
            ducked_label = f"[{kind}_ducked]"
            audio_prep.append(f"[{stream_ref}]volume={gain:.4f}{raw_label}")
            audio_prep.append(f"{sc_labels[idx]}apad{pad_label}")
            audio_prep.append(f"{raw_label}{pad_label}{duck_filter}{ducked_label}")
            if kind == "original":
                orig_label = ducked_label
            else:
                music_label = ducked_label
        if orig_label:
            audio_streams.append(orig_label)
        audio_streams.append("[voice_mix]")
        if music_label:
            audio_streams.append(music_label)
    else:
        if effective_source_audio:
            audio_prep.append(f"[{orig_stream}]volume={orig_gain:.4f}[original]")
            audio_streams.append("[original]")
        if use_voice and voice_idx is not None:
            voice_chain = f"volume={float(VOICE_VOLUME):.4f}"
            if voice_enhance_chain:
                voice_chain = f"{voice_chain},{voice_enhance_chain}"
            audio_prep.append(f"[{voice_idx}:a]{voice_chain}[voice]")
            audio_streams.append("[voice]")
        if use_music and music_idx is not None:
            audio_prep.append(f"[{music_idx}:a]volume={float(MUSIC_VOLUME):.4f}[music]")
            audio_streams.append("[music]")

    if not use_voice and not use_music:
        command.extend([
            "-filter_threads", str(filter_threads),
            "-filter_complex_threads", str(filter_threads),
            "-filter_complex", video_filter,
            "-map", "[vout]",
        ])
        if not effective_source_audio:
            return False, False
        if orig_audio_idx is not None:
            command.extend(["-map", f"{orig_audio_idx}:a"])
        else:
            command.extend(["-map", "0:a?"])
        af_ops = []
        if abs(orig_gain - 1.0) > 0.005:
            af_ops.append(f"volume={orig_gain:.4f}")
        if atempo:
            af_ops.append(atempo)
        if af_ops:
            command.extend(["-af", ",".join(af_ops)])
            return True, True
        return True, orig_audio_idx is not None

    if len(audio_streams) > 1:
        mix_part = (
            f"{''.join(audio_streams)}amix=inputs={len(audio_streams)}:duration=first:dropout_transition=0:normalize=0,"
            f"{loudnorm_prefix}alimiter=limit=0.97{atempo_suffix}[aout]"
        )
        filter_complex = f"{video_filter};{';'.join(audio_prep)};{mix_part}"
        has_audio = True
    elif len(audio_streams) == 1:
        only_tag = audio_streams[0]
        only_in = f"{orig_stream}" if only_tag == "[original]" else (
            f"{voice_idx}:a" if only_tag == "[voice]" else f"{music_idx}:a"
        )
        only_vol = orig_gain if only_tag == "[original]" else (
            float(VOICE_VOLUME) if only_tag == "[voice]" else float(MUSIC_VOLUME)
        )
        only_extra = f",{voice_enhance_chain}" if (only_tag == "[voice]" and voice_enhance_chain) else ""
        filter_complex = (
            f"{video_filter};[{only_in}]volume={only_vol:.4f}{only_extra},"
            f"{loudnorm_prefix}alimiter=limit=0.97{atempo_suffix}[aout]"
        )
        has_audio = True
    else:
        filter_complex = video_filter
        has_audio = False

    command.extend([
        "-filter_threads", str(filter_threads),
        "-filter_complex_threads", str(filter_threads),
        "-filter_complex", filter_complex,
        "-map", "[vout]",
    ])
    if has_audio:
        command.extend(["-map", "[aout]"])
    return has_audio, has_audio


def _logo_input_slot(
    *,
    use_voice: bool,
    use_music: bool,
    use_logo: bool,
    orig_audio_override_active: bool,
) -> int | None:
    if not use_logo:
        return None
    return 1 + (1 if use_voice else 0) + (1 if orig_audio_override_active else 0) + (1 if use_music else 0)


def _render_segmented_long_video(
    region,
    *,
    mode: str,
    duration_sec: float,
    chunk_seconds: int,
    use_voice: bool,
    use_music: bool,
    use_logo: bool,
    logo_path,
    logo_is_prepared: bool,
    output_path: Path,
) -> bool:
    """Render long multi-hour videos in resumable segments and stream-concat at the end."""
    global ASS_PATH, BLUR_INTERVALS, OUTRO_CTA_START

    chunk_dir = output_path.with_name(f"{output_path.stem}.render_chunks")
    ckpt_path = chunk_dir / "checkpoint.json"
    signature = _render_checkpoint_signature(region, mode, use_voice, use_music, use_logo)

    reuse = False
    if ckpt_path.is_file():
        try:
            saved = json.loads(ckpt_path.read_text(encoding="utf-8"))
            reuse = isinstance(saved, dict) and saved.get("signature") == signature and int(saved.get("chunk_seconds", 0)) == chunk_seconds
        except (OSError, ValueError):
            reuse = False

    if not reuse and chunk_dir.exists():
        shutil.rmtree(chunk_dir, ignore_errors=True)
    chunk_dir.mkdir(parents=True, exist_ok=True)
    if not reuse:
        try:
            tmp_ckpt = chunk_dir / "checkpoint.json.tmp"
            tmp_ckpt.write_text(json.dumps({"signature": signature, "chunk_seconds": chunk_seconds, "duration": duration_sec}), encoding="utf-8")
            os.replace(tmp_ckpt, ckpt_path)
        except OSError:
            pass

    total_chunks = max(1, int(math.ceil(duration_sec / chunk_seconds)))
    seg_files_by_idx: dict[int, Path] = {}
    source_has_audio = _probe_has_audio(VIDEO_PATH)
    orig_ass_path = ASS_PATH
    orig_blur_intervals = list(BLUR_INTERVALS or [])
    orig_outro_cta_start = OUTRO_CTA_START
    music_is_aligned_stem = bool(use_music and str(MUSIC_PATH or "").lower().endswith("_no_vocals.wav"))
    from services.gpu_boost import resolve_gpu_execution_profile

    gpu_profile = resolve_gpu_execution_profile(stability_mode=_is_stability_mode())
    best_encoder = select_best_h264_encoder()
    use_nvenc = best_encoder == "h264_nvenc"
    env_workers = None
    raw_env_workers = os.getenv("REUP_VIDEO_ENCODE_WORKERS", "").strip()
    if raw_env_workers:
        try:
            env_workers = max(1, min(4, int(raw_env_workers)))
        except ValueError:
            env_workers = None
    if use_nvenc and not _is_stability_mode() and total_chunks >= 2:
        desired_workers = env_workers if env_workers is not None else int(gpu_profile["nvenc_parallel_workers"])
        parallel_workers = min(total_chunks, max(1, desired_workers))
    else:
        parallel_workers = 1

    print()
    print("==================================")
    print(f"SEGMENTED RENDER ({total_chunks} DOAN · {chunk_seconds}s/DOAN · {parallel_workers} LUONG · CO CHECKPOINT)")
    print("==================================")

    progress_lock = None
    if parallel_workers > 1:
        import threading as _seg_threading
        progress_lock = _seg_threading.Lock()
    completed_seconds = 0.0

    def _report_segment_done(done_dur: float) -> None:
        nonlocal completed_seconds
        if progress_lock is not None:
            with progress_lock:
                completed_seconds = min(duration_sec, completed_seconds + done_dur)
                reported = completed_seconds
        else:
            completed_seconds = min(duration_sec, completed_seconds + done_dur)
            reported = completed_seconds
        if callable(RENDER_PROGRESS_CALLBACK):
            RENDER_PROGRESS_CALLBACK(reported, duration_sec)

    pending_indices: list[tuple[int, float, float, float, Path, Path]] = []
    for idx in range(total_chunks):
        seg_start = idx * chunk_seconds
        seg_end = min(duration_sec, seg_start + chunk_seconds)
        seg_dur = seg_end - seg_start
        if seg_dur <= 0.02:
            continue
        seg_path = chunk_dir / f"seg_{idx:05d}.mp4"
        seg_tmp = chunk_dir / f"seg_{idx:05d}.tmp.mp4"
        if reuse and _segment_video_ok(seg_path):
            seg_files_by_idx[idx] = seg_path
            print(f"[CHECKPOINT] Bo qua doan render {idx + 1}/{total_chunks} ({seg_end / 60:.1f}/{duration_sec / 60:.1f} phut)")
            _report_segment_done(seg_dur)
            continue
        pending_indices.append((idx, seg_start, seg_end, seg_dur, seg_path, seg_tmp))

    def _encode_one_segment(item: tuple[int, float, float, float, Path, Path]) -> tuple[int, Path, float]:
        idx, seg_start, seg_end, seg_dur, seg_path, seg_tmp = item
        seg_ass = chunk_dir / f"seg_{idx:05d}.ass"
        _slice_ass_file(orig_ass_path, seg_ass, seg_start, seg_end)

        shifted_intervals = []
        for iv in orig_blur_intervals:
            try:
                iv_start = float(iv.get("start", 0))
                iv_end = float(iv.get("end", 0))
            except (TypeError, ValueError):
                continue
            if iv_end <= seg_start or iv_start >= seg_end:
                continue
            shifted_intervals.append({
                **iv,
                "start": max(0.0, iv_start - seg_start),
                "end": min(seg_dur, iv_end - seg_start),
            })

        if OUTRO_CTA_ENABLED and orig_outro_cta_start is not None:
            cta_abs = float(orig_outro_cta_start)
            seg_cta_start = max(0.0, cta_abs - seg_start) if cta_abs < seg_end else None
        else:
            seg_cta_start = None

        orig_gain = _original_volume_gain(ORIGINAL_VOLUME)
        use_custom_orig = bool(ORIGINAL_AUDIO_PATH and file_ok(ORIGINAL_AUDIO_PATH) and orig_gain > 0.0)
        logo_input_index = _logo_input_slot(
            use_voice=use_voice,
            use_music=use_music,
            use_logo=use_logo,
            orig_audio_override_active=use_custom_orig,
        )
        seg_video_filter = build_video_filter(
            region,
            logo_input_index=logo_input_index,
            logo_is_prepared=logo_is_prepared,
            ass_path_override=str(seg_ass),
            blur_intervals_override=shifted_intervals,
            outro_cta_start_override=seg_cta_start,
            seg_time_offset=seg_start,
        )

        cmd = [
            "ffmpeg", "-y", "-hide_banner", "-loglevel", "warning",
            "-threads", str(gpu_profile["ffmpeg_decode_threads"]),
            "-ss", f"{seg_start:.3f}", "-t", f"{seg_dur:.3f}", "-i", str(VIDEO_PATH),
        ]
        has_audio, needs_audio_encode = _configure_render_audio_graph(
            cmd,
            seg_video_filter,
            use_voice=use_voice,
            use_music=use_music,
            use_logo=use_logo,
            logo_path=logo_path,
            source_has_audio=source_has_audio,
            seg_start=seg_start,
            seg_dur=seg_dur,
            music_is_aligned_stem=music_is_aligned_stem,
            filter_threads=str(gpu_profile["ffmpeg_filter_threads"]),
        )

        if best_encoder == "h264_nvenc":
            cmd.extend([
                "-c:v", "h264_nvenc",
                "-preset", NVENC_PRESET,
                "-tune", NVENC_TUNE,
                "-rc", "constqp",
                "-qp", NVENC_QP,
                "-bf", NVENC_BFRAMES,
                "-pix_fmt", "yuv420p",
            ])
        elif best_encoder == "h264_qsv":
            cmd.extend(["-c:v", "h264_qsv", "-preset", "veryfast", "-global_quality", "22", "-pix_fmt", "yuv420p"])
        elif best_encoder == "h264_amf":
            cmd.extend(["-c:v", "h264_amf", "-quality", "speed", "-rc", "cqp", "-qp_i", "21", "-qp_p", "22", "-pix_fmt", "yuv420p"])
        else:
            cpu_threads = str(max(4, min(12, int((os.cpu_count() or 6) * 0.75)))) if _is_stability_mode() else "0"
            cmd.extend(["-c:v", "libx264", "-preset", "superfast", "-crf", "21", "-threads", cpu_threads, "-pix_fmt", "yuv420p"])

        if not has_audio:
            cmd.append("-an")
        elif needs_audio_encode:
            cmd.extend(["-c:a", "aac", "-b:a", "160k", "-ar", "44100", "-ac", "2"])
        else:
            cmd.extend(["-c:a", "copy"])

        seg_out_dur = seg_dur / _anti_reuse_speed_factor()
        cmd.extend([
            "-t", f"{seg_out_dur:.3f}",
            "-video_track_timescale", "90000",
            str(seg_tmp),
        ])
        print(f"\n[RENDER SEGMENT {idx + 1}/{total_chunks}] {seg_start / 60:.1f} -> {seg_end / 60:.1f} phut")
        seg_tmp.unlink(missing_ok=True)
        run_ffmpeg_with_fallback(cmd, use_voice=needs_audio_encode)
        if not _segment_video_ok(seg_tmp):
            raise RuntimeError(f"Doan render {idx + 1}/{total_chunks} bi hong hoac rong.")
        os.replace(seg_tmp, seg_path)
        seg_ass.unlink(missing_ok=True)
        return idx, seg_path, seg_dur

    if parallel_workers > 1 and len(pending_indices) >= 2:
        from concurrent.futures import ThreadPoolExecutor, as_completed
        pool = ThreadPoolExecutor(max_workers=parallel_workers)
        try:
            futs = {pool.submit(_encode_one_segment, item): item[0] for item in pending_indices}
            for fut in as_completed(futs):
                idx_done, path_done, dur_done = fut.result()
                seg_files_by_idx[idx_done] = path_done
                _report_segment_done(dur_done)
        except Exception:
            pool.shutdown(wait=False, cancel_futures=True)
            raise
        else:
            pool.shutdown(wait=True)
        gc.collect()
    else:
        for item in pending_indices:
            idx_done, path_done, dur_done = _encode_one_segment(item)
            seg_files_by_idx[idx_done] = path_done
            gc.collect()
            _report_segment_done(dur_done)

    seg_files = [seg_files_by_idx[k] for k in sorted(seg_files_by_idx)]

    concat_list = chunk_dir / "concat.txt"
    concat_list.write_text(
        "".join(
            f"file '{path.resolve().as_posix().replace(chr(39), chr(39) + chr(92) + chr(39) + chr(39))}'\n"
            for path in seg_files
        ),
        encoding="utf-8",
    )
    final_tmp = output_path.with_name(f"{output_path.stem}.concat.tmp{output_path.suffix}")
    final_tmp.unlink(missing_ok=True)
    concat_result = subprocess.run(
        [
            "ffmpeg", "-y", "-nostdin", "-hide_banner", "-loglevel", "warning",
            "-f", "concat", "-safe", "0", "-i", str(concat_list),
            "-c", "copy", "-movflags", "+faststart",
            str(final_tmp),
        ],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=False,
        **_detached_media_process_kwargs(),
    )
    if concat_result.returncode != 0 or not file_ok(final_tmp):
        final_tmp.unlink(missing_ok=True)
        raise RuntimeError("Ghep cac doan render that bai: " + _ffmpeg_error_tail(concat_result.stderr))
    os.replace(final_tmp, output_path)
    shutil.rmtree(chunk_dir, ignore_errors=True)
    return True


def render_final(region):







    if not file_ok(



        VIDEO_PATH



    ):



        raise FileNotFoundError(



            "Khong tim thay video: "



            + str(



                VIDEO_PATH



            )



        )







    # Luon tao lai ASS de dam bao



    # dung resolution / aspect ratio hien tai.



    create_ass(



        region



    )







    output_path = Path(



        OUTPUT_PATH



    )







    output_path.parent.mkdir(



        parents=True,



        exist_ok=True,



    )







    mode = (



        get_render_mode()



    )







    use_voice = (



        mode



        == "voiceover"



        and file_ok(



            VOICE_PATH



        )



    )







    print(



        f"\nRender mode: "



        f"{mode}"



    )







    if (



        mode



        == "voiceover"



        and not use_voice



    ):



        raise FileNotFoundError(



            "Voiceover mode nhung "



            "khong tim thay: "



            + str(



                VOICE_PATH



            )



        )
    logo_path = get_bilibili_logo_path()

    use_logo = (
        logo_path is not None
        and file_ok(logo_path)
    )

    logo_is_prepared = False
    if use_logo:
        try:
            normalized = normalize_region(region)
            video_layout = normalized["video"]
            out_geom = _resolve_output_target_geometry(
                int(video_layout["width"]),
                int(video_layout["height"]),
            )
            logo_layout = _get_output_logo_layout(
                int(video_layout["width"]),
                int(video_layout["height"]),
                out_geom,
                logo_path=logo_path,
            )
            logo_path = prepare_round_logo(
                logo_path,
                output_path.parent,
                int(logo_layout["size"]),
                width=int(logo_layout["width"]),
                height=int(logo_layout["height"]),
                shape=logo_layout.get("shape", "rect"),
            )
            logo_is_prepared = True
        except Exception as exc:
            print(f"[WARN] Khong cache duoc logo, dung filter cu: {exc}")

    use_music = bool(MUSIC_PATH and file_ok(MUSIC_PATH))

    try:
        chunk_seconds = max(120, int(os.getenv("REUP_RENDER_CHUNK_SECONDS", "600")))
    except ValueError:
        chunk_seconds = 600
    long_threshold = 300 if _is_stability_mode() else 1800
    duration_sec = 0.0 if PREVIEW_SECONDS else _probe_media_duration(VIDEO_PATH)
    if not PREVIEW_SECONDS and duration_sec >= long_threshold:
        _render_segmented_long_video(
            region,
            mode=mode,
            duration_sec=duration_sec,
            chunk_seconds=chunk_seconds,
            use_voice=use_voice,
            use_music=use_music,
            use_logo=use_logo,
            logo_path=logo_path,
            logo_is_prepared=logo_is_prepared,
            output_path=output_path,
        )
        print()
        print("==================================")
        print("RENDER HOAN TAT")
        print(OUTPUT_PATH)
        print("==================================")
        return

    orig_gain = _original_volume_gain(ORIGINAL_VOLUME)
    use_custom_orig = bool(ORIGINAL_AUDIO_PATH and file_ok(ORIGINAL_AUDIO_PATH) and orig_gain > 0.0)
    logo_input_index = _logo_input_slot(
        use_voice=use_voice,
        use_music=use_music,
        use_logo=use_logo,
        orig_audio_override_active=use_custom_orig,
    )

    video_filter = build_video_filter(
        region,
        logo_input_index=logo_input_index,
        logo_is_prepared=logo_is_prepared,
    )

    from services.gpu_boost import resolve_gpu_execution_profile

    gpu_profile = resolve_gpu_execution_profile(stability_mode=_is_stability_mode())

    command = ["ffmpeg", "-y", "-hide_banner", "-loglevel", "warning"]
    if PREVIEW_SECONDS:
        command.extend(["-t", str(PREVIEW_SECONDS)])
    command.extend(["-threads", str(gpu_profile["ffmpeg_decode_threads"]), "-i", str(VIDEO_PATH)])

    source_has_audio = _probe_has_audio(VIDEO_PATH)
    has_audio, needs_audio_encode = _configure_render_audio_graph(
        command,
        video_filter,
        use_voice=use_voice,
        use_music=use_music,
        use_logo=use_logo,
        logo_path=logo_path,
        source_has_audio=source_has_audio,
        filter_threads=str(gpu_profile["ffmpeg_filter_threads"]),
    )







    # =====================================================



    # VIDEO ENCODE



    # =====================================================







    best_encoder = select_best_h264_encoder()

    if best_encoder == "h264_nvenc":







        print()



        print(



            "=================================="



        )



        print(



            "FAST RENDER: NVIDIA NVENC"



        )



        print(



            f"Preset: "



            f"{NVENC_PRESET}"



        )



        print(



            "=================================="



        )







        command.extend([



            "-c:v",



            "h264_nvenc",







            "-preset",



            NVENC_PRESET,







            "-tune",



            NVENC_TUNE,







            "-rc",



            "constqp",







            "-qp",



            NVENC_QP,







            "-bf",



            NVENC_BFRAMES,







            "-pix_fmt",



            "yuv420p",



        ])
        if _is_stability_mode():
            command.extend(["-threads", "4"])







    elif best_encoder == "h264_qsv":

        print()
        print("==================================")
        print("FAST RENDER: INTEL QSV")
        print("==================================")
        command.extend([
            "-c:v", "h264_qsv",
            "-preset", "veryfast",
            "-global_quality", "22",
            "-pix_fmt", "yuv420p",
        ])

    elif best_encoder == "h264_amf":

        print()
        print("==================================")
        print("FAST RENDER: AMD AMF")
        print("==================================")
        command.extend([
            "-c:v", "h264_amf",
            "-quality", "speed",
            "-rc", "cqp",
            "-qp_i", "21",
            "-qp_p", "22",
            "-pix_fmt", "yuv420p",
        ])

    else:







        print()



        print(



            "[WARN] "



            "Khong tim thay GPU encoder."



        )



        print(



            "Fallback CPU ultrafast."



        )







        command.extend([



            "-c:v",



            "libx264",







            "-preset",



            "ultrafast",







            "-crf",



            "23",







            "-pix_fmt",



            "yuv420p",



        ])
        command.extend(["-threads", "4" if _is_stability_mode() else "0"])







    # =====================================================



    # AUDIO



    # =====================================================







    if not has_audio:
        command.append("-an")
    elif needs_audio_encode:
        command.extend(["-c:a", "aac", "-b:a", "160k", "-ar", "44100", "-ac", "2"])
    else:
        # Subtitle mode giu nguyen audio source o muc 100%.
        command.extend(["-c:a", "copy"])

    if PREVIEW_SECONDS:
        command.append("-shortest")

    command.extend(["-movflags", "+faststart", str(OUTPUT_PATH)])

    print("\nFFMPEG COMMAND:")
    print(" ".join(str(value) for value in command))

    run_ffmpeg_with_fallback(command, use_voice=needs_audio_encode)







    if not file_ok(



        OUTPUT_PATH



    ):



        raise RuntimeError(



            "FFmpeg khong tao "



            "duoc final video."



        )







    print()



    print(



        "=================================="



    )



    print(



        "RENDER HOAN TAT"



    )



    print(



        OUTPUT_PATH



    )



    print(



        "=================================="



    )











# =========================================================



# MAIN



# =========================================================







if __name__ == "__main__":







    if not file_ok(



        REGION_PATH



    ):



        raise FileNotFoundError(



            REGION_PATH



        )







    with open(



        REGION_PATH,



        "r",



        encoding="utf-8",



    ) as file:







        region = json.load(



            file



        )







    create_ass(



        region



    )







    render_final(



        region



    )
