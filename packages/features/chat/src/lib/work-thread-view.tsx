'use client';

import { Popconfirm, useRealtimeEvent } from '@enterprise-platform/shared-ui';
import { ArrowLeft, ExternalLink, File as FileIcon, ImagePlus, Paperclip, Pencil, Trash2, X } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { ChatApiError } from './chat-api';
import { useChat } from './chat-context';
import {
  applyMention,
  canEdit,
  clockTime,
  dayLabel,
  filesOf,
  findMentionQuery,
  formatBytes,
  keptMentions,
  namePastedFile,
  splitBody,
  suggestPeople,
  type MentionQuery,
} from './chat-model';
import styles from './chat.module.scss';
import { usePeople } from './people-directory';
import { UserAvatar } from './user-avatar';
import { WorkMessageAttachments } from './work-attachments';
import { workChatApi } from './work-chat-api';
import { WORK_CHAT_MAX_ATTACHMENTS, problemOfWorkFile, uploadWorkFile } from './work-chat-attachments';
import {
  WORK_CHAT_EDIT_WINDOW_MINUTES,
  workItemUrl,
  type WorkChatMessage,
  type WorkChatSignal,
  type WorkInboxItem,
} from './work-chat-types';

const RELOAD_DEBOUNCE_MS = 300;

/** Tệp đang chờ gửi: tải lên kho tài liệu ngay khi chọn, nút gửi chờ tải xong. */
interface PendingFile {
  readonly key: string;
  readonly file: File;
  readonly preview: string | null;
  readonly state: 'uploading' | 'done' | 'error';
  readonly documentId?: string;
  readonly error?: string;
}

let keySeed = 0;

/** Mọi tài liệu đính kèm của một tin, kể cả tin cũ chỉ có `attachmentDocumentId`. */
function attachmentIdsOf(message: Pick<WorkChatMessage, 'attachmentDocumentId' | 'attachmentDocumentIds'>): readonly string[] {
  if (message.attachmentDocumentIds?.length) return message.attachmentDocumentIds;
  return message.attachmentDocumentId ? [message.attachmentDocumentId] : [];
}

/** Thêm tin mới vào danh sách đang có: tin trùng id lấy bản mới, bỏ tin đã xoá, sắp theo thời gian. */
function mergeWork(current: readonly WorkChatMessage[], incoming: readonly WorkChatMessage[]): WorkChatMessage[] {
  const byId = new Map(current.map((message) => [message.id, message]));
  for (const message of incoming) byId.set(message.id, message);
  return [...byId.values()].filter((message) => !message.isDeleted).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

function MessageBody({ message, me, nameOf }: { message: WorkChatMessage; me: string; nameOf: (id: string) => string }): ReactNode {
  const segments = splitBody(
    message.body,
    message.mentions.map((id) => ({ id, name: nameOf(id) })),
  );
  return segments.map((segment, index) => {
    if (segment.kind === 'mention') {
      const isMe = segment.userId.toLowerCase() === me.toLowerCase();
      return (
        <span key={index} className={isMe ? `${styles.mention} ${styles.mentionMe}` : styles.mention}>
          {segment.text}
        </span>
      );
    }
    if (segment.kind === 'link') {
      return (
        <a key={index} className={styles.messageLink} href={segment.href} target="_blank" rel="noopener noreferrer">
          {segment.text}
        </a>
      );
    }
    return <span key={index}>{segment.text}</span>;
  });
}

/**
 * Luồng trao đổi của MỘT công việc trong tab "Công việc" của khung chat: xem, nhắn, sửa (trong 15 phút) và xoá tin của mình
 * mà không phải vào dự án. Đầu khung ghi đủ dự án và công việc, kèm lối vào trang công việc. Mở luồng là đã đọc.
 */
export function WorkThreadView({ workItemId, item, onBack }: { workItemId: string; item: WorkInboxItem | undefined; onBack: () => void }) {
  const { me, work } = useChat();
  const { people, byId } = usePeople();
  const myId = me.userId.toLowerCase();
  const [messages, setMessages] = useState<readonly WorkChatMessage[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [picked, setPicked] = useState<ReadonlyMap<string, string>>(new Map());
  const [mention, setMention] = useState<MentionQuery | null>(null);
  const [activeSuggestion, setActiveSuggestion] = useState(0);
  const [editing, setEditing] = useState<WorkChatMessage | null>(null);
  const [sending, setSending] = useState(false);
  const [tick, setTick] = useState(0);
  const [files, setFiles] = useState<readonly PendingFile[]>([]);
  const [dropping, setDropping] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const imageInput = useRef<HTMLInputElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const previews = useRef<readonly PendingFile[]>([]);
  previews.current = files;
  const stickToBottom = useRef(true);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const markRead = work.markRead;

  const nameOf = useCallback(
    (userId: string) => (userId.toLowerCase() === myId ? 'Bạn' : (byId.get(userId.toLowerCase())?.fullName ?? 'Người dùng')),
    [byId, myId],
  );

  /** Bỏ hết tệp chờ gửi và trả lại bộ nhớ của ảnh xem trước. */
  const clearFiles = useCallback(() => {
    for (const entry of previews.current) if (entry.preview) URL.revokeObjectURL(entry.preview);
    setFiles([]);
  }, []);

  // Gỡ khung chat thì trả lại bộ nhớ ảnh xem trước.
  useEffect(
    () => () => {
      for (const entry of previews.current) if (entry.preview) URL.revokeObjectURL(entry.preview);
    },
    [],
  );

  const loadLatest = useCallback(async () => {
    try {
      const thread = await workChatApi.thread(workItemId);
      setMessages((current) => mergeWork(current, thread.messages));
      setHasMore(Boolean(thread.hasMore));
      setError(null);
      // Mở luồng là đã đọc: máy chủ đã ghi mốc đọc, đặt số chưa đọc của dòng về 0 ngay.
      markRead(workItemId);
    } catch (cause) {
      setError(cause instanceof ChatApiError ? cause.message : 'Không tải được trao đổi.');
    } finally {
      setLoading(false);
    }
  }, [markRead, workItemId]);

  useEffect(() => {
    setLoading(true);
    setMessages([]);
    setEditing(null);
    setText('');
    setPicked(new Map());
    clearFiles();
    stickToBottom.current = true;
    void loadLatest();
    return () => clearTimeout(timer.current);
  }, [loadLatest, clearFiles]);

  // Tin của luồng này đổi (người khác nhắn, sửa, xoá): tải lại trang mới nhất (gộp các tín hiệu liền nhau).
  useRealtimeEvent(
    'workspace.chat.changed',
    (event) => {
      const signal = event.data as Partial<WorkChatSignal> | undefined;
      if (!signal || signal.entityType !== 'work_item' || signal.entityId !== workItemId) return;
      if (signal.change === 'read') return;
      if (signal.change === 'deleted' && signal.messageId) {
        const removed = signal.messageId;
        setMessages((current) => current.filter((message) => message.id !== removed));
      }
      clearTimeout(timer.current);
      timer.current = setTimeout(() => void loadLatest(), RELOAD_DEBOUNCE_MS);
    },
    (connected) => {
      if (connected) void loadLatest();
    },
  );

  // Nút "Sửa" tự ẩn đúng lúc hết cửa sổ 15 phút.
  useEffect(() => {
    const interval = setInterval(() => setTick((value) => value + 1), 30_000);
    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    const element = scroller.current;
    if (element && stickToBottom.current) element.scrollTop = element.scrollHeight;
  }, [messages, loading]);

  const onScroll = () => {
    const element = scroller.current;
    if (!element) return;
    stickToBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight < 80;
  };

  const loadOlder = async () => {
    const first = messages[0];
    if (!first) return;
    try {
      const thread = await workChatApi.thread(workItemId, first.id);
      stickToBottom.current = false;
      setMessages((current) => mergeWork(current, thread.messages));
      setHasMore(Boolean(thread.hasMore));
    } catch (cause) {
      setError(cause instanceof ChatApiError ? cause.message : 'Không tải được tin cũ hơn.');
    }
  };

  const suggestions = useMemo(
    () => (mention ? suggestPeople(people, mention.query, { excludeId: me.userId, limit: 6 }) : []),
    [mention, people, me.userId],
  );

  const change = (value: string, caret: number) => {
    setText(value);
    setMention(findMentionQuery(value, caret));
    setActiveSuggestion(0);
  };

  const pickMention = (person: { id: string; fullName: string }) => {
    const element = textarea.current;
    if (!mention || !element) return;
    const next = applyMention(text, mention, element.selectionStart ?? text.length, person.fullName);
    setText(next.text);
    setPicked((current) => new Map(current).set(person.id, person.fullName));
    setMention(null);
    requestAnimationFrame(() => {
      element.focus();
      element.setSelectionRange(next.caret, next.caret);
    });
  };

  const canAttach = Boolean(item) && !editing;

  /** Chọn, dán hay kéo thả tệp: kiểm tra rồi tải lên kho tài liệu của dự án ngay, mỗi tệp một dòng trạng thái. */
  const attach = (incoming: readonly File[]) => {
    if (editing || incoming.length === 0) return;
    if (!item) {
      setError('Chưa xác định được dự án của công việc này nên chưa đính kèm được tệp.');
      return;
    }
    const target = { projectId: item.projectId, workItemId };
    const problems: string[] = [];
    const room = WORK_CHAT_MAX_ATTACHMENTS - files.length;
    const accepted: PendingFile[] = [];
    incoming.forEach((raw, index) => {
      const file = namePastedFile(raw, index);
      const problem = problemOfWorkFile(file);
      if (problem) problems.push(problem);
      else if (accepted.length < room) {
        accepted.push({
          key: `w${(keySeed += 1)}`,
          file,
          preview: file.type.startsWith('image/') ? URL.createObjectURL(file) : null,
          state: 'uploading',
        });
      } else problems.push(`Mỗi tin gửi kèm tối đa ${WORK_CHAT_MAX_ATTACHMENTS} tệp.`);
    });
    setError(problems.length > 0 ? [...new Set(problems)].join(' ') : null);
    if (accepted.length === 0) return;
    setFiles((current) => [...current, ...accepted]);
    for (const entry of accepted) {
      uploadWorkFile(target, entry.file)
        .then((info) =>
          setFiles((current) => current.map((candidate) => (candidate.key === entry.key ? { ...candidate, state: 'done', documentId: info.id } : candidate))),
        )
        .catch((cause: unknown) =>
          setFiles((current) =>
            current.map((candidate) =>
              candidate.key === entry.key
                ? { ...candidate, state: 'error', error: cause instanceof Error ? cause.message : 'Tải lên lỗi' }
                : candidate,
            ),
          ),
        );
    }
  };

  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const pasted = filesOf(event.clipboardData?.files);
    if (pasted.length === 0) return;
    event.preventDefault();
    attach(pasted);
  };

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDropping(false);
    attach(filesOf(event.dataTransfer?.files));
  };

  const startEdit = (message: WorkChatMessage) => {
    setEditing(message);
    const names = new Map<string, string>();
    for (const id of message.mentions) names.set(id, nameOf(id));
    setPicked(names);
    setText(message.body);
    requestAnimationFrame(() => {
      textarea.current?.focus();
      textarea.current?.setSelectionRange(message.body.length, message.body.length);
    });
  };

  const cancelEdit = () => {
    setEditing(null);
    setText('');
    setPicked(new Map());
  };

  const body = text.trim();
  const uploadedIds = files.flatMap((entry) => (entry.state === 'done' && entry.documentId ? [entry.documentId] : []));
  // Chờ mọi tệp tải xong; tệp lỗi phải bỏ đi (hoặc chọn lại) rồi mới gửi, để không lặng lẽ mất tệp.
  const filesReady = files.every((entry) => entry.state === 'done');
  const canSend = !sending && filesReady && (editing ? body.length > 0 || attachmentIdsOf(editing).length > 0 : body.length > 0 || uploadedIds.length > 0);

  const submit = async () => {
    if (!canSend) return;
    setSending(true);
    try {
      const mentions = keptMentions(body, picked);
      if (editing) {
        const updated = await workChatApi.edit(editing.id, body, mentions);
        setMessages((current) => mergeWork(current, [updated]));
        setEditing(null);
      } else {
        const result = uploadedIds.length > 0 ? await workChatApi.send(workItemId, body, mentions, uploadedIds) : await workChatApi.send(workItemId, body, mentions);
        stickToBottom.current = true;
        clearFiles();
        setMessages((current) => mergeWork(current, [result.message]));
        if (result.droppedMentions.length > 0) {
          setError('Có người được nhắc không phải thành viên dự án nên sẽ không nhận được thông báo.');
        }
      }
      setText('');
      setPicked(new Map());
      setMention(null);
      markRead(workItemId);
    } catch (cause) {
      setError(cause instanceof ChatApiError ? cause.message : 'Không gửi được tin nhắn.');
    } finally {
      setSending(false);
      textarea.current?.focus();
    }
  };

  const remove = async (message: WorkChatMessage) => {
    try {
      await workChatApi.remove(message.id);
      // Xoá là xoá luôn: tin biến khỏi khung ngay, không để lại dòng "đã thu hồi".
      setMessages((current) => current.filter((candidate) => candidate.id !== message.id));
      if (editing?.id === message.id) cancelEdit();
      work.refresh();
    } catch (cause) {
      setError(cause instanceof ChatApiError ? cause.message : 'Không xoá được tin nhắn.');
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (suggestions.length > 0) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        setActiveSuggestion((index) => (index + (event.key === 'ArrowDown' ? 1 : suggestions.length - 1)) % suggestions.length);
        return;
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault();
        pickMention(suggestions[activeSuggestion] ?? suggestions[0]);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setMention(null);
        return;
      }
    }
    if (event.key === 'Escape' && editing) {
      event.preventDefault();
      event.stopPropagation();
      cancelEdit();
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void submit();
    }
  };

  const title = item ? `${item.workItemCode} · ${item.workItemTitle}` : 'Trao đổi công việc';
  const subtitle = item ? `${item.projectCode} · ${item.projectName}` : '';
  void tick;
  let lastDay = '';

  return (
    <div className={styles.threadArea}>
      <section className={styles.thread} aria-label={`Trao đổi công việc: ${title}`}>
        <header className={styles.threadHeader}>
          <button type="button" className={`${styles.iconButton} ${styles.backButton}`} aria-label="Quay lại danh sách" onClick={onBack}>
            <ArrowLeft aria-hidden="true" />
          </button>
          <div className={styles.threadTitle}>
            <strong title={title}>{title}</strong>
            {subtitle ? <span title={subtitle}>{subtitle}</span> : null}
          </div>
          {item ? (
            <a
              className={styles.iconButton}
              href={workItemUrl(item)}
              target="_blank"
              rel="noopener noreferrer"
              aria-label="Mở công việc trong dự án"
              title="Mở công việc trong dự án (tab mới)"
            >
              <ExternalLink aria-hidden="true" />
            </a>
          ) : null}
        </header>

        <div className={styles.messages} ref={scroller} onScroll={onScroll} role="log" aria-live="polite" aria-label="Tin nhắn">
          {hasMore ? (
            <button type="button" className={styles.linkButton} onClick={() => void loadOlder()}>
              Xem tin cũ hơn
            </button>
          ) : null}
          {loading && messages.length === 0 ? <div className={styles.threadNotice}>Đang tải tin nhắn…</div> : null}
          {!loading && messages.length === 0 ? (
            <div className={styles.empty}>
              <strong>Chưa có tin nhắn</strong>
              Gửi tin đầu tiên để trao đổi về công việc này.
            </div>
          ) : null}
          {messages.map((message) => {
            const day = dayLabel(message.createdAt);
            const divider = day !== lastDay ? <div key={`day-${message.id}`} className={styles.dateDivider}>{day}</div> : null;
            lastDay = day;
            const mine = message.createdBy.toLowerCase() === myId;
            const editable = mine && canEdit(message, WORK_CHAT_EDIT_WINDOW_MINUTES);
            return (
              <div key={message.id}>
                {divider}
                <div className={[styles.row, styles.rowFirst, mine ? styles.rowMine : ''].filter(Boolean).join(' ')} data-message-id={message.id}>
                  {mine ? null : (
                    <div className={styles.avatarSlot}>
                      <UserAvatar userId={message.createdBy} size={30} />
                    </div>
                  )}
                  <div className={styles.stack}>
                    {!mine ? <span className={styles.senderName}>{nameOf(message.createdBy)}</span> : null}
                    <div className={[styles.bubble, mine ? styles.bubbleMine : ''].filter(Boolean).join(' ')}>
                      {message.body.trim() ? (
                        <p>
                          <MessageBody message={message} me={myId} nameOf={nameOf} />
                        </p>
                      ) : null}
                      <WorkMessageAttachments documentIds={attachmentIdsOf(message)} />
                      <span className={styles.status}>
                        {clockTime(message.createdAt)}
                        {message.isEdited ? <span className={styles.edited}> (đã sửa)</span> : null}
                      </span>
                    </div>
                    {mine ? (
                      <div className={`${styles.tools} ${styles.toolsMine}`}>
                        {editable ? (
                          <button type="button" className={styles.iconButton} aria-label="Sửa tin" title="Sửa tin" onClick={() => startEdit(message)}>
                            <Pencil aria-hidden="true" />
                          </button>
                        ) : null}
                        <Popconfirm
                          title="Xoá tin nhắn này?"
                          description="Tin sẽ biến mất với mọi người."
                          okText="Xoá"
                          okType="danger"
                          placement="top"
                          onConfirm={() => void remove(message)}
                        >
                          <button type="button" className={styles.iconButton} aria-label="Xoá tin" title="Xoá tin">
                            <Trash2 aria-hidden="true" />
                          </button>
                        </Popconfirm>
                      </div>
                    ) : null}
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {error ? (
          <div className={styles.typing} aria-live="polite">
            <span className={styles.statusFailed} role="alert">
              {error}{' '}
              <button type="button" className={styles.linkButton} onClick={() => setError(null)}>
                Đóng
              </button>
            </span>
          </div>
        ) : null}

        <div
          className={styles.composer}
          onDragOver={(event) => {
            if (!canAttach || !event.dataTransfer?.types.includes('Files')) return;
            event.preventDefault();
            setDropping(true);
          }}
          onDragLeave={() => setDropping(false)}
          onDrop={onDrop}
        >
          {editing ? (
            <div className={styles.contextBar}>
              <span>Đang sửa tin nhắn</span>
              <button type="button" className={styles.iconButton} aria-label="Huỷ sửa" onClick={cancelEdit}>
                ×
              </button>
            </div>
          ) : null}
          {files.length > 0 ? (
            <div className={styles.pending} aria-label="Tệp đính kèm">
              {files.map((entry) => (
                <div key={entry.key} className={styles.pendingItem}>
                  {entry.preview ? <img src={entry.preview} alt="" /> : <FileIcon aria-hidden="true" />}
                  <span style={{ minWidth: 0 }}>
                    <span className={styles.pendingName}>{entry.file.name}</span>
                    <br />
                    <span className={entry.state === 'error' ? `${styles.pendingState} ${styles.pendingError}` : styles.pendingState}>
                      {entry.state === 'uploading' ? 'Đang tải lên…' : entry.state === 'error' ? (entry.error ?? 'Tải lên lỗi') : formatBytes(entry.file.size)}
                    </span>
                  </span>
                  <button
                    type="button"
                    className={`${styles.iconButton} ${styles.pendingRemove}`}
                    aria-label={`Bỏ ${entry.file.name}`}
                    onClick={() => {
                      if (entry.preview) URL.revokeObjectURL(entry.preview);
                      setFiles((current) => current.filter((candidate) => candidate.key !== entry.key));
                    }}
                  >
                    <X aria-hidden="true" />
                  </button>
                </div>
              ))}
            </div>
          ) : null}
          {suggestions.length > 0 ? (
            <div className={`${styles.popover} ${styles.mentionList}`} role="listbox" aria-label="Gợi ý nhắc tên">
              {suggestions.map((person, index) => (
                <button
                  key={person.id}
                  type="button"
                  role="option"
                  aria-selected={index === activeSuggestion}
                  className={index === activeSuggestion ? `${styles.mentionOption} ${styles.mentionOptionActive}` : styles.mentionOption}
                  onMouseDown={(event) => {
                    event.preventDefault();
                    pickMention(person);
                  }}
                >
                  <UserAvatar userId={person.id} name={person.fullName} size={24} />
                  <span>{person.fullName}</span>
                </button>
              ))}
            </div>
          ) : null}
          <div className={styles.inputRow}>
            <button
              type="button"
              className={styles.iconButton}
              aria-label="Gửi ảnh"
              title={item ? 'Gửi ảnh' : 'Chưa xác định được dự án nên chưa đính kèm được'}
              disabled={!canAttach}
              onClick={() => imageInput.current?.click()}
            >
              <ImagePlus aria-hidden="true" />
            </button>
            <button
              type="button"
              className={styles.iconButton}
              aria-label="Đính kèm tệp"
              title={item ? 'Đính kèm tệp' : 'Chưa xác định được dự án nên chưa đính kèm được'}
              disabled={!canAttach}
              onClick={() => fileInput.current?.click()}
            >
              <Paperclip aria-hidden="true" />
            </button>
            <input
              ref={imageInput}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              multiple
              hidden
              aria-label="Chọn ảnh"
              onChange={(event) => {
                attach(filesOf(event.target.files));
                event.target.value = '';
              }}
            />
            <input
              ref={fileInput}
              type="file"
              multiple
              hidden
              aria-label="Chọn tệp đính kèm"
              onChange={(event) => {
                attach(filesOf(event.target.files));
                event.target.value = '';
              }}
            />
            <div className={dropping ? `${styles.inputBox} ${styles.dropping}` : styles.inputBox}>
              <textarea
                ref={textarea}
                value={text}
                rows={1}
                placeholder="Nhập tin nhắn, gõ @ để nhắc tên, dán ảnh..."
                aria-label="Nhập tin nhắn trao đổi công việc"
                onChange={(event) => change(event.target.value, event.target.selectionStart ?? event.target.value.length)}
                onKeyDown={onKeyDown}
                onPaste={onPaste}
                onClick={(event) => setMention(findMentionQuery(text, event.currentTarget.selectionStart ?? text.length))}
              />
            </div>
            <button
              type="button"
              className={styles.sendButton}
              aria-label={editing ? 'Lưu tin đã sửa' : 'Gửi'}
              disabled={!canSend}
              onClick={() => void submit()}
            >
              {editing ? 'Lưu' : 'Gửi'}
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
