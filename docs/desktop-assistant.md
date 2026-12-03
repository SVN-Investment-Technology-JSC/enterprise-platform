# Trợ lý máy tính SVN ERP (Windows)

Chương trình nhỏ chạy ở khay hệ thống, liên kết với tài khoản ERP của người dùng. **Khi người dùng không mở web ERP**, nó
báo thông báo bằng thông báo Windows; bấm vào thì mở đúng sự kiện. Nó có **cửa sổ danh sách thông báo riêng** (không dùng
danh sách của Windows), tách rõ ba mục. Khi người dùng đang mở web thì trợ lý im (web đã tự báo), nhưng vẫn ghi vào danh sách.

Mã nguồn app: `desktop/assistant` (Rust). Server: `packages/platform/identity` (thiết bị), `apps/realtime-api` (giao thông báo).

**Chỉ báo, không trả lời tại chỗ.** Trợ lý không có ô nhập hay nút gửi: mỗi thông báo có một đường dẫn, bấm vào là mở đúng sự kiện
trên web (đúng hồ sơ, công việc, lịch hay cuộc trò chuyện), việc trả lời làm trên web.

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
  "verifyPath": "/account/desktop-assistant?code=WXYZ-2345",
  "expiresIn": 600,
  "interval": 3
}
```

App ghép `verifyPath` với địa chỉ ERP của nó (`B`) rồi mở bằng trình duyệt mặc định, và hiện `userCode` cho người dùng đối chiếu. (Server không trả địa chỉ tuyệt đối vì không biết tên miền công khai.)

**b. Hỏi kết quả** (app gọi mỗi `interval` giây tới khi xong hoặc hết hạn)

```
POST B/api/auth/v1/desktop/link-requests/token
{ "deviceCode": "...", "deviceName": "DESKTOP-AB12", "appVersion": "0.2.0", "os": "windows" }   // 3 trường sau tuỳ chọn
→ 200 { "status": "pending" }
→ 200 { "status": "approved", "deviceToken": "<bí mật dài>", "deviceId": "uuid" }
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

**e. Máy tự gỡ chính nó** (không cookie; xác thực bằng khoá thiết bị)

```
DELETE B/api/auth/v1/desktop/devices/self           Authorization: Bearer <khoá thiết bị>   → 204 (khoá sai/đã gỡ → 401)
```

App gọi khi người dùng bấm "Gỡ liên kết máy này" và khi liên kết lại (gỡ bằng khoá cũ sau khi đã có khoá mới). Best-effort: chờ tối đa ~5 giây,
lỗi mạng/401/5xx vẫn xoá khoá cục bộ. Khi đổi mã, server cũng tự gỡ khoá cũ của chính người đó có cùng `deviceName`.

Mỗi người tối đa **5 máy**; vượt thì máy cũ nhất bị gỡ khi liên kết máy mới.

### 1b. Cài đặt một chạm từ web (đường chính)

Người dùng đang đăng nhập web bấm **"Đồng ý cài trợ lý"**. Đây là lần đồng ý duy nhất; không còn bước duyệt thứ hai.

1. Web gọi (cookie + CSRF như các lệnh ghi khác):
   ```
   POST B/api/auth/v1/desktop/link-codes
   → 201 { "deviceCode": "<bí mật dài, dùng một lần>", "expiresIn": 900 }
   ```
   Server tạo sẵn một yêu cầu **đã duyệt** cho đúng người đang đăng nhập, hết hạn sau 15 phút. Cùng lúc web bắt đầu tải bộ cài.
2. Người dùng chạy tệp tải về. Tệp này **vừa là bộ cài vừa là app** (xem "Tự cài đặt" dưới).
3. Web hiện nút **"Mở trợ lý để hoàn tất"** trỏ tới đường dẫn riêng của app:
   ```
   svnerp-assistant://link?code=<deviceCode>
   ```
   App nhận `code`, gọi `POST …/link-requests/token` (kèm tên máy, phiên bản) và nhận khoá thiết bị ngay vì yêu cầu đã duyệt sẵn. Trang web thăm dò `GET …/devices` mỗi 3 giây để chuyển sang "Đã liên kết" khi máy xuất hiện.
4. Nếu người dùng chạy tệp mà chưa qua web (hoặc quên bước 3), app dùng luồng 1a (xin mã, mở trình duyệt, người dùng bấm "Đồng ý").

`deviceCode` trong đường dẫn chỉ sống 15 phút và dùng một lần; đổi xong là vô hiệu.

### 1c. Tự cài đặt (app là chính bộ cài)

Một tệp `erp-assistant.exe`, **không cần quyền quản trị**, Windows 10 và 11 (bản 64-bit). Lần đầu chạy từ nơi khác `%LOCALAPPDATA%\SVN ERP Assistant\`:

- chép chính nó vào thư mục đó (`erp-assistant.exe`), chạy bản đã cài rồi thoát bản vừa tải;
- đăng ký đường dẫn `svnerp-assistant://` cho người dùng hiện tại (`HKCU\Software\Classes\svnerp-assistant`);
- bật tự chạy khi đăng nhập Windows (`HKCU\...\Run`);
- tạo lối tắt Start Menu có AppUserModelID `vn.svndts.erp.assistant` (để thông báo Windows hiện đúng tên và bấm vào luôn hoạt động);
- chạy ngầm ở khay hệ thống, không mở cửa sổ nào; chỉ hiện một thông báo "Trợ lý SVN ERP đã sẵn sàng" sau khi liên kết xong.

Cài lại / nâng cấp: chạy tệp mới thì ghi đè bản cũ (đóng bản đang chạy trước). Mục menu khay "Gỡ cài đặt" xoá lối tắt, khoá đăng ký, tự chạy và thư mục dữ liệu (hỏi xác nhận, không xoá âm thầm). macOS để sau.

Đường dẫn `svnerp-assistant://` chỉ cần `link`; từ chối mọi lệnh khác. Bản đang chạy nhận đường dẫn qua cơ chế một bản duy nhất.

### 1d. Cài tự động: file tải về mang sẵn mã liên kết

Người dùng chỉ bấm "Cài trợ lý" trên web rồi chạy file vừa tải; không gõ mã, không bấm "Mở trợ lý".

1. Web gọi `POST /api/auth/v1/desktop/link-codes` (cookie + CSRF). Trả `{ deviceCode, expiresIn: 900, downloadUrl }`, với
   `downloadUrl = /api/auth/v1/desktop/installer?code=<deviceCode>`.
2. Trình duyệt mở `downloadUrl` (không cần cookie, mã là bằng chứng). Server kiểm mã còn dùng được (đã duyệt sẵn, chưa đổi,
   chưa hết hạn; sai thì `404`), rồi trả file `.exe` với `Content-Disposition: attachment; filename="SVN-ERP-Assistant-<deviceCode>.exe"`.
   File lấy từ `DESKTOP_ASSISTANT_DOWNLOAD_URL` (mặc định GitHub Release cố định `desktop-assistant-latest`, tệp `erp-assistant.exe`),
   giữ trong bộ nhớ 10 phút; nơi phát hành chưa có bản thì `503`. Giới hạn 60 lượt/10 phút/IP.
3. Lần chạy đầu, app đọc tên file của chính nó (`SVN-ERP-Assistant-([A-Za-z0-9_-]{20,200})`, chịu hậu tố " (1)" của Windows), tự cài
   vào `%LOCALAPPDATA%\SVN ERP Assistant\`, chạy bản đã cài với mã đó và đổi lấy khoá thiết bị như mục 1 (không cần xác nhận thêm).
4. Web hỏi `GET …/devices` tới khi thấy máy mới online thì báo "Đã liên kết".
4b. Trang đăng nhập (chưa biết người dùng là ai): web phát cùng thẻ mời, nhưng tải `GET /api/auth/v1/desktop/installer` KHÔNG kèm mã, trả
   bộ cài chung `SVN-ERP-Assistant.exe`. App cài xong, không có mã trong tên file nên tự xin mã ngắn (mục 1) và mở trang
   `/account/desktop-assistant?code=XXXX-XXXX` trong trình duyệt; chưa đăng nhập thì `/login?next=<đường dẫn đó>` và đăng nhập xong web quay lại
   đúng trang để người dùng bấm Đồng ý. Chỉ nhận `next` là đường dẫn `/account/desktop-assistant…` cùng nguồn.
5. IT đẩy hàng loạt: `erp-assistant.exe --install --silent [--link-code <mã>]` (script `deploy/Install-SvnErpAssistant.ps1`).

Mã nằm trong tên file trên đĩa của người dùng tới khi họ xoá file; vì vậy mã chỉ sống 15 phút và chỉ đổi được một lần.

### 1e. Gỡ liên kết và liên kết lại

- `DELETE /api/auth/v1/desktop/devices/self` (Authorization: Bearer khoá thiết bị, không cần cookie) → `204`; khoá sai hoặc đã gỡ → `401`.
  App gọi khi người dùng chọn "Gỡ liên kết máy này" hoặc khi liên kết lại sang tài khoản khác (bằng khoá cũ), nền, chờ tối đa 5 giây,
  lỗi chỉ ghi nhật ký; khoá cục bộ luôn bị xoá ngay.
- Khi đổi mã lấy khoá (`link-requests/token`), server gỡ các máy còn hiệu lực của chính người đó có cùng `deviceName`, nên cài lại
  hay liên kết lại trên cùng một máy không để lại máy trùng trong danh sách. Không đụng máy của người khác trùng tên.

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

Chưa có `after` thì lấy 100 mục mới nhất.

**Cuộn xuống tải thêm** (mục cũ hơn): `GET …/notices?before=<id mục cũ nhất app đang có>&category=<notification|chat|work_chat>&limit=30`
→ `{ "items": [Notice...] (cũ → mới), "hasMore": true|false }`, trong đó `hasMore` = còn mục cũ hơn nữa. Không có `before` mà có `category` thì
trả trang mới nhất của mục đó. Mốc không còn trong hộp (đã dọn) hoặc không phải của người này thì trả rỗng, `hasMore: false`. Có mục bỏ lỡ thì app hiện **một** thông báo tóm tắt "Bạn có N thông báo mới", không báo từng mục.

## 4. Cửa sổ danh sách (app)

- **Tải dần khi cuộn** (dữ liệu nhiều vẫn mượt): mỗi tab chỉ vẽ một "cửa sổ" 30 mục mới nhất. Kéo gần cuối thì giao diện gửi `{cmd:"more",category}`;
  app nới cửa sổ thêm 30 mục. Hết mục trên máy mà server còn thì app lấy trang cũ hơn (`before`), hợp vào kho (phần vượt 200 mục chỉ giữ
  trong bộ nhớ, không ghi đĩa), rồi gửi lại trạng thái. Ảnh chụp trạng thái cho mỗi mục gồm `items` (chỉ phần cửa sổ, mới → cũ),
  `hasMore` (còn mục chưa hiện, trên máy hoặc trên server), `loadingMore` (đang lấy từ server). Số chưa đọc luôn tính trên TOÀN BỘ kho.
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
