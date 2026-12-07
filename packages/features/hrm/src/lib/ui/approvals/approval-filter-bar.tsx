'use client';

import { useEffect, useRef, useState } from 'react';
import { CalendarRange, ListFilter, RefreshCw, Search, X } from 'lucide-react';
import { SearchableSelect } from '@enterprise-platform/shared-ui';
import { DatePickerInput } from '../date-picker-input';
import { MonthStepper } from '../month-stepper';
import { currentMonthVn } from '../../hrm-timesheet-format';
import { Button } from '../button';
import { activeFilterChips, type FilterChipKey } from './approval-list-model';
import { states, type ApprovalCounts, type ApprovalFilter, type ApprovalTab } from './approvals-model';

export interface ApprovalFilterBarProps {
  filter: ApprovalFilter;
  /** Bước duyệt đang lọc (lọc phía máy chủ theo tiến độ quy trình). */
  step: string;
  stepOptions: readonly string[];
  departments: readonly string[];
  /** Số ở bốn tab; null khi danh sách chưa tải xong (tab chưa hiện số). */
  counts: ApprovalCounts | null;
  refreshing?: boolean;
  onPatch: (next: Partial<ApprovalFilter>) => void;
  onStep: (step: string) => void;
  onRefresh: () => void;
}

const TABS: { id: ApprovalTab; label: string; count: (counts: ApprovalCounts) => number }[] = [
  { id: 'MINE', label: 'Chờ tôi duyệt', count: (c) => c.mine },
  { id: 'PROCESSING', label: 'Đang xử lý', count: (c) => c.processing },
  { id: 'DONE', label: 'Đã xử lý', count: (c) => c.done },
  { id: 'ALL', label: 'Tất cả', count: (c) => c.all },
];

const FIELD_LABEL = 'mb-1 block text-[13px] font-semibold text-slate-600';

/** Gợi ý của khoảng "Ngày công": khoảng này là ngày áp dụng của đơn chứ không phải ngày gửi. */
export const WORK_DATE_HINT = 'Lọc theo ngày nghỉ, làm thêm, công tác của đơn, không phải ngày gửi đơn';

/**
 * Thanh trên của màn Duyệt đơn: hàng tab gạch chân (mọi tab đều có số đơn) và bên phải ô tìm kiếm, khoảng "Ngày công"
 * (lọc theo ngày áp dụng của đơn), nút "Bộ lọc" (Phòng ban, Bước duyệt, Trạng thái) và nút làm mới; dưới là
 * chip các bộ lọc đang bật.
 */
export function ApprovalFilterBar(props: ApprovalFilterBarProps) {
  const { filter, step, counts } = props;
  const chips = activeFilterChips(filter, step);
  const clearChip = (key: FilterChipKey) => {
    if (key === 'step') props.onStep('');
    else if (key === 'department') props.onPatch({ department: '' });
    else props.onPatch({ status: '' });
  };
  const clearAll = () => {
    props.onStep('');
    props.onPatch({ department: '', status: '' });
  };

  return (
    <div className="space-y-2.5" aria-label="Bộ lọc">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div role="group" aria-label="Nhóm đơn" className="flex max-w-full overflow-x-auto border-b border-slate-200">
          {TABS.map((t) => {
            const on = filter.tab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                aria-pressed={on}
                data-testid={`tab-${t.id}`}
                onClick={() => props.onPatch({ tab: t.id })}
                className={`-mb-px h-10 shrink-0 whitespace-nowrap border-b-2 px-4 text-[14px] transition-colors ${
                  on ? 'border-blue-600 font-semibold text-blue-700' : 'border-transparent font-medium text-slate-600 hover:text-slate-900'
                }`}
              >
                {t.label}
                {counts ? ` (${t.count(counts)})` : ''}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2">
          <div className="flex h-9 w-full min-w-[200px] items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 focus-within:border-blue-600 focus-within:ring-2 focus-within:ring-blue-100 sm:w-[300px]">
            <Search className="size-4 shrink-0 text-slate-400" aria-hidden="true" />
            <input
              aria-label="Tìm đơn"
              placeholder="Tìm theo nhân viên, lý do, phòng ban..."
              value={filter.search}
              onChange={(e) => props.onPatch({ search: e.target.value })}
              className="h-full w-full min-w-0 bg-transparent text-[14px] outline-none placeholder:text-slate-400"
            />
          </div>
          <MonthFilter month={filter.month ?? ''} overridden={Boolean(filter.from || filter.to)} onChange={(month) => props.onPatch({ month })} />
          <WorkDateRange from={filter.from} to={filter.to} onChange={(from, to) => props.onPatch({ from, to })} />
          <FilterPopover {...props} count={chips.length} onClearAll={clearAll} />
          <Button
            variant="outline"
            aria-label="Làm mới"
            title="Làm mới"
            onClick={props.onRefresh}
            disabled={props.refreshing}
            className="size-9 p-0 text-slate-600"
          >
            <RefreshCw className="size-4" />
          </Button>
        </div>
      </div>

      {chips.length ? (
        <div className="flex flex-wrap items-center gap-2" aria-label="Bộ lọc đang bật">
          {chips.map((c) => (
            <button
              key={c.key}
              type="button"
              onClick={() => clearChip(c.key)}
              aria-label={`Bỏ lọc ${c.label}`}
              className="inline-flex min-h-8 items-center gap-1.5 rounded-full bg-blue-50 px-3 py-1 text-left text-[13px] font-medium text-blue-800 hover:bg-blue-100"
            >
              <span className="break-words">{c.label}</span>
              <X className="size-3.5 shrink-0" aria-hidden="true" />
            </button>
          ))}
          <button type="button" onClick={clearAll} className="px-1 text-[13px] font-semibold text-slate-600 hover:text-slate-900 hover:underline">
            Xoá bộ lọc
          </button>
        </div>
      ) : null}
    </div>
  );
}

/**
 * Bộ chọn THÁNG của danh sách (theo ngày áp dụng của đơn): tháng trước / sau, chọn tháng bất kỳ và nút "Tất cả các tháng".
 * Khoảng "Ngày công" nhập tay thắng tháng (bộ chọn tháng mờ đi khi đó). Hai tab chờ luôn hiện mọi đơn chờ bất kể tháng.
 */
function MonthFilter({ month, overridden, onChange }: { month: string; overridden: boolean; onChange: (month: string) => void }) {
  return (
    <div
      role="group"
      aria-label="Tháng"
      title={overridden ? 'Đang dùng khoảng ngày công nhập tay thay cho tháng' : 'Lọc theo tháng áp dụng của đơn; đơn đang chờ ở tháng khác vẫn hiện ở hai tab chờ'}
      className={`flex items-center gap-1.5 ${overridden || !month ? 'opacity-60' : ''}`}
    >
      <MonthStepper month={month || currentMonthVn()} onChange={onChange} />
      <Button
        variant="outline"
        aria-pressed={!month}
        onClick={() => onChange(month ? '' : currentMonthVn())}
        className={`h-9 rounded-lg px-3 text-[13px] font-medium ${month ? '' : 'border-blue-600 bg-blue-50 text-blue-700'}`}
      >
        Tất cả các tháng
      </Button>
    </div>
  );
}

/**
 * Khoảng "Ngày công" ngay trên thanh trên: hai ô dd/MM/yyyy liền nhau và nút xoá khoảng. Lọc theo NGÀY ÁP DỤNG của đơn (ngày
 * nghỉ, làm thêm, công tác, giải trình), không phải ngày gửi; quy tắc giao khoảng nằm ở `filterApprovals`.
 */
function WorkDateRange({ from, to, onChange }: { from: string; to: string; onChange: (from: string, to: string) => void }) {
  return (
    <div role="group" aria-label="Ngày công" title={WORK_DATE_HINT} className="flex items-center gap-1.5">
      <CalendarRange className="size-4 shrink-0 text-slate-500" aria-hidden="true" />
      <span className="text-[13px] font-semibold text-slate-600">Ngày công</span>
      <div className="w-[132px]">
        <DatePickerInput aria-label="Ngày công từ" height={36} value={from} max={to || undefined} onChange={(v: string) => onChange(v, to)} />
      </div>
      <span aria-hidden="true" className="text-slate-400">
        —
      </span>
      <div className="w-[132px]">
        <DatePickerInput aria-label="Ngày công đến" height={36} value={to} min={from || undefined} onChange={(v: string) => onChange(from, v)} />
      </div>
      {from || to ? (
        <button
          type="button"
          aria-label="Xoá khoảng ngày công"
          title="Xoá khoảng ngày công"
          onClick={() => onChange('', '')}
          className="flex size-8 shrink-0 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-800"
        >
          <X className="size-4" />
        </button>
      ) : null}
    </div>
  );
}

/**
 * Nút "Bộ lọc" và hộp lọc gọn (rộng 320px): Phòng ban, Bước duyệt, Trạng thái. Đóng khi bấm ra ngoài hoặc bấm Esc.
 */
function FilterPopover(props: ApprovalFilterBarProps & { count: number; onClearAll: () => void }) {
  const { filter } = props;
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (e: MouseEvent) => {
      const target = e.target as Element | null;
      if (!target || wrapRef.current?.contains(target)) return;
      setOpen(false);
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('mousedown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);

  return (
    <div ref={wrapRef} className="relative">
      <Button
        variant="outline"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="h-9 gap-1.5 rounded-lg px-3 text-[13px] font-medium"
      >
        <ListFilter className="size-4" />
        Bộ lọc
        {props.count ? (
          <span className="flex size-5 items-center justify-center rounded-full bg-blue-600 text-[12px] font-bold text-white">{props.count}</span>
        ) : null}
      </Button>
      {open ? (
        <div
          role="dialog"
          aria-label="Bộ lọc nâng cao"
          className="fixed inset-x-3 top-40 z-40 space-y-2.5 rounded-xl border border-slate-200 bg-white p-3 shadow-xl sm:absolute sm:inset-x-auto sm:right-0 sm:top-full sm:mt-1.5 sm:w-[320px]"
        >
          <div>
            <span className={FIELD_LABEL}>Phòng ban</span>
            <SearchableSelect
              value={filter.department}
              height={36}
              onChange={(v) => props.onPatch({ department: v || '' })}
              clearable
              placeholder="Tất cả"
              options={props.departments.map((d) => ({ value: d, label: d }))}
            />
          </div>
          <div>
            <span className={FIELD_LABEL}>Bước duyệt</span>
            <SearchableSelect
              value={props.step}
              height={36}
              onChange={(v) => props.onStep(v || '')}
              clearable
              placeholder="Tất cả"
              options={props.stepOptions.map((name) => ({ value: name, label: name }))}
            />
          </div>
          <div>
            <span className={FIELD_LABEL}>Trạng thái</span>
            <SearchableSelect
              value={filter.status}
              height={36}
              onChange={(v) => props.onPatch({ status: v || '' })}
              clearable
              placeholder="Tất cả"
              options={Object.entries(states)
                .filter(([v]) => v !== 'PEER_CONFIRMED' && v !== 'CANCELLED')
                .map(([value, label]) => ({ value, label }))}
            />
          </div>
          <div className="flex items-center justify-between gap-2 pt-0.5">
            <button type="button" onClick={props.onClearAll} className="text-[13px] font-semibold text-slate-600 hover:text-slate-900 hover:underline">
              Xoá bộ lọc
            </button>
            <Button onClick={() => setOpen(false)} className="h-9 border-0 bg-blue-600 px-4 text-[13px] font-semibold text-white hover:bg-blue-700">
              Xong
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
