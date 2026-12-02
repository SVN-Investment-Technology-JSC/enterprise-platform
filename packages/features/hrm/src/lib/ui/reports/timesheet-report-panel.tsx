'use client';
import { useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, Download, Loader2, Search } from 'lucide-react';
import type {
  HrmBoardEmployee,
  HrmCompOffMonthReport,
  HrmReportCell,
  HrmReportResult,
  HrmTimesheetBoard,
} from '@enterprise-platform/contracts-hrm';
import { hrmFetch } from '../../hrm-api';
import { downloadPayrollWorkbook } from '../../hrm-xlsx';
import { monthBounds } from '../../report-model';
import { cn } from '../../utils';
import { Button } from '../button';
import { toast } from '../toast';
import { Notice } from '../comp-off/comp-off-kit';
import {
  buildPayrollMainSheet,
  buildPayrollWorkbook,
  DEFAULT_PAYROLL_OPTIONS,
  PAYROLL_COLUMNS,
  sortPayrollEmployees,
  type PayrollCell,
  type PayrollColumnKey,
  type PayrollMainSheet,
  type PayrollOptions,
} from '../payroll-timesheet-sheet';
import { MultiPicker } from './multi-picker';
import { ReportScopeBar, initialScope, useReportOptions, type ReportScope } from './report-scope';

const PAGE_SIZE = 200;
const MAX_PAGES = 100;

/** Báo cáo đơn đã duyệt của tháng (công tác, làm thêm giờ); lỗi quyền hoặc mạng thì trả rỗng để file vẫn xuất được trang chính. */
async function approvedReportRows(kind: 'business-trips' | 'overtime', month: string) {
  const { from, to } = monthBounds(month);
  const params = new URLSearchParams({ from, to, statuses: 'APPROVED' });
  try {
    const response = await hrmFetch<{ data: HrmReportResult }>(`/reports/${kind}?${params}`);
    return response.data.rows;
  } catch {
    return [];
  }
}

/**
 * Báo cáo làm thêm giờ và quỹ nghỉ bù của tháng (một nguồn cho cột giờ làm thêm, trang QUY-NB và ngày nghỉ sau ca đêm).
 * Không đọc được (thiếu quyền xem quỹ nghỉ bù, API cũ) thì null: khi đó giờ làm thêm lấy theo đơn đã duyệt trong bảng công.
 */
async function compOffMonthReport(month: string): Promise<HrmCompOffMonthReport | null> {
  try {
    const response = await hrmFetch<{ data: HrmCompOffMonthReport }>(`/comp-off/month-report?month=${month}`);
    return response.data;
  } catch {
    return null;
  }
}

interface LoadedSheet {
  readonly month: string;
  readonly board: HrmTimesheetBoard;
  readonly employees: readonly HrmBoardEmployee[];
  readonly fund: HrmCompOffMonthReport | null;
  readonly trips: readonly Record<string, HrmReportCell>[];
  readonly overtimeRequests: readonly Record<string, HrmReportCell>[];
}

const COLUMN_PICKER_OPTIONS = PAYROLL_COLUMNS.filter((c) => !c.locked).map((c) => ({ value: c.key, label: c.label }));

type ToggleKey = 'weekdayRow' | 'legend' | 'formulas' | 'tripsSheet' | 'overtimeSheet' | 'fundSheet';
const TOGGLES: { key: ToggleKey; label: string; hint: string }[] = [
  { key: 'weekdayRow', label: 'Dòng thứ trong tuần', hint: 'Dòng T2, T3... phía trên số ngày' },
  { key: 'legend', label: 'Bảng ký hiệu', hint: 'Chú thích CT, KL, P... cuối trang TH (chỉ có trong file xuất)' },
  { key: 'formulas', label: 'Công thức Excel ở cột tổng', hint: 'Sửa tay ô ngày thì cột tổng tự tính lại' },
  { key: 'tripsSheet', label: 'Trang CT (công tác)', hint: 'Đơn công tác đã duyệt trong tháng' },
  { key: 'overtimeSheet', label: 'Trang LTG-CĐ (làm thêm giờ)', hint: 'Đơn làm thêm giờ, ca đêm đã duyệt' },
  { key: 'fundSheet', label: 'Trang QUY-NB (quỹ nghỉ bù)', hint: 'Giờ vượt trần, ngày nghỉ bù đã nghỉ và số dư quỹ' },
];

function dayCellClass(cell: PayrollCell): string {
  const v = cell.v;
  if (cell.s === 'off') return 'bg-amber-50';
  if (typeof v !== 'string') return '';
  if (v === 'CT' || v === 'CT/2') return 'bg-indigo-50 font-semibold text-indigo-700';
  if (v === 'P' || v === 'P/2') return 'bg-sky-50 font-semibold text-sky-700';
  if (v === 'KL' || v === 'KL/2') return 'bg-stone-100 font-semibold text-stone-700';
  if (v === 'x') return 'bg-red-50 font-semibold text-red-600';
  return '';
}

type Sort = { key: PayrollColumnKey; dir: 'asc' | 'desc' } | null;

/**
 * Bảng chấm công xuất lương của tháng: xem trước đúng như file, chọn cột và các tuỳ chọn rồi xuất Excel
 * (ký hiệu CT, KL, P...; kèm trang công tác và làm thêm giờ). Lọc theo phòng ban và nhân viên.
 */
export function TimesheetReportPanel() {
  const { options: filterOptions, error: optionsError } = useReportOptions();
  const [scope, setScope] = useState<ReportScope>(initialScope);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [loaded, setLoaded] = useState<LoadedSheet | null>(null);
  const [options, setOptions] = useState<PayrollOptions>(DEFAULT_PAYROLL_OPTIONS);
  const [sort, setSort] = useState<Sort>(null);

  const departmentNames = useMemo(() => {
    const byId = new Map((filterOptions?.departments ?? []).map((d) => [d.id, d.name]));
    return new Set(scope.departmentIds.map((id) => byId.get(id)).filter((n): n is string => Boolean(n)));
  }, [filterOptions, scope.departmentIds]);

  async function load() {
    setBusy(true);
    setError('');
    try {
      const all: HrmBoardEmployee[] = [];
      let board: HrmTimesheetBoard | null = null;
      for (let page = 1; page <= MAX_PAGES; page += 1) {
        const params = new URLSearchParams({ month: scope.month, page: String(page), page_size: String(PAGE_SIZE) });
        const response = await hrmFetch<{ data: HrmTimesheetBoard }>(`/timesheet-board?${params}`);
        board = response.data;
        all.push(...board.employees);
        if (board.employees.length === 0 || all.length >= board.meta.total) break;
      }
      if (!board) throw new Error('Không tải được bảng công');
      const chosen = all.filter(
        (e) =>
          (scope.employeeIds.length === 0 || scope.employeeIds.includes(e.employeeId)) &&
          (departmentNames.size === 0 || departmentNames.has((e.departmentName ?? '').trim())),
      );
      if (chosen.length === 0) {
        setLoaded(null);
        setError('Không có nhân viên nào khớp bộ lọc trong tháng này.');
        return;
      }
      const [trips, overtimeRequests, fund] = await Promise.all([
        approvedReportRows('business-trips', scope.month),
        approvedReportRows('overtime', scope.month),
        compOffMonthReport(scope.month),
      ]);
      setLoaded({ month: scope.month, board, employees: chosen, fund, trips, overtimeRequests });
    } catch (e) {
      setLoaded(null);
      setError(e instanceof Error ? e.message : 'Không tải được bảng chấm công');
    } finally {
      setBusy(false);
    }
  }

  // Thứ tự nhân viên theo cột đang sắp: xem trước và file xuất dùng chung.
  const input = useMemo(() => {
    if (!loaded) return null;
    // Chưa bật quy tắc làm thêm (hoặc không đọc được báo cáo): giờ làm thêm lấy theo đơn đã duyệt, không áp trần.
    const overtime = loaded.fund?.policyEnabled ? loaded.fund.rows : null;
    const employees = sortPayrollEmployees(loaded.employees, sort?.key ?? null, sort?.dir ?? 'asc', {
      board: loaded.board,
      overtime,
    });
    return {
      board: loaded.board,
      employees,
      month: loaded.month,
      overtime,
      fund: loaded.fund,
      trips: loaded.trips,
      overtimeRequests: loaded.overtimeRequests,
      options,
    };
  }, [loaded, sort, options]);
  const sheet = useMemo(() => (input ? buildPayrollMainSheet(input) : null), [input]);

  function exportExcel() {
    if (!input || !loaded) return;
    downloadPayrollWorkbook(`bang-cham-cong-${loaded.month}`, buildPayrollWorkbook(input));
    toast.success(`Đã xuất bảng chấm công của ${loaded.employees.length} nhân viên`);
  }

  function toggleSort(key: PayrollColumnKey) {
    setSort((cur) => (cur?.key === key ? (cur.dir === 'asc' ? { key, dir: 'desc' } : null) : { key, dir: 'asc' }));
  }

  const staleScope = loaded && loaded.month !== scope.month;
  const shownKeys = options.columns.filter((k) => k !== 'name');

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-3 rounded-lg border border-slate-200 bg-white p-3">
        <ReportScopeBar scope={scope} onChange={setScope} options={filterOptions} hideRange />
        <MultiPicker
          label="Cột hiển thị"
          options={COLUMN_PICKER_OPTIONS}
          selected={shownKeys}
          emptyLabel="Chỉ họ tên"
          onChange={(next) => setOptions((o) => ({ ...o, columns: ['name', ...(next as PayrollColumnKey[])] }))}
          width="w-48"
        />
        <div className="ml-auto flex items-center gap-2">
          <Button onClick={() => void load()} disabled={busy}>
            {busy ? <Loader2 className="size-4 animate-spin" /> : <Search className="size-4" />}
            Xem bảng
          </Button>
          <Button variant="outline" onClick={exportExcel} disabled={!loaded || busy}>
            <Download className="size-4" />
            Xuất Excel
          </Button>
        </div>
      </div>

      {loaded ? (
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 rounded-lg border border-slate-200 bg-white px-3 py-2">
          <span className="text-[11px] font-semibold text-slate-600">Tuỳ chọn hiển thị và xuất</span>
          {TOGGLES.map((t) => (
            <label key={t.key} title={t.hint} className="flex cursor-pointer items-center gap-1.5 text-xs text-slate-700">
              <input
                type="checkbox"
                checked={options[t.key]}
                onChange={(e) => setOptions((o) => ({ ...o, [t.key]: e.target.checked }))}
                className="size-3.5 accent-blue-600"
              />
              {t.label}
            </label>
          ))}
        </div>
      ) : null}

      {error || optionsError ? <Notice tone="error">{error || optionsError}</Notice> : null}
      {staleScope ? <Notice tone="warn">Đã đổi tháng, bấm "Xem bảng" để tải lại trước khi xuất.</Notice> : null}

      {sheet ? <PayrollPreview sheet={sheet} sort={sort} onSort={toggleSort} /> : null}
      {!loaded && !busy && !error ? (
        <p className="rounded-lg border border-dashed border-slate-300 bg-white px-3 py-8 text-center text-xs text-slate-500">
          Chọn tháng, phòng ban, nhân viên rồi bấm "Xem bảng" để xem trước. Sau đó chọn cột hiển thị và tuỳ chọn xuất.
        </p>
      ) : null}
    </div>
  );
}

function PayrollPreview({ sheet, sort, onSort }: { sheet: PayrollMainSheet; sort: Sort; onSort: (key: PayrollColumnKey) => void }) {
  const { layout } = sheet;
  const headerLines = sheet.rows.slice(layout.headerStart, layout.headerStart + layout.headerRows);
  // Các dòng nhân viên và dòng tổng cộng (bảng ký hiệu chỉ có trong file xuất).
  const body = sheet.rows.slice(layout.firstEmployee, layout.firstEmployee + layout.employeeCount + 1);

  return (
    <div className="max-h-[70vh] overflow-auto rounded-lg border border-slate-200 bg-white">
      <table aria-label="Xem trước bảng chấm công" className="border-collapse text-[11px]">
        <thead className="sticky top-0 z-10">
          <tr>
            {layout.columnAt.map((key, c) => {
              const top = headerLines[0]![c]!;
              const second = headerLines[1]?.[c];
              const sortable = key !== 'days' && key !== 'no';
              const active = sort?.key === key;
              return (
                <th
                  key={c}
                  onClick={sortable ? () => onSort(key) : undefined}
                  aria-sort={active ? (sort?.dir === 'asc' ? 'ascending' : 'descending') : undefined}
                  className={cn(
                    'border border-slate-200 px-1.5 py-1 text-center font-semibold',
                    top.s === 'headOff' ? 'bg-amber-100' : 'bg-slate-100',
                    sortable && 'cursor-pointer select-none hover:bg-slate-200',
                    key === 'days' ? 'min-w-[26px]' : 'min-w-[56px]',
                  )}
                >
                  <span className="inline-flex flex-col items-center whitespace-normal leading-tight">
                    <span className="inline-flex items-center gap-0.5">
                      {String(top.v ?? '')}
                      {active ? sort?.dir === 'asc' ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" /> : null}
                    </span>
                    {key === 'days' && second ? <span>{String(second.v ?? '')}</span> : null}
                  </span>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {body.map((row, r) => {
            const isTotal = r === layout.employeeCount;
            return (
              <tr key={r} className={isTotal ? 'bg-slate-50 font-semibold' : undefined}>
                {row.map((cell, c) => {
                  const key = layout.columnAt[c]!;
                  const isText = typeof cell.v === 'string' && key !== 'days' && key !== 'no' && !isTotal;
                  return (
                    <td
                      key={c}
                      className={cn(
                        'border border-slate-200 px-1.5 py-1 align-middle',
                        isText ? 'min-w-[120px] whitespace-normal break-words text-left' : 'text-center',
                        key === 'days' && !isTotal ? dayCellClass(cell) : '',
                      )}
                    >
                      {cell.v === null || cell.v === '' ? '' : String(cell.v)}
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
