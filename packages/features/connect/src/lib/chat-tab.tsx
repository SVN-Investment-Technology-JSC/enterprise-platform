'use client';

import { registerChatExtraTab } from '@enterprise-platform/feature-chat';
import { Headset } from 'lucide-react';
import { useEffect, useState } from 'react';
import { staffApi } from './connect-api';
import { CustomerInbox } from './staff-inbox';

const CACHE_KEY = 'connect.chat-tab.v1';
const CACHE_MS = 10 * 60_000;

/** Kết quả kiểm quyền được nhớ ngắn hạn trong phiên: không gọi API Connect ở MỌI lần mở trang của người không dùng Connect. */
async function allowed(): Promise<boolean> {
  try {
    const cached = JSON.parse(sessionStorage.getItem(CACHE_KEY) ?? 'null') as { at: number; ok: boolean } | null;
    if (cached && Date.now() - cached.at < CACHE_MS) return cached.ok;
  } catch {
    /* không có sessionStorage: hỏi lại */
  }
  let ok = false;
  try {
    const caps = await staffApi.capabilities();
    ok = Boolean(caps?.enabled && caps.canView);
  } catch {
    ok = false;
  }
  try {
    sessionStorage.setItem(CACHE_KEY, JSON.stringify({ at: Date.now(), ok }));
  } catch {
    /* bỏ qua */
  }
  return ok;
}

/**
 * Gắn tab "Khách hàng" vào khung chat nội bộ khi tenant bật Connect và nhân viên có quyền xem hộp thư khách. Khung chat chỉ nhận một tab bổ sung (`registerChatExtraTab`);
 * không có quyền hay Connect tắt thì không đăng ký gì và chat nội bộ y như cũ. Mọi lỗi đều im lặng.
 */
export function ConnectChatTabRegistrar() {
  const [ok, setOk] = useState(false);
  const [unread, setUnread] = useState(0);
  useEffect(() => {
    let live = true;
    void allowed().then((value) => live && setOk(value)).catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  useEffect(() => {
    if (!ok) return;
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
  }, [ok]);
  useEffect(() => {
    if (!ok) return undefined;
    return registerChatExtraTab({ key: 'customers', label: 'Khách hàng', icon: <Headset size={15} aria-hidden="true" />, unread, render: ({ meId }) => <CustomerInbox meId={meId} /> });
  }, [ok, unread]);
  return null;
}
