'use client';

import type { ReactNode } from 'react';
import { Dialog, DialogContent, DialogTitle } from '../dialog';
import { useCloseGuard } from '../use-close-guard';

/**
 * Hộp thoại (popup modal) xem chi tiết một đơn: giữa màn hình, rộng tới 720px, cao tối đa 90% màn hình (nội dung cuộn bên
 * trong, chân hành động dính đáy); điện thoại thì toàn màn hình. Đóng bằng nút X, phím Esc hoặc bấm ra ngoài; chỉ hỏi lại khi
 * có ý kiến đang gõ dở (`dirty`). `children` là panel chi tiết; hộp thoại con (từ chối, chỉnh sửa) đặt trong `children` hoặc
 * `nested` để nằm trong cùng lớp modal.
 */
export function ApprovalDetailModal({
  title,
  dirty,
  onClose,
  children,
  nested,
}: {
  /** Tên đọc cho trình đọc màn hình, ví dụ "Đơn của Nguyễn Văn An". */
  title: string;
  dirty: boolean;
  onClose: () => void;
  children: ReactNode;
  nested?: ReactNode;
}) {
  const guard = useCloseGuard({ dirty, onClose });
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) guard.requestClose();
      }}
    >
      <DialogContent
        showCloseButton
        className="max-h-[90dvh] w-[calc(100%-2rem)] gap-0 border-0 bg-white p-0 sm:max-w-[720px] max-sm:left-0 max-sm:top-0 max-sm:h-dvh max-sm:max-h-none max-sm:w-screen max-sm:max-w-none max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-none"
      >
        <DialogTitle className="sr-only">{title}</DialogTitle>
        {children}
        {nested}
      </DialogContent>
      {guard.confirm}
    </Dialog>
  );
}
