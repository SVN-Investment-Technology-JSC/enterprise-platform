/**
 * Nền chung của đợt "Connect theo mẫu khách hàng" (mẫu 28 màn, user chốt 23/12):
 * quyền của khách trong cổng, liên kết khách ↔ CRM, bảng màu phía khách, cách gọi tên các vùng.
 * Từng phần (tài khoản, cài đặt, tin nhắn, mời/nhóm, CRM, nghiệp vụ, gọi/họp, cá nhân) có tệp hợp đồng riêng `connect-<phần>.ts`.
 */

/** Quyền của khách trong cổng theo TỪNG doanh nghiệp (màn 5 mẫu "Quyền người được mời"). Luôn có `chat`. */
export const CONNECT_PORTAL_PERMISSIONS = ['chat', 'orders.view', 'documents.approve'] as const;
export type ConnectPortalPermission = (typeof CONNECT_PORTAL_PERMISSIONS)[number];

export const CONNECT_PORTAL_PERMISSION_LABELS: Readonly<Record<ConnectPortalPermission, string>> = {
  chat: 'Chỉ xem & chat',
  'orders.view': 'Xem đơn hàng / hóa đơn',
  'documents.approve': 'Phê duyệt chứng từ',
};

export const CONNECT_DEFAULT_PORTAL_PERMISSIONS: readonly ConnectPortalPermission[] = ['chat'];

/** Chuẩn hoá danh sách quyền: bỏ giá trị lạ, bỏ trùng, luôn có `chat`; `documents.approve` kéo theo `orders.view`. Thứ tự theo `CONNECT_PORTAL_PERMISSIONS`. */
export function normalizePortalPermissions(input: unknown): ConnectPortalPermission[] {
  const raw = Array.isArray(input) ? input : [];
  const set = new Set<ConnectPortalPermission>(['chat']);
  for (const value of raw) {
    if (typeof value === 'string' && (CONNECT_PORTAL_PERMISSIONS as readonly string[]).includes(value)) set.add(value as ConnectPortalPermission);
  }
  if (set.has('documents.approve')) set.add('orders.view');
  return CONNECT_PORTAL_PERMISSIONS.filter((p) => set.has(p));
}

export function hasPortalPermission(permissions: readonly string[] | null | undefined, permission: ConnectPortalPermission): boolean {
  return normalizePortalPermissions(permissions ?? []).includes(permission);
}

/**
 * Liên kết tài khoản khách (trong một doanh nghiệp) với khách hàng CRM và người liên hệ CRM (cột 0071).
 * CHỈ nhân viên thấy mã/tên CRM nội bộ; khách thấy tên công ty của chính mình qua `companyName`.
 */
export interface ConnectCrmLink {
  readonly crmCustomerId: string;
  readonly crmCustomerCode: string | null;
  readonly crmCustomerName: string | null;
  readonly crmContactId: string | null;
  readonly crmContactName: string | null;
}

/**
 * Bảng màu xanh CỐ ĐỊNH của mẫu 28 màn (23/12). ĐÃ THAY (24/12): phía khách theo giao diện của TỪNG CÔNG TY trong ERP (`ConnectPortalInfo.theme`, vùng Cá nhân và
 * lúc chưa biết công ty dùng `CONNECT_ERP_DEFAULT_THEME_VARS`). Web không dùng bảng này làm màu nữa; giữ cho bản xuất chat (PDF/HTML phía máy chủ) và app cũ.
 */
export const CONNECT_CUSTOMER_THEME = {
  primary: '#0b5ed7',
  primaryText: '#ffffff',
  navy: '#0f2a5c',
  pageBg: '#e9edf3',
  surface: '#ffffff',
  text: '#1f2937',
  muted: '#6b7280',
  border: '#eeeeee',
  inputBorder: '#d1d5db',
  inputBg: '#f1f5f9',
  bubbleOther: '#f1f5f9',
  bubbleMine: '#0b5ed7',
  bubbleMineText: '#ffffff',
  cardBg: '#eef2ff',
  cardBorder: '#c7d2fe',
  badge: '#ef4444',
  success: '#22c55e',
  danger: '#dc2626',
  warningBg: '#fef3c7',
  warningBorder: '#f59e0b',
  warningText: '#92400e',
  tagGreenBg: '#dcfce7',
  tagGreenText: '#166534',
  tagBlueBg: '#dbeafe',
  tagBlueText: '#1e40af',
  tagRedBg: '#fee2e2',
  tagRedText: '#991b1b',
  avatarBlueBg: '#93c5fd',
  avatarBlueText: '#1e3a8a',
  avatarGreenBg: '#bbf7d0',
  avatarGreenText: '#14532d',
  avatarOrangeBg: '#fed7aa',
  avatarOrangeText: '#7c2d12',
} as const;

/**
 * Giao diện ERP MẶC ĐỊNH (công ty chưa đổi gì trong "Giao diện"): đủ các biến `--ept-*` mà `uiThemeCss()` có thể sinh cho họ màu (primary vàng #ffc90a, info #2563eb,
 * success, warning, danger: 11 bậc + màu chữ trên nền), xám slate và màu chữ/nền/viền mặc định. Phía khách đặt bảng này ở gốc vỏ rồi chồng `theme.vars` của công ty lên;
 * vùng Cá nhân và màn chưa biết công ty dùng nguyên bảng này. Kiểm khớp với `uiThemeCss` ở `platform-connect/connect-theme.spec.ts`.
 */
export const CONNECT_ERP_DEFAULT_THEME_VARS: Readonly<Record<string, string>> = { '--ept-primary-50': '#fffbeb', '--ept-primary-100': '#fff6d8', '--ept-primary-200': '#ffeeb1', '--ept-primary-300': '#ffe485', '--ept-primary-400': '#ffd747', '--ept-primary-500': '#ffc90a', '--ept-primary-600': '#e0b109', '--ept-primary-700': '#b89107', '--ept-primary-800': '#8f7106', '--ept-primary-900': '#665004', '--ept-primary-950': '#3d3002', '--ept-primary-contrast': '#18181b', '--ept-accent': '#ffc90a', '--ept-accent-strong': '#e0b109', '--ept-info-50': '#eef3fd', '--ept-info-100': '#dce6fc', '--ept-info-200': '#b9cdf9', '--ept-info-300': '#92b1f5', '--ept-info-400': '#5c8af0', '--ept-info-500': '#2563eb', '--ept-info-600': '#2157cf', '--ept-info-700': '#1b47a9', '--ept-info-800': '#153784', '--ept-info-900': '#0f285e', '--ept-info-950': '#091838', '--ept-info-contrast': '#ffffff', '--ept-link': '#1b47a9', '--ept-success-50': '#ecf8f1', '--ept-success-100': '#daf0e2', '--ept-success-200': '#b4e2c5', '--ept-success-300': '#8bd1a5', '--ept-success-400': '#50ba77', '--ept-success-500': '#16a34a', '--ept-success-600': '#138f41', '--ept-success-700': '#107535', '--ept-success-800': '#0c5b29', '--ept-success-900': '#09411e', '--ept-success-950': '#052712', '--ept-success-contrast': '#18181b', '--ept-warning-50': '#fef7eb', '--ept-warning-100': '#fdefd8', '--ept-warning-200': '#fce0b1', '--ept-warning-300': '#facf85', '--ept-warning-400': '#f8b648', '--ept-warning-500': '#f59e0b', '--ept-warning-600': '#d88b0a', '--ept-warning-700': '#b07208', '--ept-warning-800': '#895806', '--ept-warning-900': '#623f04', '--ept-warning-950': '#3b2603', '--ept-warning-contrast': '#18181b', '--ept-danger-50': '#fceeee', '--ept-danger-100': '#f9dcdc', '--ept-danger-200': '#f4baba', '--ept-danger-300': '#ee9393', '--ept-danger-400': '#e55c5c', '--ept-danger-500': '#dc2626', '--ept-danger-600': '#c22121', '--ept-danger-700': '#9e1b1b', '--ept-danger-800': '#7b1515', '--ept-danger-900': '#580f0f', '--ept-danger-950': '#350909', '--ept-danger-contrast': '#ffffff', '--ept-neutral-50': '#f8fafc', '--ept-neutral-100': '#f1f5f9', '--ept-neutral-200': '#e2e8f0', '--ept-neutral-300': '#cbd5e1', '--ept-neutral-400': '#94a3b8', '--ept-neutral-500': '#64748b', '--ept-neutral-600': '#475569', '--ept-neutral-700': '#334155', '--ept-neutral-800': '#1e293b', '--ept-neutral-900': '#0f172a', '--ept-neutral-950': '#020617', '--ept-text': '#18181b', '--ept-text-sub': '#4b5563', '--ept-text-muted': '#6b7280', '--ept-bg': '#f6f7f9', '--ept-surface': '#ffffff', '--ept-border': '#eef0f3', '--ept-border-strong': '#e5e7eb' };

/**
 * Bố cục phía khách (mẫu + sơ đồ user 23/12):
 * - Trang chính: hai vùng `work` (Công việc: danh sách DOANH NGHIỆP khách đang làm việc, mỗi dòng một doanh nghiệp, có số chưa đọc)
 *   và `personal` (Cá nhân: bạn bè, nhóm, sự kiện, gọi, nhật ký, chia sẻ tệp — dữ liệu NGOÀI mọi doanh nghiệp).
 * - Thanh tab dưới: Chat / Đơn hàng / Danh bạ / Cài đặt. "Chat" mở trang chính (Công việc | Cá nhân).
 */
export const CONNECT_CUSTOMER_TABS = ['chat', 'orders', 'contacts', 'settings'] as const;
export type ConnectCustomerTab = (typeof CONNECT_CUSTOMER_TABS)[number];
export const CONNECT_CUSTOMER_TAB_LABELS: Readonly<Record<ConnectCustomerTab, string>> = {
  chat: 'Chat',
  orders: 'Đơn hàng',
  contacts: 'Danh bạ',
  settings: 'Cài đặt',
};
export type ConnectCustomerSpace = 'work' | 'personal';
export const CONNECT_CUSTOMER_SPACE_LABELS: Readonly<Record<ConnectCustomerSpace, string>> = {
  work: 'Công việc',
  personal: 'Cá nhân',
};
