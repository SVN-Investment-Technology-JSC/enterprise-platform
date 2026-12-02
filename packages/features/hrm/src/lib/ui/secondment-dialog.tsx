'use client';

import type { ReactNode } from 'react';
import { XIcon } from 'lucide-react';
import { cn } from '../utils';
import { Button } from './button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './dialog';

/**
 * Chuẩn hộp thoại của màn Điều động (lập, sửa ngày, kết thúc sớm, huỷ, đổi dự án, cài đặt): rộng thoáng, cao tối đa 90% màn hình
 * với vùng nội dung cuộn riêng và chân (Huỷ / Lưu...) ghim ở đáy; header có lề rộng, tiêu đề không dính mép, nút đóng cân với
 * tiêu đề. Màn hẹp (di động) phủ kín màn hình. Nền mờ phủ trọn màn hình do `DialogContent` đảm nhiệm.
 */
const WIDTHS = {
  /** Hộp lập / sửa lệnh. */
  form: 'sm:w-[min(860px,calc(100vw-32px))]',
  /** Hộp ngắn: sửa ngày, huỷ. */
  compact: 'sm:w-[min(560px,calc(100vw-32px))]',
  /** Hộp cài đặt. */
  medium: 'sm:w-[min(680px,calc(100vw-32px))]',
} as const;

export type SecondmentDialogSize = keyof typeof WIDTHS;

export const SECONDMENT_LABEL = 'mb-1.5 block text-[13px] font-semibold text-slate-700';
export const SECONDMENT_INPUT = 'h-[42px] text-sm';
export const SECONDMENT_CONTROL_HEIGHT = 42;
export const SECONDMENT_TEXTAREA =
  'min-h-[120px] w-full rounded-md border border-slate-300 px-3 py-2.5 text-sm leading-6 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100';
export const SECONDMENT_FOOTER_BUTTON = 'h-10 px-4 text-sm';

export function SecondmentDialog({
  title,
  description,
  size = 'form',
  busy = false,
  onClose,
  footer,
  children,
}: {
  title: ReactNode;
  description?: ReactNode;
  size?: SecondmentDialogSize;
  /** Đang lưu: không cho đóng bằng nền / Esc / nút đóng. */
  busy?: boolean;
  onClose: () => void;
  footer: ReactNode;
  children: ReactNode;
}) {
  return (
    <Dialog open onOpenChange={(open) => (!open && !busy ? onClose() : undefined)}>
      <DialogContent
        showCloseButton={false}
        data-testid="secondment-dialog"
        className={cn(
          'max-h-none max-w-none gap-0 rounded-none max-sm:top-0 max-sm:left-0 max-sm:h-dvh max-sm:w-screen max-sm:translate-x-0 max-sm:translate-y-0',
          'sm:max-h-[90vh] sm:rounded-2xl',
          WIDTHS[size],
        )}
      >
        <DialogHeader className="flex shrink-0 flex-row items-start justify-between gap-4 border-b border-slate-100 px-6 py-4">
          <div className="min-w-0 space-y-1">
            <DialogTitle className="text-lg leading-7 font-bold">{title}</DialogTitle>
            {description ? <DialogDescription className="text-[13px] leading-5">{description}</DialogDescription> : null}
          </div>
          <DialogClose
            render={<Button aria-label="Đóng" className="shrink-0 text-slate-400 hover:text-slate-600" size="icon" variant="ghost" disabled={busy} />}
          >
            <XIcon className="size-4" />
          </DialogClose>
        </DialogHeader>
        <div data-testid="secondment-dialog-body" className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
          {children}
        </div>
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2.5 border-t border-slate-100 bg-white px-6 py-4">
          {footer}
        </div>
      </DialogContent>
    </Dialog>
  );
}
