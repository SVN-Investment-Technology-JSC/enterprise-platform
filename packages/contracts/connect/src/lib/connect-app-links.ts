import type { ConnectAppLinks } from './connect-contracts.js';

const httpsUrl = (value: string | undefined): string | null => {
  const text = value?.trim();
  return text && /^https:\/\/[^\s]+$/.test(text) ? text : null;
};

/** Tên ứng dụng và liên kết cửa hàng từ cấu hình (CONNECT_APP_NAME, CONNECT_APP_IOS_URL, CONNECT_APP_ANDROID_URL); thiếu thì không hiện nút tương ứng. */
export function appLinksFromEnv(env: NodeJS.ProcessEnv = process.env): ConnectAppLinks {
  return { name: env['CONNECT_APP_NAME']?.trim() || 'SVN ERP', iosUrl: httpsUrl(env['CONNECT_APP_IOS_URL']), androidUrl: httpsUrl(env['CONNECT_APP_ANDROID_URL']), androidPackage: env['CONNECT_ANDROID_PACKAGE']?.trim() || null };
}
