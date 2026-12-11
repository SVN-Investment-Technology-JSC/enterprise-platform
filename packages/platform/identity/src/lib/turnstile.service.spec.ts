import { ForbiddenException, ServiceUnavailableException } from '@nestjs/common';
import { SITEVERIFY_URL, TurnstileService, turnstileConfigFromEnv, type TurnstileConfig } from './turnstile.service';

const REAL: TurnstileConfig = {
  siteKey: '0x4AAAAAAAsite',
  secretKey: '0x4AAAAAAAsecret',
  expectedHostnames: ['erp.svndts.com'],
  enforce: true,
  testKeys: false,
};

const reply = (body: unknown, ok = true, status = 200) =>
  jest.fn().mockResolvedValue({ ok, status, json: async () => body }) as unknown as jest.MockedFunction<typeof fetch>;

const passed = { success: true, hostname: 'erp.svndts.com', action: 'login', 'error-codes': [] };
const check = (token?: unknown) => ({ token, ip: '203.0.113.7', action: 'login', client: 'tenant; jest' });

describe('turnstileConfigFromEnv', () => {
  it('thiếu site key hoặc secret thì tắt', () => {
    expect(turnstileConfigFromEnv({}).config).toBeNull();
    expect(turnstileConfigFromEnv({ TURNSTILE_SITE_KEY: 'site' }).config).toBeNull();
    expect(turnstileConfigFromEnv({ TURNSTILE_SECRET_KEY: 'secret' }).config).toBeNull();
  });

  it('đọc hostname (chữ thường, bỏ khoảng trắng) và chế độ bắt buộc', () => {
    const { config, warning } = turnstileConfigFromEnv({
      TURNSTILE_SITE_KEY: ' site ',
      TURNSTILE_SECRET_KEY: 'secret',
      TURNSTILE_EXPECTED_HOSTNAMES: ' ERP.svndts.com, ,app.svndts.com ',
      TURNSTILE_ENFORCE: 'TRUE',
    });
    expect(config).toEqual({
      siteKey: 'site',
      secretKey: 'secret',
      expectedHostnames: ['erp.svndts.com', 'app.svndts.com'],
      enforce: true,
      testKeys: false,
    });
    expect(warning).toBeUndefined();
  });

  it('mặc định chạy thử; thiếu hostname thì cảnh báo', () => {
    const { config, warning } = turnstileConfigFromEnv({ TURNSTILE_SITE_KEY: 'site', TURNSTILE_SECRET_KEY: 'secret' });
    expect(config?.enforce).toBe(false);
    expect(warning).toMatch(/TURNSTILE_EXPECTED_HOSTNAMES/);
  });

  it('khoá thử của Cloudflare: máy dev nhận, production tắt hẳn', () => {
    const env = { TURNSTILE_SITE_KEY: '1x00000000000000000000AA', TURNSTILE_SECRET_KEY: '1x0000000000000000000000000000000AA' };
    expect(turnstileConfigFromEnv({ ...env, NODE_ENV: 'development' }).config?.testKeys).toBe(true);
    const production = turnstileConfigFromEnv({ ...env, NODE_ENV: 'production' });
    expect(production.config).toBeNull();
    expect(production.warning).toMatch(/khoá thử/);
  });
});

describe('TurnstileService', () => {
  it('chưa cấu hình: không gọi Cloudflare, không chặn, không có site key', async () => {
    const fetcher = reply(passed);
    const service = new TurnstileService({ config: null }, fetcher);
    await expect(service.check(check(undefined))).resolves.toBeUndefined();
    expect(service.siteKey).toBeNull();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('bắt buộc: mã hợp lệ thì qua; gửi secret, mã và IP người dùng cho Cloudflare', async () => {
    const fetcher = reply(passed);
    const service = new TurnstileService({ config: REAL }, fetcher);
    await expect(service.check(check('  token-1  '))).resolves.toBeUndefined();
    expect(service.siteKey).toBe('0x4AAAAAAAsite');
    const [url, init] = fetcher.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(SITEVERIFY_URL);
    expect(JSON.parse(String(init.body))).toEqual({ secret: '0x4AAAAAAAsecret', response: 'token-1', remoteip: '203.0.113.7' });
  });

  it.each([
    ['thiếu mã', undefined, passed, 'CAPTCHA_REQUIRED'],
    ['mã rỗng', '   ', passed, 'CAPTCHA_REQUIRED'],
    ['mã không phải chuỗi', 42, passed, 'CAPTCHA_REQUIRED'],
    ['mã dài quá 2048 ký tự', 'x'.repeat(2049), passed, 'CAPTCHA_INVALID'],
    ['Cloudflare từ chối', 'token-1', { success: false, 'error-codes': ['invalid-input-response'] }, 'CAPTCHA_INVALID'],
    ['sai hostname', 'token-1', { ...passed, hostname: 'evil.example' }, 'CAPTCHA_INVALID'],
    ['sai action', 'token-1', { ...passed, action: 'otp-send' }, 'CAPTCHA_INVALID'],
    ['thiếu action', 'token-1', { success: true, hostname: 'erp.svndts.com' }, 'CAPTCHA_INVALID'],
  ])('bắt buộc: %s thì chặn 403', async (_case, token, body, code) => {
    const service = new TurnstileService({ config: REAL }, reply(body));
    const error = await service.check(check(token)).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ForbiddenException);
    expect((error as ForbiddenException).getResponse()).toMatchObject({ statusCode: 403, code });
  });

  it.each([
    ['mạng lỗi', jest.fn().mockRejectedValue(new Error('ECONNRESET')) as unknown as typeof fetch],
    ['Cloudflare trả 500', reply({}, false, 500)],
  ])('bắt buộc: %s thì chặn 503 (không cho qua khi không kiểm được)', async (_case, fetcher) => {
    const service = new TurnstileService({ config: REAL }, fetcher);
    const error = await service.check(check('token-1')).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ServiceUnavailableException);
    expect((error as ServiceUnavailableException).getResponse()).toMatchObject({ code: 'CAPTCHA_UNAVAILABLE' });
  });

  it('chạy thử: thiếu mã, mã sai hay Cloudflare lỗi đều cho qua (chỉ ghi log)', async () => {
    const rollout = { ...REAL, enforce: false };
    await expect(new TurnstileService({ config: rollout }, reply(passed)).check(check(undefined))).resolves.toBeUndefined();
    await expect(
      new TurnstileService({ config: rollout }, reply({ success: false })).check(check('token-1')),
    ).resolves.toBeUndefined();
    await expect(
      new TurnstileService({ config: rollout }, jest.fn().mockRejectedValue(new Error('down')) as unknown as typeof fetch).check(check('token-1')),
    ).resolves.toBeUndefined();
  });

  it('không có hostname cấu hình thì chỉ so action', async () => {
    const service = new TurnstileService({ config: { ...REAL, expectedHostnames: [] } }, reply({ ...passed, hostname: 'any.example' }));
    await expect(service.check(check('token-1'))).resolves.toBeUndefined();
  });

  it('khoá thử: Cloudflare trả example.com và không có action, vẫn qua', async () => {
    const service = new TurnstileService(
      { config: { ...REAL, testKeys: true } },
      reply({ success: true, hostname: 'example.com', 'error-codes': [] }),
    );
    await expect(service.check(check('XXXX.DUMMY.TOKEN.XXXX'))).resolves.toBeUndefined();
  });

  it('IP không rõ thì không gửi remoteip', async () => {
    const fetcher = reply(passed);
    await new TurnstileService({ config: REAL }, fetcher).check({ ...check('token-1'), ip: 'unknown' });
    const [, init] = fetcher.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).not.toHaveProperty('remoteip');
  });
});
