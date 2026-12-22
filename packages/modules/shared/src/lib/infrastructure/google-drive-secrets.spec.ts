import { GoogleDriveSecrets, pkceChallenge, randomToken, sha256Hex } from './google-drive-secrets.js';
import { HttpGoogleDriveAppConfig, HttpGoogleDriveFeature } from './http-google-drive-platform.js';

const SECRET = 'một-khoá-gốc-giả-đủ-dài-cho-bài-kiểm-tra-0123456789';

describe('GoogleDriveSecrets', () => {
  it('mã hoá hai chiều, bản mã khác nhau mỗi lần, không chứa bản rõ', () => {
    const secrets = GoogleDriveSecrets.fromSecret(SECRET);
    const a = secrets.encrypt('1//refresh-token-that', 't:u');
    const b = secrets.encrypt('1//refresh-token-that', 't:u');
    expect(a).not.toBe(b);
    expect(a).not.toContain('refresh-token');
    expect(secrets.decrypt(a, 't:u')).toBe('1//refresh-token-that');
  });

  it('gắn với ngữ cảnh (tenant, người dùng), khoá gốc và nguyên vẹn bản mã', () => {
    const secrets = GoogleDriveSecrets.fromSecret(SECRET);
    const cipher = secrets.encrypt('x', 't:u1');
    expect(() => secrets.decrypt(cipher, 't:u2')).toThrow();
    expect(() => secrets.decrypt(cipher, 'khac:u1')).toThrow();
    expect(() => GoogleDriveSecrets.fromSecret(`${SECRET}2`).decrypt(cipher, 't:u1')).toThrow();
    const [prefix, iv, tag, body] = cipher.split('.');
    expect(() => secrets.decrypt([prefix, iv, tag, `${body}A`].join('.'), 't:u1')).toThrow();
    expect(() => secrets.decrypt('v2.a.b.c', 't:u1')).toThrow('định dạng');
  });

  it('khoá gốc đọc từ GOOGLE_DRIVE_SECRET_KEY; thiếu hoặc ngắn thì không có (tính năng ẩn)', () => {
    expect(GoogleDriveSecrets.fromEnv({})).toBeUndefined();
    expect(GoogleDriveSecrets.fromEnv({ GOOGLE_DRIVE_SECRET_KEY: 'ngan' })).toBeUndefined();
    expect(GoogleDriveSecrets.fromEnv({ GOOGLE_DRIVE_SECRET_KEY: SECRET })).toBeDefined();
    // Khoá Mail không dùng được cho tính năng này.
    expect(GoogleDriveSecrets.fromEnv({ MAIL_SECRET_KEY: SECRET })).toBeUndefined();
  });

  it('PKCE S256 đúng chuẩn (RFC 7636) và state ngẫu nhiên, băm khi lưu', () => {
    expect(pkceChallenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
    expect(randomToken()).not.toBe(randomToken());
    expect(sha256Hex('state')).toMatch(/^[a-f0-9]{64}$/);
    expect(sha256Hex('state')).not.toContain('state');
  });
});

describe('đọc cấu hình ứng dụng Google và cờ tính năng từ Platform', () => {
  const originalToken = process.env.INTERNAL_SERVICE_TOKEN;
  const originalUrl = process.env.PLATFORM_TENANT_LIMITS_URL;
  beforeEach(() => {
    process.env.INTERNAL_SERVICE_TOKEN = 'noi-bo';
    process.env.PLATFORM_TENANT_LIMITS_URL = 'http://platform/api/platform/internal/v1/tenant-limits';
  });
  afterEach(() => {
    if (originalToken === undefined) delete process.env.INTERNAL_SERVICE_TOKEN;
    else process.env.INTERNAL_SERVICE_TOKEN = originalToken;
    if (originalUrl === undefined) delete process.env.PLATFORM_TENANT_LIMITS_URL;
    else process.env.PLATFORM_TENANT_LIMITS_URL = originalUrl;
  });

  const respond = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => body }) as Response;

  it('tính năng: bật khi Platform báo bật; gọi bằng service token; nhớ ngắn hạn', async () => {
    const fetcher = jest.fn(async () => respond(200, { features: [{ featureKey: 'feature.google_drive', enabled: true }] }));
    const feature = new HttpGoogleDriveFeature(fetcher as never);
    expect(await feature.enabled('t1')).toBe(true);
    expect(await feature.enabled('t1')).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledWith('http://platform/api/platform/internal/v1/tenant-limits/t1', expect.objectContaining({ headers: { 'x-service-token': 'noi-bo' } }));
  });

  it('tính năng mặc định tắt: thiếu trong danh sách, tắt, hay Platform lỗi (chưa từng biết) đều là TẮT, không cho qua', async () => {
    expect(await new HttpGoogleDriveFeature((async () => respond(200, { features: [] })) as never).enabled('t1')).toBe(false);
    expect(await new HttpGoogleDriveFeature((async () => respond(200, { features: [{ featureKey: 'feature.google_drive', enabled: false }] })) as never).enabled('t1')).toBe(false);
    expect(await new HttpGoogleDriveFeature((async () => respond(500, {})) as never).enabled('t1')).toBe(false);
    expect(await new HttpGoogleDriveFeature((async () => { throw new Error('mạng'); }) as never).enabled('t1')).toBe(false);
  });

  it('cấu hình ứng dụng: 404 là chưa cấu hình; lỗi mạng thì giữ bản gần nhất, chưa có thì coi như chưa cấu hình', async () => {
    const config = { configured: true, clientId: 'c', clientSecret: 's', mode: 'picker' };
    expect(await new HttpGoogleDriveAppConfig((async () => respond(404, {})) as never).config()).toBeUndefined();
    expect(await new HttpGoogleDriveAppConfig((async () => respond(200, config)) as never).config()).toMatchObject({ clientId: 'c' });
    expect(await new HttpGoogleDriveAppConfig((async () => { throw new Error('mạng'); }) as never).config()).toBeUndefined();
    const fetcher = jest.fn(async () => respond(200, config));
    const reader = new HttpGoogleDriveAppConfig(fetcher as never);
    await reader.config();
    await reader.config();
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledWith('http://platform/api/platform/internal/v1/google-drive/app', expect.anything());
  });
});
