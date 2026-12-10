import { ConflictException } from '@nestjs/common';
import {
  assertMonthInputsEditable,
  monthInputsLockReason,
  payrollMonthStates,
  requireMonth,
  saveVariableInputs,
  variableInputNeeds,
} from './hrm-payroll-variable-inputs';
import type { EmployeePaySegmentValue, PaySegment, ResolvedPayLine } from '../domain/pay-policy';

const E1 = '11111111-1111-4111-8111-111111111111';
const I1 = '22222222-2222-4222-8222-222222222222';

/** DB giả: kỳ lương và lần tính theo tháng. `run_kind` của lần tính quyết định câu hỏi "có lần điều chỉnh mở" (GĐ5). */
function fakeDb(runs: { status: string; run_kind?: string }[], month = '2026-12') {
  const queries: string[] = [];
  const db = {
    query: jest.fn(async (sql: string) => {
      queries.push(sql);
      if (sql.includes("r.run_kind='ADJUSTMENT'"))
        return {
          rows: [{ open: runs.some((r) => r.run_kind === 'ADJUSTMENT' && !['FINALIZED', 'CANCELLED'].includes(r.status)) }],
          rowCount: 1,
        };
      if (sql.includes('FROM hrm_schema.payroll_periods p')) return { rows: [{ id: 'p1', month }], rowCount: 1 };
      if (sql.includes('FROM hrm_schema.payroll_runs'))
        return { rows: runs.map((r, i) => ({ id: `r${i}`, payroll_period_id: 'p1', status: r.status })), rowCount: runs.length };
      if (sql.includes('FROM hrm_schema.pay_items')) return { rows: [{ id: I1 }], rowCount: 1 };
      if (sql.includes('FROM hrm_schema.employee_profiles')) return { rows: [{ employee_id: E1 }], rowCount: 1 };
      if (sql.startsWith('UPDATE hrm_schema.payroll_runs')) return { rows: [], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    }),
  };
  return { db, queries };
}

describe('khoá số nhập theo tháng', () => {
  it('tháng chưa có lần lương chốt: sửa được; lần tính chưa chốt sẽ về DRAFT', async () => {
    const { db, queries } = fakeDb([{ status: 'CALCULATED' }, { status: 'CANCELLED' }]);
    const state = await assertMonthInputsEditable(db, 't', '2026-12');
    expect(state).toMatchObject({ finalizedRegular: false, openAdjustment: false, openRunIds: ['r0'] });
    // Khoá kỳ và lần tính để không chạy đua với bước chốt lương.
    expect(queries.filter((q) => q.includes('FOR UPDATE'))).toHaveLength(2);
  });

  it('tháng đã có lần lương chốt: 409 HRM_PAYROLL_MONTH_FINALIZED, thông báo tiếng Việt', async () => {
    const { db } = fakeDb([{ status: 'FINALIZED' }]);
    await expect(assertMonthInputsEditable(db, 't', '2026-12')).rejects.toBeInstanceOf(ConflictException);
    await expect(assertMonthInputsEditable(db, 't', '2026-12')).rejects.toMatchObject({
      response: { statusCode: 409, code: 'HRM_PAYROLL_MONTH_FINALIZED', message: expect.stringContaining('12/2026 đã chốt lương') },
    });
  });

  it('chỗ mở cho GĐ5: đang có lần điều chỉnh chưa chốt thì sửa được dù đã chốt', () => {
    const base = { month: '2026-12', periodIds: ['p1'], openRunIds: [] };
    expect(monthInputsLockReason({ ...base, finalizedRegular: true, openAdjustment: false })).toContain('đã chốt lương');
    expect(monthInputsLockReason({ ...base, finalizedRegular: true, openAdjustment: true })).toBeNull();
    expect(monthInputsLockReason(undefined)).toBeNull();
  });

  it('tháng đã chốt nhưng kỳ đang có lần điều chỉnh chưa chốt: sửa được, lần điều chỉnh về DRAFT', async () => {
    const runs = [{ status: 'FINALIZED' }, { status: 'CALCULATED', run_kind: 'ADJUSTMENT' }];
    const { db, queries } = fakeDb(runs);
    const state = await assertMonthInputsEditable(db, 't', '2026-12');
    expect(state).toMatchObject({ finalizedRegular: true, openAdjustment: true, openRunIds: ['r1'] });
    // Hỏi theo đúng kỳ của tháng (hasOpenAdjustmentRun với id kỳ).
    const ask = db.query.mock.calls.find(([sql]) => String(sql).includes("r.run_kind='ADJUSTMENT'"));
    expect(ask?.[1]).toEqual(['t', 'p1']);
    expect(queries.some((q) => q.includes("r.run_kind='ADJUSTMENT'"))).toBe(true);
    await expect(
      saveVariableInputs(fakeDb(runs).db as never, 't', 'u1', { month: '2026-12', rows: [{ employeeId: E1, payItemId: I1, value: 90 }] }),
    ).resolves.toMatchObject({ saved: 1, invalidatedRuns: 1 });
  });

  it('lần điều chỉnh đã chốt hoặc đã huỷ không mở khoá tháng', async () => {
    for (const status of ['FINALIZED', 'CANCELLED']) {
      const { db } = fakeDb([{ status: 'FINALIZED' }, { status, run_kind: 'ADJUSTMENT' }]);
      await expect(assertMonthInputsEditable(db, 't', '2026-12')).rejects.toMatchObject({ status: 409 });
    }
  });

  it('tháng chưa chốt không hỏi lần điều chỉnh', async () => {
    const { db, queries } = fakeDb([{ status: 'CALCULATED' }]);
    await payrollMonthStates(db, 't', ['2026-12']);
    expect(queries.some((q) => q.includes("r.run_kind='ADJUSTMENT'"))).toBe(false);
  });

  it('đọc trạng thái nhiều tháng không khoá dòng', async () => {
    const { db, queries } = fakeDb([{ status: 'FINALIZED' }]);
    const states = await payrollMonthStates(db, 't', ['2026-12', '2026-11']);
    expect(states.get('2026-12')?.finalizedRegular).toBe(true);
    expect(states.get('2026-11')?.finalizedRegular).toBe(false);
    expect(queries.some((q) => q.includes('FOR UPDATE'))).toBe(false);
  });
});

describe('saveVariableInputs: kiểm tra dữ liệu gửi lên', () => {
  const save = (body: unknown, runs: { status: string }[] = []) => saveVariableInputs(fakeDb(runs).db as never, 't', 'u1', body);

  it('tháng sai định dạng / không có dòng: 400', async () => {
    await expect(save({ month: '2026-13', rows: [{ employeeId: E1, payItemId: I1, value: 1 }] })).rejects.toMatchObject({
      status: 400,
      response: { code: 'HRM_INVALID_INPUT', message: 'Tháng không hợp lệ (định dạng YYYY-MM)' },
    });
    await expect(save({ month: '2026-12', rows: [] })).rejects.toMatchObject({ status: 400 });
  });

  it('trùng dòng, số quá 4 chữ số thập phân, thiếu số: 400', async () => {
    const row = { employeeId: E1, payItemId: I1, value: 1 };
    await expect(save({ month: '2026-12', rows: [row, row] })).rejects.toMatchObject({
      response: { message: expect.stringContaining('trùng nhân viên và khoản lương') },
    });
    await expect(save({ month: '2026-12', rows: [{ ...row, value: 1.23456 }] })).rejects.toMatchObject({ status: 400 });
    await expect(save({ month: '2026-12', rows: [{ employeeId: E1, payItemId: I1 }] })).rejects.toMatchObject({
      response: { message: expect.stringContaining('gửi null để xoá') },
    });
  });

  it('tháng đã chốt: 409, không ghi', async () => {
    await expect(save({ month: '2026-12', rows: [{ employeeId: E1, payItemId: I1, value: 80 }] }, [{ status: 'FINALIZED' }])).rejects.toMatchObject({
      status: 409,
    });
  });

  it('ghi và đưa lần tính chưa chốt về DRAFT', async () => {
    await expect(save({ month: '2026-12', rows: [{ employeeId: E1, payItemId: I1, value: 80 }] }, [{ status: 'CALCULATED' }])).resolves.toEqual({
      month: '2026-12',
      saved: 1,
      deleted: 0,
      invalidatedRuns: 1,
    });
  });

  it('requireMonth trả khoảng ngày của tháng', () => {
    expect(requireMonth('2026-02')).toEqual({ month: '2026-02', from: '2026-02-01', to: '2026-02-28' });
  });
});

describe('variableInputNeeds: khoản cần nhập theo chính sách', () => {
  const source = {
    scopeType: 'COMPANY' as const,
    scopeLabel: 'Toàn công ty',
    assignmentId: 'a',
    policyId: 'p',
    policyName: 'Chung',
    versionId: 'v',
    versionNo: 1,
  };
  const segment = (lines: ResolvedPayLine[]): PaySegment<EmployeePaySegmentValue> => ({
    from: '2026-12-01',
    to: '2026-12-31',
    value: { lines, excluded: [], conflicts: [], positionId: null, positionName: null, unitId: null, unitName: null },
  });
  const items = [
    { id: 'k', code: 'KPI_BONUS', name: 'Thưởng KPI', category: 'EARNING' as const, taxable: true, insurable: false },
    { id: 'f', code: 'FUEL', name: 'Xăng', category: 'ALLOWANCE' as const, taxable: true, insurable: false },
    { id: 'b', code: 'BASE', name: 'Lương', category: 'EARNING' as const, taxable: true, insurable: false },
  ];

  it('KPI luôn bắt buộc; nhập thực tế theo thông số; khoản khác không cần nhập', () => {
    // Mã KPI_BONUS là tiền tố dành riêng nên bộ dịch từ chối; vẫn quét thẳng dòng để bảng nhập không bị rỗng.
    const needs = variableInputNeeds(
      [
        segment([
          { payItemId: 'k', method: 'KPI', params: { amount: 1 }, source },
          { payItemId: 'f', method: 'ACTUAL_INPUT', params: { required: true }, source },
          { payItemId: 'b', method: 'SALARY_PROFILE', params: { prorate: 'WORKED' }, source },
        ]),
      ],
      items,
    );
    expect(needs).toEqual([
      { payItemId: 'k', kind: 'KPI', required: true },
      { payItemId: 'f', kind: 'ACTUAL', required: true },
    ]);
    const valid = variableInputNeeds(
      [segment([{ payItemId: 'f', method: 'ACTUAL_INPUT', params: { required: false }, source }])],
      items.slice(1),
    );
    expect(valid).toEqual([{ payItemId: 'f', kind: 'ACTUAL', required: false }]);
  });
});
