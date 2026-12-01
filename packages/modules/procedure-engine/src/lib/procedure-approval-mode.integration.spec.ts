/**
 * Nhiều người duyệt trên PostgreSQL thật: `approvalMode` và quyết định từng người đi trong bản chụp JSON (không cần
 * migration); hai người bấm duyệt cùng lúc được xử lý lần lượt nhờ khoá hàng của state (SELECT ... FOR UPDATE), bước
 * xong đúng một lần.
 *
 * Chạy khi đặt `PROCEDURE_TEST_ADMIN_URL` (PostgreSQL cục bộ dùng xong bỏ, chỉ nhận localhost); không có thì bỏ qua cả
 * file. Dựng DB tạm như `procedure-instance-signals.integration.spec.ts`.
 */
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import {
  createPostgresPool,
  type PostgresPoolRegistry,
  type TenantDatabaseRegistry,
} from '@enterprise-platform/adapter-database';
import type { Pool } from 'pg';
import { ProcedureEngineApplication } from './application/procedure-engine.application.js';
import type { ProcedureActor } from './domain/procedure-authorization.js';
import { PostgresProcedureStore } from './infrastructure/postgres-procedure-store.js';

/** Hồ sơ người dùng tự mở phải gắn dự án (luật bắt buộc chọn dự án). */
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
const SELLER = randomUUID();
const APPROVER = randomUUID();
const APPROVER_2 = randomUUID();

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
const seller = person(SELLER);
const approver = person(APPROVER);
const approver2 = person(APPROVER_2);

integration('Nhiều người duyệt (PostgreSQL)', () => {
  let adminPool: Pool;
  let pool: Pool;
  let databaseName: string;
  let application: ProcedureEngineApplication;
  const definitionIds: Record<'any' | 'all', string> = { any: '', all: '' };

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
    const store = new PostgresProcedureStore(
      { require: () => ({ tenantId: TENANT }) } as unknown as TenantDatabaseRegistry,
      { forTenant: async () => pool } as unknown as PostgresPoolRegistry,
    );
    application = new ProcedureEngineApplication(store, { now: () => new Date() }, { next: () => randomUUID() });
    for (const mode of ['any', 'all'] as const) {
      const draft = await application.createDefinition(admin, {
        code: `IT-MULTI-${mode.toUpperCase()}`,
        name: `Hai người duyệt (${mode})`,
        kind: 'process',
        category: 'technical',
        steps: [
          { key: 'SUBMIT', order: 1, name: 'Trình duyệt', assignments: [{ role: 'S', subjectType: 'user', subjectId: SELLER }] },
          {
            key: 'APPROVE',
            order: 2,
            name: 'Duyệt',
            approvalMode: mode,
            assignments: [
              { role: 'A', subjectType: 'user', subjectId: APPROVER, subjectLabel: 'Người duyệt 1' },
              { role: 'A', subjectType: 'user', subjectId: APPROVER_2, subjectLabel: 'Người duyệt 2' },
            ],
          },
        ],
      });
      definitionIds[mode] = (await application.publishDefinition(admin, draft.id)).id;
    }
  }, 60_000);

  afterAll(async () => {
    if (pool) await pool.end();
    if (adminPool) {
      if (/^procedure_test_[a-f0-9]{32}$/.test(databaseName ?? '')) {
        await adminPool.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      }
      await adminPool.end();
    }
  }, 60_000);

  const open = async (mode: 'any' | 'all') => {
    const created = await application.startInstance(seller, {
      workspaceLink: TEST_WORKSPACE_LINK,
      definitionId: definitionIds[mode],
      title: `Hai người duyệt ${mode}`,
      idempotencyKey: randomUUID(),
    });
    await application.applyAction(seller, created.id, { action: 'complete', idempotencyKey: randomUUID() });
    return created.id;
  };
  const stored = async (id: string) =>
    (
      await pool.query<{ snapshot: { status: string; steps: { key: string; status: string; approvalMode?: string; stageDecisions?: { userId: string }[] }[] } }>(
        'SELECT snapshot FROM procedure_schema.instances WHERE id = $1',
        [id],
      )
    ).rows[0]?.snapshot;
  const approveBoth = (id: string) =>
    Promise.allSettled([
      application.applyAction(approver, id, { action: 'approve', idempotencyKey: randomUUID() }),
      application.applyAction(approver2, id, { action: 'approve', idempotencyKey: randomUUID() }),
    ]);

  it('tất cả phải duyệt: hai người bấm cùng lúc đều được ghi, bước xong đúng một lần', async () => {
    const id = await open('all');
    const results = await approveBoth(id);
    expect(results.map((item) => item.status)).toEqual(['fulfilled', 'fulfilled']);
    const snapshot = await stored(id);
    expect(snapshot?.status).toBe('completed');
    const step = snapshot?.steps.find((item) => item.key === 'APPROVE');
    expect(step?.approvalMode).toBe('all');
    expect(step?.stageDecisions?.map((item) => item.userId).sort()).toEqual([APPROVER, APPROVER_2].sort());
    const completed = await pool.query(
      `SELECT count(*)::int AS n FROM integration_schema.outbox_events WHERE aggregate_id = $1 AND event_type = 'procedure.instance.completed'`,
      [id],
    );
    expect(completed.rows[0]?.n).toBe(1);
  }, 60_000);

  it('một người là đủ: hai người bấm cùng lúc, đúng một người thắng, người còn lại nhận xung đột', async () => {
    const id = await open('any');
    const results = await approveBoth(id);
    expect(results.filter((item) => item.status === 'fulfilled')).toHaveLength(1);
    const failed = results.find((item) => item.status === 'rejected') as PromiseRejectedResult;
    expect(failed.reason).toMatchObject({ code: 'conflict' });
    const snapshot = await stored(id);
    expect(snapshot?.status).toBe('completed');
    expect(snapshot?.steps.find((item) => item.key === 'APPROVE')?.stageDecisions).toHaveLength(1);
  }, 60_000);
});
