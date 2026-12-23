/**
 * SVN Connect ↔ CRM (phần W4 của đợt "Connect theo mẫu khách hàng" 23/12): gắn tài khoản khách với khách hàng CRM, tab "Đơn hàng" của khách
 * (mẫu màn 25–27), thẻ nghiệp vụ ERP trong chat (màn 4, 7), "Hồ sơ ERP" và bảng điều khiển đa đơn của nhân viên (màn 7, 28), thông báo chương trình
 * khuyến mãi (sơ đồ "ERP cty → liên kết đến khách hàng → … → Thông báo chương trình khuyến mãi").
 *
 * Dữ liệu đơn/hợp đồng/thanh toán đến từ Bán hàng qua route nội bộ (`contracts-integration` `crm-connect-portal.ts`), đã là danh sách TRẮNG cho khách.
 *
 * Route KHÁCH (`/api/connect/v1`, thẻ theo tenant, cần quyền cổng `orders.view`):
 *   GET  `orders`                              → `ConnectOrderListResponse`
 *   GET  `orders/:orderId`                     → `ConnectOrderDetail`
 *   GET  `orders/:orderId/documents/:docId/url`→ `{ url, fileName }` (chứng từ hướng ra khách)
 *   POST `orders/:orderId/chat`                → `{ conversationId }` ("Hỏi nhà máy" / 💬: mở hoặc tạo nhóm chat của đơn)
 *   POST `orders/:orderId/payment-terms/:termId/ack` `{ actionId: 'confirm' | 'request_change', note? }` → `{ message }` (tab Thanh toán; cần `documents.approve`)
 *   GET  `chat/erp-refs?q=&conversationId=`   → `ConnectErpRefSuggestion[]` (gõ `#`; khách: chỉ đơn/hợp đồng của mình)
 *   POST `chat/conversations/:id/erp-cards`    → `{ message }` (gửi thẻ đơn/hợp đồng của mình)
 *   POST `chat/conversations/:id/messages/:messageId/card-action` `{ actionId, note? }` → `{ message }`
 *   GET|PUT `me/promotions` `{ enabled }`      → `ConnectPromotionPrefs` (tắt nhận thông báo khuyến mãi)
 *
 * Route NHÂN VIÊN (`/api/platform/v1/connect`):
 *   GET  `crm/capabilities`                    → `{ crmAvailable, canLink, canSendPromotions, canConfigure }`
 *   GET  `customers/:id/crm-link`              → `ConnectCrmLinkView` (liên kết hiện tại + gợi ý theo SĐT + quyền cổng)
 *   PUT  `customers/:id/crm-link` `SetConnectCrmLinkBody` → `ConnectCrmLinkView`   (quyền `connect.crm.link`)
 *   DELETE `customers/:id/crm-link`            → 204
 *   PUT  `customers/:id/portal-permissions` `{ permissions }` → `ConnectCrmLinkView` (quyền `connect.crm.link`)
 *   GET  `crm/customers?q=`                    → `ConnectCrmCustomerOption[]` (chọn khách CRM, theo phạm vi CRM của người gọi)
 *   GET  `crm/customers/:crmCustomerId/contacts` → `ConnectCrmContactOption[]`
 *   GET  `crm/customers/:crmCustomerId/profile` → `ConnectErpProfile` ("Hồ sơ ERP")
 *   GET  `crm/customers/:crmCustomerId/dashboard` → `ConnectCrmDashboard` (màn 28)
 *   PUT  `crm/orders/:orderId/notice` `SaveCrmOrderNoticeRequest` → 204 (báo trễ hạn, gắn dự án)
 *   GET  `crm/customers/:crmCustomerId/projects` → `ConnectWorkspaceProjectOption[]`
 *   POST `crm/orders/:orderId/chat` `{ crmCustomerId }` → `{ conversationId }` (chat riêng của đơn)
 *   GET  `chat/erp-refs?q=&conversationId=`   · POST `chat/conversations/:id/erp-cards` · POST `.../messages/:messageId/card-action` (như khách, phạm vi nhân viên)
 *   GET|PUT `crm/settings`                      → `ConnectCrmSettings` (quản trị)
 *   GET  `promotions` · POST `promotions` `SendConnectPromotionBody` → `ConnectPromotionSendResult` (quyền `connect.promotion.send`)
 *   POST `promotions/preview` `{ audience }`   → `{ recipients }`
 *   GET  `crm/customer-groups`                 → `{ id, name }[]`
 */
import type {
  CrmConnectDashboard,
  CrmConnectProfile,
  CrmPortalOrderDetail,
  CrmPortalOrderSummary,
  CrmPortalPromotion,
} from '@enterprise-platform/contracts-integration';
import type { ConnectCrmLink, ConnectPortalPermission } from './connect-portal.js';

/** Quyền mới của nhân viên (danh mục quyền, nhóm "Khách hàng · SVN Connect"; cấu hình trên web, không cấp bằng migration). */
export const CONNECT_CRM_PERMISSIONS = {
  /** Gắn tài khoản khách Connect với khách hàng/người liên hệ CRM và đổi quyền cổng của khách (xem đơn hàng, duyệt chứng từ). */
  link: 'connect.crm.link',
  /** Soạn và gửi thông báo chương trình khuyến mãi tới khách đã liên kết CRM. */
  promotionSend: 'connect.promotion.send',
} as const;

/* -------------------------------------------------------------------------------------------------------------------------------- */
/* Gắn khách ↔ CRM                                                                                                                  */
/* -------------------------------------------------------------------------------------------------------------------------------- */

/** Gợi ý gắn: khách hàng/người liên hệ CRM có cùng số điện thoại với tài khoản khách. */
export interface ConnectCrmSuggestion {
  readonly crmCustomerId: string;
  readonly crmCustomerCode: string;
  readonly crmCustomerName: string;
  readonly crmContactId: string | null;
  readonly crmContactName: string | null;
  readonly matchedBy: 'customer_phone' | 'contact_phone';
}

/** `GET|PUT customers/:id/crm-link` (CHỈ nhân viên). */
export interface ConnectCrmLinkView {
  readonly link: ConnectCrmLink | null;
  readonly portalPermissions: readonly ConnectPortalPermission[];
  readonly suggestions: readonly ConnectCrmSuggestion[];
  /** Người xem được gắn/đổi quyền (`connect.crm.link` và thấy được khách). */
  readonly canEdit: boolean;
  /** CRM có bật cho công ty không (chưa bật thì ẩn mục). */
  readonly crmAvailable: boolean;
}

/** `PUT customers/:id/crm-link`. Cũng dùng ở "Mời khách" (`QuickInviteBody.crm`, `CreateInvitationBody.crm`). */
export interface SetConnectCrmLinkBody {
  readonly crmCustomerId: string;
  readonly crmContactId?: string | null;
  /** Bỏ trống: giữ quyền đang có (mời mới: `chat` + `orders.view`). */
  readonly portalPermissions?: readonly ConnectPortalPermission[];
}

/** Quyền cổng mặc định khi nhân viên gắn khách với CRM lần đầu (khách thấy đơn của công ty mình). */
export const CONNECT_LINKED_DEFAULT_PERMISSIONS: readonly ConnectPortalPermission[] = ['chat', 'orders.view'];

export interface ConnectCrmCustomerOption {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly taxCode: string | null;
  readonly primaryContactName: string | null;
}

export interface ConnectCrmContactOption {
  readonly id: string;
  readonly fullName: string;
  readonly title: string | null;
  readonly phone: string | null;
  readonly isPrimary: boolean;
}

/* -------------------------------------------------------------------------------------------------------------------------------- */
/* Khách: tab "Đơn hàng"                                                                                                            */
/* -------------------------------------------------------------------------------------------------------------------------------- */

/** Chat của một đơn ở phía khách: nhóm gắn đơn (`conversations.crm_order_id`) và số tin chưa đọc ("2 tin"). */
export interface ConnectOrderChat {
  readonly conversationId: string | null;
  readonly unread: number;
}

export interface ConnectOrderSummary extends CrmPortalOrderSummary {
  readonly chat: ConnectOrderChat;
}

/** Bốn ô đầu màn 25: Tổng đơn · Đang thực hiện · Trễ hạn · Cần bạn xử lý. */
export interface ConnectOrderKpis {
  readonly total: number;
  readonly inProgress: number;
  readonly late: number;
  readonly needsAction: number;
}

export interface ConnectOrderListResponse {
  /** Doanh nghiệp chưa bật CRM, khách chưa được gắn với khách hàng CRM, hoặc chưa có quyền xem đơn. */
  readonly state: 'ok' | 'not_linked' | 'no_permission' | 'unavailable';
  readonly companyName: string | null;
  readonly kpis: ConnectOrderKpis;
  readonly orders: readonly ConnectOrderSummary[];
}

/** Khách xác nhận / yêu cầu chỉnh sửa một đợt thanh toán ("hoá đơn", màn 4). Lưu ở Connect (0076), KHÔNG đổi trạng thái kế toán. */
export interface ConnectPaymentTermAck {
  readonly termId: string;
  readonly state: 'confirmed' | 'change_requested';
  readonly note: string | null;
  readonly byName: string;
  readonly at: string;
}

export interface ConnectOrderDetail extends CrmPortalOrderDetail {
  readonly chat: ConnectOrderChat;
  readonly acks: readonly ConnectPaymentTermAck[];
  /** Khách có quyền `documents.approve` (hiện nút Xác nhận / Yêu cầu chỉnh sửa ở tab Thanh toán). */
  readonly canApprove: boolean;
}

export function orderKpis(orders: readonly Pick<CrmPortalOrderSummary, 'closed' | 'late' | 'customerActions'>[]): ConnectOrderKpis {
  return {
    total: orders.length,
    inProgress: orders.filter((o) => !o.closed).length,
    late: orders.filter((o) => !o.closed && o.late).length,
    needsAction: orders.filter((o) => !o.closed && o.customerActions.length > 0).length,
  };
}

/* -------------------------------------------------------------------------------------------------------------------------------- */
/* Nhân viên: Hồ sơ ERP, bảng điều khiển                                                                                            */
/* -------------------------------------------------------------------------------------------------------------------------------- */

/** Khối "Hồ sơ ERP" (màn 7): KH0123 – Cty Minh Phát · Phụ trách · Công nợ · Đơn mở · Ticket/bảo hành · tài khoản Connect đã gắn. */
export interface ConnectErpProfile extends CrmConnectProfile {
  readonly linkedAccounts: readonly { readonly id: string; readonly displayName: string }[];
  /** Hội thoại riêng chính của khách đang xem (để nút "Chat 💬" của bảng điều khiển). */
  readonly mainConversationId: string | null;
}

export interface ConnectCrmDashboard extends CrmConnectDashboard {
  /** Hội thoại chính của (các) tài khoản khách đã gắn: nút "Chat 💬" ở đầu bảng. */
  readonly mainConversationId: string | null;
  /** Chat riêng của từng đơn (nhóm gắn đơn) mà người xem vào được, kèm số tin khách chưa đọc. */
  readonly orderChats: Readonly<Record<string, ConnectOrderChat>>;
}

export interface ConnectWorkspaceProjectOption {
  readonly id: string;
  readonly name: string;
  readonly progressPercent: number | null;
}

/** Cài đặt của phần CRM trong Connect (Cài đặt Khách hàng, quản trị công ty); máy chủ có mặc định, không cứng trong code. */
export interface ConnectCrmSettings {
  /** Số đợt thông báo khuyến mãi tối đa mỗi ngày của công ty. */
  readonly promotionDailyMax: number;
  /** Số khách tối đa của một đợt thông báo. */
  readonly promotionMaxRecipients: number;
  /** Thẻ ERP trong chat cũ hơn chừng này giây thì làm mới khi có người mở hội thoại. */
  readonly cardRefreshSeconds: number;
  /** Nhịp quét làm mới thẻ đơn/thanh toán đang mở (phút), để bot báo vào chat khi trạng thái ERP đổi. 0 = chỉ làm mới khi mở hội thoại. */
  readonly cardSweepMinutes: number;
}

export const CONNECT_CRM_DEFAULT_SETTINGS: ConnectCrmSettings = {
  promotionDailyMax: 3,
  promotionMaxRecipients: 2000,
  cardRefreshSeconds: 120,
  cardSweepMinutes: 10,
};

/* -------------------------------------------------------------------------------------------------------------------------------- */
/* Thông báo chương trình khuyến mãi                                                                                                */
/* -------------------------------------------------------------------------------------------------------------------------------- */

export type ConnectPromotionAudience =
  | { readonly kind: 'all' }
  | { readonly kind: 'groups'; readonly groupIds: readonly string[] }
  | { readonly kind: 'customers'; readonly crmCustomerIds: readonly string[] };

export interface SendConnectPromotionBody {
  readonly title: string;
  readonly content: string;
  /** Ảnh: tệp đã tải lên bằng luồng tệp Connect của nhân viên (`chat/attachments/uploads` với `conversationId` bỏ trống không được; dùng `imageUrl` https). */
  readonly imageUrl?: string | null;
  readonly validFrom?: string | null;
  readonly validTo?: string | null;
  /** Chương trình khuyến mãi ở danh mục CRM (tuỳ chọn). */
  readonly crmPromotionId?: string | null;
  readonly audience: ConnectPromotionAudience;
}

export const CONNECT_PROMOTION_TITLE_MAX = 120;
export const CONNECT_PROMOTION_CONTENT_MAX = 2000;

export interface ConnectPromotionView {
  readonly id: string;
  readonly title: string;
  readonly content: string;
  readonly imageUrl: string | null;
  readonly validFrom: string | null;
  readonly validTo: string | null;
  readonly crmPromotion: CrmPortalPromotion | null;
  readonly audience: ConnectPromotionAudience;
  readonly recipients: number;
  readonly createdByName: string;
  readonly createdAt: string;
}

export interface ConnectPromotionSendResult {
  readonly id: string;
  /** Số tài khoản khách đã nhận thẻ. */
  readonly recipients: number;
  /** Bỏ qua: khách tắt nhận khuyến mãi, bị chặn, chưa vào. */
  readonly skipped: number;
}

/** `GET|PUT me/promotions` (khách). */
export interface ConnectPromotionPrefs {
  readonly enabled: boolean;
}

/** Chữ hiển thị số tiền như mẫu: 45.600.000đ. */
export function formatVnd(amount: number): string {
  const rounded = Math.round(Number.isFinite(amount) ? amount : 0);
  return `${rounded.toLocaleString('vi-VN').replace(/,/g, '.')}đ`;
}

/** Số tiền gọn cho bảng nhân viên (màn 28): 180tr, 45,6tr, 412 triệu ở tiêu đề. */
export function formatVndShort(amount: number): string {
  const value = Number.isFinite(amount) ? amount : 0;
  if (Math.abs(value) >= 1_000_000) {
    const millions = Math.round((value / 1_000_000) * 10) / 10;
    return `${String(millions).replace('.', ',')}tr`;
  }
  if (value === 0) return '0';
  return formatVnd(value);
}

/** dd/mm từ yyyy-mm-dd hoặc ISO (giờ Việt Nam). */
export function formatDayMonth(value: string | null | undefined): string {
  if (!value) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return `${value.slice(8, 10)}/${value.slice(5, 7)}`;
  const time = Date.parse(value);
  if (Number.isNaN(time)) return '';
  // Giờ Việt Nam (UTC+7), không phụ thuộc bộ ngôn ngữ của máy chạy (Node thiếu ICU đầy đủ in "10-12").
  const vn = new Date(time + 7 * 3_600_000).toISOString();
  return `${vn.slice(8, 10)}/${vn.slice(5, 7)}`;
}

/** dd/mm/yyyy từ yyyy-mm-dd. */
export function formatDate(value: string | null | undefined): string {
  if (!value) return '';
  if (/^\d{4}-\d{2}-\d{2}/.test(value)) return `${value.slice(8, 10)}/${value.slice(5, 7)}/${value.slice(0, 4)}`;
  return value;
}
