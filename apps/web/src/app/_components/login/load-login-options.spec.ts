import { loadLoginOptions } from './load-login-options';

const reply = (body: unknown, ok = true) => jest.fn().mockResolvedValue({ ok, json: async () => body }) as unknown as typeof fetch;

describe('loadLoginOptions', () => {
  it('đọc cấu hình Turnstile từ API đăng nhập, không cache', async () => {
    const options = { captcha: { provider: 'turnstile', siteKey: '0x4AAAAAAAsite', action: 'login' } };
    const fetcher = reply(options);
    expect(await loadLoginOptions(fetcher)).toEqual(options);
    const [url, init] = (fetcher as unknown as jest.Mock).mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/api\/auth\/v1\/login-options$/);
    expect(init.cache).toBe('no-store');
  });

  it('API lỗi, trả mã lỗi hoặc dữ liệu sai hình dạng thì không có ô xác minh', async () => {
    expect(await loadLoginOptions(jest.fn().mockRejectedValue(new Error('down')) as unknown as typeof fetch)).toEqual({ captcha: null });
    expect(await loadLoginOptions(reply({}, false))).toEqual({ captcha: null });
    expect(await loadLoginOptions(reply('rác'))).toEqual({ captcha: null });
    expect(await loadLoginOptions(reply({ captcha: { provider: 'recaptcha', siteKey: 'x', action: 'login' } }))).toEqual({ captcha: null });
    expect(await loadLoginOptions(reply({ captcha: { provider: 'turnstile', siteKey: '', action: 'login' } }))).toEqual({ captcha: null });
  });
});
