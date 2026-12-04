import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Pool } from 'pg';
import { PostgresNotificationScheduler } from '@enterprise-platform/module-notifications';
import { PostgresNotificationScheduleSource } from './notification-schedule-source';

const adminUrl = process.env.WORKSPACE_TEST_ADMIN_URL;
const root = resolve(process.cwd(), '../..');

(adminUrl ? describe : describe.skip)('tin công việc mỗi sáng (PostgreSQL)', () => {
  const databaseName = `notify_test_${randomUUID().replace(/-/g, '')}`;
  const [an, binh, chi, project, archived] = Array.from({ length: 5 }, () => randomUUID());
  let admin: Pool;
  let pool: Pool;

  beforeAll(async () => {
    const url = new URL(adminUrl as string);
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Only local disposable PostgreSQL is allowed');
    admin = new Pool({ connectionString: url.toString() });
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    url.pathname = `/${databaseName}`;
    pool = new Pool({ connectionString: url.toString() });
    const source = await readFile(resolve(root, 'packages/platform/entitlement/src/lib/tenant-migrations.ts'), 'utf8');
    const paths = (from: string, to: string) =>
      [...source.slice(source.indexOf(from), source.indexOf(to)).matchAll(/path:\s*'([^']+)'/g)].map((match) => match[1]);
    for (const path of [
      ...paths('export const TENANT_CORE_MIGRATIONS', 'export const TENANT_MODULE_MIGRATIONS'),
      'tenant/0001-integration.sql',
      ...paths('  workspace: [', '  shared: ['),
    ]) await pool.query(await readFile(resolve(root, 'migrations', path), 'utf8'));
    await pool.query(
      `INSERT INTO core_schema.users (id, full_name, email, password_hash)
       SELECT id, 'Người thử', id || '@test.local', 'x' FROM unnest($1::uuid[]) id`, [[an, binh, chi]]);
    await pool.query(
      `INSERT INTO workspace_schema.projects (id, code, name, owner_user_id, created_by, archived_at)
       VALUES ($1, 'DA1', 'Đang chạy', $3, $3, NULL), ($2, 'DA2', 'Đã lưu trữ', $3, $3, now())`, [project, archived, an]);
    await pool.query(
      `INSERT INTO workspace_schema.work_items (project_id, code, title, status, assignee_user_id, planned_end, created_by)
       VALUES ($1, 'V1', 'Lắp tủ', 'todo', $3, '2026-12-07', $3), ($1, 'V2', 'Gửi báo giá', 'blocked', $3, '2026-12-06', $3),
              ($1, 'V3', 'Việc cũ', 'todo', $3, '2026-11-27', $3), ($1, 'V4', 'Đã xong', 'done', $3, '2026-12-07', $3),
              ($1, 'V5', 'Ngày mai', 'todo', $3, '2026-12-08', $3), ($1, 'V6', 'Chỉ việc cũ', 'todo', $4, '2026-11-27', $3),
              ($2, 'V7', 'Dự án lưu trữ', 'todo', $3, '2026-12-07', $3)`, [project, archived, an, chi]);
    await pool.query(
      `INSERT INTO workspace_schema.work_item_participants (work_item_id, user_id, created_by)
       SELECT id, $1, $1 FROM workspace_schema.work_items WHERE code = 'V1'`, [binh]);
    const task = randomUUID();
    await pool.query(
      `INSERT INTO workspace_schema.standalone_tasks (id, root_id, code, title, assignee_user_id, due_date, created_by)
       VALUES ($1, $1, 'L1', 'Việc lẻ', $2, '2026-12-07', $3)`, [task, binh, an]);
    await pool.query(
      `INSERT INTO workspace_schema.standalone_task_members (task_id, user_id, role, created_by) VALUES ($1, $2, 'follower', $3)`, [task, chi, an]);
  }, 180_000);

  afterAll(async () => {
    await pool?.end();
    await admin?.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await admin?.end();
  }, 60_000);

  it('gộp việc phụ trách, cùng làm và việc lẻ của từng người; chỉ trong khung 7:30-9:00; quét lại không phát thêm', async () => {
    const source = new PostgresNotificationScheduleSource(pool);
    const morning = new Date('2026-12-07T00:45:00Z');
    const candidates = (await source.candidates(morning)).filter((item) => item.eventType === 'workspace.work-item.daily');
    expect(Object.fromEntries(candidates.map((item) => [item.userId, item.payload]))).toEqual({
      [an]: { assigneeUserId: an, day: '2026-12-07', dueToday: 1, overdue: 2, titles: ['Lắp tủ', 'Gửi báo giá', 'Việc cũ'] },
      [binh]: { assigneeUserId: binh, day: '2026-12-07', dueToday: 2, overdue: 0, titles: ['Lắp tủ', 'Việc lẻ'] },
    });
    expect(new Set(candidates.map((item) => item.scheduledFor))).toEqual(new Set(['2026-12-07T00:30:00.000Z']));

    const tenantId = randomUUID();
    const scheduler = new PostgresNotificationScheduler(pool);
    expect(await scheduler.emitDue(tenantId, candidates, morning)).toBe(2);
    expect(await scheduler.emitDue(tenantId, await source.candidates(new Date('2026-12-07T01:30:00Z')), new Date('2026-12-07T01:30:00Z'))).toBe(0);

    for (const outside of ['2026-12-07T00:29:00Z', '2026-12-07T02:01:00Z']) expect(await source.candidates(new Date(outside))).toEqual([]);
  });
});
