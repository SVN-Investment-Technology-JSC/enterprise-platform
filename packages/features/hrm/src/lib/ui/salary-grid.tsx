'use client';
import { useRef, useState, type ClipboardEvent, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { ChevronDown, ChevronUp, ChevronsUpDown, Loader2 } from 'lucide-react';
import type { HrmSalaryTableRow } from '@enterprise-platform/contracts-hrm';
import { VnNumberInput } from '@enterprise-platform/shared-ui';
import { allowanceUnit, allowanceValue, grid, groupSpans, type GridColumn, type GridSort } from '../salary-table-model';

export type CellStatus = 'dirty' | 'saving' | 'error';
export interface CellState {
  /** Giá trị đang gõ (dạng chuẩn "500000" hoặc rỗng = bỏ phần nhập riêng). */
  readonly draft: string;
  readonly status: CellStatus;
  readonly error?: string;
}

interface Props {
  readonly columns: readonly GridColumn[];
  readonly rows: readonly HrmSalaryTableRow[];
  readonly totals: Record<string, number>;
  readonly sort: GridSort | null;
  readonly onSort: (next: GridSort | null) => void;
  readonly selected: ReadonlySet<string>;
  readonly onToggleRow: (id: string) => void;
  readonly onToggleAll: (checked: boolean) => void;
  /** Có quyền sửa (lương cơ bản trên bảng, chọn nhiều dòng, nút Thay đổi lương). */
  readonly canEdit: boolean;
  /** Tenant tính lương theo chính sách: ô phụ cấp mới sửa được. */
  readonly canEditAllowance: boolean;
  readonly cells: ReadonlyMap<string, CellState>;
  readonly onDraft: (row: HrmSalaryTableRow, col: GridColumn, canonical: string) => void;
  readonly onCommit: (row: HrmSalaryTableRow, col: GridColumn) => void;
  readonly onRevert: (row: HrmSalaryTableRow, col: GridColumn) => void;
  readonly onPasteBlock: (row: HrmSalaryTableRow, col: GridColumn, text: string) => void;
  readonly onOpen: (row: HrmSalaryTableRow) => void;
  readonly onChangeSalary: (row: HrmSalaryTableRow) => void;
  readonly loading: boolean;
  readonly empty: string;
}

export const cellKey = (employeeId: string, colId: string) => `${employeeId}|${colId}`;
const CHECK_W = 36;
const ACTION_W = 92;
const MIN_W = 70;

/**
 * Lưới nhân viên x cột kiểu bảng tính: tiêu đề nhóm gộp, tiêu đề cố định khi cuộn, cột Nhân viên và Lương cơ bản cố định bên trái,
 * kéo mép tiêu đề để đổi độ rộng, ô tự xuống dòng, dòng tổng cố định ở cuối. Ô sửa được là ô nhập số: Enter lưu và xuống dòng,
 * Esc huỷ, dán nhiều ô từ Excel.
 */
export function SalaryGrid(p: Props) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [widths, setWidths] = useState<Record<string, number>>({});
  const widthOf = (c: GridColumn) => widths[c.id] ?? c.width;
  const lead = p.canEdit ? CHECK_W : 0;
  const tail = p.canEdit ? ACTION_W : 0;
  const tableWidth = lead + tail + p.columns.reduce((s, c) => s + widthOf(c), 0);

  // Vị trí dính trái: ô chọn, rồi các cột đánh dấu dính theo thứ tự.
  const left = new Map<string, number>();
  let offset = lead;
  for (const c of p.columns)
    if (c.sticky) {
      left.set(c.id, offset);
      offset += widthOf(c);
    }

  const startResize = (event: ReactPointerEvent<HTMLElement>, c: GridColumn) => {
    event.preventDefault();
    event.stopPropagation();
    const handle = event.currentTarget;
    const startX = event.clientX;
    const startW = widthOf(c);
    handle.setPointerCapture?.(event.pointerId);
    const move = (e: PointerEvent) => setWidths((w) => ({ ...w, [c.id]: Math.max(MIN_W, Math.round(startW + e.clientX - startX)) }));
    const stop = (e: PointerEvent) => {
      handle.releasePointerCapture?.(e.pointerId);
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', stop);
      handle.removeEventListener('pointercancel', stop);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', stop);
    handle.addEventListener('pointercancel', stop);
  };
  const resizeByKey = (event: KeyboardEvent<HTMLElement>, c: GridColumn) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    setWidths((w) => ({ ...w, [c.id]: Math.max(MIN_W, widthOf(c) + (event.key === 'ArrowRight' ? 16 : -16)) }));
  };

  const toggleSort = (id: string) =>
    p.onSort(p.sort?.id !== id ? { id, direction: 'asc' } : p.sort.direction === 'asc' ? { id, direction: 'desc' } : null);

  const focusCell = (rowId: string | undefined, colId: string) => {
    if (!rowId) return;
    const el = wrapRef.current?.querySelector<HTMLInputElement>(`[data-cell="${cellKey(rowId, colId)}"]`);
    el?.focus();
    el?.select();
  };

  const stickyStyle = (c: GridColumn) => (left.has(c.id) ? { position: 'sticky' as const, left: left.get(c.id) } : undefined);
  const allChecked = p.rows.length > 0 && p.rows.every((r) => p.selected.has(r.employeeId));

  const editableCell = (c: GridColumn, r: HrmSalaryTableRow) => {
    if (!c.edit || !p.canEdit) return false;
    if (c.edit.kind === 'base') return true;
    return p.canEditAllowance && !r.ownLocked;
  };

  const renderCell = (c: GridColumn, r: HrmSalaryTableRow, index: number) => {
    if (c.id === 'name')
      return (
        <div className="leading-tight">
          <span className="font-semibold text-slate-900">{r.fullName}</span>
          {r.employeeCode ? <span className="ml-1.5 text-[11px] text-slate-400">{r.employeeCode}</span> : null}
        </div>
      );
    if (c.id === 'upcoming') return r.upcoming ? <span className="text-amber-800">{c.text(r)}</span> : null;
    if (c.edit && editableCell(c, r)) {
      const key = cellKey(r.employeeId, c.id);
      const state = p.cells.get(key);
      const allowance = c.edit.kind === 'allowance' ? r.allowances.find((a) => a.payItemId === (c.edit as { payItemId: string }).payItemId) : undefined;
      const current = c.edit.kind === 'base' ? (r.current?.baseSalary ?? null) : allowanceValue(allowance);
      const shared = c.edit.kind === 'allowance' && allowance && !allowance.own;
      const value = state ? state.draft : current === null ? '' : String(current);
      const unit = c.edit.kind === 'allowance' && !state ? allowanceUnit(allowance) : '';
      const tone =
        state?.status === 'error'
          ? 'border-red-400 bg-red-50'
          : state?.status === 'dirty'
            ? 'border-amber-400 bg-amber-50'
            : 'border-transparent bg-sky-50/60 hover:border-slate-300';
      return (
        <div
          className="flex items-center gap-1"
          onClick={(e) => e.stopPropagation()}
          onPasteCapture={(e: ClipboardEvent<HTMLDivElement>) => {
            const text = e.clipboardData.getData('text');
            if (/[\t\n]/.test(text.trim())) {
              e.preventDefault();
              e.stopPropagation();
              p.onPasteBlock(r, c, text);
            }
          }}
        >
          <VnNumberInput
            data-cell={key}
            aria-label={`${c.label} của ${r.fullName}`}
            title={state?.error ?? (shared ? 'Theo chính sách chung; nhập số để đặt riêng cho người này' : undefined)}
            value={value}
            maxDecimals={0}
            disabled={state?.status === 'saving'}
            placeholder={c.edit.kind === 'allowance' ? '-' : ''}
            onChange={(v) => p.onDraft(r, c, v)}
            onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                p.onCommit(r, c);
                focusCell(p.rows[index + 1]?.employeeId, c.id);
              } else if (e.key === 'Escape') {
                p.onRevert(r, c);
                (e.target as HTMLInputElement).blur();
              }
            }}
            className={`h-7 w-full min-w-0 rounded border px-1.5 text-right text-xs tabular-nums outline-none focus:border-blue-600 focus:bg-white ${tone} ${shared && !state ? 'text-slate-400' : 'text-slate-900'}`}
            style={{ textAlign: 'right' }}
          />
          {state?.status === 'saving' ? <Loader2 aria-label="Đang lưu" className="size-3 shrink-0 animate-spin text-blue-600" /> : null}
          {unit ? <span className="shrink-0 text-[10px] text-slate-500">{unit}</span> : null}
        </div>
      );
    }
    const text = c.text(r);
    const error = c.key ? r.valueErrors?.[c.key] : undefined;
    if (error) return <span className="text-red-700" title={error}>Lỗi</span>;
    const allowance = c.edit?.kind === 'allowance' ? r.allowances.find((a) => a.payItemId === (c.edit as { payItemId: string }).payItemId) : undefined;
    return (
      <span className={c.formula ? 'text-slate-700' : undefined}>
        {text}
        {allowanceUnit(allowance) ? <span className="ml-1 text-[10px] text-slate-500">{allowanceUnit(allowance)}</span> : null}
      </span>
    );
  };

  return (
    <div ref={wrapRef} className="max-h-[calc(100dvh-240px)] min-h-[240px] overflow-auto rounded-lg border border-slate-200 bg-white">
      <table aria-label="Mức lương nhân viên" data-testid="salary-grid" className="border-collapse text-xs" style={{ tableLayout: 'fixed', width: tableWidth, minWidth: '100%' }}>
        <colgroup>
          {p.canEdit ? <col style={{ width: CHECK_W }} /> : null}
          {p.columns.map((c) => (
            <col key={c.id} style={{ width: widthOf(c) }} />
          ))}
          {p.canEdit ? <col style={{ width: ACTION_W }} /> : null}
        </colgroup>
        <thead className="text-slate-600">
          <tr>
            {p.canEdit ? <th className="sticky top-0 z-30 border-b border-slate-200 bg-slate-100" style={{ left: 0, height: 28 }} /> : null}
            {groupSpans(p.columns).map((g, i) => (
              <th
                key={`${g.group}-${i}`}
                colSpan={g.span}
                scope="colgroup"
                className="sticky top-0 z-20 h-7 border-x border-b border-slate-200 bg-slate-100 px-2 text-center text-[11px] font-bold uppercase tracking-wide text-slate-500"
              >
                {g.group}
              </th>
            ))}
            {p.canEdit ? <th className="sticky top-0 z-20 border-b border-slate-200 bg-slate-100" /> : null}
          </tr>
          <tr>
            {p.canEdit ? (
              <th className="sticky z-30 border-b border-slate-200 bg-slate-50 px-2" style={{ top: 28, left: 0 }}>
                <input type="checkbox" aria-label="Chọn tất cả dòng đang hiện" checked={allChecked} onChange={(e) => p.onToggleAll(e.target.checked)} className="size-4 accent-blue-600" />
              </th>
            ) : null}
            {p.columns.map((c) => {
              const active = p.sort?.id === c.id ? p.sort.direction : null;
              const Icon = active === 'asc' ? ChevronUp : active === 'desc' ? ChevronDown : ChevronsUpDown;
              const sticky = left.has(c.id);
              return (
                <th
                  key={c.id}
                  scope="col"
                  aria-sort={active === 'asc' ? 'ascending' : active === 'desc' ? 'descending' : 'none'}
                  className={`sticky border-b border-slate-200 bg-slate-50 px-2 py-1.5 text-[12px] font-bold ${sticky ? 'z-30' : 'z-20'}`}
                  style={{ top: 28, ...(sticky ? { left: left.get(c.id) } : {}) }}
                >
                  <button
                    type="button"
                    onClick={() => toggleSort(c.id)}
                    className={`inline-flex w-full items-center gap-1 font-bold outline-none hover:text-slate-900 focus-visible:ring-2 focus-visible:ring-blue-400 ${c.align === 'right' ? 'justify-end text-right' : 'text-left'}`}
                  >
                    <span className="whitespace-normal break-words">
                      {c.label}
                      {c.formula ? <span className="ml-1 font-mono text-[10px] font-normal text-violet-600">fx</span> : null}
                    </span>
                    <Icon aria-hidden="true" className={`size-3 shrink-0 ${active ? 'text-blue-600' : 'text-slate-300'}`} />
                  </button>
                  <span
                    role="separator"
                    aria-orientation="vertical"
                    aria-label={`Đổi độ rộng cột ${c.label}`}
                    tabIndex={0}
                    onPointerDown={(e) => startResize(e, c)}
                    onKeyDown={(e) => resizeByKey(e, c)}
                    onDoubleClick={() => setWidths((w) => Object.fromEntries(Object.entries(w).filter(([id]) => id !== c.id)))}
                    className="absolute right-0 top-0 z-10 flex h-full w-3 cursor-col-resize touch-none items-center justify-center outline-none hover:bg-blue-100/60 focus-visible:bg-blue-100 [&>i]:h-4 [&>i]:w-px [&>i]:bg-slate-300"
                  >
                    <i />
                  </span>
                </th>
              );
            })}
            {p.canEdit ? <th className="sticky z-20 border-b border-slate-200 bg-slate-50" style={{ top: 28 }} /> : null}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100 text-slate-800">
          {p.loading ? (
            <tr>
              <td colSpan={p.columns.length + (p.canEdit ? 2 : 0)} className="px-3 py-8 text-center text-slate-400">
                Đang tải...
              </td>
            </tr>
          ) : p.rows.length === 0 ? (
            <tr>
              <td colSpan={p.columns.length + (p.canEdit ? 2 : 0)} className="px-3 py-8 text-center text-slate-500">
                {p.empty}
              </td>
            </tr>
          ) : (
            p.rows.map((r, index) => (
              <tr
                key={r.employeeId}
                tabIndex={0}
                onClick={() => p.onOpen(r)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && e.target === e.currentTarget) p.onOpen(r);
                }}
                className="group cursor-pointer outline-none hover:bg-blue-50/40 focus-visible:bg-blue-50"
              >
                {p.canEdit ? (
                  <td className="sticky z-10 bg-white px-2 align-middle group-hover:bg-blue-50" style={{ left: 0 }} onClick={(e) => e.stopPropagation()}>
                    <input type="checkbox" aria-label={`Chọn ${r.fullName}`} checked={p.selected.has(r.employeeId)} onChange={() => p.onToggleRow(r.employeeId)} className="size-4 accent-blue-600" />
                  </td>
                ) : null}
                {p.columns.map((c) => (
                  <td
                    key={c.id}
                    className={`whitespace-normal break-words px-2 py-1 align-middle leading-tight ${c.align === 'right' ? 'text-right tabular-nums' : 'text-left'} ${left.has(c.id) ? 'z-10 bg-white group-hover:bg-blue-50' : ''}`}
                    style={stickyStyle(c)}
                  >
                    {renderCell(c, r, index)}
                  </td>
                ))}
                {p.canEdit ? (
                  <td className="px-2 py-1 align-middle" onClick={(e) => e.stopPropagation()}>
                    <button type="button" aria-label="Thay đổi lương" title={`Thay đổi lương của ${r.fullName}`} onClick={() => p.onChangeSalary(r)} className="rounded-md border border-slate-300 bg-white px-2 py-0.5 text-[11px] font-semibold text-slate-700 hover:border-blue-600 hover:text-blue-700">
                      Đổi lương
                    </button>
                  </td>
                ) : null}
              </tr>
            ))
          )}
        </tbody>
        {!p.loading && p.rows.length > 0 ? (
          <tfoot>
            <tr className="font-bold text-slate-900">
              {p.canEdit ? <td className="sticky bottom-0 z-20 border-t border-slate-300 bg-slate-100" style={{ left: 0 }} /> : null}
              {p.columns.map((c, i) => (
                <td
                  key={c.id}
                  data-testid={`total-${c.id}`}
                  className={`sticky bottom-0 border-t border-slate-300 bg-slate-100 px-2 py-1.5 ${c.align === 'right' ? 'text-right tabular-nums' : 'text-left'} ${left.has(c.id) ? 'z-30' : 'z-20'}`}
                  style={left.has(c.id) ? { left: left.get(c.id) } : undefined}
                >
                  {i === 0 ? `Tổng (${p.rows.length})` : c.id in p.totals ? grid(p.totals[c.id]) : ''}
                </td>
              ))}
              {p.canEdit ? <td className="sticky bottom-0 z-20 border-t border-slate-300 bg-slate-100" /> : null}
            </tr>
          </tfoot>
        ) : null}
      </table>
    </div>
  );
}
