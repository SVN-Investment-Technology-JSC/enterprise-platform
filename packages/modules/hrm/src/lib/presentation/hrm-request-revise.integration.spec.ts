import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createPostgresPool } from '@enterprise-platform/adapter-database';
import type { Request } from 'express';
import { HrmApprovalRouteController } from './hrm-approval-route.controller';
import { HrmAttendanceController } from './hrm-attendance.controller';
import { HrmLeaveController } from './hrm-leave.controller';
import { HrmPayrollSettingsController } from './hrm-payroll-settings.controller';
import { HrmRequestController } from './hrm-request.controller';
import { HrmRequestReviseController } from './hrm-request-revise.controller';
import { HrmApprovalPolicyService } from '../infrastructure/hrm-approval-policy';
import { fakeOrgScope } from '../infrastructure/hrm-test-support';

jest.mock('../infrastructure/hrm-context.service.js', () => ({
  HrmContextService: class {},
}));
// Procedure Engine giả: người duyệt có đang được giao bước hiện tại hay không do test đặt.
const mockProcedureApi = {
  actionable: true,
};
jest.mock('../infrastructure/hrm-procedure-api.js', () => {
  const actual = jest.requireActual('../infrastructure/hrm-procedure-api.js');
  return {
    ...actual,
    fetchActionableProcedureInstanceIds: jest.fn(async (_t: string, _u: string, ids: string[]) =>
      mockProcedureApi.actionable ? ids : [],
    ),
  };
});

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

/**
 * Trả lại đơn để bổ sung (khác từ chối), người nộp gửi lại chính đơn đó, người duyệt tự chỉnh sửa đơn — trên PostgreSQL thật.
 * Ca hành chính DAY 08:00-17:00 (thứ Hai đến thứ Sáu); M là quản lý của A; X có quyền duyệt nhưng ngoài phạm vi.
 */
integration('Người duyệt chỉnh sửa / người nộp sửa đơn đang chờ duyệt (PostgreSQL)', () => {
  const databaseName = 'hrm_test_' + randomUUID().replace(/-/g, '');
  const tenantId = randomUUID();
  const req = { headers: {} } as Request;
  let pool: ReturnType<typeof createPostgresPool>;
  let admin: ReturnType<typeof createPostgresPool>;
  const ids = {
    userA: randomUUID(),
    empA: randomUUID(),
    userM: randomUUID(),
    empM: randomUUID(),
    userX: randomUUID(),
    empX: randomUUID(),
    posMgr: randomUUID(),
    posStaff: randomUUID(),
  };
  type Who = { userId: string; permissions: string[] };
  const APPROVE = ['hrm.request.approve'];
  const as = {
    a: { userId: ids.userA, permissions: [] } as Who,
    manager: { userId: ids.userM, permissions: APPROVE } as Who,
    outsider: { userId: ids.userX, permissions: APPROVE } as Who,
  };
  const policyOf = (who: Who) => new HrmApprovalPolicyService(fakeOrgScope(who.userId === ids.userM ? [ids.userA] : []));
  const ctx = (who: Who) =>
    ({
      has: () => true,
      getProxyRequestContext: async function (this: any, r: any, requested?: string) {
        return { ...(await this.getRequestContext(r, requested)), onBehalf: undefined };
      },
      getRequestContextOrProxy: async function (this: any, r: any, requested?: string) {
        return this.getRequestContext(r, requested);
      },
      getRequestContext: async (_r: Request, requested?: string) => ({
        pool,
        tenantId,
        employeeId: requested ?? ids.empA,
        principal: who,
      }),
      scoped: async (_r: Request, _p: string, requested?: string) => ({ pool, tenantId, employeeId: requested, principal: who }),
      getContext: async () => ({ pool, tenantId, principal: who }),
      approverContext: async () => ({ pool, tenantId, principal: who, employeeId: ids.empA }),
      resolveEmployee: async (_p: unknown, _t: string, userId: string) => ({
        employeeId: userId === ids.userA ? ids.empA : userId === ids.userM ? ids.empM : ids.empX,
      }),
      procedureAvailable: async () => false,
    }) as any;
  const bridgeCalls: { action: string; returnToStepId?: string; idempotencyKey: string; comment?: string }[] = [];
  const bridge = {
    startOrResume: async () => undefined,
    applyAction: jest.fn(async (_req: unknown, _ref: unknown, input: any) => {
      bridgeCalls.push(input);
      return {} as never;
    }),
  } as any;
  const leaveC = (who: Who) => new HrmLeaveController(ctx(who), bridge, policyOf(who));
  const reqC = (who: Who) => new HrmRequestController(ctx(who), bridge, policyOf(who));
  const attC = (who: Who) => new HrmAttendanceController(ctx(who), bridge, policyOf(who));
  const retC = (who: Who) => new HrmRequestReviseController(ctx(who), bridge, policyOf(who));

  const reason: Record<string, string> = {};
  let leaveType: string;
  const q = async (sql: string, params: unknown[] = []) => (await pool.query(sql, params)).rows;
  const workdays = (from: string) => {
    let cursor = Date.parse(`${from}T00:00:00Z`);
    return () => {
      for (;;) {
        const d = new Date(cursor);
        cursor += 86400000;
        if (d.getUTCDay() >= 1 && d.getUTCDay() <= 5) return d.toISOString().slice(0, 10);
      }
    };
  };
  const futureDay = workdays('2027-01-04');
  const pastDay = workdays('2026-09-01');

  const mkOt = (day: string, body: Record<string, unknown> = {}) =>
    reqC(as.a).createOtRequest(req, { employeeId: ids.empA, reasonId: reason['OT_WORK'], fromAt: `${day}T18:00`, toAt: `${day}T19:00`, ...body } as any);
  const mkLeave = (day: string) =>
    leaveC(as.a).createLeaveRequest(req, { employeeId: ids.empA, leaveTypeId: leaveType, fromAt: `${day}T08:00`, toAt: `${day}T17:00` } as any);
  const mkTrip = (day: string) =>
    reqC(as.a).createBusinessTripRequest(req, {
      employeeId: ids.empA,
      reasonId: reason['TRIP_PLAN'],
      destination: 'Hà Nội',
      fromAt: `${day}T08:00`,
      toAt: `${day}T17:00`,
    } as any);
  const mkCorrection = async (day: string) => {
    await pool.query(
      `INSERT INTO hrm_schema.attendances (tenant_id,employee_id,work_date,check_in_at,check_out_at,attendance_source,status)
       VALUES ($1,$2,$3,$4,NULL,'WEB_PORTAL','MISSING_PUNCH') ON CONFLICT DO NOTHING`,
      [tenantId, ids.empA, day, `${day}T08:00:00+07:00`],
    );
    return attC(as.a).createCorrection(req, {
      employeeId: ids.empA,
      reasonId: reason['CORR_FORGOT'],
      requestDate: day,
      punches: [{ kind: 'OUT', at: `${day}T17:00:00+07:00` }],
      description: 'Quên chấm ra',
    } as any);
  };
  const otRow = async (id: string) => (await q(`SELECT * FROM hrm_schema.ot_requests WHERE id=$1`, [id]))[0];
  const events = async (id: string, type: string) =>
    (await q(`SELECT payload->'payload' AS p FROM integration_schema.outbox_events WHERE aggregate_id=$1 AND event_type=$2`, [id, type])).map(
      (r) => r.p,
    );
  const comments = async (id: string) =>
    q(`SELECT kind, decision, body, author_user_id FROM hrm_schema.request_comments WHERE request_id=$1 ORDER BY created_at, id`, [id]);
  const audits = async (id: string, action: string) =>
    q(`SELECT actor_id, detail FROM hrm_schema.audit_log WHERE entity_id=$1 AND action=$2`, [id, action]);
  const closeMonthOf = async (day: string) => {
    const code = `T${day.slice(0, 7)}-LOCK`;
    await pool.query(
      `INSERT INTO hrm_schema.timesheet_periods (tenant_id,period_code,from_date,to_date,status)
       VALUES ($1,$2,$3::date,($3::date + interval '1 month' - interval '1 day')::date,'LOCKED')`,
      [tenantId, code, `${day.slice(0, 7)}-01`],
    );
    return () => pool.query(`DELETE FROM hrm_schema.timesheet_periods WHERE tenant_id=$1 AND period_code=$2`, [tenantId, code]);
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

    for (const [userId, employeeId, name, code] of [
      [ids.userA, ids.empA, 'Nhân viên A', 'NVA'],
      [ids.userM, ids.empM, 'Trưởng phòng M', 'QLM'],
      [ids.userX, ids.empX, 'Người ngoài X', 'NGX'],
    ] as const) {
      await pool.query(`INSERT INTO core_schema.users (id, full_name, email, password_hash) VALUES ($1,$2,$3,'test')`, [
        userId,
        name,
        `${code.toLowerCase()}@example.test`,
      ]);
      await pool.query(`INSERT INTO core_schema.employees (id, tenant_id, user_id, full_name) VALUES ($1,$2,$3,$4)`, [employeeId, tenantId, userId, name]);
      await pool.query(
        `INSERT INTO hrm_schema.employee_profiles (employee_id, tenant_id, employee_code, join_date) VALUES ($1,$2,$3,'2026-01-01')`,
        [employeeId, tenantId, code],
      );
    }
    const shift = (
      await pool.query(
        `INSERT INTO hrm_schema.shift_definitions (tenant_id,code,name,start_time,end_time,cross_midnight,break_minutes,grace_late_minutes,grace_early_minutes,break_start_time,break_end_time)
         VALUES ($1,'DAY','Hành chính','08:00','17:00',false,60,0,0,'12:00','13:00') RETURNING id`,
        [tenantId],
      )
    ).rows[0].id as string;
    await pool.query(
      `INSERT INTO hrm_schema.employee_work_days (tenant_id,employee_id,work_date,day_type,shift_id,source)
       SELECT $1,$2,d::date,CASE WHEN extract(isodow FROM d) >= 6 THEN 'OFF' ELSE 'SHIFT' END,
              CASE WHEN extract(isodow FROM d) >= 6 THEN NULL ELSE $3::uuid END,'MANUAL'
         FROM generate_series('2026-09-01'::date,'2027-03-31'::date,'1 day') d`,
      [tenantId, ids.empA, shift],
    );
    leaveType = (
      await pool.query(
        `INSERT INTO hrm_schema.leave_types (tenant_id,code,name,unit,paid,deduct_balance) VALUES ($1,'NGHI_NGAY','Nghỉ việc riêng','DAYS',true,false) RETURNING id`,
        [tenantId],
      )
    ).rows[0].id as string;
    const addReason = async (kind: string, code: string) => {
      reason[code] = (
        await pool.query(
          `INSERT INTO hrm_schema.request_reasons (tenant_id,kind,code,name,active,requires_description) VALUES ($1,$2,$3,$3,true,false) RETURNING id`,
          [tenantId, kind, code],
        )
      ).rows[0].id as string;
    };
    await addReason('OVERTIME', 'OT_WORK');
    await addReason('OVERTIME', 'OT_URGENT');
    await addReason('BUSINESS_TRIP', 'TRIP_PLAN');
    await addReason('ATTENDANCE_CORRECTION', 'CORR_FORGOT');
    await new HrmPayrollSettingsController(ctx(as.manager)).overtime(req, {
      effectiveFrom: '2025-01-01',
      reason: 'Thiết lập chính sách OT',
      dailyLimitMinutes: 480,
      weeklyLimitMinutes: 2400,
      monthlyLimitMinutes: 6000,
      yearlyLimitMinutes: 24000,
      weekdayRate: 1.5,
      offRate: 2,
      holidayRate: 3,
      nightRate: 2,
    });
    const route = new HrmApprovalRouteController(ctx(as.manager));
    for (const kind of ['leave', 'ot', 'business_trip', 'correction'] as const)
      await route.putConfig(req, { requestKind: kind, mode: 'DIRECT', fallbackPositionId: null });
  }, 180_000);

  afterAll(async () => {
    await pool?.end();
    if (admin) {
      if (!/^hrm_test_[a-f0-9]{32}$/.test(databaseName)) throw new Error('Invalid test database');
      await admin.query(`DROP DATABASE IF EXISTS "${databaseName}"`);
      await admin.end();
    }
  }, 60_000);

  describe('loại đơn chưa sửa trực tiếp được', () => {
    it('loại đơn chưa cho sửa (tạm ứng): người duyệt và người nộp đều không sửa được, lý do rõ ràng', async () => {
      await expect(retC(as.manager).revise(req, 'advance', randomUUID(), { description: 'x' })).rejects.toMatchObject({
        status: 400,
        response: expect.objectContaining({ message: expect.stringContaining('tạm ứng') }),
      });
      await expect(retC(as.a).ownerRevise(req, 'advance', randomUUID(), { description: 'x' })).rejects.toMatchObject({ status: 400 });
    });
  });

  describe('người nộp sửa đơn đang chờ duyệt của mình', () => {
    it('sửa tại chỗ: kiểm tra lại quy tắc, ghi cũ → mới vào trao đổi và nhật ký, báo người duyệt; người duyệt duyệt tiếp được', async () => {
      const day = futureDay();
      const ot = (await mkOt(day)).data;
      // Một đơn OT khác cùng ngày 20:00-21:00 để kiểm tra trùng giờ như khi tạo đơn.
      await mkOt(day, { fromAt: `${day}T20:00`, toAt: `${day}T21:00` });
      await expect(retC(as.a).ownerRevise(req, 'ot', ot.id, { fromAt: `${day}T18:00`, toAt: `${day}T20:30` })).rejects.toMatchObject({
        status: 409,
      });
      await expect(retC(as.a).ownerRevise(req, 'ot', ot.id, { fromAt: `${day}T10:00`, toAt: `${day}T11:00` })).rejects.toMatchObject({
        status: 400,
      });
      await expect(retC(as.a).ownerRevise(req, 'ot', ot.id, { fromAt: `${day}T18:00`, toAt: `${day}T19:00` })).rejects.toMatchObject({
        status: 400,
      });
      const result = (await retC(as.a).ownerRevise(req, 'ot', ot.id, { fromAt: `${day}T18:00`, toAt: `${day}T19:30` })).data;
      expect(result.changes.map((c: { label: string }) => c.label)).toEqual(expect.arrayContaining(['Thời gian', 'Số phút']));
      const row = await otRow(ot.id);
      expect(row).toMatchObject({ id: ot.id, status: 'PENDING', planned_minutes: 90 });
      const thread = await comments(ot.id);
      expect(thread[thread.length - 1]).toMatchObject({ decision: 'REVISE', author_user_id: ids.userA });
      expect(thread[thread.length - 1].body).toContain('Đã cập nhật đơn:');
      expect(thread[thread.length - 1].body).toContain('Số phút: 60 → 90');
      expect((await audits(ot.id, 'REQUEST_REVISED'))[0].detail).toMatchObject({ by: 'OWNER' });
      const toApprovers = await events(ot.id, 'hrm.request.comment.to-approvers');
      expect(toApprovers).toHaveLength(1);
      expect(toApprovers[0]).toMatchObject({
        actorUserId: ids.userA,
        summary: 'Nhân viên A đã cập nhật đơn làm thêm giờ đang chờ bạn duyệt.',
        approvalPermissions: expect.arrayContaining(['hrm.manage']),
      });
      expect(toApprovers[0].deepLink).toContain('/modules/hrm/approvals?request=');
      await reqC(as.manager).approveOtRequest(req, ot.id);
      expect((await otRow(ot.id)).status).toBe('APPROVED');
      // Đơn đã kết thúc: không sửa được nữa.
      await expect(retC(as.a).ownerRevise(req, 'ot', ot.id, { description: 'Sửa sau khi duyệt' })).rejects.toMatchObject({
        status: 409,
      });
    });

    it('người khác (kể cả người duyệt) không sửa được đơn qua đường của người nộp', async () => {
      const ot = (await mkOt(futureDay())).data;
      await expect(retC(as.outsider).ownerRevise(req, 'ot', ot.id, { description: 'Không phải đơn của tôi' })).rejects.toMatchObject({
        status: 403,
      });
      await expect(retC(as.manager).ownerRevise(req, 'ot', ot.id, { description: 'Người duyệt' })).rejects.toMatchObject({
        status: 403,
      });
      expect((await otRow(ot.id)).reason).toBe('');
    });

    it('nghỉ phép: người nộp đổi ngày nghỉ, quỹ / trùng đơn tính như khi tạo đơn', async () => {
      const day1 = futureDay();
      const day2 = futureDay();
      const leave = (await mkLeave(day1)).data;
      await retC(as.a).ownerRevise(req, 'leave', leave.id, { fromAt: `${day2}T08:00`, toAt: `${day2}T17:00` });
      const days = await q(`SELECT to_char(work_date,'YYYY-MM-DD') AS d FROM hrm_schema.leave_request_days WHERE request_id=$1`, [leave.id]);
      expect(days.map((r) => r.d)).toEqual([day2]);
    });
  });

  describe('người duyệt tự chỉnh sửa đơn', () => {
    it('giải trình công: sửa giờ ra, ghi nhật ký cũ → mới, báo người nộp; Lưu và phê duyệt áp đúng giờ mới', async () => {
      const day = pastDay();
      const corr = (await mkCorrection(day)).data;
      const result = (
        await retC(as.manager).revise(req, 'ATTENDANCE', corr.id, { punches: [{ kind: 'OUT', at: `${day}T17:30:00+07:00` }] })
      ).data;
      expect(result).toMatchObject({ approved: false });
      const [change] = result.changes;
      expect(change).toMatchObject({ label: 'Giờ ra đề nghị' });
      expect(change.before).toContain('17:00');
      expect(change.after).toContain('17:30');
      const thread = await comments(corr.id);
      expect(thread[thread.length - 1]).toMatchObject({ decision: 'REVISE', author_user_id: ids.userM });
      expect(thread[thread.length - 1].body).toMatch(/Giờ ra đề nghị: .*17:00 → .*17:30/);
      const notices = await events(corr.id, 'hrm.request.revised');
      expect(notices).toHaveLength(1);
      expect(notices[0]).toMatchObject({ recipientUserIds: [ids.userA] });
      expect(notices[0].summary).toBe('Trưởng phòng M đã chỉnh sửa đơn giải trình công của bạn.');
      expect((await audits(corr.id, 'REQUEST_REVISED'))[0].detail.changes).toHaveLength(1);
      // Không có thay đổi: 400.
      await expect(
        retC(as.manager).revise(req, 'correction', corr.id, { punches: [{ kind: 'OUT', at: `${day}T17:30:00+07:00` }] }),
      ).rejects.toMatchObject({ status: 400 });
      // Giờ ngoài ngày công / cửa sổ ca: bị chặn như khi tạo đơn.
      await expect(
        retC(as.manager).revise(req, 'correction', corr.id, { punches: [{ kind: 'OUT', at: `${day}T03:00:00+07:00` }] }),
      ).rejects.toMatchObject({ status: 400 });
      await retC(as.manager).revise(req, 'correction', corr.id, {
        punches: [{ kind: 'OUT', at: `${day}T17:45:00+07:00` }],
        approve: true,
      });
      expect((await q(`SELECT status FROM hrm_schema.attendance_corrections WHERE id=$1`, [corr.id]))[0].status).toBe('APPROVED');
      const applied = await q(
        `SELECT occurred_at FROM hrm_schema.attendance_events WHERE employee_id=$1 AND work_date=$2 AND event_kind='OUT' AND source='MANUAL_CORRECTION'`,
        [ids.empA, day],
      );
      expect(applied.map((r) => new Date(r.occurred_at).toISOString())).toEqual([new Date(`${day}T17:45:00+07:00`).toISOString()]);
      // Đơn đã kết thúc: không sửa được nữa.
      await expect(
        retC(as.manager).revise(req, 'correction', corr.id, { description: 'Sửa sau khi duyệt' }),
      ).rejects.toMatchObject({ status: 409 });
    });

    it('đơn giải trình cũ thiếu giờ vào/ra: người duyệt bổ sung giờ rồi duyệt luôn', async () => {
      const day = pastDay();
      const id = randomUUID();
      await pool.query(
        `INSERT INTO hrm_schema.attendance_corrections (id,tenant_id,employee_id,request_date,reason,status,submitted_by)
         VALUES ($1,$2,$3,$4,'Đơn nhập từ hệ thống cũ','PENDING',$5)`,
        [id, tenantId, ids.empA, day, ids.userA],
      );
      await expect(attC(as.manager).approveCorrection(req, id)).rejects.toMatchObject({ status: 400 });
      await retC(as.manager).revise(req, 'correction', id, { punches: [{ kind: 'IN', at: `${day}T08:05:00+07:00` }], approve: true });
      const row = (await q(`SELECT status, corrected_sessions, new_check_in_at FROM hrm_schema.attendance_corrections WHERE id=$1`, [id]))[0];
      expect(row.status).toBe('APPROVED');
      expect(row.corrected_sessions).toEqual([{ kind: 'IN', at: new Date(`${day}T08:05:00+07:00`).toISOString() }]);
    });

    it('làm thêm giờ: đổi thời gian và lý do, tính lại số phút; giờ trong ca bị chặn', async () => {
      const day = futureDay();
      const ot = (await mkOt(day)).data;
      await expect(retC(as.manager).revise(req, 'ot', ot.id, { fromAt: `${day}T16:00`, toAt: `${day}T18:00` })).rejects.toMatchObject({
        status: 400,
      });
      const result = (
        await retC(as.manager).revise(req, 'ot', ot.id, { fromAt: `${day}T18:00`, toAt: `${day}T20:00`, reasonId: reason['OT_URGENT'] })
      ).data;
      expect(result.changes.map((c: { label: string }) => c.label)).toEqual(['Thời gian', 'Số phút', 'Lý do']);
      expect(await otRow(ot.id)).toMatchObject({ planned_minutes: 120, reason_id: reason['OT_URGENT'], reason_name: 'OT_URGENT' });
    });

    it('công tác: đổi nơi công tác và thời gian, số ngày tính lại theo ca', async () => {
      // Hai ngày làm việc liền nhau trong cùng tuần (thứ Ba, thứ Tư), ngoài dải ngày các test khác dùng.
      const [day1, day2] = ['2027-02-02', '2027-02-03'];
      const trip = (await mkTrip(day1)).data;
      await retC(as.manager).revise(req, 'business_trip', trip.id, {
        destination: 'Đà Nẵng',
        fromAt: `${day1}T08:00`,
        toAt: `${day2}T17:00`,
      });
      const row = (await q(`SELECT destination, days_count, to_date FROM hrm_schema.business_trip_requests WHERE id=$1`, [trip.id]))[0];
      expect(row.destination).toBe('Đà Nẵng');
      expect(Number(row.days_count)).toBe(2);
    });

    it('nghỉ phép: đổi ngày nghỉ, làm lại số ngày từng ngày; trùng đơn nghỉ khác bị chặn; tháng đã khoá bị chặn', async () => {
      const day1 = futureDay();
      const day2 = futureDay();
      const day3 = futureDay();
      const leave = (await mkLeave(day1)).data;
      await mkLeave(day3);
      await expect(
        retC(as.manager).revise(req, 'leave', leave.id, { fromAt: `${day3}T08:00`, toAt: `${day3}T17:00` }),
      ).rejects.toMatchObject({ status: expect.any(Number) });
      await retC(as.manager).revise(req, 'leave', leave.id, { fromAt: `${day2}T08:00`, toAt: `${day2}T17:00` });
      const days = await q(`SELECT to_char(work_date,'YYYY-MM-DD') AS d, quantity FROM hrm_schema.leave_request_days WHERE request_id=$1`, [leave.id]);
      expect(days.map((r) => r.d)).toEqual([day2]);
      const reopen = await closeMonthOf(day2);
      try {
        await expect(retC(as.manager).revise(req, 'leave', leave.id, { description: 'Việc gia đình' })).rejects.toMatchObject({
          status: 409,
        });
      } finally {
        await reopen();
      }
    });

    it('người không có quyền: người nộp tự sửa, người ngoài phạm vi bị chặn 403, đơn không đổi', async () => {
      const day = futureDay();
      const ot = (await mkOt(day)).data;
      await expect(retC(as.a).revise(req, 'ot', ot.id, { description: 'Tự sửa' })).rejects.toMatchObject({ status: 403 });
      await expect(retC(as.outsider).revise(req, 'ot', ot.id, { description: 'Người ngoài sửa' })).rejects.toMatchObject({ status: 403 });
      expect((await otRow(ot.id)).reason).toBe('');
    });
  });

  describe('đơn qua Procedure Engine', () => {
    const linkTo = async (kind: string, requestId: string) => {
      const instanceId = randomUUID();
      await pool.query(
        `INSERT INTO hrm_schema.procedure_links (tenant_id,request_kind,request_id,revision,employee_id,initiated_by,title,instance_id,source_id,start_idempotency_key,sync_status)
         VALUES ($1,$2,$3,1,$4,$5,'Đơn',$6,$3,$7,'RUNNING')`,
        [tenantId, kind, requestId, ids.empA, ids.userA, instanceId, randomUUID()],
      );
      return instanceId;
    };

    it('người nộp sửa đơn qua quy trình: không gọi Procedure (hồ sơ vẫn ở người duyệt); không đổi được lý do', async () => {
      const ot = (await mkOt(futureDay())).data;
      await linkTo('ot', ot.id);
      bridge.applyAction.mockClear();
      await retC(as.a).ownerRevise(req, 'ot', ot.id, { description: 'Hỗ trợ triển khai hệ thống' });
      expect(bridge.applyAction).not.toHaveBeenCalled();
      expect((await otRow(ot.id)).reason).toBe('Hỗ trợ triển khai hệ thống');
      // Đơn qua quy trình: người nộp cũng không đổi được lý do (đổi lý do có thể đổi cách duyệt).
      await expect(retC(as.a).ownerRevise(req, 'ot', ot.id, { reasonId: reason['OT_URGENT'] })).rejects.toMatchObject({ status: 409 });
    });

    it('chỉ người đang được giao bước hiện tại mới sửa được; đổi lý do của đơn qua quy trình bị chặn; Lưu và phê duyệt duyệt bước trên Procedure', async () => {
      const day = futureDay();
      const ot = (await mkOt(day)).data;
      await linkTo('ot', ot.id);
      mockProcedureApi.actionable = false;
      await expect(retC(as.manager).revise(req, 'ot', ot.id, { description: 'Sửa' })).rejects.toMatchObject({ status: 403 });
      mockProcedureApi.actionable = true;
      await expect(retC(as.a).revise(req, 'ot', ot.id, { description: 'Tự sửa' })).rejects.toMatchObject({ status: 403 });
      await expect(retC(as.manager).revise(req, 'ot', ot.id, { reasonId: reason['OT_URGENT'] })).rejects.toMatchObject({ status: 409 });
      bridgeCalls.length = 0;
      const result = (
        await retC(as.manager).revise(req, 'ot', ot.id, { fromAt: `${day}T18:00`, toAt: `${day}T19:15`, approve: true, note: 'Đồng ý' })
      ).data;
      expect(result.approved).toBe(true);
      expect(bridgeCalls).toEqual([expect.objectContaining({ action: 'APPROVE', comment: 'Đồng ý' })]);
      // Kết quả cuối do Procedure gửi về; HRM chưa tự đổi trạng thái.
      expect(await otRow(ot.id)).toMatchObject({ status: 'PENDING', planned_minutes: 75 });
    });
  });
});
