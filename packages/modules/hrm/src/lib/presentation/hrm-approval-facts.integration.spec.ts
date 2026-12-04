import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createPostgresPool } from '@enterprise-platform/adapter-database';
import { ForbiddenException } from '@nestjs/common';
import type { Request } from 'express';
import { HrmApprovalPolicyService, PROCEDURE_IN_PROGRESS, SELF_APPROVAL_FORBIDDEN, APPROVAL_OUT_OF_SCOPE } from '../infrastructure/hrm-approval-policy';
import { HrmContextService } from '../infrastructure/hrm-context.service';
import { HrmApprovalScopeController } from './hrm-approval-scope.controller';

jest.mock('@enterprise-platform/platform-identity', () => ({ PlatformIdentityService: class {} }));
jest.mock('jose', () => ({ createRemoteJWKSet: jest.fn(), jwtVerify: jest.fn() }));
// Procedure giả: giao bước hiện tại của mọi hồ sơ cho đúng một người.
let mockProcedureAssignee = '';
jest.mock('../infrastructure/hrm-procedure-api.js', () => ({
  ...jest.requireActual('../infrastructure/hrm-procedure-api.js'),
  fetchActionableProcedureInstanceIds: jest.fn(async (_tenant: string, userId: string, ids: string[]) =>
    userId === mockProcedureAssignee ? ids : [],
  ),
}));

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

/** Quyền của Core giả; phần còn lại (`approverContext`, chính sách duyệt, SQL) là mã thật. */
class StubContext extends HrmContextService {
  constructor(
    private readonly db: unknown,
    private readonly tenant: string,
    private readonly userId: string,
    private readonly permissions: readonly string[],
  ) {
    super({} as never, {} as never);
  }
  override async getContext(_request: Request, required = 'hrm.read') {
    if (!this.permissions.includes(required)) throw new ForbiddenException({ code: 'PERMISSION_DENIED' });
    return {
      principal: { userId: this.userId, permissions: this.permissions } as never,
      tenantId: this.tenant,
      pool: this.db as never,
    };
  }
}

/** Sơ đồ: Trưởng phòng (lead) quản lý owner và mate; other giữ chức danh khác. */
integration('GET approval-scope/facts (PostgreSQL)', () => {
  const databaseName = 'hrm_test_' + randomUUID().replace(/-/g, '');
  const tenantId = randomUUID();
  let admin: ReturnType<typeof createPostgresPool>;
  let pool: ReturnType<typeof createPostgresPool>;
  type Person = { employeeId: string; userId: string };
  let owner: Person, mate: Person, lead: Person, other: Person;
  let annual: string, unpaid: string;

  const insert = async (sql: string, params: unknown[]) => (await pool.query(`${sql} RETURNING id`, params)).rows[0].id as string;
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
  /** Đơn nghỉ có sẵn một trao đổi nhắc tên `other`. */
  const leave = async (
    who: Person,
    from: string,
    to: string,
    days: Record<string, number>,
    { type = annual, status = 'PENDING' }: { type?: string; status?: string } = {},
  ) => {
    const id = await insert(
      `INSERT INTO hrm_schema.leave_requests (tenant_id, employee_id, leave_type_id, from_date, to_date, duration, reason, status)
       VALUES ($1,$2,$3,$4,$5,1,'Việc riêng',$6)`,
      [tenantId, who.employeeId, type, from, to, status],
    );
    for (const [date, quantity] of Object.entries(days))
      await pool.query(
        `INSERT INTO hrm_schema.leave_request_days (request_id, tenant_id, work_date, quantity, paid_minutes) VALUES ($1,$2,$3,$4,0)`,
        [id, tenantId, date, quantity],
      );
    await pool.query(
      `INSERT INTO hrm_schema.request_comments (tenant_id, request_kind, request_id, author_user_id, author_name, body, mention_user_ids)
       VALUES ($1,'leave',$2,$3,'Người gửi','Nhờ xem giúp',ARRAY[$4::uuid])`,
      [tenantId, id, who.userId, other.userId],
    );
    return id;
  };
  const read = async (who: Person, permissions: string[], kind: string, requestId: string, subordinates: Person[] = []) => {
    const policy = new HrmApprovalPolicyService({ subordinateUserIds: async () => new Set(subordinates.map((p) => p.userId)) });
    const controller = new HrmApprovalScopeController(new StubContext(pool, tenantId, who.userId, permissions), policy);
    return (await controller.facts({ headers: {} } as Request, kind, requestId)).data;
  };
  const denied = (promise: Promise<unknown>, code: string) => expect(promise).rejects.toMatchObject({ status: 403, response: { code } });

  beforeAll(async () => {
    const url = new URL(process.env.HRM_TEST_ADMIN_URL!);
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Only local disposable PostgreSQL is allowed');
    admin = createPostgresPool(url.toString());
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    url.pathname = '/' + databaseName;
    pool = createPostgresPool(url.toString());
    for (const path of await registeredMigrations())
      await pool.query(`BEGIN;\n${await readFile(resolve(process.cwd(), '../../../migrations', path), 'utf8')}\nCOMMIT;`);

    const tree = randomUUID();
    await pool.query(`INSERT INTO core_schema.organization_trees (id, code, name, is_primary) VALUES ($1,'main','Chính',false)`, [tree]);
    const [posLead, posStaff, posOther] = [randomUUID(), randomUUID(), randomUUID()];
    for (const [id, code, reportsTo] of [
      [posLead, 'TP', null],
      [posStaff, 'NV', posLead],
      [posOther, 'KH', null],
    ])
      await pool.query(
        `INSERT INTO core_schema.organization_nodes (id, tree_id, category, code, name, reports_to_position_id) VALUES ($1,$2,'position',$3,$3,$4)`,
        [id, tree, code, reportsTo],
      );
    lead = await person('Trưởng phòng', posLead);
    owner = await person('Người gửi', posStaff);
    mate = await person('Đồng nghiệp', posStaff);
    other = await person('Phòng khác', posOther);
    const leaveType = (code: string, isAnnual: boolean) =>
      insert(`INSERT INTO hrm_schema.leave_types (tenant_id, code, name, unit, paid, is_annual) VALUES ($1,$2,$2,'DAYS',true,$3)`, [tenantId, code, isAnnual]);
    annual = await leaveType('PN1', true);
    unpaid = await leaveType('KL1', false);
    await pool.query(
      `INSERT INTO hrm_schema.leave_balances (tenant_id, employee_id, leave_type_id, year, opening_balance, remaining) VALUES ($1,$2,$3,2026,6.5,6.5)`,
      [tenantId, owner.employeeId, annual],
    );
  }, 180_000);

  afterAll(async () => {
    await pool?.end();
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS "${databaseName}"`);
      await admin.end();
    }
  }, 60_000);

  beforeEach(async () => {
    mockProcedureAssignee = '';
    await pool.query(`TRUNCATE hrm_schema.leave_requests, hrm_schema.business_trip_requests, hrm_schema.ot_requests, hrm_schema.request_comments CASCADE`);
    await pool.query(`DELETE FROM hrm_schema.procedure_links`);
  });

  const EMPLOYEE = ['hrm.read', 'hrm.self.read'];
  const APPROVER = [...EMPLOYEE, 'hrm.request.approve'];

  it('quản lý trực tiếp (không giữ quyền duyệt) thấy phép còn lại chưa trừ đơn này và người cùng nhóm vắng, không thấy loại nghỉ', async () => {
    await leave(mate, '2026-12-08', '2026-12-09', {}, { type: unpaid, status: 'APPROVED' });
    await leave(other, '2026-12-08', '2026-12-08', {}, { status: 'APPROVED' });
    await leave(mate, '2026-12-20', '2026-12-20', {}, { status: 'APPROVED' });
    const id = await leave(owner, '2026-12-08', '2026-12-08', { '2026-12-08': 1 });
    expect(await read(lead, EMPLOYEE, 'LEAVE', id)).toEqual({
      annualLeave: { available: 6.5, thisRequest: 1 },
      away: [{ name: 'Đồng nghiệp', kind: 'leave', fromDate: '2026-12-08', toDate: '2026-12-09' }],
      overtime: null,
    });
  });

  it('đơn nghỉ không trừ phép năm: thisRequest = 0', async () => {
    const id = await leave(owner, '2026-12-08', '2026-12-08', { '2026-12-08': 1 }, { type: unpaid });
    expect((await read(lead, EMPLOYEE, 'LEAVE', id)).annualLeave).toEqual({ available: 6.5, thisRequest: 0 });
  });

  it('đơn nhiều khoản: tính đủ ngày phép năm và khoảng ngày của cả đơn', async () => {
    await leave(mate, '2026-12-10', '2026-12-10', {}, { status: 'APPROVED' });
    const id = await leave(owner, '2026-12-08', '2026-12-08', { '2026-12-08': 1 });
    const second = await leave(owner, '2026-12-10', '2026-12-10', { '2026-12-10': 0.5 });
    await leave(owner, '2026-12-15', '2026-12-15', { '2026-12-15': 1 });
    await pool.query(`UPDATE hrm_schema.leave_requests SET group_id = $1 WHERE id = ANY($2::uuid[])`, [id, [id, second]]);
    const facts = await read(lead, EMPLOYEE, 'LEAVE', id);
    // 6,5 ngày còn lại trừ 1 ngày của đơn khác đang chờ.
    expect(facts.annualLeave).toEqual({ available: 5.5, thisRequest: 1.5 });
    expect(facts.away.map((a) => a.fromDate)).toEqual(['2026-12-10']);
  });

  it('đơn làm thêm: chỉ giờ đã duyệt trong tháng của đơn, không có số phép', async () => {
    const ot = (day: string, status: string, approved: number) =>
      insert(
        `INSERT INTO hrm_schema.ot_requests (tenant_id, employee_id, work_date, start_time, end_time, planned_minutes, approved_minutes, reason, status)
         VALUES ($1,$2,$3,'18:00','21:00',180,$4,'Việc gấp',$5)`,
        [tenantId, owner.employeeId, day, approved, status],
      );
    await ot('2026-12-01', 'APPROVED', 120);
    await ot('2026-12-02', 'APPROVED', 180);
    await ot('2026-11-30', 'APPROVED', 180);
    const id = await ot('2026-12-03', 'PENDING', 0);
    expect(await read(lead, EMPLOYEE, 'OT', id)).toEqual({ annualLeave: null, away: [], overtime: { month: '2026-12', approvedMinutes: 300 } });
  });

  it('đơn công tác: có người cùng nhóm vắng, không có số phép', async () => {
    const trip = (who: Person, status: string) =>
      insert(
        `INSERT INTO hrm_schema.business_trip_requests (tenant_id, employee_id, from_date, to_date, days_count, destination, reason, status)
         VALUES ($1,$2,'2026-12-08','2026-12-10',3,'Nơi đến','Việc',$3)`,
        [tenantId, who.employeeId, status],
      );
    await trip(mate, 'APPROVED');
    const id = await trip(owner, 'PENDING');
    expect(await read(lead, EMPLOYEE, 'BUSINESS_TRIP', id)).toEqual({
      annualLeave: null,
      away: [{ name: 'Đồng nghiệp', kind: 'business_trip', fromDate: '2026-12-08', toDate: '2026-12-10' }],
      overtime: null,
    });
  });

  it('403: chủ đơn, đồng nghiệp, người chỉ xem được mọi đơn, người được nhắc tên', async () => {
    const id = await leave(owner, '2026-12-08', '2026-12-08', { '2026-12-08': 1 });
    await denied(read(owner, EMPLOYEE, 'LEAVE', id), 'PERMISSION_DENIED');
    await denied(read(mate, EMPLOYEE, 'LEAVE', id), 'PERMISSION_DENIED');
    await denied(read(mate, [...EMPLOYEE, 'hrm.request.read', 'hrm.leave.read'], 'LEAVE', id), 'PERMISSION_DENIED');
    await denied(read(other, EMPLOYEE, 'LEAVE', id), 'PERMISSION_DENIED');
  });

  it('403 cả khi giữ quyền duyệt: chủ đơn, và người có đơn ngoài phạm vi của mình', async () => {
    const id = await leave(owner, '2026-12-08', '2026-12-08', { '2026-12-08': 1 });
    await denied(read(owner, [...APPROVER, 'hrm.request.approve.all'], 'LEAVE', id), SELF_APPROVAL_FORBIDDEN);
    await denied(read(other, APPROVER, 'LEAVE', id, [mate]), APPROVAL_OUT_OF_SCOPE);
  });

  it('đơn đã xử lý thì 404, người không được xem vẫn 403', async () => {
    const id = await leave(owner, '2026-12-08', '2026-12-08', { '2026-12-08': 1 }, { status: 'APPROVED' });
    await expect(read(lead, APPROVER, 'LEAVE', id, [owner])).rejects.toMatchObject({ status: 404 });
    await denied(read(mate, EMPLOYEE, 'LEAVE', id), 'PERMISSION_DENIED');
  });

  it('đơn qua quy trình: chỉ người được giao bước hiện tại thấy, quản lý trực tiếp thì không', async () => {
    const id = await leave(owner, '2026-12-08', '2026-12-08', { '2026-12-08': 1 });
    await pool.query(
      `INSERT INTO hrm_schema.procedure_links (tenant_id, request_kind, request_id, employee_id, initiated_by, title, instance_id, source_id, start_idempotency_key, sync_status)
       VALUES ($1,'leave',$2,$3,$4,'Đơn nghỉ',gen_random_uuid(),$2,$5,'RUNNING')`,
      [tenantId, id, owner.employeeId, owner.userId, randomUUID()],
    );
    mockProcedureAssignee = other.userId;
    expect((await read(other, EMPLOYEE, 'LEAVE', id)).annualLeave).toEqual({ available: 6.5, thisRequest: 1 });
    await denied(read(lead, EMPLOYEE, 'LEAVE', id), 'PERMISSION_DENIED');
    await expect(read(lead, APPROVER, 'LEAVE', id, [owner])).rejects.toMatchObject({ response: { code: PROCEDURE_IN_PROGRESS } });
    mockProcedureAssignee = owner.userId;
    await denied(read(owner, EMPLOYEE, 'LEAVE', id), SELF_APPROVAL_FORBIDDEN);
  });
});
