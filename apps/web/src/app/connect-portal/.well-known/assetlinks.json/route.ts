import { APP_LINKS_HEADERS, connectAssetLinks } from '../../../../lib/app-links';

export const dynamic = 'force-dynamic';

/**
 * Android App Links của host cổng khách (`https://connect.svndts.com/.well-known/assetlinks.json`, qua tách host ở `proxy.ts`): gói `com.savina.enterprise.platform`,
 * vân tay từ `CONNECT_ANDROID_SHA256` (cách dấu phẩy); trống thì `[]`. Trả 200 trực tiếp, `application/json`, không chuyển hướng.
 */
export function GET() {
  return new Response(JSON.stringify(connectAssetLinks(process.env['CONNECT_ANDROID_SHA256'])), { status: 200, headers: APP_LINKS_HEADERS });
}
