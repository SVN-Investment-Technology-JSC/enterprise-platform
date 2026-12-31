'use client';

import type { ReactNode } from 'react';
import { cn } from '../ui/cn';

/**
 * Khung chung của các form lập chứng từ kho và đề xuất vật tư: cùng thẻ "Thông tin chính", cùng bảng "Vật tư",
 * cùng thẻ ghi chú và cùng hàng nút cuối. Bố cục khớp với hộp xem chi tiết ở hàng đợi Cần xử lý.
 */
export function FormSection({
  title,
  actions,
  children,
  className,
}: {
  readonly title: string;
  readonly actions?: ReactNode;
  readonly children: ReactNode;
  readonly className?: string;
}) {
  return (
    <section aria-label={title} className={cn('flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-4', className)}>
      <div className="flex items-center justify-between gap-3">
        <h3 className="m-0 text-sm font-bold text-slate-900">{title}</h3>
        {actions}
      </div>
      {children}
    </section>
  );
}

/** Lưới ba cột cho ô thông tin; nhãn viết hoa nhỏ phía trên, giống hộp xem chi tiết. */
export function FormGrid({ children }: { readonly children: ReactNode }) {
  return <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-3">{children}</div>;
}

const LABEL_CLASS = 'text-xs font-semibold uppercase tracking-[0.04em] text-slate-500';

/** Ô nhập: nhãn phía trên, điều khiển phía dưới. */
export function FormField({
  label,
  children,
  className,
}: {
  readonly label: string;
  readonly children: ReactNode;
  readonly className?: string;
}) {
  return (
    <label className={cn('flex min-w-0 flex-col gap-1', className)}>
      <span className={LABEL_CLASS}>{label}</span>
      {children}
    </label>
  );
}

/** Ô chỉ đọc (Người lập, Trạng thái...) cùng kiểu chữ với hộp xem chi tiết. */
export function ReadonlyField({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className={LABEL_CLASS}>{label}</span>
      <span className="flex min-h-9 items-center break-words text-sm text-slate-900">{children}</span>
    </div>
  );
}

export function FormAlert({ messages }: { readonly messages: readonly string[] }) {
  if (messages.length === 0) return null;
  return (
    <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
      {messages.map((message) => (
        <div key={message}>{message}</div>
      ))}
    </div>
  );
}
