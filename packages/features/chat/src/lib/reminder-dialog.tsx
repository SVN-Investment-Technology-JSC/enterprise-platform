'use client';

import {
  CHAT_REMINDER_REPEATS,
  CHAT_REMINDER_REPEAT_LABEL,
  CHAT_REMINDER_TITLE_MAX,
  type ChatReminderAudience,
  type ChatReminderRepeat,
  type CreateChatReminderRequest,
} from '@enterprise-platform/contracts-chat';
import { SearchableSelect } from '@enterprise-platform/shared-ui';
import { DateTimePickerInput } from '@enterprise-platform/shared-ui/date-picker';
import { useState } from 'react';
import styles from './chat.module.scss';
import { Shell } from './conversation-dialogs';
import { reminderFormProblem } from './reminder-format';
import rstyles from './reminders.module.scss';

export interface ReminderFormValue {
  readonly title: string;
  readonly remindAt: string;
  readonly repeat: ChatReminderRepeat;
  readonly audience: ChatReminderAudience;
}

/**
 * Hộp "Tạo nhắc hẹn" / "Sửa nhắc hẹn": nội dung, ngày giờ, lặp lại, và ai nhận thông báo. Enter ở ô nội dung lưu, Esc đóng.
 * Lỗi (kể cả từ máy chủ) hiện ngay trong hộp và hộp được giữ nguyên.
 */
export function ReminderDialog({
  mode,
  initial,
  allowAll,
  allLabel,
  onSave,
  onClose,
}: {
  readonly mode: 'create' | 'edit';
  readonly initial: ReminderFormValue;
  readonly allowAll: boolean;
  readonly allLabel: string;
  readonly onSave: (value: CreateChatReminderRequest) => Promise<void>;
  readonly onClose: () => void;
}) {
  const [title, setTitle] = useState(initial.title);
  const [remindAt, setRemindAt] = useState(initial.remindAt);
  const [repeat, setRepeat] = useState<ChatReminderRepeat>(initial.repeat);
  const [audience, setAudience] = useState<ChatReminderAudience>(allowAll ? initial.audience : 'SELF');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    if (busy) return;
    const problem = reminderFormProblem({ title, remindAt, repeat });
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onSave({ title: title.replace(/\s+/g, ' ').trim(), remindAt, repeat, audience });
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không lưu được nhắc hẹn.');
      setBusy(false);
    }
  };

  return (
    <Shell
      labelId="chat-reminder-dialog"
      title={mode === 'create' ? 'Tạo nhắc hẹn' : 'Sửa nhắc hẹn'}
      description="Đến giờ hẹn, hệ thống gửi thông báo vào chuông, màn hình và thông báo Windows."
      onClose={onClose}
      foot={
        <div className={styles.dialogFoot}>
          <button type="button" className={styles.ghost} disabled={busy} onClick={onClose}>
            Huỷ
          </button>
          <button type="button" className={styles.primary} disabled={busy} onClick={() => void submit()}>
            {busy ? 'Đang lưu…' : mode === 'create' ? 'Tạo nhắc hẹn' : 'Lưu'}
          </button>
        </div>
      }
    >
      <div className={styles.dialogBody}>
        <div className={styles.field}>
          <div className={styles.fieldHeader}>
            <label htmlFor="chat-reminder-title">Nội dung nhắc hẹn</label>
            <span className={styles.fieldHint}>
              {title.length}/{CHAT_REMINDER_TITLE_MAX}
            </span>
          </div>
          <input
            id="chat-reminder-title"
            value={title}
            maxLength={CHAT_REMINDER_TITLE_MAX}
            autoFocus
            placeholder="Ví dụ: Gửi báo giá cho khách"
            onChange={(event) => setTitle(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) void submit();
            }}
          />
        </div>
        <div className={styles.field}>
          <label htmlFor="chat-reminder-time">Ngày giờ</label>
          <DateTimePickerInput id="chat-reminder-time" aria-label="Ngày giờ nhắc hẹn" value={remindAt} onChange={setRemindAt} height={38} />
        </div>
        <div className={styles.field}>
          <span className={styles.fieldLabel}>Lặp lại</span>
          <SearchableSelect
            name="chat-reminder-repeat"
            options={CHAT_REMINDER_REPEATS.map((value) => ({ value, label: CHAT_REMINDER_REPEAT_LABEL[value] }))}
            value={repeat}
            height={38}
            clearable={false}
            searchInDropdown
            hideDropdownSearch
            dropdownMinWidth={200}
            onChange={(value) => setRepeat(value as ChatReminderRepeat)}
          />
        </div>
        <div className={styles.field} role="radiogroup" aria-label="Thông báo cho">
          <span className={styles.fieldLabel}>Thông báo cho</span>
          <div className={rstyles.choices}>
            <label className={rstyles.choice}>
              <input type="radio" name="chat-reminder-audience" checked={audience === 'SELF'} onChange={() => setAudience('SELF')} />
              Chỉ mình tôi
            </label>
            {allowAll ? (
              <label className={rstyles.choice}>
                <input type="radio" name="chat-reminder-audience" checked={audience === 'ALL'} onChange={() => setAudience('ALL')} />
                {allLabel}
              </label>
            ) : null}
          </div>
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
