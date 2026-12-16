import type { ConnectAppLinks } from './connect-contracts.js';

const httpsUrl = (value: string | undefined): string | null => {
  const text = value?.trim();
  return text && /^https:\/\/[^\s]+$/.test(text) ? text : null;
};

/** Tên ứng dụng và liên kết cửa hàng từ cấu hình (CONNECT_APP_NAME, CONNECT_APP_IOS_URL, CONNECT_APP_ANDROID_URL); thiếu thì không hiện nút tương ứng. */
export function appLinksFromEnv(env: NodeJS.ProcessEnv = process.env): ConnectAppLinks {
  return { name: env['CONNECT_APP_NAME']?.trim() || 'SVN ERP', iosUrl: httpsUrl(env['CONNECT_APP_IOS_URL']), androidUrl: httpsUrl(env['CONNECT_APP_ANDROID_URL']) };
}

const list = (value: string | undefined): string[] => (value ?? '').split(',').map((x) => x.trim()).filter(Boolean);

/** Nội dung `/.well-known/assetlinks.json` (Android App Links). Chưa cấu hình chữ ký thì mảng rỗng (hợp lệ, link vẫn mở bằng trình duyệt). */
export function assetLinksFromEnv(env: NodeJS.ProcessEnv = process.env): unknown[] {
  const fingerprints = list(env['CONNECT_ANDROID_SHA256']);
  const pkg = env['CONNECT_ANDROID_PACKAGE']?.trim();
  if (!pkg || fingerprints.length === 0) return [];
  return [{ relation: ['delegate_permission/common.handle_all_urls'], target: { namespace: 'android_app', package_name: pkg, sha256_cert_fingerprints: fingerprints } }];
}

/** Nội dung `/.well-known/apple-app-site-association` (Universal Links). `CONNECT_IOS_APP_IDS` = các `TEAMID.bundleid`, cách nhau dấu phẩy. */
export function appleSiteAssociationFromEnv(env: NodeJS.ProcessEnv = process.env): unknown {
  const appIDs = list(env['CONNECT_IOS_APP_IDS']);
  if (appIDs.length === 0) return { applinks: { details: [] } };
  return { applinks: { details: [{ appIDs, components: [{ '/': '/*/moi/*' }, { '/': '/*/chung/*' }, { '/': '/*/nhom/*' }, { '/': '/ghep/*' }] }] } };
}
