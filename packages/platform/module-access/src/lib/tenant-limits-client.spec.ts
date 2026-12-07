import { ForbiddenException, HttpException, Logger } from '@nestjs/common';
import { TenantLimitsClient } from './tenant-limits-client';

function json(body: unknown, status = 200): Response {
  return { ok: status < 400, status, json: async () => body } as Response;
}

const limit = (patch: Record<string, unknown> = {}) => ({ resourceKey: 'projects_total', mode: 'limited', limitValue: 3, enforcement: 'hard', ...patch });

function setup(handler: (url: string, init: RequestInit) => Promise<Response> | Response) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetcher = jest.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return handler(url, init);
  });
  let time = 1_000;
  const client = new TenantLimitsClient({
    baseUrl: 'http://platform/api/platform/internal/v1/',
    serviceToken: 'tok',
    fetcher: fetcher as unknown as typeof fetch,
    now: () => time,
    timeoutMs: 50,
  });
  return { client, calls, advance: (ms: number) => (time += ms) };
}

describe('TenantLimitsClient', () => {
  let warn: jest.SpyInstance;
  beforeEach(() => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('check gửi service token và adding mặc định 1', async () => {
    const { client, calls } = setup(() => json({ allowed: true, used: 1, adding: 1, limit: limit() }));
    await expect(client.check('t 1', 'projects_total')).resolves.toMatchObject({ allowed: true });
    expect(calls[0].url).toBe('http://platform/api/platform/internal/v1/tenant-limits/t%201/check');
    expect(calls[0].init.method).toBe('POST');
    expect(calls[0].init.headers).toMatchObject({ 'x-service-token': 'tok' });
    expect(JSON.parse(calls[0].init.body as string)).toEqual({ resourceKey: 'projects_total', adding: 1 });
  });

  it('assertWithinLimit cho qua khi được phép', async () => {
    const { client } = setup(() => json({ allowed: true, used: 1, adding: 1, limit: limit() }));
    await expect(client.assertWithinLimit('t', 'projects_total')).resolves.toBeUndefined();
  });

  it('assertWithinLimit ném 402 với thân TenantLimitErrorBody', async () => {
    const { client } = setup(() =>
      json({ allowed: false, used: 3, adding: 1, limit: limit(), code: 'TENANT_LIMIT_EXCEEDED', message: 'Đã đủ 3/3 dự án.' }),
    );
    const error = (await client.assertWithinLimit('t', 'projects_total').catch((e) => e)) as HttpException;
    expect(error).toBeInstanceOf(HttpException);
    expect(error.getStatus()).toBe(402);
    expect(error.getResponse()).toEqual({
      statusCode: 402,
      code: 'TENANT_LIMIT_EXCEEDED',
      resourceKey: 'projects_total',
      limitValue: 3,
      used: 3,
      message: 'Đã đủ 3/3 dự án.',
    });
  });

  it('assertWithinLimit chuyển mã hết dùng thử', async () => {
    const { client } = setup(() =>
      json({ allowed: false, used: 0, adding: 1, limit: limit({ mode: 'unlimited', limitValue: null }), code: 'TENANT_TRIAL_EXPIRED', message: 'Hết dùng thử.' }),
    );
    const error = (await client.assertWithinLimit('t', 'projects_total').catch((e) => e)) as HttpException;
    expect(error.getResponse()).toMatchObject({ statusCode: 402, code: 'TENANT_TRIAL_EXPIRED', limitValue: null });
  });

  it('fail open khi Platform trả lỗi, mất kết nối hoặc quá 3 giây (ghi cảnh báo)', async () => {
    const failing = setup(() => json({}, 500));
    await expect(failing.client.assertWithinLimit('t', 'projects_total')).resolves.toBeUndefined();
    const broken = setup(() => {
      throw new Error('ECONNREFUSED');
    });
    await expect(broken.client.check('t', 'projects_total')).resolves.toBeNull();
    const slow = setup((_url, init) => new Promise((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(new Error('aborted')))));
    await expect(slow.client.assertWithinLimit('t', 'projects_total')).resolves.toBeUndefined();
    await expect(slow.client.assertFeature('t', 'feature.video_call')).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(4);
  });

  it('limits cache 30 giây theo tenant, hết hạn thì hỏi lại, invalidate xoá cache', async () => {
    const { client, calls, advance } = setup(() => json({ tenantId: 't', limits: [limit()], features: [] }));
    await client.limits('t');
    await client.limits('t');
    expect(calls).toHaveLength(1);
    await client.limits('other');
    expect(calls).toHaveLength(2);
    advance(30_001);
    await client.limits('t');
    expect(calls).toHaveLength(3);
    client.invalidate('t');
    await client.limits('t');
    expect(calls).toHaveLength(4);
  });

  it('lỗi không bị cache: lần sau hỏi lại', async () => {
    let fail = true;
    const { client, calls } = setup(() => (fail ? json({}, 503) : json({ tenantId: 't', limits: [], features: [] })));
    await expect(client.limits('t')).resolves.toBeNull();
    fail = false;
    await expect(client.limits('t')).resolves.toMatchObject({ tenantId: 't' });
    expect(calls).toHaveLength(2);
  });

  describe('assertFeature', () => {
    const features = [
      { featureKey: 'feature.video_call', enabled: false, source: 'default', expiresAt: null },
      { featureKey: 'feature.call_recording', enabled: true, source: 'plan', expiresAt: null },
    ];

    it('tính năng bật theo cache: không gọi mạng thêm', async () => {
      const { client, calls } = setup(() => json({ tenantId: 't', limits: [], features }));
      await client.assertFeature('t', 'feature.call_recording');
      await client.assertFeature('t', 'feature.call_recording');
      expect(calls).toHaveLength(1);
    });

    it('khoá lạ thì cho qua', async () => {
      const { client } = setup(() => json({ tenantId: 't', limits: [], features }));
      await expect(client.assertFeature('t', 'feature.unknown')).resolves.toBeUndefined();
    });

    it('tính năng tắt ném 403 với thông báo của Platform', async () => {
      const { client, calls } = setup((url) =>
        url.includes('tenant-features')
          ? json({ featureKey: 'feature.video_call', enabled: false, source: 'default', expiresAt: null, code: 'TENANT_FEATURE_DISABLED', message: 'Chưa bật gọi video. Liên hệ chị Lan.' })
          : json({ tenantId: 't', limits: [], features }),
      );
      const error = (await client.assertFeature('t', 'feature.video_call').catch((e) => e)) as ForbiddenException;
      expect(error).toBeInstanceOf(ForbiddenException);
      expect(error.getStatus()).toBe(403);
      expect(error.getResponse()).toEqual({
        statusCode: 403,
        code: 'TENANT_FEATURE_DISABLED',
        featureKey: 'feature.video_call',
        message: 'Chưa bật gọi video. Liên hệ chị Lan.',
      });
      expect(calls[1].url).toBe('http://platform/api/platform/internal/v1/tenant-features/t/feature.video_call');
    });

    it('tính năng tắt nhưng không lấy được thông báo: dùng thông báo mặc định', async () => {
      const { client } = setup((url) => (url.includes('tenant-features') ? json({}, 500) : json({ tenantId: 't', limits: [], features })));
      const error = (await client.assertFeature('t', 'feature.video_call').catch((e) => e)) as ForbiddenException;
      expect(error.getResponse()).toMatchObject({ code: 'TENANT_FEATURE_DISABLED', message: expect.stringContaining('chưa được bật') });
    });
  });

  it('biến PLATFORM_TENANT_LIMITS_URL dạng của compose (.../internal/v1/tenant-limits) cũng dùng được, không nhân đôi đoạn tenant-limits', async () => {
    const previous = process.env.PLATFORM_TENANT_LIMITS_URL;
    process.env.PLATFORM_TENANT_LIMITS_URL = 'http://api:3333/api/platform/internal/v1/tenant-limits';
    try {
      const urls: string[] = [];
      const client = new TenantLimitsClient({
        serviceToken: 'tok',
        fetcher: (async (url: string) => {
          urls.push(url);
          return json({ allowed: true, used: 0, adding: 1, limit: limit() });
        }) as unknown as typeof fetch,
      });
      await client.check('t1', 'projects_total');
      expect(urls[0]).toBe('http://api:3333/api/platform/internal/v1/tenant-limits/t1/check');
    } finally {
      if (previous === undefined) delete process.env.PLATFORM_TENANT_LIMITS_URL;
      else process.env.PLATFORM_TENANT_LIMITS_URL = previous;
    }
  });
});
