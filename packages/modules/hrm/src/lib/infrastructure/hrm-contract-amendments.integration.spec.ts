import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createPostgresPool } from '@enterprise-platform/adapter-database';
import type { PoolClient } from 'pg';
import { cancelAmendment, createAmendment, signAmendment, updateAmendmentDraft } from './hrm-contract-amendments';
import { loadCurrentAllowances } from './hrm-current-allowances';
import { hrmTransaction } from './hrm-transaction';

const integration = process.env.HRM_TEST_ADMIN_URL ? describe : describe.skip;
integration('HRM phụ lục hợp đồng PostgreSQL integration', () => {
  const databaseName = 'hrm_test_' + randomUUID().replace(/-/g, '');
  const tenantId = randomUUID();
  const hr = randomUUID();
  const actor = { userId: hr, permissions: ['hrm.contract.manage', 'hrm.salary.manage'] };
  let pool: ReturnType<typeof createPostgresPool>;
  let admin: ReturnType<typeof createPostgresPool>;
  const tx = <T>(fn: (db: PoolClient) => Promise<T>) => hrmTransaction(pool, fn);

  const person = async (name: string, status = 'OFFICIAL') => {
    const id = randomUUID();
    await pool.query(`INSERT INTO core_schema.employees (id, tenant_id, full_name, work_email) VALUES ($1, $2, $3, $4)`, [
      id,
      tenantId,
      name,
      `${id}@test.local`,
    ]);
    await pool.query(
      `INSERT INTO hrm_schema.employee_profiles (employee_id, tenant_id, employee_code, join_date, employment_status)
       VALUES ($1, $2, $3, '2025-01-01', $4)`,
      [id, tenantId, `E-${id.slice(0, 8)}`, status],
    );
    return id;
  };
  const contract = async (employeeId: string, code: string, type: string, from: string, to: string | null) =>
    (
      await pool.query(
        `INSERT INTO hrm_schema.employment_contracts
           (tenant_id, employee_id, contract_code, contract_type, sign_date, effective_from, effective_to, status, base_salary)
         VALUES ($1,$2,$3,$4,$5,$5,$6,'ACTIVE',10000000) RETURNING *`,
        [tenantId, employeeId, code, type, from, to],
      )
    ).rows[0];
  const salary = async (employeeId: string, amount: number, from: string) =>
    pool.query(
      `INSERT INTO hrm_schema.employee_salary_profiles (tenant_id, employee_id, salary_type, base_salary, effective_from, status)
       VALUES ($1, $2, 'GROSS', $3, $4, 'ACTIVE')`,
      [tenantId, employeeId, amount, from],
    );
  /** Đúng câu đọc mức lương của máy tính lương theo kỳ (hrm-payroll-policy-calculation). */
  const payrollBasis = async (employeeId: string, from: string, to: string) =>
    (
      await pool.query(
        `SELECT effective_from::text AS f, effective_to::text AS t, base_salary::float AS amount, source_contract_id
           FROM hrm_schema.employee_salary_profiles
          WHERE tenant_id=$1 AND employee_id=$2 AND status IN ('ACTIVE','SUPERSEDED') AND effective_from<=$4::date
            AND (effective_to IS NULL OR effective_to>=$3::date)
          ORDER BY effective_from, id`,
        [tenantId, employeeId, from, to],
      )
    ).rows;
  const contractRow = async (id: string) =>
    (await pool.query(`SELECT * FROM hrm_schema.employment_contracts WHERE id=$1`, [id])).rows[0];
  const version = (row: { updated_at: Date }) => new Date(row.updated_at).toISOString();

  beforeAll(async () => {
    const url = new URL(process.env.HRM_TEST_ADMIN_URL!);
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Only local disposable PostgreSQL is allowed');
    admin = createPostgresPool(url.toString());
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    url.pathname = '/' + databaseName;
    pool = createPostgresPool(url.toString());
    const migrate = async (path: string) =>
      pool.query(await readFile(resolve(process.cwd(), '../../../migrations/tenant', path), 'utf8'));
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
      // Chạy lại được.
      'hrm/0113-hrm-contract-amendments.sql',
    ])
      await migrate(path);
  }, 60_000);

  afterAll(async () => {
    await pool?.end();
    if (admin) {
      if (!/^hrm_test_[a-f0-9]{32}$/.test(databaseName)) throw new Error('Invalid test database');
      await admin.query(`DROP DATABASE IF EXISTS "${databaseName}"`);
      await admin.end();
    }
  }, 30_000);

  it('phụ lục đổi lương + phụ cấp có hiệu lực từ ngày: máy tính lương lấy đúng theo kỳ; huỷ thì quay về bản trước', async () => {
    const employee = await person('Lan');
    await salary(employee, 10_000_000, '2026-01-01');
    const parent = await contract(employee, 'HD-LAN', 'DEFINITE', '2026-01-01', '2026-12-31');
    const lunch = randomUUID();
    await pool.query(
      `INSERT INTO hrm_schema.pay_items (id, tenant_id, code, name, category) VALUES ($1,$2,'PC_AN','Phụ cấp ăn trưa','ALLOWANCE')`,
      [lunch, tenantId],
    );

    const pl = await tx((db) =>
      createAmendment(db, tenantId, actor, parent.id, {
        effectiveFrom: '2026-03-15',
        kinds: ['SALARY'],
        salary: { baseSalary: 12_000_000, allowances: [{ payItemId: lunch, amount: 800_000 }] },
        reason: 'Tăng lương định kỳ',
      }),
    );
    expect(pl.contract_code).toBe('HD-LAN/PL01');
    expect(pl.status).toBe('ACTIVE');
    expect(pl.contract_type).toBe('AMENDMENT');
    expect(Number(pl.base_salary)).toBe(12_000_000);
    expect(pl.amendment_changes.salary).toEqual({
      fromBaseSalary: 10_000_000,
      baseSalary: 12_000_000,
      allowances: [{ payItemId: lunch, payItemName: 'Phụ cấp ăn trưa', fromAmount: null, toAmount: 800_000 }],
    });

    // Tháng 2 chỉ mức cũ; tháng 3 tách hai đoạn đúng ngày hiệu lực; lịch sử cũ không bị ghi đè.
    expect(await payrollBasis(employee, '2026-02-01', '2026-02-28')).toEqual([
      { f: '2026-01-01', t: '2026-03-14', amount: 10_000_000, source_contract_id: null },
    ]);
    expect(await payrollBasis(employee, '2026-03-01', '2026-03-31')).toEqual([
      { f: '2026-01-01', t: '2026-03-14', amount: 10_000_000, source_contract_id: null },
      { f: '2026-03-15', t: null, amount: 12_000_000, source_contract_id: pl.id },
    ]);
    expect((await loadCurrentAllowances(pool, tenantId, employee, '2026-03-10', null)).allowances).toEqual([]);
    expect(
      (await loadCurrentAllowances(pool, tenantId, employee, '2026-03-20', null)).allowances.map((a) => [a.payItemId, a.amount]),
    ).toEqual([[lunch, 800_000]]);

    const cancelled = await tx((db) =>
      cancelAmendment(db, tenantId, hr, pl.id, { expectedUpdatedAt: version(pl), reason: 'Lập nhầm' }),
    );
    expect(cancelled.status).toBe('CANCELLED');
    expect(cancelled.cancel_reason).toBe('Lập nhầm');
    expect(await payrollBasis(employee, '2026-03-01', '2026-03-31')).toEqual([
      { f: '2026-01-01', t: null, amount: 10_000_000, source_contract_id: null },
    ]);
    expect((await loadCurrentAllowances(pool, tenantId, employee, '2026-03-20', null)).allowances).toEqual([]);
    // Số phụ lục đã huỷ không cấp lại.
    const next = await tx((db) =>
      createAmendment(db, tenantId, actor, parent.id, {
        effectiveFrom: '2026-04-01',
        kinds: ['OTHER'],
        otherTerms: 'Bổ sung điều khoản bảo mật',
        status: 'DRAFT',
      }),
    );
    expect(next.contract_code).toBe('HD-LAN/PL02');
    expect(next.status).toBe('DRAFT');
    const audit = await pool.query(`SELECT action FROM hrm_schema.audit_log WHERE entity_id=$1 ORDER BY id`, [pl.id]);
    expect(audit.rows.map((r) => r.action).sort()).toEqual([
      'CONTRACT_AMENDMENT_CANCELLED',
      'CONTRACT_AMENDMENT_CREATED',
      'CONTRACT_AMENDMENT_SIGNED',
    ]);
  });

  it('gia hạn và đổi loại hợp đồng: nháp → ký cập nhật ngày hết hạn của HĐ gốc; huỷ theo thứ tự trả về như cũ', async () => {
    const employee = await person('Minh', 'PROBATION');
    const parent = await contract(employee, 'HD-MINH', 'PROBATION', '2026-01-01', '2026-02-28');
    const draft = await tx((db) =>
      createAmendment(db, tenantId, actor, parent.id, {
        effectiveFrom: '2026-03-01',
        kinds: ['TERM', 'POSITION'],
        term: { contractType: 'DEFINITE', effectiveTo: '2026-12-31' },
        position: { workplace: 'Nhà máy Bắc Ninh' },
        status: 'DRAFT',
      }),
    );
    expect(draft.status).toBe('DRAFT');
    expect((await contractRow(parent.id)).effective_to).toEqual(expect.anything());
    expect((await pool.query(`SELECT effective_to::text AS t FROM hrm_schema.employment_contracts WHERE id=$1`, [parent.id])).rows[0].t).toBe(
      '2026-02-28',
    );
    // Sửa nháp: đổi ngày hết hạn mới.
    const edited = await tx((db) =>
      updateAmendmentDraft(db, tenantId, actor, draft, { term: { contractType: 'DEFINITE', effectiveTo: '2027-02-28' } }),
    );
    expect(edited.amendment_changes.term).toEqual({
      fromEffectiveTo: '2026-02-28',
      effectiveTo: '2027-02-28',
      fromContractType: 'PROBATION',
      contractType: 'DEFINITE',
    });
    await tx((db) => signAmendment(db, tenantId, hr, edited));
    const after = (
      await pool.query(`SELECT contract_type, effective_to::text AS t FROM hrm_schema.employment_contracts WHERE id=$1`, [parent.id])
    ).rows[0];
    expect(after).toEqual({ contract_type: 'DEFINITE', t: '2027-02-28' });
    const profile = async () =>
      (
        await pool.query(
          `SELECT employment_status, official_date::text AS d FROM hrm_schema.employee_profiles WHERE employee_id=$1`,
          [employee],
        )
      ).rows[0];
    expect(await profile()).toEqual({ employment_status: 'OFFICIAL', d: '2026-03-01' });

    const extend = await tx((db) =>
      createAmendment(db, tenantId, actor, parent.id, {
        effectiveFrom: '2027-03-01',
        kinds: ['TERM'],
        term: { effectiveTo: '2027-12-31' },
      }),
    );
    expect(
      (await pool.query(`SELECT effective_to::text AS t FROM hrm_schema.employment_contracts WHERE id=$1`, [parent.id])).rows[0].t,
    ).toBe('2027-12-31');

    const signedFirst = await contractRow(draft.id);
    await expect(
      tx((db) => cancelAmendment(db, tenantId, hr, draft.id, { expectedUpdatedAt: version(signedFirst), reason: 'Sai' })),
    ).rejects.toMatchObject({ response: { code: 'HRM_AMENDMENT_NOT_LATEST' } });
    await tx((db) => cancelAmendment(db, tenantId, hr, extend.id, { expectedUpdatedAt: version(extend), reason: 'Không gia hạn nữa' }));
    expect(
      (await pool.query(`SELECT effective_to::text AS t FROM hrm_schema.employment_contracts WHERE id=$1`, [parent.id])).rows[0].t,
    ).toBe('2027-02-28');
    await tx((db) => cancelAmendment(db, tenantId, hr, draft.id, { expectedUpdatedAt: version(signedFirst), reason: 'Sai' }));
    expect(
      (await pool.query(`SELECT contract_type, effective_to::text AS t FROM hrm_schema.employment_contracts WHERE id=$1`, [parent.id]))
        .rows[0],
    ).toEqual({ contract_type: 'PROBATION', t: '2026-02-28' });
    expect(await profile()).toEqual({ employment_status: 'PROBATION', d: null });
  });

  it('chặn: kỳ lương đã chốt, thiếu quyền lương, phụ lục ngoài thời hạn; thân request cũ vẫn dùng được', async () => {
    const employee = await person('Hà');
    await salary(employee, 9_000_000, '2026-01-01');
    const parent = await contract(employee, 'HD-HA', 'DEFINITE', '2026-01-01', '2026-12-31');
    const pl = await tx((db) =>
      createAmendment(db, tenantId, actor, parent.id, { effectiveFrom: '2026-05-01', kinds: ['SALARY'], salary: { baseSalary: 9_500_000 } }),
    );
    await pool.query(
      `INSERT INTO hrm_schema.payroll_periods (tenant_id, period_code, from_date, to_date, payment_date, status)
       VALUES ($1, $2, '2026-05-01', '2026-05-31', '2026-06-05', 'LOCKED')`,
      [tenantId, `LOCK-${employee.slice(0, 8)}`],
    );
    await expect(
      tx((db) => cancelAmendment(db, tenantId, hr, pl.id, { expectedUpdatedAt: version(pl), reason: 'Huỷ' })),
    ).rejects.toThrow(/kỳ lương đã chốt/);
    await expect(
      tx((db) =>
        createAmendment(db, tenantId, actor, parent.id, { effectiveFrom: '2026-05-10', kinds: ['SALARY'], salary: { baseSalary: 1 } }),
      ),
    ).rejects.toThrow(/kỳ lương đã chốt/);
    await expect(
      tx((db) =>
        createAmendment(db, tenantId, { userId: hr, permissions: ['hrm.contract.manage'] }, parent.id, {
          effectiveFrom: '2026-07-01',
          kinds: ['SALARY'],
          salary: { baseSalary: 20_000_000 },
        }),
      ),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      tx((db) =>
        createAmendment(db, tenantId, actor, parent.id, { effectiveFrom: '2027-02-01', kinds: ['OTHER'], otherTerms: 'x' }),
      ),
    ).rejects.toThrow(/trong thời hạn hợp đồng/);
    // Thân cũ (ứng dụng di động bản trước): lý do thành điều khoản khác, không đổi lương khi thiếu quyền.
    const legacy = await tx((db) =>
      createAmendment(db, tenantId, { userId: hr, permissions: ['hrm.contract.manage'] }, parent.id, {
        contractCode: 'PL-HA-CU',
        contractType: 'AMENDMENT',
        effectiveFrom: '2026-08-01',
        baseSalary: 30_000_000,
        reason: 'Điều chỉnh nơi làm việc',
      } as never),
    );
    expect(legacy.amendment_changes).toMatchObject({ kinds: ['OTHER'], otherTerms: 'Điều chỉnh nơi làm việc' });
    expect(Number(legacy.base_salary)).toBe(10_000_000);
  });
});
