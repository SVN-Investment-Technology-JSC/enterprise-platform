'use client';

import { CONNECT_STAFF_SIGNAL_EVENT } from '@enterprise-platform/contracts-connect';
import { registerChatExtraTab, registerChatListSource } from '@enterprise-platform/feature-chat';
import { subscribeRealtime } from '@enterprise-platform/shared-ui';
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

/** Làm mới dự phòng số chưa đọc của tab khi socket không nối được (chỉ khi tab trình duyệt đang hiện). */
const UNREAD_FALLBACK_MS = 60_000;

/**
 * Theo dõi số hội thoại khách có tin chưa đọc (huy hiệu tab "Khách hàng"): tải ngay, tải lại khi có tín hiệu `connect.staff.changed` qua socket chung của trang
 * (khách nhắn, nhân viên đọc, giao/chuyển phụ trách...; gom nhịp và lệch ngẫu nhiên vì tín hiệu tới mọi nhân viên của công ty), khi tab trình duyệt hiện lại, và
 * dự phòng mỗi 60 giây. Trước đây chỉ hỏi mỗi 60 giây và lấy tổng từ trang danh sách giới hạn 1 hội thoại (`limit=1`), nên số vừa chậm vừa sai (chỉ bằng số tin
 * của hội thoại mới nhất). Trả hàm dừng.
 */
export function watchCustomerUnread(onUnread: (count: number) => void): () => void {
  let live = true;
  let seq = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const refresh = () => {
    const mine = ++seq;
    try {
      void staffApi.unread().then((r) => { if (live && mine === seq) onUnread(Math.max(0, Number(r?.unread) || 0)); }).catch(() => undefined);
    } catch {
      /* không có phiên/mạng: bỏ qua */
    }
  };
  refresh();
  const off = subscribeRealtime((event) => {
    if (event.event !== CONNECT_STAFF_SIGNAL_EVENT) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(refresh, 400 + Math.floor(Math.random() * 900));
  });
  const visible = () => typeof document === 'undefined' || document.visibilityState === 'visible';
  const poll = setInterval(() => { if (visible()) refresh(); }, UNREAD_FALLBACK_MS);
  const onVisible = () => { if (visible()) refresh(); };
  document.addEventListener('visibilitychange', onVisible);
  return () => {
    live = false;
    off();
    clearInterval(poll);
    if (timer) clearTimeout(timer);
    document.removeEventListener('visibilitychange', onVisible);
  };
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
    if (!allowed.view) return undefined;
    return watchCustomerUnread(setUnread);
  }, [allowed.view]);
  useEffect(() => {
    if (!allowed.view) return undefined;
    return registerChatExtraTab({ key: 'customers', label: 'Khách hàng', icon: <Headset size={15} aria-hidden="true" />, unread, render: ({ meId }) => <CustomerInbox meId={meId} /> });
  }, [allowed.view, unread]);
  return null;
}
