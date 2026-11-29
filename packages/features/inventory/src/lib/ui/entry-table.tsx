import * as React from 'react';
import { cn } from './cn';

/**
 * Bảng NHẬP LIỆU trong form, hộp thoại, ngăn kéo (dòng hàng của phiếu, dòng kiểm kê, dòng yêu cầu vật tư...).
 * Không sắp xếp / phân trang như `DataTable`, nhưng cùng dáng với nó: tiêu đề `text-xs` chữ hoa `text-slate-600` nền
 * `bg-slate-50`, ô `text-sm text-slate-800`, viền và khoảng đệm giống nhau, chữ xuống dòng không cắt "…",
 * tiêu đề cột căn cùng với dữ liệu của cột (số căn phải).
 *
 * Bề rộng mỗi cột là bề rộng nhỏ nhất mong muốn (px); khung rộng hơn thì các cột nở đều theo tỷ lệ, hẹp hơn thì bảng
 * mới cuộn ngang. Chọn tổng bề rộng vừa khung hộp/ngăn kéo để không cuộn ngang vô nghĩa.
 */
export interface EntryColumn {
  readonly key: string;
  readonly header: React.ReactNode;
  readonly width: number;
  readonly align?: 'left' | 'right' | 'center';
  /** Đầu cột không hiện chữ (ví dụ cột nút xoá): vẫn đọc được bằng `label` với trình đọc màn hình. */
  readonly label?: string;
}

const ALIGN = { left: 'text-left', right: 'text-right', center: 'text-center' } as const;

export function EntryTable({
  columns,
  children,
  className,
  tableClassName,
  'aria-label': ariaLabel,
}: {
  readonly columns: readonly EntryColumn[];
  readonly children: React.ReactNode;
  /** Lớp của khung cuộn (ví dụ `max-h-64` để giới hạn chiều cao, đầu bảng dính trên cùng). */
  readonly className?: string;
  readonly tableClassName?: string;
  readonly 'aria-label': string;
}) {
  return (
    <div data-slot="entry-table" className={cn('min-h-0 max-w-full overflow-auto rounded-md border border-slate-200 bg-white', className)}>
      <table className={cn('w-full border-collapse text-left text-sm', tableClassName)} style={{ tableLayout: 'fixed' }} aria-label={ariaLabel}>
        <colgroup>
          {columns.map((column) => (
            <col key={column.key} style={{ width: column.width }} />
          ))}
        </colgroup>
        <thead className="sticky top-0 z-10 bg-slate-50">
          <tr>
            {columns.map((column) => (
              <th
                key={column.key}
                scope="col"
                className={cn('break-words border-b border-slate-200 px-2.5 py-2.5 align-bottom text-xs font-semibold uppercase tracking-wide text-slate-600', ALIGN[column.align ?? 'left'])}
              >
                {column.header ?? <span className="sr-only">{column.label}</span>}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

export function EntryRow({ className, ...props }: React.ComponentProps<'tr'>) {
  return <tr className={cn('border-b border-slate-100 last:border-b-0', className)} {...props} />;
}

export function EntryCell({ align = 'left', className, ...props }: React.ComponentProps<'td'> & { readonly align?: 'left' | 'right' | 'center' }) {
  return <td className={cn('break-words px-2.5 py-2 align-middle text-sm text-slate-800', ALIGN[align], className)} {...props} />;
}

/** Dòng báo trống của bảng nhập liệu, trải hết `colSpan` cột. */
export function EntryEmpty({ colSpan, children }: { readonly colSpan: number; readonly children: React.ReactNode }) {
  return (
    <tr>
      <td colSpan={colSpan} className="px-3 py-8 text-center text-sm text-slate-500">
        {children}
      </td>
    </tr>
  );
}

/** Ô nhập số trong bảng: cao 32px, căn phải, cùng viền với ô nhập khác. Dùng cùng `VnNumberInput`. */
export const ENTRY_NUMBER_INPUT_CLASS =
  'h-8 w-full min-w-0 rounded-md border border-slate-200 bg-white px-2 py-1 text-sm tabular-nums outline-none transition-colors placeholder:text-slate-400 focus-visible:border-blue-600 focus-visible:ring-2 focus-visible:ring-blue-100 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:opacity-60';
