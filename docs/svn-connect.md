# SVN Connect: kênh chat với khách hàng

SVN Connect cho doanh nghiệp (tenant) trao đổi với khách hàng, đối tác bằng chat 1-1 và nhóm, có tệp/ảnh, phân công, trạng thái, nhãn, ghi chú nội bộ. Khách vào bằng
**link hoặc QR** (không cần tài khoản, không cần cài app); xác minh số điện thoại bằng OTP Zalo là TUỲ CHỌN. Tài liệu thiết kế gốc: `svn-connect-khao-sat-de-xuat.md`
(mục 9 và 10). Ma trận ngang bằng với chat nội bộ: `docs/svn-connect-parity.md`.

Trạng thái đợt này: nhánh `feat/svn-connect`, CHƯA push, CHƯA áp migration, CHƯA deploy. Mục "Còn dở và chưa kiểm" cuối tài liệu liệt kê rõ.

## 1. Các quyết định (chủ dự án giao tự quyết) và lý do

| Quyết định | Lý do |
|---|---|
| Dữ liệu chat ở `connect_schema` trong DB từng tenant, migration thuộc `tenant/core` (0061-0064) | Như chat nội bộ: chạy cho mọi tenant không cần bật phân hệ; tính năng bật theo công ty bằng `feature.connect` (mặc định TẮT). Không đụng `chat_schema`, `core_schema.users`, CRM |
| Khách KHÔNG là `core_schema.users`; thành viên hội thoại là `(participant_type, participant_id)` không khoá ngoại cứng | Khách không vào danh bạ/presence/hạn mức nhân viên; nhân viên và khách đều là UUID nên không đụng nhau |
| Hai loại thẻ khách: **danh tính** (`cid1`, cookie `ep_connect_id`) và **theo tenant** (`cx1`, cookie `ep_connect`), HMAC-SHA256, khoá riêng, KHÔNG phải JWT RS256 của nhân viên | Mọi guard nhân viên chỉ nhận JWT RS256 nên không thể nhầm principal (có test duyệt TOÀN BỘ route của `api`). Thẻ danh tính không đọc được chat; thẻ tenant gắn tenant + tài khoản + phiên, kiểm phiên trong DB tenant ở mỗi request |
| Danh tính xuyên doanh nghiệp (`connect_identities`, `connect_identity_tenants`) ở DB nền tảng, định danh = SỐ ĐIỆN THOẠI ĐÃ XÁC MINH | Chỉ mục định tuyến duy nhất xuyên tenant; không chứa hội thoại/hồ sơ. Mỗi tenant vẫn có `customer_accounts` RIÊNG (tên, trạng thái chặn); tenant A không bao giờ biết khách có ở B |
| Luồng MẶC ĐỊNH là link/QR → tên → "Bắt đầu" → chat ngay (khách vãng lai `guest`, không danh tính, phiên dài 90 ngày cấu hình ở Super admin) | Chủ dự án: không email, không bắt OTP; khách có hay không có Zalo đi chung một luồng |
| OTP chỉ qua Zalo (ZNS), tuỳ chọn, ẩn khi OA chưa cấu hình. KHÔNG SMS, KHÔNG email | Chủ dự án chốt (bỏ email dự phòng) |
| Sang máy khác: ghép bằng QR/mã ngắn (như Zalo Web), duyệt trên máy cũ, hạn 2 phút, một lần, có audit; hoặc nhân viên cấp link cá nhân mới | Không cần email/điện thoại |
| Cổng khách dùng **subdomain `connect.svndts.com`**, phục vụ bởi CHÍNH `apps/web` qua `proxy.ts` (không thêm deployable) | Ít hạ tầng nhất; cách ly cookie theo host (cookie không đặt `Domain`); host khách chỉ phục vụ `/connect-portal/*`, `/api/connect/*`, `/realtime/*`; host ERP trả 404 với `/connect-portal/*`. Có CSP chặt, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer` |
| Customer Inbox là trang `/customers` (ứng dụng lõi "Khách hàng"), KHÔNG chèn tab vào `chat-panel.tsx` | `chat-panel`/`chat-context` là lõi 28.000 dòng đang chạy; chèn tab Connect có rủi ro hành vi cũ. Tab trong khung chat là việc tiếp theo (xem mục 9) |
| Giao diện khách và nhân viên dùng chung `ConnectThread` qua `ConnectBackend` (adapter) | Một bộ thành phần cho hai phía; API mirror chat nội bộ để mobile tái dùng. Chưa tái dùng `MessageBubble`/`Composer` của `feature-chat` (còn gắn `ChatProvider`/danh bạ nhân viên) |
| DTO hội thoại/tin của Connect dùng lại hình dạng `ChatConversationView`/`ChatMessageView` (`contracts-chat`) | Mobile/giao diện tái dùng; id người gửi là `participantId` |
| Giới hạn tốc độ OTP/khách vãng lai qua Valkey (`VALKEY_URL`), có bản bộ nhớ khi thiếu (ghi cảnh báo) | Dùng chung mọi replica |
| Mã mời, refresh token, mã OTP chỉ lưu BĂM/HMAC; bí mật Zalo OA mã hoá AES-256-GCM bằng `CONNECT_SECRET_KEY` (HKDF, AAD theo trường), ghi-chỉ, không log | Theo mẫu `MAIL_SECRET_KEY` |
| Mã nhân viên (UUID mờ) xuất hiện ở `senderId`/`people.id` trong DTO của khách | Cần cho DTO tương thích chat nội bộ; không lộ phân công/trạng thái/nhãn/ghi chú (có test hợp đồng) |

## 2. Kiến trúc

```
Khách (PWA, connect.svndts.com)                   Nhân viên (ERP web, /customers)
  cookie ep_connect / ep_connect_id                 cookie ep_access (JWT RS256)
        │  /api/connect/v1/...                            │  /api/platform/v1/connect/...
        ▼                                                 ▼
   gateway nginx ──► api: PlatformConnectModule ◄── cùng hạ tầng: kho tệp, outbox, realtime
        │                 │  connect_schema (DB tenant)
        │                 │  connect_platform_schema (DB nền tảng: OA, OTP, danh tính, ghép thiết bị)
        │                 └─ outbox connect.* ──► worker ──► RabbitMQ ──► realtime-api / notification-worker
        └─ /realtime/socket.io ──► realtime-api (socket loại "customer": CHỈ phòng riêng của khách)
```

- Module: `packages/platform/connect` (gắn vào `apps/api`), hợp đồng `packages/contracts/connect`, giao diện `packages/features/connect`.
- Realtime: socket khách chỉ vào `connect:customer:<tenant>:<khách>`; không vào `tenant:<id>`, không presence, không phòng nhân viên. Nhân viên THẤY ĐƯỢC hội thoại nhận tín hiệu
  `connect.staff.changed` (kèm `conversationId`, `preview` của tin mới, `preview.mentionsMe` tính cả `@all`) qua phòng riêng từng người; không tính được người thấy thì bản không
  mã qua phòng tenant. Người ĐƯỢC BÁO tin (cùng luật thông báo đẩy) có thêm `alert: 'message' | 'call'`: web báo cả tin ở "Chờ nhận" (Hộp thư chung) và cuộc gọi nhỡ. "Đang nhập" của khách: `connect.typing` qua đường nội bộ `GET /api/platform/internal/v1/connect/typing/...` (api kiểm thành viên).
- Thông báo nhân viên: `connect.message.sent`, `connect.conversation.assigned`, `connect.customer.registered` trong catalog (module `chat`, nhóm "Khách hàng"), deep link `/connect/<id>` → `/customers?conversation=<id>`.
  Tin nhân viên gửi cho khách không tạo chuông. Thông báo đẩy/trợ lý/toast (29/12): tin và cuộc gọi nhỡ của khách; trong NHÓM khách cả tin của đồng nghiệp (như nhóm nội bộ),
  chỉ thành viên đang trong nhóm; tắt thông báo thì chỉ gói đổi số (trừ khi được @nhắc, kể cả `@all`); đọc ở máy này thì gói `chat.read` (`ep-chat-x:connect:<id>`) gỡ ở điện thoại.

## 3. Luồng

1. **Mời** (nhân viên có `connect.invite.manage`): link cá nhân gắn tài khoản (tên/số biết trước, tên điền sẵn; GẮN THIẾT BỊ ĐẦU TIÊN: mở lại trên chính máy đó được, máy khác bị từ chối 409 và phải ghép QR hoặc nhân viên "Gửi lại link" thu hồi link cũ; hạn theo cài đặt "Hạn link mời" của công ty (mặc định KHÔNG hết hạn; 48 giờ / 7 ngày / 30 ngày; `GET|PUT settings` trường `inviteExpiryHours`: null | 48 | 168 | 720, cột `invite_link_hours` 0 = không hết hạn; migration core 0083) hoặc `expiresInHours` (tối đa 90 ngày); nhân viên thấy "Link: chưa dùng / đã dùng trên <thiết bị>"), link/QR chung của công ty (tạo hội thoại MỚI vào hộp thư chung chưa phân công), link nhóm.
   Mã gốc chỉ trả một lần; DB chỉ giữ băm; thu hồi/hết hạn/số lần dùng. Link: `<CONNECT_PORTAL_ORIGIN>/<mã-dn>/moi/<mã>` và `/<mã-dn>/nhom/<mã>`.
2. **Vãng lai**: mở link → tên → `POST /api/connect/v1/guest/start` → thẻ tenant (`cx1`) + hội thoại riêng. Giới hạn tốc độ theo IP (Super admin), captcha Turnstile nếu cấu hình.
3. **Xác minh số (tuỳ chọn, khi OA đã cấu hình)**: nâng cấp (`upgrade/request|verify`) giữ nguyên tài khoản và lịch sử, gắn vào danh tính; hoặc đăng nhập (`auth/otp/request|verify`) trên máy mới.
   Số đã có danh tính ở doanh nghiệp này thì từ chối gộp (không gộp hai tài khoản cùng doanh nghiệp). Phản hồi "xin mã" luôn giống nhau (chống dò).
4. **Nhiều doanh nghiệp**: danh tính liệt kê doanh nghiệp (`identity/tenants`, kèm số chưa đọc chỉ cho chính người đó), đổi thẻ theo tenant không cần OTP (`identity/tenants/:mã/token`),
   lời mời của doanh nghiệp mới → hỏi xác nhận "Tham gia <tên>?" (`pendingInvitation` rồi `identity/join`), tạo tài khoản MỚI ở đó, không sao chép gì. Doanh nghiệp chặn khách chỉ ảnh hưởng ở doanh nghiệp đó.
   Đăng xuất danh tính thu hồi mọi thẻ tenant con. Web giữ MỘT doanh nghiệp trong cookie; "ví" nhiều thẻ trên một máy là việc của app (mobile giữ nhiều thẻ Bearer).
5. **Ghép thiết bị**: máy mới `pairing/start` (QR + mã 8 ký tự), máy cũ `pairing/:mã` xem tên máy, địa chỉ đã che và thời điểm rồi `approve|deny` (người duyệt PHẢI GÕ LẠI mã ngắn, màn duyệt không tự điền mã từ link/QR; chỉ duyệt máy của chính mình), máy mới `pairing/claim` nhận phiên của ĐÚNG tài khoản (một lần, hạn 2 phút, audit).
6. **Đổi số / xoá danh tính** (`identity/phone/*`, `identity/delete/*`, cần OTP): tài khoản ở các doanh nghiệp chuyển `left`, dữ liệu hội thoại của doanh nghiệp được giữ.

## 4. API (hợp đồng cho web và mobile)

Mọi route khách: cookie (kèm `x-connect-csrf` cho request ghi) hoặc `Authorization: Bearer <thẻ>`; app gửi `x-connect-client: mobile` để nhận `accessToken`/`refreshToken` trong thân phản hồi.
Lỗi `{ statusCode, code, message }` (tiếng Việt). Không route nào nhận `tenant_id`.

### 4.1. Khách, công khai và đăng nhập (`/api/connect/v1`)

| Route | Mô tả |
|---|---|
| `GET portal/:mãDN?invitation=` | Tên doanh nghiệp, kênh xác minh có không (`channels.zalo`), lời mời hợp lệ (`kind`, `label`, `inviteeName`), `captchaSiteKey` |
| `POST guest/start` `{tenantCode, invitationCode, displayName?}` | Vào nhanh không OTP → `CustomerSessionResponse` |
| `POST auth/otp/request` `{phone, tenantCode?, invitationCode?}` / `POST auth/otp/verify` `{requestId, code, displayName?}` | OTP Zalo → `IdentitySessionResponse` (danh sách doanh nghiệp, `pendingInvitation`, `session` nếu vừa vào) |
| `POST auth/refresh`, `POST auth/logout` | Làm mới/đăng xuất thẻ THEO TENANT |
| `POST upgrade/request` `{phone}` / `POST upgrade/verify` `{requestId, code}` | Vãng lai → đã xác minh (thẻ tenant) |
| `POST pairing/start`, `POST pairing/claim`, `GET pairing/:mã`, `POST pairing/:mã/approve\|deny` | Ghép thiết bị |
| `POST identity/refresh`, `GET identity/tenants`, `POST identity/tenants/:mã/token`, `POST identity/join`, `GET identity/sessions`, `POST identity/logout` | Danh tính (thẻ `cid1`) |
| `POST identity/phone/request\|verify`, `POST identity/delete/request\|verify` | Đổi số / xoá danh tính |
| `GET me`, `PATCH me`, `GET sessions`, `DELETE sessions/:id`, `POST devices`, `POST devices/remove` | Hồ sơ, phiên, thiết bị nhận đẩy (web push / FCM) theo tenant |

### 4.2. Chat khách (`/api/connect/v1/chat`, thẻ tenant) và chat nhân viên (`/api/platform/v1/connect/chat`)

Hai phía MIRROR chat nội bộ (`/api/platform/v1/chat`) cùng hậu tố; DTO là `ChatConversationView`/`ChatMessageView` mở rộng (`people`, `senderType`, `senderName`, `seq`).

`GET conversations` · `GET conversations/:id` · `PATCH conversations/:id` (muted, mutedUntil, pinned, markedUnread, hidden) · `GET conversations/:id/messages?before=&limit=` (kèm `people`, `members`, `pins`) ·
`GET conversations/:id/messages/search?q=&before=` · `POST conversations/:id/messages` (`body`, `replyToId`, `replyToAttachmentId` (trả lời đúng một ảnh/tệp của tin `replyToId`, sai tin thì 400), `mentions`, `attachmentIds`, `clientId`) · `POST conversations/:id/read` · `POST conversations/:id/clear` · `POST conversations/:id/delete` ·
`POST conversations/read-all` · `GET unread` (khách) · `PATCH messages/:id` (sửa ≤ 15 phút) · `DELETE messages/:id` (thu hồi) · `PUT messages/:id/reaction` · `PUT|DELETE messages/:id/pin` (≤ 5) ·
`POST messages/:id/forward` (chỉ giữa hội thoại Connect của chính người đó) · `POST attachments/uploads` → PUT URL ký → `POST attachments/:id/complete` · `GET attachments/:id/url`.
Khách: `POST conversations/:id/leave` (chỉ nhóm).

### 4.3. Nhân viên, riêng của hộp thư khách (`/api/platform/v1/connect`, quyền `connect.*`)

`GET capabilities` · `GET unread` · `GET chat/conversations?tab=mine|waiting|all|done&status=open|pending|resolved|active&assignee=me|unassigned|<id>&kind=&label=&q=&unread=&before=&limit=` (trả `StaffConversation` + `unreadTotal`) ·
`GET inbox/counts` (`{mine, waiting}`) · `PUT conversations/:id/assignee` ("Nhận" = gán cho chính mình) ·
`PUT conversations/:id/status` (open|pending|resolved; người quản lý hộp thư HOẶC chính người phụ trách) · `GET company-link`, `POST company-link/rotate` (QR công ty, chỉ quản trị) · `PUT conversations/:id/labels` · `GET|POST conversations/:id/notes` (ghi chú nội bộ, KHÔNG BAO GIỜ trả cho khách) · `GET conversations/:id/assignments` ·
`GET|POST labels`, `DELETE labels/:id` · `GET customers`, `PUT customers/:id/status` (chặn/bỏ chặn) · `POST groups`, `PATCH groups/:id` · `GET|POST invitations`, `DELETE invitations/:id`.

#### 4.3.1. Chủ động liên hệ khách (mỗi thao tác MỘT lời gọi; cả web và mobile dùng chung)

| Việc | Gọi | Ghi chú |
|---|---|---|
| Tạo khách TRƯỚC khi khách vào | `POST customers` `{displayName, phone?, firstMessage?, assignedUserId?, groupIds?, expiresInHours?}` → `{customer, conversationId, code, path, messageSent}` | Khách ở trạng thái "chờ tham gia" (`pending`), có hội thoại riêng, link cá nhân `/<mã-dn>/moi/<mã>` (mã gốc chỉ trả một lần). Người tạo là người phụ trách. Cần `connect.invite.manage` |
| "Mời khách nhanh" (khung chat) | `POST customers/quick-invite` `{phone?, displayName?}` → `{outcome: created\|relinked\|existing, conversationId, conversation, path, zalo: sent\|off\|failed}` | Cần SĐT hoặc tên. Khách "chờ tham gia" do người mời phụ trách + link 1 lần (`path`). SĐT đã là khách: trong phạm vi và chưa vào → link mới (`relinked`, link cũ hết hiệu lực); đã vào → `existing` (mở chat); chưa ai phụ trách → người mời nhận; ngoài phạm vi → 409. Zalo OA đã cấu hình mẫu lời mời → tự gửi ZNS (`zalo: sent`), không thì `off` và giao diện đưa link/QR (cùng một giao diện). Mời chỉ bằng SĐT: tên tạm là số, khách tự nhập tên lúc vào. Cần `connect.invite.manage` |
| Khách của tôi trong danh sách chat nội bộ | `GET chat-list` → `{items: StaffConversation[], unreadTotal}` | Hội thoại riêng với khách mình phụ trách, 1-1 riêng của mình, hội thoại mình là thành viên; mọi trạng thái; tối đa `CONNECT_CHAT_LIST_LIMIT`. Cần `connect.inbox.view` hoặc `connect.invite.manage` |
| "Nhắn tin" / "Nhắn riêng" | `POST customers/:id/conversation` → `StaffConversation` | Mở hoặc tạo hội thoại 1-1 (xem 4.3.2 về khách ngoài phạm vi) |
| "Gửi lại link" | `POST customers/:id/link` → `{code, path}` | Thu hồi link cũ, cấp link mới gắn đúng tài khoản. Khách đã xác minh số thì từ chối (409) |
| Danh bạ khách | `GET customers?q=` → `StaffCustomer[]` (có `pending`, `reach`, `shareLevel`, `ownerName`, `canShare`) | Đã lọc theo phạm vi (4.3.2) |
| Thêm vào nhóm / tạo nhóm từ danh bạ | `PATCH groups/:id {addCustomerIds}` · `POST groups {title, customerIds, staffUserIds}` | Server chỉ nhận khách trong phạm vi của người gọi |
| Gọi thoại / video | Nút ở đầu hội thoại riêng → cửa sổ cuộc gọi (`/call?start=<id>&connect=1`), socket `connect.call.invite` hoặc `POST /api/realtime/v1/calls/connect` | Xem 4.3.7. Danh bạ khách: nút "Gọi" vẫn là link họp |

`StaffCustomer.reach = {app, browser, zalo, joined, lastSeenAt}`: kênh nào còn báo được tin mới cho khách khi khách không mở trang. Không kênh nào và khách chưa xác minh số → giao diện cảnh báo "Khách có thể không thấy tin ngay" kèm "Gửi lại link" (sao chép / QR / chia sẻ). Gửi link qua Zalo CHƯA làm (cần OA).

#### 4.3.2. Phạm vi xem khách (chỉ nhân viên; DTO của khách KHÔNG BAO GIỜ có các trường này)

- **Người phụ trách** = người được gán hội thoại riêng với khách (`assignedUserId`). Mặc định là người tạo link/khách; khách vào bằng QR/link chung thuộc **Hộp thư chung** (không ai phụ trách).
- **Mức chia sẻ** (`shareLevel`): `private` (mặc định; chỉ người phụ trách và người được giao), `unit` (cả nhánh đơn vị của người phụ trách; cũng mở cho nhánh được cấp phạm vi xem `connect.customer`), `company` (mọi nhân viên có `connect.inbox.view`). Mức mặc định cho khách mới do công ty đặt (`GET|PUT settings`).
- **Quyền** (cấu hình trên web, nhóm "Khách hàng · SVN Connect"): `connect.inbox.view` (xem khách của mình), `connect.customer.view_all` (xem tất cả; quản trị tenant có sẵn), `connect.customer.message` (nhắn riêng khách ngoài phạm vi khi tìm được trong danh bạ, tìm từ 2 ký tự), `connect.inbox.shared` (Hộp thư chung). Phạm vi dữ liệu theo nhánh: khu vực `connect.customer` ở màn Phân quyền → Phạm vi xem.
- **Đường tiếp cận hợp lệ** (không chặn cứng): (a) cùng nhóm: `POST customers/:id/conversation` tự mở 1-1 khi người gọi cùng là thành viên một nhóm có khách đó và công ty bật `allowGroupDm` (mặc định bật); (b) quyền `connect.customer.message`; (c) giao trao đổi; (d) Hộp thư chung. Cả (a) và (b) thêm người gọi làm THÀNH VIÊN hội thoại 1-1, báo người phụ trách (`notifyOwnerOnDm`) và ghi nhật ký.
- Giao trao đổi, mời đồng nghiệp, đổi mức chia sẻ, chuyển phụ trách (người phụ trách / `connect.inbox.manage` / xem tất cả):
  `GET customers/:id/access` (phụ trách, mức chia sẻ, danh sách giao, thành viên, lịch sử) · `PUT customers/:id/share-level {level}` · `POST customers/:id/shares {userIds?, unitIds?, note?, expiresInHours?}` (có quyền NGAY, không bước chấp nhận; thông báo mở thẳng hội thoại) · `DELETE customers/:id/shares/:shareId` ·
  `POST conversations/:id/colleagues {userIds, note?}` · `DELETE conversations/:id/colleagues/:userId` · `PUT conversations/:id/assignee {userId}` (chuyển phụ trách, có audit).
- Áp phạm vi ở máy chủ cho: danh sách/tìm hội thoại, danh bạ khách, mở theo id (IDOR trả 404), chưa đọc, tệp đính kèm, ghi chú/nhãn/trạng thái/chặn, chọn khách vào nhóm, lời mời (người không xem tất cả chỉ thấy lời mời mình tạo), thông báo (chỉ người phụ trách, người được giao, thành viên hội thoại; khách chưa phân công báo theo `connect.inbox.shared`). Tín hiệu realtime tới nhân viên không còn mang mã hội thoại/khách. Ngoại lệ có chủ ý: người có `connect.group.manage` thấy mọi nhóm (kể cả tên khách trong nhóm).
- Khách chỉ thấy tên nhân viên ĐÃ nhắn trong hội thoại; nhân viên được giao/mời im lặng không hiện với khách.

#### 4.3.3. Thông báo cho khách (đẩy)

Khách: `GET push/config` (`{vapidPublicKey}`) · `POST devices` (webpush: endpoint của dịch vụ push đã biết + khoá; fcm: token) · `GET|PUT me/notifications {browser?, app?, zalo?}`. Cổng khách chỉ gọi `Notification.requestPermission` khi khách bấm "Bật". Worker (hàng đợi `connect.push.v1`, sự kiện `connect.message.sent`) gửi Web Push và FCM mang `tenantCode` + `conversationId`; không kênh đẩy nào gửi được và khách đã xác minh số thì dùng Zalo qua giao diện `CustomerZaloNotifier` (CHƯA có bản cài thật). Không email, không SMS. Khách "chờ tham gia" hoặc đã tắt tiếng hội thoại thì không nhận.

#### 4.3.4. Link, QR và trang đích

QR chứa một đường dẫn https: link cá nhân `/<mã-dn>/moi/<mã>`, link chung `/<mã-dn>/chung/<mã>`. Trang đích: tên doanh nghiệp, tên khách điền sẵn, nút "Bắt đầu chat", nút CH Play / App Store theo hệ điều hành, "Mở trong ứng dụng" (Android `intent://` khi có `CONNECT_ANDROID_PACKAGE`). Cấu hình (biến môi trường): `CONNECT_APP_NAME` (mặc định "SVN ERP"), `CONNECT_APP_IOS_URL`, `CONNECT_APP_ANDROID_URL`, `CONNECT_ANDROID_PACKAGE` (trống = app SVN ERP chính thức `com.savina.enterprise.platform` và đường dẫn App Store/CH Play chính thức; `none` tắt nút). App Links/Universal Links của host cổng khách: `/.well-known/assetlinks.json` (gói `com.savina.enterprise.platform`, vân tay từ `CONNECT_ANDROID_SHA256` ở dịch vụ web, nhiều giá trị cách dấu phẩy, trống thì `[]`) và `/.well-known/apple-app-site-association` (appID `W689RPSPTX.com.savina.enterprise.platform`, chỉ `/*/moi/*`, `/*/chung/*`, `/*/nhom/*`, `/ghep/*`); cả hai qua tách host (`proxy.ts`, viết lại, không chuyển hướng) và nginx (`location ^~ /.well-known/`), `application/json`. Máy chưa cài app rơi về trang đích. Cài app xong KHÔNG giữ được lời mời (không có deferred deep link): mở lại link hoặc quét lại QR; trong app cần ô "Dán link mời" và quét QR (mobile).

#### 4.3.5. Nhóm nâng cao (cùng đường dẫn cho khách `/api/connect/v1/chat/conversations/:id/...` và nhân viên `/api/platform/v1/connect/chat/conversations/:id/...`)

`GET group-info` (thiết lập, thành viên + vai trò owner|deputy|member, yêu cầu chờ duyệt chỉ trưởng/phó thấy, `canManage`, `isOwner`) · `PATCH group-settings {membersEditInfo?, membersPin?, membersPost?, joinApproval?}` (trưởng/phó) · `PUT members/:id/role {role: deputy|member}` và `POST transfer-owner {userId}` (trưởng nhóm; áp cho cả khách) ·
`POST join-requests/:customerId/(approve|reject)` (trưởng/phó; link nhóm khi `joinApproval` chỉ tạo yêu cầu, khách chưa đọc được) · `PATCH title {title}` · `PUT|DELETE|GET group-avatar` (đặt từ ảnh đã tải lên bằng luồng tệp thường; GET trả URL ký) ·
`GET|POST group-notes`, `PATCH|DELETE group-notes/:noteId` (ghim tối đa 3) · `GET|POST polls`, `PUT polls/:id/votes {optionIds}`, `POST polls/:id/options {label}`, `POST polls/:id/close` (một/nhiều lựa chọn, ẩn danh, hạn, thêm lựa chọn). Thành viên thường cần `membersEditInfo` (tên, ảnh) và `membersPin` (ghi chú, bình chọn); `membersPost` tắt thì chỉ trưởng/phó gửi tin. Nhân viên có `connect.group.manage` quản lý được mọi nhóm. Mọi thay đổi ghi nhật ký và báo realtime cho thành viên.

#### 4.3.6. Loại tin và thông tin hội thoại (hai phía, cùng đường dẫn `chat/conversations/:id/...`)

`POST messages` nhận thêm `sticker` (id trong `CHAT_STICKERS`, `body` có thể trống) và `location {lat, lng, accuracy?, label?, liveMinutes?}` (như chat nội bộ: `liveMinutes` ∈ 15 / 60 / 480 = chia sẻ TRỰC TIẾP, khác 400; DB chưa chạy core 0088 thì trực tiếp trả 503); tin vẫn `kind: 'text'`, `body` là chữ dự phòng ("Vị trí[ trực tiếp][: nhãn]\n<link Google Maps>", chữ gõ kèm ở dòng đầu), DTO có `sticker` / `location` (`ChatLocationMeta`: `startedAt`, `updatedAt`, `liveUntil`, `endedAt`, `live` tính theo giờ máy chủ, `distanceMeters`). Tin vị trí không sửa được (409).

**Vị trí trực tiếp (29/12)**, cùng hậu tố chat nội bộ, hai phía (khách `/api/connect/v1/chat/...`, nhân viên `/api/platform/v1/connect/chat/...`, tài khoản ERP làm khách `/api/platform/v1/connect/partner/<mã-dn>/chat/...`):
- `POST conversations/:id/messages/:messageId/location` `{lat, lng, accuracy?}` → `{ live }`. Chỉ NGƯỜI GỬI (cùng loại + mã; người khác 403). Đến dưới 5 giây sau lần trước: bỏ qua êm (`live: true`, không ghi). Hết hạn / đã dừng / tin tĩnh: `{ live: false }` → app thôi gửi. Nhóm đã giải tán 403; tin thu hồi, tự xoá, không phải tin vị trí, khác hội thoại, người ngoài hội thoại 404. App gửi mỗi ~15 giây khi còn hạn (web: `SEND_EVERY_MS`).
- `POST conversations/:id/messages/:messageId/location/stop` → `{ message }` (tin sau khi dừng). Chỉ người gửi; gọi lại khi đã dừng không làm gì.
- `GET conversations/:id/messages/:messageId/location/trail` → `ChatLocationTrailResponse { points: [{lat, lng, at}], location }` (tối đa 1000 điểm; tin tĩnh: `points: []`). Ai vào được hội thoại đều xem được.
- Realtime: mỗi lần cập nhật/dừng là một `connect.conversation.changed` (`change: 'message'`) → khách nhận `connect.customer.changed`, nhân viên `connect.staff.changed`; tải lại trang tin để có vị trí mới. Không có job quét: `live` tính theo `liveUntil` khi đọc.
- App: lưu các lần chia sẻ đang chạy để nối lại khi mở lại app; dừng theo dõi khi `live: false`, 403 hoặc 404. Ghi âm/quay video gửi như tệp đính kèm (audio/webm|ogg|mp4|mpeg|aac, video/mp4|webm|quicktime).
`GET shared?kind=media|file|link&before=&limit=` → `ChatSharedPage` (ảnh/video, tệp, liên kết; bỏ tin đã thu hồi). "Đã nhận": phía nào tải danh sách hội thoại thì phía đó được ghi `lastDeliveredAt` (khác `lastReadAt`).
Cờ Super admin `verifiedOnlyFiles` (theo công ty): khách vãng lai chưa xác minh số chỉ gửi được ảnh, âm thanh, video; gửi tài liệu/bảng tính/văn bản trả 403.

#### 4.3.7. Gọi thoại/video với khách (có chuông, hai chiều)

Hợp đồng đầy đủ cho web và app (REST, socket, push, mã lỗi): `ERP-local/connect-goi-hop-dong.md`. Dùng LẠI máy trạng thái cuộc gọi nội bộ (`docs/internal-calls.md`: chuông 45 s,
REST nhận máy một lượt, nhịp tim 20 s, chờ nối lại 30 s, nhật ký `CallLifecycle`) và LiveKit; `CallState` có thêm khối `connect` (không có `conversationId` của chat nội bộ).

- **Nhân viên gọi khách**: nút thoại/video ở đầu hội thoại riêng (hộp thư khách, tab con Khách hàng trong khung chat, trợ lý). Quyền: Connect bật + `connect.inbox.view` + thấy
  được hội thoại theo phạm vi 4.3.2 (api kiểm bằng cookie của chính nhân viên, ngoài phạm vi 404) + khách đã vào và đang hoạt động + `feature.video_call`. Mọi thiết bị của khách
  đổ chuông: socket (phòng riêng của khách), Web Push (cổng), FCM / APNs VoIP (app).
- **Khách gọi doanh nghiệp**: nút ở đầu hội thoại riêng của cổng khách (`POST /api/connect/v1/calls`). Đổ chuông: hội thoại riêng của một nhân viên → người đó; có phụ trách →
  phụ trách + thành viên + người được giao đích danh (như người nhận thông báo tin); chưa phân công → người giữ `connect.inbox.shared` (gồm quản trị). Tối đa 20 người, chỉ người
  đang hoạt động. Ai nhận trước được; người còn lại tắt chuông (không bị tính nhỡ). Khách KHÔNG thấy danh sách nhân viên (bản `call.state` của khách đã lọc).
- **Chỉ 1-1** trong hội thoại riêng; nhóm chưa gọi được. Không mời thêm, không quyền chủ phòng, không ghi âm cuộc gọi với khách.
- **Cách ly**: khách chỉ thao tác cuộc có `connect.customerId` là chính mình (cùng tenant), mọi trường hợp khác trả "Cuộc gọi không còn" (có test IDOR: khách khác, công ty khác,
  cuộc nội bộ). Thẻ LiveKit của khách chỉ vào đúng phòng của cuộc đó, hạn tối đa 10 phút, không đổi được tên/metadata.
- **REST của khách** do realtime-api phục vụ ở `/api/connect/v1/calls` (gateway chuyển riêng tiền tố này; xem 8). Cookie (web) bắt buộc `Origin` hợp lệ; Bearer (app) thì không.
- **Thẻ cuộc gọi**: worker (`connect.call.ended.v1`) ghi MỘT tin `kind: 'call'` (idempotent theo callId) chỉ có khách và nhân viên đã gọi/đã nghe. Nhỡ: khách nhỡ → đẩy tin
  "<nhân viên>: Cuộc gọi … nhỡ" tới khách; khách gọi không ai nghe → thông báo "Cuộc gọi nhỡ từ <khách>" cho đúng những nhân viên đã đổ chuông. Thẻ không tính chưa đọc,
  không sửa/thu hồi/cảm xúc/trả lời/ghim được.
- **Giới hạn**: khách 3 cuộc/phút, 20 cuộc/giờ (theo replica); nhân viên 6/phút như nội bộ.
- **Khách là người dùng ERP của công ty khác** (cầu nối tài khoản ERP, 29/12): cùng REST ở `/api/realtime/v1/connect-partner/<mã-dn>/calls/...` bằng phiên ERP (không thẻ `cx1`),
  sự kiện tới socket ERP dưới tên bọc `connect.partner.call` (bản gốc `call.*` không tới, để màn cuộc gọi nội bộ không đổ chuông lạ); họp online qua cầu nối `partner/<mã-dn>/meetings...`.
  Chi tiết: `docs/connect-tai-khoan-erp.md` 3.4, 3.4b.
- Mã: `apps/realtime-api/src/app/realtime-calls.ts` (`startConnect`, `customer*`), `realtime-connect-calls.controller.ts`; api `packages/platform/connect/src/lib/connect-call*.ts`;
  worker `apps/worker/src/main.ts` (`connect.call.push.v1`, `connect.call.ended.v1`); web khách `packages/features/connect/src/lib/call/*`; web nhân viên
  `packages/features/chat/src/lib/call/connect-call-buttons.tsx`. Link họp cho khách (`allowGuests`) vẫn dùng được cho chia sẻ màn hình nhiều người.

#### 4.3.8. Cổng khách: layout, PWA, Turnstile

- Layout gốc của `apps/web` chỉ còn khung HTML và font; provider của ERP (thương hiệu, giao diện công ty, store, tooltip, toast, menu chuột phải) nằm ở `_components/erp-providers` và được bọc ở layout từng khu vực ERP (`(tenant)`, `platform`, `login`, `reset-password`, `call`, `meet`, `desktop`). `/connect-portal` không bọc gì nên trang khách không nạp trạng thái ERP.
- PWA: `manifest.webmanifest` + service worker `/connect-sw.js` (đăng ký khi mở cổng; nhận Web Push; khi mất mạng mở trang `/connect-offline.html`; KHÔNG lưu trang hay dữ liệu chat vào bộ nhớ đệm).
- Turnstile: khi Super admin cấu hình khoá site, trang đích hiện ô kiểm tra và chỉ mở nút "Bắt đầu chat" khi có token; máy chủ kiểm lại token (CSP của cổng khách chỉ thêm `challenges.cloudflare.com` cho script và khung).

#### 4.3.9. Zalo (sau giao diện, chỉ chạy khi OA đã cấu hình đủ VÀ đã nhập mẫu tương ứng)

- Super admin nhập thêm hai mẫu ZNS: "Có tin nhắn mới" (một tham số: tên doanh nghiệp, KHÔNG kèm nội dung tin) và "Lời mời" (tham số tên khách và link). Trống = tính năng ẩn/bỏ qua.
- Worker (`createZaloCustomerNotifier`): khi không kênh đẩy nào gửi được và khách đã xác minh số, chưa tắt Zalo thì báo qua Zalo, tối đa một tin mỗi 30 phút cho mỗi khách (`customer_accounts.zalo_notified_at`).
- Nhân viên: `POST customers/:id/zalo-invite` (cần `connect.invite.manage`, `capabilities.canSendZalo`) cấp link mới và gửi tới số của khách, tối đa một lần mỗi 5 phút; Zalo lỗi vẫn trả `{sent: false, path}` để gửi cách khác. Có audit `customer.zalo-invite`.
- CHƯA kiểm với Zalo thật (địa chỉ/tham số theo tài liệu công khai, kiểm bằng máy chủ Zalo giả); mẫu ZNS phải được Zalo duyệt trước khi dùng.

#### 4.3.13. Giao diện làm lại 18/12 (thiết kế chốt: `ERP-local/svn-connect-thiet-ke-lai.html`)

- **Hai chiều kết nối.** (a) Nhân viên → khách: "Mời khách" chỉ cần tên (SĐT không bắt buộc, phụ trách mặc định là mình) = `POST customers`; kết quả QR + "Gửi qua Zalo" (điện thoại: bảng chia sẻ; máy tính: sao chép câu mời soạn sẵn và mở `zalo.me/<số>` nếu có số) + "Sao chép link"; link dùng 1 lần (gắn thiết bị đầu), 48 giờ. (b) Khách → công ty: **QR công ty cố định** ở Cài đặt Khách hàng (chỉ quản trị): `GET company-link` lần đầu tự tạo link chung không hạn (100 năm), sau đó luôn trả cùng link; "Tải QR" ra PNG 1024 px có tên công ty để in; "Đổi mã" (`POST company-link/rotate`) thu hồi QR cũ. Mã của link này công khai theo thiết kế nên lưu thẳng ở `connect_schema.settings.company_link_code` (lời mời vẫn tra bằng băm).
- **Trạng thái** (dùng lại cột có sẵn, không thêm cột): Chờ nhận = hội thoại riêng chưa ai phụ trách (`assigned_user_id IS NULL`) và chưa xong; Đang xử lý = có người phụ trách; Đã xong = `status = 'resolved'`. "Nhận" = `PUT conversations/:id/assignee {userId: mình}` (người có `connect.inbox.shared`, quản lý hộp thư hoặc xem tất cả); "Xong" = `PUT status resolved` (người phụ trách hoặc quản lý); khách nhắn lại thì tự về `open` (`touchConversationLast`). Hàm chung `inboxState()` ở contracts.
- **Tab** (`tab=` ở danh sách, cùng điều kiện với `inbox/counts`): Của tôi = mình phụ trách / được mời vào / hội thoại riêng của mình / nhóm mình tham gia, chưa xong; Chờ nhận; Tất cả; Đã xong.
- **Một màn "Khách hàng"** (`/customers`, web và trợ lý dùng chung; từ 22/12 KHÔNG còn là tab lớn trong khung chat, xem 4.3.10): danh sách (tìm, 4 tab, + Mời khách, menu "..." Tạo nhóm khách / Cài đặt) · khung chat (tên, phụ trách, trạng thái, Nhận/Xong/Mở lại, gọi, thông tin) · cột thông tin (SĐT che + hiện/sao chép, phụ trách + Đổi, cùng xem, chia sẻ, nhãn, ghi chú nội bộ, gửi lại link, tệp đã gửi, chặn). Khung < 1020 px: cột thông tin thành ngăn trượt (nút thông tin); < 680 px: một cột, có nút quay lại. Bỏ các tab rời "Hộp thư khách / Danh bạ khách"; tìm rộng (quyền `connect.customer.message`) hiện thêm mục "Khách khác".
- **Cổng khách**: trang mời có logo, tên doanh nghiệp, "<Nhân viên> mời bạn trò chuyện" (`portal.invitation.inviterName`); điện thoại: "Tải app SVN ERP" (CH Play / App Store theo máy), "Đã có app? Mở app" (Android `intent://...;package=...;S.browser_fallback_url=<CH Play>`, iOS chính link https + thanh Smart App Banner của Safari `apple-itunes-app` kèm `app-argument` = link mời), "Chat tạm trên trình duyệt"; máy tính: QR của link + "Chat trên trình duyệt". Màn chat: ảnh và tên nhân viên đang chat (người gửi tin nhân viên gần nhất; ảnh qua `GET chat/conversations/:id/people/:staffId/avatar`, chỉ nhân viên đã nhắn trong hội thoại đó / thành viên nhóm, URL ký 10 phút, không có ảnh thì 404), menu "+" (tệp, nhãn dán, vị trí, ghi âm), nút ảnh, menu ⋮ (tìm, ảnh/tệp/liên kết, nhóm, thông báo và thiết bị, đăng xuất).
- **Tin chào tự động** (Cài đặt Khách hàng, `settings.welcomeEnabled/welcomeMessage`, ≤ 1000 ký tự): gửi MỘT lần (`customer_accounts.welcomed_at`) khi khách vào lần đầu (vào nhanh hoặc đăng nhập số), tên người gửi là người phụ trách (QR công ty: tên công ty); bỏ qua khi nhân viên đã nhắn trước (khách tạo sẵn có tin viết sẵn). Không đẩy thông báo (khách đang mở trang).
- **Chỗ cắm nút gọi** (`call-slot.ts`): `registerConnectCallHandler('staff' | 'customer', handler)` hoặc prop `onCall` của `CustomerInbox` / `CustomerPortalApp`; handler nhận `{side, conversationId, mode: 'voice'|'video', peerName, tenantCode?}`. Có handler thì đầu khung chat hiện Gọi thoại + Gọi video (nhân viên: chỉ hội thoại riêng; khách: chỉ hội thoại 1-1). Chưa có handler: nhân viên dùng "Gọi" bằng link họp như cũ (khi công ty bật họp bằng link), khách không có nút.
- **Màu tối**: cổng khách theo cài đặt máy; màn nhân viên theo giao diện ERP (lớp `.dark`), không theo máy, để không lệch màu với phần còn lại của ERP.
- Migration: `migrations/tenant/core/0066-connect-tin-chao-qr-cong-ty.sql` (cột `settings.welcome_enabled`, `welcome_message`, `company_link_code`, `company_link_invitation_id`, `customer_accounts.welcomed_at`; idempotent). Máy chủ đọc cấu hình bằng `to_jsonb` nên DB chưa chạy 0066 vẫn chạy (tin chào tắt; lưu tin chào / xem QR công ty báo "chưa cập nhật CSDL").

#### 4.3.14. Tài khoản ERP làm khách của doanh nghiệp khác (29/12)

Nhân viên ERP công ty A mở link/QR/mã mời của công ty B khi đang đăng nhập ERP thì vào chat của B bằng CHÍNH tài khoản ERP (không tài khoản SĐT, không đăng xuất).
Liên kết ở platform 0043 (`connect_identity_erp_links`); cầu nối nhân viên `/api/platform/v1/connect/partner` (`join`, `preview`, `tenants`, `conversations`,
`<mã-dn>/<đường khách>`), phiên khách thật ở DB của B, realtime qua socket nhân viên. Không nhãn phân biệt ở hai phía. Đợt 3 (khách tạo nhóm thấy người phụ trách,
danh bạ hiển thị cho khách, "Thêm người") cùng đợt. Hợp đồng cho mobile, bảo mật, triển khai, việc chưa làm: `docs/connect-tai-khoan-erp.md`.

#### 4.3.15. Trạng thái trực tuyến trong chat với khách (29/12)

Hợp đồng: `packages/contracts/connect/src/lib/connect-presence.ts`. Chỉ hội thoại 1-1; nhóm chưa hiện.

| Phía | Gọi | Trả |
|---|---|---|
| Nhân viên | `GET /api/platform/v1/connect/chat/presence?conversationIds=<id>,<id>` (≤ 50; quyền như mọi đường đọc chat với khách) | `{ items: [{ conversationId, participantType: 'customer', participantId, online, lastSeenAt }] }` — chỉ hội thoại 1-1 trong phạm vi xem (hội thoại riêng của nhân viên khác bị bỏ) và CHỈ khách bật `privacy.showOnlineStatus` |
| Khách (+ cầu nối `partner/<mã-dn>/chat/presence`) | `GET /api/connect/v1/chat/presence?conversationIds=` | `{ items: [{ …, participantType: 'staff', participantId }] }` — người phụ trách + tối đa 5 nhân viên đã nhắn trong hội thoại 1-1 mình là thành viên |
| Tín hiệu (nhân viên) | socket: `connect.presence.changed`, `data: ConnectPresenceSignal { participantType: 'customer', participantId, online, lastSeenAt }` ở phòng cá nhân | Chỉ người phụ trách, người được giao riêng và nhân viên trong hội thoại 1-1 của khách (api nội bộ `GET /api/platform/internal/v1/connect/presence-recipients/:tenantId/:customerId`); khách tắt hiện trạng thái: không ai nhận |

Không có mục = không hiện gì (khách tắt, ngoài phạm vi, chưa biết vì Valkey lỗi / api thiếu `VALKEY_URL`). Không có tín hiệu cho khách: khách hỏi lại định kỳ
(web 30 giây khi trang hiện); nhân viên hỏi lại 60 giây + khi socket nối lại. Hiện thực: realtime-api ghi socket khách (cổng/app, và socket nhân viên đang là khách
qua tài khoản ERP) vào không gian riêng `connect:<tenant>` của Valkey (khoá `PRESENCE_KEYS` của contracts-realtime, KHÔNG vào danh sách trực tuyến của công ty, ảnh chụp
`/api/realtime/v1/presence` không có khách); api đọc cùng Valkey (`VALKEY_URL`, đã có cho giới hạn OTP). Web: chữ "Đang trực tuyến" / "Hoạt động … trước" ở đầu khung
(nhân viên: thay dòng "Khách hàng"/"Chưa xác minh SĐT"; khách bị khoá / chưa vào vẫn hiện trạng thái đó), chấm ở ảnh đầu khung và dòng 1-1 của tab Khách hàng (kể cả
dòng mình là khách ở doanh nghiệp khác). Trợ lý máy tính: trang chat nhúng web nên có sẵn, không đổi phần Rust.

#### 4.3.16. Nhắc hẹn trong chat với khách (29/12)

Mirror chat nội bộ (`/api/platform/v1/chat/reminders`): cùng DTO `ChatReminder`, `ChatReminderList`, `CreateChatReminderRequest`, `UpdateChatReminderRequest`
(`packages/contracts/chat/src/lib/contracts-chat-reminders.ts`). Bảng `connect_schema.reminders` (migration core 0087; chưa chạy: danh sách rỗng, ghi trả 503).

| Gọi (nhân viên `/api/platform/v1/connect/chat`, khách `/api/connect/v1/chat`, tài khoản ERP làm khách `/api/platform/v1/connect/partner/<mã-dn>/chat`) | Thân → trả | Lỗi |
|---|---|---|
| `GET reminders/conversations/:conversationId` | → `{ reminders: ChatReminder[] }` (của mình + mọi nhắc "Cả cuộc"; chưa xong trước, theo giờ hẹn; tối đa 300) | 404 không vào được hội thoại |
| `POST reminders/conversations/:conversationId` | `{ title (≤ 200), remindAt (ISO, làm tròn phút, tương lai, ≤ 5 năm), repeat?: NONE\|DAILY\|WEEKLY\|MONTHLY, audience?: SELF\|ALL, messageId? }` → `ChatReminder` | 400 (khách gửi `ALL`, giờ đã qua, tin không thuộc hội thoại / đã thu hồi / tự xoá / tin hệ thống); 403 nhóm đã giải tán; 409 quá 100 nhắc chưa xong |
| `PATCH reminders/:reminderId` | `{ title?, remindAt?, repeat?, audience?, done? }` → `ChatReminder` (đổi giờ/lặp thì đặt lại "chưa đến giờ") | 404 nhắc riêng của người khác; 403 không phải người tạo (nhân viên quản lý nhóm sửa được nhắc "Cả cuộc" của nhóm); 403 nhóm đã giải tán |
| `DELETE reminders/:reminderId` | → 204 (nhóm đã giải tán vẫn xoá được) | như `PATCH` |

`createdBy` là mã người tạo cùng không gian với `senderId` (nhân viên: mã người dùng; khách: mã tài khoản khách); `canManage` cho biết người xem sửa/xoá được.
Đến giờ (worker, 30 giây/lần, `sweepConnectReminders`): nhân viên nhận chuông/đẩy/trợ lý `connect.staff.notice` kind `reminder` (tiêu đề "Nhắc hẹn · <tên khách / nhóm>",
nội dung = nội dung nhắc, bấm mở hội thoại `/customers?conversation=<id>`); khách nhận `connect.notice` kind `reminder` (chữ "Nhắc hẹn: <nội dung>" hoặc "Nhắc hẹn từ
<nhân viên>: <nội dung>"), đẩy FCM/Web Push như mọi `connect.notice` (`data.type = 'connect.notice'`, mở `/<mã-dn>/chat/<id>`). "Cả cuộc": mọi thành viên đang ở trong
hội thoại + người phụ trách/nhân viên của hội thoại riêng; người đã rời không nhận; nhóm đã giải tán không nhắc. Mobile: nút đồng hồ ở đầu khung, mục "Nhắc về tin này"
trong menu tin, mục "Nhắc hẹn" ở thông tin hội thoại; nhân viên có lựa chọn "Cả cuộc", khách chỉ "Chỉ mình tôi".

#### 4.3.17. Trợ lý tóm tắt tin chưa đọc (phía nhân viên, 29/12)

Không có API mới. Như chat nội bộ: mở hội thoại khách (1-1 hoặc nhóm) có từ 15 tin chưa đọc (`conversation.unreadCount` của trang tin đầu, trước khi đánh dấu đã đọc),
giao diện lấy phần chưa đọc (tải lùi khi thiếu, tối đa 200 tin chữ) và gọi `POST /api/assistant/v1/summaries/chat.unread.summary` với `{ subject: <tên khách/nhóm>,
notes: [{ at, by, text }] }` (số dài được che như chat nội bộ). KHÔNG gửi tin tự xoá của khách (`expiresAt` hoặc `autoDeleted`). Chỉ hiện khi đã có bản tóm tắt; công ty
chưa bật Trợ lý thì không gọi. Trang `/desktop/chat` của trợ lý máy tính nay cũng có (cả chat nội bộ).

### 4.3.9b. Quyền "khách của tôi" (người chỉ có `connect.invite.manage`)

Người có `connect.invite.manage` mà KHÔNG có `connect.inbox.view` (vai trò "Nhân viên"): dùng được mọi đường chat với khách (`capabilities.canChat`, cổng `requireAccess`) nhưng phạm vi hẹp (`ScopeActor.personalOnly`): chỉ khách mình phụ trách (khách mình mời tự giao cho mình), hội thoại mình là thành viên, khách được giao đích danh (hoặc đơn vị mình được giao). KHÔNG thấy khách theo mức chia sẻ "Toàn công ty"/"Phòng ban", KHÔNG thấy Chờ nhận; trong khung chat có tab con Khách hàng (khách của mình) như mọi người dùng Connect; trang `/customers` (mở từ thông báo) chạy chế độ thu gọn (Của tôi / Tất cả / Đã xong). Ứng dụng lõi "Khách hàng" trên lưới vẫn cần `connect.inbox.view`. Không cấp quyền nào bằng migration.

Khách xác minh SĐT bằng OTP qua link mời (hoặc link khác của công ty) mà số trùng khách nhân viên đã mời trước và khách đó CHƯA vào lần nào → nhận lại đúng tài khoản/hội thoại đó (`customer.claim`), không tạo trùng; khách đã vào (vãng lai) thì không bao giờ bị nhận bằng OTP từ link khác.

### 4.3.10. Vị trí và biểu tượng (web và mobile đồng bộ)

| Nơi | Mục | Ghi chú |
|---|---|---|
| Ứng dụng lõi (lưới ứng dụng, thanh bên "Ứng dụng đang dùng") | **Khách hàng**, mã `KH`, khe biểu tượng `module.connect` (mặc định hình hội thoại, gán lại ở Thư viện icon), mở `/customers`, cần `connect.inbox.view` | `packages/features/module-shell/src/lib/core-apps.ts`; mobile thêm mục tương ứng ở màn hình chính/menu |
| Tìm nhanh (Ctrl+K) của công ty | Khách của tôi · Khách chờ nhận (`connect.inbox.shared`/quản lý/xem tất cả) · Mời khách (`connect.invite.manage`) · Cài đặt Khách hàng (quản trị; QR công ty, tin chào) | `module-sections.ts` (`connect`), mở `/customers?view=waiting|invite|settings` (`?view=` còn nhận `mine|all|done`, và `customers` cũ = Tất cả); từ khoá không dấu |
| Khung chat nội bộ (web) | KHÔNG còn tab lớn **Khách hàng** trên thanh tab (từ 22/12: trùng với tab con bên dưới; hộp thư đầy đủ Chờ nhận/Tất cả ở `/customers`). Cơ chế `registerChatExtraTab` của feature-chat vẫn giữ nhưng Connect không đăng ký nữa | mobile: tab thứ ba cũ chưa đổi theo |
| Tab Tin nhắn của khung chat nội bộ (web, trang chat của trợ lý `/desktop/chat`) | Đầu cột danh sách có tab con **Nội bộ \| Khách hàng** (huy hiệu chưa đọc riêng; nhớ tab ở `localStorage` `ep.chat.listSegment`; mở hội thoại khách từ thông báo/liên kết thì tự sang Khách hàng, mở cuộc nội bộ thì về Nội bộ). Ô tìm dùng chung, chỉ lọc tab đang chọn. Tab Khách hàng: khách CỦA MÌNH theo thời gian, nút **Mời khách** (biểu tượng người + dấu cộng) → nhập SĐT → QR/Gửi qua Zalo/Sao chép link; bấm dòng mở khung chat Connect (gọi thoại/video, Link mời, Thông tin). Tab Nội bộ: không trộn khách | Khi Connect bật và có `connect.inbox.view` hoặc `connect.invite.manage` (`capabilities.canChat`); không có thì không có tab con, như cũ. Web: `registerChatListSource` của feature-chat; tải lại khi có `connect.staff.changed` (socket chung) + 60 giây dự phòng |
| Cài đặt công ty | Menu "..." ở đầu danh sách → Cài đặt Khách hàng (quản trị): QR công ty, tin chào tự động, mặc định chia sẻ; điểm vào `?view=settings` | mobile: cùng `GET|PUT settings`, `GET company-link` |
| Super admin | Mục **SVN Connect** (biểu tượng hội thoại, nhóm "Dữ liệu & Tích hợp") ở `/platform/connect`; tìm nhanh: Cấu hình Zalo OA, Kênh xác minh và thông số OTP, Hạn mức Khách hàng theo công ty, Bật Khách hàng cho công ty (hai mục sau mở trang Công ty) | chỉ web |
| Cấu hình quyền | Nhóm "Khách hàng · SVN Connect": xem hộp thư, quản lý hội thoại, Hộp thư chung, mời khách, quản lý nhóm, nhắn riêng ngoài phạm vi, xem tất cả khách (nhóm quyền không có biểu tượng riêng) | gói chọn nhanh `connect-agent`, `connect-manager` |
| Trợ lý máy tính (Windows) | KHÔNG thêm mục điều hướng (menu của trợ lý là ứng dụng Rust riêng, không đổi); nhận thông báo `connect.*` như thông báo chuông thường (bấm mở `/customers?conversation=`) | quyết định có chủ ý, kiểm khi có nhu cầu |

#### 4.3.11. Chuỗi thông báo cho KHÁCH (sự kiện → kênh → bấm mở → payload)

Outbox (cùng giao dịch với dữ liệu) → worker, hàng đợi riêng `connect.push.v1` (không đụng hàng đợi push của nhân viên; `WORKER_CONNECT_PUSH_PREFETCH`, mặc định 2) → kênh → bấm thông báo.

| Sự kiện outbox | Khi nào | Người nhận | Nội dung (tiêu đề = tên doanh nghiệp) |
|---|---|---|---|
| `connect.message.sent` | Nhân viên/khách gửi tin 1-1 hoặc nhóm (kể cả link họp/cuộc gọi, tin viết sẵn khi khách vào) | `customerRecipientIds` = mọi khách của hội thoại TRỪ người gửi | "<Người gửi>: <xem trước>"; nhóm thêm "(<tên nhóm>)"; có @nhắc tên: "<Người gửi> đã nhắc bạn"; nhiều tin chưa đọc: "(N tin mới)" |
| `connect.notice` | Được thêm vào nhóm / được duyệt vào nhóm / có bình chọn mới | khách được thêm, hoặc các khách khác (bình chọn; trừ người tạo) | chữ dựng sẵn ở máy chủ, ví dụ `<Nhân viên> đã thêm bạn vào nhóm "<tên>"` |
| `connect.conversation.changed` (`change: read`, khách đọc) | Khách đọc ở một thiết bị | chính khách đó | gói im lặng gỡ thông báo cùng thẻ ở các thiết bị ứng dụng (FCM `sendReadEachForMulticast`); web: cổng tự đóng thông báo khi mở hội thoại |
| Tin hệ thống | không đẩy riêng (các việc đáng báo đi bằng `connect.notice`) | | |

Quy tắc: bỏ khách "chờ tham gia", đã tắt kênh, tắt tiếng hội thoại, đã rời nhóm, và khách ĐANG MỞ hội thoại (nhịp `POST chat/conversations/:id/viewing` mỗi 15 giây khi trang hiện; hiệu lực 30 giây). Thứ tự kênh: ứng dụng (FCM) và trình duyệt (Web Push) cùng lúc, Zalo chỉ khi không kênh đẩy nào gửi được VÀ khách đã xác minh số, bật Zalo, công ty còn hạn mức ngày (`settings.zalo_notice_daily_max`, mặc định 200) và khách chưa nhận Zalo trong 30 phút. Ẩn xem trước: cấu hình công ty `customerPushPreview` hoặc khách tắt `preview` (chỉ còn "Bạn có tin nhắn mới từ <người gửi>").
Độ tin cậy: mỗi (sự kiện, khách, kênh) gửi tối đa một lần (`connect_schema.push_deliveries`); lỗi tạm (mạng, 5xx, 429, FCM unavailable) ném `ConnectPushTransientError` để hàng đợi thử lại lùi dần, chỉ kênh còn thiếu được gửi lại; lỗi vĩnh viễn thì không thử lại; Web Push 404/410 và FCM unregistered/invalid xoá thiết bị; lỗi một kênh không chặn kênh khác. Log chỉ có số lượng (`connect.push event= tenant= webpush= fcm= zalo= skipped=`), không token/số điện thoại/nội dung. Thiết bị của tenant khác không bao giờ được chạm (mỗi tenant một DB; worker truyền DB của đúng tenant).

Payload (hợp đồng với web và ứng dụng khách; đối chiếu `ConnectLink.fromPushData`/`toWebLink` ở erp-mobile-connect):
- Web Push (JSON): `{type: "connect.message", tag: "connect:<mã-dn>:<id>", title, body, tenantCode, conversationId, url: "/<mã-dn>/chat/<id>", icon}`; service worker `connect-sw.js` hiện thông báo (không hiện khi khách đang nhìn trang), bấm: chuyển tab cổng đang mở tới `url` và lấy tiêu điểm, không có thì mở cửa sổ mới; chỉ nhận đường dẫn tương đối của chính cổng.
- FCM: `notification {title, body}` + `data {type: "connect.message" | "connect.notice", module: "connect", tenantCode, conversationId, targetId, deepLink: "/<mã-dn>/chat/<id>", unread?}` + `tag`. Ứng dụng: `type` bắt đầu `connect.` (không phải `connect.inbox.`) → đổi sang doanh nghiệp `tenantCode` rồi mở `conversationId`, kể cả khi app đóng. Gói gỡ thông báo: `type: "chat.read", action: "cancel", conversationId, tag`.
- Đăng ký: `GET push/config` (khoá VAPID công khai, cùng khoá `WEB_PUSH_VAPID_*` của chat nội bộ), `POST devices` (kind webpush|fcm), `POST devices/remove` khi đăng xuất, cổng tự làm mới đăng ký mỗi lần mở khi đã cho phép; ngắt thiết bị/đăng xuất thu hồi thiết bị gắn phiên.

Biến môi trường cho kênh này: `WEB_PUSH_VAPID_PUBLIC_KEY`, `WEB_PUSH_VAPID_PRIVATE_KEY`, `WEB_PUSH_SUBJECT` (đã có, không thêm VAPID mới; không đặt thì khoá lưu trong DB mỗi tenant như chat nội bộ), `FIREBASE_SERVICE_ACCOUNT` (worker), `CONNECT_SECRET_KEY` (worker VÀ api, giống nhau; dùng cho Zalo), `CONNECT_PORTAL_ORIGIN`, `ZALO_ZNS_URL`/`ZALO_OAUTH_URL` (tuỳ chọn). Thông báo cho NHÂN VIÊN về khách: người phụ trách, người được giao và thành viên nhóm (khách chưa phân công: người giữ `connect.inbox.shared`); nhân viên ngoài phạm vi không nhận (có test).

#### 4.3.12. Rà soát bảo mật độc lập: đã đóng và còn hoãn

Đã đóng (có test ở `connect-security.integration.spec.ts`, `connect-scope.integration.spec.ts`, `connect-push.integration.spec.ts`):
- **C1 tải tệp**: URL tải lên ký `content-length` đúng dung lượng khai báo; hoàn tất lệch dung lượng thì XOÁ object và bản ghi; job `ConnectMaintenance` (API, 6 giờ/lần) xoá tệp xin tải mà không hoàn tất/không gắn tin quá 24 giờ (bản ghi + object), phiên khách hết hạn >30 ngày và dữ liệu hết hạn ở DB nền tảng (ghép thiết bị, yêu cầu OTP, nhật ký OTP, phiên danh tính); `ActionLimiter` giới hạn theo (tenant, tài khoản) qua Valkey: tin 60/phút, tải tệp 30/10 phút, cảm xúc 120/phút, chỉnh sửa nhóm (ghi chú, bình chọn, ảnh, tên) 30/giờ; `guestFileMaxMb` áp thật cho khách vãng lai (T4, T5, L6).
- **C2 nhắn riêng**: từ nhóm hoặc bằng `connect.customer.message` tạo hội thoại 1-1 RIÊNG (`conversations.peer_staff_id`) cho (nhân viên, khách), KHÔNG thêm nhân viên vào hội thoại chính của người phụ trách; người phụ trách chỉ được báo. Giao trao đổi/mời đồng nghiệp (có chủ ý) vẫn thấy lịch sử. Danh bạ tìm rộng chỉ trả id và tên với khách ngoài phạm vi (không người phụ trách, mức chia sẻ, số điện thoại, khả năng liên lạc).
- **C3 link cá nhân**: gắn thiết bị đầu tiên (xem mục 3), hạn 48 giờ, trạng thái hiển thị cho nhân viên.
- **T1**: "đang nhập" của khách chỉ tới phòng riêng của các nhân viên API trả về, không phát vào phòng công ty.
- **T2**: nginx (cả `nginx.conf` và `nginx.docker.conf`) có server block riêng cho `connect.svndts.com` (đổi `server_name` nếu `CONNECT_PORTAL_HOST` khác): chỉ `/api/connect/`, `/realtime/socket.io`, Next (giao diện khách, `/.well-known`); `/api/*` khác, `/livekit`, `/realtime/*` khác trả 404. Cả hai server block ghi đè `X-Forwarded-Host` bằng `$host` (client không giả được host cổng khách). Cần deploy lại gateway.
- **T3**: `captchaToken` đi qua mọi yêu cầu OTP (đăng nhập, nâng cấp, đổi số, xoá) nên bật `TURNSTILE_ENFORCE=true` ở production không làm gãy luồng; giới hạn IPv6 theo /64; kiểm hạn mức số khách TRONG giao dịch sau khoá tư vấn (không còn TOCTOU).
- **T5**: `lockSeconds` áp thật (sai quá số lần thì khoá số điện thoại đó, không xin được mã mới trong thời gian khoá).
- **T6**: màn duyệt ghép thiết bị hiện tên máy, địa chỉ đã che (203.0.113.x) và thời điểm; bắt gõ lại mã; cảnh báo "Chỉ duyệt máy của chính bạn".
- **T7**: phản hồi xin OTP được cân bằng thời gian (tối thiểu `CONNECT_OTP_MIN_RESPONSE_MS`, mặc định 1500 ms ở production, 0 ở môi trường khác) nên không dò được số đã có danh tính qua độ trễ.
- **T8**: đổi số cần HAI mã (số mới và SỐ CŨ): `identity/phone/request` trả `requestId` + `oldRequestId`; `identity/phone/verify` nhận `{requestId, code, oldRequestId, oldCode}`.
- **T9**: link nhóm chỉ do trưởng/phó nhóm hoặc người quản lý nhóm tạo; bật duyệt mặc định (nếu nhóm chưa chỉnh); khách vào bằng link chỉ thấy tin từ lúc tham gia (`cleared_seq`).
- **L2** (bỏ trạng thái chung `guestDays`), **L3** (service worker chỉ nhận đường dẫn bắt đầu bằng `/` không phải `//`), **L7** (`ZALO_ZNS_URL`/`ZALO_OAUTH_URL` phải https ở production), **L9** (token thiết bị đang gắn với khách khác không giành lại được, 409), **L10** (`portal/:tenantCode` giới hạn 120 lần/phút/IP), **L6** (retention + chỉ mục `previous_refresh_hash`).
- **L8**: migration core 0061–0064 và platform 0031 CHƯA áp ở DB nào (prod chưa áp), nên các sửa được ghi thẳng vào file migration (không thêm migration mới).

Hoãn (có lý do): **L1** bỏ mã nhân viên khỏi DTO khách (cảm xúc/ghim/nhắc tên) và seq theo hội thoại: mã nhân viên đã hiện ở `senderId` của chính tin nhân viên gửi và bộ đếm seq toàn tenant không lộ nội dung; đổi cần đổi hợp đồng với mobile, làm cùng đợt mobile. **L4** thu hẹp CSP: `img-src https:` và `connect-src https:` cần vì URL tệp ký trỏ tới kho đối tượng (máy chủ MinIO/S3) chưa biết cố định; `unsafe-inline` cho script do Next cần; thu hẹp khi có host kho cố định. **L5** khách bị chặn tạo lại tài khoản qua link chung: khách vãng lai không có danh tính ổn định (chỉ IP, đã có giới hạn tốc độ); khách đã xác minh số bị chặn theo danh tính.

Biến môi trường mới (đợt giao diện 18/12): `CONNECT_ANDROID_SHA256` (web; vân tay app Android cho App Links của cổng khách, cách dấu phẩy; trống thì `assetlinks.json` trả `[]`), `CONNECT_APP_IOS_URL` thêm ở web (thanh "Mở trong app" của Safari; trống = app chính thức).
Biến môi trường mới (đợt trước): `CONNECT_OTP_MIN_RESPONSE_MS` (api, mặc định 1500 ở production), `CONNECT_MAX_FILE_MB` (đã có), `TURNSTILE_ENFORCE` (api; bật ở production).

### 4.4. Super admin (`/api/platform/v1/connect-admin`, chỉ web)

`GET` (tổng quan, KHÔNG có bí mật) · `PUT zalo` (ghi-chỉ App Secret/refresh token) · `POST zalo/refresh` · `POST zalo/test` · `PUT settings` (kênh Zalo, thông số OTP, khách vãng lai) · `GET|PUT tenants/:id/overrides`.

## 5. Dữ liệu và migration (CHƯA áp vào DB nào)

| File | Nội dung |
|---|---|
| `migrations/tenant/core/0061-connect-tai-khoan-khach.sql` | tài khoản khách (`verification guest|verified`, `identity_id`), định danh số điện thoại, lời mời (cá nhân/chung/nhóm), phiên, thiết bị, `otp_ledger` |
| `0062-connect-hoi-thoai.sql` | hội thoại direct/group, thành viên, tin nhắn, tệp, đã đọc |
| `0063-connect-quan-ly-hoi-thoai.sql` | phân công, nhãn, ghi chú nội bộ, audit |
| `0067-connect-goi-khach.sql` | thẻ cuộc gọi (`kind = 'call'`, `call_meta`, một thẻ mỗi callId), `voip_token`/`apns_sandbox` cho thiết bị khách. Chạy TRƯỚC api/worker mới |
| `0064-connect-chat-ngang-bang.sql` | trả lời/sửa/thu hồi/nhắc tên, cảm xúc, ghim, tuỳ chọn hội thoại, vai trò nhóm, thiết lập nhóm, yêu cầu vào nhóm, ghi chú nhóm, bình chọn |
| `0069-chat-tra-loi-anh.sql` | cột `messages.reply_to_attachment_id` (có thể rỗng) ở cả `chat_schema` và `connect_schema`: trả lời đúng một ảnh trong album. Api đọc qua `to_jsonb` nên DB chưa chạy vẫn chạy (trích ảnh đầu); chạy TRƯỚC api mới để lưu được ảnh đã chọn |
| `migrations/platform/0031-svn-connect.sql` | cấu hình Zalo OA (mã hoá), thông số OTP, ghi đè theo tenant, nhật ký OTP, danh tính khách, phiên danh tính, OTP, ghép thiết bị, audit danh tính |

Bảng `0064` cho nhóm vai trò/thiết lập/ghi chú nhóm/bình chọn/yêu cầu vào nhóm đã có nhưng API/giao diện chưa làm (xem mục 9).

## 6. Hạn mức và tính năng ở Super admin (không hard-code)

Danh mục `tenant-limits-catalog.ts`: tính năng `feature.connect` (mặc định TẮT, bật cho từng công ty), hạn mức `connect_customers_total`, `connect_otp_day` (theo ngày, giờ VN),
`connect_otp_month`, `connect_file_max_mb`, `connect_storage_mb`. Trang `/platform/connect`: App ID, OA ID, mẫu OTP, App Secret và refresh token (ghi-chỉ), trạng thái token,
"Làm mới ngay", "Gửi thử", công tắc Zalo, hạn mã/số lần thử/giãn cách/khoá tạm/giới hạn theo số và IP, số ngày phiên vãng lai, tệp tối đa vãng lai, giới hạn "Bắt đầu" theo IP.
Ghi đè theo công ty (`tenants/:id/overrides`): hạn mã, số lần thử, giãn cách gửi lại, cho phép khách vãng lai, "tệp nhạy cảm chỉ gửi khách đã xác minh" (cờ đã lưu; chưa gắn vào luồng gửi tệp, xem mục 9). Giao diện cho phần ghi đè theo công ty chưa có (dùng API).

## 7. Zalo OA (CHƯA kiểm với Zalo thật)

Trang tài liệu `developers.zalo.me` là ứng dụng một trang nên công cụ đọc web không lấy được nội dung; phần dưới viết theo hiểu biết về Open API và SDK bên thứ ba, KIỂM BẰNG MÁY CHỦ GIẢ:
- Gửi ZNS theo mẫu: `POST https://business.openapi.zalo.me/message/template`, header `access_token`, JSON `{phone: "84...", template_id, template_data: {<tên tham số>: mã}, tracking_id}`.
- Làm mới token: `POST https://oauth.zaloapp.com/v4/oa/access_token`, header `secret_key`, form `refresh_token`, `app_id`, `grant_type=refresh_token`; refresh token dùng một lần, mỗi lần cấp mới (khoá dòng DB nên nhiều replica không làm mới trùng).
- Địa chỉ đổi được bằng `ZALO_ZNS_URL`, `ZALO_OAUTH_URL`; `ZALO_ZNS_MODE=development` bật chế độ thử của Zalo.
- Mẫu OTP của ZNS không được có link/nút: lời mời "bấm là vào" và tin "bạn có tin nhắn mới" phải dùng mẫu giao dịch khác (CHƯA làm; chỗ cắm là `OtpProvider`/`ZaloOaService`).
- Việc cần làm khi có OA: nhập ở `/platform/connect`, bấm "Gửi thử" tới số thật, đối chiếu từng điểm trên với tài liệu chính thức rồi mới bật công tắc Zalo.

## 8. Việc hạ tầng bạn cần làm (tôi KHÔNG chạm DNS/Coolify/VPS)

1. DNS: bản ghi A `connect.svndts.com` → `103.146.22.214` (bạn đã tạo).
2. Coolify: thêm domain `connect.svndts.com` vào CÙNG service gateway/web đang phục vụ `erp.svndts.com` (gateway `server_name _` nên mọi host đều vào); bật TLS.
3. Biến môi trường (xem `compose.coolify.yml`, đã thêm khai báo): `CONNECT_SECRET_KEY` (api, ≥ 32 ký tự, tạo MỘT lần, KHÔNG đổi sau khi nhập OA), `CONNECT_SESSION_SECRET` (tuỳ chọn, api và realtime-api giống nhau; trống thì dẫn xuất từ `INTERNAL_SERVICE_TOKEN`),
   `CONNECT_PORTAL_ORIGIN=https://connect.svndts.com` (api, realtime-api), `CONNECT_PORTAL_HOST=connect.svndts.com` (web), `VALKEY_URL` (api; đã khai báo trỏ vào valkey sẵn có), `CONNECT_MAX_FILE_MB` (mặc định 25).
   Thêm `connect.svndts.com` vào `TURNSTILE_EXPECTED_HOSTNAMES` nếu bật Turnstile.
4. Kho tệp: thêm origin `https://connect.svndts.com` vào CORS của bucket/NAS MinIO (khách PUT tệp lên URL ký từ trình duyệt).
5. Nginx: đã thêm `location ^~ /api/connect/` → `platform_api` (nginx.conf và nginx.docker.conf). Đảm bảo gateway chặn `/api/*/internal/v1` từ ngoài như đang làm.
6. Sau deploy: bật `feature.connect` cho từng công ty (Super admin → công ty → tính năng), cấp quyền `connect.*` ở Phân quyền (gói chọn nhanh "Khách hàng (Connect)"), đặt hạn mức OTP/khách.
7. Chạy migrator (áp core 0061-0064, 0067 và platform 0031 (0066 là của nhánh giao diện)) như quy trình deploy thường lệ.
8. Gọi với khách: deploy lại gateway (nginx có `location ^~ /api/connect/v1/calls` → realtime-api, cả hai server block); tuỳ chọn `CONNECT_LIVEKIT_URL` (realtime-api) nếu muốn khách nối LiveKit qua host khác `LIVEKIT_URL`; worker cần `FIREBASE_SERVICE_ACCOUNT`, `APNS_*` (đã có) để đổ chuông app khách.

## 9. Còn dở và chưa kiểm (trung thực)

Chưa làm (có chỗ trong schema/API, KHÔNG phải do cô lập bảo mật):
- Gọi với khách: đã có gọi thoại/video hai chiều có chuông (4.3.7). Chưa kiểm trên máy thật (LiveKit thật, Web Push/FCM/VoIP thật, Safari iOS), chưa gọi trong nhóm, nút "Gọi" ở danh bạ khách vẫn là link họp.
- Zalo "có tin nhắn mới" và gửi link qua Zalo: đã cài sau giao diện (4.3.9) nhưng CHƯA kiểm với Zalo thật (cần OA và mẫu ZNS được duyệt). Web Push/FCM cho khách có bộ gửi ở worker nhưng CHƯA kiểm với dịch vụ push thật.
- Chưa làm: xem trước tệp Office, nút quay video trong cổng khách (nhận và phát video tệp thì có), "đang nhập" hai chiều (socket khách → nhân viên có ở máy chủ nhưng chưa nối giao diện; nhân viên → khách chưa có).
- Cổng khách: PWA mới ở mức vỏ ngoại tuyến + thông báo đẩy (chưa có đồng bộ nền); Turnstile chưa kiểm với khoá thật.
- Quét virus: chỉ có điểm móc `FileScanner` (mặc định không quét, tệp ghi `not_scanned`). Cờ `verifiedOnlyFiles` đã chặn tài liệu của khách chưa xác minh (xem 4.3.6).
- Mobile (agent khác làm theo hợp đồng ở mục 4). Tab "Khách hàng" trong khung chat nội bộ đã có (feature-chat nhận một tab bổ sung, feature-connect đăng ký khi Connect bật và có quyền).
- Giao diện: ghi đè OTP theo công ty trong Super admin, nút "Chia sẻ Zalo", quét QR bằng camera ở máy cũ, ví nhiều doanh nghiệp trên web, nút "Gọi" trong danh bạ khách (chờ LiveKit), service worker offline/PWA đầy đủ.
- Trợ lý desktop: nhận thông báo `connect.*` như thông báo chuông thường; chưa kiểm trên máy Windows thật, không sửa Rust.

Chưa kiểm được: Zalo thật (OTP/ZNS/token), DNS/subdomain thật, đầu-cuối với worker/RabbitMQ/MinIO thật, socket thật qua nginx, Turnstile thật, trình duyệt thật (chưa chụp ảnh giao diện).
