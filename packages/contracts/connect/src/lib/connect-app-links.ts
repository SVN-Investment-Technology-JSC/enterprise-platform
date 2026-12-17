import type { ConnectAppLinks } from './connect-contracts.js';

/** App SVN ERP chính thức (cùng gói với `apps/web/src/lib/app-links.ts` và trang đăng nhập). Khách dùng app là chính nên luôn có nút tải app. */
export const CONNECT_APP_STORE_URL = 'https://apps.apple.com/app/svn-erp/id6833822060';
export const CONNECT_PLAY_STORE_URL = 'https://play.google.com/store/apps/details?id=com.savina.enterprise.platform';
export const CONNECT_ANDROID_PACKAGE = 'com.savina.enterprise.platform';

const httpsUrl = (value: string | undefined): string | null => {
  const text = value?.trim();
  return text && /^https:\/\/[^\s]+$/.test(text) ? text : null;
};

/**
 * Tên ứng dụng và liên kết cửa hàng. Mặc định là app SVN ERP chính thức; đổi được bằng CONNECT_APP_NAME, CONNECT_APP_IOS_URL, CONNECT_APP_ANDROID_URL,
 * CONNECT_ANDROID_PACKAGE (giá trị `none` tắt nút tương ứng; giá trị không phải https bị bỏ).
 */
export function appLinksFromEnv(env: NodeJS.ProcessEnv = process.env): ConnectAppLinks {
  const pick = (raw: string | undefined, fallback: string): string | null => (raw?.trim() === 'none' ? null : raw?.trim() ? httpsUrl(raw) : fallback);
  const pkg = env['CONNECT_ANDROID_PACKAGE']?.trim();
  return {
    name: env['CONNECT_APP_NAME']?.trim() || 'SVN ERP',
    iosUrl: pick(env['CONNECT_APP_IOS_URL'], CONNECT_APP_STORE_URL),
    androidUrl: pick(env['CONNECT_APP_ANDROID_URL'], CONNECT_PLAY_STORE_URL),
    androidPackage: pkg === 'none' ? null : pkg || CONNECT_ANDROID_PACKAGE,
  };
}

/** Mã app trên App Store (số sau `id`), để trang mời hiện thanh "Mở trong app" của Safari (Smart App Banner). */
export function appStoreId(iosUrl: string | null | undefined): string | null {
  return iosUrl?.match(/\/id(\d{6,})/)?.[1] ?? null;
}
