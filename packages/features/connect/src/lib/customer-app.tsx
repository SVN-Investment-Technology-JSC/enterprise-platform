'use client';

import { isPersonalSpaceCode, type ConnectConversationView, type CustomerSessionResponse, type UpdateConnectConversationRequest } from '@enterprise-platform/contracts-connect';
import {
  ChatIconButton,
  ChatConversationItem,
  ChatListNotice,
  ChatPageBody,
  ChatPageFrame,
  ChatSearchBox,
  ChatSidebar,
  ChatThreadEmpty,
  ChatThreadFrame,
  DeleteConversationDialog,
  draftPreviewText,
  isMutedNow,
  useDraftTexts,
} from '@enterprise-platform/feature-chat';
import { ArrowLeft, Bell, Building2, CheckCheck, LogIn, LogOut, MessageCircle, MonitorSmartphone, MoreVertical, ShieldCheck, UserPlus } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useConnectCallHandler, type ConnectCallHandler } from './call-slot';
import { accountAuthApi } from './account-auth-api';
import { ConnectApiError, createBackend, customerApi } from './connect-api';
import { ConnectThread } from './connect-thread';
import { ColleaguePendingNotice } from './colleagues-section';
import { useCustomerPlusMenu } from './customer-plus-menu';
import { PeerAvatar, useGroupAvatar } from './customer-avatars';
import cx from './customer-chat.module.css';
import { shownTitle, useCustomerConversationActions } from './customer-conversation-actions';
import { NotifyPrefs, NotifyPrompt, refreshBrowserSubscription, unsubscribeBrowserNotifications } from './customer-notify';
import { connectSystemPreview } from './display-name';
import { ClaimDialog, ClaimPrompt, InviteLanding, PortalHome } from './customer-account';
import { PersonalInviteLanding } from './personal/personal-invite';
import { PersonalPortalPage } from './personal/personal-space';
import { rememberTenant as remember } from './portal-local';
import styles from './connect.module.css';
import { useConnectRealtime } from './connect-realtime';
import { brandInitials, shortTime, useQr } from './ui-parts';
import ui from './ui.module.css';

export type PortalView = 'home' | 'invite' | 'chat' | 'pair' | 'approve' | 'handoff';

interface Props {
  readonly view: PortalView;
  readonly tenantCode?: string;
  readonly invitationCode?: string;
  /** Mã ghép từ QR (KHÔNG tự điền vào màn duyệt: người duyệt phải gõ lại mã). */
  readonly pairingCode?: string;
  /** Hội thoại mở sẵn (từ đường dẫn của thông báo đẩy `/<mã-dn>/chat/<id>`). */
  readonly conversationId?: string;
  /** Điều hướng của app chứa (Next router): giữ gói tính năng không phụ thuộc Next. */
  readonly navigate: (path: string) => void;
  /** Điều hướng THAY trang hiện tại (không để lại trang `/dang-nhap` trong lịch sử); vắng thì dùng `navigate`. */
  readonly replace?: (path: string) => void;
  /**
   * Trang đăng nhập CHUNG của SVN ERP (khác host cổng khách, máy chủ đọc từ cấu hình): khách đã đặt mật khẩu đăng nhập bằng số điện thoại ở đó như nhân viên,
   * xong thì tự về đúng doanh nghiệp ở cổng khách. Vắng thì ẩn nút "Đăng nhập".
   */
  readonly erpLoginUrl?: string;
  /** Nút gọi trong đầu khung chat của khách (phần gọi thật làm ở nơi khác); thiếu thì dùng hàm đã đăng ký, không có thì ẩn nút. */
  readonly onCall?: ConnectCallHandler;
}

const deviceName = () => (typeof navigator === 'undefined' ? 'Thiết bị mới' : `${navigator.platform || 'Thiết bị'} · ${navigator.userAgent.includes('Mobile') ? 'điện thoại' : 'máy tính'}`);

/** Giữ chỗ xuất cũ (index.ts, kiểm thử): loại máy và liên kết "Mở app" nay ở `portal-local.ts`. */
export { deviceKind, openAppHref } from './portal-local';

export function CustomerPortalApp({ view, tenantCode, invitationCode, conversationId, navigate, replace, erpLoginUrl, onCall }: Props) {
  // PWA: service worker của cổng (vỏ ngoại tuyến + nhận thông báo đẩy); lỗi đăng ký thì bỏ qua, cổng vẫn chạy bình thường.
  useEffect(() => {
    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) void navigator.serviceWorker.register('/connect-sw.js').catch(() => undefined);
  }, []);
  if (view === 'approve') return <Shell><div className={ui.panel}><ApproveBox /></div></Shell>;
  if (view === 'home') return <PortalHome navigate={navigate} erpLoginUrl={erpLoginUrl} />;
  if (view === 'handoff') return <Handoff navigate={navigate} replace={replace ?? navigate} erpLoginUrl={erpLoginUrl} />;
  // Vùng Cá nhân (phần W7, mã `ca-nhan`): không phải doanh nghiệp — trang mời và khung chat riêng.
  if (tenantCode && isPersonalSpaceCode(tenantCode)) {
    if (view === 'invite' && invitationCode) return <PersonalInviteLanding invitationCode={invitationCode} navigate={navigate} />;
    return <PersonalPortalPage conversationId={conversationId} navigate={navigate} />;
  }
  if (view === 'invite' && tenantCode && invitationCode) return <InviteLanding tenantCode={tenantCode} invitationCode={invitationCode} navigate={navigate} />;
  if (view === 'pair') return <Pair navigate={navigate} />;
  if (tenantCode) return <Chat tenantCode={tenantCode} initialConversationId={conversationId} navigate={navigate} erpLoginUrl={erpLoginUrl} onCall={onCall} />;
  return <PortalHome navigate={navigate} erpLoginUrl={erpLoginUrl} />;
}

function Shell({ children }: { children: ReactNode }) {
  return <main className={`${ui.root} ${ui.portal} ${styles.portal}`}>{children}</main>;
}

/** Nút "Đăng nhập" dẫn tới ô đăng nhập chung của SVN ERP (số điện thoại + mật khẩu đã đặt); xong thì tự về đúng doanh nghiệp ở cổng khách. */
function ErpLogin({ href, primary }: { href?: string; primary?: boolean }) {
  if (!href) return null;
  return (
    <div className={ui.stack} style={{ gap: 6 }}>
      <a className={`${ui.btn} ${primary ? ui.primary : ''} ${ui.lg}`} href={href}><LogIn size={17} aria-hidden="true" /> Đăng nhập</a>
      <span className={`${ui.small} ${ui.muted}`}>Đã đặt mật khẩu? Đăng nhập bằng số điện thoại và mật khẩu ở trang đăng nhập SVN ERP.</span>
    </div>
  );
}

/** `/dang-nhap#<mã>`: trang đăng nhập ERP chuyển khách sang cổng khách bằng mã dùng một lần (~60 giây) ở phần `#` (không gửi lên máy chủ web, không nằm trong lịch sử). */
export function handoffCode(hash: string): string {
  const raw = hash.replace(/^#/, '').trim();
  if (!raw) return '';
  const named = raw.includes('=') ? new URLSearchParams(raw).get('code') : null;
  try {
    return decodeURIComponent(named ?? raw).trim();
  } catch {
    return '';
  }
}

function Handoff({ navigate, replace, erpLoginUrl }: { navigate: (path: string) => void; replace: (path: string) => void; erpLoginUrl?: string }) {
  const [error, setError] = useState<string>();
  const started = useRef(false);
  useEffect(() => {
    // Chỉ đổi mã một lần (React chạy hiệu ứng hai lần ở chế độ phát triển; mã chỉ dùng được một lần).
    if (started.current) return;
    started.current = true;
    const code = handoffCode(window.location.hash);
    // Xoá mã khỏi thanh địa chỉ ngay (không để trong lịch sử, không lộ khi chụp màn hình hay chia sẻ link).
    window.history.replaceState(window.history.state, '', `${window.location.pathname}${window.location.search}`);
    if (!code) {
      setError('Liên kết đăng nhập không hợp lệ hoặc đã được dùng.');
      return;
    }
    // Mã một lần → phiên TÀI KHOẢN. Chỉ một doanh nghiệp: vào thẳng doanh nghiệp đó; nhiều: về trang chủ (vùng "Công việc").
    accountAuthApi
      .handoff(code)
      .then(async (session) => {
        const active = session.companies.filter((company) => company.status === 'active');
        if (active.length !== 1) return replace('/');
        const company = await accountAuthApi.companyToken(active[0].tenantCode);
        remember(company.profile.tenantCode, company.profile.tenantName);
        replace(`/${company.profile.tenantCode}`);
      })
      .catch((cause: unknown) => setError(cause instanceof ConnectApiError && cause.status < 500 ? 'Liên kết đăng nhập đã hết hạn hoặc đã được dùng. Vui lòng đăng nhập lại.' : cause instanceof Error ? cause.message : 'Không đăng nhập được.'));
  }, [replace]);
  return (
    <Shell>
      <div className={ui.landing}>
        <div className={ui.brand}>
          <span className={ui.logo}>SV</span>
          <h1>{error ? 'Chưa vào được' : 'Đang đăng nhập…'}</h1>
          {error ? <p className={ui.err} role="alert">{error}</p> : <span className={ui.brandSub}>Đang mở doanh nghiệp của bạn</span>}
        </div>
        {error ? (
          <>
            <div className={ui.grow} />
            <ErpLogin href={erpLoginUrl} primary />
            <button type="button" className={`${ui.btn} ${ui.lg}`} onClick={() => navigate('/')}>Về trang chủ</button>
          </>
        ) : null}
      </div>
    </Shell>
  );
}

/** So khớp tìm kiếm không phân biệt hoa thường và dấu ("hung" khớp "Hùng"). */
const fold = (value: string) => value.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase();

/** Dòng xem trước của một hội thoại trong danh sách: "Bạn: …", "<Tên>: …", ảnh/tệp, tin thu hồi. */
export function previewText(conversation: ConnectConversationView, meId: string): string {
  const last = conversation.lastMessage;
  if (!last) return 'Chưa có tin nhắn';
  if (last.kind === 'call') return last.excerpt || 'Cuộc gọi';
  if (last.kind === 'system') return connectSystemPreview(last, 'Thông báo của nhóm');
  const body = last.isDeleted ? 'Tin nhắn đã được thu hồi' : last.excerpt || (last.hasImage ? '[Hình ảnh]' : last.attachmentCount > 0 ? '[Tệp đính kèm]' : '');
  if (last.senderId === meId) return `Bạn: ${body}`;
  const name = conversation.people.find((p) => p.id === last.senderId)?.displayName;
  return name ? `${name}: ${body}` : body;
}

/** Thứ tự danh sách: hội thoại đã ghim lên đầu (ghim sau đứng trên), rồi theo tin mới nhất. */
export function sortConversations(list: readonly ConnectConversationView[]): ConnectConversationView[] {
  const at = (c: ConnectConversationView) => Date.parse(c.lastMessageAt ?? c.createdAt) || 0;
  return [...list].sort((a, b) => {
    const pa = a.pinnedAt ? Date.parse(a.pinnedAt) : 0;
    const pb = b.pinnedAt ? Date.parse(b.pinnedAt) : 0;
    if (pa !== pb) return pb - pa;
    return at(b) - at(a);
  });
}

/** Ảnh của một hội thoại trong danh sách: nhóm dùng ảnh nhóm, 1-1 là logo chữ của doanh nghiệp. */
function ListPicture({ conversation, tenantName }: { conversation: ConnectConversationView; tenantName: string }) {
  const group = conversation.kind === 'group';
  const src = useGroupAvatar(conversation.id, group && conversation.avatarVersion !== null, conversation.avatarVersion);
  const name = conversation.title ?? tenantName;
  return <PeerAvatar seed={group ? conversation.id : tenantName || conversation.id} name={name} src={group ? src : null} size={40} text={group ? undefined : brandInitials(name)} />;
}

/** Áp một thay đổi tuỳ chọn lên dòng ngay (trước khi máy chủ trả lời); `hidden` do nơi gọi bỏ dòng khỏi danh sách. */
export function patchConversation(conversation: ConnectConversationView, patch: UpdateConnectConversationRequest, now: Date = new Date()): ConnectConversationView {
  const next: { -readonly [K in keyof ConnectConversationView]: ConnectConversationView[K] } = { ...conversation };
  if (patch.pinned !== undefined) next.pinnedAt = patch.pinned ? now.toISOString() : null;
  if (patch.muted !== undefined) {
    next.muted = patch.muted;
    next.mutedUntil = patch.muted ? (patch.mutedUntil ?? null) : null;
  }
  if (patch.markedUnread !== undefined) next.markedUnread = patch.markedUnread;
  if (patch.alias !== undefined) next.alias = patch.alias ? patch.alias : null;
  return next;
}

/** Cuộc tính vào "Đánh dấu đã đọc tất cả": còn tin chưa đọc hoặc khách tự đánh dấu chưa đọc (kể cả cuộc đã tắt thông báo). */
export const unreadConversationCount = (list: readonly ConnectConversationView[]): number => list.filter((c) => c.unreadCount > 0 || c.markedUnread).length;

function Chat({ tenantCode, initialConversationId, navigate, erpLoginUrl, onCall }: { tenantCode: string; initialConversationId?: string; navigate: (path: string) => void; erpLoginUrl?: string; onCall?: ConnectCallHandler }) {
  const backend = useMemo(() => createBackend('customer'), []);
  const registered = useConnectCallHandler('customer');
  const call = onCall ?? registered;
  const [session, setSession] = useState<'loading' | 'out' | 'in'>('loading');
  const [me, setMe] = useState<{ id: string; displayName: string; hasAccount?: boolean }>();
  const [name, setName] = useState('');
  const [list, setList] = useState<readonly ConnectConversationView[]>();
  const [listError, setListError] = useState<string>();
  const [active, setActive] = useState<string>();
  const [query, setQuery] = useState('');
  const [screen, setScreen] = useState<'chat' | 'settings'>('chat');
  const [menu, setMenu] = useState(false);
  const [devices, setDevices] = useState<Awaited<ReturnType<typeof customerApi.sessions>>>([]);
  /** Báo kết quả thao tác trên danh sách (lỗi hoặc "Đã đánh dấu đã đọc…"). */
  const [notice, setNotice] = useState<{ text: string; alert: boolean }>();
  const [confirmingReadAll, setConfirmingReadAll] = useState(false);
  /** Hộp "Tạo tài khoản" (khách vào bằng link, chưa có tài khoản chung). */
  const [claimOpen, setClaimOpen] = useState(false);
  /** Tăng khi lịch sử cuộc đang mở vừa bị xoá: dựng lại khung chat để tải lại từ đầu. */
  const [threadEpoch, setThreadEpoch] = useState(0);
  const menuRef = useRef<HTMLDivElement>(null);
  const drafts = useDraftTexts(me?.id ?? '', 'chat');
  // "Tạo nhóm" (màn 6) và "Mời đồng nghiệp" (màn 5) của phần W3; phần W1 dùng cùng hook cho menu ＋.
  const loadListRef = useRef<(() => Promise<void>) | null>(null);
  const plus = useCustomerPlusMenu({ meName: me?.displayName ?? 'Bạn', onGroupCreated: (created) => { setActive(created.id); void loadListRef.current?.(); } });

  const loadList = useCallback(async () => {
    try {
      const result = await backend.conversations();
      setList(result.items);
      setListError(undefined);
      const wanted = initialConversationId ?? (typeof window === 'undefined' ? null : new URLSearchParams(window.location.search).get('c'));
      // Mở sẵn: hội thoại từ thông báo đẩy / đường dẫn; chỉ có một hội thoại thì mở luôn (khách thường chỉ chat với một doanh nghiệp).
      setActive((current) => current ?? result.items.find((item) => item.id === wanted)?.id ?? (result.items.length === 1 ? result.items[0]?.id : undefined));
    } catch (cause) {
      setListError(cause instanceof Error ? cause.message : 'Không tải được danh sách trò chuyện.');
    }
  }, [backend, initialConversationId]);
  const reload = useCallback(() => void loadList(), [loadList]);
  loadListRef.current = loadList;

  useEffect(() => {
    customerApi
      .me()
      .catch(async (cause: unknown) => {
        // Thẻ ngắn hạn hết hạn: thử làm mới bằng refresh token (cookie) trước khi coi là chưa đăng nhập.
        if (cause instanceof ConnectApiError && cause.status === 401) {
          await customerApi.refresh();
          return customerApi.me();
        }
        throw cause;
      })
      .catch(async () => {
        // Không có phiên của doanh nghiệp này nhưng đã đăng nhập TÀI KHOẢN chung đã nối doanh nghiệp: đổi thẻ (không đăng nhập lại).
        await accountAuthApi.companyToken(tenantCode);
        return customerApi.me();
      })
      .then(async (value) => {
        setMe(value);
        setSession('in');
        await loadList();
        const portal = await customerApi.portal(tenantCode).catch(() => undefined);
        if (portal) {
          remember(portal.tenantCode, portal.tenantName);
          setName(portal.tenantName);
        }
      })
      .catch(() => setSession('out'));
  }, [tenantCode, loadList]);
  useConnectRealtime('customer', reload, 30_000);
  // Đã cho phép thông báo từ trước: làm mới đăng ký của trình duyệt (khoá đổi, phiên mới) mà không hỏi lại.
  useEffect(() => {
    if (session === 'in') void refreshBrowserSubscription().catch(() => undefined);
  }, [session]);
  // Menu đóng khi bấm ra ngoài hoặc Esc.
  useEffect(() => {
    if (!menu) return undefined;
    const close = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (!menuRef.current?.contains(target) && !target?.closest?.('[data-menu-toggle]')) setMenu(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenu(false);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', onKey);
    };
  }, [menu]);
  // Thông báo thành công tự ẩn; lỗi giữ tới khi khách đóng.
  useEffect(() => {
    if (!notice || notice.alert) return undefined;
    const timer = setTimeout(() => setNotice(undefined), 4_000);
    return () => clearTimeout(timer);
  }, [notice]);
  const sorted = useMemo(() => sortConversations(list ?? []), [list]);
  const tenantName = name || tenantCode;

  const actions = useCustomerConversationActions({
    realNameOf: (conversation) => conversation.title ?? tenantName,
    markRead: (conversationId) => backend.markRead(conversationId),
    onPatched: (conversationId, patch) => {
      setList((current) => current?.map((c) => (c.id === conversationId ? patchConversation(c, patch) : c)));
      // Đánh dấu chưa đọc cuộc đang mở: đóng khung để dấu chưa đọc còn đó (mở lại là đọc).
      if (patch.markedUnread) setActive((current) => (current === conversationId ? undefined : current));
    },
    onRemoved: (conversationId) => {
      setList((current) => current?.filter((c) => c.id !== conversationId));
      setActive((current) => (current === conversationId ? undefined : current));
    },
    onChanged: (conversationId, action) => {
      if (action === 'clear' && conversationId === active) setThreadEpoch((value) => value + 1);
      reload();
    },
    onError: (text) => setNotice({ text, alert: true }),
  });
  const unreadCount = unreadConversationCount(list ?? []);
  const readAll = async () => {
    const { count } = await customerApi.readAll();
    setNotice({ text: count > 0 ? `Đã đánh dấu đã đọc ${count} cuộc trò chuyện.` : 'Không còn cuộc trò chuyện chưa đọc.', alert: false });
    reload();
  };

  if (session === 'loading') return <Shell><div className={ui.landing}><div className={ui.brand}><span className={ui.muted}>Đang tải…</span></div></div></Shell>;
  if (session === 'out' || !me) {
    return (
      <Shell>
        <div className={ui.landing}>
          <div className={ui.brand}><span className={ui.logo}>SV</span><h1>Bạn chưa vào doanh nghiệp này</h1><span className={ui.brandSub}>Mở lại link hoặc quét lại QR của doanh nghiệp</span></div>
          <div className={ui.grow} />
          <ErpLogin href={erpLoginUrl} primary />
          <button type="button" className={`${ui.btn} ${ui.lg}`} onClick={() => navigate('/ghep')}><MonitorSmartphone size={17} /> Ghép thiết bị bằng mã</button>
        </div>
      </Shell>
    );
  }
  const current = sorted.find((c) => c.id === active);
  const openSettings = () => {
    setMenu(false);
    setScreen('settings');
    void customerApi.sessions().then(setDevices).catch(() => undefined);
  };

  if (screen === 'settings') {
    return (
      <Shell>
        <div className={ui.portalChat}>
          <div className={ui.topbar}>
            <button type="button" className={ui.icon} aria-label="Quay lại" onClick={() => setScreen('chat')}><ArrowLeft size={18} /></button>
            <div className={ui.who}><b>Thông báo, thiết bị</b><span>{tenantName}</span></div>
          </div>
          <div className={ui.panel}>
            <div className={styles.vars} style={{ display: 'grid', gap: 12 }}>
              <NotifyPrefs zaloAvailable={false} />
              <ApproveBox />
              {devices.map((d) => (
                <div key={d.id} className={styles.card}>
                  <strong>{d.platform}{d.current ? ' (máy này)' : ''}</strong>
                  <span className={styles.muted}>{d.userAgent.slice(0, 80)}</span>
                  {!d.current ? <button type="button" className={styles.btn} onClick={() => void customerApi.revokeSession(d.id).then(() => customerApi.sessions().then(setDevices))}>Đăng xuất thiết bị này</button> : null}
                </div>
              ))}
            </div>
          </div>
        </div>
      </Shell>
    );
  }

  const realName = (c: ConnectConversationView) => c.title ?? tenantName;
  const needle = fold(query.trim());
  // Tìm theo cả tên gợi nhớ lẫn tên thật và tên người trong cuộc.
  const shown = needle ? sorted.filter((c) => fold(`${c.alias ?? ''} ${realName(c)} ${c.people.map((p) => p.displayName).join(' ')}`).includes(needle)) : sorted;
  const head = (
    <div className={cx.sideHead}>
      <PeerAvatar seed={tenantCode} name={tenantName} text={brandInitials(tenantName)} size={36} />
      <div className={cx.sideTitle}>
        <b>Tin nhắn</b>
        <span>{tenantName}</span>
      </div>
      <ChatIconButton label="Tuỳ chọn" expanded={menu} data-menu-toggle="" onClick={() => setMenu((value) => !value)}>
        <MoreVertical aria-hidden="true" />
      </ChatIconButton>
      {menu ? (
        <div className={cx.menu} role="menu" aria-label="Tuỳ chọn" ref={menuRef}>
          <button
            type="button"
            role="menuitem"
            className={cx.menuItem}
            disabled={unreadCount === 0}
            onClick={() => {
              setMenu(false);
              // Nhiều cuộc thì hỏi lại cho chắc; chỉ một cuộc thì làm luôn (như chat nội bộ).
              if (unreadCount > 1) setConfirmingReadAll(true);
              else void readAll().catch((cause: unknown) => setNotice({ text: cause instanceof Error ? cause.message : 'Không đánh dấu đã đọc tất cả được.', alert: true }));
            }}
          >
            <CheckCheck aria-hidden="true" /> Đánh dấu đã đọc tất cả
          </button>
          {plus.items.map((item) => (
            <button key={item.key} type="button" role="menuitem" className={cx.menuItem} onClick={() => { setMenu(false); item.onSelect(); }}>{item.icon} {item.label}</button>
          ))}
          <button type="button" role="menuitem" className={cx.menuItem} onClick={openSettings}><Bell aria-hidden="true" /> Thông báo, thiết bị</button>
          {me.hasAccount === false ? <button type="button" role="menuitem" className={cx.menuItem} onClick={() => { setMenu(false); setClaimOpen(true); }}><UserPlus aria-hidden="true" /> Tạo tài khoản</button> : null}
          <button type="button" role="menuitem" className={cx.menuItem} onClick={() => { setMenu(false); navigate('/'); }}><Building2 aria-hidden="true" /> Doanh nghiệp khác</button>
          <button type="button" role="menuitem" className={cx.menuItem} onClick={() => void unsubscribeBrowserNotifications().catch(() => undefined).then(() => customerApi.logout()).then(() => navigate('/'))}><LogOut aria-hidden="true" /> Đăng xuất</button>
        </div>
      ) : null}
    </div>
  );

  return (
    <main className={`${ui.root} ${cx.app}`}>
      <ChatPageFrame label={`Trò chuyện với ${tenantName}`}>
        <ChatPageBody threadOpen={Boolean(current)}>
          <ChatSidebar
            label="Cuộc trò chuyện"
            head={
              <>
                {head}
                <div className={cx.prompt}><NotifyPrompt tenantName={tenantName} tenantCode={tenantCode} /></div>
                <div className={cx.prompt}><ClaimPrompt tenantCode={tenantCode} accountId={me.id} hasAccount={me.hasAccount} onOpen={() => setClaimOpen(true)} /></div>
              </>
            }
            tools={<ChatSearchBox value={query} onChange={setQuery} placeholder="Tìm cuộc trò chuyện..." label="Tìm cuộc trò chuyện" />}
          >
            {notice ? (
              <ChatListNotice alert={notice.alert}>
                {notice.text}{' '}
                <button type="button" className={ui.link} onClick={() => setNotice(undefined)}>Đóng</button>
              </ChatListNotice>
            ) : null}
            <ColleaguePendingNotice onApproved={reload} />
            {!list && !listError ? <ChatListNotice>Đang tải…</ChatListNotice> : null}
            {listError && !list ? (
              <ChatListNotice alert>
                {listError}{' '}
                <button type="button" className={ui.link} onClick={reload}>Thử lại</button>
              </ChatListNotice>
            ) : null}
            {list && list.length === 0 ? <ChatListNotice>Chưa có cuộc trò chuyện. Mở link hoặc quét QR của doanh nghiệp để bắt đầu.</ChatListNotice> : null}
            {list && list.length > 0 && shown.length === 0 ? <ChatListNotice>Không thấy cuộc trò chuyện nào khớp “{query.trim()}”.</ChatListNotice> : null}
            {shown.map((c) => {
              const title = shownTitle(c, realName(c));
              const open = c.id === active;
              const draft = open ? undefined : drafts.get(c.id);
              return (
                <ChatConversationItem
                  key={c.id}
                  avatar={<ListPicture conversation={c} tenantName={tenantName} />}
                  title={title}
                  titleHint={title !== realName(c) ? `${title} (${realName(c)})` : undefined}
                  time={shortTime(c.lastMessageAt ?? c.createdAt)}
                  preview={previewText(c, me.id)}
                  draft={draft === undefined ? undefined : draftPreviewText(draft)}
                  unread={open ? 0 : c.unreadCount}
                  markedUnread={!open && Boolean(c.markedUnread)}
                  active={open}
                  muted={isMutedNow(c)}
                  pinned={Boolean(c.pinnedAt)}
                  onOpen={() => setActive(c.id)}
                  menu={() => actions.menuFor(c)}
                />
              );
            })}
          </ChatSidebar>
          {current ? (
            <ConnectThread
              key={`${current.id}:${threadEpoch}`}
              backend={backend}
              conversation={current}
              meId={me.id}
              tenantName={tenantName}
              forwardTargets={sorted}
              onBack={() => setActive(undefined)}
              onCall={call ? (mode, peerName) => void call({ side: 'customer', conversationId: current.id, mode, peerName, tenantCode }) : undefined}
              onChanged={reload}
              onLeft={() => {
                setActive(undefined);
                reload();
              }}
            />
          ) : (
            <ChatThreadFrame label="Chưa chọn cuộc trò chuyện">
              <ChatThreadEmpty icon={<MessageCircle aria-hidden="true" />} title={list && list.length === 0 ? 'Chưa có cuộc trò chuyện' : 'Chọn một cuộc trò chuyện'}>
                {list && list.length === 0 ? `Khi ${tenantName} nhắn cho bạn, cuộc trò chuyện sẽ hiện ở đây.` : 'Chọn một cuộc trò chuyện ở cột bên trái để xem tin nhắn.'}
              </ChatThreadEmpty>
            </ChatThreadFrame>
          )}
        </ChatPageBody>
      </ChatPageFrame>
      {actions.dialogs}
      {claimOpen ? (
        <ClaimDialog
          displayName={me.displayName}
          onClose={() => setClaimOpen(false)}
          onDone={() => {
            setClaimOpen(false);
            setMe({ ...me, hasAccount: true });
            setNotice({ text: 'Đã tạo tài khoản. Lần sau đăng nhập bằng số điện thoại và mật khẩu.', alert: false });
          }}
        />
      ) : null}
      {plus.dialogs}
      {confirmingReadAll ? (
        <DeleteConversationDialog
          title="Đánh dấu đã đọc tất cả?"
          name={`${unreadCount} cuộc trò chuyện`}
          description="Mọi cuộc trò chuyện chưa đọc, kể cả cuộc đã tắt thông báo và cuộc bạn đánh dấu chưa đọc, sẽ chuyển sang đã đọc."
          confirmLabel="Đánh dấu đã đọc"
          busyLabel="Đang đánh dấu…"
          errorFallback="Không đánh dấu đã đọc tất cả được."
          danger={false}
          onConfirm={readAll}
          onClose={() => setConfirmingReadAll(false)}
        />
      ) : null}
    </main>
  );
}

/** Máy đang đăng nhập duyệt máy mới: nhập mã hiện trên máy mới, xem tên máy rồi mới đồng ý. */
function ApproveBox() {
  // Người duyệt PHẢI GÕ LẠI mã ngắn đang hiện trên máy mới (không tự điền từ link/QR), nên không ai duyệt được máy lạ chỉ bằng cách bấm một đường link.
  const [code, setCode] = useState('');
  const [info, setInfo] = useState<{ deviceName: string; userAgent: string; ipHint: string; createdAt: string }>();
  const [message, setMessage] = useState<string>();
  return (
    <div className={styles.vars}>
      <div className={styles.card}>
        <strong><ShieldCheck size={16} /> Đăng nhập máy khác</strong>
        <p className={styles.err} style={{ padding: 0 }} role="note">Chỉ duyệt máy của chính bạn.</p>
        <label className={styles.field}><span>Gõ mã hiện trên máy mới</span><input value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} maxLength={9} autoCapitalize="characters" autoComplete="off" /></label>
        {!info ? <button type="button" className={styles.btn} disabled={code.replace(/[^A-Z0-9]/g, '').length !== 8} onClick={() => void customerApi.pairingInfo(code).then(setInfo).catch((e: unknown) => setMessage(e instanceof Error ? e.message : 'Mã không đúng.'))}>Kiểm tra mã</button> : (
          <>
            <div className={styles.bar} style={{ display: 'grid' }}>
              <span>Máy: <strong>{info.deviceName}</strong></span>
              <span>{info.userAgent.slice(0, 80)}</span>
              <span>Địa chỉ: {info.ipHint || 'không rõ'} · {new Date(info.createdAt).toLocaleTimeString('vi-VN')}</span>
            </div>
            <p>Cho phép máy này vào tài khoản của bạn?</p>
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" className={`${styles.btn} ${styles.btnPrimary}`} onClick={() => void customerApi.pairingDecide(code, true).then(() => { setMessage('Đã cho phép. Máy mới sẽ tự vào.'); setInfo(undefined); setCode(''); })}>Cho phép</button>
              <button type="button" className={styles.btn} onClick={() => void customerApi.pairingDecide(code, false).then(() => { setMessage('Đã từ chối.'); setInfo(undefined); setCode(''); })}>Từ chối</button>
            </div>
          </>
        )}
        {message ? <p role="status">{message}</p> : null}
      </div>
    </div>
  );
}

/** Máy MỚI: hiện QR và mã ngắn, chờ máy cũ duyệt (hạn ~2 phút), rồi vào đúng tài khoản. */
function Pair({ navigate }: { navigate: (path: string) => void }) {
  const [state, setState] = useState<{ code: string; pairingId: string; pollSecret: string; expiresAt: number }>();
  const [status, setStatus] = useState<string>('Đang tạo mã…');
  const qr = useQr(state && typeof window !== 'undefined' ? `${window.location.origin}/ghep/${state.code}` : undefined, 360);
  const start = useCallback(async () => {
    const started = await customerApi.pairingStart(deviceName());
    setState({ code: started.code, pairingId: started.pairingId, pollSecret: started.pollSecret, expiresAt: Date.now() + started.expiresInSeconds * 1000 });
    setStatus('Trên máy đang đăng nhập: mở Tuỳ chọn → Thông báo, thiết bị, rồi nhập mã bên dưới.');
  }, []);
  useEffect(() => {
    void start().catch((cause: unknown) => setStatus(cause instanceof Error ? cause.message : 'Không tạo được mã.'));
  }, [start]);
  useEffect(() => {
    if (!state) return;
    const timer = setInterval(() => {
      void customerApi.pairingClaim(state.pairingId, state.pollSecret).then((result) => {
        if (result.status === 'approved' && result.session) {
          clearInterval(timer);
          navigate(`/${(result.session as CustomerSessionResponse).profile.tenantCode}`);
        } else if (result.status === 'denied') {
          clearInterval(timer);
          setStatus('Máy kia đã từ chối.');
        } else if (result.status === 'expired') {
          clearInterval(timer);
          setStatus('Mã đã hết hạn.');
        }
      }).catch(() => undefined);
    }, 2000);
    return () => clearInterval(timer);
  }, [state, navigate]);
  return (
    <Shell>
      <div className={ui.landing}>
        <div className={ui.brand}><h1>Ghép thiết bị</h1></div>
        {state ? (
          <div className={ui.desk}>
            {qr ? <img className={ui.deskQr} src={qr} alt="Mã QR ghép thiết bị" width={210} height={210} /> : null}
            <p style={{ fontSize: 24, letterSpacing: 4, fontWeight: 700, margin: 0 }}>{state.code.slice(0, 4)} {state.code.slice(4)}</p>
          </div>
        ) : null}
        <p className={ui.brandSub}>{status}</p>
        <button type="button" className={`${ui.btn}`} onClick={() => void start()}>Tạo mã mới</button>
      </div>
    </Shell>
  );
}
