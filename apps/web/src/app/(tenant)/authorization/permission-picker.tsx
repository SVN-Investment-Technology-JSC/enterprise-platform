'use client';

import { memo, useCallback, useId, useMemo, useRef, useState } from 'react';
import { Search, X, Check, CheckSquare, Square } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { searchText } from './authorization-client';

type PermissionOption = {
  id: string;
  label: string;
  description?: string;
  disabled?: boolean;
  group?: string;
};

interface PermissionRowProps {
  readonly option: PermissionOption;
  readonly checked: boolean;
  readonly inputId: string;
  readonly onToggle: (id: string, checked: boolean) => void;
}

// Hàng là phần tử relative: ô checkbox ẩn nằm trong hàng nên khi nhận focus
// trình duyệt không cuộn trang tới một toạ độ ngoài vùng danh sách.
const PermissionRow = memo(function PermissionRow({
  option,
  checked,
  inputId,
  onToggle,
}: PermissionRowProps) {
  return (
    <label
      htmlFor={inputId}
      className={`group relative flex cursor-pointer items-start gap-2.5 rounded-lg border px-2.5 py-2 text-[13px] transition-all ${
        checked
          ? 'border-amber-300 bg-[#fffbeb] text-[#18181b]'
          : 'border-[#eef0f3] bg-white hover:border-slate-300 hover:bg-[#f4f6f9] text-slate-700'
      } ${option.disabled ? 'cursor-not-allowed opacity-60' : ''}`}
    >
      <input
        id={inputId}
        type="checkbox"
        className="peer sr-only scroll-mb-24"
        checked={checked}
        disabled={option.disabled}
        onChange={(e) => onToggle(option.id, e.target.checked)}
      />
      <div
        aria-hidden="true"
        className={`mt-0.5 flex size-4.5 shrink-0 items-center justify-center rounded-[5px] border-[1.5px] transition-colors peer-focus-visible:ring-2 peer-focus-visible:ring-blue-600 peer-focus-visible:ring-offset-1 ${
          checked
            ? 'border-[#ffc90a] bg-[#ffc90a] text-[#18181b]'
            : 'border-slate-300 bg-white group-hover:border-slate-400'
        }`}
      >
        {checked && <Check className="size-3.5 stroke-[3]" />}
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-2">
          <span className="font-medium text-slate-900 leading-tight">
            {option.label}
          </span>
          {option.group && (
            <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[12px] font-medium text-slate-500">
              {option.group}
            </span>
          )}
        </div>
        {option.description && (
          <p className="mt-0.5 text-xs text-slate-500 leading-normal line-clamp-2">
            {option.description}
          </p>
        )}
      </div>
    </label>
  );
});

interface PermissionPickerProps {
  readonly label: string;
  readonly options: readonly {
    id: string;
    label: string;
    description?: string;
    disabled?: boolean;
    group?: string;
  }[];
  readonly values: readonly string[];
  readonly onChange: (values: string[]) => void;
}

export function PermissionPicker({
  label,
  options,
  values,
  onChange,
}: PermissionPickerProps) {
  const baseId = useId();
  const [query, setQuery] = useState('');

  const matches = useMemo(() => {
    const q = searchText(query);
    if (!q) return options;
    return options.filter((o) =>
      searchText(`${o.label} ${o.description ?? ''} ${o.group ?? ''}`).includes(q),
    );
  }, [options, query]);

  const enabledMatches = useMemo(
    () => matches.filter((o) => !o.disabled),
    [matches],
  );

  const selected = useMemo(() => new Set(values), [values]);
  const valuesRef = useRef(values);
  valuesRef.current = values;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const allSelected =
    enabledMatches.length > 0 && enabledMatches.every((o) => selected.has(o.id));

  const handleToggle = useCallback((id: string, checked: boolean) => {
    const current = valuesRef.current;
    onChangeRef.current(
      checked ? [...current, id] : current.filter((v) => v !== id),
    );
  }, []);

  const handleToggleAll = () => {
    if (allSelected) {
      const matchIds = new Set(enabledMatches.map((o) => o.id));
      onChange(values.filter((v) => !matchIds.has(v)));
    } else {
      const newValues = new Set([...values, ...enabledMatches.map((o) => o.id)]);
      onChange(Array.from(newValues));
    }
  };

  return (
    <div className="space-y-2 rounded-[10px] border border-[#eef0f3] bg-[#fafbfc] p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="text-[14px] font-semibold text-slate-800">{label}</span>
          <span className="rounded-full bg-[#f1f3f6] px-2 text-xs font-semibold text-slate-700">
            {values.length} / {options.length}
          </span>
        </div>
        <div className="flex items-center gap-1.5 text-xs">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={handleToggleAll}
            disabled={!enabledMatches.length}
            className="h-7 px-2 text-xs font-semibold text-slate-700 hover:text-[#8a6400]"
          >
            {allSelected ? (
              <>
                <Square className="mr-1 size-3.5" />
                Bỏ chọn lọc
              </>
            ) : (
              <>
                <CheckSquare className="mr-1 size-3.5" />
                Chọn tất cả ({enabledMatches.length})
              </>
            )}
          </Button>
        </div>
      </div>

      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" />
        <Input
          aria-label={`Tìm ${label.toLowerCase()}`}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={`Tìm kiếm trong ${options.length} ${label.toLowerCase()}...`}
          className="h-9 bg-white pl-9 pr-8 text-sm"
        />
        {query && (
          <button
            type="button"
            onClick={() => setQuery('')}
            aria-label="Xóa từ khóa tìm kiếm"
            className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
          >
            <X className="size-4" />
          </button>
        )}
      </div>

      <div className="max-h-60 space-y-1.5 overflow-y-auto pr-1">
        {matches.map((option) => (
          <PermissionRow
            key={option.id}
            option={option}
            checked={selected.has(option.id)}
            inputId={`${baseId}-${option.id}`}
            onToggle={handleToggle}
          />
        ))}

        {!matches.length && (
          <div className="flex flex-col items-center justify-center py-6 text-center text-slate-400">
            <Search className="mb-1.5 size-6 opacity-40" />
            <p className="text-sm">Không tìm thấy mục nào phù hợp với từ khóa.</p>
          </div>
        )}
      </div>
    </div>
  );
}
