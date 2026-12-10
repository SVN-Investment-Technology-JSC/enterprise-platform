'use client';
import { useState } from 'react';
import { SearchableSelect, VnNumberInput } from '@enterprise-platform/shared-ui';
import { Button } from './button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from './dialog';

export type BulkOp =
  | { readonly mode: 'SET'; readonly amount: number }
  | { readonly mode: 'PERCENT'; readonly percent: number }
  | { readonly mode: 'CLEAR' };

export interface BulkTarget {
  readonly id: string;
  readonly label: string;
  readonly base: boolean;
}

/** "Gán cho nhiều người": đặt cùng một số cho một khoản (hoặc tăng % lương cơ bản) của các dòng đã chọn. */
export function SalaryBulkDialog({
  count,
  targets,
  onApply,
  onClose,
}: {
  count: number;
  targets: readonly BulkTarget[];
  onApply: (colId: string, op: BulkOp) => void;
  onClose: () => void;
}) {
  const [colId, setColId] = useState(targets[0]?.id ?? '');
  const target = targets.find((t) => t.id === colId);
  const [mode, setMode] = useState<'SET' | 'PERCENT' | 'CLEAR'>('SET');
  const [value, setValue] = useState('');
  const effective = target?.base && mode === 'CLEAR' ? 'SET' : mode;
  const number = value === '' || value === '-' ? null : Number(value);
  const valid = effective === 'CLEAR' || (number !== null && Number.isFinite(number) && (effective === 'PERCENT' || number >= 0));
  const modes: { id: 'SET' | 'PERCENT' | 'CLEAR'; label: string }[] = target?.base
    ? [{ id: 'SET', label: 'Đặt mức' }, { id: 'PERCENT', label: 'Tăng %' }]
    : [{ id: 'SET', label: 'Đặt số' }, { id: 'CLEAR', label: 'Bỏ nhập riêng' }];

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="max-w-md space-y-4 bg-white p-5">
        <DialogHeader>
          <DialogTitle>Gán cho {count} người</DialogTitle>
        </DialogHeader>
        <div className="space-y-3 text-[14px]">
          <div>
            <span className="mb-1 block font-semibold text-slate-700">Khoản</span>
            <SearchableSelect
              height={38}
              value={colId}
              clearable={false}
              options={targets.map((t) => ({ value: t.id, label: t.label }))}
              onChange={(v) => {
                setColId(v);
                setMode('SET');
                setValue('');
              }}
            />
          </div>
          <div role="radiogroup" aria-label="Cách gán" className="flex flex-wrap gap-2">
            {modes.map((m) => (
              <label key={m.id} className={`cursor-pointer rounded-md border px-3 py-1.5 text-[13px] font-semibold ${effective === m.id ? 'border-blue-600 bg-blue-50 text-blue-700' : 'border-slate-300 text-slate-700'}`}>
                <input type="radio" name="bulk-mode" className="sr-only" checked={effective === m.id} onChange={() => setMode(m.id)} />
                {m.label}
              </label>
            ))}
          </div>
          {effective !== 'CLEAR' ? (
            <label className="block font-semibold text-slate-700">
              {effective === 'PERCENT' ? 'Tăng (%)' : 'Số tiền'}
              <VnNumberInput
                aria-label={effective === 'PERCENT' ? 'Tăng theo phần trăm' : 'Số tiền gán'}
                value={value}
                onChange={setValue}
                maxDecimals={effective === 'PERCENT' ? 2 : 0}
                allowNegative={effective === 'PERCENT'}
                placeholder={effective === 'PERCENT' ? 'Ví dụ 5' : 'Ví dụ 500.000'}
                className="mt-1 h-10 w-full rounded-md border border-slate-300 px-3 font-mono text-[15px] outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/15"
              />
            </label>
          ) : null}
        </div>
        <div className="flex justify-end gap-2 border-t pt-3">
          <Button size="sm" variant="outline" className="h-9 text-[14px]" onClick={onClose}>
            Huỷ
          </Button>
          <Button
            size="sm"
            disabled={!valid || !target}
            className="h-9 bg-blue-600 text-[14px] font-semibold text-white hover:bg-blue-700"
            onClick={() =>
              onApply(
                colId,
                effective === 'CLEAR' ? { mode: 'CLEAR' } : effective === 'PERCENT' ? { mode: 'PERCENT', percent: number ?? 0 } : { mode: 'SET', amount: number ?? 0 },
              )
            }
          >
            Áp dụng cho {count} người
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
