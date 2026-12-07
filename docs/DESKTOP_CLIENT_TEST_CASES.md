# ReupAI Desktop Client — Test Case Matrix

Tài liệu đặc tả bộ test case cho kiến trúc **Dual-Platform**:
- **Nền tảng chính**: Desktop Client App (`ReupAI.exe` mở cửa sổ ứng dụng riêng bằng Edge/Chrome/Chromium App-Mode + profile tách biệt `%LOCALAPPDATA%\ReupAI\desktop_profile`, chống ngủ nền khi render/upload).
- **Nền tảng thứ 2**: Website `https://www.reupai.cloud` vẫn hoạt động đầy đủ song song cho trình duyệt, landing page, bảng giá, Admin (`/admin/users`, `/admin/feedback`), Billing và Social OAuth.

---

## Nhóm A — Desktop Shell & Window Lifecycle (`TC-A01` .. `TC-A06`)

| ID | Tên Test Case | Điều kiện tiên quyết | Các bước thực hiện | Kết quả mong đợi | Tự động hóa |
|---|---|---|---|---|---|
| **TC-A01** | Thứ tự tìm trình duyệt App-Mode | Hệ thống có hoặc không có `REUP_DESKTOP_BROWSER_PATH`, Edge, Chrome, Playwright Chromium | Gọi `find_chromium_binary()` lần lượt với các cấu hình giả lập. | Ưu tiên theo thứ tự: `REUP_DESKTOP_BROWSER_PATH` → Microsoft Edge → Google Chrome → Playwright Chromium → `None` (fallback về trình duyệt mặc định). | `tests/test_desktop_client.py` |
| **TC-A02** | Tham số App-Mode & Profile tách biệt | Có binary Chromium | Gọi `build_desktop_launch_args(exe, url, profile_dir)` | Chứa đủ `--app=<url>`, `--user-data-dir=<profile_dir>`, `--no-first-run`, `--no-default-browser-check`, `--disable-background-timer-throttling`, `--disable-renderer-backgrounding`, `--disable-backgrounding-occluded-windows`, `--window-size=1380,880`. | `tests/test_desktop_client.py` |
| **TC-A03** | Single-instance focus | Local Engine đang chạy và cửa sổ Desktop đang mở | Mở `ReupAI.exe` lần thứ 2 hoặc gọi `POST /api/desktop/focus` với `LOCAL_TOKEN` | Không sinh thêm cửa sổ trùng hoặc mở tab trình duyệt mới; focus lại cửa sổ Desktop hiện có (`focused=True, launched=False`). | `tests/test_desktop_client.py` |
| **TC-A04** | Duy trì Web làm nền tảng thứ 2 | Local Engine khởi động trên khay hệ thống | Kiểm tra menu tray & test `REUP_UI_MODE=web` | Tray có nút mặc định **"Mở ứng dụng ReupAI"** và nút phụ **"Mở bản Web trên trình duyệt"**. Khi `REUP_UI_MODE=web`, `open_desktop()` mở thẳng web trên trình duyệt mặc định. | `tests/test_desktop_client.py` |
| **TC-A05** | Trang Bootloader `/desktop` | Local Engine đang chạy | `GET http://127.0.0.1:17888/desktop` | Trả HTTP 200 HTML tiếng Việt, tự chuyển sang `<web_url>/app?client=desktop` khi có mạng, hiển thị nút **Thử kết nối lại**, **Mở bản Web**, **Trạng thái Local Engine** khi mất mạng; không lộ `LOCAL_TOKEN`. | `tests/test_desktop_client.py` |
| **TC-A06** | Nhận diện chế độ Desktop trên Frontend | Frontend mở từ `?client=desktop` hoặc web thường | Chạy `syncClientModeFromLocation()` và `getClientMode()` khi chuyển trang | `?client=desktop` được lưu vào `sessionStorage` để giữ trạng thái `"desktop"` khi điều hướng nội bộ; web thường giữ `"web"`; `?client=web` đặt lại về `"web"`. | `web/tests/desktop-client-runtime.test.mjs` |

---

## Nhóm B — Bảo mật Local Engine & Dual-Platform Auth (`TC-B01` .. `TC-B04`)

| ID | Tên Test Case | Điều kiện tiên quyết | Các bước thực hiện | Kết quả mong đợi | Tự động hóa |
|---|---|---|---|---|---|
| **TC-B01** | Khai báo capabilities mới | Local Engine v0.2.70 | `GET /api/health` | Trả về `capabilities.desktop_client === true` và `capabilities.social_connection_storage === true`. | `tests/test_desktop_client.py` |
| **TC-B02** | Bảo vệ `POST /api/desktop/focus` | Local Engine đang chạy | Gọi endpoint không có token, dùng browser session token, hoặc có header `Origin` | Từ chối với HTTP 401/403. Chỉ chấp nhận `Authorization: Bearer <LOCAL_TOKEN>` nội bộ không kèm `Origin`. | `tests/test_desktop_client.py` |
| **TC-B03** | Giữ nguyên CORS & Origin allowlist cho Web | Local Engine đang chạy | Gọi `/api/authorize/connect` với Origin không nằm trong `ALLOWED_ORIGINS` | Trả về HTTP 403, đảm bảo bản Web vẫn được bảo vệ chặt. | `tests/test_local_engine_authorization.py` |
| **TC-B04** | Không rò rỉ `LOCAL_TOKEN` | Local Engine đang chạy | Kiểm tra HTML `/desktop`, JSON `/api/health` | Tuyệt đối không chứa giá trị `LOCAL_TOKEN`. | `tests/test_desktop_client.py` |

---

## Nhóm C — Quản lý Cloud Admin & Billing (`TC-C01` .. `TC-C03`)

| ID | Tên Test Case | Điều kiện tiên quyết | Các bước thực hiện | Kết quả mong đợi | Tự động hóa |
|---|---|---|---|---|---|
| **TC-C01** | Ràng buộc Billing khi chạy job từ Desktop/Web | Billing enabled | Gọi `POST /api/process` với `billing_token` hợp lệ / không hợp lệ | `services.billing.claim` và `finish` vẫn thực thi đầy đủ; từ chối nếu token hết hạn hoặc bị chỉnh sửa. | `tests/test_billing_bridge.py` |
| **TC-C02** | Xác thực chủ sở hữu tài khoản Supabase | Có Supabase Bearer token | Gọi `GET /api/social/session` không token / token sai | Trả HTTP 401, ngăn đọc/ghi credential của tài khoản khác. | `tests/test_social_identity.py` |
| **TC-C03** | Bảo mật endpoint refresh token TikTok | Có `POST /api/social/oauth/refresh` | Gọi thiếu Bearer token, sai provider, thiếu `refresh_token` | Chặn mọi request không hợp lệ (400/401); `TIKTOK_CLIENT_SECRET` chỉ nằm trên server Vercel. | `web/tests/desktop-client-runtime.test.mjs` |

---

## Nhóm D — Kết nối & Đăng video YouTube, TikTok, Facebook (`TC-D01` .. `TC-D08`)

| ID | Tên Test Case | Điều kiện tiên quyết | Các bước thực hiện | Kết quả mong đợi | Tự động hóa |
|---|---|---|---|---|---|
| **TC-D01** | Tương thích ngược YouTube DPAPI | Đã có `social/<owner>/youtube/connection.dat` | Gọi `youtube_publishing.connection_status(owner)` | Đọc được kênh YouTube cũ mà không cần khách kết nối lại. | `tests/test_youtube_publishing.py` |
| **TC-D02** | Lưu kết nối TikTok vào Windows DPAPI | User A hợp lệ | Gọi `save_connection(owner, "tiktok", {token, refresh_token, expires_in, target})` | Tạo file mã hóa tại `config/social/<owner>/tiktok/connection.dat`; `connection_status()` trả `connected=True, has_refresh_token=True` và **không** chứa `token` hay `refresh_token`. | `tests/test_desktop_client.py` |
| **TC-D03** | Lưu nhiều Fanpage Facebook & đổi Page | User A có nhiều Fanpage | Lưu `{token, pages}` → gọi `select_page(owner, "facebook", page2_id)` | `connection_status()` trả về danh sách `{id, name}` an toàn (không chứa page token), đổi `target` sang `page2` thành công. | `tests/test_desktop_client.py` |
| **TC-D04** | Cô lập kết nối theo tài khoản | User A đã lưu TikTok/Facebook | User B gọi `connection_status(user_b, ...)` hoặc `start(user_b, ...)` | User B thấy `connected=False` và không thể dùng credential của User A. | `tests/test_desktop_client.py` |
| **TC-D05** | Đăng video từ DPAPI & tương thích ngược | Đã lưu DPAPI cho provider | Gọi `start(owner, provider, {confirmed: True, request_id, target_id, message})` không truyền `token`; và gọi kiểu cũ có truyền `token` | Cả 2 trường hợp đều resolve được token và gửi job thành công. | `tests/test_desktop_client.py` & `tests/test_social_publishing.py` |
| **TC-D06** | Tự động làm mới `refresh_token` TikTok | Token TikTok đã hết hạn nhưng còn `refresh_token` | Gọi `connection_status(owner, "tiktok", account_token=...)` hoặc `resolve_token(...)` | Gọi `POST /api/social/oauth/refresh`, cập nhật `token`/`refresh_token`/`expires_at` mới vào DPAPI và giữ `connected=True`. Nếu refresh lỗi 401/403 thì đánh dấu `needs_reauthorization=True`. | `tests/test_desktop_client.py` |
| **TC-D07** | Ngắt kết nối MXH sạch sẽ | Đã có `connection.dat` | Gọi `disconnect(owner, provider)` (`DELETE /api/youtube/social/{provider}/connection`) | Xóa `connection.dat`, `connection_status()` trả về `connected=False`. | `tests/test_desktop_client.py` |
| **TC-D08** | Đồng bộ giữa Desktop App, Web & migrate `localStorage` | Frontend nối Engine hỗ trợ `social_connection_storage` | Mở App hoặc Web với token cũ trong `localStorage` hoặc kết nối OAuth mới | Tự động đẩy token cũ từ `localStorage` vào DPAPI trên Local Engine rồi xóa token thô khỏi `localStorage`; cả Desktop App và Web dùng chung 1 trạng thái kết nối. | Kiểm tra tích hợp UI + build Next.js |

---

## Nhóm R — Độ ổn định Render FFmpeg & Phục hồi (`TC-R01` .. `TC-R15`)

| ID | Tên Test Case | Điều kiện tiên quyết | Các bước thực hiện | Kết quả mong đợi | Tự động hóa |
|---|---|---|---|---|---|
| **TC-R01** | Fallback NVENC → CPU `libx264` | Lệnh FFmpeg dùng `h264_nvenc` | Giả lập các lần chạy NVENC trả exit code 1 | `run_ffmpeg_with_fallback()` tự chuyển sang `libx264` CPU và hoàn tất xuất video. | `tests/test_render_stability.py` |
| **TC-R02** | Fallback khi CUDA decode lỗi | Lệnh FFmpeg có `-hwaccel cuda` + `h264_nvenc` | Giả lập lần 1 lỗi do codec nguồn không hỗ trợ NVDEC | Gỡ `-hwaccel cuda` (decode software, vẫn encode NVENC) thành công trước khi phải hạ xuống CPU. | `tests/test_render_stability.py` |
| **TC-R03** | Fallback `-c:a copy` → `aac` | Chế độ `subtitle` có `-c:a copy` | Giả lập audio gốc (vd Opus/FLAC) không copy được vào MP4 | Tự chuyển sang `-c:a aac` và render thành công. | `tests/test_render_stability.py` |
| **TC-R04** | Tái sử dụng checkpoint video dài | Đã có `seg_00000.mp4` hợp lệ + `checkpoint.json` khớp chữ ký | Chạy lại `_render_segmented_long_video()` | Bỏ qua `seg_00000`, chỉ encode các đoạn còn thiếu và dọn `.render_chunks` sau khi ghép xong. | `tests/test_long_video_resilience.py` |
| **TC-R05** | Phục hồi segment hỏng / 0 byte | `seg_00000` hợp lệ, `seg_00001` bị hỏng 0 byte | Chạy `_render_segmented_long_video()` | `_segment_video_ok()` phát hiện đoạn hỏng và chỉ render lại `seg_00001`, không ghép file lỗi. | `tests/test_render_stability.py` |
| **TC-R06** | Đổi cấu hình vô hiệu hóa checkpoint cũ | Đổi blur/tỉ lệ/anti-reuse/voice | Tính `_render_checkpoint_signature()` | Chữ ký thay đổi hoàn toàn so với cấu hình cũ, tránh ghép nhầm đoạn cũ. | `tests/test_v060_regressions.py` |
| **TC-R07** | Giữ thành phẩm cũ khi `concat` hoặc rerender lỗi | Đã có file thành phẩm cũ | Gây lỗi ở bước `concat` hoặc `rerender` | Giữ nguyên file thành phẩm cũ, xóa `.tmp`, trả thông báo lỗi rõ ràng từ `_ffmpeg_error_tail()`. | `tests/test_render_stability.py` & `tests/test_output_subtitle_revision.py` |
| **TC-R08** | Độ phân giải lẻ & boxblur siêu nhỏ | Vùng blur có tọa độ/kích thước lẻ hoặc nhỏ | Kiểm tra `even_int()`, `_safe_boxblur_filter()` và chạy `render_final()` với `ffmpeg` thật | Không dính lỗi `width not divisible by 2` hay `luma_radius too large`; file xuất hợp lệ qua `ffprobe`. | `tests/test_render_stability.py` |
| **TC-R09** | Video gốc câm (không có audio stream) | Video MP4 chỉ có stream hình | Chạy `render_final()` thật ở cả `subtitle` và `voiceover` | Mode `subtitle` xuất `-an` thành công; mode `voiceover` ghép track giọng nói thành MP4 có video + audio chuẩn. | `tests/test_render_stability.py` |
| **TC-R10** | Đường dẫn tiếng Việt, khoảng trắng, ngoặc, dấu phẩy & dấu `'` | Thư mục chứa Unicode/ký tự đặc biệt (`Tập 1 (bản mới), [hd]` và `O'Brien`) | Chạy `render_final()` thật và kiểm tra `concat.txt` | `ffmpeg_filter_path()` và `concat.txt` escape chuẩn, `ffmpeg` render thành công và `ffprobe` đọc tốt. | `tests/test_render_stability.py` |
| **TC-R11** | Video siêu ngắn (< 1 giây) | Video gốc 0.4 giây có audio | Chạy `render_final()` thật ở chế độ `subtitle` | Xuất MP4 hợp lệ, không crash hoặc tạo file 0 byte. | `tests/test_render_stability.py` |
| **TC-R12** | Dừng job đang chạy (`/api/jobs/{id}/stop`) | Job đang ở trạng thái `processing` | Gọi `api_process_stop()` | Hủy/kill tiến trình con sạch sẽ, không giữ trạng thái active. | `tests/test_v060_regressions.py` |
| **TC-R13** | Cảnh báo ổ cứng sắp đầy | Dung lượng trống < `REUP_MIN_FREE_DISK_BYTES` | Gọi kiểm tra dung lượng trước download/render | Chặn sớm trước khi ghi file MP4 hỏng. | `tests/test_v060_regressions.py` |
| **TC-R14** | Phục hồi hàng đợi sau khi tắt/restart Engine đột ngột | Có các job `queued`, `processing`, `stopping` và `completed` trong SQLite | Gọi `job_db.recover_interrupted_jobs()` | Các job đang dở chuyển sang `interrupted`, `completed` giữ nguyên, `list_active_jobs()` rỗng để chạy job mới bình thường. | `tests/test_render_stability.py` |
| **TC-R15** | Soak Test trên Desktop App thu nhỏ (Manual/QA) | Desktop App mở, cửa sổ thu nhỏ xuống taskbar | Chạy liên tiếp 10–15 video hỗn hợp (dài >60p, 9:16 inpaint+voice+BGM+logo, 16:9 1080p) | RAM ổn định, không còn `ffmpeg.exe` treo sau khi xong, 100% file xuất khớp thời lượng `ffprobe` ±0.5s. | Checklist QA phát hành |

