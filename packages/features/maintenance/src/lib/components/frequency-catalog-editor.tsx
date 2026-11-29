'use client';

import type {
  MaintenanceFrequencyCatalog,
  MaintenanceFrequencyOption,
} from '@enterprise-platform/contracts-maintenance';
import { SearchableSelect } from '@enterprise-platform/shared-ui';
import { ArrowDown, ArrowUp, Pencil, Plus, Search, Trash2 } from 'lucide-react';
import { useEffect, useId, useMemo, useState } from 'react';
import {
  MAX_FREQUENCIES,
  MAX_INTERVAL_COUNT,
  MIN_INTERVAL_COUNT,
  uniqueFrequencyCode,
  validateFrequencyDraft,
  validateFrequencyFields,
} from '../frequency-validation';
import { UNIT_LABEL, cycleDays, describeCycle } from '../schedule-rules';
import { Button } from '../ui/button';
import { Checkbox } from '../ui/checkbox';
import { ConfirmDialog } from '../ui/confirm-dialog';
import { DataTable, type DataColumn } from '../ui/data-table';
import { FormDialog, FormField } from '../ui/form-dialog';
import { Input } from '../ui/input';
import { SELECT_CLASS } from '../ui/select-class';
import { Tip } from '../ui/tooltip';

type IntervalUnit = MaintenanceFrequencyOption['intervalUnit'];

const UNIT_OPTIONS = (['day', 'week', 'month', 'year'] as const).map((unit) => ({ value: unit, label: UNIT_LABEL[unit] }));

export interface FrequencyCatalogEditorProps {
  /** Bản đang sửa (chưa lưu). */
  readonly value: MaintenanceFrequencyCatalog;
  /** Bản đã lưu trên máy chủ, để đánh dấu dòng mới hoặc đã đổi. */
  readonly savedValue?: MaintenanceFrequencyCatalog;
  /** Số lịch (mọi trạng thái) đang dùng từng mã tần suất. */
  readonly usage: ReadonlyMap<string, number>;
  readonly disabled?: boolean;
  readonly onChange: (next: MaintenanceFrequencyCatalog) => void;
}

interface Row {
  readonly option: MaintenanceFrequencyOption;
  readonly index: number;
  readonly used: number;
  /** `new`: dòng thêm chưa lưu; `changed`: dòng đã sửa chưa lưu. */
  readonly pending?: 'new' | 'changed';
}

const sameOption = (a: MaintenanceFrequencyOption, b: MaintenanceFrequencyOption) =>
  a.label === b.label && a.intervalUnit === b.intervalUnit && a.intervalCount === b.intervalCount && a.isActive === b.isActive;

type Dialog = { readonly mode: 'add' } | { readonly mode: 'edit'; readonly code: string };

export function FrequencyCatalogEditor({ value, savedValue, usage, disabled, onChange }: FrequencyCatalogEditorProps) {
  const [filterText, setFilterText] = useState('');
  const [dialog, setDialog] = useState<Dialog>();
  const [deleting, setDeleting] = useState<MaintenanceFrequencyOption>();

  const options = value.options;
  const setOptions = (next: readonly MaintenanceFrequencyOption[]) =>
    onChange({ options: next.map((option, index) => ({ ...option, sortOrder: index + 1 })) });
  const patch = (code: string, change: Partial<MaintenanceFrequencyOption>) =>
    setOptions(options.map((option) => (option.code === code ? { ...option, ...change } : option)));
  const move = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= options.length) return;
    const next = [...options];
    [next[index], next[target]] = [next[target], next[index]];
    setOptions(next);
  };

  const saved = useMemo(() => new Map((savedValue?.options ?? []).map((option) => [option.code, option])), [savedValue]);
  const rows = useMemo<Row[]>(
    () =>
      options.map((option, index) => {
        const before = saved.get(option.code);
        return {
          option,
          index,
          used: usage.get(option.code) ?? 0,
          pending: savedValue ? (!before ? 'new' : sameOption(before, option) ? undefined : 'changed') : undefined,
        };
      }),
    [options, saved, savedValue, usage],
  );
  const visible = useMemo(() => {
    const query = filterText.trim().toLowerCase();
    if (!query) return rows;
    return rows.filter(
      ({ option }) =>
        option.label.toLowerCase().includes(query) ||
        option.code.toLowerCase().includes(query) ||
        describeCycle(option.intervalUnit, option.intervalCount).toLowerCase().includes(query),
    );
  }, [rows, filterText]);

  const activeCount = options.filter((option) => option.isActive).length;
  const usedCount = rows.filter((row) => row.used > 0).length;
  const problems = validateFrequencyDraft(value);
  const atLimit = options.length >= MAX_FREQUENCIES;

  const columns: DataColumn<Row>[] = [
    {
      key: 'order',
      header: 'Thứ tự',
      width: 100,
      minWidth: 92,
      sortValue: (row) => row.index,
      render: (row) => (
        <div className="flex items-center gap-1">
          <span className="w-5 text-center tabular-nums text-slate-600">{row.index + 1}</span>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            className="rounded"
            disabled={disabled || row.index === 0}
            aria-label={`Đưa ${row.option.label} lên trên`}
            onClick={() => move(row.index, -1)}
          >
            <ArrowUp />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            className="rounded"
            disabled={disabled || row.index === options.length - 1}
            aria-label={`Đưa ${row.option.label} xuống dưới`}
            onClick={() => move(row.index, 1)}
          >
            <ArrowDown />
          </Button>
        </div>
      ),
    },
    {
      key: 'label',
      header: 'Tên tần suất',
      width: 140,
      minWidth: 96,
      sortValue: (row) => row.option.label,
      render: (row) => (
        <div className="flex flex-col items-start gap-1">
          <span className="break-words font-semibold text-slate-900">{row.option.label}</span>
          {row.pending ? (
            <span className="rounded border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-xs font-semibold text-amber-800">
              {row.pending === 'new' ? 'Mới, chưa lưu' : 'Đã sửa, chưa lưu'}
            </span>
          ) : null}
        </div>
      ),
    },
    {
      key: 'code',
      header: 'Mã',
      width: 90,
      minWidth: 64,
      sortValue: (row) => row.option.code,
      render: (row) => <span className="break-words font-mono text-[0.8125rem] text-slate-700">{row.option.code}</span>,
    },
    {
      key: 'cycle',
      header: 'Chu kỳ lặp lại',
      width: 130,
      minWidth: 96,
      sortValue: (row) => cycleDays(row.option.intervalUnit, row.option.intervalCount),
      render: (row) => describeCycle(row.option.intervalUnit, row.option.intervalCount),
    },
    {
      key: 'active',
      header: 'Trạng thái',
      width: 124,
      minWidth: 108,
      sortValue: (row) => (row.option.isActive ? 1 : 0),
      render: (row) => (
        <label className="inline-flex cursor-pointer items-center gap-2">
          <Checkbox
            checked={row.option.isActive}
            disabled={disabled}
            aria-label={`Bật hoặc tắt tần suất ${row.option.label}`}
            onCheckedChange={(checked) => patch(row.option.code, { isActive: Boolean(checked) })}
          />
          <span className={row.option.isActive ? 'text-slate-900' : 'text-slate-500'}>{row.option.isActive ? 'Đang bật' : 'Đã tắt'}</span>
        </label>
      ),
    },
    {
      key: 'usage',
      header: 'Lịch đang dùng',
      width: 150,
      minWidth: 100,
      sortValue: (row) => row.used,
      render: (row) =>
        row.used > 0 ? (
          <div className="flex flex-col gap-0.5">
            <span className="font-medium text-emerald-800">{row.used} lịch</span>
            {!row.option.isActive ? (
              <span className="text-xs text-amber-700">Các lịch này vẫn chạy nhưng tần suất đã tắt, không chọn được cho lịch mới.</span>
            ) : null}
          </div>
        ) : (
          <span className="text-slate-500">Chưa có lịch</span>
        ),
    },
    {
      key: 'actions',
      header: 'Thao tác',
      width: 96,
      minWidth: 88,
      sortValue: false,
      render: (row) => (
        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="rounded-md"
            disabled={disabled}
            aria-label={`Sửa tần suất ${row.option.label}`}
            onClick={() => setDialog({ mode: 'edit', code: row.option.code })}
          >
            <Pencil />
          </Button>
          <Tip
            content={
              row.used > 0
                ? `Đang có ${row.used} lịch dùng tần suất này nên không xoá được. Hãy tắt tần suất thay vì xoá.`
                : options.length <= 1
                  ? 'Danh mục phải còn ít nhất một tần suất.'
                  : undefined
            }
          >
            <span className="inline-flex">
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="rounded-md text-slate-500 hover:bg-red-50 hover:text-red-600"
                disabled={disabled || row.used > 0 || options.length <= 1}
                aria-label={`Xoá tần suất ${row.option.label}`}
                onClick={() => setDeleting(row.option)}
              >
                <Trash2 />
              </Button>
            </span>
          </Tip>
        </div>
      ),
    },
  ];

  const editing = dialog?.mode === 'edit' ? options.find((option) => option.code === dialog.code) : undefined;

  return (
    <div className="flex w-full flex-col gap-3">
      <p className="m-0 text-[0.8125rem] leading-snug text-slate-600">
        {options.length} tần suất · {activeCount} đang bật · {usedCount} đang có lịch dùng. Thứ tự này là thứ tự trong ô chọn tần suất và cột của Ma trận. Đổi tên không
        ảnh hưởng lịch; đổi chu kỳ chỉ tính cho lần sinh phiếu kế tiếp.
      </p>

      {problems.length > 0 ? (
        <div role="alert" className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          <strong>Danh mục chưa hợp lệ, chưa lưu được:</strong>
          <ul className="m-0 mt-1 list-disc pl-5">
            {problems.map((problem) => (
              <li key={problem} className="break-words">
                {problem}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="flex w-full flex-col overflow-hidden rounded-lg border border-border bg-white shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-muted/40 px-4 py-3">
          <div className="relative min-w-[200px] max-w-[340px] flex-1 basis-60">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-slate-400" aria-hidden="true" />
            <Input
              type="search"
              className="h-9 rounded-md pl-8 text-sm"
              value={filterText}
              placeholder="Tìm theo tên, mã hoặc chu kỳ…"
              aria-label="Tìm tần suất"
              onChange={(event) => setFilterText(event.target.value)}
            />
          </div>
          <Tip content={atLimit ? `Danh mục chỉ giữ tối đa ${MAX_FREQUENCIES} tần suất.` : undefined}>
            <span className="inline-flex">
              <Button size="lg" className="rounded-md px-3" disabled={disabled || atLimit} onClick={() => setDialog({ mode: 'add' })}>
                <Plus strokeWidth={2.5} />
                Thêm tần suất
              </Button>
            </span>
          </Tip>
        </div>

        <DataTable<Row>
          tableId="maintenance.settings.frequencies"
          aria-label="Danh mục tần suất bảo trì"
          className="max-h-[60vh]"
          columns={columns}
          rows={visible}
          rowKey={(row) => row.option.code}
          empty={filterText ? 'Không có tần suất nào khớp từ khoá. Xoá từ khoá để xem đủ danh mục.' : 'Chưa có tần suất nào. Bấm Thêm tần suất.'}
        />
      </div>

      <FrequencyFormDialog
        open={dialog !== undefined && (dialog.mode === 'add' || editing !== undefined)}
        existing={editing}
        used={editing ? (usage.get(editing.code) ?? 0) : 0}
        otherLabels={options.filter((option) => option.code !== editing?.code).map((option) => option.label)}
        onClose={() => setDialog(undefined)}
        onSubmit={(input) => {
          if (editing) {
            patch(editing.code, input);
          } else {
            const code = uniqueFrequencyCode(input.label, new Set(options.map((option) => option.code)));
            setOptions([...options, { code, sortOrder: options.length + 1, ...input }]);
          }
          setDialog(undefined);
        }}
      />

      <ConfirmDialog
        open={deleting !== undefined}
        onOpenChange={(open) => {
          if (!open) setDeleting(undefined);
        }}
        title={`Xoá tần suất “${deleting?.label ?? ''}”?`}
        description="Chưa có lịch nào dùng tần suất này. Dòng bị bỏ khỏi danh mục khi bạn bấm Lưu cấu hình; bấm Hoàn tác ở cuối trang nếu xoá nhầm."
        confirmText="Xoá tần suất"
        destructive
        onConfirm={() => {
          if (deleting) setOptions(options.filter((option) => option.code !== deleting.code));
          setDeleting(undefined);
        }}
      />
    </div>
  );
}

// ------------------------------------------------------------------------------------------------------ Thêm / sửa dòng

function FrequencyFormDialog({
  open,
  existing,
  used,
  otherLabels,
  onClose,
  onSubmit,
}: {
  readonly open: boolean;
  /** Dòng đang sửa; vắng là thêm mới. */
  readonly existing?: MaintenanceFrequencyOption;
  /** Số lịch đang dùng dòng này. */
  readonly used: number;
  readonly otherLabels: readonly string[];
  readonly onClose: () => void;
  readonly onSubmit: (input: Pick<MaintenanceFrequencyOption, 'label' | 'intervalUnit' | 'intervalCount' | 'isActive'>) => void;
}) {
  const ids = useId();
  const [label, setLabel] = useState(existing?.label ?? '');
  const [count, setCount] = useState(String(existing?.intervalCount ?? 1));
  const [unit, setUnit] = useState<IntervalUnit>(existing?.intervalUnit ?? 'month');
  const [isActive, setIsActive] = useState(existing?.isActive ?? true);
  const [submitted, setSubmitted] = useState(false);
  const [touched, setTouched] = useState<{ label?: boolean; count?: boolean }>({});

  // Mỗi lần mở (thêm mới hoặc sửa dòng khác) bắt đầu từ giá trị của dòng đó, không mang chữ nhập dở của lần trước.
  const existingCode = existing?.code;
  useEffect(() => {
    if (!open) return;
    setLabel(existing?.label ?? '');
    setCount(String(existing?.intervalCount ?? 1));
    setUnit(existing?.intervalUnit ?? 'month');
    setIsActive(existing?.isActive ?? true);
    setSubmitted(false);
    setTouched({});
    // Chỉ đặt lại khi mở hoặc đổi dòng; bản sao `existing` đổi theo mỗi lần gõ của danh mục cha thì không được ghi đè chữ đang nhập.
  }, [open, existingCode]);

  const countNumber = count.trim() === '' ? Number.NaN : Number(count);
  const errors = validateFrequencyFields({ label, count: countNumber }, otherLabels);
  const dirty = existing
    ? label !== existing.label || countNumber !== existing.intervalCount || unit !== existing.intervalUnit || isActive !== existing.isActive
    : label.trim() !== '' || count !== '1' || unit !== 'month' || !isActive;
  const validCount = !errors.count;
  const intervalChanged = existing ? countNumber !== existing.intervalCount || unit !== existing.intervalUnit : false;

  const submit = () => {
    setSubmitted(true);
    if (errors.label || errors.count) return;
    onSubmit({ label: label.trim(), intervalUnit: unit, intervalCount: countNumber, isActive });
  };

  return (
    <FormDialog
      open={open}
      onClose={onClose}
      title={existing ? 'Sửa tần suất' : 'Thêm tần suất'}
      subtitle="Thay đổi chỉ có hiệu lực sau khi bạn bấm Lưu cấu hình ở cuối trang."
      dirty={dirty}
      submitLabel={existing ? 'Áp dụng' : 'Thêm tần suất'}
      onSubmit={submit}
    >
      <FormField
        label="Tên hiển thị"
        htmlFor={`${ids}-label`}
        required
        error={submitted || touched.label ? errors.label : undefined}
        hint={
          existing ? (
            <>
              Mã cấu hình <code className="font-mono">{existing.code}</code>, không đổi được. Đổi tên không ảnh hưởng các lịch đang dùng.
            </>
          ) : (
            'Ví dụ: Hai tuần một lần, Kiểm tra quý.'
          )
        }
      >
        <Input
          id={`${ids}-label`}
          className="h-9 rounded-md text-sm"
          value={label}
          autoFocus
          onChange={(event) => setLabel(event.target.value)}
          onBlur={() => setTouched((current) => ({ ...current, label: true }))}
        />
      </FormField>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <FormField label="Lặp lại mỗi" htmlFor={`${ids}-count`} required error={submitted || touched.count ? errors.count : undefined}>
          <Input
            id={`${ids}-count`}
            type="number"
            inputMode="numeric"
            min={MIN_INTERVAL_COUNT}
            max={MAX_INTERVAL_COUNT}
            className="h-9 rounded-md text-sm"
            value={count}
            onChange={(event) => setCount(event.target.value)}
            onBlur={() => setTouched((current) => ({ ...current, count: true }))}
          />
        </FormField>
        <FormField label="Đơn vị" required>
          <div role="group" aria-label="Đơn vị chu kỳ">
            <SearchableSelect
              className={SELECT_CLASS}
              height={36}
              searchInDropdown
              hideDropdownSearch
              clearable={false}
              options={UNIT_OPTIONS}
              value={unit}
              onChange={(next) => next && setUnit(next as IntervalUnit)}
            />
          </div>
        </FormField>
      </div>
      <p className="m-0 -mt-2 text-sm text-slate-600">
        Lịch sẽ lặp lại: <strong>{validCount ? describeCycle(unit, countNumber) : '—'}</strong>
      </p>

      {intervalChanged && used > 0 ? (
        <p role="status" className="m-0 break-words rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          Đang có <strong>{used} lịch</strong> dùng tần suất này. Chu kỳ mới được áp từ lần sinh phiếu kế tiếp của từng lịch; ngày đến hạn đã tính sẵn không đổi
          ngay.
        </p>
      ) : null}

      <label className="flex cursor-pointer items-start gap-2.5 text-sm text-slate-800">
        <Checkbox checked={isActive} onCheckedChange={(checked) => setIsActive(Boolean(checked))} className="mt-0.5" />
        <span>
          <span className="font-medium">Đang bật</span>
          <span className="block text-xs text-slate-500">Tần suất đã tắt không chọn được cho lịch mới.</span>
        </span>
      </label>
      {existing && !isActive && used > 0 ? (
        <p role="status" className="m-0 -mt-2 break-words rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          Đang có <strong>{used} lịch</strong> dùng tần suất này. Các lịch vẫn chạy, nhưng tần suất đã tắt không còn trong ô chọn khi tạo lịch mới và có thể không
          hiện ở Ma trận.
        </p>
      ) : null}
    </FormDialog>
  );
}
