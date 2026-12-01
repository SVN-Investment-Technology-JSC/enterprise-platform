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
import { HrmOperationsController } from './hrm-operations.controller';
import { HrmApprovalPolicyService } from '../infrastructure/hrm-approval-policy';
import { fakeOrgScope } from '../infrastructure/hrm-test-support';
import { HrmTaskApprovalService } from '../application/hrm-task-approval.service';
import { receiveHrmProcedureReversal } from '../infrastructure/hrm-request-reversal';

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
    fetchPublishedProcedureDefinition: jest.fn(async (_t: string, id: string) => ({
      id,
      name: 'Quy trình duyệt OT',
      code: 'QT-OT',
      steps: [],
      attributes: [],
    })),
    fetchProcedureReversalCheck: jest.fn(async () => ({ allowed: true })),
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
integration('Hủy phê duyệt đơn đã duyệt: đơn về chờ duyệt, cùng mã (PostgreSQL)', () => {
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
  const opC = (who: Who) => new HrmOperationsController(ctx(who), bridge, policyOf(who));

  const reason: Record<string, string> = {};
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
  const events = async (id: string, type: string) =>
    (await q(`SELECT payload->'payload' AS p FROM integration_schema.outbox_events WHERE aggregate_id=$1 AND event_type=$2`, [id, type])).map(
      (r) => r.p,
    );
  const comments = async (id: string) =>
    q(`SELECT kind, decision, body, author_user_id FROM hrm_schema.request_comments WHERE request_id=$1 ORDER BY created_at, id`, [id]);
  const audits = async (id: string, action: string) =>
    q(`SELECT actor_id, detail FROM hrm_schema.audit_log WHERE entity_id=$1 AND action=$2`, [id, action]);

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

  const rowOf = async (table: string, id: string) => (await q(`SELECT * FROM hrm_schema.${table} WHERE id=$1`, [id]))[0];
  const reverse = (who: Who, kind: string, id: string, reason: string, expectedUpdatedAt: string) =>
    opC(who).reverseRequest(req, kind, id, { reason, expectedUpdatedAt } as any);
  const versionOf = async (table: string, id: string) => new Date((await rowOf(table, id)).updated_at).toISOString();
  const inbox = () => new HrmTaskApprovalService({ getPoolForTenant: async () => pool } as any, policyOf(as.manager));
  const pendingTasks = async () =>
    (await inbox().getPendingTasks(tenantId, ids.userM, { limit: 100 }, as.manager)).items.map((t) => t.entityId);

  describe('hủy phê duyệt: hoàn tác kết quả, đơn về chờ duyệt cùng mã', () => {
    it('giải trình công: công khôi phục, đơn PENDING, ghi trao đổi + nhật ký, báo người nộp và người duyệt; duyệt lại áp đúng; hủy lần 2 được', async () => {
      const day = pastDay();
      const corr = (await mkCorrection(day)).data;
      await attC(as.manager).approveCorrection(req, corr.id);
      const activeOut = async () =>
        q(
          `SELECT occurred_at FROM hrm_schema.attendance_events WHERE employee_id=$1 AND work_date=$2 AND event_kind='OUT' AND voided_by_correction_id IS NULL`,
          [ids.empA, day],
        );
      expect(await activeOut()).toHaveLength(1);
      const approvalsBefore = (await events(corr.id, 'hrm.approval.requested')).length;
      const result = (await reverse(as.manager, 'correction', corr.id, 'Duyệt nhầm ngày', await versionOf('attendance_corrections', corr.id))).data;
      expect(result).toMatchObject({ outcome: 'PENDING' });
      expect(await rowOf('attendance_corrections', corr.id)).toMatchObject({ id: corr.id, status: 'PENDING', approved_at: null, approved_by: null, applied_at: null });
      // Mốc giờ của giải trình bị gỡ: công của ngày về như trước khi duyệt.
      expect(await activeOut()).toHaveLength(0);
      expect((await q(`SELECT outcome FROM hrm_schema.request_reversals WHERE request_id=$1`, [corr.id]))[0].outcome).toBe('PENDING');
      const thread = await comments(corr.id);
      expect(thread[thread.length - 1]).toMatchObject({ decision: 'UNAPPROVE', body: 'Hủy phê duyệt, đơn về chờ duyệt. Lý do: Duyệt nhầm ngày' });
      const notices = await events(corr.id, 'hrm.request.reopened');
      expect(notices).toHaveLength(1);
      expect(notices[0]).toMatchObject({
        recipientUserIds: [ids.userA],
        summary: 'Đơn giải trình công của bạn đã được hủy phê duyệt và chuyển về chờ duyệt: Duyệt nhầm ngày',
      });
      expect((await events(corr.id, 'hrm.approval.requested')).length).toBe(approvalsBefore + 1);
      expect((await audits(corr.id, 'REQUEST_EFFECT_REVERSED'))[0].detail).toMatchObject({ outcome: 'PENDING' });
      expect(await events(corr.id, 'hrm.request.adjustment_requested')).toHaveLength(0);
      // Bấm hai lần: cùng lý do trả lại bản ghi cũ, khác lý do bị chặn; không ghi thêm.
      await reverse(as.manager, 'correction', corr.id, 'Duyệt nhầm ngày', await versionOf('attendance_corrections', corr.id));
      await expect(
        reverse(as.manager, 'correction', corr.id, 'Lý do khác', await versionOf('attendance_corrections', corr.id)),
      ).rejects.toMatchObject({ status: 409 });
      expect(await q(`SELECT 1 FROM hrm_schema.request_reversals WHERE request_id=$1`, [corr.id])).toHaveLength(1);
      // Duyệt lại: áp lại mốc giờ; hủy lần hai được (một đơn hủy phê duyệt nhiều lần).
      await attC(as.manager).approveCorrection(req, corr.id);
      expect((await rowOf('attendance_corrections', corr.id)).status).toBe('APPROVED');
      expect(await activeOut()).toHaveLength(1);
      await reverse(as.manager, 'correction', corr.id, 'Lần hai', await versionOf('attendance_corrections', corr.id));
      expect((await rowOf('attendance_corrections', corr.id)).status).toBe('PENDING');
      expect(await activeOut()).toHaveLength(0);
      expect(await q(`SELECT 1 FROM hrm_schema.request_reversals WHERE request_id=$1`, [corr.id])).toHaveLength(2);
    });

    it('nghỉ phép trừ quỹ: quỹ trả lại khi hủy, đơn chờ duyệt giữ chỗ lại (không cho đơn khác vượt quỹ), duyệt lại trừ lại đúng', async () => {
      const type = (
        await pool.query(
          `INSERT INTO hrm_schema.leave_types (tenant_id,code,name,unit,paid,deduct_balance) VALUES ($1,'PHEP_QUY','Phép có quỹ','DAYS',true,true) RETURNING id`,
          [tenantId],
        )
      ).rows[0].id as string;
      await pool.query(
        `INSERT INTO hrm_schema.leave_balances (tenant_id,employee_id,leave_type_id,year,accrued,remaining) VALUES ($1,$2,$3,2027,2,2)`,
        [tenantId, ids.empA, type],
      );
      const balance = async () =>
        (await q(`SELECT remaining::float AS remaining, used::float AS used FROM hrm_schema.leave_balances WHERE employee_id=$1 AND leave_type_id=$2 AND year=2027`, [ids.empA, type]))[0];
      const mk = (day: string) =>
        leaveC(as.a).createLeaveRequest(req, { employeeId: ids.empA, leaveTypeId: type, fromAt: `${day}T08:00`, toAt: `${day}T17:00` } as any);
      const day1 = futureDay();
      const leave = (await mk(day1)).data;
      await leaveC(as.manager).approveLeaveRequest(req, leave.id);
      expect(await balance()).toEqual({ remaining: 1, used: 1 });
      await reverse(as.manager, 'leave', leave.id, 'Nhân viên vẫn đi làm', await versionOf('leave_requests', leave.id));
      expect(await rowOf('leave_requests', leave.id)).toMatchObject({ status: 'PENDING', approved_at: null });
      expect(await balance()).toEqual({ remaining: 2, used: 0 });
      // Đơn chờ duyệt lại vẫn giữ 1 ngày: đơn mới 2 ngày vượt quỹ bị chặn.
      const day2 = futureDay();
      const day3 = futureDay();
      await expect(
        leaveC(as.a).createLeaveRequest(req, { employeeId: ids.empA, leaveTypeId: type, fromAt: `${day2}T08:00`, toAt: `${day3}T17:00` } as any),
      ).rejects.toMatchObject({ status: 400 });
      await leaveC(as.manager).approveLeaveRequest(req, leave.id);
      expect(await balance()).toEqual({ remaining: 1, used: 1 });
      const keys = await q(`SELECT operation_key FROM hrm_schema.leave_transactions WHERE reference_request_id=$1 ORDER BY created_at`, [leave.id]);
      expect(new Set(keys.map((k) => k.operation_key)).size).toBe(keys.length);
      expect(keys).toHaveLength(3);
    });

    it('làm thêm giờ: số giờ thực tế / tính lương về 0, lượt duyệt cũ hết hiệu lực (đổi phiên bản), vào lại hộp duyệt; duyệt lại được', async () => {
      const ot = (await mkOt(futureDay())).data;
      await reqC(as.manager).approveOtRequest(req, ot.id);
      const approvedVersion = await versionOf('ot_requests', ot.id);
      await pool.query(`UPDATE hrm_schema.ot_requests SET actual_minutes=60,billable_ot_minutes=60 WHERE id=$1`, [ot.id]);
      expect(await pendingTasks()).not.toContain(ot.id);
      await reverse(as.manager, 'ot', ot.id, 'Không làm thêm', approvedVersion);
      expect(await rowOf('ot_requests', ot.id)).toMatchObject({ status: 'PENDING', actual_minutes: 0, billable_ot_minutes: 0, approved_minutes: 0, approved_by: null });
      // Lượt duyệt nhiều người lưu theo phiên bản (updated_at) của đơn: phiên bản đã đổi nên lượt cũ không còn tính.
      expect(await versionOf('ot_requests', ot.id)).not.toBe(approvedVersion);
      expect(await pendingTasks()).toContain(ot.id);
      await reqC(as.manager).approveOtRequest(req, ot.id);
      expect((await rowOf('ot_requests', ot.id)).status).toBe('APPROVED');
    });

    it('công tác: về chờ duyệt rồi duyệt lại', async () => {
      const trip = (await mkTrip(futureDay())).data;
      await reqC(as.manager).approveBusinessTrip(req, trip.id);
      await reverse(as.manager, 'business_trip', trip.id, 'Hoãn chuyến', await versionOf('business_trip_requests', trip.id));
      expect((await rowOf('business_trip_requests', trip.id)).status).toBe('PENDING');
      await reqC(as.manager).approveBusinessTrip(req, trip.id);
      expect((await rowOf('business_trip_requests', trip.id)).status).toBe('APPROVED');
    });

    it('chặn an toàn giữ nguyên: tạm ứng đã giải ngân, kỳ lương đã chốt; người không có quyền bị chặn; đơn chờ duyệt không hủy phê duyệt', async () => {
      const advance = (
        await pool.query(
          `INSERT INTO hrm_schema.salary_advance_requests (tenant_id,employee_id,request_date,requested_amount,approved_amount,disbursed_amount,reason,status,approved_at)
           VALUES ($1,$2,'2026-10-05',1000000,1000000,1000000,'Tạm ứng','APPROVED',now()) RETURNING id`,
          [tenantId, ids.empA],
        )
      ).rows[0].id as string;
      await expect(reverse(as.manager, 'advance', advance, 'Nhầm', await versionOf('salary_advance_requests', advance))).rejects.toMatchObject({
        status: 409,
      });
      expect((await rowOf('salary_advance_requests', advance)).status).toBe('APPROVED');

      const day = futureDay();
      const ot = (await mkOt(day)).data;
      await reqC(as.manager).approveOtRequest(req, ot.id);
      const version = await versionOf('ot_requests', ot.id);
      await expect(reverse(as.a, 'ot', ot.id, 'Tự hủy', version)).rejects.toMatchObject({ status: 403 });
      await expect(reverse(as.outsider, 'ot', ot.id, 'Ngoài phạm vi', version)).rejects.toMatchObject({ status: 403 });
      await pool.query(
        `INSERT INTO hrm_schema.payroll_periods (tenant_id,period_code,from_date,to_date,payment_date,status)
         VALUES ($1,'PR-LOCK',$2::date,$2::date,$2::date,'LOCKED')`,
        [tenantId, day],
      );
      try {
        await expect(reverse(as.manager, 'ot', ot.id, 'Kỳ đã chốt', version)).rejects.toMatchObject({ status: 409 });
        expect((await rowOf('ot_requests', ot.id)).status).toBe('APPROVED');
      } finally {
        await pool.query(`DELETE FROM hrm_schema.payroll_periods WHERE tenant_id=$1 AND period_code='PR-LOCK'`, [tenantId]);
      }
      const pending = (await mkOt(futureDay())).data;
      await expect(reverse(as.manager, 'ot', pending.id, 'Chưa duyệt', await versionOf('ot_requests', pending.id))).rejects.toMatchObject({
        status: 409,
      });
    });
  });

  describe('đơn qua Procedure Engine', () => {
    it('hủy phê duyệt: đơn sang lần gửi mới (revision + 1) và mở hồ sơ quy trình mới; hồ sơ cũ được báo hủy; sự kiện hồ sơ cũ về sau không đụng đơn', async () => {
      const day = futureDay();
      const ot = (await mkOt(day)).data;
      await reqC(as.manager).approveOtRequest(req, ot.id);
      // Giả lập đơn đã duyệt qua quy trình: liên kết lần gửi 1 đã áp kết quả.
      const oldInstance = randomUUID();
      const oldLink = (
        await pool.query(
          `INSERT INTO hrm_schema.procedure_links (tenant_id,request_kind,request_id,revision,employee_id,initiated_by,title,instance_id,instance_code,source_id,start_idempotency_key,sync_status)
           VALUES ($1,'ot',$2,1,$3,$4,'Đơn làm thêm giờ',$5,'PR-OLD',$2,$6,'APPLIED') RETURNING id`,
          [tenantId, ot.id, ids.empA, ids.userA, oldInstance, randomUUID()],
        )
      ).rows[0].id as string;
      await pool.query(
        `UPDATE hrm_schema.request_procedure_bindings SET mode='PROCEDURE',procedure_definition_id=$2 WHERE tenant_id=$1 AND request_kind='ot'`,
        [tenantId, randomUUID()],
      );
      try {
        const approvalsBefore = (await events(ot.id, 'hrm.approval.requested')).length;
        const result = (await reverse(as.manager, 'ot', ot.id, 'Duyệt nhầm', await versionOf('ot_requests', ot.id))).data;
        expect(result).toMatchObject({ outcome: 'PENDING' });
        expect(await rowOf('ot_requests', ot.id)).toMatchObject({ status: 'PENDING', revision: 2 });
        const links = await q(`SELECT revision, sync_status FROM hrm_schema.procedure_links WHERE request_id=$1 ORDER BY revision`, [ot.id]);
        expect(links.map((l) => l.revision)).toEqual([1, 2]);
        // Procedure không có trong môi trường test: hồ sơ mới chờ đồng bộ nền khởi tạo lại.
        expect(['START_PENDING', 'FAILED']).toContain(links[1].sync_status);
        const reversed = await events(ot.id, 'hrm.request.reversed');
        expect(reversed).toEqual([expect.objectContaining({ instanceId: oldInstance })]);
        // Người duyệt bước đầu được Procedure báo khi hồ sơ mới mở; HRM không báo kiểu duyệt trực tiếp.
        expect((await events(ot.id, 'hrm.approval.requested')).length).toBe(approvalsBefore);
        // Procedure hủy hồ sơ cũ rồi báo lại: lần gửi cũ, bỏ qua.
        await receiveHrmProcedureReversal(pool, tenantId, {
          id: randomUUID(),
          type: 'procedure.instance.reversed',
          version: 1,
          occurredAt: new Date().toISOString(),
          tenantId,
          source: 'procedure-engine',
          correlationId: oldInstance,
          payload: { instanceId: oldInstance, sourceType: 'hrm_request', sourceId: oldLink, reason: 'Duyệt nhầm' },
        } as any);
        expect(await rowOf('ot_requests', ot.id)).toMatchObject({ status: 'PENDING', revision: 2 });
        expect(await q(`SELECT 1 FROM hrm_schema.request_reversals WHERE request_id=$1`, [ot.id])).toHaveLength(1);
      } finally {
        await pool.query(
          `UPDATE hrm_schema.request_procedure_bindings SET mode='DIRECT',procedure_definition_id=NULL WHERE tenant_id=$1 AND request_kind='ot'`,
          [tenantId],
        );
      }
    });
  });
});
