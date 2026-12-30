'use client';

import { registerChatListSource } from '@enterprise-platform/feature-chat';
import { useEffect, useState } from 'react';
import { CONNECT_CHAT_LIST_SOURCE, loadCaps } from './chat-list';
import { PartnerCallHost } from './call/partner-call';
import { CrmDashboardDialog } from './crm-dashboard';
import { openCustomerChat, parseCrmBoardHash } from './customer-chat-link';
import { CHAT_TAB_CACHE_KEY, partnerApi } from './partner-api';

const CACHE_KEY = CHAT_TAB_CACHE_KEY;
const CACHE_MS = 10 * 60_000;

/**
 * Người dùng có chat với khách trong khung chat không (`canChat`: có quyền mời khách hoặc dùng Khách hàng). Kết quả được nhớ ngắn hạn trong phiên: không gọi API
 * Connect ở MỌI lần mở trang của người không dùng Connect.
 */
async function canChat(): Promise<boolean> {
  try {
    const cached = JSON.parse(sessionStorage.getItem(CACHE_KEY) ?? 'null') as { at: number; chat: boolean } | null;
    if (cached && Date.now() - cached.at < CACHE_MS) return Boolean(cached.chat);
  } catch {
    /* không có sessionStorage: hỏi lại */
  }
  let chat = false;
  try {
    const caps = await loadCaps();
    chat = Boolean(caps?.enabled && caps.canChat);
    // Không có quyền Khách hàng ở công ty mình nhưng đang là khách của doanh nghiệp khác bằng tài khoản ERP: vẫn có tab con Khách hàng (chỉ các hội thoại đó).
    if (!chat && caps?.enabled) chat = (await partnerApi.tenants().catch(() => ({ tenants: [] }))).tenants.length > 0;
  } catch {
    chat = false;
  }
  try {
    sessionStorage.setItem(CACHE_KEY, JSON.stringify({ at: Date.now(), chat }));
  } catch {
    /* bỏ qua */
  }
  return chat;
}

/**
 * Bảng điều khiển đa đơn của khách hàng CRM mở bằng liên kết `#khach-crm/<id>[/<đơn>]` ở bất kỳ trang nào (đường cũ `/customers?crm=` chuyển về đây; nút "Bảng
 * điều khiển" ở CRM). Đóng thì bỏ `#`.
 */
function CrmBoardHashHost() {
  const [board, setBoard] = useState<{ customerId: string; orderId: string | null } | null>(null);
  useEffect(() => {
    const read = () => {
      const next = parseCrmBoardHash(window.location.hash);
      if (!next) return;
      setBoard(next);
      window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
    };
    read();
    window.addEventListener('hashchange', read);
    return () => window.removeEventListener('hashchange', read);
  }, []);
  if (!board) return null;
  return <CrmDashboardDialog crmCustomerId={board.customerId} initialOrderId={board.orderId} onClose={() => setBoard(null)} onOpenConversation={(id) => openCustomerChat(id)} />;
}

/**
 * Gắn ERP Connect vào khung chat nội bộ khi tenant bật Connect và người dùng có quyền mời khách hoặc dùng Khách hàng: tab con "Khách hàng" trong tab Tin nhắn (cạnh
 * "Nội bộ", dùng chung ô tìm) với bộ lọc Của tôi | Chờ nhận | Tất cả | Đã xong, nút "Mời khách" và "⋯" (Tạo nhóm khách, Tin nhắn đã lưu, Mẫu trả lời nhanh, Liên kết
 * từ chat, Cài đặt, Khuyến mãi). Đây là nơi duy nhất làm việc với khách (trang `/customers` cũ đã bỏ, chỉ còn chuyển hướng về đây). Không quyền hay Connect tắt thì
 * không đăng ký gì và chat nội bộ y như cũ. Mọi lỗi đều im lặng.
 */
export function ConnectChatTabRegistrar() {
  const [allowed, setAllowed] = useState(false);
  useEffect(() => {
    let live = true;
    void canChat().then((value) => live && setAllowed(value)).catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  useEffect(() => {
    if (!allowed) return undefined;
    return registerChatListSource(CONNECT_CHAT_LIST_SOURCE);
  }, [allowed]);
  return allowed ? (
    <>
      <CrmBoardHashHost />
      {/* Cuộc gọi phía khách khi mình là khách của doanh nghiệp khác bằng tài khoản ERP (chuông ngay cả khi chưa mở khung chat). */}
      <PartnerCallHost />
    </>
  ) : null;
}
