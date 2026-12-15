import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createPostgresPool } from '@enterprise-platform/adapter-database';
import { BadRequestException, ConflictException } from '@nestjs/common';
import type { Request } from 'express';
import { HrmAttendanceController } from '../presentation/hrm-attendance.controller';
import { adjustAttendanceByHr, HR_ATTENDANCE_ADJUST_REASON_NAME } from './hrm-attendance-adjust';
import { countApprovedInMonth } from './hrm-request-quota';
import { loadTimesheetInputs } from './hrm-timesheet-inputs';
import { hrmTransaction } from './hrm-transaction';

jest.mock('./hrm-context.service.js', () => ({ HrmContextService: class {} }));

const integration = process.env.HRM_TEST_ADMIN_URL ? describe : describe.skip;
const DAY = '2026-09-08';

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

integration('HR điều chỉnh dữ liệu chấm công (PostgreSQL)', () => {
  const databaseName = 'hrm_test_' + randomUUID().replace(/-/g, '');
  const actor = randomUUID();
  let admin: ReturnType<typeof createPostgresPool>;
  let pool: ReturnType<typeof createPostgresPool>;
  let tenantId: string;
  let employeeId: string;
  const tx = <T>(work: Parameters<typeof hrmTransaction<T>>[1]) => hrmTransaction(pool, work);
  const q = async (sql: string, params: unknown[] = []) => (await pool.query(sql, params)).rows;
  const at = (time: string) => new Date(`${DAY}T${time}:00+07:00`).toISOString();

  const newTenant = async () => {
    tenantId = randomUUID();
    const userId = randomUUID();
    await pool.query(`INSERT INTO core_schema.users (id,username,full_name,email,password_hash) VALUES ($1,$2,$2,$3,'x')`, [
      userId,
      `u-${userId.slice(0, 8)}`,
      `${userId}@t.local`,
    ]);
    employeeId = randomUUID();
    await pool.query(`INSERT INTO core_schema.employees (id,tenant_id,user_id,full_name,work_email) VALUES ($1,$2,$3,'NV Thử',$4)`, [
      employeeId,
      tenantId,
      userId,
      `${userId}@t.local`,
    ]);
    await pool.query(`INSERT INTO hrm_schema.employee_profiles (employee_id,tenant_id,employee_code,join_date) VALUES ($1,$2,$3,'2020-01-01')`, [
      employeeId,
      tenantId,
      'NV' + userId.slice(0, 6),
    ]);
    const shift = (
      await q(
        `INSERT INTO hrm_schema.shift_definitions (tenant_id,code,name,start_time,end_time,break_start_time,break_end_time,break_minutes) VALUES ($1,'HC','Hành chính','08:00','17:00','12:00','13:00',60) RETURNING id`,
        [tenantId],
      )
    )[0].id as string;
    await pool.query(
      `INSERT INTO hrm_schema.employee_work_days (tenant_id,employee_id,work_date,day_type,shift_id,source,status) VALUES ($1,$2,$3,'SHIFT',$4,'TEMPLATE','ACTIVE')`,
      [tenantId, employeeId, DAY, shift],
    );
  };
  const punch = async (kind: 'IN' | 'OUT', time: string) =>
    (
      await q(
        `INSERT INTO hrm_schema.attendance_events (tenant_id,employee_id,work_date,event_kind,occurred_at,source,external_event_id) VALUES ($1,$2,$3,$4,$5,'WEB',$6) RETURNING id`,
        [tenantId, employeeId, DAY, kind, at(time), randomUUID()],
      )
    )[0].id as string;
  const adjust = (input: Partial<Parameters<typeof adjustAttendanceByHr>[3]>) =>
    tx((db) => adjustAttendanceByHr(db, tenantId, actor, { employeeId, workDate: DAY, reason: 'Chấm hai lần', ...input }));
  const active = () =>
    q(`SELECT event_kind, occurred_at FROM hrm_schema.attendance_events WHERE tenant_id=$1 AND employee_id=$2 AND work_date=$3 AND voided_by_correction_id IS NULL ORDER BY occurred_at`, [
      tenantId,
      employeeId,
      DAY,
    ]);

  beforeAll(async () => {
    const url = new URL(process.env.HRM_TEST_ADMIN_URL!);
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Only local disposable PostgreSQL is allowed');
    admin = createPostgresPool(url.toString());
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    url.pathname = '/' + databaseName;
    pool = createPostgresPool(url.toString());
    for (const path of await registeredMigrations())
      await pool.query(`BEGIN;\n${await readFile(resolve(process.cwd(), '../../../migrations', path), 'utf8')}\nCOMMIT;`);
    await pool.query(`INSERT INTO core_schema.users (id,username,full_name,email,password_hash) VALUES ($1,$2,'HR Thử',$3,'x')`, [
      actor,
      `hr-${actor.slice(0, 8)}`,
      `${actor}@t.local`,
    ]);
  }, 120_000);
  beforeEach(newTenant);
  afterAll(async () => {
    await pool?.end();
    if (admin) {
      if (!/^hrm_test_[a-f0-9]{32}$/.test(databaseName)) throw new Error('Invalid test database');
      await admin.query(`DROP DATABASE IF EXISTS "${databaseName}"`);
      await admin.end();
    }
  }, 60_000);

  it('chấm hai lần: huỷ lượt thừa, dữ liệu gốc còn lại kèm bản ghi điều chỉnh có lý do, chấm công tính lại', async () => {
    const first = await punch('IN', '07:55');
    const duplicate = await punch('IN', '07:56');
    await punch('OUT', '17:05');
    const result = await adjust({ voidEventIds: [duplicate], reason: 'Chấm hai lần, lượt thứ hai thừa' });
    expect(result).toMatchObject({ voided: 1, added: 0 });
    expect((await active()).map((e) => e.event_kind)).toEqual(['IN', 'OUT']);
    // Lượt thừa không bị xoá: được đánh dấu và trỏ tới bản ghi điều chỉnh.
    const voided = (await q(`SELECT voided_by_correction_id FROM hrm_schema.attendance_events WHERE id=$1`, [duplicate]))[0];
    expect(voided.voided_by_correction_id).toBe(result.adjustmentId);
    expect((await q(`SELECT voided_by_correction_id FROM hrm_schema.attendance_events WHERE id=$1`, [first]))[0].voided_by_correction_id).toBeNull();
    // Bản ghi điều chỉnh nằm ở bảng riêng (không phải đơn giải trình công).
    const record = (await q(`SELECT reason,adjusted_by,voided_event_ids::text[] AS voided,added_punches FROM hrm_schema.attendance_adjustments WHERE id=$1`, [result.adjustmentId]))[0];
    expect(record).toMatchObject({ reason: 'Chấm hai lần, lượt thứ hai thừa', adjusted_by: actor, voided: [duplicate], added_punches: [] });
    expect((await q(`SELECT count(*)::int n FROM hrm_schema.attendance_corrections WHERE tenant_id=$1`, [tenantId]))[0].n).toBe(0);
    const summary = (await q(`SELECT check_in_at, check_out_at FROM hrm_schema.attendances WHERE tenant_id=$1 AND employee_id=$2 AND work_date=$3`, [tenantId, employeeId, DAY]))[0];
    expect(new Date(summary.check_in_at).toISOString()).toBe(at('07:55'));
    expect(new Date(summary.check_out_at).toISOString()).toBe(at('17:05'));
    expect((await q(`SELECT detail FROM hrm_schema.audit_log WHERE tenant_id=$1 AND action='ATTENDANCE_HR_ADJUSTED'`, [tenantId])).length).toBe(1);
  });

  it('thêm giờ ra còn thiếu: lượt mới có nguồn MANUAL_CORRECTION trỏ về bản ghi điều chỉnh', async () => {
    await punch('IN', '07:58');
    const result = await adjust({ addPunches: [{ kind: 'OUT', at: at('17:10') }], reason: 'Quên chấm ra' });
    expect(result).toMatchObject({ voided: 0, added: 1 });
    const added = (await q(`SELECT source, evidence, created_by FROM hrm_schema.attendance_events WHERE tenant_id=$1 AND event_kind='OUT'`, [tenantId]))[0];
    expect(added).toMatchObject({ source: 'MANUAL_CORRECTION', created_by: actor });
    expect(added.evidence).toMatchObject({ correctionId: result.adjustmentId, adjustedByHr: true });
    expect(new Date((await q(`SELECT check_out_at FROM hrm_schema.attendances WHERE tenant_id=$1 AND employee_id=$2 AND work_date=$3`, [tenantId, employeeId, DAY]))[0].check_out_at).toISOString()).toBe(at('17:10'));
  });

  it('danh sách lượt chấm trả lý do, người huỷ và lượt do HR thêm (lịch sử điều chỉnh)', async () => {
    const duplicate = await punch('IN', '07:56');
    await punch('IN', '07:55');
    await adjust({ voidEventIds: [duplicate], addPunches: [{ kind: 'OUT', at: at('17:00') }], reason: 'Chấm hai lần và quên chấm ra' });
    const controller = Object.create(HrmAttendanceController.prototype) as HrmAttendanceController;
    Object.assign(controller, { ctx: { scoped: async () => ({ pool, tenantId, employeeId: null }) } });
    const { data } = await controller.listEvents({ headers: {} } as Request, employeeId, DAY, DAY);
    const rows = data as Record<string, unknown>[];
    const voided = rows.find((r) => r.id === duplicate)!;
    expect(voided).toMatchObject({ voided_reason: 'Chấm hai lần và quên chấm ra', voided_reason_name: HR_ATTENDANCE_ADJUST_REASON_NAME, voided_by_name: 'HR Thử' });
    expect(rows.find((r) => r.event_kind === 'OUT')).toMatchObject({ added_reason: 'Chấm hai lần và quên chấm ra', added_by_name: 'HR Thử' });
  });

  it('chặn: thiếu lý do, không chọn gì, lượt không thuộc ngày/nhân viên hoặc đã huỷ', async () => {
    const event = await punch('IN', '07:55');
    await expect(adjust({ voidEventIds: [event], reason: ' a ' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(adjust({})).rejects.toBeInstanceOf(BadRequestException);
    await expect(adjust({ voidEventIds: [randomUUID()] })).rejects.toBeInstanceOf(ConflictException);
    await adjust({ voidEventIds: [event] });
    await expect(adjust({ voidEventIds: [event] })).rejects.toBeInstanceOf(ConflictException);
  });

  it('tháng đã chốt đơn từ thì không điều chỉnh được (phải mở lại tháng); không có thay đổi nào được ghi', async () => {
    const event = await punch('IN', '07:55');
    await pool.query(
      `INSERT INTO hrm_schema.timesheet_periods (tenant_id,period_code,from_date,to_date,status,requests_closed_at) VALUES ($1,'2026-09','2026-09-01','2026-09-30','OPEN',now())`,
      [tenantId],
    );
    await expect(adjust({ voidEventIds: [event] })).rejects.toBeInstanceOf(ConflictException);
    expect((await active()).length).toBe(1);
    expect((await q(`SELECT count(*)::int n FROM hrm_schema.attendance_corrections WHERE tenant_id=$1`, [tenantId]))[0].n).toBe(0);
    expect((await q(`SELECT count(*)::int n FROM hrm_schema.attendance_adjustments WHERE tenant_id=$1`, [tenantId]))[0].n).toBe(0);
  });

  it('điều chỉnh của HR không là đơn giải trình: không tính hạn mức, không có trong bảng đơn, không phát sự kiện đơn; đơn thật vẫn tính', async () => {
    const duplicate = await punch('IN', '07:56');
    await punch('IN', '07:55');
    const outboxBefore = (await q(`SELECT count(*)::int n FROM integration_schema.outbox_events WHERE aggregate_type='hrm-request'`))[0].n;
    await adjust({ voidEventIds: [duplicate], reason: 'Chấm hai lần' });
    await adjust({ addPunches: [{ kind: 'OUT', at: at('17:00') }], reason: 'Quên chấm ra' });
    expect(await countApprovedInMonth(pool, tenantId, employeeId, 'correction', 'ATTENDANCE_CORRECTION', DAY)).toBe(0);
    expect((await q(`SELECT count(*)::int n FROM hrm_schema.attendance_corrections WHERE tenant_id=$1`, [tenantId]))[0].n).toBe(0);
    expect((await q(`SELECT count(*)::int n FROM integration_schema.outbox_events WHERE aggregate_type='hrm-request'`))[0].n).toBe(outboxBefore);
    expect((await q(`SELECT count(*)::int n FROM hrm_schema.attendance_adjustments WHERE tenant_id=$1`, [tenantId]))[0].n).toBe(2);
    // Đơn giải trình công thật của nhân viên (đã duyệt) vẫn được tính vào hạn mức.
    const userId = (await q(`SELECT user_id FROM core_schema.employees WHERE id=$1`, [employeeId]))[0].user_id;
    await pool.query(
      `INSERT INTO hrm_schema.attendance_corrections (tenant_id,employee_id,request_date,reason,status,submitted_by,approved_by,approved_at,reason_id,reason_name)
       VALUES ($1,$2,$3,'Quên chấm vào','APPROVED',$4,$5,now(),$6,'Quên chấm công')`,
      [tenantId, employeeId, DAY, userId, actor, randomUUID()],
    );
    expect(await countApprovedInMonth(pool, tenantId, employeeId, 'correction', 'ATTENDANCE_CORRECTION', DAY)).toBe(1);
  });

  it('bảng công: lượt HR huỷ / thêm không thành nguồn "đơn giải trình" của ngày, đơn thật vẫn là nguồn; lượt huỷ vẫn bị loại', async () => {
    const duplicate = await punch('IN', '07:56');
    await punch('IN', '07:55');
    await adjust({ voidEventIds: [duplicate], addPunches: [{ kind: 'OUT', at: at('17:00') }], reason: 'Chấm hai lần và quên chấm ra' });
    const scope = { employees: [{ employee_id: employeeId, join_date: '2020-01-01', inactive_from: null }], dates: [DAY] };
    let inputs = await loadTimesheetInputs(pool, tenantId, DAY, DAY, scope);
    expect(inputs.correctionIds(employeeId, DAY)).toEqual([]);
    expect(inputs.punches(employeeId, DAY).map((p) => p.event_kind)).toEqual(['IN', 'OUT']);
    // Đơn giải trình thật huỷ một lượt: là nguồn của ngày.
    const userId = (await q(`SELECT user_id FROM core_schema.employees WHERE id=$1`, [employeeId]))[0].user_id;
    const real = (
      await q(
        `INSERT INTO hrm_schema.attendance_corrections (tenant_id,employee_id,request_date,reason,status,submitted_by,approved_by,approved_at)
         VALUES ($1,$2,$3,'x','APPROVED',$4,$5,now()) RETURNING id`,
        [tenantId, employeeId, DAY, userId, actor],
      )
    )[0].id as string;
    const late = await punch('OUT', '18:00');
    await pool.query(`UPDATE hrm_schema.attendance_events SET voided_by_correction_id=$2 WHERE id=$1`, [late, real]);
    inputs = await loadTimesheetInputs(pool, tenantId, DAY, DAY, scope);
    expect(inputs.correctionIds(employeeId, DAY)).toEqual([real]);
  });
});
