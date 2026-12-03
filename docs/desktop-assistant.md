# Trợ lý máy tính SVN ERP (Windows)

Chương trình nhỏ chạy ở khay hệ thống, liên kết với tài khoản ERP của người dùng. **Khi người dùng không mở web ERP**, nó
báo thông báo bằng thông báo Windows; bấm vào thì mở đúng sự kiện. Nó có **cửa sổ danh sách thông báo riêng** (không dùng
danh sách của Windows), tách rõ ba mục. Khi người dùng đang mở web thì trợ lý im (web đã tự báo), nhưng vẫn ghi vào danh sách.

Mã nguồn app: `desktop/assistant` (Rust). Server: `packages/platform/identity` (thiết bị), `apps/realtime-api` (giao thông báo).

## Ba mục thông báo

| `category` | Hiển thị | Nguồn |
|---|---|---|
| `notification` | Thông báo | Chuông thông báo: giao việc, quy trình, duyệt, lịch, điều xe... (`notification.delivery.v1`) |
| `chat` | Chat nội bộ | Chat công ty, 1-1, nhóm (`core.chat.message`) |
| `work_chat` | Chat công việc | Chat trong công việc / dự án và nhắc tên (`workspace.chat.message.created`, `workspace.mention.created`) |

## Mô hình `Notice`

```json
{
  "id": "uuid",
  "category": "notification | chat | work_chat",
  "title": "Nguyễn Văn A · Nhóm kế toán",
  "body": "Anh xem giúp hồ sơ này",
  "link": "/dashboard#chat/<conversationId>",
  "occurredAt": "2026-12-03T10:42:00.000Z",
  "alert": true
}
```

- `link` luôn là **đường dẫn tương đối** của ERP, bắt đầu bằng `/`. App chỉ ghép với địa chỉ ERP rồi mở; từ chối mọi giá trị khác
  (`//`, `\`, `file:`, `javascript:`...). Đã có `model::link_url` kiểm.
- `alert`: server tính. `true` = người dùng **không mở web** lúc thông báo phát sinh, app nên hiện thông báo Windows. `false` =
  người dùng đang mở web, app **chỉ ghi vào danh sách**, không báo.
- `id` duy nhất; app khử trùng theo `id` (server có thể gửi lại sau khi nối lại).

## 1. Liên kết máy với tài khoản (device authorization grant)

Người dùng không nhập mật khẩu vào app. App xin mã, mở trình duyệt, người dùng đã đăng nhập ERP bấm "Đồng ý".
Địa chỉ gốc `B` mặc định `https://erp.svndts.com`. Tất cả JSON, `content-type: application/json`.

**a. Xin mã** (không đăng nhập, giới hạn tần suất theo IP)

```
POST B/api/auth/v1/desktop/link-requests
{ "deviceName": "DESKTOP-AB12", "appVersion": "0.2.0", "os": "windows" }
→ 201 {
  "deviceCode": "<chuỗi bí mật dài, chỉ app giữ>",
  "userCode": "WXYZ-2345",
  "verifyUrl": "B/account/desktop-assistant?code=WXYZ-2345",
  "expiresIn": 600,
  "interval": 3
}
```

App mở `verifyUrl` bằng trình duyệt mặc định và hiện `userCode` cho người dùng đối chiếu.

**b. Hỏi kết quả** (app gọi mỗi `interval` giây tới khi xong hoặc hết hạn)

```
POST B/api/auth/v1/desktop/link-requests/token
{ "deviceCode": "..." }
→ 200 { "status": "pending" }
→ 200 { "status": "approved", "deviceToken": "<bí mật dài>", "deviceId": "uuid", "userName": "Nguyễn Văn A" }
→ 200 { "status": "denied" }  |  { "status": "expired" }
```

`deviceToken` chỉ trả **một lần** (server lưu băm). App lưu vào kho thông tin xác thực của Windows (Credential Manager),
không ghi tệp thường.

**c. Người dùng đồng ý** (đăng nhập bằng cookie như trang web; do web gọi)

```
POST B/api/auth/v1/desktop/link-requests/approve   { "userCode": "WXYZ-2345", "approve": true }
```

**d. Quản lý máy** (đăng nhập bằng cookie)

```
GET    B/api/auth/v1/desktop/devices                → [{ id, deviceName, appVersion, os, createdAt, lastSeenAt, online }]
DELETE B/api/auth/v1/desktop/devices/:id            → 204 (gỡ máy: server ngắt kết nối và vô hiệu khoá ngay)
```

Mỗi người tối đa **5 máy**; vượt thì máy cũ nhất bị gỡ khi liên kết máy mới.

## 2. Nhận thông báo theo thời gian thực

Socket.IO v4, **chỉ websocket**, cùng máy chủ realtime của web:

```
wss://<host>/realtime/socket.io/?EIO=4&transport=websocket
CONNECT kèm auth: { "deviceToken": "<token>", "kind": "assistant", "appVersion": "0.2.0" }
```

Server → app:

| Sự kiện | Dữ liệu | Ý nghĩa |
|---|---|---|
| `session.ready` | `{ sessionId, tenantId, userId }` | Đã xác thực |
| `assistant.notice` | `Notice` | Một thông báo mới |
| `assistant.revoked` | `{ reason }` | Máy bị gỡ; app xoá token, dừng nối lại, báo "đã gỡ liên kết" |

App → server: không có sự kiện nào. Mất kết nối thì nối lại với thời gian chờ tăng dần (1s, 2s, 4s... tối đa 60s, có độ lệch ngẫu nhiên
để 50 máy không nối cùng lúc). Token sai/hết hiệu lực: server đóng kết nối với lỗi xác thực → app coi như bị gỡ, không thử lại.

Kết nối của trợ lý **không tính là "đang online"** (không ảnh hưởng chấm xanh, không làm trợ lý tự im).

## 3. Bổ sung thông báo bỏ lỡ (máy tắt hoặc mất mạng)

Server lưu hộp thông báo của trợ lý (giữ 14 ngày, tối đa 500 mục mỗi người). Sau mỗi lần nối được (và lúc mở app), app lấy phần chưa có:

```
GET B/api/realtime/v1/desktop/notices?after=<id mới nhất app đang có>&limit=100
Authorization: Bearer <deviceToken>
→ 200 { "items": [Notice...], "hasMore": false }   // cũ → mới, `alert` luôn false với mục bỏ lỡ
```

Chưa có `after` thì lấy 100 mục mới nhất. Có mục bỏ lỡ thì app hiện **một** thông báo tóm tắt "Bạn có N thông báo mới", không báo từng mục.

## 4. Cửa sổ danh sách (app)

- Mở từ biểu tượng khay (bấm trái hoặc mục "Mở danh sách thông báo").
- Ba tab: **Thông báo**, **Chat nội bộ**, **Chat công việc**, mỗi tab có số chưa đọc. Mới nhất ở trên, nhóm theo ngày.
- Bấm một mục: mở `link` trong trình duyệt, đánh dấu đã đọc. Có "Đánh dấu đã đọc tất cả" theo tab.
- Lưu cục bộ (tối đa 200 mục mỗi tab, tệp JSON ở `%LOCALAPPDATA%\SVN ERP Assistant`), còn sau khi tắt máy.
- Cài đặt: bật/tắt **hiện thông báo Windows** theo từng mục; tạm dừng báo 1 giờ / tới ngày mai; tự chạy khi bật máy; gỡ liên kết.
- Giao diện là trang HTML nhúng trong app, mở bằng WebView2 **khi cần** và đóng hẳn khi tắt cửa sổ (không tốn RAM lúc chạy nền).
  Máy chưa có WebView2 thì mở danh sách trên web thay thế.

## Bảo mật và không ảnh hưởng hệ thống hiện có

- Mã thiết bị chỉ cho phép nhận thông báo của chính người dùng, không gọi được API nghiệp vụ nào khác.
- Token lưu băm SHA-256 ở server; gỡ máy là vô hiệu ngay và ngắt socket đang mở.
- Không sửa hành vi của web, mobile, Web Push, FCM đang chạy: mọi thứ của trợ lý là phòng, bảng, route riêng.
- Kết nối kiểu trợ lý không đi qua kiểm tra Origin của trình duyệt (không có Origin); xác thực chỉ bằng `deviceToken`.
