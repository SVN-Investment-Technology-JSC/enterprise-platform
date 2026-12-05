import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createPostgresPool } from '@enterprise-platform/adapter-database';
import type { Pool } from 'pg';
import { directApproverScopes } from './hrm-approval-policy';
import { remindApprovers, remindTimesheetFixes, runHrmReminders, waitingByApprover } from './hrm-reminders';

const integration = process.env.HRM_TEST_ADMIN_URL ? describe : describe.skip;

async function registeredMigrations(): Promise<string[]> {
  const source = await readFile(resolve(process.cwd(), '../../../packages/platform/entitlement/src/lib/tenant-migrations.ts'), 'utf8');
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

/** 09:00 thứ Tư 09/12/2026 giờ Việt Nam. */
const NOW = new Date('2026-12-09T02:00:00Z');
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString();
/** 09:00 thứ Ba 01/12/2026: ngày làm việc đầu tiên của tháng 12, tháng 11 chưa chốt đơn từ. */
const DEC_1 = new Date('2026-12-01T02:00:00Z');

/** Sơ đồ: Trưởng phòng (lead) quản lý staff; hr giữ chức danh HCNS; pm không quản lý ai theo sơ đồ. */
integration('Nhắc người duyệt đơn chờ lâu (PostgreSQL)', () => {
  const databaseName = 'hrm_test_' + randomUUID().replace(/-/g, '');
  const tenantId = randomUUID();
  const [posLead, posStaff, posHr, posPm] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  type Person = { employeeId: string; userId: string };
  let admin: ReturnType<typeof createPostgresPool>;
  let db: ReturnType<typeof createPostgresPool>;
  let pool: Pool;
  let staff: Person, lead: Person, hr: Person, pm: Person;

  const person = async (name: string, positionId: string): Promise<Person> => {
    const userId = randomUUID();
    const employeeId = randomUUID();
    await pool.query(`INSERT INTO core_schema.users (id, full_name, email, password_hash) VALUES ($1,$2,$3,'x')`, [userId, name, `${userId}@t.test`]);
    await pool.query(`INSERT INTO core_schema.employees (id, tenant_id, user_id, full_name) VALUES ($1,$2,$3,$4)`, [employeeId, tenantId, userId, name]);
    await pool.query(
      `INSERT INTO hrm_schema.employee_profiles (employee_id, tenant_id, employee_code, join_date) VALUES ($1,$2,$3,'2020-01-01')`,
      [employeeId, tenantId, `NV${userId.slice(0, 6)}`],
    );
    await pool.query(
      `INSERT INTO core_schema.organization_node_assignments (id, node_id, user_id, is_primary, status) VALUES (gen_random_uuid(),$1,$2,true,'active')`,
      [positionId, userId],
    );
    return { employeeId, userId };
  };
  const ot = async (sentDaysAgo: number, { who = staff, day = '2026-12-01', step = null as string | null } = {}) =>
    (
      await pool.query(
        `INSERT INTO hrm_schema.ot_requests (tenant_id, employee_id, work_date, start_time, end_time, planned_minutes, reason, status, created_at, current_step_name)
         VALUES ($1,$2,$3,'18:00','21:00',180,'Việc gấp','PENDING',$4,$5) RETURNING id`,
        [tenantId, who.employeeId, day, daysAgo(sentDaysAgo), step],
      )
    ).rows[0].id as string;
  const link = (requestId: string, status: string) =>
    pool.query(
      `INSERT INTO hrm_schema.procedure_links (tenant_id, request_kind, request_id, employee_id, initiated_by, title, instance_id, source_id, start_idempotency_key, sync_status)
       VALUES ($1,'ot',$2,$3,$4,'Đơn',gen_random_uuid(),$2,$5,$6)`,
      [tenantId, requestId, staff.employeeId, staff.userId, randomUUID(), status],
    );
  const bind = (source: string, approver: string | null, fallback: string | null, mode = 'ANY') =>
    pool.query(
      `INSERT INTO hrm_schema.request_procedure_bindings (tenant_id, request_kind, mode, direct_approver_source, approver_position_id, fallback_position_id, direct_approval_mode, is_active)
       VALUES ($1,'ot','DIRECT',$2,$3,$4,$5,true)`,
      [tenantId, source, approver, fallback, mode],
    );
  /** Người nhận → câu báo. */
  const sent = async () =>
    new Map(
      (await pool.query(`SELECT payload->'payload' AS p FROM integration_schema.outbox_events WHERE event_type='hrm.approval.reminder'`)).rows.map(
        ({ p }) => [(p.recipientUserIds ?? p.scopeUserIds).join(), p.summary as string],
      ),
    );
  const queueOf = async (who: Person) => ((await waitingByApprover(pool, tenantId, NOW)).get(who.userId) ?? []).map((r) => r.id).sort();
  const closeNovemberRequests = () =>
    pool.query(
      `INSERT INTO hrm_schema.timesheet_periods (tenant_id, period_code, from_date, to_date, status, requests_closed_at)
       VALUES ($1,'2026-11','2026-11-01','2026-11-30','OPEN',now())`,
      [tenantId],
    );

  beforeAll(async () => {
    const url = new URL(process.env.HRM_TEST_ADMIN_URL!);
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Only local disposable PostgreSQL is allowed');
    admin = createPostgresPool(url.toString());
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    url.pathname = '/' + databaseName;
    db = createPostgresPool(url.toString());
    pool = db as unknown as Pool;
    for (const path of await registeredMigrations())
      await pool.query(`BEGIN;\n${await readFile(resolve(process.cwd(), '../../../migrations', path), 'utf8')}\nCOMMIT;`);
    const tree = randomUUID();
    await pool.query(`INSERT INTO core_schema.organization_trees (id, code, name, is_primary) VALUES ($1,'main','Chính',false)`, [tree]);
    for (const [id, code, reportsTo] of [
      [posLead, 'TP', null],
      [posStaff, 'NV', posLead],
      [posHr, 'HC', null],
      [posPm, 'CN', null],
    ])
      await pool.query(
        `INSERT INTO core_schema.organization_nodes (id, tree_id, category, code, name, reports_to_position_id) VALUES ($1,$2,'position',$3,$3,$4)`,
        [id, tree, code, reportsTo],
      );
    staff = await person('Nhân viên', posStaff);
    lead = await person('Trưởng phòng', posLead);
    hr = await person('HCNS', posHr);
    pm = await person('Chủ nhiệm', posPm);
  }, 180_000);

  afterAll(async () => {
    await db?.end();
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS "${databaseName}"`);
      await admin.end();
    }
  }, 60_000);

  beforeEach(async () => {
    await pool.query(`TRUNCATE hrm_schema.ot_requests, hrm_schema.business_trip_requests, hrm_schema.custom_requests CASCADE`);
    for (const table of ['procedure_links', 'request_procedure_bindings', 'direct_approval_decisions', 'request_reversals'])
      await pool.query(`DELETE FROM hrm_schema.${table}`);
    await pool.query(`DELETE FROM core_schema.acting_managers`);
    await pool.query(`DELETE FROM integration_schema.outbox_events`);
    await pool.query(
      `TRUNCATE hrm_schema.timesheet_periods, hrm_schema.employee_work_days, hrm_schema.attendance_events, hrm_schema.attendance_corrections CASCADE`,
    );
  });

  it('đơn mới chờ 1 ngày thì chưa nhắc; có đơn chờ 3 ngày thì nhắc quản lý trực tiếp, đếm mọi đơn; chạy lại không gửi trùng', async () => {
    await ot(1);
    await remindApprovers(pool, tenantId, NOW);
    expect(await sent()).toEqual(new Map());

    await ot(3);
    await pool.query(
      `INSERT INTO hrm_schema.business_trip_requests (tenant_id, employee_id, from_date, to_date, days_count, destination, reason, status, created_at)
       VALUES ($1,$2,'2026-12-20','2026-12-20',1,'Nơi đến','Việc','PENDING',$3)`,
      [tenantId, staff.employeeId, daysAgo(0)],
    );
    await remindApprovers(pool, tenantId, NOW);
    await remindApprovers(pool, tenantId, NOW);
    expect(await sent()).toEqual(
      new Map([[lead.userId, 'Bạn còn 3 đơn chờ duyệt: 2 làm thêm giờ, 1 công tác. Đơn cũ nhất gửi từ 3 ngày trước.']]),
    );
    expect((await pool.query(`SELECT count(*)::int AS n FROM integration_schema.outbox_events WHERE event_type='hrm.approval.reminder'`)).rows[0].n).toBe(1);
  });

  it('duyệt theo chức danh: chỉ nhắc người giữ chức danh', async () => {
    await bind('POSITION', posHr, null);
    const id = await ot(3);
    expect([...(await waitingByApprover(pool, tenantId, NOW)).keys()]).toEqual([hr.userId]);
    expect(await queueOf(hr)).toEqual([id]);
  });

  it('tất cả phải duyệt: người đã duyệt phần mình không bị nhắc nữa, sửa đơn thì nhắc lại', async () => {
    await bind('DIRECT_MANAGER', null, posHr, 'ALL');
    const id = await ot(3);
    expect([await queueOf(lead), await queueOf(hr)]).toEqual([[id], [id]]);
    await pool.query(
      `INSERT INTO hrm_schema.direct_approval_decisions (tenant_id, request_kind, request_id, slot, request_version, user_id, override)
       SELECT tenant_id, 'ot', id, 'PRIMARY', to_jsonb(r)->>'updated_at', $2, false FROM hrm_schema.ot_requests r WHERE id=$1`,
      [id, lead.userId],
    );
    expect([await queueOf(lead), await queueOf(hr)]).toEqual([[], [id]]);
    await pool.query(`UPDATE hrm_schema.ot_requests SET updated_at = updated_at + interval '1 minute' WHERE id=$1`, [id]);
    expect(await queueOf(lead)).toEqual([id]);
  });

  it('một người giữ chức danh đã duyệt thì người cùng chức danh không bị nhắc; người tạo hộ không bị nhắc duyệt đơn đó', async () => {
    const hr2 = await person('HCNS 2', posHr);
    await bind('POSITION', posHr, posLead, 'ALL');
    const id = await ot(3);
    expect([await queueOf(hr), await queueOf(hr2), await queueOf(lead)]).toEqual([[id], [id], [id]]);
    await pool.query(
      `INSERT INTO hrm_schema.direct_approval_decisions (tenant_id, request_kind, request_id, slot, request_version, user_id, override)
       SELECT tenant_id, 'ot', id, 'PRIMARY', to_jsonb(r)->>'updated_at', $2, false FROM hrm_schema.ot_requests r WHERE id=$1`,
      [id, hr.userId],
    );
    expect([await queueOf(hr), await queueOf(hr2), await queueOf(lead)]).toEqual([[], [], [id]]);
    await pool.query(`UPDATE hrm_schema.ot_requests SET created_on_behalf=true, submitted_by=$2, on_behalf_reason='Tạo hộ' WHERE id=$1`, [id, lead.userId]);
    expect(await queueOf(lead)).toEqual([]);
    await pool.query(`DELETE FROM core_schema.organization_node_assignments WHERE user_id=$1`, [hr2.userId]);
  });

  it('quản lý trực tiếp tạo hộ thì nhắc cấp trên có quyền duyệt; giải trình công tạo hộ thì vẫn nhắc chính họ', async () => {
    await pool.query(`UPDATE core_schema.organization_nodes SET reports_to_position_id=$1 WHERE id=$2`, [posPm, posLead]);
    const id = await ot(3);
    expect([await queueOf(lead), await queueOf(pm)]).toEqual([[id], []]);
    await pool.query(`UPDATE hrm_schema.ot_requests SET created_on_behalf=true, submitted_by=$2, on_behalf_reason='Tạo hộ' WHERE id=$1`, [id, lead.userId]);
    expect([await queueOf(lead), await queueOf(pm)]).toEqual([[], [id]]);
    await remindApprovers(pool, tenantId, NOW);
    const [event] = (
      await pool.query(`SELECT payload->'payload' AS p FROM integration_schema.outbox_events WHERE event_type='hrm.approval.reminder'`)
    ).rows;
    expect(event.p).toMatchObject({
      scopeUserIds: [pm.userId],
      scopePermissions: ['hrm.request.approve', 'hrm.request.approve.all', 'hrm.manage'],
    });
    expect(event.p.recipientUserIds).toBeUndefined();

    await pool.query(
      `INSERT INTO hrm_schema.attendance_corrections
         (tenant_id, employee_id, request_date, reason, submitted_by, created_on_behalf, on_behalf_reason, corrected_sessions, created_at)
       VALUES ($1,$2,'2026-12-01','Quên chấm công',$3,true,'Tạo hộ','[{"start":"2026-12-01T01:00:00Z","end":"2026-12-01T10:00:00Z"}]',$4)`,
      [tenantId, staff.employeeId, lead.userId, daysAgo(3)],
    );
    expect(await queueOf(lead)).toHaveLength(1);
    await pool.query(`DELETE FROM hrm_schema.attendance_corrections`);

    // Chỉ còn chờ suất dự phòng do chính người tạo hộ giữ: cấp trên không duyệt thay được nên không nhắc.
    await bind('DIRECT_MANAGER', null, posHr, 'ALL');
    await pool.query(`UPDATE hrm_schema.ot_requests SET submitted_by=$2 WHERE id=$1`, [id, hr.userId]);
    await pool.query(
      `INSERT INTO hrm_schema.direct_approval_decisions (tenant_id, request_kind, request_id, slot, request_version, user_id, override)
       SELECT tenant_id, 'ot', id, 'PRIMARY', to_jsonb(r)->>'updated_at', $2, false FROM hrm_schema.ot_requests r WHERE id=$1`,
      [id, lead.userId],
    );
    expect([await queueOf(lead), await queueOf(pm), await queueOf(hr)]).toEqual([[], [], []]);
    await pool.query(`UPDATE core_schema.organization_nodes SET reports_to_position_id=NULL WHERE id=$1`, [posLead]);
  });

  it('đơn vừa hủy phê duyệt thì tính ngày chờ từ lúc hủy', async () => {
    const id = await ot(45);
    await pool.query(
      `INSERT INTO hrm_schema.request_reversals (tenant_id, request_kind, request_id, employee_id, request_revision, before_snapshot, reason, actor_id, created_at)
       VALUES ($1,'ot',$2,$3,1,'{}','Nhầm',$4,$5)`,
      [tenantId, id, staff.employeeId, hr.userId, daysAgo(1)],
    );
    expect((await waitingByApprover(pool, tenantId, NOW)).get(lead.userId)).toEqual([
      { id, kind: 'ot', sentOn: '2026-12-08', requestDate: '2026-12-01' },
    ]);
    await remindApprovers(pool, tenantId, NOW);
    expect(await sent()).toEqual(new Map());
  });

  it('tháng trước chưa chốt đơn từ: đơn của tháng trước nhắc ngay, kèm số đơn cần duyệt trước khi chốt công', async () => {
    // Hai đơn gửi sáng 01/12: một đơn của tháng 11, một đơn của tháng 12.
    await ot(8, { day: '2026-11-28' });
    await ot(8, { day: '2026-12-02' });
    await remindApprovers(pool, tenantId, DEC_1);
    expect(await sent()).toEqual(
      new Map([[lead.userId, 'Bạn còn 2 đơn chờ duyệt: 2 làm thêm giờ. 1 đơn của tháng 11 cần duyệt trước khi chốt công.']]),
    );
    await pool.query(`DELETE FROM integration_schema.outbox_events`);
    await closeNovemberRequests();
    await remindApprovers(pool, tenantId, DEC_1);
    expect(await sent()).toEqual(new Map());
  });

  it('đơn tuỳ chỉnh không có thời gian không thuộc tháng chờ chốt: chờ đủ 2 ngày mới nhắc, không đếm vào tháng 11', async () => {
    // Gửi 30/11, loại đơn không có thời gian (from_at NULL); tháng 11 chưa chốt đơn từ.
    await pool.query(
      `INSERT INTO hrm_schema.custom_requests (tenant_id, type_id, type_code, type_name, employee_id, reason, submitted_by, created_at)
       VALUES ($1, gen_random_uuid(), 'DN', 'Đề nghị', $2, 'Việc', $3, '2026-11-30T03:00:00Z')`,
      [tenantId, staff.employeeId, staff.userId],
    );
    await remindApprovers(pool, tenantId, DEC_1);
    expect(await sent()).toEqual(new Map());
    await remindApprovers(pool, tenantId, new Date('2026-12-02T02:00:00Z'));
    expect(await sent()).toEqual(new Map([[lead.userId, 'Bạn còn 1 đơn chờ duyệt: 1 đề nghị. Đơn cũ nhất gửi từ 2 ngày trước.']]));
  });

  it('nhắc nhân viên sửa công tháng trước: bỏ ngày có đơn chờ duyệt, chạy lại không gửi trùng; tháng đã chốt đơn từ thì thôi', async () => {
    const shift = (
      await pool.query(
        `INSERT INTO hrm_schema.shift_definitions (tenant_id,code,name,start_time,end_time,break_start_time,break_end_time,break_minutes)
         VALUES ($1,'HC','Hành chính','08:00','17:00','12:00','13:00',60) RETURNING id`,
        [tenantId],
      )
    ).rows[0].id as string;
    for (const date of ['2026-11-10', '2026-11-11', '2026-11-12', '2026-11-13'])
      await pool.query(
        `INSERT INTO hrm_schema.employee_work_days (tenant_id,employee_id,work_date,day_type,shift_id,source,status)
         VALUES ($1,$2,$3,'SHIFT',$4,'TEMPLATE','ACTIVE')`,
        [tenantId, staff.employeeId, date, shift],
      );
    const punch = (date: string, kind: 'IN' | 'OUT', time: string) =>
      pool.query(
        `INSERT INTO hrm_schema.attendance_events (tenant_id,employee_id,work_date,event_kind,occurred_at,source,external_event_id)
         VALUES ($1,$2,$3,$4,$5,'WEB',$6)`,
        [tenantId, staff.employeeId, date, kind, `${date}T${time}:00+07:00`, randomUUID()],
      );
    await punch('2026-11-10', 'IN', '08:00');
    await punch('2026-11-10', 'OUT', '17:00');
    await punch('2026-11-11', 'IN', '08:00');
    await punch('2026-11-12', 'IN', '08:00');
    // 12/11 đã có đơn giải trình chờ duyệt; 13/11 không chấm công.
    await pool.query(
      `INSERT INTO hrm_schema.attendance_corrections (tenant_id, employee_id, request_date, reason, submitted_by, corrected_sessions, created_at)
       VALUES ($1,$2,'2026-11-12','Quên chấm ra',$3,'[{"start":"2026-11-12T01:00:00Z","end":"2026-11-12T10:00:00Z"}]',$4)`,
      [tenantId, staff.employeeId, staff.userId, DEC_1],
    );
    const fixes = async () =>
      (await pool.query(`SELECT payload->'payload' AS p FROM integration_schema.outbox_events WHERE event_type='hrm.timesheet.fix-due'`)).rows.map(
        ({ p }) => p,
      );
    await remindTimesheetFixes(pool, tenantId, DEC_1);
    await remindTimesheetFixes(pool, tenantId, DEC_1);
    expect(await fixes()).toEqual([
      {
        recipientUserIds: [staff.userId],
        month: '2026-11',
        title: 'Công tháng 11 cần sửa',
        summary: 'Tháng 11 còn 2 ngày công của bạn cần sửa: 11/11 và 13/11.',
        actorUserId: null,
      },
    ]);
    // 13/11 có đơn làm việc từ xa đã duyệt: bảng công ghi ON, không còn phải sửa.
    const remote = (
      await pool.query(
        `INSERT INTO hrm_schema.request_reason_categories (tenant_id, code, name, engine, time_mode, is_remote)
         VALUES ($1,'REMOTE','Làm việc từ xa','GENERIC','RANGE_DATETIME',true) RETURNING id`,
        [tenantId],
      )
    ).rows[0].id as string;
    await pool.query(
      `INSERT INTO hrm_schema.custom_requests (tenant_id, type_id, type_code, type_name, employee_id, from_at, to_at, reason, status, submitted_by)
       VALUES ($1,$2,'REMOTE','Làm việc từ xa',$3,'2026-11-13T08:00:00+07:00','2026-11-13T17:00:00+07:00','Việc','APPROVED',$4)`,
      [tenantId, remote, staff.employeeId, staff.userId],
    );
    await pool.query(`DELETE FROM integration_schema.outbox_events`);
    await remindTimesheetFixes(pool, tenantId, DEC_1);
    expect((await fixes()).map((p) => p.summary)).toEqual(['Tháng 11 còn 1 ngày công của bạn thiếu chấm ra: 11/11.']);
    await pool.query(`DELETE FROM integration_schema.outbox_events`);
    await closeNovemberRequests();
    await remindTimesheetFixes(pool, tenantId, DEC_1);
    expect(await fixes()).toEqual([]);
    await pool.query(`TRUNCATE hrm_schema.employee_work_days, hrm_schema.attendance_events, hrm_schema.attendance_corrections CASCADE`);
    await pool.query(`DELETE FROM hrm_schema.shift_definitions WHERE tenant_id=$1`, [tenantId]);
    await pool.query(`DELETE FROM hrm_schema.request_reason_categories WHERE id=$1`, [remote]);
  });

  it('đang điều động: nhắc quản lý tạm thời theo ngày của đơn', async () => {
    await pool.query(
      `INSERT INTO core_schema.acting_managers (user_id, manager_user_id, from_date, to_date, source_type, source_id, status)
       VALUES ($1,$2,'2026-12-05','2026-12-20','hrm_secondment',$3,'active')`,
      [staff.userId, pm.userId, randomUUID()],
    );
    const inside = await ot(3, { day: '2026-12-06' });
    const outside = await ot(3, { day: '2026-12-01' });
    expect([await queueOf(pm), await queueOf(lead)]).toEqual([[inside], [outside]]);
  });

  it('bỏ đơn 1Office cũ và đơn đang chạy quy trình; đơn nhiều khoảng tính một; giữ đơn trả về từ quy trình', async () => {
    await ot(3, { step: 'Trưởng bộ phận' });
    await link(await ot(3, { step: 'Bước 1' }), 'RUNNING');
    const returned = await ot(3, { step: 'Bước 1' });
    await link(returned, 'APPLIED');
    const first = await ot(3);
    const second = await ot(3);
    await pool.query(`UPDATE hrm_schema.ot_requests SET group_id=$1 WHERE id = ANY($2::uuid[])`, [first, [first, second]]);
    expect(await queueOf(lead)).toEqual([returned, first].sort());
  });

  it('khớp "chờ tôi duyệt": hàng của mỗi người bằng phần được giao của directApproverScopes, trừ đơn của chính họ', async () => {
    await ot(3);
    await ot(0, { who: hr });
    const own = await ot(5, { who: lead });
    for (const config of [[], ['POSITION', posHr, posLead], ['DIRECT_MANAGER', null, posHr]] as const) {
      await pool.query(`DELETE FROM hrm_schema.request_procedure_bindings`);
      if (config.length) await bind(config[0], config[1], config[2]);
      for (const who of [staff, lead, hr, pm]) {
        const { assigned } = await directApproverScopes(pool as never, tenantId, 'ot', who.userId);
        const mine = (await pool.query(`SELECT id FROM hrm_schema.ot_requests WHERE employee_id=$1`, [who.employeeId])).rows.map((r) => r.id);
        expect(await queueOf(who)).toEqual(assigned.filter((id) => !mine.includes(id)).sort());
      }
    }
    expect(await queueOf(lead)).not.toContain(own);
  });

  it('chạy trong khung 08:00–12:00 ngày làm việc, mỗi ngày một tin; lần lỗi được bù trong buổi sáng', async () => {
    await ot(10);
    await pool.query(`INSERT INTO hrm_schema.work_calendar (tenant_id, work_date, day_kind, name) VALUES ($1,'2026-12-08','HOLIDAY','Nghỉ lễ')`, [tenantId]);
    for (const at of ['2026-12-06T02:00:00Z', '2026-12-08T02:00:00Z', '2026-12-09T00:59:00Z', '2026-12-09T05:00:00Z'])
      await runHrmReminders(pool, tenantId, new Date(at));
    expect((await sent()).size).toBe(0);
    const broken = { query: async () => Promise.reject(new Error('mất kết nối')) } as unknown as Pool;
    await expect(runHrmReminders(broken, tenantId, new Date('2026-12-09T01:00:00Z'))).rejects.toThrow('mất kết nối');
    await runHrmReminders(pool, tenantId, new Date('2026-12-09T01:29:00Z'));
    expect((await sent()).size).toBe(0);
    await runHrmReminders(pool, tenantId, new Date('2026-12-09T01:30:00Z'));
    await runHrmReminders(pool, tenantId, new Date('2026-12-09T02:00:00Z'));
    expect((await sent()).size).toBe(1);
    await runHrmReminders(pool, tenantId, new Date('2026-12-10T01:00:00Z'));
    expect((await pool.query(`SELECT count(*)::int AS n FROM integration_schema.outbox_events WHERE event_type='hrm.approval.reminder'`)).rows[0].n).toBe(2);
  });
});
