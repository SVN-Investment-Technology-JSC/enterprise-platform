'use client';

import { CHAT_EDIT_WINDOW_MINUTES, type ChatAttachmentView, type ChatPerson, type ChatReaction, type ChatReplyAttachment } from '@enterprise-platform/contracts-chat';
import type { ConnectMessagePage, ConnectMessageView } from '@enterprise-platform/contracts-connect';
import { Composer, deliveryStatus, flashMessage, MessageBubble, type ComposerSubmit } from '@enterprise-platform/feature-chat';
import { ArrowLeft } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { ConnectBackend } from './connect-api';
import { Attachment } from './attachment';
import styles from './connect.module.css';
import { SharedPanel } from './shared-panel';
import { useConnectRealtime } from './connect-realtime';
import { ConnectCallCard } from './call/connect-call-card';
import { Avatar } from './ui-parts';
import { retainViewing } from './viewing';

const REFRESH_FALLBACK_MS = 20_000;
const noop = () => undefined;

interface Props {
  readonly backend: ConnectBackend;
  readonly conversationId: string;
  readonly meId: string;
  readonly title: string;
  readonly onBack?: () => void;
  readonly headerExtra?: ReactNode;
  /** Đầu khung chat do màn "Khách hàng" dựng (tên, phụ trách, trạng thái, Nhận/Xong, gọi, thông tin); có thì thay cho đầu mặc định. */
  readonly header?: ReactNode;
  readonly onChanged?: () => void;
}

/**
 * Khung hội thoại khách cho NHÂN VIÊN, dựng bằng `MessageBubble` và `Composer` của chat nội bộ (feature-chat) qua bộ chuyển `ConnectBackend`:
 * cùng bong bóng, trả lời, cảm xúc, sửa/thu hồi, ghim, tệp, nhãn dán/emoji như chat nội bộ. Khung chat nội bộ không bị đổi: chỉ dùng lại hai thành phần đó.
 * Cổng KHÁCH vẫn dùng `ConnectThread` (khách không có phiên nhân viên nên không dùng được danh bạ/avatar của chat nội bộ).
 */
export function StaffChatThread({ backend, conversationId, meId, title, onBack, headerExtra, header, onChanged }: Props) {
  const [data, setData] = useState<ConnectMessagePage>();
  const [older, setOlder] = useState<ConnectMessageView[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [replyTo, setReplyTo] = useState<ConnectMessageView | null>(null);
  /** Ảnh/tệp cụ thể của `replyTo` đang được trả lời (một ảnh trong album); null là cả tin. */
  const [replyAttachment, setReplyAttachment] = useState<string | null>(null);
  const [editing, setEditing] = useState<ConnectMessageView | null>(null);
  const [error, setError] = useState<string>();
  const [infoOpen, setInfoOpen] = useState(false);
  const bottom = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLElement>(null);
  // Tin cuối đã "đánh dấu đã đọc": chỉ gọi lại khi có tin mới hoặc đổi hội thoại (tải lại do sự kiện realtime không tự gọi lại, tránh vòng lặp).
  const markedRead = useRef('');
  // Tin cuối đã tải, chờ đánh dấu đã đọc khi người dùng THẬT SỰ nhìn thấy khung.
  const latest = useRef('');
  // Khung đang hiện trên màn hình (không nằm trong khung chat nổi đã đóng, tab đang ẩn...). Không có IntersectionObserver (máy cũ, kiểm thử) thì coi như đang hiện.
  const shown = useRef(typeof IntersectionObserver === 'undefined');
  const stale = useRef(false);
  const changedRef = useRef(onChanged);
  changedRef.current = onChanged;

  /**
   * Đánh dấu đã đọc chỉ khi khung đang hiện VÀ cửa sổ đang hiện (như chat nội bộ). Trước đây khung giữ trong khung chat nổi đã đóng (hoặc trang ở tab nền) vẫn tự
   * đánh dấu đã đọc mỗi khi khách nhắn: số đỏ trên biểu tượng chat không bao giờ hiện và không có thông báo tin khách.
   */
  const markIfSeen = useCallback(() => {
    const lastId = latest.current;
    if (!lastId || markedRead.current === lastId) return;
    if (!shown.current || (typeof document !== 'undefined' && document.visibilityState !== 'visible')) return;
    markedRead.current = lastId;
    void backend.markRead(conversationId).then(() => changedRef.current?.()).catch(() => { markedRead.current = ''; });
  }, [backend, conversationId]);

  const load = useCallback(async () => {
    try {
      const page = await backend.page(conversationId);
      setData(page);
      setHasMore(page.hasMore);
      setError(undefined);
      latest.current = `${conversationId}:${page.messages[page.messages.length - 1]?.id ?? ''}`;
      markIfSeen();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không tải được hội thoại.');
    }
  }, [backend, conversationId, markIfSeen]);
  const loadRef = useRef(load);
  loadRef.current = load;

  // Khung hiện ra (mở lại khung chat nổi, chuyển tab về) hoặc cửa sổ hiện lại: đánh dấu đã đọc phần tin đã tải; giữ chỗ "đang xem" để danh sách Tin nhắn không báo trùng.
  useEffect(() => {
    let release: (() => void) | undefined;
    const sync = () => {
      const visible = shown.current && (typeof document === 'undefined' || document.visibilityState === 'visible');
      if (visible && !release) release = retainViewing(conversationId);
      if (!visible && release) {
        release();
        release = undefined;
      }
      // Có tín hiệu tin mới trong lúc khung bị ẩn: tải lại khi hiện ra.
      if (visible && stale.current) {
        stale.current = false;
        void loadRef.current();
      }
      markIfSeen();
    };
    const node = root.current;
    let observer: IntersectionObserver | undefined;
    if (node && typeof IntersectionObserver !== 'undefined') {
      observer = new IntersectionObserver((entries) => {
        shown.current = entries.some((entry) => entry.isIntersecting);
        sync();
      });
      observer.observe(node);
    }
    sync();
    document.addEventListener('visibilitychange', sync);
    return () => {
      observer?.disconnect();
      document.removeEventListener('visibilitychange', sync);
      release?.();
    };
  }, [conversationId, markIfSeen]);

  useEffect(() => {
    setData(undefined);
    setOlder([]);
    setReplyTo(null);
    setReplyAttachment(null);
    setEditing(null);
    void load();
  }, [load]);
  // Khung đang ẩn (khung chat nổi đã đóng): không tải theo từng tín hiệu, chỉ ghi nhớ để tải khi hiện lại.
  useConnectRealtime(backend.kind, () => {
    if (shown.current) void load();
    else stale.current = true;
  }, REFRESH_FALLBACK_MS);
  useEffect(() => {
    bottom.current?.scrollIntoView?.({ block: 'end' });
  }, [data?.messages.length]);

  const people = useMemo<ChatPerson[]>(() => (data?.people ?? []).map((p) => ({ id: p.id, fullName: p.displayName, email: '', avatarVersion: null })), [data]);
  const byId = useMemo(() => new Map(people.map((p) => [p.id, p])), [people]);
  const nameOf = useCallback((id: string) => (id === meId ? 'Bạn' : (byId.get(id)?.fullName ?? 'Người dùng')), [byId, meId]);
  const messages = [...older, ...(data?.messages ?? [])];
  const pinned = new Set((data?.pins ?? []).map((p) => p.message.id));
  const isGroup = data?.conversation.kind === 'group';
  // Khách không có trong danh bạ nhân viên: ảnh là chữ viết tắt theo tên khách (nhân viên vẫn dùng ảnh đại diện ERP).
  const customerIds = useMemo(() => new Set((data?.people ?? []).filter((p) => p.type === 'customer').map((p) => p.id)), [data]);

  const guard = useCallback(async (work: () => Promise<unknown>) => {
    setError(undefined);
    try {
      await work();
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Thao tác không thành công.');
    }
  }, [load]);

  /** Trả lời một tin; `attachmentId` là ảnh/tệp cụ thể (một ảnh trong album). */
  const startReply = (message: ConnectMessageView, attachmentId?: string | null) => {
    setEditing(null);
    setReplyTo(message);
    setReplyAttachment(attachmentId ?? null);
  };
  /** Ảnh thu nhỏ trong trích dẫn và khung "Đang trả lời": đường lấy tệp của Connect (kiểm người xem ở trong hội thoại). */
  const thumbUrl = useCallback(async (attachment: ChatReplyAttachment) => (await backend.attachmentUrl(attachment.id)).url, [backend]);
  const submit = async (value: ComposerSubmit) => {
    await backend.send(conversationId, {
      body: value.body,
      attachmentIds: value.attachments.map((a) => a.id),
      replyToId: value.replyTo?.id ?? null,
      ...(value.replyTo && value.replyAttachmentId ? { replyToAttachmentId: value.replyAttachmentId } : {}),
      clientId: crypto.randomUUID(),
    });
    setReplyTo(null);
    setReplyAttachment(null);
    await load();
  };
  const upload = async (file: File): Promise<ChatAttachmentView> => {
    const id = await backend.upload(conversationId, file);
    return { id, fileName: file.name, contentType: file.type || 'application/octet-stream', sizeBytes: file.size, isImage: file.type.startsWith('image/') };
  };
  const loadOlder = async () => {
    const first = messages[0];
    if (!first) return;
    try {
      const page = await backend.page(conversationId, first.id);
      setOlder((current) => [...page.messages, ...current]);
      setHasMore(page.hasMore);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không tải được tin cũ.');
    }
  };

  return (
    <section ref={root} className={styles.thread} aria-label={`Hội thoại ${title}`} data-connect-thread="staff-bubble">
      {header ?? (
        <header className={styles.head}>
          {onBack ? <button type="button" className={`${styles.iconBtn} ${styles.back}`} onClick={onBack} aria-label="Quay lại danh sách"><ArrowLeft size={18} /></button> : null}
          <div className={styles.headTitle}>{title}</div>
          <button type="button" className={styles.btn} aria-expanded={infoOpen} onClick={() => setInfoOpen((v) => !v)}>Tệp</button>
          {headerExtra}
        </header>
      )}
      {infoOpen && !header ? <SharedPanel backend={backend} conversationId={conversationId} /> : null}
      <div className={styles.messages} role="log" aria-live="polite">
        {hasMore ? <button type="button" className={styles.btn} onClick={() => void loadOlder()}>Tải tin cũ hơn</button> : null}
        {!data && !error ? <div className={styles.empty}>Đang tải…</div> : null}
        {data && messages.length === 0 ? <div className={styles.empty}>Chưa có tin nhắn</div> : null}
        {messages.map((m, index) => {
          if (m.kind === 'system') return null;
          // Thẻ cuộc gọi với khách (nhỡ / thời lượng / gọi lại): không có thao tác tin (sửa, thu hồi, cảm xúc, ghim).
          if (m.kind === 'call') {
            return (
              <div key={m.id} style={{ display: 'flex', justifyContent: m.senderId === meId ? 'flex-end' : 'flex-start', padding: '2px 0' }}>
                <ConnectCallCard message={m} side="staff" />
              </div>
            );
          }
          const mine = m.senderId === meId;
          const prev = messages[index - 1];
          const next = messages[index + 1];
          const lastMine = mine && !messages.slice(index + 1).some((x) => x.senderId === meId);
          return (
            <MessageBubble
              key={m.id}
              message={m}
              me={meId}
              mine={mine}
              first={!prev || prev.senderId !== m.senderId}
              last={!next || next.senderId !== m.senderId}
              showSender={!mine && (isGroup || backend.kind === 'staff')}
              nameOf={(id) => (id === m.senderId && m.senderName ? m.senderName : nameOf(id))}
              status={lastMine ? deliveryStatus(m, data?.members ?? [], meId) : undefined}
              pinned={pinned.has(m.id)}
              onReply={(message, attachmentId) => startReply(message as ConnectMessageView, attachmentId)}
              onEdit={(message) => {
                setReplyTo(null);
                setReplyAttachment(null);
                setEditing(message as ConnectMessageView);
              }}
              onJump={(id, attachmentId) => {
                if (!flashMessage(root.current, id, attachmentId)) setError('Tin gốc chưa có trên màn hình: bấm "Tải tin cũ hơn" rồi thử lại.');
              }}
              replyThumbUrl={thumbUrl}
              replyPerAttachment
              onRecall={(message) => void guard(() => backend.recall(message.id))}
              onReact={(message, reaction: ChatReaction | null) => void guard(() => backend.react(message.id, reaction))}
              onPin={(message, pin) => void guard(() => backend.pin(message.id, pin))}
              onCopy={(message) => void navigator.clipboard?.writeText(message.body)}
              onDownloadAttachment={async (attachment) => {
                const { url } = await backend.attachmentUrl(attachment.id);
                window.open(url, '_blank', 'noopener,noreferrer');
              }}
              editWindowMinutes={CHAT_EDIT_WINDOW_MINUTES}
              renderAvatar={(id) => (customerIds.has(id) ? <Avatar seed={id} name={nameOf(id)} size={30} /> : undefined)}
              renderAttachments={(message, pending) => {
                const album = message.attachments.filter((a) => a.isImage).length > 1;
                return (
                  <div className={styles.attach}>
                    {message.attachments.map((a) => (
                      <Attachment
                        key={a.id}
                        backend={backend}
                        id={a.id}
                        name={a.fileName}
                        isImage={a.isImage}
                        contentType={a.contentType}
                        inAlbum={album}
                        {...(pending ? {} : { onReply: () => startReply(message as ConnectMessageView, a.id) })}
                      />
                    ))}
                  </div>
                );
              }}
            />
          );
        })}
        <div ref={bottom} />
      </div>
      {error ? <div className={styles.err} role="alert">{error}</div> : null}
      <Composer
        conversationId={conversationId}
        me={meId}
        people={people}
        nameOf={nameOf}
        allowMentionAll={false}
        replyTo={replyTo}
        replyAttachmentId={replyAttachment}
        replyThumbUrl={thumbUrl}
        editing={editing}
        onCancelContext={() => {
          setReplyTo(null);
          setReplyAttachment(null);
          setEditing(null);
        }}
        onSubmit={submit}
        onSaveEdit={async (message, body) => {
          await backend.edit(message.id, body);
          setEditing(null);
          await load();
        }}
        onTyping={noop}
        onSendSticker={async (stickerId, reply, attachmentId) => {
          await backend.send(conversationId, {
            body: '',
            sticker: stickerId,
            replyToId: reply?.id ?? null,
            ...(reply && attachmentId ? { replyToAttachmentId: attachmentId } : {}),
            clientId: crypto.randomUUID(),
          });
          setReplyTo(null);
          setReplyAttachment(null);
          await load();
        }}
        onSendLocation={async (location) => {
          await backend.send(conversationId, { body: '', location: { lat: location.lat, lng: location.lng, accuracy: location.accuracy ?? null, label: location.label ?? null }, clientId: crypto.randomUUID() });
          await load();
        }}
        allowLiveLocation={false}
        uploadFile={upload}
        placeholder="Nhập tin nhắn"
        ariaLabel="Nhập tin nhắn"
      />
    </section>
  );
}
