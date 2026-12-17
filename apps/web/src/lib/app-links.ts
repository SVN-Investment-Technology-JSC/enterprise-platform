/**
 * Universal Links (iOS) và App Links (Android): hai tệp xác thực để điện thoại mở thẳng app khi bấm một liên kết web của
 * hệ thống (nếu chưa cài app thì mở web như thường). Phục vụ ở `/.well-known/` (xem hai route cùng tên).
 */

export const APP_BUNDLE_ID = 'com.savina.enterprise.platform';
const APPLE_TEAM_ID = 'W689RPSPTX';

/** Đường dẫn web mở được bằng app. Đổi ở đây thì cả bản cũ (`paths`) lẫn bản mới (`components`) đổi theo. */
export const APP_LINK_PATHS = ['/modules/*', '/chat/*', '/calendar*', '/mail*', '/dashboard*', '/meet/*'] as const;

/** iOS: KHÔNG mở app cho link họp của khách (có tham số `org`). Luật loại trừ phải đứng trước luật `/meet/*`. */
export const GUEST_MEETING_EXCLUDE = { '/': '/meet/*', '?': { org: '?*' }, exclude: true, comment: 'Link khách vào họp: mở trên trình duyệt' } as const;

export function appleAppSiteAssociation() {
  const appId = `${APPLE_TEAM_ID}.${APP_BUNDLE_ID}`;
  return {
    applinks: {
      apps: [],
      details: [
        {
          appID: appId,
          appIDs: [appId],
          // Link KHÁCH (`/meet/<mã>?org=...`) mở trên trình duyệt kể cả máy có cài app: khách họp ngay không cần đăng nhập. Bản `paths` cũ (iOS 12)
          // không lọc được theo tham số nên chỉ có ở `components`.
          paths: [...APP_LINK_PATHS],
          components: [GUEST_MEETING_EXCLUDE, ...APP_LINK_PATHS.map((path) => ({ '/': path }))],
        },
      ],
    },
  };
}

/** Universal Links của host cổng khách (SVN Connect): cùng app, chỉ các đường dẫn mời khách và ghép thiết bị. */
export function connectAppSiteAssociation() {
  const appId = `${APPLE_TEAM_ID}.${APP_BUNDLE_ID}`;
  const paths = ['/*/moi/*', '/*/chung/*', '/*/nhom/*', '/ghep/*'];
  return { applinks: { apps: [], details: [{ appID: appId, appIDs: [appId], paths, components: paths.map((path) => ({ '/': path })) }] } };
}

/** `AA:BB:...` đủ 32 byte (SHA-256), viết hoa. */
const FINGERPRINT = /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/;

/**
 * Vân tay SHA-256 các chứng chỉ ký app Android do đội mobile cung cấp (Google Play App Signing): khoá ký cổ điển, khoá hậu
 * lượng tử, khoá cũ và khoá upload. Vân tay là dữ liệu công khai (ai cũng đọc được `assetlinks.json`) nên để thẳng trong mã;
 * đổi khoá thì sửa ở đây, hoặc đặt `ANDROID_APP_SHA256_FINGERPRINTS` để thay mà không cần build lại.
 */
export const ANDROID_APP_SHA256_FINGERPRINTS: readonly string[] = [
  '62:E9:87:12:F5:A8:56:12:2A:9A:40:82:C4:AC:A3:34:DB:32:96:5E:23:5A:3A:2F:3C:C2:8B:FA:0D:28:72:12',
  '0B:B5:A0:A4:68:72:A2:89:D0:12:62:3D:7C:96:E6:6C:BF:99:C2:3A:89:BD:5D:F2:A8:35:41:1E:C1:F5:A7:22',
  'DD:F7:F2:F9:87:FB:05:87:07:88:35:1F:E2:C7:C3:B3:D6:25:28:7D:12:C1:6C:B0:F2:27:61:36:40:0D:D5:55',
  'CC:B1:67:F2:2D:B0:95:85:4D:D0:E5:48:00:F9:C0:FD:16:16:6D:92:96:23:4A:91:DA:AA:86:B4:4B:6E:7D:25',
];

/**
 * Vân tay đọc từ biến môi trường (cách nhau bằng dấu phẩy hoặc khoảng trắng). Mục sai định dạng bị bỏ.
 */
export function androidFingerprints(raw: string | undefined): string[] {
  return (raw ?? '')
    .split(/[\s,]+/)
    .map((entry) => entry.trim().toUpperCase())
    .filter((entry) => FINGERPRINT.test(entry));
}

/** Biến môi trường có vân tay hợp lệ thì dùng nó (thay toàn bộ), không thì dùng danh sách trong mã. */
export function androidAssetLinks(raw: string | undefined) {
  const configured = androidFingerprints(raw);
  const fingerprints = configured.length > 0 ? configured : [...ANDROID_APP_SHA256_FINGERPRINTS];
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
 * App Links của host CỔNG KHÁCH (connect.svndts.com): vân tay lấy từ `CONNECT_ANDROID_SHA256` (nhiều giá trị cách dấu phẩy; nhận dạng `AA:BB:...` hoặc 64 ký tự
 * hex liền). Trống (hoặc không giá trị nào hợp lệ) thì trả `[]`: Android không mở app từ link mời, khách vẫn dùng trang mời trên trình duyệt như thường.
 */
export function connectAssetLinks(raw: string | undefined) {
  const fingerprints = (raw ?? '')
    .split(/[\s,]+/)
    .map((entry) => entry.trim().toUpperCase())
    .map((entry) => (/^[0-9A-F]{64}$/.test(entry) ? (entry.match(/.{2}/g) ?? []).join(':') : entry))
    .filter((entry) => FINGERPRINT.test(entry));
  if (fingerprints.length === 0) return [];
  return [
    {
      relation: ['delegate_permission/common.handle_all_urls'],
      target: { namespace: 'android_app', package_name: APP_BUNDLE_ID, sha256_cert_fingerprints: [...new Set(fingerprints)] },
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
