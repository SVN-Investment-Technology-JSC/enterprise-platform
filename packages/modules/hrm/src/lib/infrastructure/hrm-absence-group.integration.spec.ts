import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createPostgresPool } from '@enterprise-platform/adapter-database';
import {
  absenceGroupRangesSql,
  approveAbsenceGroup,
  cascadeAbsenceGroupStatus,
  createAbsenceGroup,
  mapAbsence,
} from './hrm-absence';
import { hrmTransaction } from './hrm-transaction';

const integration = process.env.HRM_TEST_ADMIN_URL ? describe : describe.skip;
const MIGRATION = 'tenant/hrm/0114-hrm-absence-request-groups.sql';

async function registeredMigrations(): Promise<string[]> {
  const source = await readFile(
    resolve(process.cwd(), '../../../packages/platform/entitlement/src/lib/tenant-migrations.ts'),
    'utf8',
  );
  const between = (from: string, to: string) => {
    const start = source.indexOf(from);
    const end = source.indexOf(to, start + 1);
    return [...source.slice(start, end === -1 ? undefined : end).matchAll(/path:\s*'([^']+)'/g)].map((m) => m[1]);
  };
  return [
    ...between('export const TENANT_CORE_MIGRATIONS', 'export const TENANT_MODULE_MIGRATIONS'),
    'tenant/0001-integration.sql',
    ...between('  hrm: [', '  inventory: ['),
  ];
}

integration('Đơn vắng mặt nhiều khoảng trên PostgreSQL', () => {
  const databaseName = 'hrm_test_' + randomUUID().replace(/-/g, '');
  const actor = randomUUID();
  let admin: ReturnType<typeof createPostgresPool>;
  let pool: ReturnType<typeof createPostgresPool>;
  let migrationSql: string;
  let tenantId: string;
  let employeeId: string;

  const tx = <T>(work: Parameters<typeof hrmTransaction<T>>[1]) => hrmTransaction(pool, work);
  const q = async (sql: string, params: unknown[] = []) => (await pool.query(sql, params)).rows;
  const reason = { id: randomUUID(), name: 'Việc riêng', paid: false };

  /** Tenant mới, một nhân viên và ca hành chính 08:00-17:00 (nghỉ 12:00-13:00) cho thứ Hai-thứ Sáu 07-11/09/2026, 12-13/09 nghỉ. */
  const newTenantWithEmployee = async () => {
    tenantId = randomUUID();
    const userId = randomUUID();
    await pool.query(
      `INSERT INTO core_schema.users (id,username,full_name,email,password_hash) VALUES ($1,$2,$2,$3,'x')`,
      [userId, `u-${userId.slice(0, 8)}`, `${userId}@t.local`],
    );
    employeeId = randomUUID();
    await pool.query(
      `INSERT INTO core_schema.employees (id,tenant_id,user_id,full_name,work_email) VALUES ($1,$2,$3,'NV Thử',$4)`,
      [employeeId, tenantId, userId, `${userId}@t.local`],
    );
    await pool.query(
      `INSERT INTO hrm_schema.employee_profiles (employee_id,tenant_id,employee_code,join_date) VALUES ($1,$2,$3,'2020-01-01')`,
      [employeeId, tenantId, 'NV' + userId.slice(0, 6)],
    );
    const shiftId = (
      await q(
        `INSERT INTO hrm_schema.shift_definitions (tenant_id,code,name,start_time,end_time,break_start_time,break_end_time,break_minutes) VALUES ($1,'HC','Hành chính','08:00','17:00','12:00','13:00',60) RETURNING id`,
        [tenantId],
      )
    )[0].id as string;
    for (const [date, type] of [
      ['2026-09-07', 'SHIFT'], ['2026-09-08', 'SHIFT'], ['2026-09-09', 'SHIFT'], ['2026-09-10', 'SHIFT'], ['2026-09-11', 'SHIFT'],
      ['2026-09-12', 'OFF'], ['2026-09-13', 'OFF'],
    ] as const)
      await pool.query(
        `INSERT INTO hrm_schema.employee_work_days (tenant_id,employee_id,work_date,day_type,shift_id,source,status)
         VALUES ($1,$2,$3,$4,$5,'TEMPLATE','ACTIVE')`,
        [tenantId, employeeId, date, type, type === 'SHIFT' ? shiftId : null],
      );
  };

  const input = (fromAt: string, toAt: string) => ({ employeeId, fromAt, toAt, reason, description: null });
  const create = (fromAt: string, toAt: string, extra: { fromAt: string; toAt: string }[]) =>
    tx((db) => createAbsenceGroup(db, tenantId, actor, input(fromAt, toAt), extra, { requestTypeLabel: 'Đơn vắng mặt' }));
  const rows = () =>
    q(`SELECT id, group_id, status, work_date::text AS work_date, approved_by, rejection_reason FROM hrm_schema.absence_requests WHERE tenant_id=$1 ORDER BY from_at`, [tenantId]);

  beforeAll(async () => {
    const url = new URL(process.env.HRM_TEST_ADMIN_URL!);
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Only local disposable PostgreSQL is allowed');
    admin = createPostgresPool(url.toString());
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    url.pathname = '/' + databaseName;
    pool = createPostgresPool(url.toString());
    for (const path of await registeredMigrations())
      await pool.query(`BEGIN;\n${await readFile(resolve(process.cwd(), '../../../migrations', path), 'utf8')}\nCOMMIT;`);
    migrationSql = await readFile(resolve(process.cwd(), '../../../migrations', MIGRATION), 'utf8');
  }, 120_000);

  beforeEach(newTenantWithEmployee);

  afterAll(async () => {
    await pool?.end();
    if (admin) {
      if (!/^hrm_test_[a-f0-9]{32}$/.test(databaseName)) throw new Error('Invalid test database');
      await admin.query(`DROP DATABASE IF EXISTS "${databaseName}"`);
      await admin.end();
    }
  }, 60_000);

  it('migration 0114 thêm cột group_id và index; chạy lại không lỗi', async () => {
    await pool.query(`BEGIN;\n${migrationSql}\nCOMMIT;`);
    await pool.query(`BEGIN;\n${migrationSql}\nCOMMIT;`);
    const cols = await q(
      `SELECT data_type FROM information_schema.columns WHERE table_schema='hrm_schema' AND table_name='absence_requests' AND column_name='group_id'`,
    );
    expect(cols).toEqual([{ data_type: 'uuid' }]);
    const idx = await q(`SELECT 1 FROM pg_indexes WHERE schemaname='hrm_schema' AND indexname='idx_hrm_absence_requests_group'`);
    expect(idx).toHaveLength(1);
  });

  it('đơn một khoảng không có group_id; đơn nhiều khoảng tạo đủ dòng, khoảng chính là dòng đại diện', async () => {
    const single = await create('2026-09-07T09:00', '2026-09-07T10:00', []);
    expect(single.group_id ?? null).toBeNull();
    const leader = await create('2026-09-08T09:00', '2026-09-08T10:00', [
      { fromAt: '2026-09-09T09:00', toAt: '2026-09-09T11:00' },
      { fromAt: '2026-09-10T14:00', toAt: '2026-09-10T16:00' },
    ]);
    const all = await rows();
    expect(all).toHaveLength(4);
    const grouped = all.filter((r) => r.group_id);
    expect(grouped).toHaveLength(3);
    expect(grouped.every((r) => r.group_id === leader.id)).toBe(true);
    expect(all.find((r) => r.id === leader.id)!.group_id).toBe(leader.id);
    expect(all.filter((r) => r.status === 'PENDING')).toHaveLength(4);
  });

  it('lỗi ở khoảng thứ hai (ngày nghỉ) huỷ cả đơn: không dòng nào được ghi, thông báo nêu khoảng', async () => {
    await expect(
      create('2026-09-08T09:00', '2026-09-08T10:00', [{ fromAt: '2026-09-12T09:00', toAt: '2026-09-12T10:00' }]),
    ).rejects.toThrow(/Khoảng vắng 2/);
    expect(await rows()).toHaveLength(0);
  });

  it('khoảng bổ sung trùng khoảng chính hoặc trùng nhau bị chặn, không để lại dòng nào', async () => {
    await expect(
      create('2026-09-08T09:00', '2026-09-08T11:00', [{ fromAt: '2026-09-08T10:00', toAt: '2026-09-08T11:00' }]),
    ).rejects.toThrow(/Khoảng vắng 2/);
    expect(await rows()).toHaveLength(0);
  });

  it('danh sách: khoảng chính trả group_ranges đúng thứ tự, khoảng phụ và đơn lẻ thì không', async () => {
    const leader = await create('2026-09-09T09:00', '2026-09-09T10:00', [
      { fromAt: '2026-09-08T09:00', toAt: '2026-09-08T11:00' },
    ]);
    await create('2026-09-10T09:00', '2026-09-10T10:00', []);
    const list = await q(
      `SELECT absence_requests.*, ${absenceGroupRangesSql('absence_requests')} FROM hrm_schema.absence_requests WHERE tenant_id=$1 ORDER BY from_at`,
      [tenantId],
    );
    const mapped = list.map(mapAbsence);
    const head = mapped.find((m) => m.id === leader.id)!;
    expect(head.groupId).toBe(leader.id);
    expect(head.groupRanges?.map((g) => [g.workDate, g.durationMinutes, g.status])).toEqual([
      ['2026-09-08', 120, 'PENDING'],
      ['2026-09-09', 60, 'PENDING'],
    ]);
    const follower = mapped.find((m) => m.groupId === leader.id && m.id !== leader.id)!;
    expect(follower.groupRanges).toBeUndefined();
    expect(mapped.find((m) => !m.groupId)!.groupRanges).toBeUndefined();
  });

  it('duyệt khoảng chính duyệt cả nhóm trong một giao dịch; không đụng đơn khác', async () => {
    const leader = await create('2026-09-08T09:00', '2026-09-08T10:00', [{ fromAt: '2026-09-09T09:00', toAt: '2026-09-09T10:00' }]);
    const other = await create('2026-09-10T09:00', '2026-09-10T10:00', []);
    await tx((db) => approveAbsenceGroup(db, tenantId, actor, leader.id as string));
    const all = await rows();
    expect(all.filter((r) => r.group_id === leader.id).map((r) => r.status)).toEqual(['APPROVED', 'APPROVED']);
    expect(all.find((r) => r.id === other.id)!.status).toBe('PENDING');
  });

  it('từ chối khoảng chính từ chối cả nhóm kèm lý do; khoảng đã duyệt/huỷ từ trước giữ nguyên', async () => {
    const leader = await create('2026-09-08T09:00', '2026-09-08T10:00', [
      { fromAt: '2026-09-09T09:00', toAt: '2026-09-09T10:00' },
      { fromAt: '2026-09-10T09:00', toAt: '2026-09-10T10:00' },
    ]);
    const second = (await rows()).find((r) => r.work_date === '2026-09-10')!;
    await pool.query(`UPDATE hrm_schema.absence_requests SET status='CANCELLED' WHERE id=$1`, [second.id]);
    await pool.query(`UPDATE hrm_schema.absence_requests SET status='REJECTED', rejection_reason=$2, approved_by=$3 WHERE id=$1`, [
      leader.id,
      'Không phù hợp',
      actor,
    ]);
    await tx((db) => cascadeAbsenceGroupStatus(db, tenantId, actor, leader.id as string, 'REJECTED', 'Không phù hợp'));
    const all = await rows();
    const byDate = Object.fromEntries(all.map((r) => [r.work_date, r]));
    expect(byDate['2026-09-08'].status).toBe('REJECTED');
    expect(byDate['2026-09-09']).toMatchObject({ status: 'REJECTED', rejection_reason: 'Không phù hợp', approved_by: actor });
    expect(byDate['2026-09-10'].status).toBe('CANCELLED');
  });

  it('huỷ khoảng chính huỷ các khoảng còn chờ duyệt, không ghi lý do từ chối hay người duyệt', async () => {
    const leader = await create('2026-09-08T09:00', '2026-09-08T10:00', [{ fromAt: '2026-09-09T09:00', toAt: '2026-09-09T10:00' }]);
    await pool.query(`UPDATE hrm_schema.absence_requests SET status='CANCELLED' WHERE id=$1`, [leader.id]);
    await tx((db) => cascadeAbsenceGroupStatus(db, tenantId, actor, leader.id as string, 'CANCELLED'));
    const all = await rows();
    expect(all.map((r) => r.status)).toEqual(['CANCELLED', 'CANCELLED']);
    expect(all.every((r) => r.approved_by === null && r.rejection_reason === null)).toBe(true);
  });
});
