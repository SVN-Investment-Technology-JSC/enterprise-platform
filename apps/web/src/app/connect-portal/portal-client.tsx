'use client';

import type { ConnectOrderListResponse } from '@enterprise-platform/contracts-connect';
import {
  ConnectCustomerCalls,
  CustomerOrdersTab,
  CustomerPortalApp,
  customerCrmApi,
  openCustomerOrder,
  registerConnectSearchSection,
  useCustomerPortal,
  type CustomerPortalSlots,
  type PortalView,
} from '@enterprise-platform/feature-connect';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';

/** Bỏ dấu tiếng Việt, chữ thường (tìm "dh 1042" ra "ĐH-1042"). */
const fold = (text: string) => text.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/gi, 'd').toLowerCase();

/** Tab "Đơn hàng" (W4) trong vỏ cổng (W1): đơn mở sẵn theo `/<mã-dn>/don-hang/<id>` hoặc thẻ chat; 💬 / [Hỏi nhà máy] mở hội thoại ở tab Chat. */
function OrdersTabSlot() {
  const portal = useCustomerPortal();
  return (
    <CustomerOrdersTab
      key={portal.tenantCode ?? ''}
      initialOrderId={portal.orderId}
      onOpenConversation={portal.openConversation}
      onOrderChange={(id) => {
        portal.openOrder(id);
        // Giữ đường dẫn chia sẻ được mà không tải lại trang (Next không dựng lại vỏ cổng).
        if (portal.tenantCode && typeof window !== 'undefined') window.history.replaceState(window.history.state, '', id ? `/${portal.tenantCode}/don-hang/${encodeURIComponent(id)}` : `/${portal.tenantCode}`);
      }}
    />
  );
}

const SLOTS: CustomerPortalSlots = { ordersTab: <OrdersTabSlot /> };

/** Mục "Đơn hàng" của ô "Tìm kiếm hội thoại, đơn hàng..." (W2 chỗ cắm, W4 dữ liệu): khớp mã đơn / nội dung / mã hợp đồng, bấm mở đơn ở tab "Đơn hàng". */
function useOrderSearch() {
  useEffect(() => {
    let cache: { at: number; data: ConnectOrderListResponse } | null = null;
    return registerConnectSearchSection({
      key: 'orders',
      title: 'Đơn hàng',
      search: async (query, signal) => {
        if (!cache || Date.now() - cache.at > 30_000) cache = { at: Date.now(), data: await customerCrmApi.orders() };
        if (signal.aborted || cache.data.state !== 'ok') return [];
        const needle = fold(query.trim());
        return cache.data.orders
          .filter((order) => fold(`${order.code} ${order.title} ${order.contract?.code ?? ''}`).includes(needle))
          .slice(0, 8)
          .map((order) => ({ id: order.id, title: `📦 ${order.code}`, subtitle: order.title, meta: order.statusLabel, onOpen: () => openCustomerOrder(order.id) }));
      },
    });
  }, []);
}

/** Cầu nối Next router cho gói giao diện khách (gói không phụ thuộc Next). */
export function PortalClient(props: { view: PortalView; tenantCode?: string; invitationCode?: string; pairingCode?: string; conversationId?: string; orderId?: string; erpLoginUrl?: string }) {
  const router = useRouter();
  useOrderSearch();
  return (
    <>
      <CustomerPortalApp {...props} slots={SLOTS} navigate={(path) => router.push(path as never)} replace={(path) => router.replace(path as never)} />
      {/* Gọi thoại/video với doanh nghiệp: chuông, màn cuộc gọi, nút gọi trong khung chat (call-slot). */}
      <ConnectCustomerCalls />
    </>
  );
}
