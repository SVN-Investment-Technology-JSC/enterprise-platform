'use client';

import { registerChatExtraTab, registerChatListSource } from '@enterprise-platform/feature-chat';
import { Headset } from 'lucide-react';
import { useEffect, useState } from 'react';
import { CONNECT_CHAT_LIST_SOURCE, loadCaps } from './chat-list';
import { staffApi } from './connect-api';
import { CustomerInbox } from './staff-inbox';

const CACHE_KEY = 'connect.chat-tab.v2';
const CACHE_MS = 10 * 60_000;

/** Người dùng được gì trong khung chat: `chat` = khách của mình hiện trong danh sách Tin nhắn (+ nút Mời khách); `view` = thêm tab "Khách hàng" đầy đủ. */
interface ChatAccess {
  readonly chat: boolean;
  readonly view: boolean;
}

/** Kết quả kiểm quyền được nhớ ngắn hạn trong phiên: không gọi API Connect ở MỌI lần mở trang của người không dùng Connect. */
async function access(): Promise<ChatAccess> {
  try {
    const cached = JSON.parse(sessionStorage.getItem(CACHE_KEY) ?? 'null') as { at: number; chat: boolean; view: boolean } | null;
    if (cached && Date.now() - cached.at < CACHE_MS) return { chat: cached.chat, view: cached.view };
  } catch {
    /* không có sessionStorage: hỏi lại */
  }
  let value: ChatAccess = { chat: false, view: false };
  try {
    const caps = await loadCaps();
    value = { chat: Boolean(caps?.enabled && caps.canChat), view: Boolean(caps?.enabled && caps.canView) };
  } catch {
    value = { chat: false, view: false };
  }
  try {
    sessionStorage.setItem(CACHE_KEY, JSON.stringify({ at: Date.now(), ...value }));
  } catch {
    /* bỏ qua */
  }
  return value;
}

/**
 * Gắn SVN Connect vào khung chat nội bộ khi tenant bật Connect:
 *  - có quyền mời khách hoặc dùng Khách hàng → khách CỦA MÌNH hiện ngay trong danh sách Tin nhắn (nhãn "Khách") và nút "Mời khách" (biểu tượng khách) trên thanh công cụ;
 *  - có quyền dùng Khách hàng (`connect.inbox.view`) → thêm tab "Khách hàng" đầy đủ (Chờ nhận, Tất cả...).
 * Không quyền hay Connect tắt thì không đăng ký gì và chat nội bộ y như cũ. Mọi lỗi đều im lặng.
 */
export function ConnectChatTabRegistrar() {
  const [allowed, setAllowed] = useState<ChatAccess>({ chat: false, view: false });
  const [unread, setUnread] = useState(0);
  useEffect(() => {
    let live = true;
    void access().then((value) => live && setAllowed(value)).catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  useEffect(() => {
    if (!allowed.chat) return undefined;
    return registerChatListSource(CONNECT_CHAT_LIST_SOURCE);
  }, [allowed.chat]);
  useEffect(() => {
    if (!allowed.view) return;
    const refresh = () => {
      try {
        void staffApi.inbox({ unread: 'true', limit: '1' }).then((r) => setUnread(r.unreadTotal)).catch(() => undefined);
      } catch {
        /* không có phiên/mạng: bỏ qua */
      }
    };
    refresh();
    const timer = setInterval(refresh, 60_000);
    return () => clearInterval(timer);
  }, [allowed.view]);
  useEffect(() => {
    if (!allowed.view) return undefined;
    return registerChatExtraTab({ key: 'customers', label: 'Khách hàng', icon: <Headset size={15} aria-hidden="true" />, unread, render: ({ meId }) => <CustomerInbox meId={meId} /> });
  }, [allowed.view, unread]);
  return null;
}
