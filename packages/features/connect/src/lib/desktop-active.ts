'use client';

import { getDesktopHost, isDesktopEmbed, postToHost } from '@enterprise-platform/shared-ui';
import { useEffect, useRef, useState } from 'react';

/**
 * Khu "Khách hàng" của trợ lý máy tính (trang `/customers` nhúng, `docs/desktop-assistant.md` mục Khu Khách hàng): báo app hội thoại khách đang mở
 * (`{type:'active', tab:'internal', conversation, visible}`, cùng dạng tin của trang chat) để app không bật toast trùng cho tin của chính khách đang xem,
 * và khi nạp lại khu thì mở lại đúng hội thoại. Chỉ bật khi `enabled` (trang `/customers`; màn này nằm trong khung chat thì trang chat đã tự báo) VÀ
 * đang trong WebView của trợ lý; trình duyệt thường không làm gì.
 */
export function useDesktopActiveConversation(enabled: boolean, conversationId: string | undefined): void {
  const [visible, setVisible] = useState(true);
  const last = useRef<string | null>(null);
  useEffect(() => {
    if (!enabled || typeof document === 'undefined') return undefined;
    const update = () => setVisible(document.visibilityState === 'visible');
    update();
    document.addEventListener('visibilitychange', update);
    return () => document.removeEventListener('visibilitychange', update);
  }, [enabled]);
  useEffect(() => {
    if (!enabled || !isDesktopEmbed()) return;
    const message = { type: 'active' as const, tab: 'internal' as const, ...(conversationId ? { conversation: conversationId } : {}), visible };
    const key = JSON.stringify(message);
    if (key === last.current) return;
    last.current = key;
    postToHost(getDesktopHost(), message);
  }, [conversationId, enabled, visible]);
}
