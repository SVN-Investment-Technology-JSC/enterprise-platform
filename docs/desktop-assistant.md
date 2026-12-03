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

## 5. Chat ngay trong trợ lý (thay Zalo)

Mục tiêu: không mở trình duyệt vẫn chat nội bộ và chat công việc đầy đủ như web (gửi tin, ảnh, tệp, kéo thả tệp, dán ảnh, nhắc tên,
trả lời, ghim, nhắc việc, đã xem/chưa đọc…). Thông báo (chuông) giữ như cũ: xem trong trợ lý, bấm thì mở web đúng việc.

### 5a. Không viết lại chat: nhúng trang chat của web

- Web có trang riêng **`/desktop/chat`** (app `web`), chỉ có chat, không khung phân hệ, dùng lại đúng component chat của web
  (chat nội bộ của `feature-chat`, chat công việc như `/dashboard#chat/work/...`). Tham số: `?tab=internal|work`,
  `&conversation=<id>` (chat nội bộ) hoặc `&work=<entityId>` (chat công việc). Trang đổi được tab/đoạn chat mà không tải lại.
- Trang biết mình chạy trong trợ lý khi có `window.chrome.webview` (WebView2). Khi đó: KHÔNG xin quyền Notification, KHÔNG đăng ký
  service worker / Web Push, KHÔNG hiện thẻ mời cài trợ lý; liên kết ra ngoài chat (mở hồ sơ, công việc, trang ERP khác, URL ngoài)
  gửi cho app mở bằng trình duyệt mặc định thay vì điều hướng trong cửa sổ.
- Cầu nối trang → app: `window.chrome.webview.postMessage(obj)`:
  - `{type:'unread', internal:number, work:number}`: gửi khi số chưa đọc đổi (cùng nguồn số với web), và một lần khi trang sẵn sàng;
  - `{type:'active', tab:'internal'|'work', conversation?:string, work?:string, visible:boolean}`: đoạn chat đang mở và cửa sổ có
    đang hiện hay không (app dùng để không bắn toast trùng cho đúng đoạn đang đọc);
  - `{type:'open-external', url:string}`: url tuyệt đối http(s) hoặc đường dẫn tương đối của ERP; app mở bằng trình duyệt;
  - `{type:'session-expired'}`: phiên web hết hạn/không hợp lệ → app xin phiên mới (mục 5b) rồi tải lại trang;
  - `{type:'ready'}`.
- Cầu nối app → trang: `window.chrome.webview.addEventListener('message', e => e.data)` với `{type:'open', tab, conversation?, work?}`
  và `{type:'visibility', visible:boolean}`.

### 5b. Tự đăng nhập bằng khoá thiết bị (không nhập lại mật khẩu)

1. App: `POST /api/auth/v1/desktop/web-session` (Authorization: Bearer khoá thiết bị, body `{ next?: string }`) → `{ url }`, trong đó
   `url = /api/auth/v1/desktop/web-session/redeem?code=<mã dùng một lần>` (mã sống 60 giây, chỉ lưu băm). `next` chỉ nhận đường dẫn
   bắt đầu bằng `/desktop/chat` (mặc định `/desktop/chat`).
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

### 5d. App: bong bóng chat và cửa sổ chat

- **Bong bóng**: cửa sổ nhỏ tròn (~56px), không viền, nền trong suốt, luôn nằm trên, không có ô ở thanh tác vụ, kéo thả tự do trên
  màn hình, thả gần mép thì hít vào mép, nhớ vị trí (theo màn hình; màn hình đổi/độ phân giải đổi thì kéo về vùng nhìn thấy).
  Hiện logo SVN ERP và huy hiệu số tin chưa đọc (nội bộ + công việc, quá 99 thì `99+`; 0 thì ẩn huy hiệu). Bấm (không kéo) → mở/ẩn
  cửa sổ chat ngay cạnh bong bóng. Chuột phải → menu: Mở chat, Mở SVN ERP trên trình duyệt, Ẩn bong bóng, Cài đặt. Có cài đặt
  "Hiện bong bóng chat" (mặc định bật) trong cửa sổ trợ lý và menu khay.
- **Cửa sổ chat**: WebView2 tải `/desktop/chat` qua mục 5b, tạo NGAY khi app khởi động và ẩn (để số chưa đọc chạy realtime và
  mở tức thì); đóng = ẩn, không huỷ. Có nút "Mở SVN ERP trên trình duyệt". Hỗ trợ: kéo thả tệp từ Windows vào, dán ảnh, tải tệp
  về (hộp Lưu của Windows, mặc định thư mục Downloads), mở ảnh/tệp, mở liên kết ngoài bằng trình duyệt mặc định.
  Tắt menu chuột phải "Inspect", tắt phím F12 trong bản phát hành.
- **Toast chat**: bấm toast của tin chat (link `/dashboard#chat/<id>` hoặc `/dashboard#chat/work/<entityId>`) → mở cửa sổ chat
  đúng đoạn đó (`{type:'open'}`), KHÔNG mở trình duyệt. Thông báo chuông giữ hành vi cũ (mở web).
- **Không bắn toast** cho tin thuộc đoạn chat đang mở trong cửa sổ chat khi cửa sổ đang hiện và đang được chọn (focus).
- Cửa sổ danh sách 3 mục: tab "Chat nội bộ" và "Chat công việc" có nút "Mở chat"; bấm một dòng chat → mở cửa sổ chat đúng đoạn.

### 5e. Tự cập nhật

- Job Release đưa thêm `latest.json` `{ version, sha256, size, publishedAt }` cạnh `erp-assistant.exe`.
- `GET /api/auth/v1/desktop/latest` (không cần đăng nhập) → `latest.json` đó (server lấy từ nơi phát hành, giữ 10 phút; chưa có → 503).
- App kiểm lúc khởi động (sau 1 phút) và mỗi 6 giờ; bản mới hơn (semver) → tải `GET /api/auth/v1/desktop/installer` (không mã), kiểm
  `sha256`, ghi tệp tạm cạnh bản cài, chạy `--install --silent --update` rồi thoát; bản mới tự chạy lại, giữ khoá, cài đặt, danh sách,
  vị trí bong bóng. Sai `sha256` → bỏ, thử lại lần sau. Không tự cập nhật khi người dùng đang gõ trong chat (chờ tới khi rảnh 2 phút).

### 5f. Xử lý hồ sơ quy trình ngay trong khung trợ lý

- Web có trang **`/modules/procedure/desktop/xu-ly/<instanceId>`** (thuộc app `procedure-web` của module Quy trình, basePath `/modules/procedure`; app Portal `web` không được phụ thuộc package module): chỉ xử lý MỘT hồ sơ, dùng lại đúng khung xử lý hồ sơ của web
  (`ProcedureInstanceDrawer` → `WorkspaceBoard` + case-layout-a, biến thể trang): duyệt, từ chối, trả về, hoàn tất, trao đổi, xem và
  tải tệp đính kèm, xem trước như web. Quyền theo phiên web hiện có (máy chủ kiểm), không đổi logic xác thực.
- `?embed=1` (app luôn dùng): chỉ còn thanh "Quay lại" gọn và mã hồ sơ, không tiêu đề thừa. Co giãn theo bề ngang thật của cửa sổ.
- Hồ sơ không còn ở bước của người dùng (đã xử lý xong phần mình, người khác đã xử lý, chưa tới lượt, hồ sơ đã kết thúc): hiện câu báo
  thân thiện trên đầu, vẫn xem được nội dung. Không mở được (404/403): "Không mở được hồ sơ này…", không trắng trang.
- Cầu nối trang → app (cùng cách 5a): `{type:'ready'}` khi hồ sơ đã mở hoặc đã báo lỗi (một lần);
  `{type:'case-done', instanceId, action}` sau khi người dùng xử lý xong một lượt (`approve`, `reject`, `return`, `complete`, `cancel`,
  hoặc `delete` khi xoá hồ sơ): app quay về danh sách và đánh dấu thông báo đã xử lý; `{type:'back'}` khi bấm "Quay lại";
  `{type:'open-external', url}` cho mọi liên kết ra ngoài (liên kết chat được đưa dạng `/dashboard#chat/<id>` hoặc
  `/dashboard#chat/work/<id>` để app mở cửa sổ chat); `{type:'session-expired'}` như 5a (kể cả `?expired=1`).
- App xin phiên web cho trang này qua 5b với `next=/modules/procedure/desktop/xu-ly/<instanceId>?embed=1` (máy chủ phải nhận tiền tố này cho `next`).
- Mở bằng trình duyệt thường vẫn dùng được để thử: "Quay lại" là quay lại trang trước (không có thì về `/dashboard`).

## Bảo mật và không ảnh hưởng hệ thống hiện có

- Mã thiết bị chỉ cho phép nhận thông báo của chính người dùng, không gọi được API nghiệp vụ nào khác.
- Token lưu băm SHA-256 ở server; gỡ máy là vô hiệu ngay và ngắt socket đang mở.
- Không sửa hành vi của web, mobile, Web Push, FCM đang chạy: mọi thứ của trợ lý là phòng, bảng, route riêng.
- Kết nối kiểu trợ lý không đi qua kiểm tra Origin của trình duyệt (không có Origin); xác thực chỉ bằng `deviceToken`.
