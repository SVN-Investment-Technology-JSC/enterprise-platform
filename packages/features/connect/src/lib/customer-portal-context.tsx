'use client';

import type { ConnectAccountCompany, ConnectAccountMeResponse, ConnectConversationView } from '@enterprise-platform/contracts-connect';
import { createContext, useContext, type ReactNode } from 'react';

/**
 * Chỗ cắm của các phần khác vào cổng khách (đợt "Connect theo mẫu khách hàng"). Cổng dựng vỏ (thanh tab, tiêu đề xanh, Công việc | Cá nhân, Danh bạ, Cài đặt);
 * từng phần đưa nội dung của mình vào qua `slots` của `CustomerPortalApp` và đọc phiên/doanh nghiệp đang mở bằng `useCustomerPortal()`.
 */
export interface CustomerNewMenuItem {
  readonly key: string;
  readonly label: string;
  /** Biểu tượng nhỏ đầu mục (chữ/emoji như mẫu hoặc biểu tượng lucide). */
  readonly icon?: ReactNode;
  /** Chỉ hiện khi có phiên doanh nghiệp (mặc định true). */
  readonly needsCompany?: boolean;
  onSelect(portal: CustomerPortalValue): void;
}

export interface CustomerPortalSlots {
  /** Tab "Đơn hàng" (phần W4): đơn, hoá đơn, tiến độ của khách với doanh nghiệp đang mở. Vắng: trang trống có lời giải thích. */
  readonly ordersTab?: ReactNode;
  /** Vùng "Cá nhân" của tab Chat (phần W7): bạn bè, nhóm, sự kiện, nhật ký. Chiếm cả khung dưới thanh tìm kiếm + Công việc | Cá nhân. */
  readonly personalSpace?: ReactNode;
  /** Danh bạ › Đồng nghiệp (phần W3). */
  readonly colleaguesSection?: ReactNode;
  /** Danh bạ › Bạn bè (phần W7). */
  readonly friendsSection?: ReactNode;
  /** Mục thêm vào menu "＋" của "Tin nhắn" (phần W3: Tạo nhóm, Mời đồng nghiệp), sau "Nhắn nhân viên…". */
  readonly extraNewMenuItems?: readonly CustomerNewMenuItem[];
  /** "Tạo tài khoản" cho khách chỉ có phiên doanh nghiệp (phần W0, `account/claim`). Gọi `portal.refreshAccount()` khi xong. */
  readonly claimAccountPanel?: ReactNode;
}

export interface CustomerPortalValue {
  /** Doanh nghiệp đang mở (phiên `cx1`); null khi đang ở danh sách doanh nghiệp của tài khoản. */
  readonly tenantCode: string | null;
  readonly tenantName: string;
  /** Tài khoản khách TRONG doanh nghiệp đang mở. */
  readonly me: { readonly id: string; readonly displayName: string } | null;
  /** Phiên tài khoản dùng chung (null: khách chỉ có phiên doanh nghiệp, chưa có tài khoản). */
  readonly account: ConnectAccountMeResponse | null;
  readonly companies: readonly ConnectAccountCompany[];
  /** Hội thoại của doanh nghiệp đang mở (đã sắp). */
  readonly conversations: readonly ConnectConversationView[];
  /** Ô "Tìm kiếm hội thoại, đơn hàng..." ở đầu tab Chat. */
  readonly query: string;
  readonly lang: 'vi' | 'en';
  openConversation(conversationId: string): void;
  /** Tải lại danh sách hội thoại của doanh nghiệp đang mở. */
  reload(): void;
  /** Mở doanh nghiệp khác của tài khoản (đổi phiên rồi chuyển trang). */
  switchCompany(tenantCode: string): Promise<void>;
  /** Đọc lại `account/me` (sau khi tạo/nối tài khoản, đổi hồ sơ...). */
  refreshAccount(): Promise<void>;
  /** Chuyển tab của cổng. */
  openTab(tab: 'chat' | 'orders' | 'contacts' | 'settings'): void;
  navigate(path: string): void;
  /** Đơn đang mở ở tab "Đơn hàng" (W4; từ thẻ chat `/<mã-dn>/don-hang/<id>`, ô tìm, đường dẫn); null = danh sách đơn. */
  readonly orderId: string | null;
  /** Mở tab "Đơn hàng" tại một đơn (null: về danh sách đơn, giữ tab). */
  openOrder(orderId: string | null): void;
}

/** Sự kiện `window` mở một đơn ở tab "Đơn hàng" của doanh nghiệp đang mở (dùng từ chỗ không nằm trong vỏ cổng, vd. mục "Đơn hàng" của ô tìm). */
export const CUSTOMER_OPEN_ORDER_EVENT = 'connect:open-order';

export function openCustomerOrder(orderId: string): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(CUSTOMER_OPEN_ORDER_EVENT, { detail: { orderId } }));
}

/** Đường dẫn thẻ đơn hàng của cổng khách `/<mã-dn>/don-hang/<id>` → mã đơn (khác doanh nghiệp / không phải đường dẫn đơn → null). */
export function customerOrderIdFromPath(path: string, tenantCode: string | null): string | null {
  const match = /^\/([^/?#]+)\/don-hang\/([^/?#]+)\/?(?:[?#].*)?$/.exec(path);
  if (!match || !tenantCode || decodeURIComponent(match[1]).toLowerCase() !== tenantCode.toLowerCase()) return null;
  return decodeURIComponent(match[2]);
}

const fallback: CustomerPortalValue = {
  tenantCode: null, tenantName: '', me: null, account: null, companies: [], conversations: [], query: '', lang: 'vi',
  openConversation: () => undefined, reload: () => undefined, switchCompany: async () => undefined, refreshAccount: async () => undefined, openTab: () => undefined, navigate: () => undefined,
  orderId: null, openOrder: () => undefined,
};

export const CustomerPortalContext = createContext<CustomerPortalValue>(fallback);

/** Phiên và doanh nghiệp đang mở của cổng khách, cho thành phần cắm vào `slots`. */
export function useCustomerPortal(): CustomerPortalValue {
  return useContext(CustomerPortalContext);
}
