'use client';

import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from 'lucide-react';

/** Cụm nút chuyển trang dùng chung: trang đầu, trước, "Trang x / y", sau, cuối. */
export function PagerNav({ page, pageCount, onPage }: { page: number; pageCount: number; onPage: (page: number) => void }) {
  const button = 'inline-flex size-8 cursor-pointer items-center justify-center rounded-md border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40';
  const first = [
    { label: 'Trang đầu', icon: ChevronsLeft, to: 1, off: page <= 1 },
    { label: 'Trang trước', icon: ChevronLeft, to: page - 1, off: page <= 1 },
  ] as const;
  const last = [
    { label: 'Trang sau', icon: ChevronRight, to: page + 1, off: page >= pageCount },
    { label: 'Trang cuối', icon: ChevronsRight, to: pageCount, off: page >= pageCount },
  ] as const;
  return (
    <nav aria-label="Phân trang" className="flex items-center gap-1">
      {first.map((entry) => (
        <button key={entry.label} type="button" aria-label={entry.label} disabled={entry.off} className={button} onClick={() => onPage(entry.to)}>
          <entry.icon className="size-4" />
        </button>
      ))}
      <span className="min-w-[5.5rem] text-center text-sm tabular-nums text-slate-700" aria-live="polite">
        Trang {page} / {pageCount}
      </span>
      {last.map((entry) => (
        <button key={entry.label} type="button" aria-label={entry.label} disabled={entry.off} className={button} onClick={() => onPage(entry.to)}>
          <entry.icon className="size-4" />
        </button>
      ))}
    </nav>
  );
}
