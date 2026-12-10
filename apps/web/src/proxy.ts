import { NextResponse, type NextRequest } from 'next/server';

const DESKTOP_ASSISTANT_PATH = '/account/desktop-assistant';

const MEETING_GUEST_PATH = /^\/meet\/[A-Za-z0-9-]{6,40}\/?$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `/meet/<mã>?org=<uuid>`: link họp dành cho khách. */
export function isGuestMeetingLink(pathname: string, search: URLSearchParams): boolean {
  return MEETING_GUEST_PATH.test(pathname) && UUID.test(search.get('org') ?? '');
}

export function proxy(request: NextRequest) {
  const pathname = request.nextUrl.pathname;
  const protectedPlatformRoute = pathname === '/platform' || pathname.startsWith('/platform/');
  const protectedTenantRoute = ['/dashboard', '/organization', '/applications', '/users', '/authorization', '/account', '/roles', '/desktop', '/call', '/meet']
    .some((route) => pathname === route || pathname.startsWith(`${route}/`));
  // Trang của trợ lý máy tính ở app này: `/desktop/chat` (mục 5a). Trang xử lý hồ sơ (mục 5f) thuộc app module Quy trình.
  // Cửa sổ cuộc gọi riêng (`/call`) và trang họp bằng link (`/meet/<mã>`): như trang của trợ lý, đăng nhập xong quay lại đúng cuộc gọi / cuộc họp.
  const desktopRoute = pathname === '/desktop' || pathname.startsWith('/desktop/') || pathname === '/call' || pathname === '/meet' || pathname.startsWith('/meet/');
  // Cửa sổ trợ lý mở lại sau thời gian dài: access token (cookie ngắn hạn) đã hết nhưng còn refresh token thì cho vào để trang tự làm
  // mới phiên, không đẩy sang trang đăng nhập bên trong cửa sổ của app. Không đổi gì về token hay cách làm mới phiên.
  if (desktopRoute && !request.cookies.has('ep_access') && request.cookies.has('ep_refresh')) return NextResponse.next();
  // Link họp cho KHÁCH (`/meet/<mã>?org=<id công ty>`): người ngoài không có tài khoản vào họp ngay trên trình duyệt (máy tính hay điện thoại),
  // không bị đẩy sang trang đăng nhập (trang đăng nhập trên điện thoại còn mời mở app). Trang tự kiểm cuộc họp có cho khách không.
  if (isGuestMeetingLink(pathname, request.nextUrl.searchParams)) return NextResponse.next();
  if (!request.cookies.has('ep_access')) {
    if (protectedPlatformRoute) return NextResponse.redirect(new URL('/login/admin', request.url));
    if (protectedTenantRoute) {
      const login = new URL('/login', request.url);
      // Trợ lý máy tính mở trang liên kết (kèm mã) khi người dùng chưa đăng nhập: nhớ đường dẫn để đăng nhập xong quay lại đúng trang.
      if (pathname === DESKTOP_ASSISTANT_PATH || desktopRoute) login.searchParams.set('next', `${pathname}${request.nextUrl.search}`);
      return NextResponse.redirect(login);
    }
  }
  return NextResponse.next();
}

export const config = {
  matcher: ['/platform', '/platform/:path*', '/desktop/:path*', '/call', '/meet/:path*', '/dashboard/:path*', '/organization/:path*', '/applications/:path*', '/users/:path*', '/authorization/:path*', '/account/:path*', '/roles/:path*'],
};
