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

  it('trang của trợ lý máy tính (/desktop/chat, /desktop/xu-ly/<id>): chưa đăng nhập thì về /login nhớ đúng đường dẫn', () => {
    const chat = new URL(run('/desktop/chat?tab=work&embed=1').headers.get('location') as string);
    expect(chat.pathname).toBe('/login');
    expect(chat.searchParams.get('next')).toBe('/desktop/chat?tab=work&embed=1');
    const caseUrl = new URL(run('/desktop/xu-ly/aaaaaaaa-0000-4000-8000-000000000001?embed=1').headers.get('location') as string);
    expect(caseUrl.searchParams.get('next')).toBe('/desktop/xu-ly/aaaaaaaa-0000-4000-8000-000000000001?embed=1');
  });

  it('trang của trợ lý: access token hết nhưng còn refresh token thì cho vào để trang tự làm mới phiên', () => {
    expect(run('/desktop/chat?embed=1', 'ep_refresh=r').headers.get('location')).toBeNull();
    // Các trang khác giữ nguyên hành vi cũ.
    expect(run('/dashboard', 'ep_refresh=r').headers.get('location')).toBe('http://localhost/login');
  });

  it('cho qua khi có cookie phiên', () => {
    expect(run('/platform/brand-studio', 'ep_access=token').headers.get('location')).toBeNull();
  });
});
