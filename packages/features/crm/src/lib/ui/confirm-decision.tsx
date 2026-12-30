'use client';

import { useState, type ReactNode } from 'react';
import { FormDialog } from './form-dialog';

export interface ConfirmDecisionProps {
  /** Câu hỏi nêu đúng việc sắp làm: "Trình duyệt báo giá BG-0012?". */
  readonly title: string;
  readonly subtitle?: ReactNode;
  /** Nhãn nút đồng ý, là động từ của việc đó ("Trình duyệt"), không ghi "OK". */
  readonly confirmLabel: string;
  readonly cancelLabel?: string;
  readonly danger?: boolean;
  /** Hậu quả của quyết định, số liệu và ý kiến sẽ gửi. */
  readonly children: ReactNode;
  readonly onClose: () => void;
  /** Gửi quyết định. Xong thì hộp đóng; ném lỗi thì hộp giữ mở và hiện câu lỗi. */
  readonly onConfirm: () => Promise<unknown> | unknown;
}

/**
 * Hộp xác nhận dùng chung cho MỌI quyết định trong CRM (trình, duyệt, từ chối, thu hồi, lập lại, chốt, xác nhận, huỷ...): bấm nút
 * chỉ mở hộp này, người dùng đồng ý thì mới gọi API. Đang gửi thì khoá nút để không gửi hai lần.
 */
export function ConfirmDecision({ title, subtitle, confirmLabel, cancelLabel = 'Xem lại', danger, children, onClose, onConfirm }: ConfirmDecisionProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  async function confirm() {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await onConfirm();
      onClose();
    } catch (cause) {
      setError((cause as { message?: string } | null)?.message || 'Không thực hiện được. Thử lại sau.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <FormDialog
      size="md"
      title={title}
      subtitle={subtitle}
      submitLabel={confirmLabel}
      submittingLabel="Đang gửi…"
      cancelLabel={cancelLabel}
      danger={danger}
      submitting={busy}
      error={error}
      onClose={onClose}
      onSubmit={() => void confirm()}
    >
      {children}
    </FormDialog>
  );
}
