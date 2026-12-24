/**
 * Ứng dụng lõi: chức năng chung của hệ thống có trang riêng nhưng không phải phân hệ (không có entitlement, không có
 * trong `module_registry`, không có trong ma trận phân quyền theo phân hệ). Hiện có Lịch biểu, Báo cáo và Mail.
 *
 * Danh sách này được nối vào CUỐI danh mục phân hệ ở mọi nơi hiện ứng dụng (lưới "Tìm phân hệ", "Ứng dụng đang dùng" của
 * thanh bên, tìm nhanh), nên người dùng luôn thấy các phân hệ trước rồi mới tới ứng dụng lõi. `launchUrl` là đường dẫn
 * của chính ứng dụng web lõi (không có tiền tố `/modules/...`), nên mở được từ trong bất kỳ phân hệ nào.
 *
 * File này không có 'use client' để trang máy chủ cũng dùng được.
 */
export interface CoreApp {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly launchUrl: string;
  /** Mã ngắn hiện trong ô icon khi công ty chưa cấu hình icon thương hiệu. */
  readonly icon: string;
  readonly entitlementStatus: 'active';
  /** Action quyền cần có để thấy ứng dụng (quản trị tenant luôn thấy). Trang vẫn tự kiểm quyền ở server. */
  readonly requiredAction: string;
}

export const CORE_APPS: readonly CoreApp[] = [
  {
    key: 'calendar',
    name: 'Lịch biểu',
    description: 'Lịch cá nhân, lịch họp và phòng họp',
    launchUrl: '/calendar',
    icon: 'LB',
    entitlementStatus: 'active',
    requiredAction: 'core.calendar.read',
  },
  {
    key: 'report',
    name: 'Báo cáo',
    description: 'Tự dựng báo cáo từ dữ liệu các phân hệ: thẻ số, bảng, biểu đồ; chia sẻ cho người, đơn vị',
    launchUrl: '/reports',
    icon: 'BC',
    entitlementStatus: 'active',
    requiredAction: 'report.access',
  },
  {
    key: 'mail',
    name: 'Mail',
    description: 'Hộp thư công ty ngay trong ERP: đọc, gửi, tìm thư, nhiều hộp thư',
    launchUrl: '/mail',
    icon: 'ML',
    entitlementStatus: 'active',
    requiredAction: 'mail.use',
  },
  {
    key: 'connect',
    name: 'Khách hàng',
    description: 'Chat với khách hàng (ERP Connect): mời bằng link hoặc QR, nhận khách, trả lời, đánh dấu xong',
    launchUrl: '/customers',
    icon: 'KH',
    entitlementStatus: 'active',
    requiredAction: 'connect.inbox.view',
  },
];

export function isCoreApp(key: string): boolean {
  return CORE_APPS.some((app) => app.key === key);
}

/** Phần chung của một mục danh mục mà `withCoreApps` cần. */
interface CatalogLike {
  readonly key: string;
}

/**
 * Nối ứng dụng lõi vào cuối danh mục phân hệ đã lọc. Gọi lại nhiều lần không nhân đôi (danh mục nhớ trong phiên có thể
 * đã có sẵn). `allowed` (tuỳ chọn) quyết định ứng dụng nào được thấy theo quyền; bỏ trống thì hiện hết.
 */
export function withCoreApps<T extends CatalogLike>(
  modules: readonly T[],
  allowed: (app: CoreApp) => boolean = () => true,
): readonly (T | CoreApp)[] {
  const rest = modules.filter((module) => !isCoreApp(module.key));
  return [...rest, ...CORE_APPS.filter(allowed)];
}
