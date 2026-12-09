import { loadEmployeePayrollHistory } from './hrm-employee-payroll-history';

const EMP = '11111111-1111-4111-8111-111111111111';

const total = (period: string, from: string, run: string, status: string) => ({
  period_id: period,
  period_code: `KL-${from.slice(0, 7)}`,
  from_date: from,
  to_date: `${from.slice(0, 8)}28`,
  payment_date: null,
  period_status: status === 'FINALIZED' ? 'LOCKED' : 'OPEN',
  run_id: run,
  run_no: 1,
  run_status: status,
  gross_salary: '15500000',
  total_allowance: '500000',
  total_ot_pay: '0',
  total_statutory_deductions: '1575000',
  personal_income_tax: '200000',
  advance_deductions: '1000000',
  other_deductions: '100000',
  net_salary: '12625000',
  payment_status: 'UNPAID',
  beneficiary_snapshot: { bankAccount: '0123456789' },
});

function db(totals: Record<string, unknown>[], items: Record<string, unknown>[]) {
  return {
    query: jest.fn(async (sql: string) =>
      sql.includes('payroll_employee_totals') ? { rows: totals } : { rows: items },
    ),
  };
}

describe('loadEmployeePayrollHistory', () => {
  it('mỗi tháng một dòng, mới nhất trước; tách thưởng nhập tay, cộng khấu trừ, lấy công hưởng lương, không lộ tài khoản', async () => {
    const fake = db(
      [total('k1', '2026-10-01', 'r1', 'FINALIZED'), total('k2', '2026-11-01', 'r2', 'CALCULATED')],
      [
        { payroll_run_id: 'r2', item_type: 'EARNING', description: 'Lương cơ bản', amount: '15000000', source_type: 'FORMULA', calculation_snapshot: { inputs: { WORKDAY_UNITS: 21.5, STANDARD_WORKDAYS: 22 }, formula: 'BASE' } },
        { payroll_run_id: 'r2', item_type: 'EARNING', description: 'Thưởng doanh số', amount: '500000', source_type: 'MANUAL_ADJUSTMENT', calculation_snapshot: {} },
        { payroll_run_id: 'r2', item_type: 'OTHER_DEDUCTION', description: 'Phạt làm hỏng', amount: '100000', source_type: 'MANUAL_ADJUSTMENT', calculation_snapshot: {} },
      ],
    );
    const months = await loadEmployeePayrollHistory(fake as never, 't', EMP, { finalizedOnly: false });
    expect(months.map((m) => m.periodId)).toEqual(['k2', 'k1']);
    expect(months[0]).toMatchObject({
      runStatus: 'CALCULATED',
      paidWorkdays: 21.5,
      standardWorkdays: 22,
      grossSalary: 15_500_000,
      bonusAmount: 500_000,
      totalDeductions: 2_875_000,
      netSalary: 12_625_000,
    });
    expect(months[0].items).toEqual([
      { itemType: 'EARNING', description: 'Lương cơ bản', amount: 15_000_000, manual: false },
      { itemType: 'EARNING', description: 'Thưởng doanh số', amount: 500_000, manual: true },
      { itemType: 'OTHER_DEDUCTION', description: 'Phạt làm hỏng', amount: 100_000, manual: true },
    ]);
    expect(months[1]).toMatchObject({ paidWorkdays: null, bonusAmount: 0, items: [] });
    expect(JSON.stringify(months)).not.toContain('0123456789');
    expect(JSON.stringify(months)).not.toContain('BASE');
    const [sql, params] = fake.query.mock.calls[0] as unknown as [string, unknown[]];
    expect(sql).not.toContain('beneficiary_snapshot');
    expect(sql).toContain("r.status <> 'CANCELLED'");
    expect(params).toEqual(['t', EMP, false]);
  });

  it('chỉ lần tính đã chốt khi finalizedOnly; không có dữ liệu thì không đọc khoản lương', async () => {
    const fake = db([], []);
    await expect(loadEmployeePayrollHistory(fake as never, 't', EMP, { finalizedOnly: true })).resolves.toEqual([]);
    expect(fake.query).toHaveBeenCalledTimes(1);
    const [sql, params] = fake.query.mock.calls[0] as unknown as [string, unknown[]];
    expect(params[2]).toBe(true);
    expect(sql).toContain("r.status = 'FINALIZED'");
  });
});
