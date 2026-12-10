'use client';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { CalendarRange, Gift, Landmark, Wallet, type LucideIcon } from 'lucide-react';
import type { HrmEmployeePayrollItem, HrmEmployeePayrollMonth } from '@enterprise-platform/contracts-hrm';
import { salaryApi } from '../hrm-salary-api';
import { formatMoneyVnd } from '../hrm-salary-format';
import { useHrmPermissions } from '../hrm-permissions';
import { SortableTable, type SortableColumn } from './my-leave/sortable-table';
import { SalaryHistoryPanel } from './salary-history-panel';
import { InfoNote, StatusPill, type PillTone } from './settings-kit';
import { EmployeePayPolicySection } from './pay-policy/pay-policy-preview';
import { EmployeeVariableInputsPanel } from './employee-variable-inputs';

export const PAYROLL_RUN_STATUS: Record<string, { label: string; tone: PillTone }> = {
  DRAFT: { label: 'Đang tính', tone: 'slate' },
  CALCULATED: { label: 'Đã tính, chưa duyệt', tone: 'blue' },
  IN_REVIEW: { label: 'Chờ duyệt', tone: 'amber' },
  APPROVED: { label: 'Đã duyệt', tone: 'violet' },
  REJECTED: { label: 'Bị trả lại', tone: 'red' },
  FINALIZED: { label: 'Đã chốt', tone: 'green' },
};

const PAYMENT_STATUS: Record<string, string> = {
  UNPAID: 'Chưa chi trả',
  PAYMENT_QUEUED: 'Chờ chi trả',
  PAID: 'Đã chi trả',
};

const ITEM_TYPE: Record<string, string> = {
  EARNING: 'Thu nhập',
  ALLOWANCE: 'Phụ cấp',
  OVERTIME: 'Làm thêm',
  STATUTORY_DEDUCTION: 'Bảo hiểm',
  TAX_DEDUCTION: 'Thuế TNCN',
  ADVANCE_DEDUCTION: 'Thu hồi tạm ứng',
  OTHER_DEDUCTION: 'Khấu trừ khác',
  NET_PAY: 'Thực lĩnh',
};

const DEDUCTIONS = new Set(['STATUTORY_DEDUCTION', 'TAX_DEDUCTION', 'ADVANCE_DEDUCTION', 'OTHER_DEDUCTION']);

/** Tháng của kỳ lương dạng MM/YYYY (theo ngày bắt đầu kỳ). */
export function payrollMonthLabel(month: Pick<HrmEmployeePayrollMonth, 'fromDate'>): string {
  return `${month.fromDate.slice(5, 7)}/${month.fromDate.slice(0, 4)}`;
}

function Section({
  icon: Icon,
  title,
  description,
  children,
  testId,
}: {
  icon: LucideIcon;
  title: string;
  description?: string;
  children: ReactNode;
  testId?: string;
}) {
  return (
    <section aria-label={title} data-testid={testId} className="space-y-2">
      <div>
        <h3 className="flex items-center gap-1.5 text-[15px] font-bold text-slate-900">
          <Icon aria-hidden="true" className="size-4 text-blue-600" />
          {title}
        </h3>
        {description ? <p className="text-[12px] text-slate-500">{description}</p> : null}
      </div>
      {children}
    </section>
  );
}

const monthColumns: SortableColumn<HrmEmployeePayrollMonth>[] = [
  {
    key: 'month',
    label: 'Tháng',
    width: 90,
    sortValue: (m) => m.fromDate,
    render: (m) => <span className="font-semibold text-slate-900">{payrollMonthLabel(m)}</span>,
  },
  {
    key: 'days',
    label: 'Công hưởng lương',
    width: 110,
    align: 'right',
    sortValue: (m) => m.paidWorkdays,
    render: (m) =>
      m.paidWorkdays == null ? '----' : `${m.paidWorkdays.toLocaleString('vi-VN')}${m.standardWorkdays ? ` / ${m.standardWorkdays.toLocaleString('vi-VN')}` : ''}`,
  },
  {
    key: 'gross',
    label: 'Tổng thu nhập',
    width: 130,
    align: 'right',
    sortValue: (m) => m.grossSalary,
    render: (m) => <span className="font-mono">{formatMoneyVnd(m.grossSalary)}</span>,
  },
  {
    key: 'bonus',
    label: 'Thưởng, phát sinh',
    width: 120,
    align: 'right',
    sortValue: (m) => m.bonusAmount,
    render: (m) => <span className="font-mono">{m.bonusAmount ? formatMoneyVnd(m.bonusAmount) : '----'}</span>,
  },
  {
    key: 'deduction',
    label: 'Khấu trừ',
    width: 120,
    align: 'right',
    sortValue: (m) => m.totalDeductions,
    render: (m) => <span className="font-mono text-red-700">{formatMoneyVnd(m.totalDeductions)}</span>,
  },
  {
    key: 'net',
    label: 'Thực lĩnh',
    width: 130,
    align: 'right',
    sortValue: (m) => m.netSalary,
    render: (m) => <span className="font-mono font-bold text-blue-700">{formatMoneyVnd(m.netSalary)}</span>,
  },
  {
    key: 'status',
    label: 'Trạng thái',
    width: 140,
    sortValue: (m) => PAYROLL_RUN_STATUS[m.runStatus]?.label ?? m.runStatus,
    render: (m) => {
      const status = PAYROLL_RUN_STATUS[m.runStatus] ?? { label: m.runStatus, tone: 'slate' as PillTone };
      return (
        <span className="flex flex-col items-start gap-0.5">
          <StatusPill tone={status.tone}>{status.label}</StatusPill>
          {m.runStatus === 'FINALIZED' ? (
            <span className="text-[11px] text-slate-500">{PAYMENT_STATUS[m.paymentStatus] ?? m.paymentStatus}</span>
          ) : null}
        </span>
      );
    },
  },
];

const itemColumns: SortableColumn<HrmEmployeePayrollItem & { key: string }>[] = [
  {
    key: 'description',
    label: 'Khoản',
    width: 220,
    sortValue: (i) => i.description,
    render: (i) => (
      <span>
        {i.description}
        {i.manual ? <span className="ml-1.5 text-[11px] text-amber-700">(nhập tay)</span> : null}
      </span>
    ),
  },
  {
    key: 'type',
    label: 'Loại',
    width: 120,
    sortValue: (i) => ITEM_TYPE[i.itemType] ?? i.itemType,
    render: (i) => ITEM_TYPE[i.itemType] ?? i.itemType,
  },
  {
    key: 'amount',
    label: 'Số tiền',
    width: 130,
    align: 'right',
    sortValue: (i) => (DEDUCTIONS.has(i.itemType) ? -i.amount : i.amount),
    render: (i) => (
      <span className={`font-mono ${DEDUCTIONS.has(i.itemType) ? 'text-red-700' : i.itemType === 'NET_PAY' ? 'font-bold text-blue-700' : ''}`}>
        {DEDUCTIONS.has(i.itemType) ? '−' : ''}
        {formatMoneyVnd(i.amount)}
      </span>
    ),
  },
];

/**
 * Hồ sơ lương nhân viên: mọi thứ về lương của MỘT người ở một chỗ, dùng chung cho tab "Lương" của hồ sơ nhân viên và màn chi
 * tiết ở Tiền lương → Mức lương nhân viên. Mục hiện theo quyền (máy chủ kiểm lại):
 * - Mức lương (hrm.salary.read / .read.unit; đổi và huỷ cần hrm.salary.manage, chỉ khi `manage`);
 * - Bảng lương theo tháng (hrm.payroll.read: mọi trạng thái; hrm.payroll.read.unit: thuộc cấp, đã chốt);
 * - Thưởng và phát sinh theo tháng: bảng tháng × khoản (%KPI, số tiền thực tế) theo chính sách, sửa được khi có
 *   hrm.payroll.input (tháng đã chốt khoá), 403 thì ẩn; kèm khoản điều chỉnh tay trong bảng lương (chỉ xem);
 * - Chính sách đang áp dụng: các khoản của tháng chọn và nguồn ưu tiên (hrm.payroll.policy.read, hrm.salary.read / .read.unit;
 *   máy chủ kiểm phạm vi, 403 thì ẩn); `policySlot` thay phần này khi cần.
 * `bonusSlot` thay toàn bộ phần thưởng, phát sinh khi cần.
 */
export function EmployeeSalaryRecord({
  employeeId,
  employeeName,
  manage = false,
  onChanged,
  bonusSlot,
  policySlot,
}: {
  employeeId: string;
  employeeName: string;
  manage?: boolean;
  onChanged?: () => void;
  bonusSlot?: ReactNode;
  policySlot?: ReactNode;
}) {
  const { any } = useHrmPermissions();
  const canSalary = any(['hrm.salary.read', 'hrm.salary.read.unit', 'hrm.salary.manage']);
  const canPayroll = any(['hrm.payroll.read', 'hrm.payroll.read.unit']);
  const canPolicy = any(['hrm.payroll.policy.read', 'hrm.payroll.policy.manage']);
  const canInputs = any(['hrm.payroll.read', 'hrm.payroll.read.unit', 'hrm.payroll.input']);
  const [inputsForbidden, setInputsForbidden] = useState(false);
  const [months, setMonths] = useState<HrmEmployeePayrollMonth[]>([]);
  const [scope, setScope] = useState<'company' | 'unit'>('company');
  const [loading, setLoading] = useState(canPayroll);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState('');

  useEffect(() => {
    if (!canPayroll) return;
    let alive = true;
    setLoading(true);
    salaryApi
      .payrollHistory(employeeId)
      .then((result) => {
        if (!alive) return;
        setMonths([...(result.data.months ?? [])]);
        setScope(result.data.scope);
        setError('');
      })
      .catch((e) => alive && setError(e instanceof Error ? e.message : 'Không tải được bảng lương theo tháng'))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [canPayroll, employeeId]);

  const selectedMonth = months.find((m) => m.runId === selected) ?? null;
  const bonusRows = useMemo(
    () =>
      months.flatMap((m) =>
        m.items
          .filter((i) => i.manual && !DEDUCTIONS.has(i.itemType) && i.itemType !== 'NET_PAY')
          .map((i, index) => ({ ...i, key: `${m.runId}-${index}`, month: payrollMonthLabel(m), fromDate: m.fromDate })),
      ),
    [months],
  );

  if (!canSalary && !canPayroll && !canInputs)
    return <InfoNote>Bạn không có quyền xem thông tin lương của nhân viên này.</InfoNote>;

  return (
    <div className="space-y-5 @container" data-testid="employee-salary-record">
      {canSalary ? (
        <Section icon={Wallet} title="Mức lương" description="Mức đang áp dụng theo ngày và lịch sử thay đổi.">
          <SalaryHistoryPanel employeeId={employeeId} employeeName={employeeName} manage={manage} onChanged={onChanged} />
        </Section>
      ) : null}

      {canPayroll ? (
        <Section
          icon={CalendarRange}
          title="Bảng lương theo tháng"
          testId="employee-payroll-months"
          description={
            scope === 'unit'
              ? 'Chỉ các tháng đã chốt lương. Bấm một tháng để xem các khoản.'
              : 'Mỗi tháng là lần tính đã chốt, hoặc lần tính mới nhất nếu tháng chưa chốt. Bấm một tháng để xem các khoản.'
          }
        >
          {error ? (
            <InfoNote tone="red" role="alert">
              {error}
            </InfoNote>
          ) : null}
          <SortableTable
            label={`Bảng lương theo tháng của ${employeeName}`}
            columns={monthColumns}
            rows={months}
            rowKey={(m) => m.runId}
            loading={loading}
            empty="Chưa có tháng nào được tính lương cho nhân viên này."
            onRowClick={(m) => setSelected((current) => (current === m.runId ? '' : m.runId))}
          />
          {selectedMonth ? (
            <div className="space-y-2 rounded-lg border border-blue-100 bg-blue-50/40 p-3" data-testid="employee-payroll-month-detail">
              <p className="text-[13px] font-semibold text-slate-800">
                Các khoản tháng {payrollMonthLabel(selectedMonth)} · thực lĩnh {formatMoneyVnd(selectedMonth.netSalary)}
              </p>
              <SortableTable
                label={`Các khoản lương tháng ${payrollMonthLabel(selectedMonth)}`}
                columns={itemColumns}
                rows={selectedMonth.items.map((i, index) => ({ ...i, key: `${index}` }))}
                rowKey={(i) => i.key}
                empty="Lần tính này chưa có khoản lương."
              />
            </div>
          ) : null}
        </Section>
      ) : null}

      {bonusSlot || (canInputs && !inputsForbidden) || bonusRows.length ? (
        <Section
          icon={Gift}
          title="Thưởng và phát sinh theo tháng"
          testId="employee-bonus-section"
          description="%KPI và số tiền thực tế (thưởng, phát sinh) của từng tháng theo chính sách lương đang áp dụng."
        >
          {bonusSlot ?? (
            <>
              {canInputs && !inputsForbidden ? (
                <EmployeeVariableInputsPanel
                  employeeId={employeeId}
                  employeeName={employeeName}
                  onForbidden={() => setInputsForbidden(true)}
                />
              ) : null}
              {bonusRows.length ? (
                <div className="space-y-1.5" data-testid="employee-manual-adjustments">
                  <p className="text-[13px] font-semibold text-slate-700">Khoản điều chỉnh tay trong bảng lương (chỉ xem)</p>
                  <SortableTable
                    label={`Khoản điều chỉnh tay của ${employeeName}`}
                    columns={[
                      {
                        key: 'month',
                        label: 'Tháng',
                        width: 90,
                        sortValue: (r) => r.fromDate,
                        render: (r) => <span className="font-semibold">{r.month}</span>,
                      },
                      ...itemColumns,
                    ]}
                    rows={bonusRows}
                    rowKey={(r) => r.key}
                    empty="Chưa có khoản điều chỉnh tay nào."
                  />
                </div>
              ) : null}
            </>
          )}
        </Section>
      ) : null}

      {policySlot ? (
        <Section icon={Landmark} title="Chính sách lương đang áp dụng">
          {policySlot}
        </Section>
      ) : canPolicy || canSalary ? (
        <EmployeePayPolicySection employeeId={employeeId} />
      ) : null}
    </div>
  );
}
