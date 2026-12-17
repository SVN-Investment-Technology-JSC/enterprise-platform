'use client';

import type { ConnectConversationView, CustomerSessionResponse } from '@enterprise-platform/contracts-connect';
import { LogOut, MonitorSmartphone, ShieldCheck } from 'lucide-react';
import QRCode from 'qrcode';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ConnectApiError, createBackend, customerApi } from './connect-api';
import { ConnectThread } from './connect-thread';
import { CustomerCallButtons, CustomerCallProvider } from './call/customer-call';
import { GroupPanel } from './group-panel';
import { NotifyPrefs, NotifyPrompt, refreshBrowserSubscription, unsubscribeBrowserNotifications } from './customer-notify';
import { TurnstileWidget } from './turnstile';
import styles from './connect.module.css';
import { useConnectRealtime } from './connect-realtime';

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

export function CustomerPortalApp({ view, tenantCode, invitationCode, conversationId, navigate }: Props) {
  // PWA: service worker của cổng (vỏ ngoại tuyến + nhận thông báo đẩy); lỗi đăng ký thì bỏ qua, cổng vẫn chạy bình thường.
  useEffect(() => {
    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) void navigator.serviceWorker.register('/connect-sw.js').catch(() => undefined);
  }, []);
  if (view === 'approve') return <main className={`${styles.root} ${styles.page}`}><ApproveBox /></main>;
  if (view === 'home') return <Home navigate={navigate} />;
  if (view === 'invite' && tenantCode && invitationCode) return <Invite tenantCode={tenantCode} invitationCode={invitationCode} navigate={navigate} />;
  if (view === 'pair') return <Pair navigate={navigate} />;
  if (tenantCode) return <Chat tenantCode={tenantCode} initialConversationId={conversationId} navigate={navigate} />;
  return <Home navigate={navigate} />;
}

function Home({ navigate }: { navigate: (path: string) => void }) {
  const [code, setCode] = useState('');
  const known = useMemo(() => (typeof window === 'undefined' ? [] : recalled()), []);
  return (
    <main className={`${styles.root} ${styles.page}`}>
      <h1 className={styles.title}>SVN Connect</h1>
      <p className={styles.muted}>Mở link hoặc quét QR của doanh nghiệp để bắt đầu.</p>
      {known.length > 0 ? (
        <div className={styles.card}>
          <strong>Doanh nghiệp trên máy này</strong>
          {known.map((item) => (
            <button key={item.code} type="button" className={styles.btn} onClick={() => navigate(`/${item.code}`)}>{item.name}</button>
          ))}
        </div>
      ) : null}
      <form className={styles.card} onSubmit={(e) => { e.preventDefault(); if (code.trim()) navigate(`/${code.trim().toLowerCase()}`); }}>
        <label className={styles.field}>
          <span>Mã doanh nghiệp</span>
          <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="ví dụ: cong-ty-a" autoCapitalize="none" autoCorrect="off" />
        </label>
        <button type="submit" className={`${styles.btn} ${styles.btnPrimary}`} disabled={!code.trim()}>Vào</button>
      </form>
      <button type="button" className={styles.btn} onClick={() => navigate('/ghep')}><MonitorSmartphone size={16} /> Đăng nhập bằng mã từ máy khác</button>
    </main>
  );
}

function Invite({ tenantCode, invitationCode, navigate }: { tenantCode: string; invitationCode: string; navigate: (path: string) => void }) {
  const [info, setInfo] = useState<Awaited<ReturnType<typeof customerApi.portal>>>();
  const [name, setName] = useState('');
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [captcha, setCaptcha] = useState<string | null>(null);
  useEffect(() => {
    customerApi
      .portal(tenantCode, invitationCode)
      .then((value) => {
        setInfo(value);
        setName(value.invitation?.inviteeName ?? '');
      })
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Không mở được lời mời.'));
  }, [tenantCode, invitationCode]);
  if (error) return <main className={`${styles.root} ${styles.page}`}><p className={styles.err} role="alert">{error}</p></main>;
  if (!info) return <main className={`${styles.root} ${styles.page}`}><p className={styles.muted}>Đang mở lời mời…</p></main>;
  if (!info.invitation) return <main className={`${styles.root} ${styles.page}`}><h1 className={styles.title}>{info.tenantName}</h1><p className={styles.err} role="alert">Link đã hết hạn. Nhờ doanh nghiệp gửi link mới.</p></main>;
  const prepared = Boolean(info.invitation.prepared);
  const ua = typeof navigator === 'undefined' ? '' : navigator.userAgent;
  const android = /Android/i.test(ua);
  const ios = /iPhone|iPad|iPod/i.test(ua);
  const { app } = info;
  const here = typeof window === 'undefined' ? '' : window.location.href;
  const intent = android && app.androidPackage && here ? `intent://${here.replace(/^https?:\/\//, '')}#Intent;scheme=https;package=${app.androidPackage};${app.androidUrl ? `S.browser_fallback_url=${encodeURIComponent(app.androidUrl)};` : ''}end` : null;
  return (
    <main className={`${styles.root} ${styles.page}`}>
      <div className={styles.card}>
        {info.logoUrl ? <img src={info.logoUrl} alt="" width={56} height={56} style={{ justifySelf: 'center', borderRadius: 12 }} /> : null}
        <h1 className={styles.title} style={{ textAlign: 'center' }}>{info.tenantName}</h1>
        {prepared ? <p className={styles.muted} style={{ textAlign: 'center' }}>Bạn có tin nhắn đang chờ</p> : null}
        {prepared ? <strong style={{ textAlign: 'center' }}>{name}</strong> : (
          <label className={styles.field}>
            <span>Tên của bạn</span>
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoComplete="name" />
          </label>
        )}
        {info.captchaSiteKey ? <TurnstileWidget siteKey={info.captchaSiteKey} onToken={setCaptcha} /> : null}
        <button
          type="button"
          className={`${styles.btn} ${styles.btnPrimary}`}
          style={{ justifyContent: 'center', padding: '12px 16px', fontSize: 16 }}
          disabled={busy || !name.trim() || (Boolean(info.captchaSiteKey) && !captcha)}
          onClick={() => {
            setBusy(true);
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
          }}
        >
          Bắt đầu chat
        </button>
        {app.androidUrl || app.iosUrl ? (
          <div style={{ display: 'grid', gap: 8 }}>
            <span className={styles.muted} style={{ textAlign: 'center' }}>Hoặc dùng ứng dụng {app.name}</span>
            <div className={styles.reactions} style={{ justifyContent: 'center' }}>
              {app.androidUrl && !ios ? <a className={styles.btn} href={app.androidUrl} rel="noopener noreferrer">CH Play</a> : null}
              {app.iosUrl && !android ? <a className={styles.btn} href={app.iosUrl} rel="noopener noreferrer">App Store</a> : null}
              {intent ? <a className={styles.btn} href={intent}>Mở trong ứng dụng</a> : null}
            </div>
            <span className={styles.muted} style={{ textAlign: 'center', fontSize: 12 }}>Cài xong, mở lại link hoặc quét lại QR</span>
          </div>
        ) : null}
      </div>
    </main>
  );
}

function Chat({ tenantCode, initialConversationId, navigate }: { tenantCode: string; initialConversationId?: string; navigate: (path: string) => void }) {
  const backend = useMemo(() => createBackend('customer'), []);
  const [session, setSession] = useState<'loading' | 'out' | 'in'>('loading');
  const [me, setMe] = useState<{ id: string; displayName: string }>();
  const [name, setName] = useState('');
  const [list, setList] = useState<readonly ConnectConversationView[]>([]);
  const [active, setActive] = useState<string>();
  const [panel, setPanel] = useState<'chat' | 'devices'>('chat');
  const [groupInfoOpen, setGroupInfoOpen] = useState(false);
  const [devices, setDevices] = useState<Awaited<ReturnType<typeof customerApi.sessions>>>([]);

  const loadList = useCallback(async () => {
    const result = await backend.conversations();
    setList(result.items);
    const wanted = initialConversationId ?? (typeof window === 'undefined' ? null : new URLSearchParams(window.location.search).get('c'));
    setActive((current) => current ?? result.items.find((item) => item.id === wanted)?.id ?? result.items[0]?.id);
  }, [backend, initialConversationId]);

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
        customerApi.portal(tenantCode).then((p) => remember(p.tenantCode, p.tenantName)).catch(() => undefined);
        setName((await customerApi.portal(tenantCode)).tenantName);
      })
      .catch(() => setSession('out'));
  }, [tenantCode, loadList]);
  useConnectRealtime('customer', () => void loadList().catch(() => undefined), 30_000);
  // Đã cho phép thông báo từ trước: làm mới đăng ký của trình duyệt (khoá đổi, phiên mới) mà không hỏi lại.
  useEffect(() => {
    if (session === 'in') void refreshBrowserSubscription().catch(() => undefined);
  }, [session]);

  if (session === 'loading') return <main className={`${styles.root} ${styles.page}`}><p className={styles.muted}>Đang tải…</p></main>;
  if (session === 'out' || !me) {
    return (
      <main className={`${styles.root} ${styles.page}`}>
        <div className={styles.card}>
          <h1 className={styles.title}>Bạn chưa vào doanh nghiệp này</h1>
          <p className={styles.muted}>Mở lại link hoặc quét lại QR của doanh nghiệp.</p>
          <button type="button" className={`${styles.btn} ${styles.btnPrimary}`} onClick={() => navigate('/ghep')}>Ghép thiết bị bằng mã</button>
        </div>
      </main>
    );
  }
  const current = list.find((c) => c.id === active);
  return (
    <CustomerCallProvider me={me.id}>
    <main className={styles.root} style={{ height: '100dvh', display: 'grid', gridTemplateRows: 'auto minmax(0, 1fr)' }}>
      <header className={styles.head}>
        <div className={styles.headTitle}>{name || tenantCode} · {me.displayName}</div>
        <button type="button" className={styles.iconBtn} onClick={() => { setPanel(panel === 'chat' ? 'devices' : 'chat'); void customerApi.sessions().then(setDevices); }} aria-label="Thiết bị đăng nhập"><MonitorSmartphone size={18} /></button>
        <button type="button" className={styles.iconBtn} aria-label="Đăng xuất" onClick={() => void unsubscribeBrowserNotifications().catch(() => undefined).then(() => customerApi.logout()).then(() => navigate('/'))}><LogOut size={18} /></button>
      </header>
      {panel === 'devices' ? (
        <div className={styles.page}>
          <h2 className={styles.title}>Thiết bị đăng nhập</h2>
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
      ) : (
        <div style={{ display: 'grid', gridTemplateRows: 'auto minmax(0, 1fr)', minHeight: 0 }}>
        <NotifyPrompt tenantName={name} tenantCode={tenantCode} />
        <div className={`${styles.shell} ${active ? styles.shellThread : ''}`}>
          {list.length > 1 || !active ? (
            <nav className={styles.list} aria-label="Hội thoại">
              {list.map((c) => (
                <button key={c.id} type="button" className={`${styles.row} ${c.id === active ? styles.rowActive : ''}`} onClick={() => setActive(c.id)}>
                  <span className={styles.rowTop}><span className={styles.rowTitle}>{c.title}</span>{c.unreadCount > 0 ? <span className={styles.badge}>{c.unreadCount}</span> : null}</span>
                  <span className={styles.rowPreview}>{c.lastMessage?.excerpt || (c.lastMessage?.attachmentCount ? 'Tệp đính kèm' : '')}</span>
                </button>
              ))}
            </nav>
          ) : null}
          {current ? <ConnectThread key={current.id} backend={backend} conversationId={current.id} meId={me.id} title={current.title ?? 'Hội thoại'} onBack={list.length > 1 ? () => setActive(undefined) : undefined} onChanged={() => void loadList()} headerExtra={current.kind === 'group' ? <button type="button" className={styles.btn} aria-expanded={groupInfoOpen} onClick={() => setGroupInfoOpen((v) => !v)}>Nhóm</button> : <CustomerCallButtons conversationId={current.id} />} /> : <div className={styles.empty}>Chưa có hội thoại</div>}
        </div>
        {groupInfoOpen && current?.kind === 'group' ? <div className={styles.card} style={{ margin: 8, maxHeight: '45dvh', overflow: 'auto' }}><GroupPanel kind="customer" conversationId={current.id} meId={me.id} people={current.people} backend={backend} onChanged={() => void loadList()} /></div> : null}
        </div>
      )}
    </main>
    </CustomerCallProvider>
  );
}

/** Máy đang đăng nhập duyệt máy mới: nhập mã hiện trên máy mới, xem tên máy rồi mới đồng ý. */
function ApproveBox() {
  // Người duyệt PHẢI GÕ LẠI mã ngắn đang hiện trên máy mới (không tự điền từ link/QR), nên không ai duyệt được máy lạ chỉ bằng cách bấm một đường link.
  const [code, setCode] = useState('');
  const [info, setInfo] = useState<{ deviceName: string; userAgent: string; ipHint: string; createdAt: string }>();
  const [message, setMessage] = useState<string>();
  return (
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
  );
}

/** Máy MỚI: hiện QR và mã ngắn, chờ máy cũ duyệt (hạn ~2 phút), rồi vào đúng tài khoản. */
function Pair({ navigate }: { navigate: (path: string) => void }) {
  const [state, setState] = useState<{ code: string; pairingId: string; pollSecret: string; qr: string; expiresAt: number }>();
  const [status, setStatus] = useState<string>('Đang tạo mã…');
  const start = useCallback(async () => {
    const started = await customerApi.pairingStart(deviceName());
    const qr = await QRCode.toDataURL(`${window.location.origin}/ghep/${started.code}`, { margin: 1, width: 220 });
    setState({ code: started.code, pairingId: started.pairingId, pollSecret: started.pollSecret, qr, expiresAt: Date.now() + started.expiresInSeconds * 1000 });
    setStatus('Mở SVN Connect trên máy đang đăng nhập, vào Thiết bị đăng nhập, rồi quét mã hoặc nhập mã bên dưới.');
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
    <main className={`${styles.root} ${styles.page}`}>
      <div className={styles.card}>
        <h1 className={styles.title}>Ghép thiết bị</h1>
        {state ? <><img src={state.qr} alt="Mã QR ghép thiết bị" width={220} height={220} style={{ justifySelf: 'center' }} /><p style={{ textAlign: 'center', fontSize: 24, letterSpacing: 4, fontWeight: 700 }}>{state.code.slice(0, 4)} {state.code.slice(4)}</p></> : null}
        <p className={styles.muted}>{status}</p>
        <button type="button" className={styles.btn} onClick={() => void start()}>Tạo mã mới</button>
      </div>
    </main>
  );
}
