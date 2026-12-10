'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { CalendarPlus, ClipboardCheck, Wallet } from 'lucide-react';
import type { HrmPayrollOverview } from '@enterprise-platform/contracts-hrm';
import { SearchableSelect } from '@enterprise-platform/shared-ui';
import { payrollRunsApi } from '../hrm-payroll-runs-api';
import { useHrmPermissions } from '../hrm-permissions';
import { payrollMonthText, periodListRow, PAYROLL_RUN_STEPS, type PeriodListRow } from '../payroll-run-model';
import { Button } from '../ui/button';
import { SortableTable, type SortableColumn } from '../ui/my-leave/sortable-table';
import { CreatePayrollMonthDialog } from '../ui/payroll-run/create-month-dialog';
import { PayrollPeriodDetail } from '../ui/payroll-run/period-detail';
import { money } from '../ui/payroll-run/run-parts';
import { EmptyPanel, InfoNote, StatusPill } from '../ui/settings-kit';

const people = (row: PeriodListRow) => {
  const r = row.run;
  if (!r) return '';
  const name = (a: typeof r.calculatedBy) => (a ? (a.name ?? 'Người dùng khác') : '');
  return [
    r.calculatedBy ? `Tính: ${name(r.calculatedBy)}` : '',
    r.approvedBy ? `Duyệt: ${name(r.approvedBy)}` : '',
    r.finalizedBy ? `Chốt: ${name(r.finalizedBy)}` : '',
  ]
    .filter(Boolean)
    .join(' · ');
};

const columns: SortableColumn<PeriodListRow>[] = [
  {
    key: 'month',
    label: 'Tháng',
    width: 130,
    sortValue: (r) => r.month,
    render: (r) => <span className="font-semibold text-blue-800">{payrollMonthText(r.month)}</span>,
  },
  {
    key: 'status',
    label: 'Trạng thái',
    width: 190,
    sortValue: (r) => r.statusLabel,
    render: (r) => <StatusPill tone={r.statusTone}>{r.statusLabel}</StatusPill>,
  },
  {
    key: 'employees',
    label: 'Số người',
    width: 90,
    align: 'right',
    sortValue: (r) => r.employeeCount,
    render: (r) => (r.employeeCount ? r.employeeCount.toLocaleString('vi-VN') : '—'),
  },
  {
    key: 'net',
    label: 'Tổng thực lĩnh',
    width: 150,
    align: 'right',
    sortValue: (r) => r.totalNet,
    render: (r) => <span className="font-semibold text-emerald-700">{money(r.totalNet)}</span>,
  },
  {
    key: 'people',
    label: 'Người tính / duyệt / chốt',
    width: 300,
    sortValue: people,
    render: (r) => <span className="text-slate-600">{people(r) || '—'}</span>,
  },
  {
    key: 'adjustments',
    label: 'Điều chỉnh',
    width: 100,
    align: 'right',
    sortValue: (r) => r.adjustments,
    render: (r) => (r.adjustments ? `${r.adjustments} lần` : '—'),
  },
];

/**
 * Tab "Bảng lương" của mục Tiền lương: danh sách kỳ theo tháng và chi trình lập bảng lương theo bước (Kiểm tra, Nhập phát
 * sinh, Tính lương, Duyệt, Chốt và phát hành). Người xem theo đơn vị chỉ thấy kỳ đã chốt của nhân viên thuộc cấp.
 */
export default function PayrollRunsScreen() {
  const { can, any } = useHrmPermissions();
  const canView = any(['hrm.payroll.read', 'hrm.payroll.read.unit']);
  const canCreate = can('hrm.payroll.period.manage') && can('hrm.payroll.calculate') && can('hrm.payroll.read');
  const [overview, setOverview] = useState<HrmPayrollOverview | null>(null);
  const [error, setError] = useState('');
  const [selectedId, setSelectedId] = useState('');
  const [creating, setCreating] = useState(false);
  const [year, setYear] = useState('');

  const load = useCallback(async () => {
    try {
      setOverview(await payrollRunsApi.overview());
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Không tải được danh sách bảng lương');
    }
  }, []);

  useEffect(() => {
    if (canView) void load();
  }, [canView, load]);

  const rows = useMemo(() => (overview?.periods ?? []).map(periodListRow), [overview]);
  const years = useMemo(
    () => [...new Set(rows.map((r) => r.month.slice(0, 4)))].sort().reverse().map((y) => ({ value: y, label: `Năm ${y}` })),
    [rows],
  );
  const visible = year ? rows.filter((r) => r.month.startsWith(year)) : rows;
  const selected = overview?.periods.find((p) => p.id === selectedId) ?? null;

  if (!canView)
    return (
      <InfoNote>
        Bạn có quyền thao tác trên bảng lương nhưng chưa có quyền xem bảng lương (toàn công ty hoặc theo đơn vị). Liên hệ quản trị để
        được cấp quyền xem.
      </InfoNote>
    );

  if (selected && overview)
    return (
      <PayrollPeriodDetail
        key={selected.id}
        period={selected}
        scope={overview.scope}
        onBack={() => {
          setSelectedId('');
          void load();
        }}
        onChanged={load}
      />
    );

  return (
    <div className="space-y-3 @container" data-testid="payroll-runs-screen">
      <div className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
        <div className="min-w-0">
          <h2 className="text-lg font-bold text-slate-900">Bảng lương theo tháng</h2>
          <p className="text-[12px] leading-relaxed text-slate-500">
            {overview?.scope === 'unit'
              ? 'Các tháng đã chốt lương của nhân viên thuộc phạm vi bạn quản lý.'
              : 'Mỗi tháng đi lần lượt: ' + PAYROLL_RUN_STEPS.map((s) => s.label).join(' → ') + '. Bấm một tháng để làm tiếp.'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {years.length > 1 ? (
            <div className="w-40">
              <SearchableSelect height={34} value={year} onChange={(v) => setYear(v || '')} options={years} placeholder="Mọi năm" />
            </div>
          ) : null}
          {canCreate ? (
            <Button
              size="sm"
              className="h-9 bg-blue-600 text-[13px] font-semibold text-white hover:bg-blue-700"
              onClick={() => setCreating(true)}
            >
              <CalendarPlus className="size-4" />
              Lập bảng lương tháng…
            </Button>
          ) : null}
        </div>
      </div>

      {error ? (
        <InfoNote tone="red" role="alert">
          {error}
        </InfoNote>
      ) : null}

      {overview && rows.length === 0 ? (
        <EmptyPanel
          icon={overview.scope === 'unit' ? Wallet : ClipboardCheck}
          title={overview.scope === 'unit' ? 'Chưa có tháng nào đã chốt lương' : 'Chưa có bảng lương nào'}
          description={
            overview.scope === 'unit'
              ? 'Bảng lương hiện ở đây sau khi kế toán chốt.'
              : 'Khoá bảng công của tháng ở mục Bảng công, rồi bấm "Lập bảng lương tháng…" để bắt đầu.'
          }
          action={
            canCreate ? (
              <Button size="sm" className="bg-blue-600 text-white hover:bg-blue-700" onClick={() => setCreating(true)}>
                <CalendarPlus className="size-4" />
                Lập bảng lương tháng…
              </Button>
            ) : undefined
          }
        />
      ) : (
        <SortableTable
          label="Bảng lương theo tháng"
          testId="payroll-periods"
          columns={columns}
          rows={visible}
          rowKey={(r) => r.period.id}
          loading={!overview && !error}
          empty="Không có tháng nào trong năm đã chọn."
          onRowClick={(r) => setSelectedId(r.period.id)}
        />
      )}

      {creating ? (
        <CreatePayrollMonthDialog
          onClose={() => setCreating(false)}
          onCreated={(id) => {
            void load().then(() => setSelectedId(id));
          }}
        />
      ) : null}
    </div>
  );
}
