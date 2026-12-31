'use client';

import { Check, X } from 'lucide-react';
import { TIMELINE_STATE_LABEL, type TimelineState, type TimelineStep } from '../approval-queue.model';
import { formatDateTime } from '../inventory-labels';
import { cn } from '../ui/cn';
import { useUserLabel } from '../user-names';

const DOT_CLASS: Readonly<Record<TimelineState, string>> = {
  done: 'bg-emerald-500 text-white',
  rejected: 'bg-red-500 text-white',
  current: 'bg-amber-400 text-white',
  pending: 'bg-slate-200 text-slate-500',
};

const STATUS_CLASS: Readonly<Record<TimelineState, string>> = {
  done: 'text-emerald-600',
  rejected: 'text-red-600',
  current: 'text-amber-600',
  pending: 'text-slate-500',
};

const LINE_CLASS: Readonly<Record<TimelineState, string>> = {
  done: 'bg-emerald-400',
  rejected: 'bg-red-300',
  current: 'bg-slate-200',
  pending: 'bg-slate-200',
};

/**
 * Các bước duyệt theo mẫu màn duyệt phiếu của HRM: mỗi bước một mốc tròn (dấu tích khi đã xong, dấu nhân khi bị từ chối,
 * số thứ tự khi đang chờ hoặc chưa đến lượt), đường nối dọc giữa các mốc, tên bước, người thực hiện, rồi dòng trạng thái
 * kèm thời gian. Bản sao của Kho, không dùng chung code với HRM.
 */
export function ApprovalTimeline({ steps }: { readonly steps: readonly TimelineStep[] }) {
  const userLabel = useUserLabel();
  return (
    <ol className="m-0 flex list-none flex-col p-0" aria-label="Các bước duyệt">
      {steps.map((step, index) => {
        const last = index === steps.length - 1;
        const actor = step.actorId ? userLabel(step.actorId) : step.actorLabel;
        return (
          <li key={step.key} className="flex items-stretch gap-3" data-state={step.state}>
            <span className="relative flex w-7 flex-none flex-col items-center">
              <span aria-hidden="true" className={cn('z-10 flex size-7 flex-none items-center justify-center rounded-full text-xs font-bold', DOT_CLASS[step.state])}>
                {step.state === 'done' ? <Check size={15} strokeWidth={3} /> : step.state === 'rejected' ? <X size={15} strokeWidth={3} /> : index + 1}
              </span>
              {last ? null : <span aria-hidden="true" className={cn('w-0.5 flex-1', LINE_CLASS[step.state])} />}
            </span>
            <span className={cn('flex min-w-0 flex-col gap-0.5 text-sm', last ? 'pb-0' : 'pb-4')}>
              <span className="font-semibold text-slate-900">{step.label}</span>
              {actor ? <span className="break-words text-slate-800">{actor}</span> : null}
              <span className={cn('text-xs font-semibold', STATUS_CLASS[step.state])}>
                {step.statusLabel ?? TIMELINE_STATE_LABEL[step.state]}
                {step.at ? <span className="font-normal text-slate-500">{` · ${formatDateTime(step.at)}`}</span> : null}
              </span>
            </span>
          </li>
        );
      })}
    </ol>
  );
}
