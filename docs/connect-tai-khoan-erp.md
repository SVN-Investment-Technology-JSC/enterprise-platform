# ERP Connect: nhân viên ERP làm khách của doanh nghiệp khác bằng chính tài khoản ERP

Nhánh `fix/nhom-khach-chi-thanh-vien` (29/12/2026). Chưa push, chưa deploy. Phương án gốc: `NGUYEN-ANH-FUEL/phuong-an-chat-lien-doanh-nghiep.md` (mục 7, 8).
Hợp đồng: `packages/contracts/connect/src/lib/connect-partner.ts` (cầu nối), `connect-invite-groups.ts` (đợt 3).

## 1. Đã chốt

- Công ty A và B đều dùng ERP. Nhân viên B mời bằng link / QR / mã như mời khách thường (không có "đối tác", không cần quản trị duyệt).
- Nhân viên A mở link khi đang đăng nhập ERP A: dùng LUÔN tài khoản ERP, vào chat ngay, không tạo tài khoản SĐT, không đăng xuất ERP. Nhiều công ty cùng lúc được.
- Không nhãn nào phân biệt (yêu cầu 29/12 chiều): phía B người đó hiện chỉ bằng tên như mọi khách; phía A hội thoại nằm lẫn trong tab Khách hàng, chỉ tên, không
  nhãn công ty, không bộ lọc riêng.
- Nghỉ việc: giữ liên kết, B tự khoá khách như mọi khách. Người đã nghỉ không đăng nhập ERP A được thì cũng không vào B qua ERP được.

## 2. Mô hình

| Thứ | Ở đâu | Ghi chú |
|---|---|---|
| Liên kết người dùng ERP ↔ danh tính khách | `connect_platform_schema.connect_identity_erp_links` (platform 0043) | `identity_id`, `tenant_id` (công ty A), `user_id` (`core_schema.users` của A), `created_at`, `revoked_at`; một liên kết đang hiệu lực mỗi người dùng và mỗi danh tính |
| Danh tính khách | `connect_identities` | Tạo lần đầu nhận lời mời: KHÔNG số điện thoại, KHÔNG mật khẩu (từ 0036 cho phép), tên = tên ERP |
| Tài khoản khách ở B | `connect_schema.customer_accounts` (DB của B) | Tạo bằng đúng luồng vào doanh nghiệp của tài khoản chung (`ConnectAccountService.joinCompany`): link cá nhân nhận đúng khách nhân viên tạo sẵn, link chung/QR công ty tạo khách mới, link nhóm vào nhóm / chờ duyệt, link đồng nghiệp áp quyền/CRM và chờ duyệt. `verification = 'verified'` (ERP đã xác thực), không có Zalo vì không có số |
| Phiên khách ở B | `connect_schema.customer_sessions` | Phiên THẬT (thiết bị `SVN ERP (<mã công ty A>)`, `source = 'erp'`, hạn 10 năm, không thẻ nào cấp ra ngoài). Một phiên dùng lại cho mọi request; B thu hồi phiên thì lần sau tạo phiên mới; B khoá khách thì 403. Ghi nhật ký truy cập (NĐ 147) khi tạo phiên |

Cầu nối: `/api/platform/v1/connect/partner/<mã-dn>/<đường>` → route KHÁCH `/api/connect/v1/<đường>` (cùng thân, cùng phản hồi). `ConnectPartnerRouter`
(`packages/platform/connect/src/lib/connect-partner.controller.ts`): xác thực JWT NHÂN VIÊN (401) → đường trong `CONNECT_PARTNER_ROUTES` (404) → CSRF nhân viên cho request
ghi (`x-csrf-token` = cookie `ep_csrf`; Bearer miễn) → dựng `CustomerPrincipal` của B ở máy chủ (chưa liên kết / chưa là khách / công ty của chính mình / B tắt Connect: 404;
bị khoá: 403 `company_blocked`) → đổi đường nội bộ. Từ đó mọi kiểm tra của route khách (thành viên hội thoại, quyền cổng, giới hạn tốc độ) chạy như khách thường. Tenant
không bao giờ lấy từ client (mã trên đường dẫn chỉ dùng được khi chính người dùng ERP đó là khách ở đó); thẻ khách gửi kèm bị bỏ qua.

## 3. API cho mobile (và web)

Mọi route: thẻ NHÂN VIÊN. App: `Authorization: Bearer <JWT nhân viên>` (miễn CSRF). Web: cookie `ep_access` + `x-csrf-token` cho request ghi. Lỗi `{ statusCode, code?, message }`
(tiếng Việt). Công ty của người gọi phải bật `feature.connect` (như mọi route Connect của nhân viên; tắt: 403). DB nền tảng chưa chạy 0043: 503 `partner_not_ready`.

### 3.1. Route riêng (`/api/platform/v1/connect/partner`)

| Route | Thân / truy vấn → phản hồi | Lỗi |
|---|---|---|
| `GET preview?tenantCode=&invitationCode=` | → `PartnerInvitePreview { tenantCode, tenantName, invitation: { kind: 'tenant'\|'group'\|'colleague', label, inviterName, requireApproval } \| null, member, displayName }` | 404 doanh nghiệp; 409 `own_company` / `personal_invite`; 429 |
| `POST join` | `PartnerJoinBody { tenantCode?, invitationCode, via?: 'link'\|'qr'\|'code' }` (bỏ `tenantCode` khi là mã gõ tay ABC-7K2Q) → `PartnerJoinResponse { tenantCode, tenantName, conversationId, directConversationId, pending, pendingKind: 'colleague'\|'group'\|null, customerId, created }` | 400 thiếu mã; 404 lời mời hết hạn (và chưa là khách); 409 `own_company`, `personal_invite`, `account_already_linked` (link cá nhân đã gắn người khác); 403 `company_blocked`; 429 |
| `GET tenants` | → `{ tenants: PartnerTenant[] }` (`tenantCode, tenantName, logoUrl, unread, customerId`), trừ công ty của mình, chỉ doanh nghiệp đang bật Connect và mình còn hoạt động | |
| `GET conversations` | → `PartnerConversationsResponse { items: PartnerConversation[] (DTO khách `ConnectConversationView` + `tenantCode, tenantName, customerId`), unreadTotal, tenants }`, mới nhất trước, tối đa 30 doanh nghiệp | |

`pending`: `colleague` = lời mời đồng nghiệp bật duyệt (chưa có hội thoại nào, chờ duyệt rồi mới có 1-1); `group` = link nhóm cần duyệt (đã có 1-1 ở `directConversationId`).
Đã là khách mà lời mời hết hạn: `join` vẫn mở lại 1-1 (không tạo gì mới).

### 3.2. Route khách qua cầu nối (`/api/platform/v1/connect/partner/<mã-dn>/<đường>`)

Thân và phản hồi giống hệt `/api/connect/v1/<đường>` (docs/svn-connect.md mục 4.2, 4.3.5, 4.3.6, docs/svn-connect-mau/w3-moi-nhom.md mục 3). Cho phép (`CONNECT_PARTNER_ROUTES`):

- `chat/...`: hội thoại, tin, gửi, đã đọc, tìm, tệp (`chat/attachments/uploads` → PUT URL ký → `chat/attachments/:id/complete`, `chat/attachments/:id/url`), cảm xúc, ghim,
  chuyển tiếp, xoá/ẩn, rời/giải tán nhóm, `group-info`, `group-settings`, `group-notes`, `polls`, `group-meta`, `invite-links`, `member-tree`, `members/remove`, `events`,
  ảnh nhóm, ảnh nhân viên, tin đã lưu, `chat/erp-refs`, thẻ ERP, `viewing`, `shared`, xuất PDF…
- `me` (GET/PATCH), `me/notifications`, `push/config`, `devices`, `devices/remove`
- `colleague-invites`, `colleague-invites/options`, `colleague-invites/:id`, `colleague-requests`, `colleague-requests/mine`, `colleague-requests/:id/approve|reject`, `colleagues`
- `groups/new-options`, `groups` (POST, có `askOwner`)
- `meetings`, `meetings/config`, `meetings/<uuid>`, `meetings/<uuid>/cancel`, `me/call-prefs` (họp online phía khách, 29/12; vào phòng/gọi: 3.4b)

Từ 29/12 cũng đi qua `chat/...`: nhắc hẹn `chat/reminders/...` (svn-connect.md 4.3.16), vị trí trực tiếp `chat/conversations/:id/messages/:messageId/location[/stop|/trail]`,
trạng thái trực tuyến `chat/presence`.

Còn lại (đăng nhập, `account/*`, `identity/*`, `auth/*`, ghép máy, phiên, vùng Cá nhân, đơn hàng) trả 404; gọi thoại/video đi realtime-api (3.4b). Mã của mình trong DTO (`senderId`, `people.id`) là
`customerId` của doanh nghiệp đó (từ `join`/`tenants`).

### 3.3. Thông báo đẩy

App đăng ký FCM cho TỪNG doanh nghiệp: `POST partner/<mã-dn>/devices { kind: 'fcm', token, platform: 'android'|'ios' }` (cùng thân như khách), gỡ: `POST partner/<mã-dn>/devices/remove`.
Thiết bị gắn với phiên cầu nối ở B, nên worker của B gửi về đúng app: `data { type: 'connect.message'|'connect.notice', module: 'connect', tenantCode: <B>, conversationId, deepLink: '/<B>/chat/<id>' }`.
App nhận `tenantCode` thuộc `partner/tenants` thì mở khung chat phía khách của doanh nghiệp đó (gọi `partner/<B>/chat/conversations/<id>`), không đổi phiên. B thu hồi phiên
(hiếm) thì thiết bị bị tắt: đăng ký lại mỗi lần mở app. Cuộc gọi đến: worker của B đổ chuông thiết bị FCM/VoIP đăng ký bằng cầu nối như mọi khách (`connect.call.push.v1`).

**Web ERP và trợ lý máy tính (29/12)**: không đăng ký thiết bị nào ở B (khoá VAPID và service worker của cổng khách khác ERP). Thay vào đó:
1. Worker của B gửi đẩy cho khách như thường (`ConnectPushDispatcher`, đúng luật: thành viên, tắt tiếng / @nhắc, đang xem thì bỏ, ẩn xem trước theo cài đặt của B và của khách),
   rồi với các khách ĐƯỢC BÁO mà đứng sau là người dùng ERP (liên kết platform 0043 chưa thu hồi, danh tính + công ty A còn hoạt động, A ≠ B) phát sự kiện tích hợp
   `connect.partner.notice` với **tenant = A** (`packages/platform/connect/src/lib/connect-partner-push.ts`). Mã sự kiện ổn định theo (sự kiện gốc, người nhận) nên B thử lại
   không báo hai lần. Thân `ConnectPartnerNoticePayload { userId, tenantCode: <B>, tenantName, conversationId, sourceEventId, kind: 'message'|'notice', title, body }`.
2. Worker của A (hàng đợi `core.chat.push.v1`): Web Push tới trình duyệt ERP của đúng người đó (đăng ký Web Push của chat nội bộ, `chat-sw.js`): `{ type: 'chat.message',
   tag: 'ep-chat-x:connect:p~<B>~<id>', external: true, conversationId: 'p~<B>~<id>', url: '/dashboard#chat/khach/p~<B>~<id>' }` — cùng thẻ với thông báo trang tự tạo
   nên không trùng; trang đang mở thì service worker không hiện (trang tự báo bằng toast khi số chưa đọc tăng). KHÔNG gửi FCM (app đã nhận FCM của B ở trên → không trùng).
3. realtime-api: thông báo trợ lý máy tính loại `chat` (`id: xp:<sự kiện gốc>`, `link: /dashboard#chat/khach/p~<B>~<id>`). Trợ lý không cần đổi: `chat::target_from_link`
   đã nhận `/dashboard#chat/khach/<id>` và `valid_thread_id` cho phép `~`; trang `/desktop/chat?conversation=p~<B>~<id>` tự mở mục ngoài. Máy đã có trợ lý thì web không đăng
   ký Web Push (`isWebPushHandledByAssistant`): chỉ trợ lý báo.

Mobile không cần làm gì thêm cho phần này (vẫn FCM qua `partner/<mã-dn>/devices`); nếu app có nhận `connect.partner.notice` thì bỏ qua.

### 3.4. Realtime

Socket NHÂN VIÊN (cookie hoặc `auth.token` như hiện tại) tự vào thêm phòng `connect:customer:<B>:<customerId>` của mọi doanh nghiệp mình là khách (realtime-api hỏi
`GET /api/platform/internal/v1/connect/partner-rooms/:tenantId/:userId` bằng mã dịch vụ). Làm mới mỗi 5 phút; vừa `join` xong thì client gửi `connect.partner.refresh` (không
thân, tối đa một lần / 5 giây). Sự kiện nhận thêm: `connect.customer.changed` (tín hiệu chỉ id, `tenantId` = B → tải lại qua cầu nối), `connect.typing`. Gõ phía khách:
gửi `connect.typing { conversationId, tenantCode: <B> }` (máy chủ chỉ nhận khi socket đã vào phòng khách của mình ở B).

CUỘC GỌI phía khách: bản gốc `call.incoming` / `call.state` KHÔNG tới socket nhân viên (màn cuộc gọi nội bộ của ERP nghe `call.*`, không được đổ chuông lạ). Socket nhân viên
vào thêm phòng `connect:partner-call:<B>:<customerId>` (chỉ socket nhân viên vào) và nhận bản bọc **`connect.partner.call`**: bao thư `{ event: 'connect.partner.call',
tenantId: <B>, userId: <customerId của mình ở B>, data: { type: 'call.incoming' | 'call.state', data: <CallIncoming | CallState bản của khách> } }`. App/web lọc theo
`userId` = `PartnerTenant.customerId` để biết doanh nghiệp nào (hoặc `data.data.connect.tenantCode`). Khách đó nhận ở thiết bị khác (tab, trợ lý, app) → `call.state` mới
tới mọi thiết bị, các máy còn lại tắt chuông (cuộc gọi đến chỉ còn `invited` ở máy chưa nhận).

### 3.4b. Gọi thoại/video và họp online qua cầu nối (29/12)

realtime-api, gốc **`/api/realtime/v1/connect-partner/<mã-dn>/calls`** (`connectPartnerCallRestRoot`), cùng thao tác, thân và phản hồi với REST gọi của khách
`/api/connect/v1/calls` (docs/svn-connect.md 4.3.7, `ERP-local/connect-goi-hop-dong.md`):

| Route | Ghi chú |
|---|---|
| `GET config` | `{ enabled, maxParticipants, liveKitUrl }` — `liveKitUrl` là LiveKit của ERP (`LIVEKIT_URL`), không phải của cổng khách |
| `POST` (gốc) `{ conversationId, media: 'audio'\|'video' }` | gọi doanh nghiệp B trong hội thoại của mình ở B → `CallStartResponse` (cuộc gọi + thẻ LiveKit) |
| `GET ringing` | cuộc đang đổ chuông cho mình ở B (nhặt chuông khi mở app / trang hiện lại / socket nối lại) |
| `POST :callId/accept\|decline\|end\|heartbeat\|token\|events\|add` | như của khách; `accept` ở máy khác rồi: 409 `answered_elsewhere` |
| `POST meetings/:meetingId/join` | vào phòng họp gắn hội thoại ở B (`not_started` khi chưa có nhân viên) |

Xác thực: phiên ERP của CHÍNH người dùng (cookie `ep_access`, như `/api/realtime/v1/calls`; app gửi cookie đó trong header như các route cuộc gọi khác của realtime-api). Thẻ khách
`cx1` không bao giờ dùng được ở đây. B lấy theo mã trên đường dẫn và CHỈ dùng được khi người dùng đang là khách ở đó (danh sách `partner-rooms`, nhớ 20 giây; rỗng không nhớ),
không thì 404; khách được dựng ở máy chủ `{ tenantId: B, customerId }`. Mỗi phiên ERP là một "thiết bị" của khách (`erp:<phiên>`). `Origin` lạ: 403; không có `Origin` (app): được.
Mã: `apps/realtime-api/src/app/realtime-connect-partner-calls.controller.ts`.

Họp online phía khách (danh sách, tạo khi B cho khách tạo, xem, huỷ, thiết bị mặc định) đi cầu nối api như mọi route khách: thêm vào `CONNECT_PARTNER_ROUTES`
`meetings`, `meetings/config`, `meetings/<uuid>`, `meetings/<uuid>/cancel`, `me/call-prefs`. Vào phòng / nhịp tim / rời / xin lại thẻ: realtime-api ở trên.

Web/trợ lý: `PartnerCallHost` (gắn cạnh tab con Khách hàng, `chat-tab.tsx`) dựng mỗi doanh nghiệp một bộ cuộc gọi của khách (`CustomerCallProvider` với
`partnerCallApi(<mã>)` + sự kiện `connect.partner.call` từ socket chung, KHÔNG mở socket khách); khung chat phía khách có nút Gọi thoại / Gọi video (khi B bật gọi) và
Họp online (khi B bật họp): danh sách họp và phòng họp mở đè trong ERP (`CustomerMeetingsPage`, `CustomerMeetingRoom`).

Mobile: dùng đúng các route trên (mã doanh nghiệp từ `partner/tenants`) + sự kiện `connect.partner.call` ở socket nhân viên; push cuộc gọi đến đã có (3.3). Màn cuộc gọi
dùng lại màn cuộc gọi của khách (`CallState` bản của khách, `me` = `customerId` của doanh nghiệp đó).

### 3.5a. Trạng thái trực tuyến

- Phía khách qua cầu nối: `GET partner/<mã-dn>/chat/presence?conversationIds=<id>,…` (như `/api/connect/v1/chat/presence`, docs/svn-connect.md mục 4.3.15): nhân viên của B
  đã hiện với mình trong hội thoại 1-1. Không có tín hiệu đẩy: hỏi lại định kỳ (web 30 giây khi trang hiện, khi socket nối lại).
- Socket nhân viên của A đang ở phòng khách của B thì A được tính là KHÁCH ĐANG TRỰC TUYẾN ở B (không gian `connect:<B>`, mỗi doanh nghiệp một khoá; rời phòng / ngắt
  kết nối là ngoại tuyến sau ~8 giây). Nhân viên B thấy theo cài đặt riêng tư của danh tính đó (mặc định hiện).

### 3.5. Đường dẫn và mã mục

- Trang ERP nhận lời mời: `<ERP>/connect/nhan-loi-moi#<mã-dn>/<moi|chung|nhom>/<mã>[/qr|/code]` (`partnerAcceptHash`, `parsePartnerAcceptHash`). Cổng khách có nút
  "Vào bằng tài khoản ERP" trỏ về đây (`CONNECT_ERP_ORIGIN` của web). Chưa đăng nhập: `/login?next=/connect/nhan-loi-moi`, lời mời giữ ở sessionStorage 30 phút.
- Ô "Nhập link mời" (tab Khách hàng ⋯): `parseConnectInviteInput` nhận link cổng khách (kể cả `?v=qr`), đường tương đối, mã gõ tay.
- Mục danh sách chat web: `p~<mã-dn>~<id hội thoại>` (`partnerItemId`); hash `#chat/khach/p~<mã-dn>~<id>` mở đúng hội thoại.

### 3.6. Gộp tài khoản khách bằng SĐT vào tài khoản ERP (29/12)

Người dùng ERP đã là khách của vài doanh nghiệp bằng tài khoản SĐT (số + mật khẩu) thì gộp vào tài khoản ERP: đăng nhập tài khoản SĐT MỘT lần từ ERP (tab Khách hàng ⋯ →
**Gộp tài khoản khách**: số + mật khẩu → danh sách doanh nghiệp → **Gộp**). Mã: `packages/platform/connect/src/lib/connect-identity-merge.ts` (`planIdentityMerge`,
`ConnectIdentityMerge`, `PgIdentityMergeRepo`), route `connect-identity-merge.controller.ts`, giao diện `packages/features/connect/src/lib/partner-merge.tsx`.

| Route (thẻ NHÂN VIÊN; cookie thì `x-csrf-token`, Bearer miễn) | Thân → phản hồi | Lỗi |
|---|---|---|
| `POST partner/merge-preview` | `PartnerMergeBody { phone, password }` → `PartnerMergePreview { status: 'ready'\|'already'\|'conflict'\|'linked'\|'unsupported', phoneMasked, displayName, companies: PartnerMergeCompany[], conflicts: PartnerMergeCompany[] }` (`PartnerMergeCompany { tenantCode, tenantName, ownCompany }`; `companies` = doanh nghiệp đang hoạt động của tài khoản SĐT). Không đổi gì | 400 `merge_login_failed`; 429; 403 Connect tắt; 503 `partner_not_ready` |
| `POST partner/merge` | `PartnerMergeBody` → `PartnerMergeResponse { already, movedTenants, companies }` (`companies` = mọi doanh nghiệp của tài khoản sau gộp, `ownCompany` = công ty của mình) | 400 `merge_login_failed`; 409 `merge_conflict` (thân có `conflicts: PartnerMergeCompany[]`), `merge_linked`, `merge_unsupported`; 429; 503 |

- Sai số/mật khẩu, tài khoản không có/đã xoá, đang bị khoá tạm: MỘT lỗi chung 400 `merge_login_failed` "Số điện thoại hoặc mật khẩu không đúng." (KHÔNG phải 401: 401 ở route nhân
  viên nghĩa là phiên ERP hết hạn, client sẽ làm mới phiên). Cùng giới hạn của đăng nhập khách (theo IP, theo số, khoá 15 phút sau 10 lần sai) + 10 lần / 15 phút theo người
  dùng ERP. Không cấp phiên khách nào; nhật ký danh tính `account.login-erp-merge`.
- Kết quả: liên kết ERP trỏ sang tài khoản SĐT (giữ số, mật khẩu, phiên, vùng Cá nhân; vẫn đăng nhập bằng SĐT như cũ). Doanh nghiệp đã vào bằng ERP chuyển sang tài khoản SĐT:
  tài khoản khách ở doanh nghiệp đó GIỮ NGUYÊN mã (hội thoại, nhóm, vết người mời, CRM, quyền, phiên cầu nối, thiết bị nhận đẩy không đổi), chỉ đổi `identity_id`; dòng
  `connect_identity_tenants` (vết người mời) đi theo. Số điện thoại KHÔNG chép sang các doanh nghiệp đó. Danh tính không số cũ chuyển `left` (giữ dòng). Doanh nghiệp của tài
  khoản SĐT hiện ngay ở tab Khách hàng (trừ công ty của mình: vẫn chỉ vào bằng SĐT). Gọi `merge` lại: `already: true`, không đổi gì.
- Từ chối: cả hai cùng là khách của một doanh nghiệp (kể cả đã rời / bị khoá) → 409 `merge_conflict` kèm danh sách, KHÔNG đổi gì; tài khoản SĐT đã gắn tài khoản ERP khác →
  `merge_linked`; danh tính ERP có số/mật khẩu/vùng Cá nhân (không do cầu nối tạo) → `merge_unsupported`.
- An toàn khi lỗi (không có giao dịch xuyên DB): một giao dịch nền tảng khoá liên kết (cùng khoá tư vấn của `ConnectErpLinks.ensure`) và hai danh tính; từng doanh nghiệp đổi
  trong giao dịch của DB đó (chỉ mục duy nhất `customer_accounts(identity_id)` chặn nếu nền tảng lệch → 409); xong mới chuyển dòng nền tảng, đổi liên kết, ghi nhật ký
  (`identity.erp-merge`, `identity.merged-into` ở nền tảng; `customer.identity-merge` ở DB doanh nghiệp) rồi COMMIT. Lỗi giữa chừng: trả các doanh nghiệp đã đổi về như cũ
  (trừ khi nền tảng thật ra đã COMMIT); gọi lại được.
- Mobile: thêm mục "Gộp tài khoản khách" ở menu tab Khách hàng, gọi hai route trên bằng Bearer nhân viên; xong thì tải lại `partner/tenants`, `partner/conversations` và đăng ký
  lại FCM cho các doanh nghiệp mới (3.3). Không có sự kiện realtime riêng (web gửi `connect.partner.refresh` để socket vào phòng mới).

### 3.7. Quản trị A: xem và thu hồi liên kết (chỉ web)

Chỉ quản trị công ty (vai trò quản trị hoặc `tenant.manage`; người khác 403). Giao diện: Cài đặt Khách hàng › "Tài khoản ERP làm khách nơi khác" › Xem.
Hợp đồng: `packages/contracts/connect/src/lib/connect-erp-link-admin.ts`. Không nằm dưới `partner/` (bộ định tuyến cầu nối sẽ hiểu nhầm thành mã doanh nghiệp).

| Route | Phản hồi | Lỗi |
|---|---|---|
| `GET /api/platform/v1/connect/erp-links` | `ConnectErpLinkAdminList { links: [{ userId, userName, userEmail, userActive, linkedAt, companies: [{ tenantCode, tenantName, joinedAt, lastUsedAt }] }] }`, liên kết đang hiệu lực của công ty mình, mới nhất trước, tối đa 500 | 403 |
| `POST /api/platform/v1/connect/erp-links/:userId/revoke` (CSRF) | `{ revokedSessions }` | 403; 404 không có liên kết đang hiệu lực của công ty mình |

`lastUsedAt` = lần cuối dùng phiên cầu nối (`customer_sessions.last_used_at`, thiết bị `SVN ERP (<mã công ty A>)`) ở DB doanh nghiệp kia; doanh nghiệp đó lỗi DB thì null.
Thu hồi: `ConnectPartnerBridge.revokeLink` (liên kết `revoked_at`, phiên cầu nối ở mọi doanh nghiệp bị thu hồi) + nhật ký nền tảng `identity.erp-unlink.admin`
(`byUserId`). Tài khoản khách và hội thoại ở doanh nghiệp kia giữ nguyên; người đó mở lại link mời khi đang đăng nhập ERP thì tạo liên kết MỚI (danh tính mới).

### 3.8. Mời đồng nghiệp ERP vào nhóm của doanh nghiệp mình đang là khách (31/12)

Người dùng ERP công ty A đang là khách của B (cầu nối) mở thông tin một NHÓM của B › "Mời đồng nghiệp" → chọn người trong danh bạ ERP của A. Máy chủ tạo MỘT link nhóm có
truy vết (đúng luật link nhóm: trưởng/phó luôn được, thành viên thường khi nhóm bật "Thành viên tạo mã mời" và người vào LUÔN chờ trưởng/phó duyệt; hạn 7 ngày; số lượt =
số người mời được; giới hạn tốc độ `group-link`) rồi báo chuông từng người ở ERP A: `connect.staff.notice` kind `partner_group_invite`, tiêu đề "Lời mời vào nhóm", nội dung
"<tên> mời bạn vào nhóm "<nhóm>" của <B>.", `deepLink` = `/connect/nhan-loi-moi#<mã B>/nhom/<mã>` (trang nhận lời mời 3.1). Người được mời tự bấm nhận bằng tài khoản ERP
(`partner/preview` → `partner/join`); không ai bị đưa vào doanh nghiệp khác khi chưa đồng ý. Nhật ký B: `connect_schema.audit_logs` action `group.erp-invite`
(`detail { partnerTenantId, inviterUserId, userIds, invitationId }`). Hợp đồng: `packages/contracts/connect/src/lib/connect-partner.ts`; dịch vụ: `connect-partner-invite.service.ts`.
Hai route RIÊNG một đoạn (không có đường sau mã, bộ định tuyến cầu nối không bắt):

| Route | Thân / truy vấn → phản hồi | Lỗi |
|---|---|---|
| `GET partner/group-invite-options?tenantCode=&conversationId=` | → `PartnerGroupInviteOptions { canInvite, requireApproval, groupTitle, tenantName, companyName, colleagues: [{ userId, displayName, jobTitle, unitName, status }] }`; `colleagues` rỗng khi `canInvite` = false; không gồm chính mình; tối đa 1000 người đang hoạt động | 400 mã nhóm; 404 chưa là khách của B / không ở trong nhóm; 409 không phải nhóm |
| `POST partner/group-invite` (CSRF) | `PartnerGroupInviteBody { tenantCode, conversationId, userIds (1..20) }` → `PartnerGroupInviteResponse { invited, skipped, requireApproval, expiresAt }` | 400 chưa chọn / quá 20; 403 không được mời; 404 như trên; 429 |

`status`: `available` (mời được), `invited` (đã mời, link còn dùng được — vẫn mời lại được), `pending` (đã nhận lời mời, chờ duyệt), `member` (đã trong nhóm). Người `member`/
`pending`/không còn hoạt động gửi lên thì bị bỏ qua (`skipped`). Danh sách thông báo hợp lệ: `notificationDeepLink` giữ nguyên `/connect/nhan-loi-moi#…` (trước luật `/connect/<id>`).
Trợ lý máy tính: thông báo có link này mở trình duyệt (trang nhận lời mời của web), không cần bản trợ lý mới. Mobile: bấm thông báo mở luồng nhận lời mời có sẵn
(`kConnectPartnerAcceptPath`).

## 4. Đợt 3: khách tạo nhóm biết thêm ai

- `invite_group_settings` (jsonb, không migration): `customerSeesOwner` (mặc định `true`), `customerDirectory { unitIds, userIds }` (mặc định rỗng; phòng ban tính cả nhánh).
  Sửa ở Cài đặt Khách hàng (quản trị): "Khách thấy người phụ trách", "Danh bạ cho khách" (`GET invite-group-settings/directory-options` → `ConnectDirectoryOptions`, chỉ quản trị).
- `GET groups/new-options` thêm `owner` (`ConnectDirectoryPerson`: tên, chức danh, phòng ban), `directory`, `canAskOwner`. `staff` như cũ (người đang trao đổi).
- `POST groups` thêm `askOwner: true` (nút "Thêm người" ở màn tạo nhóm của khách, 29/12 bỏ chữ "Nhờ <DN>"): thêm người phụ trách vào nhóm và báo người đó `connect.staff.notice`
  kind `add_people_request` (tiêu đề "Khách nhờ thêm người", nội dung "<khách> nhờ bạn thêm người vào nhóm "<tên>".", bấm mở nhóm). Mobile đổi nhãn nút giống web.
  Máy chủ chỉ nhận nhân viên trong ba nhóm trên; nhân viên khác vẫn ẩn (400).

## 5. Bảo mật (có kiểm thử)

- `connect-partner.router.spec.ts` (Nest + Express thật, tiền tố `api`): 401 khi không có JWT nhân viên kể cả cầm thẻ khách `cx1` hợp lệ; 404 đường ngoài danh sách
  (tài khoản, OTP, danh tính, ghép máy, vùng Cá nhân, `chat/../`); CSRF nhân viên cho request ghi; tenant id/mã do client gửi kèm không đổi principal; route khách gọi thẳng vẫn
  đòi thẻ khách.
- `connect-partner.service.spec.ts`: công ty của mình 404 / 409 `own_company`; chưa liên kết, liên kết thu hồi, B tắt Connect, vùng Cá nhân 404; B khoá 403; tài khoản của danh
  tính khác 404; phiên dùng lại / tạo lại khi bị thu hồi; `tenants`/`rooms` không gồm công ty mình.
- `connect-partner.integration.spec.ts` (cần PostgreSQL, CI): IDOR hội thoại của B 404 (đọc và gửi), link cá nhân nhận đúng khách tạo sẵn, khoá/mở khoá, thu hồi liên kết,
  link nhóm chờ duyệt, B tắt Connect.
- `connect-identity-merge.spec.ts`: quyết định gộp (trùng doanh nghiệp kể cả đã rời, gắn ERP khác, danh tính có số/mật khẩu/vùng Cá nhân), lỗi chung 400 khi sai mật khẩu
  (không 401), giới hạn theo người dùng trước khi so mật khẩu, thứ tự doanh nghiệp → nền tảng, hoàn tác khi một doanh nghiệp lỗi/trùng hay COMMIT lỗi, không hoàn tác khi
  mất kết nối SAU COMMIT, gọi lại `already`, doanh nghiệp nối song song chuyển nốt, route xác thực nhân viên rồi CSRF. `connect-identity-merge.integration.spec.ts` (PostgreSQL):
  cùng mã khách + tin cũ còn sau gộp, số không chép sang B, đăng nhập SĐT thấy B, trùng B không đổi gì, chưa từng vào bằng ERP, `merge_linked`, nhân viên của công ty khác.
- `realtime-connect.spec.ts`: phòng khách theo api nội bộ, gõ phía khách chỉ theo phòng đã vào, cuộc gọi bỏ qua socket nhân viên.

## 6. Triển khai

1. Migrator: platform `0043-connect-lien-ket-tai-khoan-erp` (chỉ thêm bảng/chỉ mục, chạy lại an toàn) — chạy TRƯỚC api mới (chưa chạy: route `partner/*` trả 503, luồng cũ không đổi).
   Tenant core `0087-connect-nhac-hen` (nhắc hẹn) và `0088-connect-vi-tri-truc-tiep` (vị trí trực tiếp): chỉ thêm bảng; chưa chạy thì nhắc hẹn rỗng/503, vị trí trực tiếp 503,
   worker bỏ qua tenant đó.
2. Deploy `api`, `realtime-api`, `web`, `worker` (cùng đợt; worker từ 29/12 phát/nhận `connect.partner.notice`, 3.3). Không thêm biến môi trường: dùng `CONNECT_ERP_ORIGIN` (web, đã có) cho nút ở cổng khách và
   `CONNECT_PORTAL_ORIGIN` (api) cho link mời dựng trong ERP. nginx không đổi (`/api/platform/` đã tới api; `/internal/v1` đã bị chặn từ ngoài).
3. Không gán quyền nào bằng migration; không có quyền mới.

## 7. Chưa làm (có lý do)

- Gộp tài khoản SĐT (3.6): ĐÃ làm phần an toàn. CHƯA làm: gộp HAI tài khoản khách của cùng một doanh nghiệp (cả hai đều là khách ở đó: hội thoại 1-1 trùng, thành viên nhóm,
  CRM, vết người mời, phiên) — hiện từ chối 409 `merge_conflict`, người dùng nhờ doanh nghiệp đó xử lý (khoá/xoá một tài khoản) rồi vẫn còn trùng vì dòng cũ còn; cần công cụ
  gộp tài khoản ở phía doanh nghiệp. Doanh nghiệp được nối vào danh tính cũ ĐÚNG lúc gộp (nhận lời mời song song) được chuyển nốt ngay sau COMMIT; nếu bước đó lỗi thì doanh
  nghiệp đó kẹt ở danh tính cũ (đã ngừng) — chỉ có log `connect.merge straggler`, chưa có công cụ sửa. Chưa có "tách" ngược lại.
- Gọi/họp qua cầu nối (3.4b): khi máy có trợ lý đang chạy, chuông phía khách đổ ở CẢ trang web và trợ lý (mỗi phiên là một thiết bị; nhận ở một nơi thì nơi kia tắt). Cuộc
  gọi NỘI BỘ thì chỉ trợ lý đổ chuông (`ringOn`) — chưa áp cho cuộc gọi phía khách vì khách ở B không có khái niệm máy trợ lý của A. Socket nối lại không tự nhặt chuông (chỉ khi
  mở trang / trang hiện lại). Chưa kiểm với LiveKit thật.
- Web Push qua cầu nối (3.3): không kiểm công ty A còn bật Khách hàng lúc gửi (người dùng bấm vào mà A đã tắt thì khung báo lỗi như mọi route cầu nối). Chưa kiểm với dịch
  vụ push thật.
- Hai khung phía khách của HAI doanh nghiệp khác nhau mở cùng lúc trên một trang (chia khung): các lời gọi phụ (nhóm, mời đồng nghiệp) đi theo khung mở sau cùng.
- Màn quản trị A xem/thu hồi liên kết: ĐÃ làm (mục 3.7), chỉ web; mobile không làm (quản trị).
- Mobile: làm sau theo mục 3.
