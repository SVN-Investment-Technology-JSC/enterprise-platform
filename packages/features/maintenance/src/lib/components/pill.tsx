import type { ReactNode } from 'react';
import { cn } from '../utils';

export type PillTone = 'red' | 'amber' | 'blue' | 'slate' | 'green' | 'purple';

const PILL_TONE: Readonly<Record<PillTone, string>> = {
  red: 'bg-red-50 text-red-700 ring-red-200',
  amber: 'bg-amber-50 text-amber-800 ring-amber-200',
  blue: 'bg-blue-50 text-blue-700 ring-blue-200',
  slate: 'bg-slate-100 text-slate-700 ring-slate-200',
  green: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  purple: 'bg-purple-50 text-purple-700 ring-purple-200',
};

/** Nhãn nhỏ có viền; chữ tự xuống dòng khi hẹp, không cắt. */
export function Pill(props: { tone: PillTone; children: ReactNode; className?: string }) {
  return (
    <span className={cn('inline-flex w-fit items-center rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset', PILL_TONE[props.tone], props.className)}>
      {props.children}
    </span>
  );
}

