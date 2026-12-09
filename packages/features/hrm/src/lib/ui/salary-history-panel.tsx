'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Loader2, Plus, Undo2 } from 'lucide-react';
import type { HrmEmployeeSalaryProfile, HrmSalaryGrade } from '@enterprise-platform/contracts-hrm';
import { Popconfirm } from '@enterprise-platform/shared-ui';
import { hrmFetch } from '../hrm-api';
import { currentSalaryProfile, latestSalaryProfile, localToday, salaryApi } from '../hrm-salary-api';
import { SALARY_TYPE_LABELS, formatMoneyVnd } from '../hrm-salary-format';
import { formatDateVn } from '../personnel-decision-rules';
import { useHrmPermissions } from '../hrm-permissions';
import { Button } from './button';
import { SortableTable, type SortableColumn } from './my-leave/sortable-table';
import { SalaryChangeDialog } from './salary-change-dialog';
import { InfoNote, StatusPill, type PillTone } from './settings-kit';
import { toast } from './toast';

type Profile = HrmEmployeeSalaryProfile;

/** Trạng thái hiển thị theo ngày (không theo cột status): đã huỷ, sắp áp dụng, đang áp dụng, đã kết thúc. */
export function salaryRowState(row: Profile, today: string): { label: string; tone: PillTone } {
  if (row.status === 'CANCELLED') return { label: 'Đã huỷ', tone: 'red' };
  if (row.effectiveFrom > today) return { label: 'Sắp áp dụng', tone: 'amber' };
  if (!row.effectiveTo || row.effectiveTo >= today) return { label: 'Đang áp dụng', tone: 'green' };
  return { label: 'Đã kết thúc', tone: 'slate' };
}

/**
 * Lịch sử mức lương của một nhân viên: mức đang áp dụng, thay đổi sắp tới và bảng lịch sử. `manage`: có nút "Thay đổi lương" và
 * "Huỷ thay đổi" cho lần mới nhất (máy chủ vẫn kiểm quyền và chặn kỳ lương đã chốt).
 */
export function SalaryHistoryPanel({
  employeeId,
  employeeName,
  manage = false,
  onChanged,
}: {
  employeeId: string;
  employeeName: string;
  manage?: boolean;
  onChanged?: () => void;
}) {
  const { can } = useHrmPermissions();
  const canManage = manage && can('hrm.salary.manage');
  const canGrades = can('hrm.salary.read');
  const [rows, setRows] = useState<Profile[]>([]);
  const [grades, setGrades] = useState<Map<string, string>>(new Map());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [changing, setChanging] = useState(false);
  const [cancelling, setCancelling] = useState('');
  const today = localToday();

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const result = await salaryApi.profiles(employeeId);
      setRows(result.data ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Không tải được lịch sử lương');
    } finally {
      setLoading(false);
    }
  }, [employeeId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!canGrades) return;
    let alive = true;
    hrmFetch<{ data: HrmSalaryGrade[] }>('/salary-grades')
      .then((result) => alive && setGrades(new Map((result.data ?? []).map((g) => [g.id, g.name]))))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [canGrades]);

  const current = currentSalaryProfile(rows, today);
  const latest = latestSalaryProfile(rows);
  const upcoming = useMemo(
    () =>
      rows
        .filter((r) => r.status !== 'CANCELLED' && r.effectiveFrom > today)
        .sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom))[0] ?? null,
    [rows, today],
  );

  const changed = () => {
    void load();
    onChanged?.();
  };

  async function cancel(row: Profile, reason?: string) {
    setCancelling(row.id);
    try {
      await salaryApi.cancel(row.id, reason ?? '');
      toast.success('Đã huỷ thay đổi lương');
      changed();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Không huỷ được thay đổi lương');
    } finally {
      setCancelling('');
    }
  }

  const columns: SortableColumn<Profile>[] = [
    {
      key: 'from',
      label: 'Áp dụng từ',
      width: 110,
      sortValue: (r) => r.effectiveFrom,
      render: (r) => <span className="font-semibold text-slate-900">{formatDateVn(r.effectiveFrom)}</span>,
    },
    {
      key: 'to',
      label: 'Đến ngày',
      width: 110,
      sortValue: (r) => r.effectiveTo ?? '9999-12-31',
      render: (r) => (r.status === 'CANCELLED' ? '----' : r.effectiveTo ? formatDateVn(r.effectiveTo) : 'Đến nay'),
    },
    {
      key: 'amount',
      label: 'Mức lương',
      width: 140,
      align: 'right',
      sortValue: (r) => r.baseSalary,
      render: (r) => (
        <span className={`font-mono font-bold ${r.status === 'CANCELLED' ? 'text-slate-400 line-through' : 'text-blue-700'}`}>
          {formatMoneyVnd(r.baseSalary)}
        </span>
      ),
    },
    {
      key: 'type',
      label: 'Loại',
      width: 120,
      sortValue: (r) => SALARY_TYPE_LABELS[r.salaryType] ?? r.salaryType,
      render: (r) => SALARY_TYPE_LABELS[r.salaryType] ?? r.salaryType,
    },
    ...(canGrades
      ? [
          {
            key: 'grade',
            label: 'Ngạch',
            width: 130,
            sortValue: (r: Profile) => (r.salaryGradeId ? grades.get(r.salaryGradeId) ?? '' : ''),
            render: (r: Profile) => (r.salaryGradeId ? grades.get(r.salaryGradeId) ?? 'Ngạch đã chọn' : '----'),
          },
        ]
      : []),
    {
      key: 'reason',
      label: 'Lý do',
      width: 200,
      sortValue: (r) => r.changeReason ?? '',
      render: (r) => (
        <span className="text-slate-600">
          {r.changeReason || '----'}
          {r.status === 'CANCELLED' && r.cancelReason ? (
            <span className="mt-0.5 block text-[12px] text-red-700">Lý do huỷ: {r.cancelReason}</span>
          ) : null}
        </span>
      ),
    },
    {
      key: 'state',
      label: 'Trạng thái',
      width: 120,
      sortValue: (r) => salaryRowState(r, today).label,
      render: (r) => {
        const state = salaryRowState(r, today);
        return <StatusPill tone={state.tone}>{state.label}</StatusPill>;
      },
    },
    ...(canManage
      ? [
          {
            key: 'actions',
            label: 'Thao tác',
            width: 110,
            sortValue: () => null,
            render: (r: Profile) =>
              latest?.id === r.id ? (
                <Popconfirm
                  title="Huỷ lần thay đổi lương này?"
                  description="Mức trước đó được áp dụng lại. Không huỷ được nếu kỳ lương liên quan đã chốt."
                  okText="Huỷ thay đổi"
                  cancelText="Không"
                  reasonRequired
                  reasonLabel="Lý do huỷ"
                  reasonPlaceholder="Ví dụ: Nhập sai mức lương"
                  placement="left"
                  onConfirm={(reason) => cancel(r, reason)}
                >
                  <button
                    type="button"
                    disabled={cancelling === r.id}
                    className="inline-flex items-center gap-1 rounded-md border border-red-200 px-2 py-1 text-[12px] font-semibold text-red-700 hover:bg-red-50 disabled:opacity-50"
                  >
                    {cancelling === r.id ? <Loader2 className="size-3 animate-spin" /> : <Undo2 className="size-3" />}
                    Huỷ thay đổi
                  </button>
                </Popconfirm>
              ) : null,
          },
        ]
      : []),
  ];

  return (
    <div className="space-y-3 @container" data-testid="salary-history">
      <div className="grid grid-cols-1 gap-2 @md:grid-cols-2">
        <div className="rounded-lg border border-blue-100 bg-blue-50/50 p-3">
          <p className="text-[12px] font-semibold text-slate-500">Mức lương đang áp dụng</p>
          {current ? (
            <>
              <p className="mt-0.5 font-mono text-lg font-bold text-blue-700">{formatMoneyVnd(current.baseSalary)}</p>
              <p className="text-[12px] text-slate-600">
                {SALARY_TYPE_LABELS[current.salaryType] ?? current.salaryType} · từ {formatDateVn(current.effectiveFrom)}
              </p>
            </>
          ) : (
            <p className="mt-1 text-sm text-slate-500">{loading ? 'Đang tải...' : 'Chưa có mức lương áp dụng hôm nay.'}</p>
          )}
        </div>
        <div className={`rounded-lg border p-3 ${upcoming ? 'border-amber-200 bg-amber-50/60' : 'border-slate-200 bg-slate-50/60'}`}>
          <p className="text-[12px] font-semibold text-slate-500">Thay đổi sắp tới</p>
          {upcoming ? (
            <>
              <p className="mt-0.5 font-mono text-lg font-bold text-amber-800">{formatMoneyVnd(upcoming.baseSalary)}</p>
              <p className="text-[12px] text-slate-600">Áp dụng từ {formatDateVn(upcoming.effectiveFrom)}</p>
            </>
          ) : (
            <p className="mt-1 text-sm text-slate-500">Không có.</p>
          )}
        </div>
      </div>

      {canManage ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-[12px] text-slate-500">Chỉ huỷ được lần thay đổi mới nhất.</p>
          <Button onClick={() => setChanging(true)} className="h-9 gap-1.5 px-3 text-[13px] font-semibold">
            <Plus className="size-4" />
            Thay đổi lương
          </Button>
        </div>
      ) : null}

      {error ? (
        <InfoNote tone="red" role="alert">
          {error}
        </InfoNote>
      ) : null}

      <SortableTable
        label={`Lịch sử lương của ${employeeName}`}
        columns={columns}
        rows={rows}
        rowKey={(r) => r.id}
        loading={loading}
        empty="Nhân viên chưa có mức lương nào."
      />

      {changing ? (
        <SalaryChangeDialog
          employeeId={employeeId}
          employeeName={employeeName}
          defaults={latest ?? undefined}
          onClose={() => setChanging(false)}
          onSaved={changed}
        />
      ) : null}
    </div>
  );
}
