'use client';

import {
  CHAT_MAX_ATTACHMENT_BYTES,
  CHAT_MAX_ATTACHMENTS_PER_MESSAGE,
  CHAT_MAX_BODY_LENGTH,
  isChatAllowedType,
  type ChatAttachmentView,
  type ChatMessageView,
  type ChatPerson,
} from '@enterprise-platform/contracts-chat';
import { useDocumentDrop, type DraggedDocument } from '@enterprise-platform/shared-ui';
import { AtSign, File as FileIcon, ImagePlus, Paperclip, SendHorizontal, Smile, X } from 'lucide-react';
import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent } from 'react';
import { chatApi } from './chat-api';
import {
  applyMention,
  filesOf,
  findMentionQuery,
  formatBytes,
  matchesMentionAll,
  mentionIdsOf,
  namePastedFile,
  suggestPeople,
  type MentionQuery,
  type NameOf,
} from './chat-model';
import styles from './chat.module.scss';
import { EmojiPicker } from './emoji-picker';
import { UserAvatar } from './user-avatar';
import { fetchWorkDocumentFile } from './work-forward';

/** Mục đầu danh sách gợi ý khi gõ `@`: nhắc tất cả mọi người trong nhóm. */
const ALL_OPTION = { all: true } as const;
type MentionOption = ChatPerson | typeof ALL_OPTION;

export interface ComposerSubmit {
  readonly body: string;
  readonly mentions: string[];
  readonly attachments: ChatAttachmentView[];
  readonly replyTo: ChatMessageView | null;
}

interface PendingFile {
  readonly key: string;
  readonly file: File;
  readonly preview: string | null;
  readonly state: 'uploading' | 'done' | 'error';
  readonly attachment?: ChatAttachmentView;
  readonly error?: string;
  /** Đính kèm theo THAM CHIẾU một tài liệu đã có (kéo từ tab Tài liệu): không phải tệp mình tải lên nên không được dọn khi bỏ. */
  readonly referenced?: boolean;
  /** Tên và dung lượng hiển thị khi `file` chỉ là chỗ giữ chỗ (tài liệu tham chiếu). */
  readonly label?: { readonly name: string; readonly size?: number };
}

export interface ComposerHandle {
  focus(): void;
  addFiles(files: readonly File[]): void;
}

export interface ComposerProps {
  readonly conversationId: string;
  readonly me: string;
  /** Người nhắc được (thành viên cuộc; cuộc chung: mọi người). */
  readonly people: readonly ChatPerson[];
  readonly nameOf: NameOf;
  /**
   * Cho phép thẻ `@all` (nhắc cả nhóm): nhóm có từ 2 người và cuộc chung toàn công ty. Chat 1-1 không cho.
   * Máy chủ vẫn kiểm lại, thẻ không hợp lệ bị bỏ qua êm.
   */
  readonly allowMentionAll?: boolean;
  readonly replyTo: ChatMessageView | null;
  readonly editing: ChatMessageView | null;
  readonly onCancelContext: () => void;
  readonly onSubmit: (value: ComposerSubmit) => Promise<void> | void;
  readonly onSaveEdit: (message: ChatMessageView, body: string, mentions: string[]) => Promise<void> | void;
  readonly onTyping: (typing: boolean) => void;
  /**
   * Cách tải một tệp lên (mặc định: tệp chat của cuộc này). Trao đổi công việc tải tệp lên kho tài liệu của dự án và trả về
   * `id` của tài liệu làm `id` đính kèm.
   */
  readonly uploadFile?: (file: File) => Promise<ChatAttachmentView>;
  /** Kiểm tệp trước khi tải (trả lý do nếu không nhận); mặc định theo loại tệp và dung lượng của chat nội bộ. */
  readonly validateFile?: (file: File) => string | null;
  /** Số tệp tối đa mỗi tin (mặc định theo chat nội bộ). */
  readonly maxFiles?: number;
  /** Có lý do thì chưa đính kèm được (nút tắt, dán/kéo thả báo lý do này). */
  readonly attachDisabledReason?: string | null;
  /** Loại tệp nút "Gửi ảnh" cho chọn (mặc định PNG, JPEG, WebP, GIF). */
  readonly imageAccept?: string;
  readonly placeholder?: string;
  readonly ariaLabel?: string;
  /**
   * Một tệp đã tải lên nhưng không đi cùng tin nào (bấm "Bỏ", đổi cuộc hoặc đóng khung soạn): nơi dùng dọn nó khỏi kho
   * (trao đổi công việc xoá tài liệu vừa tải lên, không để tệp mồ côi). Chat nội bộ không cần (tệp dở tự dọn sau một ngày).
   */
  /** Có tệp tải lỗi thì chưa gửi được cho tới khi bỏ tệp đó (để không lặng lẽ mất tệp); mặc định vẫn gửi phần còn lại. */
  readonly blockSendOnFileError?: boolean;
  readonly onDiscardUpload?: (attachment: ChatAttachmentView) => void;
  /**
   * Thả một TÀI LIỆU của Workspace (kéo từ tab Tài liệu, chi tiết công việc...) vào ô soạn: trả về đính kèm theo tham chiếu (không tải
   * lại tệp) hoặc `null` nếu không tham chiếu được (khác dự án, chat nội bộ...). `null` thì ô soạn tải tệp về rồi gửi như tệp kéo từ
   * Windows, giữ nguyên tên gốc. Vắng prop này là luôn tải về.
   */
  readonly attachDocument?: (document: DraggedDocument) => Promise<ChatAttachmentView | null>;
}

let keySeed = 0;

function problemOf(file: File): string | null {
  if (!isChatAllowedType(file.type || '')) return `${file.name || 'Tệp'}: loại tệp này không gửi được qua chat.`;
  if (file.size > CHAT_MAX_ATTACHMENT_BYTES) return `${file.name}: vượt quá ${Math.round(CHAT_MAX_ATTACHMENT_BYTES / 1024 / 1024)} MB.`;
  return null;
}

/**
 * Ô soạn tin: Enter gửi, Shift+Enter xuống dòng; "@" gợi ý người để nhắc tên; dán ảnh (Ctrl+V) hay kéo thả tệp vào
 * là đính kèm ngay; bảng biểu tượng cảm xúc chèn tại con trỏ. Tệp được tải lên ngay khi chọn, nút gửi chờ tải xong.
 */
export const Composer = forwardRef<ComposerHandle, ComposerProps>(function Composer(props, ref) {
  const { conversationId, me, people, nameOf, replyTo, editing, attachDisabledReason } = props;
  const validate = props.validateFile ?? problemOf;
  const maxFiles = props.maxFiles ?? CHAT_MAX_ATTACHMENTS_PER_MESSAGE;
  const attachBlocked = Boolean(editing) || Boolean(attachDisabledReason);
  const [text, setText] = useState('');
  const [picked, setPicked] = useState<ReadonlyMap<string, string>>(new Map());
  const [mention, setMention] = useState<MentionQuery | null>(null);
  const [active, setActive] = useState(0);
  const [emoji, setEmoji] = useState(false);
  const [files, setFiles] = useState<readonly PendingFile[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const imageInput = useRef<HTMLInputElement>(null);
  const typingSent = useRef(0);
  /** Khoá các tệp đã bỏ khi còn đang tải lên: tải xong thì dọn luôn, không để thành tệp mồ côi. */
  const droppedKeys = useRef(new Set<string>());
  const discardUpload = useRef(props.onDiscardUpload);
  discardUpload.current = props.onDiscardUpload;

  /** Bỏ các tệp chờ gửi chưa nằm trong tin nào: trả lại ảnh xem trước và báo nơi dùng dọn tệp đã tải lên. */
  const discardFiles = useCallback((entries: readonly PendingFile[]) => {
    for (const entry of entries) {
      if (entry.preview) URL.revokeObjectURL(entry.preview);
      if (entry.state === 'done' && entry.attachment && !entry.referenced) discardUpload.current?.(entry.attachment);
      else if (entry.state === 'uploading') droppedKeys.current.add(entry.key);
    }
  }, []);
  const previews = useRef<readonly PendingFile[]>([]);

  // Đổi cuộc trò chuyện: bắt đầu lại ô soạn trống (tệp chờ gửi của cuộc cũ được dọn).
  useEffect(() => {
    setText('');
    setPicked(new Map());
    discardFiles(previews.current);
    setFiles([]);
    setError(null);
    setMention(null);
  }, [conversationId, discardFiles]);

  // Vào chế độ sửa: đưa nội dung tin cũ vào ô soạn.
  useEffect(() => {
    if (!editing) return;
    setText(editing.body);
    setPicked(new Map(editing.mentions.map((id) => [id, nameOf(id)])));
    requestAnimationFrame(() => {
      textarea.current?.focus();
      textarea.current?.setSelectionRange(editing.body.length, editing.body.length);
    });
  }, [editing, nameOf]);

  useEffect(() => {
    if (replyTo) textarea.current?.focus();
  }, [replyTo]);

  // Ô soạn mặc định cao 2 dòng và tự cao theo nội dung (tối đa khoảng 9 dòng); Enter gửi, Shift+Enter xuống dòng.
  useEffect(() => {
    const element = textarea.current;
    if (!element) return;
    element.style.height = 'auto';
    element.style.height = `${Math.min(element.scrollHeight, 200)}px`;
  }, [text]);

  // Ảnh xem trước tạo bằng URL tạm của trình duyệt: gỡ ô soạn thì trả lại bộ nhớ và dọn tệp đã tải lên mà chưa gửi.
  previews.current = files;
  useEffect(() => {
    const list = previews;
    return () => discardFiles(list.current);
  }, [discardFiles]);

  const allowAll = Boolean(props.allowMentionAll);
  const suggestions = useMemo<MentionOption[]>(() => {
    if (!mention) return [];
    const list: MentionOption[] = suggestPeople(people, mention.query, { excludeId: me, limit: 8 });
    return allowAll && matchesMentionAll(mention.query) ? [ALL_OPTION, ...list.slice(0, 7)] : list;
  }, [mention, people, me, allowAll]);

  const upload = useCallback(
    (incoming: readonly File[]) => {
      if (editing) return;
      if (attachDisabledReason) {
        setError(attachDisabledReason);
        return;
      }
      const problems: string[] = [];
      const room = maxFiles - files.length;
      const accepted: PendingFile[] = [];
      incoming.forEach((raw, index) => {
        const file = namePastedFile(raw, index);
        const problem = validate(file);
        if (problem) problems.push(problem);
        else if (accepted.length < room)
          accepted.push({
            key: `f${(keySeed += 1)}`,
            file,
            preview: file.type.startsWith('image/') ? URL.createObjectURL(file) : null,
            state: 'uploading',
          });
        else problems.push(`Mỗi tin gửi kèm tối đa ${maxFiles} tệp.`);
      });
      setError(problems.length > 0 ? [...new Set(problems)].join(' ') : null);
      if (accepted.length === 0) return;
      setFiles((current) => [...current, ...accepted]);
      for (const item of accepted) {
        (props.uploadFile ? props.uploadFile(item.file) : chatApi.upload(conversationId, item.file))
          .then((attachment) => {
            // Đã bỏ tệp này trong lúc đang tải lên: dọn luôn tệp vừa lên kho thay vì để mồ côi.
            if (droppedKeys.current.delete(item.key)) {
              discardUpload.current?.(attachment);
              return;
            }
            setFiles((current) => current.map((entry) => (entry.key === item.key ? { ...entry, state: 'done', attachment } : entry)));
          })
          .catch((cause: unknown) =>
            setFiles((current) =>
              current.map((entry) =>
                entry.key === item.key ? { ...entry, state: 'error', error: cause instanceof Error ? cause.message : 'Tải lên lỗi' } : entry,
              ),
            ),
          );
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `uploadFile`/`validateFile` do nơi dùng truyền vào, đổi theo mỗi lần vẽ
    [conversationId, editing, files.length, attachDisabledReason, maxFiles],
  );

  /**
   * Thả một tài liệu Workspace: đính kèm theo tham chiếu nếu nơi dùng cho phép, không thì tải về rồi đưa vào đường tải tệp thường (giữ
   * nguyên tên). Có chỗ giữ chỗ "Đang tải lên…" ngay để người dùng thấy đã nhận.
   */
  const dropDocument = useCallback(
    (doc: DraggedDocument) => {
      if (editing) return;
      if (attachDisabledReason) {
        setError(attachDisabledReason);
        return;
      }
      if (files.length >= maxFiles) {
        setError(`Mỗi tin gửi kèm tối đa ${maxFiles} tệp.`);
        return;
      }
      const name = doc.name || 'Tài liệu';
      const key = `f${(keySeed += 1)}`;
      setError(null);
      setFiles((current) => [
        ...current,
        { key, file: new File([], name, { type: doc.contentType ?? '' }), preview: null, state: 'uploading', label: { name, size: doc.sizeBytes } },
      ]);
      const fail = (message: string) =>
        setFiles((current) => current.map((entry) => (entry.key === key ? { ...entry, state: 'error', error: message } : entry)));
      void (async () => {
        try {
          const attachment = (await props.attachDocument?.(doc)) ?? null;
          if (attachment) {
            if (droppedKeys.current.delete(key)) return;
            setFiles((current) =>
              current.map((entry) =>
                entry.key === key ? { ...entry, state: 'done', attachment, referenced: true, label: { name: attachment.fileName, size: attachment.sizeBytes } } : entry,
              ),
            );
            return;
          }
          const fetched = await fetchWorkDocumentFile(doc.documentId);
          if (!fetched.file) {
            fail(`${fetched.name}: không lấy được tệp (đã xoá, không còn quyền xem hoặc quá lớn).`);
            return;
          }
          // Có tệp thật rồi: bỏ chỗ giữ chỗ, đưa vào đường tải lên như tệp kéo từ Windows (kiểm loại và dung lượng như mọi tệp).
          if (droppedKeys.current.delete(key)) return;
          setFiles((current) => current.filter((entry) => entry.key !== key));
          upload([fetched.file]);
        } catch (cause) {
          fail(cause instanceof Error ? cause.message : 'Không đính kèm được tài liệu.');
        }
      })();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `attachDocument` do nơi dùng truyền vào, đổi theo mỗi lần vẽ
    [editing, attachDisabledReason, maxFiles, files.length, upload],
  );

  const drop = useDocumentDrop({ disabled: attachBlocked, onFiles: (dropped) => upload(filesOf(dropped)), onDocument: dropDocument });

  useImperativeHandle(ref, () => ({ focus: () => textarea.current?.focus(), addFiles: upload }), [upload]);

  const announceTyping = (value: string) => {
    const now = Date.now();
    if (value.trim()) {
      if (now - typingSent.current > 3_000) {
        typingSent.current = now;
        props.onTyping(true);
      }
    } else if (typingSent.current) {
      typingSent.current = 0;
      props.onTyping(false);
    }
  };

  const change = (value: string, caret: number) => {
    setText(value);
    setMention(findMentionQuery(value, caret));
    setActive(0);
    announceTyping(value);
  };

  const pickMention = (option: MentionOption) => {
    const element = textarea.current;
    if (!mention || !element) return;
    const person = 'all' in option ? null : option;
    const next = applyMention(text, mention, element.selectionStart ?? text.length, person ? person.fullName : 'all');
    setText(next.text);
    // @all không có người cụ thể: lúc gửi tính từ chữ `@all` còn trong nội dung (xem `mentionIdsOf`).
    if (person) setPicked((current) => new Map(current).set(person.id, person.fullName));
    setMention(null);
    requestAnimationFrame(() => {
      element.focus();
      element.setSelectionRange(next.caret, next.caret);
    });
  };

  const insertText = (value: string) => {
    const element = textarea.current;
    const start = element?.selectionStart ?? text.length;
    const end = element?.selectionEnd ?? text.length;
    const next = text.slice(0, start) + value + text.slice(end);
    setText(next);
    requestAnimationFrame(() => {
      element?.focus();
      element?.setSelectionRange(start + value.length, start + value.length);
    });
  };

  const uploading = files.some((file) => file.state === 'uploading');
  const ready = files.filter((file) => file.state === 'done' && file.attachment);
  // Tin chỉ có tệp được để trống chữ (kể cả khi sửa: xoá hết chữ nhưng vẫn còn tệp).
  const hasKeptFiles = Boolean(editing && editing.attachments.length > 0);
  const blocked = Boolean(props.blockSendOnFileError) && files.some((file) => file.state === 'error');
  const canSend = !sending && !uploading && !blocked && (text.trim().length > 0 || (!editing && ready.length > 0) || hasKeptFiles);

  const submit = async () => {
    if (!canSend) return;
    const body = text.trim();
    const mentions = mentionIdsOf(body, picked, allowAll);
    setSending(true);
    try {
      if (editing) {
        await props.onSaveEdit(editing, body, mentions);
      } else {
        await props.onSubmit({ body, mentions, attachments: ready.map((file) => file.attachment as ChatAttachmentView), replyTo });
        for (const file of files) if (file.preview) URL.revokeObjectURL(file.preview);
        setFiles((current) => current.filter((file) => file.state === 'error'));
      }
      setText('');
      setPicked(new Map());
      setError(null);
      typingSent.current = 0;
      props.onTyping(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không gửi được tin nhắn.');
    } finally {
      setSending(false);
      textarea.current?.focus();
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (suggestions.length > 0) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        setActive((index) => (index + (event.key === 'ArrowDown' ? 1 : suggestions.length - 1)) % suggestions.length);
        return;
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault();
        pickMention(suggestions[active] ?? suggestions[0]);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setMention(null);
        return;
      }
    }
    if (event.key === 'Escape' && (editing || replyTo)) {
      event.preventDefault();
      event.stopPropagation();
      props.onCancelContext();
      setText(editing ? '' : text);
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void submit();
    }
  };

  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const pasted = filesOf(event.clipboardData?.files);
    if (pasted.length === 0) return;
    event.preventDefault();
    upload(pasted);
  };

  return (
    <div className={styles.composer} {...drop.handlers}>
      {editing || replyTo ? (
        <div className={styles.contextBar}>
          <span>
            {editing ? (
              <>
                <strong>Đang sửa tin</strong> · Esc để huỷ
              </>
            ) : (
              <>
                Trả lời <strong>{nameOf(replyTo?.senderId ?? '')}</strong>: {replyTo?.body || 'Tệp đính kèm'}
              </>
            )}
          </span>
          <button
            type="button"
            className={styles.iconButton}
            aria-label="Huỷ"
            onClick={() => {
              if (editing) setText('');
              props.onCancelContext();
            }}
          >
            <X aria-hidden="true" />
          </button>
        </div>
      ) : null}

      {files.length > 0 ? (
        <div className={styles.pending} aria-label="Tệp đính kèm">
          {files.map((item) => (
            <div key={item.key} className={styles.pendingItem}>
              {item.preview ? <img src={item.preview} alt="" /> : <FileIcon aria-hidden="true" />}
              <span style={{ minWidth: 0 }}>
                <span className={styles.pendingName}>{item.label?.name ?? item.file.name}</span>
                <br />
                <span className={item.state === 'error' ? `${styles.pendingState} ${styles.pendingError}` : styles.pendingState}>
                  {item.state === 'uploading' ? 'Đang tải lên…' : item.state === 'error' ? (item.error ?? 'Tải lên lỗi') : item.label ? (item.label.size != null ? formatBytes(item.label.size) : 'Tài liệu của dự án') : formatBytes(item.file.size)}
                </span>
              </span>
              <button
                type="button"
                className={`${styles.iconButton} ${styles.pendingRemove}`}
                aria-label={`Bỏ ${item.label?.name ?? item.file.name}`}
                onClick={() => {
                  discardFiles([item]);
                  setFiles((current) => current.filter((entry) => entry.key !== item.key));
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
              key={'all' in person ? '@all' : person.id}
              type="button"
              role="option"
              aria-selected={index === active}
              className={index === active ? `${styles.mentionOption} ${styles.mentionOptionActive}` : styles.mentionOption}
              onMouseDown={(event) => {
                event.preventDefault();
                pickMention(person);
              }}
              onMouseEnter={() => setActive(index)}
            >
              {'all' in person ? (
                <>
                  <span className={styles.mentionAllIcon} aria-hidden="true">
                    <AtSign />
                  </span>
                  <span>
                    @all
                    <br />
                    <small>Tất cả mọi người trong nhóm</small>
                  </span>
                </>
              ) : (
                <>
                  <UserAvatar userId={person.id} name={person.fullName} size={26} />
                  <span>
                    {person.fullName}
                    <br />
                    <small>{person.email}</small>
                  </span>
                </>
              )}
            </button>
          ))}
        </div>
      ) : null}

      {emoji ? <EmojiPicker onPick={insertText} onClose={() => setEmoji(false)} /> : null}

      <div className={styles.inputRow}>
        <button
          type="button"
          className={styles.iconButton}
          aria-label="Gửi ảnh"
          title={attachDisabledReason ?? 'Gửi ảnh'}
          disabled={attachBlocked}
          onClick={() => imageInput.current?.click()}
        >
          <ImagePlus aria-hidden="true" />
        </button>
        <button
          type="button"
          className={styles.iconButton}
          aria-label="Đính kèm tệp"
          title={attachDisabledReason ?? 'Đính kèm tệp'}
          disabled={attachBlocked}
          onClick={() => fileInput.current?.click()}
        >
          <Paperclip aria-hidden="true" />
        </button>
        <input
          ref={imageInput}
          type="file"
          accept={props.imageAccept ?? 'image/png,image/jpeg,image/webp,image/gif'}
          multiple
          hidden
          aria-label="Chọn ảnh"
          onChange={(event) => {
            upload(filesOf(event.target.files));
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
            upload(filesOf(event.target.files));
            event.target.value = '';
          }}
        />
        <div className={drop.over ? `${styles.inputBox} ${styles.dropping}` : styles.inputBox}>
          {drop.over ? <div className={styles.dropHint}>Thả để đính kèm</div> : null}
          <textarea
            ref={textarea}
            rows={2}
            value={text}
            maxLength={CHAT_MAX_BODY_LENGTH}
            placeholder={props.placeholder ?? 'Nhập tin nhắn hoặc dán ảnh... (Shift+Enter xuống dòng)'}
            aria-label={props.ariaLabel ?? 'Nội dung tin nhắn'}
            onChange={(event) => change(event.target.value, event.target.selectionStart ?? event.target.value.length)}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
            onBlur={() => {
              setTimeout(() => setMention(null), 150);
              if (typingSent.current) {
                typingSent.current = 0;
                props.onTyping(false);
              }
            }}
          />
          <button
            type="button"
            className={emoji ? `${styles.iconButton} ${styles.iconButtonActive}` : styles.iconButton}
            aria-label="Biểu tượng cảm xúc"
            title="Biểu tượng cảm xúc"
            onClick={() => setEmoji((value) => !value)}
          >
            <Smile aria-hidden="true" />
          </button>
        </div>
        <button type="button" className={styles.sendButton} aria-label={editing ? 'Lưu tin đã sửa' : 'Gửi'} disabled={!canSend} onClick={() => void submit()}>
          <SendHorizontal aria-hidden="true" />
        </button>
      </div>
      {error ? (
        <p className={styles.composerError} role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
});
