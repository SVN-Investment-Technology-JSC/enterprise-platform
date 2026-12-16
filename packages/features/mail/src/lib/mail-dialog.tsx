'use client';

import { X } from 'lucide-react';
import { useEffect, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

/** Hộp thoại giữa màn hình: đóng khi bấm ra ngoài hoặc nhấn Esc. */
export function MailDialog({ title, onClose, children, width = 560 }: { title: string; onClose: () => void; children: ReactNode; width?: number }) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  if (typeof document === 'undefined') return null;
  return createPortal(
    <div className="fixed inset-0 z-50 grid place-items-center bg-slate-900/40 p-3" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div role="dialog" aria-label={title} className="flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-lg bg-white shadow-2xl" style={{ maxWidth: width }}>
        <div className="flex shrink-0 items-center justify-between border-b border-slate-200 px-4 py-2.5">
          <h2 className="text-[15px] font-semibold text-slate-900">{title}</h2>
          <button type="button" aria-label="Đóng" className="cursor-pointer rounded p-1 text-slate-500 hover:bg-slate-100" onClick={onClose}>
            <X size={16} />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden p-4">{children}</div>
      </div>
    </div>,
    document.body,
  );
}

export const inputClass = 'h-9 w-full rounded border border-slate-300 bg-white px-2.5 text-[13px] outline-none focus:border-blue-500';
export const buttonClass = 'flex h-9 cursor-pointer items-center justify-center gap-1.5 rounded border border-slate-300 bg-white px-3 text-[13px] text-slate-700 hover:bg-slate-50 disabled:cursor-default disabled:opacity-50';
export const primaryClass = 'flex h-9 cursor-pointer items-center justify-center gap-1.5 rounded bg-blue-600 px-4 text-[13px] font-medium text-white hover:bg-blue-700 disabled:cursor-default disabled:opacity-50';

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 flex items-center gap-1 text-[12px] font-medium text-slate-600">
        {label}
        {hint ? (
          <span title={hint} className="grid h-4 w-4 cursor-help place-items-center rounded-full bg-slate-200 text-[10px] text-slate-600" aria-label={hint}>
            ?
          </span>
        ) : null}
      </span>
      {children}
    </label>
  );
}
