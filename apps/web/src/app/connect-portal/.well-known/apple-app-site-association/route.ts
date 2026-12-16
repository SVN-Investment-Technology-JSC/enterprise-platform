import { APP_LINKS_HEADERS, connectAppSiteAssociation } from '../../../../lib/app-links';

export const dynamic = 'force-static';

/** iOS Universal Links của host cổng khách: chỉ link mời (`/<mã-dn>/moi|chung|nhom/<mã>`) và ghép thiết bị. */
export function GET() {
  return new Response(JSON.stringify(connectAppSiteAssociation()), { status: 200, headers: APP_LINKS_HEADERS });
}
