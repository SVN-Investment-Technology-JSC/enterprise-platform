'use client';

import { CHAT_EDIT_WINDOW_MINUTES, CHAT_REACTIONS, CHAT_REACTION_LABELS, type ChatReaction } from '@enterprise-platform/contracts-chat';
import type { ConnectMessagePage, ConnectMessageView, ConnectPerson } from '@enterprise-platform/contracts-connect';
import { CornerUpLeft, FileText, Image as ImageIcon, MapPin, Mic, Paperclip, Pencil, Pin, Plus, Send, Smile, SmilePlus, Square, Trash2, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { ConnectBackend } from './connect-api';
import styles from './connect.module.css';
import { useConnectRealtime } from './connect-realtime';
import { currentPosition, mapLink, QUICK_STICKERS, stickerGlyph } from './extras';
import { Attachment } from './attachment';
import { customerApi } from './connect-api';
import { closeConversationNotifications } from './customer-notify';
import { SharedPanel } from './shared-panel';
import { ConnectCallCard } from './call/connect-call-card';
import ui from './ui.module.css';

/** Chữ có đường dẫn https: hiện thành liên kết bấm được (an toàn: chỉ http/https, mở thẻ mới, không gửi referrer); phần còn lại là chữ thường (React tự escape). */
function linkify(text: string): ReactNode {
  return text.split(/(https?:\/\/[^\s<>"']+)/g).map((part, index) => (index % 2 === 1 ? <a key={index} href={part} target="_blank" rel="noopener noreferrer">{part}</a> : part));
}

const clock = (iso: string) => new Date(iso).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
function dayLabel(iso: string, now = new Date()): string {
  const at = new Date(iso);
  const key = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diff = Math.round((key(now) - key(at)) / 86_400_000);
  return diff <= 0 ? 'Hôm nay' : diff === 1 ? 'Hôm qua' : at.toLocaleDateString('vi-VN');
}
const REFRESH_FALLBACK_MS = 20_000;
/** Nhịp báo "đang xem hội thoại" (máy chủ coi là đang xem trong 30 giây). */
const VIEWING_BEAT_MS = 15_000;

/** Nhân viên đang chat với khách: người gửi tin nhân viên gần nhất (khách chỉ thấy nhân viên đã nhắn). */
export interface ThreadAgent {
  readonly id: string | null;
  readonly name: string;
}

interface Props {
  readonly backend: ConnectBackend;
  readonly conversationId: string;
  /** Mã của người đang dùng (khách hoặc nhân viên) để nhận ra tin của mình. */
  readonly meId: string;
  readonly title: string;
  /** Đầu khung chat (dựng ở cổng khách: ảnh + tên nhân viên đang chat, nút gọi, menu). Nhận nhân viên đang chat. */
  readonly header?: (agent: ThreadAgent | null) => ReactNode;
  /** Mở ô tìm trong hội thoại / mục ảnh-tệp-liên kết (bật từ menu của đầu khung). */
  readonly searchOpen?: boolean;
  readonly sharedOpen?: boolean;
  readonly onCloseSearch?: () => void;
  readonly onChanged?: () => void;
}

/**
 * Khung chat của KHÁCH (cổng khách trên trình duyệt), kiểu ứng dụng nhắn tin: bong bóng hai phía, ngày, đã xem, trả lời, sửa (15 phút), thu hồi, cảm xúc, ghim,
 * tệp/ảnh, nhãn dán, vị trí, ghi âm. Nội dung luôn hiện bằng text (React tự escape): không bao giờ dựng HTML từ tin nhắn.
 */
export function ConnectThread({ backend, conversationId, meId, title, header, searchOpen, sharedOpen, onCloseSearch, onChanged }: Props) {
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
  const [plus, setPlus] = useState<'menu' | 'stickers'>();
  const [reactFor, setReactFor] = useState<string>();
  /** Máy cảm ứng: chạm vào tin để hiện nút trả lời/cảm xúc/ghim (máy có chuột: rê chuột). */
  const [toolsFor, setToolsFor] = useState<string>();
  const [recording, setRecording] = useState<MediaRecorder>();
  const bottom = useRef<HTMLDivElement>(null);
  // Tin cuối đã "đánh dấu đã đọc": chỉ gọi lại khi có tin mới hoặc đổi hội thoại (tải lại do sự kiện realtime không được tự gọi lại, tránh vòng lặp).
  const markedRead = useRef('');
  const fileInput = useRef<HTMLInputElement>(null);
  const imageInput = useRef<HTMLInputElement>(null);
  const composerRef = useRef<HTMLDivElement>(null);
  // Menu "+" và bảng nhãn dán đóng khi bấm ra ngoài ô soạn.
  useEffect(() => {
    if (!plus) return undefined;
    const close = (event: MouseEvent) => {
      if (!composerRef.current?.contains(event.target as Node)) setPlus(undefined);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [plus]);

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
  const agent = useMemo<ThreadAgent | null>(() => {
    const all = [...older, ...(data?.messages ?? [])];
    for (let i = all.length - 1; i >= 0; i -= 1) {
      const m = all[i];
      if (m.senderType === 'staff') return { id: m.senderId || null, name: m.senderName || nameOfPeople(data?.people, m.senderId) };
    }
    const staff = data?.people.find((p) => p.type === 'staff');
    return staff ? { id: staff.id, name: staff.displayName } : null;
  }, [data, older]);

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

  async function attach(list: FileList | null, input: HTMLInputElement | null) {
    if (!list) return;
    for (const file of Array.from(list).slice(0, 10)) {
      const id = await guard(() => backend.upload(conversationId, file));
      if (id) setFiles((current) => [...current, { id, name: file.name }]);
    }
    if (input) input.value = '';
  }

  async function sendSticker(id: string) {
    setPlus(undefined);
    await guard(async () => {
      await backend.send(conversationId, { body: '', sticker: id, replyToId: replyTo?.id ?? null, clientId: crypto.randomUUID() });
      setReplyTo(undefined);
      await load();
    });
  }

  async function sendLocation() {
    setPlus(undefined);
    await guard(async () => {
      const place = await currentPosition();
      await backend.send(conversationId, { body: '', location: place, clientId: crypto.randomUUID() });
      await load();
    });
  }

  /** Ghi âm: bấm để bắt đầu, bấm lại để gửi (tệp âm thanh gửi như tệp đính kèm, giới hạn dung lượng như mọi tệp). */
  async function toggleRecording() {
    setPlus(undefined);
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
  const shown = found ?? messages;
  const lastMine = [...messages].reverse().find((m) => m.senderId === meId && m.kind !== 'system');
  const seen = lastMine && data?.members.some((x) => x.userId !== meId && x.lastReadAt && x.lastReadAt >= lastMine.createdAt);

  return (
    <section className={ui.thread} aria-label={`Hội thoại ${title}`}>
      {header?.(agent)}
      {searchOpen ? (
        <div className={ui.searchBar}>
          <input
            className={ui.input}
            autoFocus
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
          <button type="button" className={`${ui.icon} ${ui.iconMuted}`} aria-label="Đóng tìm" onClick={() => { setFound(undefined); setQuery(''); onCloseSearch?.(); }}><X size={16} /></button>
        </div>
      ) : null}
      {sharedOpen ? <div className={styles.vars} style={{ maxHeight: '40dvh', overflow: 'auto', background: 'var(--paper)' }}><SharedPanel backend={backend} conversationId={conversationId} /></div> : null}
      {data?.pins?.length ? (
        <div className={ui.pins} aria-label="Tin đã ghim">
          {data.pins.map((p) => <div key={p.message.id}><Pin size={12} /> {p.message.body.slice(0, 120)}</div>)}
        </div>
      ) : null}
      <div className={ui.msgs} role="log" aria-live="polite">
        {found ? <div className={ui.bar}><span>{found.length} kết quả cho “{query}”</span><button type="button" className={ui.tool} onClick={() => setFound(undefined)} aria-label="Đóng kết quả"><X size={14} /></button></div> : null}
        {hasMore && !found ? <button type="button" className={`${ui.btn} ${ui.sm}`} style={{ alignSelf: 'center' }} onClick={() => void loadOlder()}>Tải tin cũ hơn</button> : null}
        {!data && !error ? <div className={ui.empty}>Đang tải…</div> : null}
        {data && messages.length === 0 ? <div className={ui.empty}>Chưa có tin nhắn. Hãy bắt đầu cuộc trò chuyện.</div> : null}
        {shown.map((m, index) => {
          const prev = shown[index - 1];
          const day = !prev || dayLabel(prev.createdAt) !== dayLabel(m.createdAt) ? <span key={`d-${m.id}`} className={ui.day}>{dayLabel(m.createdAt)}</span> : null;
          if (m.kind === 'system') return <span key={m.id} className={ui.day}>{systemText(m, nameOf)}</span>;
          const mine = m.senderId === meId;
          const showName = !mine && (isGroup || (agent?.id !== null && m.senderId !== agent?.id)) && (!prev || prev.senderId !== m.senderId);
          const sticker = Boolean(m.sticker) && !m.isDeleted;
          return [
            day,
            <div key={m.id} className={`${ui.msg} ${mine ? ui.msgMe : ui.msgThem} ${toolsFor === m.id ? ui.msgSel : ''}`} onClick={(e) => { if ((e.target as HTMLElement).closest('button, a, audio, video')) return; setToolsFor(toolsFor === m.id ? undefined : m.id); }}>
              {showName ? <span className={ui.sender}>{m.senderName || nameOf(m.senderId)}</span> : null}
              <div className={`${ui.bb} ${sticker ? ui.bbSticker : ''}`}>
                {m.replyTo ? <div className={ui.quote}>{m.replyTo.isDeleted ? 'Tin đã thu hồi' : m.replyTo.excerpt || 'Tệp đính kèm'}</div> : null}
                {m.kind === 'call' && !m.isDeleted ? <ConnectCallCard message={m} side={backend.kind} /> : m.isDeleted ? <span className={ui.recalled}>Tin nhắn đã được thu hồi</span> : m.sticker ? <span role="img" aria-label="Nhãn dán">{stickerGlyph(m.sticker)}</span> : m.location ? <a href={mapLink(m.location.lat, m.location.lng)} target="_blank" rel="noopener noreferrer"><MapPin size={14} /> {m.location.label || 'Vị trí'}</a> : linkify(m.body)}
                {m.attachments.length > 0 ? <div className={`${ui.attachments} ${styles.vars}`} style={{ background: 'transparent', color: 'inherit' }}>{m.attachments.map((a) => (a.isImage || a.contentType.startsWith('audio/') || a.contentType.startsWith('video/') ? <Attachment key={a.id} backend={backend} id={a.id} name={a.fileName} isImage={a.isImage} contentType={a.contentType} /> : <FileCard key={a.id} backend={backend} id={a.id} name={a.fileName} size={a.sizeBytes} />))}</div> : null}
                {!sticker ? <small className={ui.bbMeta}>{clock(m.createdAt)}{m.isEdited && !m.isDeleted ? ' · đã sửa' : ''}{pinned.has(m.id) ? ' · đã ghim' : ''}{mine && lastMine?.id === m.id && seen ? ' · Đã xem' : ''}</small> : null}
              </div>
              {m.reactions.length > 0 ? (
                <div className={ui.reactRow}>
                  {m.reactions.map((r) => (
                    <button key={r.reaction} type="button" className={ui.reactChip} onClick={() => void guard(() => backend.react(m.id, r.userIds.includes(meId) ? null : r.reaction)).then(load)}>{CHAT_REACTION_LABELS[r.reaction]} {r.userIds.length}</button>
                  ))}
                </div>
              ) : null}
              {reactFor === m.id ? (
                <div className={ui.reactRow} role="menu" aria-label="Chọn cảm xúc">
                  {CHAT_REACTIONS.map((reaction: ChatReaction) => <button key={reaction} type="button" className={ui.reactChip} onClick={() => { setReactFor(undefined); void guard(() => backend.react(m.id, reaction)).then(load); }}>{CHAT_REACTION_LABELS[reaction]}</button>)}
                </div>
              ) : null}
              {!m.isDeleted && m.kind !== 'call' ? (
                <div className={ui.msgTools}>
                  <button type="button" className={ui.tool} onClick={() => setReplyTo(m)} aria-label="Trả lời"><CornerUpLeft size={14} /></button>
                  <button type="button" className={ui.tool} onClick={() => setReactFor(reactFor === m.id ? undefined : m.id)} aria-label="Cảm xúc" aria-expanded={reactFor === m.id}><SmilePlus size={14} /></button>
                  <button type="button" className={ui.tool} onClick={() => void guard(() => backend.pin(m.id, !pinned.has(m.id))).then(load)} aria-label={pinned.has(m.id) ? 'Bỏ ghim' : 'Ghim'}><Pin size={14} /></button>
                  {canEdit(m) ? <button type="button" className={ui.tool} onClick={() => { setEditing(m); setDraft(m.body); }} aria-label="Sửa"><Pencil size={14} /></button> : null}
                  {mine ? <button type="button" className={ui.tool} onClick={() => { if (window.confirm('Thu hồi tin nhắn này?')) void guard(() => backend.recall(m.id)).then(load); }} aria-label="Thu hồi"><Trash2 size={14} /></button> : null}
                </div>
              ) : null}
            </div>,
          ];
        })}
        <div ref={bottom} />
      </div>
      <div className={ui.composer} ref={composerRef}>
        {error ? <div className={ui.err} role="alert">{error}</div> : null}
        {replyTo ? <div className={ui.bar}><span>Trả lời: {replyTo.body.slice(0, 80) || 'tệp đính kèm'}</span><button type="button" className={ui.tool} onClick={() => setReplyTo(undefined)} aria-label="Bỏ trả lời"><X size={14} /></button></div> : null}
        {editing ? <div className={ui.bar}><span>Đang sửa tin</span><button type="button" className={ui.tool} onClick={() => { setEditing(undefined); setDraft(''); }} aria-label="Bỏ sửa"><X size={14} /></button></div> : null}
        {recording ? <div className={ui.bar}><span>Đang ghi âm…</span><button type="button" className={`${ui.btn} ${ui.sm}`} onClick={() => void toggleRecording()} aria-label="Dừng và gửi ghi âm"><Square size={14} /> Gửi</button></div> : null}
        {files.length > 0 ? <div className={ui.attachments}>{files.map((f) => <span key={f.id} className={ui.tag}>{f.name}</span>)}</div> : null}
        {plus === 'menu' ? (
          <div className={ui.plusMenu} role="menu" aria-label="Thêm">
            <button type="button" role="menuitem" className={ui.menuItem} onClick={() => { setPlus(undefined); fileInput.current?.click(); }} aria-label="Đính kèm tệp"><Paperclip size={16} /> Tệp</button>
            <button type="button" role="menuitem" className={ui.menuItem} onClick={() => setPlus('stickers')} aria-label="Nhãn dán"><Smile size={16} /> Nhãn dán</button>
            <button type="button" role="menuitem" className={ui.menuItem} onClick={() => void sendLocation()} aria-label="Gửi vị trí"><MapPin size={16} /> Vị trí</button>
            <button type="button" role="menuitem" className={ui.menuItem} onClick={() => void toggleRecording()} aria-label="Ghi âm"><Mic size={16} /> Ghi âm</button>
          </div>
        ) : null}
        {plus === 'stickers' ? <div className={`${ui.plusMenu} ${ui.stickers}`} role="menu" aria-label="Chọn nhãn dán" style={{ display: 'flex', maxWidth: 'min(320px, calc(100% - 16px))' }}>{QUICK_STICKERS.map((id) => <button key={id} type="button" onClick={() => void sendSticker(id)}>{stickerGlyph(id)}</button>)}</div> : null}
        <div className={ui.composerRow}>
          <input ref={fileInput} type="file" multiple hidden onChange={(e) => void attach(e.target.files, fileInput.current)} />
          <input ref={imageInput} type="file" accept="image/*,video/*" multiple hidden onChange={(e) => void attach(e.target.files, imageInput.current)} />
          <button type="button" className={`${ui.icon} ${ui.iconMuted}`} onClick={() => setPlus(plus ? undefined : 'menu')} aria-label="Thêm" aria-expanded={Boolean(plus)}><Plus size={20} /></button>
          <textarea
            className={ui.cin}
            rows={1}
            value={draft}
            placeholder="Nhắn tin"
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
          <button type="button" className={`${ui.icon} ${ui.iconMuted}`} onClick={() => imageInput.current?.click()} aria-label="Gửi ảnh"><ImageIcon size={20} /></button>
          <button type="button" className={ui.send} onClick={() => void send()} disabled={busy || (!draft.trim() && files.length === 0)} aria-label="Gửi"><Send size={16} /></button>
        </div>
      </div>
    </section>
  );
}

const sizeLabel = (bytes: number) => (bytes >= 1_048_576 ? `${(bytes / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

/** Tệp (không phải ảnh/âm thanh/video) trong tin: biểu tượng, tên, loại và dung lượng; bấm mở bằng URL ký có hạn. */
function FileCard({ backend, id, name, size }: { backend: ConnectBackend; id: string; name: string; size: number }) {
  const ext = (name.split('.').pop() ?? '').slice(0, 4).toUpperCase();
  return (
    <button type="button" className={ui.fileCard} onClick={() => void backend.attachmentUrl(id).then((value) => window.open(value.url, '_blank', 'noopener,noreferrer')).catch(() => undefined)}>
      <span className={ui.fileIcon}><FileText size={18} /></span>
      <span className={ui.fileText}><b>{name}</b><span>{ext ? `${ext} · ` : ''}{sizeLabel(size)}</span></span>
    </button>
  );
}

function nameOfPeople(people: readonly ConnectPerson[] | undefined, id: string): string {
  return people?.find((p) => p.id === id)?.displayName ?? 'Nhân viên';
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
