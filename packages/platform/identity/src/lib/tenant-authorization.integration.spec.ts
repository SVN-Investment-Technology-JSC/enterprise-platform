import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createPostgresPool } from '@enterprise-platform/adapter-database';
import { TenantAuthorizationService } from './tenant-authorization.js';

function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('Missing test fixture');
  return value;
}

// Opt-in: creates and drops ONLY randomly named rbac_test_* databases.
const integration = process.env.RBAC_TEST_ADMIN_URL ? describe : describe.skip;
integration('Tenant RBAC PostgreSQL integration', () => {
  const names: string[] = [];
  const pools = new Map<string, ReturnType<typeof createPostgresPool>>();
  const adminId = randomUUID();
  const userId = randomUUID();
  const secondAdmin = randomUUID();
  let server: ReturnType<typeof createPostgresPool>;
  let service: TenantAuthorizationService;
  let migration: string;
  let defaultUserRoleMigration: string;
  let moduleAccessMigration: string;
  let userGrantsMigration: string;
  let dataScopeMigration: string;
  beforeAll(async () => {
    const databaseUrl = process.env.RBAC_TEST_ADMIN_URL;
    if (!databaseUrl) throw new Error('RBAC_TEST_ADMIN_URL is required');
    const url = new URL(databaseUrl);
    if (!['localhost', '127.0.0.1'].includes(url.hostname))
      throw new Error(
        'Integration tests require a local disposable PostgreSQL server.',
      );
    server = createPostgresPool(url.toString());
    const base = await readFile(
      resolve(
        process.cwd(),
        '../../../migrations/tenant/core/0001-core-schema.sql',
      ),
      'utf8',
    );
    migration = await readFile(
      resolve(
        process.cwd(),
        '../../../migrations/tenant/core/0005-tenant-rbac.sql',
      ),
      'utf8',
    );
    defaultUserRoleMigration = await readFile(
      resolve(
        process.cwd(),
        '../../../migrations/tenant/core/0007-default-tenant-user-role.sql',
      ),
      'utf8',
    );
    moduleAccessMigration = await readFile(
      resolve(
        process.cwd(),
        '../../../migrations/tenant/core/0011-module-access-from-actions.sql',
      ),
      'utf8',
    );
    userGrantsMigration = await readFile(
      resolve(
        process.cwd(),
        '../../../migrations/tenant/core/0013-user-permission-grants.sql',
      ),
      'utf8',
    );
    dataScopeMigration = await readFile(
      resolve(
        process.cwd(),
        '../../../migrations/tenant/core/0051-permission-data-scope.sql',
      ),
      'utf8',
    );
    const compatibility = await readFile(
      resolve(
        process.cwd(),
        '../../../migrations/tenant/core/0005-tenant-rbac-legacy-compat.sql',
      ),
      'utf8',
    );
    for (const tenant of ['a', 'b']) {
      const name = 'rbac_test_' + randomUUID().replace(/-/g, '');
      await server.query(`CREATE DATABASE "${name}"`);
      names.push(name);
      const target = new URL(url);
      target.pathname = '/' + name;
      const pool = createPostgresPool(target.toString());
      pools.set(tenant, pool);
      await pool.query(base);
      for (const [id, role] of [
        [adminId, 'tenant-admin'],
        [userId, 'tenant-user'],
        [secondAdmin, 'tenant-admin'],
      ])
        await pool.query(
          'INSERT INTO core_schema.users(id,email,full_name,password_hash,system_role) VALUES($1,$2,$3,$4,$5)',
          [id, id + '@test.local', role, 'test-only-hash', role],
        );
      await pool.query(compatibility);
      await pool.query(migration);
      await pool.query(defaultUserRoleMigration);
      await pool.query(moduleAccessMigration);
      await pool.query(userGrantsMigration);
      await pool.query(dataScopeMigration);
      await pool.query(dataScopeMigration); // Chạy lại được.
      await pool.query(compatibility); // Already-normalized DB is also a no-op.
    }
    service = new TenantAuthorizationService(async (tenant, operation) => {
      const pool = pools.get(tenant);
      if (!pool) throw new Error('Unknown tenant');
      return operation(pool);
    });
  }, 30_000);
  afterAll(async () => {
    await Promise.all([...pools.values()].map((p) => p.end()));
    if (server) {
      for (const name of names) {
        if (!/^rbac_test_[a-f0-9]{32}$/.test(name))
          throw new Error('Unsafe test database name');
        await server.query(`DROP DATABASE "${name}"`);
      }
      await server.end();
    }
  }, 30_000);

  it('backfills old admins and users but never gives tenant.manage to regular users', async () => {
    expect((await service.resolve('a', adminId)).roles).toContain(
      'tenant-admin',
    );
    const access = await service.resolve('a', userId);
    // Không còn '*' cho người dùng thường: quyền vào Quy trình đến từ action procedure.access.
    expect(access.moduleKeys).not.toContain('*');
    expect(access.moduleKeys).toContain('procedure-engine');
    expect(access.permissions).toContain('procedure.access');
    expect(access.permissions).not.toContain('tenant.manage');
  });
  it('performs permission/role CRUD, assignment, union and cache revocation', async () => {
    const p = await service.savePermission('a', adminId, {
      name: 'Readers',
      actionKeys: ['core.users.read', 'procedure.access'],
    });
    const q = await service.savePermission('a', adminId, {
      name: 'Editors',
      actionKeys: ['core.organization.update'],
    });
    const r = await service.saveRole(
      'a',
      adminId,
      { name: 'Read role', permissionIds: [p.id] },
    );
    const t = await service.saveRole(
      'a',
      adminId,
      { name: 'Edit role', permissionIds: [q.id] },
    );
    await service.assignRoles('a', adminId, userId, [r.id, t.id]);
    // Vai trò tự tạo có khóa custom-<uuid>; giao diện cần tên để hiển thị.
    const named = await service.resolve('a', userId);
    expect(named.roleNames?.[`custom-${r.id}`]).toBe('Read role');
    expect(named.roleNames?.[`custom-${t.id}`]).toBe('Edit role');
    const warm = await service.resolve('a', userId);
    // `core.organization.update` bao hàm xem tổ chức và gán người vào chức danh.
    expect(warm.permissions.sort()).toEqual([
      'core.organization.assign',
      'core.organization.read',
      'core.organization.update',
      'core.users.read',
      'procedure.access',
    ]);
    expect(
      service.allowsModule(
        'a',
        userId,
        warm,
        'procedure-engine',
        'module.access',
      ),
    ).toBe(true);
    await expect(
      service.remove('a', adminId, 'roles', r.id),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      service.remove('a', adminId, 'permissions', p.id),
    ).rejects.toMatchObject({ status: 409 });
    await service.savePermission(
      'a',
      adminId,
      { actionKeys: ['core.organization.read'] },
      p.id,
    );
    expect((await service.resolve('a', userId)).permissions).not.toContain(
      'core.users.read',
    );
    const revoked = await service.resolve('a', userId);
    expect(
      service.allowsModule(
        'a',
        userId,
        revoked,
        'procedure-engine',
        'module.access',
      ),
    ).toBe(false);
    await service.assignRoles('a', adminId, userId, []);
    await service.remove('a', adminId, 'roles', r.id);
    await service.remove('a', adminId, 'roles', t.id);
    await service.remove('a', adminId, 'permissions', p.id);
    await service.remove('a', adminId, 'permissions', q.id);
    expect((await service.resolve('a', userId)).permissions).toEqual([]);
    // Không còn vai trò nào vẫn dùng được Trợ lý (phân hệ mở cho mọi thành viên).
    const bare = await service.resolve('a', userId);
    expect(bare.moduleKeys).toContain('assistant');
    expect(service.allowsModule('a', userId, bare, 'assistant', 'module.access')).toBe(true);
    expect(service.allowsModule('a', userId, bare, 'assistant', 'hrm.employee.read')).toBe(false);
  });
  it('does not restore revoked roles when migration is rerun', async () => {
    await required(pools.get('a')).query(migration);
    expect((await service.userRoles('a', userId)).roleIds).toEqual([]);
    // Trợ lý mở cho mọi thành viên, nên luôn có trong moduleKeys.
    expect((await service.resolve('b', userId)).moduleKeys).toEqual(['procedure-engine', 'assistant']);
  });
  it('rejects cross-tenant role/permission IDs and rolls back the write', async () => {
    const foreign = await service.savePermission('b', adminId, {
      name: 'Foreign',
      actionKeys: ['core.users.read'],
    });
    await expect(
      service.saveRole(
        'a',
        adminId,
        { name: 'Invalid', permissionIds: [foreign.id] },
      ),
    ).rejects.toMatchObject({ status: 400 });
    expect(
      (await service.listRoles('a')).some((r) => r.name === 'Invalid'),
    ).toBe(false);
    await expect(
      service.savePermission(
        'a',
        adminId,
        { name: 'Foreign edit', actionKeys: ['core.users.read'] },
        foreign.id,
      ),
    ).rejects.toMatchObject({ status: 404 });
  });
  it('rejects admin-only operations by non-admin and unsupported actions', async () => {
    await expect(
      service.savePermission('a', userId, {
        name: 'Escalation',
        actionKeys: ['core.users.read'],
      }),
    ).rejects.toMatchObject({ status: 403 });
    for (const key of [
      'tenant.manage',
      'platform.manage',
      'procedure.approve',
      '*',
    ])
      await expect(
        service.savePermission('a', adminId, { name: key, actionKeys: [key] }),
      ).rejects.toMatchObject({ status: 400 });
  });
  it('protects system roles and permits assignment of the default user role', async () => {
    const roles = await service.listRoles('a');
    const admin = required(roles.find((r) => r.key === 'tenant-admin'));
    const defaultUser = required(roles.find((r) => r.key === 'tenant-user'));
    await expect(
      service.remove('a', adminId, 'roles', admin.id),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      service.saveRole('a', adminId, { name: 'Changed' }, admin.id),
    ).rejects.toMatchObject({ status: 409 });
    await service.assignRoles('a', adminId, userId, [defaultUser.id]);
    expect((await service.userRoles('a', userId)).roleIds).toEqual([
      defaultUser.id,
    ]);
    await service.assignRoles('a', adminId, userId, []);
  });
  it('serializes concurrent admin removal and leaves an active admin', async () => {
    const results = await Promise.allSettled([
      service.assignRoles('a', adminId, adminId, []),
      service.assignRoles('a', secondAdmin, secondAdmin, []),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const remaining = await required(pools.get('a')).query(
      "SELECT ur.user_id FROM core_schema.user_roles ur JOIN core_schema.roles r ON r.id=ur.role_id WHERE r.key='tenant-admin'",
    );
    expect(remaining.rowCount).toBe(1);
    const actor = remaining.rows[0].user_id as string;
    await expect(
      service.mutate('a', actor, async (client) => {
        await client.query(
          "UPDATE core_schema.users SET status='disabled' WHERE id=$1",
          [actor],
        );
        await service.assertAdminRemains(client);
      }),
    ).rejects.toMatchObject({ status: 409 });
    expect((await service.resolve('a', actor)).roles).toContain('tenant-admin');
  });
  it('persists module permissions and immediately revokes grants across replicas', async () => {
    const p = await service.savePermission('b', adminId, {
      name: 'Module operations',
      actionKeys: ['inventory.manage', 'maintenance.read', 'procedure.instance.create'],
    });
    const r = await service.saveRole('b', adminId, { name: 'Operator', permissionIds: [p.id] });
    await service.assignRoles('b', adminId, userId, [r.id]);
    const replica = new TenantAuthorizationService(async (tenant, operation) => operation(required(pools.get(tenant))));
    const before = await replica.resolve('b', userId);
    // Module được vào suy từ action, không cần cấp riêng.
    expect(before.moduleKeys).toEqual(expect.arrayContaining(['inventory', 'maintenance', 'procedure-engine']));
    expect(replica.allowsModule('b', userId, before, 'inventory', 'inventory.transaction.write')).toBe(true);
    expect(replica.allowsModule('b', userId, before, 'maintenance', 'maintenance.manage')).toBe(false);
    expect(replica.allowsModule('b', userId, before, 'procedure-engine', 'procedure.definition.manage')).toBe(false);
    await service.savePermission('b', adminId, { name: 'Module operations', actionKeys: ['inventory.read'] }, p.id);
    const after = await replica.resolve('b', userId);
    expect(after.authorizationRevision).not.toBe(before.authorizationRevision);
    expect(after.moduleKeys).not.toContain('procedure-engine');
    expect(replica.allowsModule('b', userId, after, 'inventory', 'inventory.transaction.write')).toBe(false);
    expect(replica.allowsModule('b', userId, after, 'inventory', 'inventory.read')).toBe(true);
    expect(replica.allowsModule('b', userId, after, 'procedure-engine', 'procedure.instance.create')).toBe(false);
    await service.assignRoles('b', adminId, userId, []);
  });
  it('does not let a delegated user editor take over a disabled admin account', async () => {
    const actor = (await service.resolve('a', adminId)).roles.includes(
      'tenant-admin',
    )
      ? adminId
      : secondAdmin;
    const p = await service.savePermission('a', actor, {
      name: 'User editor',
      actionKeys: ['core.users.update'],
    });
    const r = await service.saveRole(
      'a',
      actor,
      { name: 'Delegated editor', permissionIds: [p.id] },
    );
    await service.assignRoles('a', actor, userId, [r.id]);
    const disabledAdminId = randomUUID();
    await required(pools.get('a')).query(
      "INSERT INTO core_schema.users(id,email,full_name,password_hash,system_role,status,is_active) VALUES($1,$2,'Disabled admin','test-only-hash','tenant-admin','disabled',false)",
      [disabledAdminId, disabledAdminId + '@test.local'],
    );
    await required(pools.get('a')).query(
      "INSERT INTO core_schema.user_roles SELECT $1,id FROM core_schema.roles WHERE key='tenant-admin'",
      [disabledAdminId],
    );
    await expect(
      service.mutate(
        'a',
        userId,
        (client) => service.protectAdmin(client, disabledAdminId, userId),
        'core.users.update',
      ),
    ).rejects.toMatchObject({ status: 403 });
  });
  it('grants extra actions directly to a user: union, revision fence, delegation, audit', async () => {
    // Test trước chỉ để lại một quản trị viên; lấy đúng người đó làm người thao tác.
    const actor = (await service.resolve('a', adminId)).roles.includes('tenant-admin') ? adminId : secondAdmin;
    // Bỏ vai trò do test trước gán để thấy rõ quyền chỉ đến từ phần bổ sung.
    await service.assignRoles('a', actor, userId, []);
    const replica = new TenantAuthorizationService(async (tenant, operation) => operation(required(pools.get(tenant))));
    const before = await replica.resolve('a', userId);
    expect(before.permissions).not.toContain('core.users.update');
    await expect(
      service.setUserPermissionGrants('a', userId, userId, ['core.users.update']),
    ).rejects.toMatchObject({ status: 403 });
    for (const bad of [['tenant.manage'], ['*'], ['unknown.action']])
      await expect(
        service.setUserPermissionGrants('a', actor, userId, bad),
      ).rejects.toMatchObject({ status: 400 });
    await expect(
      service.setUserPermissionGrants('a', actor, actor, ['core.users.read']),
    ).rejects.toMatchObject({ status: 409 });
    const first = await service.setUserPermissionGrants('a', actor, userId, ['core.users.update', 'core.users.read']);
    expect(first.actionKeys).toEqual(['core.users.read', 'core.users.update']);
    const after = await replica.resolve('a', userId);
    expect(after.authorizationRevision).not.toBe(before.authorizationRevision);
    expect(after.permissions).toEqual(expect.arrayContaining(['core.users.read', 'core.users.update']));
    // Có quyền bổ sung core.users.update thì qua được mutate dù không có vai trò nào.
    await expect(service.mutate('a', userId, async () => 'ok', 'core.users.update')).resolves.toBe('ok');
    // Khoá không đổi giữ nguyên granted_at/granted_by.
    const second = await service.setUserPermissionGrants('a', actor, userId, ['core.users.update']);
    expect(second.grants[0]).toEqual(first.grants.find((g) => g.actionKey === 'core.users.update'));
    expect((await service.userPermissionGrants('a', userId)).actionKeys).toEqual(['core.users.update']);
    await service.setUserPermissionGrants('a', actor, userId, []);
    expect((await replica.resolve('a', userId)).permissions).not.toContain('core.users.update');
    await expect(service.mutate('a', userId, async () => 'ok', 'core.users.update')).rejects.toMatchObject({ status: 403 });
    const audit = await required(pools.get('a')).query(
      "SELECT after_data FROM core_schema.authorization_audit WHERE operation='user.permissions.replace' AND subject_id=$1 ORDER BY created_at",
      [userId],
    );
    expect(audit.rowCount).toBeGreaterThanOrEqual(3);
  });
  it('phạm vi dữ liệu: gán theo vai trò, giữ khi đổi tên, ngoại lệ theo người, hợp các lần cấp', async () => {
    const actor = (await service.resolve('a', adminId)).roles.includes('tenant-admin') ? adminId : secondAdmin;
    const KEY = 'workspace.project.view_scope';
    const spec = { mode: 'sources', sources: [{ kind: 'reports' }, { kind: 'own_unit' }] } as const;
    const replica = new TenantAuthorizationService(async (tenant, operation) => operation(required(pools.get(tenant))));
    await service.assignRoles('a', actor, userId, []);
    await service.setUserPermissionGrants('a', actor, userId, []);

    const viewer = await service.savePermission('a', actor, { name: 'Xem dự án theo phạm vi', actionKeys: [KEY] });
    const role = await service.saveRole('a', actor, { name: 'Tầng giữa', permissionIds: [viewer.id], permissionScopes: { [viewer.id]: spec } });
    await service.assignRoles('a', actor, userId, [role.id]);

    // Quyền hiệu lực mang đúng phạm vi của vai trò; quyền hẹp kéo theo vẫn có.
    const first = await replica.resolve('a', userId);
    expect(first.permissions).toEqual(expect.arrayContaining([KEY, 'workspace.read']));
    expect(first.permissionScopes?.[KEY]).toEqual([spec]);
    expect((await service.listRoles('a')).find((r) => r.id === role.id)?.permissionScopes).toEqual({ [viewer.id]: spec });

    // Đổi tên vai trò mà không gửi phạm vi: phạm vi giữ nguyên (đường lưu xoá rồi chèn lại không được làm mất nó).
    await service.saveRole('a', actor, { name: 'Tầng giữa (đổi tên)', permissionIds: [viewer.id] }, role.id);
    expect((await replica.resolve('a', userId)).permissionScopes?.[KEY]).toEqual([spec]);

    // Phạm vi sai dạng bị từ chối và không ghi gì.
    for (const bad of [{ [viewer.id]: { mode: 'everything' } }, { [viewer.id]: { mode: 'sources', sources: [] } }, 'all'])
      await expect(
        service.saveRole('a', actor, { name: 'Tầng giữa', permissionIds: [viewer.id], permissionScopes: bad }, role.id),
      ).rejects.toMatchObject({ status: 400 });
    expect((await replica.resolve('a', userId)).permissionScopes?.[KEY]).toEqual([spec]);

    // Ngoại lệ theo người: hợp với phạm vi của vai trò; action không nhận phạm vi thì từ chối.
    await expect(
      service.setUserPermissionGrants('a', actor, userId, ['core.users.read'], { 'core.users.read': { mode: 'all' } }),
    ).rejects.toMatchObject({ status: 400 });
    const exception = { mode: 'sources', sources: [{ kind: 'units', unitIds: ['00000000-0000-4000-8000-0000000000aa'] }] } as const;
    const granted = await service.setUserPermissionGrants('a', actor, userId, [KEY], { [KEY]: exception });
    expect(granted.grants.find((g) => g.actionKey === KEY)?.scope).toEqual(exception);
    expect((await replica.resolve('a', userId)).permissionScopes?.[KEY]).toEqual(expect.arrayContaining([spec, exception]));
    // Gửi lại danh sách khoá mà không gửi phạm vi: phạm vi cũ giữ nguyên.
    expect((await service.setUserPermissionGrants('a', actor, userId, [KEY])).grants[0]?.scope).toEqual(exception);

    // Đặt về theo quy tắc phân hệ (null) và bỏ khỏi vai trò: không còn phạm vi nào nới ra.
    await service.setUserPermissionGrants('a', actor, userId, [KEY], { [KEY]: null });
    await service.saveRole('a', actor, { name: 'Tầng giữa', permissionIds: [viewer.id], permissionScopes: { [viewer.id]: null } }, role.id);
    expect((await replica.resolve('a', userId)).permissionScopes?.[KEY]).toEqual([{ mode: 'module_default' }, { mode: 'module_default' }]);

    // Quản trị tenant đã có toàn quyền nên không có bản đồ phạm vi.
    expect((await replica.resolve('a', actor)).permissionScopes).toBeUndefined();
    await service.assignRoles('a', actor, userId, []);
    await service.setUserPermissionGrants('a', actor, userId, []);
  });
  it('đọc lịch sử phân quyền của người dùng: mới nhất trước, có tên người thao tác', async () => {
    const actor = (await service.resolve('a', adminId)).roles.includes('tenant-admin') ? adminId : secondAdmin;
    await service.assignRoles('a', actor, userId, []);
    await service.setUserPermissionGrants('a', actor, userId, ['core.users.read']);
    const entries = await service.userAuthorizationHistory('a', userId);
    expect(entries.length).toBeGreaterThanOrEqual(2);
    expect(entries.length).toBeLessThanOrEqual(100);
    expect(entries[0]).toMatchObject({
      operation: 'user.permissions.replace',
      actorId: actor,
      after: { actionKeys: ['core.users.read'] },
    });
    expect(typeof entries[0].actorName).toBe('string');
    expect(typeof entries[0].createdAt).toBe('string');
    const times = entries.map((e) => Date.parse(e.createdAt));
    expect(times).toEqual([...times].sort((x, y) => y - x));
    expect(entries.every((e) => ['user.roles.replace', 'user.permissions.replace'].includes(e.operation))).toBe(true);
    expect(JSON.stringify(entries)).not.toContain('password');
    await expect(service.userAuthorizationHistory('a', randomUUID())).rejects.toMatchObject({ status: 404 });
    await service.setUserPermissionGrants('a', actor, userId, []);
  });
  it('records before/after authorization changes without secrets', async () => {
    const audit = await required(pools.get('a')).query(
      'SELECT operation,before_data,after_data FROM core_schema.authorization_audit',
    );
    expect(audit.rowCount).toBeGreaterThan(5);
    expect(JSON.stringify(audit.rows)).not.toContain('password_hash');
  });
});
