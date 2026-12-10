import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createPostgresPool } from '@enterprise-platform/adapter-database';
import type { Request } from 'express';
import type { Pool, PoolClient } from 'pg';
import { ingestEvent } from '../infrastructure/hrm-attendance-ingest';
import { loadBoard } from '../infrastructure/hrm-timesheet-board';
import { loadPayrollTimesheetFacts } from '../infrastructure/hrm-payroll-timesheet-facts';
import { approveAbsence } from '../infrastructure/hrm-absence';
import { reverseApprovedRequest } from '../infrastructure/hrm-request-reversal';
import { calculateMonth, parseMonth } from '../infrastructure/hrm-timesheet-month';
import { testApprovalPolicy } from '../infrastructure/hrm-test-support';
import { hrmTransaction } from '../infrastructure/hrm-transaction';
import { HrmAbsenceController } from './hrm-absence.controller';
import { HrmRequestReasonController } from './hrm-request-reason.controller';
import { HrmTimeSettingsController } from './hrm-time-settings.controller';

jest.mock('../infrastructure/hrm-context.service.js', () => ({
  HrmContextService: class {},
}));

const integration = process.env.HRM_TEST_ADMIN_URL ? describe : describe.skip;

async function registeredMigrations(): Promise<string[]> {
  const source = await readFile(
    resolve(process.cwd(), '../../../packages/platform/entitlement/src/lib/tenant-migrations.ts'),
    'utf8',
  );
  const pathsBetween = (from: string, to: string) => {
    const start = source.indexOf(from);
    const end = source.indexOf(to, start + 1);
    return [...source.slice(start, end === -1 ? undefined : end).matchAll(/path:\s*'([^']+)'/g)].map((m) => m[1]);
  };
  return [
    ...pathsBetween('export const TENANT_CORE_MIGRATIONS', 'export const TENANT_MODULE_MIGRATIONS'),
    'tenant/0001-integration.sql',
    ...pathsBetween('  hrm: [', '  inventory: ['),
  ];
}

const MONTH = '2026-11';
const TODAY = '2026-12-15';

integration('Đơn vắng mặt: tạo -> duyệt -> bảng công -> tính công -> dữ kiện lương (PostgreSQL)', () => {
  const databaseName = 'hrm_test_' + randomUUID().replace(/-/g, '');
  const tenantId = randomUUID();
  const userId = randomUUID();
  const approverId = randomUUID();
  const employeeId = randomUUID();
  const req = { headers: {} } as Request;
  let admin: ReturnType<typeof createPostgresPool>;
  let pool: ReturnType<typeof createPostgresPool>;
  const reasons: Record<'FAMILY' | 'PERSONAL' | 'COMPANY' | 'MEDICAL', string> = {} as never;

  const range = parseMonth(MONTH);
  const tx = <T>(work: (db: PoolClient) => Promise<T>) => hrmTransaction(pool as unknown as Pool, work);
  const principal = { userId, permissions: ['hrm.manage'] };
  const approver = { userId: approverId, permissions: ['hrm.manage'] };
  const ctx = (who: { userId: string; permissions: string[] } = principal) =>
    ({
      has: () => true,
      getProxyRequestContext: async function (this: any, req: any, requested?: string) {
        return { ...(await this.getRequestContext(req, requested)), onBehalf: undefined };
      },
      getRequestContext: async (_req: Request, requested?: string) => ({
        pool,
        tenantId,
        employeeId: requested ?? employeeId,
        principal: who,
      }),
      scoped: async (_req: Request, _permission: string, requested?: string) => ({
        pool,
        tenantId,
        employeeId: requested,
        principal: who,
      }),
      getContext: async () => ({ pool, tenantId, principal: who }),
      approverContext: async () => ({ pool, tenantId, principal: who, employeeId }),
      resolveEmployee: async () => ({ employeeId }),
      procedureAvailable: async () => false,
    }) as any;
  const bridge = { startOrResume: jest.fn() } as any;
  const controller = (who = principal) => new HrmAbsenceController(ctx(who), bridge, testApprovalPolicy());

  const create = (date: string, from: string, to: string, reason: keyof typeof reasons, extra: Record<string, unknown> = {}) =>
    controller().create(req, {
      employeeId,
      reasonId: reasons[reason],
      fromAt: `${date}T${from}`,
      toAt: `${date}T${to}`,
      ...extra,
    } as any);
  const approve = (id: string) => tx((db) => approveAbsence(db, tenantId, approverId, id));
  const punch = (date: string, kind: 'IN' | 'OUT', hhmm: string) =>
    ingestEvent(pool as unknown as Pool, tenantId, userId, {
      employeeId,
      kind,
      occurredAt: new Date(`${date}T${hhmm}:00+07:00`).toISOString(),
      source: 'BIOMETRIC_DEVICE',
      externalEventId: randomUUID(),
    });
  const board = async (date: string) =>
    (await tx((db) => loadBoard(db, tenantId, { from: range.from, to: range.to, employeeIds: [employeeId], today: TODAY }))).employees[0]
      .days[date];

  beforeAll(async () => {
    const url = new URL(process.env.HRM_TEST_ADMIN_URL!);
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Only local disposable PostgreSQL is allowed');
    admin = createPostgresPool(url.toString());
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    url.pathname = '/' + databaseName;
    pool = createPostgresPool(url.toString());
    for (const path of await registeredMigrations())
      await pool.query(await readFile(resolve(process.cwd(), '../../../migrations', path), 'utf8'));

    for (const [id, name] of [[userId, 'Nguyễn Văn An'], [approverId, 'Người duyệt']] as const)
      await pool.query(`INSERT INTO core_schema.users (id, full_name, email, password_hash) VALUES ($1,$2,$3,'test')`, [id, name, `${id}@example.test`]);
    await pool.query(`INSERT INTO core_schema.employees (id, tenant_id, user_id, full_name) VALUES ($1,$2,$3,'Nguyễn Văn An')`, [employeeId, tenantId, userId]);
    await pool.query(`INSERT INTO hrm_schema.employee_profiles (employee_id, tenant_id, employee_code, join_date) VALUES ($1,$2,'NV001','2026-01-01')`, [employeeId, tenantId]);
    // Ca sáng 07:30-11:30, không nghỉ trưa, không ân hạn; thứ Hai đến thứ Sáu đi làm, cuối tuần nghỉ.
    const shiftId = (
      await pool.query(
        `INSERT INTO hrm_schema.shift_definitions (tenant_id,code,name,start_time,end_time,cross_midnight,break_minutes,grace_late_minutes,grace_early_minutes)
         VALUES ($1,'SANG','Ca sáng','07:30','11:30',false,0,0,0) RETURNING id`,
        [tenantId],
      )
    ).rows[0].id;
    await pool.query(
      `INSERT INTO hrm_schema.employee_work_days (tenant_id,employee_id,work_date,day_type,shift_id,source)
       SELECT $1,$2,d::date,CASE WHEN extract(isodow FROM d) >= 6 THEN 'OFF' ELSE 'SHIFT' END,
              CASE WHEN extract(isodow FROM d) >= 6 THEN NULL ELSE $3::uuid END,'MANUAL'
         FROM generate_series('2026-11-01'::date,'2026-11-30'::date,'1 day') d`,
      [tenantId, employeeId, shiftId],
    );
    // Lý do đơn vắng mặt tạo qua đúng API cấu hình (không chèn thẳng): kiểm luôn luật có lương / tính công.
    const reasonApi = new HrmRequestReasonController(ctx());
    const make = async (code: keyof typeof reasons, name: string, paid: boolean, countsAsWork: boolean) => {
      reasons[code] = (await reasonApi.create(req, { kind: 'ABSENCE', name, paid, countsAsWork } as any)).data.id;
    };
    await make('FAMILY', 'Bận việc gia đình', false, false);
    await make('PERSONAL', 'Việc cá nhân', false, false);
    await make('COMPANY', 'Đi việc công ty', true, true);
    await make('MEDICAL', 'Khám bệnh', true, false);
  }, 180_000);

  afterAll(async () => {
    await pool?.end();
    if (admin) {
      if (!/^hrm_test_[a-f0-9]{32}$/.test(databaseName)) throw new Error('Invalid test database');
      await admin.query(`DROP DATABASE IF EXISTS "${databaseName}"`);
      await admin.end();
    }
  }, 60_000);

  it('migration 0106 chạy lại được trên cơ sở dữ liệu đã có', async () => {
    const sql = await readFile(resolve(process.cwd(), '../../../migrations/tenant/hrm/0106-hrm-absence-requests.sql'), 'utf8');
    await pool.query(sql);
    await pool.query(sql);
  });

  it('cấu hình lý do: tính công kéo theo có lương, loại đơn khác không có "tính công"', async () => {
    const reasonApi = new HrmRequestReasonController(ctx());
    const list = (await reasonApi.list(req, 'ABSENCE', 'true')).data;
    expect(list.find((r) => r.id === reasons.COMPANY)).toMatchObject({ paid: true, countsAsWork: true });
    expect(list.find((r) => r.id === reasons.FAMILY)).toMatchObject({ paid: false, countsAsWork: false });
    expect(list.find((r) => r.id === reasons.MEDICAL)).toMatchObject({ paid: true, countsAsWork: false });
    // Bật tính công mà tắt có lương là mâu thuẫn.
    await expect(reasonApi.create(req, { kind: 'ABSENCE', name: 'Sai', paid: false, countsAsWork: true } as any)).rejects.toThrow(/Tính công/);
    await expect(reasonApi.create(req, { kind: 'OVERTIME', name: 'Sai OT', countsAsWork: true } as any)).rejects.toThrow(/vắng mặt/);
    // Chỉ bật tính công thì có lương theo; tắt có lương thì tắt luôn tính công.
    const updated = await reasonApi.update(req, reasons.FAMILY, { countsAsWork: true } as any);
    expect(updated.data).toMatchObject({ paid: true, countsAsWork: true });
    const back = await reasonApi.update(req, reasons.FAMILY, { paid: false } as any);
    expect(back.data).toMatchObject({ paid: false, countsAsWork: false });
  });

  it('kiểm tra khi tạo đơn: trong ca, trong một ngày, ngày có ca, không trùng đơn khác, lý do bắt buộc', async () => {
    await expect(create('2026-11-03', '06:00', '07:00', 'FAMILY')).rejects.toThrow(/trong ca/);
    await expect(create('2026-11-03', '10:30', '12:30', 'FAMILY')).rejects.toThrow(/trong ca/);
    await expect(create('2026-11-07', '07:30', '08:30', 'FAMILY')).rejects.toThrow(/ngày nghỉ/);
    await expect(
      controller().create(req, { employeeId, reasonId: reasons.FAMILY, fromAt: '2026-11-03T08:00', toAt: '2026-11-04T08:00' } as any),
    ).rejects.toThrow(/một ngày/);
    await expect(controller().create(req, { employeeId, fromAt: '2026-11-03T07:30', toAt: '2026-11-03T08:30' } as any)).rejects.toThrow(/lý do/i);
    const first = await create('2026-11-30', '08:00', '09:00', 'FAMILY');
    expect(first.data).toMatchObject({ status: 'PENDING', workDate: '2026-11-30', durationMinutes: 60, paid: false, countsAsWork: false, reasonName: 'Bận việc gia đình' });
    // Trùng khoảng giờ với đơn đang chờ: chặn; khoảng liền kề (không chồng) thì được.
    await expect(create('2026-11-30', '08:30', '09:30', 'PERSONAL')).rejects.toMatchObject({ status: 409 });
    const adjacent = await create('2026-11-30', '09:00', '09:30', 'PERSONAL');
    expect(adjacent.data.status).toBe('PENDING');
    // Bản chụp cờ: đổi cấu hình lý do sau đó không đổi đơn đã tạo.
    await new HrmRequestReasonController(ctx()).update(req, reasons.PERSONAL, { paid: true } as any);
    const stored = await pool.query(`SELECT paid FROM hrm_schema.absence_requests WHERE id=$1`, [adjacent.data.id]);
    expect(stored.rows[0].paid).toBe(false);
    await new HrmRequestReasonController(ctx()).update(req, reasons.PERSONAL, { paid: false } as any);
  });

  it('5 tình huống bắt buộc: bảng công xem trực tiếp theo đơn đã duyệt, đơn chưa duyệt không ảnh hưởng', async () => {
    // 1. Đi làm 08:30, có đơn vắng 07:30-08:30 (đã duyệt): vắng có phép, không đi trễ.
    const d1 = await create('2026-11-03', '07:30', '08:30', 'FAMILY');
    await punch('2026-11-03', 'IN', '08:30');
    await punch('2026-11-03', 'OUT', '11:30');
    // Đơn chưa duyệt: vẫn tính đi trễ 60 phút như khi không có đơn.
    expect(await board('2026-11-03')).toMatchObject({ lateMinutes: 60, workedMinutes: 180, paidMinutes: 180 });
    expect((await board('2026-11-03')).absence).toBeUndefined();
    await approve(d1.data.id);
    const day1 = await board('2026-11-03');
    expect(day1).toMatchObject({ lateMinutes: 0, earlyLeaveMinutes: 0, workedMinutes: 180, paidMinutes: 180 });
    expect(day1.absence).toEqual({ workMinutes: 0, paidMinutes: 0, unpaidMinutes: 60, authorizedMinutes: 60 });
    expect(day1.sources?.find((s) => s.kind === 'ABSENCE')).toMatchObject({ id: d1.data.id, minutes: 60, label: 'Bận việc gia đình' });
    expect(day1.requests?.find((r) => r.kind === 'ABSENCE')).toMatchObject({ status: 'APPROVED', reasonName: 'Bận việc gia đình', minutes: 60 });

    // 1b. Không làm đơn: vắng không phép = đi trễ 60 phút.
    await punch('2026-11-04', 'IN', '08:30');
    await punch('2026-11-04', 'OUT', '11:30');
    expect(await board('2026-11-04')).toMatchObject({ lateMinutes: 60, workedMinutes: 180 });

    // 2. Đơn 07:30-08:30, chấm vào 08:31: đi trễ 1 phút, không phải 61.
    const d2 = await create('2026-11-05', '07:30', '08:30', 'FAMILY');
    await approve(d2.data.id);
    await punch('2026-11-05', 'IN', '08:31');
    await punch('2026-11-05', 'OUT', '11:30');
    expect(await board('2026-11-05')).toMatchObject({ lateMinutes: 1, workedMinutes: 179 });

    // 3. Đơn giữa ca 09:00-10:00 việc cá nhân (không lương): loại 1 giờ khỏi thời gian làm việc dù vẫn chấm suốt ca.
    const d3 = await create('2026-11-06', '09:00', '10:00', 'PERSONAL');
    await approve(d3.data.id);
    await punch('2026-11-06', 'IN', '07:30');
    await punch('2026-11-06', 'OUT', '11:30');
    expect(await board('2026-11-06')).toMatchObject({ lateMinutes: 0, earlyLeaveMinutes: 0, workedMinutes: 180, paidMinutes: 180 });

    // 4. Đơn 07:30-08:30 đi việc công ty: vẫn tính công và có lương.
    const d4 = await create('2026-11-09', '07:30', '08:30', 'COMPANY');
    await approve(d4.data.id);
    await punch('2026-11-09', 'IN', '08:30');
    await punch('2026-11-09', 'OUT', '11:30');
    const day4 = await board('2026-11-09');
    expect(day4).toMatchObject({ lateMinutes: 0, workedMinutes: 240, paidMinutes: 240 });
    expect(day4.absence).toEqual({ workMinutes: 60, paidMinutes: 0, unpaidMinutes: 0, authorizedMinutes: 60 });

    // 5. Khám bệnh giữa ca (không tính công, có lương): trừ giờ làm nhưng vẫn được trả lương.
    const d5 = await create('2026-11-10', '09:00', '10:00', 'MEDICAL');
    await approve(d5.data.id);
    await punch('2026-11-10', 'IN', '07:30');
    await punch('2026-11-10', 'OUT', '11:30');
    expect(await board('2026-11-10')).toMatchObject({ workedMinutes: 180, paidMinutes: 240 });
  });

  it('đơn đã duyệt bị đảo (hủy phê duyệt) thì ngày công trở lại như chưa có đơn', async () => {
    const d = await create('2026-11-11', '07:30', '08:30', 'FAMILY');
    await punch('2026-11-11', 'IN', '08:30');
    await punch('2026-11-11', 'OUT', '11:30');
    await approve(d.data.id);
    expect(await board('2026-11-11')).toMatchObject({ lateMinutes: 0 });
    const reversal = await tx((db) => reverseApprovedRequest(db, tenantId, approverId, 'absence', d.data.id, null, 'Duyệt nhầm'));
    expect(reversal.outcome).toBe('PENDING');
    expect(await board('2026-11-11')).toMatchObject({ lateMinutes: 60 });
    // Đơn về chờ duyệt có thể bị từ chối: vẫn không ảnh hưởng công.
    await controller(approver).reject(req, d.data.id, 'Không hợp lệ');
    expect(await board('2026-11-11')).toMatchObject({ lateMinutes: 60 });
    const row = await pool.query(`SELECT status, applied_at FROM hrm_schema.absence_requests WHERE id=$1`, [d.data.id]);
    expect(row.rows[0]).toMatchObject({ status: 'REJECTED', applied_at: null });
  });

  it('đơn bị huỷ không ảnh hưởng công; duyệt hai lần là idempotent', async () => {
    const d = await create('2026-11-12', '07:30', '08:30', 'FAMILY');
    await controller(approver).cancel(req, d.data.id);
    await punch('2026-11-12', 'IN', '08:30');
    await punch('2026-11-12', 'OUT', '11:30');
    expect(await board('2026-11-12')).toMatchObject({ lateMinutes: 60 });
    await expect(approve(d.data.id)).rejects.toThrow(/không còn chờ duyệt/);
    const e = await create('2026-11-13', '09:00', '09:30', 'FAMILY');
    await approve(e.data.id);
    await approve(e.data.id);
  });

  it('tính công tháng lưu số liệu theo ngày; dữ kiện lương có biến vắng mặt và số lần vượt hạn mức', async () => {
    const result = await tx((db) => calculateMonth(db, tenantId, userId, range));
    expect(result.count).toBeGreaterThan(0);
    const periodId = (await pool.query(`SELECT id FROM hrm_schema.timesheet_periods WHERE tenant_id=$1 AND period_code=$2`, [tenantId, MONTH])).rows[0].id;
    const row = async (date: string) =>
      (await pool.query(`SELECT * FROM hrm_schema.timesheets WHERE tenant_id=$1 AND period_id=$2 AND employee_id=$3 AND work_date=$4::date`, [tenantId, periodId, employeeId, date])).rows[0];
    // Cùng số với bảng công xem trực tiếp.
    expect(await row('2026-11-03')).toMatchObject({ late_minutes: 0, worked_minutes: 180, paid_minutes: 180 });
    expect(await row('2026-11-04')).toMatchObject({ late_minutes: 60, worked_minutes: 180, paid_minutes: 180 });
    expect(await row('2026-11-05')).toMatchObject({ late_minutes: 1, worked_minutes: 179 });
    expect(await row('2026-11-06')).toMatchObject({ worked_minutes: 180, paid_minutes: 180 });
    expect(await row('2026-11-09')).toMatchObject({ worked_minutes: 240, paid_minutes: 240 });
    expect(await row('2026-11-10')).toMatchObject({ worked_minutes: 180, paid_minutes: 240 });
    expect(await row('2026-11-11')).toMatchObject({ late_minutes: 60 });
    const snap = (await row('2026-11-03')).calculation_snapshot;
    expect(snap.absence).toEqual({ workMinutes: 0, paidMinutes: 0, unpaidMinutes: 60, unauthorizedMinutes: 0 });
    expect(snap.absenceIds).toHaveLength(1);
    expect((await row('2026-11-03')).sources).toEqual([expect.objectContaining({ kind: 'ABSENCE', minutes: 60, label: 'Bận việc gia đình' })]);
    // Ngày không có đơn vắng mặt giữ nguyên snapshot như trước (không thêm khoá mới).
    expect((await row('2026-11-04')).calculation_snapshot).not.toHaveProperty('absence');

    // Dữ kiện lương: hạn mức 2 lần đi muộn / về sớm mỗi tháng; trong tháng có 3 lần trễ (04, 05, 11/11, 12/11 = 4 lần).
    await new HrmTimeSettingsController(ctx()).lateEarly(req, { allowedPerMonth: 2, effectiveFrom: '2026-11-01', reason: 'Quy chế chuyên cần' });
    const facts = await loadPayrollTimesheetFacts(pool as unknown as PoolClient, tenantId, periodId, employeeId);
    expect(facts.totals).toMatchObject({
      ABSENCE_WORK_MINUTES: 60,
      ABSENCE_PAID_MINUTES: 60,
      ABSENCE_UNPAID_MINUTES: 60 + 60 + 60 + 30,
      ABSENCE_AUTHORIZED_MINUTES: 60 + 60 + 210,
    });
    // Trễ ở 04/11 (60), 05/11 (1), 11/11 (60) và 12/11 (60).
    expect(facts.totals.ABSENCE_UNAUTHORIZED_MINUTES).toBe(60 + 1 + 60 + 60);
    expect(facts.totals.LATE_TIMES).toBe(4);
    expect(facts.totals.LATE_EARLY_TIMES).toBe(4);
    expect(facts.totals.LATE_EARLY_EXCESS_TIMES).toBe(2);
    // Hạn mức theo phiên bản: bản có hiệu lực từ tháng sau không ảnh hưởng tháng này; bỏ hạn mức thì không có số vượt.
    await new HrmTimeSettingsController(ctx()).lateEarly(req, { allowedPerMonth: null, effectiveFrom: '2026-12-01', reason: 'Bỏ hạn mức' });
    const again = await loadPayrollTimesheetFacts(pool as unknown as PoolClient, tenantId, periodId, employeeId);
    expect(again.totals.LATE_EARLY_EXCESS_TIMES).toBe(2);
  });
});
