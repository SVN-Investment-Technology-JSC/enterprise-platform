'use client';

import { useEffect, useRef, useState } from 'react';
import { classifyLink, getDesktopHost, postToHost, useDesktopLinkGuard, useDesktopSessionExpired, type DesktopHost, type LinkAction } from './desktop-bridge';

/**
 * Trang phân hệ mở NHÚNG trong khung xử lý của trợ lý máy tính (hợp đồng `docs/desktop-assistant.md` mục 6): thông báo nào cũng mở đúng
 * trang của web (duyệt đơn HRM, phiếu Tài chính, công văn, phiếu kho, lịch...) nhưng không có thanh bên, nút chat nổi, lời mời cài trợ lý.
 *
 * App (WebView2 của khung xử lý) gắn `data-ep-desktop="1"` lên `<html>` bằng script khởi tạo TRƯỚC khi trang chạy, nên khung trang ẩn ngay
 * từ lần vẽ đầu (CSS), không nháy thanh bên; JS chỉ xác nhận thêm là có `window.chrome.webview`. Mở bằng trình duyệt thường thì không có
 * dấu này: trang như cũ.
 */
export const DESKTOP_EMBED_ATTRIBUTE = 'data-ep-desktop';

/** Đường dẫn (không tính truy vấn) của các trang vẽ được ở chế độ nhúng: mọi app phân hệ và vài trang của core có khung sáng (Lịch, Báo cáo, Mail, Khách hàng, Ứng dụng). */
const EMBEDDABLE_PAGE = /^\/(?:modules\/[a-z][a-z0-9-]*(?:\/|$)|calendar(?:\/|$)|mail(?:\/|$)|customers(?:\/|$)|reports(?:\/|$)|applications(?:\/|$))/;

/** Trang có thể đi tới NGAY trong khung xử lý (điều hướng thường của trang, không nhờ app). */
export function isEmbeddablePage(pathname: string): boolean {
  return EMBEDDABLE_PAGE.test(pathname);
}

/** Trang đang ở chế độ nhúng của trợ lý: có dấu của app trên `<html>` VÀ có cầu nối WebView2. */
export function isDesktopEmbed(win: Window | undefined = typeof window === 'undefined' ? undefined : window): boolean {
  if (!win) return false;
  return win.document?.documentElement?.getAttribute(DESKTOP_EMBED_ATTRIBUTE) === '1' && !!getDesktopHost(win);
}

/**
 * Liên kết người dùng bấm trong trang phân hệ nhúng: trang phân hệ/lịch cùng gốc (kể cả `#...` của chính trang) ở lại khung để Next tự
 * chuyển trang (Link) hoặc WebView điều hướng (app cho phép); liên kết chat và trang ERP khác nhờ app (app mở đúng tab chat, trang xử lý
 * khác, hoặc trình duyệt); tệp `/api` để WebView tải.
 */
export function classifyEmbedLink(href: string, origin: string): LinkAction {
  const raw = href.trim();
  if (!raw || raw.startsWith('#')) return { kind: 'ignore' };
  let url: URL;
  try {
    url = new URL(raw, `${origin}/`);
  } catch {
    return { kind: 'ignore' };
  }
  if (url.origin === origin && isEmbeddablePage(url.pathname)) return { kind: 'ignore' };
  return classifyLink(raw, origin);
}

/**
 * Bật chế độ nhúng cho khung trang: trả `true` khi đang trong khung xử lý của trợ lý (sau khi gắn kết; lần vẽ phía máy chủ luôn `false`).
 * Khi bật: chặn liên kết theo `classifyEmbedLink`, gửi `ready` một lần, báo `session-expired` khi phiên hết.
 */
export function useDesktopEmbed(): boolean {
  const [host, setHost] = useState<DesktopHost | null>(null);
  const readySent = useRef(false);
  useEffect(() => {
    if (isDesktopEmbed()) setHost(getDesktopHost() ?? null);
  }, []);
  useDesktopLinkGuard(host, undefined, classifyEmbedLink);
  useDesktopSessionExpired(host, () => postToHost(host ?? undefined, { type: 'session-expired' }));
  useEffect(() => {
    if (!host || readySent.current) return;
    readySent.current = true;
    postToHost(host, { type: 'ready' });
  }, [host]);
  return host !== null;
}
