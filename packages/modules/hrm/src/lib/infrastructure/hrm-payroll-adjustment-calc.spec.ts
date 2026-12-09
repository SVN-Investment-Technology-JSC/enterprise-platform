import { BadRequestException } from '@nestjs/common';
import { calculatePayroll } from './hrm-payroll-calculation';
import { calculatePolicyEmployee, type PolicyPayrollContext } from './hrm-payroll-policy-calculation';

/**
 * Lần điều chỉnh sau chốt ở chế độ chính sách lương: cùng quy tắc với đường công thức cũ (đọc tạm ứng / thu hồi phép đã
 * trừ ở bản chốt), và bước tính bị chặn khi bảng lương đang chờ duyệt / đã duyệt ở cả hai đường.
 */

type Call = { sql: string; params: unknown[] };

function recordingDb(handler: (sql: string) => { rows: Record<string, unknown>[]; rowCount?: number } | undefined) {
  const calls: Call[] = [];
  const db = {
    query: jest.fn(async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });
      const result = handler(sql) ?? { rows: [] };
      return { rowCount: result.rows.length, ...result };
    }),
  };
  return { db, calls };
}

const ctx: PolicyPayrollContext = {
  tenantId: 't',
  from: '2026-12-01',
  to: '2026-12-31',
  month: '2026-12',
  periodStandardMinutes: 0,
  standardSetting: { mode: 'DYNAMIC', workdays: null, minutes: null },
  facts: new Map(),
  variableInputs: new Map(),
};

/** Dừng ngay sau khi đọc lịch thu hồi (thiếu mức công tác phí) để chỉ kiểm câu truy vấn. */
function policyDb() {
  return recordingDb((sql) => {
    if (sql.includes('FROM hrm_schema.employee_directory')) return { rows: [{ full_name: 'Nguyễn Văn A' }] };
    if (sql.includes('FROM hrm_schema.timesheets'))
      return { rows: [{ work_date: '2026-12-01', calculation_snapshot: { tripAllowanceMissingRate: ['Xe công ty'] } }] };
    if (sql.includes('salary_advance_deductions')) return { rows: [{ due: '0' }] };
    return undefined;
  });
}

const statusParam = (calls: Call[], table: string) => calls.find((c) => c.sql.includes(table))?.params[3];

describe('calculatePolicyEmployee: lịch thu hồi theo loại lần tính', () => {
  const run = { id: 'r', payroll_period_id: 'p', timesheet_period_id: 'ts' };

  it('lần điều chỉnh đọc tạm ứng và thu hồi phép đã trừ ở bản chốt (DEDUCTED)', async () => {
    const { db, calls } = policyDb();
    await expect(
      calculatePolicyEmployee(db, ctx, { ...run, run_kind: 'ADJUSTMENT' }, { employee_id: 'e' }, null, () => ''),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(statusParam(calls, 'salary_advance_deductions')).toBe('DEDUCTED');
    expect(statusParam(calls, 'leave_settlements')).toBe('DEDUCTED');
  });

  it('lần thường (hoặc chưa có run_kind) đọc lịch chưa trừ (SCHEDULED)', async () => {
    for (const runKind of ['REGULAR', undefined]) {
      const { db, calls } = policyDb();
      await expect(
        calculatePolicyEmployee(db, ctx, { ...run, run_kind: runKind }, { employee_id: 'e' }, null, () => ''),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(statusParam(calls, 'salary_advance_deductions')).toBe('SCHEDULED');
      expect(statusParam(calls, 'leave_settlements')).toBe('SCHEDULED');
    }
  });
});

describe('calculatePayroll: không tính lại bảng lương đang duyệt hoặc đã chốt', () => {
  it.each(['IN_REVIEW', 'APPROVED', 'FINALIZED', 'CANCELLED'])('%s bị chặn trước khi chọn đường tính', async (status) => {
    const { db, calls } = recordingDb((sql) =>
      sql.includes('FROM hrm_schema.payroll_runs r')
        ? { rows: [{ id: 'r', status, run_kind: 'ADJUSTMENT', timesheet_status: 'LOCKED' }] }
        : undefined,
    );
    await expect(calculatePayroll(db as never, 't', 'r')).rejects.toBeInstanceOf(BadRequestException);
    // Chặn trước khi xoá kết quả cũ và trước khi hỏi chế độ chính sách: cả hai đường cùng bị chặn.
    expect(calls).toHaveLength(1);
  });
});
