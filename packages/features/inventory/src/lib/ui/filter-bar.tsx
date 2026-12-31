'use client';

import { SearchableSelect } from '@enterprise-platform/shared-ui';
import { DatePickerInput } from '@enterprise-platform/shared-ui/date-picker';
import { RotateCcw, Search } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from './cn';
import { Button } from './button';
import { Input } from './input';
import { SELECT_CLASS } from './select-class';

/**
 * Thanh lọc chuẩn đặt trên đầu bảng của mọi màn Bảo trì: một hàng (tự xuống dòng khi hẹp), ô cao 36px, bo góc 6px,
 * nền xám nhạt, cách nhau 10px. Thứ tự: ô tìm, nút lọc nhanh, các ô chọn, ngày, rồi "Xoá bộ lọc".
 */
export function FilterBar({ children, className }: { readonly children: ReactNode; readonly className?: string }) {
  return <div className={cn('flex flex-wrap items-center gap-2.5 border-b border-border bg-muted/40 px-4 py-3', className)}>{children}</div>;
}

/** Ô tìm kiếm có biểu tượng kính lúp. */
export function FilterSearch(props: {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly placeholder: string;
  readonly 'aria-label': string;
  readonly className?: string;
  readonly onCommit?: (value: string) => void;
  readonly type?: 'search' | 'text';
}) {
  return (
    <div className={cn('relative min-w-[200px] max-w-[340px] flex-1 basis-60', props.className)}>
      <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-slate-400" aria-hidden="true" />
      <Input
        type={props.type ?? 'search'}
        className="h-9 rounded-md pl-8 text-sm"
        placeholder={props.placeholder}
        aria-label={props['aria-label']}
        value={props.value}
        onChange={(event) => props.onChange(event.target.value)}
        onKeyDown={props.onCommit ? (event) => {
          if (event.key === 'Enter') props.onCommit?.((event.target as HTMLInputElement).value);
        } : undefined}
        onBlur={props.onCommit ? (event) => props.onCommit?.(event.target.value) : undefined}
      />
    </div>
  );
}

export interface FilterChipOption<K extends string> {
  readonly id: K;
  readonly label: string;
  readonly count?: number;
  /** Nhấn mạnh (viền đỏ) khi chưa chọn, ví dụ "Quá hạn" đang có việc. */
  readonly alert?: boolean;
}

/** Nhóm nút lọc nhanh (chọn một). Nút đang chọn nền xanh nhạt, chữ xanh đậm; số đếm là chữ phụ. */
export function FilterChips<K extends string>(props: {
  readonly 'aria-label': string;
  readonly options: readonly FilterChipOption<K>[];
  readonly value: K;
  readonly onChange: (id: K) => void;
}) {
  return (
    <div role="group" aria-label={props['aria-label']} className="flex flex-wrap gap-1.5">
      {props.options.map((chip) => (
        <button
          key={chip.id}
          type="button"
          aria-pressed={props.value === chip.id}
          className={cn(
            'inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-md border px-3 text-sm transition-colors',
            props.value === chip.id ? 'border-blue-600 bg-blue-50 font-semibold text-blue-800' : 'border-border bg-white text-slate-700 hover:bg-slate-50',
            chip.alert && props.value !== chip.id && 'border-red-200 text-red-700',
          )}
          onClick={() => props.onChange(chip.id)}
        >
          {chip.label}
          {chip.count !== undefined ? <span className="text-xs tabular-nums text-slate-500">{chip.count}</span> : null}
        </button>
      ))}
    </div>
  );
}

/** Ô chọn gọn của thanh lọc; dòng đầu của `options` là "Mọi …" nên không cần nhãn phía trên. */
export function FilterSelect(props: {
  readonly 'aria-label': string;
  readonly value: string;
  readonly options: readonly { readonly value: string; readonly label: string }[];
  readonly onChange: (value: string) => void;
  /** Hiện ô tìm trong danh sách (danh sách dài). */
  readonly searchable?: boolean;
  readonly className?: string;
}) {
  return (
    <div role="group" aria-label={props['aria-label']} className={cn('w-[170px] shrink-0', props.className)}>
      <SearchableSelect
        className={SELECT_CLASS}
        height={36}
        searchInDropdown
        hideDropdownSearch={!props.searchable}
        clearable={false}
        value={props.value}
        options={props.options}
        onChange={(next) => props.onChange(next ?? '')}
      />
    </div>
  );
}

/** Khoảng ngày (từ - đến), hai ô chọn ngày cùng chiều cao với các ô khác của thanh lọc. */
export function FilterDateRange(props: {
  readonly fromLabel: string;
  readonly toLabel: string;
  readonly from: string;
  readonly to: string;
  readonly onFromChange: (value: string) => void;
  readonly onToChange: (value: string) => void;
}) {
  return (
    <div className="flex shrink-0 items-center gap-1.5">
      <div className="w-[140px]">
        <DatePickerInput height={36} placeholder="Từ ngày" aria-label={props.fromLabel} value={props.from} onChange={(value) => props.onFromChange(value || '')} />
      </div>
      <span className="text-sm text-slate-400" aria-hidden="true">
        →
      </span>
      <div className="w-[140px]">
        <DatePickerInput height={36} placeholder="Đến ngày" aria-label={props.toLabel} value={props.to} onChange={(value) => props.onToChange(value || '')} />
      </div>
    </div>
  );
}

/** Nút "Xoá bộ lọc" cuối thanh lọc. */
export function FilterReset({ onClick }: { readonly onClick: () => void }) {
  return (
    <Button type="button" variant="outline" size="lg" className="shrink-0 rounded-md px-2.5" aria-label="Xoá bộ lọc" title="Xoá bộ lọc" onClick={onClick}>
      <RotateCcw size={14} aria-hidden="true" />
      Xoá lọc
    </Button>
  );
}
