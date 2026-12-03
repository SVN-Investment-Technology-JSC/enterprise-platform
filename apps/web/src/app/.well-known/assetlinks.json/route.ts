import { APP_LINKS_HEADERS, androidAssetLinks } from '../../../lib/app-links';

/** Android App Links. Đọc biến môi trường lúc có request để thay vân tay mà không cần build lại; vắng thì dùng danh sách trong mã. */
export const dynamic = 'force-dynamic';

export function GET() {
  return new Response(JSON.stringify(androidAssetLinks(process.env['ANDROID_APP_SHA256_FINGERPRINTS'])), {
    status: 200,
    headers: APP_LINKS_HEADERS,
  });
}
