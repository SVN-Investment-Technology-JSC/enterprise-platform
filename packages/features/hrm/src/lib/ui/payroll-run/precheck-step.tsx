'use client';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { AlertCircle, AlertTriangle, Info, Loader2, RefreshCw } from 'lucide-react';
import type {
  HrmPayrollPrecheckCode,
  HrmPayrollPrecheckIssue,
  HrmPayrollPrecheckResult,
  HrmPayrollPrecheckSeverity,
} from '@enterprise-platform/contracts-hrm';
import { payrollRunsApi } from '../../hrm-payroll-runs-api';
import { useHrmPermissions } from '../../hrm-permissions';
import { Button } from '../button';
import { InfoNote, StatusPill } from '../settings-kit';
import { StepPanel } from './run-parts';

const GROUPS: readonly { severity: HrmPayrollPrecheckSeverity; title: string; tone: 'red' | 'amber' | 'blue' }[] = [
  { severity: 'ERROR', title: 'Lỗi (phải sửa trước khi tính)', tone: 'red' },
  { severity: 'WARNING', title: 'Cảnh báo (nên xem lại)', tone: 'amber' },
  { severity: 'INFO', title: 'Thông tin', tone: 'blue' },
];

const ICON = { ERROR: AlertCircle, WARNING: AlertTriangle, INFO: Info } as const;

/** Lối sửa nhanh theo loại vấn đề. */
export type PrecheckFix =
  | { kind: 'salary'; label: string }
  | { kind: 'inputs'; label: string }
  | { kind: 'link'; label: string; href: string };

export function precheckFix(code: HrmPayrollPrecheckCode, hasEmployee: boolean): PrecheckFix | null {
  switch (code) {
    case 'MISSING_SALARY_PROFILE':
    case 'NET_SALARY_PROFILE':
    case 'MID_PERIOD_CHANGE':
      return hasEmployee ? { kind: 'salary', label: 'Mở hồ sơ lương' } : null;
    case 'MISSING_POLICY':
    case 'POLICY_CONFLICT':
    case 'POLICY_INVALID':
      return { kind: 'link', label: 'Mở Chính sách lương', href: '/payroll?view=policies' };
    case 'MISSING_KPI':
    case 'MISSING_REQUIRED_INPUT':
      return { kind: 'inputs', label: 'Nhập phát sinh' };
    case 'TIMESHEET_NOT_LOCKED':
    case 'ABNORMAL_ZERO_DAYS':
    case 'MISSING_SCHEDULE':
    case 'MID_PERIOD_EMPLOYMENT':
      return { kind: 'link', label: 'Mở Bảng công', href: '/timekeeping?view=timesheets' };
    case 'MISSING_BANK_ACCOUNT':
      return { kind: 'link', label: 'Mở hồ sơ nhân viên', href: '/employees?view=employees' };
    case 'PENDING_PERSONNEL_DECISION':
      return { kind: 'link', label: 'Mở Quyết định nhân sự', href: '/employees?view=decisions' };
    default:
      return null;
  }
}

/** Bước 1: kiểm tra trước khi tính (GET payroll-periods/:id/precheck), nhóm theo mức, có lối sửa nhanh. */
export function PrecheckStep({
  periodId,
  onGoInputs,
  onOpenSalary,
  footer,
}: {
  periodId: string;
  onGoInputs: () => void;
  onOpenSalary: (employee: { id: string; name: string }) => void;
  footer?: ReactNode;
}) {
  const { any } = useHrmPermissions();
  const canSalary = any(['hrm.salary.read', 'hrm.salary.read.unit', 'hrm.salary.manage']);
  const [result, setResult] = useState<HrmPayrollPrecheckResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(() => {
    setLoading(true);
    setError('');
    return payrollRunsApi
      .precheck(periodId)
      .then(setResult)
      .catch((e) => setError(e instanceof Error ? e.message : 'Không kiểm tra được kỳ lương'))
      .finally(() => setLoading(false));
  }, [periodId]);

  useEffect(() => {
    void load();
  }, [load]);

  const groups = useMemo(
    () =>
      GROUPS.map((g) => ({ ...g, issues: (result?.issues ?? []).filter((i) => i.severity === g.severity) })).filter(
        (g) => g.issues.length,
      ),
    [result],
  );

  const fixButton = (issue: HrmPayrollPrecheckIssue) => {
    const fix = precheckFix(issue.code, Boolean(issue.employeeId));
    if (!fix) return null;
    if (fix.kind === 'link')
      return (
        <Link href={fix.href} className="whitespace-nowrap text-[12px] font-semibold text-blue-700 hover:underline">
          {fix.label}
        </Link>
      );
    if (fix.kind === 'salary' && !canSalary) return null;
    return (
      <button
        type="button"
        className="whitespace-nowrap text-[12px] font-semibold text-blue-700 hover:underline"
        onClick={() =>
          fix.kind === 'inputs' ? onGoInputs() : onOpenSalary({ id: issue.employeeId ?? '', name: issue.employeeName ?? '' })
        }
      >
        {fix.label}
      </button>
    );
  };

  return (
    <StepPanel
      title="Kiểm tra trước khi tính"
      testId="payroll-step-check"
      description="Hệ thống đọc bảng công đã khoá, hồ sơ lương, chính sách và số nhập của tháng. Sửa hết mục Lỗi rồi sang bước tính."
      actions={
        <Button size="sm" variant="outline" className="h-8 text-[13px]" onClick={() => void load()} disabled={loading}>
          {loading ? <Loader2 className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />}
          Kiểm tra lại
        </Button>
      }
    >
      {error ? (
        <InfoNote tone="red" role="alert">
          {error}
        </InfoNote>
      ) : null}
      {result ? (
        <div className="flex flex-wrap items-center gap-2 text-[13px]" data-testid="precheck-summary">
          <StatusPill tone={result.summary.ready ? 'green' : 'red'}>
            {result.summary.ready ? 'Sẵn sàng tính lương' : 'Chưa tính được'}
          </StatusPill>
          <span className="text-slate-600">
            {result.summary.employees} nhân viên · {result.summary.errors} lỗi · {result.summary.warnings} cảnh báo
          </span>
          <span className="text-slate-400">
            {result.mode === 'POLICY' ? 'Tính theo chính sách lương' : 'Tính theo công thức lương (chưa phân công chính sách)'}
          </span>
        </div>
      ) : null}
      {result && !groups.length ? <InfoNote tone="green">Không có vấn đề nào. Có thể tính lương ngay.</InfoNote> : null}
      {groups.map((group) => {
        const Icon = ICON[group.severity];
        return (
          <div key={group.severity} className="space-y-1.5" data-testid={`precheck-${group.severity}`}>
            <p className="text-[13px] font-bold text-slate-800">
              {group.title} ({group.issues.length})
            </p>
            <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200">
              {group.issues.map((issue, index) => (
                <li key={`${issue.code}-${issue.employeeId ?? ''}-${index}`} className="flex flex-wrap items-start gap-2 px-3 py-2 text-[13px]">
                  <Icon
                    aria-hidden="true"
                    className={`mt-0.5 size-4 shrink-0 ${
                      group.tone === 'red' ? 'text-red-600' : group.tone === 'amber' ? 'text-amber-600' : 'text-blue-600'
                    }`}
                  />
                  <div className="min-w-0 flex-1">
                    {issue.employeeName ? <span className="font-semibold text-slate-900">{issue.employeeName}: </span> : null}
                    <span className="text-slate-700">{issue.message}</span>
                  </div>
                  {fixButton(issue)}
                </li>
              ))}
            </ul>
          </div>
        );
      })}
      {footer}
    </StepPanel>
  );
}
