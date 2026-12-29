'use client';

import type { ChatReminder } from '@enterprise-platform/contracts-chat';
import { AlarmClock, Check, Pencil, Plus, Trash2 } from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import styles from './chat.module.scss';
import type { ReminderAdapter } from './chat-reminders-api';
import { defaultReminderTime, describeReminderTime, reminderRepeatLabel, reminderState } from './reminder-format';
import rstyles from './reminders.module.scss';
import { useChatReminders } from './use-chat-reminders';

// Hộp chọn ngày giờ kéo theo thư viện lịch của Ant Design: chỉ tải khi người dùng mở hộp, để khung chat không nặng thêm.
const ReminderDialog = lazy(() => import('./reminder-dialog').then((module) => ({ default: module.ReminderDialog })));

/** Gợi ý điền sẵn khi tạo nhắc từ một tin ("Nhắc về tin này"). */
export interface ReminderDraft {
  readonly title: string;
  readonly messageId: string | null;
}

type DialogState = { readonly mode: 'create'; readonly draft: ReminderDraft | null } | { readonly mode: 'edit'; readonly reminder: ChatReminder };

function errorText(cause: unknown, fallback: string): string {
  return cause instanceof Error && cause.message ? cause.message : fallback;
}

/**
 * Nút "Nhắc hẹn" ở header khung chat, kèm danh sách nhắc hẹn của hội thoại (popover) và hộp tạo/sửa. Chat nội bộ và trao
 * đổi công việc dùng chung; khác nhau chỉ ở `adapter`. `open` do bên ngoài điều khiển để khung thông tin hội thoại cũng mở
 * được; `draft` do bên ngoài đặt (menu tin "Nhắc về tin này") sẽ mở thẳng hộp tạo đã điền sẵn.
 */
export function ChatReminders({
  adapter,
  open,
  onOpenChange,
  draft,
  onDraftHandled,
  onJumpToMessage,
  buttonClassName,
}: {
  readonly adapter: ReminderAdapter;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly draft: ReminderDraft | null;
  readonly onDraftHandled: () => void;
  readonly onJumpToMessage?: (messageId: string) => void;
  /** Lớp của nút ở đầu khung khi nơi dùng có kiểu nút riêng (chat với khách); vắng thì dùng nút của chat nội bộ. */
  readonly buttonClassName?: string;
}) {
  const state = useChatReminders(adapter);
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const anchor = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  // Danh sách canh phải theo nút; màn hẹp mà nút không sát mép phải (vd. còn nút ⋯ bên cạnh) thì dịch sang phải cho khỏi tràn mép trái (cách mép 12px).
  const [shift, setShift] = useState(0);
  useLayoutEffect(() => {
    if (!open) {
      setShift(0);
      return undefined;
    }
    const fit = () => {
      const box = anchor.current?.getBoundingClientRect();
      const width = panel.current?.offsetWidth ?? 0;
      if (!box || !width) return;
      const left = box.right - width;
      setShift(left < 12 ? Math.min(12 - left, Math.max(0, window.innerWidth - 12 - box.right)) : 0);
    };
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [open]);

  // Tạo từ một tin: mở thẳng hộp tạo đã điền sẵn.
  useEffect(() => {
    if (!draft) return;
    setDialog({ mode: 'create', draft });
    onDraftHandled();
  }, [draft, onDraftHandled]);

  // Bấm ra ngoài hoặc Esc thì đóng danh sách (hộp thoại tự lo Esc của nó).
  useEffect(() => {
    if (!open || dialog) return;
    const onDown = (event: MouseEvent) => {
      if (anchor.current && !anchor.current.contains(event.target as Node)) onOpenChange(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onOpenChange(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, dialog, onOpenChange]);

  // Mở danh sách thì tải lại (người khác có thể vừa tạo nhắc cho cả hội thoại).
  const { reload } = state;
  useEffect(() => {
    if (open) void reload();
  }, [open, reload]);

  const act = useCallback(async (id: string, work: () => Promise<unknown>, fallback: string) => {
    setBusyId(id);
    setError(null);
    try {
      await work();
    } catch (cause) {
      setError(errorText(cause, fallback));
    } finally {
      setBusyId(null);
      setConfirming(null);
    }
  }, []);

  const label = state.dueCount > 0 ? `Nhắc hẹn (${state.dueCount} đã đến giờ)` : 'Nhắc hẹn';

  return (
    <div className={rstyles.anchor} ref={anchor}>
      <button
        type="button"
        className={buttonClassName ?? (open ? `${styles.iconButton} ${styles.iconButtonActive}` : styles.iconButton)}
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={label}
        onClick={() => onOpenChange(!open)}
      >
        <AlarmClock aria-hidden="true" {...(buttonClassName ? { size: 18 } : {})} />
        {state.dueCount > 0 ? (
          <span className={rstyles.badge} aria-hidden="true">
            {state.dueCount > 9 ? '9+' : state.dueCount}
          </span>
        ) : null}
      </button>

      {open ? (
        <div ref={panel} className={rstyles.panel} style={shift ? { right: -shift } : undefined} role="dialog" aria-label="Nhắc hẹn của cuộc trò chuyện">
          <div className={rstyles.panelHead}>
            <strong>Nhắc hẹn</strong>
            <button type="button" className={rstyles.create} onClick={() => setDialog({ mode: 'create', draft: null })}>
              <Plus aria-hidden="true" /> Tạo nhắc hẹn
            </button>
          </div>
          {error ? (
            <p className={rstyles.panelError} role="alert">
              {error}
            </p>
          ) : null}
          {state.loading && state.reminders.length === 0 ? (
            <div className={rstyles.empty}>Đang tải…</div>
          ) : state.reminders.length === 0 ? (
            <div className={rstyles.empty}>Chưa có nhắc hẹn nào. Bấm “Tạo nhắc hẹn” để đặt giờ nhắc.</div>
          ) : (
            <ul className={rstyles.list}>
              {state.reminders.map((reminder) => {
                const status = reminderState(reminder, state.now);
                const busy = busyId === reminder.id;
                return (
                  <li key={reminder.id} className={status === 'done' ? `${rstyles.item} ${rstyles.itemDone}` : rstyles.item}>
                    <button
                      type="button"
                      className={reminder.done ? `${rstyles.check} ${rstyles.checkOn}` : rstyles.check}
                      aria-label={reminder.done ? 'Đánh dấu chưa hoàn thành' : 'Đánh dấu đã hoàn thành'}
                      title={reminder.canManage ? (reminder.done ? 'Đánh dấu chưa hoàn thành' : 'Đánh dấu đã hoàn thành') : 'Chỉ người tạo mới đánh dấu được'}
                      disabled={busy || !reminder.canManage}
                      onClick={() => void act(reminder.id, () => state.update(reminder.id, { done: !reminder.done }), 'Không cập nhật được nhắc hẹn.')}
                    >
                      {reminder.done ? <Check aria-hidden="true" /> : null}
                    </button>
                    <div className={rstyles.itemBody}>
                      <span className={rstyles.itemTitle}>{reminder.title}</span>
                      <span className={rstyles.itemMeta}>
                        <span className={status === 'due' ? rstyles.due : status === 'upcoming' ? rstyles.upcoming : undefined}>
                          {status === 'due' ? 'Đã đến giờ · ' : ''}
                          {describeReminderTime(reminder.remindAt, state.now)}
                        </span>
                        {reminder.repeat !== 'NONE' ? <span>{reminderRepeatLabel(reminder.repeat)}</span> : null}
                        <span>{reminder.audience === 'ALL' ? adapter.allLabel : 'Chỉ mình tôi'}</span>
                        <span>Tạo bởi {reminder.createdByName}</span>
                        {reminder.messageId && onJumpToMessage ? (
                          <button
                            type="button"
                            className={rstyles.linkButton}
                            onClick={() => {
                              onOpenChange(false);
                              onJumpToMessage(reminder.messageId as string);
                            }}
                          >
                            Xem tin nhắn
                          </button>
                        ) : null}
                      </span>
                    </div>
                    {reminder.canManage ? (
                      confirming === reminder.id ? (
                        <div className={rstyles.itemActions}>
                          <button type="button" className={rstyles.linkButton} disabled={busy} onClick={() => void act(reminder.id, () => state.remove(reminder.id), 'Không xoá được nhắc hẹn.')}>
                            Xoá
                          </button>
                          <button type="button" className={rstyles.linkButton} onClick={() => setConfirming(null)}>
                            Giữ
                          </button>
                        </div>
                      ) : (
                        <div className={rstyles.itemActions}>
                          <button type="button" className={rstyles.small} aria-label="Sửa nhắc hẹn" title="Sửa" disabled={busy} onClick={() => setDialog({ mode: 'edit', reminder })}>
                            <Pencil aria-hidden="true" />
                          </button>
                          <button type="button" className={rstyles.small} aria-label="Xoá nhắc hẹn" title="Xoá" disabled={busy} onClick={() => setConfirming(reminder.id)}>
                            <Trash2 aria-hidden="true" />
                          </button>
                        </div>
                      )
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      ) : null}

      {dialog ? (
        <Suspense fallback={null}>
          <ReminderDialog
            mode={dialog.mode}
            initial={
              dialog.mode === 'edit'
                ? { title: dialog.reminder.title, remindAt: dialog.reminder.remindAt, repeat: dialog.reminder.repeat, audience: dialog.reminder.audience }
                : { title: dialog.draft?.title ?? '', remindAt: defaultReminderTime(), repeat: 'NONE', audience: 'SELF' }
            }
            allowAll={state.allowAll}
            allLabel={state.allLabel}
            onClose={() => setDialog(null)}
            onSave={async (value) => {
              if (dialog.mode === 'edit') {
                await state.update(dialog.reminder.id, value);
              } else {
                await state.create({ ...value, ...(dialog.draft?.messageId ? { messageId: dialog.draft.messageId } : {}) });
                // Tạo xong thì mở danh sách để người dùng thấy nhắc vừa đặt.
                onOpenChange(true);
              }
            }}
          />
        </Suspense>
      ) : null}
    </div>
  );
}
