'use client';

import { CHAT_ALIAS_MAX_LENGTH } from '@enterprise-platform/contracts-chat';
import { useState } from 'react';
import styles from './chat.module.scss';
import { Shell } from './conversation-dialogs';

/**
 * Hộp "Đổi tên gợi nhớ": đặt một tên riêng (chỉ mình thấy) cho một người hoặc một cuộc trao đổi công việc. Tên thật hiện bên dưới
 * ô nhập để biết đang đổi cho ai. Enter lưu, Esc đóng; lưu rỗng hoặc bấm "Xoá tên gợi nhớ" là bỏ tên. Lỗi hiện ngay trong hộp.
 */
export function AliasDialog({
  realName,
  initial,
  title = 'Đổi tên gợi nhớ',
  description,
  maxLength = CHAT_ALIAS_MAX_LENGTH,
  fieldLabel = 'Tên gợi nhớ',
  clearLabel = 'Xoá tên gợi nhớ',
  showRealName = true,
  onSave,
  onClose,
}: {
  /** Tên thật (không đổi) hiện dưới ô nhập. */
  realName: string;
  /** Tên gợi nhớ hiện tại (rỗng nếu chưa đặt). */
  initial: string;
  title?: string;
  description?: string;
  maxLength?: number;
  /** Nhãn ô nhập (mặc định 'Tên gợi nhớ'; đổi tên nhóm dùng 'Tên nhóm'). */
  fieldLabel?: string;
  /** Nhãn nút xoá tên; `null` ẩn nút (đổi tên nhóm không có xoá). */
  clearLabel?: string | null;
  /** Hiện dòng 'Tên thật' dưới ô nhập. */
  showRealName?: boolean;
  /** `null` là xoá tên gợi nhớ; ném lỗi thì hộp giữ nguyên và hiện lỗi. */
  onSave: (alias: string | null) => Promise<void>;
  onClose: () => void;
}) {
  const [value, setValue] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const clean = value.replace(/\s+/g, ' ').trim();

  const submit = async (alias: string | null) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await onSave(alias);
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không lưu được tên gợi nhớ.');
      setBusy(false);
    }
  };

  return (
    <Shell
      labelId="chat-alias-dialog"
      title={title}
      description={description ?? 'Chỉ mình bạn thấy tên này. Tên thật không thay đổi.'}
      onClose={onClose}
      foot={
        <div className={styles.dialogFoot}>
          {initial && clearLabel ? (
            <button type="button" className={styles.ghost} disabled={busy} onClick={() => void submit(null)}>
              {clearLabel}
            </button>
          ) : null}
          <button type="button" className={styles.ghost} disabled={busy} onClick={onClose}>
            Huỷ
          </button>
          <button type="button" className={styles.primary} disabled={busy || clean === initial.trim()} onClick={() => void submit(clean || null)}>
            {busy ? 'Đang lưu…' : 'Lưu'}
          </button>
        </div>
      }
    >
      <div className={styles.dialogBody}>
        <div className={styles.field}>
          <div className={styles.fieldHeader}>
            <label htmlFor="chat-alias-input">{fieldLabel}</label>
            <span className={styles.fieldHint}>
              {value.length}/{maxLength}
            </span>
          </div>
          <input
            id="chat-alias-input"
            value={value}
            maxLength={maxLength}
            autoFocus
            placeholder={realName}
            onChange={(event) => setValue(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing && clean !== initial.trim()) void submit(clean || null);
            }}
          />
          {showRealName ? <small className={styles.fieldHint}>Tên thật: {realName}</small> : null}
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
