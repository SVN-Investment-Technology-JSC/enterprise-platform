import { APP_LINKS_HEADERS, androidAssetLinks } from '../../../lib/app-links';

/** Android App Links. Đọc vân tay lúc có request (không dựng sẵn lúc build) để đặt biến môi trường là có hiệu lực sau khi khởi động lại. */
export const dynamic = 'force-dynamic';

export function GET() {
  const links = androidAssetLinks(process.env['ANDROID_APP_SHA256_FINGERPRINTS']);
  if (!links) return new Response('Chưa cấu hình vân tay SHA-256 của app Android.', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
  return new Response(JSON.stringify(links), { status: 200, headers: APP_LINKS_HEADERS });
}
