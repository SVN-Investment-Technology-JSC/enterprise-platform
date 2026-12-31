import type { BrandSvgMode } from './api-types';
import { APP_SHARED_SLOTS } from './app-slots';
import { MOBILE_ICON_SLOTS, MOBILE_SLOT_GROUP, MOBILE_SLOT_PREFIX, mobileUsageOf } from './mobile-slots';

/** Nhóm vị trí sử dụng icon trong toàn hệ thống. */
export type IconSlotGroup = 'brand' | 'module' | 'nav' | 'mobile' | 'custom' | (string & {});

/** Nền tảng hiện vị trí icon: web, ứng dụng di động, hay cả hai. */
export type SlotPlatform = 'web' | 'mobile';

export interface IconSlotMeta {
  readonly id: string;
  readonly group: string;
  readonly label: string;
  readonly description: string;
  /** `brand`: giữ màu thương hiệu & gradient; `mono`: dùng `currentColor` theo màu chữ. */
  readonly colorMode: BrandSvgMode;
  readonly recommendedSize: number;
  /** Đánh dấu vị trí do người dùng tự tạo; false hoặc undefined là vị trí hệ thống cố định. */
  readonly isCustom?: boolean;
  /** Chỉ vị trí có sẵn của mobile (`mobile.*`): `['mobile']`. Vắng là vị trí web; xem `slotPlatforms`. */
  readonly platforms?: readonly SlotPlatform[];
  /** Chỉ vị trí có sẵn: các trường quản trị viên đã sửa so với mặc định trong code (rỗng hoặc vắng là chưa sửa). */
  readonly overriddenFields?: readonly SlotOverrideField[];
  /** Chỉ vị trí có sẵn đã sửa: giá trị mặc định trong code của đúng các trường đã sửa, để hiện và khôi phục. */
  readonly defaults?: SlotOverrideDefaults;
}

/** Các trường của vị trí có sẵn cho phép quản trị viên sửa (mã vị trí thì không). */
export const SLOT_OVERRIDE_FIELDS = ['label', 'description', 'group', 'colorMode', 'recommendedSize'] as const;
export type SlotOverrideField = (typeof SLOT_OVERRIDE_FIELDS)[number];
export type SlotOverrideDefaults = Partial<Pick<IconSlotMeta, SlotOverrideField>>;

export const SLOT_ID_PATTERN = /^[a-z][a-z0-9_.-]{1,63}$/;

export function isValidSlotId(id: unknown): id is string {
  return typeof id === 'string' && SLOT_ID_PATTERN.test(id);
}

export interface CustomSlotPayload {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
  readonly group?: string;
  readonly colorMode?: BrandSvgMode;
  readonly recommendedSize?: number;
}

export const ICON_SLOTS = [
  // Thương hiệu cốt lõi
  {
    id: 'brand.logo',
    group: 'brand',
    label: 'Logo chính hệ thống',
    description: 'Hiển thị ở góc trên thanh bên và đầu trang ứng dụng.',
    colorMode: 'brand',
    recommendedSize: 32,
  },

  // Biểu tượng phân hệ
  {
    id: 'module.workspace',
    group: 'module',
    label: 'Không gian làm việc (Workspace)',
    description: 'Thẻ ứng dụng và menu chuyển phân hệ Workspace.',
    colorMode: 'brand',
    recommendedSize: 24,
  },
  {
    id: 'module.hrm',
    group: 'module',
    label: 'Nhân sự & Chấm công (HRM)',
    description: 'Thẻ ứng dụng và menu chuyển phân hệ HRM.',
    colorMode: 'brand',
    recommendedSize: 24,
  },
  {
    id: 'module.inventory',
    group: 'module',
    label: 'Kho & Vật tư (Inventory)',
    description: 'Thẻ ứng dụng và menu chuyển phân hệ Kho vận.',
    colorMode: 'brand',
    recommendedSize: 24,
  },
  {
    id: 'module.maintenance',
    group: 'module',
    label: 'Bảo trì thiết bị (CMMS)',
    description: 'Thẻ ứng dụng và menu chuyển phân hệ Bảo trì.',
    colorMode: 'brand',
    recommendedSize: 24,
  },
  {
    id: 'module.finance',
    group: 'module',
    label: 'Tài chính & Kế toán (Finance)',
    description: 'Thẻ ứng dụng và menu chuyển phân hệ Tài chính.',
    colorMode: 'brand',
    recommendedSize: 24,
  },
  {
    id: 'module.procedure',
    group: 'module',
    label: 'Quy trình & Phê duyệt (Procedure)',
    description: 'Thẻ ứng dụng và menu chuyển phân hệ Quy trình.',
    colorMode: 'brand',
    recommendedSize: 24,
  },
  {
    id: 'module.crm',
    group: 'module',
    label: 'Bán hàng & Khách hàng (CRM)',
    description: 'Thẻ ứng dụng và menu chuyển phân hệ CRM.',
    colorMode: 'brand',
    recommendedSize: 24,
  },
  {
    id: 'module.shared',
    group: 'module',
    label: 'Kho tài liệu dùng chung (Shared)',
    description: 'Thẻ ứng dụng và menu chuyển phân hệ Tài liệu.',
    colorMode: 'brand',
    recommendedSize: 24,
  },
  {
    id: 'module.social',
    group: 'module',
    label: 'Mạng nội bộ (Social)',
    description: 'Thẻ ứng dụng và menu chuyển phân hệ Mạng nội bộ.',
    colorMode: 'brand',
    recommendedSize: 24,
  },

  // Menu điều hướng thanh bên (một màu theo ngữ cảnh)
  {
    id: 'nav.dashboard',
    group: 'nav',
    label: 'Bảng điều khiển',
    description: 'Mục điều hướng Tổng quan / Bảng điều khiển.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'nav.applications',
    group: 'nav',
    label: 'Ứng dụng phân hệ',
    description: 'Mục điều hướng danh sách ứng dụng phân hệ.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'nav.appearance',
    group: 'nav',
    label: 'Giao diện',
    description: 'Mục điều hướng Giao diện (Cá nhân) trên thanh bên của tenant.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'nav.organization',
    group: 'nav',
    label: 'Sơ đồ tổ chức',
    description: 'Mục điều hướng cơ cấu tổ chức & phòng ban.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'nav.users',
    group: 'nav',
    label: 'Tài khoản người dùng',
    description: 'Mục điều hướng quản lý người dùng / khách hàng.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'nav.authorization',
    group: 'nav',
    label: 'Vai trò & Phân quyền',
    description: 'Mục điều hướng thiết lập vai trò và quyền hạn.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'nav.audit',
    group: 'nav',
    label: 'Nhật ký hoạt động',
    description: 'Mục điều hướng nhật ký hoạt động (chỉ quản trị doanh nghiệp) và "Lịch sử hoạt động" của tài khoản.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'audit.export',
    group: 'admin',
    label: 'Nhật ký hoạt động · Xuất Excel',
    description: 'Mặc định: download. Nút "Xuất Excel" của màn Nhật ký hoạt động và nút tải tệp lưu trữ của một tháng.',
    colorMode: 'mono',
    recommendedSize: 16,
  },
  {
    id: 'audit.verify',
    group: 'admin',
    label: 'Nhật ký hoạt động · Kiểm tra toàn vẹn',
    description: 'Mặc định: shield-check. Nút "Kiểm tra toàn vẹn" (kiểm chuỗi băm) của màn Nhật ký hoạt động.',
    colorMode: 'mono',
    recommendedSize: 16,
  },
  {
    id: 'audit.archive',
    group: 'admin',
    label: 'Nhật ký hoạt động · Lưu trữ',
    description: 'Mặc định: archive. Nút "Lưu trữ" (các tháng đã chuyển sang kho) của màn Nhật ký hoạt động.',
    colorMode: 'mono',
    recommendedSize: 16,
  },
  {
    id: 'audit.refresh',
    group: 'admin',
    label: 'Nhật ký hoạt động · Tải lại',
    description: 'Mặc định: refresh-cw. Nút "Tải lại" danh sách nhật ký.',
    colorMode: 'mono',
    recommendedSize: 16,
  },
  {
    id: 'nav.account',
    group: 'nav',
    label: 'Tài khoản của tôi',
    description: 'Mục điều hướng hồ sơ cá nhân người dùng.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'nav.tenants',
    group: 'nav',
    label: 'Khách hàng (Tenants)',
    description: 'Mục điều hướng quản lý tenant trên Platform Admin.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'nav.plans',
    group: 'nav',
    label: 'Gói dịch vụ & Hạn mức',
    description: 'Mục điều hướng cấu hình gói dịch vụ nền tảng.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'nav.brand-studio',
    group: 'nav',
    label: 'Thư viện icon',
    description: 'Mục điều hướng Thư viện icon Brand Studio.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'nav.brand-standards',
    group: 'nav',
    label: 'Bảng màu & Quy chuẩn',
    description: 'Mục điều hướng Bảng màu & Quy chuẩn thương hiệu.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'nav.brand-slots',
    group: 'nav',
    label: 'Vị trí sử dụng icon',
    description: 'Mục điều hướng màn hình gán icon vào vị trí.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'nav.data-import',
    group: 'nav',
    label: 'Nhập dữ liệu',
    description: 'Mục điều hướng nhập dữ liệu hàng loạt.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'nav.google-drive',
    group: 'nav',
    label: 'Google Drive',
    description: 'Mục điều hướng cấu hình Google Drive cá nhân của quản trị nền tảng (nhóm Dữ liệu & Tích hợp).',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'nav.amis',
    group: 'nav',
    label: 'AMIS Kế toán',
    description: 'Mục điều hướng cấu hình ứng dụng MISA AMIS Kế toán của quản trị nền tảng (nhóm Dữ liệu & Tích hợp).',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'nav.system-announcements',
    group: 'nav',
    label: 'Thông báo hệ thống',
    description: 'Mục điều hướng phát thông báo hệ thống (bảo trì, nghỉ lễ) tới mọi doanh nghiệp của quản trị nền tảng.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'nav.settings',
    group: 'nav',
    label: 'Cài đặt phân hệ',
    description: 'Mục điều hướng cài đặt chung trong các phân hệ.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'nav.reports',
    group: 'nav',
    label: 'Báo cáo & Thống kê',
    description: 'Mục điều hướng báo cáo và phân tích dữ liệu.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'header.assistant',
    group: 'header',
    label: 'Trợ lý AI',
    description:
      'Nút mở ngăn trợ lý AI (Ctrl+/) cạnh chuông thông báo trên thanh bên hoặc thanh đầu trang, có ở mọi trang.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'header.fullscreen',
    group: 'header',
    label: 'Toàn màn hình',
    description:
      'Nút bật/tắt chế độ toàn màn hình trên thanh đầu trang của khung tối.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'header.notifications',
    group: 'header',
    label: 'Chuông thông báo',
    description:
      'Nút chuông Thông báo kèm số chưa đọc, cạnh khối người dùng ở thanh bên (khung sáng) hoặc thanh đầu trang (khung tối); thấy ở mọi trang.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'header.search',
    group: 'header',
    label: 'Tìm kiếm nhanh',
    description:
      'Nút Tìm nhanh (Ctrl+K) ở thanh bên của khung sáng (ModuleShellLight) và ô tìm kiếm trên thanh đầu trang của khung tối (ModuleShell). Hiển thị ở mọi trang của mọi phân hệ.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'shell.home',
    group: 'shell',
    label: 'Trang chủ',
    description:
      'Nút Trang chủ (quay về danh sách Ứng dụng) ở chân thanh bên và ở đầu breadcrumb của mọi trang.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'shell.logout',
    group: 'shell',
    label: 'Đăng xuất',
    description:
      'Nút Đăng xuất ở chân thanh bên và trong menu người dùng, thấy ở mọi phân hệ.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'shell.module-switcher',
    group: 'shell',
    label: 'Nút chuyển phân hệ',
    description:
      'Nút lưới 4 ô cạnh logo ở đầu thanh bên, bấm mở danh sách phân hệ để nhảy nhanh; có ở mọi phân hệ.',
    colorMode: 'mono',
    recommendedSize: 20,
  },
  {
    id: 'shell.sidebar-toggle',
    group: 'shell',
    label: 'Thu gọn/mở rộng thanh bên',
    description:
      'Nút thu gọn hoặc mở rộng thanh điều hướng trái ở chân thanh bên (khung sáng) hay mép thanh bên (khung tối).',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'module.assistant',
    group: 'module',
    label: 'Trợ lý AI (phân hệ)',
    description:
      'Phân hệ Trợ lý trong danh mục (khóa assistant), chỉ mở bằng nút trên khung, hiện trong thông báo/ứng dụng. Chưa có trong MODULE_SLOT_MAP.',
    colorMode: 'brand',
    recommendedSize: 24,
  },
  {
    id: 'module.chat',
    group: 'module',
    label: 'Phân hệ Chat nội bộ',
    description:
      'Biểu tượng nhận diện Cổng chat nội bộ: nút nổi mở chat ở góc màn hình (hiện ở mọi trang của mọi phân hệ), tiêu đề khung chat và trạng thái rỗng \'Chọn một cuộc trò chuyện\'.',
    colorMode: 'brand',
    recommendedSize: 24,
  },
  {
    id: 'module.calendar',
    group: 'module',
    label: 'Lịch biểu',
    description:
      'Biểu tượng nhận diện Lịch biểu (chức năng chung của hệ thống, không phải phân hệ): ô ứng dụng ở cuối lưới chuyển phân hệ và mục "Ứng dụng đang dùng", kết quả tìm nhanh, và avatar thông báo của Lịch biểu.',
    colorMode: 'brand',
    recommendedSize: 24,
  },
  {
    id: 'module.report',
    group: 'module',
    label: 'Báo cáo',
    description:
      'Biểu tượng nhận diện Báo cáo tuỳ biến (chức năng chung của hệ thống, không phải phân hệ): ô ứng dụng ở cuối lưới chuyển phân hệ, mục "Ứng dụng đang dùng" ở thanh bên Trang chủ và tiêu đề trang Báo cáo. Chưa gán thì hiện hình biểu đồ mặc định.',
    colorMode: 'brand',
    recommendedSize: 24,
  },
  {
    id: 'module.mail',
    group: 'module',
    label: 'Mail',
    description:
      'Biểu tượng nhận diện Mail (chức năng chung của hệ thống, không phải phân hệ): ô ứng dụng ở cuối lưới chuyển phân hệ, mục "Ứng dụng đang dùng" ở thanh bên Trang chủ, kết quả tìm nhanh và avatar thông báo thư mới. Chưa gán thì hiện hình phong bì mặc định.',
    colorMode: 'brand',
    recommendedSize: 24,
  },
  {
    id: 'module.connect',
    group: 'module',
    label: 'Khách hàng (ERP Connect)',
    description:
      'Biểu tượng nhận diện Khách hàng - ERP Connect (chức năng chung của hệ thống, không phải phân hệ): ô ứng dụng ở cuối lưới chuyển phân hệ, mục "Ứng dụng đang dùng" ở thanh bên Trang chủ và kết quả tìm nhanh. Chưa gán thì hiện hình hội thoại mặc định.',
    colorMode: 'brand',
    recommendedSize: 24,
  },
  {
    id: 'module.correspondence',
    group: 'module',
    label: 'Công văn',
    description:
      'Phân hệ Công văn (correspondence) trên thanh chuyển đổi và trong nhóm thông báo.',
    colorMode: 'brand',
    recommendedSize: 24,
  },
  {
    id: 'dashboard.approvals',
    group: 'dashboard',
    label: 'Thẻ Đơn từ cần duyệt',
    description:
      'Biểu tượng đầu thẻ \'Đơn từ cần bạn duyệt\' trên Bảng điều khiển của tenant, trang đầu tiên người dùng thấy sau đăng nhập.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'dashboard.finance-tasks',
    group: 'dashboard',
    label: 'Thẻ Phiếu tài chính cần xử lý',
    description:
      'Biểu tượng đầu thẻ \'Phiếu tài chính cần bạn xử lý\' (Tài chính) trên Bảng điều khiển tenant.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'dashboard.low-stock',
    group: 'dashboard',
    label: 'Thẻ Vật tư dưới mức tối thiểu',
    description:
      'Biểu tượng đầu thẻ \'Vật tư dưới mức tối thiểu\' (Kho) trên Bảng điều khiển tenant.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'dashboard.maintenance-incidents',
    group: 'dashboard',
    label: 'Thẻ Sự cố bảo trì',
    description:
      'Biểu tượng đầu thẻ \'Sự cố bảo trì đang mở\' trên Bảng điều khiển tenant.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'dashboard.procedure-tasks',
    group: 'dashboard',
    label: 'Thẻ Hồ sơ cần xử lý',
    description:
      'Biểu tượng đầu thẻ \'Hồ sơ cần bạn xử lý\' (Quy trình) trên Bảng điều khiển tenant.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'dashboard.work-todo',
    group: 'dashboard',
    label: 'Thẻ Công việc cần xử lý',
    description:
      'Biểu tượng đầu thẻ \'Công việc cần xử lý\' (Không gian làm việc) trên Bảng điều khiển tenant.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'dashboard.quick.leave',
    group: 'dashboard',
    label: 'Thao tác nhanh: Đơn nghỉ phép',
    description:
      'Ô \'Đơn nghỉ phép\' trong thẻ Thao tác nhanh của Bảng điều khiển nhân sự cá nhân (Nhân sự).',
    colorMode: 'mono',
    recommendedSize: 20,
  },
  {
    id: 'dashboard.quick.ot',
    group: 'dashboard',
    label: 'Thao tác nhanh: Đơn tăng ca',
    description:
      'Ô \'Đơn tăng ca\' trong thẻ Thao tác nhanh của Bảng điều khiển nhân sự cá nhân (Nhân sự).',
    colorMode: 'mono',
    recommendedSize: 20,
  },
  {
    id: 'dashboard.quick.correction',
    group: 'dashboard',
    label: 'Thao tác nhanh: Giải trình công',
    description:
      'Ô \'Giải trình công\' trong thẻ Thao tác nhanh của Bảng điều khiển nhân sự cá nhân (Nhân sự).',
    colorMode: 'mono',
    recommendedSize: 20,
  },
  {
    id: 'dashboard.quick.business-trip',
    group: 'dashboard',
    label: 'Thao tác nhanh: Đơn công tác',
    description:
      'Ô \'Đơn công tác\' trong thẻ Thao tác nhanh của Bảng điều khiển nhân sự cá nhân (Nhân sự).',
    colorMode: 'mono',
    recommendedSize: 20,
  },
  {
    id: 'dashboard.ops.procedure',
    group: 'dashboard',
    label: 'Tình hình vận hành: Quy trình',
    description:
      'Ô vuông đầu dòng \'Quy trình\' trong bảng \'Tình hình vận hành\' của Bảng điều khiển tenant (mặc định là chữ viết tắt).',
    colorMode: 'mono',
    recommendedSize: 16,
  },
  {
    id: 'dashboard.ops.maintenance',
    group: 'dashboard',
    label: 'Tình hình vận hành: Bảo trì',
    description:
      'Ô vuông đầu dòng \'Bảo trì\' trong bảng \'Tình hình vận hành\' của Bảng điều khiển tenant (mặc định là chữ viết tắt).',
    colorMode: 'mono',
    recommendedSize: 16,
  },
  {
    id: 'dashboard.ops.inventory',
    group: 'dashboard',
    label: 'Tình hình vận hành: Kho vật tư',
    description:
      'Ô vuông đầu dòng \'Kho vật tư\' trong bảng \'Tình hình vận hành\' của Bảng điều khiển tenant (mặc định là chữ viết tắt).',
    colorMode: 'mono',
    recommendedSize: 16,
  },
  {
    id: 'sidebar.calendar.calendar',
    group: 'sidebar',
    label: 'Menu Lịch biểu: Lịch',
    description:
      'Mục \'Lịch\' ở menu trái của trang Lịch biểu.',
    colorMode: 'mono',
    recommendedSize: 16,
  },
  {
    id: 'sidebar.calendar.rooms',
    group: 'sidebar',
    label: 'Menu Lịch biểu: Phòng họp',
    description:
      'Mục \'Phòng họp\' ở menu trái của trang Lịch biểu.',
    colorMode: 'mono',
    recommendedSize: 16,
  },
  {
    id: 'sidebar.calendar.fleet',
    group: 'sidebar',
    label: 'Menu Lịch biểu: Điều xe',
    description:
      'Mục \'Điều xe\' ở menu trái của trang Lịch biểu.',
    colorMode: 'mono',
    recommendedSize: 16,
  },
  {
    id: 'sidebar.crm.section-care',
    group: 'sidebar',
    label: 'Bộ chuyển CRM: Quản lý khách hàng',
    description:
      'Nút \'Quản lý khách hàng\' ở bộ chuyển hai phần đầu menu trái của phân hệ CRM.',
    colorMode: 'mono',
    recommendedSize: 16,
  },
  {
    id: 'sidebar.crm.section-sales',
    group: 'sidebar',
    label: 'Bộ chuyển CRM: Bán hàng',
    description:
      'Nút \'Bán hàng\' ở bộ chuyển hai phần đầu menu trái của phân hệ CRM.',
    colorMode: 'mono',
    recommendedSize: 16,
  },
  {
    id: 'notification.procedure',
    group: 'notification',
    label: 'Thông báo: Quy trình',
    description:
      'Ô icon bên trái mỗi thông báo thuộc nhóm \'Quy trình\' trong chuông thông báo (icon mang nền và bo góc riêng, chưa gán thì giữ icon cũ).',
    colorMode: 'brand',
    recommendedSize: 36,
  },
  {
    id: 'notification.workspace',
    group: 'notification',
    label: 'Thông báo: Dự án & Công việc',
    description:
      'Ô icon bên trái mỗi thông báo thuộc nhóm \'Dự án & Công việc\' trong chuông thông báo (icon mang nền và bo góc riêng, chưa gán thì giữ icon cũ).',
    colorMode: 'brand',
    recommendedSize: 36,
  },
  {
    id: 'notification.hrm',
    group: 'notification',
    label: 'Thông báo: Nhân sự & Công',
    description:
      'Ô icon bên trái mỗi thông báo thuộc nhóm \'Nhân sự & Công\' trong chuông thông báo (icon mang nền và bo góc riêng, chưa gán thì giữ icon cũ).',
    colorMode: 'brand',
    recommendedSize: 36,
  },
  {
    id: 'notification.finance',
    group: 'notification',
    label: 'Thông báo: Tài chính',
    description:
      'Ô icon bên trái mỗi thông báo thuộc nhóm \'Tài chính\' trong chuông thông báo (icon mang nền và bo góc riêng, chưa gán thì giữ icon cũ).',
    colorMode: 'brand',
    recommendedSize: 36,
  },
  {
    id: 'notification.inventory',
    group: 'notification',
    label: 'Thông báo: Kho & Tài sản',
    description:
      'Ô icon bên trái mỗi thông báo thuộc nhóm \'Kho & Tài sản\' trong chuông thông báo (icon mang nền và bo góc riêng, chưa gán thì giữ icon cũ).',
    colorMode: 'brand',
    recommendedSize: 36,
  },
  {
    id: 'notification.maintenance',
    group: 'notification',
    label: 'Thông báo: Bảo trì',
    description:
      'Ô icon bên trái mỗi thông báo thuộc nhóm \'Bảo trì\' trong chuông thông báo (icon mang nền và bo góc riêng, chưa gán thì giữ icon cũ).',
    colorMode: 'brand',
    recommendedSize: 36,
  },
  {
    id: 'notification.social',
    group: 'notification',
    label: 'Thông báo: Mạng nội bộ',
    description:
      'Ô icon bên trái mỗi thông báo thuộc nhóm \'Mạng nội bộ\' trong chuông thông báo (icon mang nền và bo góc riêng, chưa gán thì giữ icon cũ).',
    colorMode: 'brand',
    recommendedSize: 36,
  },
  {
    id: 'notification.crm',
    group: 'notification',
    label: 'Thông báo: Kinh doanh',
    description:
      'Ô icon bên trái mỗi thông báo thuộc nhóm \'Kinh doanh\' trong chuông thông báo (icon mang nền và bo góc riêng, chưa gán thì giữ icon cũ).',
    colorMode: 'brand',
    recommendedSize: 36,
  },
  {
    id: 'notification.app',
    group: 'notification',
    label: 'Thông báo: Ứng dụng di động',
    description:
      'Ô icon bên trái mỗi thông báo thuộc nhóm \'Ứng dụng di động\' (cập nhật ứng dụng) trong chuông thông báo (icon mang nền và bo góc riêng, chưa gán thì giữ icon cũ).',
    colorMode: 'brand',
    recommendedSize: 36,
  },
  {
    id: 'notification.system',
    group: 'notification',
    label: 'Thông báo: Hệ thống',
    description:
      'Ô icon bên trái mỗi thông báo hệ thống (bảo trì, nghỉ lễ do quản trị nền tảng gửi) trong chuông thông báo (icon mang nền và bo góc riêng, chưa gán thì giữ icon cũ).',
    colorMode: 'brand',
    recommendedSize: 36,
  },
  {
    id: 'sidebar.correspondence.archive',
    group: 'sidebar',
    label: 'Kho lưu trữ (menu Công văn)',
    description:
      'Mục menu sidebar trái \'Kho lưu trữ\' của phân hệ Công văn, mở cây lưu trữ công văn theo năm và nhóm.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'sidebar.correspondence.incoming',
    group: 'sidebar',
    label: 'Công văn đến (menu Công văn)',
    description:
      'Mục menu sidebar trái \'Công văn đến\' của phân hệ Công văn, mở sổ công văn đến, kèm số công văn đang xử lý.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'sidebar.correspondence.mine',
    group: 'sidebar',
    label: 'Cần tôi xử lý (menu Công văn)',
    description:
      'Mục menu sidebar trái \'Cần tôi xử lý\' của phân hệ Công văn, hiển thị danh sách công văn đang chờ người dùng xử lý, kèm số lượng chờ.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'sidebar.correspondence.outgoing',
    group: 'sidebar',
    label: 'Công văn đi (menu Công văn)',
    description:
      'Mục menu sidebar trái \'Công văn đi\' của phân hệ Công văn, mở sổ công văn đi, kèm số công văn đang xử lý.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'sidebar.correspondence.tracking',
    group: 'sidebar',
    label: 'Theo dõi đôn đốc (menu Công văn)',
    description:
      'Mục menu sidebar trái \'Theo dõi đôn đốc\' của phân hệ Công văn, dành cho người có quyền theo dõi và nhắc việc xử lý công văn.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'sidebar.crm.activities',
    group: 'sidebar',
    label: 'Hoạt động chăm sóc (menu CRM)',
    description:
      'Biểu tượng mục Hoạt động (lịch hẹn, công việc chăm sóc khách) trong menu bên trái của phân hệ CRM.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'sidebar.crm.contracts',
    group: 'sidebar',
    label: 'Hợp đồng (menu CRM)',
    description:
      'Biểu tượng mục Hợp đồng trong menu bên trái của phân hệ CRM.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'sidebar.crm.leads',
    group: 'sidebar',
    label: 'Khách tiềm năng (menu CRM)',
    description:
      'Biểu tượng mục Khách tiềm năng trong menu bên trái của phân hệ CRM.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'sidebar.crm.opportunities',
    group: 'sidebar',
    label: 'Cơ hội bán hàng (menu CRM)',
    description:
      'Biểu tượng mục Cơ hội bán hàng trong menu bên trái của phân hệ CRM.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'sidebar.crm.orders',
    group: 'sidebar',
    label: 'Đơn hàng (menu CRM)',
    description:
      'Biểu tượng mục Đơn hàng trong menu bên trái của phân hệ CRM.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'sidebar.crm.quotes',
    group: 'sidebar',
    label: 'Báo giá (menu CRM)',
    description:
      'Biểu tượng mục Báo giá trong menu bên trái của phân hệ CRM.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'sidebar.crm.receivables',
    group: 'sidebar',
    label: 'Công nợ phải thu (menu CRM)',
    description:
      'Biểu tượng mục Công nợ phải thu trong menu bên trái của phân hệ CRM.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'sidebar.crm.tasks',
    group: 'sidebar',
    label: 'Việc cần xử lý (menu CRM)',
    description:
      'Biểu tượng mục Việc cần xử lý (kèm số việc chờ duyệt) trong menu bên trái của phân hệ CRM.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'sidebar.crm.warranty',
    group: 'sidebar',
    label: 'Bảo hành (menu CRM)',
    description:
      'Biểu tượng mục Bảo hành trong menu bên trái của phân hệ CRM.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'sidebar.finance.accounts',
    group: 'sidebar',
    label: 'Tài khoản (menu Tài chính)',
    description:
      'Biểu tượng mục Tài khoản (quỹ, ngân hàng, ví) trong thanh bên trái của phân hệ Tài chính.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'sidebar.finance.payments',
    group: 'sidebar',
    label: 'Phiếu chi (menu Tài chính)',
    description:
      'Biểu tượng mục Phiếu chi trong thanh bên trái của phân hệ Tài chính, nhận diện nhóm tiền ra.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'sidebar.finance.receipts',
    group: 'sidebar',
    label: 'Phiếu thu (menu Tài chính)',
    description:
      'Biểu tượng mục Phiếu thu trong thanh bên trái của phân hệ Tài chính, nhận diện nhóm tiền vào.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'sidebar.finance.transfers',
    group: 'sidebar',
    label: 'Chuyển tiền (menu Tài chính)',
    description:
      'Biểu tượng mục Chuyển tiền nội bộ giữa các tài khoản trong thanh bên trái của phân hệ Tài chính.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'sidebar.hrm.approvals',
    group: 'sidebar',
    label: 'Đơn từ cần xử lý (menu HRM)',
    description:
      'Biểu tượng mục menu Đơn từ cần xử lý (hàng chờ duyệt) trong thanh bên trái của phân hệ Nhân sự.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'sidebar.hrm.attendance-monitor',
    group: 'sidebar',
    label: 'Giám sát chấm công (menu HRM)',
    description:
      'Biểu tượng mục menu Giám sát chấm công trong thanh bên trái của phân hệ Nhân sự (nhóm Tổng quan), xuất hiện cả trong tìm nhanh HRM.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'sidebar.hrm.fleet',
    group: 'sidebar',
    label: 'Lịch xe (menu HRM)',
    description:
      'Biểu tượng mục menu Lịch xe (điều xe, phương tiện, tài xế) trong thanh bên trái của phân hệ Nhân sự.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'sidebar.hrm.leave',
    group: 'sidebar',
    label: 'Phép năm (menu HRM)',
    description:
      'Biểu tượng mục menu Phép năm và nghỉ bù (quỹ phép, lịch sử điều chỉnh) trong thanh bên trái của phân hệ Nhân sự.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'sidebar.hrm.my-work',
    group: 'sidebar',
    label: 'Công của tôi (menu HRM)',
    description:
      'Biểu tượng mục menu Công của tôi (bảng công cá nhân) trong thanh bên trái của phân hệ Nhân sự, nhóm Cá nhân.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'sidebar.hrm.payroll',
    group: 'sidebar',
    label: 'Lương và chi trả (menu HRM)',
    description:
      'Biểu tượng mục menu Lương và chi trả (bảng lương, tạm ứng, phiếu lương) trong thanh bên trái của phân hệ Nhân sự.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'sidebar.hrm.profile',
    group: 'sidebar',
    label: 'Hồ sơ và lương (menu HRM)',
    description:
      'Biểu tượng mục menu Hồ sơ và lương cá nhân (hồ sơ, phiếu lương) trong thanh bên trái của phân hệ Nhân sự.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'sidebar.hrm.reports',
    group: 'sidebar',
    label: 'Báo cáo (menu HRM)',
    description:
      'Biểu tượng mục menu Báo cáo (đơn từ, nghỉ phép, làm thêm giờ, công tác, bảng chấm công) trong thanh bên trái của phân hệ Nhân sự.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'sidebar.hrm.requests',
    group: 'sidebar',
    label: 'Đơn từ của tôi (menu HRM)',
    description:
      'Biểu tượng mục menu Đơn từ của tôi (tạo và theo dõi đơn nghỉ, tăng ca, giải trình) trong thanh bên trái của phân hệ Nhân sự.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'sidebar.hrm.timekeeping',
    group: 'sidebar',
    label: 'Bảng công (menu HRM)',
    description:
      'Biểu tượng mục menu Bảng công tổng hợp (quản lý chấm công toàn đơn vị) trong thanh bên trái của phân hệ Nhân sự, nhóm Quản lý.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'sidebar.inventory.approvals',
    group: 'sidebar',
    label: 'Duyệt chứng từ kho (menu Kho & Vật tư)',
    description:
      'Biểu tượng mục menu Duyệt chứng từ ở sidebar trái phân hệ Kho & Vật tư.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'sidebar.inventory.assets-tree',
    group: 'sidebar',
    label: 'Cây tài sản (menu Kho & Vật tư)',
    description:
      'Biểu tượng mục menu Cây tài sản (cấu trúc thiết bị và vật tư lắp đặt) ở sidebar trái phân hệ Kho & Vật tư.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'sidebar.inventory.custody',
    group: 'sidebar',
    label: 'Tài sản & bàn giao (menu Kho & Vật tư)',
    description:
      'Biểu tượng mục menu Tài sản (cấp phát, bàn giao, theo dõi người giữ) ở sidebar trái phân hệ Kho & Vật tư.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'sidebar.inventory.documents',
    group: 'sidebar',
    label: 'Chứng từ kho (menu Kho & Vật tư)',
    description:
      'Biểu tượng mục menu Chứng từ kho (phiếu nhập, xuất, chuyển, điều chỉnh) ở sidebar trái phân hệ Kho & Vật tư.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'sidebar.inventory.issue-requests',
    group: 'sidebar',
    label: 'Yêu cầu xuất từ đơn bán (menu Kho & Vật tư)',
    description:
      'Biểu tượng mục menu Yêu cầu xuất từ đơn bán ở sidebar trái phân hệ Kho & Vật tư.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'sidebar.inventory.stock',
    group: 'sidebar',
    label: 'Kho hàng (menu Kho & Vật tư)',
    description:
      'Biểu tượng mục menu Kho hàng (tồn kho, nhà kho, lịch sử xuất nhập, kiểm đếm) ở sidebar trái của phân hệ Kho & Vật tư.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'sidebar.inventory.amis',
    group: 'sidebar',
    label: 'AMIS Kế toán (menu Kho & Vật tư)',
    description: 'Biểu tượng mục menu AMIS Kế toán (kết nối, đối chiếu mã, tồn kho AMIS) ở sidebar trái phân hệ Kho & Vật tư.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'sidebar.maintenance.history',
    group: 'sidebar',
    label: 'Lịch sử (menu Bảo trì)',
    description:
      'Biểu tượng mục Lịch sử bảo trì trong menu sidebar trái của phân hệ Bảo trì (nhóm Vận hành).',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'sidebar.maintenance.matrix',
    group: 'sidebar',
    label: 'Ma trận bảo trì (menu Bảo trì)',
    description:
      'Biểu tượng mục Ma trận bảo trì trong menu sidebar trái của phân hệ Bảo trì (nhóm Vận hành).',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'sidebar.maintenance.occurrences',
    group: 'sidebar',
    label: 'Phiếu phát sinh (menu Bảo trì)',
    description:
      'Biểu tượng mục Phiếu phát sinh (sự cố/công việc phát sinh) trong menu sidebar trái của phân hệ Bảo trì (nhóm Vận hành).',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'sidebar.maintenance.schedules',
    group: 'sidebar',
    label: 'Lịch bảo trì (menu Bảo trì)',
    description:
      'Biểu tượng mục Lịch bảo trì trong menu sidebar trái của phân hệ Bảo trì (nhóm Vận hành).',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'sidebar.procedure.raci',
    group: 'sidebar',
    label: 'Ma trận RCSI (menu Quy trình)',
    description:
      'Biểu tượng mục menu sidebar trái \'Ma trận RCSI\' (nhóm Thiết kế) trong phân hệ Quy trình & Phê duyệt; cũng hiển thị ở rail thu gọn.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'sidebar.procedure.workspace',
    group: 'sidebar',
    label: 'Hồ sơ xử lý (menu Quy trình)',
    description:
      'Biểu tượng mục menu sidebar trái \'Hồ sơ xử lý\' (nhóm Người dùng) trong phân hệ Quy trình & Phê duyệt; cũng hiển thị ở rail thu gọn.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'sidebar.shared.library',
    group: 'sidebar',
    label: 'Tài liệu công ty (menu Tài liệu)',
    description:
      'Mục menu sidebar trái \'Tài liệu công ty\' của phân hệ Kho tài liệu, mở thư viện thư mục và tài liệu dùng chung.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'sidebar.shared.nas',
    group: 'sidebar',
    label: 'Kho NAS (menu Tài liệu)',
    description:
      'Mục menu sidebar trái \'Kho NAS\' của phân hệ Kho tài liệu (nhóm Tài liệu, ngay dưới Tài liệu công ty), mở các thư mục chia sẻ của NAS công ty; cũng hiển thị ở rail thu gọn.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'sidebar.shared.google-drive',
    group: 'sidebar',
    label: 'Google Drive của tôi (menu Tài liệu)',
    description:
      'Mục menu sidebar trái \'Google Drive của tôi\' của phân hệ Kho tài liệu (nhóm Tài liệu, ngay dưới Kho NAS), mở lối tắt và duyệt Google Drive cá nhân; cũng là biểu tượng nhỏ nhận diện lối tắt Google Drive trong danh sách tài liệu.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'sidebar.shared.storage',
    group: 'sidebar',
    label: 'Dung lượng (menu Tài liệu)',
    description:
      'Mục menu sidebar trái \'Dung lượng\' của phân hệ Kho tài liệu, hiển thị mức sử dụng dung lượng lưu trữ của tenant (kèm phần trăm đã dùng).',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'sidebar.social.announcements',
    group: 'sidebar',
    label: 'Thông báo công ty (menu Mạng nội bộ)',
    description:
      'Biểu tượng loa thông báo đại diện cho thông báo công ty trong Mạng nội bộ, hiển thị ở khung \'Thông báo công ty\' của bảng nhanh và nút đăng thông báo.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'sidebar.social.birthday',
    group: 'sidebar',
    label: 'Sinh nhật (menu Mạng nội bộ)',
    description:
      'Biểu tượng đại diện cho sinh nhật đồng nghiệp trong Mạng nội bộ, hiển thị ở đầu trang Sinh nhật và các thẻ sinh nhật.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'sidebar.social.feed',
    group: 'sidebar',
    label: 'Bảng tin (menu Mạng nội bộ)',
    description:
      'Mục menu sidebar trái duy nhất của phân hệ Mạng nội bộ (\'Mạng nội bộ\'), mở bảng tin, tường công ty, nhóm và các trang con.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'sidebar.social.groups',
    group: 'sidebar',
    label: 'Nhóm, thảo luận (menu Mạng nội bộ)',
    description:
      'Biểu tượng đại diện cho nhóm và thảo luận trong Mạng nội bộ, hiển thị ở tiêu đề khung \'Nhóm của tôi\' bên cột trái bảng tin và ở trạng thái rỗng lớn của trang danh sách nhóm.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'sidebar.social.saved',
    group: 'sidebar',
    label: 'Bài đã lưu (menu Mạng nội bộ)',
    description:
      'Biểu tượng đại diện cho bài đã lưu (dấu trang) trong Mạng nội bộ, hiển thị ở đầu trang \'Bài đã lưu\' và tiêu đề khung \'Bài đã lưu gần đây\' ở bảng nhanh.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'sidebar.workspace.documents',
    group: 'sidebar',
    label: 'Tài liệu (menu Workspace)',
    description:
      'Biểu tượng mục \'Tài liệu\' (kho tài liệu, thư mục dự án) trong menu sidebar trái của phân hệ Workspace.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'sidebar.workspace.my-work',
    group: 'sidebar',
    label: 'Công việc của tôi (menu Workspace)',
    description:
      'Biểu tượng mục \'Công việc của tôi\' trong menu sidebar trái của phân hệ Workspace (trang mặc định của nhân viên).',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'sidebar.workspace.projects',
    group: 'sidebar',
    label: 'Dự án (menu Workspace)',
    description:
      'Biểu tượng mục \'Dự án\' trong menu sidebar trái của phân hệ Workspace, đồng thời dùng làm biểu tượng dự án trong tìm nhanh.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'sidebar.workspace.tasks',
    group: 'sidebar',
    label: 'Công việc khác (menu Workspace)',
    description:
      'Biểu tượng mục \'Công việc khác\' (công việc độc lập không thuộc dự án) trong menu sidebar trái của phân hệ Workspace.',
    colorMode: 'mono',
    recommendedSize: 18,
  },

  // ERP Connect (khách hàng): vị trí dùng CHUNG web, mobile, trợ lý (danh sách ở ERP-local, mã giữ nguyên). Chưa gán thì hiện icon Lucide mặc định ghi ở mô tả.
  {
    id: 'connect.inbox.mine',
    group: 'connect',
    label: 'Khách · Của tôi',
    description: 'Mặc định: user.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'connect.inbox.waiting',
    group: 'connect',
    label: 'Khách · Chờ nhận',
    description: 'Mặc định: inbox.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'connect.inbox.all',
    group: 'connect',
    label: 'Khách · Tất cả',
    description: 'Mặc định: users.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'connect.inbox.done',
    group: 'connect',
    label: 'Khách · Đã xong',
    description: 'Mặc định: check-circle.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'connect.action.invite',
    group: 'connect',
    label: 'Mời khách',
    description: 'Mặc định: user-plus.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'connect.action.done',
    group: 'connect',
    label: 'Xong',
    description: 'Mặc định: check.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'connect.action.handover',
    group: 'connect',
    label: 'Giao trao đổi',
    description: 'Mặc định: user-round-plus.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'connect.action.transfer',
    group: 'connect',
    label: 'Chuyển phụ trách',
    description: 'Mặc định: arrow-left-right.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'connect.action.create-group',
    group: 'connect',
    label: 'Tạo nhóm',
    description: 'Mặc định: users-round.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'connect.action.relink',
    group: 'connect',
    label: 'Cấp lại link',
    description: 'Mặc định: key-round.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'connect.action.qr-download',
    group: 'connect',
    label: 'Tải mã QR',
    description: 'Mặc định: download.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'connect.action.company-qr',
    group: 'connect',
    label: 'QR công ty',
    description: 'Mặc định: qr-code.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'connect.action.copy-link',
    group: 'connect',
    label: 'Sao chép link',
    description: 'Mặc định: copy.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'connect.profile.erp',
    group: 'connect',
    label: 'Hồ sơ ERP',
    description: 'Mặc định: briefcase-business.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'connect.profile.call-history',
    group: 'connect',
    label: 'Lịch sử gọi',
    description: 'Mặc định: phone.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'connect.group.company',
    group: 'connect',
    label: 'Nhóm chung công ty',
    description: 'Mặc định: building-2.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'connect.member.menu',
    group: 'connect',
    label: 'Thao tác thành viên',
    description: 'Mặc định: more-horizontal.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'connect.portal.tab.chat',
    group: 'connect',
    label: 'Khách · Chat',
    description: 'Mặc định: message-circle.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'connect.portal.tab.orders',
    group: 'connect',
    label: 'Khách · Đơn hàng',
    description: 'Mặc định: package.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'connect.portal.tab.contacts',
    group: 'connect',
    label: 'Khách · Danh bạ',
    description: 'Mặc định: users.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'connect.portal.tab.settings',
    group: 'connect',
    label: 'Khách · Cài đặt',
    description: 'Mặc định: settings.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'connect.portal.space.work',
    group: 'connect',
    label: 'Khách · Công việc',
    description: 'Mặc định: briefcase.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'connect.portal.space.personal',
    group: 'connect',
    label: 'Khách · Cá nhân',
    description: 'Mặc định: users.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'connect.portal.call',
    group: 'connect',
    label: 'Khách · Gọi thoại',
    description: 'Mặc định: phone.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'connect.portal.video',
    group: 'connect',
    label: 'Khách · Gọi video',
    description: 'Mặc định: video.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'connect.portal.settings.profile',
    group: 'connect',
    label: 'Khách · Cài đặt · Hồ sơ cá nhân',
    description: 'Mặc định: user.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'connect.portal.settings.security',
    group: 'connect',
    label: 'Khách · Cài đặt · Bảo mật & mật khẩu',
    description: 'Mặc định: lock.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'connect.portal.settings.privacy',
    group: 'connect',
    label: 'Khách · Cài đặt · Tin nhắn & quyền riêng tư',
    description: 'Mặc định: shield-check.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'connect.portal.settings.calls',
    group: 'connect',
    label: 'Khách · Cài đặt · Cuộc gọi & họp',
    description: 'Mặc định: phone.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'connect.portal.settings.notify',
    group: 'connect',
    label: 'Khách · Cài đặt · Thông báo',
    description: 'Mặc định: bell.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'connect.portal.settings.storage',
    group: 'connect',
    label: 'Khách · Cài đặt · Dung lượng & lưu trữ',
    description: 'Mặc định: hard-drive.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'connect.portal.settings.language',
    group: 'connect',
    label: 'Khách · Cài đặt · Ngôn ngữ',
    description: 'Mặc định: globe.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'connect.portal.settings.terms',
    group: 'connect',
    label: 'Khách · Cài đặt · Điều khoản',
    description: 'Mặc định: file-text.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'connect.portal.settings.methods',
    group: 'connect',
    label: 'Khách · Cài đặt · Cách đăng nhập',
    description: 'Mặc định: key-round.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'connect.portal.settings.delete',
    group: 'connect',
    label: 'Khách · Cài đặt · Xoá tài khoản',
    description: 'Mặc định: trash-2.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'connect.portal.settings.claim',
    group: 'connect',
    label: 'Khách · Cài đặt · Tạo tài khoản',
    description: 'Mặc định: user-plus.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'connect.portal.settings.companies',
    group: 'connect',
    label: 'Khách · Cài đặt · Doanh nghiệp khác',
    description: 'Mặc định: building-2.',
    colorMode: 'mono',
    recommendedSize: 18,
  },  // Kiểm duyệt (NĐ 147/2024) phía nhân viên: menu ⋯ của tin khách, Thông tin khách, menu "⋯" tab Khách hàng (web, mobile, trợ lý).
  {
    id: 'connect.moderate.remove',
    group: 'connect',
    label: 'Khách · Kiểm duyệt · Gỡ tin',
    description: 'Mục "Gỡ tin" trong menu ⋯ của tin nhắn khách (quyền kiểm duyệt). Mặc định: message-square-x.',
    colorMode: 'mono',
    recommendedSize: 16,
  },
  {
    id: 'connect.moderate.lock',
    group: 'connect',
    label: 'Khách · Kiểm duyệt · Khoá tài khoản',
    description: 'Nút "Khoá tài khoản" ở Thông tin khách. Mặc định: lock.',
    colorMode: 'mono',
    recommendedSize: 16,
  },
  {
    id: 'connect.moderate.unlock',
    group: 'connect',
    label: 'Khách · Kiểm duyệt · Mở khoá',
    description: 'Nút "Mở khoá" ở Thông tin khách khi tài khoản đang bị khoá. Mặc định: lock-open.',
    colorMode: 'mono',
    recommendedSize: 16,
  },
  {
    id: 'connect.access-log',
    group: 'connect',
    label: 'Khách · Nhật ký truy cập',
    description: 'Mục "Nhật ký" (truy cập, kiểm duyệt) ở Thông tin khách và menu ⋯ tab Khách hàng. Mặc định: history.',
    colorMode: 'mono',
    recommendedSize: 16,
  },

  {
    id: 'connect.card.order',
    group: 'connect',
    label: 'Thẻ đơn hàng',
    description: 'Mặc định: package.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'connect.card.contract',
    group: 'connect',
    label: 'Thẻ hợp đồng',
    description: 'Mặc định: file-text.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'connect.card.payment-term',
    group: 'connect',
    label: 'Thẻ đợt thanh toán',
    description: 'Mặc định: receipt.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'connect.card.warranty',
    group: 'connect',
    label: 'Thẻ bảo hành',
    description: 'Mặc định: wrench.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'connect.card.promotion',
    group: 'connect',
    label: 'Thẻ khuyến mãi',
    description: 'Mặc định: gift.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'connect.card.receivable',
    group: 'connect',
    label: 'Thẻ công nợ',
    description: 'Mặc định: bar-chart-3.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'connect.card.project',
    group: 'connect',
    label: 'Thẻ dự án',
    description: 'Mặc định: folder.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'connect.card.task',
    group: 'connect',
    label: 'Thẻ công việc',
    description: 'Mặc định: check-circle.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  {
    id: 'connect.card.incident',
    group: 'connect',
    label: 'Thẻ sự cố',
    description: 'Mặc định: headphones.',
    colorMode: 'mono',
    recommendedSize: 18,
  },
  // Dùng chung web + mobile bổ sung khi rà app mobile: Tài khoản & đăng nhập, Chat, Gọi & họp, Lịch biểu, Thông báo, Quản trị,
  // Thành phần chung, ERP Connect (danh sách ở app-slots.ts)
  ...APP_SHARED_SLOTS,

  // Ứng dụng di động: vị trí chỉ có trên mobile (danh sách ở mobile-slots.ts)
  ...MOBILE_ICON_SLOTS,
] as const;

export type BuiltInSlotId = (typeof ICON_SLOTS)[number]['id'];
export type IconSlotId = BuiltInSlotId | (string & {});

export const SLOT_GROUP_LABELS: Record<string, string> = {
  brand: 'Thương hiệu',
  module: 'Phân hệ',
  nav: 'Thanh điều hướng',
  header: 'Thanh header',
  shell: 'Khung điều hướng',
  dashboard: 'Thẻ bảng điều khiển',
  sidebar: 'Menu phân hệ',
  connect: 'ERP Connect',
  notification: 'Thông báo',
  account: 'Tài khoản & đăng nhập',
  chat: 'Chat',
  call: 'Gọi & họp',
  calendar: 'Lịch biểu',
  admin: 'Quản trị người dùng & tổ chức',
  common: 'Thành phần chung',
  [MOBILE_SLOT_GROUP]: 'Ứng dụng di động',
  custom: 'Tùy chỉnh',
};

/** Nhóm có sẵn của hệ thống (cố định, không đổi tên hay xoá); thứ tự là thứ tự hiển thị. */
export const BUILT_IN_SLOT_GROUPS: readonly { readonly key: string; readonly label: string }[] = [
  { key: 'brand', label: SLOT_GROUP_LABELS.brand },
  { key: 'module', label: SLOT_GROUP_LABELS.module },
  { key: 'nav', label: SLOT_GROUP_LABELS.nav },
  { key: 'header', label: SLOT_GROUP_LABELS.header },
  { key: 'shell', label: SLOT_GROUP_LABELS.shell },
  { key: 'dashboard', label: SLOT_GROUP_LABELS.dashboard },
  { key: 'sidebar', label: SLOT_GROUP_LABELS.sidebar },
  { key: 'connect', label: SLOT_GROUP_LABELS.connect },
  { key: 'notification', label: SLOT_GROUP_LABELS.notification },
  { key: 'account', label: SLOT_GROUP_LABELS.account },
  { key: 'chat', label: SLOT_GROUP_LABELS.chat },
  { key: 'call', label: SLOT_GROUP_LABELS.call },
  { key: 'calendar', label: SLOT_GROUP_LABELS.calendar },
  { key: 'admin', label: SLOT_GROUP_LABELS.admin },
  { key: 'common', label: SLOT_GROUP_LABELS.common },
  { key: MOBILE_SLOT_GROUP, label: SLOT_GROUP_LABELS[MOBILE_SLOT_GROUP] },
  { key: 'custom', label: SLOT_GROUP_LABELS.custom },
];

export const SLOT_GROUP_KEY_PATTERN = /^[a-z][a-z0-9_-]{1,31}$/;

export function isValidSlotGroupKey(key: unknown): key is string {
  return typeof key === 'string' && SLOT_GROUP_KEY_PATTERN.test(key);
}

const SLOT_BY_ID = new Map<string, IconSlotMeta>(
  ICON_SLOTS.map((slot) => [slot.id, slot]),
);

export function isBuiltInSlotId(value: string): value is BuiltInSlotId {
  return SLOT_BY_ID.has(value);
}

export function isIconSlotId(value: string): value is IconSlotId {
  return isValidSlotId(value);
}

export function getIconSlotMeta(slot: string): IconSlotMeta | undefined {
  return SLOT_BY_ID.get(slot);
}

/**
 * Nền tảng hiện vị trí: vị trí có sẵn của mobile chỉ có `mobile`; vị trí web mà mobile dùng lại (MOBILE_SHARED_SLOTS) có cả
 * `web` và `mobile`; còn lại (kể cả vị trí tùy chỉnh) chỉ `web`. Theo mã vị trí, không theo nhóm (nhóm quản trị sửa được).
 */
export function slotPlatforms(slot: Pick<IconSlotMeta, 'id' | 'isCustom'>): readonly SlotPlatform[] {
  if (slot.isCustom) return WEB_ONLY;
  const builtIn = SLOT_BY_ID.get(slot.id);
  if (builtIn?.platforms) return builtIn.platforms;
  return mobileUsageOf(slot.id) !== undefined ? WEB_AND_MOBILE : WEB_ONLY;
}

const WEB_ONLY: readonly SlotPlatform[] = ['web'];
const WEB_AND_MOBILE: readonly SlotPlatform[] = ['web', 'mobile'];

/** Mã vị trí tùy chỉnh không được bắt đầu bằng tiền tố dành cho vị trí mobile có sẵn. */
export function isReservedMobileSlotId(id: string): boolean {
  return id.startsWith(MOBILE_SLOT_PREFIX);
}

const MODULE_KEY_TO_SLOT: Record<string, IconSlotId> = {
  workspace: 'module.workspace',
  hrm: 'module.hrm',
  inventory: 'module.inventory',
  maintenance: 'module.maintenance',
  finance: 'module.finance',
  'procedure-engine': 'module.procedure',
  procedure: 'module.procedure',
  crm: 'module.crm',
  shared: 'module.shared',
  social: 'module.social',
  assistant: 'module.assistant',
  chat: 'module.chat',
  calendar: 'module.calendar',
  report: 'module.report',
  mail: 'module.mail',
  connect: 'module.connect',
  correspondence: 'module.correspondence',
};

/** Ánh xạ `moduleKey` sang vị trí icon tương ứng; trả undefined nếu không có slot riêng. */
export function moduleSlotId(moduleKey: string): IconSlotId | undefined {
  return MODULE_KEY_TO_SLOT[moduleKey];
}

/** Tiền tố ID an toàn cho `<defs>` / `<symbol>` của từng slot trong DOM trang. */
export function slotSymbolId(slot: IconSlotId): string {
  return `ep-slot-${slot.replace(/[^a-zA-Z0-9_-]/g, '-')}`;
}
