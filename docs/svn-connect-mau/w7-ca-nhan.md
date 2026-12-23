# SVN Connect theo mẫu — Phần W7: vùng "Cá nhân"

Nhánh `feat/mau-w7-ca-nhan` (gốc `9c8ba117d`, đã gộp W0 `feat/mau-w0-tai-khoan` và W3 `feat/mau-w3-moi-nhom`). Chưa push, chưa deploy, CHƯA dựng tenant hệ thống ở đâu cả.
Mẫu: `erp_chat_mockup.html` màn 19–24 (bản cá nhân) + sơ đồ "Cá nhân": Thêm bạn bè, Tạo nhóm, Tạo sự kiện, Gọi điện thoại cá nhân/nhóm, Nhật ký cá nhân (Riêng tư
hoặc cộng đồng), Chia sẻ file/hình ảnh (Chỉ lưu điện thoại). Hợp đồng: `packages/contracts/connect/src/lib/connect-personal.ts`.

Yêu cầu của chủ dự án: "Nhóm cá nhân tách biệt hoàn toàn với dữ liệu công ty: không ai trong ERP xem được, không bị gắn nghiệp vụ".

## 1. Quyết định kiến trúc: tenant hệ thống ẩn (phương án A)

Dữ liệu cá nhân nằm ở MỘT DB riêng của một **tenant hệ thống** (`tenancy_schema.tenants.slug = 'ca-nhan'`, `system_kind = 'connect_personal'`), không phải doanh nghiệp:
không có người dùng ERP, quản trị viên, gói, hạn mức hay quyền nào. Mỗi tài khoản dùng chung (W0) có MỘT `customer_accounts` trong DB đó, tạo khi dùng Cá nhân lần đầu.

Lý do chọn A thay vì B (schema riêng trong DB nền tảng):

| | A — tenant hệ thống | B — schema riêng ở DB nền tảng |
|---|---|---|
| Dùng lại lõi chat (tin, tệp, đã đọc, cảm xúc, ghim, tìm, thu hồi, chuyển tiếp, nhóm nâng cao, bình chọn, ghi chú) | NGUYÊN VẸN: cùng `connect_schema`, cùng route `chat/*`, cùng `ConnectThread` | Phải viết lại toàn bộ (hơn 1.000 dòng SQL ghi cứng `connect_schema.`) |
| Link nhóm có truy vết, cây người mời, gỡ nhánh, báo spam, sự kiện, nhắc giờ (W3) | Dùng lại nguyên route và giao diện W3; worker nhắc sự kiện tự quét tenant này | Viết lại |
| Realtime (phòng `connect:customer:<tenant>:<khách>`), đẩy FCM/Web Push, outbox, worker | Chạy sẵn (tenant là tenant) | Viết lại |
| Migration | Core tenant (0079) chạy cho mọi DB; bảng cá nhân rỗng ở DB doanh nghiệp | Platform migration |
| Cách ly | Thẻ `cx1` gắn tenant → thẻ cá nhân không bao giờ đọc được DB doanh nghiệp và ngược lại; không người dùng ERP nào có tài khoản ở tenant này | Tự làm |
| Chi phí | Một bước dựng khi deploy (script idempotent) | Không |

Các lớp phòng thủ "không nhân viên ERP nào xem được":
1. Tenant hệ thống KHÔNG có người dùng ERP (`core_schema.users` rỗng, không `tenant_memberships`, không `tenant_admin_directory`) → không ai đăng nhập ERP được vào nó, Super admin không "đăng nhập thay" được.
2. Mọi route NHÂN VIÊN của Connect dùng `PersonalDeniedLimits`: tenant này luôn "chưa bật Khách hàng" → `requireAccess`/`chatFor`/`capabilities` từ chối dù có thẻ nhân viên (có test với "nhân viên giả" trong DB cá nhân).
3. Super admin: danh sách/chi tiết công ty và tổng quan mức dùng ẩn tenant có `system_kind` (platform-identity `tenantSummaries`, `tenant-usage-overview`).
4. Mọi luồng DOANH NGHIỆP không thấy tenant này: `ConnectOtpService.tenantOrThrow` (trang mời, vào nhanh, đăng ký/nối tài khoản, đổi thẻ, rời...) trả 404.
5. Thẻ của vùng cá nhân chỉ dùng được ở lõi chat và `personal/*` (`personalRouteAllowed` trong `ConnectAuthService.principal`); thẻ doanh nghiệp vào `personal/*` → 403 `personal_wrong_space`.

Không ghi vào `connect_identity_tenants` (có `connect_platform_schema.personal_accounts` riêng) để vùng cá nhân không lẫn vào "Công việc" (danh sách doanh nghiệp), hạn mức
hay luật quên mật khẩu theo doanh nghiệp; `connect_identities.personal_enabled_at` được ghi (W0 dùng cho luật đặt lại mật khẩu).

## 2. Đã làm theo màn

| Màn / mục sơ đồ | Máy chủ | Giao diện web (cổng khách) |
|---|---|---|
| 19 Không gian cá nhân | `GET personal/home` (nhóm + chat bạn bè, "n người", tin cuối, sự kiện sắp tới, số chưa đọc, lời mời đang chờ) | `PersonalSpace`: dòng như mẫu (avatar màu, tên đậm, tag "6 người", "🎉 Sự kiện: … 24/02", huy hiệu đỏ), "＋ Tạo nhóm / Mời bạn bè", "＋ Thêm bạn bè", lối vào 👥 Bạn bè · 📅 Lịch · 📔 Nhật ký, câu cam kết đúng chữ mẫu; lọc theo ô tìm của cổng |
| Thêm bạn bè | `POST personal/friends/requests` (theo số), `friends/requests/:id/accept|decline`, `DELETE friends/requests/:id`, `POST friends/invite-link` (QR/link kết bạn), `DELETE friends/:id`, `POST|DELETE blocks/:id` | `FriendsSection` (khe Danh bạ › Bạn bè), `AddFriendSheet`: "📞 Số điện thoại" / "🔳 QR / link" như màn 20 (QR, Sao chép link, Chia sẻ Zalo / Messenger / SMS, "🔎 Truy vết người mời") |
| Chat 1-1 bạn bè | Kết bạn tạo nhóm 2 người (`group_settings.personalDirect`, cả hai là thành viên thường: không link mời, không đổi tên, không thêm người); huỷ kết bạn/chặn → chỉ xem lại; kết bạn lại mở đúng chat cũ | `ConnectThread` dùng lại, tiêu đề = tên bạn |
| Tạo nhóm (20, 24) | `POST personal/groups` (chỉ thêm thẳng BẠN BÈ; người khác vào bằng link nhóm W3, "Admin duyệt trước khi vào" mặc định bật) | Nhóm mới → mở luôn `GroupInviteLinkSheet` (W3); trong khung chat có đủ cây người mời, gỡ nhánh, báo spam (W3) |
| 21 Lời mời | `GET personal/invite-preview?code=` (công khai), `POST personal/invites/accept` (thẻ tài khoản); W0 `account/register`/`account/link` với `tenantCode = 'ca-nhan'` đi đường cá nhân | `PersonalInviteLanding` (`/ca-nhan/nhom/<mã>`, `/ca-nhan/moi/<mã>`): "Được mời bởi …", "Xin tham gia"/"Kết bạn", tạo tài khoản ngay (không OTP) hoặc đăng nhập |
| 22–23 Sự kiện | Dùng lại W3 (`chat/conversations/:id/events…`); `GET personal/events?upcoming=1` = lịch cá nhân mọi nhóm cá nhân | 📅 trong khung chat nhóm (W3); `PersonalCalendar` (RSVP ngay tại lịch) |
| Nhật ký cá nhân | `GET personal/diary?scope=mine|feed&author=&before=`, `POST/PATCH/DELETE personal/diary(/:id)`, `PUT diary/:id/like`, bình luận, ảnh (`diary/media/uploads` + `complete`) | `PersonalDiary`: "👥 Cộng đồng" / "📔 Của tôi", ô viết (chữ + ảnh, "🔒 Riêng tư / 👥 Cộng đồng / Theo cài đặt riêng tư"), thích, bình luận |
| Chia sẻ file/ảnh "chỉ lưu điện thoại" | Tệp trong chat cá nhân chỉ GIỮ TẠM: xoá khỏi kho khi mọi người nhận đã tải (qua 15 phút sau lượt tải cuối) hoặc quá `relayTtlDays` (mặc định 7, Super admin); sau đó `GET chat/attachments/:id/url` → 410 `relay_expired` | Ghi chú đầu khung chat "Tệp và ảnh chỉ lưu trên điện thoại… Tải về để giữ" |
| Gọi cá nhân/nhóm | CHƯA (xem mục 8) | Không có nút gọi trong vùng cá nhân |
| Xoá tài khoản (W0) | `purgeAccount`: bài, ảnh, thích, bình luận, bạn bè, lời mời, chặn, thành viên nhóm (trưởng nhóm nhường cho người vào sớm nhất), tệp đã gửi, phiên, link mời; tên → "Tài khoản đã xoá". Lỗi thì lượt quét 30 phút làm lại theo `deleted_at` | — |
| Super admin | `GET|PUT /api/platform/v1/connect-admin/personal-space` | `/platform/connect` › "Vùng Cá nhân của khách" (bật/tắt, hạn giữ tệp, dung lượng tệp, ảnh nhật ký, bạn bè tối đa, thành viên nhóm, hạn/lượt link mời); tìm nhanh "Vùng Cá nhân của khách" |

## 3. Dữ liệu

- `migrations/platform/0037-connect-vung-ca-nhan.sql`: `tenancy_schema.tenants.system_kind`; `connect_platform_schema.personal_space` (một dòng: `tenant_id`, `settings` jsonb);
  `connect_platform_schema.personal_accounts` (tài khoản dùng chung → tài khoản khách trong DB cá nhân, `purged_at`). Đăng ký: migrator + harness.
- `migrations/tenant/core/0079-connect-vung-ca-nhan.sql` (chỉ có dữ liệu ở DB cá nhân): `personal_friend_requests`, `personal_friends` (hai dòng đối xứng),
  `personal_blocks`, `personal_direct_chats`, `personal_posts` (+ `personal_post_media`, `personal_post_likes`, `personal_post_comments`), `attachment_relays`,
  `attachment_downloads`. Đăng ký ở `TENANT_CORE_MIGRATIONS`.
- Nhóm cá nhân / chat bạn bè: bảng hội thoại có sẵn (`kind = 'group'`), lời mời nhóm `kind = 'group'` (W3), lời mời kết bạn `kind = 'friend'` (0075 đã cho phép).
  Mã gõ tay (W0): `invite-code/resolve` trả `kind = 'personal_group'` cho nhóm của vùng cá nhân, `friend` cho link kết bạn, `tenantCode = 'ca-nhan'`.

## 4. API (`/api/connect/v1`) — cho mobile

Thẻ cá nhân: `POST personal/session` bằng thẻ TÀI KHOẢN (`cid1`; app gửi `x-connect-client: mobile`) → `ConnectPersonalSessionResponse` (`accessToken` `cx1.` của
vùng cá nhân, app có thêm `refreshToken`; làm mới bằng `POST auth/refresh` như thẻ doanh nghiệp; `profile.tenantCode = 'ca-nhan'`). Thẻ này là con của phiên tài khoản:
đăng xuất / đổi mật khẩu / thu hồi máy thu hồi theo. Web giữ thẻ trong bộ nhớ và gửi Bearer (không cookie).

| Route | Thẻ | Thân → phản hồi |
|---|---|---|
| `POST personal/session` | tài khoản | → `ConnectPersonalSessionResponse` |
| `POST personal/invites/accept` | tài khoản | `AcceptPersonalInviteBody {code, via?}` → `AcceptPersonalInviteResponse {kind, conversationId, pending, friend?}` |
| `GET personal/invite-preview?code=` | công khai (60/phút/IP) | → `ConnectPersonalInvitePreview` (404 chung) |
| `GET personal/home` | cá nhân | → `ConnectPersonalHome` |
| `GET personal/friends` | cá nhân | → `ConnectPersonalFriendsResponse {friends, incoming, outgoing, blocked}` |
| `POST personal/friends/requests` | cá nhân | `AddFriendByPhoneBody {phone, message?}` → `AddFriendResponse {status: sent|accepted|already_friends, friend?}`; 404 chung khi không tìm được (không có tài khoản / tắt "tìm bằng số" / không nhận lời mời / đã chặn mình); 409 khi mình đang chặn họ |
| `POST personal/friends/requests/:id/accept` · `/decline` | cá nhân | → `ConnectPersonalFriendsResponse` |
| `DELETE personal/friends/requests/:id` | cá nhân | 204 (thu hồi lời mời đã gửi) |
| `POST personal/friends/invite-link` | cá nhân | `CreateFriendInviteBody {expiresInHours?, maxUses?}` → `ConnectFriendInviteLink {code, shortCode, path: /ca-nhan/moi/<mã>, …}` |
| `POST personal/friends/:id/chat` | cá nhân | → `{conversationId}` |
| `DELETE personal/friends/:id` | cá nhân | 204 (huỷ kết bạn; chat thành chỉ xem lại) |
| `POST personal/blocks/:id` · `DELETE personal/blocks/:id` | cá nhân | 204 |
| `POST personal/groups` | cá nhân | `CreatePersonalGroupBody {title, friendIds?, joinApproval?, membersInvite?}` → `ConnectConversationView` |
| `GET personal/events?upcoming=1` | cá nhân | → `ConnectPersonalEventItem[] {event: ConnectGroupEventView, groupTitle}` |
| `GET personal/diary?scope=mine|feed&author=&before=` | cá nhân | → `ConnectDiaryPage {items: ConnectDiaryPost[], nextBefore}` |
| `POST personal/diary` · `PATCH personal/diary/:id` · `DELETE personal/diary/:id` | cá nhân | `CreateDiaryPostBody` / `UpdateDiaryPostBody` → `ConnectDiaryPost` |
| `PUT personal/diary/:id/like` | cá nhân | `{liked: boolean}` → `ConnectDiaryPost` |
| `GET|POST personal/diary/:id/comments` · `DELETE personal/diary/:id/comments/:commentId` | cá nhân | `{body}` → `ConnectDiaryComment[]` |
| `POST personal/diary/media/uploads` → PUT URL ký → `POST personal/diary/media/:id/complete` | cá nhân | `InitiateDiaryMediaBody` → `InitiateDiaryMediaResponse` |
| Mọi route `chat/*` (hội thoại, tin, tệp, nhóm nâng cao, link nhóm, cây người mời, sự kiện W3) | cá nhân | như doanh nghiệp |
| `GET|PATCH me`, `GET sessions`, `POST devices`, `POST devices/remove`, `GET push/config`, `POST auth/refresh|logout` | cá nhân | như doanh nghiệp |
| `account/register`, `account/link` với `tenantCode: 'ca-nhan'` + `invitationCode` | công khai / tài khoản | phiên trả về (`session`) là phiên CÁ NHÂN, `companies` không đổi |

Mọi route khác của doanh nghiệp với thẻ cá nhân → 403 `{ code: 'personal_wrong_space' }`. Vùng chưa dựng → 503 `personal_not_ready`; Super admin tắt → 404 `personal_disabled`.
Giới hạn tốc độ (Valkey, theo tài khoản cá nhân, `PERSONAL_LIMITS`): lời mời kết bạn 30/giờ, link kết bạn 30/giờ, tạo nhóm 20/giờ, bài 30/giờ, ảnh 120/giờ, thích 300/giờ,
bình luận 120/giờ, nhận lời mời 30/giờ, chặn 60/giờ; `personal/session` 120/giờ; xem trước lời mời 60/phút/IP. Thao tác ghi đều có `connect_schema.audit_logs` (`personal.*`).

Realtime/đẩy cho mobile: socket khách với `auth.token` = thẻ cá nhân vào phòng `connect:customer:<tenant cá nhân>:<khách>` → `connect.conversation.changed` như doanh nghiệp.
Đẩy FCM/Web Push của tin/nhóm/sự kiện có `tenantCode = 'ca-nhan'`, `deepLink = /ca-nhan/chat/<id>` → app mở vùng Cá nhân (KHÔNG coi là doanh nghiệp). App phải đăng ký
thiết bị (`POST devices`) bằng thẻ cá nhân để nhận đẩy của vùng cá nhân. Kết bạn: `connect.notice` kind `invite` ("… và bạn đã là bạn bè"); lời mời kết bạn MỚI chưa có
đẩy (app/web xem `incomingRequests` ở `personal/home`).

"Chỉ lưu điện thoại" cho app: khi người nhận tải tệp (`GET chat/attachments/:id/url`), máy chủ ghi "đã tải"; app PHẢI lưu tệp vào máy (thư mục ảnh/tệp của app hoặc thư viện ảnh
theo `privacy.autoSaveMedia`) ngay khi tải, không chỉ xem tạm; gặp 410 `relay_expired` thì hiện "Tệp chỉ còn trên máy người nhận". Web chỉ có thể nhắc tải về.

## 5. Giao diện và chỗ gắn (cho người gộp)

- `PersonalSpace({ query?, initialConversationId?, onOpenConversation? })` → khe `slots.personalSpace` của `CustomerPortalApp` (W1, dưới "Công việc | Cá nhân"). Gợi ý:
  `function PersonalSlot() { const portal = useCustomerPortal(); return <PersonalSpace query={portal.query} />; }` (W1 truyền `query` từ ô tìm).
  Trong lúc hiện, `PersonalSpace` đặt `setCustomerChatBearer` để mọi lời gọi `chat/*` (ConnectThread, sheet nhóm W3) dùng thẻ cá nhân; khi gỡ thì trả lại cookie doanh nghiệp.
  Vì vậy KHÔNG hiện `PersonalSpace` cùng lúc với danh sách chat của doanh nghiệp trên cùng trang.
- `FriendsSection({ onOpenChat? })` → khe `slots.friendsSection` (Danh bạ › Bạn bè). Không đổi thẻ của lõi chat (Danh bạ có cả Đồng nghiệp của doanh nghiệp đang mở);
  `onOpenChat(conversationId)` nên chuyển sang Chat › Cá nhân và mở hội thoại đó.
- Đường dẫn: `customer-app.tsx` đã chuyển `/ca-nhan`, `/ca-nhan/chat/<id>` (đích đẩy) sang `PersonalPortalPage` và `/ca-nhan/moi|nhom/<mã>` sang `PersonalInviteLanding`.
  Khi W1 gộp: có thể cho `/ca-nhan(...)` mở thẳng vỏ W1 ở tab Cá nhân.
- Trang chủ W0 (`PortalHome`): menu ＋ "Tạo nhóm / Mời bạn bè" của W1 ở tab Cá nhân có thể mở thẳng các màn bên trong `PersonalSpace` (hiện là nút trong danh sách).
- Super admin: `apps/web/src/app/platform/connect/connect-personal-space.tsx` (gắn ở `page.tsx`), tìm nhanh trong `connect-search.ts`.
- Trợ lý máy tính: không cần nối (vùng cá nhân chỉ ở cổng khách/app; nhân viên không có màn nào của vùng này).

## 6. Bảo mật đã kiểm (test)

- `connect-personal.spec.ts` (đơn vị): luật kết bạn theo quyền riêng tư (không lộ ai chặn ai), luật xem nhật ký, hạn/luật xoá tệp chuyển tạm, cấu hình Super admin,
  `personalRouteAllowed`, `PersonalAwareLimits`/`PersonalDeniedLimits`, mã gõ tay `personal_group`, DTO không có số điện thoại/trường nội bộ.
- `connect-personal.integration.spec.ts` (PostgreSQL, chạy ở CI): phiên cá nhân, kết bạn + chặn, CÁCH LY (thẻ cá nhân ở route doanh nghiệp 403, thẻ doanh nghiệp ở route
  cá nhân 403, khách/nhân viên công ty A không mở được hội thoại cá nhân, "nhân viên" giả của DB cá nhân bị từ chối ở mọi đường nhân viên, `tenantOrThrow`/`portal`/
  `companyToken` 404 với `ca-nhan`), nhóm + link W3 + duyệt + QR kết bạn + lịch, nhật ký riêng tư/cộng đồng, tệp chỉ lưu điện thoại (410 sau khi xoá), đăng ký bằng link
  kết bạn, xoá tài khoản xoá dữ liệu cá nhân, đăng xuất thu hồi phiên cá nhân.
- `personal-ui.spec.tsx` (giao diện): màn 19, thẻ Bearer không dùng cookie, `chat/*` đổi thẻ còn `account/*` thì không, chat bạn bè, Danh bạ › Bạn bè, màn 21.

## 7. Deploy (chưa làm ở đâu cả)

1. Chạy migrator như thường (platform 0037, core 0079 cho mọi tenant).
2. Dựng tenant hệ thống MỘT LẦN: `PLATFORM_DATABASE_URL=… TENANT_DATABASE_ADMIN_URL=… node scripts/connect-personal-space-provision.mjs` (idempotent; `DRY_RUN=1` để xem trước;
   đổi `PERSONAL_DB_NAME`, `PERSONAL_DB_SECRET_REF` nếu cần). Script KHÔNG tạo người dùng ERP/quyền/gói.
3. Nếu không dùng `TENANT_DATABASE_URL_TEMPLATE`: đặt biến `TENANT_DATABASE_URL_CA_NHAN` (hoặc tên đã chọn) ở api, worker, migrator, realtime-api, notification-worker.
4. Chạy lại migrator để áp migration core lên DB mới (vòng `migrateTenantCoreSchemas`).
5. Kiểm: Super admin › SVN Connect › "Vùng Cá nhân của khách" hiện "Đã dựng"; danh sách Công ty KHÔNG có "Cá nhân".
   Chưa dựng: api vẫn chạy, route cá nhân trả 503 `personal_not_ready`, mọi luồng doanh nghiệp không đổi.

## 8. Chưa làm / rủi ro (trung thực)

- **Gọi cá nhân/nhóm**: realtime-api chỉ có máy trạng thái cuộc gọi khách ↔ nhân viên (`startConnect`, đổ chuông nhân viên). Gọi khách ↔ khách cần sửa `realtime-calls.ts`
  (đổ chuông khách, thẻ LiveKit cho hai khách) — để cho phần gộp với W6 (gọi nhóm). `ConnectCallService.customerTarget` trả `not_supported` cho hội thoại cá nhân (không lộ gì).
- **Realtime trên web**: socket khách của trình duyệt cần cookie doanh nghiệp ở lượt bắt tay (`realtime-recovery-security.ts`), nên web vùng cá nhân TẢI LẠI ĐỊNH KỲ (danh sách 10 giây,
  khung chat 8 giây khi trang hiện). App không bị (không Origin/cookie → `auth.token`). Cần realtime-api nhận `auth.token` cho trình duyệt nếu muốn tức thời.
- Lời mời kết bạn mới chưa có thông báo đẩy (cần loại `connect.notice` không gắn hội thoại).
- Bảng 0079 được tạo ở mọi DB doanh nghiệp (rỗng). Nếu muốn gọn có thể chuyển sang migration riêng chỉ cho tenant hệ thống (cần cơ chế "module" cho tenant hệ thống).
- Đổi tên tài khoản: tên trong vùng cá nhân đồng bộ ở lần `personal/session` kế tiếp.
- Tệp chuyển tạm: web không ép lưu được; ảnh xem trong khung chat cũng tính là "đã tải". Tệp cũ hơn ngày bật tính năng sẽ bị xoá theo hạn ở lượt quét đầu (vùng mới nên chưa có).
- Chưa chạy kiểm thử tích hợp ở máy này (cần PostgreSQL); chưa kiểm với trình duyệt thật.
