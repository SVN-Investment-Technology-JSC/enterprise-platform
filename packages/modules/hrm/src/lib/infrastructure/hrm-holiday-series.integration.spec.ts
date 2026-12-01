import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createPostgresPool } from '@enterprise-platform/adapter-database';
import { BadRequestException, ConflictException } from '@nestjs/common';
import type { Request } from 'express';
import { HrmWorkScheduleController } from '../presentation/hrm-work-schedule.controller';
import { runHrmAutomation } from './hrm-automation';
import {
  createHolidayWithRepeat,
  ensureHolidaySeriesInstances,
  stopHolidaySeries,
  vietnamToday,
} from './hrm-holiday-series';
import { cancelHoliday } from './hrm-work-schedule';
import { hrmTransaction } from './hrm-transaction';

jest.mock('./hrm-context.service.js', () => ({ HrmContextService: class {} }));

const integration = process.env.HRM_TEST_ADMIN_URL ? describe : describe.skip;
const TODAY = '2026-12-01';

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

integration('Ngày lễ lặp hằng năm (PostgreSQL)', () => {
  const databaseName = 'hrm_test_' + randomUUID().replace(/-/g, '');
  const actor = randomUUID();
  const req = { headers: {} } as Request;
  let admin: ReturnType<typeof createPostgresPool>;
  let pool: ReturnType<typeof createPostgresPool>;
  let controller: HrmWorkScheduleController;
  // Mỗi test dùng một tenant riêng để dữ liệu (lịch công, ngày lễ) không đụng nhau.
  let tenantId: string;
  let employeeId: string;
  let shiftId: string;

  const tx = <T>(work: Parameters<typeof hrmTransaction<T>>[1]) => hrmTransaction(pool, work);
  const q = async (sql: string, params: unknown[] = []) => (await pool.query(sql, params)).rows;
  const create = (body: Record<string, unknown>) =>
    // Truyền "hôm nay" cố định để năm hiện tại là 2026 bất kể ngày chạy test.
    tx((db) => createHolidayWithRepeat(db, tenantId, actor, body as never, { today: TODAY }));
  const ensure = (through: number) =>
    tx((db) => ensureHolidaySeriesInstances(db, tenantId, null, through, { today: TODAY }));
  const holidays = (seriesId: string) =>
    q(
      `SELECT to_char(from_date,'YYYY-MM-DD') AS from_date, to_char(to_date,'YYYY-MM-DD') AS to_date, status
         FROM hrm_schema.company_holidays WHERE tenant_id=$1 AND series_id=$2 ORDER BY from_date`,
      [tenantId, seriesId],
    );
  const calendarDates = async () =>
    (
      await q(
        `SELECT to_char(work_date,'YYYY-MM-DD') AS d FROM hrm_schema.work_calendar WHERE tenant_id=$1 AND day_kind='HOLIDAY' ORDER BY work_date`,
        [tenantId],
      )
    ).map((r) => r.d as string);
  const base = (extra: Record<string, unknown> = {}) => ({
    name: 'Quốc khánh',
    kind: 'HOLIDAY',
    fromDate: '2026-09-02',
    toDate: '2026-09-03',
    scope: { type: 'COMPANY' },
    treatment: 'OFF',
    paid: true,
    repeatYearly: true,
    ...extra,
  });

  const workDay = (date: string) =>
    pool.query(
      `INSERT INTO hrm_schema.employee_work_days (tenant_id,employee_id,work_date,day_type,shift_id,source,status)
       VALUES ($1,$2,$3,'SHIFT',$4,'TEMPLATE','ACTIVE')`,
      [tenantId, employeeId, date, shiftId],
    );
  const approvedLeave = async (date: string, status = 'APPROVED') => {
    const typeId = (
      await q(`INSERT INTO hrm_schema.leave_types (tenant_id,code,name,paid) VALUES ($1,$2,'Phép năm',true) RETURNING id`, [
        tenantId,
        'AL' + randomUUID().slice(0, 6),
      ])
    )[0].id as string;
    const id = (
      await q(
        `INSERT INTO hrm_schema.leave_requests (tenant_id,employee_id,leave_type_id,from_date,to_date,duration,reason,status)
         VALUES ($1,$2,$3,$4,$4,1,'Nghỉ phép',$5) RETURNING id`,
        [tenantId, employeeId, typeId, date, status],
      )
    )[0].id as string;
    await pool.query(
      `INSERT INTO hrm_schema.leave_request_days (request_id,tenant_id,work_date,quantity,paid_minutes) VALUES ($1,$2,$3,1,480)`,
      [id, tenantId, date],
    );
    return id;
  };

  beforeAll(async () => {
    const url = new URL(process.env.HRM_TEST_ADMIN_URL!);
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Only local disposable PostgreSQL is allowed');
    admin = createPostgresPool(url.toString());
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    url.pathname = '/' + databaseName;
    pool = createPostgresPool(url.toString());
    for (const path of await registeredMigrations())
      await pool.query(await readFile(resolve(process.cwd(), '../../../migrations', path), 'utf8'));
    const ctx = {
      getContext: async () => ({ pool, tenantId, principal: { userId: actor } }),
    };
    controller = new HrmWorkScheduleController(ctx as never);
  }, 120_000);

  beforeEach(async () => {
    tenantId = randomUUID();
    const userId = randomUUID();
    await pool.query(
      `INSERT INTO core_schema.users (id,username,full_name,email,password_hash) VALUES ($1,$2,$2,$3,'x')`,
      [userId, `u-${userId.slice(0, 8)}`, `${userId}@t.local`],
    );
    employeeId = randomUUID();
    await pool.query(`INSERT INTO core_schema.employees (id,tenant_id,user_id,full_name,work_email) VALUES ($1,$2,$3,'NV Thử',$4)`, [
      employeeId,
      tenantId,
      userId,
      `${userId}@t.local`,
    ]);
    await pool.query(
      `INSERT INTO hrm_schema.employee_profiles (employee_id,tenant_id,employee_code,join_date) VALUES ($1,$2,$3,'2020-01-01')`,
      [employeeId, tenantId, 'NV' + userId.slice(0, 6)],
    );
    shiftId = (
      await q(
        `INSERT INTO hrm_schema.shift_definitions (tenant_id,code,name,start_time,end_time,break_minutes) VALUES ($1,'HC','Hành chính','08:00','17:00',60) RETURNING id`,
        [tenantId],
      )
    )[0].id as string;
  });

  afterAll(async () => {
    await pool?.end();
    if (admin) {
      if (!/^hrm_test_[a-f0-9]{32}$/.test(databaseName)) throw new Error('Invalid test database');
      await admin.query(`DROP DATABASE IF EXISTS "${databaseName}"`);
      await admin.end();
    }
  }, 60_000);

  it('tạo ngày lễ lặp: có dòng các năm đến hết năm hiện tại + 2, lịch công và lịch nhân viên đúng, chạy lại không trùng', async () => {
    const created = await create(base());
    expect(created.repeatYears).toEqual([2026, 2027, 2028]);
    expect(created.repeatSkipped).toEqual([]);
    const rows = await holidays(created.seriesId);
    expect(rows.map((r) => `${r.from_date}..${r.to_date}/${r.status}`)).toEqual([
      '2026-09-02..2026-09-03/ACTIVE',
      '2027-09-02..2027-09-03/ACTIVE',
      '2028-09-02..2028-09-03/ACTIVE',
    ]);
    expect(await calendarDates()).toEqual(['2026-09-02', '2026-09-03', '2027-09-02', '2027-09-03', '2028-09-02', '2028-09-03']);
    const days = await q(
      `SELECT to_char(work_date,'YYYY-MM-DD') AS d, day_type, source FROM hrm_schema.employee_work_days
        WHERE tenant_id=$1 AND status='ACTIVE' ORDER BY work_date`,
      [tenantId],
    );
    expect(days.map((d) => d.d)).toEqual(await calendarDates());
    expect(days.every((d) => d.day_type === 'HOLIDAY' && d.source === 'HOLIDAY')).toBe(true);
    const [series] = await q(`SELECT * FROM hrm_schema.company_holiday_series WHERE id=$1`, [created.seriesId]);
    expect(series).toMatchObject({ start_month: 9, start_day: 2, span_days: 2, start_year: 2026, status: 'ACTIVE', kind: 'HOLIDAY' });

    // Chạy lại: không tạo trùng; mở rộng đến năm kế tiếp thì chỉ thêm năm mới.
    expect((await ensure(2028)).created).toEqual([]);
    expect((await ensure(2029)).created.map((c) => c.year)).toEqual([2029]);
    expect((await ensure(2029)).created).toEqual([]);
    expect(await holidays(created.seriesId)).toHaveLength(4);
    expect((await q(`SELECT count(*)::int n FROM hrm_schema.work_calendar WHERE tenant_id=$1`, [tenantId]))[0].n).toBe(8);
  });

  it('huỷ riêng một năm thì ensure không sinh lại năm đó', async () => {
    const created = await create(base());
    const rows = await q(`SELECT id, from_date FROM hrm_schema.company_holidays WHERE series_id=$1 ORDER BY from_date`, [created.seriesId]);
    await tx((db) => cancelHoliday(db, tenantId, actor, rows[1].id as string, 'Công ty không nghỉ năm này'));
    expect(await calendarDates()).toEqual(['2026-09-02', '2026-09-03', '2028-09-02', '2028-09-03']);
    const ensured = await ensure(2029);
    expect(ensured.created.map((c) => c.year)).toEqual([2029]);
    const after = await holidays(created.seriesId);
    expect(after.map((r) => `${r.from_date.slice(0, 4)}/${r.status}`)).toEqual(['2026/ACTIVE', '2027/CANCELLED', '2028/ACTIVE', '2029/ACTIVE']);
  });

  it('dừng lặp huỷ các năm tương lai, giữ năm hiện tại, rồi không sinh thêm', async () => {
    const created = await create(base());
    const res = await controller.stopHolidaySeries(req, created.seriesId);
    expect(res.data.cancelledCount).toBe(2);
    expect(res.data.cancelled.map((c) => c.fromDate)).toEqual(['2027-09-02', '2028-09-02']);
    const rows = await holidays(created.seriesId);
    expect(rows.map((r) => `${r.from_date.slice(0, 4)}/${r.status}`)).toEqual(['2026/ACTIVE', '2027/CANCELLED', '2028/CANCELLED']);
    expect((await q(`SELECT status, stopped_at FROM hrm_schema.company_holiday_series WHERE id=$1`, [created.seriesId]))[0].status).toBe('STOPPED');
    expect(await ensure(2030)).toEqual({ created: [], skipped: [] });
    await expect(controller.stopHolidaySeries(req, created.seriesId)).rejects.toBeInstanceOf(ConflictException);
  });

  it('dừng lặp: giữ năm đang diễn ra (ngày bắt đầu không sau hôm nay)', async () => {
    const created = await create(base());
    await tx((db) => stopHolidaySeries(db, tenantId, actor, created.seriesId, { today: '2027-09-02' }));
    const rows = await holidays(created.seriesId);
    expect(rows.map((r) => `${r.from_date.slice(0, 4)}/${r.status}`)).toEqual(['2026/ACTIVE', '2027/ACTIVE', '2028/CANCELLED']);
  });

  it('năm nào xung đột đơn đã duyệt thì bỏ qua năm đó, ghi nhật ký một lần, năm sau vẫn sinh; hết xung đột thì sinh bù', async () => {
    await workDay('2027-09-02');
    const leaveId = await approvedLeave('2027-09-02');
    const created = await create(base());
    expect(created.repeatYears).toEqual([2026, 2028]);
    expect(created.repeatSkipped).toHaveLength(1);
    expect(created.repeatSkipped[0].year).toBe(2027);
    expect(created.repeatSkipped[0].reason).toMatch(/đơn nghỉ hoặc công tác/);
    // Năm bị bỏ qua không để lại dòng nào (savepoint đã lùi), lịch công của năm khác vẫn đủ.
    expect((await holidays(created.seriesId)).map((r) => r.from_date.slice(0, 4))).toEqual(['2026', '2028']);
    expect(await calendarDates()).toEqual(['2026-09-02', '2026-09-03', '2028-09-02', '2028-09-03']);

    const again = await ensure(2029);
    expect(again.created.map((c) => c.year)).toEqual([2029]);
    expect(again.skipped.map((s) => s.year)).toEqual([2027]);
    const audits = await q(
      `SELECT 1 FROM hrm_schema.audit_log WHERE tenant_id=$1 AND action='WORK_HOLIDAY_SERIES_YEAR_SKIPPED' AND entity_id=$2`,
      [tenantId, created.seriesId],
    );
    expect(audits).toHaveLength(1);

    await pool.query(`UPDATE hrm_schema.leave_requests SET status='CANCELLED' WHERE id=$1`, [leaveId]);
    const retry = await ensure(2029);
    expect(retry.created.map((c) => c.year)).toEqual([2027]);
    expect(retry.skipped).toEqual([]);
    expect((await holidays(created.seriesId)).map((r) => r.from_date.slice(0, 4))).toEqual(['2026', '2027', '2028', '2029']);
  });

  it('năm đầu xung đột đơn đã duyệt thì cả thao tác thất bại và không để lại series', async () => {
    await workDay('2026-09-02');
    await approvedLeave('2026-09-02');
    await expect(create(base())).rejects.toBeInstanceOf(ConflictException);
    expect((await q(`SELECT count(*)::int n FROM hrm_schema.company_holiday_series WHERE tenant_id=$1`, [tenantId]))[0].n).toBe(0);
    expect((await q(`SELECT count(*)::int n FROM hrm_schema.company_holidays WHERE tenant_id=$1`, [tenantId]))[0].n).toBe(0);
  });

  it('Tết và ngày làm bù không được lặp; không bật cờ thì là ngày lễ thường không có series', async () => {
    for (const kind of ['TET', 'COMPENSATORY']) {
      const error = await create(base({ kind })).catch((e) => e);
      expect(error).toBeInstanceOf(BadRequestException);
      expect(error.getResponse().message).toMatch(/Tết và ngày làm bù/);
    }
    const plain = await create(base({ repeatYearly: false, kind: 'TET' }));
    expect(plain.seriesId).toBeUndefined();
    const [row] = await q(`SELECT series_id FROM hrm_schema.company_holidays WHERE id=$1`, [plain.id]);
    expect(row.series_id).toBeNull();
    expect((await q(`SELECT count(*)::int n FROM hrm_schema.company_holiday_series WHERE tenant_id=$1`, [tenantId]))[0].n).toBe(0);
  });

  it('29/02 lấy 28/02 ở năm không nhuận; khoảng lễ vắt qua giao năm', async () => {
    const leap = await create(base({ name: 'Ngày đặc biệt', kind: 'SPECIAL', fromDate: '2028-02-29', toDate: '2028-02-29', treatment: 'OFF' }));
    expect((await holidays(leap.seriesId)).map((r) => r.from_date)).toEqual(['2028-02-29']);
    await ensure(2032);
    expect((await holidays(leap.seriesId)).map((r) => r.from_date)).toEqual(['2028-02-29', '2029-02-28', '2030-02-28', '2031-02-28', '2032-02-29']);

    const wrap = await create(base({ name: 'Nghỉ cuối năm', fromDate: '2026-12-30', toDate: '2027-01-02' }));
    // Năm 2026 là 30/12/2026 - 02/01/2027, năm 2027 là 30/12/2027 - 02/01/2028, năm 2028 là 30/12/2028 - 02/01/2029.
    expect((await holidays(wrap.seriesId)).map((r) => `${r.from_date}..${r.to_date}`)).toEqual([
      '2026-12-30..2027-01-02',
      '2027-12-30..2028-01-02',
      '2028-12-30..2029-01-02',
    ]);
    const cal = await q(
      `SELECT to_char(work_date,'YYYY-MM-DD') AS d FROM hrm_schema.work_calendar WHERE tenant_id=$1 AND name='Nghỉ cuối năm' ORDER BY work_date`,
      [tenantId],
    );
    expect(cal.map((r) => r.d)).toContain('2028-01-02');
    expect(cal).toHaveLength(12);
  });

  it('nhận ca bố trí và phạm vi nhân viên chỉ định cho từng năm', async () => {
    const created = await create(
      base({ name: 'Ngày hội công ty', kind: 'SPECIAL', fromDate: '2026-11-20', toDate: '2026-11-20', scope: { type: 'EMPLOYEES', employeeIds: [employeeId] }, treatment: 'SHIFT', shiftId }),
    );
    expect(created.repeatYears).toEqual([2026, 2027, 2028]);
    const days = await q(
      `SELECT to_char(work_date,'YYYY-MM-DD') AS d, day_type, shift_id FROM hrm_schema.employee_work_days WHERE tenant_id=$1 AND status='ACTIVE' ORDER BY work_date`,
      [tenantId],
    );
    expect(days.map((d) => d.d)).toEqual(['2026-11-20', '2027-11-20', '2028-11-20']);
    expect(days.every((d) => d.day_type === 'SHIFT' && d.shift_id === shiftId)).toBe(true);
  });

  it('API danh sách trả seriesId và repeatYearly; dừng lặp thì repeatYearly về false', async () => {
    const created = await controller.createHoliday(req, base() as never);
    const seriesId = (created.data as { seriesId: string }).seriesId;
    const plain = await controller.createHoliday(req, base({ name: 'Lễ lẻ', fromDate: '2026-05-01', toDate: '2026-05-01', repeatYearly: false }) as never);
    const list = await controller.listHolidays(req, '2027');
    expect(list.data).toHaveLength(1);
    expect(list.data[0]).toMatchObject({ name: 'Quốc khánh', fromDate: '2027-09-02', seriesId, repeatYearly: true });
    const all = await controller.listHolidays(req, '2026');
    const lone = all.data.find((h) => h.id === (plain.data as { id: string }).id);
    expect(lone).toMatchObject({ seriesId: null, repeatYearly: false });
    await controller.stopHolidaySeries(req, seriesId);
    const stopped = await controller.listHolidays(req, '2026');
    expect(stopped.data.find((h) => h.fromDate === '2026-09-02')).toMatchObject({ seriesId, repeatYearly: false, status: 'ACTIVE' });
  });

  it('tác vụ nền hằng ngày sinh năm kế tiếp (không sinh bù năm đã qua), chạy lại không trùng, một năm lỗi chỉ thành cảnh báo', async () => {
    // Tác vụ nền cộng phép theo đồng hồ thật nên dùng năm thật: Y là năm hiện tại.
    const now = new Date();
    const Y = Number(vietnamToday(now).slice(0, 4));
    const created = await tx((db) =>
      createHolidayWithRepeat(
        db,
        tenantId,
        actor,
        base({ fromDate: `${Y - 3}-09-02`, toDate: `${Y - 3}-09-03` }) as never,
        { today: `${Y - 3}-01-01` },
      ),
    );
    expect(created.repeatYears).toEqual([Y - 3, Y - 2, Y - 1]);
    await pool.query(
      `INSERT INTO hrm_schema.automation_settings(tenant_id,enabled,from_month,run_hour,configured_by) VALUES($1,true,$3,0,$2)`,
      [tenantId, actor, vietnamToday(now).slice(0, 7)],
    );
    // Năm Y+1 vướng đơn nghỉ đã duyệt: bỏ qua năm đó, năm Y vẫn được sinh, tác vụ vẫn thành công.
    await workDay(`${Y + 1}-09-02`);
    const leaveId = await approvedLeave(`${Y + 1}-09-02`);
    const first = (await runHrmAutomation(pool, tenantId, true, now)) as {
      holidaySeries: { created: number; skipped: number; warnings: string[] };
    };
    expect(first.holidaySeries.created).toBe(1);
    expect(first.holidaySeries.skipped).toBe(1);
    expect(first.holidaySeries.warnings[0]).toMatch(new RegExp(`Quốc khánh ${Y + 1}`));
    expect((await holidays(created.seriesId)).map((r) => r.from_date.slice(0, 4))).toEqual(
      [Y - 3, Y - 2, Y - 1, Y].map(String),
    );
    expect(
      (await q(`SELECT status FROM hrm_schema.automation_runs WHERE tenant_id=$1 ORDER BY started_at DESC LIMIT 1`, [tenantId]))[0].status,
    ).toBe('SUCCEEDED');

    // Hết vướng: lần chạy sau sinh bù năm Y+1; chạy nữa không tạo thêm.
    await pool.query(`UPDATE hrm_schema.leave_requests SET status='CANCELLED' WHERE id=$1`, [leaveId]);
    const second = (await runHrmAutomation(pool, tenantId, true, now)) as { holidaySeries: { created: number; skipped: number } };
    expect(second.holidaySeries).toMatchObject({ created: 1, skipped: 0 });
    const third = (await runHrmAutomation(pool, tenantId, true, now)) as { holidaySeries: { created: number } };
    expect(third.holidaySeries.created).toBe(0);
    expect(await holidays(created.seriesId)).toHaveLength(5);
  });
});
