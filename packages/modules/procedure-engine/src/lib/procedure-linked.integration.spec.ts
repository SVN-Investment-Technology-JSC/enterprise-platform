/**
 * Hồ sơ nối tiếp kế thừa người khởi tạo, ghi xuống PostgreSQL thật: cấu hình `linkedOptions` nằm trong bản chụp phiên
 * bản và bản chiếu `steps.config`, hồ sơ con mang nguồn `linked_procedure`, người khởi tạo cha, thuộc tính đã chép, và
 * nhật ký của cả hai hồ sơ ghi được (khoá chống trùng của bảng `actions` không đụng nhau).
 *
 * Chạy khi đặt `PROCEDURE_TEST_ADMIN_URL` (PostgreSQL cục bộ dùng xong bỏ, chỉ nhận localhost); không có thì bỏ qua cả file.
 */
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import {
  createPostgresPool,
  type PostgresPoolRegistry,
  type TenantDatabaseRegistry,
} from '@enterprise-platform/adapter-database';
import {
  PROCEDURE_EVERYONE_SUBJECT_ID,
  type CreateProcedureDefinitionRequest,
} from '@enterprise-platform/contracts-procedure-engine';
import type { Pool } from 'pg';
import { ProcedureEngineApplication } from './application/procedure-engine.application.js';
import type { ProcedureActor } from './domain/procedure-authorization.js';
import { PostgresProcedureStore } from './infrastructure/postgres-procedure-store.js';

const TEST_WORKSPACE_LINK = { projectId: '0a0a0a0a-0000-4000-8000-00000000d001', projectCode: 'DA-TEST' };
const ADMIN_URL_ENV = 'PROCEDURE_TEST_ADMIN_URL';
const integration = process.env[ADMIN_URL_ENV] ? describe : describe.skip;

const MIGRATIONS = resolve(process.cwd(), '../../../migrations');
const CORE_PREREQUISITES = [
  'tenant/core/0001-core-schema.sql',
  'tenant/core/0002-organization-soft-delete.sql',
  'tenant/core/0003-organization-tree-layout.sql',
  'tenant/core/0004-organization-category.sql',
  'tenant/core/0005-organization-head-position.sql',
];

const TENANT = randomUUID();
const person = (userId: string, overrides: Partial<ProcedureActor> = {}): ProcedureActor => ({
  tenantId: TENANT,
  userId,
  displayName: `Người ${userId.slice(0, 4)}`,
  membershipId: userId,
  canDesign: false,
  canPublish: false,
  canCreateInstances: true,
  isOverride: false,
  organizationUnitIds: [],
  positionIds: [],
  ...overrides,
});
const admin = person(randomUUID(), { canDesign: true, canPublish: true, isOverride: true });
const employee = person(randomUUID());
const accountant = person(randomUUID());

const EVERYONE_S = { role: 'S', subjectType: 'everyone', subjectId: PROCEDURE_EVERYONE_SUBJECT_ID } as const;
const money = (code: string) => ({ id: randomUUID(), code, name: code, type: 'money', required: false }) as const;

const settlement: CreateProcedureDefinitionRequest = {
  code: 'IT-5B',
  name: 'Quyết toán tạm ứng',
  kind: 'process',
  category: 'finance',
  attributes: [money('so_tien'), money('so_tien_tam_ung')],
  steps: [
    { key: 'LAP', order: 1, name: 'Lập quyết toán', assignments: [EVERYONE_S] },
    { key: 'KT', order: 2, name: 'Kế toán kiểm tra', assignments: [{ role: 'R', subjectType: 'user', subjectId: accountant.userId }] },
  ],
};
const advance = (linkedDefinitionId: string): CreateProcedureDefinitionRequest => ({
  code: 'IT-5A',
  name: 'Tạm ứng',
  kind: 'process',
  category: 'finance',
  attributes: [money('so_tien')],
  steps: [
    { key: 'LAP', order: 1, name: 'Lập đề nghị', assignments: [EVERYONE_S] },
    {
      key: 'CHI',
      order: 2,
      name: 'Chi tạm ứng',
      assignments: [{ role: 'R', subjectType: 'user', subjectId: accountant.userId }],
      linkedDefinitionId,
      linkedOptions: {
        initiator: 'parent_initiator',
        attributeMap: [
          { from: 'so_tien', to: null },
          { from: 'so_tien', to: 'so_tien_tam_ung' },
        ],
      },
    },
  ],
});

integration('Hồ sơ nối tiếp kế thừa người khởi tạo (PostgreSQL)', () => {
  let adminPool: Pool;
  let pool: Pool;
  let databaseName: string;
  let store: PostgresProcedureStore;

  beforeAll(async () => {
    const url = new URL(process.env[ADMIN_URL_ENV] ?? '');
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Only local disposable PostgreSQL is allowed');
    databaseName = 'procedure_test_' + randomUUID().replace(/-/g, '');
    adminPool = createPostgresPool(url.toString());
    await adminPool.query(`CREATE DATABASE "${databaseName}"`);
    url.pathname = '/' + databaseName;
    pool = createPostgresPool(url.toString());
    await pool.query(await readFile(resolve(MIGRATIONS, 'tenant/0001-integration.sql'), 'utf8'));
    for (const file of CORE_PREREQUISITES) await pool.query(await readFile(resolve(MIGRATIONS, file), 'utf8'));
    const directory = resolve(MIGRATIONS, 'tenant/procedure');
    for (const file of (await readdir(directory)).filter((name) => name.endsWith('.sql')).sort()) {
      await pool.query(await readFile(resolve(directory, file), 'utf8'));
    }
    store = new PostgresProcedureStore(
      { require: () => ({ tenantId: TENANT }) } as unknown as TenantDatabaseRegistry,
      { forTenant: async () => pool } as unknown as PostgresPoolRegistry,
    );
  }, 120_000);

  afterAll(async () => {
    if (pool) await pool.end();
    if (adminPool) {
      if (/^procedure_test_[a-f0-9]{32}$/.test(databaseName ?? '')) {
        await adminPool.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      }
      await adminPool.end();
    }
  }, 60_000);

  it('lưu cấu hình, mở hồ sơ con do người khởi tạo cha khởi tạo, chép thuộc tính và liên kết hai chiều', async () => {
    const application = new ProcedureEngineApplication(store, { now: () => new Date() }, { next: () => randomUUID() });
    const child = await application.publishDefinition(admin, (await application.createDefinition(admin, settlement)).id);
    const parentDefinition = await application.publishDefinition(
      admin,
      (await application.createDefinition(admin, advance(child.id))).id,
    );
    const config = await pool.query(
      `SELECT s.config FROM procedure_schema.steps s
         JOIN procedure_schema.definitions d ON d.current_version_id = s.version_id
        WHERE d.id = $1 AND s.step_key = 'CHI'`,
      [parentDefinition.id],
    );
    expect(config.rows[0].config.linkedOptions).toMatchObject({ initiator: 'parent_initiator' });

    const started = await application.startInstance(employee, {
      workspaceLink: TEST_WORKSPACE_LINK,
      definitionId: parentDefinition.id,
      title: 'Tạm ứng',
      idempotencyKey: randomUUID(),
      attributeValues: { 'process:so_tien': { type: 'money', value: 3_000_000 } },
    });
    await application.applyAction(employee, started.id, { action: 'complete', idempotencyKey: randomUUID() });
    await application.applyAction(accountant, started.id, { action: 'complete', idempotencyKey: randomUUID() });

    // Đọc lại bằng một ứng dụng mới: mọi thứ phải đến từ DB.
    const fresh = new ProcedureEngineApplication(store, { now: () => new Date() }, { next: () => randomUUID() });
    const row = (
      await pool.query(
        `SELECT id, initiated_by::text AS initiated_by, source_type, source_id::text AS source_id
           FROM procedure_schema.instances WHERE source_id = $1`,
        [started.id],
      )
    ).rows;
    expect(row).toEqual([
      expect.objectContaining({ initiated_by: employee.userId, source_type: 'linked_procedure', source_id: started.id }),
    ]);
    const opened = await fresh.getInstance(employee, row[0].id);
    expect(opened.attributeValues?.['process:so_tien_tam_ung']?.value).toEqual({ type: 'money', value: 3_000_000 });
    expect(opened.attributeValues?.['process:so_tien']).toBeUndefined();
    expect(opened.linkedFrom).toMatchObject({ instanceId: started.id, canView: true, status: 'completed' });
    expect(opened.authorization?.myRoles).toContain('S');
    const parent = await fresh.getInstance(employee, started.id);
    expect(parent.linkedChildren).toEqual([expect.objectContaining({ instanceId: opened.id, status: 'running' })]);
    expect(parent.activity.some((entry) => entry.summary.includes(`đã mở hồ sơ ${opened.code}`))).toBe(true);

    // Người khởi tạo gửi bước S của hồ sơ con được.
    const sent = await fresh.applyAction(employee, opened.id, { action: 'complete', idempotencyKey: randomUUID() });
    expect(sent.steps.find((step) => step.key === 'KT')?.status).not.toBe('pending');
  }, 60_000);
});
