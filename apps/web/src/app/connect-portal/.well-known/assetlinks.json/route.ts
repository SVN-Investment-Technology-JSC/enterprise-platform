import { APP_LINKS_HEADERS, androidAssetLinks } from '../../../../lib/app-links';

export const dynamic = 'force-dynamic';

/** Android App Links của host cổng khách: cùng ứng dụng và vân tay chứng chỉ với host ERP (`lib/app-links`). */
export function GET() {
  return new Response(JSON.stringify(androidAssetLinks(process.env['ANDROID_APP_SHA256_FINGERPRINTS'])), { status: 200, headers: APP_LINKS_HEADERS });
}
