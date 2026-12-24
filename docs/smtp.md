# Thư hệ thống qua SMTP

`packages/adapters/mail` gửi thư hệ thống (mã xác nhận email cá nhân, mã quên mật khẩu, mật khẩu mới, thư thử) qua máy chủ SMTP của công ty
hoặc dịch vụ gửi thư. Service `api` dùng adapter này (worker không gửi thư hệ thống); chưa cấu hình thì mọi chỗ gửi thư báo
"Hệ thống chưa cấu hình email" (409), phần còn lại của hệ thống chạy như cũ.

## Nguồn cấu hình

Thứ tự ưu tiên: **cấu hình Super admin lưu ở DB nền tảng** (`subscription_schema.platform_system_mail`, migration platform 0038) → biến
môi trường `SMTP_*` bên dưới → chưa cấu hình. Adapter đọc nguồn trước MỖI lần gửi (cache 30 giây mỗi replica `api`, replica nhận lệnh lưu
xoá cache ngay), nên lưu xong là chạy, không cần khởi động lại.

Mật khẩu SMTP chỉ ghi: lưu dạng AES-256-GCM, khoá con tách bằng HKDF (nhãn `platform/system-mail-smtp-password`) từ **`MAIL_SECRET_KEY`**
(khoá đã đặt cho `api` và `worker` của tính năng Mail; khoá con riêng nên bản mã không lẫn với mật khẩu hộp thư). Không có khoá thì màn Super
admin báo và không cho lưu mật khẩu (không bao giờ lưu thô). Đổi `MAIL_SECRET_KEY` thì mật khẩu SMTP đã lưu không giải mã được: màn Super
admin báo, nhập lại mật khẩu rồi lưu. API không bao giờ trả mật khẩu; nhật ký `platform.system-mail.set` chỉ ghi "đổi/giữ/không có".

## Biến môi trường (service `api`, dùng khi chưa lưu cấu hình ở Super admin)

| Biến | Ý nghĩa |
|---|---|
| `SMTP_HOST` | Máy chủ SMTP. Thiếu là tắt gửi thư. |
| `SMTP_PORT` | Mặc định `587`. |
| `SMTP_SECURE` | `true`: TLS ngay từ đầu (cổng 465). `false`: STARTTLS bắt buộc. Trống thì tự chọn theo cổng. |
| `SMTP_USER`, `SMTP_PASS` | Tài khoản đăng nhập SMTP. Không có `SMTP_USER` thì gửi không xác thực. |
| `SMTP_FROM` | Người gửi, ví dụ `SVN ERP <no-reply@auth.svndts.com>`. Thiếu là tắt gửi thư. |
| `SMTP_PLAINTEXT` | Chỉ cho máy dev: `true` cho phép gửi không TLS tới hộp thư thử. Production bỏ qua biến này. |
| `WEB_APP_URL` | Địa chỉ web người dùng mở (mặc định `https://erp.svndts.com`), dùng cho liên kết đặt lại mật khẩu và liên kết trong thư. |

Adapter luôn kiểm chứng chỉ TLS của máy chủ thư (TLS 1.2 trở lên), gắn header `Auto-Submitted: auto-generated`, nhận một địa chỉ
mỗi lần gửi và gộp tiêu đề về một dòng.

## Cấu hình và kiểm ở Super admin

Cổng quản trị nền tảng, mục **Thư điện tử**: sửa máy chủ, cổng, bảo mật (STARTTLS hoặc TLS), tài khoản, mật khẩu (để trống là giữ), địa chỉ
gửi, tên người gửi; gửi thư thử tới một địa chỉ. Lỗi trả về nói rõ cần kiểm gì (sai tài khoản, không kết nối được, máy chủ từ chối địa chỉ
gửi). Mỗi super admin gửi tối đa 10 thư thử trong 10 phút.

API (super admin, ghi cần CSRF):

- `GET /api/platform/v1/platform-settings/mail` → `{ source: 'database'|'env'|'none', configured, host, port, secure, user, hasPassword, from, fromName, updatedAt, encryptionReady, problem }`
- `PUT /api/platform/v1/platform-settings/mail` `{ host, port, secure, user?, password?, from, fromName? }` → như GET
- `POST /api/platform/v1/platform-settings/mail/test` `{ to }` → `{ ok: true, message, messageId }`

## Email cá nhân và quên mật khẩu

Nhân viên tự nhập **email cá nhân** (khác email đăng nhập công ty) ở *Tài khoản của tôi*, xác nhận bằng mã 6 số gửi tới email đó. Quên mật
khẩu ở trang đăng nhập (web, mobile): nhập email đăng nhập → mã 6 số gửi tới email cá nhân đã xác nhận → nhập đúng mã thì hệ thống tự sinh
mật khẩu mới (14 ký tự), đặt cho tài khoản, thu hồi mọi phiên (web, mobile, trợ lý) và gửi mật khẩu mới tới email đó.

- Mã chỉ lưu băm (`sha256("<id yêu cầu>:<mã>")`), hạn 10 phút, tối đa 5 lần nhập sai mỗi mã, dùng một lần, gửi lại sau 60 giây.
- Giới hạn gửi: mỗi tài khoản/email 5 thư mỗi giờ, mỗi IP 30 thư mỗi giờ; nhập sai mã: 30 lần mỗi 15 phút mỗi IP (bộ đếm trong bộ nhớ từng replica).
- Chống dò tài khoản: email đăng nhập đúng định dạng thì luôn trả 200 cùng hình dạng; không có tài khoản hoặc chưa có email cá nhân đã xác
  nhận thì `maskedEmail = null` và không gửi gì.
- Dữ liệu: DB tenant `core_schema.user_recovery_emails`, `core_schema.user_recovery_email_codes` (migration tenant core 0082); DB nền tảng
  `identity_schema.tenant_password_forgot_requests` (platform 0038).
- Nhật ký (không có mã, không có mật khẩu): `identity.recovery_email.verified`, `identity.recovery_email.removed`, `identity.password.reset_by_email`.

API (lỗi trả `{ message }` tiếng Việt):

- Đã đăng nhập: `GET|PUT {email}|DELETE /api/platform/v1/me/recovery-email`, `POST /api/platform/v1/me/recovery-email/verify {requestId, code}`,
  `POST /api/platform/v1/me/recovery-email/resend {requestId}`.
- Công khai: `POST /api/auth/v1/password/forgot {email}`, `POST /api/auth/v1/password/forgot/verify {requestId, code}`,
  `POST /api/auth/v1/password/forgot/resend {requestId}`.

## Gửi qua Gmail hoặc Google Workspace

- `SMTP_HOST=smtp.gmail.com`, `SMTP_PORT=587` (hoặc `465`).
- `SMTP_USER` là địa chỉ đầy đủ của hộp thư gửi.
- `SMTP_PASS` là mật khẩu ứng dụng 16 ký tự. Chỉ tạo được khi tài khoản đã bật xác minh 2 bước. Tài khoản Workspace còn cần quản trị viên cho phép.
- `SMTP_FROM` dùng đúng hộp thư đó, ví dụ `SVN ERP <no-reply@congty.vn>`. Gmail không giữ địa chỉ gửi khác nếu chưa thêm nó làm địa chỉ "Gửi thư với tư cách".
- Nên dùng hộp thư riêng cho hệ thống, không dùng hộp thư cá nhân.
- Đổi mật khẩu tài khoản Google thì mật khẩu ứng dụng mất hiệu lực, thư sẽ ngừng gửi. Sau mỗi lần đổi, tạo mật khẩu ứng dụng mới và kiểm lại bằng nút gửi thư thử.
- Gmail có giới hạn số thư mỗi ngày. Đủ cho mã xác minh, không dùng để gửi thư hàng loạt.

## Tên miền gửi thư

Khi dùng dịch vụ gửi thư riêng (không phải Gmail), nên gửi từ một tên miền con riêng, ví dụ `auth.svndts.com`, để cấu hình gửi thư không ảnh hưởng hộp thư của công ty:

- SPF chỉ cho phép máy chủ gửi thư đã chọn, kết thúc bằng `-all`;
- DKIM khoá 2048 bit theo hướng dẫn của dịch vụ gửi thư;
- DMARC `p=reject` khi đã thấy thư thử qua SPF và DKIM.

## Máy dev

Chạy hộp thư thử (ví dụ Mailpit, SMTP cổng 1025, giao diện cổng 8025) rồi đặt
`SMTP_HOST=localhost`, `SMTP_PORT=1025`, `SMTP_PLAINTEXT=true`, `SMTP_FROM=SVN ERP <no-reply@localhost.test>`.
