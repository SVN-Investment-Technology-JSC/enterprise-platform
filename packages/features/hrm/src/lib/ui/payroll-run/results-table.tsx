'use client';
import { useMemo, useState, type ReactNode } from 'react';
import { Search } from 'lucide-react';
import type { PayrollResultRow } from '../../payroll-run-model';
import { Input } from '../input';
import { SortableTable, type SortableColumn } from '../my-leave/sortable-table';
import { StatusPill } from '../settings-kit';
import { money } from './run-parts';

const fold = (v: string) =>
  v
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/g, 'd')
    .toLowerCase();

const signed = (value: number | null) =>
  value === null ? '—' : value === 0 ? '0 đ' : `${value > 0 ? '+' : '−'}${money(Math.abs(value))}`;

/**
 * Bảng kết quả lương theo nhân viên (SortableTable: sắp xếp, kéo cột, xuống dòng). Bấm một dòng mở diễn giải.
 * `selection`: thêm cột chọn để ghi nhận chi trả nhiều người; `extra`: cột thao tác cuối (vd ghi nhận chi trả từng người).
 */
export function PayrollResultsTable({
  rows,
  loading,
  adjustment,
  showPayment,
  onOpen,
  selection,
  extra,
}: {
  rows: readonly PayrollResultRow[];
  loading?: boolean;
  adjustment: boolean;
  showPayment?: boolean;
  onOpen: (row: PayrollResultRow) => void;
  selection?: { selected: ReadonlySet<string>; canSelect: (row: PayrollResultRow) => boolean; onToggle: (row: PayrollResultRow) => void };
  extra?: { label: string; width: number; render: (row: PayrollResultRow) => ReactNode };
}) {
  const [search, setSearch] = useState('');
  const visible = useMemo(() => {
    const q = fold(search.trim());
    return q ? rows.filter((r) => fold(`${r.name} ${r.unit}`).includes(q)) : rows;
  }, [rows, search]);
  const sum = (pick: (r: PayrollResultRow) => number) => visible.reduce((n, r) => n + pick(r), 0);

  const columns = useMemo(() => {
    const list: SortableColumn<PayrollResultRow>[] = [];
    if (selection)
      list.push({
        key: 'select',
        label: 'Chọn',
        width: 64,
        min: 56,
        sortValue: (r) => (selection.selected.has(r.totalId) ? 1 : 0),
        render: (r) =>
          selection.canSelect(r) ? (
            <input
              type="checkbox"
              aria-label={`Chọn ${r.name}`}
              className="size-4 cursor-pointer accent-blue-600"
              checked={selection.selected.has(r.totalId)}
              onClick={(e) => e.stopPropagation()}
              onChange={() => selection.onToggle(r)}
            />
          ) : null,
      });
    list.push(
      {
        key: 'name',
        label: 'Nhân viên',
        width: 190,
        sortValue: (r) => r.name,
        render: (r) => <span className="font-semibold text-blue-800">{r.name}</span>,
      },
      { key: 'unit', label: 'Đơn vị', width: 150, sortValue: (r) => r.unit, render: (r) => <span className="text-slate-600">{r.unit}</span> },
      {
        key: 'workdays',
        label: 'Công hưởng lương',
        width: 110,
        align: 'right',
        sortValue: (r) => r.workdays,
        render: (r) => (r.workdays === null ? '—' : r.workdays.toLocaleString('vi-VN')),
      },
      { key: 'base', label: 'Lương', width: 130, align: 'right', sortValue: (r) => r.basePay, render: (r) => money(r.basePay) },
      { key: 'allowance', label: 'Phụ cấp', width: 120, align: 'right', sortValue: (r) => r.allowance, render: (r) => money(r.allowance) },
      { key: 'ot', label: 'Tăng ca', width: 120, align: 'right', sortValue: (r) => r.overtime, render: (r) => money(r.overtime) },
      {
        key: 'gross',
        label: 'Tổng thu nhập',
        width: 140,
        align: 'right',
        sortValue: (r) => r.gross,
        render: (r) => <span className="font-semibold">{money(r.gross)}</span>,
      },
      {
        key: 'deductions',
        label: 'Khấu trừ',
        width: 130,
        align: 'right',
        sortValue: (r) => r.deductions,
        render: (r) => <span className="text-rose-700">{money(r.deductions)}</span>,
      },
      {
        key: 'net',
        label: 'Thực lĩnh',
        width: 140,
        align: 'right',
        sortValue: (r) => r.net,
        render: (r) => <span className="font-bold text-emerald-700">{money(r.net)}</span>,
      },
    );
    if (adjustment)
      list.push({
        key: 'delta',
        label: 'Chênh lệch',
        width: 130,
        align: 'right',
        sortValue: (r) => r.delta,
        render: (r) => (
          <span className={`font-semibold ${(r.delta ?? 0) > 0 ? 'text-emerald-700' : (r.delta ?? 0) < 0 ? 'text-rose-700' : 'text-slate-500'}`}>
            {signed(r.delta)}
          </span>
        ),
      });
    if (showPayment)
      list.push({
        key: 'paid',
        label: 'Chi trả',
        width: 120,
        sortValue: (r) => (r.paid ? 1 : 0),
        render: (r) =>
          r.paid ? (
            <StatusPill tone="green">Đã chi trả</StatusPill>
          ) : adjustment && (r.delta ?? 0) === 0 ? (
            <span className="text-slate-400">Không chênh lệch</span>
          ) : (
            <StatusPill tone="amber">Chưa chi trả</StatusPill>
          ),
      });
    if (extra) list.push({ key: 'extra', label: extra.label, width: extra.width, sortValue: () => null, render: extra.render });
    return list;
  }, [selection, adjustment, showPayment, extra]);

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="relative w-full max-w-sm">
          <Search aria-hidden="true" className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-slate-400" />
          <Input
            aria-label="Tìm nhân viên trong bảng lương"
            placeholder="Tìm nhân viên hoặc đơn vị..."
            className="h-9 pl-9 text-[13px]"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <p className="text-[12px] text-slate-600" data-testid="payroll-results-summary">
          {visible.length} người · Tổng thu nhập <b>{money(sum((r) => r.gross))}</b> · Thực lĩnh{' '}
          <b className="text-emerald-700">{money(sum((r) => r.net))}</b>
          {adjustment ? (
            <>
              {' '}
              · Chênh lệch <b>{signed(sum((r) => r.delta ?? 0))}</b>
            </>
          ) : null}
        </p>
      </div>
      <SortableTable
        label="Kết quả lương theo nhân viên"
        testId="payroll-results"
        columns={columns}
        rows={visible}
        rowKey={(r) => r.totalId}
        loading={loading}
        empty="Chưa có kết quả. Bấm Tính lương để tính."
        onRowClick={onOpen}
      />
    </div>
  );
}
