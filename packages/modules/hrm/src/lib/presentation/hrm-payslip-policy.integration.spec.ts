import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createPostgresPool } from '@enterprise-platform/adapter-database';
import { expandTenantActions } from '@enterprise-platform/contracts-identity';
import type { Request } from 'express';
import { HrmPayrollController } from './hrm-payroll.controller';
import { HrmPayslipPolicyController } from './hrm-payslip-policy.controller';
import { HrmSalaryProfileController } from './hrm-salary-profile.controller';
import { HrmSalaryController } from './hrm-salary.controller';
import { HrmEmployeeController } from './hrm-employee.controller';
import { HrmContractController } from './hrm-contract.controller';
import { HrmPersonnelDecisionController } from './hrm-personnel-decision.controller';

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

const WORKDAYS = Array.from({ length: 31 }, (_, i) => `2026-07-${String(i + 1).padStart(2, '0')}`)
  .filter((d) => ![0, 6].includes(new Date(`${d}T00:00:00Z`).getUTCDay()))
  .slice(0, 20);

/**
 * Cài đặt phiếu lương (0110) trên PostgreSQL thật: luật chức vụ thấp không xem lương chức vụ cao, quyền xem bảo hiểm,
 * cảnh báo khi chốt, phiếu (số tháng, khoản ẩn), trao đổi với HR kèm thông báo, hạn mở điều chỉnh.
 */
integration('Phiếu lương, chốt lương, quyền xem lương theo chức vụ (PostgreSQL)', () => {
  const databaseName = 'hrm_test_' + randomUUID().replace(/-/g, '');
  const tenantId = randomUUID();
  const [hrUser, userDir, userStaff, userNew] = Array.from({ length: 4 }, () => randomUUID());
  const [empDir, empStaff, empNew] = Array.from({ length: 3 }, () => randomUUID());
  const [posDir, posStaff] = [randomUUID(), randomUUID()];
  const employeeOf: Record<string, string> = { [userDir]: empDir, [userStaff]: empStaff, [userNew]: empNew };
  const req = { headers: {} } as Request;
  let admin: ReturnType<typeof createPostgresPool>;
  let pool: ReturnType<typeof createPostgresPool>;
  let runId: string;
  let payslipStaff: string;

  const ctx = (userId: string, granted: string[]) => {
    const permissions = expandTenantActions(granted);
    const has = (permission: string) =>
      permissions.includes('hrm.manage') || permissions.includes('tenant.manage') || permissions.includes(permission);
    const context = () => ({ pool, tenantId, principal: { userId, permissions } });
    return {
      has: (_c: unknown, permission: string) => has(permission),
      getContext: async (_req: unknown, permission: string) => {
        if (permission !== 'hrm.read' && !has(permission)) throw Object.assign(new Error('forbidden'), { status: 403 });
        return context();
      },
      getRequestContext: async (_req: unknown, employeeId?: string, other?: string) => {
        if (employeeId && other && has(other)) return { ...context(), employeeId };
        return { ...context(), employeeId: employeeOf[userId] };
      },
      resolveEmployee: async () => ({ employeeId: employeeOf[userId], fullName: 'x' }),
    } as any;
  };
  const HR = ['hrm.manage'];
  const policy = (userId = hrUser, granted = HR) => new HrmPayslipPolicyController(ctx(userId, granted));
  const payroll = (userId = hrUser, granted = HR) => new HrmPayrollController(ctx(userId, granted));
  const outbox = async (type: string) =>
    (await pool.query(`SELECT payload FROM integration_schema.outbox_events WHERE event_type=$1 ORDER BY occurred_at`, [type])).rows.map(
      (r) => r.payload.payload,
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

    for (const [user, name] of [
      [hrUser, 'Kế toán lương'],
      [userDir, 'Giám Đốc'],
      [userStaff, 'Nhân Viên'],
      [userNew, 'Người Mới'],
    ] as const)
      await pool.query(`INSERT INTO core_schema.users (id, full_name, email, password_hash) VALUES ($1,$2,$3,'test')`, [
        user,
        name,
        `${user}@example.test`,
      ]);
    for (const [emp, user, name, code, bank] of [
      [empDir, userDir, 'Giám Đốc', 'NV001', true],
      [empStaff, userStaff, 'Nhân Viên', 'NV002', true],
      [empNew, userNew, 'Người Mới', 'NV003', false],
    ] as const) {
      await pool.query(`INSERT INTO core_schema.employees (id, tenant_id, user_id, full_name) VALUES ($1,$2,$3,$4)`, [emp, tenantId, user, name]);
      await pool.query(
        `INSERT INTO hrm_schema.employee_profiles (employee_id, tenant_id, employee_code, join_date, social_insurance_number, bank_account_number, bank_name)
         VALUES ($1,$2,$3,'2026-01-01','BHXH-${code}',$4,$5)`,
        [emp, tenantId, code, bank ? '0123456789' : null, bank ? 'VCB' : null],
      );
      await pool.query(
        `INSERT INTO hrm_schema.employee_salary_profiles (tenant_id,employee_id,salary_type,base_salary,effective_from) VALUES ($1,$2,'GROSS',20000000,'2026-01-01')`,
        [tenantId, emp],
      );
    }
    // Sơ đồ: Giám đốc (thứ tự 1) và Nhân viên (thứ tự 3). Người Mới chưa có chức danh.
    const tree = randomUUID();
    await pool.query(`INSERT INTO core_schema.organization_trees (id, code, name, is_primary) VALUES ($1,'main','Chính',true)`, [tree]);
    for (const [id, name] of [
      [posDir, 'Giám đốc'],
      [posStaff, 'Nhân viên kế toán'],
    ] as const)
      await pool.query(`INSERT INTO core_schema.organization_nodes (id, tree_id, category, code, name) VALUES ($1,$2,'position',$3,$3)`, [
        id,
        tree,
        name,
      ]);
    for (const [node, user, emp] of [
      [posDir, userDir, empDir],
      [posStaff, userStaff, empStaff],
    ] as const)
      await pool.query(
        `INSERT INTO core_schema.organization_node_assignments (id,node_id,user_id,employee_id,is_primary,status) VALUES (gen_random_uuid(),$1,$2,$3,true,'active')`,
        [node, user, emp],
      );

    // Công thức cũ: lương theo công + phụ cấp cố định (để người không có công vẫn có lương).
    const pol = await pool.query(
      `INSERT INTO hrm_schema.policies (tenant_id,code,name,policy_type) VALUES ($1,'PAYROLL','PAYROLL','PAYROLL') RETURNING id`,
      [tenantId],
    );
    await pool.query(
      `INSERT INTO hrm_schema.policy_versions (policy_id,version_no,effective_from,config_json,status) VALUES ($1,1,'2026-01-01',$2,'ACTIVE')`,
      [
        pol.rows[0].id,
        JSON.stringify({
          salaryType: 'GROSS',
          components: [
            { code: 'SALARY', name: 'Lương theo công', type: 'EARNING', formula: 'PRORATED_BASE_PAY' },
            { code: 'AN_CA', name: 'Phụ cấp ăn ca', type: 'ALLOWANCE', formula: '500000' },
            { code: 'NET', name: 'Thực lĩnh', type: 'NET_PAY', formula: 'SALARY + AN_CA + MANUAL_EARNINGS - MANUAL_DEDUCTIONS' },
          ],
        }),
      ],
    );
    const ts = (
      await pool.query(
        `INSERT INTO hrm_schema.timesheet_periods (tenant_id,period_code,from_date,to_date,status,calculated_at,locked_at) VALUES ($1,'KC-2026-07','2026-07-01','2026-07-31','LOCKED',now(),now()) RETURNING id`,
        [tenantId],
      )
    ).rows[0].id;
    // Người Mới có trong bảng công nhưng không có công nào (vắng cả kỳ).
    for (const emp of [empDir, empStaff, empNew])
      for (const day of WORKDAYS) {
        const worked = emp === empNew ? 0 : 480;
        await pool.query(
          `INSERT INTO hrm_schema.timesheets (tenant_id,period_id,employee_id,work_date,scheduled_minutes,worked_minutes,paid_minutes,workday_units,status) VALUES ($1,$2,$3,$4,480,$5,$5,$6,$7)`,
          [tenantId, ts, emp, day, worked, worked ? 1 : 0, worked ? 'NORMAL' : 'ABSENT'],
        );
      }
    await pool.query(
      `INSERT INTO hrm_schema.payroll_sod_settings (tenant_id,separate_calc_finalize,separate_finalize_publish,require_review,separate_calc_approve) VALUES ($1,false,false,false,false)`,
      [tenantId],
    );
    const periodId = (
      await payroll().createPeriod(req, {
        periodCode: 'PAY-2026-07',
        fromDate: '2026-07-01',
        toDate: '2026-07-31',
        timesheetPeriodId: ts,
        paymentDate: '2026-08-05',
      })
    ).data.id;
    runId = (await payroll().createRun(req, periodId)).data.id;
    await payroll().calculateRun(req, runId);
  }, 180_000);

  afterAll(async () => {
    await pool?.end();
    if (admin) {
      if (!/^hrm_test_[a-f0-9]{32}$/.test(databaseName)) throw new Error('Invalid test database');
      await admin.query(`DROP DATABASE IF EXISTS "${databaseName}"`);
      await admin.end();
    }
  }, 60_000);

  it('cài đặt: mặc định khi chưa lưu, lưu được và ghi nhật ký; giá trị sai thì 400', async () => {
    const before = (await policy().getSettings(req)).data;
    expect(before).toMatchObject({ salaryRankRestrict: false, payslipFeedbackDays: 7, enforced: true });
    await expect(policy().putSettings(req, { reopenWindowDays: -2 })).rejects.toMatchObject({ status: 400 });
    await expect(policy(userStaff, ['hrm.payroll.read']).putSettings(req, {})).rejects.toMatchObject({ status: 403 });
    const saved = (await policy().putSettings(req, { ...before, payslipHiddenItemCodes: ['AN_CA'] })).data;
    expect(saved.payslipHiddenItemCodes).toEqual(['AN_CA']);
    const audit = await pool.query(`SELECT 1 FROM hrm_schema.audit_log WHERE action='PAYSLIP_POLICY_CONFIGURED'`);
    expect(audit.rowCount).toBe(1);
  });

  it('cảnh báo trước khi chốt: thiếu tài khoản và có lương không có công; không chặn chốt', async () => {
    const warnings = (await policy().finalizeWarnings(req, runId)).data;
    expect(warnings.map((w) => w.code)).toEqual(['MISSING_BANK', 'PAY_WITHOUT_WORK']);
    expect(warnings[0].employees.map((e) => e.employeeId)).toEqual([empNew]);
    expect(warnings[1].employees[0]).toMatchObject({ employeeId: empNew, fullName: 'Người Mới' });
    // Tắt một quy tắc thì không cảnh báo quy tắc đó.
    const current = (await policy().getSettings(req)).data;
    await policy().putSettings(req, { ...current, finalizeWarnings: { ...current.finalizeWarnings, missingBank: false } });
    expect((await policy().finalizeWarnings(req, runId)).data.map((w) => w.code)).toEqual(['PAY_WITHOUT_WORK']);
    const finalized = (await payroll().finalizeRun(req, runId)).data;
    expect(finalized.status).toBe('FINALIZED');
    await payroll().generatePayslips(req, runId);
    payslipStaff = (await pool.query(`SELECT id FROM hrm_schema.payslips WHERE employee_id=$1`, [empStaff])).rows[0].id;
  });

  it('phiếu của nhân viên: khoản ẩn không hiện nhưng thực lĩnh giữ nguyên; kèm trạng thái trao đổi', async () => {
    const [slip] = (await payroll(userStaff, ['hrm.self.payslip']).myPayslips(req)).data;
    expect(slip.id).toBe(payslipStaff);
    expect(slip.lines!.map((l) => l.name)).toEqual(['Lương theo công']);
    expect(JSON.stringify(slip.snapshotJson)).not.toContain('AN_CA');
    expect(Number((slip.snapshotJson as any).total.net_salary)).toBe(20_500_000);
    expect(slip.feedback).toMatchObject({ status: null, count: 0, canSend: true });
  });

  it('trao đổi: nhân viên gửi, HR thấy trong danh sách chờ và trả lời; hai bên nhận thông báo', async () => {
    const staff = policy(userStaff, ['hrm.self.payslip']);
    await expect(staff.mySend(req, payslipStaff, { message: '  ' })).rejects.toMatchObject({ status: 400 });
    const sent = (await staff.mySend(req, payslipStaff, { message: 'Tháng 7 em có 2 ngày làm thêm chưa thấy tính.' })).data;
    expect(sent).toMatchObject({ status: 'OPEN', count: 1, canSend: true });
    // Người khác không xem được trao đổi trên phiếu này.
    await expect(policy(userNew, ['hrm.self.payslip']).myThread(req, payslipStaff)).rejects.toMatchObject({ status: 404 });
    await expect(policy(userNew, ['hrm.self.payslip']).mySend(req, payslipStaff, { message: 'x' })).rejects.toMatchObject({ status: 404 });

    const [sentEvent] = await outbox('hrm.payslip.feedback.sent');
    expect(sentEvent).toMatchObject({
      payslipId: payslipStaff,
      periodLabel: 'PAY-2026-07',
      notifyPermissions: ['hrm.payroll.payslip.reply'],
      actorUserId: userStaff,
    });
    expect(sentEvent.summary).toContain('làm thêm');

    const replier = policy(hrUser, ['hrm.payroll.payslip.reply']);
    const open = (await replier.list(req, 'OPEN')).data;
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ payslipId: payslipStaff, fullName: 'Nhân Viên', status: 'OPEN', lastSide: 'EMPLOYEE' });
    const replied = (await replier.hrReply(req, payslipStaff, { message: 'Đã kiểm tra, sẽ bổ sung ở lần điều chỉnh.' })).data;
    expect(replied).toMatchObject({ status: 'ANSWERED', count: 2 });
    expect(replied.messages.map((m) => m.side)).toEqual(['EMPLOYEE', 'HR']);
    expect((await replier.list(req, 'OPEN')).data).toHaveLength(0);
    const [repliedEvent] = await outbox('hrm.payslip.feedback.replied');
    expect(repliedEvent).toMatchObject({ userId: userStaff, payslipId: payslipStaff, actorUserId: hrUser });
    // Không có quyền trả lời: không xem danh sách.
    await expect(policy(userNew, ['hrm.self.payslip']).list(req)).rejects.toMatchObject({ status: 403 });
    // HR không mở được trao đổi mới trên phiếu chưa có trao đổi.
    const other = (await pool.query(`SELECT id FROM hrm_schema.payslips WHERE employee_id=$1`, [empNew])).rows[0].id;
    await expect(replier.hrReply(req, other, { message: 'x' })).rejects.toMatchObject({ response: { code: 'HRM_PAYSLIP_FEEDBACK_EMPTY' } });
  });

  it('quá hạn trao đổi hoặc tắt trao đổi: nhân viên không gửi được nữa', async () => {
    await pool.query(`UPDATE hrm_schema.payslips SET published_at=now()-interval '8 days' WHERE id=$1`, [payslipStaff]);
    const staff = policy(userStaff, ['hrm.self.payslip']);
    expect((await staff.myThread(req, payslipStaff)).data.canSend).toBe(false);
    await expect(staff.mySend(req, payslipStaff, { message: 'Còn thắc mắc' })).rejects.toMatchObject({
      response: { code: 'HRM_PAYSLIP_FEEDBACK_CLOSED' },
    });
    const current = (await policy().getSettings(req)).data;
    await policy().putSettings(req, { ...current, payslipFeedbackDays: null });
    expect((await staff.myThread(req, payslipStaff)).data.canSend).toBe(true);
    await policy().putSettings(req, { ...current, payslipFeedbackDays: 0 });
    const [slip] = (await payroll(userStaff, ['hrm.self.payslip']).myPayslips(req)).data;
    expect(slip.feedback).toMatchObject({ canSend: false, deadline: null, count: 2, status: 'ANSWERED' });
  });

  it('chỉ xem N tháng gần nhất', async () => {
    // Thêm một phiếu cũ (tháng 6) cho Nhân Viên.
    const oldPeriod = (
      await pool.query(
        `INSERT INTO hrm_schema.payroll_periods (tenant_id,period_code,from_date,to_date,payment_date,status) VALUES ($1,'PAY-2026-06','2026-06-01','2026-06-30','2026-07-05','LOCKED') RETURNING id`,
        [tenantId],
      )
    ).rows[0].id;
    const oldRun = (
      await pool.query(
        `INSERT INTO hrm_schema.payroll_runs (tenant_id,payroll_period_id,run_no,status) VALUES ($1,$2,1,'FINALIZED') RETURNING id`,
        [tenantId, oldPeriod],
      )
    ).rows[0].id;
    await pool.query(
      `INSERT INTO hrm_schema.payslips (tenant_id,payroll_run_id,employee_id,payslip_no,status,published_at,issued_at) VALUES ($1,$2,$3,'PS-OLD','PUBLISHED',now()-interval '40 days',now()-interval '40 days')`,
      [tenantId, oldRun, empStaff],
    );
    const mine = () => payroll(userStaff, ['hrm.self.payslip']).myPayslips(req).then((r) => r.data.map((p) => p.payslipNo));
    expect(await mine()).toHaveLength(2);
    const current = (await policy().getSettings(req)).data;
    await policy().putSettings(req, { ...current, payslipHistoryMonths: 1 });
    expect(await mine()).toEqual([expect.not.stringMatching('PS-OLD')]);
    await policy().putSettings(req, { ...current, payslipHistoryMonths: null });
  });

  it('hạn mở điều chỉnh sau chốt', async () => {
    const current = (await policy().getSettings(req)).data;
    await policy().putSettings(req, { ...current, reopenWindowDays: 3 });
    await pool.query(`UPDATE hrm_schema.payroll_runs SET finalized_at=now()-interval '4 days' WHERE id=$1`, [runId]);
    await expect(payroll().openAdjustmentRun(req, runId, { reason: 'Bổ sung làm thêm' })).rejects.toMatchObject({
      response: { code: 'HRM_PAYROLL_REOPEN_EXPIRED' },
    });
    await policy().putSettings(req, { ...current, reopenWindowDays: 5 });
    const adjustment = (await payroll().openAdjustmentRun(req, runId, { reason: 'Bổ sung làm thêm' })).data;
    expect(adjustment.runKind).toBe('ADJUSTMENT');
  });

  it('thứ tự chức vụ: lưu, xoá, chặn giá trị sai', async () => {
    await expect(policy().saveRanks(req, { items: [{ positionId: posDir, rankOrder: 0 }] })).rejects.toMatchObject({ status: 400 });
    const ranks = (
      await policy().saveRanks(req, {
        items: [
          { positionId: posDir, rankOrder: 1 },
          { positionId: posStaff, rankOrder: 3 },
        ],
      })
    ).data;
    expect(ranks.map((r) => [r.positionName, r.rankOrder, r.holderCount])).toEqual([
      ['Giám đốc', 1, 1],
      ['Nhân viên kế toán', 3, 1],
    ]);
    expect((await pool.query(`SELECT 1 FROM hrm_schema.audit_log WHERE action='POSITION_RANKS_UPDATED'`)).rowCount).toBe(1);
  });

  it('chức vụ thấp không xem, không sửa lương chức vụ cao; tắt luật hoặc được miễn thì xem được', async () => {
    const reader = ['hrm.salary.read', 'hrm.salary.manage', 'hrm.employee.read', 'hrm.payroll.read'];
    const staffSalary = () => new HrmSalaryProfileController(ctx(userStaff, reader));
    const staffProfiles = () => new HrmSalaryController(ctx(userStaff, reader), undefined as never, undefined as never);
    const idsOf = async () => (await staffSalary().table(req)).data.map((r) => r.employeeId).sort();

    // Luật tắt: thấy cả ba.
    expect(await idsOf()).toEqual([empDir, empStaff, empNew].sort());
    const current = (await policy().getSettings(req)).data;
    await policy().putSettings(req, { ...current, salaryRankRestrict: true });

    // Bật: Nhân viên (3) không thấy Giám đốc (1); vẫn thấy mình và người chưa có thứ tự.
    expect(await idsOf()).toEqual([empStaff, empNew].sort());
    const overview = (await staffSalary().overview(req)).data.map((r) => r.employeeId);
    expect(overview).not.toContain(empDir);
    await expect(staffProfiles().listEmployeeSalaryProfiles(req, empDir)).rejects.toMatchObject({
      response: { code: 'HRM_SALARY_RANK_DENIED' },
    });
    await expect(
      staffProfiles().createEmployeeSalaryProfile(req, empDir, {
        baseSalary: 1,
        effectiveFrom: '2026-12-01',
        changeReason: 'thử',
      } as never),
    ).rejects.toMatchObject({ response: { code: 'HRM_SALARY_RANK_DENIED' } });
    await expect(staffSalary().payrollHistory(req, empDir)).rejects.toMatchObject({ response: { code: 'HRM_SALARY_RANK_DENIED' } });
    const allowances = (
      await staffSalary().saveAllowances(req, {
        effectiveFrom: '2026-12-01',
        changes: [{ employeeId: empDir, payItemId: randomUUID(), amount: 1 }],
      } as never)
    ).data;
    expect(allowances[0]).toMatchObject({ employeeId: empDir, status: 'FAILED' });
    // Hồ sơ: lương trên hợp đồng bị che với người chức vụ thấp, chính chủ vẫn thấy.
    await pool.query(
      `INSERT INTO hrm_schema.employment_contracts (tenant_id,employee_id,contract_code,contract_type,effective_from,status,base_salary)
       VALUES ($1,$2,'HD-GD','INDEFINITE','2026-01-01','ACTIVE',50000000),($1,$3,'HD-NV','INDEFINITE','2026-01-01','ACTIVE',20000000)`,
      [tenantId, empDir, empStaff],
    );
    const employees = new HrmEmployeeController(ctx(userStaff, reader) as never);
    expect((await employees.getEmployeeContracts(req, empDir)).data[0].baseSalary).toBeNull();
    expect((await employees.getEmployeeContracts(req, empStaff)).data[0].baseSalary).toBe(20_000_000);
    expect((await employees.getEmployeeProfile(req, empDir)).data.contracts?.[0].baseSalary).toBeNull();
    // Giám đốc vẫn xem được lương nhân viên.
    const dir = new HrmSalaryProfileController(ctx(userDir, reader));
    expect((await dir.table(req)).data.map((r) => r.employeeId).sort()).toEqual([empDir, empStaff, empNew].sort());
    // Người được miễn xem được cả Giám đốc.
    await policy().putSettings(req, { ...current, salaryRankRestrict: true, salaryRankExemptUserIds: [userStaff] });
    expect(await idsOf()).toEqual([empDir, empStaff, empNew].sort());
    await policy().putSettings(req, { ...current, salaryRankRestrict: false });
  });

  it('hợp đồng, quyết định nhân sự: chức vụ thấp bị che tiền của chức vụ cao (không chặn cả bản ghi), không đặt được tiền', async () => {
    const current = (await policy().getSettings(req)).data;
    await policy().putSettings(req, { ...current, salaryRankRestrict: true, salaryRankExemptUserIds: [] });
    const reader = [
      'hrm.salary.read',
      'hrm.salary.manage',
      'hrm.employee.read',
      'hrm.employee.manage',
      'hrm.contract.manage',
      'hrm.appointment.read',
      'hrm.appointment.manage',
      'hrm.appointment.approve',
    ];
    const staffEmployees = new HrmEmployeeController(ctx(userStaff, reader) as never);
    const staffContracts = new HrmContractController(ctx(userStaff, reader));
    const hrContracts = new HrmContractController(ctx(hrUser, HR));
    const salaryOf = async (id: string) =>
      (await pool.query(`SELECT base_salary FROM hrm_schema.employment_contracts WHERE id=$1`, [id])).rows[0].base_salary;

    // Hợp đồng nháp của Giám đốc do Nhân viên lập: không đặt được mức lương, kết quả che mức lương.
    const draft = (
      await staffEmployees.createEmployeeContract(req, empDir, {
        contractCode: 'HD-GD-PL',
        contractType: 'DEFINITE',
        effectiveFrom: '2027-01-01',
        effectiveTo: '2027-12-31',
        status: 'DRAFT',
        baseSalary: 60_000_000,
      })
    ).data;
    expect(draft.baseSalary).toBeNull();
    expect(await salaryOf(draft.id)).toBeNull();
    // HR (được miễn) đặt mức lương; Nhân viên sửa ghi chú: mức lương giữ nguyên, kết quả vẫn che.
    const priced = (await hrContracts.update(req, draft.id, { baseSalary: 60_000_000, expectedUpdatedAt: draft.updatedAt })).data;
    expect(priced.baseSalary).toBe(60_000_000);
    const noted = (await staffContracts.update(req, draft.id, { note: 'Sửa ghi chú', baseSalary: 1, expectedUpdatedAt: priced.updatedAt })).data;
    expect(noted).toMatchObject({ note: 'Sửa ghi chú', baseSalary: null });
    expect(Number(await salaryOf(draft.id))).toBe(60_000_000);
    // Danh sách hợp đồng của Giám đốc: vẫn thấy cả hai bản ghi, không thấy tiền.
    const dirContracts = (await staffEmployees.getEmployeeContracts(req, empDir)).data;
    expect(dirContracts.map((c) => c.contractCode).sort()).toEqual(['HD-GD', 'HD-GD-PL']);
    expect(dirContracts.every((c) => c.baseSalary === null)).toBe(true);
    // Phụ lục của Giám đốc: giữ mức lương hợp đồng gốc, kết quả che.
    const parent = dirContracts.find((c) => c.contractCode === 'HD-GD')!;
    const amendment = (
      await staffContracts.amend(req, parent.id, {
        contractCode: 'PL-GD-01',
        contractType: 'DEFINITE',
        effectiveFrom: '2026-06-01',
        status: 'DRAFT',
        baseSalary: 99,
        reason: 'Đổi địa điểm làm việc',
        expectedUpdatedAt: parent.updatedAt,
      })
    ).data;
    expect(amendment.baseSalary).toBeNull();
    expect(Number(await salaryOf(amendment.id))).toBe(50_000_000);
    // Hợp đồng của chính mình (chức vụ thấp hơn không bị che): vẫn đặt được và thấy mức lương.
    const own = (
      await staffEmployees.createEmployeeContract(req, empStaff, {
        contractCode: 'HD-NV-PL',
        contractType: 'DEFINITE',
        effectiveFrom: '2027-01-01',
        status: 'DRAFT',
        baseSalary: 21_000_000,
      })
    ).data;
    expect(own.baseSalary).toBe(21_000_000);

    // Quyết định: HR lập điều chỉnh lương cho Giám đốc và khen thưởng hai người.
    const hrDecisions = new HrmPersonnelDecisionController(ctx(hrUser, HR));
    const staffDecisions = new HrmPersonnelDecisionController(ctx(userStaff, reader));
    const raise = (
      await hrDecisions.create(req, {
        decisionType: 'SALARY_ADJUST',
        employeeId: empDir,
        effectiveDate: '2027-02-01',
        reason: 'Tăng lương',
        salaryChanged: true,
        toBaseSalary: 55_000_000,
        mode: 'APPLY',
      } as never)
    ).data;
    expect(raise.toBaseSalary).toBe(55_000_000);
    const reward = (
      await hrDecisions.create(req, {
        decisionType: 'REWARD',
        employeeId: empDir,
        members: [
          { employeeId: empDir, amount: 3_000_000 },
          { employeeId: empStaff, amount: 1_000_000 },
        ],
        decisionForm: 'CASH',
        payrollMode: 'PAID',
        effectiveDate: '2027-02-10',
        reason: 'Hoàn thành dự án',
        mode: 'APPLY',
      } as never)
    ).data;
    // Danh sách và chi tiết: thấy đủ quyết định, tiền của Giám đốc bị che, tiền của mình vẫn thấy.
    const listed = (await staffDecisions.list(req)).data;
    const listedRaise = listed.find((d) => d.id === raise.id)!;
    expect(listedRaise).toMatchObject({ employeeId: empDir, toBaseSalary: null, fromBaseSalary: null });
    const listedReward = listed.find((d) => d.id === reward.id)!;
    expect(listedReward.totalAmount).toBeNull();
    expect(listedReward.members?.map((m) => [m.employeeId, m.amount])).toEqual([
      [empDir, null],
      [empStaff, 1_000_000],
    ]);
    expect((await staffDecisions.get(req, raise.id)).data.toBaseSalary).toBeNull();
    expect((await hrDecisions.get(req, raise.id)).data.toBaseSalary).toBe(55_000_000);
    // Hiện trạng lương khi lập quyết định cho Giám đốc: không có lương.
    expect((await staffDecisions.appointmentContext(req, empDir)).data.salary).toBeNull();
    // Không lập được quyết định có tiền cho người chức vụ cao hơn; không có tiền thì vẫn lập được.
    await expect(
      staffDecisions.create(req, {
        decisionType: 'SALARY_ADJUST',
        employeeId: empDir,
        effectiveDate: '2027-03-01',
        reason: 'Thử',
        salaryChanged: true,
        toBaseSalary: 1,
        mode: 'APPLY',
      } as never),
    ).rejects.toMatchObject({ response: { code: 'HRM_SALARY_RANK_DENIED' } });
    // Sửa bản nháp có người chức vụ cao: phần tiền đã lưu giữ nguyên, phần khác sửa được.
    const edited = (await staffDecisions.update(req, raise.id, { reason: 'Tăng lương định kỳ', toBaseSalary: 1, version: (raise as { version?: number }).version } as never)).data;
    expect(edited).toMatchObject({ reason: 'Tăng lương định kỳ', toBaseSalary: null });
    expect((await hrDecisions.get(req, raise.id)).data.toBaseSalary).toBe(55_000_000);

    // Tắt luật: thấy lại tiền.
    await policy().putSettings(req, { ...current, salaryRankRestrict: false });
    expect((await staffDecisions.get(req, raise.id)).data.toBaseSalary).toBe(55_000_000);
    expect((await staffEmployees.getEmployeeContracts(req, empDir)).data.find((c) => c.id === draft.id)?.baseSalary).toBe(60_000_000);
  });

  it('thông tin bảo hiểm cần quyền riêng: cơ sở đóng bảo hiểm và số sổ BHXH', async () => {
    const salaryOnly = new HrmSalaryProfileController(ctx(userDir, ['hrm.salary.read']));
    const rows = (await salaryOnly.table(req)).data;
    expect(rows.every((r) => r.insuranceBase === null)).toBe(true);
    const withInsurance = new HrmSalaryProfileController(ctx(userDir, ['hrm.salary.read', 'hrm.insurance.read']));
    expect((await withInsurance.table(req)).data).toHaveLength(3);

    const employees = (granted: string[]) =>
      new HrmEmployeeController(ctx(userDir, granted) as never);
    const plain = (await employees(['hrm.employee.read']).getEmployeeProfile(req, empStaff)).data;
    expect(plain.socialInsuranceNumber).toBeNull();
    const insured = (await employees(['hrm.employee.read', 'hrm.insurance.read']).getEmployeeProfile(req, empStaff)).data;
    expect(insured.socialInsuranceNumber).toBe('BHXH-NV002');
    expect(insured.identityCardNumber ?? null).toBeNull();
  });
});
