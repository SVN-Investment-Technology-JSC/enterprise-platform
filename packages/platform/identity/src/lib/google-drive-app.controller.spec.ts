import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { GoogleDriveAppController } from './google-drive-app.controller.js';

jest.mock('./platform-identity.service.js', () => ({ PlatformIdentityService: class {} }));

const request = (init: { token?: string; csrf?: string; service?: string } = {}) =>
  ({
    headers: { authorization: init.token ? `Bearer ${init.token}` : undefined, 'x-csrf-token': init.csrf, 'x-service-token': init.service },
    cookies: { ep_csrf: 'csrf-ok' },
  }) as never;

function build(kinds: Record<string, string>) {
  const saved: unknown[] = [];
  const identity = {
    verifyAccessToken: async (token: string) => {
      if (!kinds[token]) throw new Error('hết hạn');
      return { kind: kinds[token], userId: `user-${token}` };
    },
  };
  const app = {
    settings: async () => ({ configured: true, clientSecretSet: true }),
    save: async (body: unknown, actor: string) => (saved.push({ body, actor }), { configured: true }),
    internalConfig: async () => ({ configured: true, clientSecret: 'bi-mat' }),
  };
  return { controller: new GoogleDriveAppController(identity as never, app as never), saved };
}

describe('GoogleDriveAppController', () => {
  beforeEach(() => {
    process.env.INTERNAL_SERVICE_TOKEN = 'dich-vu-noi-bo';
  });

  it('chỉ super admin xem và lưu cấu hình; người dùng công ty không vào được; ghi cần CSRF', async () => {
    const { controller, saved } = build({ admin: 'platform-admin', user: 'tenant-user' });
    await expect(controller.settings(request())).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(controller.settings(request({ token: 'user' }))).rejects.toBeInstanceOf(ForbiddenException);
    await expect(controller.save(request({ token: 'admin', csrf: 'sai' }), { clientId: 'c' })).rejects.toBeInstanceOf(ForbiddenException);
    await expect(controller.save(request({ token: 'user', csrf: 'csrf-ok' }), { clientId: 'c' })).rejects.toBeInstanceOf(ForbiddenException);
    expect(saved).toEqual([]);
    expect(await controller.settings(request({ token: 'admin' }))).toMatchObject({ configured: true });
    await controller.save(request({ token: 'admin', csrf: 'csrf-ok' }), { clientId: 'c' });
    expect(saved).toEqual([{ body: { clientId: 'c' }, actor: 'user-admin' }]);
  });

  it('route nội bộ (có mã bí mật đã giải mã) chỉ mở cho service token, không mở cho người dùng hay super admin', async () => {
    const { controller } = build({ admin: 'platform-admin' });
    await expect(controller.internal(request({ token: 'admin' }))).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(controller.internal(request({ service: 'sai' }))).rejects.toBeInstanceOf(UnauthorizedException);
    expect(await controller.internal(request({ service: 'dich-vu-noi-bo' }))).toMatchObject({ clientSecret: 'bi-mat' });
    delete process.env.INTERNAL_SERVICE_TOKEN;
    await expect(controller.internal(request({ service: 'undefined' }))).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('chưa cấu hình đủ thì route nội bộ trả 404 để bên gọi coi là tính năng chưa sẵn sàng', async () => {
    const identity = { verifyAccessToken: async () => ({}) };
    const controller = new GoogleDriveAppController(identity as never, { internalConfig: async () => null } as never);
    await expect(controller.internal(request({ service: 'dich-vu-noi-bo' }))).rejects.toMatchObject({ status: 404 });
  });
});
