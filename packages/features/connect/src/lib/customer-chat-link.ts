/**
 * Đường vào hội thoại khách sau khi bỏ trang Khách hàng (`/customers`): khung Tin nhắn › tab con Khách hàng (feature-chat hiểu liên kết `#chat/khach[/<id>]`).
 * File không có 'use client' để trang máy chủ (chuyển hướng đường cũ) cũng dùng được.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuid = (value: string | null | undefined): string | undefined => (value && UUID.test(value) ? value.toLowerCase() : undefined);

/** `#chat/khach` (mở tab Khách hàng) hoặc `#chat/khach/<id>` (mở đúng hội thoại khách). */
export function customerChatHash(conversationId?: string | null): string {
  const id = uuid(conversationId);
  return id ? `#chat/khach/${id}` : '#chat/khach';
}

/** `#khach-crm/<khách hàng CRM>[/<đơn>]`: mở bảng điều khiển đa đơn của khách hàng CRM (mẫu màn 28) ở bất kỳ trang nào của ERP. */
export function crmBoardHash(crmCustomerId: string, orderId?: string | null): string | null {
  const customer = uuid(crmCustomerId);
  if (!customer) return null;
  const order = uuid(orderId);
  return order ? `#khach-crm/${customer}/${order}` : `#khach-crm/${customer}`;
}

/** Đọc `#khach-crm/<id>[/<id>]`; sai dạng thì null. */
export function parseCrmBoardHash(hash: string): { readonly customerId: string; readonly orderId: string | null } | null {
  const match = /^#khach-crm\/([0-9a-f-]{36})(?:\/([0-9a-f-]{36}))?$/i.exec(hash);
  if (!match || !uuid(match[1])) return null;
  return { customerId: match[1].toLowerCase(), orderId: uuid(match[2]) ?? null };
}

/** Trang đích khi không mở trợ lý: trang chủ ERP (khung chat nổi có trên mọi trang). */
export const CUSTOMERS_HOME = '/dashboard';

/**
 * Đường cũ `/customers?...` (thông báo, email, đẩy, bản trợ lý cũ, nút ở CRM/Bảo trì) → đích mới, không 404:
 *  - `desktop=1` (khu Khách hàng của trợ lý cũ): `/desktop/chat?tab=internal&segment=customers[&conversation=]&embed=1&khu=1`;
 *  - `crm=<id>[&order=<id>]`: bảng điều khiển đa đơn (`/dashboard#khach-crm/...`);
 *  - còn lại: khung Tin nhắn › Khách hàng, đúng hội thoại `conversation` nếu có (`/dashboard#chat/khach/<id>`).
 */
export function legacyCustomersTarget(params: Readonly<Record<string, string | undefined>>): string {
  const conversation = uuid(params['conversation']);
  if (params['desktop'] === '1') {
    const query = new URLSearchParams({ tab: 'internal', segment: 'customers' });
    if (conversation) query.set('conversation', conversation);
    query.set('embed', '1');
    // Khu "Khách hàng" của bản trợ lý cũ (không phải cửa sổ chat của app): kết nối như tab web, không đổ chuông trùng.
    query.set('khu', '1');
    return `/desktop/chat?${query.toString()}`;
  }
  const crm = params['crm'] ? crmBoardHash(params['crm'], params['order']) : null;
  if (crm && !conversation) return `${CUSTOMERS_HOME}${crm}`;
  return `${CUSTOMERS_HOME}${customerChatHash(conversation)}`;
}

/** Tin cần cuộn tới khi khung khách vừa mở (từ "Tin nhắn đã lưu", liên kết tới tin ở hội thoại khác); khung lấy một lần. */
let pendingFocus: { readonly conversationId: string; readonly messageId: string } | null = null;

const focusListeners = new Set<() => void>();

export function requestCustomerFocus(conversationId: string, messageId: string): void {
  pendingFocus = { conversationId: conversationId.toLowerCase(), messageId };
  for (const listener of [...focusListeners]) listener();
}

/** Khung khách ĐANG mở nghe xin cuộn tới tin (bấm kết quả tìm của chính hội thoại đang mở); trả hàm gỡ. */
export function onCustomerFocus(listener: () => void): () => void {
  focusListeners.add(listener);
  return () => {
    focusListeners.delete(listener);
  };
}

export function takeCustomerFocus(conversationId: string): string | null {
  if (!pendingFocus || pendingFocus.conversationId !== conversationId.toLowerCase()) return null;
  const { messageId } = pendingFocus;
  pendingFocus = null;
  return messageId;
}

/** Mở hội thoại khách trong khung Tin nhắn của trang đang mở (đổi `#`, không tải lại trang). */
export function openCustomerChat(conversationId: string, messageId?: string | null): void {
  if (typeof window === 'undefined') return;
  if (messageId) requestCustomerFocus(conversationId, messageId);
  window.location.hash = customerChatHash(conversationId);
}

/**
 * `#chat/khach/p~<mã-dn>~<id>`: mở hội thoại mình là KHÁCH ở doanh nghiệp khác (tài khoản ERP) trong khung Tin nhắn › Khách hàng. Sai dạng thì về tab Khách hàng.
 */
export function partnerChatHash(tenantCode: string, conversationId: string): string {
  const id = uuid(conversationId);
  return id && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(tenantCode) ? `#chat/khach/p~${tenantCode}~${id}` : '#chat/khach';
}
