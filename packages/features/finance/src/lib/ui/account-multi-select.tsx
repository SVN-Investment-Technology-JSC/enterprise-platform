'use client';

import { useMemo, useState } from 'react';
import { Checkbox, Popover } from 'antd';
import { ChevronDown, Search, X } from 'lucide-react';
import { removeVietnameseTones } from '@enterprise-platform/shared-ui';
import { cn } from '../utils';

export interface AccountOption {
  readonly id: string;
  readonly name: string;
}

/** Nhãn ô chọn: trống là mọi tài khoản, 1–2 tài khoản hiện tên, nhiều hơn hiện số lượng. */
export function accountSelectionLabel(options: readonly AccountOption[], selected: readonly string[]): string {
  if (selected.length === 0) return 'Mọi tài khoản';
  const names = selected.map((id) => options.find((option) => option.id === id)?.name).filter((name): name is string => Boolean(name));
  if (names.length === 0) return 'Mọi tài khoản';
  return names.length <= 2 ? names.join(', ') : `${names.length} tài khoản`;
}

/**
 * Chọn MỘT HAY NHIỀU tài khoản cho báo cáo. Không chọn gì = mọi tài khoản (mặc định). Bấm ra ngoài thì đóng.
 */
export function AccountMultiSelect({
  options,
  value,
  onChange,
  className,
}: {
  options: readonly AccountOption[];
  value: readonly string[];
  onChange: (ids: string[]) => void;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const chosen = useMemo(() => new Set(value), [value]);
  const shown = useMemo(() => {
    const needle = removeVietnameseTones(query.trim().toLowerCase());
    return needle ? options.filter((option) => removeVietnameseTones(option.name.toLowerCase()).includes(needle)) : options;
  }, [options, query]);
  const label = accountSelectionLabel(options, value);

  const toggle = (id: string, on: boolean) => {
    const next = options.map((option) => option.id).filter((optionId) => (optionId === id ? on : chosen.has(optionId)));
    // Chọn đủ mọi tài khoản thì coi như "Mọi tài khoản" (gọn, và tài khoản mới mở sau này cũng được tính).
    onChange(next.length === options.length ? [] : next);
  };

  const content = (
    <div className="w-64">
      {options.length > 6 ? (
        <label className="mb-2 flex h-8 items-center gap-1.5 rounded-md border border-slate-200 px-2">
          <Search aria-hidden className="h-3.5 w-3.5 text-slate-400" />
          <input
            type="search"
            aria-label="Tìm tài khoản"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Tìm tài khoản"
            className="min-w-0 flex-1 bg-transparent text-sm outline-none"
          />
        </label>
      ) : null}
      <Checkbox checked={value.length === 0} onChange={() => onChange([])} className="mb-1 font-medium">
        Mọi tài khoản
      </Checkbox>
      <ul role="group" aria-label="Tài khoản" className="max-h-72 space-y-1 overflow-y-auto border-t border-slate-100 pt-1">
        {shown.map((option) => (
          <li key={option.id}>
            <Checkbox checked={chosen.has(option.id)} onChange={(event) => toggle(option.id, event.target.checked)}>
              {option.name}
            </Checkbox>
          </li>
        ))}
        {shown.length === 0 ? <li className="py-2 text-xs text-slate-500">Không có tài khoản phù hợp</li> : null}
      </ul>
    </div>
  );

  return (
    <div className={cn('relative w-full', className)}>
      <Popover trigger="click" placement="bottomLeft" open={open} onOpenChange={setOpen} content={content} arrow={false}>
        <button
          type="button"
          aria-label={`Tài khoản: ${label}`}
          aria-haspopup="dialog"
          aria-expanded={open}
          title={label}
          className={cn(
            'flex h-8 w-full items-center gap-1 rounded-md border border-slate-200 bg-white pl-2 pr-7 text-left text-sm hover:border-slate-300',
            value.length === 0 ? 'text-slate-500' : 'text-slate-900',
          )}
        >
          <span className="min-w-0 flex-1 truncate">{label}</span>
        </button>
      </Popover>
      {value.length > 0 ? (
        <button
          type="button"
          aria-label="Bỏ lọc tài khoản"
          title="Bỏ lọc, xem mọi tài khoản"
          onClick={() => onChange([])}
          className="absolute right-1 top-1.5 grid h-5 w-5 place-items-center rounded text-slate-400 hover:bg-slate-100 hover:text-slate-700"
        >
          <X aria-hidden className="h-3.5 w-3.5" />
        </button>
      ) : (
        <ChevronDown aria-hidden className="pointer-events-none absolute right-2 top-2 h-4 w-4 text-slate-400" />
      )}
    </div>
  );
}
