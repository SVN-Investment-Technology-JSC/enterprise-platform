# Trợ lý máy tính SVN ERP (Windows)

Chương trình nhỏ chạy ở khay hệ thống, liên kết với tài khoản ERP của người dùng. **Khi người dùng không mở web ERP**, nó
báo thông báo bằng thông báo Windows; bấm vào thì mở đúng sự kiện. Nó có **cửa sổ danh sách thông báo riêng** (không dùng
danh sách của Windows), tách rõ ba mục. Khi người dùng đang mở web thì trợ lý im (web đã tự báo), nhưng vẫn ghi vào danh sách.

Mã nguồn app: `desktop/assistant` (Rust). Server: `packages/platform/identity` (thiết bị), `apps/realtime-api` (giao thông báo).

**Một ERP desktop, không cần mở web.** Mỗi thông báo có một đường dẫn; bấm vào là xử lý NGAY TRONG TRỢ LÝ: chat mở đúng đoạn ở tab
chat, mọi loại chuông (duyệt đơn, phiếu, công văn, công việc, lịch…) mở trang xử lý ở MỘT CỬA SỔ RIÊNG của bản ghi đó (mục 5d, 6; trước đây nhúng trong cửa sổ làm việc của khung).
Chỉ vài loại thật sự không nhúng được mới mở trình duyệt (bảng phủ sóng ở mục 6).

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
- `alert`: server tính. `true` = người dùng **không đang NHÌN trang ERP** lúc thông báo phát sinh (không có tab web nào vừa hiện vừa được chọn;
  có tab mở ở nền vẫn là `true`), app nên hiện thông báo Windows. `false` = người dùng đang nhìn web (trang tự báo bằng toast trong trang), app
  **chỉ ghi vào danh sách**, không báo. Trang web báo trạng thái qua socket (`presence.looking {looking}`: khi đổi, nhắc lại mỗi 30 giây khi còn nhìn;
  hạn 75 giây); socket cũ không biết báo thì coi là không nhìn. Trên máy đã có trợ lý của chính người dùng, trang web KHÔNG tự tạo thông báo Windows
  (`isWebPushHandledByAssistant`): trợ lý là nơi duy nhất.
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

### 1d. Cài tự động: file tải về tên cố định, mã liên kết gắn ở cuối nội dung file

Người dùng chỉ bấm "Cài trợ lý" trên web rồi chạy file vừa tải; không gõ mã, không bấm "Mở trợ lý".

1. Web gọi `POST /api/auth/v1/desktop/link-codes` (cookie + CSRF). Trả `{ deviceCode, expiresIn: 900, downloadUrl }`, với
   `downloadUrl = /api/auth/v1/desktop/installer?code=<deviceCode>`.
2. Trình duyệt mở `downloadUrl` (không cần cookie, mã là bằng chứng). Server kiểm mã còn dùng được (đã duyệt sẵn, chưa đổi,
   chưa hết hạn; sai thì `404`), rồi trả file `.exe` với `Content-Disposition: attachment; filename="SVN-ERP-Assistant.exe"` (tên cố định, KHÔNG kèm mã nên không lộ mã khi gửi file
   cho nhau). Mã được gắn vào CUỐI nội dung file: `\0SVNERP-LINK:<deviceCode>:END\0` (phần dư sau chương trình PE; bộ cài không ký số nên không hỏng chữ ký; bản
   trong bộ nhớ đệm không bị sửa).
   File lấy từ `DESKTOP_ASSISTANT_DOWNLOAD_URL` (mặc định GitHub Release cố định `desktop-assistant-latest`, tệp `erp-assistant.exe`),
   giữ trong bộ nhớ 10 phút; nơi phát hành chưa có bản thì `503`. Giới hạn 60 lượt/10 phút/IP.
3. Lần chạy đầu, app đọc mã ở CUỐI nội dung file của chính nó (ưu tiên; 512 byte cuối, mã 20–200 ký tự `A-Za-z0-9_-`), nếu không có thì đọc tên file
   (`SVN-ERP-Assistant-([A-Za-z0-9_-]{20,200})`, chịu hậu tố " (1)" của Windows; chỉ còn gặp với file do bản web cũ hoặc bên khác tạo), tự cài
   vào `%LOCALAPPDATA%\SVN ERP Assistant\`, chạy bản đã cài với mã đó và đổi lấy khoá thiết bị như mục 1 (không cần xác nhận thêm).
4. Web hỏi `GET …/devices` tới khi thấy máy mới online thì báo "Đã liên kết".
4b. Trang đăng nhập (chưa biết người dùng là ai): web phát cùng thẻ mời, nhưng tải `GET /api/auth/v1/desktop/installer` KHÔNG kèm mã, trả
   bộ cài chung `SVN-ERP-Assistant.exe`. App cài xong, không có mã trong tên file nên tự xin mã ngắn (mục 1) và mở trang
   `/account/desktop-assistant?code=XXXX-XXXX` trong trình duyệt; chưa đăng nhập thì `/login?next=<đường dẫn đó>` và đăng nhập xong web quay lại
   đúng trang để người dùng bấm Đồng ý. Chỉ nhận `next` là đường dẫn `/account/desktop-assistant…` cùng nguồn.
5. IT đẩy hàng loạt: `erp-assistant.exe --install --silent [--link-code <mã>]` (script `deploy/Install-SvnErpAssistant.ps1`).

Mã nằm trong file trên đĩa của người dùng tới khi họ xoá file; vì vậy mã chỉ sống 15 phút và chỉ đổi được một lần. Bản đã cài (có cùng phần cuối file) KHÔNG đọc lại mã: chỉ tệp chạy ngoài thư mục cài đặt mới đọc.

### 1e. Gỡ liên kết và liên kết lại

- `DELETE /api/auth/v1/desktop/devices/self` (Authorization: Bearer khoá thiết bị, không cần cookie) → `204`; khoá sai hoặc đã gỡ → `401`.
  App gọi khi người dùng chọn "Gỡ liên kết máy này" hoặc khi liên kết lại sang tài khoản khác (bằng khoá cũ), nền, chờ tối đa 5 giây,
  lỗi chỉ ghi nhật ký; khoá cục bộ luôn bị xoá ngay.
- Khi đổi mã lấy khoá (`link-requests/token`), server gỡ các máy còn hiệu lực của chính người đó có cùng `deviceName`, nên cài lại
  hay liên kết lại trên cùng một máy không để lại máy trùng trong danh sách. Không đụng máy của người khác trùng tên.

**Trợ lý gắn cố định với tài khoản đã liên kết** (không đi theo phiên đăng nhập web). Muốn chuyển, người dùng bấm "Chuyển trợ lý sang tài
khoản này" ở web → web mở `svnerp-assistant://link?code=<mã dựng sẵn>`. Khi app nhận mã (đường dẫn, `--link-code`, hoặc chạy lại tệp tải
về có mã) mà máy **đang liên kết với tài khoản khác**, app KHÔNG thay lặng lẽ: sổ khung ra NGAY (không chờ mô tả mã) và hiện hộp
"Chuyển trợ lý từ <tài khoản hiện tại> sang <tài khoản mới>? Thông báo và chat của tài khoản cũ sẽ ngừng trên máy này" với hai nút
**Chuyển** / **Giữ như cũ**; lúc đầu ghi "tài khoản mới", tên thật thay vào khi `describe` trả về. Chỉ khi chọn
Chuyển app mới đổi mã lấy khoá, gọi `DELETE devices/self` bằng khoá cũ, xoá phiên web/cookie của khung chat cũ, xoá danh sách thông báo của
tài khoản cũ (bộ nhớ và đĩa) rồi tải lại chat bằng phiên mới. Cùng tài khoản thì liên kết lại im lặng; máy chưa liên kết (tệp có mã trong tên)
và `--install --silent --link-code` (IT chủ động) không hỏi.

Để biết mã thuộc tài khoản nào mà **không tiêu thụ mã**, app gọi (tuỳ chọn; thiếu thì hỏi với chữ "tài khoản mới"):

```
POST B/api/auth/v1/desktop/link-codes/describe   { "deviceCode": "<mã>" }   → 200 { "userId": "<mã người dùng>", "userName"?: "<tên>" }
```

Không tiêu thụ mã; mã sai/đã đổi/hết hạn → 404 (app coi như không mô tả được: vẫn hỏi, ghi "tài khoản mới"); giới hạn 400 lượt/10 phút/IP.
`userName` có thể vắng (tra tên lỗi): app vẫn so theo `userId` và ghi "tài khoản mới" thay tên.

`userId` cũng cần có trong phản hồi `approved` của `link-requests/token` (cạnh `userName`) để lần sau app biết "cùng tài khoản". Thiếu
`userId` ở một trong hai bên thì app coi là khác tài khoản và hỏi (an toàn: không bao giờ tự đổi nhầm).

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
| `assistant.notice.removed` | `{ ids: string[], occurredAt }` | Thông báo chuông bị XOÁ vì việc đã xong (đơn đã duyệt, hồ sơ kết thúc, công việc hoàn thành...). `ids` là `Notice.id` đã giao trước đó (category `notification`). App gỡ các mục đó khỏi danh sách và kho cục bộ, giảm số chưa đọc nếu mục chưa đọc; id không có thì bỏ qua (nhận lại cũng vô hại). Server đã xoá các mục này khỏi hộp (`GET notices` không còn trả chúng) |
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

### 3b. Thông báo CŨ và trạng thái đã đọc (core 0035)

- Hộp trợ lý bù thông báo chuông CŨ từ chuông của web (`notification_schema.notifications`, 14 ngày gần nhất, tối đa 200 mục, bỏ mục đã hết
  hạn): khi app đồng bộ lần đầu (không có `after`) hoặc khi hộp của người đó chưa có mục chuông nào gắn nguồn. Mã mục =
  `stableUuid('n:' + id chuông)`, giống hệt khi giao trực tiếp, nên không trùng.
- Mỗi mục trả thêm `read: true` khi đã đọc (đọc trên web từ trước, hoặc đọc trên web sau đó: server đọc trạng thái hiện tại của chuông gốc).
  Vắng `read` = chưa đọc. App: mục mới về mà `read: true` thì ghi là đã đọc, KHÔNG tính vào chưa đọc, KHÔNG bắn toast.
- Mục bù về qua `GET notices` (không qua socket) nên không bao giờ có `alert`.

### 3c. Đồng bộ trạng thái đã đọc / đã gỡ (hai chiều)

Trước đây app chỉ đọc cục bộ nên đọc trong trợ lý không tới server, còn mục đã đọc/đã gỡ trên web không cập nhật lại (mục cũ chỉ bù phần MỚI sau `after`).

```
POST B/api/realtime/v1/desktop/notices/read     { "ids": ["<id>", ...≤200] }  hoặc  { "category": "notification|chat|work_chat" }
→ 200 { "updated": n }        // đặt read_at trong hộp trợ lý (không chạm chuông của web)

POST B/api/realtime/v1/desktop/notices/state    { "ids": ["<id>", ...≤200] }
→ 200 { "read": ["<id>"...], "removed": ["<id>"...] }
```

- `read`: server coi là đã đọc (đọc trong trợ lý hoặc đọc ở chuông của web). `removed`: không còn trong hộp (việc xong, chuông đã xoá, hoặc đã dọn
  quá hạn). Công ty chưa chạy migration: trả rỗng, KHÔNG bao giờ bảo app gỡ.
- App: đọc / mở / "đọc tất cả" / xử lý hồ sơ trong khung thì báo `notices/read` (mỗi mục báo một lần). Sau MỖI lần bù thông báo thành công (khởi động,
  nối lại mạng) app hỏi `notices/state` theo lô 200 mã đang giữ: `read` thì đánh dấu đã đọc, `removed` thì gỡ khỏi kho, mục đã đọc ở máy mà server
  chưa biết thì báo lên. Chỉ một chiều "chưa đọc → đã đọc" ở máy; lỗi mạng hoặc server cũ (404) chỉ ghi nhật ký, lần đồng bộ sau bù lại.

## 4. Cửa sổ danh sách (app)

- **Tải dần khi cuộn** (dữ liệu nhiều vẫn mượt): mỗi tab chỉ vẽ một "cửa sổ" 30 mục mới nhất. Kéo gần cuối thì giao diện gửi `{cmd:"more",category}`;
  app nới cửa sổ thêm 30 mục. Hết mục trên máy mà server còn thì app lấy trang cũ hơn (`before`), hợp vào kho (phần vượt 200 mục chỉ giữ
  trong bộ nhớ, không ghi đĩa), rồi gửi lại trạng thái. Ảnh chụp trạng thái cho mỗi mục gồm `items` (chỉ phần cửa sổ, mới → cũ),
  `hasMore` (còn mục chưa hiện, trên máy hoặc trên server), `loadingMore` (đang lấy từ server). Số chưa đọc luôn tính trên TOÀN BỘ kho.
- Là khu **Thông báo** của khung trợ lý (mục 5d): mở bằng bấm biểu tượng nổi, menu "Mở trợ lý", hoặc khay (dự phòng).
- Các khu trên thanh điều hướng trái: **Thông báo**, **Chat nội bộ**, **Công việc** (chat công việc), **Trợ lý AI** (khi tenant có phân hệ
  Trợ lý), mỗi khu có số chưa đọc. Mới nhất ở trên, nhóm theo ngày; mỗi dòng có biểu tượng + nhãn loại (phân hệ) và giờ.
- Bấm một mục: đánh dấu đã đọc và mở nơi xử lý theo mục 6 (tab chat / trang xử lý trong khung; chỉ loại không nhúng được mới ra trình
  duyệt). Có "Đánh dấu đã đọc tất cả" theo tab.
- Lưu cục bộ (tối đa 200 mục mỗi tab, tệp JSON ở `%LOCALAPPDATA%\SVN ERP Assistant`), còn sau khi tắt máy.

### 4b. Ô tìm và bộ lọc của danh sách

- Đầu danh sách có ô tìm (Ctrl+K hoặc Ctrl+F đưa con trỏ vào, Esc xoá chữ; Esc không còn thu khung), nút đoạn **Tất cả | Chưa đọc | Đã
  đọc**, nút **Mọi loại** mở hộp chọn loại (chỉ các loại đang có trong danh sách, kèm số lượng; đóng khi bấm ra ngoài hoặc Esc).
- Tìm **cục bộ trong kho của máy** (`src/search.rs`, có test): không dấu, không phân biệt hoa thường (`đ` = `d`, chữ tổ hợp NFD cũng được), MỌI
  từ phải có trong tiêu đề / nội dung / người gửi (nằm trong tiêu đề) / tên loại. Vì sao không tìm phía máy chủ: khoá thiết bị chỉ được nhận
  thông báo của chính người dùng (mục "Bảo mật"), không gọi được API tìm của web; kho trên máy đã giữ toàn bộ thông báo người dùng xem được
  (tối đa 200/mục trên đĩa, phần tải thêm trong bộ nhớ; máy chủ giữ 14 ngày/500 mục). Không thêm bảng mới.
- Giao thức: trang gửi `{cmd:'search', category, text, kind?, read?: 'all'|'unread'|'read'}` (gõ thì gửi sau 160ms). Ảnh chụp của mục có thêm
  `search: { query, matches }` khi đang lọc (lúc đó `items`/`hasMore` là của kết quả, cuộn gần cuối thì nới cửa sổ trên kết quả, không hỏi máy
  chủ), `kinds: [{id, label, count}]`, và mỗi mục có `kind`, `kindLabel` (`route::kind_of`). Số chưa đọc vẫn tính trên toàn kho.
- Kết quả tô các từ khớp; không có kết quả thì trạng thái rỗng "Không tìm thấy thông báo phù hợp" + nút **Xoá bộ lọc**.
- Khu chat (trang `/desktop/chat`) dùng ô tìm sẵn có của danh sách chat (người/nhóm, công việc/dự án) với cùng quy ước phím: Ctrl+K/Ctrl+F
  đưa con trỏ vào ô tìm của danh sách đang hiện (`focusChatSearch`), Esc trong ô thì xoá chữ. Trợ lý AI không có danh sách nên không có ô tìm.

### 4c. Cửa sổ làm việc lớn (danh sách | nội dung | chi tiết) — đường nhúng CŨ, không còn được gọi

> Từ nay bấm thông báo mở trang xử lý ở cửa sổ riêng (mục 5d); mục này mô tả đường nhúng trong khung chính, còn trong mã (`PanelEvent::OpenCase`, `geometry::grow_for_work`, `panel::side_width`) làm dự phòng nhưng không có luồng nào gọi.

- Khung là cửa sổ ứng dụng bình thường (mục 5d): cỡ tuỳ ý, **Phóng to** là kín vùng làm việc của màn hình. Mở trang xử lý (mục 6) khi khung đang
  nhỏ hơn cỡ làm việc (≈70% vùng làm việc, tối thiểu 960×720 nếu vừa: `geometry::work_size`): khung TỰ nới ra đủ chỗ quanh tâm cũ
  (`geometry::grow_for_work`); đóng trang xử lý (Quay lại, `back`, `case-done`) thì về đúng chỗ + cỡ cũ NẾU người dùng chưa đụng vào cửa sổ
  (`geometry::shrink_after_work`; đã kéo/đổi cỡ/phóng to/thu nhỏ thì giữ). Khung đã phóng to hoặc đã đủ lớn thì không đổi gì; trong lúc tự nới
  không ghi nhớ chỗ/cỡ. Khung rộng từ 900 logic: bên trái là **cột danh sách thông báo 340 logic** (cùng ô tìm, bấm dòng khác là mở ngay), bên
  phải là trang xử lý; phần "chi tiết" là chính màn chi tiết/duyệt của trang web (hộp chi tiết, ngăn bên phải). Hẹp hơn thì trang phủ phần
  thân như trước. (`panel::side_width`, `panel::layout`, có test.)
- Tab Công việc giữ bố cục danh sách chat | cuộc chat; chi tiết công việc mở ở cửa sổ riêng (mục 5d, 5k).
- Cài đặt: bật/tắt **hiện thông báo Windows** theo từng mục; tạm dừng báo 1 giờ / tới ngày mai; tự chạy khi bật máy; gỡ liên kết.
- Giao diện là trang HTML nhúng trong app (WebView2), tạo khi sổ khung lần đầu; khung thu lại thì giảm bộ nhớ của WebView.
  Máy chưa có WebView2 thì menu rút gọn ở biểu tượng nổi (mục 5g).

## 5. Chat ngay trong trợ lý (thay Zalo)

Mục tiêu: không mở trình duyệt vẫn chat nội bộ và chat công việc đầy đủ như web (gửi tin, ảnh, tệp, kéo thả tệp, dán ảnh, nhắc tên,
trả lời, ghim, nhắc việc, đã xem/chưa đọc…). Thông báo (chuông) xử lý trong trợ lý theo mục 6.

### 5a. Không viết lại chat: nhúng trang chat của web

- Web có trang riêng **`/desktop/chat`** (app `web`; trợ lý luôn mở với `&embed=1` để trang ẩn thanh tab riêng), chỉ có chat, không khung phân hệ, dùng lại đúng component chat của web
  (chat nội bộ của `feature-chat`, chat công việc như `/dashboard#chat/work/...`). Tham số: `?tab=internal|work`,
  `&conversation=<id>` (chat nội bộ) hoặc `&work=<entityId>` (chat công việc). Trang đổi được tab/đoạn chat mà không tải lại.
- Trang biết mình chạy trong trợ lý khi có `window.chrome.webview` (WebView2). Khi đó: KHÔNG xin quyền Notification, KHÔNG đăng ký
  service worker / Web Push, KHÔNG hiện thẻ mời cài trợ lý; liên kết ra ngoài chat (mở hồ sơ, công việc, trang ERP khác, URL ngoài)
  gửi cho app mở bằng trình duyệt mặc định thay vì điều hướng trong cửa sổ.
- Cầu nối trang → app: `window.chrome.webview.postMessage(obj)` (thêm `{type:'log', level, message}` cho nhật ký chẩn đoán, mục 6d):
  - `{type:'unread', internal:number, work:number}`: gửi khi số chưa đọc đổi (cùng nguồn số với web), và một lần khi trang sẵn sàng;
  - `{type:'active', tab:'internal'|'work', conversation?:string, work?:string, visible:boolean}`: đoạn chat đang mở và cửa sổ có
    đang hiện hay không (app dùng để không bắn toast trùng cho đúng đoạn đang đọc);
  - `{type:'open-external', url:string}`: url tuyệt đối http(s) hoặc đường dẫn tương đối của ERP; app mở bằng trình duyệt;
  - `{type:'session-expired'}`: phiên web hết hạn/không hợp lệ → app xin phiên mới (mục 5b) rồi tải lại trang;
  - `{type:'ready'}`;
  - `{type:'open-in-window', url:string}` (CHỈ trang chi tiết ở cửa sổ riêng, mục 5k): chuyển tiếp NGAY TRONG CHÍNH cửa sổ đó sang trang phân hệ (ví dụ trang
    dự án), xem "Chuyển tiếp trong cửa sổ" ở 5k. Từ trang chat/khung/cửa sổ họp thì app bỏ và ghi nhật ký.
- **Khả năng của app (`window.__ASSISTANT_CAPS`)**: script khởi tạo của MỌI WebView trang từ xa (chat, cửa sổ công việc, trang xử lý, cửa sổ họp; `webview::remote`,
  nội dung do `chat::capabilities_script`, có test) đặt `window.__ASSISTANT_CAPS` là MẢNG CHUỖI các tin mới app hiểu; chỉ THÊM vào mảng đã có (không ghi đè), mở rộng
  được về sau (`chat::CAPABILITIES`), hiện có `['open-in-window']`. Trang web mới đọc cờ này: có `open-in-window` thì gửi tin mới; không có (app cũ) thì dự phòng
  `open-external` (mở cửa sổ riêng như bản cũ). Ngoài trợ lý (trình duyệt thường) biến này không tồn tại.
- **Thông tin hội thoại** (bấm tên hội thoại ở tiêu đề): là component của chat web nên tự có trong trang nhúng, không đổi hợp đồng app ↔ trang. Cửa sổ ≤ 900 px hiện bảng dạng ngăn kéo. Tắt thông báo có hạn / ghim / ẩn hội thoại là tuỳ chọn lưu ở máy chủ: thông báo của trợ lý lấy từ cùng danh sách người nhận (`core.chat.message`) nên đã tôn trọng việc tắt thông báo, app không cần xử lý riêng. Chi tiết: `docs/chat-thong-tin-hoi-thoai.md`.
- Cầu nối app → trang: `window.chrome.webview.addEventListener('message', e => e.data)` với `{type:'open', tab, conversation?, work?}`
  và `{type:'visibility', visible:boolean}`.

### 5b. Tự đăng nhập bằng khoá thiết bị (không nhập lại mật khẩu)

1. App: `POST /api/auth/v1/desktop/web-session` (Authorization: Bearer khoá thiết bị, body `{ next?: string }`) → `{ url }`, trong đó
   `url = /api/auth/v1/desktop/web-session/redeem?code=<mã dùng một lần>` (mã sống 60 giây, chỉ lưu băm). `next` chỉ nhận đường dẫn
   bắt đầu bằng `/desktop/chat` hoặc `/modules/procedure/desktop/xu-ly/` (mặc định `/desktop/chat`).
2. App cho WebView mở `url` (cùng origin ERP). Server đổi mã → tạo phiên web của đúng người sở hữu máy, đặt cookie như đăng nhập
   thường (ep_access, ep_refresh, ep_csrf…), rồi chuyển hướng 303 tới `next`. Mã sai/hết hạn/đã dùng → 303 tới
   `/desktop/chat?expired=1` (trang báo app qua `session-expired`).
3. Phiên này gắn với máy (`identity_schema.tenant_auth_sessions.desktop_device_id`): gỡ máy (web hoặc `devices/self`) thì mọi phiên
   web của máy đó bị thu hồi ngay. Phiên vẫn 30 ngày và tự làm mới như web.
4. Giới hạn: 30 lần/10 phút/khoá. Cookie nằm trong thư mục dữ liệu WebView2 riêng của app (`%LOCALAPPDATA%\SVN ERP Assistant\webview`).

### 5c. Realtime: cửa sổ chat của trợ lý không tính là "đang mở web"

Socket của trang `/desktop/chat` mang phiên có `desktop_device_id`. Realtime KHÔNG tính các kết nối này khi quyết định "người dùng
đang mở web" (mục 2: `alert`), để chat vẫn bắn toast khi người dùng không nhìn vào cửa sổ chat. Việc khử toast trùng cho đoạn chat
đang đọc do app làm theo tin `active` (5a).

Cách làm (không đụng token/phiên): ở chế độ trợ lý, trang `/desktop/chat` (và `/modules/procedure/desktop/xu-ly/<id>`, mục 5f) nối socket.io realtime
kèm `auth: { client: 'desktop-chat' }` trong handshake (tuỳ chọn `realtimeClient` của `NotificationProvider`, `RealtimeClientKind` ở
shared-ui). Web thường không gửi gì, giữ nguyên như cũ. Máy chủ dùng nhãn này để không tính kết nối là "đang mở web".
Riêng trang `/desktop/chat` gửi thêm `calls: true` (nhãn `desktop-chat-calls`): khi có kết nối này, cuộc gọi đến chỉ đổ chuông ở trợ lý, web chỉ hiện
dải im (xem `docs/internal-calls.md`, mục "Đổ chuông ở đâu").

### 5d. App: MỘT biểu tượng nổi + MỘT khung (thiết kế đã chốt)

"Một trợ lý, một icon trên màn hình Windows, bấm vào thì sổ ra để chat hoặc xem thông báo." Khung là **cửa sổ ứng dụng
desktop chuẩn** (có nút trên thanh tác vụ và Alt+Tab; Thu nhỏ / Phóng to-Khôi phục / Đóng như mọi ứng dụng): bấm sang ứng dụng khác thì khung
ở lại, không tự thu. Biểu tượng nổi luôn hiện trên màn hình.

- **Biểu tượng nổi** (kênh chính, luôn hiện, không có cài đặt ẩn): tròn 64px (theo DPI), rung ngắn khi có tin mới (tắt được; theo cài đặt hiệu ứng của Windows), không viền, nền trong suốt, luôn nằm trên
  các cửa sổ khác (TUỲ CHỌN, mặc định BẬT, kể cả tệp `settings.json` cũ chưa có khoá này; tắt bằng cài đặt "Biểu tượng nổi luôn nằm trên các cửa sổ khác", `bubbleAlwaysOnTop`, có hiệu lực ngay không cần chạy lại; xem "Cài đặt cửa sổ" ở mục 5l), không có ô ở thanh tác vụ, không lấy focus khi bấm. Logo SVN ERP + huy hiệu = tổng chưa đọc của **Thông báo + Chat nội bộ +
  Chat công việc** (`99+`; 0 thì ẩn). Kéo thả tự do (phân biệt kéo với bấm), thả gần mép thì hít mép, nhớ vị trí theo màn hình.
  Mặc định lần đầu: mép phải, giữa chiều cao màn hình chính. Màn hình/DPI/đa màn hình đổi hoặc rút màn hình phụ: tâm còn trong vùng
  nhìn thấy thì giữ chỗ, không thì về mép phải giữa màn hình chính. Bấm → như biểu tượng khay, theo trạng thái khung (`winctl::icon_click`): đang ẩn vào khay thì sổ ra; đang thu nhỏ thì
  mở lại; đang hiện mà bị cửa sổ khác che thì đưa lên; đang hiện và nằm trên thì ẩn vào khay. Chuột phải → menu: Mở trợ lý, Mở SVN ERP trên
  trình duyệt, Cài đặt, Thoát trợ lý (hỏi xác nhận "Thoát trợ lý? Bạn sẽ không nhận thông báo và tin nhắn cho tới khi mở lại").
  Thoát là cách duy nhất để tắt; tự chạy cùng Windows nên lần đăng nhập sau tự hiện lại. Khi người dùng tắt cài đặt trên và biểu tượng nổi bị cửa sổ khác che thì vẫn mở trợ lý được bằng biểu tượng khay, nút trên thanh tác vụ, shortcut hoặc toast.
- **Khung** (một cửa sổ ứng dụng; lần đầu sổ ra ở chỗ đã nhớ hoặc cạnh biểu tượng (lật bên khi sát mép), các lần sau giữ chỗ cuối cùng; không tràn màn hình):
  - **Thanh điều hướng trái** (WebView nội bộ thứ hai, chế độ `rail`, rộng 72 logic, cao trọn cửa sổ): logo (giữ để kéo khung), các khu
    **Thông báo | Chat nội bộ | Công việc | Trợ lý AI** dạng biểu tượng + nhãn, số chưa đọc, rồi mục **Tài liệu** (mở cửa sổ riêng, mục 5m-2) khi người dùng có phân hệ; Cài đặt ở dưới cùng.
    Mũi tên lên/xuống đi giữa các khu; Alt+1…4 chọn khu.
  - **Thanh tiêu đề** (WebView nội bộ chính, chế độ `main`, cao 44px, bên phải thanh điều hướng): biểu tượng + tên khu (đang xử lý thì nút
    **Quay lại** + loại, ví dụ "Nhân sự · Đang xử lý ngay trong trợ lý"), nút Mở trên trình duyệt, Ghim
    (luôn nằm trên), rồi **bộ ba nút cửa sổ chuẩn** ở góc trên phải (nút tròn xám nhạt như Chrome/Windows): **Thu nhỏ**, **Phóng to / Khôi phục**
    (hình vuông, đổi biểu tượng theo trạng thái), **Đóng** (rê chuột thì đỏ nhạt); tooltip "Thu nhỏ", "Phóng to"/"Khôi phục", "Đóng". Giữ chuột
    ở chỗ trống để kéo khung (đang phóng to thì kéo là tự khôi phục, như Windows), bấm đúp để phóng to/khôi phục. Hộp xác nhận chuyển tài khoản chỉ khoá các nút khác, bộ ba nút cửa sổ vẫn dùng được.
  - Cả hai là CÙNG một tệp `ui/index.html`, chọn chế độ bằng script khởi tạo (`window.__ASSISTANT_MODE`), cùng nhận ảnh chụp trạng thái.
    Không dùng một WebView phủ chồng lên WebView khác (tránh nháy và lỗi vẽ của cửa sổ con chồng nhau).
  - Khu Thông báo = danh sách nội bộ (chỉ mục `notification`); bấm mục thì mở trang xử lý trong khung (mục 6).
  - Hai khu chat và Trợ lý AI = WebView trang `/desktop/chat?embed=1` (từ xa, qua 5b; trang ẩn thanh tab riêng khi `embed=1`), app đổi tab bằng tin
    `{type:'open', tab: 'internal'|'work'|'assistant', ...}`. WebView chat được mở sẵn ở nền 3 giây sau khi app chạy (đã liên kết) để cuộc gọi đến luôn đổ chuông ở trợ lý
    (mục 5m); trước 2026-12-17 chỉ tạo khi mở khu chat lần đầu.
  - **Ba nút cửa sổ** (làm bằng chính Windows, `winctl`, mọi ca đều có nhật ký, mục 6d):
    - **Thu nhỏ** = thu xuống thanh tác vụ; trợ lý VẪN CHẠY (khay, biểu tượng nổi, thông báo, cuộc gọi). Mở lại bằng nút trên thanh tác vụ,
      biểu tượng khay hoặc biểu tượng nổi, bấm thông báo, hoặc cuộc gọi đến. Trang chat được báo "không thấy" khi thu nhỏ (không đánh dấu đã
      đọc oan) và "thấy" lại khi mở lại.
    - **Phóng to** = phóng kín vùng làm việc (không che thanh tác vụ) của màn hình đang chứa cửa sổ; **Khôi phục** = về ĐÚNG chỗ + cỡ trước khi
      phóng to (Windows nhớ). Nhớ vào `settings.json` (`panelSizes[<màn hình>@<DPI>]`: `w`,`h` cỡ khung chat lúc thường, `x`,`y` chỗ so với góc
      vùng làm việc, `zoomed` lần trước đang phóng to) nên mở lại trợ lý vẫn đúng; chỗ/cỡ chỉ ghi khi cửa sổ ở trạng thái thường (không ghi
      lúc phóng to hay thu nhỏ). Tệp cũ có `maximized`/`normalW`/`normalH` (hai cỡ cố định) vẫn đọc được, các trường đó bị bỏ qua.
    - **Đóng** (X, Alt+F4, "Đóng cửa sổ" của thanh tác vụ) = ẩn vào khay, trợ lý VẪN CHẠY; thoát hẳn chỉ ở menu "Thoát trợ lý". Sổ lại thì khung
      giữ chỗ + cỡ (và phóng to nếu lúc đóng đang phóng to).
  - **Không tự thu**: bấm sang ứng dụng khác hay mất focus thì khung ở lại như mọi cửa sổ ứng dụng; Esc không thu khung (Esc vẫn xoá ô tìm,
    đóng hộp chọn/cài đặt). **Ghim** = luôn nằm trên các cửa sổ khác (tên `pinned` trong cài đặt giữ nguyên; trước đây nghĩa là "không thu khi bấm ra
    ngoài"); khi đang ghim, hộp Lưu/cửa sổ xem tệp của WebView2 được kéo lên cùng tầng để không nằm dưới khung.
  - Kéo đổi cỡ từ mọi cạnh/góc (tối thiểu 360×480, tối đa vùng làm việc), kéo tuỳ ý. Khung chat chỉ có MỘT khung (chi tiết công việc là cửa sổ riêng, mục 5k).
    Hiệu ứng nới/thu của `PanelAnim` (`anim::ANIM_MS`, chỉ cho trang xử lý, mục 4c) chỉ chạy ở trạng thái thường và bị bỏ ngay nếu Windows đổi
    trạng thái cửa sổ giữa chừng. Nhớ cỡ theo màn hình + DPI; kéo ra ngoài vùng nhìn thấy thì tự kéo vào. Bố cục bên trong trang chat do web
    quyết định theo độ rộng.
  - Trang chat: kéo thả tệp từ Windows tới được trang (ô soạn chat, tab Tài liệu của công việc; chỉ báo "Thả để đính kèm"),
    kéo dòng tài liệu / nhãn tệp đính kèm trong trang chi tiết công việc sang ô soạn chat (xem mục `doc-drag`), dán ảnh, tải tệp (hộp Lưu của
    Windows, mặc định Downloads; xong có toast bấm để mở tệp), xem trước tệp ngay trong trang (hộp xem trước của web, xem "Xem trước tệp trong
    trợ lý" dưới đây), liên kết ngoài và trang ERP khác (`/modules/...`, `/dashboard`) mở bằng trình duyệt mặc định. Tắt "Inspect"/F12 trong
    bản phát hành.
  - **Xem trước tệp trong trợ lý** (chat nội bộ, trao đổi công việc, trang chi tiết; khung và cửa sổ làm việc lớn): bấm tệp mở hộp
    xem trước của web (`FilePreviewDialog`, shared-ui). PDF, ảnh, video, âm thanh KHÔNG nạp thẳng URL ký của kho vào `<iframe>`/`<img>`/`<video>`:
    trang tải bytes (CORS, như Word/Excel) rồi hiện bằng URL `blob:` mang đúng loại (`mediaTypeOf`: PDF luôn `application/pdf`, loại khác theo
    đuôi tệp). Lý do: tệp trong kho có thể mang `application/octet-stream` hoặc `Content-Disposition: attachment`; `<iframe>` nạp thẳng URL đó
    thì WebView2 coi là TẢI XUỐNG, app bắt `DownloadStarting` và bật hộp Lưu ngay khi bấm tệp (lỗi đã gặp: "bấm file thì hiện tải về luôn").
    Tệp lớn hơn `MEDIA_BLOB_MAX_BYTES` (PDF 60 MB, ảnh 30 MB, video 120 MB, âm thanh 60 MB) dùng thẳng URL như trước. Không tải được bytes: ngoài
    trợ lý dùng thẳng URL; trong trợ lý PDF báo "Không mở được bản xem trước… Hãy tải về để xem" kèm nút **Tải về** (hộp Lưu), không tự tải.
    Bấm tệp loại chưa xem được (Word/Excel/PowerPoint đời cũ…) mở hộp với lời giải thích + nút Tải về, không tự tải xuống; chỉ tệp nén (zip, rar,
    7z) bấm là tải thẳng.
  - **Xem/tải tệp ở mọi WebView từ xa (2026-12-25)** (khung, cửa sổ công việc/trang xử lý, cửa sổ họp, Explorer Tài liệu):
    - `window.open` / `target=_blank` / điều hướng tới một tệp (URL ký của kho, `/api/...` cùng gốc, `blob:`): app KHÔNG để WebView2 tự mở cửa
      sổ bật lên (cửa sổ đó không qua xử lý tải của app: tải thẳng vào Downloads không hỏi, nằm dưới khung ghim) mà mở **khung xem tệp ngay
      trong trang** (`ui/file-viewer.js`, `window.__svnViewFile`, chèn cho mọi trang từ xa): tải bytes rồi hiện `blob:` đúng loại (PDF, ảnh,
      video, âm thanh, văn bản); máy chủ buộc tải về hoặc loại không xem được thì tải về như trình duyệt. Explorer Tài liệu xem PDF/ảnh cũng qua
      khung này (không quyền tải về thì không có nút Tải về).
    - Tải về: `platform/downloads.rs` tự bắt `DownloadStarting` (không dùng handler của wry: wry gọi hộp Lưu ngay trong sự kiện, không Deferral),
      xin Deferral rồi hỏi hộp "Lưu thành" lần lượt trên vòng sự kiện; hộp luôn mở ở thư mục **Downloads** (`FOLDERID_Downloads`) và được đưa lên
      tầng trên cùng. "Tải xuống tất cả" (các lượt cách nhau < 2,5 giây hoặc chờ trong lúc hộp mở) chỉ hỏi một lần, tệp sau vào cùng thư mục
      (trùng tên thêm " (1)"). Xong cả loạt: MỘT toast "Đã tải xong" + tên + "Lưu ở: <thư mục>" (nhiều tệp: "Đã tải N tệp"), nút **Mở** và
      **Mở thư mục**. Logic thuần ở `download.rs`.
    - Trình xem PDF của WebView2 tắt (`navigator.pdfViewerEnabled === false`): trang ghi cảnh báo vào nhật ký; hộp xem trước của web và khung xem
      tệp báo "Máy này đang tắt trình xem PDF" kèm Tải về thay vì để PDF thành tải xuống.
  - **Xem ảnh trong chat (2026-12-16):** bấm ảnh ở chat nội bộ, mục Ảnh/Video của Thông tin hội thoại, hoặc trao đổi công việc mở màn xem ảnh của web (`ImageLightbox`) có nút Ảnh trước/sau, phím ←/→, "3 / 12", dải ảnh thu nhỏ (ẩn khi cửa sổ <= 640px). Trợ lý không đổi gì: cùng trang web, ảnh vẫn nạp bằng URL ký như cũ; vuốt chỉ áp cho màn cảm ứng. Chat nội bộ nạp thêm ảnh qua `GET .../conversations/:id/shared?kind=media` (`before`/`after`).
- **Khay hệ thống**: chỉ là đường dự phòng: Hiện trợ lý (đưa biểu tượng về mép phải giữa màn hình chính và sổ khung), Tạm dừng báo,
  Tự chạy khi bật máy, Tạo lại shortcut ngoài Desktop, Gỡ cài đặt, Thoát trợ lý.
- **Toast**: toast chat (link `/dashboard#chat/<id>` hoặc `/dashboard#chat/work/<entityId>`) → sổ khung ở tab chat đúng đoạn, không
  mở trình duyệt; toast chuông → trang xử lý trong khung (mục 6), chỉ loại không nhúng được mới mở web. Không bắn toast cho tin thuộc đoạn chat đang mở khi
  khung đang hiện và đang được chọn (tin `active`). Toast không hiện được (Focus Assist...) thì số trên biểu tượng vẫn tăng.
- **Shortcut "SVN ERP" ngoài Desktop** (thư mục Desktop thật, kể cả khi OneDrive chuyển hướng), cùng Start Menu: tạo khi cài lần đầu
  và khi cài ngầm; tự cập nhật không tạo lại nếu người dùng đã xoá; chạy shortcut khi trợ lý đang chạy → bản đang chạy đưa biểu tượng
  về chỗ nhìn thấy và sổ khung. Gỡ cài đặt xoá cả shortcut Desktop.

#### Cửa sổ công việc riêng (chi tiết công việc từ tab Chat công việc)

- KHÔNG tự mở khi chọn cuộc chat công việc. Chỉ khi người dùng bấm biểu tượng "Xem chi tiết công việc" (↗ bên phải dòng cuộc chat công việc,
  nằm TRONG trang chat) thì trang chat gửi `{type:'work-detail', workItemId: string}`.
  `workItemId` chỉ gồm `A-Z a-z 0-9 - _ . : ~ @` (tối đa 128 ký tự), sai dạng thì app bỏ tin; `workItemId: null` (bản trang cũ) app bỏ qua.
- App mở MỘT CỬA SỔ TOP-LEVEL RIÊNG của công việc đó (`workwin` / `platform/workwin.rs` / `platform/tray_work.rs`, như cửa sổ họp:
  ô riêng trên thanh tác vụ, thanh tiêu đề tự vẽ "Công việc" + Luôn nằm trên + Thu nhỏ/Phóng to/Đóng, kéo đổi cỡ từ mọi cạnh, tối thiểu
  520×480 logic, mặc định 1040×760). **Khung chat KHÔNG đổi cỡ, không còn khung chia đôi/thanh chia/hoạt ảnh nới sang trái.** Thân cửa sổ là
  WebView riêng nạp `/modules/workspace/desktop/cong-viec/<workItemId>?embed=1` (cùng hồ sơ/phiên đăng nhập với chat; cùng luật điều hướng, popup,
  tải tệp, `open-external`, `session-expired` như chat; id luôn được app dựng thành địa chỉ trên gốc ERP, trang chat không chọn được địa chỉ).
  Cầu nối của trang chi tiết: `ready` (thôi đếm giờ chờ; quá 25 giây chưa có thì ghi nhật ký), `open-external` (đi qua `route_link`, mục 6a),
  `session-expired` (app xin phiên mới qua khung chat rồi nạp lại cửa sổ), `doc-drag`, `log`, `open-in-window` (xem dưới), `back` (nút X của trang = ĐÓNG CỬA SỔ này;
  khi cửa sổ đã chuyển tiếp sang trang khác thì = về trang trước).
- **Chuyển tiếp trong cửa sổ (bấm mã dự án ở breadcrumb).** Trang chi tiết gửi `{type:'open-in-window', url:'<đường dẫn tương đối>'}` (ví dụ
  `/modules/workspace?project=<id>#projects/project/<id>`) thay vì mở cửa sổ riêng cho dự án. App (`tray_work::navigate_work_window`) chỉ nhận đường dẫn `/modules/...`
  nhúng được cùng gốc ERP (`workwin::in_window_page` = `route::embed_path`: thêm `desktop=1`; từ chối địa chỉ tuyệt đối/`//`/ký tự lạ/quá 300 ký tự/trang chi tiết công
  việc), rồi DỰNG LẠI địa chỉ đầy đủ trên gốc ERP; sai thì bỏ + nhật ký "bỏ tin open-in-window: …". Trang mới nạp NGAY TRONG cửa sổ đó, ở chế độ trang nhúng (dấu
  `data-ep-desktop`, luật điều hướng/popup/tải tệp/`open-external` của trang xử lý, như trang mở từ thông báo): vì luật và dấu nhúng gắn lúc tạo WebView nên khi đổi loại
  trang (chi tiết công việc ↔ trang nhúng) app TẠO LẠI thân WebView (cùng hồ sơ đăng nhập), còn cửa sổ, chỗ, cỡ, ghim, ô thanh tác vụ giữ nguyên (`WorkWindow::show_page`);
  tin còn sót của thân cũ bị bỏ (so `Remote` của thân với của cửa sổ).
  - **Khoá cửa sổ không đổi** (vẫn là trang lúc mở): bấm lại ↗ của công việc đó đưa CHÍNH cửa sổ này lên, kể cả khi nó đang ở trang dự án (đưa lên NGUYÊN TRẠNG, không
    nạp lại; muốn về công việc thì bấm "Quay lại") — chọn vậy để không làm mất chỗ đang xem; biểu tượng ở dòng chat vẫn sáng.
  - **Quay lại**: ngăn xếp lịch sử nhỏ trong app (`workwin::PageHistory`, tối đa `MAX_HISTORY` = 10 trang, bỏ trang cũ nhất). Thanh tiêu đề tự vẽ hiện "← Quay lại <tên trang
    trước>" (chế độ `work`, nút dùng chung kiểu với nút quay lại của khung, lệnh `closeCase`) khi có trang để về, và phím Alt+← khi tiêu điểm ở thanh tiêu đề; trang trước (chi
    tiết công việc) TẢI LẠI TỪ ĐẦU. Tin `back` của trang cũng về trang trước nếu còn, hết thì đóng cửa sổ. Tiêu đề (thanh tiêu đề, thanh tác vụ) đổi theo trang đang xem:
    "Công việc / Chi tiết công việc" hoặc "Dự án / Trang dự án" (`workwin::titles`).
  - `ready` quá 25 giây: trang chuyển tiếp không mở được thì mở bằng trình duyệt, GIỮ cửa sổ (còn nút Quay lại). Hết phiên: khung đăng nhập lại rồi nạp lại ĐÚNG trang đang xem
    (không phải trang đầu). Đóng cửa sổ thì bỏ lịch sử. Nhật ký: "chuyển tiếp trong cửa sổ: <địa chỉ>", "quay lại (…): <địa chỉ>".
  - Tương thích: web mới + app cũ (không có `open-in-window` trong `__ASSISTANT_CAPS`) thì web dùng `open-external` như trước (mục 5a, "Khả năng của app").
- Nhiều công việc: mỗi công việc một cửa sổ (`workwin::plan_open`); bấm lại công việc đã mở thì đưa cửa sổ đó lên trước (không mở trùng).
  Tối đa `workwin::MAX_WINDOWS` = 12 cửa sổ (tính chung cửa sổ công việc và cửa sổ thông báo): mở thêm thì đóng cửa sổ dùng lâu nhất. Cửa sổ mới dịch xuống-phải 32px logic so với cái trước
  (`workwin::cascade`). Chỗ + cỡ nhớ theo màn hình + DPI (một chỗ chung cho mọi cửa sổ công việc, khoá `work-item` trong `settings.json` →
  `windows.rects`, không nhớ phần dịch xếp chồng; không nhớ phóng to).
- Trạng thái ngược app → trang chat của khung: `{type:'work-windows', workItemIds:[...]}` là TẬP ĐẦY ĐỦ các công việc đang có
  cửa sổ, gửi mỗi khi tập đổi và khi trang chat báo `ready`. Biểu tượng ở dòng sáng khi id của dòng nằm trong tập, tắt khi cửa sổ đóng; trang KHÔNG
  gửi lại tin nào khi nhận (không dội). Bấm biểu tượng luôn là "mở/đưa lên", KHÔNG bật-tắt (đóng bằng nút Đóng/X của cửa sổ). Tin `work-detail` cũ
  chiều app → trang không còn dùng.
- Cửa sổ công việc ĐỘC LẬP với khung: không đóng khi đổi tab, thu khung về khay, đổi/đóng cuộc chat (khi BẤM tab ở trợ lý, mặc định cửa sổ được THU NHỎ xuống thanh tác vụ, không đóng: xem "Cài đặt cửa sổ" ở mục 5l). Chỉ đóng khi người dùng đóng nó, quá giới
  hạn, hoặc gỡ liên kết/chuyển tài khoản/thoát trợ lý (`reset_works`). Đóng thì ẩn ngay, đưa trang về trống và huỷ hẳn sau 1,5 giây (`workwin::LINGER_MS`).
- **Thông báo cũng mở cửa sổ riêng (cùng bộ cửa sổ này).** Bấm một thông báo (dòng ở tab Thông báo, toast, chuông, liên kết ERP/`open-external` đã
  định tuyến thành TRANG xử lý ở mục 6a: hồ sơ quy trình, duyệt đơn/phiếu/công văn, công việc, lịch...) mở trang đó trong MỘT CỬA SỔ TOP-LEVEL RIÊNG của
  bản ghi (`tray_work::open_page_window`, `Remote::Page(n)`): không thay nội dung cửa sổ cũ, không nhúng/đè trong khung chính (đường nhúng cũ ở mục 4c
  không còn được gọi, giữ trong mã làm dự phòng); khung chính giữ nguyên danh sách thông báo. KHOÁ cửa sổ là đường dẫn trang đã định tuyến, nên bấm lại
  thông báo của CÙNG bản ghi đang mở thì đưa cửa sổ đó lên trước (không mở trùng); công việc mở từ chat và từ thông báo cùng khoá (cùng một cửa sổ).
  Trang nạp thẳng địa chỉ trên gốc ERP bằng cùng hồ sơ đăng nhập với chat, ở chế độ nhúng (`data-ep-desktop`, luật điều hướng của trang xử lý
  `route::page_navigation`, mục 6b); tiêu đề cửa sổ theo loại thông báo (Quy trình, Nhân sự, Công văn...). `case-done` đánh dấu đã đọc thông báo của hồ sơ
  rồi đóng cửa sổ; `back` đóng cửa sổ. Không mở được (chưa liên kết, thiếu WebView2, quá 25 giây chưa `ready`) thì mở bằng trình duyệt như cũ; hết phiên
  thì khung chat đăng nhập lại rồi cửa sổ nạp lại.
- **Đóng cửa sổ nào thì CHỈ cửa sổ đó đóng** (`zorder::closes_other_windows`): đóng hoặc ẩn khung chính vào khay KHÔNG đóng cửa sổ công việc/thông báo, cửa
  sổ họp; đóng một cửa sổ con không ảnh hưởng khung chính. Chỉ thoát hẳn trợ lý (menu khay Thoát) hoặc đăng xuất/gỡ liên kết/chuyển tài
  khoản mới đóng tất cả. Các cửa sổ là top-level độc lập (không owned), mỗi cửa sổ một ô trên thanh tác vụ.
- Kéo thả tài liệu (`doc-drag`) giữa trang chi tiết của MỌI cửa sổ công việc và trang chat của khung: app chuyển tin như mục 5k (`DragPeer::Work(n)`).
- Trợ lý LUÔN tông sáng như web ERP (trang nội bộ, nền cửa sổ, WebView), không theo chế độ tối của Windows.
- Trong trang chat dạng trang (đủ rộng cho hai cột, ≥ 560px): cột danh sách | cuộc chat cũng có thanh kéo (`ListResizer`, kéo chuột hoặc
  mũi tên trái/phải 16px), cột danh sách 200–560px, cuộc chat luôn còn ≥ 280px; nhớ bề rộng trên máy (`localStorage ep.chat.listWidth`).
- Trang chi tiết (dạng `inline` của hộp chi tiết công việc) không cuộn cả thân trang: mỗi cột tự cuộn. Bề rộng tính theo chính khung
  (`@container work-item-page`): từ 900px hai cột như web (lịch sử hoạt động bên phải); hẹp hơn thì một cột, lịch sử hoạt động là ngăn
  trượt bên phải mở bằng nút "Lịch sử" ở dải đầu.

### 5e. Tự cập nhật

- Job Release đưa thêm `latest.json` `{ version, sha256, size, publishedAt }` cạnh `erp-assistant.exe`. Phiên bản = `ASSISTANT_VERSION`
  CI đặt khi dựng (`<major.minor của Cargo.toml>.<số lần chạy CI>`), app dùng đúng số này cho so sánh, `appVersion` và Cài đặt.
- `GET /api/auth/v1/desktop/latest` (không cần đăng nhập) → `latest.json` đó (server lấy từ nơi phát hành, giữ 10 phút; chưa có → 503).
- App kiểm lúc khởi động (sau 15 giây), mỗi 2 phút, và ngay khi bấm "Kiểm tra bản mới" trong Cài đặt; khi bản mới **lớn hơn** bản đang
  chạy (semver) → tải `GET /api/auth/v1/desktop/installer` (không mã), kiểm `sha256` (và `size` nếu có), ghi tệp tạm cạnh bản cài, hiện một
  thông báo Windows "Trợ lý SVN ERP đang cập nhật lên bản X" (một lần cho mỗi bản) rồi **cài NGAY** (`--install --silent --update`), không chờ
  người dùng rảnh tay: **cập nhật là BẮT BUỘC**. Từ lúc phát hiện bản mới tới khi cài xong, khung trợ lý hiện lớp phủ chặn dùng ("Đang cập nhật
  lên bản X ... tự mở lại sau vài giây"); app thoát, bản mới tự chạy lại, giữ khoá, cài đặt, danh sách, vị trí biểu tượng, cỡ khung. Sai
  `sha256` hoặc không tải/cài được → lớp phủ chuyển sang "Chưa cập nhật được" kèm nút **Thử lại** (kiểm lại ngay) và **Thoát trợ lý**; app tự thử
  lại mỗi 2 phút, và vẫn chặn dùng tới khi cập nhật xong. Đã thử cài một bản mà vẫn chạy bản cũ → không tự thử lại bản đó (chống vòng lặp tải → cài
  → chạy lại → tải), chỉ thử khi người dùng bấm "Thử lại". Bộ cài chỉ ghi đè khi chính nó mới hơn bản đã cài. Máy chủ chưa có bản phát hành
  (503) hoặc không kiểm được thì KHÔNG chặn (không biết có bản mới). Trong lúc bị chặn (`update_blocking`: biết có bản mới hơn bản đang chạy và chưa `upToDate`), app còn: bỏ các khung nhúng đang mở khi
  vừa phát hiện bản mới (`chat_reset`: chat, hồ sơ, tài liệu, họp, lịch, đơn từ), và KHÔNG mở thêm khung nhúng nào (chat, hồ sơ, họp) dù bấm
  thông báo hay tab. Cửa sổ làm việc/họp riêng đã mở thì đóng cùng app khi thoát để cài.
- Sau khi bản mới chạy lại: tab Thông báo hiện một dòng (đóng được) "Đã cập nhật trợ lý lên bản X" một lần. Cài đặt hiện "Phiên bản
  đang chạy: X · Bản mới nhất: Y" và trạng thái ngắn (đang kiểm tra / đang tải / chờ rảnh tay / đang cài / mới nhất / lỗi).

### 5f. Xử lý hồ sơ quy trình ngay trong khung (giai đoạn 2)

- Thông báo chuông của hồ sơ quy trình: link `/procedures/instances/<instanceId>` hoặc `/modules/procedure#workspace/<instanceId>`
  (loại khác vẫn mở trình duyệt). Bấm toast hoặc bấm dòng ở tab Thông báo → sổ khung, WebView thứ ba tải
  `/modules/procedure/desktop/xu-ly/<instanceId>?embed=1` qua web-session (`next` bắt đầu bằng `/modules/procedure/desktop/xu-ly/`).
  Thanh tab giữ nguyên, có nút "Quay lại" (bấm lại tab Thông báo cũng là quay lại).
- Cầu nối như 5a, thêm `{type:'case-done', instanceId, action}` (xử lý xong → quay về danh sách, đánh dấu mọi thông báo của hồ sơ đó
  đã đọc) và `{type:'back'}`. Kéo thả, tải tệp, xem trước tệp, `open-external`, `session-expired` dùng chung với khung chat.
- Trang không mở được (xin phiên lỗi, quá 25 giây chưa `ready`, chưa có WebView2, chưa liên kết) → mở hồ sơ trên trình duyệt như cũ.

### 5g. Tương thích Windows và hạ cấp mềm

- Mọi bản Windows 10 (kể cả 1507–1803) và Windows 11, Home/Pro, tài khoản thường (không admin). Windows 7/8/8.1: bộ cài báo "Không hỗ
  trợ Windows này" và thoát mã 9. App gửi `os` dạng `windows 11 (23H2, build 22631.4460)` / `windows 10 (1809, build 17763)`.
- Thiếu WebView2 Runtime (Win10 cũ): dò bằng API + registry EdgeUpdate `{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}` (per-machine, per-user),
  tự cài Evergreen Bootstrapper chính thức (`/silent /install`, per-user được, kiểm chữ ký Authenticode); không cài được (offline/chặn)
  → biểu tượng nổi + huy hiệu + toast vẫn chạy, bấm biểu tượng hiện menu rút gọn (thông báo mới nhất, mở chat/ERP bằng trình duyệt,
  thử cài lại). Cài ngầm cho IT: thiếu WebView2 mà không cài được → thoát mã 8 (app vẫn được cài và chạy). Script IT nhận
  `-WebView2Installer <đường dẫn bản Standalone>` để cài offline.
- API chỉ có ở bản mới (bo góc DWM của Win11...) gọi động, lỗi thì bỏ qua. Cửa sổ trong suốt không dùng được (RDP/VM/driver cũ) →
  biểu tượng nền đặc cắt tròn, vẫn kéo thả và luôn trên. DPI PerMonitorV2 qua manifest nhúng.
- **Giới hạn đã biết (rà 2026-12-09):**
  - Chỉ build x64 (64-bit), đã chốt 2026-12-09: không làm bản 32-bit. Windows 10 32-bit không chạy được (Windows ARM chạy qua giả lập x64).
  - Tệp .exe CHƯA ký số: Windows 10 và Windows 11 thường chỉ hiện SmartScreen, nhưng Windows 11 bật **Smart App Control** (chế độ On) chặn hẳn, cả
    bản tự cập nhật. Cách xử lý: ký số (chứng chỉ OV/EV hoặc Azure Trusted Signing) hoặc IT kiểm trạng thái Smart App Control trước khi phát.
  - Toast hết giờ popup bị Windows cất vào Trung tâm thông báo, mà bấm từ đó không tới được app (chưa đăng ký bộ kích hoạt COM). App dọn các toast của mình
    khỏi Trung tâm thông báo khi toast cuối hết giờ (`toast_history_clear_due`); tin vẫn còn đầy đủ trong khung "Thông báo" của trợ lý.
  - Biểu tượng khay dựng lỗi lúc đăng nhập (Explorer chưa sẵn sàng): ghi nhật ký `khay: không dựng được biểu tượng`, thử lại mỗi 3 giây tối đa 20 lần;
    biểu tượng nổi và thông báo vẫn chạy.
  - CI ghim phiên bản Rust (biến `RUST_VERSION` trong workflow) để bản Rust mới không lặng lẽ nâng mức Windows tối thiểu; nâng có chủ đích sau khi đọc ghi chú phát hành.
- **Trạng thái kiểm thử**: test thuần và `cargo check --target x86_64-pc-windows-msvc` qua; bản thử đầu chạy tốt trên Windows thật (toast, tự chạy). Phần thêm sau
  (cửa sổ họp/công việc/Tài liệu, kéo thả NAS, tự cập nhật) CHƯA thử trên Windows thật. Cần thử tối thiểu: Win 10 22H2 bản sạch (chưa có WebView2), Win 11 23H2/24H2
  (có Smart App Control), máy 2 màn hình lệch DPI (125% và 150%); chạy cài từ web, liên kết, toast (cả bấm từ Trung tâm thông báo), biểu tượng nổi, chat, họp, kéo thả tệp,
  tự cập nhật, tắt máy rồi bật lại.

### 5h. Trang xử lý hồ sơ quy trình (phía web)

- Web có trang **`/modules/procedure/desktop/xu-ly/<instanceId>`** (thuộc app `procedure-web` của module Quy trình, basePath `/modules/procedure`; app Portal `web` không được phụ thuộc package module): chỉ xử lý MỘT hồ sơ, dùng lại đúng khung xử lý hồ sơ của web
  (`ProcedureInstanceDrawer` → `WorkspaceBoard` + case-layout-a, biến thể trang): duyệt, từ chối, trả về, hoàn tất, trao đổi, xem và
  tải tệp đính kèm, xem trước như web. Quyền theo phiên web hiện có (máy chủ kiểm), không đổi logic xác thực.
- `?embed=1` (app luôn dùng): chỉ còn thanh gọn với mã hồ sơ, không tiêu đề thừa; trong trợ lý KHÔNG có nút "Quay lại" trong trang vì thanh
  tiêu đề của app đã có (mở bằng trình duyệt hoặc không `embed` thì vẫn có). Co giãn theo bề ngang thật của cửa sổ.
- Hồ sơ không còn ở bước của người dùng (đã xử lý xong phần mình, người khác đã xử lý, chưa tới lượt, hồ sơ đã kết thúc): hiện câu báo
  thân thiện trên đầu, vẫn xem được nội dung. Không mở được (404/403): "Không mở được hồ sơ này…", không trắng trang.
- Cầu nối trang → app (cùng cách 5a): `{type:'ready'}` khi hồ sơ đã mở hoặc đã báo lỗi (một lần);
  `{type:'case-done', instanceId, action}` sau khi người dùng xử lý xong một lượt (`approve`, `reject`, `return`, `complete`, `cancel`,
  hoặc `delete` khi xoá hồ sơ): app quay về danh sách và đánh dấu thông báo đã xử lý; `{type:'back'}` khi bấm "Quay lại";
  `{type:'open-external', url}` cho mọi liên kết ra ngoài (liên kết chat được đưa dạng `/dashboard#chat/<id>` hoặc
  `/dashboard#chat/work/<id>` để app mở cửa sổ chat); `{type:'session-expired'}` như 5a (kể cả `?expired=1`).
- Xem/tải tệp trong các trang của trợ lý: `window.open` tới `/api/...`, URL ký của kho tệp (`X-Amz-Signature` + `X-Amz-Credential`) hoặc `blob:` của trang được trang chuyển nguyên cho WebView; `chat.rs` `new_window()` trả `Popup` (xem) hoặc `Download` (URL ký có `response-content-disposition=attachment`), `navigation()` cho phép tải URL ký attachment và mở URL ký xem bằng cửa sổ xem trong app. Không còn đẩy ra trình duyệt.
- App xin phiên web cho trang này qua 5b với `next=/modules/procedure/desktop/xu-ly/<instanceId>?embed=1` (máy chủ phải nhận tiền tố này cho `next`).
- Mở bằng trình duyệt thường vẫn dùng được để thử: "Quay lại" là quay lại trang trước (không có thì về `/dashboard`).

### 5i. Chuyển trợ lý sang tài khoản khác (cùng máy)

- Trợ lý gắn cố định với tài khoản đã liên kết; **đăng xuất web không tắt trợ lý**. Mỗi máy nhận thông báo và chat của MỘT tài khoản.
- Thẻ mời (sau đăng nhập) và trang `/account/desktop-assistant` (chỉ trên Windows) có liên kết nhỏ **"Đã có trợ lý? Chuyển sang tài khoản
  này"** (giải thích một máy một tài khoản nằm trong chú thích khi rê chuột). Web không biết máy đã có trợ lý nên không tự hỏi lúc đăng nhập.
- **Một cú bấm**: khi thẻ/trang hiện, web xin sẵn mã `POST /api/auth/v1/desktop/link-codes` ở nền (sống 15 phút; xin lại khi còn dưới 2 phút
  hoặc khi tab quay lại mà mã sắp hết; xin lỗi thì chờ người dùng bấm "Thử lại", không tự dội máy chủ). Liên kết là thẻ
  `<a href="svnerp-assistant://link?code=<deviceCode>">` thật: bấm là trình duyệt mở app ngay. Không tải bộ cài. App hỏi người dùng xác nhận
  chuyển (mục `link-codes/describe`) rồi đổi mã lấy khoá của tài khoản mới, thay khoá cũ.
- Sau khi bấm: web hỏi `GET …/devices` mỗi 1,5 giây trong 2 phút đầu, rồi mỗi 5 giây tới 15 phút; thấy MÁY MỚI (so với danh sách lấy lúc xin
  mã) thì báo "Đã chuyển sang tài khoản này"; thẻ mời tự đóng sau 3 giây. Sau 15 giây chưa thấy: một dòng "Chưa thấy trợ lý? Cài trợ lý".
- Yêu cầu phía app: khi đã liên kết mà nhận `svnerp-assistant://link?code=…` thì đổi sang tài khoản trong mã (sau xác nhận), xoá dữ liệu cục bộ
  và phiên web của tài khoản cũ rồi nạp lại khung. Máy chủ phải tạo máy MỚI cho tài khoản mới (web nhận biết bằng id máy mới).

### 5j. Nhắc cài / chuyển theo từng MÁY (web)

- Trình duyệt nhớ **dấu máy** `ep-desktop-assistant-device` = `{ deviceId, at }` (localStorage, toàn trình duyệt, không theo người dùng):
  ghi khi trình duyệt này thấy một máy MỚI xuất hiện sau luồng cài, chuyển tài khoản, hoặc liên kết bằng mã mở từ chính trợ lý
  (`/account/desktop-assistant?code=…`). Gỡ đúng máy đó ở trang trợ lý thì xoá dấu. Cờ cũ `ep-desktop-assistant-linked` bị xoá.
- Thẻ sau đăng nhập (Windows, không khung nhúng), kiểm mỗi lần tải trang (kết quả nhớ 5 phút theo người dùng + id máy):
  - không có dấu → nhắc cài ngay ("Cài trợ lý cho máy này"), kể cả khi tài khoản có máy ở nơi khác;
  - có dấu → `GET /api/auth/v1/desktop/devices/:id/status`: `mine` không nhắc; `other` nhắc chuyển ngay ("Trợ lý trên máy này đang dùng
    tài khoản khác." + "Chuyển sang tài khoản này" + "Để sau"); `gone` xoá dấu, nhắc cài; hỏi lỗi thì không nhắc.
  - "Để sau" ẩn 2 ngày THEO NGƯỜI DÙNG; bỏ qua không bấm thì lần tải sau vẫn hỏi; đóng bằng X thì thôi trong phiên tab; đang cài/chuyển
    (30 phút) thì không nhắc chồng.
- Thẻ ở trang đăng nhập: chỉ hiện khi KHÔNG có dấu máy.
- **Tránh báo trùng**: khi trạng thái là `mine`, trình duyệt thôi Web Push chat cho người đó (ghi cờ `ep-desktop-assistant-push-off:<userId>`,
  xoá đăng ký phía máy chủ `DELETE /api/platform/v1/push/subscription` rồi huỷ ở trình duyệt; `syncPushSubscription` không đăng ký lại).
  Trạng thái `other`/`gone` hoặc không có dấu thì bỏ cờ, lần mở trang sau Web Push đăng ký lại như cũ. Không đụng app mobile (FCM).

### 5l. Tab "Dự án & Công việc" gom theo dự án; ô tìm; tên gợi nhớ (web chung với trợ lý)

Trang `/desktop/chat` dùng chung component với web nên mọi thay đổi dưới đây tự có trong trợ lý sau khi deploy web (không cần phát hành lại `.exe`).

- **Gom theo dự án**: mỗi dự án MỘT dòng (mặc định thu gọn); các chat công việc con và "Trao đổi chung" nằm trong, bấm dòng dự án để bung/thu (tìm kiếm tự bung; mở một kênh thì dự án chứa nó tự bung). Tin mới ở công việc con làm dòng dự án in đậm, kèm tổng chưa đọc (kênh tắt thông báo chỉ tính tin nhắc đích danh), xem trước "CV…: người gửi: nội dung". Mỗi công việc con giữ số chưa đọc riêng và nút ↗ chi tiết (5k); đọc một kênh thì tổng dự án giảm theo. Menu dòng dự án: "Xem chi tiết dự án", "Đánh dấu đã đọc cả dự án".
- **Hiển thị (chỉnh sau khi user thử)**: tên dự án, tên việc con và dòng xem trước xuống dòng tối đa 2 dòng (không cắt một dòng), có `title` (tooltip chuẩn của ERP) đủ chữ; cột danh sách kéo rộng được bằng `ListResizer` (đã dùng chung cho cả hai tab ở trang `/desktop/chat`). Bỏ biểu tượng bong bóng ở dòng "N trao đổi · …". **Bấm dòng dự án** thì bung và mở luôn "Trao đổi chung" (bấm lại không thu); mũi tên bên phải là nút riêng chỉ để thu/bung.
- **Menu chuột phải tách theo cấp** (hai `ConversationRow` anh em, không lồng nhau nên menu không lẫn): dòng dự án: Xem chi tiết dự án, Ghim/Bỏ ghim dự án, Đánh dấu đã đọc cả dự án (khi còn chưa đọc), Tắt/Bật thông báo dự án (áp lên mọi kênh trong dự án); dòng công việc con: Xem chi tiết công việc (trong trợ lý mở cửa sổ chi tiết như nút ↗, trên web mở tab mới), ghim, đã đọc/chưa đọc, tắt thông báo, ẩn, xoá của riêng kênh đó. Menu mặc định của WebView2 bị `preventDefault` bởi menu tự vẽ của web (`ContextMenuRoot` / `ConversationMenu`); màn hẹp/cảm ứng dùng nút "⋯" luôn hiện (`@media (hover: none)`) và long-press của Android bắn `contextmenu`.
- **Gọn lại (lần 3)**: dòng DỰ ÁN chỉ có "mã · tên" (tối đa 3 dòng + tooltip), giờ tin mới nhất, huy hiệu tổng chưa đọc (và @/ghim/tắt thông báo nếu có), mũi tên; BỎ dòng xem trước tin của việc con. Dự án có chưa đọc thì in đậm. "Trao đổi chung" và việc con bên trong: một dòng tên + một dòng xem trước của chính kênh, đang chọn dùng nền nhẹ (không thẻ cam). **Thanh kéo giữa hai cột** (`ListResizer`) có ở MỌI nơi hai cột: trang `/desktop/chat` (≥560px) và khung chat nổi trên web (màn hình ≥721px, hẹp hơn giữ một cột); kéo chuột, phím ←/→ (16px), bấm đúp về mặc định 300px; nhớ ở localStorage `ep.chat.listWidth` (chung giữa các nơi trên cùng máy); danh sách ≥200px, cuộc chat ≥280px.
- **Hiệu năng** (đo trên DB thật savina: 1413 kênh, 691 dự án, tài khoản 621 dự án, đọc-chỉ qua tunnel RTT ~25ms): trước đây `chat-inbox/groups` quét tuần tự mọi trang kênh (27 truy vấn, ~3,2 s) rồi gom ở ứng dụng; nay MỘT truy vấn SQL gom + phân trang theo dự án (`listInboxGroupsPage`, đếm chưa đọc chỉ cho kênh của các dự án trong trang): ~0,12 s, kết quả y hệt (cùng thứ tự dự án và tổng chưa đọc). Phía web, khi có tin mới trang đã xem được tải lại song song (không nối đuôi) và danh sách cũ vẫn hiện trong lúc làm mới nền.
- **Liên kết mở dự án/việc**: cấp dự án (menu dòng dự án, dòng "Trao đổi chung", nút mở ở đầu thread chung) → trang DỰ ÁN thật `/modules/workspace?project=<id>#projects/project/<id>` (`projectUrl`); cấp việc con → `#projects/work-item/<id>` hoặc cửa sổ chi tiết (↗). Trong trợ lý `window.open`/liên kết đi qua `open-external` nên mở thành cửa sổ riêng.
- **API**: `GET /api/workspace/v1/chat-inbox/groups?page&limit(<=50, mặc định 20 dự án)&q&filter=all|unread|mentions&projectId` → `{ groups[{projectId, projectCode, projectName, lastMessageAt, lastMessage, lastChannel, unread, unreadMentions, markedUnread, muted, pinnedAt, channelCount, general, items[]}], hasMore, total, channelTotal, page, pageCount, pageSize }`. Các route `chat-inbox/*` cũ giữ nguyên.
- **Ô tìm** (chat nội bộ, dự án & công việc, tìm tin trong cuộc): có nút X "Xoá tìm kiếm" khi có chữ (trả focus về ô); Esc xoá chữ trước, ô trống thì Esc đi tiếp.
- **Xếp hạng tìm theo tên**: ưu tiên TÊN GỌI (từ cuối của họ tên): từ cuối khớp/bắt đầu bằng từ khoá > đầu từ khác > khớp giữa; khớp đúng dấu trên khớp bỏ dấu; cùng hạng giữ thứ tự tin mới nhất (`name-rank.ts`).
- **Tên gợi nhớ**: nguồn duy nhất là máy chủ (`/api/platform/v1/chat/aliases`), kho chung `contact-aliases.ts`, làm mới qua `prefs.changed`, khi có lại kết nối và khi tab hiện lại; thông báo/toast chat 1-1 dùng cùng hàm `resolvePersonName`.

### 5k. Chi tiết công việc trong cửa sổ riêng khi bấm nút ở một cuộc chat công việc (web)

- Trang **`/modules/workspace/desktop/cong-viec/<workItemId>`** (thuộc app `workspace-web` của module Dự án & Công việc, basePath
  `/modules/workspace`; app Portal `web` không được phụ thuộc package module). Mở với `?embed=1`. Trang hiện ĐÚNG hộp "Chi tiết công
  việc · CV002" của web (dùng lại `QuickWorkItemDialog` ở dạng `inline`, không hộp nổi): trạng thái, hạn, công việc con, các tab Trao
  đổi / Chi tiết / Lịch sử tiến độ / Phụ thuộc / Tài liệu, trường tuỳ chỉnh, xem trước tài liệu, lịch sử hoạt động bên phải; quyền sửa
  theo vai trò trong dự án như web (máy chủ kiểm lại). Trang tự tìm dự án từ id công việc. Không sidebar/header web, không toast thông báo.
- **Đường dẫn (breadcrumb) và Mở dự án.** Hộp chi tiết có đường dẫn **Dự án › việc cha › … › việc con** (`NodeHeader`) và nút **Mở dự án** ở thanh công cụ (cạnh "Mở trong trang dự án"):
  - bấm **việc cha / việc con** trên đường dẫn hoặc ở khối "Việc con" → chi tiết việc đó NGAY TRONG trang (không đổi địa chỉ, không tin nào cho app);
  - bấm **mã dự án** trên đường dẫn, hoặc nút **Mở dự án** → ba nhánh theo khả năng của app (`hostSupports` ở shared-ui đọc `window.__ASSISTANT_CAPS`,
    mảng chuỗi mà app mới đặt trong script khởi tạo của mọi trang từ xa; thiếu/sai kiểu/SSR là `false`):
    - host CÓ khả năng `open-in-window` → `{type:'open-in-window', url:'/modules/workspace?project=<projectId>#projects/project/<projectId>'}`: app nạp trang dự án
      (qua `route::embed_path`, thêm `desktop=1`) vào CHÍNH cửa sổ này, không mở cửa sổ riêng; thanh tiêu đề có nút **Quay lại** về chi tiết công việc;
    - có host nhưng THIẾU khả năng (app cũ, bỏ qua tin lạ) → dự phòng `{type:'open-external', url}` cùng đường dẫn: app mở cửa sổ riêng của dự án như bản trước;
    - không có host (trình duyệt thường) → tab mới, không gửi gì;
  - **Mở trong trang dự án** vẫn mở dự án tại đúng công việc (`#projects/work-item/<id>`). `ready` chỉ gửi MỘT lần; nút X ở dải xanh vẫn là `back`.
- App xin phiên web cho trang này như mục 5b với `next=/modules/workspace/desktop/cong-viec/<workItemId>?embed=1`. Máy chủ chấp nhận
  tiền tố này (`safeDesktopNext`, migration platform `0017` nới CHECK `next_path`). Trang đăng nhập của web cũng nhận `next` đó.
- Cầu nối trang → app (cùng cách 5a): `{type:'ready'}` khi đã mở xong hoặc đã báo lỗi (một lần); `{type:'open-external', url}` cho liên kết
  ra ngoài và cho "Mở trong trang dự án" (đường dẫn tương đối `/modules/workspace?project=<id>#projects/work-item/<workItemId>`);
  `{type:'open-in-window', url}` cho mã dự án trên đường dẫn và nút "Mở dự án" khi app có khả năng đó (chuyển tiếp chính cửa sổ này sang trang dự án; app cũ: `open-external`, xem trên);
  `{type:'session-expired'}` như 5a (kể cả `?expired=1`, 401, sự kiện thu hồi phiên). Phiên hết giữa chừng KHÔNG đưa khung về trang đăng
  nhập (app xin phiên mới rồi tải lại trang).
- **Cửa sổ chi tiết KHÔNG tự mở khi chọn cuộc chat.** Bấm một dòng cuộc chat công việc chỉ mở khung chat như cũ. Chỉ trong trang `/desktop/chat`
  nhúng ở trợ lý (có `window.chrome.webview`; chat web thường và mở bằng trình duyệt không có nút nào):
  - mỗi dòng cuộc chat công việc (kênh của một công việc; chat chung của dự án thì không) có MỘT nút nhỏ (biểu tượng ↗) bên phải dòng, `aria-label` và
    `title` "Xem chi tiết công việc"; bấm KHÔNG mở cuộc chat (chặn nổi bọt), chỉ mở (hoặc đưa lên trước) cửa sổ riêng của công việc ở dòng đó;
    bấm lại KHÔNG tắt; nút sáng (`aria-pressed`) khi công việc đó đang có cửa sổ;
  - đầu khung chat KHÔNG có nút chi tiết; đóng cửa sổ công việc bằng nút Đóng của nó hoặc X của trang chi tiết (`back`).
- **Thông điệp trang chat `/desktop/chat` → app: `{ "type": "work-detail", "workItemId": "<id công việc>" }`** (giữ tên cũ để tương thích).
  - Là id CÔNG VIỆC (không phải id kênh hay dự án). Chỉ gửi khi người dùng bấm nút trên; đổi cuộc chat/đổi tab/ẩn cửa sổ chat KHÔNG gửi gì.
    Trang không còn gửi `null` (bản cũ gửi để đóng khung chi tiết; app bỏ qua).
  - Id kiểm bằng `chat::valid_thread_id` (chuỗi, tối đa 128 ký tự, chỉ `A-Z a-z 0-9 - _ . : ~ @`); sai dạng thì app bỏ qua.
- **Đồng bộ ngược app → trang: `{ "type": "work-windows", "workItemIds": ["<id>", ...] }`**: tập đầy đủ công việc đang có cửa sổ riêng; gửi khi tập
  đổi (mở, đóng, thay cái cũ nhất, đăng xuất) và khi trang báo `ready` (trang chat của khung). Trang chỉ vẽ lại nút
  (`parseHostMessage` bỏ id sai dạng, gộp trùng), KHÔNG gửi lại tin nào. Bản app cũ không gửi tin này thì nút không sáng (vô hại).
- **Kéo thả tài liệu giữa các trang (`doc-drag`, mọi chiều, tin cùng dạng).**
  - Nguồn kéo được: dòng tài liệu ở tab Tài liệu, và **nhãn tệp đính kèm của tin trong tab Trao đổi** (`ChatAttachments` của Workspace: tệp đính
    kèm của trao đổi công việc là tài liệu của dự án, có id + dự án; tab Trao đổi mở trước nên đây là chỗ người dùng thấy tệp nhất). Nhãn kéo được
    có con trỏ "nắm" và chú thích "kéo sang ô chat để đính kèm"; tài liệu không còn thì chỉ là nhãn.
  - Trang nguồn gửi `{ "type": "doc-drag", "payload": "ep-doc:<uuid dự án hoặc rỗng>:<uuid tài liệu>" }` khi bắt đầu kéo, và `payload: null` khi
    kết thúc (`dragend`). App kiểm chuỗi đúng dạng (`chat::valid_doc_drag`; sai thì bỏ cả tin), bỏ tin trùng (`chat::DocDrag`, nhớ trang nguồn) và
    chuyển NGUYÊN tin cho **MỌI trang từ xa đang có trừ trang nguồn** (`chat::doc_drag_targets`): chat của khung, trang chi tiết của mọi cửa sổ công việc, trang
    xử lý ở cửa sổ làm việc lớn (trang chi tiết công việc mở từ thông báo nằm ở đây) và trang chat của khung. Nhờ vậy kéo được
    từ chi tiết công việc (cửa sổ công việc hoặc cửa sổ làm việc lớn) sang ô chat của khung, và ngược lại. Khung ẩn giữa lúc đang
    kéo thì app báo `payload: null` cho tất cả; một cửa sổ công việc đóng giữa lúc kéo thì chỉ báo khi chính nó là nguồn.
  - Tin tới trong handler `WebMessageReceived` trên luồng giao diện của app rồi qua `EventLoopProxy`: vòng lặp kéo thả OLE (`DoDragDrop`) chạy
    trong tiến trình trình duyệt của WebView2 nên không chặn vòng lặp của app. Mỗi bước có nhật ký: "kéo tài liệu: bắt đầu từ Detail → chuyển cho
    [Chat, Work(1)]", hoặc cảnh báo "KHÔNG có trang nào khác để nhận".
  - Kéo TỆP từ Windows Explorer vào ô chat của khung: WebView2 nhận thả tệp, app không gắn drag-drop handler của wry.
  - Vì sao có cầu nối: lượt kéo gắn `text/plain = ep-doc:...` (chữ đi qua được giữa hai WebView2) và MIME `application/x-ep-document` (tên, loại,
    dung lượng để hiển thị). Nếu WebView2 không đưa dữ liệu kéo qua ranh giới hai WebView riêng thì trang nhận vẫn biết nhờ tin này: ô soạn hiện
    "Thả để đính kèm" và nhận tài liệu khi thả. Nếu nó đưa qua được thì tin chỉ thừa, vô hại.
  - Trang nhận (`shared-ui/document-drag.ts`, hook `useDocumentDrop`): ô soạn chat công việc đính kèm theo THAM CHIẾU (`attachmentDocumentIds`, không tải lại
    tệp) khi tài liệu cùng dự án hoặc thuộc kho dùng chung; khác dự án thì tải tệp về (phiên đăng nhập hiện tại) rồi tải lên như tệp thường. Ô soạn chat
    nội bộ luôn tải về rồi tải lên, GIỮ NGUYÊN tên tệp gốc. Tab Tài liệu nhận tệp kéo từ Windows (mở hộp "Tải tài liệu lên" với tệp chọn sẵn).
- Lỗi hiện một câu tiếng Việt gọn, không trắng trang: "Không tìm thấy công việc này. Có thể đã bị xoá." (404), "Bạn không có quyền xem
  công việc này." (403), lỗi khác theo câu của máy chủ hoặc "Không mở được công việc này."; có nút "Thử lại"; vẫn gửi `ready`.

### 5l. Cửa sổ của trợ lý: thứ tự chồng, menu chuột phải, cài đặt cửa sổ

> Trợ lý KHÔNG còn tách một khu (Thông báo, Chat nội bộ, Công việc, Trợ lý AI) ra cửa sổ riêng: đã bỏ nút Tách/Gộp, kéo mục thanh điều hướng
> ra ngoài, dấu "đang ở cửa sổ riêng" và các mục menu liên quan. Cửa sổ riêng còn lại chỉ có: chi tiết công việc/trang xử lý từ thông báo (mục 5k),
> cuộc họp (mục 5n), khung chính và biểu tượng nổi. `settings.json` cũ còn khoá `panes` vẫn đọc được: đọc như `windows`, chỉ giữ chỗ + cỡ của
> cửa sổ họp (`meeting|…`) và cửa sổ công việc (`work-item|…`), bỏ phần còn lại.

- **Bố trí đã nhớ** (`settings.json` → `windows`, phần thuần `src/layout.rs`, có test): chỗ + cỡ cửa sổ họp và cửa sổ công việc theo màn hình + DPI (tối đa
  32 chỗ) và cờ phóng to của cửa sổ họp. Màn hình cũ không còn thì cỡ mặc định giữa màn hình chính; chỗ đã nhớ tràn vùng làm việc thì kéo vào
  (`layout::WindowLayout::rect_for_key`). Lưu sau khi dừng thao tác 0,8 giây (`platform/tray_layout.rs`) và khi thoát.
- **Cài đặt cửa sổ** (hộp Cài đặt của trợ lý, nhóm "Cửa sổ"; lưu trong `settings.json`, gửi từ trang bằng `{cmd:'setWorkWindowsOnTabSwitch', value:'keep'|'minimize'}` và
  `{cmd:'setBubbleAlwaysOnTop', enabled}`; ảnh chụp trạng thái có `workWindowsOnTabSwitch` và `bubbleAlwaysOnTop`):
  - **"Khi chuyển tab ở trợ lý, cửa sổ chi tiết công việc/thông báo đang mở"**: **Giữ nguyên** | **Tự thu nhỏ xuống thanh tác vụ** (`workWindowsOnTabSwitch`;
    MẶC ĐỊNH là tự thu nhỏ, kể cả tệp `settings.json` cũ chưa có khoá này). Dòng giải thích: "Bấm lại ↗ hoặc nút trên thanh tác vụ để mở lại."
    Quy tắc (hàm thuần `workwin::windows_to_minimize`, có test): chỉ khi người dùng BẤM tab ở thanh điều hướng (kể cả bấm lại tab đang chọn, và mục "Mở <khu>" của
    menu chuột phải); KHÔNG khi toast, tin mới hay biểu tượng nổi tự đưa khung sang tab khác; chỉ thu cửa sổ chi tiết công việc/thông báo đang hiện, KHÔNG thu cửa sổ đã
    ghim (Luôn nằm trên) hay đã thu nhỏ; KHÔNG đụng cửa sổ họp. Thu là thu nhỏ xuống thanh tác vụ (không đóng, trang giữ nguyên trạng thái và vẫn nhận tin);
    mở lại bằng ↗ (bấm lại công việc đã mở thì `bring_to_front` bỏ thu nhỏ rồi đưa lên) hoặc nút trên thanh tác vụ. Nhật ký: "bấm tab ở khung: tự thu nhỏ cửa sổ chi tiết …".
  - **"Biểu tượng nổi luôn nằm trên các cửa sổ khác"** (`bubbleAlwaysOnTop`, MẶC ĐỊNH BẬT, kể cả tệp cũ chưa có khoá này nên người dùng hiện tại không đổi hành vi; đổi là có hiệu lực ngay,
    không cần chạy lại): bật thì `WS_EX_TOPMOST` như trước đây; tắt thì biểu tượng nổi chỉ là một cửa sổ thường (cửa sổ khác che được, không tự nâng lên). Menu chuột phải của biểu tượng và hít mép KHÔNG phụ thuộc cài đặt này (menu là cửa sổ bật
    riêng nổi trên cùng; hít mép chỉ tính toạ độ).
- **Thứ tự chồng như Windows Explorer (`zorder`).** Khung, cửa sổ họp và cửa sổ công việc đều là cửa sổ top-level ĐỘC LẬP (không cửa sổ
  nào là cửa sổ "sở hữu"/con của cửa sổ khác, không `WS_EX_TOPMOST` trừ khi người dùng bật Luôn nằm trên cho đúng cửa sổ đó): BẤM VÀO CỬA SỔ NÀO thì cửa
  sổ đó nổi lên trước và nhận focus; Windows tự xếp theo cửa sổ được bấm, app không tự nâng/hạ gì khi hover/focus. Ngoại lệ chủ ý: biểu tượng nổi (khi cài đặt "luôn nằm trên" bật, mặc định) và menu chuột phải nổi trên cùng. Khi APP chủ động đưa một cửa sổ lên (bấm lại
  công việc đã mở cửa sổ riêng, bấm lại link họp đang mở): `winsys::bring_to_front` (`SW_RESTORE` nếu đang thu nhỏ, giữ nguyên nếu phóng to;
  `SetWindowPos(HWND_TOP)`; `SetForegroundWindow`) rồi kiểm lại tối đa 3 lần cách nhau 90ms (`zorder::raise_step`) vì khung chính/WebView2 vừa nhận chuột
  có thể giành lại foreground. Đóng/ẩn khung chính vào khay không đóng cửa sổ họp hay cửa sổ công việc đang mở. "Luôn nằm trên" (nút Ghim) là của từng cửa sổ;
  khi có cửa sổ đang ghim thì hộp Lưu/cửa sổ xem tệp của WebView2 vừa được chọn được kéo lên cùng tầng (`winctl::lift_foreign_window`). Bấm biểu tượng nổi
  hoặc khay khi khung đang hiện mà bị cửa sổ khác che: đưa khung lên (không ẩn). Nhật ký: "bấm biểu tượng …: …".
- **Menu chuột phải** (vẽ bằng trang nội bộ, chế độ `menu`, trong một cửa sổ bật nhỏ riêng không viền, không có ô thanh tác vụ, nổi trên cùng,
  vì thanh điều hướng chỉ rộng 72 và thanh tiêu đề chỉ cao 44 nên menu vẽ tại chỗ sẽ bị cắt). Thước và mục: `src/menu.rs` (thuần, có test).
  - Mục ở thanh điều hướng trái (và thanh tiêu đề của khung, cho khu đang xem): **Mở <khu>**; **Mở trên trình duyệt**; Thông báo thêm **Đánh dấu tất cả đã đọc** (mờ khi không
    còn chưa đọc).
  - Lệnh trang → app: `{cmd:'navMenu', tab, x, y}` (toạ độ màn hình vật lý chỗ bấm); trang menu: `{cmd:'menuPick',
    index}`, `{cmd:'menuClose'}`, `{cmd:'ready'}`. Trang menu chỉ trả lại vị trí mục; app giữ danh sách hành động. Mở sang phải/xuống dưới chỗ
    bấm, sát mép thì lật, luôn trong vùng làm việc. Mũi tên lên/xuống, Home/End, Enter/Space chọn; Esc, bấm ra ngoài (mất focus) đóng. Trang nội
    bộ chặn menu mặc định của WebView2 (trừ ô nhập: vẫn Cắt/Chép/Dán).
- Mã: `src/layout.rs` (thuần), `src/menu.rs` (thuần), `src/workwin.rs` (thuần), `src/platform/menu.rs` (cửa sổ menu), `src/platform/tray_layout.rs`,
  `src/platform/tray_menu.rs`, `src/platform/tray_work.rs` (nối vào vòng lặp, tách khỏi `tray.rs`).

### 5m. Trợ lý AI trong icon chat (web) và trong trợ lý máy tính

- Web: nút chat nổi (`ChatLauncher`, `feature-chat`) có thêm tab **Trợ lý AI** cạnh Tin nhắn / Dự án & Công việc, CHỈ khi danh mục phân hệ
  (`/api/platform/v1/modules/catalog`) có `assistant` đang `active` (cùng cách kiểm với `loadAssistantEnabled` của module-shell; máy chủ kiểm
  lại quyền ở mọi lệnh). Tab nhúng đúng khung chat của Trợ lý `/modules/assistant/?embed=1&page=<trang đang mở>` và dùng NGUYÊN giao thức
  `@enterprise-platform/contracts-assistant` (`page` khi mở và khi trang đổi, `refresh` khi quyền đổi, nhận `close`); khung giữ khi đổi tab.
  Nút Trợ lý ở thanh đầu trang (`AssistantLauncher`) giữ nguyên.
- Trợ lý máy tính: khu **Trợ lý AI** là tab `assistant` của trang `/desktop/chat` (cùng khung nhúng như web, không thêm `next` hay luật điều
  hướng mới). Trang gửi `{type:'assistant', available:boolean, name?:string}` sau `ready` (và mỗi khi đổi); app hiện/ẩn khu theo tin này (mất
  quyền khi đang ở khu đó thì về Chat nội bộ). `name` là tên trợ lý do công ty đặt (mặc định "ERP AI", tối đa 30 ký tự): app dùng làm nhãn
  khu ở thanh điều hướng; vắng (trang cũ) thì giữ "Trợ lý AI". 
- Liên kết ERP mà trang chat/Trợ lý mở ra ngoài (`open-external`, cửa sổ mới, điều hướng) đi qua định tuyến mục 6: mở ngay trong trợ lý nếu được.

### 5m-2. Khu "Họp" và "Tài liệu" ở thanh điều hướng (Trợ lý AI xuống cuối) — CHỈ đổi ở app, không deploy web

Thứ tự thanh điều hướng: **Thông báo | Chat nội bộ | Công việc | Họp | Tài liệu | Trợ lý AI** (Alt+1…6). **Họp** và **Tài liệu** là khu THẬT của khung (`Tab::Meetings` / `Tab::Documents`):
bấm là nội dung hiện ngay ở vùng bên phải thanh điều hướng (mặc định), như hai khu chat. Toàn bộ nằm trong app (script chèn vào WebView), nên ra bản `.exe` là máy tự cập nhật, KHÔNG
phải sửa hay deploy web/API; không migration.

- **Hiện/ẩn theo người dùng:** script `ui/chat-inject.js` chèn vào trang chat hỏi máy chủ bằng phiên của người dùng: `/api/platform/v1/modules/catalog` (danh mục ĐÃ lọc theo phân hệ người
  này được vào; có `shared` đang `active` thì hiện **Tài liệu**) và `/api/realtime/v1/calls/config` (`enabled` thì hiện **Họp**), rồi gửi app `{type:'documents'|'meetings', available}`
  (`BridgeMessage::Documents/Meetings` → `panel.documents/meetings`). Mất quyền khi đang ở khu đó thì về Chat nội bộ. Hỏi lại mỗi 5 phút.
- **WebView riêng của từng khu** (`Remote::Docs` / `Remote::Meet`, `PanelWindow::ensure_tool`): tạo khi chọn khu lần đầu, GIỮ khi đổi khu (cuộc họp/đường dẫn đang xem không mất), dùng chung hồ sơ đăng nhập của khung nên
  nạp thẳng `workwin::EXPLORER_PAGE` / `MEETINGS_STUB` (đường dẫn JSON cùng gốc ERP, `route::page_navigation` cho phép đúng hai địa chỉ này); script `ui/explorer.js` / `ui/meetings.js` thay trang bằng giao diện.
  Chọn khu lần đầu thì khung tự nới lên ít nhất 1040×680 (logic) cho đủ chỗ (`widen_for_tools`).
- **Kéo icon ra để tách cửa sổ riêng:** kéo icon Họp hoặc Tài liệu ra xa thanh điều hướng (≥ 36 điểm) → lệnh `detachTool` → app mở CỬA SỔ RIÊNG của khu đó (cùng cơ chế cửa sổ công việc, khoá `DOCUMENTS_PAGE` /
  `MEETINGS_PAGE` nên mở lại là đưa lên, không mở trùng); khu trong khung vẫn còn. Cửa sổ riêng vẫn nhắn tin song song.
- **Họp = tạo + danh sách + phòng họp trong cùng không gian:** cột trái theo mẫu "Họp trực tuyến" như hộp họp của web (2026-12-16, bố cục mẫu 76): Người tổ chức (chỉ đọc, `/api/auth/v1/me`), ngay dưới là Chức danh/Phòng ban CỦA NGƯỜI TỔ CHỨC (chỉ đọc, theo sơ đồ tổ chức `/api/platform/v1/people/organization`; không có chỗ của mình thì ẩn),
  Tên cuộc họp + thời gian BẮT ĐẦU (không có giờ kết thúc; client không gửi `endAt`; mô tả mở khi cần), khung "Đường dẫn phòng họp": ô link + nút Tạo cuộc họp, rồi hàng mời "N thành viên"/"Chưa mời ai" + nút xanh "Mời" (bảng chọn HÀNG LOẠT: tab Phòng ban (cây, tích cả phòng kèm phòng con, trạng thái một phần), Chức danh, Cá nhân (tìm không dấu + chọn tất cả kết quả lọc), Bỏ chọn tất cả, số người sẽ mời; dữ liệu từ danh bạ `/api/platform/v1/people` + sơ đồ tổ chức),
  dưới hàng mời là chip gọn "Phòng · N người" (bấm xem/bớt từng người; tối đa 4 chip rồi "Xem thêm", nhóm mở tối đa 12 người rồi "Xem thêm"; bấm "N thành viên" để ẩn/hiện). Tạo xong form tự xoá để tạo tiếp, phòng mới lên đầu danh sách và được tô sáng, link tự sao chép nếu WebView cho dùng clipboard, thông báo có nút "Chia sẻ".
  Ô "Cho phép khách tham gia cuộc họp", khung "Danh sách phòng họp" (phòng mình tạo + được mời; ô Tham gia bằng link/mã; bảng 3 cột Tên phòng họp (dưới tên: giờ bắt đầu · N thành viên · Chủ phòng/Mời bởi · Có khách) | Link (Link của tôi, và Link khách nếu là phòng mình đang bật khách; đủ link, xuống dòng, nút sao chép nhỏ) | Chi tiết, sắp xếp/kéo cột,
  menu "…": Xem chi tiết (giờ bắt đầu, hai link, đủ người tham gia kèm chức danh · phòng ban), Vào họp, Sao chép link, Chia sẻ vào chat, bật/tắt khách, Sao chép link cho khách, Thu hồi; ba mục cuối chỉ chủ phòng). **Chia sẻ vào chat**: chọn NHIỀU nhóm/hội thoại (`/api/platform/v1/chat/conversations`) và người (tìm không dấu; chưa có hội thoại thì `POST …/chat/conversations/direct` rồi gửi),
  ghi chú tuỳ chọn; chủ phòng đang bật khách có "Kèm link cho khách" (mặc định tắt), người được mời không bao giờ gửi link khách; gửi lần lượt `POST …/conversations/<id>/messages`, nơi lỗi hiện lý do + "Thử lại" riêng, nơi đã gửi không gửi lại; gửi đủ thì báo "Đã chia sẻ vào N cuộc trò chuyện.".
  Vùng bên phải là PHÒNG HỌP: bấm "Vào họp" thì trang `/meet/<mã>` của web nhúng ngay vào vùng đó (iframe, cho phép camera/mic), có nút Về danh sách / Rời phòng / Sao chép link. Giữa hai vùng là THANH CHIA kéo được (chuột/cảm ứng, phím ←/→; danh sách ít nhất 320px, phòng họp ít nhất 360px, phòng hẹp thì nút đầu phòng chỉ còn biểu tượng; lúc kéo có lớp phủ để iframe không nuốt chuột;
  nhớ vị trí ở `localStorage` khoá `erp-assistant.meetings.side-width`; bấm đúp về mặc định clamp(380px, 30vw, 520px)). Khung hẹp (<720 px) chỉ hiện một vùng, không có thanh chia, vào họp thì phòng họp chiếm cả khung. Dữ liệu bằng API của web (`/api/platform/v1/meetings`, phiên người dùng, CSRF, tự làm mới phiên).
  Kéo icon Họp ra khỏi thanh điều hướng để họp ở cửa sổ riêng (cửa sổ tách ra dùng đúng giao diện này; cửa sổ tách và cửa sổ họp riêng là cửa sổ Windows đổi cỡ được: `workwin.rs`/`meeting.rs` `with_resizable(true)`). Link họp bấm ở nơi khác (chat, thông báo) vẫn mở cửa sổ họp riêng (mục 5n).
  Nút Họp cũ ở khung chat bị ẩn bằng CSS của `chat-inject.js` (trong trợ lý).
- **Tài liệu = Explorer của Windows** cho Kho NAS: cây thư mục, thanh đường dẫn, Quay lại/Tiến tới/Lên/Làm mới, ô tìm, thanh lệnh (Thư mục mới, Tải lên, Mở, Tải về, Sao chép, Cắt, Dán, Đổi tên, Xoá), danh sách chi tiết có sắp xếp,
  bấm đúp để mở, menu chuột phải, phím tắt, kéo thả tải lên. Cắt+Dán dùng API di chuyển (cùng thư mục chia sẻ); Sao chép+Dán do app tải về rồi tải lên lại (thư mục đệ quy, trùng tên thêm " - Bản sao").
- **Kéo thả tệp từ Tài liệu sang chat / họp / chat công việc** (Explorer trong khung HOẶC cửa sổ Tài liệu đã tách): kéo một tệp Kho NAS (chỉ tệp, chỉ khi người dùng có quyền tải về) rồi thả lên ô soạn của chat nội bộ,
  chat công việc, chat trong phòng họp, hay chat ở cửa sổ chi tiết công việc. `explorer.js` báo app `{type:'doc-drag', payload:'ep-nas:<thư mục chia sẻ>:<đường dẫn>:<tên tệp>'}` (mỗi phần mã hoá phần trăm;
  `chat::valid_nas_drag` kiểm dạng, độ dài ≤ 1500, không ký tự điều khiển, không `..`); app chuyển cho các trang còn lại bằng đường chuyển tài liệu sẵn có (`DragPeer::Docs` là nguồn, `Meet` thêm vào đích) vì
  WebView2 không đưa dữ liệu kéo qua ranh giới hai WebView. Script `ui/nas-drop.js` (chèn vào trang chat, khu Họp kể cả khung con `iframe` của phòng họp, cửa sổ công việc/trang xử lý) ghi nhớ tệp đang kéo; khi THẢ,
  nó lấy tệp bằng API của web (`/api/shared/v1/nas/shares/<tên>/download`, phiên người dùng, máy chủ kiểm quyền tải về; tối đa 200 MB) rồi phát lại một sự kiện thả bình thường chứa `File` đó tại đúng vị trí thả,
  nên ô soạn xử lý như tệp kéo từ máy. Trong lúc kéo ngang, chat hiện chỉ báo "Thả để đính kèm" (tệp rỗng cùng tên). App không bao giờ đưa nội dung tệp qua mình.
- **Gửi tệp ZIP:** Windows/WebView2 báo `.zip` là `application/x-zip-compressed` (hoặc không có loại), chat công việc của web chỉ nhận `application/zip` nên từ chối. `nas-drop.js` (chèn vào trang chat, khu Họp, cửa sổ công việc)
  chuẩn hoá `File.type` của tệp đuôi `.zip` về `application/zip` ngay trong trang, và tệp kéo từ Tài liệu được gán loại theo đuôi; web cũng đã có bản chuẩn hoá tương ứng (`chat-file-type.ts`).
- **Cài đặt "Khi bấm một khu ở thanh bên trái"** (Cửa sổ): chọn RIÊNG cho từng khu (Thông báo, Chat nội bộ, Công việc, Họp, Tài liệu, Trợ lý AI) cửa sổ chi tiết công việc/thông báo đang mở sẽ **Giữ nguyên** hay **Thu nhỏ**
  xuống thanh tác vụ (cửa sổ ghim luôn không bị thu nhỏ). Lưu trong `settings.json` ở `workWindowsByTab` (khoá = mã khu); khu chưa cài riêng theo giá trị chung cũ `workWindowsOnTabSwitch` nên người dùng cũ không đổi hành vi.
- **Phân quyền như web:** các trang gọi đúng API của web (`/api/shared/v1/nas/...`, `/api/platform/v1/meetings`) bằng phiên của người dùng nên máy chủ kiểm quyền (thư mục chia sẻ theo TÀI KHOẢN NAS, ghi/xoá theo `canWrite`/`canDelete`,
  tải về theo quyền tải). Trợ lý không có đường tắt quyền nào.
- **Giới hạn đã biết:** Tài liệu chỉ Kho NAS (Tài liệu công ty theo thư mục phân hệ vẫn ở web). Script phụ thuộc cấu trúc trang chat hiện tại chỉ ở phần ẩn nút Họp cũ.

### 5m-3. Khu "Lịch", "Đơn từ", thẻ "Công văn" và tuỳ chọn menu bên trái

Thứ tự mặc định của thanh điều hướng trái (Alt+1…8 theo thứ tự ĐANG HIỆN): **Thông báo | Chat nội bộ | Trao đổi công việc | Lịch | Họp | Đơn từ | Tài liệu | Trợ lý AI**
(`panel::ALL_TABS`). Phần mới chỉ nằm ở app và các trang web nhúng (không migration); ra bản `.exe` là máy tự cập nhật, nhưng cần các trang web dưới đây đã deploy.

- **Hợp đồng đường dẫn với phía web** (MỘT chỗ: hằng số ở `src/chat.rs`, có test; mọi trang cùng gốc ERP, dùng chung hồ sơ đăng nhập với khung, đọc `embed=1` để vẽ gọn, không thanh bên):

  | Khu | Hằng số | Đường dẫn |
  |---|---|---|
  | Lịch | `CALENDAR_PAGE` | `/desktop/lich?embed=1` (Lịch biểu của tôi: tuần/tháng, lịch điều xe theo quyền; phòng họp ở khu Họp) |
  | Đơn từ | `REQUESTS_PAGE` | `/modules/hrm/desktop/don-tu?embed=1` (tạo đơn nghỉ phép/tăng ca/giải trình/công tác, xem đơn của tôi) |
  | Công văn | `LETTERS_PAGE` | `/modules/correspondence/desktop/cong-van?embed=1` (xem và xử lý công văn đi/đến; nằm trong khu Tài liệu) |

  Ba đường này được `chat::is_assistant_page` cho phép ở lại trong khung (cùng luật với trang chat); trang gửi `{type:'session-expired'}` thì app xin phiên mới như khung chat rồi nạp lại hai trang (`PanelWindow::reload_web_tools`).
- **Lịch và Đơn từ là khu THẬT của khung** (`Tab::Calendar` / `Tab::Requests`, `Remote::Calendar` / `Remote::Requests`): WebView riêng tạo khi chọn khu lần đầu, giữ khi đổi khu (đơn đang soạn không mất), như Tài liệu/Họp
  (`ensure_tool`, `widen_for_tools`). Kéo icon ra khỏi thanh điều hướng để mở CỬA SỔ RIÊNG (khoá cửa sổ là chính đường dẫn trang nhúng; `workwin::titles` đặt tên "Lịch" / "Đơn từ"). Cài đặt thu nhỏ/giữ nguyên theo từng khu (5m-2) có thêm hai khu này.
- **Hiện theo quyền** (script `ui/chat-inject.js` hỏi máy chủ bằng phiên người dùng, gửi `{type:'calendar'|'requests', available}` → `panel.calendar` / `panel.requests`; mất quyền khi đang ở khu đó thì về Chat nội bộ; hỏi lại mỗi 5 phút):
  **Lịch** khi người này là quản trị tenant (`tenant.manage`) hoặc có một quyền `core.calendar.*` (mọi quyền lịch kéo theo quyền xem; `permissions` của `/api/auth/v1/me`, cùng nguồn với việc web hiện Lịch biểu);
  **Đơn từ** khi catalog `/api/platform/v1/modules/catalog` có phân hệ `hrm` đang `active`. Quyền chi tiết (xem lịch người khác, lịch điều xe, tạo đơn) do trang web và máy chủ kiểm như trên web; trợ lý không có đường tắt.
- **Nhân sự (đổi từ "Đơn từ", khoá `requests` giữ nguyên):** khu mở CẢ phân hệ Nhân sự & Công `chat::HRM_PAGE` = `/modules/hrm?desktop=1&tabs=1` (đơn từ, chấm công, nghỉ phép, duyệt đơn... theo quyền như web), cùng cách với các khu phân hệ dưới đây (`Tab::is_module`, `module_page`); `REQUESTS_PAGE` (trang Đơn từ riêng) chỉ còn dùng cho liên kết/thông báo mở cửa sổ riêng. Icon "users", tên "Nhân sự".
- **Dự án, Quy trình, Mạng nội bộ, Văn thư (khu phân hệ đầy đủ):** bốn khu thật của khung, mỗi khu mở CẢ MỘT phân hệ web ở chế độ nhúng: `chat::PROJECTS_PAGE` = `/modules/workspace?desktop=1&tabs=1`, `PROCEDURES_PAGE` = `/modules/procedure?desktop=1&tabs=1`, `SOCIAL_PAGE` = `/modules/social?desktop=1&tabs=1`, `CORRESPONDENCE_PAGE` = `/modules/correspondence?desktop=1&tabs=1` (`chat::module_page`; khóa phân hệ trong danh mục là `correspondence`, `chat-inject.js` báo `report('correspondence', has('correspondence'))`; Văn thư đứng ngay sau Tài liệu trong thứ tự mặc định). Khu Văn thư là CẢ phân hệ (Tổng quan, Cần tôi xử lý, Theo dõi đôn đốc, Công văn đến/đi, Kho lưu trữ, Báo cáo, soạn/tiếp nhận công văn) với đúng quyền như web; khu Tài liệu KHÔNG còn thẻ "Công văn" riêng (đã gỡ vì trùng với khu Văn thư; trang `LETTERS_PAGE` chỉ còn dùng để mở từ thông báo / cửa sổ riêng). Thông báo `correspondence.*` mở thẳng `/modules/correspondence?desktop=1#letters/<id>` như trước. `desktop=1` giấu thanh bên/chat nổi (như mọi trang nhúng); **`tabs=1`** bật dải tab ngang chuyển màn của phân hệ (`ModuleShellLight` → `EmbedTabs`; khu nhớ trong `sessionStorage` của WebView nên đổi màn mất truy vấn vẫn giữ dải tab; trang xử lý mở từ thông báo không có `tabs=1` nên không đổi). Quyền xem và ghi do máy chủ kiểm như web; trợ lý không có đường tắt. Cùng cách với Lịch/Đơn từ: WebView riêng tạo khi chọn lần đầu (`Remote::Projects|Procedures|Social|Correspondence`, `Remote::is_web_tool`), kéo icon ra tách cửa sổ riêng (`workwin::titles` đặt "Dự án" / "Quy trình" / "Mạng nội bộ" / "Văn thư"), hết phiên thì xin phiên mới như khung chat.
- **Kinh doanh và Tài chính (khu phân hệ đầy đủ, thêm 2026-12-10):** cùng cách với Văn thư. `chat::CRM_PAGE` = `/modules/crm?desktop=1&tabs=1` (khoá phân hệ `crm`, nhãn "Kinh doanh", biểu tượng `handshake`), `chat::FINANCE_PAGE` = `/modules/finance?desktop=1&tabs=1` (khoá `finance`, nhãn "Tài chính", biểu tượng `landmark`); `chat-inject.js` báo `report('crm', has('crm'))`, `report('finance', has('finance'))`; `Tab::Crm|Finance`, `Remote::Crm|Finance`; đứng sau Văn thư trong thứ tự mặc định (thanh có 14 khu, Trợ lý AI vẫn cuối). Phía web không đổi: cả hai phân hệ dùng `ModuleShell` nên `desktop=1&tabs=1` đã có dải tab; quyền do máy chủ kiểm như web.
- **Khu Kinh doanh phải có đủ cả Quản lý khách hàng lẫn Bán hàng (sửa 2026-12-10):** CRM chia hai "phần" (Quản lý khách hàng: Khách hàng, Lead, Hoạt động chăm sóc; Bán hàng: Tổng quan, Việc cần xử lý, Dự án bán hàng, Báo giá, Hợp đồng, Đơn bán, Công nợ, Bảo hành, Báo cáo) và trên web thanh bên chỉ liệt kê trang của phần đang chọn, đổi phần bằng bộ chuyển (`navSwitcher`). Trang nhúng không có thanh bên lẫn bộ chuyển nên dải tab chỉ hiện 3 trang của phần mặc định và mất cả hệ bán hàng. `ModuleShell` có thêm prop `embedNav` (chỉ kiểu light): dải tab nhúng dùng nó thay cho `nav` đã lọc; `crm-screen.tsx` truyền đủ mọi trang người dùng được thấy (theo quyền, không lọc theo phần), `EmbedTabs` kẻ vạch mảnh khi đổi nhóm. Ngoài trợ lý không đổi gì.
- **Thanh trái kéo đổi bề rộng và tự gọn theo chiều cao (2026-12-10):** tay nắm `#railGrip` ở mép phải thanh: kéo đổi bề rộng 56–120px (`panel::RAIL_MIN_LOGICAL`/`RAIL_MAX_LOGICAL`, `clamp_rail`), bấm đúp về 72px, phím ←/→ đổi 4px. Trong lúc kéo trang gửi `{cmd:'railWidth', width}` (mỗi khung hình một lần) → app dàn lại khung ngay (`PanelWindow::set_rail_logical`, `layout_with_rail`); thả chuột gửi `commit:true` → lưu `Settings.rail_width` (ảnh chụp trạng thái có `railWidth`). Giao diện tự chọn mức gọn nhỏ nhất vẫn chứa đủ các khu (`fitRail`): bình thường → `tight` (thu khoảng cách, nhãn 10px) → `icons` (chỉ biểu tượng, tên ở tooltip) → cuộn có mờ mép; dư chỗ thì giãn đều (`spread`). Thanh < 70px luôn chỉ biểu tượng (`narrow`), ≥ 96px nhãn to hơn (`wide`). Đo bằng trình duyệt giả lập 192 ca (bề rộng 56–120 × cao 480–900 × 3 tình huống): không tràn, không cắt nhãn, Cài đặt và Trợ lý AI luôn thấy; ở cỡ mặc định 420×640 đủ 14 khu có nhãn, không phải cuộn. Phím tắt Alt+1…8 chỉ ghi ở tooltip của 8 khu đầu.
- **Cỡ biểu tượng và cỡ chữ của thanh trái (2026-12-10):** Cài đặt → "Menu bên trái" có hai nhóm nút 4 mức (Nhỏ · Vừa · Lớn · Rất lớn, mặc định Vừa): `Settings.rail_icon_level` / `rail_font_level` (0–3, `panel::clamp_rail_level`), lệnh giao diện `{cmd:'railLook', icon, font}` → `Command::SetRailLook`, ảnh chụp trạng thái có `railIconLevel` / `railFontLevel`. Trang thanh trái đổi mức ra điểm ảnh bằng biến CSS `--ri` (biểu tượng 18/22/26/30) và `--rf` (chữ 9.5/10.5/12/13.5) và áp dụng ngay. Chọn mức lớn thì thanh KHÔNG tự thu nhỏ khi thiếu chỗ (chỉ cuộn, mờ mép) để lựa chọn không bị hoàn lại; nhãn bị cắt thì thanh tự nới vừa đủ (`widenForLabels`, không bao giờ tự thu hẹp, tối đa 120px; người dùng vẫn kéo hẹp lại được). Mặc định không đổi so với trước. Đo 48 tổ hợp cỡ × chiều cao 480/640/800: không cắt nhãn, không tràn ngang, Cài đặt luôn thấy.
- **Icon phân hệ đồng bộ với web (2026-12-10):** `chat-inject.js` tải `/api/platform/v1/brand/slots/manifest` (Brand Studio, cùng bộ icon thanh bên của web) và gửi app tin `{type:'brand-icons', icons}` cho 13 vị trí (`brand_icons::SLOTS`: `header.notifications`, `module.chat|workspace|procedure|calendar|hrm|shared|correspondence|crm|finance|social|assistant`, `nav.settings`); chỉ gửi khi `hash` đổi. App LỌC SẠCH ở `src/brand_icons.rs` (chỉ thẻ hình SVG, không `on*`/`style`, `href` chỉ `#…`, `url()` chỉ `url(#…)`, giới hạn độ sâu/số nút; tin này tối đa 256 KB, tin khác vẫn 8 KB) rồi gửi kèm ảnh chụp trạng thái (`brandIcons`). Giao diện dựng lại bằng `createElementNS` (không chèn HTML), đặt tiền tố mã định nghĩa theo icon, chỉ vẽ lại khi `key` (icon:phiên bản) đổi; dùng cho thanh trái, nút Cài đặt và danh sách "Menu bên trái". Khu không có vị trí tương ứng (Trao đổi công việc, Họp) hoặc chưa tải được thì giữ icon nét mảnh sẵn có.
- **Kho & Tài sản, Bảo trì; icon riêng cho Trao đổi công việc và Họp (2026-12-10):** thêm `Tab::Inventory|Maintenance` (`chat::INVENTORY_PAGE` = `/modules/inventory?desktop=1&tabs=1`, `MAINTENANCE_PAGE` = `/modules/maintenance?desktop=1&tabs=1`, khoá danh mục `inventory`/`maintenance`, icon web `module.inventory`/`module.maintenance`): trợ lý có đủ 10 phân hệ của web (16 khu). Web chưa có vị trí icon cho "Trao đổi công việc" và "Họp", nên giao diện có sẵn hai icon cùng khuôn Brand Studio (`BUILTIN_BRAND`: `assistant.work-chat`, `assistant.meetings`), chỉ dùng khi đã có bộ icon web để cả thanh cùng một kiểu. Thêm mức gọn `tighter` (icon 17px, nhãn 9.5px) giữa `tight` và `icons` để cỡ mặc định 420×640 vẫn đủ 16 khu có nhãn; thanh hẹp (< 70px) bỏ qua mức này.
- **Khu Báo cáo (2026-12-15, 17 khu):** ứng dụng lõi `/reports` của web (báo cáo tuỳ biến) thành khu thật của khung: `Tab::Reports` (`chat::REPORTS_PAGE` = `/reports?desktop=1&tabs=1`, khoá `reports`, `Remote::Reports`, WebView `rep`), icon web `module.report` (thêm vào `brand_icons::SLOTS` và `BRAND_SLOTS` của `chat-inject.js`), nằm sau Bảo trì và trước Mạng nội bộ ở thứ tự mặc định, kéo icon ra được cửa sổ riêng ("Báo cáo / Báo cáo tuỳ biến"). Hiện theo quyền: `chat-inject.js` báo `{type:'reports', available}` khi người này là quản trị tenant hoặc có một quyền `report.*` (mọi quyền báo cáo kéo theo `report.access`, cùng luật `ModuleSwitcher` của web); trang `/reports` vẫn tự chặn ở máy chủ. `tabs=1` chỉ để tên cửa sổ riêng nhận ra khu (trang Báo cáo không có dải tab). **`nav::MAX_KEYS` nâng 16 → 24**: số khu đã vượt 16 nên giữ 16 thì lệnh lưu "Menu bên trái" bị từ chối cả cụm. Thông báo/liên kết `/reports?r=<id>` vẫn mở ở cửa sổ trang xử lý như trước (6a).
  Hiện theo quyền: `ui/chat-inject.js` báo `{type:'projects'|'procedures'|'social', available}` (`BridgeMessage::Module` → `panel.projects` / `procedures` / `social`) khi catalog có phân hệ `workspace` / `procedure-engine` / `social` đang `active`.
  **Trợ lý AI luôn nằm DƯỚI CÙNG thanh điều hướng:** `nav::resolve` ép nó xuống cuối dù cài đặt cũ đặt ở đâu; giao diện cho nó một chỗ riêng ở đáy (`rail-dock`, không bị cuộn mất khi khung thấp) và không cho ↑/↓ đưa nó lên hay đi qua nó. Danh sách khu cuộn được (thanh cuộn ẩn) khi khung thấp; ≤720 px cao thì thu khoảng cách để đủ 12 khu ở cỡ mặc định 640.
- **Hiệu năng (khu mở nhanh, nhẹ khi ẩn):** (1) *Tạo sẵn ở nền*: khung đăng nhập xong (trang chat báo `ready`) thì sau 3 giây app tạo sẵn WebView + nạp trang của các khu người dùng CÓ, mỗi lần MỘT khu (cách 2 giây khi khung ẩn vào khay, 8 giây khi đang hiện để không giật), theo thứ tự thanh điều hướng của người dùng, tối đa **4** khu (`PREWARM_MAX`, mỗi khu thêm một tiến trình vẽ ~60–120 MB; khu còn lại tạo khi bấm lần đầu như cũ). Logic chọn khu là hàm thuần `panel::next_prewarm` (có test). (2) *Khu đang ẩn dùng ít bộ nhớ*: khu đã tạo nhưng không được chọn bị hạ mức bộ nhớ WebView2 (`set_memory_usage_level` Low) và ẩn; chọn lại thì về bình thường (`low_mask`, chỉ đổi khi trạng thái đổi); khung ẩn vào khay hạ cả bộ. (3) Hồ sơ WebView giữ trong `%LOCALAPPDATA%\SVN ERP Assistant\webview` nên lần mở sau dùng lại bộ nhớ đệm (JS/CSS của web). Chưa thử đo trên Windows thật: nếu máy yếu thấy giật thì giảm `PREWARM_MAX` hoặc tăng khoảng cách.
- **Công văn nằm TRONG khu Tài liệu:** `ui/explorer.js` (trang của app, cũng dùng cho cửa sổ Tài liệu đã tách) hỏi catalog; có phân hệ `correspondence` đang `active` thì đầu khu hiện hai thẻ **Tài liệu | Công văn**. Bấm "Công văn" thì phần thân chuyển sang MỘT khung con (`iframe`) nạp
  `LETTERS_PAGE`; khung con tạo khi bấm lần đầu và GIỮ khi quay về Tài liệu (không mất chỗ đang xem). Chọn `iframe` thay vì thêm WebView thứ ba vì Tài liệu là trang do app dựng sẵn (cùng cách phòng họp nhúng `/meet/<mã>` ở khu Họp); test `chat::tests` giữ hằng số trong `explorer.js` khớp `LETTERS_PAGE`.
  Không có phân hệ Văn thư thì không có thẻ (khu Tài liệu như cũ).
- **Khu Khách hàng (2026-12-22, 19 khu):** ứng dụng lõi `/customers` (SVN Connect) thành khu thật của khung, đứng ngay sau Thư; xem mục "Khu Khách hàng" ở cuối tài liệu.
- **Icon khu Họp theo vị trí web (2026-12-24):** web thêm vị trí có sẵn `call.meeting.entry` (nhóm "Gọi & họp", cùng nút "Họp bằng link" ở màn Chat của mobile). Khu Họp của thanh dùng vị trí này (`BRAND_SLOT_OF.meetings`, thêm vào `brand_icons::SLOTS` và `BRAND_SLOTS` của `chat-inject.js`); web chưa gán thì giữ icon dựng sẵn (khoá `BUILTIN_BRAND['call.meeting.entry']`, trước là `assistant.meetings`). "Trao đổi công việc" vẫn chưa có vị trí web (mobile có `mobile.chat.work` chỉ cho mobile). Các vị trí mới khác (chat, gọi/họp, ERP Connect…) do trang web trong khung tự đọc manifest nên trợ lý không cần lọc thêm.
- **Cài đặt → "Menu bên trái"** (`src/nav.rs`, lưu `settings.json`: `navOrder`, `navHidden`; lệnh `{cmd:'setNav', order:[mã khu], hidden:[mã khu]}`): mỗi khu CÓ QUYỀN một hàng gồm công tắc Hiện/Ẩn và hai nút ↑/↓ (khu hay dùng đưa lên trên); thanh điều hướng theo đúng thứ tự và việc ẩn đó. Luật:
  mã lạ/lặp bị bỏ; khu mới mà cài đặt cũ chưa biết (Lịch, Đơn từ) được chèn đúng chỗ mặc định; **luôn còn ít nhất một khu hiện** (công tắc của khu hiện cuối cùng bị khoá; app còn kiểm lại ở `nav::resolve`).
  Chưa chọn gì = thứ tự mặc định, không ẩn khu nào (người dùng cũ không đổi). Chưa làm kéo thả (trang nội bộ của app không dùng được kéo thả HTML5, xem đầu `webview.rs`); dùng nút ↑/↓.
- **Khu đã ẩn vẫn dùng được:** ẩn chỉ là không hiện ở thanh điều hướng. Thông báo/toast, liên kết sâu, tìm kiếm, khay hệ thống (menu "Mở trợ lý") và menu chuột phải vẫn mở được; khi một khu ẩn đang MỞ thì thanh vẫn hiện nó (để biết mình đang ở đâu).
  **Huy hiệu** của biểu tượng nổi vẫn cộng chưa đọc của Thông báo + Chat nội bộ + Trao đổi công việc kể cả khi khu đó bị ẩn (chuyện cần chú ý không bị giấu); chỉ nút ở thanh điều hướng không hiện.
- **Giao diện khung hẹp:** rà ở bề rộng 288/348 px (cửa sổ 360/420 trừ thanh điều hướng 72 px): hàng "Cửa sổ" ở Cài đặt xếp nút dưới nhãn thay vì ép nhãn thành cột chữ; phím tắt xếp dọc khi rất hẹp; thanh tiêu đề bỏ nút "Mở trên trình duyệt" ở ≤330 px
  (vẫn có ở menu chuột phải của thanh bên trái) để tên khu không bị cắt còn một chữ.
- **Tùy chọn nhận thông báo** (`chat::NOTICE_PREFS_PAGE` = `/desktop/thong-bao?embed=1`, trang web `apps/web`): cấu hình nhận thông báo theo phân hệ và loại (công tắc cả phân hệ; thông báo thông tin và popup tắt được, thông báo cần xử lý vẫn vào danh sách, bắt buộc luôn hiện), lưu ở MÁY CHỦ nên áp cho cả web, trợ lý và điện thoại.
  Lối vào: nút "Tùy chọn" ở khu Thông báo và mục "Nhận thông báo" trong Cài đặt gửi lệnh giao diện `{cmd:'noticePrefs'}` (KHÔNG mang đường dẫn: app chỉ mở đúng hằng số; `UiCommand::OpenNoticePrefs`) → `open_page_window` mở trang trong CỬA SỔ RIÊNG (đưa cửa sổ đang mở lên, không mở trùng; chưa liên kết/thiếu WebView2 thì mở bằng trình duyệt). Trang tự xử lý hết phiên như các trang nhúng khác; không có khu trong khung.
- **Giới hạn đã biết:** các trang web (`/desktop/lich`, `/modules/hrm/desktop/don-tu`, `/modules/correspondence/desktop/cong-van`) do phần web làm; chưa thử trên Windows thật cách trang đăng nhập lại sau hết phiên khi nhúng.

### 5n. Họp bằng link `/meet/<mã>` trong trợ lý

Hợp đồng và máy chủ: `docs/internal-calls.md` (mục "Họp bằng link" và "Giao diện họp bằng link (web)"), `docs/meeting-link-api.md`. Trợ lý hỗ trợ link họp theo HAI chế độ, không đè nhau:

1. **Mặc định: ngay trong khung chat** (do web làm, không cần Rust). Nút "Họp" của `/desktop/chat` và link họp bấm trong tin nhắn vào họp bằng `CallProvider` chế độ `embedded`, cùng cách cuộc gọi: quyền micro/camera đã
   cấp cho gốc ERP, `{type:'call', state:'active'}` giữ khung không tự thu khi bấm sang ứng dụng khác. Hạn chế: họp gắn với trang chat (đóng/tải lại khung là rời họp).
2. **Cửa sổ họp riêng của trợ lý** (app làm, `platform/meeting.rs`, `platform/tray_meeting.rs`, phần thuần `src/meeting.rs`): dùng cho link họp từ NGOÀI khung chat và khi trang chủ động xin "Mở cửa sổ riêng".

**Link họp đi tới cửa sổ riêng từ đâu** (mọi nơi đều chỉ nhận đúng `https://<gốc ERP>/meet/<mã>` hoặc `/meet/<mã>`):

| Nguồn | Xử lý |
|---|---|
| Dòng thông báo / toast có `link` = `/meet/<mã>` (`route::route` → `NoticeRoute::Meeting`, `ToastTarget::Meeting`) | cửa sổ họp riêng |
| `open-external` của trang chat/xử lý với link họp (`route_link`) | cửa sổ họp riêng |
| Điều hướng/`window.open`/`target=_blank` tới `/meet/<mã>` CÙNG GỐC trong mọi WebView của app (`chat::navigation`, `new_window`, `route::page_navigation` → `Navigation::Meeting`/`NewWindow::Meeting`) | chặn điều hướng tại chỗ (chat giữ nguyên), mở cửa sổ họp riêng; KHÔNG ra trình duyệt, không bị chặn |
| Link họp của gốc khác (`https://evil.test/meet/...`), mã sai dạng, đoạn thừa (`/meet/<mã>/x`) | như luật cũ (trình duyệt / chặn), không thành cửa sổ họp |
| Tin cầu nối `{type:'meeting', code}` (trang → app, `BridgeMessage::Meeting`) | cửa sổ họp riêng (lựa chọn "Mở cửa sổ riêng"; web chưa dùng, mặc định vào họp trong khung) |
| Bấm link ngoài trình duyệt/Zalo (`https://...`) | KHÔNG bắt được (không có app link của Windows cho app không đóng gói); thay bằng `svnerp-assistant://meet?code=<mã>` (hoặc `svnerp-assistant://meet/<mã>`) → bản đang chạy mở cửa sổ họp (`StartupAction::Meeting`, chuyển cho bản đang chạy qua `forward.txt`: `meet <mã>`). Cần nút "Mở trong trợ lý" ở trang `/meet/<mã>` phía web để dùng |

**Mã hợp lệ** (`meeting::valid_code`, khớp `normalizeMeetingCode` của web): 6-40 ký tự, chữ-số (kèm `_`/`-` từ ký tự thứ hai); đổi sang chữ thường (hoa/thường là một cuộc họp). Nhật ký ghi mã, không ghi tên cuộc họp.

**Cửa sổ họp**: cửa sổ Windows thường (ô trên thanh tác vụ, kéo đổi cỡ, phóng to), không viền hệ thống, thanh tiêu đề 44px do trang nội bộ vẽ (chế độ `meeting` của `ui/index.src.html`: biểu tượng, "Cuộc họp", "Họp bằng link", Luôn nằm trên,
bộ ba nút Thu nhỏ / Phóng to-Khôi phục / Đóng như mục 7), phần thân là trang `/meet/<mã>` trong WebView2 dùng CHUNG hồ sơ với khung chat (cùng cookie đăng nhập, micro/camera cấp như các WebView khác, `getDisplayMedia` của WebView2).
Nhớ chỗ + cỡ theo màn hình/DPI (khoá `meeting|...` trong `settings.json` → `windows.rects`) và cờ phóng to (`windows.meetingMaximized`); KHÔNG tự mở lại khi khởi động.

- **Chỉ MỘT cuộc họp** (`meeting::plan_open`): chưa có cửa sổ → tạo; đã đúng cuộc họp này → đưa lên (bỏ thu nhỏ, lấy focus); cuộc họp KHÁC → hỏi trang xem có đang họp không rồi: đang họp thì giữ nguyên và báo "Bạn đang trong một cuộc họp...", chưa họp
  (xem trước, đã kết thúc, lỗi) thì nạp cuộc họp mới vào chính cửa sổ đó. Khung chat đang có cuộc gọi/họp (`call: active`) thì KHÔNG mở cửa sổ họp thứ hai: đưa khung chat lên và báo như trên.
- **Đóng cửa sổ = rời họp** (nút Đóng, Alt+F4, thanh tác vụ): app hỏi trang "đang họp không?" bằng cách phát một sự kiện `beforeunload` giả (cửa sổ họp của web chỉ gắn trình nghe này khi đang trong họp, `call-window.tsx`);
  đang họp thì hộp "Rời cuộc họp?" (Có/Không), không thì đóng luôn. Trang đang ghi âm hoặc còn bản ghi âm chưa lưu (dấu `data-ep-recording` trên `<html>`, probe trả `"2"`) thì hỏi "Bỏ bản ghi âm?" (kể cả khi họp đã kết thúc) và không thay bằng cuộc họp khác (docs/internal-calls.md mục "Ghi âm cuộc gọi"). Trang không trả lời sau 1,5 giây coi như không họp (không kẹt người dùng). Đóng xong cửa sổ ẩn ngay, trang về trống và được giữ thêm 1,5 giây cho kết nối realtime/LiveKit rời êm rồi
  huỷ hẳn. Máy chủ vẫn tự cho người dùng rời khi kết nối ngắt.
- **Chuyển qua lại các khu của trợ lý không làm rớt họp**: cửa sổ họp độc lập với khung (không bị ẩn/thu khi khung thu về khay, đổi tab). Cuộc gọi đến trong lúc họp vẫn đổ chuông ở khung chat như cũ (máy chủ trả "bận" nếu đang họp).
- **Hết phiên đăng nhập**: trang họp bị chuyển tới `/login` thì app xin phiên mới qua khung chat rồi nạp lại cuộc họp. Tài khoản đổi/gỡ thì đóng cửa sổ họp.
- **Luật điều hướng của cửa sổ họp** (`chat::meeting_navigation`): ở lại các trang `/meet/<mã>` cùng gốc; trang ERP khác, địa chỉ ngoài, tệp đi theo luật chung (trình duyệt, xem tệp trong app, tải về); không trang ERP nào khác nạp được trong cửa sổ họp.
- **Nhật ký** (mục 6d): `cuộc họp <mã>: mở cửa sổ họp (vùng ...)`, `đã mở sẵn: đưa cửa sổ họp lên`, `thu nhỏ / yêu cầu phóng to / đã phóng to / đã khôi phục`, `đóng cửa sổ (đang ..., vùng ...)`, `rời cuộc họp và đóng cửa sổ`, `người dùng chọn ở lại cuộc họp`,
  `đang họp: giữ cuộc họp hiện tại`, `hết phiên: xin phiên mới rồi nạp lại`; không bao giờ ghi tên cuộc họp.
- **Chưa làm / chưa thử**: chưa thử trên Windows thật (chỉ `cargo check --target x86_64-pc-windows-msvc` và test thuần); web chưa dùng tin `meeting` (mặc định họp trong khung); realtime của cửa sổ họp tính là "đang mở web" (không gửi nhãn `desktop-chat`), nên toast chat Windows có thể
  bị máy chủ tắt trong lúc họp ở cửa sổ riêng; trạng thái "đang họp" chưa hiện lên biểu tượng nổi.

### 5o. Cắt màn hình kiểu Lightshot/Zalo (phím tắt + nút cắt ảnh ở ô soạn tin)

**Cách dùng.** Bấm phím tắt (mặc định **Ctrl+Alt+A**) ở bất kỳ đâu, hoặc nút cắt ảnh (kéo) ở ô soạn tin của chat trong trợ lý, hoặc mục "Cắt màn hình" ở khay / Cài đặt →
màn hình "đóng băng" và tối lại → **kéo thả** chọn vùng (hiện cỡ theo điểm ảnh; bấm một cái = cả màn hình đang trỏ) → thả chuột là thanh công cụ hiện ngay cạnh vùng chọn: bút,
mũi tên, khung, chữ, tô sáng, làm mờ, 6 màu, độ dày, hoàn tác (Ctrl+Z); kéo vùng chọn / 8 ô ở cạnh để dời, đổi cỡ (khi chưa chọn công cụ) → **Sao chép** (Enter, Ctrl+C: chép ảnh vào bộ nhớ đệm Windows,
toast "Đã chép ảnh — bấm Ctrl+V để dán", dán được vào Zalo/Word/Paint/email), **Gửi vào chat** (chỉ khi mở từ ô soạn tin: ảnh vào ô soạn của đúng cuộc trò chuyện đó như ảnh dán, người dùng bấm gửi),
**Lưu** (Ctrl+S, hộp "Lưu thành", mặc định thư mục Ảnh, tên `man-hinh-YYYYMMDD-HHMMSS.png`), **Huỷ** (Esc, chuột phải, ✕, Alt+F4).

**Phím tắt** (Cài đặt → "Cắt màn hình"): bật/tắt, ô bắt phím (bấm ô rồi nhấn tổ hợp mới; app TẠM NHẢ phím tắt trong lúc ô mở, `{cmd:'hotkeyCapture', active}`), "Mặc định", "Cắt màn hình ngay".
Lưu ở `settings.json`: `screenshotHotkey` (chuỗi chuẩn `Ctrl+Alt+Shift+Win+<phím>`), `screenshotHotkeyEnabled` (mặc định bật; tệp cũ chưa có trường = bật, Ctrl+Alt+A). Luật (`shot::Hotkey::parse`, trang dùng cùng luật):
một phím chính (A–Z, 0–9, F1–F24, PrintScreen, Insert, Pause); chữ/số/F1–F12/Insert phải kèm Ctrl/Alt/Win (Shift+chữ là gõ chữ hoa); PrintScreen, Pause, F13–F24 được dùng trần; cấm Alt+F4, Win+L.
`RegisterHotKey` thất bại (tổ hợp đã có người dùng) → Cài đặt hiện lỗi đỏ, app không đăng ký gì; tổ hợp trùng ứng dụng hay gặp → cảnh báo vàng (Zalo Ctrl+Alt+S, Snipping Win+Shift+S, PrintScreen của Windows 11).
**Vì sao Ctrl+Alt+A**: không trùng Ctrl+Alt+S (chụp màn hình của Zalo PC), Win+Shift+S, PrintScreen; quen tay với người dùng QQ/WeChat; không phải phím của Word/Excel/trình duyệt; một tay trái bấm được.
Lưu ý: trên vài bố cục bàn phím châu Âu, Ctrl+Alt = AltGr (Ctrl+Alt+A có thể là ký tự) — đổi phím nếu gặp.

**Cách làm (app, `src/shot.rs` thuần có test; `platform/shot.rs`, `platform/tray_shot.rs`).**
1. **Phím tắt**: `RegisterHotKey(NULL, …, MOD_NOREPEAT)` cho luồng giao diện; `WM_HOTKEY` tới hàng đợi luồng nên bắt bằng `msg_hook` của tao (`EventLoopBuilderExtWindows::with_msg_hook`) → `UserEvent::Hotkey`.
   Đăng ký lại chỉ khi (phím, bật, tạm nhả) đổi; trạng thái gửi trang Cài đặt trong `screenshotHotkeyStatus` `{registered, error, conflict, default}`.
2. **Giấu cửa sổ của app**: DWM cloak (`DWMWA_CLOAK`) biểu tượng nổi và — khi mở từ ô soạn tin — cửa sổ chứa trang đó (khung, hoặc cửa sổ công việc riêng); không đổi trạng thái/focus/thứ tự cửa sổ. Hiện lại khi lượt kết thúc theo bất kỳ đường nào (`Drop` của `Session`).
   Mở bằng phím tắt thì khung trợ lý (nếu đang hiện) VẪN có trong ảnh (chụp đúng như đang thấy).
3. **Chụp**: luồng nền chờ ~60 ms + `DwmFlush` (cửa sổ vừa giấu kịp biến mất) rồi GDI `BitBlt(SRCCOPY|CAPTUREBLT)` từ DC màn hình vào DIB 32 bit cỡ cả **màn hình ảo** (hợp mọi màn hình, toạ độ vật lý — tiến trình PerMonitorV2 nên mỗi
   màn hình đúng điểm ảnh thật dù 100% hay 150%; toạ độ âm khi màn phụ nằm trái/trên màn chính). Giới hạn 16384 điểm/cạnh, ~25 triệu điểm ảnh (`shot::layout`).
4. **Lớp phủ**: cửa sổ tao không viền, luôn trên cùng, không ô ở thanh tác vụ, đặt đúng chỗ + cỡ màn hình ảo (đổi DPI lúc tạo → `ScaleFactorChanged`/`Resized` đặt lại); WebView2 dùng chung hồ sơ với khung, nạp `ui/screenshot.html` qua giao thức riêng
   `svnshot` (`http://svnshot.localhost/`, CSP chỉ cho chính nó): `GET /frame.bmp` = khung ảnh BMP 32 bit (không nén để mở nhanh), `window.__SHOT` = `{width, height, monitors[{x,y,w,h,scale,primary}], cursor, canSend, hotkey}`.
   Trang vẽ 1 điểm ảnh khung = 1 điểm ảnh màn hình (canvas cỡ khung, CSS kín cửa sổ; điểm CSS → điểm ảnh nhân `khung/CSS`, trái/trên làm tròn xuống, phải/dưới lên — cùng công thức `Layout::css_to_pixels`), vẽ xong mới báo
   `{cmd:'ready', cssWidth, cssHeight, dpr}` → app hiện cửa sổ và giao focus (chưa báo trong 10 giây thì đóng, hiện lại cửa sổ đã giấu). Thanh công cụ nằm dưới vùng chọn (không đủ chỗ thì trên, rồi trong), luôn gọn trong màn hình chứa góc vùng chọn.
5. **Kết quả**: trang xuất PNG đúng vùng (kèm nét vẽ) rồi `POST /action/{copy|send|save}?x=&y=&w=&h=` (thân là PNG). App kiểm chữ ký PNG, vùng nằm trong khung và cỡ ảnh khớp vùng (`check_image`), rồi:
   - **copy**: đọc PNG → `CF_DIB` 24 bit (mọi ứng dụng dán được; Windows tự sinh CF_BITMAP/CF_DIBV5) + định dạng đăng ký `"PNG"` (Office, trình duyệt, Zalo đọc trước), đóng lớp phủ, toast.
   - **send**: base64 → `{type:'screenshot-result', id, status:'sent', name, mime:'image/png', data}` cho đúng trang đã xin, đóng lớp phủ, đưa cửa sổ đó lên.
   - **save**: ẩn lớp phủ, hộp "Lưu thành"; huỷ hộp thì hiện lại lớp phủ (`window.shot.resume()`), lỗi thì `window.shot.fail(msg)`.
   Huỷ/xong/lỗi đều trả `screenshot-result` (`cancelled|copied|saved|error`) cho trang đã xin để nút mở khoá.

**Cầu nối với trang chat (web).** App báo khả năng `screenshot` trong `window.__ASSISTANT_CAPS`. Nút cắt ảnh (`packages/features/chat/src/lib/screenshot/screenshot-button.tsx`) khi chạy trong trợ lý có khả năng này
gửi `{type:'screenshot', id}` (`id` 1–64 ký tự `[A-Za-z0-9_-]`, `BridgeMessage::Screenshot`; nhận từ khung chat, cửa sổ công việc, khu web nhúng) và chờ `screenshot-result` đúng `id` (`screenshot-native.ts`):
`sent` → tệp PNG đi qua `onPick` = đường đính kèm/ảnh dán sẵn có của ô soạn; `error` → thông báo nhỏ; còn lại không làm gì. App cũ (chưa báo khả năng) hoặc trình duyệt → đường web bên dưới. Cần deploy web để nút trong trợ lý
dùng lớp phủ native; phím tắt/khay chạy được ngay khi trợ lý cập nhật.

**Web trong trình duyệt thường** (không có API chụp màn hình nào khác): vẫn `getDisplayMedia` nhưng gợi ý hộp chọn mở sẵn ở "Toàn màn hình" (`displaySurface: 'monitor'`, không gợi ý chính thẻ đang mở); có khung hình thì vào thẳng bước kéo chọn
vùng trên cả khung, **thả chuột là sang bước chú thích** (không còn bấm "Tiếp tục"; bấm một cái/Enter/Tiếp tục = lấy cả khung), rồi Gửi vào tin nhắn / Sao chép / Tải về như cũ.

**Kiểm thử**: `cargo test` (phím tắt, màn hình ảo nhiều DPI, CSS ↔ điểm ảnh, BMP/DIB/PNG/base64, lệnh trang, cài đặt, tin cầu nối), `cargo check --target x86_64-pc-windows-msvc --tests`, trang lớp phủ và ô Cài đặt chạy bằng jsdom
(`node desktop/assistant/ui/tools/screenshot-page.test.js`, khu Họp: `node desktop/assistant/ui/tools/meetings-page.test.js`), jest của `feature-chat` (`screenshot-*.spec.*`).
**Chưa thử trên Windows thật**: cảm giác kéo, tốc độ mở lớp phủ (dự kiến 0,3–0,8 giây, phần lớn là tạo WebView2), focus sau phím tắt, dán vào Zalo/Word, nhiều màn hình khác DPI, ứng dụng toàn màn hình/game (DirectX độc quyền có thể ra ảnh đen),
cửa sổ được bảo vệ (`SetWindowDisplayAffinity`) ra ô đen — đúng như Windows cho phép.

## 6. Mọi thông báo xử lý ngay trong trợ lý (khung xử lý chung)

Mục tiêu: trợ lý là một ERP desktop; bấm thông báo nào cũng xử lý được tại chỗ. KHÔNG viết lại nghiệp vụ: trợ lý mở ĐÚNG trang của web
(màn chi tiết/duyệt sẵn có) ở **chế độ nhúng**, trong WebView "trang xử lý" (WebView thứ ba của khung, trước đây chỉ dùng cho hồ sơ quy trình).

### 6a. Định tuyến (app, `desktop/assistant/src/route.rs`, có test)

Đường dẫn của thông báo đã được máy chủ chuẩn hoá (`notificationDeepLink`, `packages/contracts/realtime`). App chia ba:

| Đường dẫn | Nơi xử lý |
|---|---|
| `/dashboard#chat/<id>`, `/dashboard#chat/work/<id>` (cả chuông nhắc việc chat) | tab Chat nội bộ / Chat công việc, đúng đoạn |
| `/modules/procedure#workspace/<id>` (`/procedures/instances/<id>`) | trang riêng `/modules/procedure/desktop/xu-ly/<id>?embed=1` (5f) |
| `/modules/workspace…#projects/work-item/<id>`, `#my-work/work-item/<id>` | trang riêng `/modules/workspace/desktop/cong-viec/<id>?embed=1` (5k), mở được cả khi thông báo không mang dự án |
| mọi trang khác của phân hệ `/modules/<m>…`, lịch `/calendar…`, báo cáo `/reports…`, `/applications` | ĐÚNG trang đó + `desktop=1` trong truy vấn (trước `#`), ví dụ `/modules/hrm/approvals?request=<id>&desktop=1`, `/modules/correspondence?desktop=1#letters/<id>`, `/calendar?dispatch=<id>&at=<giờ>&desktop=1` (lịch điều xe), `/calendar?fleetRequest=<id>&desktop=1` (đăng ký xe), `/reports?r=<id>&desktop=1` (báo cáo tuỳ biến). Báo giá/hợp đồng/đơn hàng (`/modules/crm#…`), quyết định, phụ lục, biệt phái (`/modules/hrm/…`), hồ sơ quy trình nối tiếp (`/modules/procedure…`) cùng đường này |
| `/modules/shared/nas?share=<thư mục chia sẻ>&path=<đường dẫn>` (liên kết Kho NAS dán trong chat, công việc, thông báo) | **Explorer của cửa sổ "Tài liệu"** (6e): vào đúng thư mục chia sẻ + thư mục, bôi sáng tệp; máy chủ kiểm quyền. Dự phòng: trang web Kho NAS (`…&desktop=1`) trong cửa sổ riêng khi không dùng được Explorer hoặc khi liên kết có `web=1`. Liên kết dài hơn 1200 ký tự (`route::MAX_NAS_PAGE_PATH`; máy chủ `safeDesktopNext` 1500) mở bằng trình duyệt |
| `/meet/<mã>` (link họp, thông báo mời họp) | cửa sổ họp riêng của trợ lý (mục 5n), không trình duyệt |
| còn lại (`/login`, trang lạ, đường dẫn > 300 ký tự, có `//`, `\`, `..`) | trình duyệt như cũ |

- Bấm dòng ở tab Thông báo, bấm toast, và liên kết ERP mà trang chat/trang xử lý gửi qua `open-external` đều đi qua bảng này
  (`open-external` dùng `route_link`: liên kết công việc mở trang dự án đầy đủ `/modules/workspace?project=…&desktop=1#projects/work-item/…`,
  vì nút "Mở trong trang dự án" muốn thấy cả dự án). Liên kết ngoài ERP và trang ERP không nhúng được vẫn ra trình duyệt.
- Trang mở bằng phiên web như 5b (`next` = đường dẫn ở bảng trên). Máy chủ (`safeDesktopNext`) nhận thêm trang phân hệ/lịch/ứng dụng khi
  truy vấn có `desktop=1` (không `..`, không `//`, tối đa 300 ký tự); migration platform `0018` nới CHECK `next_path` tương ứng.
- Không mở được (xin phiên lỗi, quá 25 giây chưa `ready`, chưa có WebView2, chưa liên kết) → mở `browser_link` (bỏ `desktop=1`; hồ sơ quy
  trình về `/modules/procedure#workspace/<id>`) bằng trình duyệt như cũ.
- `case-done` của trang hồ sơ vẫn đánh dấu đã đọc mọi thông báo của hồ sơ đó; trang phân hệ khác không gửi `case-done` (đã đánh dấu đọc khi bấm).

### 6b. Chế độ nhúng của trang web (`desktop-embed.ts` ở shared-ui, `ModuleShellLight`)

- App gắn `data-ep-desktop="1"` lên `<html>` bằng script khởi tạo của WebView trang xử lý (chạy TRƯỚC script của trang), cho MỌI trang nạp
  trong WebView này. CSS của khung sáng ẩn thanh bên ngay từ lần vẽ đầu (không nháy). Mọi app phân hệ đều vẽ qua `ModuleShellLight`
  (kể cả HRM/Tài chính ở layout, `TenantShell` của lịch/ứng dụng), nên một chỗ là phủ hết.
- Khi JS xác nhận có dấu VÀ có `window.chrome.webview` (`useDesktopEmbed`): bỏ thanh bên, bỏ bậc "Trang chủ" ở breadcrumb, không gắn nút
  chat nổi, lời mời cài trợ lý, gợi ý mở app điện thoại; `NotificationProvider` không bắn toast và nối realtime với `client: 'desktop-chat'`
  (không tính là "đang mở web", mục 5c); gửi `ready` một lần; `session-expired` khi phiên hết (app xin phiên mới rồi nạp lại).
- Liên kết trong trang (`classifyEmbedLink`): trang phân hệ/lịch cùng gốc và `#…` ở lại khung (Next tự chuyển trang; app cho phép điều hướng
  tới `/modules/…`, `/calendar`, `/applications` trong WebView này — `route::page_navigation`); liên kết chat và trang ERP khác gửi
  `open-external` (app định tuyến theo 6a); tệp `/api` để WebView xem/tải như 5h.
- Mở bằng trình duyệt thường: không có dấu → trang như cũ (tham số `desktop=1` vô hại).

### 6c. Bảng phủ sóng thông báo

Nguồn: `packages/modules/notifications/src/lib/notification-catalog.ts` và nơi phát (đường dẫn sau chuẩn hoá). "Tự mở" = trang web tự mở đúng
bản ghi theo `?`/`#` như khi bấm chuông trên web.

| Loại thông báo (eventType) | Đường dẫn | Xử lý trong trợ lý | Màn web được dùng lại |
|---|---|---|---|
| `procedure.assignment.created`, `.subtask.assigned`, `.step.processed`, `.approval.not_required`, `.instance.completed/.relinked/.reversed/.reversal_failed`, `.sla.*`, `.mention.created` | `/modules/procedure#workspace/<id>` | Trang riêng hồ sơ (duyệt/từ chối/trả về/hoàn tất/trao đổi) | `ProcedureInstanceDrawer` (5h) |
| `procedure.instance.adjustment_requested` | `/modules/procedure?adjustFrom=<id>#workspace` | Trang Quy trình nhúng, tự mở form điều chỉnh | `ProcedureEngineScreen` |
| `workspace.work-item.*`, `workspace.work_item.reversed` | `/modules/workspace?project=…#projects/work-item/<id>` | Trang riêng chi tiết công việc | `QuickWorkItemDialog` inline (5k) |
| `workspace.calendar-event.scheduled/.reminder` | `/modules/workspace?project=…#projects/calendar/<id>` | Trang Dự án nhúng, tự mở lịch | `ProjectsView` |
| `workspace.project.completed/.status-changed` | `/modules/workspace?project=<id>#projects…` | Trang Dự án nhúng | `ProjectsView` |
| `workspace.standalone-task.*` | `/modules/workspace#tasks/<id>` | Trang Việc nhúng, tự mở việc | `StandaloneTasksView` |
| `workspace.mention.created`, `workspace.chat.message.created`, `workspace.chat.reminder.due` | `/dashboard#chat/work/<id>` | Tab Chat công việc đúng đoạn | trang `/desktop/chat` |
| `core.chat.reminder.due` | `/dashboard#chat/<id>` | Tab Chat nội bộ đúng đoạn (máy chủ bỏ `?message=`) | trang `/desktop/chat` |
| `connect.staff.notice` (khách tạo nhóm / nhờ thêm người `add_people_request` / nhắc hẹn chat với khách `reminder`, 29/12), `connect.message.sent`… | `/customers?conversation=<id>` | Tab Chat › Khách hàng đúng hội thoại (`chat::target_from_link`), không đổi Rust | trang `/desktop/chat` |
| `connect.partner.notice` (hội thoại mình là khách ở doanh nghiệp khác, 29/12) | `/dashboard#chat/khach/p~<mã-dn>~<id>` | Tab Chat › Khách hàng đúng hội thoại, không đổi Rust | trang `/desktop/chat` |
| `hrm.approval.requested`, `hrm.request.comment.*` (người duyệt) | `/modules/hrm/approvals?request=<id>[&comment=…]` | Trang Duyệt đơn nhúng, tự mở đơn | `ApprovalsScreen` → `ApprovalDetailModal` |
| `hrm.request.status-changed/.reversal_failed/.created-on-behalf/.revised/.reopened`, `hrm.request.comment.*` (người gửi) | `/modules/hrm/requests?request=<id>` | Trang Đơn từ nhúng, tự mở đơn | `RequestsScreen` |
| `hrm.request.adjustment_requested` | `/modules/hrm/requests?adjust=…` | Trang Đơn từ nhúng, mở form điều chỉnh | `RequestsScreen` |
| `hrm.secondment.updated` | `/modules/hrm/secondments?order=<id>` (hoặc `/modules/hrm/requests`) | Trang Biệt phái nhúng, tự mở lệnh | `SecondmentsScreen` |
| `hrm.payslip.published` | `/modules/hrm/profile?view=payslips&selected=<id>` (link cũ `/modules/hrm/payslips?selected=` chuyển hướng giữ tham số) | Trang Phiếu lương nhúng, tự mở phiếu | `PayslipsScreen` |
| `finance.approval.requested`, `finance.voucher.*` | `/modules/finance/{receipts,payments,transfers}/<id>` | Trang phiếu thu/chi/chuyển nhúng (duyệt/từ chối) | `VoucherDetailScreen` |
| `inventory.issue-request.created`, `.return-request.created`, `.document.pending-approval` | `/modules/inventory#stock/movements/<id>` | Trang Kho nhúng, tự mở phiếu | `StockDocumentDetail` |
| `inventory.stocktake.pending`, `inventory.stock.low`, `inventory.reservation.expiring` | `/modules/inventory#stock/…` | Trang Kho nhúng; tồn kho thấp (`#stock/<materialId>`) tự mở vật tư | `InventoryScreen` |
| `maintenance.occurrence.*`, `maintenance.dispatch.failed` | `/modules/maintenance#history/<id>` | Trang Bảo trì nhúng, tự mở phiếu | `OccurrenceDetail` |
| `correspondence.letter.*` | `/modules/correspondence#letters/<id>` | Trang Công văn nhúng, tự mở công văn | `LetterDrawer` |
| `crm.quote.*` | `/modules/crm#quotes/<id>` | Trang CRM nhúng, tự mở báo giá (duyệt) | `QuoteEditor` |
| `crm.tender-plan.*`, `crm.tender.deadline-*`, `crm.opportunity.stage-assigned` | `/modules/crm#opportunities/<id>` | Trang CRM nhúng | `OpportunitiesPage` |
| `crm.contract.*` | `/modules/crm#contracts/<id>` | Trang CRM nhúng | `ContractDetail` |
| `crm.delivery.*`, `crm.order.*` | `/modules/crm#orders/<id>` | Trang CRM nhúng | `OrderDetail` |
| `crm.receivable.*`, `crm.customer.credit-exceeded`, `crm.receipt.*`, `crm.receivable-adjustment.approved/.cancelled` | `/modules/crm#receivables/<id>[?receipt=…]` | Trang CRM nhúng | `CustomerLedger` |
| `crm.receivable-adjustment.approval-requested` | `/modules/crm#tasks/<id>` | Trang CRM nhúng, danh sách việc, tô và cuộn tới việc | `TasksPage` |
| `crm.activity.due-soon/.overdue` | `/modules/crm#activities/<id>` | Trang CRM nhúng | `ActivityPanel` |
| `social.mention/.reaction/.comment.created`, `social.post.published`, `social.wall.post.published`, `social.post.moderated` | `/modules/social/posts/<id>[/comments/<id>]` | Trang Mạng nội bộ nhúng, tự mở bài | `PostCard` |
| `social.group.*`, `social.report.created`, `social.post.pending` | `/modules/social/groups/<id>…`, `/modules/social/pending[?tab=reports&report=<id>]` | Trang Mạng nội bộ nhúng, tự mở đúng thẻ và báo cáo | `GroupDetailView`, `PendingView` |
| `core.calendar-event.*` | `/calendar?event=<id>[&at=…]` | Trang Lịch nhúng, tự mở lịch | `CalendarScreen` → `EventDetailPanel` |
| `core.calendar-fleet.dispatched`, `core.calendar-fleet.trip-notified` (được điều, đổi, thôi phụ trách, huỷ chuyến) | `/calendar?dispatch=<id>&at=<giờ bắt đầu>` | Trang Lịch nhúng, tab Điều xe tới tuần/tháng đó, mở hộp thoại của chuyến | `CalendarScreen` (điều xe) |
| `core.calendar-fleet.request-notified` (đăng ký xe mới → người duyệt; duyệt, từ chối, trả lại → người đăng ký) | `/calendar?fleetRequest=<id>` | Trang Lịch nhúng, mở đăng ký xe (người duyệt vào hộp duyệt) | `CalendarScreen` (đăng ký xe) |
| `core.mail.received` (thư mới trong hộp thư của người dùng; worker quét hộp thư người dùng Mail gần đây mà không đang mở Mail) | `/mail?account=<hộp thư>&uid=<thư>` | Trang Mail nhúng (`/mail` là ứng dụng lõi như Lịch, thêm vào `is_embeddable_path`, loại `mail` "Thư"), mở đúng hộp thư | `MailScreen` |
| (liên kết tới Khách hàng / SVN Connect: `connectStaffWebLink`, thông báo đẩy của web) | `/customers?conversation=<id>` | Trang Khách hàng nhúng (`/customers` là ứng dụng lõi, thêm vào `is_embeddable_path`, `isEmbeddablePage` của web và `safeDesktopNext`; loại `connect` "Khách hàng (Connect)"), mở đúng hội thoại | `CustomerInbox` |
| (liên kết tới Báo cáo tuỳ biến) | `/reports?r=<id>` | Trang Báo cáo nhúng, tự mở báo cáo | `ReportScreen` |
| `hrm.payslip.feedback.sent` (nhân viên trao đổi về phiếu lương → người giữ quyền trả lời, người phát hành phiếu) | `/modules/hrm/payroll?view=payslip-feedback&selected=<id>` | Trang Nhân sự nhúng, tự mở phiếu và phần trao đổi | `PayrollScreen` |
| `hrm.payslip.feedback.replied` (HR trả lời → nhân viên chủ phiếu) | `/modules/hrm/profile?view=payslips&selected=<id>` (từ `/hrm/payslips/<id>`) | Trang Phiếu lương nhúng, tự mở phiếu | `PayslipsScreen` |
| Duyệt hợp đồng bán, đơn bán theo Quy trình duyệt của Kinh doanh (nguồn `crm_contract_approval`, `crm_order_approval`; thông báo là loại `procedure.*` như mọi hồ sơ quy trình) | `/modules/procedure#workspace/<id>` | Trang riêng hồ sơ quy trình (duyệt/từ chối/trả về); thẻ nguồn của hồ sơ (`instance-source.tsx`) mô tả hợp đồng/đơn | `ProcedureInstanceDrawer` |
| `hrm.approval.part-done`, `finance.voucher.status-changed`, `procedure.step.acted` (KHÔNG tạo thông báo: chỉ gỡ thông báo "cần xử lý" của người đã làm xong phần mình/phiếu đã xử lý) | (không có) | Chuông gỡ mục thì máy chủ gửi `assistant.notice.removed`, trợ lý gỡ khỏi danh sách và kho cục bộ như 3b | (không có) |
| `platform.entitlement.changed` | `/applications` | Trang Ứng dụng nhúng | trang `/applications` |
| (đường dẫn `/account/security`, hiện không loại nào phát) | `/login` | **Trình duyệt** | đăng nhập không làm trong khung (phiên của trợ lý do app tự xin, mục 5b) |

Bài bị từ chối (`social.post.moderated`, từ chối) dẫn tới `/modules/social/pending?tab=rejected`; điều xe dẫn tới
`/calendar?dispatch=<id>&at=…` và đăng ký xe tới `/calendar?fleetRequest=<id>`, trang Lịch tự mở đúng lịch/đăng ký. Năm loại trước đây chỉ mở đúng trang (phiếu lương, tồn kho thấp, duyệt điều
chỉnh công nợ, báo cáo vi phạm, điều xe) đã được sửa phía web (nhánh `fix/thong-bao-mo-dung-ban-ghi`); app không phải đổi.

**Không loại nào phải mở web vì không nhúng được**, trừ đăng nhập. Lý do giữ `/login` ở trình duyệt: phiên web của khung do app tự xin bằng
khoá thiết bị (5b); trang đăng nhập trong khung bị luật điều hướng coi là "phiên hết" và app xin phiên mới.

### 6e. Liên kết Kho NAS mở VÀO Explorer của cửa sổ "Tài liệu" (app + web)

Kho NAS dán trong chat (thẻ liên kết do `features/chat` vẽ), thông báo, toast, trang công việc: bấm là vào đúng chỗ trong Explorer của app, không mở trang web.

1. Bấm liên kết (thẻ liên kết là `<a target=_blank>` trong trang chat nhúng) → `useDesktopLinkGuard` gửi `open-external` (đường dẫn tương đối) → `route::route_link` → `NoticeRoute::Page` → `open_page_window`.
2. `route::nas_target` giải mã: `share`, `path` (UTF-8, `+` là dấu cách như `URLSearchParams`), kiểm như web (`normalizeNasLinkPath`): không `..`/`.`, không `\`, ký tự điều khiển, U+FFFD; đoạn ≤ 255, đường dẫn ≤ 4000; sai thì không vào Explorer (rơi về trang web/trình duyệt như 6a).
3. App mở (hoặc đưa lên) cửa sổ Tài liệu (khoá `DOCUMENTS_PAGE`, nạp `ui/explorer.js`) rồi gửi `{type:'nas-open', share, path}` bằng `PostWebMessageAsJson` (`workwin::nas_open_message`). Cửa sổ vừa mở/đang nạp lại thì tin được giữ (`nas_pending`) đến khi Explorer báo `ready`.
4. Explorer (`explorer.js`, `onNasOpen`) gọi `GET /api/shared/v1/nas/link-preview?share&path` (máy chủ kiểm quyền): `ok` → vào `folderPath`, bôi sáng và cuộn tới tệp (thư mục lớn thì tải thêm tối đa 30 trang để tìm); `missing` → vào thư mục cha gần nhất còn tồn tại + báo "không còn ở vị trí cũ"; `no_access`/`disabled`/`unavailable` hoặc không có thư mục chia sẻ trong danh sách của người dùng → hộp "Không mở được liên kết Kho NAS" kèm câu của máy chủ và nút **Mở trang web Kho NAS** (liên kết gốc + `web=1`: app mở trang web nhúng thay vì quay lại Explorer). Máy chủ cũ chưa có `link-preview`: đoán theo đường dẫn (thư mục cha, bôi sáng mục cuối).
5. Xem trước/tải về dùng cơ chế tải của app (hộp "Lưu thành" của Windows); "Sao chép liên kết" ở thanh lệnh và menu chuột phải tạo lại đúng dạng liên kết (khớp `buildNasLink`).
6. Thẻ liên kết NAS trong chat của trợ lý là chính thành phần web `NasLinkCard` (cùng trang chat nhúng, gọi `link-preview` bằng phiên của người dùng) nên tự cập nhật theo web; chỉ việc bấm mở Explorer là phần app.

### 6f. Cái gì tự cập nhật theo web, cái gì cần bản trợ lý mới

Trợ lý nạp trang web nhúng từ chính ERP, nên phần web đổi khi deploy web; phần Rust và `desktop/assistant/ui/*` nằm trong bộ cài nên chỉ có sau khi cài bản trợ lý mới (CI dựng bản Windows khi đổi `desktop/assistant/**` trên nhánh dev/release; tự cập nhật 5e).

| Tự cập nhật khi deploy web (không cần cài lại trợ lý) | Chỉ có sau khi cài bản trợ lý mới (Rust / `ui` đóng gói) |
|---|---|
| Trang chat nhúng: thẻ liên kết NAS (`NasLinkCard`), menu chuột phải "Tải xuống" (cùng đường tải của nút "Tải về": hộp Lưu của Windows) | Bấm liên kết NAS mở VÀO Explorer (`route::nas_target`, tin `nas-open`, `explorer.js`); trước đó bản cũ chỉ mở trang web hoặc trình duyệt |
| Trang Lịch nhúng: tự mở `?dispatch=` / `?fleetRequest=`, hộp ngày có đơn chờ duyệt, Lịch mặc định tháng | Nhận `/reports…` là trang nhúng trong cửa sổ riêng (bản cũ mở Báo cáo bằng trình duyệt), loại "Báo cáo", "Tài liệu" ở bộ lọc thông báo |
| Trang Báo cáo `/reports`, Kho NAS web, mọi trang phân hệ nhúng (báo giá, hợp đồng, quyết định, phụ lục, hồ sơ quy trình nối tiếp) | Nút "Sao chép liên kết" trong Explorer, hộp thông báo lỗi liên kết NAS, nút dự phòng "Mở trang web Kho NAS" |
| Máy chủ: thông báo điều xe/đăng ký xe qua chuông → trợ lý (loại `notification`, toast khi `alert`), `presence.looking` (chỉ mở tab web nền vẫn báo), quản trị nhận tin mọi dự án, FCM chat công việc; danh sách cho phép đường dẫn thông báo (`notificationDeepLink`: thêm `/reports`, `/modules/shared`); `safeDesktopNext` nhận `/reports` | Trần 1200 ký tự cho liên kết NAS mở trong app (`MAX_NAS_PAGE_PATH`) |
| Báo cáo tuỳ biến, Báo giá (cột tuỳ biến, thứ tự cột, trường `x:`), Quy trình duyệt gộp của Kinh doanh (Trình duyệt/Thu hồi, tiến trình duyệt), Lịch biểu (Điều xe, đăng ký xe, duyệt, điều chỉnh, lịch sử, giờ mặc định 07:30-17:00), chip tệp đính kèm và hộp công việc thu gọn/mở rộng của chat, thông báo nhóm theo phạm vi, phụ lục hợp đồng, điều chỉnh chấm công, lương/quyết định chuẩn 1Office: là trang/thành phần web dùng chung (khu Lịch `/desktop/lich` dùng đúng `CalendarScreen`, khu Kinh doanh/Nhân sự là cả phân hệ nhúng, trang chat nhúng dùng `features/chat`) | **Khu Báo cáo** (`Tab::Reports`, `REPORTS_PAGE`, quyền `report.*`), icon `module.report`, `nav::MAX_KEYS` = 24 |
| Nhóm bật/tắt thông báo theo loại (ví dụ "Điều xe") ở trang Tùy chọn nhận thông báo (web, mở từ nút trong trợ lý) | Công tắc bật/tắt toast theo 3 mục Thông báo / Chat nội bộ / Chat công việc (đã có từ trước) |

Ghi chú: thông báo điều xe, đơn chờ duyệt đi qua chuông web nên vào mục **Thông báo** của trợ lý; tắt riêng "Điều xe" ở Tùy chọn nhận thông báo (web) thì chuông không tạo, trợ lý cũng không báo. Máy chủ gửi tin đến trợ lý cũ vẫn mở được (đường dẫn nhúng chung), chỉ khác nơi mở.

### 6d. Nhật ký chẩn đoán (máy Windows của người dùng)

Tệp `%LOCALAPPDATA%\SVN ERP Assistant\assistant.log` (xoay vòng ~1 MB, giữ một tệp `.1`). Mở nhanh: Win+R → `%LOCALAPPDATA%\SVN ERP Assistant`.
Không bao giờ ghi khoá thiết bị, mã đổi phiên, chữ ký của URL (mọi URL chỉ ghi gốc + đường dẫn, truy vấn thành `?…`: `chat::redact_url`).

- Xem/tải tệp (`platform/webview.rs`): quyết định điều hướng với địa chỉ tệp (`điều hướng (Chat): cho phép tệp …`), cửa sổ mới (`cửa sổ mới (Work):
  … → khung xem tệp trong trang / tải về trong trang / trình duyệt / chặn`), mỗi lượt tải (`tải tệp (Chat): <url> loại '<mime>', disposition
  '<inline|attachment>'`, rồi `→ đã chọn nơi lưu / người dùng huỷ hộp Lưu / lưu thẳng cùng thư mục của loạt`, `tải tệp xong` / `không thành công (mã)`),
  CẢNH BÁO khi một lượt tải đến từ URL xem trước: `từ khung XEM TRƯỚC … trình xem của WebView2 không hiện được` (loại PDF/ảnh, inline: lỗi trình
  xem) hoặc `từ URL xem trước … máy chủ trả loại/disposition` (lỗi phía máy chủ); `Trình xem PDF của WebView2 đang TẮT`; khung con (`iframe`) mở đâu và mã
  lỗi WebView2 khi không nạp được, phản hồi của kho tệp cho yêu cầu không phải ảnh (mã HTTP, loại nội dung, `Content-Disposition`,
  `X-Frame-Options`, có CORS hay không).
- Trang gửi một dòng vào nhật ký: `{type:'log', level:'info'|'warn', message}` (`logToHost` của shared-ui; app bỏ ký tự điều khiển, cắt 300 ký
  tự, che truy vấn của URL). Hộp xem trước ghi khi không tải được nội dung / không dựng được (chỉ ghi đuôi tệp, không ghi tên tệp).
- Kéo tài liệu: trang nguồn, các trang nhận, hoặc không có trang nhận.
- Cửa sổ: menu chuột phải chọn gì; mọi thao tác của bộ ba nút/Windows với khung: `khung: yêu cầu thu nhỏ / phóng to / khôi phục (đang
  <trạng thái>, vùng <cỡ> tại (<x>, <y>), vùng làm việc …)`, `khung: đã phóng to / đã khôi phục / đã thu nhỏ xuống thanh tác vụ / đã mở lại từ thanh tác vụ
  (vùng …, màn hình <tên>@<DPI>)` (cả khi do thanh tác vụ, Win+↑/↓), `khung: hiện (trước đó …)`, `khung: đóng, ẩn vào khay, app vẫn chạy`, `khung: sổ lần đầu tại …`,
  `khung: tự nới cho trang xử lý …`, `bấm biểu tượng nổi/khay: <việc>`, `bấm tab ở khung: tự thu nhỏ cửa sổ chi tiết …` (mục 5l), và thao tác của cửa sổ công việc/họp tương tự.

## 7. Ngôn ngữ thiết kế (trợ lý và các trang nhúng `/desktop/*`)

Một ngôn ngữ cho `ui/index.src.html` của app và các trang nhúng của web (trang chat, trang xử lý hồ sơ, chi tiết công việc, trang phân hệ ở chế
độ nhúng), cảm giác như Outlook/Teams/Slack bản desktop:

- **Luôn tông sáng** (không theo chế độ tối của Windows). Nền `#f6f7f9`, bề mặt `#ffffff`, đường kẻ `#eef0f3` / `#e1e4ea`, chữ `#18181b` /
  `#4b5563` / `#6b7280`, thương hiệu `#0167d9` (nền nhạt `#e8f1fd`), đỏ huy hiệu `#dc2626`. Font Be Vietnam Pro (nhúng, đủ dấu tiếng Việt),
  thân chữ 14px.
- **Thang**: khoảng cách 4/8/12/16/24px; cỡ chữ 11/12/13/14/16/18px; bo góc 6/8/12px; bóng nhẹ cho thẻ, bóng nổi cho hộp bật lên.
- **Khung cửa sổ**: thanh điều hướng trái 72 logic (biểu tượng 20px + nhãn 10,5px, mục đang chọn nền trắng + vạch xanh bên trái), thanh tiêu
  đề 44px (tên khu 14px/600, nút biểu tượng 32×32 bo 8px; bộ ba nút cửa sổ Thu nhỏ / Phóng to-Khôi phục / Đóng ở góc phải: nút tròn 28px nền xám
  nhạt `--ctl-bg`, icon 14px, rê thì đậm hơn, Đóng rê thì đỏ nhạt), không viền hệ thống (bóng + bo góc của DWM).
- **Biểu tượng**: MỘT bộ lucide, nét 1,75, 16–20px; mỗi loại thông báo một biểu tượng + màu nền nhạt riêng (Quy trình, Dự án & Công việc,
  Nhân sự, Tài chính, Kho, Bảo trì, Khách hàng, Công văn, Lịch, Mạng nội bộ, Chat). Không emoji.
- **Danh sách**: dòng kiểu hộp thư trong khối bo 12px, mật độ vừa (đệm 10×12px), chưa đọc = chữ đậm + vạch xanh trái + chấm xanh; nhóm theo
  ngày với nhãn dính đầu khi cuộn; tô vàng nhạt chữ khớp khi tìm.
- **Trạng thái**: rỗng / đang tải / lỗi luôn có hình tròn 56px với biểu tượng + một câu đậm + một câu giải thích + nút hành động (Thử lại,
  Mở bằng trình duyệt, Xoá bộ lọc).
- **Tương tác**: vòng focus 2px màu thương hiệu cách 2px trên mọi thứ bấm được; chú thích (`title`) cho mọi nút biểu tượng kèm phím tắt;
  hộp bật lên đóng khi bấm ra ngoài hoặc Esc; không dùng `<select>` gốc. Phím tắt: Ctrl+K/Ctrl+F tìm, Esc (xoá ô tìm → đóng hộp/cài đặt; KHÔNG
  thu/đóng cửa sổ), Alt+1…4 chọn khu, Ctrl+, cài đặt, Alt+← quay lại khi đang xử lý, ↑/↓ + Enter trong danh sách, nhấp đúp thanh tiêu đề =
  phóng to/khôi phục, Win+↑/↓ (Windows) phóng to/khôi phục/thu nhỏ, Alt+F4 đóng (ẩn vào khay). Bảng phím tắt nằm trong Cài đặt.
- **Chuyển động**: ngắn (120–220ms, chậm dần), không chớp: đổi khu thì phần thân hiện mờ dần; nới/thu khung khi mở trang xử lý theo mục 4c (phóng to/khôi phục do Windows làm); tôn trọng `prefers-reduced-motion` và cài đặt hiệu ứng của Windows.
- **Trang nhúng của web**: dùng cùng màu/thước ở các thanh của trang (ví dụ thanh mã hồ sơ của trang xử lý: 44px, nền trắng, nút quay lại nền
  xanh nhạt); trong trợ lý không lặp nút/tiêu đề mà thanh tiêu đề của app đã có; trang phân hệ ở chế độ nhúng bỏ thanh bên và nút nổi (mục 6b).

## Bảo mật và không ảnh hưởng hệ thống hiện có

- Mã thiết bị chỉ cho phép nhận thông báo của chính người dùng, không gọi được API nghiệp vụ nào khác.
- Token lưu băm SHA-256 ở server; gỡ máy là vô hiệu ngay và ngắt socket đang mở.
- Không sửa hành vi của web, mobile, Web Push, FCM đang chạy: mọi thứ của trợ lý là phòng, bảng, route riêng.
- Kết nối kiểu trợ lý không đi qua kiểm tra Origin của trình duyệt (không có Origin); xác thực chỉ bằng `deviceToken`.

## 5m. Cuộc gọi trong cửa sổ chat

Trang chat có gọi thoại/video (xem [internal-calls.md](internal-calls.md)). Cầu nối thêm một tin trang → app: `{type:'call', state:'incoming'|'active'|'idle', from?}`. `incoming`: có cuộc gọi đến
đang đổ chuông, app hiện khung chat lên để người dùng thấy hộp Nhận/Từ chối; `active`: đang trong cuộc gọi (kể cả đang vào phòng, cuộc mình gọi đi, họp trong khung chat); `idle`: không còn cuộc gọi.
App cấp **micro và camera** cho gốc ERP (các quyền khác của gốc lạ bị từ chối, mỗi lần cấp/từ chối có nhật ký) ở `platform/webview.rs`. Chia sẻ màn hình dùng `getDisplayMedia` của WebView2.

**Để thay Zalo PC (2026-12-17, nhánh `fix/tro-ly-goi-on-dinh`)**: cuộc gọi vẫn chạy NGAY TRONG trang `/desktop/chat` (không có cửa sổ cuộc gọi riêng, nên bấm Nhận không phải chờ tạo WebView hay
tải trang nào); app lo để trang đó luôn sống, luôn nghe được, nổi lên đúng lúc. Phần thuần (có test) ở `src/call.rs`, phần Windows ở `platform/tray_call.rs`:

- **Luôn có trang chat để nhận chuông**: trước đây WebView chat chỉ tạo khi người dùng mở khu chat lần đầu, nên bật máy xong (trợ lý tự chạy, nằm ở khay) mà chưa mở chat thì trợ lý
  KHÔNG BAO GIỜ đổ chuông (máy chủ chỉ biết trợ lý qua socket của trang chat, `desktop-chat-calls`). Nay app mở sẵn trang chat ở nền (khung không hiện) 3 giây sau khi chạy / vừa liên kết /
  vừa cài xong WebView2 (`call::CHAT_BOOT_DELAY`, `chat_boot_step`). Các khu tạo sẵn (mục 5l, `prewarm`) thì hoãn tới lần khung hiện đầu tiên (chỉ nghe chuông không tốn thêm RAM).
- **Trang chat không tải được** (mất mạng lúc bật máy, máy chủ lỗi): tự thử lại sau 10 s, 20 s, 40 s rồi mỗi phút (`call::retry_delay`), máy thức dậy/có mạng lại thì thử ngay; không còn
  phải chờ người dùng bấm "Thử lại".
- **Cuộc gọi đến**: khung hiện ở ĐÚNG trang chat (đang ở khu Thông báo/Lịch/phân hệ/Cài đặt thì đổi sang Chat nội bộ, vì hộp Nhận/Từ chối nằm trong trang chat; trước đây khung hiện nhưng
  vẫn ở khu cũ, người dùng không thấy nút Nhận), bỏ thu nhỏ/ẩn khay, và **nổi trên cùng** tới khi hết chuông (như cửa sổ chuông của Zalo; hết chuông về theo nút Ghim). App KHÔNG ép
  giành focus (không lặp lại `SetForegroundWindow` như khi mở cửa sổ công việc; Windows thường không cho app ở nền lấy focus, "nổi trên cùng" bảo đảm vẫn thấy): người đang gõ ở ứng dụng
  khác không bị Enter/Space "Nhận" nhầm (nút Nhận của trang tự nhận focus, xem app-notes mục "Cuộc gọi").
- **Đang đổ chuông / đang gọi**: nút Đóng (X, Alt+F4, bấm biểu tượng nổi) chỉ **thu nhỏ** xuống thanh tác vụ, không ẩn vào khay (ẩn hẳn thì tưởng đã cúp máy mà micro vẫn mở); xong cuộc gọi
  mà khung vẫn thu nhỏ thì tự ẩn vào khay như người dùng muốn. Trang chat giữ **mức bộ nhớ bình thường** kể cả khi khung ẩn (mức thấp làm WebView2 dọn bộ nhớ, hạ ưu tiên). Đang gọi thì
  **giữ máy không tự ngủ** (`SetThreadExecutionState(ES_CONTINUOUS|ES_SYSTEM_REQUIRED)`; màn hình vẫn tắt theo Windows; gập máy/nút nguồn vẫn ngủ).
- **Cờ trình duyệt WebView2** (`call::BROWSER_ARGS`, đặt cho MỌI WebView vì dùng chung thư mục dữ liệu): giữ cờ mặc định của wry (`msWebOOUI,msPdfOOUI,msSmartScreenProtection` và
  `--autoplay-policy=no-user-gesture-required`: chuông và tiếng người kia phát được cả khi trang vừa tải lại chưa có cú bấm nào), thêm `IntensiveWakeUpThrottling` (tắt),
  `--disable-background-timer-throttling`, `--disable-renderer-backgrounding`, `--disable-backgrounding-occluded-windows`: trang chat ẩn (khung ở khay/khu khác) vẫn chạy hẹn giờ đúng nhịp
  (socket realtime nối lại ngay, không bị dồn 1 lần/phút sau 5 phút ẩn), tiến trình không bị hạ ưu tiên (tiếng không rè khi máy bận). KHÔNG tắt `CalculateNativeWinOcclusion` (đánh
  dấu đã đọc theo `visibilityState` giữ như cũ). Đổi cờ = trình duyệt WebView2 của bản cũ (vừa tự cập nhật) có thể còn chạy với cờ khác → tạo khung lỗi `0x8007139F`: app chờ 0,7 s thử
  lại tối đa 4 lần (`call::env_mismatch`), không coi là thiếu WebView2.
- **Máy thức dậy / đổi mạng**: socket của trang chat sau khi máy ngủ thường "treo" tới ~45 giây (hết hạn ping) mới nối lại, trong lúc đó trợ lý không nhận chuông. App phát sự kiện
  `offline` rồi `online` vào trang chat (`call::WAKE_REALTIME_JS`: engine.io-client đóng kết nối treo ngay, socket.io nối lại sau 0-4 giây, trang nhặt cuộc gọi đang đổ chuông khi nối lại)
  và gửi tin `{type:'wake', reason:'resume'|'network'}` (trang bản mới có thể dùng). Chỉ khi trang RẢNH (đang đổ chuông/đang gọi mà ngắt socket thì máy chủ coi như rời cuộc gọi), cách
  nhau ≥ 10 giây (thức dậy) / ≥ 60 giây (đổi mạng).
- **Nhật ký** (mục 6d): `cuộc gọi: trang chat báo đang đổ chuông|đang gọi|rảnh`, `cuộc gọi đến: hiện khung ở trang chat, nổi trên cùng…`, `khung: đóng khi đang gọi → chỉ thu nhỏ`,
  `cuộc gọi: giữ máy không tự ngủ…`, `khung chat: mở sẵn trang chat ở nền…`, `khung chat: tự thử lại sau N giây`, `khung chat: máy vừa thức dậy → bảo trang chat nối lại realtime ngay`,
  `cấp micro|camera cho trang ERP`, `tạo khung: trình duyệt WebView2 cũ còn chạy với cờ khác, thử lại lần N`.
- **Chỉ kiểm được trên Windows thật** (`cargo test` chạy phần thuần; `cargo check --target x86_64-pc-windows-msvc` cho phần Windows): trang ẩn có thật sự không bị hãm (đo bằng nhật ký
  thời gian nối lại socket trong `/api/realtime/v1/calls/ringing`), khung nổi trên cùng khi đang dùng ứng dụng khác/toàn màn hình, thu nhỏ thay vì ẩn khi đang gọi, máy không ngủ khi gọi
  (`powercfg /requests` thấy `erp-assistant.exe` ở mục SYSTEM), thức dậy → nối lại < 5 giây, nâng cấp từ bản cũ không báo "thiếu WebView2".
- **Cần web/máy chủ** (không làm ở app, ghi ở `docs/desktop-assistant-app-notes.md` mục "Cuộc gọi"): thông báo "Cuộc gọi nhỡ" cho trợ lý, socket không bị máy chủ ngắt giữa cuộc gọi, nút
  Nhận không tự nhận focus, nối lại socket ngay khi có `online`/`wake`.


### 5e-2. Cập nhật nhanh (không chờ bộ nhớ đệm của máy chủ)

Máy chủ ERP giữ `latest.json` 10 phút nên bản mới vừa phát hành chưa tới máy ngay. App kiểm mỗi **2 phút** và đọc THÊM `latest.json` THẲNG từ GitHub Release
(`Api::latest_direct`, chỉ khi trỏ vào ERP thật `https://erp.svndts.com`); bản nào mới hơn thì dùng, và nếu của GitHub mới hơn thì tải bộ cài cũng từ GitHub
(`installer_direct`, SHA-256 kiểm theo đúng `latest.json` đã chọn). GitHub lỗi/chậm thì dùng của máy chủ như trước. Chỉ đổi ở app, không deploy.

### 2b. Gỡ thông báo khi việc đã xong (phía app)

Khi một đơn từ, hồ sơ/bước quy trình hoặc công việc đã xong, máy chủ gỡ các thông báo "cần xử lý" liên quan (mọi người nhận) và, với thiết bị trợ lý, xoá bản sao ở `desktop_notices` rồi phát socket event
`assistant.notice.removed` với dữ liệu `{ ids: string[], occurredAt }` (`ids` = đúng `Notice.id` đã giao, mục Thông báo). App (`realtime.rs` → `Event::NoticesRemoved`, `engine.rs`, `NoticeStore::remove`) gỡ các mục đó khỏi kho cục bộ
(đĩa + bộ nhớ): mục chưa đọc bị gỡ thì số chưa đọc và huy hiệu giảm, id không có thì bỏ qua, nhận lại thì không làm gì. Kiểm dạng: tối đa 200 id, mỗi id ≤ 64 ký tự. Giới hạn: app tắt hoặc mất mạng đúng lúc gỡ sẽ không biết,
mục cũ nằm trong kho cục bộ đến khi bị cuộn quá giới hạn 200 mục mỗi khu (chưa có bước đối chiếu lúc kết nối lại).

### 5p. Tự tải lại khi máy chủ có bản web mới

Cửa sổ chat của trợ lý (WebView2) mở cả ngày nên sau mỗi lần deploy vẫn chạy JS cũ cho tới khi thoát ra vào lại. Trang chat giờ tự tải lại:

- **Mã bản dựng**: `apps/web/next.config.js` tạo `BUILD_ID` một lần lúc cấu hình (ưu tiên env `BUILD_ID`/`GITHUB_SHA`/`SOURCE_COMMIT`, không có thì thời gian + ngẫu nhiên), dùng cho `generateBuildId` và `env.NEXT_PUBLIC_BUILD_ID`. Giá trị được thay thẳng vào mã lúc build (JS trình duyệt và route handler cùng một mã; đã kiểm bằng `next build --webpack` standalone, chạy `node server.js` với `BUILD_ID` khác vẫn trả mã lúc build).
- **`GET /api/web-build`** (`apps/web/src/app/api/web-build/route.ts`): công khai, `Cache-Control: no-store`, chỉ trả `{ "id": "..." }`. Không nằm trong matcher của `proxy.ts`; nginx cho qua `location /` về web.
- **Phía trình duyệt** (`packages/features/chat`, `use-web-build-reload.ts` + `web-build-reload.ts`, gắn bằng `ReloadOnNewBuild` trong `DesktopChat` và `ChatLauncher`): hỏi mã mỗi ~10 phút và khi cửa sổ hiện/lấy lại focus (cách nhau tối thiểu 1 phút). Mã khác mã nhúng VÀ người dùng đang rảnh thì `location.reload()`. Bận = có ô soạn (`textarea`, kể cả trả lời/sửa tin) đang có chữ, ô soạn có tệp đang tải lên hoặc chờ gửi (`holdReload`), đang trong/đang đổ chuông cuộc gọi. Bận thì hoãn và thử lại mỗi phút (không hỏi lại máy chủ). Tối đa một lần tải lại do hook mỗi 30 phút mỗi tab (`sessionStorage`; không dùng được kho này thì không tải lại). Lỗi mạng/HTTP bỏ qua êm; không hiện chữ gì. App module riêng (không có `NEXT_PUBLIC_BUILD_ID`) tự tắt.

### 5p. Chia khung trong một cửa sổ (`src/split.rs`)

Thanh điều hướng bên trái là menu phân hệ, phần bên phải là vùng hiển thị. Không mở thêm cửa sổ:
- **Kéo** icon một khu (trừ Thông báo) thả vào vùng hiển thị: thả mép trái / mép phải (30% mỗi bên) của một khung thì chia thêm khung ở phía đó,
  thả giữa thì thay khung đó. Trang thanh điều hướng giữ con trỏ suốt lúc kéo và gửi `{cmd:'splitDrag', tab, phase:'start'|'move'|'end'|'cancel', x, y}`
  (toạ độ màn hình vật lý); app ẩn tạm các trang từ xa, cho trang nội bộ phủ vùng hiển thị và vẽ vùng thả (`splitView.zones`, `splitView.drag`).
- **Bấm** icon: mở vào khung đang chọn (khu đã có khung thì chỉ chọn khung đó). Chọn Thông báo thì tạm hiện cả vùng, quay lại một khung thì các khung hiện lại.
- Mỗi khung có **dải tiêu đề riêng ngay trên khung đó** (cao 34px, do trang nội bộ vẽ theo `splitView.heads`; thanh tiêu đề cửa sổ giữ nguyên,
  không biến thành dải tab) gồm tên khu và nút đóng `{cmd:'splitClose', index}`. Còn một khung thì hết chia.
- **Không vỡ giao diện khi khung hẹp:** khung chat tối thiểu 360px (trang chat tự chuyển một cột), khung phân hệ tối thiểu 600px. Khung phân hệ
  hẹp hơn 960px thì app thu nhỏ trang (zoom WebView2, không dưới 85%) để trang vẫn thấy đủ bề ngang thiết kế; trang phân hệ được chèn CSS giới
  hạn hộp thoại / bảng chọn trong khung. Cửa sổ không đủ chỗ cho mọi khung thì tạm ẩn khung xa khung đang chọn nhất (dải tiêu đề báo "Ẩn N khung"),
  nới cửa sổ thì hiện lại.
- Nút **Bố cục**: một khung, hai khung bằng nhau, hai khung 1:2 / 2:1, ba khung (`{cmd:'splitPreset', preset}`); thiếu khung thì lấp bằng khu kế tiếp
  theo thứ tự thanh điều hướng.
- **Kéo thanh giữa** hai khung (dải 6px lộ nền cửa sổ, app bắt chuột ở cửa sổ cha) để đổi độ rộng; thả chuột thì lưu. Trang cũng có thể gửi
  `{cmd:'splitWeights', weights:[...], commit}`.
- Tối đa 3 khung. Chat nội bộ / chat công việc / Trợ lý AI dùng
  chung một trang chat nên chỉ một khung chat. Bố cục lưu ở cài đặt (`split: {panes, weights}`), mở lại trợ lý hiện như cũ.



## Khu Thư (Mail, đợt 2026-12-15)

Khu "Thư" của khung là ứng dụng lõi `/mail` của web (như khu Báo cáo, mẫu commit `95d962a6`): `Tab::Mail`, `chat::MAIL_PAGE` (`/mail?desktop=1&tabs=1`), `Remote::Mail`, WebView riêng, icon `module.mail`, nằm trong thanh trái, kéo ra thành cửa sổ riêng (`detach`).
- **Quyền hiển thị**: `ui/chat-inject.js` báo `mail` khi quản trị tenant hoặc có một quyền `mail.*` (`mail.settings` đã gồm `mail.use`), như trang web.
- **Thông báo thư mới** đi theo đường thông báo chung (`core.mail.received`, ghi rõ hộp thư ở nội dung): toast Windows hiện chủ đề và hộp thư; bấm toast mở đúng thư (`/mail?account=<hộp thư>&uid=<thư>&desktop=1` trong cửa sổ riêng; trang Mail tự mở thư và đúng hộp thư).
- **Huy hiệu**: icon khu Thư ở thanh trái hiện **số thông báo thư mới chưa đọc** (`Snapshot.mail_unread`, đếm `core.mail.received` còn chưa đọc trên máy; đọc trên web/điện thoại thì server báo đã đọc và số giảm theo). Đây KHÔNG phải tổng thư chưa đọc của hộp thư (trợ lý không có quyền gọi API Mail bằng khoá thiết bị). Số vẫn nằm trong bộ lọc loại "Thư" của mục Thông báo và trong huy hiệu biểu tượng nổi.
- **Toast thư mới**: tiêu đề "Thư mới từ <người gửi>" (hoặc "N thư mới" khi dồn), nội dung "<chủ đề> · <hộp thư>"; nhiều hộp thư thì mỗi hộp một thông báo riêng.
- **Công tắc "Thư mới (Mail)"** ở Cài đặt -> "Hiện thông báo Windows cho" (`Settings.mail_alerts`, IPC `setMailAlert`, mặc định bật): chỉ bỏ toast của thư MÁY NÀY (cài theo máy, như các công tắc toast khác); thông báo vẫn vào danh sách. Tắt cả mục "Thông báo" cũng tắt toast thư. Tắt thông báo Mail cho mọi nơi (chuông web, điện thoại, trợ lý) làm ở Cài đặt Mail -> Thông báo hoặc Cài đặt thông báo của ERP (nhóm Mail): lưu phía máy chủ theo người dùng, máy chủ không còn phát sự kiện (xem `docs/mail-tich-hop.md`).
- **Khi không có quyền/chưa cấu hình**: không có `mail.use` thì khu Thư ẩn và mục "Thư mới" ở khay mờ đi; công ty chưa cấu hình máy chủ Mail thì khu vẫn hiện và trang Mail báo ngắn "chưa cấu hình, liên hệ quản trị" (trợ lý không biết trạng thái cấu hình máy chủ để ẩn khu).
- **Thư mới nhanh**: mục "Thư mới" ở menu khay (bấm được khi đã liên kết và có quyền Mail) và ở menu chuột phải của khu Thư mở cửa sổ riêng `/mail?compose=new` với khung soạn thư sẵn.
- `nav::MAX_KEYS` 24 vẫn đủ (18 khu). Kiểm: `cargo test` (293 + 61), `cargo check --target x86_64-pc-windows-msvc --tests` sạch.


## Khu Khách hàng (ERP Connect, đợt 2026-12-22) — ĐÃ BỎ 2026-12-24

> **2026-12-24:** web bỏ trang riêng `/customers`; khách nằm ở tab con "Khách hàng" của tab **Chat** (khung chat web và `/desktop/chat` của trợ lý: bộ lọc Của tôi | Chờ nhận | Tất cả | Đã xong, Nhận / Xong / Mở lại, nút "⋯" với Tạo nhóm khách, Tin nhắn đã lưu, Mẫu trả lời nhanh, Liên kết từ chat, Cài đặt, Khuyến mãi). Trợ lý: `ui/chat-inject.js` luôn báo ẩn khu Khách hàng (`setCustomers(false)`, không hỏi `connect/capabilities`, không huy hiệu khu); liên kết `/customers[?conversation=<id>]` và `/dashboard#chat/khach[/<id>]` mở tab Chat đúng hội thoại (`chat::target_from_link`). Bản trợ lý CŨ vẫn nạp `/customers?desktop=1&tabs=1` ở khu: web chuyển hướng về `/desktop/chat?tab=internal&segment=customers&embed=1&khu=1` (kết nối realtime như tab web để không đổ chuông trùng). Tab "Chat nội bộ" của trợ lý đổi tên "Chat". Phần dưới là mô tả cũ, giữ để tra cứu.


Khu "Khách hàng" của khung là ứng dụng lõi `/customers` của web (màn `CustomerInbox` của `packages/features/connect`, cùng trang web và tab "Khách hàng" trong khung chat dùng), theo đúng mẫu khu Thư: `Tab::Customers` (khoá `customers`), `chat::CUSTOMERS_PAGE` (`/customers?desktop=1&tabs=1`), `Remote::Customers`, WebView riêng (`cust`), icon web `module.connect` (thêm vào `brand_icons::SLOTS`, `BRAND_SLOTS` của `chat-inject.js`, `BRAND_SLOT_OF` của giao diện), icon nét mặc định `headset` (lucide, cùng hình tai nghe với tab "Khách hàng" của web) khi chưa có icon thương hiệu. Nhãn "Khách hàng" (gọn: "Khách hàng"), đứng ngay sau Thư và trước Mạng nội bộ ở thứ tự mặc định (cài đặt cũ tự chèn đúng chỗ, `nav::resolve`); kéo icon ra thành cửa sổ riêng ("Khách hàng / Trao đổi với khách"); menu chuột phải: "Mở khách hàng", "Mở trên trình duyệt" (`/customers`).
- **Hiện khi nào**: `ui/chat-inject.js` hỏi `GET /api/platform/v1/connect/capabilities` (cùng nguồn với màn Khách hàng của web) và báo `{type:'customers', available}` với `available = enabled && (canView || canChat)`: công ty bật tính năng Connect VÀ người dùng xem được hộp thư khách (`connect.inbox.view`) hoặc chat với khách của mình (`connect.invite.manage`). Máy chủ trả 403/404 (không có quyền, máy chủ cũ chưa có API) thì ẩn; hết phiên (401), lỗi mạng/5xx giữ trạng thái cũ và hỏi lại sau 20 giây. Trang `/customers` vẫn tự chặn ở máy chủ.
- **Huy hiệu số**: icon khu ở thanh trái hiện **số hội thoại khách có tin chưa đọc** trong phạm vi người dùng thấy: `chat-inject.js` hỏi `GET /api/platform/v1/connect/unread` (`{unread}`, API máy chủ dành cho huy hiệu "Khách hàng") mỗi 30 giây khi có khu, khi cửa sổ được chọn lại, và ~1,5 giây sau mỗi lần trang chat báo số chưa đọc của chat đổi (tin khách của mình làm đổi số chat nội bộ); gửi app `{type:'customers-unread', count}` (chỉ khi số đổi). App giữ trong `Panel.customers_unread` (chỉ nhận từ trang chat), gửi giao diện `panel.customersUnread` (0 khi không có khu).
  **Không cộng vào huy hiệu biểu tượng nổi** (`badge_total` vẫn là Thông báo + Chat nội bộ + Trao đổi công việc): số chat nội bộ do trang chat báo ĐÃ gồm tin chưa đọc của khách của mình (hội thoại khách chen trong danh sách Tin nhắn), cộng thêm sẽ đếm trùng. Vì vậy một tin của khách mình phụ trách hiện ở cả huy hiệu Chat nội bộ lẫn Khách hàng (như web: chấm chat và tab Khách hàng); hội thoại Chờ nhận / Tất cả chỉ hiện ở Khách hàng.
- **Thông báo**: tin khách vẫn là thông báo trợ lý loại `chat` (realtime-api `draftsFromConnect`, mở `/dashboard#chat/khach/<id>` trong khung chat; từ 29/12 cả tin của đồng nghiệp trong NHÓM khách, như nhóm nội bộ). `chat::target_from_link` đọc `#chat/khach/<id>` như `#chat/<id>`; trang `/desktop/chat` hỏi nguồn khách (`ChatListSource.claims`) để mở cả hội thoại ở "Chờ nhận" hay nhóm nhờ "Thêm người" (chưa có trong danh sách). Liên kết `/customers?conversation=<id>` (thông báo đẩy của web) giờ mở trang Khách hàng nhúng đúng hội thoại thay vì trình duyệt.
- **Không toast trùng hội thoại khách đang xem**: trang chat báo `active` với `conversation` = mã hội thoại KHÁCH khi đang mở hội thoại khách (tab Khách hàng của khung chat hoặc khách chen trong danh sách Tin nhắn); app xử lý chung với chat nội bộ (`chat::reading_now` so với liên kết `/dashboard#chat/khach/<mã>` của `draftsFromConnect`, cùng đích với `#chat/<mã>`), hết phiên thì `chat_path` mở lại đúng hội thoại. Khu Khách hàng: trang `/customers` (prop `reportDesktopActive`, hook `useDesktopActiveConversation`) cũng báo `{type:'active', tab:'internal', conversation, visible}`; app chỉ nhận tin này từ `Remote::Customers` → `Command::CustomersActive` (riêng, không đè đoạn chat đang mở), cùng `Command::CustomersFocus` (khung hiện + được chọn + đang hiện khu Khách hàng, kể cả là một khung khi chia) → `chat::reading_customer` bỏ toast. Nạp lại khu sau khi đăng nhập lại mở `chat::customers_page(<mã>)` = `/customers?desktop=1&tabs=1&conversation=<mã>`.
- **Phía web**: trang `/customers` khi có dấu `data-ep-desktop` (app gắn) phủ kín khu (`customers-page.module.css`, không lề trang, không khoảng trống dưới); mở bằng trình duyệt không đổi. `/customers` thêm vào `isEmbeddablePage` (liên kết trong trang ở lại khung) và `safeDesktopNext` (phiên web của trợ lý được về trang này).
- Cần bản trợ lý mới (exe) cho khu và huy hiệu; trang web cần deploy để khu phủ kín và liên kết `/customers` mở trong trợ lý.
