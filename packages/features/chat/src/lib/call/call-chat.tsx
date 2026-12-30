'use client';

import { downloadFromUrl, useDocumentDrop, useFilePreview, type PreviewFile } from '@enterprise-platform/shared-ui';
import { Download, File as FileIcon, FileArchive, FileImage, FileMusic, FileSpreadsheet, FileText, FileVideoCamera, Paperclip, Smile } from 'lucide-react';
import { useCallback, useLayoutEffect, useRef, useState, type ChangeEvent, type ClipboardEvent, type FormEvent } from 'react';
import { formatBytes, namePastedFile } from '../chat-model';
import { EmojiPicker, EMOJI_TOGGLE_ATTR } from '../emoji-picker';
import styles from './call.module.scss';
import type { CallController, CallSnapshot } from './call-controller';
import { extensionOf } from './call-files';

/** Biểu tượng theo loại tệp (theo loại nội dung, không đủ thì theo đuôi). */
function fileIconOf(type: string, name: string) {
  if (type.startsWith('image/')) return FileImage;
  if (type.startsWith('video/')) return FileVideoCamera;
  if (type.startsWith('audio/')) return FileMusic;
  if (type.includes('sheet') || type.includes('excel') || type === 'text/csv') return FileSpreadsheet;
  if (type.includes('zip') || type.includes('rar') || type.includes('7z')) return FileArchive;
  if (type === 'application/pdf' || type.includes('word') || type.startsWith('text/') || ['doc', 'docx', 'txt'].includes(extensionOf(name))) return FileText;
  return FileIcon;
}

const isArchive = (type: string, name: string) => /zip|rar|7z/i.test(type) || ['zip', 'rar', '7z'].includes(extensionOf(name));

/** Chat trong cuộc gọi: tin chữ, biểu tượng cảm xúc, gửi/nhận tệp (kéo thả, dán, nút kẹp giấy) và xem trước tệp. Không lưu: hết cuộc gọi là mất. */
export function ChatPanel({ snapshot, controller }: { snapshot: CallSnapshot; controller: CallController }) {
  const [text, setText] = useState('');
  const [emoji, setEmoji] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const filePicker = useRef<HTMLInputElement>(null);

  // Tin mới: đặt thẳng `scrollTop` của dải tin. `scrollIntoView` kéo cả các khung cha cuộn theo (trang ERP, cửa sổ chat nhúng của trợ lý) làm lệch trang.
  useLayoutEffect(() => {
    const element = list.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [snapshot.chat.length]);

  const resolveTicket = useCallback(
    async (file: PreviewFile) => {
      const url = controller.fileUrl(file.id);
      if (!url) throw new Error('Tệp không còn trong bộ nhớ của cuộc gọi.');
      return { downloadUrl: url, fileName: file.fileName, contentType: file.contentType };
    },
    [controller],
  );
  const downloadFile = useCallback(
    (file: PreviewFile) => {
      const url = controller.fileUrl(file.id);
      if (url) downloadFromUrl(url, file.fileName);
    },
    [controller],
  );
  const { preview, openPreview } = useFilePreview(resolveTicket, downloadFile);

  const previewFiles: PreviewFile[] = snapshot.chat
    .filter((message) => message.file && snapshot.chatFiles[message.id]?.available)
    .map((message) => ({ id: message.id, fileName: message.file!.name, contentType: message.file!.type, sizeBytes: message.file!.size }));

  const sendFiles = (files: readonly File[]) => {
    if (files.length > 0) void controller.sendFiles(files);
  };
  const drop = useDocumentDrop({ documents: false, onFiles: (dropped) => sendFiles(dropped), onDocument: () => undefined });

  const send = () => {
    if (!text.trim()) return;
    void controller.sendChat(text);
    setText('');
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    event.stopPropagation();
    send();
  };
  /** Chèn biểu tượng tại vị trí con trỏ (thay vùng đang chọn), rồi đặt con trỏ ngay sau nó. */
  const insertEmoji = (value: string) => {
    const element = input.current;
    const start = element?.selectionStart ?? text.length;
    const stop = element?.selectionEnd ?? text.length;
    const next = (text.slice(0, start) + value + text.slice(stop)).slice(0, 2_000);
    const caret = Math.min(start + value.length, next.length);
    setText(next);
    requestAnimationFrame(() => {
      element?.focus();
      element?.setSelectionRange(caret, caret);
    });
  };
  const onFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    sendFiles(Array.from(event.target.files ?? []));
    event.target.value = '';
  };
  const onPaste = (event: ClipboardEvent<HTMLInputElement>) => {
    const pasted = Array.from(event.clipboardData?.files ?? []).filter((file) => file.size > 0);
    if (pasted.length === 0) return;
    event.preventDefault();
    sendFiles(pasted.map((file, index) => namePastedFile(file, index)));
  };
  const openFile = (id: string, name: string, type: string) => {
    if (isArchive(type, name)) {
      // Tệp nén không có gì để xem: tải thẳng về máy.
      const url = controller.fileUrl(id);
      if (url) downloadFromUrl(url, name);
      return;
    }
    openPreview(previewFiles, id);
  };

  return (
    <aside className={`${styles.side} ${drop.over ? styles.sideDrop : ''}`} aria-label="Chat trong cuộc gọi" {...drop.handlers}>
      <h3>Chat trong cuộc gọi</h3>
      {drop.over ? <div className={styles.dropHint}>Thả để gửi tệp</div> : null}
      <div ref={list} className={styles.chatList}>
        {snapshot.chat.length === 0 ? (
          <p style={{ color: '#94a3b8', textAlign: 'center' }}>Chưa có tin nhắn. Tin và tệp trong cuộc gọi chỉ hiện với người đang ở trong cuộc, và mất khi cuộc gọi kết thúc.</p>
        ) : null}
        {snapshot.chat.map((message) => {
          const mine = message.from === snapshot.me;
          const file = message.file;
          const state = file ? snapshot.chatFiles[message.id] : undefined;
          return (
            <div key={message.id} className={`${styles.chatLine} ${mine ? styles.chatMine : ''}`}>
              <small>{mine ? 'Bạn' : snapshot.nameOf(message.from)}</small>
              {file ? (
                <CallFileCard
                  name={file.name}
                  size={file.size}
                  type={file.type}
                  status={state?.status ?? 'failed'}
                  progress={state?.progress ?? 0}
                  available={Boolean(state?.available)}
                  outgoing={mine}
                  onOpen={() => openFile(message.id, file.name, file.type)}
                  onDownload={() => downloadFile({ id: message.id, fileName: file.name, contentType: file.type })}
                />
              ) : (
                <span>{message.text}</span>
              )}
            </div>
          );
        })}
      </div>
      <div className={styles.chatCompose}>
        {emoji ? <EmojiPicker className={styles.emojiPop} onPick={insertEmoji} onClose={() => setEmoji(false)} /> : null}
        <form className={styles.chatForm} onSubmit={submit}>
          <button
            type="button"
            className={`${styles.mini} ${emoji ? styles.miniOn : ''}`}
            aria-label="Chèn biểu tượng cảm xúc"
            aria-pressed={emoji}
            title="Chèn biểu tượng cảm xúc"
            // Bấm nút khi bảng đang mở: để nút tự đóng bảng, đừng để thao tác "bấm ra ngoài" đóng trước rồi nút mở lại.
            {...{ [EMOJI_TOGGLE_ATTR]: '' }}
            onClick={() => setEmoji((open) => !open)}
          >
            <Smile aria-hidden="true" />
          </button>
          <button type="button" className={styles.mini} aria-label="Đính kèm tệp" title="Gửi tệp cho mọi người trong cuộc gọi (tối đa 20 MB mỗi tệp; có thể kéo thả hoặc dán vào ô chat)" onClick={() => filePicker.current?.click()}>
            <Paperclip aria-hidden="true" />
          </button>
          <input ref={filePicker} type="file" multiple hidden tabIndex={-1} aria-label="Chọn tệp để gửi" onChange={onFileChange} />
          <input
            ref={input}
            value={text}
            onChange={(event) => setText(event.target.value)}
            // Enter chỉ để gửi tin: xử lý tại đây và không cho phím lan lên các thành phần bên ngoài (khung chat, phím tắt của trang), để không
            // vô tình kích hoạt thao tác khác (như nút "Rời cuộc gọi" đang giữ focus). Đang gõ tiếng Việt (bộ gõ chưa chốt chữ) thì để bộ gõ xử lý.
            onKeyDown={(event) => {
              event.stopPropagation();
              if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
              event.preventDefault();
              send();
            }}
            onPaste={onPaste}
            placeholder="Nhập tin nhắn..."
            aria-label="Tin nhắn trong cuộc gọi"
            title="Gõ tin rồi nhấn Enter để gửi"
            maxLength={2000}
            autoFocus
          />
          <button type="submit" className={`${styles.btn} ${styles.btnPrimary}`} disabled={!text.trim()} title="Gửi tin nhắn (hoặc nhấn Enter)">
            Gửi
          </button>
        </form>
      </div>
      {preview}
    </aside>
  );
}

/** Thẻ tệp trong tin: biểu tượng theo loại, tên, dung lượng; đang gửi/nhận thì có tiến độ; bấm để xem trước (có nút Tải về). */
function CallFileCard({
  name,
  size,
  type,
  status,
  progress,
  available,
  outgoing,
  onOpen,
  onDownload,
}: {
  readonly name: string;
  readonly size: number;
  readonly type: string;
  readonly status: 'sending' | 'receiving' | 'ready' | 'failed';
  readonly progress: number;
  readonly available: boolean;
  readonly outgoing: boolean;
  readonly onOpen: () => void;
  readonly onDownload: () => void;
}) {
  const Icon = fileIconOf(type, name);
  const percent = Math.round(Math.min(1, Math.max(0, progress)) * 100);
  const busy = status === 'sending' || status === 'receiving';
  const note =
    status === 'sending'
      ? `Đang gửi... ${percent}%`
      : status === 'receiving'
        ? `Đang nhận... ${percent}%`
        : status === 'failed'
          ? outgoing
            ? 'Gửi lỗi, mọi người có thể chưa nhận được'
            : 'Nhận lỗi, tệp chưa đủ'
          : formatBytes(size);
  return (
    <span className={`${styles.fileCard} ${status === 'failed' ? styles.fileCardFailed : ''}`} data-testid="call-file">
      <button type="button" className={styles.fileOpen} disabled={!available} aria-label={`Xem trước ${name}`} title={available ? `Xem trước ${name}` : name} onClick={onOpen}>
        <span className={styles.fileIcon} aria-hidden="true">
          <Icon />
        </span>
        <span className={styles.fileText}>
          <span className={styles.fileName}>{name}</span>
          <span className={styles.fileNote}>{busy || status === 'failed' ? `${formatBytes(size)} · ${note}` : note}</span>
        </span>
      </button>
      {available ? (
        <button type="button" className={styles.mini} aria-label={`Tải ${name} về máy`} title="Tải về máy" onClick={onDownload}>
          <Download aria-hidden="true" />
        </button>
      ) : null}
      {busy ? <span className={styles.fileBar} role="progressbar" aria-label={`Tiến độ ${name}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} style={{ ['--p' as string]: `${percent}%` }} /> : null}
    </span>
  );
}
