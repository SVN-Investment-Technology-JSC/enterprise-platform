'use client';

// Gọi khách thật (call-slot phía nhân viên): đăng ký khi nạp component phía trình duyệt (xem ghi chú ở staff-inbox.tsx).
import './call/staff-calls';

import type { ChatListItem, ChatListSource } from '@enterprise-platform/feature-chat';
import type { ConnectLabel, ConnectStaffCapabilities, StaffConversation } from '@enterprise-platform/contracts-connect';
import { subscribeRealtime } from '@enterprise-platform/shared-ui';
import { ArrowLeft, Info, Link2, Phone, UserRoundPlus, Video } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentProps } from 'react';
import { useConnectCallHandler } from './call-slot';
import { createBackend, staffApi } from './connect-api';
import styles from './connect.module.css';
import { QuickInviteDialog } from './quick-invite';
import { ResendDialog } from './staff-contact';
import { StaffChatThread } from './staff-chat-thread';
import { customerLinkActions, StaffInfo } from './staff-info';
import { Avatar } from './ui-parts';
import ui from './ui.module.css';
import { isViewing } from './viewing';

/** Làm mới dự phòng khi socket không nối được (chỉ khi tab đang hiện). */
const FALLBACK_MS = 60_000;

export const CUSTOMER_TAG = 'Khách';
export const CUSTOMER_TAG_TITLE = 'Khách hàng ngoài công ty (SVN Connect)';

/** Dòng phụ của hội thoại khách trong danh sách chat: tin cuối ("Bạn: ..."), chưa có tin thì trạng thái lời mời. */
export function customerPreview(c: Pick<StaffConversation, 'lastMessage' | 'customer'>, meId: string): string {
  const last = c.lastMessage;
  if (last) {
    const text = last.isDeleted ? 'Tin đã thu hồi' : last.excerpt || (last.attachmentCount ? 'Tệp đính kèm' : '');
    return `${last.senderId === meId ? 'Bạn: ' : ''}${text}`;
  }
  if (c.customer?.pending) return 'Chưa mở link mời';
  return 'Khách đã vào, nhắn trước nhé';
}

export function toChatListItem(c: StaffConversation, meId: string): ChatListItem {
  return {
    id: c.id,
    title: c.title ?? CUSTOMER_TAG,
    preview: customerPreview(c, meId),
    lastMessageAt: c.lastMessageAt,
    createdAt: c.createdAt,
    pinnedAt: c.pinnedAt ?? null,
    unreadCount: c.unreadCount,
    muted: c.muted,
    tag: CUSTOMER_TAG,
    tagTitle: CUSTOMER_TAG_TITLE,
  };
}

/** Quyền Connect của người đang đăng nhập, nhớ trong phiên trang (mọi thành phần của danh sách chat dùng chung một lần gọi). */
let capsPromise: Promise<ConnectStaffCapabilities> | null = null;
export function loadCaps(force = false): Promise<ConnectStaffCapabilities> {
  if (!capsPromise || force) capsPromise = staffApi.capabilities().catch((error: unknown) => {
    capsPromise = null;
    throw error;
  });
  return capsPromise;
}

/** Chỉ cho kiểm thử. */
export function resetCapsForTest(): void {
  capsPromise = null;
}

/**
 * Tải hội thoại khách của mình cho danh sách chat. Tín hiệu `connect.staff.changed` (qua socket chung của trang) → tải lại sau một nhịp ngắn (gom nhiều tín hiệu);
 * dự phòng 60 giây khi tab đang hiện. Lỗi mạng: giữ danh sách cũ.
 */
export function ConnectChatListLoader({ onItems, version, meId }: { readonly onItems: (items: readonly ChatListItem[]) => void; readonly version: number; readonly meId: string }) {
  const seq = useRef(0);
  const load = useCallback(async () => {
    const mine = ++seq.current;
    try {
      const result = await staffApi.chatList();
      // Hội thoại đang mở trước mắt (khung đang hiện ở đâu đó trên trang) sắp được đánh dấu đã đọc: không bật số đỏ / không báo tin mới cho nó.
      if (mine === seq.current) onItems(result.items.map((c) => toChatListItem(isViewing(c.id) ? { ...c, unreadCount: 0 } : c, meId)));
    } catch {
      /* giữ danh sách cũ */
    }
  }, [meId, onItems]);
  useEffect(() => {
    void load();
  }, [load, version]);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = subscribeRealtime((event) => {
      if (event.event !== 'connect.staff.changed') return;
      if (timer) clearTimeout(timer);
      // Tín hiệu đi tới mọi nhân viên của công ty: lệch nhịp ngẫu nhiên để không cùng gọi API một lúc.
      timer = setTimeout(() => void load(), 400 + Math.floor(Math.random() * 900));
    });
    const poll = setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') void load();
    }, FALLBACK_MS);
    return () => {
      off();
      clearInterval(poll);
      if (timer) clearTimeout(timer);
    };
  }, [load]);
  return null;
}

/** Nút "Mời khách" (biểu tượng khách) trên thanh công cụ danh sách chat: mở hộp mời bằng SĐT. Chỉ hiện khi có quyền mời. */
export function ConnectInviteButton({ onOpen, onChanged, meName }: { readonly onOpen: (id: string) => void; readonly onChanged: () => void; readonly meName?: string }) {
  const [caps, setCaps] = useState<ConnectStaffCapabilities>();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    let live = true;
    void loadCaps().then((value) => live && setCaps(value)).catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  if (!caps?.enabled || !caps.canInvite) return null;
  return (
    <>
      <button
        type="button"
        aria-label="Mời khách"
        title="Mời khách (nhập SĐT)"
        onClick={() => setOpen(true)}
        style={{ width: 36, height: 36, display: 'inline-grid', placeItems: 'center', flex: 'none', border: 0, borderRadius: 8, background: 'transparent', color: 'var(--ept-neutral-600, #475569)', cursor: 'pointer', padding: 0 }}
      >
        <UserRoundPlus size={18} aria-hidden="true" />
      </button>
      {open ? <QuickInviteDialog caps={caps} meName={meName} onClose={() => setOpen(false)} onOpenConversation={onOpen} onInvited={onChanged} /> : null}
    </>
  );
}

/**
 * Khung trò chuyện với khách mở từ danh sách chat nội bộ: cùng bong bóng/ô soạn với chat nội bộ (StaffChatThread). Đầu khung gọn: quay lại, tên + nhãn "Khách",
 * trạng thái lời mời, gọi thoại/video, "Link mời" (khách chưa mở link), "Thông tin khách". Nút Thông tin mở cột "Thông tin khách" (cùng cột với màn Khách hàng:
 * Giao trao đổi, Chuyển phụ trách, Tạo nhóm, Gửi lại link / Cấp lại link vào, ghi chú...) dạng ngăn trượt đè lên khung chat, bấm ra ngoài hoặc Esc là đóng.
 * `onOpen` (khung chat nội bộ truyền vào) chuyển sang hội thoại khác, ví dụ nhóm vừa tạo; thiếu thì mở màn Khách hàng đúng hội thoại.
 */
export function ConnectChatListThread({ id, meId, meName, onBack, onChanged, onOpen }: {
  readonly id: string;
  readonly meId: string;
  readonly meName?: string;
  readonly onBack: () => void;
  readonly onChanged: () => void;
  readonly onOpen?: (id: string) => void;
}) {
  const backend = useMemo(() => createBackend('staff'), []);
  const call = useConnectCallHandler('staff');
  const [detail, setDetail] = useState<StaffConversation>();
  const [error, setError] = useState<string>();
  const [caps, setCaps] = useState<ConnectStaffCapabilities>();
  const [resend, setResend] = useState(false);
  const [info, setInfo] = useState(false);
  const [labels, setLabels] = useState<ConnectLabel[]>([]);
  const refresh = useCallback(() => {
    staffApi.conversation(id).then((value) => { setDetail(value); setError(undefined); }).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Không mở được hội thoại.'));
  }, [id]);
  useEffect(() => {
    setDetail(undefined);
    setInfo(false);
    refresh();
  }, [refresh]);
  useEffect(() => {
    void loadCaps().then(setCaps).catch(() => undefined);
  }, []);
  // Nhãn chỉ cần khi mở cột thông tin (người quản lý gắn nhãn ngay tại đó).
  useEffect(() => {
    if (!info || labels.length > 0) return;
    void staffApi.labels().then(setLabels).catch(() => undefined);
  }, [info, labels.length]);
  // Esc đóng cột thông tin trước (không đóng cả khung chat nổi): nghe ở `document` để chạy trước bộ nghe Esc của khung chat (ở `window`).
  useEffect(() => {
    if (!info) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      setInfo(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [info]);
  const changed = useCallback(() => {
    onChanged();
    refresh();
  }, [onChanged, refresh]);
  const openOther = useCallback((other: string) => {
    if (other === id) return;
    if (onOpen) onOpen(other);
    else if (typeof window !== 'undefined') window.location.assign(`/customers?conversation=${encodeURIComponent(other)}`);
  }, [id, onOpen]);

  const title = detail ? (detail.title ?? CUSTOMER_TAG) : '…';
  const customer = detail?.customer ?? null;
  const group = detail?.kind === 'group';
  const sub = !detail ? '' : group ? `Nhóm khách · ${detail.memberCount} thành viên` : customer?.pending ? 'Chưa mở link mời' : customer?.status === 'blocked' ? 'Đã chặn' : customer?.verification === 'guest' ? 'Chưa xác minh SĐT' : 'Khách hàng';
  const canResend = Boolean(detail && caps && caps.portalOrigin && customerLinkActions(detail, caps, customer?.canShare ?? false).resend);
  const header = (
    <div className={ui.topbar}>
      <button type="button" className={`${ui.icon} ${ui.iconMuted}`} aria-label="Quay lại danh sách" title="Quay lại" onClick={onBack}><ArrowLeft size={18} /></button>
      <Avatar seed={customer?.id ?? id} name={title} size={34} />
      <div className={ui.who}>
        <b>{title}</b>
        <span>{sub}</span>
      </div>
      <span className={`${ui.pill} ${ui.pActive} ${ui.hideTiny}`} title={CUSTOMER_TAG_TITLE}>{group ? 'Nhóm khách' : CUSTOMER_TAG}</span>
      {call && detail && customer && !customer.pending && !group ? (
        <>
          <button type="button" className={ui.icon} aria-label="Gọi thoại" title="Gọi thoại" onClick={() => void call({ side: 'staff', conversationId: id, mode: 'voice', peerName: title })}><Phone size={18} /></button>
          <button type="button" className={`${ui.icon} ${ui.hideTiny}`} aria-label="Gọi video" title="Gọi video" onClick={() => void call({ side: 'staff', conversationId: id, mode: 'video', peerName: title })}><Video size={18} /></button>
        </>
      ) : null}
      {canResend ? <button type="button" className={`${ui.icon} ${ui.hideTiny}`} aria-label="Link mời" title="Gửi lại link mời (link cũ hết hiệu lực)" onClick={() => setResend(true)}><Link2 size={18} /></button> : null}
      {detail && caps ? (
        <button type="button" className={`${ui.icon} ${info ? '' : ui.iconMuted}`} aria-label="Thông tin khách" title="Thông tin khách" aria-expanded={info} onClick={() => setInfo((value) => !value)}><Info size={18} /></button>
      ) : null}
    </div>
  );

  return (
    <section className={ui.root} aria-label={`Trò chuyện với ${title}`} style={{ display: 'flex', flexDirection: 'column', minWidth: 0, minHeight: 0, height: '100%', position: 'relative' }} data-connect-chat-list-thread={id}>
      {error && !detail ? (
        <>
          <div className={ui.topbar}>
            <button type="button" className={`${ui.icon} ${ui.iconMuted}`} aria-label="Quay lại danh sách" onClick={onBack}><ArrowLeft size={18} /></button>
          </div>
          <p className={ui.err} role="alert" style={{ padding: 16 }}>{error}</p>
        </>
      ) : (
        <div className={styles.vars} style={{ flex: 1, minHeight: 0, display: 'grid', gridTemplateRows: 'minmax(0, 1fr)', background: 'var(--bg)' }}>
          <StaffChatThread key={id} backend={backend} conversationId={id} meId={meId} title={title} header={header} onChanged={changed} />
        </div>
      )}
      {info && detail && caps ? (
        <>
          <button type="button" className={ui.slideScrim} aria-label="Đóng thông tin" tabIndex={-1} onClick={() => setInfo(false)} />
          <StaffInfo
            className={ui.slideInfo}
            conversation={detail}
            caps={caps}
            meId={meId}
            meName={meName}
            labels={labels}
            backend={backend}
            onChanged={changed}
            onOpen={(other) => { setInfo(false); openOther(other); }}
            onClose={() => setInfo(false)}
          />
        </>
      ) : null}
      {resend && customer && caps ? <ResendDialog customer={customer} caps={caps} meName={meName} onClose={() => { setResend(false); changed(); }} /> : null}
    </section>
  );
}

function SourceLoader({ onItems, version, me }: ComponentProps<ChatListSource['Loader']>) {
  return <ConnectChatListLoader onItems={onItems} version={version} meId={me.userId} />;
}

function SourceToolbar({ onOpen, onChanged, me }: ComponentProps<NonNullable<ChatListSource['Toolbar']>>) {
  return <ConnectInviteButton onOpen={onOpen} onChanged={onChanged} meName={me.name} />;
}

function SourceThread({ id, me, onBack, onChanged, onOpen }: ComponentProps<ChatListSource['Thread']>) {
  return <ConnectChatListThread id={id} meId={me.userId} meName={me.name} onBack={onBack} onChanged={onChanged} onOpen={onOpen} />;
}

/** Nguồn "khách của tôi" cho danh sách chat nội bộ (feature-chat `registerChatListSource`); một đối tượng cố định cho cả trang. */
export const CONNECT_CHAT_LIST_SOURCE: ChatListSource = { key: 'connect', Loader: SourceLoader, Toolbar: SourceToolbar, Thread: SourceThread };
