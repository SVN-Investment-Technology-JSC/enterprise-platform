'use client';

import { VnNumberInput } from '@enterprise-platform/shared-ui';
import { CircleAlert, CheckCircle2, LoaderCircle } from 'lucide-react';
import { useEffect, useId, useState, type ComponentProps, type FormEvent, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { cn } from '@/lib/utils';

/** Các điều khiển dùng chung cho hộp sửa hạn mức, tính năng, gói mua thêm và trang gói dịch vụ. */

export const INPUT_CLASS =
  'h-9 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 outline-none transition-colors placeholder:text-slate-400 focus-visible:border-blue-600 focus-visible:ring-2 focus-visible:ring-blue-600/20 disabled:cursor-not-allowed disabled:bg-slate-50 disabled:opacity-60';

export function Field({
  label,
  hint,
  className,
  children,
}: {
  label: ReactNode;
  hint?: string;
  className?: string;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <div className={cn('grid content-start gap-1.5', className)} role="group" aria-labelledby={id}>
      <span className="text-sm font-semibold text-slate-700" id={id}>
        {label}
      </span>
      {children}
      {hint ? <span className="text-xs text-slate-500">{hint}</span> : null}
    </div>
  );
}

export interface SegmentOption<T extends string> {
  readonly value: T;
  readonly label: string;
}

/** Nhóm nút chọn một trong vài giá trị ngắn (Theo gói / Bật / Tắt, Giới hạn / Không giới hạn / Chặn). */
export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  disabled,
  'aria-label': ariaLabel,
  size = 'md',
}: {
  options: readonly SegmentOption<T>[];
  value: T;
  onChange: (value: T) => void;
  disabled?: boolean;
  'aria-label': string;
  size?: 'sm' | 'md';
}) {
  return (
    <div
      aria-label={ariaLabel}
      className="inline-flex max-w-full flex-wrap overflow-hidden rounded-lg border border-slate-300 bg-white"
      role="radiogroup"
    >
      {options.map((option, index) => {
        const active = option.value === value;
        return (
          <button
            aria-checked={active}
            className={cn(
              'font-medium transition-colors focus-visible:relative focus-visible:z-10 focus-visible:ring-2 focus-visible:ring-blue-600/40 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-60',
              size === 'sm' ? 'px-2.5 py-1 text-xs' : 'px-3 py-1.5 text-sm',
              index > 0 && 'border-l border-slate-300',
              active ? 'bg-blue-600 text-white' : 'bg-white text-slate-700 hover:bg-slate-50',
            )}
            disabled={disabled}
            key={option.value}
            onClick={() => onChange(option.value)}
            role="radio"
            type="button"
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

/** Ô nhập số nguyên hoặc tiền, tự chèn dấu chấm hàng nghìn khi gõ (gõ 10000 hiện 10.000). Giá trị ra là chuỗi chuẩn. */
export function MoneyInput({
  value,
  onChange,
  maxDecimals = 0,
  placeholder,
  disabled,
  invalid,
  'aria-label': ariaLabel,
}: {
  value: string;
  onChange: (canonical: string) => void;
  /** Tiền đồng: 0; số lượng nguyên: 0. */
  maxDecimals?: number;
  placeholder?: string;
  disabled?: boolean;
  invalid?: boolean;
  'aria-label'?: string;
}) {
  return (
    <VnNumberInput
      aria-invalid={invalid || undefined}
      aria-label={ariaLabel}
      className={cn(INPUT_CLASS, 'aria-[invalid=true]:border-red-500')}
      disabled={disabled}
      maxDecimals={maxDecimals}
      onChange={onChange}
      placeholder={placeholder}
      value={value}
    />
  );
}

export function ErrorNote({ message }: { message: string | undefined | null }) {
  if (!message) return null;
  return (
    <div
      className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-sm font-medium text-red-800"
      role="alert"
    >
      <CircleAlert className="mt-0.5 size-4 shrink-0" />
      <span className="min-w-0 break-words">{message}</span>
    </div>
  );
}

export function NoticeNote({ message }: { message: string | undefined | null }) {
  if (!message) return null;
  return (
    <div
      className="flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2.5 text-sm font-medium text-emerald-800"
      role="status"
    >
      <CheckCircle2 className="mt-0.5 size-4 shrink-0" />
      <span className="min-w-0 break-words">{message}</span>
    </div>
  );
}

export function WarningNote({ message }: { message: string }) {
  return (
    <div
      className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2.5 text-sm font-medium text-amber-900"
      role="alert"
    >
      <CircleAlert className="mt-0.5 size-4 shrink-0" />
      <span className="min-w-0 break-words">{message}</span>
    </div>
  );
}

export function Spinner({ label }: { label: string }) {
  return (
    <div className="flex items-center justify-center gap-2 py-10 text-sm text-slate-500" role="status">
      <LoaderCircle className="size-4 animate-spin" />
      {label}
    </div>
  );
}

export function PrimaryButton({
  busy,
  children,
  ...props
}: Omit<ComponentProps<typeof Button>, 'variant'> & { busy?: boolean }) {
  return (
    <Button className="bg-blue-600 text-white hover:bg-blue-700" {...props} disabled={props.disabled || busy}>
      {busy ? <LoaderCircle className="animate-spin" /> : null}
      {children}
    </Button>
  );
}

/**
 * Hộp thoại nhập liệu. Bấm ra ngoài hoặc nhấn Esc thì đóng ngay cho nhanh; nếu đã nhập dở (`dirty`) thì hỏi lại ngay
 * trong hộp ("Tiếp tục nhập" / "Đóng và bỏ") để không mất dữ liệu. Đang gửi (`busy`) thì không đóng được.
 */
export function FormDialog({
  open,
  title,
  description,
  dirty,
  busy,
  error,
  warning,
  submitLabel,
  submitDisabled,
  widthClass = 'sm:max-w-xl',
  onClose,
  onSubmit,
  children,
}: {
  open: boolean;
  title: string;
  description?: string;
  dirty: boolean;
  busy: boolean;
  error?: string | null;
  /** Cảnh báo (vd tenant sẽ bị chặn ngay) hiện phía trên nút Lưu. */
  warning?: string | null;
  submitLabel: string;
  submitDisabled?: boolean;
  widthClass?: string;
  onClose: () => void;
  onSubmit: () => void;
  children: ReactNode;
}) {
  const [confirmingClose, setConfirmingClose] = useState(false);

  useEffect(() => {
    if (!open) setConfirmingClose(false);
  }, [open]);

  // Trình duyệt cảnh báo khi tải lại hoặc đóng tab lúc đang nhập dở.
  useEffect(() => {
    if (!open || !dirty || busy) return undefined;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [open, dirty, busy]);

  function requestClose() {
    if (busy) return;
    if (dirty) {
      setConfirmingClose(true);
      return;
    }
    onClose();
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!busy) onSubmit();
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next, details) => {
        if (next) return;
        // Lịch chọn ngày của antd nằm ngoài hộp thoại: bấm vào lịch không phải là bấm ra ngoài.
        const target = details.event?.target;
        if (target instanceof Element && target.closest('.ant-picker-dropdown')) {
          details.cancel();
          return;
        }
        requestClose();
      }}
    >
      <DialogContent
        className={cn('max-h-[calc(100vh-2rem)] gap-0 overflow-hidden p-0', widthClass)}
        showCloseButton={!busy}
      >
        <form className="flex min-h-0 flex-1 flex-col" onSubmit={submit}>
          <DialogHeader className="border-b px-6 pt-5 pb-4">
            <DialogTitle className="pr-8 text-xl font-bold text-slate-900">{title}</DialogTitle>
            {description ? (
              <DialogDescription className="text-[13.5px] leading-snug text-slate-600">{description}</DialogDescription>
            ) : null}
          </DialogHeader>
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-5">{children}</div>
          <footer className="space-y-3 border-t bg-slate-50 px-6 py-4">
            {warning ? <WarningNote message={warning} /> : null}
            <ErrorNote message={error} />
            {confirmingClose ? (
              <div className="flex flex-wrap items-center justify-between gap-3" role="alert">
                <p className="text-sm font-medium text-slate-800">Thông tin vừa nhập chưa được lưu và sẽ bị mất.</p>
                <div className="flex gap-2">
                  <Button autoFocus onClick={() => setConfirmingClose(false)} type="button" variant="outline">
                    Tiếp tục nhập
                  </Button>
                  <Button onClick={onClose} type="button" variant="destructive">
                    Đóng và bỏ
                  </Button>
                </div>
              </div>
            ) : (
              <div className="flex items-center justify-end gap-2">
                <Button disabled={busy} onClick={requestClose} type="button" variant="outline">
                  Huỷ
                </Button>
                <PrimaryButton busy={busy} disabled={submitDisabled} type="submit">
                  {busy ? 'Đang lưu...' : submitLabel}
                </PrimaryButton>
              </div>
            )}
          </footer>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function Badge({ tone, children }: { tone: 'slate' | 'blue' | 'emerald' | 'amber' | 'red'; children: ReactNode }) {
  const classes = {
    slate: 'border-slate-200 bg-slate-100 text-slate-600',
    blue: 'border-blue-200 bg-blue-50 text-blue-700',
    emerald: 'border-emerald-200 bg-emerald-50 text-emerald-700',
    amber: 'border-amber-200 bg-amber-50 text-amber-800',
    red: 'border-red-200 bg-red-50 text-red-700',
  } as const;
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-md border px-2 py-0.5 text-xs font-semibold whitespace-nowrap',
        classes[tone],
      )}
    >
      {children}
    </span>
  );
}
