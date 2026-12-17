'use client';

import { CHAT_EDIT_WINDOW_MINUTES, CHAT_REACTIONS, CHAT_REACTION_LABELS, type ChatReaction } from '@enterprise-platform/contracts-chat';
import type { ConnectMessagePage, ConnectMessageView, ConnectPerson } from '@enterprise-platform/contracts-connect';
import { ArrowLeft, CornerUpLeft, MapPin, Mic, Paperclip, Pencil, Pin, Send, Smile, Square, Trash2, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { ConnectBackend } from './connect-api';
import styles from './connect.module.css';
import { useConnectRealtime } from './connect-realtime';
import { currentPosition, mapLink, QUICK_STICKERS, stickerGlyph } from './extras';
import { Attachment } from './attachment';
import { ConnectCallCard } from './call/connect-call-card';
import { customerApi } from './connect-api';
import { closeConversationNotifications } from './customer-notify';
import { SharedPanel } from './shared-panel';

/** Chữ có đường dẫn https: hiện thành liên kết bấm được (an toàn: chỉ http/https, mở thẻ mới, không gửi referrer); phần còn lại là chữ thường (React tự escape). */
function linkify(text: string): ReactNode {
  return text.split(/(https?:\/\/[^\s<>"']+)/g).map((part, index) => (index % 2 === 1 ? <a key={index} href={part} target="_blank" rel="noopener noreferrer">{part}</a> : part));
}

const clock = (iso: string) => new Date(iso).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
const REFRESH_FALLBACK_MS = 20_000;
/** Nhịp báo "đang xem hội thoại" (máy chủ coi là đang xem trong 30 giây). */
const VIEWING_BEAT_MS = 15_000;

interface Props {
  readonly backend: ConnectBackend;
  readonly conversationId: string;
  /** Mã của người đang dùng (khách hoặc nhân viên) để nhận ra tin của mình. */
  readonly meId: string;
  readonly title: string;
  readonly onBack?: () => void;
  readonly headerExtra?: ReactNode;
  readonly onChanged?: () => void;
}

/**
 * Khung chat dùng chung cho khách và nhân viên (Customer Inbox): lịch sử có cuộn tải thêm, trả lời, sửa (15 phút), thu hồi, cảm xúc, ghim, tệp/ảnh, đã xem, tìm kiếm.
 * Nguồn dữ liệu là `ConnectBackend` nên giao diện không biết đang phục vụ ai. Nội dung luôn hiện bằng text (React tự escape): không bao giờ dựng HTML từ tin nhắn.
 */
export function ConnectThread({ backend, conversationId, meId, title, onBack, headerExtra, onChanged }: Props) {
  const [data, setData] = useState<ConnectMessagePage>();
  const [error, setError] = useState<string>();
  const [draft, setDraft] = useState('');
  const [replyTo, setReplyTo] = useState<ConnectMessageView>();
  const [editing, setEditing] = useState<ConnectMessageView>();
  const [files, setFiles] = useState<Array<{ id: string; name: string }>>([]);
  const [busy, setBusy] = useState(false);
  const [older, setOlder] = useState<ConnectMessageView[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<ConnectMessageView[]>();
  const [stickers, setStickers] = useState(false);
  const [recording, setRecording] = useState<MediaRecorder>();
  const [infoOpen, setInfoOpen] = useState(false);
  const bottom = useRef<HTMLDivElement>(null);
  // Tin cuối đã "đánh dấu đã đọc": chỉ gọi lại khi có tin mới hoặc đổi hội thoại (tải lại do sự kiện realtime không được tự gọi lại, tránh vòng lặp).
  const markedRead = useRef('');
  const fileInput = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      const page = await backend.page(conversationId);
      setData(page);
      setHasMore(page.hasMore);
      setError(undefined);
      const lastId = `${conversationId}:${page.messages[page.messages.length - 1]?.id ?? ''}`;
      if (markedRead.current !== lastId) {
        markedRead.current = lastId;
        void backend.markRead(conversationId).then(() => onChanged?.()).catch(() => { markedRead.current = ''; });
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không tải được hội thoại.');
    }
  }, [backend, conversationId, onChanged]);

  useEffect(() => {
    setData(undefined);
    setOlder([]);
    setReplyTo(undefined);
    setEditing(undefined);
    setFound(undefined);
    void load();
  }, [load]);
  useConnectRealtime(backend.kind, () => void load(), REFRESH_FALLBACK_MS);
  // Khách đang MỞ hội thoại này: nhịp "đang xem" (máy chủ không đẩy thông báo cho hội thoại đang mở) và đóng thông báo cũ của hội thoại trên máy.
  useEffect(() => {
    if (backend.kind !== 'customer') return undefined;
    const beat = () => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      try {
        void customerApi.viewing(conversationId).catch(() => undefined);
        void closeConversationNotifications(conversationId).catch(() => undefined);
      } catch {
        /* không có mạng/trình duyệt hỗ trợ: bỏ qua */
      }
    };
    beat();
    const timer = setInterval(beat, VIEWING_BEAT_MS);
    return () => clearInterval(timer);
  }, [backend.kind, conversationId]);
  useEffect(() => {
    bottom.current?.scrollIntoView?.({ block: 'end' });
  }, [data?.messages.length]);

  const people = useMemo(() => new Map<string, ConnectPerson>((data?.people ?? []).map((person) => [person.id, person])), [data]);
  const nameOf = (id: string) => people.get(id)?.displayName ?? 'Người dùng';
  const messages = [...older, ...(data?.messages ?? [])];
  const isGroup = data?.conversation.kind === 'group';

  async function guard<T>(work: () => Promise<T>): Promise<T | undefined> {
    setError(undefined);
    try {
      return await work();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Thao tác không thành công.');
      return undefined;
    }
  }

  async function send() {
    const text = draft.trim();
    if (busy || (!text && files.length === 0)) return;
    setBusy(true);
    await guard(async () => {
      if (editing) {
        await backend.edit(editing.id, text);
        setEditing(undefined);
      } else {
        await backend.send(conversationId, { body: text, attachmentIds: files.map((f) => f.id), replyToId: replyTo?.id ?? null, clientId: crypto.randomUUID() });
      }
      setDraft('');
      setFiles([]);
      setReplyTo(undefined);
      await load();
    });
    setBusy(false);
  }

  async function attach(list: FileList | null) {
    if (!list) return;
    for (const file of Array.from(list).slice(0, 10)) {
      const id = await guard(() => backend.upload(conversationId, file));
      if (id) setFiles((current) => [...current, { id, name: file.name }]);
    }
    if (fileInput.current) fileInput.current.value = '';
  }

  async function sendSticker(id: string) {
    setStickers(false);
    await guard(async () => {
      await backend.send(conversationId, { body: '', sticker: id, replyToId: replyTo?.id ?? null, clientId: crypto.randomUUID() });
      setReplyTo(undefined);
      await load();
    });
  }

  async function sendLocation() {
    await guard(async () => {
      const place = await currentPosition();
      await backend.send(conversationId, { body: '', location: place, clientId: crypto.randomUUID() });
      await load();
    });
  }

  /** Ghi âm: bấm để bắt đầu, bấm lại để gửi (tệp âm thanh gửi như tệp đính kèm, giới hạn dung lượng như mọi tệp). */
  async function toggleRecording() {
    if (recording) {
      recording.stop();
      return;
    }
    await guard(async () => {
      if (typeof MediaRecorder === 'undefined' || !navigator.mediaDevices) throw new Error('Thiết bị không hỗ trợ ghi âm.');
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const recorder = new MediaRecorder(stream);
      const chunks: Blob[] = [];
      recorder.ondataavailable = (event) => chunks.push(event.data);
      recorder.onstop = () => {
        stream.getTracks().forEach((track) => track.stop());
        setRecording(undefined);
        const type = (recorder.mimeType || 'audio/webm').split(';')[0];
        const file = new File(chunks, `ghi-am-${Date.now()}.${type.includes('mp4') ? 'm4a' : 'webm'}`, { type });
        void guard(async () => {
          const id = await backend.upload(conversationId, file);
          await backend.send(conversationId, { body: '', attachmentIds: [id], clientId: crypto.randomUUID() });
          await load();
        });
      };
      recorder.start();
      setRecording(recorder);
    });
  }

  async function loadOlder() {
    const first = messages[0];
    if (!first) return;
    const page = await guard(() => backend.page(conversationId, first.id));
    if (page) {
      setOlder((current) => [...page.messages, ...current]);
      setHasMore(page.hasMore);
    }
  }

  const canEdit = (m: ConnectMessageView) => m.senderId === meId && !m.isDeleted && Date.now() - new Date(m.createdAt).getTime() < CHAT_EDIT_WINDOW_MINUTES * 60_000;
  const pinned = new Set((data?.pins ?? []).map((p) => p.message.id));

  return (
    <section className={styles.thread} aria-label={`Hội thoại ${title}`}>
      <header className={styles.head}>
        {onBack ? (
          <button type="button" className={`${styles.iconBtn} ${styles.back}`} onClick={onBack} aria-label="Quay lại danh sách">
            <ArrowLeft size={18} />
          </button>
        ) : null}
        <div className={styles.headTitle}>{title}</div>
        <input
          className={styles.input}
          style={{ maxWidth: '12rem', padding: '4px 8px' }}
          aria-label="Tìm trong hội thoại"
          placeholder="Tìm tin nhắn"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            if (!e.target.value.trim()) setFound(undefined);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && query.trim()) void guard(() => backend.search(conversationId, query.trim())).then((result) => setFound(result ? [...result.messages] : undefined));
          }}
        />
        <button type="button" className={styles.btn} aria-expanded={infoOpen} onClick={() => setInfoOpen((v) => !v)}>Thông tin</button>
        {headerExtra}
      </header>
      {infoOpen ? <SharedPanel backend={backend} conversationId={conversationId} /> : null}
      {data?.pins?.length ? (
        <div className={styles.pins} aria-label="Tin đã ghim">
          {data.pins.map((p) => (
            <div key={p.message.id}>
              <Pin size={12} /> {p.message.body.slice(0, 120)}
            </div>
          ))}
        </div>
      ) : null}
      <div className={styles.messages} role="log" aria-live="polite">
        {found ? (
          <div className={styles.bar}>
            {found.length} kết quả cho “{query}”
            <button type="button" className={styles.iconBtn} onClick={() => setFound(undefined)} aria-label="Đóng kết quả"><X size={14} /></button>
          </div>
        ) : null}
        {hasMore && !found ? (
          <button type="button" className={styles.btn} onClick={() => void loadOlder()}>Tải tin cũ hơn</button>
        ) : null}
        {!data && !error ? <div className={styles.empty}>Đang tải…</div> : null}
        {data && messages.length === 0 ? <div className={styles.empty}>Chưa có tin nhắn. Hãy bắt đầu cuộc trò chuyện.</div> : null}
        {(found ?? messages).map((m) => {
          if (m.kind === 'system') return <div key={m.id} className={styles.empty}>{systemText(m, nameOf)}</div>;
          const mine = m.senderId === meId;
          return (
            <div key={m.id} className={`${styles.msg} ${mine ? styles.msgMine : ''}`}>
              {!mine && (isGroup || backend.kind === 'staff') ? <span className={styles.sender}>{m.senderName || nameOf(m.senderId)}</span> : null}
              <div className={styles.bubble}>
                {m.replyTo ? <div className={styles.reply}>{m.replyTo.isDeleted ? 'Tin đã thu hồi' : m.replyTo.excerpt || 'Tệp đính kèm'}</div> : null}
                {m.kind === 'call' ? <ConnectCallCard message={m} side={backend.kind} /> : m.isDeleted ? <span className={styles.recalled}>Tin nhắn đã được thu hồi</span> : m.sticker ? <span style={{ fontSize: 48, lineHeight: 1 }} role="img" aria-label="Nhãn dán">{stickerGlyph(m.sticker)}</span> : m.location ? <a className={styles.btn} href={mapLink(m.location.lat, m.location.lng)} target="_blank" rel="noopener noreferrer"><MapPin size={14} /> {m.location.label || 'Vị trí'}</a> : linkify(m.body)}
                {m.attachments.length > 0 ? (
                  <div className={styles.attach}>{m.attachments.map((a) => <Attachment key={a.id} backend={backend} id={a.id} name={a.fileName} isImage={a.isImage} contentType={a.contentType} />)}</div>
                ) : null}
              </div>
              {m.reactions.length > 0 ? (
                <div className={styles.reactions}>
                  {m.reactions.map((r) => (
                    <button key={r.reaction} type="button" className={styles.chip} onClick={() => void guard(() => backend.react(m.id, r.userIds.includes(meId) ? null : r.reaction)).then(load)}>
                      {CHAT_REACTION_LABELS[r.reaction]} {r.userIds.length}
                    </button>
                  ))}
                </div>
              ) : null}
              <div className={styles.meta}>
                <span>{clock(m.createdAt)}</span>
                {m.isEdited && !m.isDeleted ? <span>đã chỉnh sửa</span> : null}
                {pinned.has(m.id) ? <span>đã ghim</span> : null}
                {mine && data?.members.some((x) => x.lastReadAt && x.lastReadAt >= m.createdAt) ? <span>đã xem</span> : null}
              </div>
              {!m.isDeleted && m.kind !== 'call' ? (
                <div className={styles.actions}>
                  <button type="button" className={styles.iconBtn} onClick={() => setReplyTo(m)} aria-label="Trả lời"><CornerUpLeft size={14} /></button>
                  <ReactionMenu onPick={(reaction) => void guard(() => backend.react(m.id, reaction)).then(load)} />
                  <button type="button" className={styles.iconBtn} onClick={() => void guard(() => backend.pin(m.id, !pinned.has(m.id))).then(load)} aria-label={pinned.has(m.id) ? 'Bỏ ghim' : 'Ghim'}><Pin size={14} /></button>
                  {canEdit(m) ? <button type="button" className={styles.iconBtn} onClick={() => { setEditing(m); setDraft(m.body); }} aria-label="Sửa"><Pencil size={14} /></button> : null}
                  {mine ? <button type="button" className={styles.iconBtn} onClick={() => { if (window.confirm('Thu hồi tin nhắn này?')) void guard(() => backend.recall(m.id)).then(load); }} aria-label="Thu hồi"><Trash2 size={14} /></button> : null}
                </div>
              ) : null}
            </div>
          );
        })}
        <div ref={bottom} />
      </div>
      <div className={styles.composer}>
        {error ? <div className={styles.err} role="alert">{error}</div> : null}
        {replyTo ? <div className={styles.bar}>Trả lời: {replyTo.body.slice(0, 80) || 'tệp đính kèm'}<button type="button" className={styles.iconBtn} onClick={() => setReplyTo(undefined)} aria-label="Bỏ trả lời"><X size={14} /></button></div> : null}
        {editing ? <div className={styles.bar}>Đang sửa tin<button type="button" className={styles.iconBtn} onClick={() => { setEditing(undefined); setDraft(''); }} aria-label="Bỏ sửa"><X size={14} /></button></div> : null}
        {stickers ? <div className={styles.reactions} role="menu" aria-label="Chọn nhãn dán">{QUICK_STICKERS.map((id) => <button key={id} type="button" className={styles.chip} style={{ fontSize: 22 }} onClick={() => void sendSticker(id)}>{stickerGlyph(id)}</button>)}</div> : null}
        {files.length > 0 ? <div className={styles.attach}>{files.map((f) => <span key={f.id} className={styles.tag}>{f.name}</span>)}</div> : null}
        <div className={styles.composerRow}>
          <input ref={fileInput} type="file" multiple hidden onChange={(e) => void attach(e.target.files)} />
          <button type="button" className={styles.iconBtn} onClick={() => fileInput.current?.click()} aria-label="Đính kèm tệp"><Paperclip size={18} /></button>
          <button type="button" className={styles.iconBtn} onClick={() => setStickers((v) => !v)} aria-label="Nhãn dán" aria-expanded={stickers}><Smile size={18} /></button>
          <button type="button" className={styles.iconBtn} onClick={() => void sendLocation()} aria-label="Gửi vị trí"><MapPin size={18} /></button>
          <button type="button" className={styles.iconBtn} onClick={() => void toggleRecording()} aria-label={recording ? 'Dừng và gửi ghi âm' : 'Ghi âm'} aria-pressed={Boolean(recording)}>{recording ? <Square size={18} /> : <Mic size={18} />}</button>
          <textarea
            className={styles.input}
            rows={1}
            value={draft}
            placeholder="Nhập tin nhắn"
            aria-label="Nhập tin nhắn"
            maxLength={5000}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void send();
              }
            }}
          />
          <button type="button" className={`${styles.btn} ${styles.btnPrimary}`} onClick={() => void send()} disabled={busy || (!draft.trim() && files.length === 0)} aria-label="Gửi">
            <Send size={16} />
          </button>
        </div>
      </div>
    </section>
  );
}

function ReactionMenu({ onPick }: { onPick: (reaction: ChatReaction) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <span style={{ position: 'relative' }}>
      <button type="button" className={styles.iconBtn} onClick={() => setOpen((v) => !v)} aria-label="Cảm xúc" aria-expanded={open}>Cảm xúc</button>
      {open ? (
        <span className={styles.reactions} style={{ position: 'absolute', bottom: '100%', left: 0, background: 'var(--c-bg)', border: '1px solid var(--c-line)', borderRadius: 8, padding: 4, zIndex: 5 }}>
          {CHAT_REACTIONS.map((reaction) => (
            <button key={reaction} type="button" className={styles.chip} onClick={() => { setOpen(false); onPick(reaction); }}>{CHAT_REACTION_LABELS[reaction]}</button>
          ))}
        </span>
      ) : null}
    </span>
  );
}

function systemText(message: ConnectMessageView, nameOf: (id: string) => string): string {
  const event = message.systemEvent;
  if (!event) return '';
  switch (event.type) {
    case 'group.created': return `Nhóm “${event.title}” đã được tạo`;
    case 'members.added': return `${event.userIds.map(nameOf).join(', ')} đã vào nhóm`;
    case 'member.removed': return `${nameOf(event.userId)} đã được mời ra khỏi nhóm`;
    case 'member.left': return `${message.senderName} đã rời nhóm`;
    case 'title.changed': return `Tên nhóm đổi thành “${event.title}”`;
    default: return '';
  }
}
