'use client';

import { Dialog as DialogPrimitive } from '@base-ui/react/dialog';
import { X } from 'lucide-react';
import { useState, type FormEvent, type ReactNode } from 'react';
import { cn } from '../utils';
import { Button } from './button';

export interface FormDialogProps {
  readonly open: boolean;
  /** Đóng khung (bấm ra ngoài, Esc, nút Đóng/Huỷ). Không gọi khi đang `busy`. */
  readonly onClose: () => void;
  readonly title: string;
  readonly subtitle?: ReactNode;
  readonly children: ReactNode;
  /** Chữ nút chính; bỏ trống thì khung chỉ có nút Đóng (khung chỉ xem). */
  readonly submitLabel?: string;
  readonly onSubmit?: () => void;
  readonly busy?: boolean;
  readonly submitDisabled?: boolean;
  /** Đã nhập dở: bấm ra ngoài lần đầu chỉ hỏi "Đóng và bỏ thay đổi?", lần sau mới đóng. Chưa nhập gì thì đóng ngay. */
  readonly dirty?: boolean;
  /** Lỗi chung của biểu mẫu, hiện trên chân khung. */
  readonly error?: string;
  /** Khung rộng hơn cho biểu mẫu nhiều trường. */
  readonly size?: 'md' | 'lg' | 'xl';
  /** Ngăn kéo bên phải thay vì hộp giữa màn hình (biểu mẫu dài). */
  readonly drawer?: boolean;
  /** Nút phụ bên trái chân khung (ví dụ "Xoá"). */
  readonly footerStart?: ReactNode;
}

const WIDTH = { md: 'w-[min(520px,calc(100vw-32px))]', lg: 'w-[min(760px,calc(100vw-32px))]', xl: 'w-[min(1000px,calc(100vw-32px))]' } as const;

/**
 * Hộp thoại / ngăn kéo cho mọi biểu mẫu của Bảo trì. Bấm ra ngoài hoặc Esc là đóng ngay khi chưa nhập gì (thao tác
 * nhanh); đã nhập dở thì hỏi một lần rồi mới đóng, tránh mất dữ liệu. Enter trong ô nhập gửi biểu mẫu.
 */
export function FormDialog({
  open,
  onClose,
  title,
  subtitle,
  children,
  submitLabel,
  onSubmit,
  busy = false,
  submitDisabled = false,
  dirty = false,
  error,
  size = 'md',
  drawer = false,
  footerStart,
}: FormDialogProps) {
  const [confirmingClose, setConfirmingClose] = useState(false);

  const requestClose = () => {
    if (busy) return;
    if (dirty && !confirmingClose) {
      setConfirmingClose(true);
      return;
    }
    setConfirmingClose(false);
    onClose();
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!busy && !submitDisabled) onSubmit?.();
  };

  return (
    <DialogPrimitive.Root open={open} onOpenChange={(next) => (next ? undefined : requestClose())}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Backdrop className="fixed inset-0 z-[9998] bg-black/45 backdrop-blur-[2px] transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0" />
        <DialogPrimitive.Popup
          className={cn(
            'fixed z-[9999] flex flex-col border border-border bg-white shadow-xl outline-none transition-all duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0',
            drawer
              ? 'top-0 right-0 h-full w-[min(720px,100vw)] data-ending-style:translate-x-6 data-starting-style:translate-x-6'
              : cn('top-1/2 left-1/2 max-h-[90vh] -translate-x-1/2 -translate-y-1/2 rounded-lg data-ending-style:scale-95 data-starting-style:scale-95', WIDTH[size]),
          )}
        >
          <form className="flex min-h-0 flex-1 flex-col" onSubmit={submit} noValidate>
            <div className="flex items-start justify-between gap-3 border-b border-border px-6 py-4">
              <div className="min-w-0">
                <DialogPrimitive.Title className="m-0 break-words text-lg font-bold leading-snug text-slate-900">{title}</DialogPrimitive.Title>
                {subtitle ? <div className="mt-0.5 break-words text-sm text-slate-500">{subtitle}</div> : null}
              </div>
              <DialogPrimitive.Close
                aria-label="Đóng"
                disabled={busy}
                className="inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-md text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <X className="size-4" />
              </DialogPrimitive.Close>
            </div>

            <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-6 py-4">{children}</div>

            {confirmingClose ? (
              <div role="alert" className="flex flex-wrap items-center justify-between gap-2 border-t border-amber-200 bg-amber-50 px-6 py-3 text-sm text-amber-900">
                <span>Đóng và bỏ các thay đổi đang nhập?</span>
                <span className="flex gap-2">
                  <Button type="button" variant="outline" size="sm" className="rounded-md bg-white" onClick={() => setConfirmingClose(false)}>
                    Tiếp tục nhập
                  </Button>
                  <Button type="button" size="sm" className="rounded-md bg-red-600 text-white hover:bg-red-700" onClick={() => { setConfirmingClose(false); onClose(); }}>
                    Đóng, bỏ thay đổi
                  </Button>
                </span>
              </div>
            ) : null}

            {error ? (
              <p role="alert" className="m-0 break-words border-t border-red-200 bg-red-50 px-6 py-2.5 text-sm text-red-800">
                {error}
              </p>
            ) : null}

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-6 py-3">
              <div className="flex items-center gap-2">{footerStart}</div>
              <div className="flex items-center gap-3">
                <Button type="button" variant="outline" size="lg" className="rounded-md px-4" disabled={busy} onClick={requestClose}>
                  {submitLabel ? 'Huỷ' : 'Đóng'}
                </Button>
                {submitLabel ? (
                  <Button type="submit" size="lg" className="rounded-md px-4 font-semibold" disabled={busy || submitDisabled}>
                    {busy ? 'Đang lưu…' : submitLabel}
                  </Button>
                ) : null}
              </div>
            </div>
          </form>
        </DialogPrimitive.Popup>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

/** Một trường của biểu mẫu: nhãn, ô nhập, gợi ý, lỗi ngay dưới ô. */
export function FormField({
  label,
  htmlFor,
  required,
  hint,
  error,
  children,
  className,
}: {
  readonly label: string;
  readonly htmlFor?: string;
  readonly required?: boolean;
  readonly hint?: ReactNode;
  readonly error?: string;
  readonly children: ReactNode;
  readonly className?: string;
}) {
  return (
    <div className={cn('flex min-w-0 flex-col gap-1.5', className)}>
      <label htmlFor={htmlFor} className="text-sm font-semibold text-slate-700">
        {label}
        {required ? <span className="text-red-600"> *</span> : null}
      </label>
      {children}
      {error ? <small className="break-words text-xs text-red-700">{error}</small> : hint ? <small className="break-words text-xs text-slate-500">{hint}</small> : null}
    </div>
  );
}
