'use client';
import { useMemo, useRef, useState } from 'react';
import {
  HRM_PAY_FORMULA_FUNCTIONS,
  HRM_PAY_FORMULA_GROUPS,
  HRM_PAY_FORMULA_VARIABLES,
  describePayFormula,
  payFormulaNames,
  previewPayFormula,
  type HrmPayItem,
} from '@enterprise-platform/contracts-hrm';
import { VnNumberInput } from '@enterprise-platform/shared-ui';

const OTHER_ITEMS = 'Khoản lương khác';
const OPERATORS = ['+', '-', '*', '/', '(', ')'] as const;
const OPERATOR_LABELS: Record<(typeof OPERATORS)[number], string> = { '+': '+', '-': '−', '*': '×', '/': '÷', '(': '(', ')': ')' };

/** Số mẫu để xem thử: lương và công chuẩn có sẵn, các biến còn lại bắt đầu từ 0. */
const SAMPLE_DEFAULTS: Record<string, number> = {
  BASE_SALARY: 10_000_000,
  PRORATED_BASE_PAY: 10_000_000,
  WORKDAY_UNITS: 26,
  STANDARD_WORKDAYS: 26,
  SCHEDULED_MINUTES: 12_480,
  STANDARD_PERIOD_MINUTES: 12_480,
  PAID_MINUTES: 12_480,
  WORKED_MINUTES: 12_480,
};

const chip =
  'rounded-full border border-slate-200 bg-white px-2.5 py-1 text-[12px] font-semibold text-slate-700 hover:border-blue-400 hover:bg-blue-50 disabled:cursor-not-allowed disabled:opacity-50';
const moneyClass =
  'h-8 w-32 rounded-md border border-slate-300 px-2 text-right font-mono text-[13px] outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/15';

/**
 * Ô công thức của Chính sách lương: gõ hoặc bấm chọn biến, hàm, phép tính; bên dưới là cách đọc dễ hiểu và kết quả xem thử với số mẫu.
 * `selfItemId`: khoản đang sửa (không tự gọi chính nó).
 */
export function PayFormulaEditor({
  value,
  items,
  selfItemId,
  disabled,
  onChange,
}: {
  value: string;
  items: readonly HrmPayItem[];
  selfItemId: string;
  disabled: boolean;
  onChange: (expression: string) => void;
}) {
  const area = useRef<HTMLTextAreaElement>(null);
  const [group, setGroup] = useState<string>(HRM_PAY_FORMULA_GROUPS[0]);
  const [samples, setSamples] = useState<Record<string, number>>({});

  const others = useMemo(() => items.filter((i) => i.id !== selfItemId && i.status === 'ACTIVE'), [items, selfItemId]);
  const itemNames = useMemo(() => new Map(items.map((i) => [i.code, i.name])), [items]);
  const groups = useMemo(() => (others.length ? [...HRM_PAY_FORMULA_GROUPS, OTHER_ITEMS] : [...HRM_PAY_FORMULA_GROUPS]), [others.length]);
  const chips =
    group === OTHER_ITEMS
      ? others.map((i) => ({ name: i.code, label: i.name }))
      : HRM_PAY_FORMULA_VARIABLES.filter((variable) => variable.group === group).map((variable) => ({ name: variable.name, label: variable.label }));

  const insert = (text: string) => {
    const node = area.current;
    const start = node?.selectionStart ?? value.length;
    const end = node?.selectionEnd ?? value.length;
    const before = value.slice(0, start);
    const after = value.slice(end);
    const pad = (left: boolean) => (left ? (before && !/[\s(]$/.test(before) ? ' ' : '') : after && !/^[\s),]/.test(after) ? ' ' : '');
    const next = `${before}${pad(true)}${text}${pad(false)}${after}`;
    onChange(next);
    // Hàm: đặt con trỏ ngay sau dấu mở ngoặc để gõ đối số đầu tiên.
    const open = text.indexOf('(');
    const caret = before.length + pad(true).length + (open >= 0 && /^[A-Z]+\(/.test(text) ? open + 1 : text.length);
    requestAnimationFrame(() => {
      node?.focus();
      node?.setSelectionRange(caret, caret);
    });
  };

  const extra = useMemo(() => others.map((i) => i.code), [others]);
  const names = payFormulaNames(value);
  const sampleOf = (name: string) => samples[name] ?? SAMPLE_DEFAULTS[name] ?? 0;
  const preview = value.trim()
    ? previewPayFormula(value, Object.fromEntries(names.map((name) => [name, sampleOf(name)])), extra)
    : null;
  const labelOf = (name: string) => HRM_PAY_FORMULA_VARIABLES.find((variable) => variable.name === name)?.label ?? itemNames.get(name) ?? name;

  return (
    <div className="space-y-3 rounded-lg border border-slate-200 bg-slate-50/60 p-3" data-testid="pay-formula-editor">
      <textarea
        ref={area}
        aria-label="Công thức"
        value={value}
        disabled={disabled}
        rows={3}
        spellCheck={false}
        placeholder="Ví dụ: BASE_SALARY / STANDARD_WORKDAYS * WORKDAY_UNITS - 50000 * LATE_EARLY_EXCESS_TIMES"
        onChange={(e) => onChange(e.target.value.toUpperCase())}
        className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-2 font-mono text-[13px] outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/15 disabled:bg-slate-50"
      />
      {!disabled ? (
        <div className="space-y-2">
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Phép tính và hàm">
            {OPERATORS.map((op) => (
              <button key={op} type="button" className={`${chip} min-w-8 text-center`} aria-label={`Chèn ${OPERATOR_LABELS[op]}`} onClick={() => insert(op)}>
                {OPERATOR_LABELS[op]}
              </button>
            ))}
            {HRM_PAY_FORMULA_FUNCTIONS.map((fn) => (
              <button key={fn.name} type="button" className={chip} onClick={() => insert(fn.insert)}>
                {fn.label}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap gap-1" role="tablist" aria-label="Nhóm biến">
            {groups.map((name) => (
              <button
                key={name}
                type="button"
                role="tab"
                aria-selected={group === name}
                onClick={() => setGroup(name)}
                className={`rounded-md px-2.5 py-1 text-[12px] font-semibold ${group === name ? 'bg-blue-600 text-white' : 'bg-white text-slate-600 hover:bg-slate-100'}`}
              >
                {name}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Biến">
            {chips.map((c) => (
              <button key={c.name} type="button" className={chip} onClick={() => insert(c.name)}>
                {c.label}
              </button>
            ))}
          </div>
        </div>
      ) : null}
      {value.trim() ? (
        <p className="text-[13px] leading-relaxed text-slate-700" data-testid="pay-formula-reading">
          = {describePayFormula(value, (code) => itemNames.get(code))}
        </p>
      ) : null}
      {preview ? (
        <div className="space-y-2" data-testid="pay-formula-preview">
          {names.length ? (
            <div className="grid grid-cols-1 gap-x-4 gap-y-1.5 @lg:grid-cols-2">
              {names.map((name) => (
                <label key={name} className="flex items-center justify-between gap-2 text-[12px] text-slate-600">
                  <span className="truncate">{labelOf(name)}</span>
                  <VnNumberInput
                    aria-label={`Số mẫu: ${labelOf(name)}`}
                    value={String(sampleOf(name))}
                    maxDecimals={2}
                    onChange={(v) => setSamples((current) => ({ ...current, [name]: Number(v) || 0 }))}
                    className={moneyClass}
                  />
                </label>
              ))}
            </div>
          ) : null}
          {preview.ok ? (
            <p className="text-[14px] font-bold text-blue-700" data-testid="pay-formula-result">
              Kết quả: {preview.value.toLocaleString('vi-VN')}
            </p>
          ) : (
            <p role="alert" className="text-[13px] font-semibold text-red-700" data-testid="pay-formula-error">
              {preview.error}
            </p>
          )}
        </div>
      ) : null}
    </div>
  );
}
