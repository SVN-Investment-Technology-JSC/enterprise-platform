'use client';

import type { ChatConversationView } from '@enterprise-platform/contracts-chat';
import { Plus, X } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import styles from './chat.module.scss';
import { ConversationAvatar } from './conversation-avatar';
import { useDialogResize } from './dialog-resize';
import { useEscape } from './group-dialog';

export function Shell({ labelId, title, description, onClose, children, foot, className, resizeKey }: {
  labelId: string;
  title: string;
  description?: string;
  onClose: () => void;
  children?: React.ReactNode;
  foot?: React.ReactNode;
  /** Lớp thêm cho khung hộp (đổi bề ngang), mặc định hộp hẹp. */
  className?: string;
  /** Bật kéo đổi kích thước (màn ≥ 600px) và nhớ cỡ theo khoá này; vắng thì hộp cố định như cũ. */
  resizeKey?: string;
}) {
  useEscape(onClose);
  const resize = useDialogResize(resizeKey);
  const view = (
    // Chỉ đóng khi NHẤN chuột xuống đúng lớp phủ: kéo tay nắm ra ngoài rồi thả không đóng hộp (nhấn bắt đầu trên tay nắm).
    <div className={`${styles.overlay} ${styles.overlayFloating}`} onMouseDown={(event) => event.target === event.currentTarget && !resize.resizing && onClose()}>
      <div
        ref={resize.ref}
        className={`${styles.dialog} ${className ?? styles.dialogNarrow}${resize.handles ? ` ${styles.dialogResizable}` : ''}${resize.resizing ? ` ${styles.dialogResizing}` : ''}`}
        style={resize.style}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelId}
      >
        <div className={styles.dialogHead}>
          <div className={styles.dialogHeadInfo}>
            <h3 id={labelId}>{title}</h3>
            {description ? <p>{description}</p> : null}
          </div>
          <button type="button" className={styles.iconButton} aria-label="Đóng" onClick={onClose}>
            <X aria-hidden="true" />
          </button>
        </div>
        {children}
        {foot}
        {resize.handles}
      </div>
    </div>
  );
  return typeof document === 'undefined' ? view : createPortal(view, document.body);
}

/**
 * Hộp xác nhận một thao tác xoá. Mặc định là "Xoá hội thoại" (phía mình): chat nội bộ và trao đổi công việc dùng chung;
 * truyền `title`/`confirmLabel` để dùng cho việc khác (xoá/thu hồi một tin).
 */
export function DeleteConversationDialog({
  name,
  description,
  onConfirm,
  onClose,
  title = 'Xoá hội thoại?',
  confirmLabel = 'Xoá hội thoại',
  busyLabel = 'Đang xoá…',
  errorFallback = 'Không xoá được hội thoại.',
  danger = true,
  extra,
}: {
  name: string;
  description: string;
  onConfirm: () => Promise<void>;
  onClose: () => void;
  title?: string;
  confirmLabel?: string;
  busyLabel?: string;
  errorFallback?: string;
  /** Nút xác nhận màu đỏ (mặc định, cho việc xoá); đặt false với việc không phá huỷ (vd. đánh dấu đã đọc tất cả). */
  danger?: boolean;
  /** Thêm dưới mô tả (vd. ô "Rời nhóm trong im lặng"). */
  extra?: ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      await onConfirm();
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : errorFallback);
      setBusy(false);
    }
  };
  return (
    <Shell
      labelId="chat-delete-conversation"
      title={title}
      description={name}
      onClose={onClose}
      foot={
        <div className={styles.dialogFoot}>
          <button type="button" className={styles.ghost} onClick={onClose} disabled={busy}>
            Huỷ
          </button>
          <button type="button" className={danger ? `${styles.primary} ${styles.primaryDanger}` : styles.primary} disabled={busy} onClick={() => void confirm()}>
            {busy ? busyLabel : confirmLabel}
          </button>
        </div>
      }
    >
      <div className={styles.dialogBody}>
        <p className={styles.dialogText}>{description}</p>
        {extra}
        {error ? (
          <p className={styles.formError} role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </Shell>
  );
}

/** "Thêm vào nhóm": thêm người của chat 1-1 vào một nhóm đã có, hoặc tạo nhóm mới với người đó. */
export function AddToGroupDialog({
  personName,
  groups,
  onPick,
  onCreateNew,
  onClose,
}: {
  personName: string;
  /** Nhóm mình đang ở mà người này chưa có trong đó. */
  groups: readonly ChatConversationView[];
  onPick: (group: ChatConversationView) => Promise<void>;
  onCreateNew: () => void;
  onClose: () => void;
}) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pick = async (group: ChatConversationView) => {
    setBusyId(group.id);
    setError(null);
    try {
      await onPick(group);
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không thêm được vào nhóm.');
      setBusyId(null);
    }
  };
  return (
    <Shell labelId="chat-add-to-group" title="Thêm vào nhóm" description={`Chọn nhóm để thêm ${personName}.`} onClose={onClose}>
      <div className={styles.dialogBody}>
        <button type="button" className={styles.pickRow} onClick={onCreateNew}>
          <span className={styles.groupIcon} aria-hidden="true">
            <Plus />
          </span>
          <span className={styles.pickInfo}>
            <span className={styles.pickName}>Tạo nhóm mới với {personName}</span>
          </span>
        </button>
        {groups.length === 0 ? <p className={styles.emptyList}>Không có nhóm nào để thêm (người này đã ở trong tất cả các nhóm của bạn).</p> : null}
        <div className={styles.pickList} role="list" aria-label="Nhóm">
          {groups.map((group) => (
            <button
              key={group.id}
              type="button"
              role="listitem"
              className={styles.pickRow}
              disabled={busyId !== null}
              onClick={() => void pick(group)}
            >
              <ConversationAvatar conversation={group} size={30} />
              <span className={styles.pickInfo}>
                <span className={styles.pickName}>{group.title ?? 'Nhóm'}</span>
                <small className={styles.pickEmail}>{group.memberCount} thành viên</small>
              </span>
              {busyId === group.id ? <small className={styles.fieldHint}>Đang thêm…</small> : null}
            </button>
          ))}
        </div>
        {error ? (
          <p className={styles.formError} role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </Shell>
  );
}
