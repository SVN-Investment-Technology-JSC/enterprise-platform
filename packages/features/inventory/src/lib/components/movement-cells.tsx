'use client';

import type { StockDocument } from '@enterprise-platform/contracts-inventory';
import type { ReactNode } from 'react';
import { formatNumber } from '../inventory-labels';
import type { MovementDirection } from '../inventory-overview.model';
import { cn } from '../ui/cn';
import type { DataColumn } from '../ui/data-table';

/**
 * Ô dùng chung của các bảng xuất/nhập: nhãn loại (chấm màu theo chiều + chữ, chỉ xuống dòng giữa các từ) và số lượng
 * căn phải (nhập xanh, xuất đỏ, điều chuyển xanh dương, điều chỉnh hổ phách). Ô số lượng CHỈ chứa số: đơn vị tính nằm ở
 * một cột "ĐVT" riêng đứng ngay sau (`unitColumn`), không nối chuỗi "36 Cái".
 */

const DIRECTION_DOT: Readonly<Record<MovementDirection, string>> = {
  in: 'bg-emerald-500',
  out: 'bg-red-500',
  transfer: 'bg-blue-500',
  adjust: 'bg-amber-500',
};

export const DIRECTION_TONE: Readonly<Record<MovementDirection, string>> = {
  in: 'text-emerald-700',
  out: 'text-red-700',
  transfer: 'text-blue-700',
  adjust: 'text-amber-700',
};

const DIRECTION_SIGN: Readonly<Record<MovementDirection, string>> = { in: '+', out: '−', transfer: '⇄ ', adjust: '± ' };

/** Nhãn loại giao dịch: một kiểu duy nhất cho mọi bảng. */
export function MovementTypeTag({ label, direction }: { label: string; direction: MovementDirection }) {
  return (
    <span className="inline-flex items-start gap-1.5 text-sm text-slate-800">
      <span className={cn('mt-1.5 inline-block size-2 flex-none rounded-full', DIRECTION_DOT[direction])} aria-hidden="true" />
      <span className="min-w-0">{label}</span>
    </span>
  );
}

/** Số lượng có dấu theo chiều, màu theo chiều. Chỉ có số: đơn vị đặt ở cột "ĐVT" riêng. */
export function QuantityText({ direction, value }: { direction: MovementDirection; value: number }) {
  return (
    <span className={cn('font-semibold tabular-nums', DIRECTION_TONE[direction])}>
      {DIRECTION_SIGN[direction]}
      {formatNumber(Math.abs(value))}
    </span>
  );
}

/**
 * Nhãn đơn vị nhỏ cạnh một con số ở nơi KHÔNG phải bảng (thẻ số liệu, khối tóm tắt, danh sách): là phần tử riêng,
 * không nối vào chuỗi số.
 */
export function UnitTag({ unit, className }: { unit?: string | null; className?: string }) {
  if (!unit) return null;
  return <span className={cn('ml-1 text-xs font-medium text-slate-500', className)}>{unit}</span>;
}

/** Nhãn ĐVT khi các dòng của một phiếu không cùng một đơn vị (chi tiết xem ở ngăn kéo của phiếu). */
export const MIXED_UNIT_LABEL = 'nhiều ĐVT';

/** Ô ĐVT chuẩn: chữ căn trái, `text-sm text-slate-600`; trống thì "—". */
export function UnitCell({ unit, mixed }: { unit?: string | null; mixed?: boolean }) {
  if (mixed) {
    return (
      <span className="text-sm text-slate-600" title="Phiếu có nhiều đơn vị tính, xem chi tiết từng dòng ở ngăn kéo">
        {MIXED_UNIT_LABEL}
      </span>
    );
  }
  return <span className="text-sm text-slate-600">{unit || '—'}</span>;
}

/**
 * Cột "ĐVT" riêng của mọi bảng có cột số lượng: đặt ngay sau cột số (hoặc ngay sau cột Vật tư khi bảng có nhiều cột số
 * cùng đơn vị), sắp xếp được theo chữ.
 */
export function unitColumn<T>(getUnit: (row: T) => string | null | undefined, options: { key?: string; isMixed?: (row: T) => boolean } = {}): DataColumn<T> {
  return {
    key: options.key ?? 'unit',
    header: 'ĐVT',
    width: 76,
    minWidth: 72,
    sortValue: (row) => (options.isMixed?.(row) ? MIXED_UNIT_LABEL : (getUnit(row) ?? '')),
    render: (row) => <UnitCell unit={getUnit(row)} mixed={options.isMixed?.(row)} />,
  };
}

/**
 * Tổng số lượng các dòng của chứng từ. Đơn vị chỉ có khi mọi dòng cùng một đơn vị; nếu các dòng khác đơn vị thì `mixed`
 * (không nên hiện số tổng vì cộng gộp nhiều đơn vị không có nghĩa). `total` luôn là tổng thô, dùng để sắp xếp.
 */
export function documentQuantity(document: Pick<StockDocument, 'lines'>): { total: number; unit?: string; mixed: boolean } {
  const total = document.lines.reduce((sum, line) => sum + line.quantity, 0);
  const units = new Set(document.lines.map((line) => line.unit ?? ''));
  const unit = units.size === 1 ? [...units][0] || undefined : undefined;
  return { total, unit, mixed: units.size > 1 };
}

/** Ô số tổng của phiếu nhiều dòng: "—" khi các dòng khác đơn vị. */
export function DocumentQuantityText({ direction, document }: { direction: MovementDirection; document: Pick<StockDocument, 'lines'> }) {
  const { total, mixed } = documentQuantity(document);
  if (mixed) return <span className="text-slate-500">—</span>;
  return <QuantityText direction={direction} value={total} />;
}

/** Đầu khung danh sách: tiêu đề + dòng đếm bên trái, nút (Tải lại, nút chính) bên phải. */
export function ListHeader({ title, subtitle, children }: { title: string; subtitle?: string; children?: ReactNode }) {
  return (
    <header className="flex flex-none flex-wrap items-center justify-between gap-3 px-4 py-3">
      <div className="flex min-w-0 flex-col">
        <h2 className="m-0 text-base font-bold tracking-tight text-slate-900">{title}</h2>
        {subtitle ? <span className="text-sm tabular-nums text-slate-500">{subtitle}</span> : null}
      </div>
      <div className="flex flex-wrap items-center gap-2">{children}</div>
    </header>
  );
}

/** Ngày ở dòng trên, giờ ở dòng dưới (chữ phụ): cột thời gian gọn mà không cắt chữ. */
export function DateTimeCell({ value, format }: { value?: string; format: (value?: string) => string }) {
  const text = format(value);
  const split = text.indexOf(' ');
  if (split < 0) return <>{text}</>;
  return (
    <span className="flex flex-col">
      <span>{text.slice(0, split)}</span>
      <span className="text-xs text-slate-500">{text.slice(split + 1)}</span>
    </span>
  );
}
