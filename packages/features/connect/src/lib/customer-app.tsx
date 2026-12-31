'use client';

import { CONNECT_PARTNER_ACCEPT_PATH, isPersonalSpaceCode, partnerAcceptHash, termsAcceptanceRequired, type ConnectAccountMeResponse, type ConnectConversationView, type ConnectCustomerSpace, type ConnectCustomerTab, type ConnectPortalInfo, type ConnectPortalTheme, type CustomerSessionResponse, type UpdateConnectConversationRequest } from '@enterprise-platform/contracts-connect';
import {
  ChatConversationItem,
  ChatListNotice,
  ChatPageBody,
  ChatPageFrame,
  ChatSidebar,
  ChatThreadEmpty,
  ChatThreadFrame,
  draftPreviewText,
  isMutedNow,
  useDraftTexts,
  ChatGlobalSearchResults,
  ChatSearchSectionHead,
  ChatSearchTabs,
  isGlobalSearchQuery,
  type ChatSearchLabels,
  type ChatSearchTab,
} from '@enterprise-platform/feature-chat';
import { Download, LogIn, MessageCircle, MonitorSmartphone, Package, Plus, ShieldCheck, Smartphone, Users } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { accountApi } from './account-settings-api';
import { accountAuthApi, companyHomePath } from './account-auth-api';
import { useConnectCallHandler, type ConnectCallHandler } from './call-slot';
import { ConnectApiError, createBackend, customerApi, isAccountRequired, isPasswordRequired } from './connect-api';
import { ConnectThread } from './connect-thread';
import { useGroupAvatar } from './customer-avatars';
import cx from './customer-chat.module.css';
import { CustomerContacts, knownStaff } from './customer-contacts';
import { shownTitle, useCustomerConversationActions } from './customer-conversation-actions';
import { cxT, CxLangProvider, rememberLang, storedLang, type CxKey, type CxLang } from './customer-i18n';
import { NotifyPrompt, refreshBrowserSubscription, unsubscribeBrowserNotifications } from './customer-notify';
import { CUSTOMER_OPEN_ORDER_EVENT, CustomerPortalContext, customerOrderIdFromPath, type CustomerPortalSlots, type CustomerPortalValue } from './customer-portal-context';
import { connectSystemPreview } from './display-name';
import { ClaimGate, InviteAccountFlow, PasswordGate, TermsGate, useInviteAutoLink } from './customer-account';
import { CustomerSettings, type SettingsPage } from './customer-settings';
import { CompanyList, CustomerShellFrame, CxAvatar, CxChatTools, CxEmpty, CxMenu, CxMenuItem, CxTopBar } from './customer-shell';
import { CxThemeProvider, CxThemeScope, knownPortalTheme, rememberPortalTheme, useCxThemeRoot } from './customer-theme';
import cxs from './customer-shell.module.css';
import styles from './connect.module.css';
import { useConnectRealtime } from './connect-realtime';
import { Avatar, brandInitials, Dialog, shortTime, useQr } from './ui-parts';
import ui from './ui.module.css';
import { connectSearchProvider, ConnectSearchExtras } from './message-search';
import { messageActionsApi } from './message-actions-api';
import { SavedMessagesList } from './saved-messages';
// Vùng Cá nhân (phần W7): trang mời và khung chat riêng cho các đường dẫn `/ca-nhan…` (đích thông báo đẩy, deep link).
import { PersonalInviteLanding } from './personal/personal-invite';
import { PersonalPortalPage } from './personal/personal-space';

export type PortalView = 'home' | 'invite' | 'chat' | 'pair' | 'approve' | 'handoff';

interface Props {
  readonly view: PortalView;
  readonly tenantCode?: string;
  readonly invitationCode?: string;
  /** Mã ghép từ QR (KHÔNG tự điền vào màn duyệt: người duyệt phải gõ lại mã). */
  readonly pairingCode?: string;
  /** Hội thoại mở sẵn (từ đường dẫn của thông báo đẩy `/<mã-dn>/chat/<id>`). */
  readonly conversationId?: string;
  /** Đơn mở sẵn ở tab "Đơn hàng" (đường dẫn thẻ chat `/<mã-dn>/don-hang/<id>`, W4). */
  readonly orderId?: string;
  /** Điều hướng của app chứa (Next router): giữ gói tính năng không phụ thuộc Next. */
  readonly navigate: (path: string) => void;
  /** Điều hướng THAY trang hiện tại (không để lại trang `/dang-nhap` trong lịch sử); vắng thì dùng `navigate`. */
  readonly replace?: (path: string) => void;
  /**
   * Trang đăng nhập CHUNG của SVN ERP (khác host cổng khách, máy chủ đọc từ cấu hình): khách đã đặt mật khẩu đăng nhập bằng số điện thoại ở đó như nhân viên,
   * xong thì tự về đúng doanh nghiệp ở cổng khách. Vắng thì ẩn nút "Đăng nhập".
   */
  readonly erpLoginUrl?: string;
  /**
   * Địa chỉ ERP (vd. `https://erp.svndts.com`): trang mời có nút "Vào bằng tài khoản ERP" (nhân viên ERP của công ty khác vào bằng chính tài khoản ERP, mở
   * `<ERP>/connect/nhan-loi-moi#...`). Vắng thì ẩn nút.
   */
  readonly erpOrigin?: string;
  /** Nút gọi trong đầu khung chat của khách (phần gọi thật làm ở nơi khác); thiếu thì dùng hàm đã đăng ký, không có thì ẩn nút. */
  readonly onCall?: ConnectCallHandler;
  /** Nội dung các phần khác cắm vào vỏ cổng (Đơn hàng, Cá nhân, Đồng nghiệp, Bạn bè, mục menu ＋, Tạo tài khoản): `customer-portal-context.tsx`. */
  readonly slots?: CustomerPortalSlots;
}

const WALLET_KEY = 'connect.tenants';

/** "Ví" cục bộ chỉ nhớ TÊN doanh nghiệp đã vào trên máy này để gợi ý (không chứa thẻ/bí mật). */
function remember(code: string, name: string): void {
  try {
    const list = JSON.parse(localStorage.getItem(WALLET_KEY) ?? '[]') as Array<{ code: string; name: string }>;
    localStorage.setItem(WALLET_KEY, JSON.stringify([{ code, name }, ...list.filter((x) => x.code !== code)].slice(0, 12)));
  } catch {
    /* trình duyệt chặn lưu trữ: bỏ qua */
  }
}

function recalled(): Array<{ code: string; name: string }> {
  try {
    return JSON.parse(localStorage.getItem(WALLET_KEY) ?? '[]') as Array<{ code: string; name: string }>;
  } catch {
    return [];
  }
}

const deviceName = () => (typeof navigator === 'undefined' ? 'Thiết bị mới' : `${navigator.platform || 'Thiết bị'} · ${navigator.userAgent.includes('Mobile') ? 'điện thoại' : 'máy tính'}`);

/** Loại máy của khách: chọn nút cửa hàng và cách mở app. */
export function deviceKind(ua: string): 'android' | 'ios' | 'desktop' {
  if (/Android/i.test(ua)) return 'android';
  if (/iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && /Mobile/i.test(ua))) return 'ios';
  return 'desktop';
}

/**
 * Liên kết "Mở app" đúng lời mời: Android dùng `intent://` có gói app (chưa cài thì về CH Play), iOS dùng chính đường dẫn https (Universal Link; Safari còn có
 * thanh "Mở trong app" của trang). Máy tính: không có.
 */
export function openAppHref(device: 'android' | 'ios' | 'desktop', href: string, app: ConnectPortalInfo['app']): string | null {
  if (!href) return null;
  if (device === 'android' && app.androidPackage) {
    const fallback = app.androidUrl ? `S.browser_fallback_url=${encodeURIComponent(app.androidUrl)};` : '';
    return `intent://${href.replace(/^https?:\/\//, '')}#Intent;scheme=https;package=${app.androidPackage};${fallback}end`;
  }
  if (device === 'ios') return href;
  return null;
}

export function CustomerPortalApp({ view, tenantCode, invitationCode, conversationId, orderId, navigate, replace, erpLoginUrl, erpOrigin, onCall, slots }: Props) {
  // PWA: service worker của cổng (vỏ ngoại tuyến + nhận thông báo đẩy); lỗi đăng ký thì bỏ qua, cổng vẫn chạy bình thường.
  useEffect(() => {
    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) void navigator.serviceWorker.register('/connect-sw.js').catch(() => undefined);
  }, []);
  if (view === 'approve') return <Shell><div className={ui.panel}><ApproveBox /></div></Shell>;
  if (view === 'home') return <HomeGate navigate={navigate} replace={replace ?? navigate} erpLoginUrl={erpLoginUrl} onCall={onCall} slots={slots} />;
  if (view === 'handoff') return <Handoff navigate={navigate} replace={replace ?? navigate} erpLoginUrl={erpLoginUrl} />;
  // Vùng Cá nhân (phần W7, mã `ca-nhan`): không phải doanh nghiệp — trang mời và khung chat riêng (đích thông báo đẩy `/ca-nhan/chat/<id>`, `/ca-nhan/moi|nhom/<mã>`).
  if (tenantCode && isPersonalSpaceCode(tenantCode)) {
    if (view === 'invite' && invitationCode) return <PersonalInviteLanding invitationCode={invitationCode} navigate={navigate} />;
    return <PersonalPortalPage conversationId={conversationId} navigate={navigate} />;
  }
  if (view === 'invite' && tenantCode && invitationCode) return <Invite tenantCode={tenantCode} invitationCode={invitationCode} navigate={navigate} erpOrigin={erpOrigin} />;
  if (view === 'pair') return <Pair navigate={navigate} />;
  if (tenantCode) return <PortalShell tenantCode={tenantCode} initialConversationId={conversationId} initialOrderId={orderId} navigate={navigate} replace={replace ?? navigate} erpLoginUrl={erpLoginUrl} onCall={onCall} slots={slots} />;
  return <HomeGate navigate={navigate} replace={replace ?? navigate} erpLoginUrl={erpLoginUrl} onCall={onCall} slots={slots} />;
}

/** Trang đích/đăng nhập/ghép máy/mời của cổng: giao diện ERP của doanh nghiệp đang mở (chưa biết công ty: mặc định ERP), luôn nền sáng như ERP. */
function Shell({ children }: { children: ReactNode }) {
  const theme = useCxThemeRoot();
  return <main className={`${ui.root} ${ui.portal} ${styles.portal} ${theme.className}`} style={theme.style}>{children}</main>;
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
    // Mã một lần → phiên TÀI KHOẢN dùng chung (W0). Chỉ một doanh nghiệp đang hoạt động: đổi thẻ vào thẳng; nhiều/không có: về trang chủ (vùng "Công việc").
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

function Home({ navigate, erpLoginUrl }: { navigate: (path: string) => void; erpLoginUrl?: string }) {
  const [code, setCode] = useState('');
  const known = useMemo(() => (typeof window === 'undefined' ? [] : recalled()), []);
  return (
    <Shell>
      <div className={ui.landing}>
        <div className={ui.brand}>
          <span className={ui.logo}>SV</span>
          <h1>ERP Connect</h1>
        </div>
        {known.length > 0 ? (
          <div className={ui.stack} style={{ textAlign: 'left' }}>
            {known.map((item) => (
              <button key={item.code} type="button" className={ui.row} style={{ borderRadius: 12 }} onClick={() => navigate(`/${item.code}`)}>
                <Avatar seed={item.code} name={item.name} />
                <span className={ui.rowText}><span className={ui.r1}><b>{item.name}</b></span></span>
              </button>
            ))}
          </div>
        ) : null}
        <form className={ui.form} onSubmit={(e) => { e.preventDefault(); if (code.trim()) navigate(`/${code.trim().toLowerCase()}`); }}>
          <label className={ui.field}><span className={ui.label}>Mã doanh nghiệp</span><input className={ui.input} value={code} onChange={(e) => setCode(e.target.value)} placeholder="ví dụ: cong-ty-a" autoCapitalize="none" autoCorrect="off" /></label>
          <button type="submit" className={`${ui.btn} ${ui.primary}`} disabled={!code.trim()}>Vào</button>
        </form>
        <div className={ui.grow} />
        <ErpLogin href={erpLoginUrl} primary />
        <button type="button" className={ui.link} onClick={() => navigate('/ghep')}><MonitorSmartphone size={15} /> Đăng nhập bằng mã từ máy khác</button>
      </div>
    </Shell>
  );
}

/**
 * Trang mời (link cá nhân, QR công ty, link nhóm, mời đồng nghiệp, mã gõ tay). App là chính: điện thoại có nút "Tải app" (đúng cửa hàng theo máy), "Đã có app? Mở app"
 * (mở đúng lời mời trong app) và "Tiếp tục trên trình duyệt"; máy tính hiện QR để quét bằng điện thoại và nút chat trên trình duyệt.
 * Trình duyệt ĐÃ đăng nhập tài khoản: áp lời mời và vào thẳng chat, không hỏi gì. Chưa đăng nhập: xác nhận số → nhập/đặt mật khẩu (`InviteAccountFlow`) → vào chat.
 * Không còn đường vào chat không mật khẩu.
 */
/**
 * Link "Vào bằng tài khoản ERP" của trang mời: trang ERP nhận lời mời với `#<mã-dn>/<moi|chung|nhom>/<mã>[/qr]` (phần `#` không gửi lên máy chủ nào). Loại link và lối vào
 * (`?v=qr`) lấy từ đường dẫn đang mở; vắng ERP thì null.
 */
export function erpAcceptHref(erpOrigin: string | undefined, tenantCode: string, invitationCode: string, location: { pathname: string; search: string }): string | null {
  if (!erpOrigin) return null;
  const kind = /^\/[^/]+\/(moi|chung|nhom)\//.exec(location.pathname)?.[1] as 'moi' | 'chung' | 'nhom' | undefined;
  const via = new URLSearchParams(location.search).get('v') === 'qr' ? 'qr' : 'link';
  return `${erpOrigin.replace(/\/+$/, '')}${CONNECT_PARTNER_ACCEPT_PATH}${partnerAcceptHash(tenantCode, kind ?? 'moi', invitationCode, via)}`;
}

function Invite({ tenantCode, invitationCode, navigate, erpOrigin }: { tenantCode: string; invitationCode: string; navigate: (path: string) => void; erpOrigin?: string }) {
  const [info, setInfo] = useState<Awaited<ReturnType<typeof customerApi.portal>>>();
  const [error, setError] = useState<string>();
  const [browser, setBrowser] = useState(false);
  const [href, setHref] = useState('');
  const [device, setDevice] = useState<'android' | 'ios' | 'desktop'>('desktop');
  const [erpHref, setErpHref] = useState<string | null>(null);
  useEffect(() => {
    setHref(window.location.href);
    setDevice(deviceKind(navigator.userAgent));
    setErpHref(erpAcceptHref(erpOrigin, tenantCode, invitationCode, window.location));
  }, [erpOrigin, tenantCode, invitationCode]);
  useEffect(() => {
    customerApi
      .portal(tenantCode, invitationCode)
      .then((value) => {
        rememberPortalTheme(tenantCode, value.theme);
        setInfo(value);
      })
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Không mở được lời mời.'));
  }, [tenantCode, invitationCode]);
  const entered = (joinedConversationId?: string | null) => {
    remember(tenantCode, info?.tenantName ?? tenantCode);
    navigate(companyHomePath(tenantCode, joinedConversationId));
  };
  const auto = useInviteAutoLink(tenantCode, invitationCode, entered, Boolean(info?.invitation));
  const qr = useQr(device === 'desktop' && href ? href : undefined, 420);
  return <CxThemeProvider theme={info?.theme ?? knownPortalTheme(tenantCode)}>{inviteView()}</CxThemeProvider>;

  function inviteView(): ReactNode {
    if (error && !info) return <Shell><div className={ui.landing}><div className={ui.brand}><span className={ui.logo}>SV</span><p className={ui.err} role="alert">{error}</p></div></div></Shell>;
    if (!info || (info.invitation && auto.status === 'checking')) return <Shell><div className={ui.landing}><div className={ui.brand}><span className={ui.muted}>Đang mở lời mời…</span></div></div></Shell>;
    const brand = (
      <div className={ui.brand}>
        <span className={ui.logo}>{info.logoUrl ? <img src={info.logoUrl} alt="" /> : brandInitials(info.tenantName)}</span>
        {/* Link cá nhân: khách trò chuyện với NHÂN VIÊN mời (tên người đứng đầu, công ty ở dòng dưới); link chung/QR công ty/nhóm: tên công ty. */}
        <h1>{info.invitation?.kind !== 'group' && info.invitation?.inviterName ? `Trò chuyện với ${info.invitation.inviterName}` : info.tenantName}</h1>
        {info.invitation ? (
          <span className={ui.brandSub}>
            {info.invitation.kind === 'group' ? `Mời bạn vào nhóm “${info.invitation.label}”` : info.invitation.inviterName ? info.tenantName : 'Mời bạn trò chuyện'}
          </span>
        ) : null}
      </div>
    );
    if (!info.invitation) {
      return (
        <Shell>
          <div className={ui.landing}>
            {brand}
            <p className={ui.cardMsg} role="alert">Link đã hết hạn hoặc đã dùng. Nhờ doanh nghiệp gửi link mới.</p>
          </div>
        </Shell>
      );
    }
    if (auto.status === 'error') {
      return (
        <Shell>
          <div className={ui.landing}>
            {brand}
            <p className={ui.cardMsg} role="alert">{auto.message}</p>
            {auto.phone ? <p className={`${ui.small} ${ui.muted}`}>Đang đăng nhập bằng số {auto.phone}.</p> : null}
            <button type="button" className={`${ui.btn} ${ui.lg}`} onClick={auto.useOther}>Dùng số khác</button>
          </div>
        </Shell>
      );
    }
    if (browser) {
      return <InviteAccountFlow info={info} invitation={info.invitation} tenantCode={tenantCode} invitationCode={invitationCode} onEntered={entered} onBack={() => setBrowser(false)} />;
    }
    const { app } = info;
    const store = device === 'android' ? app.androidUrl : device === 'ios' ? app.iosUrl : null;
    const openApp = openAppHref(device, href, app);

    return (
      <Shell>
        <div className={ui.landing}>
          {brand}
          {device === 'desktop' ? (
            <div className={ui.desk}>
              {qr ? <img className={ui.deskQr} src={qr} alt="QR mở lời mời trên điện thoại" width={210} height={210} /> : <span className={ui.deskQr} aria-hidden="true" />}
              <span className={ui.brandSub}>Quét để mở trên điện thoại</span>
              <button type="button" className={`${ui.btn} ${ui.primary} ${ui.lg}`} onClick={() => setBrowser(true)}>Chat trên trình duyệt</button>
              {erpHref ? <a className={`${ui.btn} ${ui.lg}`} href={erpHref} data-erp-accept="">Vào bằng tài khoản ERP</a> : null}
              {app.iosUrl || app.androidUrl ? (
                <span className={`${ui.small} ${ui.muted}`} style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                  Tải app:
                  {app.iosUrl ? <a className={ui.link} href={app.iosUrl} rel="noopener noreferrer">App Store</a> : null}
                  {app.androidUrl ? <a className={ui.link} href={app.androidUrl} rel="noopener noreferrer">CH Play</a> : null}
                </span>
              ) : null}
            </div>
          ) : (
            <>
              <div className={ui.grow} />
              <div className={ui.stack}>
                {store ? <a className={`${ui.btn} ${ui.primary} ${ui.lg}`} href={store} rel="noopener noreferrer"><Download size={17} /> Tải app {app.name}</a> : null}
                {openApp ? <a className={`${ui.btn} ${ui.lg}`} href={openApp}><Smartphone size={17} /> Đã có app? Mở app</a> : null}
                <button type="button" className={store || openApp ? ui.link : `${ui.btn} ${ui.primary} ${ui.lg}`} onClick={() => setBrowser(true)}>Tiếp tục trên trình duyệt</button>
                {erpHref ? <a className={ui.link} href={erpHref} data-erp-accept="">Vào bằng tài khoản ERP</a> : null}
              </div>
            </>
          )}
          <div className={ui.grow} />
        </div>
      </Shell>
    );
  }
}

/** So khớp tìm kiếm không phân biệt hoa thường và dấu ("hung" khớp "Hùng"). */
/** Tab "Tất cả" của ô tìm: số hội thoại khớp tên hiện trước khi bấm "Xem tất cả liên hệ" (như chat nội bộ). */
const SEARCH_ALL_CONTACTS = 5;
/** Tìm tin / tệp trên mọi hội thoại của khách (API phía khách). */
const customerSearch = connectSearchProvider(messageActionsApi('customer'));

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

/** Ảnh của một hội thoại trong danh sách (kiểu mẫu): nhóm dùng ảnh nhóm, còn lại chữ viết tắt trên nền xanh / xanh lá / cam. */
function ListPicture({ conversation, tenantName }: { conversation: ConnectConversationView; tenantName: string }) {
  const group = conversation.kind === 'group';
  const src = useGroupAvatar(conversation.id, group && conversation.avatarVersion !== null, conversation.avatarVersion);
  const name = conversation.isMainChannel ? tenantName : (conversation.title ?? tenantName);
  return <CxAvatar seed={group ? conversation.id : name || conversation.id} name={name} src={group ? src : null} size={40} brand={!group && conversation.isMainChannel} icon={group ? <Users size={18} aria-hidden="true" /> : undefined} />;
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

/** Tên hiện của một hội thoại ở cổng khách: "Kênh chính" mang tên doanh nghiệp (mẫu màn 3), 1-1 riêng mang tên nhân viên, nhóm mang tên nhóm. */
export const channelName = (conversation: ConnectConversationView, tenantName: string): string => (conversation.isMainChannel ? tenantName : (conversation.title ?? tenantName));

/** Nhãn sau tên ở danh sách kênh (mẫu màn 3): "Kênh chính" cho hội thoại chính với doanh nghiệp, "Nhóm của tôi" cho nhóm khách làm trưởng nhóm. */
export function channelTag(conversation: ConnectConversationView): 'main' | 'mine' | null {
  if (conversation.kind === 'direct' && conversation.isMainChannel) return 'main';
  if (conversation.kind === 'group' && conversation.myRole === 'owner') return 'mine';
  return null;
}

/** Tín hiệu realtime của doanh nghiệp đang mở (socket khách chỉ có khi đã có phiên doanh nghiệp; đang ở danh sách doanh nghiệp thì không mở socket). */
function CompanyRealtime({ onSignal }: { onSignal: () => void }) {
  useConnectRealtime('customer', onSignal, 30_000);
  return null;
}

/** Trang trước khi có phiên: chưa có tài khoản thì trang chủ cũ (mã doanh nghiệp, đăng nhập); có tài khoản thì vỏ cổng với danh sách doanh nghiệp. */
function HomeGate(props: Omit<ShellProps, 'tenantCode' | 'initialAccount'>) {
  const [account, setAccount] = useState<ConnectAccountMeResponse | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void accountApi.me().then((value) => live && setAccount(value));
    return () => {
      live = false;
    };
  }, []);
  if (account) return <PortalShell {...props} tenantCode={null} initialAccount={account} />;
  return <Home navigate={props.navigate} erpLoginUrl={props.erpLoginUrl} />;
}

interface ShellProps {
  readonly tenantCode: string | null;
  readonly initialConversationId?: string;
  readonly initialOrderId?: string;
  readonly initialAccount?: ConnectAccountMeResponse | null;
  readonly navigate: (path: string) => void;
  readonly replace: (path: string) => void;
  readonly erpLoginUrl?: string;
  readonly onCall?: ConnectCallHandler;
  readonly slots?: CustomerPortalSlots;
}

/**
 * Vỏ cổng khách theo mẫu (màn 3, 4, 8–11, 19 + sơ đồ): thanh tab Chat / Đơn hàng / Danh bạ / Cài đặt; tab Chat có ô tìm và Công việc | Cá nhân.
 * Công việc: tài khoản từ hai doanh nghiệp trở lên thì danh sách doanh nghiệp, bấm vào là danh sách kênh của doanh nghiệp đó (đổi phiên `account/companies/:mã/token`);
 * một doanh nghiệp thì vào thẳng danh sách kênh. Khách chỉ có phiên doanh nghiệp (vãng lai, chưa tài khoản) vẫn dùng đủ chat và các cài đặt của doanh nghiệp.
 */
function PortalShell(props: ShellProps) {
  const { tenantCode } = props;
  const [portalInfo, setPortalInfo] = useState<ConnectPortalInfo>();
  // Thông tin công khai của doanh nghiệp (tên, giao diện): đọc ngay khi mở, không chờ phiên, để cả màn đang tải / đặt mật khẩu cũng đúng màu công ty.
  const [theme, setTheme] = useState<ConnectPortalTheme | null>(() => knownPortalTheme(tenantCode));
  useEffect(() => {
    setTheme(knownPortalTheme(tenantCode));
    if (!tenantCode || isPersonalSpaceCode(tenantCode)) return undefined;
    let live = true;
    customerApi
      .portal(tenantCode)
      .then((info) => {
        rememberPortalTheme(tenantCode, info.theme);
        if (!live) return;
        setTheme(info.theme ?? null);
        setPortalInfo(info);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [tenantCode]);
  return (
    <CxThemeProvider theme={tenantCode ? theme : null}>
      <PortalShellBody {...props} portalInfo={portalInfo} />
    </CxThemeProvider>
  );
}

function PortalShellBody({ tenantCode, initialConversationId, initialOrderId, initialAccount, navigate, replace, erpLoginUrl, onCall, slots, portalInfo }: ShellProps & { portalInfo?: ConnectPortalInfo }) {
  const backend = useMemo(() => createBackend('customer', undefined, tenantCode ? `connect:${tenantCode}` : undefined), [tenantCode]);
  const registered = useConnectCallHandler('customer');
  const call = onCall ?? registered;
  const accountLoad = useRef<Promise<ConnectAccountMeResponse | null> | null>(null);
  if (!accountLoad.current) accountLoad.current = initialAccount !== undefined ? Promise.resolve(initialAccount) : accountApi.me();
  const [account, setAccount] = useState<ConnectAccountMeResponse | null | undefined>(initialAccount);
  const [lang, setLang] = useState<CxLang>(() => initialAccount?.account.language ?? (typeof window === 'undefined' ? 'vi' : storedLang()));
  /** `claim`: phiên doanh nghiệp chưa gắn tài khoản (khách vào nhanh kiểu cũ) — máy chủ chặn chat, phải đặt mật khẩu trước. */
  const [session, setSession] = useState<'loading' | 'out' | 'in' | 'none' | 'claim' | 'password'>(tenantCode ? 'loading' : 'none');
  const [me, setMe] = useState<{ id: string; displayName: string }>();
  const [list, setList] = useState<readonly ConnectConversationView[]>();
  const [listError, setListError] = useState<string>();
  const [active, setActive] = useState<string>();
  const [query, setQuery] = useState('');
  // Ô tìm như chat nội bộ (như Zalo): gõ từ 2 ký tự thì có tab Tất cả · Liên hệ · Tin nhắn · File.
  const [searchTab, setSearchTab] = useState<ChatSearchTab>('all');
  const [tab, setTab] = useState<ConnectCustomerTab>(initialOrderId ? 'orders' : 'chat');
  /** Đơn đang mở ở tab "Đơn hàng" (W4). */
  const [orderId, setOrderId] = useState<string | null>(initialOrderId ?? null);
  const [space, setSpace] = useState<ConnectCustomerSpace>('work');
  const [plusOpen, setPlusOpen] = useState(false);
  const [staffPicker, setStaffPicker] = useState(false);
  const [settingsPage, setSettingsPage] = useState<SettingsPage>();
  const [switching, setSwitching] = useState<string | null>(null);
  /** Màn "Tin nhắn đã lưu" (null: đóng; `from`: mở từ trong một hội thoại, lọc sẵn "Cuộc này"). */
  const [savedView, setSavedView] = useState<{ from?: string } | null>(null);
  /** Tin cần cuộn tới khi mở hội thoại từ tin đã lưu / kết quả tìm. */
  const [focus, setFocus] = useState<{ conversationId: string; messageId: string }>();
  /** Báo kết quả thao tác trên danh sách (lỗi hoặc thông tin). */
  const [notice, setNotice] = useState<{ text: string; alert: boolean }>();
  /** Tăng khi lịch sử cuộc đang mở vừa bị xoá: dựng lại khung chat để tải lại từ đầu. */
  const [threadEpoch, setThreadEpoch] = useState(0);
  const drafts = useDraftTexts(me?.id ?? '', 'connect-customer');
  const t = useCallback((key: CxKey, vars?: Readonly<Record<string, string | number>>) => cxT(lang, key, vars), [lang]);

  useEffect(() => {
    let live = true;
    void accountLoad.current?.then((value) => {
      if (!live) return;
      setAccount(value);
      if (value?.account.language) setLang(value.account.language);
    });
    return () => {
      live = false;
    };
  }, []);
  const refreshAccount = useCallback(async () => {
    const value = await accountApi.me();
    accountLoad.current = Promise.resolve(value);
    setAccount(value);
  }, []);

  const loadList = useCallback(async () => {
    try {
      const result = await backend.conversations();
      setList(result.items);
      setListError(undefined);
      const wanted = initialConversationId ?? (typeof window === 'undefined' ? null : new URLSearchParams(window.location.search).get('c'));
      // Mở sẵn: hội thoại từ thông báo đẩy / đường dẫn; chỉ có một hội thoại thì mở luôn (khách thường chỉ chat với một doanh nghiệp).
      setActive((current) => current ?? result.items.find((item) => item.id === wanted)?.id ?? (result.items.length === 1 ? result.items[0]?.id : undefined));
    } catch (cause) {
      if (isAccountRequired(cause)) return setSession('claim');
      if (isPasswordRequired(cause)) return setSession('password');
      setListError(cause instanceof Error ? cause.message : 'Không tải được danh sách trò chuyện.');
    }
  }, [backend, initialConversationId]);
  const reload = useCallback(() => void loadList(), [loadList]);

  useEffect(() => {
    if (!tenantCode) return undefined;
    let live = true;
    const enter = async () => {
      try {
        return await customerApi.me();
      } catch (cause) {
        // Thẻ ngắn hạn hết hạn: thử làm mới bằng refresh token (cookie) trước khi coi là chưa đăng nhập.
        if (cause instanceof ConnectApiError && cause.status === 401) {
          try {
            await customerApi.refresh();
            return await customerApi.me();
          } catch {
            /* thử tiếp bằng tài khoản */
          }
        }
        // Có tài khoản và doanh nghiệp này thuộc tài khoản: đổi phiên tài khoản lấy phiên doanh nghiệp rồi vào.
        const value = await accountLoad.current;
        if (value?.companies.some((c) => c.tenantCode === tenantCode && c.status === 'active')) {
          await accountApi.companyToken(tenantCode);
          return customerApi.me();
        }
        throw cause;
      }
    };
    enter()
      .then(async (value) => {
        if (!live) return;
        setMe(value);
        // Khách vào nhanh kiểu cũ (chưa có số + mật khẩu): đặt mật khẩu trước khi chat tiếp (máy chủ cũng chặn: 403 `account_required`).
        if (value.hasAccount === false) setSession('claim');
        else if (value.hasPassword === false) setSession('password');
        else {
          setSession('in');
          await loadList();
        }
      })
      .catch(() => live && setSession('out'));
    return () => {
      live = false;
    };
  }, [tenantCode, loadList]);
  // Tên doanh nghiệp từ thông tin công khai (đọc ở vỏ ngoài cùng giao diện công ty).
  const shownInfo = portalInfo && portalInfo.tenantCode.toLowerCase() === (tenantCode ?? '').toLowerCase() ? portalInfo : undefined;
  useEffect(() => {
    if (shownInfo) remember(shownInfo.tenantCode, shownInfo.tenantName);
  }, [shownInfo]);
  // Đã cho phép thông báo từ trước: làm mới đăng ký của trình duyệt (khoá đổi, phiên mới) mà không hỏi lại.
  useEffect(() => {
    if (session === 'in') void refreshBrowserSubscription().catch(() => undefined);
  }, [session]);
  // Thông báo thành công tự ẩn; lỗi giữ tới khi khách đóng.
  useEffect(() => {
    if (!notice || notice.alert) return undefined;
    const timer = setTimeout(() => setNotice(undefined), 4_000);
    return () => clearTimeout(timer);
  }, [notice]);

  const companies = useMemo(() => (account?.companies ?? []).filter((c) => c.status !== 'left'), [account]);
  const switchCompany = useCallback(
    async (code: string, how: 'push' | 'replace' = 'push') => {
      setSwitching(code);
      try {
        await accountApi.companyToken(code);
        const company = companies.find((c) => c.tenantCode === code);
        if (company) remember(code, company.tenantName);
        (how === 'replace' ? replace : navigate)(`/${code}`);
      } catch (cause) {
        setNotice({ text: cause instanceof Error ? cause.message : 'Không mở được doanh nghiệp này.', alert: true });
      } finally {
        setSwitching(null);
      }
    },
    [companies, navigate, replace],
  );
  // Tài khoản chỉ có MỘT doanh nghiệp: vào thẳng danh sách kênh của doanh nghiệp đó.
  const autoOpened = useRef(false);
  useEffect(() => {
    if (tenantCode || autoOpened.current || companies.length !== 1 || companies[0].status !== 'active') return;
    autoOpened.current = true;
    void switchCompany(companies[0].tenantCode, 'replace');
  }, [tenantCode, companies, switchCompany]);

  const sorted = useMemo(() => sortConversations(list ?? []), [list]);
  const tenantName = shownInfo?.tenantName || companies.find((c) => c.tenantCode === tenantCode)?.tenantName || tenantCode || '';
  const actions = useCustomerConversationActions({
    realNameOf: (conversation) => channelName(conversation, tenantName),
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
  const changeLang = (next: CxLang) => {
    setLang(next);
    rememberLang(next);
    if (account) void accountApi.updateProfile({ language: next }).then(() => refreshAccount()).catch(() => undefined);
  };
  const logout = async () => {
    await unsubscribeBrowserNotifications().catch(() => undefined);
    if (session === 'in') await customerApi.logout().catch(() => undefined);
    if (account) await accountApi.logout().catch(() => undefined);
    navigate('/');
  };
  const openConversation = useCallback((id: string) => {
    setTab('chat');
    setSpace('work');
    setSavedView(null);
    setActive(id);
  }, []);
  const openOrder = useCallback((id: string | null) => {
    setOrderId(id);
    if (id) {
      setSavedView(null);
      setTab('orders');
    }
  }, []);
  // Mục "Đơn hàng" của ô tìm (đăng ký ở app chứa) mở đơn bằng sự kiện `window`.
  useEffect(() => {
    const onOpen = (event: Event) => {
      const id = (event as CustomEvent<{ orderId?: string }>).detail?.orderId;
      if (typeof id === 'string' && id) openOrder(id);
    };
    window.addEventListener(CUSTOMER_OPEN_ORDER_EVENT, onOpen);
    return () => window.removeEventListener(CUSTOMER_OPEN_ORDER_EVENT, onOpen);
  }, [openOrder]);
  /** Đường dẫn trên thẻ ERP: thẻ đơn của doanh nghiệp đang mở mở ngay ở tab "Đơn hàng"; đường dẫn khác thì chuyển trang. */
  const openErpPath = (path: string) => {
    const id = customerOrderIdFromPath(path, session === 'in' ? tenantCode : null);
    if (id) openOrder(id);
    else navigate(path);
  };
  /** "Tin nhắn đã lưu": từ Cài đặt hoặc từ cột thông tin của một hội thoại. */
  const openSaved = (fromConversation?: string) => setSavedView({ from: fromConversation });
  /** Mở đúng tin (từ tin đã lưu / kết quả tìm mọi hội thoại): mở hội thoại rồi cuộn tới tin. */
  const openMessage = (conversationId: string, messageId: string) => {
    setFocus({ conversationId, messageId });
    setQuery('');
    openConversation(conversationId);
  };
  const portal: CustomerPortalValue = {
    tenantCode: session === 'in' ? tenantCode : null, tenantName, me: me ?? null, account: account ?? null, companies, conversations: sorted, query, lang,
    openConversation, reload, switchCompany: (code) => switchCompany(code), refreshAccount, openTab: setTab, navigate, orderId, openOrder,
  };

  if (session === 'loading' || (!tenantCode && account === undefined)) return <Shell><div className={ui.landing}><div className={ui.brand}><span className={ui.muted}>{t('shell.loading')}</span></div></div></Shell>;
  if (session === 'claim') {
    return (
      <ClaimGate
        tenantName={tenantName}
        displayName={me?.displayName ?? ''}
        onDone={() => {
          void refreshAccount().catch(() => undefined);
          setSession('in');
          void loadList();
        }}
        onLogout={() => void customerApi.logout().catch(() => undefined).then(() => setSession('out'))}
      />
    );
  }
  if (session === 'password') {
    return (
      <PasswordGate
        tenantName={tenantName}
        onDone={() => {
          void refreshAccount().catch(() => undefined);
          setSession('in');
          void loadList();
        }}
        onLogout={() => void customerApi.logout().catch(() => undefined).then(() => setSession('out'))}
      />
    );
  }
  // Thoả thuận đã đổi / chưa từng đồng ý (Luật BVDLCN 2025): đồng ý bản hiện hành trước khi dùng tiếp; "Không đồng ý" thì đăng xuất.
  if (account && termsAcceptanceRequired(account.terms)) {
    return <TermsGate terms={account.terms} onAccepted={refreshAccount} onDecline={() => void logout()} />;
  }
  if (session === 'out' && !account) {
    return (
      <Shell>
        <div className={ui.landing}>
          <div className={ui.brand}><span className={ui.logo}>SV</span><h1>{t('shell.notJoined')}</h1><span className={ui.brandSub}>{t('shell.notJoinedHint')}</span></div>
          <div className={ui.grow} />
          <ErpLogin href={erpLoginUrl} primary />
          <button type="button" className={`${ui.btn} ${ui.lg}`} onClick={() => navigate('/ghep')}><MonitorSmartphone size={17} /> {t('shell.pairDevice')}</button>
        </div>
      </Shell>
    );
  }

  const inCompany = session === 'in' && Boolean(me);
  const current = inCompany ? sorted.find((c) => c.id === active) : undefined;
  const multi = companies.length >= 2;
  const needle = fold(query.trim());
  // Tìm theo cả tên gợi nhớ lẫn tên thật, tên người trong cuộc và đơn hàng gắn với cuộc.
  const shown = needle ? sorted.filter((c) => fold(`${c.alias ?? ''} ${channelName(c, tenantName)} ${c.title ?? ''} ${c.people.map((p) => p.displayName).join(' ')} ${c.linkedOrder?.code ?? ''}`).includes(needle)) : sorted;
  const unreadTotal = inCompany ? sorted.filter((c) => !isMutedNow(c)).reduce((n, c) => n + c.unreadCount, 0) : companies.reduce((n, c) => n + c.unread, 0);
  const extraItems = (slots?.extraNewMenuItems ?? []).filter((item) => item.needsCompany === false || inCompany);
  const plusMenu = (
    <>
      <button type="button" className={`${cxs.topButton} ${cxs.plus}`} aria-label={t('shell.new')} aria-haspopup="menu" aria-expanded={plusOpen} data-cx-menu-toggle="" onClick={() => setPlusOpen((v) => !v)}><Plus size={20} aria-hidden="true" /></button>
      <CxMenu label={t('shell.new')} open={plusOpen} onClose={() => setPlusOpen(false)}>
        <CxMenuItem icon={<MessageCircle size={16} />} disabled={!inCompany} onSelect={() => { setPlusOpen(false); setStaffPicker(true); }}>{t('shell.messageStaff')}</CxMenuItem>
        {extraItems.map((item) => (
          <CxMenuItem key={item.key} icon={item.icon} onSelect={() => { setPlusOpen(false); item.onSelect(portal); }}>{item.label}</CxMenuItem>
        ))}
      </CxMenu>
    </>
  );
  // Thanh tiêu đề trắng kiểu ERP: trong một doanh nghiệp là ô logo + tên doanh nghiệp, ngoài ra "Tin nhắn"; dòng dưới "ERP Connect" / số doanh nghiệp.
  const companyTile = inCompany ? <CxAvatar seed={tenantCode as string} name={tenantName} size={32} brand /> : null;
  const topBar = (
    <CxTopBar
      tile={space === 'personal' ? undefined : (companyTile ?? undefined)}
      title={space !== 'personal' && inCompany ? tenantName : t('shell.messages')}
      subtitle={space === 'personal' ? t('shell.personal') : multi && !inCompany ? `${companies.length} ${t('shell.companies').toLowerCase()}` : undefined}
      onBack={inCompany && multi ? () => navigate('/') : undefined}
      backLabel={t('shell.backToCompanies')}
      actions={plusMenu}
    />
  );
  const tools = <CxChatTools query={query} onQuery={setQuery} space={space} onSpace={setSpace} />;
  // Tìm như chat nội bộ: Tất cả = vài hội thoại khớp tên + đơn hàng + tin + tệp; Liên hệ = hội thoại khớp tên; Tin nhắn / File = chỉ phần đó.
  const searching = inCompany && isGlobalSearchQuery(query);
  const searchLabels: ChatSearchLabels = {
    tabs: { all: t('search.all'), contacts: t('search.contacts'), messages: t('search.messages'), files: t('search.files') },
    tabsLabel: t('search.tabs'), messages: t('search.messages'), files: t('search.files'), loading: t('search.loading'), retry: t('shell.retry'), failed: t('search.failed'),
    noMessages: t('search.noMessages'), noFiles: t('search.noFiles'), seeAllMessages: t('search.allMessages'), seeAllFiles: t('search.allFiles'),
    more: t('search.more'), loadingMore: t('shell.loading'), you: t('search.you'), conversation: t('search.conversation'),
  };
  const contactsLimited = searching && searchTab === 'all';
  const listed = searching && (searchTab === 'messages' || searchTab === 'files') ? [] : contactsLimited ? shown.slice(0, SEARCH_ALL_CONTACTS) : shown;
  const listNotice = notice ? (
    <p className={cxs.notice} role={notice.alert ? 'alert' : 'status'}>
      {notice.text}{' '}
      <button type="button" className={ui.link} onClick={() => setNotice(undefined)}>{t('shell.close')}</button>
    </p>
  ) : null;

  let content: ReactNode;
  if (savedView && inCompany) {
    const from = savedView.from ? sorted.find((c) => c.id === savedView.from) : undefined;
    content = (
      <div className={cxs.page}>
        <CxTopBar title={t('settings.savedMessages')} subtitle={tenantName} onBack={() => setSavedView(null)} />
        <div className={cxs.list}>
          <SavedMessagesList kind="customer" meId={(me as { id: string }).id} conversationId={savedView.from} conversationTitle={from ? shownTitle(from, channelName(from, tenantName)) : undefined} onOpen={openMessage} />
        </div>
      </div>
    );
  } else if (tab === 'orders') {
    content = (inCompany ? slots?.ordersTab : undefined) ?? (
      <div className={cxs.page}>
        <CxTopBar title={t('tab.orders')} subtitle={inCompany ? tenantName : undefined} />
        <CxEmpty icon={<Package size={34} />}>{inCompany ? t('shell.ordersEmpty') : t('shell.pickCompany')}</CxEmpty>
      </div>
    );
  } else if (tab === 'contacts') {
    content = (
      <CustomerContacts
        tenantCode={inCompany ? tenantCode : null}
        tenantName={tenantName}
        conversations={sorted}
        companies={companies}
        query={query}
        onQuery={setQuery}
        onOpenConversation={openConversation}
        onOpenCompany={(code) => void switchCompany(code)}
        colleaguesSection={slots?.colleaguesSection}
        friendsSection={slots?.friendsSection}
      />
    );
  } else if (tab === 'settings') {
    content = (
      <CustomerSettings
        tenantCode={inCompany ? tenantCode : null}
        tenantName={tenantName}
        me={me ?? null}
        account={account ?? null}
        conversations={sorted}
        lang={lang}
        onLang={changeLang}
        onAccountChanged={refreshAccount}
        onNameChanged={(displayName) => setMe((value) => (value ? { ...value, displayName } : value))}
        onReadAll={async () => {
          const { count } = await customerApi.readAll();
          reload();
          return count;
        }}
        onCleared={() => {
          setActive(undefined);
          reload();
        }}
        onLogout={logout}
        onDeleted={() => navigate('/')}
        onOtherCompany={account ? undefined : () => navigate('/')}
        initialPage={settingsPage}
        pairingApproval={<ApproveBox />}
        claimAccountPanel={slots?.claimAccountPanel}
        onOpenSaved={inCompany ? () => openSaved() : undefined}
        onOpenMeetings={inCompany ? () => navigate(`/${encodeURIComponent(tenantCode as string)}/hop`) : undefined}
      />
    );
  } else if (space === 'personal') {
    content = (
      <div className={cxs.page}>
        {topBar}
        {tools}
        <div className={cxs.page}>{slots?.personalSpace ?? <CxEmpty icon={<Users size={34} />} title={t('shell.personal')}>{t('shell.personalEmpty')}</CxEmpty>}</div>
      </div>
    );
  } else if (!inCompany) {
    content = (
      <div className={cxs.page}>
        {topBar}
        {tools}
        {listNotice}
        {session === 'out' ? <p className={cxs.notice} role="alert">{t('shell.notJoined')}</p> : null}
        <div className={cxs.list}>
          <CompanyList companies={companies} query={query} onOpen={(code) => void switchCompany(code)} busyCode={switching} />
        </div>
      </div>
    );
    // Máy tính: cột danh sách doanh nghiệp như cột hội thoại, bên phải là khung trống (như chat nội bộ ERP); điện thoại: chỉ cột danh sách.
    content = (
      <div className={cxs.split}>
        <div className={cxs.splitList}>{content}</div>
        <div className={cxs.splitEmpty}>
          <CxEmpty icon={<MessageCircle size={30} />} title={t('shell.pickCompanyTitle')} />
        </div>
      </div>
    );
  } else {
    const meId = (me as { id: string }).id;
    content = (
      <ChatPageFrame label={`Trò chuyện với ${tenantName}`} className={cxs.frame}>
        <ChatPageBody threadOpen={Boolean(current)}>
          <ChatSidebar
            label="Cuộc trò chuyện"
            head={
              <>
                {topBar}
                {tools}
                {searching ? <ChatSearchTabs value={searchTab} onChange={setSearchTab} labels={searchLabels} /> : null}
                {/* `ui.root`: biến màu của Connect (nút "Bật" có nền, nút "Để sau" rõ) — khung chat của khách không nằm trong `.root`. */}
                <div className={`${ui.root} ${cx.prompt}`} style={{ height: 'auto', background: 'none' }}><NotifyPrompt tenantName={tenantName} tenantCode={tenantCode as string} /></div>
              </>
            }
          >
            {listNotice}
            {!list && !listError ? <ChatListNotice>{t('shell.loading')}</ChatListNotice> : null}
            {listError && !list ? (
              <ChatListNotice alert>
                {listError}{' '}
                <button type="button" className={ui.link} onClick={reload}>{t('shell.retry')}</button>
              </ChatListNotice>
            ) : null}
            {list && list.length === 0 ? <ChatListNotice>{t('shell.noConversations')}</ChatListNotice> : null}
            {list && list.length > 0 && shown.length === 0 && query.trim().length < 2 ? <ChatListNotice>{t('shell.noMatch', { q: query.trim() })}</ChatListNotice> : null}
            {contactsLimited && shown.length > 0 ? <ChatSearchSectionHead>{`${t('search.contacts')} (${shown.length})`}</ChatSearchSectionHead> : null}
            {listed.map((c) => {
              const real = channelName(c, tenantName);
              const title = shownTitle(c, real);
              const open = c.id === active;
              const draft = open ? undefined : drafts.get(c.id);
              const tag = channelTag(c);
              return (
                <ChatConversationItem
                  key={c.id}
                  avatar={<ListPicture conversation={c} tenantName={tenantName} />}
                  title={title}
                  titleHint={title !== real ? `${title} (${real})` : undefined}
                  titleTag={tag ? <span className={`${cxs.tag} ${tag === 'mine' ? cxs.tagBlue : ''}`}>{tag === 'main' ? t('shell.mainChannel') : t('shell.myGroup')}</span> : undefined}
                  time={shortTime(c.lastMessageAt ?? c.createdAt)}
                  preview={previewText(c, meId)}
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
            {contactsLimited && shown.length > SEARCH_ALL_CONTACTS ? <ChatSearchSectionHead onMore={() => setSearchTab('contacts')} moreLabel={t('search.allContacts')}>{null}</ChatSearchSectionHead> : null}
            {/* Ô tìm (mẫu màn 3) y như chat nội bộ: ngoài tên hội thoại còn tìm tin và tệp trên mọi hội thoại (và mục đăng ký thêm, vd. đơn hàng). */}
            {searching && searchTab === 'all' ? <ConnectSearchExtras query={query} /> : null}
            {searching && (searchTab === 'all' || searchTab === 'messages') ? (
              <ChatGlobalSearchResults kind="messages" query={query} preview={searchTab === 'all'} onMore={() => setSearchTab('messages')} onOpen={openMessage} source={{ conversations: [], titleOf: () => '', nameOf: () => '', me: meId }} provider={customerSearch} labels={searchLabels} />
            ) : null}
            {searching && (searchTab === 'all' || searchTab === 'files') ? (
              <ChatGlobalSearchResults kind="files" query={query} preview={searchTab === 'all'} onMore={() => setSearchTab('files')} onOpen={openMessage} source={{ conversations: [], titleOf: () => '', nameOf: () => '', me: meId }} provider={customerSearch} labels={searchLabels} />
            ) : null}
          </ChatSidebar>
          {current ? (
            <ConnectThread
              key={`${current.id}:${threadEpoch}`}
              backend={backend}
              conversation={current}
              meId={meId}
              tenantName={tenantName}
              forwardTargets={sorted}
              onBack={() => setActive(undefined)}
              onCall={call ? (mode, peerName) => void call({ side: 'customer', conversationId: current.id, mode, peerName, tenantCode: tenantCode as string }) : undefined}
              onMeetings={() => navigate(`/${encodeURIComponent(tenantCode as string)}/hop?hoi-thoai=${encodeURIComponent(current.id)}`)}
              onOpenMeeting={(meetingId) => navigate(`/${encodeURIComponent(tenantCode as string)}/hop/${encodeURIComponent(meetingId)}`)}
              onChanged={reload}
              onLeft={() => {
                setActive(undefined);
                reload();
              }}
              focusMessageId={focus?.conversationId === current.id ? focus.messageId : undefined}
              onOpenSaved={() => openSaved(current.id)}
              onOpenErpPath={openErpPath}
            />
          ) : (
            <ChatThreadFrame label={t('shell.pickConversation')}>
              <ChatThreadEmpty icon={<MessageCircle aria-hidden="true" />} title={list && list.length === 0 ? t('shell.emptyTitle') : t('shell.pickConversation')} />
            </ChatThreadFrame>
          )}
        </ChatPageBody>
      </ChatPageFrame>
    );
  }

  const staff = staffPicker ? knownStaff(sorted) : [];
  return (
    <CxLangProvider lang={lang}>
      <CustomerPortalContext.Provider value={portal}>
        {session === 'in' ? <CompanyRealtime onSignal={reload} /> : null}
        <CustomerShellFrame personal={tab === 'chat' && space === 'personal' && !savedView} logo={inCompany ? <CxAvatar seed={tenantCode as string} name={tenantName} size={40} brand /> : undefined} tab={tab} onTab={(next) => { setTab(next); setSavedView(null); if (next !== 'settings') setSettingsPage(undefined); }} threadOpen={!savedView && tab === 'chat' && space === 'work' && Boolean(current)} unread={unreadTotal}>
          {content}
        </CustomerShellFrame>
        {/* Hộp thoại nằm ngoài vỏ: bọc giao diện công ty để cùng màu. */}
        <CxThemeScope>
          {actions.dialogs}
          {staffPicker ? (
            <Dialog label={t('shell.pickStaff')} onClose={() => setStaffPicker(false)}>
              <div>
                {staff.length === 0 ? <p className={cxs.notice}>{t('shell.noStaff')}</p> : null}
                {staff.map((person) => (
                  <button key={person.id} type="button" className={cxs.row} onClick={() => { setStaffPicker(false); openConversation(person.conversationId); }}>
                    <CxAvatar seed={person.id} name={person.name} size={36} />
                    <span className={cxs.rowText}><b>{person.name}</b><span className={cxs.mut}>{tenantName}</span></span>
                  </button>
                ))}
              </div>
            </Dialog>
          ) : null}
        </CxThemeScope>
      </CustomerPortalContext.Provider>
    </CxLangProvider>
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
