import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createPostgresPool } from '@enterprise-platform/adapter-database';
import {
  applyDecision,
  applyDueDecisions,
  approveDecision,
  cancelDecision,
  createDecision,
  listCareerEvents,
  listOpenConcurrent,
  listDecisions,
  loadAppointmentContext,
  loadCurrentAllowances,
  loadDecision,
  mapDecision,
  quickAssignPosition,
  rejectDecision,
  updateDraft,
} from './hrm-personnel-decisions';
import {
  HrmOrgAppointmentError,
  type HrmAppointmentCommand,
  type HrmOrgAppointmentPort,
} from './hrm-org-appointment';
import { loadDecisionPayrollAmounts } from './hrm-decision-payroll';

/** Core giả: ghi lại lệnh nhận được, có thể được lập trình để lỗi. */
class FakeCore implements HrmOrgAppointmentPort {
  readonly commands: HrmAppointmentCommand[] = [];
  failNext: string | null = null;
  async apply(_tenantId: string, command: HrmAppointmentCommand) {
    this.commands.push(command);
    if (this.failNext) {
      const message = this.failNext;
      this.failNext = null;
      throw new HrmOrgAppointmentError(message, true);
    }
    return { assignmentId: randomUUID(), endedAssignmentIds: [], replayed: false };
  }
}

const integration = process.env.HRM_TEST_ADMIN_URL ? describe : describe.skip;
integration('HRM personnel decisions PostgreSQL integration', () => {
  const databaseName = 'hrm_test_' + randomUUID().replace(/-/g, '');
  const tenantId = randomUUID();
  const hrUser = randomUUID();
  const approverUser = randomUUID();
  const treeId = randomUUID();
  const unitId = randomUUID();
  const posStaff = randomUUID();
  const posLead = randomUUID();
  let pool: ReturnType<typeof createPostgresPool>;
  let admin: ReturnType<typeof createPostgresPool>;
  const core = new FakeCore();

  const person = async (name: string, withAccount = true) => {
    const id = randomUUID();
    const userId = withAccount ? randomUUID() : null;
    if (userId)
      await pool.query(
        `INSERT INTO core_schema.users (id, full_name, email, password_hash) VALUES ($1, $2, $3, 'test-only')`,
        [userId, name, `${userId}@test.local`],
      );
    await pool.query(
      `INSERT INTO core_schema.employees (id, tenant_id, user_id, full_name, work_email) VALUES ($1, $2, $3, $4, $5)`,
      [id, tenantId, userId, name, `${id}@test.local`],
    );
    await pool.query(
      `INSERT INTO hrm_schema.employee_profiles (employee_id, tenant_id, employee_code, join_date) VALUES ($1, $2, $3, '2020-01-01')`,
      [id, tenantId, `E-${id.slice(0, 8)}`],
    );
    return { id, userId };
  };
  const draft = (
    employeeId: string,
    extra: Record<string, unknown> = {},
  ) =>
    createDecision(pool, tenantId, hrUser, {
      decisionType: 'APPOINT',
      employeeId,
      effectiveDate: '2026-01-02',
      reason: 'Bổ nhiệm theo nhu cầu',
      toPositionNodeId: posLead,
      ...extra,
    } as never);

  beforeAll(async () => {
    const url = new URL(process.env.HRM_TEST_ADMIN_URL!);
    if (!['localhost', '127.0.0.1'].includes(url.hostname))
      throw new Error('Only local disposable PostgreSQL is allowed');
    admin = createPostgresPool(url.toString());
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    url.pathname = '/' + databaseName;
    pool = createPostgresPool(url.toString());
    const migrate = async (path: string) =>
      pool.query(
        await readFile(resolve(process.cwd(), '../../../migrations/tenant', path), 'utf8'),
      );
    for (const path of [
      'core/0001-core-schema.sql',
      'core/0002-organization-soft-delete.sql',
      'core/0004-organization-category.sql',
      'core/0006-employees.sql',
      'core/0007-org-hrm-bridge.sql',
      'core/0009-assignment-source-decision.sql',
      '0001-integration.sql',
      'hrm/0001-hrm.sql',
      'hrm/0002-employee-identity.sql',
      'hrm/0003-time-operations.sql',
      'hrm/0004-leave-operations.sql',
      'hrm/0005-timesheet-calculation.sql',
      'hrm/0006-payroll-formulas.sql',
      'hrm/0007-work-references.sql',
      'hrm/0008-profile-corrections.sql',
      'hrm/0009-leave-carryover.sql',
      'hrm/0010-attachments.sql',
      'hrm/0011-advance-settlement.sql',
      'hrm/0012-operations-and-workflow.sql',
      'hrm/0002-hrm-procedure-integration.sql',
      'hrm/0003-hrm-requests-enhancement.sql',
      'hrm/0014-hrm-profile-compatibility.sql',
      'hrm/0013-payroll-support.sql',
      'hrm/0015-hrm-procedure-sync.sql',
      'hrm/0015-procedure-definition-snapshot.sql',
      'hrm/0015-shift-submission.sql',
      'hrm/0016-family-contract-lifecycle.sql',
      'hrm/0016-hrm-lifecycle.sql',
      'hrm/0019-timesheet-attachment-lifecycle.sql',
      'hrm/0031-hrm-profile-documents.sql',
      'hrm/0020-payroll-lifecycle.sql',
      'hrm/0028-hrm-approval-policy.sql',
      'hrm/0032-hrm-personnel-decisions.sql',
      'hrm/0033-leave-annual-policy.sql',
      'hrm/0060-hrm-personnel-decision-recorded.sql',
      'hrm/0061-hrm-personnel-decision-revoke.sql',
      'hrm/0062-hrm-personnel-decision-chain.sql',
      'hrm/0100-hrm-decision-dates.sql',
      'hrm/0101-hrm-salary-profile-audit.sql',
      'hrm/0109-hrm-salary-decision-drop-grades.sql',
      'hrm/0102-hrm-pay-policies.sql',
      'hrm/0111-hrm-decision-reward-discipline-termination.sql',
      'hrm/0113-hrm-contract-amendments.sql',
    ])
      await migrate(path);
    await pool.query(
      `INSERT INTO core_schema.organization_trees (id, code, name, is_primary) VALUES ($1, 'main', 'Sơ đồ chính', true)`,
      [treeId],
    );
    await pool.query(
      `INSERT INTO core_schema.organization_nodes (id, tree_id, category, code, name) VALUES ($1, $2, 'unit', 'KT', 'Phòng Kỹ thuật')`,
      [unitId, treeId],
    );
    for (const [id, code, name] of [
      [posStaff, 'NV', 'Nhân viên kỹ thuật'],
      [posLead, 'TP', 'Trưởng phòng Kỹ thuật'],
    ])
      await pool.query(
        `INSERT INTO core_schema.organization_nodes (id, tree_id, parent_id, category, code, name) VALUES ($1, $2, $3, 'position', $4, $5)`,
        [id, treeId, unitId, code, name],
      );
  }, 60_000);

  afterAll(async () => {
    await pool?.end();
    if (admin) {
      if (!/^hrm_test_[a-f0-9]{32}$/.test(databaseName))
        throw new Error('Invalid test database');
      await admin.query(`DROP DATABASE IF EXISTS "${databaseName}"`);
      await admin.end();
    }
  }, 30_000);

  it('bổ nhiệm và đổi lương trong một quyết định', async () => {
    const employee = await person('An');
    await pool.query(
      `INSERT INTO hrm_schema.employee_salary_profiles (tenant_id, employee_id, salary_type, base_salary, effective_from, status)
       VALUES ($1, $2, 'NET', 15000000, '2025-01-01', 'ACTIVE')`,
      [tenantId, employee.id],
    );

    const created = await draft(employee.id, {
      salaryChanged: true,
      toBaseSalary: 22000000,
    });
    expect(created.status).toBe('DRAFT');
    expect(created.decisionNo).toMatch(/^QDNS-2026-\d{4}$/);
    expect(created.managerMode).toBe('KEEP');
    expect(created.toManagerEmployeeId).toBeNull();
    expect(created.fromBaseSalary).toBe(15000000);
    expect(created.toPositionName).toBe('Trưởng phòng Kỹ thuật');
    expect(created.toUnitName).toBe('Phòng Kỹ thuật');

    const applied = await approveDecision(pool, tenantId, approverUser, created.id, { org: core });
    expect(applied.status).toBe('APPLIED');
    expect(applied.appliedSteps).toEqual({ core: true, salary: true });
    const command = core.commands.at(-1)!;
    expect(command).toMatchObject({
      decisionId: created.id,
      action: 'ASSIGN',
      nodeId: posLead,
      userId: employee.userId,
      endCurrent: true,
      isPrimary: true,
    });

    const salary = await pool.query(
      `SELECT base_salary, status, effective_from::text, change_reason FROM hrm_schema.employee_salary_profiles
        WHERE employee_id = $1 ORDER BY effective_from`,
      [employee.id],
    );
    expect(salary.rows.map((r) => r.status)).toEqual(['SUPERSEDED', 'ACTIVE']);
    expect(Number(salary.rows[1].base_salary)).toBe(22000000);
    expect(salary.rows[1].change_reason).toContain(created.decisionNo);

    // Quyết định không ghi quan hệ báo cáo nào.
    expect(
      (await pool.query(`SELECT 1 FROM hrm_schema.employee_reporting_lines WHERE employee_id = $1`, [employee.id])).rowCount,
    ).toBe(0);
    const audit = await pool.query(
      `SELECT action FROM hrm_schema.audit_log WHERE entity_id = $1`,
      [created.id],
    );
    expect(audit.rows.map((r) => r.action).sort()).toEqual([
      'PERSONNEL_DECISION_APPLIED',
      'PERSONNEL_DECISION_APPROVED',
      'PERSONNEL_DECISION_CREATED',
    ]);
  });

  it('bổ nhiệm có "Tạo phụ lục hợp đồng": phụ lục ký luôn ghi nội dung quyết định, đổi loại HĐ; lương chỉ áp một lần', async () => {
    const employee = await person('Phụ lục');
    await pool.query(
      `INSERT INTO hrm_schema.employee_salary_profiles (tenant_id, employee_id, salary_type, base_salary, effective_from, status)
       VALUES ($1, $2, 'GROSS', 15000000, '2025-01-01', 'ACTIVE')`,
      [tenantId, employee.id],
    );
    const parent = (
      await pool.query(
        `INSERT INTO hrm_schema.employment_contracts (tenant_id, employee_id, contract_code, contract_type, effective_from, effective_to, status)
         VALUES ($1, $2, $3, 'PROBATION', '2025-11-01', '2026-01-31', 'ACTIVE') RETURNING id`,
        [tenantId, employee.id, `TV-${employee.id.slice(0, 8)}`],
      )
    ).rows[0].id as string;
    // Chế độ chỉ ghi nhận không tạo phụ lục.
    await expect(
      createDecision(
        pool,
        tenantId,
        hrUser,
        {
          decisionType: 'APPOINT',
          employeeId: employee.id,
          effectiveDate: '2026-01-02',
          reason: 'Ghi nhận',
          toPositionNodeId: posLead,
          contractAmendment: 'SIGNED',
        } as never,
        true,
      ),
    ).rejects.toThrow(/không tạo phụ lục/);

    const created = await draft(employee.id, {
      salaryChanged: true,
      toBaseSalary: 20000000,
      contractAmendment: 'SIGNED',
      amendmentContractType: 'DEFINITE',
      amendmentEffectiveTo: '2027-12-31',
    });
    expect(created).toMatchObject({ contractAmendment: 'SIGNED', amendmentContractType: 'DEFINITE', amendmentEffectiveTo: '2027-12-31' });
    const applied = await approveDecision(pool, tenantId, approverUser, created.id, { org: core });
    expect(applied.status).toBe('APPLIED');
    expect(applied.appliedSteps).toEqual({ core: true, salary: true, amendment: true });
    const amendment = (
      await pool.query(`SELECT * FROM hrm_schema.employment_contracts WHERE id = $1`, [applied.amendmentContractId])
    ).rows[0];
    expect(amendment).toMatchObject({ parent_contract_id: parent, status: 'ACTIVE', source_decision_id: created.id, contract_type: 'AMENDMENT' });
    expect(amendment.amendment_changes).toMatchObject({
      kinds: ['SALARY', 'POSITION', 'TERM'],
      salaryAppliedByDecision: true,
      salary: { baseSalary: 20000000 },
      position: { positionName: 'Trưởng phòng Kỹ thuật', unitName: 'Phòng Kỹ thuật' },
      term: { contractType: 'DEFINITE', effectiveTo: '2027-12-31', fromContractType: 'PROBATION', fromEffectiveTo: '2026-01-31' },
    });
    expect(
      (await pool.query(`SELECT contract_type, effective_to::text AS t FROM hrm_schema.employment_contracts WHERE id = $1`, [parent]))
        .rows[0],
    ).toEqual({ contract_type: 'DEFINITE', t: '2027-12-31' });
    // Mức lương chỉ do quyết định tạo, phụ lục không tạo thêm.
    const salaries = await pool.query(
      `SELECT base_salary::float AS amount, source_decision_id, source_contract_id FROM hrm_schema.employee_salary_profiles
        WHERE employee_id = $1 AND status <> 'CANCELLED' ORDER BY effective_from`,
      [employee.id],
    );
    expect(salaries.rows).toEqual([
      { amount: 15000000, source_decision_id: null, source_contract_id: null },
      { amount: 20000000, source_decision_id: created.id, source_contract_id: null },
    ]);

    // Không có hợp đồng: báo ngay lúc lập.
    const noContract = await person('Chưa có HĐ');
    await expect(draft(noContract.id, { contractAmendment: 'DRAFT' })).rejects.toMatchObject({
      response: { code: 'HRM_DECISION_NO_CONTRACT' },
    });
  });

  it('không cho người lập quyết định tự duyệt', async () => {
    const employee = await person('Bình');
    const created = await draft(employee.id);
    await expect(
      approveDecision(pool, tenantId, hrUser, created.id, { org: core }),
    ).rejects.toMatchObject({ response: { code: 'SELF_APPROVAL_FORBIDDEN' } });
    expect(mapDecision(await loadDecision(pool, tenantId, created.id)).status).toBe('DRAFT');
  });

  it('không cho người được bổ nhiệm tự duyệt quyết định của mình', async () => {
    const employee = await person('Chi');
    const created = await draft(employee.id);
    await expect(
      approveDecision(pool, tenantId, employee.userId as string, created.id, { org: core }),
    ).rejects.toMatchObject({ response: { code: 'SELF_APPROVAL_FORBIDDEN' } });
  });

  it('gán chức danh nhanh: tạo và tự áp dụng ngay, không bị chặn tự duyệt', async () => {
    const employee = await person('Oanh');
    const applied = await quickAssignPosition(
      pool,
      tenantId,
      hrUser,
      {
        employeeId: employee.id,
        toPositionNodeId: posStaff,
        reason: 'Gán chức danh nhanh từ hồ sơ nhân sự',
      },
      { org: core },
    );
    expect(applied.status).toBe('APPLIED');
    expect(applied.decisionType).toBe('APPOINT');
    expect(core.commands.at(-1)).toMatchObject({
      decisionId: applied.id,
      action: 'ASSIGN',
      nodeId: posStaff,
      userId: employee.userId,
    });
    const audit = await pool.query(
      `SELECT action FROM hrm_schema.audit_log WHERE entity_id = $1 ORDER BY created_at`,
      [applied.id],
    );
    // Không có PERSONNEL_DECISION_APPROVED: bỏ qua bước người thứ hai duyệt, nhưng vẫn ghi vết tự áp dụng.
    expect(audit.rows.map((r) => r.action)).toEqual([
      'PERSONNEL_DECISION_CREATED',
      'PERSONNEL_DECISION_SELF_APPLIED',
      'PERSONNEL_DECISION_APPLIED',
    ]);
  });

  it('gán chức danh nhanh vẫn bị chặn nếu nhân viên đang giữ đúng chức danh đó', async () => {
    const employee = await person('Phúc');
    await pool.query(
      `INSERT INTO core_schema.organization_node_assignments (id, node_id, user_id, is_primary, status, start_date)
       VALUES ($1, $2, $3, true, 'active', '2025-01-01')`,
      [randomUUID(), posStaff, employee.userId],
    );
    await expect(
      quickAssignPosition(
        pool,
        tenantId,
        hrUser,
        { employeeId: employee.id, toPositionNodeId: posStaff, reason: 'Thử gán lại' },
        { org: core },
      ),
    ).rejects.toThrow(/đang giữ chức danh này/);
  });

  it('gán chức danh nhanh kiểu kiêm nhiệm: giữ chức danh chính, không kết thúc phân công cũ', async () => {
    const employee = await person('Kiêm');
    const applied = await quickAssignPosition(
      pool,
      tenantId,
      hrUser,
      { employeeId: employee.id, toPositionNodeId: posLead, reason: 'Kiêm nhiệm trưởng nhóm', mode: 'CONCURRENT' },
      { org: core },
    );
    expect(applied.decisionType).toBe('CONCURRENT');
    expect(applied.status).toBe('APPLIED');
    expect(core.commands.at(-1)).toMatchObject({ action: 'ASSIGN', nodeId: posLead, isPrimary: false, endCurrent: false });
  });

  it('bãi nhiệm: chỉ ghi nhận lịch sử, không tạo được dạng có áp dụng, không đổi phân công', async () => {
    const employee = await person('Bãi nhiệm');
    await quickAssignPosition(
      pool, tenantId, hrUser,
      { employeeId: employee.id, toPositionNodeId: posLead, reason: 'Kiêm nhiệm', mode: 'CONCURRENT' },
      { org: core },
    );
    const calls = core.commands.length;
    await expect(
      createDecision(pool, tenantId, hrUser, {
        decisionType: 'REVOKE', employeeId: employee.id, toPositionNodeId: posLead,
        effectiveDate: '2026-05-01', reason: 'Thử không ghi nhận',
      }),
    ).rejects.toThrow(/chỉ ghi nhận/);
    await expect(
      createDecision(pool, tenantId, hrUser, {
        decisionType: 'REVOKE', employeeId: employee.id, effectiveDate: '2026-05-01', reason: 'Thiếu chức danh',
      }, true),
    ).rejects.toThrow(/chức danh kiêm nhiệm/);
    const revoked = await createDecision(pool, tenantId, hrUser, {
      decisionType: 'REVOKE', employeeId: employee.id, toPositionNodeId: posLead,
      effectiveDate: '2026-05-01', reason: 'Bãi nhiệm kiêm nhiệm',
    }, true);
    expect(revoked.status).toBe('RECORDED');
    expect(core.commands.length).toBe(calls);
    const events = await listCareerEvents(pool, tenantId, employee.id);
    expect(events.find((e) => e.id === revoked.id)).toMatchObject({ kind: 'REVOKE', title: 'Bãi nhiệm' });
  });

  it('nhánh kiêm nhiệm nối tiếp: kế toán → kế toán trưởng → bãi nhiệm, tách khỏi nhánh khác', async () => {
    const employee = await person('Chuỗi kiêm nhiệm', false);
    const other = await person('Người khác', false);
    const concurrent = (extra: Record<string, unknown>) =>
      createDecision(
        pool, tenantId, hrUser,
        { decisionType: 'CONCURRENT', employeeId: employee.id, reason: 'Kiêm nhiệm', ...extra } as never,
        true,
      );
    const a = await concurrent({ toPositionNodeId: posStaff, effectiveDate: '2026-01-10' });
    const side = await concurrent({ toPositionNodeId: posLead, effectiveDate: '2026-02-10' }); // nhánh song song
    const b = await concurrent({ toPositionNodeId: posLead, effectiveDate: '2026-03-10', replacesDecisionId: a.id });
    expect((await listOpenConcurrent(pool, tenantId, employee.id)).map((o) => o.decisionId).sort()).toEqual([b.id, side.id].sort());

    // Không nối tiếp hai lần, không nối sang người khác, không nối lùi ngày.
    await expect(concurrent({ toPositionNodeId: posLead, effectiveDate: '2026-04-10', replacesDecisionId: a.id })).rejects.toThrow(/đã có quyết định nối tiếp/);
    await expect(
      createDecision(pool, tenantId, hrUser, { decisionType: 'CONCURRENT', employeeId: other.id, toPositionNodeId: posLead, effectiveDate: '2026-04-10', reason: 'x', replacesDecisionId: b.id } as never, true),
    ).rejects.toThrow(/không hợp lệ/);
    await expect(concurrent({ toPositionNodeId: posLead, effectiveDate: '2026-01-01', replacesDecisionId: b.id })).rejects.toThrow(/trước ngày/);
    await expect(
      createDecision(pool, tenantId, hrUser, { decisionType: 'APPOINT', employeeId: employee.id, toPositionNodeId: posLead, effectiveDate: '2026-04-10', reason: 'x', replacesDecisionId: b.id } as never, true),
    ).rejects.toThrow(/Kiêm nhiệm hoặc Bãi nhiệm/);
    // Không hủy được quyết định đã có người nối tiếp.
    await expect(cancelDecision(pool, tenantId, hrUser, a.id)).rejects.toThrow(/nối tiếp/);

    const revoke = await createDecision(
      pool, tenantId, hrUser,
      { decisionType: 'REVOKE', employeeId: employee.id, effectiveDate: '2026-05-10', reason: 'Bãi nhiệm', replacesDecisionId: b.id } as never,
      true,
    );
    expect(revoke.toPositionName).toBe('Trưởng phòng Kỹ thuật');
    expect((await listOpenConcurrent(pool, tenantId, employee.id)).map((o) => o.decisionId)).toEqual([side.id]);

    const events = (await listCareerEvents(pool, tenantId, employee.id)).filter((e) => e.source === 'DECISION');
    const laneOf = (id: string) => events.find((e) => e.id === id)?.laneId;
    expect(laneOf(a.id)).toBe(a.id);
    expect(laneOf(b.id)).toBe(a.id);
    expect(laneOf(revoke.id)).toBe(a.id);
    expect(laneOf(side.id)).toBe(side.id);
    expect(events.find((e) => e.id === b.id)?.replacesId).toBe(a.id);
  });

  it('Core lỗi thì dừng ở APPLY_PENDING và thử lại chỉ làm tiếp bước còn thiếu', async () => {
    const employee = await person('Dũng');
    const created = await draft(employee.id);
    core.failNext = 'Core tạm thời không phản hồi';
    const before = core.commands.length;
    const pending = await approveDecision(pool, tenantId, approverUser, created.id, { org: core });
    expect(pending.status).toBe('APPLY_PENDING');
    expect(pending.applyError).toBe('Core tạm thời không phản hồi');
    expect(pending.appliedSteps).toEqual({});
    await expect(cancelDecision(pool, tenantId, approverUser, created.id)).resolves.toMatchObject({
      status: 'CANCELLED',
    });
    // Hủy được vì chưa áp dụng bước nào; tạo quyết định mới để thử lại.
    const again = await draft(employee.id);
    core.failNext = 'Core lỗi lần một';
    await approveDecision(pool, tenantId, approverUser, again.id, { org: core });
    const retried = await applyDecision(pool, tenantId, again.id, { org: core });
    expect(retried.status).toBe('APPLIED');
    expect(retried.applyError).toBeNull();
    expect(retried.applyAttempts).toBe(2);
    // 1 lần lỗi ở quyết định bị hủy + 1 lỗi + 1 thành công = 3 lệnh gửi Core
    expect(core.commands.length - before).toBe(3);
  });

  it('áp dụng lại quyết định đã xong không gửi thêm lệnh cho Core', async () => {
    const employee = await person('Giang');
    const created = await draft(employee.id);
    await approveDecision(pool, tenantId, approverUser, created.id, { org: core });
    const calls = core.commands.length;
    const again = await applyDecision(pool, tenantId, created.id, { org: core });
    expect(again.status).toBe('APPLIED');
    expect(core.commands.length).toBe(calls);
  });

  it('không còn gán quản lý hay chuyển cấp dưới trong quyết định', async () => {
    const boss = await person('Sếp');
    const staff = await person('Nhân viên');
    await expect(
      draft(staff.id, { managerMode: 'SET', toManagerEmployeeId: boss.id }),
    ).rejects.toMatchObject({ response: { code: 'HRM_DECISION_MANAGER_REMOVED' } });
    await expect(
      draft(staff.id, { subordinateMode: 'REASSIGN', subordinateTargetEmployeeId: boss.id }),
    ).rejects.toMatchObject({ response: { code: 'HRM_DECISION_MANAGER_REMOVED' } });
    // Loại "Đổi quản lý trực tiếp" không còn được tạo mới.
    await expect(
      draft(staff.id, { decisionType: 'CHANGE_MANAGER', toPositionNodeId: null }),
    ).rejects.toMatchObject({ response: { code: 'HRM_INVALID_INPUT' } });
  });

  it('quyết định cũ còn bước gán quản lý chưa áp dụng bị chặn duyệt và chặn áp dụng', async () => {
    const employee = await person('Cũ');
    const boss = await person('Quản lý cũ');
    const legacy = async (status: string) =>
      (
        await pool.query(
          `INSERT INTO hrm_schema.personnel_decisions
             (tenant_id, decision_no, decision_type, employee_id, effective_date, reason, status, manager_mode, to_manager_employee_id)
           VALUES ($1, $2, 'CHANGE_MANAGER', $3, '2026-01-02', 'Quyết định cũ', $4, 'SET', $5) RETURNING id`,
          [tenantId, `QDNS-LEGACY-${randomUUID().slice(0, 8)}`, employee.id, status, boss.id],
        )
      ).rows[0].id as string;
    const draftId = await legacy('DRAFT');
    await expect(approveDecision(pool, tenantId, approverUser, draftId, { org: core })).rejects.toMatchObject({
      response: { code: 'HRM_DECISION_MANAGER_REMOVED' },
    });
    await pool.query(`UPDATE hrm_schema.personnel_decisions SET status='CANCELLED' WHERE id=$1`, [draftId]);
    const approvedId = await legacy('APPROVED');
    const pending = await applyDecision(pool, tenantId, approvedId, { org: core });
    expect(pending.status).toBe('APPLY_PENDING');
    expect(pending.applyError).toContain('đã được gỡ');
    expect(
      (await pool.query(`SELECT 1 FROM hrm_schema.employee_reporting_lines WHERE employee_id = $1`, [employee.id])).rowCount,
    ).toBe(0);
  });

  it('mỗi nhân viên chỉ có một quyết định chưa hoàn tất', async () => {
    const employee = await person('Hà');
    await draft(employee.id);
    await expect(draft(employee.id)).rejects.toMatchObject({
      response: { code: 'HRM_DECISION_OPEN_EXISTS' },
    });
  });

  it('nhân viên chưa có tài khoản không thể bổ nhiệm vào chức danh Core', async () => {
    const employee = await person('Không tài khoản', false);
    await expect(draft(employee.id)).rejects.toMatchObject({
      response: { code: 'HRM_EMPLOYEE_NO_ACCOUNT' },
    });
    const context = await loadAppointmentContext(pool, tenantId, employee.id);
    expect(context.hasAccount).toBe(false);
  });

  it('miễn nhiệm gửi lệnh END cho Core', async () => {
    const employee = await person('Khánh');
    // Gán chức danh hiện tại như Core đã làm trước đó.
    await pool.query(
      `INSERT INTO core_schema.organization_node_assignments (id, node_id, user_id, is_primary, status, start_date)
       VALUES ($1, $2, $3, true, 'active', '2025-01-01')`,
      [randomUUID(), posStaff, employee.userId],
    );
    const created = await createDecision(pool, tenantId, hrUser, {
      decisionType: 'DISMISS',
      employeeId: employee.id,
      effectiveDate: '2026-01-02',
      reason: 'Miễn nhiệm chức vụ',
    });
    expect(created.fromPositionName).toBe('Nhân viên kỹ thuật');
    const done = await approveDecision(pool, tenantId, approverUser, created.id, { org: core });
    expect(done.status).toBe('APPLIED');
    expect(core.commands.at(-1)).toMatchObject({ action: 'END', nodeId: posStaff });
  });

  it('miễn nhiệm người chưa giữ chức danh bị từ chối', async () => {
    const employee = await person('Lan');
    await expect(
      createDecision(pool, tenantId, hrUser, {
        decisionType: 'DISMISS',
        employeeId: employee.id,
        effectiveDate: '2026-01-02',
        reason: 'Không có chức danh',
      }),
    ).rejects.toThrow(/chưa giữ chức danh/);
  });

  it('quyết định ngày tương lai chờ worker, đến hạn mới áp dụng', async () => {
    const employee = await person('Minh');
    const created = await draft(employee.id, { effectiveDate: '2999-01-01' });
    const approved = await approveDecision(pool, tenantId, approverUser, created.id, { org: core });
    expect(approved.status).toBe('APPROVED');
    const calls = core.commands.length;
    expect((await applyDueDecisions(pool, tenantId, { org: core })).applied).toBe(0);
    expect(core.commands.length).toBe(calls);
    await pool.query(
      `UPDATE hrm_schema.personnel_decisions SET effective_date = '2026-01-02' WHERE id = $1`,
      [created.id],
    );
    const result = await applyDueDecisions(pool, tenantId, { org: core });
    expect(result.applied).toBeGreaterThanOrEqual(1);
    expect(mapDecision(await loadDecision(pool, tenantId, created.id)).status).toBe('APPLIED');
  });

  it('sửa bản nháp kiểm tra phiên bản; từ chối và hủy đóng quyết định', async () => {
    const employee = await person('Nga');
    const created = await draft(employee.id);
    const edited = await updateDraft(pool, tenantId, hrUser, created.id, {
      version: created.version,
      reason: 'Lý do đã chỉnh',
    });
    expect(edited.reason).toBe('Lý do đã chỉnh');
    expect(edited.version).toBe(created.version + 1);
    await expect(
      updateDraft(pool, tenantId, hrUser, created.id, { version: created.version, reason: 'Cũ' }),
    ).rejects.toMatchObject({ response: { code: 'HRM_STALE_VERSION' } });
    const rejected = await rejectDecision(pool, tenantId, approverUser, created.id, 'Chưa đủ căn cứ');
    expect(rejected.status).toBe('REJECTED');
    await expect(
      approveDecision(pool, tenantId, approverUser, created.id, { org: core }),
    ).rejects.toThrow(/trạng thái nháp/);
    // Sau khi bị từ chối, nhân viên lập được quyết định mới.
    const next = await draft(employee.id);
    expect((await cancelDecision(pool, tenantId, hrUser, next.id)).status).toBe('CANCELLED');
  });

  it('tạo quyết định chỉ ghi nhận lịch sử: không áp dụng, không chặn việc gán chức danh nhanh', async () => {
    const employee = await person('Ghi nhận', false);
    const before = core.commands.length;
    const recorded = await createDecision(
      pool,
      tenantId,
      hrUser,
      {
        decisionType: 'PROMOTE',
        employeeId: employee.id,
        toPositionNodeId: posLead,
        effectiveDate: '2026-02-01',
        reason: 'Ghi nhận thăng chức',
      },
      true,
    );
    expect(recorded.status).toBe('RECORDED');
    // Không duyệt/áp dụng được và không gọi Core.
    await expect(
      approveDecision(pool, tenantId, approverUser, recorded.id, { org: core }),
    ).rejects.toThrow(/trạng thái nháp/);
    expect(core.commands.length).toBe(before);
    // Quyết định ghi nhận không chiếm chỗ của luồng có áp dụng.
    const second = await createDecision(
      pool,
      tenantId,
      hrUser,
      {
        decisionType: 'PROMOTE',
        employeeId: employee.id,
        toPositionNodeId: posStaff,
        effectiveDate: '2026-03-01',
        reason: 'Ghi nhận thêm',
      },
      true,
    );
    const events = await listCareerEvents(pool, tenantId, employee.id);
    expect(events.filter((e) => e.source === 'DECISION').map((e) => e.id)).toEqual([second.id, recorded.id]);
    // Hủy bản ghi thì khỏi lịch sử.
    await cancelDecision(pool, tenantId, hrUser, second.id);
    expect((await listCareerEvents(pool, tenantId, employee.id)).map((e) => e.id)).toEqual([recorded.id]);
  });

  it('một nhân viên có 10 lần bổ nhiệm khác nhau: lịch sử công tác hiện đủ, mới nhất lên trước', async () => {
    const employee = await person('Mười quyết định', false);
    const types = ['APPOINT', 'PROMOTE', 'TRANSFER', 'CONCURRENT', 'APPOINT', 'PROMOTE', 'TRANSFER', 'CONCURRENT', 'APPOINT', 'PROMOTE'] as const;
    const created: { id: string; date: string }[] = [];
    for (let i = 0; i < 10; i++) {
      const date = `2025-${String(i + 1).padStart(2, '0')}-15`;
      const d = await createDecision(
        pool,
        tenantId,
        hrUser,
        {
          decisionType: types[i],
          employeeId: employee.id,
          toPositionNodeId: i % 2 === 0 ? posLead : posStaff,
          effectiveDate: date,
          reason: `Lần bổ nhiệm ${i + 1}`,
        },
        true,
      );
      expect(d.status).toBe('RECORDED');
      created.push({ id: d.id, date });
    }
    const events = (await listCareerEvents(pool, tenantId, employee.id)).filter((e) => e.source === 'DECISION');
    expect(events).toHaveLength(10);
    expect(events.map((e) => e.id)).toEqual(created.map((c) => c.id).reverse());
    expect(events.map((e) => e.effectiveDate)).toEqual(created.map((c) => c.date).reverse());
    expect(new Set(events.map((e) => e.reference)).size).toBe(10);
    expect(events[0].note).toBe('Lần bổ nhiệm 10');
  });

  // -------------------------------------------------------------------------
  // Giai đoạn 1: ngày ban hành, hiệu lực đến, ngày áp dụng lương; cách lưu "Áp dụng"
  // -------------------------------------------------------------------------

  const salaryRows = async (employeeId: string) =>
    (
      await pool.query(
        `SELECT base_salary, status, effective_from::text AS effective_from, effective_to::text AS effective_to
           FROM hrm_schema.employee_salary_profiles WHERE employee_id = $1 ORDER BY effective_from, created_at`,
        [employeeId],
      )
    ).rows.map((r) => ({ ...r, base_salary: Number(r.base_salary) }));
  const withSalary = async (employeeId: string, amount = 15_000_000) =>
    pool.query(
      `INSERT INTO hrm_schema.employee_salary_profiles (tenant_id, employee_id, salary_type, base_salary, effective_from, status)
       VALUES ($1, $2, 'NET', $3, '2025-01-01', 'ACTIVE')`,
      [tenantId, employeeId, amount],
    );
  const contractCount = async (employeeId: string) =>
    Number(
      (await pool.query(`SELECT count(*)::int AS n FROM hrm_schema.employment_contracts WHERE employee_id = $1`, [employeeId]))
        .rows[0].n,
    );

  it('áp dụng, hiệu lực tương lai: duyệt xong chưa đổi chức danh hay lương; lịch sử hiện "Chờ hiệu lực" khi xin', async () => {
    const employee = await person('Hẹn ngày');
    await withSalary(employee.id);
    const created = await createDecision(pool, tenantId, hrUser, {
      decisionType: 'PROMOTE',
      employeeId: employee.id,
      toPositionNodeId: posLead,
      effectiveDate: '2999-01-01',
      issueDate: '2026-12-10',
      reason: 'Thăng chức từ năm sau',
      salaryChanged: true,
      toBaseSalary: 30_000_000,
    });
    expect(created).toMatchObject({ status: 'DRAFT', issueDate: '2026-12-10', effectiveTo: null, expired: false });
    // Số quyết định theo năm ban hành, không theo năm hiệu lực.
    expect(created.decisionNo).toMatch(/^QDNS-2026-\d{4}$/);
    const calls = core.commands.length;
    const approved = await approveDecision(pool, tenantId, approverUser, created.id, { org: core });
    expect(approved.status).toBe('APPROVED');
    expect(approved.appliedSteps).toEqual({});
    await applyDueDecisions(pool, tenantId, { org: core });
    await applyDecision(pool, tenantId, created.id, { org: core });
    // Trước ngày hiệu lực: không gửi lệnh nào cho Core, hồ sơ lương giữ nguyên.
    expect(core.commands.length).toBe(calls);
    expect(await salaryRows(employee.id)).toEqual([
      { base_salary: 15_000_000, status: 'ACTIVE', effective_from: '2025-01-01', effective_to: null },
    ]);
    expect((await listCareerEvents(pool, tenantId, employee.id)).some((e) => e.id === created.id)).toBe(false);
    const pending = await listCareerEvents(pool, tenantId, employee.id, { includePending: true });
    expect(pending.find((e) => e.id === created.id)).toMatchObject({
      pending: true,
      status: 'APPROVED',
      issueDate: '2026-12-10',
      positionName: 'Trưởng phòng Kỹ thuật',
    });
    await cancelDecision(pool, tenantId, approverUser, created.id);
  });

  it('áp dụng, giữ lương: đổi chức danh, không đụng hồ sơ lương, không tạo hợp đồng; hết hạn không tự khôi phục', async () => {
    const employee = await person('Giữ lương');
    await withSalary(employee.id);
    const contractsBefore = await contractCount(employee.id);
    const created = await createDecision(pool, tenantId, hrUser, {
      decisionType: 'TRANSFER',
      employeeId: employee.id,
      toPositionNodeId: posStaff,
      effectiveDate: '2026-01-02',
      effectiveTo: '2026-06-30',
      reason: 'Điều chuyển tạm thời',
    });
    const applied = await approveDecision(pool, tenantId, approverUser, created.id, { org: core });
    expect(applied).toMatchObject({ status: 'APPLIED', appliedSteps: { core: true }, salaryChanged: false });
    expect(applied).toMatchObject({ effectiveTo: '2026-06-30', expired: true });
    expect(await salaryRows(employee.id)).toEqual([
      { base_salary: 15_000_000, status: 'ACTIVE', effective_from: '2025-01-01', effective_to: null },
    ]);
    expect(await contractCount(employee.id)).toBe(contractsBefore);
    // Đã quá "hiệu lực đến": worker không gửi lệnh trả chức danh cũ, quyết định vẫn là APPLIED.
    const calls = core.commands.length;
    await applyDueDecisions(pool, tenantId, { org: core });
    expect(core.commands.length).toBe(calls);
    expect(mapDecision(await loadDecision(pool, tenantId, created.id)).status).toBe('APPLIED');
    // Quá trình công tác gồm cả quyết định đã áp dụng (trước đây chỉ có quyết định ghi nhận).
    expect((await listCareerEvents(pool, tenantId, employee.id)).find((e) => e.id === created.id)).toMatchObject({
      status: 'APPLIED',
      expired: true,
      effectiveTo: '2026-06-30',
      pending: false,
    });
  });

  it('đổi lương có ngày áp dụng riêng: hồ sơ lương mới bắt đầu từ ngày đó; mốc lương chỉ trả khi xin', async () => {
    const employee = await person('Lương sau');
    await withSalary(employee.id);
    const created = await createDecision(pool, tenantId, hrUser, {
      decisionType: 'PROMOTE',
      employeeId: employee.id,
      toPositionNodeId: posLead,
      effectiveDate: '2026-01-02',
      reason: 'Thăng chức, lương mới từ tháng sau',
      salaryChanged: true,
      toBaseSalary: 25_000_000,
      salaryEffectiveDate: '2026-02-01',
    });
    expect(created.salaryEffectiveDate).toBe('2026-02-01');
    const applied = await approveDecision(pool, tenantId, approverUser, created.id, { org: core });
    expect(applied).toMatchObject({ status: 'APPLIED', appliedSteps: { core: true, salary: true } });
    // Chức danh đổi từ ngày hiệu lực, lương từ ngày áp dụng lương.
    expect(core.commands.at(-1)).toMatchObject({ decisionId: created.id, effectiveDate: '2026-01-02' });
    expect(await salaryRows(employee.id)).toEqual([
      { base_salary: 15_000_000, status: 'SUPERSEDED', effective_from: '2025-01-01', effective_to: '2026-01-31' },
      { base_salary: 25_000_000, status: 'ACTIVE', effective_from: '2026-02-01', effective_to: null },
    ]);
    await pool.query(
      `INSERT INTO hrm_schema.employee_salary_profiles (tenant_id, employee_id, salary_type, base_salary, effective_from, status)
       VALUES ($1, $2, 'NET', 1, '2026-03-01', 'CANCELLED')`,
      [tenantId, employee.id],
    );
    expect((await listCareerEvents(pool, tenantId, employee.id)).some((e) => e.source === 'SALARY')).toBe(false);
    const salaryEvents = (await listCareerEvents(pool, tenantId, employee.id, { includeSalary: true })).filter(
      (e) => e.source === 'SALARY',
    );
    // Bỏ hồ sơ đã huỷ.
    expect(salaryEvents.map((e) => [e.effectiveDate, e.baseSalary])).toEqual([
      ['2026-02-01', 25_000_000],
      ['2025-01-01', 15_000_000],
    ]);
  });

  it('điều chỉnh lương: không đổi chức danh, duyệt xong sinh mức lương mới nối với quyết định nguồn; không lập kiểu chỉ ghi nhận', async () => {
    const employee = await person('Chỉ đổi lương');
    await withSalary(employee.id);
    const base = { decisionType: 'SALARY_ADJUST', employeeId: employee.id, effectiveDate: '2026-02-01', reason: 'Tăng lương định kỳ', salaryChanged: true, toBaseSalary: 18_000_000 };
    await expect(createDecision(pool, tenantId, hrUser, { ...base, toPositionNodeId: posLead } as never)).rejects.toMatchObject({
      response: { code: 'HRM_INVALID_INPUT' },
    });
    await expect(createDecision(pool, tenantId, hrUser, base as never, true)).rejects.toThrow(/được duyệt/);
    const created = await createDecision(pool, tenantId, hrUser, base as never);
    expect(created).toMatchObject({ decisionType: 'SALARY_ADJUST', toPositionNodeId: null, fromBaseSalary: 15_000_000, toBaseSalary: 18_000_000 });
    const commandsBefore = core.commands.length;
    const applied = await approveDecision(pool, tenantId, approverUser, created.id, { org: core });
    expect(applied).toMatchObject({ status: 'APPLIED', appliedSteps: { salary: true } });
    expect(core.commands.length).toBe(commandsBefore);
    expect(await salaryRows(employee.id)).toEqual([
      { base_salary: 15_000_000, status: 'SUPERSEDED', effective_from: '2025-01-01', effective_to: '2026-01-31' },
      { base_salary: 18_000_000, status: 'ACTIVE', effective_from: '2026-02-01', effective_to: null },
    ]);
    const source = await pool.query(`SELECT source_decision_id FROM hrm_schema.employee_salary_profiles WHERE employee_id = $1 AND status = 'ACTIVE'`, [employee.id]);
    expect(source.rows[0].source_decision_id).toBe(created.id);
  });

  it('mốc ngày sai bị từ chối: hiệu lực đến hoặc ngày áp dụng lương trước ngày hiệu lực', async () => {
    const employee = await person('Sai ngày');
    await expect(
      draft(employee.id, { effectiveDate: '2026-03-01', effectiveTo: '2026-02-28' }),
    ).rejects.toMatchObject({ response: { code: 'HRM_INVALID_INPUT' } });
    await expect(
      draft(employee.id, {
        effectiveDate: '2026-03-01',
        salaryChanged: true,
        toBaseSalary: 1,
        salaryEffectiveDate: '2026-02-01',
      }),
    ).rejects.toMatchObject({ response: { code: 'HRM_INVALID_INPUT' } });
    await expect(draft(employee.id, { issueDate: '2026-13-01' })).rejects.toMatchObject({
      response: { code: 'HRM_INVALID_INPUT' },
    });
  });

  it('ghi nhận (mặc định cũ) lưu được các mốc ngày mới và sửa được', async () => {
    const employee = await person('Ghi nhận ngày', false);
    const recorded = await createDecision(
      pool,
      tenantId,
      hrUser,
      {
        decisionType: 'APPOINT',
        employeeId: employee.id,
        toPositionNodeId: posLead,
        effectiveDate: '2026-04-01',
        issueDate: '2026-03-25',
        effectiveTo: '2026-09-30',
        reason: 'Bổ nhiệm có thời hạn',
      },
      true,
    );
    expect(recorded).toMatchObject({ status: 'RECORDED', issueDate: '2026-03-25', effectiveTo: '2026-09-30' });
    const edited = await updateDraft(pool, tenantId, hrUser, recorded.id, {
      version: recorded.version,
      effectiveTo: null,
    });
    expect(edited).toMatchObject({ issueDate: '2026-03-25', effectiveTo: null, expired: false });
  });

  // ---- Chuẩn 1Office: khen thưởng / kỷ luật nhiều người, tiền vào kỳ lương, chấm dứt HĐLĐ, đổi phụ cấp ----

  const period = async (code: string, from: string, to: string, status = 'OPEN') => {
    const id = randomUUID();
    await pool.query(
      `INSERT INTO hrm_schema.payroll_periods (id, tenant_id, period_code, from_date, to_date, payment_date, status)
       VALUES ($1,$2,$3,$4,$5,$5,$6)`,
      [id, tenantId, code, from, to, status],
    );
    const run = randomUUID();
    await pool.query(
      `INSERT INTO hrm_schema.payroll_runs (id, tenant_id, payroll_period_id, status) VALUES ($1,$2,$3,'CALCULATED')`,
      [run, tenantId, id],
    );
    return { id, run };
  };
  const runStatus = async (run: string) =>
    (await pool.query(`SELECT status FROM hrm_schema.payroll_runs WHERE id = $1`, [run])).rows[0].status as string;
  const rewardOf = (members: { employeeId: string; amount: number | null }[], extra: Record<string, unknown> = {}) =>
    createDecision(pool, tenantId, hrUser, {
      decisionType: 'REWARD',
      employeeId: members[0].employeeId,
      members,
      decisionForm: 'CASH',
      payrollMode: 'PAYROLL',
      effectiveDate: '2026-03-10',
      reason: 'Hoàn thành xuất sắc dự án',
      ...extra,
    } as never);

  it('khen thưởng / kỷ luật nhiều người: cộng dồn vào kỳ lương chứa ngày hiệu lực, hủy là gỡ, kỳ đã chốt thì từ chối', async () => {
    const a = await person('Thưởng A');
    const b = await person('Thưởng B');
    const march = await period('LUONG-2026-03', '2026-03-01', '2026-03-31');

    const first = await rewardOf([
      { employeeId: a.id, amount: 1_000_000 },
      { employeeId: b.id, amount: 500_000 },
    ]);
    expect(first).toMatchObject({ status: 'DRAFT', employeeId: a.id, decisionForm: 'CASH', payrollMode: 'PAYROLL', totalAmount: 1_500_000 });
    expect(first.members?.map((m) => [m.employeeId, m.amount])).toEqual([
      [a.id, 1_000_000],
      [b.id, 500_000],
    ]);
    // Khen thưởng không chặn quyết định khác của cùng người và ngược lại.
    const second = await rewardOf([{ employeeId: a.id, amount: 200_000 }], { effectiveDate: '2026-03-20' });
    const fine = await createDecision(pool, tenantId, hrUser, {
      decisionType: 'DISCIPLINE',
      employeeId: b.id,
      members: [{ employeeId: b.id, amount: 100_000 }],
      decisionForm: 'FINE',
      payrollMode: 'PAYROLL',
      effectiveDate: '2026-03-15',
      reason: 'Làm hỏng thiết bị',
    } as never);

    // Chưa áp dụng thì chưa vào lương.
    expect((await loadDecisionPayrollAmounts(pool, tenantId, '2026-03-01', '2026-03-31', [a.id, b.id])).size).toBe(0);

    const applied = await approveDecision(pool, tenantId, approverUser, first.id, { org: core });
    expect(applied).toMatchObject({ status: 'APPLIED', appliedSteps: { payroll: true } });
    expect(await runStatus(march.run)).toBe('DRAFT');
    await approveDecision(pool, tenantId, approverUser, second.id, { org: core });
    await approveDecision(pool, tenantId, approverUser, fine.id, { org: core });

    let sums = await loadDecisionPayrollAmounts(pool, tenantId, '2026-03-01', '2026-03-31', [a.id, b.id]);
    expect(sums.get(a.id)).toMatchObject({ bonus: 1_200_000, penalty: 0 });
    expect(sums.get(b.id)).toMatchObject({ bonus: 500_000, penalty: 100_000 });
    expect((await loadDecisionPayrollAmounts(pool, tenantId, '2026-04-01', '2026-04-30', [a.id])).size).toBe(0);

    // Danh sách lọc theo người thấy cả quyết định mà người đó không đứng đầu.
    const ofB = await listDecisions(pool, tenantId, { employeeId: b.id });
    expect(ofB.map((d) => d.id)).toEqual(expect.arrayContaining([first.id, fine.id]));
    expect((await listDecisions(pool, tenantId, { employeeIds: [b.id], type: 'REWARD' })).map((d) => d.id)).toContain(first.id);
    const career = await listCareerEvents(pool, tenantId, b.id);
    expect(career.find((e) => e.id === first.id)?.title).toBe('Khen thưởng');

    // Hủy quyết định đã áp dụng: gỡ khỏi kỳ lương, lần tính quay về nháp.
    await pool.query(`UPDATE hrm_schema.payroll_runs SET status='CALCULATED' WHERE id = $1`, [march.run]);
    const cancelled = await cancelDecision(pool, tenantId, hrUser, first.id);
    expect(cancelled.status).toBe('CANCELLED');
    expect(await runStatus(march.run)).toBe('DRAFT');
    sums = await loadDecisionPayrollAmounts(pool, tenantId, '2026-03-01', '2026-03-31', [a.id, b.id]);
    expect(sums.get(a.id)).toMatchObject({ bonus: 200_000 });
    expect(sums.get(b.id)).toMatchObject({ bonus: 0, penalty: 100_000 });

    // Kỳ đã chốt: không hủy được, không áp dụng được quyết định mới vào kỳ đó.
    await pool.query(`UPDATE hrm_schema.payroll_periods SET status='LOCKED' WHERE id = $1`, [march.id]);
    await expect(cancelDecision(pool, tenantId, hrUser, second.id)).rejects.toThrow(/đã chốt/);
    const late = await rewardOf([{ employeeId: a.id, amount: 50_000 }], { effectiveDate: '2026-03-25' });
    const pending = await approveDecision(pool, tenantId, approverUser, late.id, { org: core });
    expect(pending.status).toBe('APPLY_PENDING');
    expect(pending.applyError).toMatch(/đã chốt/);
    expect((await loadDecisionPayrollAmounts(pool, tenantId, '2026-03-01', '2026-03-31', [a.id])).get(a.id)?.bonus).toBe(200_000);
  });

  it('khen thưởng: kiểm tra hợp lệ, vào kỳ lương phải duyệt, đã thanh toán thì không vào lương', async () => {
    const a = await person('Thưởng C');
    await expect(rewardOf([{ employeeId: a.id, amount: 0 }])).rejects.toThrow(/số tiền/);
    await expect(
      createDecision(
        pool,
        tenantId,
        hrUser,
        {
          decisionType: 'REWARD',
          employeeId: a.id,
          members: [{ employeeId: a.id, amount: 100_000 }],
          decisionForm: 'CASH',
          payrollMode: 'PAYROLL',
          effectiveDate: '2026-05-10',
          reason: 'Thưởng',
        } as never,
        true,
      ),
    ).rejects.toThrow(/phải được duyệt/);
    const paid = await createDecision(
      pool,
      tenantId,
      hrUser,
      {
        decisionType: 'REWARD',
        employeeId: a.id,
        members: [{ employeeId: a.id, amount: 100_000 }],
        decisionForm: 'GIFT',
        payrollMode: 'PAID',
        effectiveDate: '2026-05-10',
        reason: 'Quà sinh nhật',
      } as never,
      true,
    );
    expect(paid.status).toBe('RECORDED');
    expect((await loadDecisionPayrollAmounts(pool, tenantId, '2026-05-01', '2026-05-31', [a.id])).size).toBe(0);
    // Người được khen thưởng không tự duyệt.
    const self = await rewardOf([{ employeeId: a.id, amount: 1 }], { effectiveDate: '2026-05-11' });
    await expect(approveDecision(pool, tenantId, a.userId!, self.id, { org: core })).rejects.toThrow(/tự duyệt/);
  });

  it('chấm dứt HĐLĐ: kết thúc mọi chức danh trên Core, hợp đồng đang hiệu lực và chuyển nghỉ việc', async () => {
    const employee = await person('Nghỉ việc');
    await pool.query(
      `INSERT INTO core_schema.organization_node_assignments (id, node_id, user_id, is_primary, status, start_date)
       VALUES ($1, $2, $3, true, 'active', '2025-01-01'), ($4, $5, $3, false, 'active', '2025-06-01')`,
      [randomUUID(), posStaff, employee.userId, randomUUID(), posLead],
    );
    const contract = randomUUID();
    const expired = randomUUID();
    await pool.query(
      `INSERT INTO hrm_schema.employment_contracts (id, tenant_id, employee_id, contract_code, contract_type, effective_from, effective_to, status)
       VALUES ($1,$2,$3,$4,'INDEFINITE','2025-01-01',NULL,'ACTIVE'), ($5,$2,$3,$6,'DEFINITE','2024-01-01','2024-12-31','ACTIVE')`,
      [contract, tenantId, employee.id, `HD-${contract.slice(0, 8)}`, expired, `HD-${expired.slice(0, 8)}`],
    );
    await expect(
      createDecision(
        pool,
        tenantId,
        hrUser,
        { decisionType: 'TERMINATION', employeeId: employee.id, effectiveDate: '2026-01-02', reason: 'Xin nghỉ' } as never,
        true,
      ),
    ).rejects.toThrow(/phải được duyệt/);
    const created = await createDecision(pool, tenantId, hrUser, {
      decisionType: 'TERMINATION',
      employeeId: employee.id,
      decisionForm: 'RESIGNATION',
      effectiveDate: '2026-01-02',
      reason: 'Xin nghỉ việc theo nguyện vọng',
    } as never);
    const before = core.commands.length;
    const applied = await approveDecision(pool, tenantId, approverUser, created.id, { org: core });
    expect(applied).toMatchObject({ status: 'APPLIED', appliedSteps: { core: true, contract: true, employee: true } });
    const commands = core.commands.slice(before);
    expect(commands.map((c) => [c.action, c.nodeId])).toEqual([
      ['END', posStaff],
      ['END', posLead],
    ]);
    const contracts = await pool.query(
      `SELECT id, status, terminated_on::text AS terminated_on, termination_reason FROM hrm_schema.employment_contracts WHERE employee_id = $1`,
      [employee.id],
    );
    const byId = new Map(contracts.rows.map((r) => [r.id, r]));
    expect(byId.get(contract)).toMatchObject({ status: 'TERMINATED', terminated_on: '2026-01-02' });
    expect(byId.get(contract).termination_reason).toContain(created.decisionNo);
    expect(byId.get(expired)).toMatchObject({ status: 'ACTIVE' });
    const profile = await pool.query(
      `SELECT employment_status, inactive_from::text AS inactive_from FROM hrm_schema.employee_profiles WHERE employee_id = $1`,
      [employee.id],
    );
    expect(profile.rows[0]).toEqual({ employment_status: 'RESIGNED', inactive_from: '2026-01-02' });
    const audit = await pool.query(
      `SELECT action FROM hrm_schema.audit_log WHERE entity_id = ANY($1::uuid[]) ORDER BY id`,
      [[employee.id, contract]],
    );
    expect(audit.rows.map((r) => r.action)).toEqual(expect.arrayContaining(['EMPLOYEE_DEACTIVATED', 'CONTRACT_TERMINATED']));
  });

  it('đổi phụ cấp kèm quyết định: phiên bản mới từ ngày áp dụng, giữ lịch sử, xem lại được mức cũ', async () => {
    const employee = await person('Phụ cấp');
    const lunch = randomUUID();
    const phone = randomUUID();
    await pool.query(
      `INSERT INTO hrm_schema.pay_items (id, tenant_id, code, name, category) VALUES ($1,$2,'PC_AN_TRUA','Phụ cấp ăn trưa','ALLOWANCE'),
              ($3,$2,'PC_DIEN_THOAI','Phụ cấp điện thoại','ALLOWANCE')`,
      [lunch, tenantId, phone],
    );
    const first = await createDecision(pool, tenantId, hrUser, {
      decisionType: 'SALARY_ADJUST',
      employeeId: employee.id,
      effectiveDate: '2026-06-01',
      reason: 'Bổ sung phụ cấp',
      allowanceChanges: [
        { payItemId: lunch, amount: 800_000 },
        { payItemId: phone, amount: 300_000 },
      ],
    } as never);
    expect(first.allowanceChanges?.map((c) => [c.payItemName, c.fromAmount, c.toAmount])).toEqual([
      ['Phụ cấp ăn trưa', null, 800_000],
      ['Phụ cấp điện thoại', null, 300_000],
    ]);
    expect((await approveDecision(pool, tenantId, approverUser, first.id, { org: core })).appliedSteps).toEqual({ allowance: true });

    const second = await createDecision(pool, tenantId, hrUser, {
      decisionType: 'SALARY_ADJUST',
      employeeId: employee.id,
      effectiveDate: '2026-07-01',
      reason: 'Tăng ăn trưa, bỏ điện thoại',
      allowanceChanges: [
        { payItemId: lunch, amount: 900_000 },
        { payItemId: phone, amount: null },
      ],
    } as never);
    expect(second.allowanceChanges?.find((c) => c.payItemId === lunch)?.fromAmount).toBe(800_000);
    expect((await approveDecision(pool, tenantId, approverUser, second.id, { org: core })).status).toBe('APPLIED');

    const june = await loadCurrentAllowances(pool, tenantId, employee.id, '2026-06-15', null);
    expect(june.allowances.map((a) => [a.payItemId, a.amount]).sort()).toEqual(
      [
        [lunch, 800_000],
        [phone, 300_000],
      ].sort(),
    );
    const july = await loadCurrentAllowances(pool, tenantId, employee.id, '2026-07-15', null);
    expect(july.allowances.map((a) => [a.payItemId, a.amount])).toEqual([[lunch, 900_000]]);
    expect(july.items.map((i) => i.id)).toEqual(expect.arrayContaining([lunch, phone]));

    // Loại không mang phụ cấp bị từ chối; khoản không phải phụ cấp cũng vậy.
    await expect(
      createDecision(pool, tenantId, hrUser, {
        decisionType: 'CONCURRENT',
        employeeId: employee.id,
        toPositionNodeId: posLead,
        effectiveDate: '2026-08-01',
        reason: 'Kiêm nhiệm',
        allowanceChanges: [{ payItemId: lunch, amount: 1 }],
      } as never),
    ).rejects.toThrow(/không đổi phụ cấp/);
  });
});
