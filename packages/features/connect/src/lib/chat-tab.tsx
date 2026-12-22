'use client';

import { registerChatListSource } from '@enterprise-platform/feature-chat';
import { useEffect, useState } from 'react';
import { CONNECT_CHAT_LIST_SOURCE, loadCaps } from './chat-list';

const CACHE_KEY = 'connect.chat-tab.v2';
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
 * Gắn SVN Connect vào khung chat nội bộ khi tenant bật Connect và người dùng có quyền mời khách hoặc dùng Khách hàng: khách CỦA MÌNH có tab con "Khách hàng"
 * riêng trong tab Tin nhắn (cạnh "Nội bộ", dùng chung ô tìm) kèm nút "Mời khách". Không còn tab lớn "Khách hàng" trên thanh tab của khung chat: trùng với tab con,
 * còn hộp thư đầy đủ (Chờ nhận, Tất cả...) đã có ở màn Khách hàng (`/customers`, khu Khách hàng của trợ lý). Không quyền hay Connect tắt thì không đăng ký gì và
 * chat nội bộ y như cũ. Mọi lỗi đều im lặng.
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
  return null;
}
