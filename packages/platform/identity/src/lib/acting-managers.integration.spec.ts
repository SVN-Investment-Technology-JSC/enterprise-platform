import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createPostgresPool } from '@enterprise-platform/adapter-database';
import { PlatformIdentityService } from './platform-identity.service.js';

jest.mock('jose', () => ({
  exportJWK: jest.fn(),
  generateKeyPair: jest.fn(),
  importPKCS8: jest.fn(),
  importSPKI: jest.fn(),
  jwtVerify: jest.fn(),
  SignJWT: jest.fn(),
}));

// Opt-in: tạo và xoá CHỈ database ngẫu nhiên tên acting_test_*.
const integration = process.env.RBAC_TEST_ADMIN_URL ? describe : describe.skip;
integration('Quản lý trực tiếp tạm thời (core 0028) trên PostgreSQL', () => {
  const databaseName = 'acting_test_' + randomUUID().replace(/-/g, '');
  const tenantId = randomUUID();
  const treeId = randomUUID();
  const unitId = randomUUID();
  const posStaff = randomUUID();
  const posLead = randomUUID();
  const posPm = randomUUID();
  const staff = randomUUID();
  const lead = randomUUID();
  const pm = randomUUID();
  const other = randomUUID();
  const orderA = randomUUID();
  const orderB = randomUUID();
  let admin: ReturnType<typeof createPostgresPool>;
  let pool: ReturnType<typeof createPostgresPool>;
  let service: PlatformIdentityService;
  let withMigration = true;

  beforeAll(async () => {
    const url = new URL(process.env.RBAC_TEST_ADMIN_URL!);
    if (!['localhost', '127.0.0.1'].includes(url.hostname))
      throw new Error('Integration tests require a local disposable PostgreSQL server.');
    admin = createPostgresPool(url.toString());
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    url.pathname = '/' + databaseName;
    pool = createPostgresPool(url.toString());
    await pool.query(await readFile(resolve(process.cwd(), '../../../migrations/tenant/0001-integration.sql'), 'utf8'));
    for (const file of [
      '0001-core-schema.sql',
      '0002-organization-soft-delete.sql',
      '0003-organization-tree-layout.sql',
      '0004-organization-category.sql',
      '0005-organization-head-position.sql',
      '0006-employees.sql',
      '0006-position-reports-to.sql',
      '0007-org-hrm-bridge.sql',
      '0009-assignment-source-decision.sql',
      '0010-outbox-envelope-and-node-types.sql',
    ])
      await pool.query(await readFile(resolve(process.cwd(), '../../../migrations/tenant/core', file), 'utf8'));
    for (const [id, name] of [
      [staff, 'Nhân viên'],
      [lead, 'Trưởng phòng'],
      [pm, 'Chủ nhiệm dự án'],
      [other, 'Người khác'],
    ])
      await pool.query(
        `INSERT INTO core_schema.users (id, full_name, email, password_hash) VALUES ($1, $2, $3, 'x')`,
        [id, name, `${id}@test.local`],
      );
    await pool.query(`INSERT INTO core_schema.organization_trees (id, code, name, is_primary) VALUES ($1, 'main', 'Chính', true)`, [treeId]);
    await pool.query(
      `INSERT INTO core_schema.organization_nodes (id, tree_id, category, code, name) VALUES ($1, $2, 'unit', 'KT', 'Kỹ thuật')`,
      [unitId, treeId],
    );
    for (const [id, code, name] of [
      [posLead, 'TP', 'Trưởng phòng KT'],
      [posStaff, 'NV', 'Nhân viên KT'],
      [posPm, 'PM', 'Chủ nhiệm dự án'],
    ])
      await pool.query(
        `INSERT INTO core_schema.organization_nodes (id, tree_id, parent_id, category, code, name) VALUES ($1, $2, $3, 'position', $4, $5)`,
        [id, treeId, unitId, code, name],
      );
    await pool.query(`UPDATE core_schema.organization_nodes SET reports_to_position_id = $1 WHERE id = $2`, [posLead, posStaff]);
    for (const [user, node] of [
      [staff, posStaff],
      [lead, posLead],
      [pm, posPm],
    ])
      await pool.query(
        `INSERT INTO core_schema.organization_node_assignments (id, node_id, user_id, is_primary, status) VALUES (gen_random_uuid(), $1, $2, true, 'active')`,
        [node, user],
      );
    service = Object.create(PlatformIdentityService.prototype) as PlatformIdentityService;
    (service as unknown as Record<string, unknown>)['withTenantCoreDatabase'] = (
      _tenantId: string,
      operation: (p: typeof pool) => Promise<unknown>,
    ) => operation(pool);
  }, 60_000);

  afterAll(async () => {
    await pool?.end();
    if (admin) {
      if (!/^acting_test_[a-f0-9]{32}$/.test(databaseName)) throw new Error('Invalid test database');
      await admin.query(`DROP DATABASE IF EXISTS "${databaseName}"`);
      await admin.end();
    }
  }, 30_000);

  const command = (over: Record<string, unknown> = {}) => ({
    sourceType: 'hrm_secondment',
    sourceId: orderA,
    userId: staff,
    managerUserId: pm,
    fromDate: '2026-12-05',
    toDate: '2026-12-20',
    status: 'active',
    ...over,
  });

  it('chưa chạy migration 0028: chuỗi quản lý giữ như cũ, ghi báo 503 tiếng Việt', async () => {
    withMigration = false;
    const chain = await service.managerChain(tenantId, staff, undefined, '2026-12-10');
    expect(chain.chain.map((link) => link.holderUserIds)).toEqual([[lead]]);
    await expect(service.applyActingManager(tenantId, command())).rejects.toMatchObject({ status: 503 });
    expect(await service.actingManagers(tenantId, {})).toEqual([]);
  });

  it('áp migration 0028 rồi ghi QLTT: trong khoảng ngày QLTT đứng đầu chuỗi, ngoài khoảng quay về quản lý cũ', async () => {
    await pool.query(await readFile(resolve(process.cwd(), '../../../migrations/tenant/core/0028-acting-managers.sql'), 'utf8'));
    // Chạy lại được (idempotent).
    await pool.query(await readFile(resolve(process.cwd(), '../../../migrations/tenant/core/0028-acting-managers.sql'), 'utf8'));
    withMigration = true;
    const saved = await service.applyActingManager(tenantId, command());
    expect(saved).toMatchObject({ userId: staff, managerUserId: pm, fromDate: '2026-12-05', toDate: '2026-12-20', status: 'active' });
    const inside = await service.managerChain(tenantId, staff, undefined, '2026-12-10');
    expect(inside.chain[0]).toMatchObject({ holderUserIds: [pm], actingUserId: pm, positionId: posPm });
    expect(inside.chain[1]).toMatchObject({ holderUserIds: [lead] });
    for (const day of ['2026-12-04', '2026-12-21']) {
      const outside = await service.managerChain(tenantId, staff, undefined, day);
      expect(outside.chain.map((link) => link.holderUserIds)).toEqual([[lead]]);
      expect(outside.chain[0]?.actingUserId).toBeUndefined();
    }
    // Hai đầu khoảng được tính.
    expect((await service.managerChain(tenantId, staff, undefined, '2026-12-05')).chain[0]?.actingUserId).toBe(pm);
    expect((await service.managerChain(tenantId, staff, undefined, '2026-12-20')).chain[0]?.actingUserId).toBe(pm);
  });

  it('ghi lại cùng chứng từ là cập nhật (đổi ngày), không thêm dòng', async () => {
    await service.applyActingManager(tenantId, command({ toDate: '2026-12-31' }));
    const rows = await service.actingManagers(tenantId, { userId: staff });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ toDate: '2026-12-31' });
  });

  it('không cho hai lệnh hiệu lực chồng ngày cho cùng nhân viên', async () => {
    await expect(
      service.applyActingManager(tenantId, command({ sourceId: orderB, managerUserId: other, fromDate: '2026-12-30', toDate: '2027-01-10' })),
    ).rejects.toMatchObject({ status: 409 });
    // Không chồng ngày thì được.
    await expect(
      service.applyActingManager(tenantId, command({ sourceId: orderB, managerUserId: other, fromDate: '2027-01-01', toDate: '2027-01-10' })),
    ).resolves.toMatchObject({ managerUserId: other });
  });

  it('huỷ thì gỡ QLTT ngay, chuỗi về quản lý cũ', async () => {
    await service.applyActingManager(tenantId, command({ status: 'cancelled', toDate: '2026-12-31' }));
    const chain = await service.managerChain(tenantId, staff, undefined, '2026-12-10');
    expect(chain.chain.map((link) => link.holderUserIds)).toEqual([[lead]]);
    expect(await service.actingManagers(tenantId, { onDate: '2026-12-10' })).toEqual([]);
  });

  it('dữ liệu sai báo 400 tiếng Việt: QLTT là chính nhân viên, đến ngày trước từ ngày', async () => {
    await expect(service.applyActingManager(tenantId, command({ managerUserId: staff }))).rejects.toMatchObject({ status: 400 });
    await expect(service.applyActingManager(tenantId, command({ fromDate: '2026-12-20', toDate: '2026-12-01' }))).rejects.toMatchObject({
      status: 400,
    });
    expect(withMigration).toBe(true);
  });
});
