# Cloudflare Turnstile ở form đăng nhập

Turnstile chặn bot tự điền form đăng nhập (dò mật khẩu hàng loạt). Không cần đưa tên miền qua proxy Cloudflare.

## Cách chạy

- `api` đọc cấu hình và là nơi duy nhất quyết định có Turnstile hay không. Trang `/login` và `/login/admin` hỏi
  `GET /api/auth/v1/login-options` ở máy chủ mỗi lần mở trang, nên đổi biến trên Coolify chỉ cần khởi động lại `api`, không build lại `web`.
- Form đăng nhập vẽ ô Turnstile (`action` = `login`, chỉ hiện khi Cloudflare cần người dùng bấm), gửi mã trong trường `captchaToken`
  của `POST /api/auth/v1/login`, và xin mã mới sau mỗi lần đăng nhập không thành công (mã chỉ dùng một lần).
- API gọi `siteverify` của Cloudflare, đối chiếu `success`, `hostname` và `action`. Lỗi xác minh chỉ tính vào bộ đếm theo IP, không tính
  vào email, để không ai khoá được tài khoản người khác mà không cần giải ô xác minh.

## Biến môi trường (service `api`)

| Biến | Ý nghĩa |
|---|---|
| `TURNSTILE_SITE_KEY` | Site key của widget. Thiếu là tắt Turnstile. |
| `TURNSTILE_SECRET_KEY` | Secret key của widget. Thiếu là tắt. Production không nhận khoá thử (`1x...AA`). |
| `TURNSTILE_EXPECTED_HOSTNAMES` | Hostname được nhận, cách nhau dấu phẩy, ví dụ `erp.svndts.com`. Trống thì không đối chiếu hostname. |
| `TURNSTILE_ENFORCE` | `false` (mặc định): chạy thử. `true`: bắt buộc. |

## Hai chế độ

- **Chạy thử** (`TURNSTILE_ENFORCE=false`): có mã thì kiểm và ghi log kết quả (`[Turnstile] Chạy thử, cho qua: ...`), nhưng không chặn ai,
  kể cả khi Cloudflare lỗi. Request không kèm mã cũng được ghi log kèm portal và user agent, để biết còn client nào chưa gửi mã.
- **Bắt buộc** (`TURNSTILE_ENFORCE=true`): thiếu mã, mã sai, sai hostname hay action thì trả 403 với `code` là `CAPTCHA_REQUIRED` hoặc
  `CAPTCHA_INVALID`; không gọi được Cloudflare thì trả 503 `CAPTCHA_UNAVAILABLE`.

## Client không có trình duyệt

Các client sau đăng nhập bằng `POST /api/auth/v1/login` mà không có ô Turnstile. Chế độ bắt buộc sẽ chặn chúng:

- App mobile (React Native): cần mở WebView vẽ ô Turnstile với cùng site key và `action` `login`, lấy mã rồi gửi trong `captchaToken`.
- Workflow n8n "Phiên ERP" (bot chấm công qua Messenger) đăng nhập bằng tài khoản từng người.
- Công cụ dev trong `tools/` (chỉ chạy ở máy dev, nơi Turnstile tắt).

## Các bước bật

1. Trên Cloudflare, mục Turnstile, tạo widget: Hostname `erp.svndts.com`, Widget mode `Managed`. Lấy site key và secret key.
2. Đặt trên Coolify cho `api`: `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY`, `TURNSTILE_EXPECTED_HOSTNAMES=erp.svndts.com`, giữ
   `TURNSTILE_ENFORCE=false`. Deploy.
3. Đăng nhập thử trên web; xem log `api`: không còn dòng "sai hostname", "sai action" hay "Cloudflare từ chối mã" cho các lần đăng nhập web.
4. Khi app mobile và các tích hợp ở mục trên đã gửi kèm mã (log không còn dòng "không kèm mã"), đặt `TURNSTILE_ENFORCE=true` rồi deploy.
5. Khi bật CSP ở gateway: cho phép `https://challenges.cloudflare.com` ở `script-src` và `frame-src`.

## Máy dev

Dùng khoá thử công khai của Cloudflare (chạy được trên `localhost`):
`TURNSTILE_SITE_KEY=1x00000000000000000000AA` (luôn qua) và `TURNSTILE_SECRET_KEY=1x0000000000000000000000000000000AA` (luôn qua).
Với khoá thử, Cloudflare luôn trả hostname `example.com` và không có `action`, nên API bỏ qua hai phép so đó. Secret
`2x0000000000000000000000000000000AA` luôn trượt, dùng để thử nhánh chặn.
