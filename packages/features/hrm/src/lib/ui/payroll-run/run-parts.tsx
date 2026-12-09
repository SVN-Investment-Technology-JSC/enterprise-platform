'use client';
import type { ReactNode } from 'react';
import { Check } from 'lucide-react';
import { formatMoneyVnd } from '../../hrm-salary-format';
import { PAYROLL_RUN_STEPS, type PayrollRunStepId, type StepState } from '../../payroll-run-model';
import { InfoNote } from '../settings-kit';

export const money = (value: number | null | undefined) => (value === null || value === undefined ? '—' : formatMoneyVnd(value));

export const dateTimeVn = (iso: string | null | undefined) => {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
};

export const dateVn = (iso: string | null | undefined) =>
  iso && /^\d{4}-\d{2}-\d{2}/.test(iso) ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : '';

/** Lỗi từ máy chủ: câu chính và (nếu có) danh sách lỗi từng nhân viên. */
export function ErrorBox({ error }: { error: { message: string; details: string[] } | null }) {
  if (!error) return null;
  return (
    <InfoNote tone="red" role="alert">
      <p className="font-semibold">{error.message}</p>
      {error.details.length ? (
        <ul className="mt-1 list-disc space-y-0.5 pl-4">
          {error.details.map((d, i) => (
            <li key={i}>{d}</li>
          ))}
        </ul>
      ) : null}
    </InfoNote>
  );
}

/** Khối nội dung của một bước. */
export function StepPanel({
  title,
  description,
  actions,
  children,
  testId,
}: {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  testId?: string;
}) {
  return (
    <section aria-label={title} data-testid={testId} className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-[15px] font-bold text-slate-900">{title}</h3>
          {description ? <p className="mt-0.5 text-[12px] leading-relaxed text-slate-500">{description}</p> : null}
        </div>
        {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
      </div>
      {children}
    </section>
  );
}

/**
 * Thanh bước của lần tính: ngang khi khung đủ rộng, dọc trên màn hẹp (container query). Bấm một bước để xem bước đó.
 */
export function RunStepper({
  selected,
  stateOf,
  onSelect,
}: {
  selected: PayrollRunStepId;
  stateOf: (step: PayrollRunStepId) => StepState;
  onSelect: (step: PayrollRunStepId) => void;
}) {
  return (
    <nav aria-label="Các bước lập bảng lương" className="@container">
      <ol className="flex flex-col gap-1.5 @3xl:flex-row @3xl:gap-2">
        {PAYROLL_RUN_STEPS.map((step, index) => {
          const state = stateOf(step.id);
          const active = step.id === selected;
          return (
            <li key={step.id} className="min-w-0 @3xl:flex-1">
              <button
                type="button"
                data-step={step.id}
                data-state={state}
                aria-current={active ? 'step' : undefined}
                onClick={() => onSelect(step.id)}
                className={`flex w-full items-center gap-2.5 rounded-lg border px-3 py-2 text-left transition-colors focus-visible:ring-2 focus-visible:ring-blue-400 focus-visible:outline-none ${
                  active
                    ? 'border-blue-300 bg-blue-50'
                    : state === 'current'
                      ? 'border-amber-200 bg-amber-50/60 hover:bg-amber-50'
                      : 'border-slate-200 bg-white hover:bg-slate-50'
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`flex size-7 shrink-0 items-center justify-center rounded-full text-[13px] font-bold ${
                    state === 'done'
                      ? 'bg-emerald-600 text-white'
                      : state === 'current'
                        ? 'bg-amber-500 text-white'
                        : 'bg-slate-200 text-slate-600'
                  }`}
                >
                  {state === 'done' ? <Check className="size-4" /> : index + 1}
                </span>
                <span className="min-w-0">
                  <span className="block text-[13px] font-semibold text-slate-900">{step.label}</span>
                  <span className="block text-[12px] text-slate-500">
                    {state === 'done' ? 'Đã xong' : state === 'current' ? 'Đang ở bước này' : step.hint}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
