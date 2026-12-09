import { employedMonths, getEmployeeVariableInputYear } from './hrm-employee-variable-input-year';
import { variableInputNeeds } from './hrm-payroll-variable-inputs.js';

jest.mock('./hrm-pay-policies.js', () => ({
  loadEmployeePayFacts: jest.fn(async () => ({ facts: {}, items: [] })),
}));
jest.mock('../domain/pay-policy.js', () => ({
  ...jest.requireActual('../domain/pay-policy.js'),
  resolveEmployeePaySegments: jest.fn((_facts: unknown, from: string, to: string) => [{ from, to, value: { lines: [] } }]),
}));
jest.mock('./hrm-payroll-variable-inputs.js', () => ({
  ...jest.requireActual('./hrm-payroll-variable-inputs.js'),
  variableInputNeeds: jest.fn(),
}));

const E1 = '11111111-1111-4111-8111-111111111111';
const KPI = '22222222-2222-4222-8222-222222222222';
const BONUS = '33333333-3333-4333-8333-333333333333';

/** DB giả: số đã nhập, hồ sơ nhân viên, khoản lương và kỳ lương (tháng 10 đã chốt). */
function fakeDb() {
  return {
    query: jest.fn(async (sql: string) => {
      if (sql.includes('FROM hrm_schema.payroll_variable_inputs v'))
        return {
          rows: [
            { month: '2026-10', pay_item_id: BONUS, value: '2000000', note: 'Thưởng quý', updated_at: '2026-10-28T00:00:00Z', name: 'Thưởng', category: 'EARNING' },
          ],
          rowCount: 1,
        };
      if (sql.includes('FROM hrm_schema.employee_profiles'))
        return { rows: [{ join_date: '2026-03-15', inactive_from: null }], rowCount: 1 };
      if (sql.includes('FROM hrm_schema.pay_items'))
        return {
          rows: [
            { id: KPI, name: 'Thưởng KPI', category: 'EARNING' },
            { id: BONUS, name: 'Thưởng', category: 'EARNING' },
          ],
          rowCount: 2,
        };
      if (sql.includes('FROM hrm_schema.payroll_periods p')) return { rows: [{ id: 'p10', month: '2026-10' }], rowCount: 1 };
      if (sql.includes('FROM hrm_schema.payroll_runs'))
        return { rows: [{ id: 'r10', payroll_period_id: 'p10', status: 'FINALIZED' }], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    }),
  };
}

describe('Thưởng và phát sinh theo tháng của một nhân viên', () => {
  it('chỉ các tháng còn làm việc', () => {
    expect(employedMonths('2026', '2026-03-15', null)).toEqual([
      '2026-03', '2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12',
    ]);
    expect(employedMonths('2026', null, '2026-03-01')).toEqual(['2026-01', '2026-02']);
    expect(employedMonths('2026', '2027-01-01', null)).toEqual([]);
  });

  it('gộp khoản cần nhập theo chính sách với số đã nhập; tháng đã chốt bị khoá', async () => {
    jest.mocked(variableInputNeeds).mockImplementation(((segments: readonly { from: string }[]) =>
      segments[0].from >= '2026-11-01' ? [{ payItemId: KPI, kind: 'KPI', required: true }] : []) as never);
    const result = await getEmployeeVariableInputYear(fakeDb(), 't', E1, '2026');
    expect(result.items).toEqual([
      { payItemId: KPI, payItemName: 'Thưởng KPI', category: 'EARNING', kind: 'KPI' },
      { payItemId: BONUS, payItemName: 'Thưởng', category: 'EARNING', kind: 'ACTUAL' },
    ]);
    expect(result.months.map((m) => m.month)).toEqual(['2026-10', '2026-11', '2026-12']);
    const october = result.months[0];
    expect(october.locked).toBe(true);
    expect(october.lockReason).toContain('10/2026 đã chốt lương');
    expect(october.cells).toEqual([
      expect.objectContaining({ payItemId: BONUS, applicable: false, kind: 'ACTUAL', value: 2_000_000, note: 'Thưởng quý' }),
    ]);
    expect(result.months[1]).toMatchObject({
      locked: false,
      lockReason: null,
      cells: [{ payItemId: KPI, applicable: true, kind: 'KPI', required: true, value: null }],
    });
  });

  it('năm sai định dạng: 400', async () => {
    await expect(getEmployeeVariableInputYear(fakeDb(), 't', E1, '26')).rejects.toMatchObject({ status: 400 });
  });
});
