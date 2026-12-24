'use client';

// Gọi khách thật (call-slot phía nhân viên): đăng ký khi nạp component phía trình duyệt (xem ghi chú ở staff-inbox.tsx).
import './call/staff-calls';

import { isMutedNow, type ChatListActions, type ChatListItem, type ChatListSource } from '@enterprise-platform/feature-chat';
import type { ConnectLabel, ConnectStaffCapabilities, StaffConversation } from '@enterprise-platform/contracts-connect';
import { subscribeRealtime, toast } from '@enterprise-platform/shared-ui';
import { ArrowLeft, Bell, BellOff, Info, Link2, Phone, Plus, Presentation, Search, Star, UserRoundPlus, Video } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentProps } from 'react';
import { useConnectCallHandler } from './call-slot';
import { createBackend, createGroupApi, staffApi } from './connect-api';
import styles from './connect.module.css';
import { connectDisplayName, connectRealName, connectSystemPreview } from './display-name';
import { QuickInviteDialog } from './quick-invite';
import { GroupDialog, ResendDialog } from './staff-contact';
import { StaffChatThread } from './staff-chat-thread';
import { customerLinkActions, StaffInfo } from './staff-info';
import { StaffMeetingDialog } from './meetings/staff-meeting-dialog';
import { Avatar, Dialog } from './ui-parts';
import ui from './ui.module.css';
import { isViewing } from './viewing';

/** Làm mới dự phòng khi socket không nối được (chỉ khi tab đang hiện). */
const FALLBACK_MS = 60_000;

export const CUSTOMER_TAG = 'Khách';
export const CUSTOMER_TAG_TITLE = 'Khách hàng ngoài công ty (ERP Connect)';

/** Dòng phụ của hội thoại khách trong danh sách chat: tin cuối ("Bạn: ..."), chưa có tin thì trạng thái lời mời (1-1) hoặc để trống (nhóm). */
export function customerPreview(c: Pick<StaffConversation, 'lastMessage' | 'customer' | 'kind'>, meId: string): string {
  const last = c.lastMessage;
  // Tin hệ thống (giải tán nhóm, vào/rời nhóm...): câu máy chủ viết sẵn, không kèm "Bạn: ".
  if (last?.kind === 'system') return connectSystemPreview(last, 'Thông báo của nhóm');
  if (last) {
    const text = last.isDeleted ? 'Tin đã thu hồi' : last.excerpt || (last.attachmentCount ? 'Tệp đính kèm' : '');
    return `${last.senderId === meId ? 'Bạn: ' : ''}${text}`;
  }
  // Nhóm khách chưa có tin nào (hiếm: nhóm mới tạo thường đã có tin hệ thống): để trống thay vì câu của hội thoại 1-1.
  if (c.kind === 'group') return '';
  if (c.customer?.pending) return 'Chưa mở link mời';
  return 'Khách đã vào, nhắn trước nhé';
}

/**
 * Một hội thoại khách thành dòng của danh sách chat: tên hiện là tên gợi nhớ (nếu mình đặt) rồi mới tới tên khách; đủ trường để dòng và menu giống hội thoại
 * nội bộ (ghim, tắt thông báo có hạn, đánh dấu chưa đọc, nhắc tên, vai trò trong nhóm, nhóm đã giải tán). `canManageGroups`: được thêm khách 1-1 vào nhóm.
 */
export function toChatListItem(c: StaffConversation, meId: string, canManageGroups = false): ChatListItem {
  const group = c.kind === 'group';
  return {
    id: c.id,
    title: connectDisplayName(c, CUSTOMER_TAG),
    preview: customerPreview(c, meId),
    lastMessageAt: c.lastMessageAt,
    createdAt: c.createdAt,
    pinnedAt: c.pinnedAt ?? null,
    unreadCount: c.unreadCount,
    muted: c.muted,
    tag: CUSTOMER_TAG,
    tagTitle: CUSTOMER_TAG_TITLE,
    kind: group ? 'group' : 'direct',
    alias: group ? null : (c.alias ?? null),
    realTitle: connectRealName(c, CUSTOMER_TAG),
    mutedUntil: c.mutedUntil ?? null,
    markedUnread: Boolean(c.markedUnread),
    mentionCount: c.unreadMentionCount ?? 0,
    myRole: c.myRole,
    dissolved: Boolean(c.dissolvedAt),
    canAddToGroup: !group && canManageGroups && c.customer?.status === 'active',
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
      const caps = await loadCaps().catch(() => undefined);
      // Hội thoại đang mở trước mắt (khung đang hiện ở đâu đó trên trang) sắp được đánh dấu đã đọc: không bật số đỏ / không báo tin mới cho nó.
      if (mine === seq.current) onItems(result.items.map((c) => toChatListItem(isViewing(c.id) ? { ...c, unreadCount: 0, unreadMentionCount: 0 } : c, meId, Boolean(caps?.canManageGroups))));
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
  /** Hộp "Họp online với khách" (mẫu màn 14). */
  const [meeting, setMeeting] = useState(false);
  const [labels, setLabels] = useState<ConnectLabel[]>([]);
  // Tăng khi xoá lịch sử ở cột thông tin: dựng lại khung chat (dải tin trống, tải lại từ đầu).
  const [threadVersion, setThreadVersion] = useState(0);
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

  const title = detail ? connectDisplayName(detail, CUSTOMER_TAG) : '…';
  const realName = detail ? connectRealName(detail, CUSTOMER_TAG) : null;
  const customer = detail?.customer ?? null;
  const group = detail?.kind === 'group';
  const sub = !detail
    ? ''
    : group
      ? detail.dissolvedAt
        ? 'Nhóm khách · Đã giải tán'
        : `Nhóm khách · ${detail.memberCount} thành viên`
      : customer?.pending
        ? 'Chưa mở link mời'
        : customer?.status === 'blocked'
          ? 'Đã chặn'
          : customer?.verification === 'guest'
            ? 'Chưa xác minh SĐT'
            : 'Khách hàng';
  const canResend = Boolean(detail && caps && caps.portalOrigin && customerLinkActions(detail, caps, customer?.canShare ?? false).resend);
  const muted = detail ? isMutedNow({ muted: detail.muted, mutedUntil: detail.mutedUntil ?? null }) : false;
  const toggleMute = () => {
    if (!detail) return;
    void staffApi
      .updateConversation(id, { muted: !muted })
      .then(() => changed())
      .catch((cause: unknown) => {
        try {
          toast.error(cause instanceof Error && cause.message ? cause.message : 'Không đổi được cài đặt thông báo.');
        } catch {
          /* không có Toaster */
        }
      });
  };
  const header = (tools: { searching: boolean; toggleSearch: () => void; savedOpen?: boolean; toggleSaved?: () => void }) => (
    <div className={ui.topbar}>
      <button type="button" className={`${ui.icon} ${ui.iconMuted}`} aria-label="Quay lại danh sách" title="Quay lại" onClick={onBack}><ArrowLeft size={18} /></button>
      <Avatar seed={customer?.id ?? id} name={realName ?? title} size={34} />
      <div className={ui.who}>
        <b title={realName ? `${title} (${realName})` : title}>{title}</b>
        <span>{sub}</span>
      </div>
      <span className={`${ui.pill} ${ui.pActive} ${ui.hideTiny}`} title={CUSTOMER_TAG_TITLE}>{group ? 'Nhóm khách' : CUSTOMER_TAG}</span>
      {call && detail && ((customer && !customer.pending && !group) || (group && !detail.dissolvedAt)) ? (
        <>
          <button type="button" className={ui.icon} aria-label="Gọi thoại" title={group ? 'Gọi nhóm' : 'Gọi thoại'} onClick={() => void call({ side: 'staff', conversationId: id, mode: 'voice', peerName: title })}><Phone size={18} /></button>
          <button type="button" className={`${ui.icon} ${ui.hideTiny}`} aria-label="Gọi video" title="Gọi video" onClick={() => void call({ side: 'staff', conversationId: id, mode: 'video', peerName: title })}><Video size={18} /></button>
        </>
      ) : null}
      {detail && !detail.dissolvedAt && (group || (customer && !customer.pending)) ? <button type="button" className={`${ui.icon} ${ui.iconMuted} ${ui.hideTiny}`} aria-label="Họp online" title="Họp online với khách (họp ngay, lên lịch họp)" onClick={() => setMeeting(true)}><Presentation size={18} /></button> : null}
      {canResend ? <button type="button" className={`${ui.icon} ${ui.hideTiny}`} aria-label="Link mời" title="Gửi lại link mời (link cũ hết hiệu lực)" onClick={() => setResend(true)}><Link2 size={18} /></button> : null}
      <button type="button" className={`${ui.icon} ${tools.searching ? '' : ui.iconMuted}`} aria-label="Tìm tin nhắn" title="Tìm tin nhắn trong cuộc trò chuyện" aria-pressed={tools.searching} onClick={tools.toggleSearch}><Search size={18} /></button>
      {tools.toggleSaved ? <button type="button" className={`${ui.icon} ${tools.savedOpen ? '' : ui.iconMuted} ${ui.hideTiny}`} aria-label="Tin nhắn đã lưu" title="Tin nhắn đã lưu" aria-pressed={tools.savedOpen} onClick={tools.toggleSaved}><Star size={18} /></button> : null}
      {detail ? (
        <button type="button" className={`${ui.icon} ${ui.iconMuted} ${ui.hideTiny}`} aria-label={muted ? 'Bật thông báo cuộc này' : 'Tắt thông báo cuộc này'} title={muted ? 'Bật thông báo cuộc này' : 'Tắt thông báo cuộc này'} onClick={toggleMute}>
          {muted ? <BellOff size={18} /> : <Bell size={18} />}
        </button>
      ) : null}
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
          <StaffChatThread key={`${id}:${threadVersion}`} backend={backend} conversationId={id} meId={meId} meName={meName} title={title} header={header} onChanged={changed} onOpenMessage={onOpen ? (other) => openOther(other) : undefined} />
        </div>
      )}
      {meeting && detail ? <StaffMeetingDialog conversationId={id} customerName={title} meId={meId} onClose={() => setMeeting(false)} /> : null}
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
            onLeft={() => { setInfo(false); onChanged(); onBack(); }}
            onCleared={() => setThreadVersion((value) => value + 1)}
          />
        </>
      ) : null}
      {resend && customer && caps ? <ResendDialog customer={customer} caps={caps} meName={meName} onClose={() => { setResend(false); changed(); }} /> : null}
    </section>
  );
}

/**
 * "Thêm vào nhóm" (menu của một khách 1-1 trong danh sách chat): thêm khách vào một nhóm khách mình đang ở (chưa có khách này), hoặc tạo nhóm mới với khách.
 * Bấm ra ngoài hoặc Esc là đóng.
 */
function ConnectAddToGroup({ item, me, onOpen, onChanged, onClose }: ComponentProps<NonNullable<ChatListActions['AddToGroup']>>) {
  const [customer, setCustomer] = useState<{ id: string; displayName: string }>();
  const [groups, setGroups] = useState<StaffConversation[]>();
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    let live = true;
    Promise.all([staffApi.conversation(item.id), staffApi.chatList()])
      .then(([detail, list]) => {
        if (!live) return;
        const target = detail.customer;
        if (!target) {
          setError('Không tìm thấy khách của hội thoại này.');
          return;
        }
        setCustomer({ id: target.id, displayName: target.displayName || connectDisplayName(detail) });
        setGroups(list.items.filter((c) => c.kind === 'group' && !c.dissolvedAt && !c.people.some((p) => p.id === target.id)));
      })
      .catch((cause: unknown) => live && setError(cause instanceof Error ? cause.message : 'Không tải được danh sách nhóm.'));
    return () => {
      live = false;
    };
  }, [item.id]);
  const name = item.title;
  const pick = async (group: StaffConversation) => {
    if (!customer || busy) return;
    setBusy(group.id);
    setError(undefined);
    try {
      await staffApi.updateGroupMembers(group.id, { addCustomerIds: [customer.id] });
      try {
        toast.success(`Đã thêm ${name} vào nhóm ${group.title ?? ''}`.trim());
      } catch {
        /* không có Toaster */
      }
      onChanged();
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không thêm được vào nhóm.');
      setBusy(undefined);
    }
  };
  if (creating && customer) {
    return (
      <GroupDialog
        meId={me.userId}
        customers={[customer]}
        defaultTitle={`Nhóm ${customer.displayName}`.slice(0, 120)}
        onClose={onClose}
        onCreated={(groupId) => {
          onChanged();
          onOpen(groupId);
        }}
      />
    );
  }
  return (
    <Dialog label="Thêm vào nhóm" onClose={onClose}>
      <span className={ui.dialogSub} style={{ marginTop: -6 }}>Chọn nhóm khách để thêm {name}.</span>
      <button type="button" className={ui.pickRow} style={{ border: 0, background: 'none', textAlign: 'left' }} disabled={!customer} onClick={() => setCreating(true)}>
        <span className={ui.av} style={{ width: 34, height: 34, background: 'var(--bg)', color: 'var(--ink)' }} aria-hidden="true"><Plus size={16} /></span>
        <b style={{ fontWeight: 600 }}>Tạo nhóm mới với {name}</b>
      </button>
      <div className={ui.pick} role="list" aria-label="Nhóm">
        {!groups && !error ? <div className={ui.empty}>Đang tải…</div> : null}
        {groups?.map((g) => (
          <button key={g.id} type="button" role="listitem" className={ui.pickRow} style={{ border: 0, background: 'none', textAlign: 'left' }} disabled={busy !== undefined} onClick={() => void pick(g)}>
            <Avatar seed={g.id} name={g.title ?? 'Nhóm'} size={34} />
            <span style={{ display: 'grid', flex: 1 }}>
              <b style={{ fontWeight: 600 }}>{g.title ?? 'Nhóm'}</b>
              <span className={`${ui.small} ${ui.muted}`}>{busy === g.id ? 'Đang thêm…' : `${g.memberCount} thành viên`}</span>
            </span>
          </button>
        ))}
        {groups && groups.length === 0 ? <div className={ui.empty}>Không có nhóm khách nào để thêm (khách đã ở trong tất cả các nhóm của bạn).</div> : null}
      </div>
      {error ? <p className={ui.err} role="alert">{error}</p> : null}
    </Dialog>
  );
}

/**
 * Thao tác của nguồn khách trên một dòng của danh sách chat (menu như hội thoại nội bộ). Quyền thật kiểm ở API: thao tác không được phép trả lỗi và khung chat
 * báo lên.
 */
export const CONNECT_CHAT_LIST_ACTIONS: ChatListActions = {
  setPrefs: async (id, patch) => {
    await staffApi.updateConversation(id, patch);
  },
  markRead: async (id) => {
    await staffApi.markRead(id);
  },
  readAll: async () => {
    const result = await staffApi.readAll();
    return typeof result?.count === 'number' ? result.count : 0;
  },
  clearHistory: (id) => staffApi.clearHistory(id),
  remove: (id) => staffApi.deleteConversation(id),
  renameGroup: (id, title) => createGroupApi('staff').rename(id, title),
  leave: (id) => staffApi.leave(id),
  dissolve: (id) => staffApi.dissolve(id),
  AddToGroup: ConnectAddToGroup,
};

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
export const CONNECT_CHAT_LIST_SOURCE: ChatListSource = { key: 'connect', Loader: SourceLoader, Toolbar: SourceToolbar, Thread: SourceThread, actions: CONNECT_CHAT_LIST_ACTIONS };
