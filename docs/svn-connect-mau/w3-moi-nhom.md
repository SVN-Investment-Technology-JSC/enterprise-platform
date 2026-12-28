# SVN Connect theo mẫu — Phần W3: khách mời đồng nghiệp, nhóm do khách tạo, lưu vết người mời, sự kiện nhóm

Nhánh `feat/mau-w3-moi-nhom` (gốc `9c8ba117d`). Chưa push, chưa deploy. Mẫu: `erp_chat_mockup.html` màn 5, 6, 20, 21, 22, 23, 24; sơ đồ "Có người mời → Lưu vết".
Áp cho nhóm CÔNG TY (trong doanh nghiệp). Nhóm CÁ NHÂN (phần W7) dùng lại phần thuần và hợp đồng (xem mục 7).

## 1. Đã làm theo từng màn

| Màn | Phía khách (cổng web) | Phía nhân viên (ERP web, trợ lý nhúng cùng trang) |
|---|---|---|
| 5 Mời đồng nghiệp | `InviteColleaguesSheet`: QR (link có `?v=qr`), link, "🔗 Sao chép link", "📤 Chia sẻ Zalo / Email" (Web Share API, không có thì `mailto:`), quyền "Chỉ xem & chat / Xem đơn hàng / hóa đơn / Phê duyệt chứng từ" (chỉ tích được quyền mình có), "Hết hạn: 24 giờ ▾", "Duyệt trước khi vào: Bật", mã ngắn (nếu phần W0 đã gán), danh sách "Chờ duyệt" [Duyệt] [Từ chối]. Đổi tuỳ chọn → "Tạo mã mới" (mã cũ thu hồi) | Cột thông tin khách: "Mời bởi X · Qua QR · 02/12", "Đã mời: …", yêu cầu chờ duyệt [Duyệt] [Từ chối] (`StaffInviteTrace`); chuông `connect.staff.notice` (kind `colleague_request`) |
| 6 Nhóm mới | `NewCustomerGroupSheet`: tên ("Tên nhóm: VD. Dự án kho Bình Dương"), "Gắn với (tuỳ chọn): Đơn ▾" (khe `renderOrderPicker` cho `CustomerOrderPicker` của W4), "Thành viên phía <DN>" (nhân viên khách ĐANG trao đổi cùng, chọn sẵn), "Phía <công ty khách>" (mình + đồng nghiệp), "＋ Mời thêm qua QR / link", "ẩn lịch sử cũ với người mới", "lưu trữ khi đóng đơn" | Nhân viên được thêm nhận chuông (kind `group_created`); nhóm hiện trong danh sách như nhóm thường |
| 20 Mời vào nhóm | `GroupInviteLinkSheet` (hai phía): QR + link, sao chép, "📤 Chia sẻ Zalo / Messenger / SMS", thẻ "🔎 Truy vết người mời: Mã này do X tạo…", "Hết hạn: 7 ngày ▾ · Số lượt: 50 ▾", "Admin duyệt trước khi vào", "Thu hồi / tạo mã mới bất kỳ lúc nào", danh sách mã khác còn hiệu lực (trưởng/phó) | như khách (dùng `capabilities.portalOrigin` cho link) |
| 21 Lời mời nhóm | `GroupInvitePreview` ở trang mời khi "Chat trên trình duyệt": ảnh/tên nhóm, "n thành viên", "Được mời bởi X · Quản trị viên nhóm · mã …", lời nhắc riêng tư, [Xin tham gia] [Từ chối] | — |
| 22 Sự kiện trong nhóm | Thẻ sự kiện trong chat (`GroupEventCard`, tin hệ thống `group.event`): "📅 24/02 · 🕗 Buổi sáng (8:30)", "📍 …", "Tạo bởi Hùng · ⏰ Nhắc trước 1 ngày", "👍 Tham gia 18 · 🤔 Có thể 5 · 👎 Không 3", [Tham gia] [Có thể] [Không]; sinh nhật nền hồng "Lặp hàng năm · nhắc trước 3 ngày", "🎁 Gom quà: 12/32 đã góp" [Tôi đã góp]; nút 📅 ở đầu khung chat nhóm → `GroupCalendarSheet` ("＋ Tạo sự kiện mới") | Thẻ trong khung chat nhân viên; mục "📅 Lịch nhóm & sự kiện" ở cột thông tin nhóm ("Tạo event, quản lý event" của nhân viên) |
| 23 Tạo sự kiện | `GroupEventForm`: Loại (🎂 Sinh nhật / 🤝 Gặp mặt / 🍽 Tiệc / ✈ Du lịch / ＋ Khác), Tên sự kiện, Ngày, Thời gian ("Buổi sáng – 08:30"), Địa điểm, Lặp hàng năm, Cho phép RSVP, "Nhắc: trước 1 ngày & 1 giờ" (chọn mốc), Gom quỹ / chia tiền | như khách |
| 24 Thành viên & cây | `GroupMemberTreeSheet` (hai phía): "Thành viên (n)", "Admin · Người sáng lập", nhóm "Do X mời (n)", "Qua QR · 02/12 · mời thêm 6 người", "Qua link của Tuấn", "Chờ duyệt: … Mời bởi …" [Duyệt] [Từ chối], ⋯ → "Gỡ khỏi nhóm" (+ "gỡ cả nhánh người họ mời"), "Báo cáo spam" (truy ngược người mời) | thêm "Báo cáo spam (n)" cho người quản trị nhóm |
| Danh bạ | `ColleaguesSection` (phần W1 gắn vào tab Danh bạ): người cùng công ty (cùng khách hàng CRM, mình mời, người mời mình), không số điện thoại | — |
| Menu ＋ | `useCustomerPlusMenu` → `items` ("Tạo nhóm", "Mời đồng nghiệp") + `dialogs` (phần W1 gắn vào menu ＋). TẠM gắn ở menu ⋮ của cổng khách cho tới khi W1 gộp | — |
| Cài đặt | — | Cài đặt Khách hàng › "Khách mời đồng nghiệp, tạo nhóm, sự kiện" (`InviteGroupSettingsBox`): mọi bật/tắt, hạn, số lượt theo công ty; tìm nhanh "Cài đặt Khách hàng" có thêm từ khoá |

Khách chờ duyệt thấy `ColleaguePendingNotice` ở đầu danh sách trò chuyện ("Đang chờ duyệt vào kênh…").

## 2. Dữ liệu (migration `tenant/core/0075-connect-moi-dong-nghiep-nhom-su-kien.sql`)

- `customer_invitations`: `created_by_type` (staff | customer; khách tạo thì `created_by` là mã tài khoản khách), `requires_approval`; loại `kind` thêm `colleague` (ràng buộc giữ sẵn `personal_group`, `friend` cho W7 để migration nào chạy trước cũng không làm mất loại của nhau).
- `invitation_redemptions.via` (qr | link | code).
- `participants.invited_by_type / invited_by_id / invited_via / invitation_id` (vết người mời trong nhóm), `group_join_requests` cùng bốn cột (chép sang thành viên khi duyệt).
- `conversations.archived_at`; `settings.invite_group_settings` (jsonb, `ConnectInviteGroupSettings`, thiếu khoá = mặc định).
- Bảng mới: `colleague_requests` (mỗi người vào bằng link đồng nghiệp một dòng: pending/approved/rejected, quyền, khách hàng CRM thừa hưởng), `member_reports` (báo cáo + chuỗi người mời lúc báo), `group_events`, `group_event_rsvps`, `group_event_contributions`, `group_event_reminders_sent`.
- Thiết lập thêm của nhóm nằm trong `conversations.group_settings`: `hideHistoryForNew`, `archiveOnOrderClose`, `membersInvite`.
- API đọc cột mới qua `to_jsonb` / `schemaReady` nên DB chưa chạy 0075 vẫn chạy (tính năng mới báo 409 "chưa cập nhật CSDL", luồng cũ không đổi).

## 3. API (hai phía; `chat/conversations/:id/...` cùng hậu tố ở khách `/api/connect/v1` và nhân viên `/api/platform/v1/connect`)

Khách (thẻ doanh nghiệp `cx1`; ghi bằng cookie cần `x-connect-csrf`):

| Route | Thân / trả về |
|---|---|
| `GET colleague-invites/options` | `ColleagueInviteOptions` |
| `GET colleague-invites` · `POST colleague-invites` · `DELETE colleague-invites/:id` | `ColleagueInviteView[]` · `CreateColleagueInviteBody` → `CreateColleagueInviteResponse` (mã gốc một lần, `path` = `/<mã-dn>/moi/<mã>`) · 204 |
| `GET colleague-requests` · `GET colleague-requests/mine` · `POST colleague-requests/:id/approve\|reject` | `ColleagueRequestView[]` · `MyColleagueRequestStatus` · `ColleagueRequestView` |
| `GET colleagues` | `ConnectColleaguesResponse` |
| `GET groups/new-options` · `POST groups` | `CustomerGroupOptions` · `CreateCustomerGroupBody` → `ConnectConversationView` |
| `GET invite-preview/:tenantCode?invitation=` (công khai, 60/phút/IP) | `ConnectGroupInvitePreview` |

Hai phía: `GET|PATCH chat/conversations/:id/group-meta` (`ConnectGroupMeta`, `UpdateConnectGroupMetaBody`), `GET|POST chat/conversations/:id/invite-links` (`GroupInviteLinkView[]`, `CreateGroupInviteLinkBody` → `CreateGroupInviteLinkResponse`, `path` = `/<mã-dn>/nhom/<mã>`), `DELETE chat/conversations/:id/invite-links/:linkId`,
`GET chat/conversations/:id/member-tree` (`ConnectMemberTree`), `POST chat/conversations/:id/members/remove` (`RemoveGroupMemberBody` → `RemoveGroupMemberResponse`), `POST chat/conversations/:id/members/:memberId/report` (`ReportGroupMemberBody` → `ReportGroupMemberResponse`),
`GET chat/conversations/:id/events?upcoming=1` · `POST .../events` (`SaveGroupEventBody` → `ConnectGroupEventView`) · `GET|PATCH|DELETE .../events/:eventId` · `PUT .../events/:eventId/rsvp {response: 'yes'|'maybe'|'no'|null}` · `PUT .../events/:eventId/contribution {contributed: boolean}`.

Chỉ nhân viên: `GET|PUT invite-group-settings` (PUT chỉ quản trị), `GET colleague-requests?customerId=` (`StaffColleagueRequestView[]`), `POST colleague-requests/:id/approve|reject`, `GET customers/:id/invite-trace` (`StaffCustomerInviteTrace`, ngoài phạm vi 404), `GET chat/conversations/:id/member-reports` (`ConnectMemberReportView[]`).

Có sẵn được mở rộng: `POST guest/start` và `POST identity/join` nhận thêm `via` ('link'|'qr'|'code'); `GET portal/:mã-dn?invitation=` trả thêm `invitation.kind = 'colleague'`, `inviterKind`, `requireApproval`.

Sự kiện: tin hệ thống trong chat `systemEvent = { type: 'group.event', eventId }` (thẻ sự kiện) và `{ type: 'group.archived', orderId }`; báo khách `connect.notice` với `kind` mới `event` | `invite` (đẩy app/web như thông báo khác); báo nhân viên `connect.staff.notice` (catalog module chat, nhóm "Khách hàng"; `kind`: group_created, colleague_request, member_report, event_created, event_reminder). Realtime: chỉ `connect.conversation.changed` như cũ (khách: phòng riêng; nhân viên: tín hiệu id).

## 4. Luật nghiệp vụ và bảo mật

- Mời đồng nghiệp: quyền cấp phải là tập con quyền của người mời (`normalizePortalPermissions` hai bên; sai thì 403). Người được mời thừa hưởng khách hàng CRM của người mời (lấy lúc tạo link) và về cùng người phụ trách. CHỈ áp cho tài khoản MỚI: người đã có tài khoản dùng link đồng nghiệp không được thêm quyền hay đổi công ty CRM.
- "Duyệt trước khi vào": tài khoản tạo ra nhưng CHƯA có hội thoại 1-1 (không thấy gì, không tạo nhóm/mời ai được). Người duyệt: chính khách đã mời, hoặc nhân viên (phụ trách người mời / quản lý hộp thư / xem tất cả; người mời chưa ai phụ trách thì người giữ Hộp thư chung). Duyệt: cấp quyền + liên kết CRM, tạo 1-1, báo "khách mới", tin chào. Từ chối: tài khoản `left`, thu hồi mọi phiên. Công ty bắt buộc duyệt được (`colleagueApprovalRequired`).
- Nhóm do khách tạo: khách là trưởng nhóm; chỉ chọn được nhân viên khách đang trao đổi cùng (đã nhắn trong cuộc có khách, hoặc thành viên nhóm có khách — nhân viên phụ trách im lặng KHÔNG lộ, như luật chung) và đồng nghiệp; đơn gắn phải là đơn của chính công ty khách (`crm_schema.sales_orders.customer_id`); tối đa thành viên theo cấu hình.
- Link nhóm: trưởng/phó (và nhân viên quản lý nhóm) luôn tạo được; thành viên thường khi nhóm bật `membersInvite`, và link của họ LUÔN phải duyệt. Người vào qua link của KHÁCH về người phụ trách của khách đó. Vào bằng link vẫn chỉ thấy tin từ lúc vào (như T9).
- Gỡ thành viên: trưởng/phó; không gỡ trưởng nhóm, không tự gỡ; khách quản trị chỉ gỡ được khách. Gỡ cả nhánh đệ quy theo vết; link và yêu cầu chờ duyệt do người bị gỡ tạo trong nhóm bị thu hồi. Báo cáo spam: lưu chuỗi người mời lúc báo; một người báo một thành viên một lần (đang mở).
- "Ẩn lịch sử cũ với người mới": áp cho người được THÊM thẳng (khách, nhân viên thêm), chỉ người vừa vào (thêm trùng người đang trong nhóm không xoá lịch sử của họ).
- Lưu trữ nhóm khi đóng đơn: `ConnectInviteGroups.archiveGroupsForOrder(tenantId, orderId, { db?, orderCode? })` (W4 gọi khi đơn hoàn tất/huỷ; truyền `db` của giao dịch đóng đơn nếu muốn cùng giao dịch); nhóm lưu trữ = chỉ xem lại (đặt `dissolved_at` cùng `archived_at`, thu hồi link, bỏ chờ duyệt, tin hệ thống). `restoreGroupsForOrder` khi đơn mở lại.
- Sự kiện: tạo như bình chọn (thành viên khi `membersPin`, luôn với trưởng/phó/nhân viên quản lý nhóm); sửa/huỷ: người tạo hoặc trưởng/phó. "Gom quỹ" CHỈ đánh dấu ai đã góp (không số tiền, không chuyển tiền). Ngày giờ theo giờ Việt Nam (UTC+7), nhãn giờ tự do được đọc ("08:30", "19h", "7 giờ tối", "Buổi chiều").
- Nhắc sự kiện: worker (`processConnectEventReminderJobs`, mỗi phút mỗi tenant, `@enterprise-platform/platform-connect/events-sweep`) gửi mỗi (sự kiện, lần diễn ra, mốc) đúng một lần, tới thành viên còn trong nhóm trừ người trả lời "Không"; không gửi mốc đã lỡ trước lúc tạo/sửa; worker ngừng lâu thì chỉ gửi mốc gần nhất. Lặp hàng năm tự dời sang năm sau (29/02 → 28/02).
- Giới hạn tốc độ khách (Valkey chung, `INVITE_GROUP_LIMITS`): mời đồng nghiệp 20/giờ, tạo nhóm 10/giờ, tạo link nhóm 30/giờ, gỡ 60/giờ, báo cáo 10/giờ, sự kiện 30/giờ, RSVP/góp 120/phút, duyệt 120/giờ; xem trước lời mời 60/phút/IP. Mọi thao tác nhạy cảm ghi `connect_schema.audit_logs`.
- DTO phía khách không có trường nội bộ (người phụ trách, mức chia sẻ, nhãn, ghi chú, số điện thoại); yêu cầu đồng nghiệp phía khách bỏ người phụ trách (`customerRequestView`). Có test đơn vị và tích hợp.
- Quyền nhân viên: KHÔNG thêm khoá quyền mới. Duyệt đồng nghiệp đi theo phụ trách/`connect.inbox.manage`/`connect.customer.view_all`/`connect.inbox.shared` + phạm vi xem; sự kiện/link/cây theo thành viên nhóm hoặc `connect.group.manage` (như bình chọn, ghi chú). Không gán quyền bằng migration.

## 5. Gắn kết với phần khác (cho người gộp)

- W0: tạo lời mời CHỈ qua `store.insertInvitation` (đã thêm tham số `extra` cho `created_by_type`, `requires_approval`, `portal_permissions`, `crm_customer_id`). Mã ngắn đọc qua `to_jsonb(i)->>'short_code'` — đổi tên cột thì sửa `shortCodes()` trong `connect-invite-groups.service.ts`. Luồng đăng ký/nối tài khoản dùng chung (`account/register`, `account/link`) phải gọi `applyColleagueInvitation(db, tenantId, invitation, accountId, { via, newAccount })` NGAY sau khi tạo/nhận tài khoản và trước `ensureDirectConversation` (nếu `pending` thì không tạo 1-1, không tin chào), và `joinGroup(..., invitation, via)` như `startGuest`/`joinTenant`. `ConnectInviteTrace.via` thêm `added`.
- W1: gắn `ColleaguesSection` vào tab Danh bạ, `useCustomerPlusMenu({ meName, onGroupCreated, renderOrderPicker })` vào menu ＋ (rồi bỏ hai mục tạm trong menu ⋮ của `customer-app.tsx`), `ColleaguePendingNotice` ở đầu danh sách.
- W4: truyền `renderOrderPicker` (CustomerOrderPicker) cho "Nhóm mới"; gọi `archiveGroupsForOrder` khi đơn đóng; nếu W4 điền `ConnectConversationView.linkedOrder` thì giao diện đọc `group-meta.linkedOrder` vẫn dùng được.
- Hai tệp sửa chung có dòng của W3: `connect-auth.service.ts` (portal, startGuest, joinTenant, joinGroup), `connect-store.ts` (INVITATION_COLUMNS, invitationOwner, insertInvitation), `connect-groups.ts` (decideJoin chép vết), `connect-staff.service.ts` (vết khi thêm người), `connect-thread.tsx`/`staff-chat-thread.tsx` (thẻ sự kiện, nút 📅), `customer-info.tsx`/`staff-info.tsx`/`staff-contact.tsx` (gắn mục), `customer-app.tsx` (trang mời, ⋮, chờ duyệt), `apps/worker/src/main.ts`, `notification-catalog.ts`.

## 6. Trợ lý máy tính, mobile

- Trợ lý nhúng `/desktop/chat` và `/customers` nên có đủ phần nhân viên (cột thông tin nhóm, lưu vết người mời, cài đặt); chuông `connect.staff.notice` đi đường thông báo thường. Không cần sửa Rust.
- Mobile (agent sau): dùng đúng các route/DTO ở mục 3; QR mở link `?v=qr` thì gửi `via: 'qr'` khi vào; thẻ sự kiện nhận ra bằng `systemEvent.type === 'group.event'`; đẩy `connect.notice` kind `event`/`invite` mở `conversationId` như cũ.

## 7. Dùng lại cho nhóm cá nhân (W7)

Phần thuần không phụ thuộc kho: `connect-invite-trace.ts` (`buildMemberTree`, `branchOf`, `inviterChain`, `permissionSubset`), `connect-group-events-logic.ts` (giờ, lặp, nhắc, chữ, `normalizeEventInput`), `eventViews`, `GroupEventStore(schema)` (SQL tham số hoá theo schema, cùng hình dạng bảng). Giao diện `GroupMemberTreeSheet`, `GroupInviteLinkSheet`, `GroupEventForm`, `GroupEventCardView` chỉ phụ thuộc hợp đồng; W7 cần một `groupW3Api` trỏ đường dẫn của vùng Cá nhân.

## 8. Chưa làm / chưa kiểm (trung thực)

- Bài tích hợp (`connect-invite-groups.integration.spec.ts`) chỉ chạy được ở CI (cần PostgreSQL); máy này chạy test đơn vị và giao diện.
- "Lịch cá nhân của từng người" (mẫu màn 23) là phần W7; ở đây sự kiện hiện ở lịch nhóm 📅. Chưa có trang tổng hợp sự kiện của mọi nhóm cho nhân viên.
- Báo cáo spam: nhân viên xem danh sách ở cột thông tin nhóm; chưa có thao tác "đã xử lý" (cột `resolved_at` có sẵn).
- Chia sẻ trên máy tính không có Web Share: mở thư soạn sẵn (mailto); chưa có nút riêng cho Zalo/Messenger.
- Mã ngắn hiện khi phần W0 đã gán; đường dẫn ngắn `/j/<mã>` của mẫu do W0 quyết định.
- Chưa kiểm với trình duyệt thật/ảnh chụp màn hình, chưa kiểm worker với RabbitMQ thật.
