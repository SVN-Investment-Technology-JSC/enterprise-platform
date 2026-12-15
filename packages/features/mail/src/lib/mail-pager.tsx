'use client';

import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useEffect, useState } from 'react';
import { PAGE_SIZES, pageCount, pageRange, thousands } from './mail-model';

export interface PagerProps {
  readonly page: number;
  readonly pageSize: number;
  readonly total: number;
  readonly approximate?: boolean;
  readonly loading: boolean;
  /** Chừa chỗ bên phải cho nút chat nổi của shell khi danh sách chạm mép phải màn hình. */
  readonly reserveRight?: boolean;
  readonly onPage: (page: number) => void;
  readonly onPageSize: (size: number) => void;
}

const button = 'grid h-6 w-6 shrink-0 cursor-pointer place-items-center rounded text-slate-600 hover:bg-slate-200 disabled:cursor-default disabled:opacity-35 disabled:hover:bg-transparent';

/** Thanh phân trang gọn dưới danh sách: Trước/Sau, "51–100 / 1.234", nhảy tới trang, số thư mỗi trang. */
export function MailPager({ page, pageSize, total, approximate, loading, reserveRight, onPage, onPageSize }: PagerProps) {
  const pages = pageCount(total, pageSize);
  const range = pageRange(page, pageSize, total);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(String(page));
  useEffect(() => setDraft(String(page)), [page]);
  const jump = () => {
    setEditing(false);
    const value = Math.floor(Number(draft));
    if (Number.isFinite(value) && value >= 1) onPage(Math.min(pages, value));
  };
  return (
    <nav aria-label="Phân trang" className={`flex shrink-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 border-t border-slate-200 bg-slate-50 py-1 pl-2 text-[12px] text-slate-600 ${reserveRight ? 'pr-20' : 'pr-2'}`}>
      <button type="button" className={button} aria-label="Trang trước" title="Trang trước" disabled={loading || page <= 1} onClick={() => onPage(page - 1)}>
        <ChevronLeft size={15} />
      </button>
      {editing ? (
        <input
          autoFocus
          type="number"
          min={1}
          max={pages}
          value={draft}
          aria-label="Nhảy tới trang"
          onChange={(event) => setDraft(event.target.value)}
          onBlur={jump}
          onKeyDown={(event) => {
            if (event.key === 'Enter') jump();
            if (event.key === 'Escape') setEditing(false);
          }}
          className="h-6 w-14 rounded border border-slate-300 px-1 text-center text-[12px]"
        />
      ) : (
        <button type="button" title="Bấm để nhảy tới trang khác" aria-label={`Trang ${page} trên ${pages}. Nhảy tới trang`} disabled={pages <= 1} className="cursor-pointer whitespace-nowrap rounded px-1 tabular-nums text-slate-800 hover:bg-slate-200 disabled:cursor-default disabled:hover:bg-transparent" onClick={() => setEditing(true)}>
          {thousands(range.from)}–{thousands(range.to)} / {approximate ? '~' : ''}
          {thousands(total)}
        </button>
      )}
      <button type="button" className={button} aria-label="Trang sau" title="Trang sau" disabled={loading || page >= pages} onClick={() => onPage(page + 1)}>
        <ChevronRight size={15} />
      </button>
      <span className="min-w-0 flex-1" />
      <span className="flex items-center gap-0.5" role="group" aria-label="Số thư mỗi trang" title="Số thư mỗi trang">
        {PAGE_SIZES.map((size) => (
          <button key={size} type="button" aria-pressed={pageSize === size} className={`h-6 min-w-7 cursor-pointer rounded px-1 tabular-nums ${pageSize === size ? 'bg-slate-700 text-white' : 'hover:bg-slate-200'}`} onClick={() => onPageSize(size)}>
            {size}
          </button>
        ))}
      </span>
    </nav>
  );
}
