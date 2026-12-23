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
 * Bảng màu PHÍA KHÁCH (cổng web + app khách): y hệt mẫu (user chốt 23/12: "Y hệt cả màu xanh", khác màu chat nội bộ).
 * Phía nhân viên (ERP, trợ lý) giữ giao diện ERP. Web dùng các biến CSS `--cx-*` sinh từ bảng này; mobile dùng cùng mã màu.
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
