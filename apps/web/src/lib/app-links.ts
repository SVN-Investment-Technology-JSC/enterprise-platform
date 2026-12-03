/**
 * Universal Links (iOS) và App Links (Android): hai tệp xác thực để điện thoại mở thẳng app khi bấm một liên kết web của
 * hệ thống (nếu chưa cài app thì mở web như thường). Phục vụ ở `/.well-known/` (xem hai route cùng tên).
 */

export const APP_BUNDLE_ID = 'com.savina.enterprise.platform';
const APPLE_TEAM_ID = 'W689RPSPTX';

/** Đường dẫn web mở được bằng app. Đổi ở đây thì cả bản cũ (`paths`) lẫn bản mới (`components`) đổi theo. */
export const APP_LINK_PATHS = ['/modules/*', '/chat/*', '/calendar*', '/dashboard*'] as const;

export function appleAppSiteAssociation() {
  const appId = `${APPLE_TEAM_ID}.${APP_BUNDLE_ID}`;
  return {
    applinks: {
      apps: [],
      details: [
        {
          appID: appId,
          appIDs: [appId],
          paths: [...APP_LINK_PATHS],
          components: APP_LINK_PATHS.map((path) => ({ '/': path })),
        },
      ],
    },
  };
}

/** `AA:BB:...` đủ 32 byte (SHA-256), viết hoa. */
const FINGERPRINT = /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/;

/**
 * Vân tay SHA-256 chứng chỉ ký app Android, lấy từ `ANDROID_APP_SHA256_FINGERPRINTS` (cách nhau bằng dấu phẩy hoặc khoảng
 * trắng; khi dùng Play App Signing thì là vân tay "App signing key" trong Google Play Console). Mục sai định dạng bị bỏ.
 */
export function androidFingerprints(raw: string | undefined): string[] {
  return (raw ?? '')
    .split(/[\s,]+/)
    .map((entry) => entry.trim().toUpperCase())
    .filter((entry) => FINGERPRINT.test(entry));
}

/** `null` khi chưa có vân tay hợp lệ: không phát tệp rỗng/giả, route trả 404 cho tới khi cấu hình. */
export function androidAssetLinks(raw: string | undefined) {
  const fingerprints = androidFingerprints(raw);
  if (fingerprints.length === 0) return null;
  return [
    {
      relation: ['delegate_permission/common.handle_all_urls'],
      target: {
        namespace: 'android_app',
        package_name: APP_BUNDLE_ID,
        sha256_cert_fingerprints: fingerprints,
      },
    },
  ];
}

/**
 * Hai tệp phải trả 200 trực tiếp (không chuyển hướng), `application/json`, không cần đăng nhập. Cho phép bộ nhớ đệm ngắn:
 * Apple và Google tự đệm, còn đổi cấu hình thì có hiệu lực sau vài phút.
 */
export const APP_LINKS_HEADERS = {
  'content-type': 'application/json',
  'cache-control': 'public, max-age=300',
} as const;
