import type { PlatformIdentityService, TenantCoreAccess } from '@enterprise-platform/platform-identity';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import type { Request } from 'express';
import { AssistantIdentityController } from './assistant-identity.controller.js';
import { AssistantIdentityService } from './assistant-identity.service.js';
import type { AvatarStorage, ProfileDatabases } from './profile.service.js';

jest.mock('@enterprise-platform/platform-identity', () => ({
  TenantCoreAccess: class TenantCoreAccess {},
  PlatformIdentityService: class PlatformIdentityService {},
}));

const TENANT = '11111111-1111-4111-8111-111111111111';
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

/** DB giả: một dòng `core_schema.assistant_identity` trong bộ nhớ. */
function fakeDb(options: { missingTable?: boolean } = {}) {
  let row: { name: string | null; avatar_key: string | null; avatar_content_type: string | null; avatar_version: number; updated_at: Date } | null = null;
  const query = jest.fn(async (sql: string, params: unknown[] = []) => {
    if (options.missingTable) throw Object.assign(new Error('relation does not exist'), { code: '42P01' });
    if (sql.startsWith('SELECT avatar_key')) return { rows: row ? [{ avatar_key: row.avatar_key }] : [] };
    if (sql.startsWith('SELECT')) return { rows: row ? [row] : [] };
    if (sql.includes('SET name')) {
      row = { ...(row ?? { avatar_key: null, avatar_content_type: null, avatar_version: 0 }), name: params[0] as string | null, updated_at: new Date('2026-12-25T00:00:00Z') };
      return { rows: [row] };
    }
    const [key, contentType] = params as [string | null, string | null];
    row = {
      ...(row ?? { name: null }),
      avatar_key: key,
      avatar_content_type: contentType,
      avatar_version: row ? row.avatar_version + 1 : 1,
      updated_at: new Date('2026-12-25T00:00:00Z'),
    };
    return { rows: [] };
  });
  const db = { query };
  const databases = {
    pool: jest.fn(async () => db),
    transaction: jest.fn(async (_tenant: string, work: (client: typeof db) => Promise<unknown>) => work(db)),
  } as unknown as ProfileDatabases;
  return { databases, query };
}

function fakeStorage() {
  const objects = new Map<string, Uint8Array>();
  const storage: AvatarStorage = {
    putObject: jest.fn(async ({ key, body }) => void objects.set(key, body)),
    getObject: jest.fn(async (key: string) => {
      const body = objects.get(key);
      if (!body) throw new Error('missing');
      return { body, contentType: 'application/octet-stream' };
    }),
    deleteObjects: jest.fn(async (keys: readonly string[]) => {
      keys.forEach((key) => objects.delete(key));
      return { failed: [] };
    }),
  };
  return { storage, objects };
}

describe('AssistantIdentityService', () => {
  it('chưa cấu hình hoặc DB chưa chạy migration 0084: tên ERP AI, không có ảnh', async () => {
    const { storage } = fakeStorage();
    expect(await new AssistantIdentityService(fakeDb().databases, storage).get(TENANT, '/a')).toMatchObject({ name: 'ERP AI', customName: false, avatarUrl: null });
    expect(await new AssistantIdentityService(fakeDb({ missingTable: true }).databases, storage).get(TENANT, '/a')).toMatchObject({ name: 'ERP AI' });
  });

  it('đổi tên, rỗng là về mặc định; tên sai bị từ chối', async () => {
    const { databases } = fakeDb();
    const service = new AssistantIdentityService(databases, fakeStorage().storage);
    expect(await service.saveName(TENANT, 'u1', { name: '  Trợ lý  Posotec ' }, '/a')).toMatchObject({ name: 'Trợ lý Posotec', customName: true });
    expect(await service.saveName(TENANT, 'u1', { name: '' }, '/a')).toMatchObject({ name: 'ERP AI', customName: false });
    await expect(service.saveName(TENANT, 'u1', { name: 'x'.repeat(31) }, '/a')).rejects.toBeInstanceOf(BadRequestException);
  });

  it('tải ảnh: chỉ nhận PNG/JPG/WebP theo chữ ký, lưu dưới tenants/<id>/core/assistant/, đổi ảnh thì xoá ảnh cũ và tăng phiên bản', async () => {
    const { databases } = fakeDb();
    const { storage, objects } = fakeStorage();
    let n = 0;
    const service = new AssistantIdentityService(databases, storage, () => `id${++n}`);
    await expect(service.setAvatar(TENANT, 'u1', new TextEncoder().encode('<svg/>'), '/a')).rejects.toBeInstanceOf(BadRequestException);
    const first = await service.setAvatar(TENANT, 'u1', PNG, '/a');
    expect(first.avatarUrl).toBe('/a?v=1');
    expect([...objects.keys()]).toEqual([`tenants/${TENANT}/core/assistant/id1.png`]);
    const second = await service.setAvatar(TENANT, 'u1', PNG, '/a');
    expect(second.avatarUrl).toBe('/a?v=2');
    expect([...objects.keys()]).toEqual([`tenants/${TENANT}/core/assistant/id2.png`]);
    expect((await service.avatar(TENANT))?.contentType).toBe('image/png');
    const removed = await service.removeAvatar(TENANT, 'u1', '/a');
    expect(removed.avatarUrl).toBeNull();
    expect(objects.size).toBe(0);
    expect(await service.avatar(TENANT)).toBeNull();
  });

  it('chỉ quản trị công ty được đổi', () => {
    const service = new AssistantIdentityService(fakeDb().databases, fakeStorage().storage);
    const base = { kind: 'tenant-user' as const, tenantId: TENANT, userId: 'u1', sessionId: 's', email: 'a@b.c', displayName: 'A' };
    expect(() => service.requireManager({ ...base, roles: ['tenant-admin'], permissions: [] } as never)).not.toThrow();
    expect(() => service.requireManager({ ...base, roles: ['member'], permissions: ['core.appearance.manage'] } as never)).toThrow(ForbiddenException);
  });
});

describe('AssistantIdentityController', () => {
  const tenantUser = { kind: 'tenant-user', tenantId: TENANT, userId: 'u1', roles: ['member'], permissions: [] };

  function setup(principal: Record<string, unknown> = tenantUser) {
    const access = {
      principal: jest.fn().mockResolvedValue(principal),
      authorizedPrincipal: jest.fn().mockResolvedValue(principal),
      requireCsrf: jest.fn(),
    };
    const identity = { verifyAccessToken: jest.fn().mockResolvedValue(principal) };
    const service = new AssistantIdentityService(fakeDb().databases, fakeStorage().storage);
    const controller = new AssistantIdentityController(
      access as unknown as TenantCoreAccess,
      identity as unknown as PlatformIdentityService,
      service,
    );
    return { access, identity, controller };
  }

  it('nhân viên đọc được (ảnh qua route của tenant), không đổi được', async () => {
    const { controller, access } = setup();
    expect(await controller.get({} as Request)).toMatchObject({ name: 'ERP AI' });
    await expect(controller.saveName({} as Request, { name: 'X' })).rejects.toBeInstanceOf(ForbiddenException);
    expect(access.authorizedPrincipal).toHaveBeenCalled();
    expect(access.requireCsrf).toHaveBeenCalled();
  });

  it('quản trị công ty đổi được tên', async () => {
    const { controller } = setup({ ...tenantUser, roles: ['tenant-admin'] });
    expect(await controller.saveName({} as Request, { name: 'Savi' })).toMatchObject({ name: 'Savi' });
  });

  it('route super admin: chỉ platform-admin, ghi đòi CSRF, mã doanh nghiệp phải là UUID', async () => {
    const asUser = setup();
    const request = { headers: {}, cookies: { ep_access: 't', ep_csrf: 'c' } } as unknown as Request;
    await expect(asUser.controller.adminGet(request, TENANT)).rejects.toBeInstanceOf(ForbiddenException);

    const asAdmin = setup({ kind: 'platform-admin', userId: 'p1', roles: [], permissions: [] });
    expect(await asAdmin.controller.adminGet(request, TENANT)).toMatchObject({ name: 'ERP AI' });
    await expect(asAdmin.controller.adminSaveName(request, TENANT, { name: 'X' })).rejects.toBeInstanceOf(ForbiddenException);
    const withCsrf = { headers: { 'x-csrf-token': 'c' }, cookies: { ep_access: 't', ep_csrf: 'c' } } as unknown as Request;
    expect(await asAdmin.controller.adminSaveName(withCsrf, TENANT, { name: 'Posotec AI' })).toMatchObject({ name: 'Posotec AI' });
    await expect(asAdmin.controller.adminGet(request, 'posotec')).rejects.toBeInstanceOf(BadRequestException);
  });
});
