import { APP_LINKS_HEADERS, appleAppSiteAssociation } from '../../../lib/app-links';

/** iOS Universal Links. Tên tệp không có đuôi `.json`, nên phải đặt `content-type` ở đây. */
export const dynamic = 'force-static';

export function GET() {
  return new Response(JSON.stringify(appleAppSiteAssociation()), { status: 200, headers: APP_LINKS_HEADERS });
}
