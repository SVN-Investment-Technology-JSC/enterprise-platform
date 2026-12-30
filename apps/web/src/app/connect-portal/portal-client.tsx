'use client';

import type { ConnectOrderListResponse } from '@enterprise-platform/contracts-connect';
import {
  ClaimDialog,
  ColleaguesSection,
  ConnectCustomerCalls,
  CustomerOrderPicker,
  CustomerOrdersTab,
  CustomerPortalApp,
  FriendsSection,
  PersonalSpace,
  customerCrmApi,
  openCustomerOrder,
  registerConnectSearchSection,
  useCustomerPlusMenu,
  useCustomerPortal,
  type CustomerNewMenuItem,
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

/** Vùng "Cá nhân" (W7): bạn bè, nhóm, sự kiện, nhật ký. PersonalSpace tự đặt thẻ cá nhân (`setCustomerChatBearer`) cho mọi lời gọi `chat/*` khi đang hiện. */
function PersonalSlot() {
  const portal = useCustomerPortal();
  return <PersonalSpace query={portal.query} />;
}

/** Danh bạ › Đồng nghiệp (W3): người cùng công ty khách (cùng khách hàng CRM, mình mời, người mời mình). */
function ColleaguesSlot() {
  return <ColleaguesSection />;
}

/** Danh bạ › Bạn bè (W7): mở chat 1-1 bạn bè ở vùng Cá nhân (`/ca-nhan/chat/<id>`). */
function FriendsSlot({ navigate }: { navigate: (path: string) => void }) {
  return <FriendsSection onOpenChat={(conversationId) => navigate(`/ca-nhan/chat/${encodeURIComponent(conversationId)}`)} />;
}

/** "Tạo tài khoản" (W0 `account/claim`) cho khách chỉ có phiên doanh nghiệp: hộp thoại ở Cài đặt › Tạo tài khoản; xong thì đọc lại tài khoản và về tab Chat. */
function ClaimSlot() {
  const portal = useCustomerPortal();
  return (
    <ClaimDialog
      displayName={portal.me?.displayName ?? 'Bạn'}
      onClose={() => portal.openTab('chat')}
      onDone={() => {
        void portal.refreshAccount();
        portal.openTab('chat');
      }}
    />
  );
}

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
          .map((order) => ({ id: order.id, title: order.code, subtitle: order.title, meta: order.statusLabel, onOpen: () => openCustomerOrder(order.id) }));
      },
    });
  }, []);
}

/** Cầu nối Next router cho gói giao diện khách (gói không phụ thuộc Next). */
export function PortalClient(props: { view: PortalView; tenantCode?: string; invitationCode?: string; pairingCode?: string; conversationId?: string; orderId?: string; erpLoginUrl?: string; erpOrigin?: string }) {
  const router = useRouter();
  useOrderSearch();
  const navigate = (path: string) => router.push(path as never);
  // Menu ＋ (W3): "Tạo nhóm" (màn 6) và "Mời đồng nghiệp" (màn 5); ô chọn đơn "Gắn với" là `CustomerOrderPicker` của W4. `dialogs` đặt một lần trong cây.
  const plus = useCustomerPlusMenu({
    meName: 'Bạn',
    onGroupCreated: (conversation) => {
      if (props.tenantCode) router.push(`/${props.tenantCode}/chat/${encodeURIComponent(conversation.id)}` as never);
    },
    renderOrderPicker: ({ value, onChange }) => <CustomerOrderPicker value={value} onChange={(id, order) => onChange(id, order?.code ?? null)} />,
  });
  const extraNewMenuItems: readonly CustomerNewMenuItem[] = plus.items.map((item) => ({ key: item.key, label: item.label, icon: item.icon, onSelect: () => item.onSelect() }));
  const slots: CustomerPortalSlots = {
    ordersTab: <OrdersTabSlot />,
    personalSpace: <PersonalSlot />,
    colleaguesSection: <ColleaguesSlot />,
    friendsSection: <FriendsSlot navigate={navigate} />,
    claimAccountPanel: <ClaimSlot />,
    extraNewMenuItems,
  };
  return (
    <>
      <CustomerPortalApp {...props} slots={slots} navigate={navigate} replace={(path) => router.replace(path as never)} />
      {/* Hộp "Tạo nhóm" / "Mời đồng nghiệp" của menu ＋ (W3): đặt một lần ngoài vỏ cổng. */}
      {plus.dialogs}
      {/* Gọi thoại/video với doanh nghiệp: chuông, màn cuộc gọi, nút gọi trong khung chat (call-slot). */}
      <ConnectCustomerCalls />
    </>
  );
}
