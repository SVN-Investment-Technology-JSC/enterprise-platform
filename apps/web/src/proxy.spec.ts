/** @jest-environment node */
import { NextRequest } from 'next/server';
import { proxy } from './proxy';

function run(path: string, cookie?: string) {
  const request = new NextRequest(`http://localhost${path}`, cookie ? { headers: { cookie } } : undefined);
  return proxy(request);
}

describe('proxy route guard', () => {
  it.each(['/platform', '/platform/brand-studio', '/platform/plans', '/platform/tenants/abc'])(
    'chuyển %s về trang đăng nhập admin khi không có phiên',
    (path) => {
      const response = run(path);
      expect(response.headers.get('location')).toBe('http://localhost/login/admin');
    },
  );

  it.each(['/dashboard', '/roles', '/users/1'])('chuyển %s về trang đăng nhập khi không có phiên', (path) => {
    expect(run(path).headers.get('location')).toBe('http://localhost/login');
  });

  it('trang liên kết trợ lý máy tính: chưa đăng nhập thì nhớ đường dẫn (kèm mã) để quay lại sau khi đăng nhập', () => {
    const location = run('/account/desktop-assistant?code=ABCD-2345').headers.get('location');
    expect(new URL(location as string).pathname).toBe('/login');
    expect(new URL(location as string).searchParams.get('next')).toBe('/account/desktop-assistant?code=ABCD-2345');
    // Các trang khác không nhớ đường dẫn.
    expect(run('/account').headers.get('location')).toBe('http://localhost/login');
  });

  it('trang chat của trợ lý máy tính (/desktop/chat): chưa đăng nhập thì về /login nhớ đúng đường dẫn', () => {
    const chat = new URL(run('/desktop/chat?tab=work&embed=1').headers.get('location') as string);
    expect(chat.pathname).toBe('/login');
    expect(chat.searchParams.get('next')).toBe('/desktop/chat?tab=work&embed=1');
  });

  it('trang của trợ lý: access token hết nhưng còn refresh token thì cho vào để trang tự làm mới phiên', () => {
    expect(run('/desktop/chat?embed=1', 'ep_refresh=r').headers.get('location')).toBeNull();
    // Các trang khác giữ nguyên hành vi cũ.
    expect(run('/dashboard', 'ep_refresh=r').headers.get('location')).toBe('http://localhost/login');
  });

  it('cửa sổ cuộc gọi (/call): chưa đăng nhập thì về /login nhớ đúng cuộc gọi; còn refresh token thì cho vào', () => {
    const call = new URL(run('/call?accept=11111111-2222-4333-8444-555555555555').headers.get('location') as string);
    expect(call.pathname).toBe('/login');
    expect(call.searchParams.get('next')).toBe('/call?accept=11111111-2222-4333-8444-555555555555');
    expect(run('/call?start=x', 'ep_refresh=r').headers.get('location')).toBeNull();
  });

  it('link họp cho KHÁCH (/meet/<mã>?org=<uuid>): không có phiên vẫn vào thẳng trang (không bị đẩy sang đăng nhập / mời mở app)', () => {
    const org = 'cccccccc-0000-4000-8000-000000000001';
    expect(run(`/meet/k3m9x2tq7d4h?org=${org}`).headers.get('location')).toBeNull();
    // org sai dạng hoặc thiếu: như link thường (về đăng nhập).
    expect(new URL(run('/meet/k3m9x2tq7d4h?org=abc').headers.get('location') as string).pathname).toBe('/login');
    expect(new URL(run(`/meet/k3m9x2tq7d4h/x?org=${org}`).headers.get('location') as string).pathname).toBe('/login');
    // Chỉ trang họp: tham số org ở trang khác không mở khoá gì.
    expect(run(`/dashboard?org=${org}`).headers.get('location')).toBe('http://localhost/login');
  });

  it('trang họp bằng link (/meet/<mã>): chưa đăng nhập thì về /login nhớ đúng link; còn refresh token hoặc có phiên thì cho vào', () => {
    const meet = new URL(run('/meet/k7m2x9qp4t').headers.get('location') as string);
    expect(meet.pathname).toBe('/login');
    expect(meet.searchParams.get('next')).toBe('/meet/k7m2x9qp4t');
    expect(run('/meet/k7m2x9qp4t', 'ep_refresh=r').headers.get('location')).toBeNull();
    expect(run('/meet/k7m2x9qp4t', 'ep_access=token').headers.get('location')).toBeNull();
  });

  it('cho qua khi có cookie phiên', () => {
    expect(run('/platform/brand-studio', 'ep_access=token').headers.get('location')).toBeNull();
  });

  it.each(['/privacy', '/terms'])('trang pháp lý công khai %s: vào thẳng, KHÔNG cần đăng nhập (không chuyển về /login)', (path) => {
    const response = run(path);
    expect(response.headers.get('location')).toBeNull();
    expect(response.headers.get('x-middleware-next')).toBe('1');
  });
});

describe('ERP Connect: tách host cổng khách và host ERP', () => {
  const PORTAL = 'connect.svndts.com';
  const at = (path: string, host: string, headers: Record<string, string> = {}) => proxy(new NextRequest(`https://${host}${path}`, { headers: { host, ...headers } }));
  const original = process.env.CONNECT_PORTAL_HOST;
  beforeEach(() => {
    process.env.CONNECT_PORTAL_HOST = PORTAL;
  });
  afterAll(() => {
    if (original === undefined) delete process.env.CONNECT_PORTAL_HOST;
    else process.env.CONNECT_PORTAL_HOST = original;
  });

  it('host khách: chỉ giao diện khách; đường dẫn ERP KHÔNG bao giờ tới trang ERP (viết lại vào cổng khách hoặc 404)', () => {
    const home = at('/', PORTAL);
    expect(home.headers.get('x-middleware-rewrite')).toContain('/connect-portal');
    const invite = at('/cty-a/moi/ma-moi', PORTAL);
    expect(new URL(invite.headers.get('x-middleware-rewrite') as string).pathname).toBe('/connect-portal/cty-a/moi/ma-moi');
    for (const erp of ['/dashboard', '/platform', '/platform/mail', '/login', '/users/1', '/modules/hrm']) {
      const response = at(erp, PORTAL);
      expect(new URL(response.headers.get('x-middleware-rewrite') as string).pathname.startsWith('/connect-portal/')).toBe(true);
      expect(response.headers.get('location')).toBeNull();
    }
    for (const api of ['/api/platform/v1/chat/conversations', '/api/auth/v1/login', '/api/hrm/v1/x', '/api/crm']) expect(at(api, PORTAL).status).toBe(404);
    expect(at('/api/connect/v1/me', PORTAL).headers.get('x-middleware-next')).toBe('1');
    expect(at('/realtime/socket.io/', PORTAL).headers.get('x-middleware-next')).toBe('1');
    expect(at('/connect-portal/cty-a', PORTAL).status).toBe(404);
    // Link chung, service worker, trang ngoại tuyến và App Links/Universal Links của cổng khách.
    expect(new URL(at('/cty-a/chung/ma', PORTAL).headers.get('x-middleware-rewrite') as string).pathname).toBe('/connect-portal/cty-a/chung/ma');
    // Trang nhận phiên từ ô đăng nhập chung của ERP (`/dang-nhap#<mã>`; phần `#` không tới máy chủ).
    expect(new URL(at('/dang-nhap', PORTAL).headers.get('x-middleware-rewrite') as string).pathname).toBe('/connect-portal/dang-nhap');
    for (const file of ['/connect-sw.js', '/connect-offline.html', '/stickers/noto/1f600.json']) expect(at(file, PORTAL).headers.get('x-middleware-next')).toBe('1');
    expect(new URL(at('/.well-known/assetlinks.json', PORTAL).headers.get('x-middleware-rewrite') as string).pathname).toBe('/connect-portal/.well-known/assetlinks.json');
    // App Links / Universal Links: viết lại (không chuyển hướng) vào route của cổng khách.
    const aasa = at('/.well-known/apple-app-site-association', PORTAL);
    expect(aasa.status).toBe(200);
    expect(aasa.headers.get('location')).toBeNull();
    expect(new URL(aasa.headers.get('x-middleware-rewrite') as string).pathname).toBe('/connect-portal/.well-known/apple-app-site-association');
  });

  it('host khách: tiêu đề bảo mật (CSP chặt, cấm nhúng khung, không lộ Referer)', () => {
    const headers = at('/', PORTAL).headers;
    expect(headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    // Chỉ Turnstile được tải script và nhúng khung; không nguồn ngoài nào khác.
    expect(headers.get('content-security-policy')).toMatch(/script-src [^;]*https:\/\/challenges\.cloudflare\.com/);
    expect(headers.get('content-security-policy')).toContain('frame-src https://challenges.cloudflare.com');
    expect(headers.get('content-security-policy')).toContain("object-src 'none'");
    expect(headers.get('x-frame-options')).toBe('DENY');
    expect(headers.get('referrer-policy')).toBe('no-referrer');
  });

  it('host khách qua proxy (x-forwarded-host) và có cổng đều nhận ra; host ERP không bị ảnh hưởng', () => {
    expect(at('/', 'erp.svndts.com', { 'x-forwarded-host': PORTAL }).headers.get('x-middleware-rewrite')).toContain('/connect-portal');
    expect(at('/', `${PORTAL}:443`).headers.get('x-middleware-rewrite')).toContain('/connect-portal');
    // Host ERP: giao diện khách trả 404; trang ERP giữ nguyên hành vi cũ (chuyển về đăng nhập); trang thường đi tiếp.
    expect(at('/connect-portal/cty-a', 'erp.svndts.com').status).toBe(404);
    expect(at('/dashboard', 'erp.svndts.com').headers.get('location')).toBe('https://erp.svndts.com/login');
    expect(at('/', 'erp.svndts.com').headers.get('x-middleware-next')).toBe('1');
    expect(at('/api/platform/v1/chat/conversations', 'erp.svndts.com').headers.get('x-middleware-next')).toBe('1');
    // Trang pháp lý công khai trên host ERP: vào thẳng (không bị viết lại vào cổng khách, không cần đăng nhập) — URL để Google Publish ứng dụng OAuth.
    for (const legal of ['/privacy', '/terms']) {
      const response = at(legal, 'erp.svndts.com');
      expect(response.headers.get('x-middleware-next')).toBe('1');
      expect(response.headers.get('location')).toBeNull();
    }
  });

  it('không đặt CONNECT_PORTAL_HOST thì cổng khách tắt hoàn toàn (không host nào được viết lại)', () => {
    delete process.env.CONNECT_PORTAL_HOST;
    expect(at('/', PORTAL).headers.get('x-middleware-rewrite')).toBeNull();
    expect(at('/connect-portal', PORTAL).status).toBe(404);
  });
});
