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

Còn lại (đăng nhập, `account/*`, `identity/*`, `auth/*`, ghép máy, phiên, vùng Cá nhân, đơn hàng, họp, gọi) trả 404. Mã của mình trong DTO (`senderId`, `people.id`) là
`customerId` của doanh nghiệp đó (từ `join`/`tenants`).

### 3.3. Thông báo đẩy

App đăng ký FCM cho TỪNG doanh nghiệp: `POST partner/<mã-dn>/devices { kind: 'fcm', token, platform: 'android'|'ios' }` (cùng thân như khách), gỡ: `POST partner/<mã-dn>/devices/remove`.
Thiết bị gắn với phiên cầu nối ở B, nên worker của B gửi về đúng app: `data { type: 'connect.message'|'connect.notice', module: 'connect', tenantCode: <B>, conversationId, deepLink: '/<B>/chat/<id>' }`.
App nhận `tenantCode` thuộc `partner/tenants` thì mở khung chat phía khách của doanh nghiệp đó (gọi `partner/<B>/chat/conversations/<id>`), không đổi phiên. B thu hồi phiên
(hiếm) thì thiết bị bị tắt: đăng ký lại mỗi lần mở app. Web ERP: chưa có Web Push cho hội thoại phía khách (khoá VAPID và service worker là của từng cổng); trên web dùng
realtime + số chưa đọc.

### 3.4. Realtime

Socket NHÂN VIÊN (cookie hoặc `auth.token` như hiện tại) tự vào thêm phòng `connect:customer:<B>:<customerId>` của mọi doanh nghiệp mình là khách (realtime-api hỏi
`GET /api/platform/internal/v1/connect/partner-rooms/:tenantId/:userId` bằng mã dịch vụ). Làm mới mỗi 5 phút; vừa `join` xong thì client gửi `connect.partner.refresh` (không
thân, tối đa một lần / 5 giây). Sự kiện nhận thêm: `connect.customer.changed` (tín hiệu chỉ id, `tenantId` = B → tải lại qua cầu nối), `connect.typing`. Gõ phía khách:
gửi `connect.typing { conversationId, tenantCode: <B> }` (máy chủ chỉ nhận khi socket đã vào phòng khách của mình ở B). Sự kiện CUỘC GỌI phía khách KHÔNG tới socket nhân viên.

### 3.5. Đường dẫn và mã mục

- Trang ERP nhận lời mời: `<ERP>/connect/nhan-loi-moi#<mã-dn>/<moi|chung|nhom>/<mã>[/qr|/code]` (`partnerAcceptHash`, `parsePartnerAcceptHash`). Cổng khách có nút
  "Vào bằng tài khoản ERP" trỏ về đây (`CONNECT_ERP_ORIGIN` của web). Chưa đăng nhập: `/login?next=/connect/nhan-loi-moi`, lời mời giữ ở sessionStorage 30 phút.
- Ô "Nhập link mời" (tab Khách hàng ⋯): `parseConnectInviteInput` nhận link cổng khách (kể cả `?v=qr`), đường tương đối, mã gõ tay.
- Mục danh sách chat web: `p~<mã-dn>~<id hội thoại>` (`partnerItemId`); hash `#chat/khach/p~<mã-dn>~<id>` mở đúng hội thoại.

## 4. Đợt 3: khách tạo nhóm biết thêm ai

- `invite_group_settings` (jsonb, không migration): `customerSeesOwner` (mặc định `true`), `customerDirectory { unitIds, userIds }` (mặc định rỗng; phòng ban tính cả nhánh).
  Sửa ở Cài đặt Khách hàng (quản trị): "Khách thấy người phụ trách", "Danh bạ cho khách" (`GET invite-group-settings/directory-options` → `ConnectDirectoryOptions`, chỉ quản trị).
- `GET groups/new-options` thêm `owner` (`ConnectDirectoryPerson`: tên, chức danh, phòng ban), `directory`, `canAskOwner`. `staff` như cũ (người đang trao đổi).
- `POST groups` thêm `askOwner: true` ("Nhờ <DN> thêm người"): thêm người phụ trách vào nhóm và báo người đó `connect.staff.notice` kind `add_people_request`.
  Máy chủ chỉ nhận nhân viên trong ba nhóm trên; nhân viên khác vẫn ẩn (400).

## 5. Bảo mật (có kiểm thử)

- `connect-partner.router.spec.ts` (Nest + Express thật, tiền tố `api`): 401 khi không có JWT nhân viên kể cả cầm thẻ khách `cx1` hợp lệ; 404 đường ngoài danh sách
  (tài khoản, OTP, danh tính, ghép máy, vùng Cá nhân, `chat/../`); CSRF nhân viên cho request ghi; tenant id/mã do client gửi kèm không đổi principal; route khách gọi thẳng vẫn
  đòi thẻ khách.
- `connect-partner.service.spec.ts`: công ty của mình 404 / 409 `own_company`; chưa liên kết, liên kết thu hồi, B tắt Connect, vùng Cá nhân 404; B khoá 403; tài khoản của danh
  tính khác 404; phiên dùng lại / tạo lại khi bị thu hồi; `tenants`/`rooms` không gồm công ty mình.
- `connect-partner.integration.spec.ts` (cần PostgreSQL, CI): IDOR hội thoại của B 404 (đọc và gửi), link cá nhân nhận đúng khách tạo sẵn, khoá/mở khoá, thu hồi liên kết,
  link nhóm chờ duyệt, B tắt Connect.
- `realtime-connect.spec.ts`: phòng khách theo api nội bộ, gõ phía khách chỉ theo phòng đã vào, cuộc gọi bỏ qua socket nhân viên.

## 6. Triển khai

1. Migrator: platform `0043-connect-lien-ket-tai-khoan-erp` (chỉ thêm bảng/chỉ mục, chạy lại an toàn) — chạy TRƯỚC api mới (chưa chạy: route `partner/*` trả 503, luồng cũ không đổi).
2. Deploy `api`, `realtime-api`, `web` (cùng đợt; worker không đổi). Không thêm biến môi trường: dùng `CONNECT_ERP_ORIGIN` (web, đã có) cho nút ở cổng khách và
   `CONNECT_PORTAL_ORIGIN` (api) cho link mời dựng trong ERP. nginx không đổi (`/api/platform/` đã tới api; `/internal/v1` đã bị chặn từ ngoài).
3. Không gán quyền nào bằng migration; không có quyền mới.

## 7. Chưa làm (có lý do)

- Gộp tài khoản khách bằng SĐT có sẵn vào liên kết ERP (đăng nhập tài khoản SĐT một lần từ trang ERP rồi gộp danh tính): CHƯA làm. Cần gộp tài khoản khách ở từng doanh
  nghiệp (hai tài khoản có thể cùng tồn tại ở một doanh nghiệp: hội thoại, nhóm, vết người mời, CRM) — việc riêng, dễ sai dữ liệu nếu làm vội. Hiện hai danh tính tồn tại song song.
- Gọi thoại/video và họp online ở khung phía khách trong ERP: ẩn (REST gọi của khách do realtime-api phục vụ bằng thẻ khách; cần cầu nối riêng). Sự kiện cuộc gọi phía khách
  không tới socket nhân viên để không đổ chuông lạ.
- Web Push cho hội thoại phía khách trên ERP web (xem 3.3).
- Hai khung phía khách của HAI doanh nghiệp khác nhau mở cùng lúc trên một trang (chia khung): các lời gọi phụ (nhóm, mời đồng nghiệp) đi theo khung mở sau cùng.
- Màn quản trị A xem "nhân viên nào đang là khách của doanh nghiệp nào" và thu hồi liên kết: chưa có (đã có `ConnectPartnerBridge.revokeLink` ở máy chủ, chưa có route/giao diện).
- Mobile: làm sau theo mục 3.
