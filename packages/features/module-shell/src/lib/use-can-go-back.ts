'use client';

import { useEffect, useState } from 'react';

/** Phần Navigation API ta dùng (Chromium); trình duyệt khác không có thì dùng `history.length`. */
interface NavigationLike {
  readonly canGoBack?: boolean;
  readonly currentEntry?: { readonly index: number } | null;
  entries?: () => ReadonlyArray<{ readonly url: string | null }>;
  addEventListener: (type: 'currententrychange', listener: () => void) => void;
  removeEventListener: (type: 'currententrychange', listener: () => void) => void;
}

/** Trang đăng nhập (gốc `/`): quay lại đó khi đang đăng nhập chỉ bị đẩy về trang chủ, nên không coi là "trang trước". */
const LOGIN_PATH = '/';

/** Có trang trước trong cùng hệ thống để quay lại không (không tính trang ngoài, tab mới mở và trang đăng nhập). */
export function canGoBackNow(): boolean {
  if (typeof window === 'undefined') return false;
  const navigation = (window as unknown as { navigation?: NavigationLike }).navigation;
  if (navigation && typeof navigation.canGoBack === 'boolean') {
    if (!navigation.canGoBack) return false;
    const index = navigation.currentEntry?.index ?? -1;
    const previous = index > 0 ? navigation.entries?.()[index - 1]?.url : undefined;
    if (previous) {
      try {
        const url = new URL(previous);
        if (url.origin === window.location.origin && url.pathname === LOGIN_PATH) return false;
      } catch {
        /* URL không đọc được: coi như quay lại được */
      }
    }
    return true;
  }
  return window.history.length > 1;
}

/**
 * Nút "Quay lại trang trước": đúng trang người dùng vừa đứng (kể cả sang module khác hay đổi mục trong module), không phải Trang chủ.
 * Trạng thái đọc sau khi mount để server và client render giống nhau.
 */
export function useCanGoBack(): boolean {
  const [can, setCan] = useState(false);
  useEffect(() => {
    const update = () => setCan(canGoBackNow());
    update();
    const navigation = (window as unknown as { navigation?: NavigationLike }).navigation;
    navigation?.addEventListener('currententrychange', update);
    window.addEventListener('popstate', update);
    window.addEventListener('hashchange', update);
    return () => {
      navigation?.removeEventListener('currententrychange', update);
      window.removeEventListener('popstate', update);
      window.removeEventListener('hashchange', update);
    };
  }, []);
  return can;
}

/** Về trang trước; không còn trang trước thì về `fallbackHref`. */
export function goBack(fallbackHref: string): void {
  if (canGoBackNow()) window.history.back();
  else window.location.assign(fallbackHref);
}
