import { NextResponse, type NextRequest } from 'next/server';

const DESKTOP_ASSISTANT_PATH = '/account/desktop-assistant';

export function proxy(request: NextRequest) {
  const pathname = request.nextUrl.pathname;
  const protectedPlatformRoute = pathname === '/platform' || pathname.startsWith('/platform/');
  const protectedTenantRoute = ['/dashboard', '/organization', '/applications', '/users', '/authorization', '/account', '/roles']
    .some((route) => pathname === route || pathname.startsWith(`${route}/`));
  if (!request.cookies.has('ep_access')) {
    if (protectedPlatformRoute) return NextResponse.redirect(new URL('/login/admin', request.url));
    if (protectedTenantRoute) {
      const login = new URL('/login', request.url);
      // Trợ lý máy tính mở trang liên kết (kèm mã) khi người dùng chưa đăng nhập: nhớ đường dẫn để đăng nhập xong quay lại đúng trang.
      if (pathname === DESKTOP_ASSISTANT_PATH) login.searchParams.set('next', `${pathname}${request.nextUrl.search}`);
      return NextResponse.redirect(login);
    }
  }
  return NextResponse.next();
}

export const config = {
  matcher: ['/platform', '/platform/:path*', '/dashboard/:path*', '/organization/:path*', '/applications/:path*', '/users/:path*', '/authorization/:path*', '/account/:path*', '/roles/:path*'],
};
