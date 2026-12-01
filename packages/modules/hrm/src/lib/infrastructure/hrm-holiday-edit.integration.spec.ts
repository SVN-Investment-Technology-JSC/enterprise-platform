import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createPostgresPool } from '@enterprise-platform/adapter-database';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import type { Request } from 'express';
import { HrmWorkScheduleController } from '../presentation/hrm-work-schedule.controller';
import { HRM_REQUIRED_PERMISSION } from './hrm-access.guard';
import { createHolidayWithRepeat, ensureHolidaySeriesInstances, updateHolidayWithSeries } from './hrm-holiday-series';
import { cancelHoliday, createHoliday } from './hrm-work-schedule';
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

describe('Sửa ngày lễ: quyền', () => {
  it('PATCH work-schedule-holidays/:id yêu cầu hrm.schedule.calendar như tạo và huỷ', () => {
    const proto = HrmWorkScheduleController.prototype;
    expect(Reflect.getMetadata(HRM_REQUIRED_PERMISSION, proto.updateHoliday)).toBe('hrm.schedule.calendar');
    expect(Reflect.getMetadata(HRM_REQUIRED_PERMISSION, proto.updateHoliday)).toBe(
      Reflect.getMetadata(HRM_REQUIRED_PERMISSION, proto.createHoliday),
    );
    expect(Reflect.getMetadata(HRM_REQUIRED_PERMISSION, proto.updateHoliday)).toBe(
      Reflect.getMetadata(HRM_REQUIRED_PERMISSION, proto.cancelHoliday),
    );
    expect(Reflect.getMetadata('path', proto.updateHoliday)).toBe('work-schedule-holidays/:id');
    expect(Reflect.getMetadata('method', proto.updateHoliday)).toBe(4); // RequestMethod.PATCH
  });
});

integration('Sửa ngày lễ (PostgreSQL)', () => {
  const databaseName = 'hrm_test_' + randomUUID().replace(/-/g, '');
  const actor = randomUUID();
  const req = { headers: {} } as Request;
  let admin: ReturnType<typeof createPostgresPool>;
  let pool: ReturnType<typeof createPostgresPool>;
  let controller: HrmWorkScheduleController;
  let tenantId: string;
  let employeeId: string;
  let shiftId: string;

  const tx = <T>(work: Parameters<typeof hrmTransaction<T>>[1]) => hrmTransaction(pool, work);
  const q = async (sql: string, params: unknown[] = []) => (await pool.query(sql, params)).rows;
  const body = (extra: Record<string, unknown> = {}) => ({
    name: 'Quốc khánh',
    kind: 'HOLIDAY',
    fromDate: '2026-09-02',
    toDate: '2026-09-03',
    scope: { type: 'COMPANY' },
    treatment: 'OFF',
    paid: true,
    ...extra,
  });
  const createPlain = (extra: Record<string, unknown> = {}) =>
    tx((db) => createHoliday(db, tenantId, actor, body(extra) as never));
  const createSeries = (extra: Record<string, unknown> = {}) =>
    tx((db) => createHolidayWithRepeat(db, tenantId, actor, body({ repeatYearly: true, ...extra }) as never, { today: TODAY }));
  const edit = (id: string, extra: Record<string, unknown> = {}) =>
    tx((db) => updateHolidayWithSeries(db, tenantId, actor, id, body(extra) as never));
  const holidayRow = async (id: string) =>
    (
      await q(
        `SELECT name, note, kind, status, series_id, treatment, paid, to_char(from_date,'YYYY-MM-DD') AS from_date, to_char(to_date,'YYYY-MM-DD') AS to_date, updated_at
           FROM hrm_schema.company_holidays WHERE id=$1`,
        [id],
      )
    )[0];
  const calendar = async () =>
    (
      await q(
        `SELECT to_char(work_date,'YYYY-MM-DD') AS d, name FROM hrm_schema.work_calendar WHERE tenant_id=$1 AND day_kind='HOLIDAY' ORDER BY work_date`,
        [tenantId],
      )
    ).map((r) => `${r.d}:${r.name}`);
  const activeDays = async () =>
    (
      await q(
        `SELECT to_char(work_date,'YYYY-MM-DD') AS d, day_type, source, holiday_id, note FROM hrm_schema.employee_work_days
          WHERE tenant_id=$1 AND status='ACTIVE' ORDER BY work_date`,
        [tenantId],
      )
    ).map((r) => `${r.d}:${r.day_type}:${r.source}`);
  const workDay = (date: string) =>
    pool.query(
      `INSERT INTO hrm_schema.employee_work_days (tenant_id,employee_id,work_date,day_type,shift_id,source,status)
       VALUES ($1,$2,$3,'SHIFT',$4,'TEMPLATE','ACTIVE')`,
      [tenantId, employeeId, date, shiftId],
    );
  const approvedLeave = async (date: string) => {
    const typeId = (
      await q(`INSERT INTO hrm_schema.leave_types (tenant_id,code,name,paid) VALUES ($1,$2,'Phép năm',true) RETURNING id`, [
        tenantId,
        'AL' + randomUUID().slice(0, 6),
      ])
    )[0].id as string;
    const id = (
      await q(
        `INSERT INTO hrm_schema.leave_requests (tenant_id,employee_id,leave_type_id,from_date,to_date,duration,reason,status)
         VALUES ($1,$2,$3,$4,$4,1,'Nghỉ phép','APPROVED') RETURNING id`,
        [tenantId, employeeId, typeId, date],
      )
    )[0].id as string;
    await pool.query(
      `INSERT INTO hrm_schema.leave_request_days (request_id,tenant_id,work_date,quantity,paid_minutes) VALUES ($1,$2,$3,1,480)`,
      [id, tenantId, date],
    );
    return id;
  };
  const lockPeriod = (from: string, to: string, code: string) =>
    pool.query(
      `INSERT INTO hrm_schema.timesheet_periods (tenant_id,period_code,from_date,to_date,status) VALUES ($1,$2,$3,$4,'LOCKED')`,
      [tenantId, code, from, to],
    );

  beforeAll(async () => {
    const url = new URL(process.env.HRM_TEST_ADMIN_URL!);
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Only local disposable PostgreSQL is allowed');
    admin = createPostgresPool(url.toString());
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    url.pathname = '/' + databaseName;
    pool = createPostgresPool(url.toString());
    for (const path of await registeredMigrations())
      await pool.query(await readFile(resolve(process.cwd(), '../../../migrations', path), 'utf8'));
    controller = new HrmWorkScheduleController({
      getContext: async () => ({ pool, tenantId, principal: { userId: actor } }),
    } as never);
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

  it('sửa tên và ghi chú: giữ id, đổi tên lịch công ty, không động tới lịch nhân viên, ghi nhật ký', async () => {
    await workDay('2026-09-02');
    const created = await createPlain({ note: 'cũ' });
    const before = await holidayRow(created.id);
    const res = await edit(created.id, { name: 'Quốc khánh 2/9', note: 'Nghỉ 2 ngày' });
    expect(res).toMatchObject({ id: created.id, changed: true, mode: 'TEXT' });
    const after = await holidayRow(created.id);
    expect(after).toMatchObject({ name: 'Quốc khánh 2/9', note: 'Nghỉ 2 ngày', status: 'ACTIVE', from_date: '2026-09-02' });
    expect(new Date(after.updated_at).getTime()).toBeGreaterThanOrEqual(new Date(before.updated_at).getTime());
    expect(await calendar()).toEqual(['2026-09-02:Quốc khánh 2/9', '2026-09-03:Quốc khánh 2/9']);
    expect(await activeDays()).toEqual(['2026-09-02:HOLIDAY:HOLIDAY', '2026-09-03:HOLIDAY:HOLIDAY']);
    expect((await q(`SELECT note FROM hrm_schema.employee_work_days WHERE tenant_id=$1 AND status='ACTIVE'`, [tenantId]))[0].note).toBe('Nghỉ 2 ngày');
    const audits = await q(`SELECT detail FROM hrm_schema.audit_log WHERE tenant_id=$1 AND action='WORK_HOLIDAY_UPDATED' AND entity_id=$2`, [tenantId, created.id]);
    expect(audits).toHaveLength(1);
    expect(audits[0].detail.before.name).toBe('Quốc khánh');
    expect(audits[0].detail.after.name).toBe('Quốc khánh 2/9');
    // Gửi lại đúng nội dung đó: không đổi gì.
    expect(await edit(created.id, { name: 'Quốc khánh 2/9', note: 'Nghỉ 2 ngày' })).toMatchObject({ changed: false, mode: 'NONE' });
  });

  it('sửa tên/ghi chú vẫn được khi kỳ công đã khoá (không động tới lịch công)', async () => {
    const created = await createPlain();
    await lockPeriod('2026-09-01', '2026-09-30', 'P202609');
    const res = await edit(created.id, { name: 'Quốc khánh (sửa chữ)' });
    expect(res.mode).toBe('TEXT');
    expect((await holidayRow(created.id)).name).toBe('Quốc khánh (sửa chữ)');
  });

  it('đổi ngày: ngày cũ trở lại lịch thường, ngày mới thành lễ, lịch công ty và id được giữ', async () => {
    for (const d of ['2026-09-02', '2026-09-03', '2026-09-04']) await workDay(d);
    const created = await createPlain();
    expect(await activeDays()).toEqual(['2026-09-02:HOLIDAY:HOLIDAY', '2026-09-03:HOLIDAY:HOLIDAY', '2026-09-04:SHIFT:TEMPLATE']);

    const res = await edit(created.id, { fromDate: '2026-09-03', toDate: '2026-09-04', name: 'Quốc khánh dời' });
    expect(res).toMatchObject({ id: created.id, changed: true, mode: 'FULL', removedDays: 2, restoredDays: 2 });
    expect(await activeDays()).toEqual(['2026-09-02:SHIFT:TEMPLATE', '2026-09-03:HOLIDAY:HOLIDAY', '2026-09-04:HOLIDAY:HOLIDAY']);
    expect(await calendar()).toEqual(['2026-09-03:Quốc khánh dời', '2026-09-04:Quốc khánh dời']);
    const row = await holidayRow(created.id);
    expect(row).toMatchObject({ status: 'ACTIVE', from_date: '2026-09-03', to_date: '2026-09-04', name: 'Quốc khánh dời' });
    // Chỉ có đúng một dòng ngày lễ, không để lại dòng cũ.
    expect((await q(`SELECT count(*)::int n FROM hrm_schema.company_holidays WHERE tenant_id=$1`, [tenantId]))[0].n).toBe(1);
    const holidayIds = new Set((await q(`SELECT holiday_id FROM hrm_schema.employee_work_days WHERE tenant_id=$1 AND status='ACTIVE' AND holiday_id IS NOT NULL`, [tenantId])).map((r) => r.holiday_id));
    expect([...holidayIds]).toEqual([created.id]);
    expect((await q(`SELECT 1 FROM hrm_schema.work_schedule_audit WHERE tenant_id=$1 AND action='HOLIDAY_UPDATE'`, [tenantId])).length).toBeGreaterThan(0);
    expect((await q(`SELECT 1 FROM hrm_schema.audit_log WHERE tenant_id=$1 AND action='WORK_HOLIDAY_UPDATED' AND entity_id=$2`, [tenantId, created.id])).length).toBe(1);

    // Huỷ sau khi sửa vẫn trả lại đúng lịch thường.
    await tx((db) => cancelHoliday(db, tenantId, actor, created.id, 'thử'));
    expect(await activeDays()).toEqual(['2026-09-02:SHIFT:TEMPLATE', '2026-09-03:SHIFT:TEMPLATE', '2026-09-04:SHIFT:TEMPLATE']);
    expect(await calendar()).toEqual([]);
  });

  it('đổi cách xử lý sang vẫn bố trí ca và đổi phạm vi', async () => {
    await workDay('2026-09-02');
    const created = await createPlain();
    await edit(created.id, { treatment: 'SHIFT', shiftId, paid: false, scope: { type: 'EMPLOYEES', employeeIds: [employeeId] } });
    expect(await activeDays()).toEqual(['2026-09-02:SHIFT:TEMPLATE', '2026-09-03:SHIFT:HOLIDAY']);
    expect(await calendar()).toEqual([]);
    expect(await holidayRow(created.id)).toMatchObject({ treatment: 'SHIFT', paid: false });
  });

  it('vướng đơn nghỉ đã duyệt ở ngày mới: 409, lùi lại toàn bộ, ngày lễ giữ nguyên', async () => {
    await workDay('2026-09-02');
    await workDay('2026-09-04');
    const created = await createPlain();
    await approvedLeave('2026-09-04');
    const error = await edit(created.id, { fromDate: '2026-09-03', toDate: '2026-09-04' }).catch((e) => e);
    expect(error).toBeInstanceOf(ConflictException);
    expect(error.getResponse().message).toMatch(/đơn nghỉ hoặc công tác/);
    expect(await holidayRow(created.id)).toMatchObject({ from_date: '2026-09-02', to_date: '2026-09-03' });
    expect(await calendar()).toEqual(['2026-09-02:Quốc khánh', '2026-09-03:Quốc khánh']);
    expect(await activeDays()).toEqual(['2026-09-02:HOLIDAY:HOLIDAY', '2026-09-03:HOLIDAY:HOLIDAY', '2026-09-04:SHIFT:TEMPLATE']);
  });

  it('kỳ công đã khoá ở ngày cũ hoặc ngày mới: 409 và không đổi gì', async () => {
    await workDay('2026-09-02');
    const created = await createPlain();
    await lockPeriod('2026-09-01', '2026-09-30', 'P202609');
    const oldLocked = await edit(created.id, { fromDate: '2026-10-05', toDate: '2026-10-05' }).catch((e) => e);
    expect(oldLocked).toBeInstanceOf(ConflictException);
    expect(String(oldLocked.getResponse().message ?? oldLocked.message)).toMatch(/Kỳ công đã khóa/);
    expect(await holidayRow(created.id)).toMatchObject({ from_date: '2026-09-02' });

    // Ngày lễ ở tháng mở, chuyển sang tháng đã khoá.
    const open = await createPlain({ name: 'Lễ tháng 10', fromDate: '2026-10-10', toDate: '2026-10-10' });
    const newLocked = await edit(open.id, { name: 'Lễ tháng 10', fromDate: '2026-09-10', toDate: '2026-09-10' }).catch((e) => e);
    expect(newLocked).toBeInstanceOf(ConflictException);
    expect(await holidayRow(open.id)).toMatchObject({ from_date: '2026-10-10' });
    expect(await calendar()).toEqual(['2026-09-02:Quốc khánh', '2026-09-03:Quốc khánh', '2026-10-10:Lễ tháng 10']);
  });

  it('ngày lễ đã huỷ, không tồn tại, nội dung sai, bản cũ (expectedUpdatedAt lệch) đều bị chặn', async () => {
    const created = await createPlain();
    const stale = await edit(created.id, { name: 'A', expectedUpdatedAt: '2020-01-01T00:00:00.000Z' }).catch((e) => e);
    expect(stale).toBeInstanceOf(ConflictException);
    expect(stale.getResponse().code).toBe('HRM_STALE_VERSION');
    const current = (await holidayRow(created.id)).updated_at as Date;
    expect(await edit(created.id, { name: 'A', expectedUpdatedAt: current.toISOString() })).toMatchObject({ mode: 'TEXT' });

    expect(await edit(created.id, { name: '  ' }).catch((e) => e)).toBeInstanceOf(BadRequestException);
    expect(await edit(created.id, { toDate: '2026-08-01' }).catch((e) => e)).toBeInstanceOf(BadRequestException);
    expect(await edit(randomUUID()).catch((e) => e)).toBeInstanceOf(NotFoundException);

    await tx((db) => cancelHoliday(db, tenantId, actor, created.id, 'huỷ'));
    const cancelled = await edit(created.id, { name: 'B' }).catch((e) => e);
    expect(cancelled).toBeInstanceOf(ConflictException);
    expect(cancelled.getResponse().message).toMatch(/đã được huỷ/);
  });

  it('API PATCH: sửa qua controller, danh sách trả updatedAt', async () => {
    const created = await controller.createHoliday(req, body() as never);
    const id = (created.data as { id: string }).id;
    const listed = await controller.listHolidays(req, '2026');
    const updatedAt = listed.data[0].updatedAt as string;
    expect(typeof updatedAt).toBe('string');
    const res = await controller.updateHoliday(req, id, body({ name: 'Qua API', expectedUpdatedAt: updatedAt }) as never);
    expect(res.data).toMatchObject({ id, mode: 'TEXT' });
    expect((await controller.listHolidays(req, '2026')).data[0].name).toBe('Qua API');
  });

  it('một năm của series: sửa riêng năm đó, giữ series_id, không bị sinh lại hay ghi đè các năm khác', async () => {
    const created = await createSeries();
    const rows = await q(`SELECT id, to_char(from_date,'YYYY') AS y FROM hrm_schema.company_holidays WHERE series_id=$1 ORDER BY from_date`, [created.seriesId]);
    const y2027 = rows.find((r) => r.y === '2027')!.id as string;
    const res = await edit(y2027, { name: 'Quốc khánh 2027 (nghỉ thêm)', fromDate: '2027-09-01', toDate: '2027-09-04' });
    expect(res.mode).toBe('FULL');
    expect(res).not.toHaveProperty('followingYears');
    const all = await q(
      `SELECT name, series_id, to_char(from_date,'YYYY-MM-DD') AS f, to_char(to_date,'YYYY-MM-DD') AS t, status FROM hrm_schema.company_holidays WHERE tenant_id=$1 ORDER BY from_date`,
      [tenantId],
    );
    expect(all.map((r) => `${r.f}..${r.t}/${r.status}/${r.name}`)).toEqual([
      '2026-09-02..2026-09-03/ACTIVE/Quốc khánh',
      '2027-09-01..2027-09-04/ACTIVE/Quốc khánh 2027 (nghỉ thêm)',
      '2028-09-02..2028-09-03/ACTIVE/Quốc khánh',
    ]);
    expect(all.every((r) => r.series_id === created.seriesId)).toBe(true);
    // Tác vụ nền chạy lại: không sinh lại bản gốc 02-03/09/2027 cũng không đè bản vừa sửa.
    const ensured = await tx((db) => ensureHolidaySeriesInstances(db, tenantId, null, 2029, { today: TODAY }));
    expect(ensured.created.map((c) => c.year)).toEqual([2029]);
    expect((await q(`SELECT count(*)::int n FROM hrm_schema.company_holidays WHERE series_id=$1`, [created.seriesId]))[0].n).toBe(4);
    expect((await calendar()).filter((c) => c.startsWith('2027'))).toEqual([
      '2027-09-01:Quốc khánh 2027 (nghỉ thêm)',
      '2027-09-02:Quốc khánh 2027 (nghỉ thêm)',
      '2027-09-03:Quốc khánh 2027 (nghỉ thêm)',
      '2027-09-04:Quốc khánh 2027 (nghỉ thêm)',
    ]);
    // Khuôn series không đổi.
    expect((await q(`SELECT start_day, span_days, name FROM hrm_schema.company_holiday_series WHERE id=$1`, [created.seriesId]))[0]).toMatchObject({ start_day: 2, span_days: 2, name: 'Quốc khánh' });
  });

  it('dòng của series không được dời sang năm khác', async () => {
    const created = await createSeries();
    const id = (await q(`SELECT id FROM hrm_schema.company_holidays WHERE series_id=$1 ORDER BY from_date LIMIT 1`, [created.seriesId]))[0].id as string;
    const error = await edit(id, { fromDate: '2027-01-05', toDate: '2027-01-05' }).catch((e) => e);
    expect(error).toBeInstanceOf(BadRequestException);
    expect(error.getResponse().message).toMatch(/cùng năm/);
  });

  it('áp dụng cho các năm sau: cập nhật khuôn series và các năm sau, năm vướng đơn đã duyệt được bỏ qua kèm lý do', async () => {
    const created = await createSeries();
    const first = (await q(`SELECT id FROM hrm_schema.company_holidays WHERE series_id=$1 ORDER BY from_date LIMIT 1`, [created.seriesId]))[0].id as string;
    await workDay('2028-09-01');
    await approvedLeave('2028-09-01');
    const res = await edit(first, { name: 'Quốc khánh mới', fromDate: '2026-09-01', toDate: '2026-09-03', applyToFollowingYears: true });
    expect(res).toMatchObject({ mode: 'FULL', seriesId: created.seriesId, followingYears: [2027] });
    expect(res.followingSkipped).toHaveLength(1);
    expect(res.followingSkipped[0].year).toBe(2028);
    expect(res.followingSkipped[0].reason).toMatch(/đơn nghỉ hoặc công tác/);
    const all = await q(`SELECT name, to_char(from_date,'YYYY-MM-DD') AS f, to_char(to_date,'YYYY-MM-DD') AS t FROM hrm_schema.company_holidays WHERE series_id=$1 ORDER BY from_date`, [created.seriesId]);
    expect(all.map((r) => `${r.f}..${r.t}/${r.name}`)).toEqual([
      '2026-09-01..2026-09-03/Quốc khánh mới',
      '2027-09-01..2027-09-03/Quốc khánh mới',
      '2028-09-02..2028-09-03/Quốc khánh', // năm vướng đơn: giữ nguyên
    ]);
    expect((await q(`SELECT start_day, span_days, name FROM hrm_schema.company_holiday_series WHERE id=$1`, [created.seriesId]))[0]).toMatchObject({ start_day: 1, span_days: 3, name: 'Quốc khánh mới' });
    // Năm sinh thêm sau này theo khuôn mới.
    await tx((db) => ensureHolidaySeriesInstances(db, tenantId, null, 2029, { today: TODAY }));
    expect((await q(`SELECT to_char(from_date,'YYYY-MM-DD') AS f, to_char(to_date,'YYYY-MM-DD') AS t FROM hrm_schema.company_holidays WHERE series_id=$1 AND EXTRACT(YEAR FROM from_date)=2029`, [created.seriesId]))[0]).toEqual({ f: '2029-09-01', t: '2029-09-03' });
  });

  it('applyToFollowingYears bị từ chối với ngày lễ tạo tay, series đã dừng hoặc loại Tết', async () => {
    const plain = await createPlain();
    const noSeries = await edit(plain.id, { applyToFollowingYears: true }).catch((e) => e);
    expect(noSeries).toBeInstanceOf(BadRequestException);
    expect(noSeries.getResponse().message).toMatch(/không thuộc nhóm lặp/);

    const created = await createSeries({ name: 'Lễ lặp', fromDate: '2026-05-01', toDate: '2026-05-01' });
    const id = (await q(`SELECT id FROM hrm_schema.company_holidays WHERE series_id=$1 ORDER BY from_date LIMIT 1`, [created.seriesId]))[0].id as string;
    const tet = await edit(id, { name: 'Lễ lặp', fromDate: '2026-05-01', toDate: '2026-05-01', kind: 'TET', applyToFollowingYears: true }).catch((e) => e);
    expect(tet).toBeInstanceOf(BadRequestException);
    await controller.stopHolidaySeries(req, created.seriesId);
    const stopped = await edit(id, { name: 'Lễ lặp', fromDate: '2026-05-01', toDate: '2026-05-01', applyToFollowingYears: true }).catch((e) => e);
    expect(stopped).toBeInstanceOf(ConflictException);
    expect(stopped.getResponse().code).toBe('HRM_HOLIDAY_SERIES_STOPPED');
  });

  it('sửa ngày lễ tạo tay cũ (series_id rỗng) như Quốc khánh 02/09 và Văn hoá Việt Nam 24/11', async () => {
    await workDay('2026-11-24');
    const a = await createPlain({ name: 'Văn Hóa Việt Nam', kind: 'SPECIAL', fromDate: '2026-11-24', toDate: '2026-11-24' });
    expect((await holidayRow(a.id)).series_id).toBeNull();
    await edit(a.id, { name: 'Ngày Văn hoá Việt Nam', kind: 'SPECIAL', fromDate: '2026-11-23', toDate: '2026-11-24', treatment: 'OFF', paid: true });
    expect(await activeDays()).toEqual(['2026-11-23:HOLIDAY:HOLIDAY'].concat(['2026-11-24:HOLIDAY:HOLIDAY']));
    expect((await holidayRow(a.id)).series_id).toBeNull();
  });

  it('bật lặp hằng năm khi sửa ngày lễ tạo tay: dòng gắn vào series mới, sinh các năm sau, không tạo trùng', async () => {
    const plain = await createPlain({ name: 'Quốc khánh', fromDate: '2026-09-02', toDate: '2026-09-02' });
    expect((await holidayRow(plain.id)).series_id).toBeNull();
    const res = (await edit(plain.id, { name: 'Quốc khánh', fromDate: '2026-09-02', toDate: '2026-09-02', repeatYearly: true })) as {
      seriesId: string;
      repeatYears: number[];
    };
    expect(res.seriesId).toBeTruthy();
    const row = await holidayRow(plain.id);
    expect(row.series_id).toBe(res.seriesId);
    const years = (
      await q(`SELECT EXTRACT(YEAR FROM from_date)::int AS y FROM hrm_schema.company_holidays WHERE series_id=$1 AND status='ACTIVE' ORDER BY 1`, [res.seriesId])
    ).map((r) => r.y as number);
    expect(years[0]).toBe(2026);
    expect(years.length).toBeGreaterThan(1);
    expect(res.repeatYears).toEqual(years);
    // Chạy lại sinh năm thiếu không tạo thêm dòng.
    const again = await tx((db) => ensureHolidaySeriesInstances(db, tenantId, actor, 2028, { today: TODAY }));
    expect(again.created.filter((c) => c.seriesId === res.seriesId)).toHaveLength(0);
    // Đã thuộc nhóm lặp thì không bật lặp lần nữa.
    const twice = await edit(plain.id, { name: 'Quốc khánh', fromDate: '2026-09-02', toDate: '2026-09-02', repeatYearly: true }).catch((e) => e);
    expect(twice).toBeInstanceOf(BadRequestException);
  });

  it('bật lặp hằng năm bị từ chối với loại Tết, ngày lễ đã huỷ; lỗi thì không tạo series', async () => {
    const tet = await createPlain({ name: 'Tết', kind: 'TET', fromDate: '2026-02-17', toDate: '2026-02-18' });
    const before = Number((await q(`SELECT count(*)::int AS n FROM hrm_schema.company_holiday_series`))[0].n);
    const bad = await edit(tet.id, { name: 'Tết', kind: 'TET', fromDate: '2026-02-17', toDate: '2026-02-18', repeatYearly: true }).catch((e) => e);
    expect(bad).toBeInstanceOf(BadRequestException);
    const cancelled = await createPlain({ name: 'Lễ huỷ', fromDate: '2026-04-30', toDate: '2026-04-30' });
    await tx((db) => cancelHoliday(db, tenantId, actor, cancelled.id, null));
    const gone = await edit(cancelled.id, { name: 'Lễ huỷ', fromDate: '2026-04-30', toDate: '2026-04-30', repeatYearly: true }).catch((e) => e);
    expect(gone).toBeInstanceOf(ConflictException);
    expect(Number((await q(`SELECT count(*)::int AS n FROM hrm_schema.company_holiday_series`))[0].n)).toBe(before);
  });
});
