import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createPostgresPool } from '@enterprise-platform/adapter-database';
import { ForbiddenException } from '@nestjs/common';
import type { Request } from 'express';
import { HrmApprovalPolicyService } from '../infrastructure/hrm-approval-policy';
import { HrmContextService } from '../infrastructure/hrm-context.service';
import { HrmAbsenceController } from './hrm-absence.controller';
import { HrmAttendanceController } from './hrm-attendance.controller';
import { HrmAttendanceMonitorController } from './hrm-attendance-monitor.controller';
import { HrmCapabilitiesController } from './hrm-capabilities.controller';
import { HrmEmployeeController } from './hrm-employee.controller';
import { HrmLeaveController } from './hrm-leave.controller';
import { HrmPersonnelDecisionController } from './hrm-personnel-decision.controller';
import { HrmRequestController } from './hrm-request.controller';
import { HrmTimesheetBoardController } from './hrm-timesheet-board.controller';
import { HrmReportSourcesController } from './hrm-report-sources.controller';
import { REPORT_TEMPLATES } from '@enterprise-platform/contracts-report';

jest.mock('@enterprise-platform/platform-identity', () => ({ PlatformIdentityService: class {} }));
jest.mock('jose', () => ({ createRemoteJWKSet: jest.fn(), jwtVerify: jest.fn() }));
// Không có Procedure: không ai được giao duyệt riêng qua quy trình.
jest.mock('../infrastructure/hrm-procedure-api.js', () => ({
  ...jest.requireActual('../infrastructure/hrm-procedure-api.js'),
  fetchActionableProcedureInstanceIds: jest.fn(async () => []),
  isProcedureReachable: jest.fn(async () => false),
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

/** Quyền của Core giả; phạm vi nhánh, bộ lọc duyệt và SQL là mã thật. */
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
    if (required !== 'module.access' && !this.permissions.includes(required))
      throw new ForbiddenException({ code: 'PERMISSION_DENIED' });
    return {
      principal: { userId: this.userId, permissions: this.permissions, displayName: 'x' } as never,
      tenantId: this.tenant,
      pool: this.db as never,
    };
  }
  override async procedureAvailable() {
    return false;
  }
}

/** Nhân viên thường: chỉ quyền tự phục vụ. */
const STAFF = ['hrm.read', 'hrm.self.read', 'hrm.self.request'];

/**
 * Sơ đồ: Công ty > VPĐD miền Nam > Đội thí nghiệm; Công ty > VP miền Bắc. Chị Ý (miền Nam) được cấp phạm vi xem theo
 * nhánh miền Nam cho đơn từ, chấm công và hồ sơ cơ bản. An ở Đội thí nghiệm (nhánh con), Bình ở miền Bắc.
 */
integration('phạm vi xem theo nhánh trong HRM (PostgreSQL)', () => {
  const databaseName = 'hrm_test_' + randomUUID().replace(/-/g, '');
  const tenantId = randomUUID();
  const req = { headers: {}, method: 'GET' } as unknown as Request;
  let admin: ReturnType<typeof createPostgresPool>;
  let pool: ReturnType<typeof createPostgresPool>;
  type Person = { employeeId: string; userId: string };
  let y: Person, an: Person, binh: Person;
  const units = { tree: randomUUID(), company: randomUUID(), south: randomUUID(), lab: randomUUID(), north: randomUUID() };
  const trips: Record<string, string> = {};

  const ctxFor = (who: Person, permissions: readonly string[] = STAFF) => new StubContext(pool, tenantId, who.userId, permissions);
  const policy = () => new HrmApprovalPolicyService({ subordinateUserIds: async () => new Set<string>() });
  const requests = (who: Person, permissions?: readonly string[]) =>
    new HrmRequestController(ctxFor(who, permissions), {} as never, policy());
  const ids = (rows: { employeeId: string }[]) => new Set(rows.map((r) => r.employeeId));

  const person = async (name: string, unitId: string, code: string): Promise<Person> => {
    const userId = randomUUID();
    const employeeId = randomUUID();
    const positionId = randomUUID();
    await pool.query(`INSERT INTO core_schema.users (id, full_name, email, password_hash) VALUES ($1,$2,$3,'x')`, [userId, name, `${userId}@t.test`]);
    await pool.query(`INSERT INTO core_schema.employees (id, tenant_id, user_id, full_name) VALUES ($1,$2,$3,$4)`, [employeeId, tenantId, userId, name]);
    await pool.query(
      `INSERT INTO hrm_schema.employee_profiles (employee_id, tenant_id, employee_code, join_date, identity_card_number) VALUES ($1,$2,$3,'2020-01-01','079123456789')`,
      [employeeId, tenantId, code],
    );
    await pool.query(
      `INSERT INTO core_schema.organization_nodes (id, tree_id, parent_id, category, code, name) VALUES ($1,$2,$3,'position',$4,$4)`,
      [positionId, units.tree, unitId, `P-${code}`],
    );
    await pool.query(
      `INSERT INTO core_schema.organization_node_assignments (id, node_id, user_id, employee_id, is_primary, status) VALUES (gen_random_uuid(),$1,$2,$3,true,'active')`,
      [positionId, userId, employeeId],
    );
    await pool.query(
      `INSERT INTO hrm_schema.employment_contracts (tenant_id,employee_id,contract_code,contract_type,sign_date,effective_from,status)
       VALUES ($1,$2,$3,'INDEFINITE','2020-01-01','2020-01-01','ACTIVE')`,
      [tenantId, employeeId, `HD-${code}`],
    );
    return { employeeId, userId };
  };

  beforeAll(async () => {
    const url = new URL(process.env.HRM_TEST_ADMIN_URL as string);
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Only local disposable PostgreSQL is allowed');
    admin = createPostgresPool(url.toString());
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    url.pathname = '/' + databaseName;
    pool = createPostgresPool(url.toString());
    for (const path of await registeredMigrations())
      await pool.query(await readFile(resolve(process.cwd(), '../../../migrations', path), 'utf8'));

    await pool.query(`INSERT INTO core_schema.organization_trees (id, code, name, is_primary) VALUES ($1,'main','Chính',true)`, [units.tree]);
    for (const [id, parent, code] of [
      [units.company, null, 'Công ty'],
      [units.south, units.company, 'VPĐD miền Nam'],
      [units.lab, units.south, 'Đội thí nghiệm'],
      [units.north, units.company, 'VP miền Bắc'],
    ] as const)
      await pool.query(
        `INSERT INTO core_schema.organization_nodes (id, tree_id, parent_id, category, code, name) VALUES ($1,$2,$3,'unit',$4,$4)`,
        [id, units.tree, parent, code],
      );
    y = await person('Nguyễn Minh Ý', units.south, 'NV001');
    an = await person('Lê Văn An', units.lab, 'NV002');
    binh = await person('Trần Thị Bình', units.north, 'NV003');

    for (const who of [y, an, binh]) {
      trips[who.employeeId] = (
        await pool.query(
          `INSERT INTO hrm_schema.business_trip_requests (tenant_id, employee_id, from_date, to_date, days_count, destination, reason, status)
           VALUES ($1,$2,'2026-12-14','2026-12-16',3,'NMĐMT Lộc Ninh','Thí nghiệm','APPROVED') RETURNING id`,
          [tenantId, who.employeeId],
        )
      ).rows[0].id;
      await pool.query(
        `INSERT INTO hrm_schema.ot_requests (tenant_id, employee_id, work_date, start_time, end_time, planned_minutes, reason, status)
         VALUES ($1,$2,'2026-12-13','18:00','20:00',120,'Làm thêm','PENDING')`,
        [tenantId, who.employeeId],
      );
      await pool.query(
        `INSERT INTO hrm_schema.attendances (tenant_id,employee_id,work_date,check_in_at,check_out_at,attendance_source,status)
         VALUES ($1,$2,'2026-12-14','2026-12-14T08:00:00+07:00','2026-12-14T17:00:00+07:00','WEB_PORTAL','VALID')`,
        [tenantId, who.employeeId],
      );
    }
    const leaveType = (
      await pool.query(
        `INSERT INTO hrm_schema.leave_types (tenant_id, code, name, unit, paid, active, is_annual) VALUES ($1,'AL','Phép năm','DAYS',true,true,true) RETURNING id`,
        [tenantId],
      )
    ).rows[0].id;
    for (const who of [an, binh])
      await pool.query(
        `INSERT INTO hrm_schema.leave_requests (tenant_id,employee_id,leave_type_id,from_date,to_date,duration,reason,status)
         VALUES ($1,$2,$3,'2026-12-15','2026-12-15',1,'Việc riêng','PENDING')`,
        [tenantId, who.employeeId, leaveType],
      );
    await pool.query(
      `INSERT INTO hrm_schema.absence_requests (tenant_id, employee_id, work_date, from_at, to_at, duration_minutes, reason, status)
       VALUES ($1,$2,'2026-12-14','2026-12-14T08:00:00+07:00','2026-12-14T10:00:00+07:00',120,'Gặp khách hàng','APPROVED'),
              ($1,$3,'2026-12-14','2026-12-14T08:00:00+07:00','2026-12-14T10:00:00+07:00',120,'Gặp khách hàng','APPROVED')`,
      [tenantId, an.employeeId, binh.employeeId],
    );
    // Cấp trên web (màn Phân quyền) cho chị Ý: nhánh miền Nam, gồm đơn vị con.
    await pool.query(
      `INSERT INTO core_schema.data_scope_grants (id, grantee_type, grantee_id, target_type, unit_ids, areas)
       VALUES (gen_random_uuid(), 'user', $1, 'UNITS', ARRAY[$2::uuid], ARRAY['hrm.request','hrm.attendance','hrm.employee'])`,
      [y.userId, units.south],
    );
  }, 300_000);

  afterAll(async () => {
    await pool?.end();
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      await admin.end();
    }
  });

  it('đơn công tác: thấy của mình và nhân sự trong nhánh (gồm đơn vị con), không thấy miền Bắc', async () => {
    const res = await requests(y).listBusinessTripRequests(req);
    expect(ids(res.data)).toEqual(new Set([y.employeeId, an.employeeId]));
  });

  it('màn Đơn từ (danh sách duyệt, tab Tất cả) cũng hiện đơn trong nhánh; "chờ tôi duyệt" thì không', async () => {
    const all = await requests(y).listBusinessTripRequests(req, undefined, undefined, '1');
    expect(ids(all.data)).toEqual(new Set([y.employeeId, an.employeeId]));
    const decidable = await policy().listFilter(
      { pool, tenantId, principal: { userId: y.userId, permissions: STAFF } },
      'business_trip',
      'business_trip_requests',
      1,
      { decidableOnly: true },
    );
    expect(decidable.sql).toBe('FALSE');
    // Tạm ứng (liên quan lương) và sửa hồ sơ không mở theo nhánh.
    for (const kind of ['advance', 'profile_correction'] as const) {
      const scope = await policy().listFilter({ pool, tenantId, principal: { userId: y.userId, permissions: STAFF } }, kind, 'r', 1);
      expect(scope.params.some((p) => Array.isArray(p) && p.includes(an.employeeId))).toBe(false);
    }
  });

  it('tăng ca, nghỉ phép, vắng mặt: cùng phạm vi nhánh', async () => {
    const ot = await requests(y).listOtRequests(req);
    expect(ids(ot.data)).toEqual(new Set([y.employeeId, an.employeeId]));
    const leave = await new HrmLeaveController(ctxFor(y), {} as never, policy()).listLeaveRequests(req);
    expect(ids(leave.data)).toEqual(new Set([an.employeeId]));
    const absence = await new HrmAbsenceController(ctxFor(y), {} as never, policy()).list(req);
    expect(ids(absence.data)).toEqual(new Set([an.employeeId]));
  });

  it('hỏi đích danh nhân viên ngoài nhánh bị chặn; trong nhánh thì được', async () => {
    await expect(requests(y).listBusinessTripRequests(req, binh.employeeId)).rejects.toBeInstanceOf(ForbiddenException);
    const one = await requests(y).listBusinessTripRequests(req, an.employeeId);
    expect(ids(one.data)).toEqual(new Set([an.employeeId]));
  });

  it('phạm vi chỉ để xem: không duyệt được đơn của nhân sự trong nhánh', async () => {
    await expect(requests(y).approveBusinessTrip(req, trips[an.employeeId])).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('nhân viên không có phạm vi vẫn chỉ thấy của mình', async () => {
    const res = await requests(an).listBusinessTripRequests(req);
    expect(ids(res.data)).toEqual(new Set([an.employeeId]));
  });

  it('chấm công: danh sách, bảng công tháng và theo dõi trong ngày theo nhánh', async () => {
    const attendance = await new HrmAttendanceController(ctxFor(y), {} as never, policy()).listAttendance(req);
    expect(ids(attendance.data)).toEqual(new Set([y.employeeId, an.employeeId]));
    const board = await new HrmTimesheetBoardController(ctxFor(y)).board(req, '2026-12');
    expect(new Set(board.data.employees.map((r) => r.employeeId))).toEqual(new Set([y.employeeId, an.employeeId]));
    const monitor = await new HrmAttendanceMonitorController(ctxFor(y)).monitor(req, '2026-12-14');
    const monitored = new Set(monitor.data.rows.map((r) => r.employeeId));
    expect(monitored.has(an.employeeId)).toBe(true);
    expect(monitored.has(binh.employeeId)).toBe(false);
    await expect(new HrmAttendanceMonitorController(ctxFor(an)).monitor(req, '2026-12-14')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('hồ sơ cơ bản: danh sách nhân viên trong nhánh, hồ sơ che giấy tờ và không có hợp đồng; ngoài nhánh bị chặn', async () => {
    const employees = new HrmEmployeeController(ctxFor(y));
    const list = await employees.listEmployees(req);
    expect(new Set(list.data.map((e: { employeeId: string }) => e.employeeId))).toEqual(new Set([y.employeeId, an.employeeId]));
    const profile = await employees.getEmployeeProfile(req, an.employeeId);
    expect(profile.data.contracts ?? []).toEqual([]);
    expect(profile.data.identityCardNumber).not.toBe('079123456789');
    await expect(employees.getEmployeeProfile(req, binh.employeeId)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(new HrmEmployeeController(ctxFor(an)).listEmployees(req)).rejects.toBeInstanceOf(ForbiddenException);
  });

  describe('nguồn dữ liệu Báo cáo tuỳ biến', () => {
    const REPORTER = [...STAFF, 'report.source.hrm'];
    const names = (rows: readonly (readonly unknown[])[]) => new Set(rows.map((r) => r[0]));
    const whereabouts = { columns: ['employee_name', 'kind'], period: { from: '2026-12-14', to: '2026-12-14' } };

    it('người có phạm vi nhánh: chỉ thấy nhánh miền Nam; nhân viên thường: chỉ của mình; người xem toàn công ty: tất cả', async () => {
      const branch = await new HrmReportSourcesController(ctxFor(y, REPORTER)).query(req, 'hrm.whereabouts', whereabouts);
      expect(branch.scope).toBe('Theo nhánh được cấp');
      expect(names(branch.rows)).toEqual(new Set(['Nguyễn Minh Ý', 'Lê Văn An']));
      const own = await new HrmReportSourcesController(ctxFor(binh, REPORTER)).query(req, 'hrm.whereabouts', whereabouts);
      expect(own.scope).toBe('Chỉ của bạn');
      expect(names(own.rows)).toEqual(new Set(['Trần Thị Bình']));
      const all = await new HrmReportSourcesController(ctxFor(binh, [...REPORTER, 'hrm.request.read'])).query(req, 'hrm.whereabouts', whereabouts);
      expect(all.scope).toBe('Toàn công ty');
      expect(names(all.rows)).toEqual(new Set(['Nguyễn Minh Ý', 'Lê Văn An', 'Trần Thị Bình']));
    });

    it('lọc Đơn vị của trang và tổng hợp theo đơn vị', async () => {
      const controller = new HrmReportSourcesController(ctxFor(y, REPORTER));
      const lab = await controller.query(req, 'hrm.trips', { columns: ['employee_name'], unitIds: [units.lab] });
      expect(names(lab.rows)).toEqual(new Set(['Lê Văn An']));
      const grouped = await controller.query(req, 'hrm.trips', { groupBy: ['unit_name'], measures: [{ agg: 'sum', field: 'days' }] });
      expect(grouped.rows).toEqual(expect.arrayContaining([['Đội thí nghiệm', 3], ['VPĐD miền Nam', 3]]));
    });

    it('không có quyền dùng nguồn Nhân sự thì bị chặn; câu hỏi sai trả 400', async () => {
      await expect(new HrmReportSourcesController(ctxFor(y)).list(req)).rejects.toBeInstanceOf(ForbiddenException);
      await expect(
        new HrmReportSourcesController(ctxFor(y, REPORTER)).query(req, 'hrm.trips', { columns: ['salary'] }),
      ).rejects.toMatchObject({ status: 400 });
    });

    it('mọi khối của mẫu hệ thống (nguồn HRM) chạy được trên CSDL thật', async () => {
      const controller = new HrmReportSourcesController(ctxFor(binh, [...REPORTER, 'hrm.request.read', 'hrm.attendance.read', 'hrm.employee.read']));
      const blocks = REPORT_TEMPLATES.flatMap((t) => t.body.blocks).filter((b) => b.source.startsWith('hrm.'));
      expect(blocks.length).toBeGreaterThan(5);
      for (const block of blocks) {
        const result = await controller.query(req, block.source, { ...block.query, period: { from: '2026-12-01', to: '2026-12-31' } });
        expect(result.columns.length).toBeGreaterThan(0);
      }
      const today = await controller.query(req, 'hrm.whereabouts', {
        measures: [{ agg: 'count' }],
        filters: [{ field: 'kind', op: 'eq', value: 'business_trip' }, { field: 'status', op: 'not_in', value: ['REJECTED', 'CANCELLED'] }],
        period: { from: '2026-12-14', to: '2026-12-14' },
      });
      expect(today.rows).toEqual([[3]]);
    });
  });

  describe('hợp đồng lao động và quyết định nhân sự theo nhánh (khu vực mới)', () => {
    // Chị Chi (miền Nam) được cấp riêng Hồ sơ cơ bản + Hợp đồng + Quyết định cho nhánh miền Nam. Người mới để bộ nhớ đệm
    // phạm vi (15 giây) của các bước trước không ảnh hưởng.
    let chi: Person;
    const decisions: Record<string, string> = {};
    beforeAll(async () => {
      chi = await person('Phạm Chi', units.south, 'NV004');
      await pool.query(`UPDATE hrm_schema.employment_contracts SET base_salary = 15000000 WHERE tenant_id = $1`, [tenantId]);
      for (const [who, no] of [
        [an, 'QD-01'],
        [binh, 'QD-02'],
      ] as const)
        decisions[who.employeeId] = (
          await pool.query(
            `INSERT INTO hrm_schema.personnel_decisions
               (tenant_id, decision_no, decision_type, employee_id, effective_date, reason, status, salary_changed, from_base_salary, to_base_salary)
             VALUES ($1,$2,'SALARY_ADJUST',$3,'2026-12-01','Điều chỉnh lương','APPLIED',true,15000000,20000000) RETURNING id`,
            [tenantId, no, who.employeeId],
          )
        ).rows[0].id;
      await pool.query(
        `INSERT INTO core_schema.data_scope_grants (id, grantee_type, grantee_id, target_type, unit_ids, areas)
         VALUES (gen_random_uuid(), 'user', $1, 'UNITS', ARRAY[$2::uuid], ARRAY['hrm.employee','hrm.contract','hrm.decision'])`,
        [chi.userId, units.south],
      );
    });

    it('hợp đồng: hiện trong hồ sơ nhân sự trong nhánh, che lương; ngoài nhánh bị chặn', async () => {
      const employees = new HrmEmployeeController(ctxFor(chi));
      const profile = await employees.getEmployeeProfile(req, an.employeeId);
      expect(profile.data.contracts?.map((c: { contractCode: string }) => c.contractCode)).toEqual(['HD-NV002']);
      expect(profile.data.contracts?.[0].baseSalary).toBeNull();
      const list = await employees.getEmployeeContracts(req, an.employeeId);
      expect(list.data.map((c: { baseSalary: number | null }) => c.baseSalary)).toEqual([null]);
      await expect(employees.getEmployeeContracts(req, binh.employeeId)).rejects.toBeInstanceOf(ForbiddenException);
      // Chị Ý chỉ có Hồ sơ cơ bản: vẫn không thấy hợp đồng.
      await expect(new HrmEmployeeController(ctxFor(y)).getEmployeeContracts(req, an.employeeId)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    });

    it('quyết định nhân sự: thấy của nhân sự trong nhánh, che lương; ngoài nhánh bị chặn; người không có phạm vi bị chặn', async () => {
      const controller = new HrmPersonnelDecisionController(ctxFor(chi));
      const list = await controller.list(req);
      expect(list.data.map((d) => d.employeeId)).toEqual([an.employeeId]);
      expect(list.data[0]).toMatchObject({ fromBaseSalary: null, toBaseSalary: null });
      const one = await controller.get(req, decisions[an.employeeId]);
      expect(one.data.toBaseSalary).toBeNull();
      await expect(controller.get(req, decisions[binh.employeeId])).rejects.toBeInstanceOf(ForbiddenException);
      await expect(new HrmPersonnelDecisionController(ctxFor(y)).list(req)).rejects.toBeInstanceOf(ForbiddenException);
      // Người có quyền xem lương nhưng chỉ thấy nhờ phạm vi nhánh: vẫn che lương.
      const withSalary = await new HrmPersonnelDecisionController(ctxFor(chi, [...STAFF, 'hrm.salary.read'])).list(req);
      expect(withSalary.data[0].toBaseSalary).toBeNull();
      // Người xem toàn công ty thấy cả hai, có lương nếu có quyền xem lương.
      const all = await new HrmPersonnelDecisionController(
        ctxFor(binh, [...STAFF, 'hrm.appointment.read', 'hrm.salary.read']),
      ).list(req);
      expect(all.data).toHaveLength(2);
      expect(all.data.every((d) => d.toBaseSalary === 20000000)).toBe(true);
    });

    it('năng lực của người có phạm vi mới trả đúng khu vực', async () => {
      const caps = await new HrmCapabilitiesController(ctxFor(chi)).get(req);
      expect(caps.data.dataScopes).toEqual(['hrm.employee', 'hrm.contract', 'hrm.decision']);
    });
  });

  it('năng lực trả loại dữ liệu có phạm vi để giao diện mở danh sách', async () => {
    const caps = await new HrmCapabilitiesController(ctxFor(y)).get(req);
    expect(caps.data.dataScopes).toEqual(['hrm.employee', 'hrm.request', 'hrm.attendance']);
    const none = await new HrmCapabilitiesController(ctxFor(an)).get(req);
    expect(none.data.dataScopes).toEqual([]);
  });
});
