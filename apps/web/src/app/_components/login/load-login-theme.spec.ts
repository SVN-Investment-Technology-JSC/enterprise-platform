import { defaultLoginTheme, resolveLoginTheme } from '@enterprise-platform/contracts-identity';
import { loadLoginTheme } from './load-login-theme';

const reply = (body: unknown, ok = true) => jest.fn().mockResolvedValue({ ok, json: async () => body }) as unknown as typeof fetch;

describe('loadLoginTheme', () => {
  it('đọc API công khai không tham số và trả giao diện đã cấu hình', async () => {
    const theme = resolveLoginTheme({ wave: '#112233', eyebrow: 'ĐĂNG NHẬP' });
    const fetcher = reply(JSON.parse(JSON.stringify(theme)));
    expect(await loadLoginTheme(fetcher)).toEqual(theme);
    const [url, init] = (fetcher as unknown as jest.Mock).mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/api\/platform\/v1\/public\/login-theme$/);
    expect(init.cache).toBe('no-store');
  });

  it('API lỗi, trả mã lỗi hoặc dữ liệu sai hình dạng thì dùng mặc định trong code', async () => {
    expect(await loadLoginTheme(jest.fn().mockRejectedValue(new Error('down')) as unknown as typeof fetch)).toEqual(defaultLoginTheme());
    expect(await loadLoginTheme(reply({}, false))).toEqual(defaultLoginTheme());
    expect(await loadLoginTheme(reply('rác'))).toEqual(defaultLoginTheme());
    expect(await loadLoginTheme(reply({ vars: 1 }))).toEqual(defaultLoginTheme());
  });
});
