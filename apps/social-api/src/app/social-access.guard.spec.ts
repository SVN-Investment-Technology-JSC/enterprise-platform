import type { ExecutionContext } from '@nestjs/common';
import type { TenantDatabaseRegistry } from '@enterprise-platform/adapter-database';
import type { SocialSettingsPort } from '@enterprise-platform/module-social';
import { SocialAccessGuard } from './social-access.guard';

const verified = { principal: undefined as unknown };

jest.mock('jose', () => ({
  createRemoteJWKSet: jest.fn(),
  jwtVerify: jest.fn(async () => ({ payload: { principal: verified.principal } })),
}));

describe('SocialAccessGuard', () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
  });

  function setup(permissions: string[], options: { enforce?: boolean; roles?: string[]; settingsFail?: boolean } = {}) {
    verified.principal = { kind: 'tenant-user', tenantId: 't1', userId: 'u1', sessionId: 's1' };
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        allowed: true,
        database: { tenantId: 't1' },
        principal: { tenantId: 't1', userId: 'u1', displayName: 'Người dùng', permissions, roles: options.roles ?? [] },
      }),
    });
    const register = jest.fn();
    const get = jest.fn(async () => {
      if (options.settingsFail) throw new Error('chưa khởi tạo');
      return { wallRequireApproval: false, ...(options.enforce ? { enforceMemberPermissions: true } : {}) };
    });
    const settings = { get, update: jest.fn() } as unknown as SocialSettingsPort;
    const guard = new SocialAccessGuard({ register } as unknown as TenantDatabaseRegistry, settings);
    const request = {
      path: '/api/social/v1/posts',
      method: 'GET',
      headers: { authorization: 'Bearer token' },
      cookies: { ep_csrf: 'c' },
      socialActor: undefined as undefined | Record<string, unknown>,
    };
    const context = { switchToHttp: () => ({ getRequest: () => request }) } as unknown as ExecutionContext;
    return { guard, request, context, get };
  }

  it('mặc định (chưa bật cờ): mọi thành viên đọc và đăng bài được, kể cả khi không có quyền social nào', async () => {
    const { guard, context, request } = setup([]);
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(request.socialActor).toMatchObject({ canRead: true, canWrite: true, canModerate: false, canManage: false });
  });

  it('bật cờ: người không có quyền social nào bị 403; người có social.read chỉ xem, không đăng bài', async () => {
    const none = setup([], { enforce: true });
    await expect(none.guard.canActivate(none.context)).rejects.toMatchObject({ status: 403 });
    const readOnly = setup(['social.read'], { enforce: true });
    await expect(readOnly.guard.canActivate(readOnly.context)).resolves.toBe(true);
    expect(readOnly.request.socialActor).toMatchObject({ canRead: true, canWrite: false });
    const poster = setup(['social.read', 'social.post.write'], { enforce: true });
    await expect(poster.guard.canActivate(poster.context)).resolves.toBe(true);
    expect(poster.request.socialActor).toMatchObject({ canRead: true, canWrite: true });
  });

  it('bật cờ: quyền được bao hàm vẫn tính (kiểm duyệt gồm đăng bài), quản trị tenant luôn có mọi quyền', async () => {
    const moderator = setup(['social.read', 'social.post.write', 'social.post.moderate'], { enforce: true });
    await moderator.guard.canActivate(moderator.context);
    expect(moderator.request.socialActor).toMatchObject({ canWrite: true, canModerate: true });
    const admin = setup([], { enforce: true, roles: ['tenant-admin'] });
    await expect(admin.guard.canActivate(admin.context)).resolves.toBe(true);
    expect(admin.request.socialActor).toMatchObject({ isTenantAdmin: true, canRead: true, canWrite: true });
  });

  it('không đọc được cài đặt thì giữ hành vi mở như trước', async () => {
    const { guard, context, request } = setup([], { enforce: true, settingsFail: true });
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(request.socialActor).toMatchObject({ canRead: true, canWrite: true });
  });

  it('nhớ cài đặt ngắn hạn: nhiều request liền nhau chỉ đọc cài đặt một lần', async () => {
    const first = setup(['social.read'], { enforce: true });
    await first.guard.canActivate(first.context);
    await first.guard.canActivate(first.context);
    expect(first.get).toHaveBeenCalledTimes(1);
  });

  it('social.manage bao hàm quản lý chuyên mục và cài đặt; social.topic.manage chỉ chuyên mục', async () => {
    const manage = setup(['social.read', 'social.post.write', 'social.post.moderate', 'social.manage', 'social.topic.manage', 'social.settings.manage']);
    await manage.guard.canActivate(manage.context);
    expect(manage.request.socialActor).toMatchObject({ canManage: true, canManageTopics: true, canManageSettings: true });
    const topics = setup(['social.read', 'social.topic.manage']);
    await topics.guard.canActivate(topics.context);
    expect(topics.request.socialActor).toMatchObject({ canManage: false, canManageTopics: true, canManageSettings: false });
  });
});
