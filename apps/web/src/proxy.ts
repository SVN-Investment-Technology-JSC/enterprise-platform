import { NextResponse, type NextRequest } from 'next/server';

const DESKTOP_ASSISTANT_PATH = '/account/desktop-assistant';

const MEETING_GUEST_PATH = /^\/meet\/[A-Za-z0-9-]{6,40}\/?$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `/meet/<mã>?org=<uuid>`: link họp dành cho khách. */
export function isGuestMeetingLink(pathname: string, search: URLSearchParams): boolean {
  return MEETING_GUEST_PATH.test(pathname) && UUID.test(search.get('org') ?? '');
}

/** Host cổng khách (ERP Connect), cấu hình bằng CONNECT_PORTAL_HOST (vd. connect.svndts.com); không đặt thì cổng khách tắt hoàn toàn. */
function portalHost(): string | undefined {
  const value = process.env.CONNECT_PORTAL_HOST?.trim().toLowerCase();
  return value || undefined;
}

export function requestHost(request: NextRequest): string {
  return (request.headers.get('x-forwarded-host') ?? request.headers.get('host') ?? '').split(',')[0].trim().toLowerCase().replace(/:\d+$/, '');
}

/** Đường dẫn tĩnh/API mà host cổng khách được phép phục vụ nguyên trạng (còn lại đều viết lại vào `/connect-portal`); `stickers/` là ảnh động nhãn dán của khung chat. */
const PORTAL_PASSTHROUGH = /^\/(_next\/|api\/connect\/|realtime\/|favicon\.ico$|apple-touch-icon\.png$|brand-icon-(192|512)\.png$|connect-(sw\.js|offline\.html)$|brand-logo\.(svg|jpg)$|fonts\/|stickers\/)/;

/** Tiêu đề bảo mật của cổng khách: CSP chặt (nội dung khách gửi là chữ thuần), không cho nhúng khung, không lộ Referer. */
export function portalSecurityHeaders(production = process.env.NODE_ENV === 'production'): Record<string, string> {
  // Cloudflare Turnstile (chống lạm dụng nút "Bắt đầu"): chỉ cho tải script và khung của đúng dịch vụ này.
  const turnstile = 'https://challenges.cloudflare.com';
  const script = production ? `script-src 'self' 'unsafe-inline' ${turnstile}` : `script-src 'self' 'unsafe-inline' 'unsafe-eval' ${turnstile}`;
  return {
    'Content-Security-Policy': `default-src 'self'; ${script}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data:; connect-src 'self' ws: wss: https:; frame-src ${turnstile}; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'`,
    'X-Frame-Options': 'DENY',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'no-store',
  };
}

/**
 * Tách host: trên host khách CHỈ phục vụ giao diện khách (`/connect-portal/*`) và `/api/connect/*`, `/realtime/*`; mọi đường dẫn ERP (`/dashboard`, `/platform`, `/api/platform`...)
 * trả 404 và không bao giờ tới giao diện ERP. Trên host ERP, `/connect-portal/*` trả 404. Cookie phiên khách không đặt `Domain` nên chỉ thuộc host khách.
 */
function hostIsolation(request: NextRequest): NextResponse | undefined {
  const pathname = request.nextUrl.pathname;
  const portal = portalHost();
  const onPortal = portal !== undefined && requestHost(request) === portal;
  if (!onPortal) {
    return pathname === '/connect-portal' || pathname.startsWith('/connect-portal/') ? new NextResponse('Not Found', { status: 404 }) : undefined;
  }
  if (pathname === '/connect-portal' || pathname.startsWith('/connect-portal/')) return new NextResponse('Not Found', { status: 404, headers: portalSecurityHeaders() });
  if (pathname.startsWith('/api/') && !pathname.startsWith('/api/connect/')) return new NextResponse('Not Found', { status: 404, headers: portalSecurityHeaders() });
  if (PORTAL_PASSTHROUGH.test(pathname)) return NextResponse.next();
  const url = request.nextUrl.clone();
  url.pathname = pathname === '/manifest.webmanifest' ? '/connect-portal/manifest.webmanifest' : `/connect-portal${pathname === '/' ? '' : pathname}`;
  const response = NextResponse.rewrite(url);
  for (const [key, value] of Object.entries(portalSecurityHeaders())) response.headers.set(key, value);
  return response;
}

export function proxy(request: NextRequest) {
  const isolated = hostIsolation(request);
  if (isolated) return isolated;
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
  // Chạy cho mọi đường dẫn (trừ tệp tĩnh của Next) để tách host cổng khách; phần còn lại của proxy chỉ tác động tới các đường dẫn ERP như trước.
  matcher: ['/((?!_next/static|_next/image).*)'],
};
