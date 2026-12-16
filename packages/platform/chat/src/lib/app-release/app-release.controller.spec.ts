import type { AuthenticatedPrincipal } from '@enterprise-platform/contracts-identity';
import type { Request, Response } from 'express';
import { AppReleaseController } from './app-release.controller.js';
import { AppReleaseService } from './app-release.service.js';
import { MemoryAppReleaseStore } from './app-release.testing.js';

const ADMIN = { kind: 'platform-admin', userId: '11111111-1111-4111-8111-111111111111' } as unknown as AuthenticatedPrincipal;
const STAFF = { kind: 'tenant-user', userId: '22222222-2222-4222-8222-222222222222' } as unknown as AuthenticatedPrincipal;

function setup(principal: AuthenticatedPrincipal = ADMIN, perMinute = 120) {
  const store = new MemoryAppReleaseStore();
  const service = new AppReleaseService(store, { perMinute });
  const authenticator = { verifyAccessToken: jest.fn(async (token: string) => (token === 'ok' ? principal : Promise.reject(new Error('bad')))) };
  return { controller: new AppReleaseController(service, authenticator), store };
}

function request(options: { token?: string; csrf?: boolean; ip?: string } = {}): Request {
  return {
    ip: options.ip ?? '10.0.0.1',
    headers: {
      ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
      ...(options.csrf ? { 'x-csrf-token': 'abc' } : {}),
    },
    cookies: options.csrf ? { ep_csrf: 'abc' } : {},
  } as unknown as Request;
}

function response() {
  const headers: Record<string, string> = {};
  return { headers, res: { setHeader: (key: string, value: string) => (headers[key] = value) } as unknown as Response };
}

describe('AppReleaseController', () => {
  it('đọc công khai không cần đăng nhập, có Cache-Control ngắn, không lộ cài đặt', async () => {
    const { controller } = setup();
    const { headers, res } = response();
    const body = await controller.publicVersion(request(), res);
    expect(headers['Cache-Control']).toBe('public, max-age=30, stale-while-revalidate=60');
    expect(Object.keys(body).sort()).toEqual(['android', 'ios', 'updatedAt']);
  });

  it('vượt giới hạn theo IP → 429 kèm Retry-After', async () => {
    const { controller } = setup(ADMIN, 1);
    await controller.publicVersion(request(), response().res);
    const { headers, res } = response();
    await expect(controller.publicVersion(request(), res)).rejects.toMatchObject({ status: 429 });
    expect(headers['Retry-After']).toBe('60');
  });

  it('trang quản trị: chưa đăng nhập 401, nhân viên công ty 403, quản trị nền tảng đọc được', async () => {
    await expect(setup().controller.get(request())).rejects.toMatchObject({ status: 401 });
    await expect(setup().controller.get(request({ token: 'sai' }))).rejects.toMatchObject({ status: 401 });
    await expect(setup(STAFF).controller.get(request({ token: 'ok' }))).rejects.toMatchObject({ status: 403 });
    const body = await setup().controller.get(request({ token: 'ok' }));
    expect(body.playCredentials.configured).toBe(false);
    expect(body.settings.iosBundleId).toBe('com.savina.enterprise.platform');
  });

  it('ghi (lưu, gửi ngay, lấy từ store, service account) bắt buộc CSRF', async () => {
    const { controller, store } = setup();
    await expect(controller.save(request({ token: 'ok' }), {})).rejects.toMatchObject({ status: 403 });
    await expect(controller.pushNow(request({ token: 'ok' }), { platform: 'ios' })).rejects.toMatchObject({ status: 403 });
    await expect(controller.setPlayCredentials(request({ token: 'ok' }), { json: '{}' })).rejects.toMatchObject({ status: 403 });
    await expect(controller.clearPlayCredentials(request({ token: 'ok' }))).rejects.toMatchObject({ status: 403 });
    await expect(controller.storeLookup(request({ token: 'ok' }), { platform: 'ios' })).rejects.toMatchObject({ status: 403 });
    await controller.save(request({ token: 'ok', csrf: true }), { ios: { latestVersion: '1.4.0' } });
    const saved = await controller.save(request({ token: 'ok', csrf: true }), { ios: { latestVersion: '1.4.1' } });
    expect(saved.ios.latestVersion).toBe('1.4.1');
    expect(store.runs).toHaveLength(1);
    const pushed = await controller.pushNow(request({ token: 'ok', csrf: true }), { platform: 'ios' });
    expect(pushed.created).toBe(false);
  });
});
