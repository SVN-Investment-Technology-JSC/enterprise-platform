# Thư hệ thống qua SMTP

`packages/adapters/mail` gửi thư hệ thống (mã xác minh, thư thử) qua máy chủ SMTP của công ty hoặc dịch vụ gửi thư. Service `api`
dùng adapter này; chưa cấu hình thì mọi chỗ gửi thư báo lỗi rõ ràng, phần còn lại của hệ thống chạy như cũ.

## Biến môi trường (service `api`)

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

## Kiểm cấu hình

Cổng quản trị nền tảng, mục **Thư điện tử**: xem cấu hình đang chạy (không hiện mật khẩu) và gửi thư thử tới một địa chỉ.
Lỗi trả về nói rõ cần kiểm biến nào (sai tài khoản, không kết nối được, máy chủ từ chối địa chỉ gửi). Mỗi super admin gửi tối đa
10 thư thử trong 10 phút.

API: `GET /api/platform/v1/mail` và `POST /api/platform/v1/mail/test` với `{ "to": "..." }` (super admin, cần CSRF).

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
