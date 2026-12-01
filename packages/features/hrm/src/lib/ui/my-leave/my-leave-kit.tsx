import type { ReactNode } from 'react';
import { cn } from '../../utils';

/** Thẻ chỉ số của "Phép của tôi": nhãn, số lớn và một dòng giải thích ngắn (nếu có). */
export function Stat({
  label,
  value,
  hint,
  tone = 'default',
  testId,
}: {
  label: string;
  value: string;
  hint?: ReactNode;
  tone?: 'default' | 'good' | 'warn';
  testId?: string;
}) {
  const colors = { default: 'text-slate-900', good: 'text-emerald-700', warn: 'text-amber-700' };
  return (
    <div className="min-w-0 rounded-lg border border-slate-200 bg-white px-3 py-2.5" data-testid={testId}>
      <div className="text-[12px] font-medium text-slate-500">{label}</div>
      <div className={cn('mt-0.5 text-xl font-bold tabular-nums', colors[tone])}>{value}</div>
      {hint ? <div className="mt-0.5 break-words text-[12px] text-slate-500">{hint}</div> : null}
    </div>
  );
}

export function SectionTitle({ title, description, actions }: { title: string; description?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-2">
      <div className="min-w-0">
        <h2 className="text-base font-bold text-slate-900">{title}</h2>
        {description ? <p className="mt-0.5 max-w-[90ch] text-xs text-slate-500">{description}</p> : null}
      </div>
      {actions}
    </div>
  );
}
