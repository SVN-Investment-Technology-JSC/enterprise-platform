'use client';

import { CHAT_MAX_GROUP_MEMBERS, CHAT_MAX_TITLE_LENGTH, type ChatConversationView, type ChatPerson } from '@enterprise-platform/contracts-chat';
import { Popconfirm } from '@enterprise-platform/shared-ui';
import { UserMinus, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { chatApi } from './chat-api';
import styles from './chat.module.scss';
import { LeaveSilentOption } from './leave-silent-option';
import { ConversationAvatar } from './conversation-avatar';
import { GroupMembers } from './group-members';
import { MemberPicker } from './member-picker';

export function useEscape(onClose: () => void) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);
}

/** Tạo nhóm: đặt tên và chọn ít nhất một người. */
export function CreateGroupDialog({
  me,
  people,
  onClose,
  onCreated,
  initialMembers = [],
}: {
  me: string;
  people: readonly ChatPerson[];
  onClose: () => void;
  onCreated: (conversation: ChatConversationView) => void;
  /** Người đã chọn sẵn khi mở hộp (ví dụ "Tạo nhóm mới với người này" từ menu cuộc trò chuyện). */
  initialMembers?: readonly ChatPerson[];
  /** Giữ để tương thích: hộp chọn thành viên luôn nổi (portal ra body) vì cần chỗ rộng, phủ trong khung chat sẽ bị chật. */
  floating?: boolean;
}) {
  const [title, setTitle] = useState('');
  const [selected, setSelected] = useState<readonly string[]>(() => initialMembers.map((person) => person.id.toLowerCase()));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEscape(onClose);
  const canSubmit = title.trim().length > 0 && selected.length > 0 && !busy;
  const submit = async () => {
    if (!canSubmit) return;
    setBusy(true);
    setError(null);
    try {
      onCreated(await chatApi.group(title.trim(), selected));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không tạo được nhóm.');
      setBusy(false);
    }
  };
  const view = (
    <div className={`${styles.overlay} ${styles.overlayFloating}`} onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className={`${styles.dialog} ${styles.dialogWide}`} role="dialog" aria-modal="true" aria-labelledby="chat-create-group">
        <div className={styles.dialogHead}>
          <div className={styles.dialogHeadInfo}>
            <h3 id="chat-create-group">Tạo nhóm chat</h3>
          </div>
          <button type="button" className={styles.iconButton} aria-label="Đóng" onClick={onClose}>
            <X aria-hidden="true" />
          </button>
        </div>
        <div className={`${styles.dialogBody} ${styles.dialogBodyFill}`}>
          <div className={styles.field}>
            <div className={styles.fieldHeader}>
              <label htmlFor="chat-group-title">
                Tên nhóm <span className={styles.requiredStar}>*</span>
              </label>
              <span className={styles.fieldHint}>
                {title.length}/{CHAT_MAX_TITLE_LENGTH}
              </span>
            </div>
            <input
              id="chat-group-title"
              value={title}
              maxLength={CHAT_MAX_TITLE_LENGTH}
              autoFocus
              placeholder="Ví dụ: Phòng Kế toán, Dự án ERP..."
              onChange={(event) => setTitle(event.target.value)}
              onKeyDown={(event) => event.key === 'Enter' && void submit()}
            />
          </div>

          <div className={`${styles.field} ${styles.fieldFill}`}>
            <div className={styles.fieldHeader}>
              <span className={styles.fieldLabel}>
                Thành viên tham gia <span className={styles.requiredStar}>*</span>
              </span>
              <span className={styles.fieldHint}>Chọn ít nhất 1 người</span>
            </div>
            <MemberPicker people={people} me={me} selected={selected} onChange={setSelected} maxSelected={CHAT_MAX_GROUP_MEMBERS - 1} />
          </div>

          {error ? (
            <p className={styles.formError} role="alert">
              {error}
            </p>
          ) : null}
        </div>
        <div className={styles.dialogFoot}>
          <span className={styles.footInfo}>{selected.length > 0 ? `Đã chọn ${selected.length} người` : 'Chưa chọn ai'}</span>
          <button type="button" className={styles.ghost} onClick={onClose} disabled={busy}>
            Huỷ
          </button>
          <button type="button" className={styles.primary} disabled={!canSubmit} onClick={() => void submit()}>
            {busy ? 'Đang tạo…' : `Tạo nhóm${selected.length > 0 ? ` (${selected.length + 1} người)` : ''}`}
          </button>
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(view, document.body) : view;
}

/** Thông tin nhóm: đổi tên, xem và thêm thành viên, mời ra (trưởng nhóm), rời nhóm. */
export function GroupInfoDialog({
  conversation,
  me,
  people,
  nameOf,
  onClose,
  onChanged,
  onLeft,
}: {
  conversation: ChatConversationView;
  me: string;
  people: readonly ChatPerson[];
  nameOf: (userId: string) => string;
  onClose: () => void;
  onChanged: (conversation: ChatConversationView) => void;
  onLeft: () => void;
}) {
  const [title, setTitle] = useState(conversation.title ?? '');
  const [adding, setAdding] = useState(false);
  const [leaveSilently, setLeaveSilently] = useState(false);
  const [selected, setSelected] = useState<readonly string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEscape(onClose);
  const owner = conversation.myRole === 'owner';
  const members = useMemo(() => new Set(conversation.memberIds.map((id) => id.toLowerCase())), [conversation.memberIds]);

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không thực hiện được.');
    } finally {
      setBusy(false);
    }
  };

  const view = (
    <div className={`${styles.overlay} ${styles.overlayFloating}`} onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className={`${styles.dialog} ${styles.dialogWide}`} role="dialog" aria-modal="true" aria-labelledby="chat-group-info">
        <div className={styles.dialogHead}>
          <ConversationAvatar conversation={conversation} size={40} />
          <div className={styles.dialogHeadInfo}>
            <h3 id="chat-group-info">Thông tin nhóm</h3>
            <p>{conversation.memberCount} thành viên</p>
          </div>
          <button type="button" className={styles.iconButton} aria-label="Đóng" onClick={onClose}>
            <X aria-hidden="true" />
          </button>
        </div>
        <div className={`${styles.dialogBody} ${styles.dialogBodyFill}`}>
          <div className={styles.field}>
            <label htmlFor="chat-group-rename">Tên nhóm</label>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <input id="chat-group-rename" style={{ flex: 1 }} value={title} maxLength={CHAT_MAX_TITLE_LENGTH} onChange={(event) => setTitle(event.target.value)} />
              <button
                type="button"
                className={styles.ghost}
                disabled={busy || !title.trim() || title.trim() === conversation.title}
                onClick={() => void run(async () => onChanged(await chatApi.update(conversation.id, { title: title.trim() })))}
              >
                Đổi tên
              </button>
            </div>
          </div>

          {adding ? (
            <div className={`${styles.field} ${styles.fieldFill}`}>
              <div className={styles.fieldHeader}>
                <span className={styles.fieldLabel}>Thêm thành viên</span>
                <span className={styles.fieldHint}>Còn chỗ cho {Math.max(0, CHAT_MAX_GROUP_MEMBERS - conversation.memberCount)} người</span>
              </div>
              <MemberPicker
                people={people}
                me={me}
                locked={members}
                selected={selected}
                onChange={setSelected}
                maxSelected={Math.max(0, CHAT_MAX_GROUP_MEMBERS - conversation.memberCount)}
              />
            </div>
          ) : (
            <div className={`${styles.field} ${styles.fieldFill}`}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <strong style={{ fontSize: 13 }}>Thành viên</strong>
                <button type="button" className={styles.linkButton} onClick={() => setAdding(true)}>
                  Thêm người
                </button>
              </div>
              <GroupMembers
                memberIds={conversation.memberIds}
                me={me}
                nameOf={nameOf}
                canRemove={owner}
                renderRemove={(userId) => (
                  <Popconfirm
                    title="Mời ra khỏi nhóm?"
                    description={`${nameOf(userId)} sẽ không còn xem và gửi tin trong nhóm này.`}
                    okText="Mời ra"
                    okType="danger"
                    placement="left"
                    onConfirm={() => run(async () => onChanged(await chatApi.removeMember(conversation.id, userId)))}
                  >
                    <button type="button" className={`${styles.iconButton} ${styles.danger}`} aria-label={`Mời ${nameOf(userId)} ra khỏi nhóm`}>
                      <UserMinus aria-hidden="true" />
                    </button>
                  </Popconfirm>
                )}
              />
            </div>
          )}
          {error ? (
            <p className={styles.formError} role="alert">
              {error}
            </p>
          ) : null}
        </div>
        {adding ? (
          <div className={styles.dialogFoot}>
            <span className={styles.footInfo}>{selected.length > 0 ? `Đã chọn ${selected.length} người` : 'Chưa chọn ai'}</span>
            <button
              type="button"
              className={styles.ghost}
              disabled={busy}
              onClick={() => {
                setSelected([]);
                setAdding(false);
              }}
            >
              Huỷ
            </button>
            <button
              type="button"
              className={styles.primary}
              disabled={busy || selected.length === 0}
              onClick={() =>
                void run(async () => {
                  onChanged(await chatApi.addMembers(conversation.id, [...selected]));
                  setSelected([]);
                  setAdding(false);
                })
              }
            >
              {busy ? 'Đang thêm…' : `Thêm${selected.length > 0 ? ` ${selected.length} người` : ''}`}
            </button>
          </div>
        ) : (
        <div className={styles.dialogFoot}>
          <Popconfirm
            title="Rời nhóm?"
            description="Bạn sẽ không còn nhận tin của nhóm này. Người trong nhóm có thể thêm bạn lại."
            extra={<LeaveSilentOption checked={leaveSilently} onChange={setLeaveSilently} />}
            okText="Rời nhóm"
            okType="danger"
            placement="top"
            onConfirm={() =>
              run(async () => {
                await chatApi.leave(conversation.id, { silent: leaveSilently });
                onLeft();
              })
            }
          >
            <button type="button" className={`${styles.ghost} ${styles.danger}`} disabled={busy}>
              Rời nhóm
            </button>
          </Popconfirm>
          <button type="button" className={styles.primary} onClick={onClose}>
            Xong
          </button>
        </div>
        )}
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(view, document.body) : view;
}
