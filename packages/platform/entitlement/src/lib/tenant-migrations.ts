/**
 * Danh sách migration của từng module — **nguồn sự thật duy nhất**.
 *
 * Trước đây danh sách này tồn tại hai bản: một trong `apps/migrator` (nâng cấp
 * tenant đã có, chạy lúc khởi động) và một trong `tenant-provisioning.processor`
 * (cấp phát tenant mới, chạy trong worker). Không có gì bắt hai bản khớp nhau,
 * nên chúng đã lệch: một đợt thêm 10 migration chỉ vào bản thứ nhất khiến MỌI
 * tenant tạo mới thiếu 10 migration cho tới lần khởi động stack kế tiếp — đúng
 * vào lúc khách hàng mới vừa đăng ký.
 *
 * Gộp về một chỗ thì lệch là chuyện không thể xảy ra nữa. Thêm migration mới:
 * sửa đúng file này, cả hai đường chạy đều thấy.
 *
 * `version` KHÔNG suy ra được từ tên file — `0003-runtime-model` trỏ vào
 * `0002-runtime-model.sql` do một lần đặt tên lệch trong quá khứ. Đó là lý do
 * danh sách phải khai tay chứ không quét thư mục: quét sẽ đăng ký lại migration
 * đó dưới một `version` khác và chạy lại nó trên các tenant đang chạy.
 */
export interface TenantModuleMigration {
  readonly version: string;
  /** Đường dẫn tương đối từ thư mục `migrations/`. */
  readonly path: string;
}

/**
 * Tenant-core migrations shared by new-tenant provisioning, deploy-time
 * upgrades and module provisioning. Keep the explicit order: historical
 * filenames are not a reliable ordering key.
 */
export const TENANT_CORE_MIGRATIONS: readonly TenantModuleMigration[] = [
  { version: '0001-core-schema', path: 'tenant/core/0001-core-schema.sql' },
  {
    version: '0002-organization-soft-delete',
    path: 'tenant/core/0002-organization-soft-delete.sql',
  },
  {
    version: '0003-organization-tree-layout',
    path: 'tenant/core/0003-organization-tree-layout.sql',
  },
  {
    version: '0004-organization-category',
    path: 'tenant/core/0004-organization-category.sql',
  },
  {
    version: '0005-organization-head-position',
    path: 'tenant/core/0005-organization-head-position.sql',
  },
  {
    version: '0006-position-reports-to',
    path: 'tenant/core/0006-position-reports-to.sql',
  },
  {
    version: '0005-tenant-rbac-legacy-compat',
    path: 'tenant/core/0005-tenant-rbac-legacy-compat.sql',
  },
  {
    version: '0005-tenant-rbac',
    path: 'tenant/core/0005-tenant-rbac.sql',
  },
  {
    version: '0007-default-tenant-user-role',
    path: 'tenant/core/0007-default-tenant-user-role.sql',
  },
  { version: '0006-employees', path: 'tenant/core/0006-employees.sql' },
  {
    version: '0007-org-hrm-bridge',
    path: 'tenant/core/0007-org-hrm-bridge.sql',
  },
  {
    version: '0008-org-outbox-triggers',
    path: 'tenant/core/0008-org-outbox-triggers.sql',
  },
  {
    version: '0009-assignment-source-decision',
    path: 'tenant/core/0009-assignment-source-decision.sql',
  },
  {
    version: '0010-outbox-envelope-and-node-types',
    path: 'tenant/core/0010-outbox-envelope-and-node-types.sql',
  },
  {
    version: '0008-notifications',
    path: 'tenant/core/0008-notifications.sql',
  },
  {
    // Phải chạy sau các migration RBAC (0005-tenant-rbac, 0007-default-tenant-user-role).
    version: '0011-module-access-from-actions',
    path: 'tenant/core/0011-module-access-from-actions.sql',
  },
  {
    // Thay hàm trigger của 0005-tenant-rbac; cần outbox của tenant/0001-integration.
    version: '0012-authorization-changed-event',
    path: 'tenant/core/0012-authorization-changed-event.sql',
  },
  {
    // Dùng hàm trigger của 0012-authorization-changed-event.
    version: '0013-user-permission-grants',
    path: 'tenant/core/0013-user-permission-grants.sql',
  },
  { version: '0014-user-profiles', path: 'tenant/core/0014-user-profiles.sql' },
  // Chat nội bộ của core: chạy cho mọi tenant, không phụ thuộc phân hệ nào được bật.
  { version: '0015-core-chat', path: 'tenant/core/0015-core-chat.sql' },
  { version: '0016-web-push-subscriptions', path: 'tenant/core/0016-web-push-subscriptions.sql' },
  {
    version: '0014-hrm-request-approve-merge',
    path: 'tenant/core/0014-hrm-request-approve-merge.sql',
  },
  {
    version: '0017-fcm-device-tokens',
    path: 'tenant/core/0017-fcm-device-tokens.sql',
  },
  {
    version: '0018-allow-null-user-in-assignments',
    path: 'tenant/core/0018-allow-null-user-in-assignments.sql',
  },
  // Chat: xoá lịch sử phía mình, mục chia sẻ, ảnh đại diện nhóm (cần 0015-core-chat).
  {
    version: '0019-chat-clear-history-group-avatar',
    path: 'tenant/core/0019-chat-clear-history-group-avatar.sql',
  },
  // Lịch biểu của core (bảng calendar_* trong core_schema); chạy cho mọi tenant.
  { version: '0020-calendar', path: 'tenant/core/0020-calendar.sql' },
  // Cấp quyền Lịch biểu mặc định cho vai trò tenant-user (cần các migration RBAC 0005 và 0007).
  { version: '0021-calendar-default-permissions', path: 'tenant/core/0021-calendar-default-permissions.sql' },
  // Chat nội bộ: ghim, tắt thông báo có thời hạn, đánh dấu chưa đọc, ẩn cuộc trò chuyện (theo từng thành viên).
  { version: '0022-chat-conversation-prefs', path: 'tenant/core/0022-chat-conversation-prefs.sql' },
  // Chat nội bộ: ghim tin nhắn ở đầu cuộc trò chuyện.
  { version: '0023-chat-pinned-messages', path: 'tenant/core/0023-chat-pinned-messages.sql' },
  // Chat nội bộ: tên gợi nhớ riêng của từng người cho đồng nghiệp (chat 1-1).
  { version: '0024-chat-contact-aliases', path: 'tenant/core/0024-chat-contact-aliases.sql' },
  // Chat nội bộ: nhắc hẹn trong hội thoại (kiểu Zalo).
  { version: '0025-chat-reminders', path: 'tenant/core/0025-chat-reminders.sql' },
  // Chat nội bộ: chỉ mục cho trả lời tin (xoá tin/cuộc không còn quét toàn bảng).
  { version: '0026-chat-reply-index', path: 'tenant/core/0026-chat-reply-index.sql' },
  // Chat nội bộ: cuộc chung toàn công ty có ảnh đại diện (nới ràng buộc avatar).
  { version: '0027-chat-company-avatar', path: 'tenant/core/0027-chat-company-avatar.sql' },
  { version: '0028-acting-managers', path: 'tenant/core/0028-acting-managers.sql' },
  // Tối ưu lưu trữ chat nội bộ: khoá chống gửi trùng tạm, cột has_link, fillfactor, chỉ mục trigram tìm tin (0029); gỡ hai chỉ mục cũ (0030).
  { version: '0029-chat-storage-optimizations', path: 'tenant/core/0029-chat-storage-optimizations.sql' },
  { version: '0030-chat-drop-legacy-indexes', path: 'tenant/core/0030-chat-drop-legacy-indexes.sql' },
  // Giao diện (font, cỡ chữ, màu, bảng) cấu hình theo công ty.
  { version: '0031-ui-theme', path: 'tenant/core/0031-ui-theme.sql' },
  // Điều xe trong Lịch biểu: xe, tài xế, lịch điều xe (độc lập với các phân hệ khác).
  { version: '0032-calendar-fleet', path: 'tenant/core/0032-calendar-fleet.sql' },
  // Lịch điều xe gán nhiều dự án; nguồn "Điều xe" trên tab Lịch.
  { version: '0033-calendar-fleet-projects', path: 'tenant/core/0033-calendar-fleet-projects.sql' },
  // Hộp thông báo của trợ lý máy tính (bù thông báo bỏ lỡ khi máy tắt).
  { version: '0034-desktop-notices', path: 'tenant/core/0034-desktop-notices.sql' },
  { version: '0035-desktop-notices-read', path: 'tenant/core/0035-desktop-notices-read.sql' },
  // Thẻ cuộc gọi trong hội thoại (tin kind = 'call' do worker tạo khi cuộc gọi kết thúc).
  { version: '0036-chat-call-messages', path: 'tenant/core/0036-chat-call-messages.sql' },
  // Họp bằng link: cuộc họp bền (tên, mã link, người tạo) trong chat_schema.meetings.
  { version: '0037-chat-meetings', path: 'tenant/core/0037-chat-meetings.sql' },
  // Tuỳ chỉnh khối chào Trang chủ theo người dùng, cộng mặc định chung của công ty.
  { version: '0038-home-hero-prefs', path: 'tenant/core/0038-home-hero-prefs.sql' },
  // Token VoIP (PushKit) của iOS để đổ chuông cuộc gọi khi app tắt hẳn.
  { version: '0039-fcm-voip-token', path: 'tenant/core/0039-fcm-voip-token.sql' },
  // Quyền ghi âm cuộc gọi: cấp sẵn cho mọi vai trò hiện có để giữ hành vi cũ.
  { version: '0040-chat-call-record-permission', path: 'tenant/core/0040-chat-call-record-permission.sql' },
  // Cấp sẵn quyền xem giá vốn Kho cho người đang vào được Kho trước khi API bắt đầu che giá.
  { version: '0041-inventory-cost-read-grant', path: 'tenant/core/0041-inventory-cost-read-grant.sql' },
  // Cấp sẵn quyền xem giá vốn và công nợ CRM cho người lập đơn / xem báo cáo trước khi API bắt đầu che.
  { version: '0042-crm-cost-receivable-grant', path: 'tenant/core/0042-crm-cost-receivable-grant.sql' },
  // Cấp sẵn quyền tài chính/khách hàng/tạo dự án/xoá việc của Workspace và xem số tiền/tạo hộ của Quy trình trước khi API thực thi.
  { version: '0043-workspace-procedure-rbac-grants', path: 'tenant/core/0043-workspace-procedure-rbac-grants.sql' },
  // Cấp sẵn social.read và social.post.write cho mọi vai trò hiện có, trước khi quản trị tenant có thể bật "chỉ người được cấp quyền".
  { version: '0044-social-member-permissions-grant', path: 'tenant/core/0044-social-member-permissions-grant.sql' },
  // Cấp sẵn hrm.request.approve cho cấp trên gián tiếp theo sơ đồ tổ chức, trước khi các route "Việc cần xử lý" đòi quyền duyệt.
  { version: '0045-hrm-request-approve-skip-level-grant', path: 'tenant/core/0045-hrm-request-approve-skip-level-grant.sql' },
  { version: '0046-chat-meeting-guests', path: 'tenant/core/0046-chat-meeting-guests.sql' },
  { version: '0047-chat-locations', path: 'tenant/core/0047-chat-locations.sql' },
  { version: '0048-chat-stickers', path: 'tenant/core/0048-chat-stickers.sql' },
  { version: '0049-chat-user-settings', path: 'tenant/core/0049-chat-user-settings.sql' },
  { version: '0050-notification-pending-resolutions', path: 'tenant/core/0050-notification-pending-resolutions.sql' },
  { version: '0051-data-scope-grants', path: 'tenant/core/0051-data-scope-grants.sql' },
  { version: '0052-reports', path: 'tenant/core/0052-reports.sql' },
  { version: '0053-calendar-fleet-requests', path: 'tenant/core/0053-calendar-fleet-requests.sql' },
  { version: '0054-calendar-fleet-history', path: 'tenant/core/0054-calendar-fleet-history.sql' },
  { version: '0055-calendar-fleet-adjusters', path: 'tenant/core/0055-calendar-fleet-adjusters.sql' },
  { version: '0056-chat-group-management', path: 'tenant/core/0056-chat-group-management.sql' },
  { version: '0057-mail-tich-hop', path: 'tenant/core/0057-mail-tich-hop.sql' },
  { version: '0058-mail-mo-rong', path: 'tenant/core/0058-mail-mo-rong.sql' },
  { version: '0059-mail-thong-bao', path: 'tenant/core/0059-mail-thong-bao.sql' },
  { version: '0060-chat-meeting-participants', path: 'tenant/core/0060-chat-meeting-participants.sql' },
  { version: '0061-connect-tai-khoan-khach', path: 'tenant/core/0061-connect-tai-khoan-khach.sql' },
  { version: '0062-connect-hoi-thoai', path: 'tenant/core/0062-connect-hoi-thoai.sql' },
  { version: '0063-connect-quan-ly-hoi-thoai', path: 'tenant/core/0063-connect-quan-ly-hoi-thoai.sql' },
  { version: '0064-connect-chat-ngang-bang', path: 'tenant/core/0064-connect-chat-ngang-bang.sql' },
  { version: '0065-fcm-app-version', path: 'tenant/core/0065-fcm-app-version.sql' },
  { version: '0066-connect-tin-chao-qr-cong-ty', path: 'tenant/core/0066-connect-tin-chao-qr-cong-ty.sql' },
  { version: '0067-connect-goi-khach', path: 'tenant/core/0067-connect-goi-khach.sql' },
  { version: '0068-connect-ip-goc', path: 'tenant/core/0068-connect-ip-goc.sql' },
  // Trả lời đúng một ảnh/tệp của tin (chat nội bộ và ERP Connect): cột `reply_to_attachment_id` có thể rỗng.
  { version: '0069-chat-tra-loi-anh', path: 'tenant/core/0069-chat-tra-loi-anh.sql' },
  // ERP Connect: tên gợi nhớ 1-1, nguồn phiên khách (chỉ thêm cột có thể rỗng).
  { version: '0070-connect-ten-goi-nho-mat-khau', path: 'tenant/core/0070-connect-ten-goi-nho-mat-khau.sql' },
  // ERP Connect theo mẫu khách hàng: gắn tài khoản khách với khách hàng/người liên hệ CRM, quyền trong cổng khách (chỉ thêm cột).
  { version: '0071-connect-khach-crm-quyen', path: 'tenant/core/0071-connect-khach-crm-quyen.sql' },
  // ERP Connect: tài khoản khách dùng chung ở phía doanh nghiệp: bản sao quyền riêng tư, lưu vết người mời, mã mời gõ tay (chỉ thêm cột và chỉ mục).
  { version: '0072-connect-tai-khoan-chung', path: 'tenant/core/0072-connect-tai-khoan-chung.sql' },
  // ERP Connect theo mẫu khách hàng: tin tự xoá của khách (`messages.expires_at`), công ty cho phép tự xoá / xuất PDF (chỉ thêm cột).
  { version: '0073-connect-rieng-tu-tu-xoa', path: 'tenant/core/0073-connect-rieng-tu-tu-xoa.sql' },
  // ERP Connect: lưu tin, xoá với tôi, mẫu trả lời nhanh, thời hạn thu hồi theo công ty (chỉ thêm bảng mới và cột có mặc định).
  { version: '0074-connect-luu-an-tin-mau-tra-loi', path: 'tenant/core/0074-connect-luu-an-tin-mau-tra-loi.sql' },
  // ERP Connect theo mẫu (phần W3): khách mời đồng nghiệp, nhóm do khách tạo, lưu vết người mời, sự kiện nhóm (chỉ thêm cột có thể rỗng và bảng mới).
  { version: '0075-connect-moi-dong-nghiep-nhom-su-kien', path: 'tenant/core/0075-connect-moi-dong-nghiep-nhom-su-kien.sql' },
  // ERP Connect ↔ CRM (W4): nhãn CRM của lời mời, tắt khuyến mãi, nút đã bấm trên thẻ ERP, đợt thông báo khuyến mãi (chỉ thêm cột/bảng).
  { version: '0076-connect-crm-don-hang-khuyen-mai', path: 'tenant/core/0076-connect-crm-don-hang-khuyen-mai.sql' },
  // ERP Connect theo mẫu (W5): liên kết tin ↔ bản ghi ERP (Biến thành…, Hub Liên kết từ chat), cài đặt work_settings (chỉ thêm bảng/cột).
  { version: '0077-connect-lien-ket-nghiep-vu', path: 'tenant/core/0077-connect-lien-ket-nghiep-vu.sql' },
  // ERP Connect theo mẫu (W6): cài đặt gọi nhóm/họp online, thiết bị mặc định của khách, lịch sử gọi, cuộc họp online gắn hội thoại (chỉ bảng mới).
  { version: '0078-connect-goi-nhom-hop-online', path: 'tenant/core/0078-connect-goi-nhom-hop-online.sql' },
  // ERP Connect theo mẫu (phần W7): vùng Cá nhân — bạn bè, chat 1-1 bạn bè, nhật ký, tệp chuyển tạm (bảng mới, chỉ có dữ liệu ở DB vùng cá nhân).
  { version: '0079-connect-vung-ca-nhan', path: 'tenant/core/0079-connect-vung-ca-nhan.sql' },
  // Cuộc chung toàn công ty thành nhóm thường có quản lý thành viên (cột `company_wide`); số 0080 vì 0070–0079 đã dành cho ERP Connect.
  { version: '0080-chat-nhom-chung-thanh-vien', path: 'tenant/core/0080-chat-nhom-chung-thanh-vien.sql' },
  // Email cá nhân (email khôi phục) của nhân viên + mã xác nhận băm; quên mật khẩu gửi mật khẩu mới tới email này (chỉ thêm bảng mới). Số 0081 bỏ trống.
  { version: '0082-email-ca-nhan-khoi-phuc', path: 'tenant/core/0082-email-ca-nhan-khoi-phuc.sql' },
  // ERP Connect: link mời cá nhân / link vào lại mặc định không hết hạn + cài đặt "Hạn link mời"; mở lại lời mời gắn tài khoản chưa dùng, chưa thu hồi (kể cả đã quá hạn).
  { version: '0083-connect-link-moi-khong-het-han', path: 'tenant/core/0083-connect-link-moi-khong-het-han.sql' },
  // Tên + ảnh đại diện của Trợ lý AI theo công ty (mặc định "ERP AI"), một dòng duy nhất; chỉ thêm bảng mới, không gán quyền.
  { version: '0084-ten-tro-ly-ai', path: 'tenant/core/0084-ten-tro-ly-ai.sql' },
  // ERP Connect kiểm duyệt: cột `messages.moderated_at` (tin bị gỡ) + chỉ mục nhật ký theo action; chỉ thêm cột/chỉ mục, không gán quyền.
  { version: '0085-connect-kiem-duyet', path: 'tenant/core/0085-connect-kiem-duyet.sql' },
  // Chat nội bộ không lưu trùng tệp: cột `attachments.content_sha256` + chỉ mục; bỏ UNIQUE của `storage_key` (nhiều bản ghi dùng chung một object,
  // xoá object chỉ khi không còn bản ghi nào trỏ tới). Không gán quyền.
  { version: '0086-chat-tep-khu-trung', path: 'tenant/core/0086-chat-tep-khu-trung.sql' },
  // ERP Connect nhắc hẹn trong chat với khách: bảng `connect_schema.reminders`; chỉ thêm bảng, không gán quyền.
  { version: '0087-connect-nhac-hen', path: 'tenant/core/0087-connect-nhac-hen.sql' },
  // ERP Connect vị trí trực tiếp: bảng `connect_schema.location_points` (hành trình); chỉ thêm bảng, không gán quyền.
  { version: '0088-connect-vi-tri-truc-tiep', path: 'tenant/core/0088-connect-vi-tri-truc-tiep.sql' },
  // Tối ưu hiệu năng: chỉ mục `employees(user_id)` và `organization_nodes(parent_id)` (bản ghi còn hoạt động) cho truy vấn tra
  // nhân sự theo tài khoản không kèm tenant_id và đi cây đơn vị; chỉ thêm chỉ mục. Số 0087–0088 đã dành cho ERP Connect (nhánh khác).
  { version: '0089-chi-muc-tra-nhan-su-theo-tai-khoan', path: 'tenant/core/0089-chi-muc-tra-nhan-su-theo-tai-khoan.sql' },
  // Mã hoá tin nhắn khi lưu (chat nội bộ + ERP Connect): bảng khoá dữ liệu đã bọc, tiến độ job, cột `search_tokens` (tìm kiếm mù); bỏ ràng buộc
  // độ dài trên cột chứa bản mã (kiểm ở ứng dụng), nới varchar → text. Số 0089 dành cho nhánh tối ưu. Không gán quyền.
  { version: '0090-ma-hoa-tin-nhan', path: 'tenant/core/0090-ma-hoa-tin-nhan.sql' },
  // Mã hoá toạ độ chia sẻ vị trí: `location_points.coords` (bản mã), bỏ NOT NULL của lat/lng; con trỏ `last_key` cho job mã hoá với khoá ghép.
  // Không gán quyền.
  { version: '0091-ma-hoa-vi-tri', path: 'tenant/core/0091-ma-hoa-vi-tri.sql' },
  // Mã hoá nội dung thông báo (chuông, sự kiện đồng bộ, hộp của trợ lý máy tính): nới các cột tiêu đề/nội dung sang text. Không gán quyền.
  { version: '0092-ma-hoa-thong-bao', path: 'tenant/core/0092-ma-hoa-thong-bao.sql' },
  // Nhật ký hoạt động (docs/nhat-ky-hoat-dong.md): `audit_events` chia phân vùng tháng, chỉ thêm (trigger chặn sửa/xoá), hash nối chuỗi
  // theo seq; `audit_chain`, `audit_archives`, hàm tạo phân vùng. Chỉ thêm bảng/hàm; không gán quyền (chỉ tenant-admin xem của mọi người).
  { version: '0093-nhat-ky-hoat-dong', path: 'tenant/core/0093-nhat-ky-hoat-dong.sql' },
  // Ẩn trạng thái hoạt động: cột `chat_schema.user_settings.hide_presence`. Không gán quyền.
  { version: '0094-an-trang-thai-hoat-dong', path: 'tenant/core/0094-an-trang-thai-hoat-dong.sql' },
  // Chat nội bộ: "Lưu tin nhắn" (`chat_schema.saved_messages`) và "Xoá chỉ ở phía tôi" (`chat_schema.message_hides`) theo từng người. Không gán quyền.
  { version: '0095-chat-luu-an-tin', path: 'tenant/core/0095-chat-luu-an-tin.sql' },
];

export const TENANT_MODULE_MIGRATIONS: Readonly<
  Record<string, readonly TenantModuleMigration[]>
> = {
  // Trợ lý (savina-agent) không có bảng trong DB tenant; migration rỗng để bật phân hệ được.
  assistant: [{ version: '0001-assistant', path: 'tenant/assistant/0001-assistant.sql' }],
  // Văn thư: công văn đến, phòng ban xử lý, phát hành, lưu trữ (tệp nằm ở Hệ dùng chung).
  correspondence: [
    { version: '0001-correspondence', path: 'tenant/correspondence/0001-correspondence.sql' },
    { version: '0002-incoming-outgoing-flows', path: 'tenant/correspondence/0002-incoming-outgoing-flows.sql' },
    { version: '0003-revoke-and-delete', path: 'tenant/correspondence/0003-revoke-and-delete.sql' },
    { version: '0004-dynamic-workflow-steps', path: 'tenant/correspondence/0004-dynamic-workflow-steps.sql' },
    { version: '0005-directive-intake-tracking', path: 'tenant/correspondence/0005-directive-intake-tracking.sql' },
    { version: '0006-step-modes-info-role', path: 'tenant/correspondence/0006-step-modes-info-role.sql' },
    { version: '0007-registers-numbering-signer', path: 'tenant/correspondence/0007-registers-numbering-signer.sql' },
    { version: '0008-conditions-fixed-units-personal', path: 'tenant/correspondence/0008-conditions-fixed-units-personal.sql' },
    { version: '0009-outgoing-sent-as', path: 'tenant/correspondence/0009-outgoing-sent-as.sql' },
    { version: '0010-chosen-workflow', path: 'tenant/correspondence/0010-chosen-workflow.sql' },
    // Nhật ký thay đổi cấu hình văn thư và xuất sổ.
    { version: '0011-correspondence-config-audit', path: 'tenant/correspondence/0011-correspondence-config-audit.sql' },
  ],
  // Bán hàng: khách hàng, cơ hội, báo giá, hợp đồng, đơn bán, công nợ, bảo hành.
  crm: [
    { version: '0001-crm-foundation', path: 'tenant/crm/0001-crm-foundation.sql' },
    { version: '0002-customers', path: 'tenant/crm/0002-customers.sql' },
    { version: '0003-leads-opportunities', path: 'tenant/crm/0003-leads-opportunities.sql' },
    { version: '0004-activities', path: 'tenant/crm/0004-activities.sql' },
    { version: '0005-pricing', path: 'tenant/crm/0005-pricing.sql' },
    { version: '0006-quotes', path: 'tenant/crm/0006-quotes.sql' },
    { version: '0007-contracts', path: 'tenant/crm/0007-contracts.sql' },
    { version: '0008-sales-orders', path: 'tenant/crm/0008-sales-orders.sql' },
    { version: '0009-receivables', path: 'tenant/crm/0009-receivables.sql' },
    { version: '0010-warranty', path: 'tenant/crm/0010-warranty.sql' },
    { version: '0011-sales-facts', path: 'tenant/crm/0011-sales-facts.sql' },
    { version: '0012-payment-term-full-delivery', path: 'tenant/crm/0012-payment-term-full-delivery.sql' },
    { version: '0013-warranty-warehouse-settings', path: 'tenant/crm/0013-warranty-warehouse-settings.sql' },
    { version: '0014-contract-reservation-completed', path: 'tenant/crm/0014-contract-reservation-completed.sql' },
    { version: '0015-order-line-reservation-completed', path: 'tenant/crm/0015-order-line-reservation-completed.sql' },
    { version: '0016-order-reservation-completed', path: 'tenant/crm/0016-order-reservation-completed.sql' },
    { version: '0017-pipelines', path: 'tenant/crm/0017-pipelines.sql' },
    { version: '0018-opportunity-pipeline', path: 'tenant/crm/0018-opportunity-pipeline.sql' },
    { version: '0019-opportunity-stage-plan', path: 'tenant/crm/0019-opportunity-stage-plan.sql' },
    { version: '0020-documents', path: 'tenant/crm/0020-documents.sql' },
    { version: '0021-business-plans', path: 'tenant/crm/0021-business-plans.sql' },
    { version: '0022-opportunity-estimate', path: 'tenant/crm/0022-opportunity-estimate.sql' },
    { version: '0023-tender', path: 'tenant/crm/0023-tender.sql' },
    { version: '0024-tender-pipeline', path: 'tenant/crm/0024-tender-pipeline.sql' },
    { version: '0025-tender-reminder', path: 'tenant/crm/0025-tender-reminder.sql' },
    { version: '0026-pipeline-care-suggestion', path: 'tenant/crm/0026-pipeline-care-suggestion.sql' },
    { version: '0027-care-notes', path: 'tenant/crm/0027-care-notes.sql' },
    { version: '0028-quote-form-fields', path: 'tenant/crm/0028-quote-form-fields.sql' },
    { version: '0029-quote-form-tables', path: 'tenant/crm/0029-quote-form-tables.sql' },
    { version: '0030-quote-custom-fields', path: 'tenant/crm/0030-quote-custom-fields.sql' },
    { version: '0031-promotions', path: 'tenant/crm/0031-promotions.sql' },
    { version: '0032-document-references', path: 'tenant/crm/0032-document-references.sql' },
    { version: '0033-customer-kinds', path: 'tenant/crm/0033-customer-kinds.sql' },
    { version: '0034-quote-template-layouts', path: 'tenant/crm/0034-quote-template-layouts.sql' },
    { version: '0035-sales-organizations', path: 'tenant/crm/0035-sales-organizations.sql' },
    { version: '0036-business-plan-procedure', path: 'tenant/crm/0036-business-plan-procedure.sql' },
    { version: '0037-line-warehouses', path: 'tenant/crm/0037-line-warehouses.sql' },
    { version: '0038-customer-price-list', path: 'tenant/crm/0038-customer-price-list.sql' },
    { version: '0039-price-list-default-sync', path: 'tenant/crm/0039-price-list-default-sync.sql' },
    { version: '0040-vat-overrides', path: 'tenant/crm/0040-vat-overrides.sql' },
    { version: '0041-delivery-returns', path: 'tenant/crm/0041-delivery-returns.sql' },
    { version: '0042-object-approvals', path: 'tenant/crm/0042-object-approvals.sql' },
    { version: '0043-testinghub-sync', path: 'tenant/crm/0043-testinghub-sync.sql' },
    { version: '0044-testinghub-inbound', path: 'tenant/crm/0044-testinghub-inbound.sql' },
    { version: '0045-connect-order-notices', path: 'tenant/crm/0045-connect-order-notices.sql' },
    { version: '0046-price-history-indexes', path: 'tenant/crm/0046-price-history-indexes.sql' },
    { version: '0047-quote-volume-readings', path: 'tenant/crm/0047-quote-volume-readings.sql' },
    { version: '0048-quote-review', path: 'tenant/crm/0048-quote-review.sql' },
    { version: '0049-configurable-sales-process', path: 'tenant/crm/0049-configurable-sales-process.sql' },
  ],
  finance: [
    { version: '0001-finance', path: 'tenant/finance/0001-finance.sql' },
    { version: '0002-finance-approval', path: 'tenant/finance/0002-finance-approval.sql' },
    { version: '0003-finance-attachments', path: 'tenant/finance/0003-finance-attachments.sql' },
    { version: '0004-finance-workspace-links', path: 'tenant/finance/0004-finance-workspace-links.sql' },
    { version: '0005-finance-voucher-codes', path: 'tenant/finance/0005-finance-voucher-codes.sql' },
    { version: '0006-finance-voucher-sources', path: 'tenant/finance/0006-finance-voucher-sources.sql' },
    { version: '0007-finance-source-reversal', path: 'tenant/finance/0007-finance-source-reversal.sql' },
    { version: '0008-voucher-attachment-purpose', path: 'tenant/finance/0008-voucher-attachment-purpose.sql' },
    { version: '0009-finance-negative-balance-user-columns', path: 'tenant/finance/0009-finance-negative-balance-user-columns.sql' },
    { version: '0010-external-source', path: 'tenant/finance/0010-external-source.sql' },
    { version: '0011-require-allocation', path: 'tenant/finance/0011-require-allocation.sql' },
    { version: '0012-reason-require-project', path: 'tenant/finance/0012-reason-require-project.sql' },
    { version: '0013-ledger-posting-cycle', path: 'tenant/finance/0013-ledger-posting-cycle.sql' },
    { version: '0014-procedure-voucher-defaults', path: 'tenant/finance/0014-procedure-voucher-defaults.sql' },
    // Nhật ký thay đổi cấu hình tiền (khoá sổ, tự duyệt, gán quy trình duyệt, số dư đầu kỳ).
    { version: '0015-config-log', path: 'tenant/finance/0015-config-log.sql' },
    // Hồ sơ nhiều dự án, pha 1: cột allocation_key + unique (hồ sơ, dòng phân bổ).
    { version: '0016-voucher-sources-allocation-key', path: 'tenant/finance/0016-voucher-sources-allocation-key.sql' },
    // Pha 2 (đăng ký 17/12/2026 sau khi code pha 1 đã chạy trên prod): gỡ unique cũ một hồ sơ một phiếu, mở công tắc "Tách phiếu theo dự án".
    { version: '0017-voucher-sources-drop-instance-unique', path: 'tenant/finance/0017-voucher-sources-drop-instance-unique.sql' },
  ],
  hrm: [
    { version: '0001-hrm', path: 'tenant/hrm/0001-hrm.sql' },
    {
      version: '0002-employee-identity',
      path: 'tenant/hrm/0002-employee-identity.sql',
    },
    {
      version: '0002-hrm-procedure-integration',
      path: 'tenant/hrm/0002-hrm-procedure-integration.sql',
    },
    {
      version: '0003-hrm-requests-enhancement',
      path: 'tenant/hrm/0003-hrm-requests-enhancement.sql',
    },
    {
      version: '0003-time-operations',
      path: 'tenant/hrm/0003-time-operations.sql',
    },
    {
      version: '0004-leave-operations',
      path: 'tenant/hrm/0004-leave-operations.sql',
    },
    {
      version: '0005-timesheet-calculation',
      path: 'tenant/hrm/0005-timesheet-calculation.sql',
    },
    {
      version: '0006-payroll-formulas',
      path: 'tenant/hrm/0006-payroll-formulas.sql',
    },
    {
      version: '0007-work-references',
      path: 'tenant/hrm/0007-work-references.sql',
    },
    {
      version: '0008-profile-corrections',
      path: 'tenant/hrm/0008-profile-corrections.sql',
    },
    {
      version: '0009-leave-carryover',
      path: 'tenant/hrm/0009-leave-carryover.sql',
    },
    { version: '0010-attachments', path: 'tenant/hrm/0010-attachments.sql' },
    {
      version: '0011-advance-settlement',
      path: 'tenant/hrm/0011-advance-settlement.sql',
    },
    {
      version: '0012-operations-and-workflow',
      path: 'tenant/hrm/0012-operations-and-workflow.sql',
    },
    // Compatibility must precede 0013 for tenants with the legacy family table.
    // Versions are durable identities; execution follows this explicit order.
    {
      version: '0014-hrm-profile-compatibility',
      path: 'tenant/hrm/0014-hrm-profile-compatibility.sql',
    },
    {
      version: '0013-payroll-support',
      path: 'tenant/hrm/0013-payroll-support.sql',
    },
    {
      version: '0015-hrm-procedure-sync',
      path: 'tenant/hrm/0015-hrm-procedure-sync.sql',
    },
    {
      version: '0015-procedure-definition-snapshot',
      path: 'tenant/hrm/0015-procedure-definition-snapshot.sql',
    },
    {
      version: '0015-shift-submission',
      path: 'tenant/hrm/0015-shift-submission.sql',
    },
    {
      version: '0016-hrm-lifecycle',
      path: 'tenant/hrm/0016-hrm-lifecycle.sql',
    },
    {
      version: '0016-family-contract-lifecycle',
      path: 'tenant/hrm/0016-family-contract-lifecycle.sql',
    },
    {
      version: '0016-time-lifecycle',
      path: 'tenant/hrm/0016-time-lifecycle.sql',
    },
    {
      version: '0017-hrm-request-drafts',
      path: 'tenant/hrm/0017-hrm-request-drafts.sql',
    },
    {
      version: '0018-hrm-request-reversals',
      path: 'tenant/hrm/0018-hrm-request-reversals.sql',
    },
    {
      version: '0019-timesheet-attachment-lifecycle',
      path: 'tenant/hrm/0019-timesheet-attachment-lifecycle.sql',
    },
    {
      version: '0020-payroll-lifecycle',
      path: 'tenant/hrm/0020-payroll-lifecycle.sql',
    },
    {
      version: '0021-hrm-offboarding-event',
      path: 'tenant/hrm/0021-hrm-offboarding-event.sql',
    },
    {
      version: '0022-hrm-policy-single-owner',
      path: 'tenant/hrm/0022-hrm-policy-single-owner.sql',
    },
    {
      version: '0024-leave-type-merge',
      path: 'tenant/hrm/0024-leave-type-merge.sql',
    },
    {
      version: '0026-payroll-segregation-of-duties',
      path: 'tenant/hrm/0026-payroll-segregation-of-duties.sql',
    },
    {
      version: '0027-hrm-default-direct-bindings',
      path: 'tenant/hrm/0027-hrm-default-direct-bindings.sql',
    },
    {
      version: '0028-hrm-approval-policy',
      path: 'tenant/hrm/0028-hrm-approval-policy.sql',
    },
    {
      version: '0029-hrm-procedure-step-progress',
      path: 'tenant/hrm/0029-hrm-procedure-step-progress.sql',
    },
    {
      version: '0030-hrm-procedure-field-mappings',
      path: 'tenant/hrm/0030-hrm-procedure-field-mappings.sql',
    },
    {
      version: '0031-hrm-profile-documents',
      path: 'tenant/hrm/0031-hrm-profile-documents.sql',
    },
    {
      version: '0032-hrm-personnel-decisions',
      path: 'tenant/hrm/0032-hrm-personnel-decisions.sql',
    },
    {
      version: '0033-leave-annual-policy',
      path: 'tenant/hrm/0033-leave-annual-policy.sql',
    },
    {
      version: '0034-hrm-unit-shift-assignments',
      path: 'tenant/hrm/0034-hrm-unit-shift-assignments.sql',
    },
    {
      version: '0035-hrm-work-schedules',
      path: 'tenant/hrm/0035-hrm-work-schedules.sql',
    },
    {
      version: '0036-hrm-work-schedule-rules',
      path: 'tenant/hrm/0036-hrm-work-schedule-rules.sql',
    },
    {
      version: '0035-leave-no-pending-hold',
      path: 'tenant/hrm/0035-leave-no-pending-hold.sql',
    },
    {
      version: '0036-leave-unpaid-no-balance',
      path: 'tenant/hrm/0036-leave-unpaid-no-balance.sql',
    },
    {
      version: '0037-request-reason-catalog',
      path: 'tenant/hrm/0037-request-reason-catalog.sql',
    },
    {
      version: '0038-request-reason-categories',
      path: 'tenant/hrm/0038-request-reason-categories.sql',
    },
    {
      version: '0039-request-catalog-codes',
      path: 'tenant/hrm/0039-request-catalog-codes.sql',
    },
    {
      version: '0043-ot-type-info-no-coordinates',
      path: 'tenant/hrm/0043-ot-type-info-no-coordinates.sql',
    },
    {
      version: '0044-hrm-annual-leave-single-policy',
      path: 'tenant/hrm/0044-hrm-annual-leave-single-policy.sql',
    },
    {
      version: '0045-hrm-request-reasons',
      path: 'tenant/hrm/0045-hrm-request-reasons.sql',
    },
    {
      version: '0046-hrm-timesheet-month-close',
      path: 'tenant/hrm/0046-hrm-timesheet-month-close.sql',
    },
    {
      version: '0047-hrm-request-types',
      path: 'tenant/hrm/0047-hrm-request-types.sql',
    },
    {
      version: '0048-hrm-timesheet-payroll-linkage',
      path: 'tenant/hrm/0048-hrm-timesheet-payroll-linkage.sql',
    },
    {
      version: '0049-hrm-ot-reason-rate',
      path: 'tenant/hrm/0049-hrm-ot-reason-rate.sql',
    },
    {
      version: '0050-hrm-request-comments',
      path: 'tenant/hrm/0050-hrm-request-comments.sql',
    },
    {
      version: '0051-hrm-leave-settlements-legacy',
      path: 'tenant/hrm/0051-hrm-leave-settlements-legacy.sql',
    },
    {
      version: '0052-hrm-timesheet-standard-policies',
      path: 'tenant/hrm/0052-hrm-timesheet-standard-policies.sql',
    },
    {
      version: '0053-hrm-schedule-auto-attendance',
      path: 'tenant/hrm/0053-hrm-schedule-auto-attendance.sql',
    },
    {
      version: '0054-hrm-direct-fallback-position',
      path: 'tenant/hrm/0054-hrm-direct-fallback-position.sql',
    },
    {
      version: '0055-hrm-auto-attendance-settings',
      path: 'tenant/hrm/0055-hrm-auto-attendance-settings.sql',
    },
    { version: '0056-hrm-fleet', path: 'tenant/hrm/0056-hrm-fleet.sql' },
    {
      version: '0056-hrm-shift-soft-delete',
      path: 'tenant/hrm/0056-hrm-shift-soft-delete.sql',
    },
    {
      version: '0057-hrm-leave-type-code-partial-unique',
      path: 'tenant/hrm/0057-hrm-leave-type-code-partial-unique.sql',
    },
    {
      version: '0058-hrm-system-request-type-legacy-code',
      path: 'tenant/hrm/0058-hrm-system-request-type-legacy-code.sql',
    },
    {
      version: '0059-hrm-request-comment-attachments',
      path: 'tenant/hrm/0059-hrm-request-comment-attachments.sql',
    },
    {
      version: '0060-hrm-personnel-decision-recorded',
      path: 'tenant/hrm/0060-hrm-personnel-decision-recorded.sql',
    },
    {
      version: '0061-hrm-personnel-decision-revoke',
      path: 'tenant/hrm/0061-hrm-personnel-decision-revoke.sql',
    },
    {
      version: '0062-hrm-personnel-decision-chain',
      path: 'tenant/hrm/0062-hrm-personnel-decision-chain.sql',
    },
    {
      version: '0063-hrm-leave-adjustment-actor-required',
      path: 'tenant/hrm/0063-hrm-leave-adjustment-actor-required.sql',
    },
    {
      version: '0064-hrm-request-quota-settings',
      path: 'tenant/hrm/0064-hrm-request-quota-settings.sql',
    },
    {
      version: '0065-hrm-attendance-source-auto',
      path: 'tenant/hrm/0065-hrm-attendance-source-auto.sql',
    },
    {
      version: '0066-hrm-auto-attendance-employees',
      path: 'tenant/hrm/0066-hrm-auto-attendance-employees.sql',
    },
    {
      version: '0067-hrm-backfill-calendar-holidays',
      path: 'tenant/hrm/0067-hrm-backfill-calendar-holidays.sql',
    },
    {
      version: '0068-hrm-drop-attendance-devices',
      path: 'tenant/hrm/0068-hrm-drop-attendance-devices.sql',
    },
    {
      version: '0021-notification-outbox-v1',
      path: 'tenant/hrm/0021-notification-outbox-v1.sql',
    },
    {
      version: '0034-hrm-offboarding-event-envelope',
      path: 'tenant/hrm/0034-hrm-offboarding-event-envelope.sql',
    },
    {
      version: '0034-hrm-request-project-links',
      path: 'tenant/hrm/0034-hrm-request-project-links.sql',
    },
    {
      version: '0035-hrm-request-trip-links',
      path: 'tenant/hrm/0035-hrm-request-trip-links.sql',
    },
    {
      version: '0036-hrm-project-request-reversed',
      path: 'tenant/hrm/0036-hrm-project-request-reversed.sql',
    },
    {
      version: '0052-leave-transaction-trigger-source',
      path: 'tenant/hrm/0052-leave-transaction-trigger-source.sql',
    },
    {
      version: '0069-hrm-request-on-behalf',
      path: 'tenant/hrm/0069-hrm-request-on-behalf.sql',
    },
    {
      version: '0070-hrm-attendance-site-assignments',
      path: 'tenant/hrm/0070-hrm-attendance-site-assignments.sql',
    },
    {
      version: '0071-hrm-attendance-location-settings',
      path: 'tenant/hrm/0071-hrm-attendance-location-settings.sql',
    },
    {
      version: '0072-hrm-attendance-site-unit-exclusions',
      path: 'tenant/hrm/0072-hrm-attendance-site-unit-exclusions.sql',
    },
    {
      version: '0073-hrm-direct-approver-source',
      path: 'tenant/hrm/0073-hrm-direct-approver-source.sql',
    },
    {
      version: '0074-hrm-correction-on-behalf',
      path: 'tenant/hrm/0074-hrm-correction-on-behalf.sql',
    },
    {
      version: '0075-hrm-last-resort-approver',
      path: 'tenant/hrm/0075-hrm-last-resort-approver.sql',
    },
    {
      version: '0076-hrm-request-time-rules',
      path: 'tenant/hrm/0076-hrm-request-time-rules.sql',
    },
    {
      version: '0077-hrm-comp-off-foundation',
      path: 'tenant/hrm/0077-hrm-comp-off-foundation.sql',
    },
    {
      version: '0078-hrm-comp-off-integration',
      path: 'tenant/hrm/0078-hrm-comp-off-integration.sql',
    },
    {
      version: '0079-hrm-comp-off-default-leave-type',
      path: 'tenant/hrm/0079-hrm-comp-off-default-leave-type.sql',
    },
    {
      version: '0080-hrm-trip-day-lines',
      path: 'tenant/hrm/0080-hrm-trip-day-lines.sql',
    },
    {
      version: '0081-hrm-comp-off-ledger-history',
      path: 'tenant/hrm/0081-hrm-comp-off-ledger-history.sql',
    },
    {
      version: '0082-hrm-leave-request-groups',
      path: 'tenant/hrm/0082-hrm-leave-request-groups.sql',
    },
    {
      version: '0083-hrm-request-replacements',
      path: 'tenant/hrm/0083-hrm-request-replacements.sql',
    },
    {
      version: '0084-hrm-ot-request-groups',
      path: 'tenant/hrm/0084-hrm-ot-request-groups.sql',
    },
    {
      version: '0085-hrm-shift-punch-block',
      path: 'tenant/hrm/0085-hrm-shift-punch-block.sql',
    },
    {
      version: '0086-hrm-attendance-site-soft-delete',
      path: 'tenant/hrm/0086-hrm-attendance-site-soft-delete.sql',
    },
    {
      version: '0087-hrm-fleet-soft-delete',
      path: 'tenant/hrm/0087-hrm-fleet-soft-delete.sql',
    },
    {
      version: '0088-hrm-leave-carryover-from-year',
      path: 'tenant/hrm/0088-hrm-leave-carryover-from-year.sql',
    },
    {
      version: '0089-hrm-comp-off-yearly-balances',
      path: 'tenant/hrm/0089-hrm-comp-off-yearly-balances.sql',
    },
    {
      version: '0090-hrm-employee-directory-resigned-support',
      path: 'tenant/hrm/0090-hrm-employee-directory-resigned-support.sql',
    },
    {
      version: '0091-hrm-direct-multi-approval',
      path: 'tenant/hrm/0091-hrm-direct-multi-approval.sql',
    },
    {
      version: '0092-hrm-reversal-reopen',
      path: 'tenant/hrm/0092-hrm-reversal-reopen.sql',
    },
    {
      version: '0093-hrm-holiday-series',
      path: 'tenant/hrm/0093-hrm-holiday-series.sql',
    },
    {
      version: '0094-hrm-remote-work-request-type',
      path: 'tenant/hrm/0094-hrm-remote-work-request-type.sql',
    },
    {
      version: '0095-hrm-secondment-orders',
      path: 'tenant/hrm/0095-hrm-secondment-orders.sql',
    },
    {
      version: '0096-hrm-secondment-projects',
      path: 'tenant/hrm/0096-hrm-secondment-projects.sql',
    },
    {
      version: '0097-hrm-request-post-approval-edits',
      path: 'tenant/hrm/0097-hrm-request-post-approval-edits.sql',
    },
    {
      version: '0098-hrm-approval-tab-counts-indexes',
      path: 'tenant/hrm/0098-hrm-approval-tab-counts-indexes.sql',
    },
    {
      version: '0099-hrm-approval-applied-date-indexes',
      path: 'tenant/hrm/0099-hrm-approval-applied-date-indexes.sql',
    },
    {
      version: '0100-hrm-decision-dates',
      path: 'tenant/hrm/0100-hrm-decision-dates.sql',
    },
    {
      version: '0101-hrm-salary-profile-audit',
      path: 'tenant/hrm/0101-hrm-salary-profile-audit.sql',
    },
    {
      version: '0102-hrm-pay-policies',
      path: 'tenant/hrm/0102-hrm-pay-policies.sql',
    },
    {
      version: '0103-hrm-payroll-timesheet-link',
      path: 'tenant/hrm/0103-hrm-payroll-timesheet-link.sql',
    },
    {
      version: '0104-hrm-payroll-review-adjustment',
      path: 'tenant/hrm/0104-hrm-payroll-review-adjustment.sql',
    },
    {
      version: '0105-hrm-request-comment-edited',
      path: 'tenant/hrm/0105-hrm-request-comment-edited.sql',
    },
    {
      version: '0106-hrm-absence-requests',
      path: 'tenant/hrm/0106-hrm-absence-requests.sql',
    },
    {
      version: '0107-hrm-absent-day-confirmations',
      path: 'tenant/hrm/0107-hrm-absent-day-confirmations.sql',
    },
    {
      version: '0108-hrm-notification-pending-backfill',
      path: 'tenant/hrm/0108-hrm-notification-pending-backfill.sql',
    },
    {
      version: '0109-hrm-salary-decision-drop-grades',
      path: 'tenant/hrm/0109-hrm-salary-decision-drop-grades.sql',
    },
    {
      version: '0110-hrm-payslip-policy-salary-rank',
      path: 'tenant/hrm/0110-hrm-payslip-policy-salary-rank.sql',
    },
    {
      version: '0111-hrm-decision-reward-discipline-termination',
      path: 'tenant/hrm/0111-hrm-decision-reward-discipline-termination.sql',
    },
    {
      version: '0112-hrm-attendance-adjustments',
      path: 'tenant/hrm/0112-hrm-attendance-adjustments.sql',
    },
    {
      version: '0113-hrm-contract-amendments',
      path: 'tenant/hrm/0113-hrm-contract-amendments.sql',
    },
    {
      version: '0114-hrm-absence-request-groups',
      path: 'tenant/hrm/0114-hrm-absence-request-groups.sql',
    },
  ],
  inventory: [
    { version: '0001-inventory', path: 'tenant/inventory/0001-inventory.sql' },
    {
      version: '0002-inventory-balance-unique',
      path: 'tenant/inventory/0002-inventory-balance-unique.sql',
    },
    {
      version: '0003-inventory-settings',
      path: 'tenant/inventory/0003-inventory-settings.sql',
    },
    {
      version: '0004-asset-fields',
      path: 'tenant/inventory/0004-asset-fields.sql',
    },
    {
      version: '0005-asset-documents',
      path: 'tenant/inventory/0005-asset-documents.sql',
    },
    {
      version: '0006-merge-assets',
      path: 'tenant/inventory/0006-merge-assets.sql',
    },
    {
      version: '0008-material-origin',
      path: 'tenant/inventory/0008-material-origin.sql',
    },
    {
      version: '0009-usage-state',
      path: 'tenant/inventory/0009-usage-state.sql',
    },
    { version: '0010-stocktake', path: 'tenant/inventory/0010-stocktake.sql' },
    {
      version: '0011-stock-documents',
      path: 'tenant/inventory/0011-stock-documents.sql',
    },
    {
      version: '0012-reservation-source',
      path: 'tenant/inventory/0012-reservation-source.sql',
    },
    {
      version: '0013-serial-quality',
      path: 'tenant/inventory/0013-serial-quality.sql',
    },
    { version: '0014-lots', path: 'tenant/inventory/0014-lots.sql' },
    {
      version: '0015-quality-blocked',
      path: 'tenant/inventory/0015-quality-blocked.sql',
    },
    { version: '0016-costing', path: 'tenant/inventory/0016-costing.sql' },
    {
      version: '0017-service-kind',
      path: 'tenant/inventory/0017-service-kind.sql',
    },
    // 0018-0020: đánh số lại từ 0011-0013 cũ (chưa merge) để nối tiếp các migration đã có trên dev/release.
    { version: '0018-inventory-lots', path: 'tenant/inventory/0018-inventory-lots.sql' },
    {
      version: '0019-asset-custodian-and-tests',
      path: 'tenant/inventory/0019-asset-custodian-and-tests.sql',
    },
    {
      version: '0020-movement-counterparty',
      path: 'tenant/inventory/0020-movement-counterparty.sql',
    },
    { version: '0021-trade-catalog', path: 'tenant/inventory/0021-trade-catalog.sql' },
    {
      version: '0022-trade-category-usage',
      path: 'tenant/inventory/0022-trade-category-usage.sql',
    },
    { version: '0023-material-description', path: 'tenant/inventory/0023-material-description.sql' },
    { version: '0024-stocktake-server', path: 'tenant/inventory/0024-stocktake-server.sql' },
    { version: '0025-material-vat-rate', path: 'tenant/inventory/0025-material-vat-rate.sql' },
    { version: '0026-draft-line-lot', path: 'tenant/inventory/0026-draft-line-lot.sql' },
    { version: '0027-material-storage-locations', path: 'tenant/inventory/0027-material-storage-locations.sql' },
    { version: '0028-material-tracking-mode', path: 'tenant/inventory/0028-material-tracking-mode.sql' },
    { version: '0029-stocktake-location-sync', path: 'tenant/inventory/0029-stocktake-location-sync.sql' },
    { version: '0030-approval-policy-log', path: 'tenant/inventory/0030-approval-policy-log.sql' },
    { version: '0031-normalize-asset-status', path: 'tenant/inventory/0031-normalize-asset-status.sql' },
    { version: '0032-stock-document-numbering', path: 'tenant/inventory/0032-stock-document-numbering.sql' },
    { version: '0033-stock-document-events', path: 'tenant/inventory/0033-stock-document-events.sql' },
    { version: '0034-amis-connection', path: 'tenant/inventory/0034-amis-connection.sql' },
    // 0007-drop-legacy-assets CỐ Ý chưa có mặt: bảng cũ là đường lui duy nhất
    // của lượt gộp 0006, chỉ đăng ký sau khi bản gộp chạy ổn một chu kỳ vận hành.
  ],
  'procedure-engine': [
    { version: '0001-procedure', path: 'tenant/procedure/0001-procedure.sql' },
    {
      version: '0002-normalized-model',
      path: 'tenant/procedure/0002-normalized-model.sql',
    },
    {
      version: '0003-runtime-model',
      path: 'tenant/procedure/0002-runtime-model.sql',
    },
    {
      version: '0004-delegation-roles',
      path: 'tenant/procedure/0004-delegation-roles.sql',
    },
    {
      version: '0005-subtask-attachments',
      path: 'tenant/procedure/0005-subtask-attachments.sql',
    },
    {
      version: '0006-attachment-survives-writes',
      path: 'tenant/procedure/0006-attachment-survives-writes.sql',
    },
    {
      version: '0007-procedure-settings',
      path: 'tenant/procedure/0007-procedure-settings.sql',
    },
    {
      version: '0008-definition-category',
      path: 'tenant/procedure/0008-definition-category.sql',
    },
    {
      version: '0009-subtask-materials',
      path: 'tenant/procedure/0009-subtask-materials.sql',
    },
    {
      version: '0010-migrate-unit-assignments-to-positions',
      path: 'tenant/procedure/0010-migrate-unit-assignments-to-positions.sql',
    },
    {
      version: '0011-dynamic-assignment',
      path: 'tenant/procedure/0011-dynamic-assignment.sql',
    },
    {
      version: '0012-step-instance-orphan-step',
      path: 'tenant/procedure/0012-step-instance-orphan-step.sql',
    },
    {
      version: '0013-instance-reversal',
      path: 'tenant/procedure/0013-instance-reversal.sql',
    },
    {
      version: '0014-everyone-subject',
      path: 'tenant/procedure/0014-everyone-subject.sql',
    },
    {
      version: '0015-instance-source-summary',
      path: 'tenant/procedure/0015-instance-source-summary.sql',
    },
    {
      version: '0016-attachment-soft-delete',
      path: 'tenant/procedure/0016-attachment-soft-delete.sql',
    },
    {
      version: '0017-runtime-state-version',
      path: 'tenant/procedure/0017-runtime-state-version.sql',
    },
  ],
  maintenance: [
    {
      version: '0001-maintenance',
      path: 'tenant/maintenance/0001-maintenance.sql',
    },
    {
      version: '0002-inventory-integration',
      path: 'tenant/maintenance/0002-inventory-integration.sql',
    },
    {
      version: '0003-incident-and-history',
      path: 'tenant/maintenance/0003-incident-and-history.sql',
    },
    {
      version: '0004-maintenance-settings',
      path: 'tenant/maintenance/0004-maintenance-settings.sql',
    },
    {
      version: '0005-frequency-drop-check',
      path: 'tenant/maintenance/0005-frequency-drop-check.sql',
    },
    {
      version: '0006-occurrence-attachments',
      path: 'tenant/maintenance/0006-occurrence-attachments.sql',
    },
    {
      version: '0007-maintenance-fleet-transport',
      path: 'tenant/maintenance/0007-maintenance-fleet-transport.sql',
    },
    {
      version: '0008-maintenance-user-preferences',
      path: 'tenant/maintenance/0008-maintenance-user-preferences.sql',
    },
    {
      version: '0009-occurrence-dispatch-retry',
      path: 'tenant/maintenance/0009-occurrence-dispatch-retry.sql',
    },
    {
      version: '0010-schedule-archive',
      path: 'tenant/maintenance/0010-schedule-archive.sql',
    },
    {
      version: '0011-schedule-assignee',
      path: 'tenant/maintenance/0011-schedule-assignee.sql',
    },
    {
      version: '0012-occurrence-procedure-tracking',
      path: 'tenant/maintenance/0012-occurrence-procedure-tracking.sql',
    },
    // Sự cố từ chat khách (ERP Connect): mức Khẩn cấp, gắn khách CRM + chat, SLA, check-in, nghiệm thu (chỉ thêm cột, nới ràng buộc).
    {
      version: '0013-incident-connect-sla',
      path: 'tenant/maintenance/0013-incident-connect-sla.sql',
    },
  ],
  workspace: [
    { version: '0001-workspace', path: 'tenant/workspace/0001-workspace.sql' },
    { version: '0002-workspace-documents', path: 'tenant/workspace/0002-workspace-documents.sql' },
    { version: '0003-workspace-calendar', path: 'tenant/workspace/0003-workspace-calendar.sql' },
    { version: '0004-workspace-chat', path: 'tenant/workspace/0004-workspace-chat.sql' },
    { version: '0005-workspace-dashboard', path: 'tenant/workspace/0005-workspace-dashboard.sql' },
    { version: '0006-workspace-finance-index', path: 'tenant/workspace/0006-workspace-finance-index.sql' },
    { version: '0007-workspace-cost-entries', path: 'tenant/workspace/0007-workspace-cost-entries.sql' },
    {
      version: '0008-workspace-folder-unique-names',
      path: 'tenant/workspace/0008-workspace-folder-unique-names.sql',
    },
    {
      version: '0009-workspace-folder-active-unique',
      path: 'tenant/workspace/0009-workspace-folder-active-unique.sql',
    },
    {
      version: '0010-workspace-document-folder-refs',
      path: 'tenant/workspace/0010-workspace-document-folder-refs.sql',
    },
    {
      version: '0011-workspace-participants-project-type',
      path: 'tenant/workspace/0011-workspace-participants-project-type.sql',
    },
    {
      version: '0012-workspace-procedure-requests',
      path: 'tenant/workspace/0012-workspace-procedure-requests.sql',
    },
    {
      version: '0013-workspace-project-requests',
      path: 'tenant/workspace/0013-workspace-project-requests.sql',
    },
    {
      version: '0014-workspace-project-request-trip-links',
      path: 'tenant/workspace/0014-workspace-project-request-trip-links.sql',
    },
    {
      version: '0015-workspace-workday-rules',
      path: 'tenant/workspace/0015-workspace-workday-rules.sql',
    },
    {
      version: '0016-workspace-saved-filter-project-requests',
      path: 'tenant/workspace/0016-workspace-saved-filter-project-requests.sql',
    },
    {
      version: '0017-workspace-work-item-reversal',
      path: 'tenant/workspace/0017-workspace-work-item-reversal.sql',
    },
    {
      version: '0018-workspace-project-request-reversal',
      path: 'tenant/workspace/0018-workspace-project-request-reversal.sql',
    },
    {
      version: '0019-workspace-status-history-deletion-log',
      path: 'tenant/workspace/0019-workspace-status-history-deletion-log.sql',
    },
    {
      version: '0020-workspace-project-role-definitions',
      path: 'tenant/workspace/0020-workspace-project-role-definitions.sql',
    },
    {
      version: '0021-workspace-standalone-tasks',
      path: 'tenant/workspace/0021-workspace-standalone-tasks.sql',
    },
    {
      version: '0022-workspace-fleet-transport',
      path: 'tenant/workspace/0022-workspace-fleet-transport.sql',
    },
    {
      version: '0023-workspace-customers-contracts',
      path: 'tenant/workspace/0023-workspace-customers-contracts.sql',
    },
    {
      version: '0024-workspace-document-audience',
      path: 'tenant/workspace/0024-workspace-document-audience.sql',
    },
    {
      version: '0025-workspace-contract-project',
      path: 'tenant/workspace/0025-workspace-contract-project.sql',
    },
    {
      version: '0026-workspace-project-groups',
      path: 'tenant/workspace/0026-workspace-project-groups.sql',
    },
    {
      version: '0027-workspace-project-archive',
      path: 'tenant/workspace/0027-workspace-project-archive.sql',
    },
    {
      version: '0028-workspace-project-code-rule',
      path: 'tenant/workspace/0028-workspace-project-code-rule.sql',
    },
    {
      version: '0029-workspace-inline-edit',
      path: 'tenant/workspace/0029-workspace-inline-edit.sql',
    },
    {
      version: '0030-workspace-standalone-inline-edit',
      path: 'tenant/workspace/0030-workspace-standalone-inline-edit.sql',
    },
    { version: '0031-crm-customer-link', path: 'tenant/workspace/0031-crm-customer-link.sql' },
    {
      version: '0032-workspace-completion-conditions',
      path: 'tenant/workspace/0032-workspace-completion-conditions.sql',
    },
    { version: '0033-workspace-reopen-policy', path: 'tenant/workspace/0033-workspace-reopen-policy.sql' },
    {
      version: '0034-chat-multiple-attachments',
      path: 'tenant/workspace/0034-chat-multiple-attachments.sql',
    },
    { version: '0035-blocked-reason', path: 'tenant/workspace/0035-blocked-reason.sql' },
    { version: '0036-project-request-details', path: 'tenant/workspace/0036-project-request-details.sql' },
    { version: '0037-project-progress-method', path: 'tenant/workspace/0037-project-progress-method.sql' },
    { version: '0038-work-item-progress-reports', path: 'tenant/workspace/0038-work-item-progress-reports.sql' },
    { version: '0039-work-item-progress-methods', path: 'tenant/workspace/0039-work-item-progress-methods.sql' },
    { version: '0040-standalone-task-progress-reports', path: 'tenant/workspace/0040-standalone-task-progress-reports.sql' },
    { version: '0041-standalone-task-checklist', path: 'tenant/workspace/0041-standalone-task-checklist.sql' },
    { version: '0042-workspace-related-objects', path: 'tenant/workspace/0042-workspace-related-objects.sql' },
    { version: '0043-document-links-standalone-task', path: 'tenant/workspace/0043-document-links-standalone-task.sql' },
    { version: '0044-chat-channel-prefs', path: 'tenant/workspace/0044-chat-channel-prefs.sql' },
    // Trao đổi công việc ngang chat nội bộ: trích dẫn khi trả lời, thả cảm xúc, ghim tin.
    {
      version: '0045-chat-parity-reply-reactions-pins',
      path: 'tenant/workspace/0045-chat-parity-reply-reactions-pins.sql',
    },
    // Tên gợi nhớ riêng của từng người cho cuộc trao đổi công việc.
    { version: '0046-chat-channel-alias', path: 'tenant/workspace/0046-chat-channel-alias.sql' },
    { version: '0047-chat-reminders', path: 'tenant/workspace/0047-chat-reminders.sql' },
    // Tối ưu lưu trữ chat công việc: chỉ mục parent_id một phần, fillfactor, chỉ mục trigram tìm tin.
    { version: '0048-chat-storage-optimizations', path: 'tenant/workspace/0048-chat-storage-optimizations.sql' },
    // Màn Tài liệu duyệt theo cấp, phân trang: chỉ mục thư mục theo cha, tài liệu theo thời gian cập nhật, trigram tên tài liệu.
    { version: '0049-document-explorer-indexes', path: 'tenant/workspace/0049-document-explorer-indexes.sql' },
    // Xoá mềm dự án đã huỷ: cột deleted_at/deleted_by/delete_reason + nhật ký xoá/khôi phục.
    { version: '0050-project-soft-delete', path: 'tenant/workspace/0050-project-soft-delete.sql' },
    // Nhật ký hành động nhạy cảm của Workspace (tài chính, thành viên/chủ nhiệm, khách hàng/hợp đồng, cài đặt, xuất báo cáo).
    { version: '0051-workspace-audit-log', path: 'tenant/workspace/0051-workspace-audit-log.sql' },
    // Hồ sơ quy trình nhiều dự án: công việc ở dự án phụ mang khoá dòng phân bổ.
    { version: '0052-external-ref-allocation-key', path: 'tenant/workspace/0052-external-ref-allocation-key.sql' },
    // Tra ngược dự án, công việc đang gắn một hồ sơ của module khác (tab "Liên quan" của hợp đồng bán).
    { version: '0053-related-objects-by-object', path: 'tenant/workspace/0053-related-objects-by-object.sql' },
    // Kho tuỳ chọn riêng của từng người dùng (tab Danh sách dự án đã tuỳ chỉnh), theo người dùng sang máy / app khác.
    { version: '0054-user-settings', path: 'tenant/workspace/0054-user-settings.sql' },
    // Mã hoá khi lưu cho chat công việc/dự án: cột `search_tokens` (tìm kiếm mù), bỏ CHECK độ dài thân tin (kiểm ở ứng dụng), nới tiêu đề
    // nhắc hẹn sang text. Số 0054 dành cho nhánh tab dự án. Không gán quyền.
    { version: '0055-chat-ma-hoa-tin-nhan', path: 'tenant/workspace/0055-chat-ma-hoa-tin-nhan.sql' },
  ],
  // Hệ dùng chung: phần đầu là Tài liệu công ty (kho tách khỏi tài liệu dự án).
  shared: [
    { version: '0001-shared-documents', path: 'tenant/shared/0001-shared-documents.sql' },
    { version: '0002-shared-trash', path: 'tenant/shared/0002-shared-trash.sql' },
    { version: '0003-shared-folder-shares', path: 'tenant/shared/0003-shared-folder-shares.sql' },
    { version: '0004-shared-system-folders', path: 'tenant/shared/0004-shared-system-folders.sql' },
    { version: '0005-shared-external-storage', path: 'tenant/shared/0005-shared-external-storage.sql' },
    { version: '0006-shared-nas-connector', path: 'tenant/shared/0006-shared-nas-connector.sql' },
    { version: '0007-shared-nas-move-log', path: 'tenant/shared/0007-shared-nas-move-log.sql' },
    { version: '0008-shared-assistant-readable', path: 'tenant/shared/0008-shared-assistant-readable.sql' },
    // Nhật ký quản trị: chia sẻ thư mục, độ mật, thư mục, cấu hình kho ngoài và NAS.
    { version: '0009-shared-admin-log', path: 'tenant/shared/0009-shared-admin-log.sql' },
    // Google Drive cá nhân: kết nối, lối tắt và hàng đợi nhập/xuất (docs/google-drive-ca-nhan.md).
    { version: '0010-shared-google-drive', path: 'tenant/shared/0010-shared-google-drive.sql' },
  ],
  // Mạng nội bộ: bảng tin công ty.
  social: [
    { version: '0001-social-feed', path: 'tenant/social/0001-social-feed.sql' },
    { version: '0002-social-groups', path: 'tenant/social/0002-social-groups.sql' },
    { version: '0003-social-post-p2', path: 'tenant/social/0003-social-post-p2.sql' },
    {
      version: '0004-social-visibility-groups-v2',
      path: 'tenant/social/0004-social-visibility-groups-v2.sql',
    },
    { version: '0005-social-comment-reactions', path: 'tenant/social/0005-social-comment-reactions.sql' },
    { version: '0006-social-comment-attachments', path: 'tenant/social/0006-social-comment-attachments.sql' },
    { version: '0007-social-video-processing', path: 'tenant/social/0007-social-video-processing.sql' },
    { version: '0008-social-post-media-layout', path: 'tenant/social/0008-social-post-media-layout.sql' },
    { version: '0009-social-post-topics', path: 'tenant/social/0009-social-post-topics.sql' },
    { version: '0010-social-more-reactions', path: 'tenant/social/0010-social-more-reactions.sql' },
    { version: '0011-social-bookmark-folders', path: 'tenant/social/0011-social-bookmark-folders.sql' },
    // Lưu bản cũ khi kiểm duyệt sửa bình luận của người khác.
    { version: '0012-social-comment-edits', path: 'tenant/social/0012-social-comment-edits.sql' },
  ],
};

/**
 * Migration của một module; module lạ trả mảng rỗng.
 *
 * Trả rỗng thay vì chọn nhầm module: một `module_key` gõ sai
 * đáng lẽ phải không làm gì, chứ không được âm thầm dựng schema của module khác.
 */
export function tenantModuleMigrations(
  moduleKey: string,
): readonly TenantModuleMigration[] {
  return TENANT_MODULE_MIGRATIONS[moduleKey] ?? [];
}