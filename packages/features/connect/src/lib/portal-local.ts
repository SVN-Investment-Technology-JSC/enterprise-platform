import type { ConnectPortalInfo } from '@enterprise-platform/contracts-connect';

/** Loại máy của khách: chọn nút cửa hàng và cách mở app. */
export function deviceKind(ua: string): 'android' | 'ios' | 'desktop' {
  if (/Android/i.test(ua)) return 'android';
  if (/iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && /Mobile/i.test(ua))) return 'ios';
  return 'desktop';
}

/**
 * Liên kết "Mở app" đúng lời mời: Android dùng `intent://` có gói app (chưa cài thì về CH Play), iOS dùng chính đường dẫn https (Universal Link; Safari còn có
 * thanh "Mở trong app" của trang). Máy tính: không có.
 */
export function openAppHref(device: 'android' | 'ios' | 'desktop', href: string, app: ConnectPortalInfo['app']): string | null {
  if (!href) return null;
  if (device === 'android' && app.androidPackage) {
    const fallback = app.androidUrl ? `S.browser_fallback_url=${encodeURIComponent(app.androidUrl)};` : '';
    return `intent://${href.replace(/^https?:\/\//, '')}#Intent;scheme=https;package=${app.androidPackage};${fallback}end`;
  }
  if (device === 'ios') return href;
  return null;
}

const WALLET_KEY = 'connect.tenants';

/** "Ví" cục bộ chỉ nhớ TÊN doanh nghiệp đã vào trên máy này để gợi ý (không chứa thẻ/bí mật). */
export function rememberTenant(code: string, name: string): void {
  try {
    const list = JSON.parse(localStorage.getItem(WALLET_KEY) ?? '[]') as Array<{ code: string; name: string }>;
    localStorage.setItem(WALLET_KEY, JSON.stringify([{ code, name }, ...list.filter((x) => x.code !== code)].slice(0, 12)));
  } catch {
    /* trình duyệt chặn lưu trữ: bỏ qua */
  }
}

export function recalledTenants(): Array<{ code: string; name: string }> {
  try {
    return JSON.parse(localStorage.getItem(WALLET_KEY) ?? '[]') as Array<{ code: string; name: string }>;
  } catch {
    return [];
  }
}
