import type { IconSlotMeta } from './slots';

/**
 * Vị trí icon của ứng dụng di động (app Flutter `erp-mobile`).
 *
 * - `MOBILE_ICON_SLOTS`: vị trí CHỈ có trên mobile (mã `mobile.*`, nhóm `mobile`). Chưa gán icon thì mobile vẽ icon Lucide
 *   hoặc ảnh sẵn có trong app như cũ.
 * - `MOBILE_SHARED_SLOTS`: vị trí web có sẵn mà mobile dùng lại cho cùng chức năng; đổi icon ở web là đổi cả hai.
 *
 * Danh sách mã được chép sang mobile qua `mobile/mobile-icon-slots.json` (spec cạnh tệp này báo khi lệch). Mobile giữ một bản
 * sao tệp JSON đó và test của mobile báo khi mã dùng trong code không có trong danh sách.
 */

/** Nhóm của vị trí chỉ có trên mobile. */
export const MOBILE_SLOT_GROUP = 'mobile';

/** Tiền tố mã dành riêng cho vị trí mobile có sẵn; vị trí tùy chỉnh không được dùng. */
export const MOBILE_SLOT_PREFIX = 'mobile.';

const tile = <I extends string>(
  id: I,
  label: string,
  description: string,
  recommendedSize = 26,
) => ({ id, group: MOBILE_SLOT_GROUP, label, description, colorMode: 'mono', recommendedSize, platforms: ['mobile'] }) as const;

export const MOBILE_ICON_SLOTS = [
  // Trang chủ
  {
    id: 'mobile.hrm.punch',
    group: MOBILE_SLOT_GROUP,
    label: 'Chấm công GPS (mobile)',
    description:
      'Nút tròn Chấm công nổi giữa thanh điều hướng dưới, nút nhanh "Chấm công GPS" ở khối chào Trang chủ và ô "Chấm công GPS" trong Menu phân hệ.',
    colorMode: 'mono',
    recommendedSize: 30,
    platforms: ['mobile'],
  },
  {
    id: 'mobile.home.metric-users',
    group: MOBILE_SLOT_GROUP,
    label: 'Chỉ số Người dùng hoạt động (mobile)',
    description: 'Ô biểu tượng nhỏ ở thẻ chỉ số "Người dùng hoạt động" trên Trang chủ mobile.',
    colorMode: 'mono',
    recommendedSize: 16,
    platforms: ['mobile'],
  },
  {
    id: 'mobile.home.metric-apps',
    group: MOBILE_SLOT_GROUP,
    label: 'Chỉ số Ứng dụng đang bật (mobile)',
    description: 'Ô biểu tượng nhỏ ở thẻ chỉ số "Ứng dụng đang bật" trên Trang chủ mobile.',
    colorMode: 'mono',
    recommendedSize: 16,
    platforms: ['mobile'],
  },
  {
    id: 'mobile.home.attention',
    group: MOBILE_SLOT_GROUP,
    label: 'Khối Điểm cần chú ý (mobile)',
    description: 'Biểu tượng góc phải tiêu đề khối "Điểm cần chú ý" (hồ sơ quy trình cần xử lý) trên Trang chủ mobile.',
    colorMode: 'mono',
    recommendedSize: 20,
    platforms: ['mobile'],
  },
  {
    id: 'mobile.account.support',
    group: MOBILE_SLOT_GROUP,
    label: 'Hỗ trợ kỹ thuật (mobile)',
    description: 'Dòng "Hỗ trợ kỹ thuật" trong khối Ứng dụng ở tab Tài khoản của mobile.',
    colorMode: 'mono',
    recommendedSize: 18,
    platforms: ['mobile'],
  },

  // Menu phân hệ: ô chức năng chưa có vị trí tương ứng trên web
  tile('mobile.workspace.reports', 'Workspace: Báo cáo (mobile)', 'Ô "Báo cáo" của nhóm Công việc trong Menu phân hệ mobile.'),
  tile('mobile.workspace.customers', 'Workspace: Khách hàng & HĐ (mobile)', 'Ô "Khách hàng & HĐ" của nhóm Công việc trong Menu phân hệ mobile.'),
  tile('mobile.hrm.dashboard', 'Nhân sự: Bàn làm việc (mobile)', 'Ô "Bàn làm việc" (tổng quan Nhân sự) trong Menu phân hệ mobile.'),
  tile('mobile.hrm.my-leave', 'Nhân sự: Phép của tôi (mobile)', 'Ô "Phép của tôi" (quỹ phép cá nhân) trong Menu phân hệ mobile.'),
  tile('mobile.hrm.employees', 'Nhân sự: Danh sách nhân sự (mobile)', 'Ô "Nhân sự" (hồ sơ nhân viên, nhóm Quản lý) trong Menu phân hệ mobile.'),
  tile('mobile.procedure.overview', 'Quy trình: Tổng quan (mobile)', 'Ô "Tổng quan" của nhóm Quy trình trong Menu phân hệ mobile.'),
  tile('mobile.finance.overview', 'Tài chính: Tổng quan (mobile)', 'Ô "Tổng quan" của nhóm Tài chính trong Menu phân hệ mobile.'),
  tile('mobile.finance.reports', 'Tài chính: Báo cáo (mobile)', 'Ô "Báo cáo" của nhóm Tài chính trong Menu phân hệ mobile.'),
  tile('mobile.correspondence.overview', 'Văn thư: Tổng quan (mobile)', 'Ô "Tổng quan" của nhóm Văn thư trong Menu phân hệ mobile.'),
  tile('mobile.correspondence.reports', 'Văn thư: Báo cáo (mobile)', 'Ô "Báo cáo" của nhóm Văn thư trong Menu phân hệ mobile.'),
  tile('mobile.inventory.overview', 'Kho: Tổng quan (mobile)', 'Ô "Tổng quan" của nhóm Kho & Tài sản trong Menu phân hệ mobile.'),
  tile('mobile.inventory.reports', 'Kho: Báo cáo kho (mobile)', 'Ô "Báo cáo kho" của nhóm Kho & Tài sản trong Menu phân hệ mobile.'),
  tile('mobile.crm.customers', 'CRM: Khách hàng (mobile)', 'Ô "Khách hàng" của nhóm Quản lý khách hàng (CRM) trong Menu phân hệ mobile.'),
  tile('mobile.crm.overview', 'CRM: Tổng quan (mobile)', 'Ô "Tổng quan" của nhóm Bán hàng (CRM) trong Menu phân hệ mobile.'),
  tile('mobile.crm.reports', 'CRM: Báo cáo (mobile)', 'Ô "Báo cáo" của nhóm Bán hàng (CRM) trong Menu phân hệ mobile.'),
  tile('mobile.crm.settings', 'CRM: Cấu hình (mobile)', 'Ô "Cấu hình" CRM (bản xem bảng giá, chiết khấu, luồng bán hàng) trong Menu phân hệ mobile.'),
  tile('mobile.maintenance.overview', 'Bảo trì: Tổng quan (mobile)', 'Ô "Tổng quan" của nhóm Bảo trì trong Menu phân hệ mobile.'),
  tile('mobile.connect.inbox', 'Khách hàng: Hộp thư (mobile)', 'Ô "Hộp thư khách hàng" (SVN Connect) trong Menu phân hệ mobile.'),
  tile('mobile.connect.customers', 'Khách hàng: Danh bạ (mobile)', 'Ô "Danh sách khách hàng" (SVN Connect) trong Menu phân hệ mobile.'),
  tile('mobile.connect.invite', 'Khách hàng: Mời khách (mobile)', 'Ô "Mời khách hàng" (mã QR, SVN Connect) trong Menu phân hệ mobile.'),
  tile('mobile.connect.settings', 'Khách hàng: Cài đặt (mobile)', 'Ô "Cài đặt" SVN Connect trong Menu phân hệ mobile.'),

  // Trò chuyện
  tile('mobile.chat.internal', 'Chat: tab Nội bộ (mobile)', 'Biểu tượng tab "Nội bộ" ở đầu màn Trò chuyện mobile.', 16),
  tile('mobile.chat.work', 'Chat: tab Công việc (mobile)', 'Biểu tượng tab "Công việc" ở đầu màn Trò chuyện mobile.', 16),
  tile('mobile.chat.customers', 'Chat: tab Khách hàng (mobile)', 'Biểu tượng tab "Khách hàng" (SVN Connect) ở đầu màn Trò chuyện mobile.', 16),

  // Mạng nội bộ
  tile('mobile.social.wall', 'Mạng nội bộ: Tường công ty (mobile)', 'Mục "Tường công ty" trong ngăn menu Mạng nội bộ mobile.', 18),
  tile('mobile.social.pending', 'Mạng nội bộ: Bài chờ duyệt (mobile)', 'Mục "Bài viết chờ duyệt" trong ngăn menu Mạng nội bộ mobile.', 18),
  tile('mobile.social.scheduled', 'Mạng nội bộ: Bài hẹn giờ (mobile)', 'Mục "Bài viết hẹn giờ" trong ngăn menu Mạng nội bộ mobile.', 18),
  tile('mobile.social.directory', 'Mạng nội bộ: Danh bạ (mobile)', 'Mục Danh bạ trong ngăn menu Mạng nội bộ mobile.', 18),

  // Mail
  tile('mobile.mail.unified', 'Mail: Hộp thư chung (mobile)', 'Dòng "Hộp thư chung" (gộp mọi tài khoản) ở ngăn thư mục Mail mobile.', 18),
  tile('mobile.mail.inbox', 'Mail: Hộp thư đến (mobile)', 'Thư mục Hộp thư đến ở ngăn thư mục Mail mobile.', 18),
  tile('mobile.mail.drafts', 'Mail: Thư nháp (mobile)', 'Thư mục Thư nháp ở ngăn thư mục Mail mobile.', 18),
  tile('mobile.mail.sent', 'Mail: Đã gửi (mobile)', 'Thư mục Đã gửi ở ngăn thư mục Mail mobile.', 18),
  tile('mobile.mail.archive', 'Mail: Lưu trữ (mobile)', 'Thư mục Lưu trữ ở ngăn thư mục Mail mobile.', 18),
  tile('mobile.mail.junk', 'Mail: Thư rác (mobile)', 'Thư mục Thư rác ở ngăn thư mục Mail mobile.', 18),
  tile('mobile.mail.trash', 'Mail: Thùng rác (mobile)', 'Thư mục Thùng rác ở ngăn thư mục Mail mobile.', 18),
  tile('mobile.mail.folder', 'Mail: Thư mục khác (mobile)', 'Thư mục do người dùng tạo ở ngăn thư mục Mail mobile.', 18),

  // Thông báo
  {
    id: 'mobile.notification.identity',
    group: MOBILE_SLOT_GROUP,
    label: 'Thông báo: Bảo mật (mobile)',
    description:
      'Ô icon bên trái mỗi thông báo nhóm Bảo mật/Tài khoản trong Trung tâm thông báo mobile (chưa gán thì giữ icon cũ).',
    colorMode: 'brand',
    recommendedSize: 36,
    platforms: ['mobile'],
  },
] as const;

/**
 * Vị trí web có sẵn mà mobile dùng lại, kèm chỗ hiện trên mobile (hiện ở trang "Vị trí sử dụng icon").
 * Chỉ thêm khi đúng cùng một chức năng; chức năng chỉ có trên mobile thì tạo `mobile.*` ở trên.
 */
export const MOBILE_SHARED_SLOTS: readonly { readonly id: string; readonly mobileUsage: string }[] = [
  { id: 'brand.logo', mobileUsage: 'Logo ở màn đăng nhập của ứng dụng mobile.' },
  { id: 'shell.home', mobileUsage: 'Tab "Trang chủ" ở thanh điều hướng dưới.' },
  { id: 'nav.applications', mobileUsage: 'Tab "Phân hệ" ở thanh dưới, mục "Ứng dụng phân hệ" ở ngăn menu, nút nhanh và Menu phân hệ.' },
  { id: 'nav.dashboard', mobileUsage: 'Mục "Bảng điều khiển" ở ngăn menu trái.' },
  { id: 'nav.organization', mobileUsage: 'Mục "Sơ đồ tổ chức" ở ngăn menu và nút nhanh Cơ cấu tổ chức ở Trang chủ.' },
  { id: 'nav.users', mobileUsage: 'Mục "Tài khoản người dùng" ở ngăn menu, Menu phân hệ và nút nhanh Trang chủ.' },
  { id: 'nav.authorization', mobileUsage: 'Mục "Vai trò & phân quyền" ở ngăn menu, Menu phân hệ và nút nhanh Trang chủ.' },
  { id: 'nav.account', mobileUsage: 'Tab "Tài khoản" ở thanh dưới, thẻ Tài khoản của tôi và ô "Tài khoản & Mật khẩu".' },
  { id: 'nav.appearance', mobileUsage: 'Ô "Cá nhân hoá" (cỡ chữ, font) ở Menu phân hệ và tab Tài khoản.' },
  { id: 'shell.logout', mobileUsage: 'Nút Đăng xuất ở chân ngăn menu và tab Tài khoản.' },
  { id: 'header.assistant', mobileUsage: 'Nút Trợ lý AI ở đầu Trang chủ và nút nhanh "Trợ lý AI".' },
  { id: 'header.notifications', mobileUsage: 'Nút chuông thông báo ở đầu Trang chủ.' },
  { id: 'dashboard.approvals', mobileUsage: 'Biểu tượng đầu khối "Đơn từ" ở Trang chủ.' },
  { id: 'dashboard.procedure-tasks', mobileUsage: 'Thẻ chỉ số "Hồ sơ chờ xử lý" ở Trang chủ.' },
  { id: 'dashboard.maintenance-incidents', mobileUsage: 'Thẻ chỉ số "Sự cố đang xử lý" ở Trang chủ.' },
  { id: 'module.workspace', mobileUsage: 'Biểu tượng thẻ ứng dụng ở màn Ứng dụng phân hệ.' },
  { id: 'module.hrm', mobileUsage: 'Biểu tượng thẻ ứng dụng ở màn Ứng dụng phân hệ.' },
  { id: 'module.inventory', mobileUsage: 'Biểu tượng thẻ ứng dụng ở màn Ứng dụng phân hệ.' },
  { id: 'module.maintenance', mobileUsage: 'Biểu tượng thẻ ứng dụng ở màn Ứng dụng phân hệ.' },
  { id: 'module.finance', mobileUsage: 'Biểu tượng thẻ ứng dụng ở màn Ứng dụng phân hệ.' },
  { id: 'module.procedure', mobileUsage: 'Biểu tượng thẻ ứng dụng ở màn Ứng dụng phân hệ.' },
  { id: 'module.crm', mobileUsage: 'Biểu tượng thẻ ứng dụng ở màn Ứng dụng phân hệ.' },
  { id: 'module.shared', mobileUsage: 'Biểu tượng thẻ ứng dụng ở màn Ứng dụng phân hệ.' },
  { id: 'module.social', mobileUsage: 'Biểu tượng thẻ ứng dụng ở màn Ứng dụng phân hệ.' },
  { id: 'module.assistant', mobileUsage: 'Ô "Trợ lý AI Savina" ở Menu phân hệ và thẻ ứng dụng.' },
  { id: 'module.chat', mobileUsage: 'Nút tròn nổi mở Trò chuyện, avatar thông báo Trò chuyện và thẻ ứng dụng.' },
  { id: 'module.calendar', mobileUsage: 'Ô "Lịch biểu" ở Menu phân hệ, avatar thông báo Lịch biểu và thẻ ứng dụng.' },
  { id: 'module.report', mobileUsage: 'Ô "Báo cáo" (ứng dụng lõi) ở Menu phân hệ và thẻ ứng dụng.' },
  { id: 'module.mail', mobileUsage: 'Ô "Mail" ở Menu phân hệ, avatar thông báo Mail và thẻ ứng dụng.' },
  { id: 'module.correspondence', mobileUsage: 'Avatar thông báo Văn thư và thẻ ứng dụng.' },
  { id: 'notification.procedure', mobileUsage: 'Ô icon thông báo nhóm Quy trình ở Trung tâm thông báo.' },
  { id: 'notification.workspace', mobileUsage: 'Ô icon thông báo nhóm Dự án & Công việc ở Trung tâm thông báo.' },
  { id: 'notification.hrm', mobileUsage: 'Ô icon thông báo nhóm Nhân sự & Công ở Trung tâm thông báo.' },
  { id: 'notification.finance', mobileUsage: 'Ô icon thông báo nhóm Tài chính ở Trung tâm thông báo.' },
  { id: 'notification.inventory', mobileUsage: 'Ô icon thông báo nhóm Kho & Tài sản ở Trung tâm thông báo.' },
  { id: 'notification.maintenance', mobileUsage: 'Ô icon thông báo nhóm Bảo trì ở Trung tâm thông báo.' },
  { id: 'notification.social', mobileUsage: 'Ô icon thông báo nhóm Mạng nội bộ ở Trung tâm thông báo.' },
  { id: 'sidebar.workspace.my-work', mobileUsage: 'Ô "Công việc của tôi" ở Menu phân hệ.' },
  { id: 'sidebar.workspace.tasks', mobileUsage: 'Ô "Công việc khác" ở Menu phân hệ.' },
  { id: 'sidebar.workspace.projects', mobileUsage: 'Ô "Dự án" ở Menu phân hệ.' },
  { id: 'sidebar.workspace.documents', mobileUsage: 'Ô "Tài liệu" (Workspace) ở Menu phân hệ.' },
  { id: 'sidebar.hrm.attendance-monitor', mobileUsage: 'Ô "Giám sát chấm công" ở Menu phân hệ.' },
  { id: 'sidebar.hrm.approvals', mobileUsage: 'Ô "Đơn từ cần xử lý" ở Menu phân hệ.' },
  { id: 'sidebar.hrm.my-work', mobileUsage: 'Ô "Bảng công của tôi" ở Menu phân hệ.' },
  { id: 'sidebar.hrm.requests', mobileUsage: 'Ô "Đơn từ của tôi" ở Menu phân hệ và nút nhanh Trang chủ.' },
  { id: 'sidebar.hrm.profile', mobileUsage: 'Ô "Hồ sơ & Thu nhập" ở Menu phân hệ.' },
  { id: 'sidebar.hrm.timekeeping', mobileUsage: 'Ô "Bảng công tổng hợp" ở Menu phân hệ.' },
  { id: 'sidebar.hrm.leave', mobileUsage: 'Ô "Quỹ phép năm" ở Menu phân hệ.' },
  { id: 'sidebar.hrm.payroll', mobileUsage: 'Ô "Lương và chi trả" ở Menu phân hệ.' },
  { id: 'sidebar.procedure.workspace', mobileUsage: 'Ô "Hồ sơ xử lý" ở Menu phân hệ.' },
  { id: 'sidebar.procedure.raci', mobileUsage: 'Ô "Ma trận RCSI" ở Menu phân hệ.' },
  { id: 'sidebar.finance.receipts', mobileUsage: 'Ô "Phiếu thu" ở Menu phân hệ.' },
  { id: 'sidebar.finance.payments', mobileUsage: 'Ô "Phiếu chi" ở Menu phân hệ.' },
  { id: 'sidebar.finance.transfers', mobileUsage: 'Ô "Chuyển tiền" ở Menu phân hệ.' },
  { id: 'sidebar.finance.accounts', mobileUsage: 'Ô "Tài khoản" (Tài chính) ở Menu phân hệ.' },
  { id: 'sidebar.correspondence.mine', mobileUsage: 'Ô "Cần tôi xử lý" (Văn thư) ở Menu phân hệ.' },
  { id: 'sidebar.correspondence.tracking', mobileUsage: 'Ô "Theo dõi đôn đốc" ở Menu phân hệ.' },
  { id: 'sidebar.correspondence.incoming', mobileUsage: 'Ô "Công văn đến" ở Menu phân hệ.' },
  { id: 'sidebar.correspondence.outgoing', mobileUsage: 'Ô "Công văn đi" ở Menu phân hệ.' },
  { id: 'sidebar.correspondence.archive', mobileUsage: 'Ô "Kho lưu trữ" (Văn thư) ở Menu phân hệ.' },
  { id: 'sidebar.inventory.stock', mobileUsage: 'Ô "Kho hàng" ở Menu phân hệ.' },
  { id: 'sidebar.inventory.assets-tree', mobileUsage: 'Ô "Cây tài sản" ở Menu phân hệ.' },
  { id: 'sidebar.inventory.custody', mobileUsage: 'Ô "Tài sản" ở Menu phân hệ.' },
  { id: 'sidebar.crm.leads', mobileUsage: 'Ô "Khách tiềm năng" ở Menu phân hệ.' },
  { id: 'sidebar.crm.activities', mobileUsage: 'Ô "Hoạt động" (CRM) ở Menu phân hệ.' },
  { id: 'sidebar.crm.tasks', mobileUsage: 'Ô "Việc cần xử lý" (CRM) ở Menu phân hệ.' },
  { id: 'sidebar.crm.opportunities', mobileUsage: 'Ô "Cơ hội" ở Menu phân hệ.' },
  { id: 'sidebar.crm.quotes', mobileUsage: 'Ô "Báo giá" ở Menu phân hệ.' },
  { id: 'sidebar.crm.contracts', mobileUsage: 'Ô "Hợp đồng" ở Menu phân hệ.' },
  { id: 'sidebar.crm.orders', mobileUsage: 'Ô "Đơn hàng" ở Menu phân hệ.' },
  { id: 'sidebar.crm.receivables', mobileUsage: 'Ô "Công nợ phải thu" ở Menu phân hệ.' },
  { id: 'sidebar.crm.warranty', mobileUsage: 'Ô "Bảo hành" ở Menu phân hệ.' },
  { id: 'sidebar.maintenance.matrix', mobileUsage: 'Ô "Ma trận bảo trì" ở Menu phân hệ.' },
  { id: 'sidebar.maintenance.schedules', mobileUsage: 'Ô "Lịch bảo trì" ở Menu phân hệ.' },
  { id: 'sidebar.maintenance.occurrences', mobileUsage: 'Ô "Phiếu phát sinh" ở Menu phân hệ.' },
  { id: 'sidebar.maintenance.history', mobileUsage: 'Ô "Lịch sử" (Bảo trì) ở Menu phân hệ.' },
  { id: 'sidebar.shared.library', mobileUsage: 'Ô "Tài liệu công ty" ở Menu phân hệ.' },
  { id: 'sidebar.shared.nas', mobileUsage: 'Ô "Kho NAS" ở Menu phân hệ.' },
  { id: 'sidebar.social.feed', mobileUsage: 'Tab "Mạng nội bộ" ở thanh dưới, mục ở ngăn menu và mục "Bảng tin" của Mạng nội bộ.' },
  { id: 'sidebar.social.groups', mobileUsage: 'Mục "Nhóm, thảo luận" ở ngăn menu Mạng nội bộ.' },
  { id: 'sidebar.social.saved', mobileUsage: 'Mục "Bài viết đã lưu" ở ngăn menu Mạng nội bộ.' },
  { id: 'sidebar.social.birthday', mobileUsage: 'Mục "Sinh nhật" ở ngăn menu Mạng nội bộ.' },
];

/** Ghi chú chỗ hiện trên mobile của một vị trí web dùng chung (undefined: không dùng trên mobile). */
export function mobileUsageOf(slotId: string): string | undefined {
  return MOBILE_SHARED_BY_ID.get(slotId);
}

const MOBILE_SHARED_BY_ID = new Map(MOBILE_SHARED_SLOTS.map((item) => [item.id, item.mobileUsage]));

/** Tệp chép sang mobile: phiên bản + mã từng vị trí và loại (`mobile` riêng hay `shared` dùng chung với web). */
export interface MobileIconSlotsFile {
  readonly version: 1;
  readonly slots: readonly { readonly id: string; readonly kind: 'mobile' | 'shared' }[];
}

export function buildMobileIconSlotsFile(): MobileIconSlotsFile {
  return {
    version: 1,
    slots: [
      ...MOBILE_ICON_SLOTS.map((slot) => ({ id: slot.id, kind: 'mobile' as const })),
      ...MOBILE_SHARED_SLOTS.map((slot) => ({ id: slot.id, kind: 'shared' as const })),
    ].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
  };
}

/** Kiểu kiểm tra lúc biên dịch: mọi phần tử đúng khuôn `IconSlotMeta`. */
const _typecheck: readonly IconSlotMeta[] = MOBILE_ICON_SLOTS;
void _typecheck;
