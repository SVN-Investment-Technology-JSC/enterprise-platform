'use client';

import {
  PROCEDURE_ATTACHMENT_DELETE_REASON_MAX,
  type ProcedureAttachment,
} from '@enterprise-platform/contracts-procedure-engine';
import { MinimalPopupForm } from '@enterprise-platform/shared-ui';
import { useState } from 'react';
import styles from './workspace-board.module.scss';

/**
 * Xác nhận xoá một tài liệu đính kèm (tải nhầm, tải trùng). Lý do không bắt buộc. Bấm ra ngoài hộp, phím Esc hay "Giữ
 * lại" đều đóng mà không xoá. Lỗi từ server hiện ngay trong hộp để người dùng đọc và thử lại.
 */
export function DeleteAttachmentDialog({
  file,
  onClose,
  onDelete,
}: {
  readonly file: ProcedureAttachment;
  readonly onClose: () => void;
  /** Ném lỗi (có `message` tiếng Việt từ server) khi không xoá được. */
  readonly onDelete: (file: ProcedureAttachment, reason: string) => Promise<void>;
}) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  return (
    <MinimalPopupForm
      isOpen
      title="Xoá tài liệu"
      subtitle={file.fileName}
      onClose={onClose}
      isSubmitting={busy}
      maxWidth={520}
    >
      <form
        className={styles.createFormBody}
        onSubmit={(event) => {
          event.preventDefault();
          if (busy) return;
          setBusy(true);
          setError(undefined);
          onDelete(file, reason.trim())
            .then(onClose)
            .catch((cause: unknown) => {
              setError(cause instanceof Error ? cause.message : 'Không xoá được tài liệu.');
              setBusy(false);
            });
        }}
      >
        <p className={styles.reversalNote}>
          Tệp sẽ biến khỏi danh sách tài liệu của hồ sơ, không xem hay tải về được nữa. Việc xoá được ghi vào lịch sử thao tác
          của hồ sơ. Bản đã đưa sang tài liệu của dự án (nếu có) vẫn được giữ.
        </p>

        <div className={styles.createFieldGroup}>
          <label className={styles.createFieldLabel} htmlFor="delete-attachment-reason">
            Lý do xoá (không bắt buộc)
          </label>
          <textarea
            id="delete-attachment-reason"
            className={styles.createTextInput}
            rows={3}
            maxLength={PROCEDURE_ATTACHMENT_DELETE_REASON_MAX}
            placeholder="VD: Tải nhầm tệp, tải trùng"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            disabled={busy}
            autoFocus
          />
        </div>

        {error ? (
          <p className={styles.createScheduleError} role="alert">
            {error}
          </p>
        ) : null}

        <div className={styles.createFormActions}>
          <button type="button" className={styles.createCancelBtn} onClick={onClose} disabled={busy}>
            Giữ lại
          </button>
          <button type="submit" className={styles.createSubmitBtnRed} disabled={busy}>
            {busy ? 'Đang xoá…' : 'Xoá tệp'}
          </button>
        </div>
      </form>
    </MinimalPopupForm>
  );
}
