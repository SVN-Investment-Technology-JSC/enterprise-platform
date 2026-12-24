'use client';

// Gọi khách thật cho nút gọi của hộp thư khách (call-slot phía nhân viên): đăng ký khi nạp component PHÍA TRÌNH DUYỆT. Không đặt ở index.ts:
// index được trang server (/customers) nạp, gọi hàm client từ server làm build Next.js lỗi.
import './call/staff-calls';

import { inboxState, type ConnectInboxCounts, type ConnectLabel, type ConnectStaffCapabilities, type InboxTab, type StaffConversation, type StaffCustomer } from '@enterprise-platform/contracts-connect';
import { ArrowLeft, Check, Info, Link2, Megaphone, MessageSquareText, MoreHorizontal, Phone, Plus, Presentation, RotateCcw, Search, Settings, Star, Users, Video } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useConnectCallHandler, type ConnectCallHandler } from './call-slot';
import { createBackend, staffApi } from './connect-api';
import { useDesktopActiveConversation } from './desktop-active';
import styles from './connect.module.css';
import { useConnectRealtime } from './connect-realtime';
import { startCustomerCall } from './customer-call';
import { connectDisplayName, connectRealName, connectSystemPreview } from './display-name';
import { StaffChatThread } from './staff-chat-thread';
import { QuickInviteDialog } from './quick-invite';
import { GroupDialog, SettingsDialog } from './staff-contact';
import { StaffInfo } from './staff-info';
import { CrmDashboardDialog } from './crm-dashboard';
import { staffCrmApi, type ConnectCrmCapabilities } from './crm-api';
import { StaffMeetingDialog } from './meetings/staff-meeting-dialog';
import { PromotionComposerDialog } from './promotions';
import { Avatar, Dialog, shortTime } from './ui-parts';
import ui from './ui.module.css';
import { QuickRepliesManager } from './quick-replies';
import { SavedMessagesList } from './saved-messages';
import { WorkHub } from './work/work-hub';
import { useWorkCapabilities } from './work/work-state';

const TABS: ReadonlyArray<{ key: InboxTab; label: string }> = [
  { key: 'mine', label: 'Của tôi' },
  { key: 'waiting', label: 'Chờ nhận' },
  { key: 'all', label: 'Tất cả' },
  { key: 'done', label: 'Đã xong' },
];
const STATE_LABEL = { waiting: 'Chờ nhận', active: 'Đang xử lý', done: 'Đã xong' } as const;
const STATE_CLASS = { waiting: ui.pWaiting, active: ui.pActive, done: ui.pDone } as const;
/** Bề rộng khung (px) từ đó hiện đủ 3 cột; hẹp hơn thì cột thông tin thành ngăn trượt (khớp `ui.module.css`). */
const WIDE = 1020;

interface Props {
  /** Mã người dùng hiện tại (nhận tin của mình, nút Nhận/Xong). */
  readonly meId: string;
  /** Tên người dùng hiện tại (câu mời soạn sẵn "<tên> bên <công ty> mời..."). */
  readonly meName?: string;
  readonly initialConversationId?: string;
  /** Điểm vào từ tìm nhanh/menu: tab (`mine|waiting|all|done`), hộp "Mời khách" hoặc Cài đặt (chỉ mở khi có quyền). `customers` (cũ) = tab Tất cả. */
  readonly initialView?: 'chats' | 'customers' | 'invite' | 'settings' | 'saved' | 'quick-replies' | 'promotions' | 'links' | InboxTab;
  /** Mở hội thoại `initialConversationId` và cuộn tới đúng tin này ("Tin nhắn đã lưu" ở khung chat khác, Hub "Liên kết từ chat", thông báo). */
  readonly initialMessageId?: string;
  /** Mở sẵn bảng điều khiển đa đơn của một khách hàng CRM (`/customers?crm=<id>&order=<id>`, từ thẻ ERP hoặc trang khách hàng của CRM). */
  readonly initialCrmCustomerId?: string;
  readonly initialCrmOrderId?: string;
  /** Nút gọi trong đầu khung chat (phần gọi thật làm ở nơi khác). Thiếu thì dùng hàm đã đăng ký (`registerConnectCallHandler`), rồi tới "Gọi" bằng link họp. */
  readonly onCall?: ConnectCallHandler;
  /** Trang `/customers` riêng (không phải tab trong khung chat): trong trợ lý máy tính thì báo app hội thoại đang mở (`useDesktopActiveConversation`). */
  readonly reportDesktopActive?: boolean;
}

/** Hàm có định danh cố định nhưng luôn gọi bản mới nhất (không làm khung chat tải lại mỗi lần danh sách đổi). */
function useStable<T extends (...args: never[]) => unknown>(fn: T): T {
  const ref = useRef(fn);
  ref.current = fn;
  return useCallback(((...args: never[]) => ref.current(...args)) as T, []);
}

/**
 * Màn "Khách hàng" của NHÂN VIÊN (web và trợ lý dùng chung): 3 cột danh sách (tìm, Của tôi / Chờ nhận / Tất cả / Đã xong, Mời khách) · khung chat
 * (tên, phụ trách, trạng thái, Nhận / Xong, gọi, thông tin) · thông tin khách. Khung hẹp: cột thông tin thành ngăn trượt; rất hẹp: một cột có nút quay lại.
 * Mọi nút ẩn/hiện theo `capabilities`; quyền thật kiểm ở API.
 */
export function CustomerInbox({ meId, meName, initialConversationId, initialView, initialMessageId, onCall, reportDesktopActive = false, initialCrmCustomerId, initialCrmOrderId }: Props) {
  const backend = useMemo(() => createBackend('staff'), []);
  const registered = useConnectCallHandler('staff');
  const [caps, setCaps] = useState<ConnectStaffCapabilities>();
  const [tab, setTab] = useState<InboxTab>(initialView === 'mine' || initialView === 'waiting' || initialView === 'done' || initialView === 'all' ? initialView : initialView === 'customers' ? 'all' : initialConversationId ? 'all' : 'mine');
  const [search, setSearch] = useState('');
  const [items, setItems] = useState<StaffConversation[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [counts, setCounts] = useState<ConnectInboxCounts>({ mine: 0, waiting: 0 });
  const [others, setOthers] = useState<StaffCustomer[]>([]);
  const [active, setActive] = useState<string | undefined>(initialConversationId);
  useDesktopActiveConversation(reportDesktopActive, active);
  const [detail, setDetail] = useState<StaffConversation>();
  const [labels, setLabels] = useState<ConnectLabel[]>([]);
  const [dialog, setDialog] = useState<'invite' | 'settings' | 'group' | 'saved' | 'quick-replies' | 'promotions'>();
  /** Tin cần cuộn tới khi mở hội thoại (từ "Tin nhắn đã lưu"). */
  const [focus, setFocus] = useState<{ conversationId: string; messageId: string } | undefined>(initialConversationId && initialMessageId ? { conversationId: initialConversationId, messageId: initialMessageId } : undefined);
  // Phần CRM (W4): bảng điều khiển đa đơn của khách hàng CRM đang mở, quyền gửi khuyến mãi.
  const [crmBoard, setCrmBoard] = useState<{ customerId: string; orderId: string | null } | null>(initialCrmCustomerId ? { customerId: initialCrmCustomerId, orderId: initialCrmOrderId ?? null } : null);
  const [crmCaps, setCrmCaps] = useState<ConnectCrmCapabilities>();
  /** Hộp "Họp online với khách" (mẫu màn 14) của hội thoại đang mở. */
  const [meeting, setMeeting] = useState(false);
  const [infoPref, setInfoPref] = useState<'open' | 'closed'>();
  const [wide, setWide] = useState(true);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  // Tăng khi xoá lịch sử ở cột thông tin: dựng lại khung chat.
  const [threadVersion, setThreadVersion] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const entryHandled = useRef(false);
  const [more, setMore] = useState(false);
  const moreRef = useRef<HTMLSpanElement>(null);
  // Hub "Liên kết từ chat" (W5) thay cột danh sách khi bật; bấm dòng mở đúng tin gốc.
  const work = useWorkCapabilities();
  const [pane, setPane] = useState<'chats' | 'links'>(initialView === 'links' ? 'links' : 'chats');
  // Menu "Thêm" đóng khi bấm ra ngoài.
  useEffect(() => {
    if (!more) return undefined;
    const close = (event: MouseEvent) => {
      if (!moreRef.current?.contains(event.target as Node)) setMore(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [more]);

  // Bề rộng KHUNG chứa (trang ERP có thanh bên, hoặc tab trong khung chat): quyết định cột thông tin mặc định mở hay đóng.
  useEffect(() => {
    const node = rootRef.current;
    if (!node || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver((entries) => setWide((entries[0]?.contentRect.width ?? WIDE) >= WIDE));
    observer.observe(node);
    return () => observer.disconnect();
  }, [caps]);

  const loadList = useCallback(async () => {
    try {
      const query: Record<string, string> = tab === 'all' ? {} : { tab };
      if (search.trim()) query['q'] = search.trim();
      const [list, n] = await Promise.all([staffApi.inbox(query), staffApi.counts().catch(() => undefined)]);
      setItems(list.items);
      if (n) setCounts(n);
      setLoaded(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không tải được danh sách khách.');
    }
  }, [tab, search]);
  const reload = useStable(() => void loadList());

  useEffect(() => {
    staffApi.capabilities().then(setCaps).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Không tải được quyền.'));
    staffApi.labels().then(setLabels).catch(() => undefined);
    staffCrmApi.capabilities().then(setCrmCaps).catch(() => undefined);
  }, []);
  useEffect(() => {
    if (!caps?.canView && !caps?.canChat) return undefined;
    const timer = setTimeout(() => void loadList(), search ? 250 : 0);
    return () => clearTimeout(timer);
  }, [caps, loadList, search]);
  useConnectRealtime('staff', reload, 30_000);
  // Tìm rộng (quyền nhắn riêng khách ngoài phạm vi): hiện thêm khách chưa có trong danh sách.
  useEffect(() => {
    if (!caps?.canMessageAnyCustomer || search.trim().length < 2) return setOthers([]);
    const timer = setTimeout(() => void staffApi.customers(search.trim()).then(setOthers).catch(() => setOthers([])), 300);
    return () => clearTimeout(timer);
  }, [caps, search]);
  // Người chỉ có quyền mời khách không có tab Chờ nhận.
  useEffect(() => {
    if (caps && !caps.canView && tab === 'waiting') setTab('mine');
  }, [caps, tab]);
  // Điểm vào "Mời khách" / "Cài đặt": mở hộp thoại một lần khi đã biết quyền.
  useEffect(() => {
    if (!caps || entryHandled.current) return;
    entryHandled.current = true;
    if (initialView === 'invite' && caps.canInvite) setDialog('invite');
    if (initialView === 'settings' && caps.canConfigure) setDialog('settings');
    if (initialView === 'saved' && caps.canChat) setDialog('saved');
    if (initialView === 'quick-replies' && caps.canChat) setDialog('quick-replies');
    if (initialView === 'promotions') setDialog('promotions');
  }, [caps, initialView]);
  // Chi tiết hội thoại đang mở: lấy lại khi đổi hội thoại hoặc danh sách vừa tải lại (trạng thái/phụ trách có thể đã đổi).
  useEffect(() => {
    if (!active) return setDetail(undefined);
    const fromList = items.find((c) => c.id === active);
    if (fromList) setDetail(fromList);
    else staffApi.conversation(active).then(setDetail).catch(() => setDetail(undefined));
  }, [active, items]);

  const open = useCallback((id: string) => {
    setActive(id);
    setInfoPref(undefined);
  }, []);
  const call = onCall ?? registered;
  // Thẻ ERP phía nhân viên mở `/customers?crm=<khách CRM>&order=<đơn>`: ngay trên trang này thì mở bảng điều khiển, khác thì chuyển trang.
  const openErpPath = (path: string) => {
    const url = new URL(path, window.location.origin);
    const crm = url.pathname === '/customers' ? url.searchParams.get('crm') : null;
    if (crm) setCrmBoard({ customerId: crm, orderId: url.searchParams.get('order') });
    else window.location.assign(path);
  };

  if (!caps) return <div className={ui.root}><div className={ui.empty}>{error ? <span className={ui.err} role="alert">{error}</span> : 'Đang tải…'}</div></div>;
  if (!caps.enabled) return <div className={ui.root}><div className={ui.empty}>Công ty chưa bật Khách hàng (ERP Connect).</div></div>;
  if (!caps.canView && !caps.canChat) return <div className={ui.root}><div className={ui.empty}>Bạn chưa có quyền xem khách hàng.</div></div>;
  // Chỉ có quyền mời khách: chế độ thu gọn "khách của tôi" (không có Chờ nhận; API chỉ trả khách của mình). Đường vào chính của họ là khung Chat.
  const personal = !caps.canView;
  const tabs = personal ? TABS.filter((t) => t.key !== 'waiting') : TABS;

  const infoOpen = (infoPref ?? (wide ? 'open' : 'closed')) === 'open';
  const run = async (work: Promise<unknown>) => {
    setBusy(true);
    try {
      await work;
      setError(undefined);
      await loadList();
      if (active) setDetail(await staffApi.conversation(active));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Thao tác không thành công.');
    } finally {
      setBusy(false);
    }
  };
  const state = detail ? inboxState(detail) : undefined;
  const direct = detail?.kind === 'direct' && Boolean(detail.customer);
  const canTake = direct && !detail?.assignedUserId && (caps.canManageSharedInbox || caps.canManage || caps.canViewAll);
  const canResolve = direct && (caps.canManage || detail?.assignedUserId === meId);
  const knownCustomers = new Set(items.map((c) => c.customer?.id).filter(Boolean));
  const extra = others.filter((c) => !knownCustomers.has(c.id) && c.status === 'active');

  const detailName = detail ? connectDisplayName(detail) : 'Khách';
  const detailRealName = detail ? connectRealName(detail) : null;
  const header = (tools: { searching: boolean; toggleSearch: () => void; savedOpen?: boolean; toggleSaved?: () => void }) => detail ? (
    <div className={ui.topbar}>
      <button type="button" className={`${ui.icon} ${ui.back}`} aria-label="Quay lại danh sách" onClick={() => setActive(undefined)}><ArrowLeft size={18} /></button>
      <Avatar seed={detail.customer?.id ?? detail.id} name={detailRealName ?? detailName} size={34} />
      <div className={ui.who}>
        <b title={detailRealName ? `${detailName} (${detailRealName})` : detailName}>{detailName}</b>
        <span>{detail.kind === 'group' ? (detail.dissolvedAt ? 'Đã giải tán' : `${detail.memberCount} thành viên`) : detail.assignedName ? `Phụ trách: ${detail.assignedName}` : 'Chưa ai nhận'}</span>
      </div>
      {state && direct ? <span className={`${ui.pill} ${STATE_CLASS[state]} ${ui.hideNarrow}`}>{STATE_LABEL[state]}</span> : null}
      {state === 'waiting' && canTake ? <button type="button" className={`${ui.btn} ${ui.sm} ${ui.primary}`} disabled={busy} onClick={() => void run(staffApi.assign(detail.id, meId))}>Nhận</button> : null}
      {state === 'active' && canResolve ? <button type="button" className={`${ui.btn} ${ui.sm}`} disabled={busy} onClick={() => void run(staffApi.setStatus(detail.id, 'resolved'))}><Check size={15} /> Xong</button> : null}
      {state === 'done' && canResolve ? <button type="button" className={`${ui.btn} ${ui.sm}`} disabled={busy} title="Mở lại" aria-label="Mở lại" onClick={() => void run(staffApi.setStatus(detail.id, 'open'))}><RotateCcw size={15} /></button> : null}
      {call && (direct || (detail.kind === 'group' && !detail.dissolvedAt)) ? (
        <>
          <button type="button" className={ui.icon} aria-label="Gọi thoại" title={direct ? 'Gọi thoại' : 'Gọi nhóm'} onClick={() => void call({ side: 'staff', conversationId: detail.id, mode: 'voice', peerName: detailName })}><Phone size={18} /></button>
          <button type="button" className={`${ui.icon} ${ui.hideNarrow}`} aria-label="Gọi video" title="Gọi video" onClick={() => void call({ side: 'staff', conversationId: detail.id, mode: 'video', peerName: detailName })}><Video size={18} /></button>
        </>
      ) : !call && caps.canCall && direct ? (
        <button type="button" className={ui.icon} aria-label="Gọi khách" title="Gọi (link họp)" onClick={() => void startCustomerCall(backend, detail.id, detail.title ?? 'khách').catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Không gọi được.'))}><Phone size={18} /></button>
      ) : null}
      {!detail.dissolvedAt && (direct || detail.kind === 'group') ? <button type="button" className={`${ui.icon} ${ui.iconMuted} ${ui.hideNarrow}`} aria-label="Họp online" title="Họp online với khách (họp ngay, lên lịch họp)" onClick={() => setMeeting(true)}><Presentation size={18} /></button> : null}
      <button type="button" className={`${ui.icon} ${tools.searching ? '' : ui.iconMuted}`} aria-label="Tìm tin nhắn" title="Tìm tin nhắn trong cuộc trò chuyện" aria-pressed={tools.searching} onClick={tools.toggleSearch}><Search size={18} /></button>
      {tools.toggleSaved ? <button type="button" className={`${ui.icon} ${tools.savedOpen ? '' : ui.iconMuted} ${ui.hideNarrow}`} aria-label="Tin nhắn đã lưu" title="Tin nhắn đã lưu" aria-pressed={tools.savedOpen} onClick={tools.toggleSaved}><Star size={18} /></button> : null}
      <button type="button" className={`${ui.icon} ${infoOpen ? '' : ui.iconMuted}`} aria-label="Thông tin khách" title="Thông tin khách" aria-expanded={infoOpen} onClick={() => setInfoPref(infoOpen ? 'closed' : 'open')}><Info size={18} /></button>
    </div>
  ) : null;

  return (
    <div ref={rootRef} className={ui.root}>
      <div className={ui.layout} data-pane={active ? 'chat' : 'list'} data-info={active && detail && infoOpen ? 'open' : 'closed'}>
        <aside className={ui.list} aria-label="Danh sách khách">
          <div className={ui.listHead}>
            <label className={ui.search}>
              <Search size={15} aria-hidden="true" />
              <input aria-label="Tìm khách theo tên hoặc số điện thoại" placeholder="Tìm tên, SĐT" value={search} onChange={(e) => setSearch(e.target.value)} />
            </label>
            {caps.canInvite ? <button type="button" className={`${ui.btn} ${ui.sm} ${ui.primary}`} onClick={() => setDialog('invite')}><Plus size={15} /> Mời khách</button> : null}
            {work ? <button type="button" className={`${ui.icon} ${pane === 'links' ? '' : ui.iconMuted}`} aria-label="Liên kết từ chat" title="Liên kết từ chat: công việc, dự án, hợp đồng, hoá đơn, sự cố, hỗ trợ tạo từ tin nhắn" aria-pressed={pane === 'links'} onClick={() => setPane(pane === 'links' ? 'chats' : 'links')}><Link2 size={18} /></button> : null}
            {caps.canChat || caps.canManageGroups || caps.canConfigure || crmCaps?.canSendPromotions ? (
              <span style={{ position: 'relative' }} ref={moreRef}>
                <button type="button" className={`${ui.icon} ${ui.iconMuted}`} aria-label="Thêm" title="Thêm" aria-expanded={more} onClick={() => setMore((v) => !v)}><MoreHorizontal size={18} /></button>
                {more ? (
                  <div className={ui.menu} role="menu" aria-label="Thêm" style={{ top: 38, right: 0 }}>
                    {caps.canManageGroups ? <button type="button" role="menuitem" className={ui.menuItem} onClick={() => { setMore(false); setDialog('group'); }}><Users size={16} /> Tạo nhóm khách</button> : null}
                    {caps.canChat ? <button type="button" role="menuitem" className={ui.menuItem} onClick={() => { setMore(false); setDialog('saved'); }}><Star size={16} /> Tin nhắn đã lưu</button> : null}
                    {caps.canChat ? <button type="button" role="menuitem" className={ui.menuItem} onClick={() => { setMore(false); setDialog('quick-replies'); }}><MessageSquareText size={16} /> Mẫu trả lời nhanh</button> : null}
                    {caps.canConfigure ? <button type="button" role="menuitem" className={ui.menuItem} onClick={() => { setMore(false); setDialog('settings'); }}><Settings size={16} /> Cài đặt Khách hàng</button> : null}
                    {crmCaps?.canSendPromotions ? <button type="button" role="menuitem" className={ui.menuItem} onClick={() => { setMore(false); setDialog('promotions'); }}><Megaphone size={16} /> Thông báo khuyến mãi</button> : null}
                  </div>
                ) : null}
              </span>
            ) : null}
          </div>
          {pane === 'links' && work ? (
            <WorkHub onOpen={(link) => { setFocus(link.messageId ? { conversationId: link.conversationId, messageId: link.messageId } : undefined); setTab('all'); open(link.conversationId); }} />
          ) : (
          <>
          <div className={ui.chips} role="tablist" aria-label="Lọc khách">
            {tabs.map((t) => (
              <button key={t.key} type="button" role="tab" aria-selected={tab === t.key} className={ui.chip} onClick={() => setTab(t.key)}>
                {t.label}
                {t.key === 'waiting' && counts.waiting > 0 ? <i className={ui.chipCount}>{counts.waiting}</i> : null}
              </button>
            ))}
          </div>
          {error ? <p className={ui.err} role="alert" style={{ padding: '0 12px' }}>{error}</p> : null}
          <div className={ui.rows}>
            {loaded && items.length === 0 ? (
              <div className={ui.empty}>
                <span>{search ? 'Không tìm thấy' : tab === 'waiting' ? 'Không có khách chờ nhận' : tab === 'done' ? 'Chưa có cuộc nào xong' : 'Chưa có khách'}</span>
                {!search && tab === 'mine' && caps.canInvite ? <button type="button" className={`${ui.btn} ${ui.sm}`} onClick={() => setDialog('invite')}><Plus size={14} /> Mời khách</button> : null}
              </div>
            ) : null}
            {items.map((c) => {
              const s = inboxState(c);
              const last = c.lastMessage;
              const preview = last?.kind === 'system' ? connectSystemPreview(last, 'Thông báo của nhóm') : last ? `${last.senderId === meId ? 'Bạn: ' : ''}${last.isDeleted ? 'Tin đã thu hồi' : last.excerpt || (last.attachmentCount ? 'Tệp đính kèm' : '')}` : c.customer?.pending ? 'Chưa mở link' : '';
              return (
                <button key={c.id} type="button" className={`${ui.row} ${c.id === active ? ui.rowSel : ''} ${c.unreadCount > 0 ? ui.unread : ''}`} aria-current={c.id === active ? 'true' : undefined} onClick={() => open(c.id)}>
                  <Avatar seed={c.customer?.id ?? c.id} name={connectRealName(c) ?? connectDisplayName(c)} />
                  <span className={ui.rowText}>
                    <span className={ui.r1}><b title={connectRealName(c) ? `${connectDisplayName(c)} (${connectRealName(c)})` : undefined}>{connectDisplayName(c)}</b><span className={ui.time}>{shortTime(c.lastMessageAt ?? c.createdAt)}</span></span>
                    <span className={ui.r2}>
                      <span>{preview}</span>
                      {tab === 'all' && c.kind === 'direct' && s !== 'active' ? <span className={`${ui.pill} ${STATE_CLASS[s]}`}>{STATE_LABEL[s]}</span> : null}
                      {c.kind === 'group' ? <span className={`${ui.pill} ${ui.pPlain}`}>Nhóm</span> : null}
                      {c.unreadCount > 0 ? <span className={ui.badge}>{c.unreadCount > 99 ? '99+' : c.unreadCount}</span> : null}
                    </span>
                  </span>
                </button>
              );
            })}
            {extra.length > 0 ? (
              <>
                <div className={ui.sectionTitle}>Khách khác</div>
                {extra.map((c) => (
                  <button key={c.id} type="button" className={ui.row} onClick={() => void staffApi.openDirect(c.id).then((conv) => { open(conv.id); reload(); }).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Không nhắn riêng được.'))}>
                    <Avatar seed={c.id} name={c.displayName} />
                    <span className={ui.rowText}><span className={ui.r1}><b>{c.displayName}</b></span><span className={ui.r2}><span>Nhắn riêng</span></span></span>
                  </button>
                ))}
              </>
            ) : null}
          </div>
          </>
          )}
        </aside>

        <main className={ui.chat} aria-label="Khung chat">
          {active && detail ? (
            <div className={styles.vars} style={{ flex: 1, minHeight: 0, display: 'grid', gridTemplateRows: 'minmax(0, 1fr)', background: 'var(--bg)' }}>
              <StaffChatThread
                key={`${active}:${threadVersion}`}
                backend={backend}
                conversationId={active}
                meId={meId}
                meName={meName}
                title={detailName}
                header={header}
                onChanged={reload}
                onOpenErpPath={openErpPath}
                onOpenConversation={open}
                focusMessageId={focus?.conversationId === active ? focus.messageId : undefined}
                onOpenMessage={(conversationId, messageId) => {
                  setFocus({ conversationId, messageId });
                  open(conversationId);
                }}
              />
            </div>
          ) : (
            <div className={ui.empty} style={{ margin: 'auto' }}>{active ? 'Đang tải…' : 'Chọn một khách để trò chuyện'}</div>
          )}
        </main>

        {active && detail ? (
          <>
            <button type="button" className={ui.scrim} aria-label="Đóng thông tin" tabIndex={-1} onClick={() => setInfoPref('closed')} />
            <StaffInfo
              conversation={detail}
              caps={caps}
              meId={meId}
              meName={meName}
              labels={labels}
              backend={backend}
              onChanged={() => void run(Promise.resolve())}
              onOpen={open}
              onClose={wide ? undefined : () => setInfoPref('closed')}
              onLeft={() => { setActive(undefined); reload(); }}
              onCleared={() => setThreadVersion((value) => value + 1)}
              onOpenCrmBoard={(crmCustomerId) => setCrmBoard({ customerId: crmCustomerId, orderId: null })}
            />
          </>
        ) : null}
      </div>
      {dialog === 'invite' ? <QuickInviteDialog caps={caps} meName={meName} onClose={() => setDialog(undefined)} onInvited={reload} onOpenConversation={(id) => { setTab('mine'); open(id); reload(); }} /> : null}
      {dialog === 'settings' ? <SettingsDialog caps={caps} onClose={() => setDialog(undefined)} /> : null}
      {dialog === 'saved' ? (
        <Dialog label="Tin nhắn đã lưu" onClose={() => setDialog(undefined)} wide>
          <div style={{ padding: '0 16px 16px' }}>
            <SavedMessagesList
              kind="staff"
              meId={meId}
              onOpen={(conversationId, messageId) => {
                setDialog(undefined);
                setFocus({ conversationId, messageId });
                open(conversationId);
              }}
            />
          </div>
        </Dialog>
      ) : null}
      {dialog === 'quick-replies' ? <QuickRepliesManager onClose={() => setDialog(undefined)} /> : null}
      {dialog === 'promotions' && crmCaps?.canSendPromotions ? <PromotionComposerDialog onClose={() => setDialog(undefined)} /> : null}
      {crmBoard ? <CrmDashboardDialog crmCustomerId={crmBoard.customerId} initialOrderId={crmBoard.orderId} onClose={() => setCrmBoard(null)} onOpenConversation={(id) => { setTab('all'); open(id); }} /> : null}
      {dialog === 'group' ? <GroupDialog meId={meId} onClose={() => setDialog(undefined)} onCreated={(id) => { setTab('all'); open(id); reload(); }} /> : null}
      {meeting && detail ? <StaffMeetingDialog conversationId={detail.id} customerName={detailName} meId={meId} onClose={() => setMeeting(false)} /> : null}
    </div>
  );
}
