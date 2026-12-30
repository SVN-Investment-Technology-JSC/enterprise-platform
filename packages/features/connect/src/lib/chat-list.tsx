'use client';

// Gọi khách thật (call-slot phía nhân viên): đăng ký khi nạp component phía trình duyệt (không đặt ở index.ts: index được trang máy chủ nạp).
import './call/staff-calls';

import { chatBackButtonClass, ConversationAvatar, ConversationMenu, isMutedNow, openChat, useChatInfoNarrow, type ChatListActions, type ChatListAlert, type ChatListItem, type ChatListSearch, type ChatListSource, type MenuItemSpec } from '@enterprise-platform/feature-chat';
import type { ChatPinnedMessageView } from '@enterprise-platform/contracts-chat';
import { CONNECT_CUSTOMER_SIGNAL_EVENT, CONNECT_GROUP_ADD_REQUEST_CODE, inboxState, parsePartnerItemId, partnerItemId, type ConnectInboxCounts, type ConnectSignal, type ConnectLabel, type ConnectStaffCapabilities, type PartnerConversation, type StaffConversation } from '@enterprise-platform/contracts-connect';
import { getRealtimeStatus, subscribeRealtime, subscribeRealtimeStatus, toast } from '@enterprise-platform/shared-ui';
import { ArrowLeft, Bell, BellOff, Check, Info, Link2, MoreHorizontal, Phone, Plus, Presentation, RotateCcw, Search, Star, UserRoundPlus, Video } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { useConnectCallHandler } from './call-slot';
import { createBackend, createGroupApi, staffApi } from './connect-api';
import styles from './connect.module.css';
import { connectDisplayName, connectRealName, connectSystemPreview } from './display-name';
import { partnerApi, partnerJson } from './partner-api';
import { partnerConversationTitle, PartnerChatThread, PartnerJoinDialog, partnerJoinTarget } from './partner-chat';
import { PartnerMergeDialog } from './partner-merge';
import { CrmDashboardDialog } from './crm-dashboard';
import { staffCrmApi, type ConnectCrmCapabilities } from './crm-api';
import { inboxQuery, setCustomerFilter, useCustomerFilter, visibleCustomerFilters } from './customer-filter';
import { onCustomerFocus, openCustomerChat, requestCustomerFocus, takeCustomerFocus } from './customer-chat-link';
import { ConnectIcon } from './connect-icon';
import { PresenceBadge, presenceOf, presenceText, useConnectPresence, useInView } from './connect-presence';
import { applyCustomerListBumps, bumpCustomerListItem, onCustomerListBump, type CustomerListBump } from './list-bump';
import { ConnectLogsDialog } from './moderation';
import { PromotionComposerDialog } from './promotions';
import { QuickInviteDialog } from './quick-invite';
import { QuickRepliesManager } from './quick-replies';
import { messageActionsApi } from './message-actions-api';
import { SavedMessagesList } from './saved-messages';
import { connectSearchProvider } from './message-search';
import { HEADER_MORE_LABEL, useHeaderMenu, useTightFrame } from './header-more';
import { GroupDialog, ResendDialog, SettingsDialog } from './staff-contact';
import { StaffChatThread, type StaffThreadControl } from './staff-chat-thread';
import { customerLinkActions, StaffInfo, type CommonGroup } from './staff-info';
import { PeerAvatar, useGroupAvatar } from './customer-avatars';
import { StaffMeetingDialog } from './meetings/staff-meeting-dialog';
import { Avatar, Dialog } from './ui-parts';
import ui from './ui.module.css';
import { isViewing } from './viewing';
import { applyStaffSignal, signalAffectsCounts } from './staff-signal';
import { WorkHub } from './work/work-hub';
import { useWorkCapabilities } from './work/work-state';

/** Làm mới dự phòng khi socket không nối được (chỉ khi tab đang hiện). */
const FALLBACK_MS = 60_000;
/** Socket đang sống: làm mới dự phòng thưa hơn nhiều (tín hiệu realtime đã đủ). */
const CONNECTED_FALLBACK_MS = 5 * 60_000;
/** Gom các tín hiệu cần tải lại trong khoảng này thành một lần gọi API. */
export const RELOAD_BATCH_MS = 1_200;

/** Nhớ cột "Thông tin khách" đang mở hay đóng (qua đổi cuộc, tải lại trang) như chat nội bộ; khoá riêng của Connect. */
export const CONNECT_INFO_STORAGE_KEY = 'ep-connect:info-panel';

function readInfoOpen(): boolean {
  try {
    return typeof window !== 'undefined' && window.localStorage.getItem(CONNECT_INFO_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function writeInfoOpen(open: boolean): void {
  try {
    window.localStorage.setItem(CONNECT_INFO_STORAGE_KEY, open ? '1' : '0');
  } catch {
    // Trình duyệt chặn lưu trữ: chỉ không nhớ được trạng thái.
  }
}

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
    avatarVersion: group ? (c.avatarVersion ?? null) : null,
    avatarSeed: group ? null : (c.customer?.id ?? null),
  };
}

/** Dòng phụ của hội thoại mình là KHÁCH ở doanh nghiệp khác: tin cuối ("Bạn: ..." khi là tin của mình), chưa có tin thì trống. */
export function partnerPreview(c: Pick<PartnerConversation, 'lastMessage' | 'customerId'>): string {
  const last = c.lastMessage;
  if (!last) return '';
  if (last.kind === 'system') return connectSystemPreview(last, 'Thông báo của nhóm');
  const text = last.isDeleted ? 'Tin đã thu hồi' : last.excerpt || (last.attachmentCount ? 'Tệp đính kèm' : '');
  return `${last.senderId === c.customerId ? 'Bạn: ' : ''}${text}`;
}

/**
 * Hội thoại mình là KHÁCH ở doanh nghiệp khác (tài khoản ERP) thành dòng của tab Khách hàng: lẫn với khách khác, chỉ tên (cùng nhãn như mọi dòng của tab, không nhãn riêng).
 * Mã dòng `p~<mã-dn>~<id>` để không trùng hội thoại khách của công ty mình; không có "Thêm vào nhóm" (nhóm do phía doanh nghiệp đó quản lý).
 */
export function partnerChatListItem(c: PartnerConversation): ChatListItem {
  const group = c.kind === 'group';
  const title = partnerConversationTitle(c, c.tenantName);
  const real = group ? null : c.alias ? partnerConversationTitle({ ...c, alias: null }, c.tenantName) : null;
  return {
    id: partnerItemId(c.tenantCode, c.id),
    title,
    preview: partnerPreview(c),
    lastMessageAt: c.lastMessageAt,
    createdAt: c.createdAt,
    pinnedAt: c.pinnedAt ?? null,
    unreadCount: c.unreadCount,
    muted: c.muted,
    tag: CUSTOMER_TAG,
    tagTitle: CUSTOMER_TAG_TITLE,
    kind: group ? 'group' : 'direct',
    alias: group ? null : (c.alias ?? null),
    realTitle: real,
    mutedUntil: c.mutedUntil ?? null,
    markedUnread: Boolean(c.markedUnread),
    mentionCount: c.unreadMentionCount ?? 0,
    myRole: c.myRole,
    dissolved: Boolean(c.dissolvedAt),
    canAddToGroup: false,
    avatarVersion: null,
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
 * Tải hội thoại khách của mình cho danh sách chat (chấm đỏ, báo tin mới) và, khi bộ lọc của tab Khách hàng khác "Của tôi", danh sách theo bộ lọc (Chờ nhận / Tất cả /
 * Đã xong, như trang Khách hàng cũ) qua `onView`. Tín hiệu `connect.staff.changed` (qua socket chung của trang) → tải lại sau một nhịp ngắn (gom nhiều tín hiệu);
 * dự phòng 60 giây khi tab đang hiện. Lỗi mạng: giữ danh sách cũ.
 */
export function ConnectChatListLoader({ onItems, onView, onNotice, version, meId }: {
  readonly onItems: (items: readonly ChatListItem[]) => void;
  readonly onView?: (items: readonly ChatListItem[] | null) => void;
  /** Báo tin không làm tăng số "Của tôi" (máy chủ đánh dấu `alert`): tin ở "Chờ nhận" mình nhận bằng Hộp thư chung, cuộc gọi nhỡ của khách. */
  readonly onNotice?: (notice: ChatListAlert) => void;
  readonly version: number;
  readonly meId: string;
}) {
  const seq = useRef(0);
  const noticeRef = useRef(onNotice);
  noticeRef.current = onNotice;
  const filter = useCustomerFilter();
  /** Danh sách gần nhất của từng phía: tín hiệu của một phía chỉ tải lại phía đó (tín hiệu khách của công ty mình tới rất dày, không kéo theo các doanh nghiệp khác). */
  const last = useRef<{ staff: { items: readonly StaffConversation[]; view: readonly StaffConversation[] | null | undefined } | null; partner: readonly PartnerConversation[] | null }>({ staff: null, partner: null });
  /** Dòng vừa gửi/vừa có tin, đẩy lên đầu ngay (`bumpCustomerListItem`), giữ tới lần tải lại BẮT ĐẦU sau lúc đẩy (`created`). */
  const bumps = useRef(new Map<string, CustomerListBump & { readonly created: number }>());
  const capsRef = useRef<ConnectStaffCapabilities | undefined>(undefined);
  /** Dựng lại danh sách từ dữ liệu đã tải + các lần đẩy (không gọi API). */
  const emit = useCallback(() => {
    const caps = capsRef.current;
    const item = (c: StaffConversation, canManageGroups: boolean) => toChatListItem(isViewing(c.id) ? { ...c, unreadCount: 0, unreadMentionCount: 0 } : c, meId, canManageGroups);
    const staffNow = last.current.staff ?? { items: [], view: null };
    const partnerItems = (last.current.partner ?? []).map((c) => {
      const row = partnerChatListItem(c);
      return isViewing(row.id) ? { ...row, unreadCount: 0, mentionCount: 0 } : row;
    });
    const bumped = (rows: readonly ChatListItem[]) => applyCustomerListBumps(rows, bumps.current);
    // Hội thoại đang mở trước mắt (khung đang hiện ở đâu đó trên trang) sắp được đánh dấu đã đọc: không bật số đỏ / không báo tin mới cho nó.
    onItems(bumped([...staffNow.items.map((c) => item(c, Boolean(caps?.canManageGroups))), ...partnerItems]));
    if (filter !== 'mine' && staffNow.view !== undefined) onView?.(staffNow.view ? bumped([...staffNow.view.map((c) => item(c, Boolean(caps?.canManageGroups))), ...(filter === 'all' ? partnerItems : [])]) : null);
    else if (filter === 'mine') onView?.(null);
  }, [filter, meId, onItems, onView]);
  const load = useCallback(async (scope: 'all' | 'staff' | 'partner' = 'all') => {
    const mine = ++seq.current;
    const started = Date.now();
    try {
      const caps = await loadCaps().catch(() => undefined);
      capsRef.current = caps;
      const staffSide = Boolean(caps?.canChat);
      // Hội thoại mình là KHÁCH ở doanh nghiệp khác (tài khoản ERP): lẫn trong danh sách "Của tôi" và "Tất cả"; lỗi thì như chưa có.
      const loadStaff = scope !== 'partner' || !last.current.staff;
      const loadPartner = scope !== 'staff' || last.current.partner === null;
      const [result, view, partner] = await Promise.all([
        !loadStaff ? Promise.resolve(null) : staffSide ? staffApi.chatList() : Promise.resolve({ items: [] as StaffConversation[], unreadTotal: 0 }),
        !loadStaff ? Promise.resolve(null) : !staffSide || filter === 'mine' ? Promise.resolve(null) : staffApi.inbox(inboxQuery(filter)).catch(() => undefined),
        !loadPartner ? Promise.resolve(null) : caps?.enabled ? partnerApi.conversations().catch(() => null) : Promise.resolve(null),
      ]);
      if (mine !== seq.current) return;
      if (result) last.current.staff = { items: result.items, view: view === undefined ? undefined : (view?.items ?? null) };
      if (loadPartner) last.current.partner = partner?.items ?? [];
      // Máy chủ đã có dữ liệu sau lúc đẩy: bỏ lần đẩy của phía vừa tải (phía kia giữ tới lần tải của nó).
      for (const [id, bump] of bumps.current) {
        const partnerRow = parsePartnerItemId(id) !== null;
        if (bump.created <= started && (partnerRow ? loadPartner : loadStaff)) bumps.current.delete(id);
      }
      emit();
    } catch {
      /* giữ danh sách cũ */
    }
  }, [emit, filter]);
  useEffect(() => {
    void load('all');
  }, [load, version]);
  // Mình vừa gửi (khung chat báo) hoặc vừa có tin tới (tín hiệu realtime): đẩy dòng lên đầu ngay, như danh sách chat nội bộ.
  useEffect(() => onCustomerListBump((bump) => {
    bumps.current.set(bump.id, { ...bump, created: Date.now() });
    emit();
  }), [emit]);

  /** Tải hội thoại được báo (API có kiểm quyền) để báo bằng tên khách/nhóm và dòng tin cuối. Lỗi: bỏ qua (thông báo đẩy vẫn có). */
  const announceAlert = useCallback((id: string, kind: 'message' | 'call', messageId: string | null) => {
    if (!noticeRef.current) return;
    void staffApi
      .conversation(id)
      .then((conversation) => {
        const item = toChatListItem(conversation, meId);
        noticeRef.current?.(kind === 'call' ? { item, id: `${id}:call:${messageId ?? item.lastMessageAt ?? ''}`, title: `Cuộc gọi nhỡ · ${item.title}` } : { item, id: `${id}:${messageId ?? item.lastMessageAt ?? ''}` });
      })
      .catch(() => undefined);
  }, [meId]);

  useEffect(() => {
    const timers: Partial<Record<'staff' | 'partner', ReturnType<typeof setTimeout>>> = {};
    /** Gom mọi tín hiệu trong một nhịp ({@link RELOAD_BATCH_MS}) thành MỘT lần tải mỗi phía; tín hiệu tới thêm trong nhịp không dời lịch. */
    const schedule = (scope: 'staff' | 'partner') => {
      if (timers[scope]) return;
      timers[scope] = setTimeout(() => {
        timers[scope] = undefined;
        void load(scope);
      }, RELOAD_BATCH_MS + Math.floor(Math.random() * 400));
    };
    const off = subscribeRealtime((event) => {
      // `connect.customer.changed`: tín hiệu phía khách của doanh nghiệp khác (socket chung đã vào phòng khách của mình ở đó).
      const scope = event.event === 'connect.staff.changed' ? 'staff' : event.event === CONNECT_CUSTOMER_SIGNAL_EVENT ? 'partner' : null;
      if (!scope) return;
      const signal = (event as { data?: Partial<ConnectSignal> }).data;
      if (scope === 'partner') {
        // Có tin mới ở một cuộc đang có trong danh sách: dòng đó lên đầu ngay, dòng phụ thật tới cùng lần tải lại.
        const row = signal?.change === 'message' && typeof signal.conversationId === 'string' ? last.current.partner?.find((c) => c.id === signal.conversationId) : undefined;
        if (row) bumpCustomerListItem(partnerItemId(row.tenantCode, row.id));
        schedule('partner');
        return;
      }
      // Máy chủ báo mình ĐƯỢC BÁO tin này (cùng luật thông báo đẩy). Tin ở dòng "Của tôi" đã được báo khi số chưa đọc tăng; còn lại (hội thoại ở "Chờ nhận", cuộc gọi
      // nhỡ: thẻ cuộc gọi không tính chưa đọc) thì báo ở đây, kể cả khi đang ở tab "Nội bộ" hay trang khác của ERP.
      if (signal?.alert && typeof signal.conversationId === 'string' && signal.conversationId) {
        const id = signal.conversationId.toLowerCase();
        const mine = last.current.staff?.items.some((c) => c.id.toLowerCase() === id) === true;
        if (signal.alert === 'call' || !mine) announceAlert(id, signal.alert, signal.messageId ?? null);
      }
      // Phía công ty mình: tín hiệu kèm mã (chỉ người thấy được hội thoại nhận) và đủ dữ liệu thì sửa dòng tại chỗ, không gọi API.
      const staff = last.current.staff;
      if (!staff) {
        schedule('staff');
        return;
      }
      const items = applyStaffSignal(staff.items, signal, meId, isViewing);
      const view = staff.view ? applyStaffSignal(staff.view, signal, meId, isViewing) : null;
      if (items.changed || view?.changed) {
        last.current.staff = { items: items.items, view: view ? view.items : staff.view };
        // Dữ liệu tin cuối từ máy chủ mới hơn lần đẩy tạm (vd. "Bạn: …" lúc mình gửi): bỏ lần đẩy để dòng phụ không bị đè.
        if (signal?.change === 'message' && signal.conversationId) bumps.current.delete(signal.conversationId);
        emit();
      } else if (signal?.change === 'message' && signal.conversationId) {
        // Tin mới thiếu dòng xem trước (tin hệ thống, thẻ cuộc gọi): dòng đang có vẫn lên đầu ngay, dòng phụ thật tới cùng lần tải lại.
        const id = signal.conversationId;
        if (staff.items.some((c) => c.id === id) || staff.view?.some((c) => c.id === id)) bumpCustomerListItem(id);
      }
      // Dòng có tin mới chưa có ở danh sách (khách mới, cuộc cũ ngoài trang đầu): tải lại. Bộ lọc "Đã xong" không nhận cuộc mới vì có tin.
      const viewReload = view?.reload === true && (signal?.change !== 'message' || filter === 'all' || filter === 'waiting');
      if (items.reload || viewReload) schedule('staff');
    });
    let lastSync = Date.now();
    const poll = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      // Socket đang sống: tín hiệu đã đủ, chỉ hỏi lại thưa (phòng lỡ tín hiệu). Socket rớt: giữ 60 giây.
      if (getRealtimeStatus() === true && Date.now() - lastSync < CONNECTED_FALLBACK_MS) return;
      lastSync = Date.now();
      void load('all');
    }, FALLBACK_MS);
    let was = getRealtimeStatus();
    const offStatus = subscribeRealtimeStatus((connected) => {
      // Nối lại sau khi rớt: tải bù một lần.
      if (connected && was === false) {
        lastSync = Date.now();
        void load('all');
      }
      was = connected;
    });
    return () => {
      off();
      offStatus();
      clearInterval(poll);
      for (const timer of Object.values(timers)) if (timer) clearTimeout(timer);
    };
  }, [announceAlert, emit, filter, load, meId]);
  return null;
}

/**
 * Bộ lọc gọn đầu tab Khách hàng (thay các tab của trang Khách hàng cũ): Của tôi | Chờ nhận (số chờ) | Tất cả | Đã xong. "Chờ nhận" và "Tất cả" chỉ cho người xem được
 * hộp thư khách. Ô tìm của khung chat lọc trong bộ lọc đang chọn.
 */
export function ConnectCustomerFilterBar({ version = 0 }: { readonly version?: number }) {
  const filter = useCustomerFilter();
  const [caps, setCaps] = useState<ConnectStaffCapabilities>();
  const [counts, setCounts] = useState<ConnectInboxCounts>();
  useEffect(() => {
    let live = true;
    void loadCaps().then((value) => live && setCaps(value)).catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  const loadCounts = useCallback(() => {
    if (!caps?.canView) return;
    void staffApi.counts().then(setCounts).catch(() => undefined);
  }, [caps?.canView]);
  useEffect(() => loadCounts(), [loadCounts, version, filter]);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = subscribeRealtime((event) => {
      // Chỉ tín hiệu có thể đổi số đếm (đổi phụ trách, thành viên, khách mới...); gom trong một nhịp.
      if (event.event !== 'connect.staff.changed' || !signalAffectsCounts((event as { data?: Partial<ConnectSignal> }).data) || timer) return;
      timer = setTimeout(() => {
        timer = undefined;
        loadCounts();
      }, RELOAD_BATCH_MS);
    });
    return () => {
      off();
      if (timer) clearTimeout(timer);
    };
  }, [loadCounts]);
  const filters = useMemo(() => visibleCustomerFilters(caps), [caps]);
  // Mất quyền xem hộp thư (hoặc chưa biết quyền) mà đang ở bộ lọc không còn thấy: về "Của tôi".
  useEffect(() => {
    if (caps && !filters.some((f) => f.key === filter)) setCustomerFilter('mine');
  }, [caps, filter, filters]);
  if (!caps) return null;
  return (
    <div className={styles.filterBar} role="tablist" aria-label="Lọc khách">
      {filters.map((f) => (
        <button key={f.key} type="button" role="tab" aria-selected={filter === f.key} className={styles.filterTab} title={f.label} onClick={() => setCustomerFilter(f.key)}>
          <span className={styles.filterLabel}>{f.label}</span>
          {f.key === 'waiting' && counts && counts.waiting > 0 ? <i className={styles.filterCount}>{counts.waiting > 99 ? '99+' : counts.waiting}</i> : null}
        </button>
      ))}
    </div>
  );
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
        <ConnectIcon slot="connect.action.invite" icon={UserRoundPlus} size={18} />
      </button>
      {open ? <QuickInviteDialog caps={caps} meName={meName} onClose={() => setOpen(false)} onOpenConversation={onOpen} onInvited={onChanged} /> : null}
    </>
  );
}

const MORE_BUTTON_STYLE = { width: 36, height: 36, display: 'inline-grid', placeItems: 'center', flex: 'none', border: 0, borderRadius: 8, background: 'transparent', color: 'var(--ept-neutral-600, #475569)', cursor: 'pointer', padding: 0 } as const;

type MoreDialog = 'group' | 'saved' | 'quick-replies' | 'links' | 'settings' | 'promotions' | 'logs' | 'join' | 'merge';

/**
 * Nút "⋯" cạnh "Mời khách" ở tab Khách hàng: các chức năng của trang Khách hàng cũ (Tạo nhóm khách, Tin nhắn đã lưu, Mẫu trả lời nhanh, Liên kết từ chat,
 * Cài đặt Khách hàng, Thông báo khuyến mãi). Mục nào không có quyền thì ẩn; không còn mục nào thì không có nút.
 */
export function ConnectCustomerMoreButton({ meId, onOpen, onChanged, extraItems = [] }: {
  readonly meId: string;
  readonly onOpen: (id: string) => void;
  readonly onChanged: () => void;
  /** Mục chung của khung chat (Đánh dấu đã đọc tất cả khi cột hẹp, Cài đặt chat): đứng đầu menu, ngăn cách với mục của khách hàng. */
  readonly extraItems?: readonly MenuItemSpec[];
}) {
  const [caps, setCaps] = useState<ConnectStaffCapabilities>();
  const [crmCaps, setCrmCaps] = useState<ConnectCrmCapabilities>();
  const work = useWorkCapabilities();
  const [menu, setMenu] = useState<{ x: number; y: number }>();
  const [dialog, setDialog] = useState<MoreDialog>();
  useEffect(() => {
    let live = true;
    void loadCaps().then((value) => live && setCaps(value)).catch(() => undefined);
    void staffCrmApi.capabilities().then((value) => live && setCrmCaps(value)).catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  const items: MenuItemSpec[] = [...extraItems];
  const own = items.length;
  if (!caps?.enabled) return items.length > 0 ? <MoreMenuButton items={items} /> : null;
  if (caps.canManageGroups) items.push({ id: 'group', label: 'Tạo nhóm khách', onSelect: () => setDialog('group') });
  if (caps.canChat) items.push({ id: 'saved', label: 'Tin nhắn đã lưu', onSelect: () => setDialog('saved') }, { id: 'quick-replies', label: 'Mẫu trả lời nhanh', onSelect: () => setDialog('quick-replies') });
  if (work) items.push({ id: 'links', label: 'Liên kết từ chat', onSelect: () => setDialog('links') });
  if (caps.canConfigure) items.push({ id: 'settings', label: 'Cài đặt Khách hàng', separatorBefore: true, onSelect: () => setDialog('settings') });
  if (crmCaps?.canSendPromotions) items.push({ id: 'promotions', label: 'Thông báo khuyến mãi', onSelect: () => setDialog('promotions') });
  if (caps.canModerate) items.push({ id: 'logs', label: 'Nhật ký', onSelect: () => setDialog('logs') });
  // Vào doanh nghiệp khác bằng tài khoản ERP (dán link/QR hoặc gõ mã mời của họ): ai dùng tab Khách hàng cũng có.
  items.push({ id: 'join', label: 'Nhập link mời', separatorBefore: true, onSelect: () => setDialog('join') });
  // Gộp tài khoản khách bằng SĐT (đăng nhập một lần) vào tài khoản ERP: doanh nghiệp của tài khoản SĐT hiện ngay trong tab này.
  items.push({ id: 'merge', label: 'Gộp tài khoản khách', onSelect: () => setDialog('merge') });
  if (items.length > own && own > 0) items[own] = { ...items[own], separatorBefore: true };
  if (items.length === 0) return null;
  const close = () => setDialog(undefined);
  const openAt = (id: string, messageId?: string | null) => {
    close();
    if (messageId) openCustomerChat(id, messageId);
    else onOpen(id);
  };
  return (
    <>
      <button
        type="button"
        aria-label="Thêm chức năng khách hàng"
        title="Thêm"
        aria-haspopup="menu"
        aria-expanded={Boolean(menu)}
        onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setMenu({ x: r.right - 4, y: r.bottom + 2 }); }}
        style={MORE_BUTTON_STYLE}
      >
        <MoreHorizontal size={18} aria-hidden="true" />
      </button>
      {menu ? <ConversationMenu x={menu.x} y={menu.y} label="Thêm chức năng khách hàng" items={items} onClose={() => setMenu(undefined)} /> : null}
      {dialog === 'group' ? <GroupDialog meId={meId} onClose={close} onCreated={(id) => { onChanged(); openAt(id); }} /> : null}
      {dialog === 'saved' ? (
        <Dialog label="Tin nhắn đã lưu" onClose={close} wide>
          <SavedMessagesList kind="staff" meId={meId} onOpen={(conversationId, messageId) => openAt(conversationId, messageId)} />
        </Dialog>
      ) : null}
      {dialog === 'quick-replies' ? <QuickRepliesManager onClose={close} /> : null}
      {dialog === 'links' ? (
        <Dialog label="Liên kết từ chat" onClose={close} wide>
          <WorkHub onOpen={(link) => openAt(link.conversationId, link.messageId)} />
        </Dialog>
      ) : null}
      {dialog === 'settings' ? <SettingsDialog caps={caps} onClose={close} /> : null}
      {dialog === 'promotions' && crmCaps?.canSendPromotions ? <PromotionComposerDialog onClose={close} /> : null}
      {dialog === 'logs' ? <ConnectLogsDialog onClose={close} /> : null}
      {dialog === 'merge' ? <PartnerMergeDialog onClose={close} onMerged={onChanged} /> : null}
      {dialog === 'join' ? (
        <PartnerJoinDialog
          onClose={close}
          onJoined={(result) => {
            onChanged();
            if (result.conversationId || result.directConversationId) window.location.hash = partnerJoinTarget(result);
          }}
        />
      ) : null}
    </>
  );
}

/**
 * Khung trò chuyện với khách mở từ danh sách chat nội bộ: cùng bong bóng/ô soạn với chat nội bộ (StaffChatThread). Đầu khung gọn: quay lại, tên + nhãn "Khách",
 * trạng thái lời mời, Nhận / Xong / Mở lại (như trang Khách hàng cũ), gọi thoại/video, "Link mời" (khách chưa mở link), "Thông tin khách". Nút Thông tin mở cột "Thông tin khách" (cùng cột với màn Khách hàng:
 * Giao trao đổi, Chuyển phụ trách, Tạo nhóm, Gửi lại link / Cấp lại link vào, ghi chú...) dạng ngăn trượt đè lên khung chat, bấm ra ngoài hoặc Esc là đóng.
 * `onOpen` (khung chat nội bộ truyền vào) chuyển sang hội thoại khác, ví dụ nhóm vừa tạo; thiếu thì mở qua liên kết `#chat/khach/<id>`.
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
  /** Nhóm khách đang nhờ "Thêm người" mà mình (Hộp thư chung) chưa vào: hiện nút "Nhận". */
  const [askPending, setAskPending] = useState(false);
  const [caps, setCaps] = useState<ConnectStaffCapabilities>();
  const [resend, setResend] = useState(false);
  // Cột thông tin: nhớ trạng thái mở như chat nội bộ; khung rộng nằm cạnh khung chat, khung hẹp là ngăn trượt.
  const [info, setInfoState] = useState(readInfoOpen);
  const setInfo = useCallback((next: boolean | ((value: boolean) => boolean)) => {
    setInfoState((current) => {
      const value = typeof next === 'function' ? next(current) : next;
      writeInfoOpen(value);
      return value;
    });
  }, []);
  const [frame, setFrame] = useState<HTMLElement | null>(null);
  const drawer = useChatInfoNarrow(frame);
  // Khung chat báo tin đang ghim (mục "Tin đã ghim" của cột thông tin) và nhận lệnh từ cột (tới tin, tìm, bỏ ghim).
  const [pins, setPins] = useState<readonly ChatPinnedMessageView[]>([]);
  const control = useRef<StaffThreadControl>(null);
  /** 1-1: nhóm khách mình và khách cùng ở (tính từ danh sách hội thoại của mình, không gọi API riêng). */
  const [commonGroups, setCommonGroups] = useState<readonly CommonGroup[]>();
  /** Hộp "Họp online với khách" (mẫu màn 14). */
  const [meeting, setMeeting] = useState(false);
  const [labels, setLabels] = useState<ConnectLabel[]>([]);
  // Tăng khi xoá lịch sử ở cột thông tin: dựng lại khung chat (dải tin trống, tải lại từ đầu).
  const [threadVersion, setThreadVersion] = useState(0);
  /** Tin cần cuộn tới khi vừa mở (từ "Tin nhắn đã lưu", Liên kết từ chat, tin ở hội thoại khác). */
  const [focusMessageId, setFocusMessageId] = useState(() => takeCustomerFocus(id));
  // Khung đang mở mà bấm kết quả tìm (tin của chính hội thoại này): cuộn tới tin ngay.
  useEffect(
    () =>
      onCustomerFocus(() => {
        const messageId = takeCustomerFocus(id);
        if (messageId) setFocusMessageId(messageId);
      }),
    [id],
  );
  const [busy, setBusy] = useState(false);
  /** Bảng điều khiển đa đơn của khách hàng CRM (mở từ "Hồ sơ ERP" hoặc thẻ ERP trong chat). */
  const [crmBoard, setCrmBoard] = useState<{ customerId: string; orderId: string | null } | null>(null);
  // Đo bề rộng thanh đầu: khung hẹp (≤ TIGHT_HEADER_PX) gom nút phụ vào "⋯".
  const [headRef, tight] = useTightFrame<HTMLDivElement>();
  const more = useHeaderMenu();
  const refresh = useCallback(() => {
    staffApi.conversation(id).then((value) => { setDetail(value); setError(undefined); setAskPending(false); }).catch((cause: unknown) => {
      setAskPending((cause as { code?: unknown } | null)?.code === CONNECT_GROUP_ADD_REQUEST_CODE);
      setError(cause instanceof Error ? cause.message : 'Không mở được hội thoại.');
    });
  }, [id]);
  const takeRequest = useCallback(async () => {
    setBusy(true);
    try {
      const value = await staffApi.takeAddRequest(id);
      setDetail(value);
      setError(undefined);
      setAskPending(false);
      setThreadVersion((v) => v + 1);
      onChanged();
    } catch (cause) {
      setAskPending(false);
      setError(cause instanceof Error ? cause.message : 'Không nhận được yêu cầu.');
    } finally {
      setBusy(false);
    }
  }, [id, onChanged]);
  useEffect(() => {
    setDetail(undefined);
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
  }, [info, setInfo]);
  const changed = useCallback(() => {
    onChanged();
    refresh();
  }, [onChanged, refresh]);
  const commonCustomer = detail?.kind === 'direct' ? (detail.customer?.id ?? null) : null;
  useEffect(() => {
    setCommonGroups(undefined);
    if (!info || !commonCustomer) return undefined;
    let live = true;
    void staffApi
      .chatList()
      .then((list) => {
        if (!live) return;
        setCommonGroups(
          list.items
            .filter((c) => c.kind === 'group' && !c.dissolvedAt && c.people.some((p) => p.id === commonCustomer))
            .map((c) => ({ id: c.id, title: connectDisplayName(c), memberCount: c.memberCount })),
        );
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [info, commonCustomer]);
  const openOther = useCallback((other: string, messageId?: string) => {
    if (other === id) return;
    if (onOpen) {
      if (messageId) openCustomerChat(other, messageId);
      else onOpen(other);
    } else openCustomerChat(other, messageId);
  }, [id, onOpen]);
  // Nhóm khách: bấm ảnh/tên người gửi để nhắn riêng — khách như "Nhắn riêng" ở danh sách thành viên, đồng nghiệp mở chat nội bộ 1-1.
  const openMemberDirect = useCallback((userId: string, type: 'customer' | 'staff') => {
    if (type === 'staff') {
      openChat({ userId });
      return;
    }
    void staffApi
      .openDirect(userId)
      .then((c) => {
        onChanged();
        openOther(c.id);
      })
      .catch((cause: unknown) => {
        try {
          toast.error(cause instanceof Error && cause.message ? cause.message : 'Không nhắn riêng được.');
        } catch {
          /* không có Toaster */
        }
      });
  }, [onChanged, openOther]);
  // Thẻ ERP phía nhân viên mở `/customers?crm=<khách CRM>&order=<đơn>`: mở bảng điều khiển ngay tại chỗ; đường khác thì chuyển trang.
  const openErpPath = useCallback((path: string) => {
    const url = new URL(path, window.location.origin);
    const crm = url.pathname === '/customers' ? url.searchParams.get('crm') : null;
    if (crm) setCrmBoard({ customerId: crm, orderId: url.searchParams.get('order') });
    else window.location.assign(path);
  }, []);
  // Nhận / Xong / Mở lại (như trang Khách hàng cũ): chỉ hội thoại 1-1 với khách; quyền thật kiểm ở API.
  const run = (work: Promise<unknown>) => {
    setBusy(true);
    work
      .then(() => changed())
      .catch((cause: unknown) => {
        try {
          toast.error(cause instanceof Error && cause.message ? cause.message : 'Thao tác không thành công.');
        } catch {
          /* không có Toaster */
        }
      })
      .finally(() => setBusy(false));
  };

  const title = detail ? connectDisplayName(detail, CUSTOMER_TAG) : '…';
  const realName = detail ? connectRealName(detail, CUSTOMER_TAG) : null;
  const customer = detail?.customer ?? null;
  const group = detail?.kind === 'group';
  // Trực tuyến / hoạt động lúc… của khách (chỉ 1-1, chỉ khi khách cho hiện: máy chủ không trả thì không hiện gì).
  const presenceMap = useConnectPresence('staff', detail?.kind === 'direct' && customer && !customer.pending ? [id] : NO_IDS);
  const presence = detail?.kind === 'direct' && customer && !customer.pending && customer.status !== 'blocked' ? presenceOf(presenceMap.get(id.toLowerCase()), customer.id) : null;
  const presenceLine = presenceText(presence);
  const sub = presenceLine ?? (!detail
    ? ''
    : group
      ? detail.dissolvedAt
        ? 'Nhóm khách · Đã giải tán'
        : `Nhóm khách · ${detail.memberCount} thành viên`
      : customer?.pending
        ? 'Chưa mở link mời'
        : customer?.status === 'blocked'
          ? 'Đã khoá'
          : customer?.verification === 'guest'
            ? 'Chưa xác minh SĐT'
            : 'Khách hàng');
  const canResend = Boolean(detail && caps && caps.portalOrigin && customerLinkActions(detail, caps, customer?.canShare ?? false).resend);
  const direct = detail?.kind === 'direct' && Boolean(customer);
  const state = detail && direct ? inboxState(detail) : undefined;
  const canTake = Boolean(direct && caps && !detail?.assignedUserId && (caps.canManageSharedInbox || caps.canManage || caps.canViewAll));
  const canResolve = Boolean(direct && caps && (caps.canManage || detail?.assignedUserId === meId));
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
  const canCall = Boolean(call && detail && ((customer && !customer.pending && !group) || (group && !detail.dissolvedAt)));
  const canMeet = Boolean(detail && !detail.dissolvedAt && (group || (customer && !customer.pending)));
  const startCall = (mode: 'voice' | 'video') => void call?.({ side: 'staff', conversationId: id, mode, peerName: title });
  // Nút trạng thái (Nhận / Xong / Mở lại): khung rộng nằm trên thanh đầu như cũ; khung hẹp xuống một hàng trạng thái gọn ngay dưới để nhường chỗ cho tên.
  const status: { readonly text: string; readonly button: (row: boolean) => ReactNode } | null = state === 'waiting' && canTake
    ? { text: 'Chờ nhận', button: () => <button type="button" className={`${ui.btn} ${ui.sm} ${ui.primary}`} disabled={busy} onClick={() => run(staffApi.assign(id, meId))}>Nhận</button> }
    : state === 'active' && canResolve
      ? { text: 'Đang xử lý', button: (row) => <button type="button" className={`${ui.btn} ${ui.sm}`} disabled={busy} title="Đánh dấu xong" aria-label="Xong" onClick={() => run(staffApi.setStatus(id, 'resolved'))}><ConnectIcon slot="connect.action.done" icon={Check} size={15} /><span className={row ? undefined : ui.hideTiny}>Xong</span></button> }
      : state === 'done' && canResolve
        ? { text: 'Đã xong', button: (row) => row
            ? <button type="button" className={`${ui.btn} ${ui.sm}`} disabled={busy} aria-label="Mở lại" onClick={() => run(staffApi.setStatus(id, 'open'))}><RotateCcw size={15} /> Mở lại</button>
            : <button type="button" className={`${ui.icon} ${ui.iconMuted}`} disabled={busy} title="Mở lại" aria-label="Mở lại" onClick={() => run(staffApi.setStatus(id, 'open'))}><RotateCcw size={16} /></button> }
        : null;
  // Bấm ảnh / tên ở đầu khung: mở "Thông tin khách" (nhóm: thông tin nhóm), như bấm tên ở chat nội bộ.
  const canInfo = Boolean(detail && caps);
  const groupSrc = useGroupAvatar(id, Boolean(group && detail?.avatarVersion), detail?.avatarVersion, 'staff');
  // Nút Quay lại như chat nội bộ: chỉ hiện khi danh sách và khung chat không nằm cạnh nhau.
  const backButton = (
    <span className={chatBackButtonClass}>
      <button type="button" className={`${ui.icon} ${ui.iconMuted}`} aria-label="Quay lại danh sách" title="Quay lại" onClick={onBack}><ArrowLeft size={18} /></button>
    </span>
  );
  const nameNode = (
    <>
      {group && !groupSrc ? (
        // Nhóm chưa có ảnh: biểu tượng nhóm như dòng ở danh sách và chat nội bộ.
        <ConversationAvatar conversation={{ id, kind: 'group', peerUserId: null, avatarVersion: null }} size={34} />
      ) : (
        <PresenceBadge view={presence}><Avatar seed={customer?.id ?? id} name={realName ?? title} src={groupSrc} size={34} /></PresenceBadge>
      )}
      <span className={ui.who}>
        <b title={realName ? `${title} (${realName})` : title}>{title}</b>
        <span>{sub}</span>
      </span>
    </>
  );
  const identity = canInfo ? (
    <button
      type="button"
      className={ui.identity}
      aria-label={`Xem thông tin ${group ? 'nhóm' : 'khách'} ${title}`}
      aria-expanded={info}
      title={info ? 'Ẩn thông tin' : group ? 'Xem thông tin nhóm' : 'Xem thông tin khách'}
      onClick={() => setInfo((value) => !value)}
    >
      {nameNode}
    </button>
  ) : (
    <span className={ui.identity} data-static="">{nameNode}</span>
  );
  const header = (tools: { searching: boolean; toggleSearch: () => void; savedOpen?: boolean; toggleSaved?: () => void; reminders?: ReactNode }) => {
    if (tight) {
      // Khung hẹp: chỉ ảnh + tên + Gọi thoại + "⋯"; các nút phụ vào menu (cùng nhãn với nút ở khung rộng).
      const items: MenuItemSpec[] = [];
      if (canCall) items.push({ id: 'video', label: 'Gọi video', icon: <Video size={16} />, onSelect: () => startCall('video') });
      if (canMeet) items.push({ id: 'meeting', label: 'Họp online', icon: <Presentation size={16} />, onSelect: () => setMeeting(true) });
      if (canResend) items.push({ id: 'resend', label: 'Link mời', icon: <Link2 size={16} />, onSelect: () => setResend(true) });
      items.push({ id: 'search', label: tools.searching ? 'Đóng tìm tin nhắn' : 'Tìm tin nhắn', icon: <Search size={16} />, onSelect: tools.toggleSearch });
      if (tools.toggleSaved) items.push({ id: 'saved', label: 'Tin nhắn đã lưu', icon: <Star size={16} />, onSelect: tools.toggleSaved });
      if (detail) items.push({ id: 'mute', label: muted ? 'Bật thông báo cuộc này' : 'Tắt thông báo cuộc này', icon: muted ? <BellOff size={16} /> : <Bell size={16} />, onSelect: toggleMute });
      if (detail && caps) items.push({ id: 'info', label: 'Thông tin khách', icon: <Info size={16} />, separatorBefore: true, onSelect: () => setInfo((value) => !value) });
      return (
        <>
          <div className={ui.topbar} ref={headRef} data-tight="">
            {backButton}
            {identity}
            {canCall ? <button type="button" className={ui.icon} aria-label="Gọi thoại" title={group ? 'Gọi nhóm' : 'Gọi thoại'} onClick={() => startCall('voice')}><Phone size={18} /></button> : null}
            {tools.reminders}
            <button type="button" className={`${ui.icon} ${ui.iconMuted}`} aria-label={HEADER_MORE_LABEL} title="Thêm" aria-haspopup="menu" aria-expanded={more.open} onClick={(e) => more.toggle(e.currentTarget, items)}><MoreHorizontal size={18} /></button>
            {more.menu}
          </div>
          {status ? (
            <div className={ui.statusRow} data-status-row="">
              <span>{status.text}</span>
              {status.button(true)}
            </div>
          ) : null}
        </>
      );
    }
    return (
      <div className={ui.topbar} ref={headRef}>
        {backButton}
        {identity}
        {status?.button(false)}
        {canCall ? (
          <>
            <button type="button" className={ui.icon} aria-label="Gọi thoại" title={group ? 'Gọi nhóm' : 'Gọi thoại'} onClick={() => startCall('voice')}><Phone size={18} /></button>
            <button type="button" className={`${ui.icon} ${ui.hideTiny}`} aria-label="Gọi video" title="Gọi video" onClick={() => startCall('video')}><Video size={18} /></button>
          </>
        ) : null}
        {canMeet ? <button type="button" className={`${ui.icon} ${ui.iconMuted} ${ui.hideNarrow}`} aria-label="Họp online" title="Họp online với khách (họp ngay, lên lịch họp)" onClick={() => setMeeting(true)}><Presentation size={18} /></button> : null}
        {canResend ? <button type="button" className={`${ui.icon} ${ui.hideTiny}`} aria-label="Link mời" title="Gửi lại link mời (link cũ hết hiệu lực)" onClick={() => setResend(true)}><Link2 size={18} /></button> : null}
        <button type="button" className={`${ui.icon} ${tools.searching ? '' : ui.iconMuted}`} aria-label="Tìm tin nhắn" title="Tìm tin nhắn trong cuộc trò chuyện" aria-pressed={tools.searching} onClick={tools.toggleSearch}><Search size={18} /></button>
        {tools.reminders}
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
  };

  return (
    <section ref={setFrame} className={ui.root} aria-label={`Trò chuyện với ${title}`} style={{ display: 'flex', flexDirection: 'column', minWidth: 0, minHeight: 0, height: '100%', position: 'relative' }} data-connect-chat-list-thread={id}>
      {error && !detail ? (
        <>
          <div className={ui.topbar}>
            <button type="button" className={`${ui.icon} ${ui.iconMuted}`} aria-label="Quay lại danh sách" onClick={onBack}><ArrowLeft size={18} /></button>
          </div>
          <p className={askPending ? undefined : ui.err} role="alert" style={{ padding: 16, margin: 0 }}>{error}</p>
          {askPending ? (
            <div style={{ padding: '0 16px 16px' }}>
              <button type="button" className={`${ui.btn} ${ui.primary}`} disabled={busy} onClick={() => void takeRequest()}>{busy ? 'Đang nhận…' : 'Nhận'}</button>
            </div>
          ) : null}
        </>
      ) : (
        <div className={ui.threadRow} data-info={info && detail && caps ? (drawer ? 'drawer' : 'side') : undefined}>
          <div className={styles.vars} style={{ flex: 1, minWidth: 0, minHeight: 0, display: 'grid', gridTemplateRows: 'minmax(0, 1fr)', background: 'var(--bg)' }}>
            <StaffChatThread
              key={`${id}:${threadVersion}`}
              backend={backend}
              conversationId={id}
              meId={meId}
              meName={meName}
              title={title}
              header={header}
              onChanged={changed}
              focusMessageId={focusMessageId}
              onOpenMessage={(other, messageId) => openOther(other, messageId)}
              onOpenErpPath={openErpPath}
              onOpenDirect={openMemberDirect}
              onPinsChange={setPins}
              controlRef={control}
            />
          </div>
          {info && detail && caps ? (
            <>
              {drawer ? <button type="button" className={ui.slideScrim} aria-label="Đóng thông tin" tabIndex={-1} onClick={() => setInfo(false)} /> : null}
              <StaffInfo
                className={drawer ? ui.slideInfo : ui.sideInfo}
                conversation={detail}
                caps={caps}
                meId={meId}
                meName={meName}
                labels={labels}
                backend={backend}
                onChanged={changed}
                onOpen={(other) => { if (drawer) setInfo(false); openOther(other); }}
                onClose={() => setInfo(false)}
                onLeft={() => { onChanged(); onBack(); }}
                onCleared={() => setThreadVersion((value) => value + 1)}
                onOpenCrmBoard={(crmCustomerId) => setCrmBoard({ customerId: crmCustomerId, orderId: null })}
                pins={pins}
                onJumpToMessage={(messageId, attachmentId) => { if (drawer) setInfo(false); control.current?.jumpTo(messageId, attachmentId); }}
                onUnpin={(messageId) => control.current?.unpin(messageId)}
                onSearch={() => { if (drawer) setInfo(false); control.current?.openSearch(); }}
                onOpenReminders={() => { if (drawer) setInfo(false); control.current?.openReminders?.(); }}
                onHidden={() => { onChanged(); onBack(); }}
                {...(commonGroups ? { commonGroups } : {})}
              />
            </>
          ) : null}
        </div>
      )}
      {meeting && detail ? <StaffMeetingDialog conversationId={id} customerName={title} meId={meId} onClose={() => setMeeting(false)} /> : null}
      {crmBoard ? <CrmDashboardDialog crmCustomerId={crmBoard.customerId} initialOrderId={crmBoard.orderId} onClose={() => setCrmBoard(null)} onOpenConversation={(other) => openOther(other)} /> : null}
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
/** Thao tác trên dòng hội thoại mình là khách ở doanh nghiệp khác: cùng route khách, đi cầu nối `partner/<mã-dn>`. */
const partnerConversation = (id: string, path: string, method: string, body?: unknown): Promise<void> | null => {
  const partner = parsePartnerItemId(id);
  return partner ? partnerJson<void>(partner.tenantCode, `/chat/conversations/${partner.conversationId}${path}`, method, body).then(() => undefined) : null;
};

export const CONNECT_CHAT_LIST_ACTIONS: ChatListActions = {
  setPrefs: async (id, patch) => {
    await (partnerConversation(id, '', 'PATCH', patch) ?? staffApi.updateConversation(id, patch));
  },
  markRead: async (id) => {
    await (partnerConversation(id, '/read', 'POST') ?? staffApi.markRead(id));
  },
  readAll: async () => {
    const result = await staffApi.readAll().catch(() => ({ count: 0 }));
    let count = typeof result?.count === 'number' ? result.count : 0;
    // Hội thoại phía khách ở doanh nghiệp khác: "đọc tất cả" của từng doanh nghiệp mình là khách.
    const tenants = await partnerApi.tenants().catch(() => null);
    for (const t of tenants?.tenants ?? []) {
      if (t.unread === 0) continue;
      const done = await partnerJson<{ count?: number }>(t.tenantCode, '/chat/conversations/read-all', 'POST').catch(() => null);
      count += typeof done?.count === 'number' ? done.count : 0;
    }
    return count;
  },
  clearHistory: (id) => partnerConversation(id, '/clear', 'POST') ?? staffApi.clearHistory(id),
  remove: (id) => partnerConversation(id, '/delete', 'POST') ?? staffApi.deleteConversation(id),
  renameGroup: (id, title) => partnerConversation(id, '/title', 'PATCH', { title }) ?? createGroupApi('staff').rename(id, title),
  leave: (id) => partnerConversation(id, '/leave', 'POST') ?? staffApi.leave(id),
  dissolve: (id) => partnerConversation(id, '/dissolve', 'POST') ?? staffApi.dissolve(id),
  AddToGroup: ConnectAddToGroup,
};

function SourceLoader({ onItems, onView, onNotice, version, me }: ComponentProps<ChatListSource['Loader']>) {
  return <ConnectChatListLoader onItems={onItems} onView={onView} onNotice={onNotice} version={version} meId={me.userId} />;
}

/**
 * Mã có phải hội thoại khách mình mở được không (máy chủ kiểm quyền): trợ lý máy tính mở `?conversation=<id>` của hội thoại ở "Chờ nhận" hay nhóm đang nhờ "Thêm
 * người" (chưa có ở danh sách nào). Nhóm đang nhờ thêm người mà mình chưa vào cũng mở được (khung hiện nút "Nhận").
 */
export function claimConnectConversation(id: string): Promise<boolean> {
  if (parsePartnerItemId(id) !== null || !/^[0-9a-f-]{36}$/i.test(id)) return Promise.resolve(false);
  return staffApi.conversation(id).then(
    () => true,
    (cause: unknown) => (cause as { code?: unknown } | null)?.code === CONNECT_GROUP_ADD_REQUEST_CODE,
  );
}

function SourceToolbar({ onOpen, onChanged, me, menuItems }: ComponentProps<NonNullable<ChatListSource['Toolbar']>>) {
  return (
    <>
      <ConnectInviteButton onOpen={onOpen} onChanged={onChanged} meName={me.name} />
      <ConnectCustomerMoreButton meId={me.userId} onOpen={onOpen} onChanged={onChanged} extraItems={menuItems} />
    </>
  );
}

/** Nút "⋯" chỉ có mục chung của khung chat (khi chưa biết/không có quyền khách hàng). */
function MoreMenuButton({ items }: { readonly items: readonly MenuItemSpec[] }) {
  const [menu, setMenu] = useState<{ x: number; y: number }>();
  return (
    <>
      <button
        type="button"
        aria-label="Thêm chức năng khách hàng"
        title="Thêm"
        aria-haspopup="menu"
        aria-expanded={Boolean(menu)}
        onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setMenu({ x: r.right - 4, y: r.bottom + 2 }); }}
        style={MORE_BUTTON_STYLE}
      >
        <MoreHorizontal size={18} aria-hidden="true" />
      </button>
      {menu ? <ConversationMenu x={menu.x} y={menu.y} label="Thêm chức năng khách hàng" items={items} onClose={() => setMenu(undefined)} /> : null}
    </>
  );
}

function SourceFilter() {
  return <ConnectCustomerFilterBar />;
}

function SourceThread({ id, me, onBack, onChanged, onOpen }: ComponentProps<ChatListSource['Thread']>) {
  // Hội thoại mình là KHÁCH ở doanh nghiệp khác: giao diện phía khách qua cầu nối tài khoản ERP.
  if (parsePartnerItemId(id)) return <PartnerChatThread key={id} itemId={id} onBack={onBack} onChanged={onChanged} onOpen={onOpen} />;
  return <ConnectChatListThread id={id} meId={me.userId} meName={me.name} onBack={onBack} onChanged={onChanged} onOpen={onOpen} />;
}

/** Nguồn "khách của tôi" cho danh sách chat nội bộ (feature-chat `registerChatListSource`); một đối tượng cố định cho cả trang. */
/** Ảnh nhóm khách thật ở dòng danh sách (nhóm có ảnh); không có ảnh thì khung chat dùng biểu tượng nhóm như cũ. */
function GroupRowAvatar({ item, size }: { readonly item: ChatListItem; readonly size: number }) {
  const src = useGroupAvatar(item.id, true, item.avatarVersion, 'staff');
  return <PeerAvatar seed={item.id} name={item.realTitle ?? item.title} src={src} size={size} />;
}

const NO_IDS: readonly string[] = [];

/**
 * Ảnh dòng 1-1 có chấm trực tuyến như chat nội bộ: hội thoại khách (nhân viên xem khách, theo cài đặt riêng tư của khách) và hội thoại mình là khách ở doanh nghiệp khác
 * (xem nhân viên đang trao đổi). Máy chủ không trả trạng thái thì không có chấm.
 */
function DirectRowAvatar({ item, size }: { readonly item: ChatListItem; readonly size: number }) {
  const partner = parsePartnerItemId(item.id);
  const conversationId = partner?.conversationId ?? item.id;
  const ref = useRef<HTMLSpanElement>(null);
  // Chỉ dòng đang hiện trên màn hình mới hỏi trạng thái (danh sách dài không thành một lần hỏi cả trăm mã).
  const inView = useInView(ref);
  const map = useConnectPresence(partner ? 'customer' : 'staff', inView ? [conversationId] : NO_IDS, partner?.tenantCode);
  const view = presenceOf(map.get(conversationId.toLowerCase()));
  // Cùng ảnh chữ, cùng màu (theo mã khách) và cùng chấm trực tuyến như đầu khung chat của hội thoại.
  return (
    <span ref={ref} style={{ display: 'inline-flex' }}>
      <PresenceBadge view={view}><Avatar seed={item.avatarSeed ?? item.id} name={item.realTitle ?? item.title} size={size} /></PresenceBadge>
    </span>
  );
}

const renderRowAvatar = (item: ChatListItem, size: number): ReactNode =>
  item.kind === 'group'
    ? (item.avatarVersion && !parsePartnerItemId(item.id) ? <GroupRowAvatar item={item} size={size} /> : null)
    : <DirectRowAvatar item={item} size={size} />;

/**
 * Ô tìm của tab Khách hàng y như tab Nội bộ: tin và tệp trên các hội thoại khách trong danh sách chat của mình + nhóm khách mình tham gia (máy chủ giới hạn
 * phạm vi), không phân biệt dấu. Bấm kết quả: xin khung khách cuộn tới tin rồi mở hội thoại.
 */
export const CONNECT_CHAT_LIST_SEARCH: ChatListSearch = {
  ...connectSearchProvider(messageActionsApi('staff')),
  focus: (id, messageId) => requestCustomerFocus(id, messageId),
};

export const CONNECT_CHAT_LIST_SOURCE: ChatListSource = { key: 'connect', claims: claimConnectConversation, renderAvatar: renderRowAvatar, Loader: SourceLoader, Toolbar: SourceToolbar, Filter: SourceFilter, Thread: SourceThread, actions: CONNECT_CHAT_LIST_ACTIONS, search: CONNECT_CHAT_LIST_SEARCH };
