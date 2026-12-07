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
import { HrmRequestPostApprovalController } from './hrm-request-post-approval.controller';
import { HrmApprovalPolicyService } from '../infrastructure/hrm-approval-policy';
import { fakeOrgScope } from '../infrastructure/hrm-test-support';

jest.mock('../infrastructure/hrm-context.service.js', () => ({
  HrmContextService: class {},
}));
// Procedure Engine giả (không gọi mạng).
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
 * Sửa đơn SAU KHI đã duyệt (PostgreSQL thật). Ca hành chính DAY 08:00-17:00 (thứ Hai đến thứ Sáu); M là quản lý của A; X có quyền
 * duyệt nhưng ngoài phạm vi; H là hành chính nhân sự (quyền hrm.request.edit_approved); P là người duyệt song song đã duyệt đơn.
 */
integration('Người có thẩm quyền sửa đơn đã duyệt (PostgreSQL)', () => {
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
    userH: randomUUID(),
    userP: randomUUID(),
  };
  type Who = { userId: string; permissions: string[] };
  const APPROVE = ['hrm.request.approve'];
  const as = {
    a: { userId: ids.userA, permissions: [] } as Who,
    aWithEdit: { userId: ids.userA, permissions: ['hrm.request.edit_approved'] } as Who,
    manager: { userId: ids.userM, permissions: APPROVE } as Who,
    outsider: { userId: ids.userX, permissions: APPROVE } as Who,
    hr: { userId: ids.userH, permissions: ['hrm.request.edit_approved', 'hrm.request.read', 'hrm.automation.manage'] } as Who,
    parallel: { userId: ids.userP, permissions: APPROVE } as Who,
  };
  const policyOf = (who: Who) => new HrmApprovalPolicyService(fakeOrgScope(who.userId === ids.userM ? [ids.userA] : []));
  const ctx = (who: Who) =>
    ({
      has: (c: { principal: Who }, action: string) =>
        c.principal.permissions.includes(action) || c.principal.permissions.includes('hrm.manage'),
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
  const bridge = {
    startOrResume: async () => undefined,
    applyAction: jest.fn(async () => ({}) as never),
  } as any;
  const leaveC = (who: Who) => new HrmLeaveController(ctx(who), bridge, policyOf(who));
  const reqC = (who: Who) => new HrmRequestController(ctx(who), bridge, policyOf(who));
  const attC = (who: Who) => new HrmAttendanceController(ctx(who), bridge, policyOf(who));
  const editC = (who: Who) => new HrmRequestPostApprovalController(ctx(who), policyOf(who));

  const reason: Record<string, string> = {};
  let shiftDay: string;
  let shiftNight: string;
  const q = async (sql: string, params: unknown[] = []) => (await pool.query(sql, params)).rows;
  const dayAt = (iso: string) => iso;

  const mkOt = (day: string, body: Record<string, unknown> = {}) =>
    reqC(as.a).createOtRequest(req, { employeeId: ids.empA, reasonId: reason['OT_WORK'], fromAt: `${day}T18:00`, toAt: `${day}T19:00`, ...body } as any);
  const approvedOt = async (day: string, body: Record<string, unknown> = {}) => {
    const ot = (await mkOt(day, body)).data;
    await reqC(as.manager).approveOtRequest(req, ot.id);
    return ot.id as string;
  };
  const rowOf = async (table: string, id: string) => (await q(`SELECT * FROM hrm_schema.${table} WHERE id=$1`, [id]))[0];
  const versionOf = async (table: string, id: string) => new Date((await rowOf(table, id)).updated_at).toISOString();
  const events = async (id: string, type: string) =>
    (await q(`SELECT payload->'payload' AS p FROM integration_schema.outbox_events WHERE aggregate_id=$1 AND event_type=$2 ORDER BY occurred_at`, [id, type])).map(
      (r) => r.p,
    );
  const comments = async (id: string) =>
    q(`SELECT kind, decision, body, author_user_id FROM hrm_schema.request_comments WHERE request_id=$1 ORDER BY created_at, id`, [id]);
  const audits = async (id: string, action: string) =>
    q(`SELECT actor_id, detail FROM hrm_schema.audit_log WHERE entity_id=$1 AND action=$2`, [id, action]);
  const historyRows = async (id: string) =>
    q(`SELECT * FROM hrm_schema.request_post_approval_edits WHERE request_id=$1 ORDER BY edit_no`, [id]);
  const edit = (who: Who, kind: string, id: string, table: string, changes: Record<string, unknown>, reasonText = 'Có thay đổi so với kế hoạch ban đầu', extra: Record<string, unknown> = {}) =>
    versionOf(table, id).then((expectedUpdatedAt) =>
      editC(who).edit(req, kind, id, { reason: reasonText, expectedUpdatedAt, changes, ...extra } as any),
    );
  const lockMonth = async (month: string) => {
    const code = `T${month}-LOCK`;
    await pool.query(
      `INSERT INTO hrm_schema.timesheet_periods (tenant_id,period_code,from_date,to_date,status)
       VALUES ($1,$2,$3::date,($3::date + interval '1 month' - interval '1 day')::date,'LOCKED')`,
      [tenantId, code, `${month}-01`],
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
    for (const [userId, name] of [
      [ids.userH, 'Nhân sự H'],
      [ids.userP, 'Người duyệt P'],
    ] as const)
      await pool.query(`INSERT INTO core_schema.users (id, full_name, email, password_hash) VALUES ($1,$2,$3,'test')`, [userId, name, `${userId}@example.test`]);
    const shift = async (code: string, name: string, start: string, end: string) =>
      (
        await pool.query(
          `INSERT INTO hrm_schema.shift_definitions (tenant_id,code,name,start_time,end_time,cross_midnight,break_minutes,grace_late_minutes,grace_early_minutes,break_start_time,break_end_time)
           VALUES ($1,$2,$3,$4,$5,false,60,0,0,'12:00','13:00') RETURNING id`,
          [tenantId, code, name, start, end],
        )
      ).rows[0].id as string;
    shiftDay = await shift('DAY', 'Hành chính', '08:00', '17:00');
    shiftNight = await shift('LATE', 'Ca muộn', '10:00', '19:00');
    await pool.query(
      `INSERT INTO hrm_schema.employee_work_days (tenant_id,employee_id,work_date,day_type,shift_id,source)
       SELECT $1,$2,d::date,CASE WHEN extract(isodow FROM d) >= 6 THEN 'OFF' ELSE 'SHIFT' END,
              CASE WHEN extract(isodow FROM d) >= 6 THEN NULL ELSE $3::uuid END,'MANUAL'
         FROM generate_series('2026-09-01'::date,'2027-04-30'::date,'1 day') d`,
      [tenantId, ids.empA, shiftDay],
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
    await addReason('BUSINESS_TRIP', 'TRIP_PLAN');
    await addReason('ATTENDANCE_CORRECTION', 'CORR_FORGOT');
    await addReason('SHIFT_CHANGE', 'SHIFT_NEED');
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
    for (const kind of ['leave', 'ot', 'business_trip', 'correction', 'shift_change'] as const)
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

  describe('làm thêm giờ: sửa giờ sau duyệt, giữ trạng thái đã duyệt, ghi lịch sử bền', () => {
    it('quản lý sửa giờ: tính lại giờ OT, đơn vẫn APPROVED, lịch sử + nhật ký + trao đổi + thông báo, không phát sự kiện đổi trạng thái', async () => {
      const day = '2027-01-05';
      const id = await approvedOt(day);
      const approvedAtBefore = (await rowOf('ot_requests', id)).approved_at;
      const statusEventsBefore = (await events(id, 'hrm.request.status-changed')).length;
      const result = (
        await edit(as.manager, 'ot', id, 'ot_requests', { fromAt: `${day}T18:00`, toAt: `${day}T19:30` }, 'Nhân viên làm thêm 30 phút nữa')
      ).data;
      expect(result.replayed).toBe(false);
      expect(result.edits).toHaveLength(1);
      expect(result.edits[0]).toMatchObject({
        requestKind: 'ot',
        requestId: id,
        editNo: 1,
        actorId: ids.userM,
        actorName: 'Trưởng phòng M',
        actorBasis: 'MANAGER_SCOPE',
        reason: 'Nhân viên làm thêm 30 phút nữa',
      });
      expect(result.edits[0].changes.map((c: { label: string }) => c.label)).toEqual(expect.arrayContaining(['Thời gian', 'Số phút']));
      expect(result.edits[0].consequences.map((c: { code: string }) => c.code)).toEqual(
        expect.arrayContaining(['OT_MINUTES', 'OT_BLOCKS', 'OT_COMP_OFF', 'TIMESHEET_RECALC']),
      );
      const row = await rowOf('ot_requests', id);
      expect(row).toMatchObject({ status: 'APPROVED', planned_minutes: 90, approved_minutes: 90, approved_by: ids.userM });
      expect(row.approved_at).toEqual(approvedAtBefore);
      expect(new Date(row.updated_at).toISOString()).toBe(result.versions[id]);
      // Lịch sử bền trong bảng riêng (không chỉ nhật ký chung).
      const stored = await historyRows(id);
      expect(stored).toHaveLength(1);
      expect(stored[0]).toMatchObject({ request_kind: 'ot', edit_no: 1, actor_id: ids.userM, actor_basis: 'MANAGER_SCOPE', reason: 'Nhân viên làm thêm 30 phút nữa' });
      expect(stored[0].before_snapshot['Số phút']).toBe('60');
      expect(stored[0].after_snapshot['Số phút']).toBe('90');
      expect((await audits(id, 'REQUEST_EDITED_AFTER_APPROVAL'))[0].detail).toMatchObject({ editNo: 1, reason: 'Nhân viên làm thêm 30 phút nữa' });
      const thread = await comments(id);
      expect(thread[thread.length - 1]).toMatchObject({ decision: 'REVISE', author_user_id: ids.userM });
      expect(thread[thread.length - 1].body).toContain('Lý do: Nhân viên làm thêm 30 phút nữa');
      // Không phải đổi trạng thái: không có sự kiện status-changed mới, không duyệt lại.
      expect((await events(id, 'hrm.request.status-changed')).length).toBe(statusEventsBefore);
      const notices = await events(id, 'hrm.request.edited_after_approval');
      expect(notices.map((n) => n.recipientUserIds)).toEqual([[ids.userA]]);
      expect(notices[0].summary).toContain('Trưởng phòng M đã chỉnh sửa đơn làm thêm giờ của bạn sau khi duyệt');
      expect(notices[0].deepLink).toBe(`/modules/hrm/requests?request=${id}`);
    });

    it('khóa lạc quan, bắt buộc lý do, không đổi gì thì báo lỗi, gọi lại cùng khóa không sửa thêm', async () => {
      const day = '2027-01-06';
      const id = await approvedOt(day);
      const stale = await versionOf('ot_requests', id);
      await edit(as.manager, 'ot', id, 'ot_requests', { toAt: `${day}T19:30` });
      await expect(
        editC(as.manager).edit(req, 'ot', id, { reason: 'Sửa lần hai', expectedUpdatedAt: stale, changes: { toAt: `${day}T20:00` } } as any),
      ).rejects.toMatchObject({ status: 409, response: expect.objectContaining({ code: 'HRM_STALE_VERSION' }) });
      await expect(edit(as.manager, 'ot', id, 'ot_requests', { toAt: `${day}T20:00` }, '')).rejects.toMatchObject({ status: 400 });
      await expect(edit(as.manager, 'ot', id, 'ot_requests', { toAt: `${day}T20:00` }, 'ngắn')).rejects.toMatchObject({ status: 400 });
      await expect(edit(as.manager, 'ot', id, 'ot_requests', { toAt: `${day}T19:30` })).rejects.toMatchObject({ status: 400 });
      await expect(edit(as.manager, 'ot', id, 'ot_requests', { khongCo: 1 } as any)).rejects.toMatchObject({ status: 400 });
      expect(await historyRows(id)).toHaveLength(1);
      const version = await versionOf('ot_requests', id);
      const body = { reason: 'Gửi lại do mạng chậm', expectedUpdatedAt: version, changes: { toAt: `${day}T20:00` }, idempotencyKey: 'key-12345' } as any;
      const first = (await editC(as.manager).edit(req, 'ot', id, body)).data;
      const again = (await editC(as.manager).edit(req, 'ot', id, body)).data;
      expect(first.replayed).toBe(false);
      expect(again.replayed).toBe(true);
      expect(again.edits[0].id).toBe(first.edits[0].id);
      expect(await historyRows(id)).toHaveLength(2);
      expect((await rowOf('ot_requests', id)).planned_minutes).toBe(120);
    });

    it('xem trước không ghi gì; lịch sử đọc được bởi chủ đơn và người duyệt, không đọc được bởi người ngoài; lịch sử không sửa / xoá được', async () => {
      const day = '2027-01-07';
      const id = await approvedOt(day);
      const before = await rowOf('ot_requests', id);
      const previewVersion = await versionOf('ot_requests', id);
      const preview = (
        await editC(as.manager).preview(req, 'ot', id, { reason: 'Xem trước thay đổi', expectedUpdatedAt: previewVersion, changes: { toAt: `${day}T20:00` } } as any)
      ).data;
      expect(preview.items[0].changes.length).toBeGreaterThan(0);
      expect(preview.items[0].consequences.map((c: { code: string }) => c.code)).toContain('OT_MINUTES');
      expect(await rowOf('ot_requests', id)).toMatchObject({ planned_minutes: before.planned_minutes, approved_minutes: before.approved_minutes });
      expect(await historyRows(id)).toHaveLength(0);
      expect(await events(id, 'hrm.request.edited_after_approval')).toHaveLength(0);
      await edit(as.manager, 'ot', id, 'ot_requests', { toAt: `${day}T20:00` });
      for (const who of [as.a, as.manager, as.hr]) {
        const history = (await editC(who).history(req, 'ot', id)).data;
        expect(history.edits).toHaveLength(1);
        expect(history.edits[0]).toMatchObject({ editNo: 1, reason: 'Có thay đổi so với kế hoạch ban đầu', actorName: 'Trưởng phòng M' });
      }
      await expect(editC(as.outsider).history(req, 'ot', id)).rejects.toMatchObject({ status: 403 });
      const stored = (await historyRows(id))[0];
      await expect(pool.query(`UPDATE hrm_schema.request_post_approval_edits SET reason='đổi' WHERE id=$1`, [stored.id])).rejects.toThrow(/chỉ được thêm/);
      await expect(pool.query(`DELETE FROM hrm_schema.request_post_approval_edits WHERE id=$1`, [stored.id])).rejects.toThrow(/chỉ được thêm/);
      await expect(pool.query(`TRUNCATE hrm_schema.request_post_approval_edits`)).rejects.toThrow(/chỉ được thêm/);
    });
  });

  describe('ai được sửa đơn đã duyệt', () => {
    it('chủ đơn bị chặn; người ngoài phạm vi bị chặn; chủ đơn có quyền chỉnh sửa vẫn không tự sửa đơn của mình', async () => {
      const day = '2027-01-08';
      const id = await approvedOt(day);
      const attempt = (who: Who) => edit(who, 'ot', id, 'ot_requests', { toAt: `${day}T19:30` });
      await expect(attempt(as.a)).rejects.toMatchObject({ status: 403, response: expect.objectContaining({ code: 'HRM_EDIT_SELF_EDIT' }) });
      await expect(attempt(as.outsider)).rejects.toMatchObject({ status: 403, response: expect.objectContaining({ code: 'HRM_EDIT_NOT_AUTHORIZED' }) });
      await expect(attempt(as.aWithEdit)).rejects.toMatchObject({ status: 403, response: expect.objectContaining({ code: 'HRM_EDIT_SELF_EDIT' }) });
      expect((await rowOf('ot_requests', id)).planned_minutes).toBe(60);
      expect(await historyRows(id)).toHaveLength(0);
    });

    it('hành chính nhân sự có quyền sửa mọi đơn (kể cả khi loại đơn tắt công tắc cho người duyệt); báo cả người đã duyệt', async () => {
      const day = '2027-01-11';
      const id = await approvedOt(day);
      const settings = editC(as.hr);
      await settings.putSettings(req, { requestKind: 'ot', approversMayEdit: false });
      try {
        await expect(edit(as.manager, 'ot', id, 'ot_requests', { toAt: `${day}T19:30` })).rejects.toMatchObject({
          status: 403,
          response: expect.objectContaining({ code: 'HRM_EDIT_APPROVERS_DISABLED' }),
        });
        const cap = (await editC(as.manager).capability(req, 'ot', id)).data;
        expect(cap).toMatchObject({ canEdit: false, reasonCode: 'APPROVERS_DISABLED' });
        const result = (await edit(as.hr, 'ot', id, 'ot_requests', { description: 'Bổ sung mô tả theo yêu cầu' }, 'Nhân sự bổ sung mô tả')).data;
        expect(result.edits[0]).toMatchObject({ actorId: ids.userH, actorBasis: 'EDIT_PERMISSION' });
      } finally {
        await settings.putSettings(req, { requestKind: 'ot', approversMayEdit: true });
      }
      const notices = await events(id, 'hrm.request.edited_after_approval');
      // Chủ đơn một thông báo; người đã duyệt (quản lý M) một thông báo mở màn duyệt.
      expect(notices.map((n) => n.recipientUserIds)).toEqual([[ids.userA], [ids.userM]]);
      expect(notices[1].deepLink).toBe(`/modules/hrm/approvals?request=${id}`);
      expect(notices[1].summary).toContain('Nhân sự H đã chỉnh sửa đơn làm thêm giờ của Nhân viên A sau khi đã duyệt');
      expect((await settings.settings(req)).data.items.find((i: any) => i.requestKind === 'ot').approversMayEdit).toBe(true);
    });

    it('người duyệt song song đã duyệt (bản ghi duyệt trong chuỗi) sửa được, không cần người kia đồng ý; cấp thấp sửa thì báo người duyệt khác', async () => {
      const day = '2027-01-12';
      const id = await approvedOt(day);
      await expect(edit(as.parallel, 'ot', id, 'ot_requests', { toAt: `${day}T19:30` })).rejects.toMatchObject({ status: 403 });
      await pool.query(
        `INSERT INTO hrm_schema.direct_approval_decisions (tenant_id,request_kind,request_id,slot,request_version,user_id,user_name)
         VALUES ($1,'ot',$2,'FALLBACK','v1',$3,'Người duyệt P')`,
        [tenantId, id, ids.userP],
      );
      const result = (await edit(as.parallel, 'ot', id, 'ot_requests', { toAt: `${day}T19:30` }, 'Người duyệt dự phòng chỉnh giờ')).data;
      expect(result.edits[0]).toMatchObject({ actorId: ids.userP, actorBasis: 'APPROVER_OF_RECORD' });
      expect((await rowOf('ot_requests', id)).status).toBe('APPROVED');
      const notices = await events(id, 'hrm.request.edited_after_approval');
      const approverNotice = notices.find((n) => String(n.deepLink).startsWith('/modules/hrm/approvals'));
      expect(approverNotice.recipientUserIds).toEqual([ids.userM]);
      // Quản lý M cũng sửa tiếp được (cấp khác trong chuỗi), P được báo lần này.
      await edit(as.manager, 'ot', id, 'ot_requests', { toAt: `${day}T20:00` }, 'Quản lý chỉnh lại');
      const after = (await events(id, 'hrm.request.edited_after_approval')).filter((n) => String(n.deepLink).startsWith('/modules/hrm/approvals'));
      expect(after[after.length - 1].recipientUserIds).toContain(ids.userP);
    });

    it('khả năng sửa: quản lý có, chủ đơn không, đơn chờ duyệt không; trả trường được sửa', async () => {
      const day = '2027-01-13';
      const id = await approvedOt(day);
      expect((await editC(as.manager).capability(req, 'ot', id)).data).toMatchObject({
        canEdit: true,
        reason: null,
        editableFields: ['fromAt', 'toAt', 'reasonId', 'description'],
        editCount: 0,
      });
      expect((await editC(as.a).capability(req, 'ot', id)).data).toMatchObject({ canEdit: false, reasonCode: 'SELF_EDIT' });
      expect((await editC(as.outsider).capability(req, 'ot', id)).data).toMatchObject({ canEdit: false, reasonCode: 'NOT_AUTHORIZED' });
      const pending = (await mkOt('2027-01-14')).data;
      expect((await editC(as.manager).capability(req, 'ot', pending.id)).data).toMatchObject({ canEdit: false, reasonCode: 'NOT_APPROVED' });
      await expect(edit(as.manager, 'ot', pending.id, 'ot_requests', { toAt: '2027-01-14T19:30' })).rejects.toMatchObject({ status: 409 });
      // Loại đơn chưa hỗ trợ (đính chính hồ sơ, đơn tuỳ chỉnh): báo rõ lý do.
      await expect(
        editC(as.manager).edit(req, 'profile_correction', randomUUID(), { reason: 'Thử sửa hồ sơ', expectedUpdatedAt: new Date().toISOString(), changes: { description: 'x' } } as any),
      ).rejects.toMatchObject({ status: 400, response: expect.objectContaining({ code: 'HRM_POST_APPROVAL_UNSUPPORTED' }) });
    });
  });

  describe('khóa kỳ', () => {
    it('kỳ công đã chốt: chặn kèm thông báo rõ, cả khi sửa đơn của kỳ khóa lẫn khi chuyển đơn sang kỳ khóa', async () => {
      const id = await approvedOt('2027-02-02');
      const other = await approvedOt('2027-01-15');
      const unlock = await lockMonth('2027-02');
      try {
        await expect(edit(as.manager, 'ot', id, 'ot_requests', { toAt: '2027-02-02T19:30' })).rejects.toMatchObject({
          status: 409,
          response: expect.objectContaining({ code: 'HRM_PERIOD_LOCKED', message: 'Kỳ công/lương tháng 02/2027 đã chốt, cần mở lại kỳ trước khi sửa.' }),
        });
        await expect(
          edit(as.manager, 'ot', other, 'ot_requests', { fromAt: '2027-02-03T18:00', toAt: '2027-02-03T19:00' }),
        ).rejects.toMatchObject({ status: 409, response: expect.objectContaining({ code: 'HRM_PERIOD_LOCKED' }) });
        expect((await editC(as.manager).capability(req, 'ot', id)).data).toMatchObject({ canEdit: false, reasonCode: 'PERIOD_LOCKED' });
      } finally {
        await unlock();
      }
      expect(await historyRows(id)).toHaveLength(0);
      expect((await rowOf('ot_requests', other)).work_date.toISOString?.().slice(0, 10) ?? '').not.toBe('2027-02-03');
      // Mở lại kỳ thì sửa được.
      await edit(as.manager, 'ot', id, 'ot_requests', { toAt: '2027-02-02T19:30' });
      expect((await rowOf('ot_requests', id)).planned_minutes).toBe(90);
    });
  });

  describe('nghỉ phép: tính lại quỹ phép đúng phần chênh', () => {
    it('đổi số ngày: trừ thêm / trả lại đúng chênh lệch, thiếu quỹ thì chặn và giữ nguyên', async () => {
      const type = (
        await pool.query(
          `INSERT INTO hrm_schema.leave_types (tenant_id,code,name,unit,paid,deduct_balance) VALUES ($1,'PHEP_QUY','Phép có quỹ','DAYS',true,true) RETURNING id`,
          [tenantId],
        )
      ).rows[0].id as string;
      await pool.query(
        `INSERT INTO hrm_schema.leave_balances (tenant_id,employee_id,leave_type_id,year,accrued,remaining) VALUES ($1,$2,$3,2027,3,3)`,
        [tenantId, ids.empA, type],
      );
      const balance = async () =>
        (await q(`SELECT remaining::float AS remaining, used::float AS used FROM hrm_schema.leave_balances WHERE employee_id=$1 AND leave_type_id=$2 AND year=2027`, [ids.empA, type]))[0];
      const leave = (
        await leaveC(as.a).createLeaveRequest(req, { employeeId: ids.empA, leaveTypeId: type, fromAt: '2027-02-09T08:00', toAt: '2027-02-09T17:00' } as any)
      ).data;
      await leaveC(as.manager).approveLeaveRequest(req, leave.id);
      expect(await balance()).toEqual({ remaining: 2, used: 1 });
      const statusEvents = (await events(leave.id, 'hrm.request.status-changed')).length;
      // 1 ngày -> 2 ngày: trừ thêm 1.
      const grown = (await edit(as.manager, 'leave', leave.id, 'leave_requests', { fromAt: '2027-02-09T08:00', toAt: '2027-02-10T17:00' }, 'Nhân viên nghỉ thêm một ngày')).data;
      expect(await balance()).toEqual({ remaining: 1, used: 2 });
      expect(grown.edits[0].consequences.find((c: any) => c.code === 'LEAVE_BALANCE').detail).toContain('Năm 2027: trừ thêm 1 ngày');
      expect((await rowOf('leave_requests', leave.id)).status).toBe('APPROVED');
      expect((await q(`SELECT day_count FROM (SELECT count(*)::int AS day_count FROM hrm_schema.leave_request_days WHERE request_id=$1) t`, [leave.id]))[0].day_count).toBe(2);
      // Vượt quỹ (4 ngày > 3): chặn, mọi thứ giữ nguyên.
      await expect(
        edit(as.manager, 'leave', leave.id, 'leave_requests', { fromAt: '2027-02-09T08:00', toAt: '2027-02-12T17:00' }, 'Thử nghỉ bốn ngày'),
      ).rejects.toMatchObject({ status: 400 });
      expect(await balance()).toEqual({ remaining: 1, used: 2 });
      expect(await historyRows(leave.id)).toHaveLength(1);
      // 2 ngày -> 1 ngày: trả lại 1.
      const shrunk = (await edit(as.manager, 'leave', leave.id, 'leave_requests', { fromAt: '2027-02-10T08:00', toAt: '2027-02-10T17:00' }, 'Nhân viên chỉ nghỉ ngày 10')).data;
      expect(await balance()).toEqual({ remaining: 2, used: 1 });
      expect(shrunk.edits[0].consequences.find((c: any) => c.code === 'LEAVE_BALANCE').detail).toContain('trả lại 1 ngày');
      expect(shrunk.edits[0].editNo).toBe(2);
      expect((await events(leave.id, 'hrm.request.status-changed')).length).toBe(statusEvents);
      const keys = await q(`SELECT operation_key FROM hrm_schema.leave_transactions WHERE reference_request_id=$1`, [leave.id]);
      expect(new Set(keys.map((k) => k.operation_key)).size).toBe(keys.length);
      expect((await editC(as.a).history(req, 'leave', leave.id)).data.edits.map((e: any) => e.editNo)).toEqual([2, 1]);
    });

    it('nhóm nhiều khoản: sửa từng khoản hoặc cả nhóm cùng lần, cùng lý do, lịch sử theo nhóm', async () => {
      const type = (
        await pool.query(`INSERT INTO hrm_schema.leave_types (tenant_id,code,name,unit,paid,deduct_balance) VALUES ($1,'NGHI_KHONG_QUY','Nghỉ việc riêng','DAYS',true,false) RETURNING id`, [tenantId])
      ).rows[0].id as string;
      const head = (
        await leaveC(as.a).createLeaveRequest(req, {
          employeeId: ids.empA,
          leaveTypeId: type,
          fromAt: '2027-03-02T08:00',
          toAt: '2027-03-02T17:00',
          extraRanges: [{ fromAt: '2027-03-04T08:00', toAt: '2027-03-04T17:00' }],
        } as any)
      ).data;
      await leaveC(as.manager).approveLeaveRequest(req, head.id);
      const members = await q(`SELECT id, status FROM hrm_schema.leave_requests WHERE group_id=$1 ORDER BY from_date`, [head.group_id ?? head.id]);
      expect(members).toHaveLength(2);
      expect(members.map((m) => m.status)).toEqual(['APPROVED', 'APPROVED']);
      const [first, second] = members.map((m) => m.id as string);
      const result = (
        await editC(as.manager).edit(req, 'leave', first, {
          reason: 'Dời cả hai khoản nghỉ sang tuần sau',
          expectedUpdatedAt: await versionOf('leave_requests', first),
          changes: { fromAt: '2027-03-09T08:00', toAt: '2027-03-09T17:00' },
          members: [{ id: second, expectedUpdatedAt: await versionOf('leave_requests', second), changes: { fromAt: '2027-03-11T08:00', toAt: '2027-03-11T17:00' } }],
        } as any)
      ).data;
      expect(result.edits).toHaveLength(2);
      expect(new Set(result.edits.map((e: any) => e.batchId)).size).toBe(1);
      expect(result.edits.every((e: any) => e.groupId)).toBe(true);
      expect((await q(`SELECT to_char(from_date,'YYYY-MM-DD') AS d FROM hrm_schema.leave_requests WHERE group_id=$1 ORDER BY from_date`, [head.group_id ?? head.id])).map((r) => r.d)).toEqual(['2027-03-09', '2027-03-11']);
      // Lịch sử xem từ một khoản thấy cả nhóm.
      expect((await editC(as.a).history(req, 'leave', second)).data.edits).toHaveLength(2);
      // Chỉ sửa một khoản.
      await edit(as.manager, 'leave', second, 'leave_requests', { fromAt: '2027-03-12T08:00', toAt: '2027-03-12T17:00' }, 'Dời riêng khoản hai');
      expect((await rowOf('leave_requests', first)).status).toBe('APPROVED');
      expect((await historyRows(first)).length).toBe(1);
      expect((await historyRows(second)).length).toBe(2);
    });
  });

  describe('công tác', () => {
    it('đổi ngày công tác (kể cả sang tháng khác): số ngày tính lại, kiểm tra trùng đơn, giữ đã duyệt, báo chủ đơn', async () => {
      const trip = (
        await reqC(as.a).createBusinessTripRequest(req, {
          employeeId: ids.empA,
          reasonId: reason['TRIP_PLAN'],
          destination: 'Hà Nội',
          fromAt: '2027-01-19T08:00',
          toAt: '2027-01-19T17:00',
        } as any)
      ).data;
      await reqC(as.manager).approveBusinessTrip(req, trip.id);
      const result = (
        await edit(as.manager, 'business_trip', trip.id, 'business_trip_requests', { fromAt: '2027-01-19T08:00', toAt: '2027-01-21T17:00', destination: 'Đà Nẵng' }, 'Lịch công tác kéo dài đến ngày 21')
      ).data;
      const row = await rowOf('business_trip_requests', trip.id);
      expect(row).toMatchObject({ status: 'APPROVED', destination: 'Đà Nẵng' });
      expect(Number(row.days_count)).toBe(3);
      expect(result.edits[0].changes.map((c: any) => c.label)).toEqual(expect.arrayContaining(['Nơi công tác', 'Số ngày công tác']));
      expect(result.edits[0].consequences.map((c: any) => c.code)).toContain('TRIP_DAYS');
      // Đổi sang tháng khác (2): tháng 1 và tháng 2 đều tính lại.
      const moved = (
        await edit(as.manager, 'business_trip', trip.id, 'business_trip_requests', { fromAt: '2027-02-16T08:00', toAt: '2027-02-17T17:00' }, 'Dời công tác sang tháng 2')
      ).data;
      expect(moved.edits[0].consequences.find((c: any) => c.code === 'TIMESHEET_RECALC').data.months).toEqual(['2027-01', '2027-02']);
      // Trùng đơn công tác khác bị chặn như lúc tạo đơn.
      const clash = (
        await reqC(as.a).createBusinessTripRequest(req, {
          employeeId: ids.empA,
          reasonId: reason['TRIP_PLAN'],
          destination: 'TP HCM',
          fromAt: '2027-02-23T08:00',
          toAt: '2027-02-23T17:00',
        } as any)
      ).data;
      await reqC(as.manager).approveBusinessTrip(req, clash.id);
      await expect(
        edit(as.manager, 'business_trip', trip.id, 'business_trip_requests', { fromAt: '2027-02-22T08:00', toAt: '2027-02-23T17:00' }, 'Thử dời trùng đơn khác'),
      ).rejects.toMatchObject({ status: 409 });
      expect((await historyRows(trip.id)).length).toBe(2);
    });
  });

  describe('giải trình công', () => {
    it('đổi giờ giải trình: mốc chấm công cũ bị thay, công tính lại', async () => {
      const day = '2026-09-02';
      await pool.query(
        `INSERT INTO hrm_schema.attendances (tenant_id,employee_id,work_date,check_in_at,check_out_at,attendance_source,status)
         VALUES ($1,$2,$3,$4,NULL,'WEB_PORTAL','MISSING_PUNCH') ON CONFLICT DO NOTHING`,
        [tenantId, ids.empA, day, `${day}T08:00:00+07:00`],
      );
      const corr = (
        await attC(as.a).createCorrection(req, {
          employeeId: ids.empA,
          reasonId: reason['CORR_FORGOT'],
          requestDate: day,
          punches: [{ kind: 'OUT', at: `${day}T17:00:00+07:00` }],
          description: 'Quên chấm ra',
        } as any)
      ).data;
      await attC(as.manager).approveCorrection(req, corr.id);
      const activeOut = async () =>
        q(
          `SELECT to_char(occurred_at AT TIME ZONE 'Asia/Ho_Chi_Minh','HH24:MI') AS t FROM hrm_schema.attendance_events
            WHERE employee_id=$1 AND work_date=$2 AND event_kind='OUT' AND voided_by_correction_id IS NULL`,
          [ids.empA, day],
        );
      expect((await activeOut()).map((r) => r.t)).toEqual(['17:00']);
      const result = (
        await edit(as.manager, 'correction', corr.id, 'attendance_corrections', { punches: [{ kind: 'OUT', at: `${day}T18:00:00+07:00` }] }, 'Nhân viên ra lúc 18:00 chứ không phải 17:00')
      ).data;
      expect((await activeOut()).map((r) => r.t)).toEqual(['18:00']);
      expect((await rowOf('attendance_corrections', corr.id)).status).toBe('APPROVED');
      expect(result.edits[0].consequences.map((c: any) => c.code)).toContain('ATTENDANCE_REBUILT');
      // Sửa lần hai vẫn đúng một mốc ra có hiệu lực.
      await edit(as.manager, 'correction', corr.id, 'attendance_corrections', { punches: [{ kind: 'OUT', at: `${day}T19:00:00+07:00` }] }, 'Chỉnh lại thành 19:00');
      expect((await activeOut()).map((r) => r.t)).toEqual(['19:00']);
      expect((await historyRows(corr.id)).map((r) => r.edit_no)).toEqual([1, 2]);
    });
  });

  describe('đổi ca', () => {
    it('đổi khoảng ngày / ca của đơn đã duyệt: lịch dựng lại đúng ngày, ngày cũ trả về ca cũ', async () => {
      const created = (
        await reqC(as.a).createShiftChangeRequest(req, {
          employeeId: ids.empA,
          changeType: 'CHANGE_SHIFT',
          currentShiftId: shiftDay,
          requestedShiftId: shiftNight,
          reasonId: reason['SHIFT_NEED'],
          fromDate: '2027-03-15',
          toDate: '2027-03-16',
        } as any)
      ).data;
      await reqC(as.manager).approveShiftChange(req, created.id);
      const shiftOn = async (date: string) =>
        (await q(`SELECT shift_id FROM hrm_schema.employee_work_days WHERE employee_id=$1 AND work_date=$2 AND status='ACTIVE'`, [ids.empA, date]))[0]?.shift_id;
      expect(await shiftOn('2027-03-15')).toBe(shiftNight);
      expect(await shiftOn('2027-03-16')).toBe(shiftNight);
      const result = (
        await edit(as.manager, 'shift_change', created.id, 'shift_change_requests', { fromDate: '2027-03-16', toDate: '2027-03-17' }, 'Dời đổi ca sang ngày 16 đến 17')
      ).data;
      expect(await shiftOn('2027-03-15')).toBe(shiftDay);
      expect(await shiftOn('2027-03-16')).toBe(shiftNight);
      expect(await shiftOn('2027-03-17')).toBe(shiftNight);
      expect(result.edits[0].consequences.map((c: any) => c.code)).toContain('SCHEDULE_REBUILT');
      expect((await rowOf('shift_change_requests', created.id)).status).toBe('APPROVED');
    });
  });
  describe('hậu quả đặc biệt', () => {
    it('công tác đã khai giờ theo ngày: đổi thời gian thì huỷ các dòng giờ cũ và ghi vào hậu quả', async () => {
      const trip = (
        await reqC(as.a).createBusinessTripRequest(req, {
          employeeId: ids.empA,
          reasonId: reason['TRIP_PLAN'],
          destination: 'Huế',
          fromAt: '2027-03-23T08:00',
          toAt: '2027-03-24T17:00',
        } as any)
      ).data;
      await reqC(as.manager).approveBusinessTrip(req, trip.id);
      await pool.query(
        `INSERT INTO hrm_schema.business_trip_day_lines (tenant_id,trip_request_id,employee_id,work_date,status) VALUES ($1,$2,$3,'2027-03-23','ACTUAL_APPROVED')`,
        [tenantId, trip.id, ids.empA],
      );
      const result = (
        await edit(as.manager, 'business_trip', trip.id, 'business_trip_requests', { fromAt: '2027-03-25T08:00', toAt: '2027-03-26T17:00' }, 'Dời lịch công tác sang cuối tuần')
      ).data;
      expect(result.edits[0].consequences.find((c: any) => c.code === 'TRIP_DAY_LINES')).toMatchObject({ data: { voided: 1 } });
      expect((await q(`SELECT status FROM hrm_schema.business_trip_day_lines WHERE trip_request_id=$1`, [trip.id]))[0].status).toBe('ACTUAL_REJECTED');
    });

    it('giờ làm thêm của tháng đã cộng quỹ nghỉ bù: chặn cho đến khi đảo quỹ', async () => {
      const id = await approvedOt('2027-04-06');
      const ledgerId = randomUUID();
      await pool.query(
        `INSERT INTO hrm_schema.comp_off_ledger (id,tenant_id,employee_id,kind,days,occurred_on,lot_id,period_month,idempotency_key)
         VALUES ($1,$2,$3,'ACCRUAL',1,'2027-05-01',$1,'2027-04','test-accrual-2027-04')`,
        [ledgerId, tenantId, ids.empA],
      );
      await expect(edit(as.manager, 'ot', id, 'ot_requests', { toAt: '2027-04-06T19:30' })).rejects.toMatchObject({
        status: 409,
        response: expect.objectContaining({ code: 'HRM_COMP_OFF_ACCRUED' }),
      });
      expect((await rowOf('ot_requests', id)).planned_minutes).toBe(60);
    });

    it('tạm ứng chưa giải ngân: sửa số tiền duyệt trong mức đề nghị; vượt đề nghị hoặc đã giải ngân thì chặn', async () => {
      const id = randomUUID();
      await pool.query(
        `INSERT INTO hrm_schema.salary_advance_requests (id,tenant_id,employee_id,request_date,requested_amount,approved_amount,reason,status,approved_by,approved_at)
         VALUES ($1,$2,$3,'2027-01-20',5000000,3000000,'Việc gia đình','APPROVED',$4,now())`,
        [id, tenantId, ids.empA, ids.userM],
      );
      const result = (await edit(as.manager, 'advance', id, 'salary_advance_requests', { approvedAmount: 4000000 }, 'Duyệt tăng theo đề nghị bổ sung')).data;
      expect(result.edits[0].changes[0]).toMatchObject({ label: 'Số tiền đã duyệt' });
      expect(Number((await rowOf('salary_advance_requests', id)).approved_amount)).toBe(4000000);
      expect(result.edits[0].consequences.map((c: any) => c.code)).toContain('ADVANCE_AMOUNT');
      await expect(edit(as.manager, 'advance', id, 'salary_advance_requests', { approvedAmount: 6000000 })).rejects.toMatchObject({ status: 400 });
      await pool.query(`UPDATE hrm_schema.salary_advance_requests SET status='DISBURSED',disbursed_amount=4000000 WHERE id=$1`, [id]);
      await expect(edit(as.manager, 'advance', id, 'salary_advance_requests', { approvedAmount: 3500000 })).rejects.toMatchObject({ status: 409 });
    });
  });
});
