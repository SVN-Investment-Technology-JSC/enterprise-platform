'use client';

import type { ConnectConversationView, ConnectPortalInfo, CustomerSessionResponse } from '@enterprise-platform/contracts-connect';
import { ArrowLeft, Bell, Download, FolderOpen, Lock, LogOut, MonitorSmartphone, MoreVertical, Phone, Search, ShieldCheck, Smartphone, Users, Video } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useConnectCallHandler, type ConnectCallHandler } from './call-slot';
import { ConnectApiError, createBackend, customerApi } from './connect-api';
import { ConnectThread, type ThreadAgent } from './connect-thread';
import { GroupPanel } from './group-panel';
import { NotifyPrefs, NotifyPrompt, refreshBrowserSubscription, unsubscribeBrowserNotifications } from './customer-notify';
import { TurnstileWidget } from './turnstile';
import styles from './connect.module.css';
import { useConnectRealtime } from './connect-realtime';
import { Avatar, brandInitials, shortTime, useQr } from './ui-parts';
import ui from './ui.module.css';

export type PortalView = 'home' | 'invite' | 'chat' | 'pair' | 'approve';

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
  /** Nút gọi trong đầu khung chat của khách (phần gọi thật làm ở nơi khác); thiếu thì dùng hàm đã đăng ký, không có thì ẩn nút. */
  readonly onCall?: ConnectCallHandler;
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

export function CustomerPortalApp({ view, tenantCode, invitationCode, conversationId, navigate, onCall }: Props) {
  // PWA: service worker của cổng (vỏ ngoại tuyến + nhận thông báo đẩy); lỗi đăng ký thì bỏ qua, cổng vẫn chạy bình thường.
  useEffect(() => {
    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) void navigator.serviceWorker.register('/connect-sw.js').catch(() => undefined);
  }, []);
  if (view === 'approve') return <Shell><div className={ui.panel}><ApproveBox /></div></Shell>;
  if (view === 'home') return <Home navigate={navigate} />;
  if (view === 'invite' && tenantCode && invitationCode) return <Invite tenantCode={tenantCode} invitationCode={invitationCode} navigate={navigate} />;
  if (view === 'pair') return <Pair navigate={navigate} />;
  if (tenantCode) return <Chat tenantCode={tenantCode} initialConversationId={conversationId} navigate={navigate} onCall={onCall} />;
  return <Home navigate={navigate} />;
}

function Shell({ children }: { children: ReactNode }) {
  return <main className={`${ui.root} ${ui.portal} ${styles.portal}`}>{children}</main>;
}

function Home({ navigate }: { navigate: (path: string) => void }) {
  const [code, setCode] = useState('');
  const known = useMemo(() => (typeof window === 'undefined' ? [] : recalled()), []);
  return (
    <Shell>
      <div className={ui.landing}>
        <div className={ui.brand}>
          <span className={ui.logo}>SV</span>
          <h1>SVN Connect</h1>
          <span className={ui.brandSub}>Mở link hoặc quét QR của doanh nghiệp để bắt đầu</span>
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
        <button type="button" className={ui.link} onClick={() => navigate('/ghep')}><MonitorSmartphone size={15} /> Đăng nhập bằng mã từ máy khác</button>
      </div>
    </Shell>
  );
}

/**
 * Trang mời (link cá nhân, QR công ty, link nhóm). App là chính: điện thoại có nút "Tải app SVN ERP" (đúng cửa hàng theo máy), "Đã có app? Mở app" (mở đúng lời mời
 * trong app) và đường nhỏ "Chat tạm trên trình duyệt"; máy tính hiện QR để quét bằng điện thoại và nút chat trên trình duyệt.
 */
function Invite({ tenantCode, invitationCode, navigate }: { tenantCode: string; invitationCode: string; navigate: (path: string) => void }) {
  const [info, setInfo] = useState<Awaited<ReturnType<typeof customerApi.portal>>>();
  const [name, setName] = useState('');
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [captcha, setCaptcha] = useState<string | null>(null);
  const [browser, setBrowser] = useState(false);
  const [href, setHref] = useState('');
  const [device, setDevice] = useState<'android' | 'ios' | 'desktop'>('desktop');
  useEffect(() => {
    setHref(window.location.href);
    setDevice(deviceKind(navigator.userAgent));
  }, []);
  useEffect(() => {
    customerApi
      .portal(tenantCode, invitationCode)
      .then((value) => {
        setInfo(value);
        setName(value.invitation?.inviteeName ?? '');
      })
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Không mở được lời mời.'));
  }, [tenantCode, invitationCode]);
  const qr = useQr(device === 'desktop' && href ? href : undefined, 420);

  if (error && !info) return <Shell><div className={ui.landing}><div className={ui.brand}><span className={ui.logo}>SV</span><p className={ui.err} role="alert">{error}</p></div></div></Shell>;
  if (!info) return <Shell><div className={ui.landing}><div className={ui.brand}><span className={ui.muted}>Đang mở lời mời…</span></div></div></Shell>;
  const brand = (
    <div className={ui.brand}>
      <span className={ui.logo}>{info.logoUrl ? <img src={info.logoUrl} alt="" /> : brandInitials(info.tenantName)}</span>
      <h1>{info.tenantName}</h1>
      {info.invitation ? (
        <span className={ui.brandSub}>
          {info.invitation.kind === 'group' ? `Mời bạn vào nhóm “${info.invitation.label}”` : info.invitation.inviterName ? `${info.invitation.inviterName} mời bạn trò chuyện` : 'Mời bạn trò chuyện'}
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
  // Lời mời nhân viên tạo sẵn CÓ tên: chào bằng tên; mời chỉ bằng SĐT (không có tên) thì khách tự nhập tên.
  const prepared = Boolean(info.invitation.prepared && info.invitation.inviteeName);
  const { app } = info;
  const store = device === 'android' ? app.androidUrl : device === 'ios' ? app.iosUrl : null;
  const openApp = openAppHref(device, href, app);
  const start = () => {
    setBusy(true);
    setError(undefined);
    customerApi
      .startGuest({ tenantCode, invitationCode, displayName: name.trim(), ...(captcha ? { captchaToken: captcha } : {}) })
      .then(() => {
        remember(tenantCode, info.tenantName);
        navigate(`/${tenantCode}`);
      })
      .catch((cause: unknown) => {
        setError(cause instanceof Error ? cause.message : 'Không bắt đầu được.');
        setBusy(false);
      });
  };

  return (
    <Shell>
      <div className={ui.landing}>
        {brand}
        {browser ? (
          <>
            <div className={ui.grow} />
            <form className={ui.form} onSubmit={(e) => { e.preventDefault(); if (!busy && name.trim()) start(); }}>
              {prepared ? <p className={ui.cardMsg}>Chào <b>{name}</b>, bạn có tin nhắn đang chờ.</p> : <label className={ui.field}><span className={ui.label}>Tên của bạn</span><input className={ui.input} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoComplete="name" autoFocus /></label>}
              {info.captchaSiteKey ? <TurnstileWidget siteKey={info.captchaSiteKey} onToken={setCaptcha} /> : null}
              {error ? <p className={ui.err} role="alert">{error}</p> : null}
              <button type="submit" className={`${ui.btn} ${ui.primary} ${ui.lg}`} disabled={busy || !name.trim() || (Boolean(info.captchaSiteKey) && !captcha)}>Bắt đầu chat</button>
              <button type="button" className={ui.link} onClick={() => setBrowser(false)}>Quay lại</button>
            </form>
          </>
        ) : device === 'desktop' ? (
          <div className={ui.desk}>
            {qr ? <img className={ui.deskQr} src={qr} alt="QR mở lời mời trên điện thoại" width={210} height={210} /> : <span className={ui.deskQr} aria-hidden="true" />}
            <span className={ui.brandSub}>Quét bằng camera điện thoại để mở app {app.name}</span>
            <button type="button" className={`${ui.btn} ${ui.primary} ${ui.lg}`} onClick={() => setBrowser(true)}>Chat trên trình duyệt</button>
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
              <button type="button" className={ui.link} onClick={() => setBrowser(true)}>Chat tạm trên trình duyệt</button>
            </div>
          </>
        )}
        <div className={ui.grow} />
        <p className={ui.fine}><Lock size={12} /> Miễn phí · không cần email hay mật khẩu</p>
      </div>
    </Shell>
  );
}

/** Ảnh nhân viên đang chat (URL ký ngắn hạn; nhớ trong phiên trang). */
const avatarCache = new Map<string, Promise<string | null>>();
function useStaffAvatar(conversationId: string, staffId: string | null | undefined): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    setUrl(null);
    if (!staffId) return undefined;
    const key = `${conversationId}:${staffId}`;
    if (!avatarCache.has(key)) avatarCache.set(key, customerApi.staffAvatar(conversationId, staffId).then((r) => r.url).catch(() => null));
    let live = true;
    void avatarCache.get(key)?.then((value) => live && setUrl(value));
    return () => {
      live = false;
    };
  }, [conversationId, staffId]);
  return url;
}

function ChatHeader({ conversation, agent, tenantName, onBack, onMenu, call }: { conversation: ConnectConversationView; agent: ThreadAgent | null; tenantName: string; onBack?: () => void; onMenu: () => void; call?: (mode: 'voice' | 'video') => void }) {
  const group = conversation.kind === 'group';
  const avatar = useStaffAvatar(conversation.id, group ? null : agent?.id);
  const name = group ? (conversation.title ?? 'Nhóm') : (agent?.name ?? tenantName);
  const sub = group ? `${conversation.memberCount} thành viên` : agent && agent.name !== tenantName ? tenantName : 'Trò chuyện với doanh nghiệp';
  return (
    <div className={ui.topbar}>
      {onBack ? <button type="button" className={ui.icon} onClick={onBack} aria-label="Quay lại danh sách"><ArrowLeft size={18} /></button> : null}
      <Avatar seed={group ? conversation.id : (agent?.id ?? conversation.id)} name={name} src={avatar} size={34} text={!group && (!agent || agent.name === tenantName) ? brandInitials(tenantName) : undefined} />
      <div className={ui.who}><b>{name}</b><span>{sub}</span></div>
      {call && !group ? (
        <>
          <button type="button" className={ui.icon} aria-label="Gọi thoại" title="Gọi thoại" onClick={() => call('voice')}><Phone size={18} /></button>
          <button type="button" className={ui.icon} aria-label="Gọi video" title="Gọi video" onClick={() => call('video')}><Video size={18} /></button>
        </>
      ) : null}
      <button type="button" className={`${ui.icon} ${ui.iconMuted}`} aria-label="Tuỳ chọn" data-menu-toggle onClick={onMenu}><MoreVertical size={18} /></button>
    </div>
  );
}

function Chat({ tenantCode, initialConversationId, navigate, onCall }: { tenantCode: string; initialConversationId?: string; navigate: (path: string) => void; onCall?: ConnectCallHandler }) {
  const backend = useMemo(() => createBackend('customer'), []);
  const registered = useConnectCallHandler('customer');
  const call = onCall ?? registered;
  const [session, setSession] = useState<'loading' | 'out' | 'in'>('loading');
  const [me, setMe] = useState<{ id: string; displayName: string }>();
  const [name, setName] = useState('');
  const [list, setList] = useState<readonly ConnectConversationView[]>([]);
  const [active, setActive] = useState<string>();
  const [screen, setScreen] = useState<'chat' | 'settings' | 'group'>('chat');
  const [menu, setMenu] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [sharedOpen, setSharedOpen] = useState(false);
  const [devices, setDevices] = useState<Awaited<ReturnType<typeof customerApi.sessions>>>([]);
  const menuRef = useRef<HTMLDivElement>(null);

  const loadList = useCallback(async () => {
    const result = await backend.conversations();
    setList(result.items);
    const wanted = initialConversationId ?? (typeof window === 'undefined' ? null : new URLSearchParams(window.location.search).get('c'));
    setActive((current) => current ?? result.items.find((item) => item.id === wanted)?.id ?? (result.items.length === 1 ? result.items[0]?.id : undefined));
  }, [backend, initialConversationId]);
  const reload = useCallback(() => void loadList().catch(() => undefined), [loadList]);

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
  // Menu đóng khi bấm ra ngoài.
  useEffect(() => {
    if (!menu) return undefined;
    const close = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (!menuRef.current?.contains(target) && !target?.closest?.('[data-menu-toggle]')) setMenu(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [menu]);

  if (session === 'loading') return <Shell><div className={ui.landing}><div className={ui.brand}><span className={ui.muted}>Đang tải…</span></div></div></Shell>;
  if (session === 'out' || !me) {
    return (
      <Shell>
        <div className={ui.landing}>
          <div className={ui.brand}><span className={ui.logo}>SV</span><h1>Bạn chưa vào doanh nghiệp này</h1><span className={ui.brandSub}>Mở lại link hoặc quét lại QR của doanh nghiệp</span></div>
          <div className={ui.grow} />
          <button type="button" className={`${ui.btn} ${ui.lg}`} onClick={() => navigate('/ghep')}><MonitorSmartphone size={17} /> Ghép thiết bị bằng mã</button>
        </div>
      </Shell>
    );
  }
  const current = list.find((c) => c.id === active);
  const tenantName = name || tenantCode;
  const back = list.length > 1 ? () => { setActive(undefined); setSearchOpen(false); setSharedOpen(false); } : undefined;
  const menuItems = (
    <div className={ui.menu} role="menu" aria-label="Tuỳ chọn" ref={menuRef}>
      {current ? <button type="button" role="menuitem" className={ui.menuItem} onClick={() => { setMenu(false); setSearchOpen(true); }}><Search size={16} /> Tìm tin nhắn</button> : null}
      {current ? <button type="button" role="menuitem" className={ui.menuItem} onClick={() => { setMenu(false); setSharedOpen((v) => !v); }}><FolderOpen size={16} /> Ảnh, tệp, liên kết</button> : null}
      {current?.kind === 'group' ? <button type="button" role="menuitem" className={ui.menuItem} onClick={() => { setMenu(false); setScreen('group'); }}><Users size={16} /> Thông tin nhóm</button> : null}
      <button type="button" role="menuitem" className={ui.menuItem} onClick={() => { setMenu(false); setScreen('settings'); void customerApi.sessions().then(setDevices).catch(() => undefined); }}><Bell size={16} /> Thông báo, thiết bị</button>
      <button type="button" role="menuitem" className={ui.menuItem} onClick={() => void unsubscribeBrowserNotifications().catch(() => undefined).then(() => customerApi.logout()).then(() => navigate('/'))}><LogOut size={16} /> Đăng xuất</button>
    </div>
  );

  if (screen !== 'chat') {
    return (
      <Shell>
        <div className={ui.portalChat}>
          <div className={ui.topbar}>
            <button type="button" className={ui.icon} aria-label="Quay lại" onClick={() => setScreen('chat')}><ArrowLeft size={18} /></button>
            <div className={ui.who}><b>{screen === 'group' ? 'Thông tin nhóm' : 'Thông báo, thiết bị'}</b><span>{tenantName}</span></div>
          </div>
          <div className={ui.panel}>
            {screen === 'group' && current ? <div className={styles.vars}><GroupPanel kind="customer" conversationId={current.id} meId={me.id} people={current.people} backend={backend} onChanged={reload} /></div> : null}
            {screen === 'settings' ? (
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
            ) : null}
          </div>
        </div>
      </Shell>
    );
  }

  return (
    <Shell>
      <div className={ui.portalChat} style={{ position: 'relative' }}>
        {current ? (
          <ConnectThread
            key={current.id}
            backend={backend}
            conversationId={current.id}
            meId={me.id}
            title={current.title ?? tenantName}
            searchOpen={searchOpen}
            sharedOpen={sharedOpen}
            onCloseSearch={() => setSearchOpen(false)}
            onChanged={reload}
            header={(agent) => (
              <>
                <ChatHeader conversation={current} agent={agent} tenantName={tenantName} onBack={back} onMenu={() => setMenu((v) => !v)} call={call ? (mode) => void call({ side: 'customer', conversationId: current.id, mode, peerName: agent?.name ?? tenantName, tenantCode }) : undefined} />
                <div className={styles.vars} style={{ background: 'transparent' }}><NotifyPrompt tenantName={tenantName} tenantCode={tenantCode} /></div>
              </>
            )}
          />
        ) : (
          <>
            <div className={ui.portalHead}>
              <b>Tin nhắn</b>
              <button type="button" className={`${ui.icon} ${ui.iconMuted}`} aria-label="Tuỳ chọn" data-menu-toggle onClick={() => setMenu((v) => !v)}><MoreVertical size={18} /></button>
            </div>
            <div className={ui.portalList}>
              {list.length === 0 ? <div className={ui.empty}>Chưa có cuộc trò chuyện</div> : null}
              {list.map((c) => (
                <button key={c.id} type="button" className={`${ui.row} ${c.unreadCount > 0 ? ui.unread : ''}`} onClick={() => setActive(c.id)}>
                  <Avatar seed={c.id} name={c.title ?? tenantName} text={c.kind === 'group' ? undefined : brandInitials(c.title ?? tenantName)} />
                  <span className={ui.rowText}>
                    <span className={ui.r1}><b>{c.title ?? tenantName}</b><span className={ui.time}>{shortTime(c.lastMessageAt ?? c.createdAt)}</span></span>
                    <span className={ui.r2}><span>{c.lastMessage?.excerpt || (c.lastMessage?.attachmentCount ? 'Tệp đính kèm' : '')}</span>{c.unreadCount > 0 ? <span className={ui.badge}>{c.unreadCount}</span> : null}</span>
                  </span>
                </button>
              ))}
            </div>
          </>
        )}
        {menu ? menuItems : null}
      </div>
    </Shell>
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
