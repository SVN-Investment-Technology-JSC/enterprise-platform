'use client';

import {
  CONNECT_ACCOUNT_ERRORS,
  CONNECT_CUSTOMER_THEME,
  CONNECT_PASSWORD_MAX_LENGTH,
  CONNECT_PASSWORD_MIN_LENGTH,
  inviteExpiryText,
  looksLikeCustomerPhone,
  normalizeInviteShortCode,
  type ConnectAccountCompany,
  type ConnectAccountMeResponse,
  type ConnectAccountTerms,
  type ConnectPortalInfo,
} from '@enterprise-platform/contracts-connect';
import { ArrowLeft, LogIn, LogOut, MonitorSmartphone } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react';
import { accountAuthApi, companyHomePath, ConnectAccountApiError } from './account-auth-api';
import { ConnectApiError, customerApi } from './connect-api';
import s from './customer-account.module.css';
import { deviceKind, openAppHref, recalledTenants, rememberTenant } from './portal-local';
import { GroupInvitePreview } from './group-invite-preview';
import { TurnstileWidget } from './turnstile';
import { brandInitials, copyText, Dialog, shortTime, useQr } from './ui-parts';

/* ------------------------------------------------------------------ Khung chung (màu mẫu) ------------------------------------------------------------------ */

/** Biến màu của các màn tài khoản lấy từ CONNECT_CUSTOMER_THEME (một bảng màu cho web và app). */
export function accountThemeStyle(): CSSProperties {
  const t = CONNECT_CUSTOMER_THEME;
  return {
    '--ca-primary': t.primary, '--ca-primary-text': t.primaryText, '--ca-page-bg': t.pageBg, '--ca-surface': t.surface, '--ca-text': t.text, '--ca-muted': t.muted,
    '--ca-border': t.border, '--ca-input-border': t.inputBorder, '--ca-input-bg': t.inputBg, '--ca-card-bg': t.cardBg, '--ca-card-border': t.cardBorder, '--ca-badge': t.badge,
    '--ca-success': t.success, '--ca-danger': t.danger, '--ca-warning-bg': t.warningBg, '--ca-warning-border': t.warningBorder, '--ca-warning-text': t.warningText,
    '--ca-avatar-bg': t.avatarBlueBg, '--ca-avatar-text': t.avatarBlueText,
  } as CSSProperties;
}

/** Màn kiểu điện thoại của mẫu: thanh xanh trên cùng + thân. */
export function AccountScreen({ title, onBack, right, children, center }: { title: ReactNode; onBack?: () => void; right?: ReactNode; children: ReactNode; center?: boolean }) {
  return (
    <main className={s.screen} style={accountThemeStyle()}>
      <div className={s.frame}>
        <header className={s.top}>
          {onBack ? (
            <button type="button" onClick={onBack} aria-label="Quay lại">
              <ArrowLeft size={18} aria-hidden="true" /> {title}
            </button>
          ) : (
            <span>{title}</span>
          )}
          {right}
        </header>
        <div className={`${s.body} ${center ? s.center : ''}`}>{children}</div>
      </div>
    </main>
  );
}

const PRODUCT = 'SVN Connect';

export function passwordFormProblem(input: { phone: string; password: string; confirm?: string; terms?: boolean; name?: string; needName?: boolean }): string | null {
  if (input.needName && !input.name?.trim()) return 'Nhập tên của bạn.';
  if (!looksLikeCustomerPhone(input.phone)) return 'Số điện thoại chưa đúng.';
  if (input.password.length < CONNECT_PASSWORD_MIN_LENGTH || input.password.length > CONNECT_PASSWORD_MAX_LENGTH) return `Mật khẩu cần từ ${CONNECT_PASSWORD_MIN_LENGTH} ký tự.`;
  if (input.confirm !== undefined && input.confirm !== input.password) return 'Hai lần nhập mật khẩu chưa khớp.';
  if (input.terms === false) return 'Bạn cần đồng ý Thoả thuận ứng dụng.';
  return null;
}

const errorText = (cause: unknown, fallback: string) => (cause instanceof Error && cause.message ? cause.message : fallback);
const isCode = (cause: unknown, code: string) => cause instanceof ConnectAccountApiError && cause.code === code;

/** Thoả thuận ứng dụng (nội dung Super admin nhập). */
export function TermsDialog({ terms, onClose }: { terms: ConnectAccountTerms; onClose: () => void }) {
  return (
    <Dialog label={terms.title} onClose={onClose} head={<h2 style={{ margin: 0, fontSize: 17 }}>{terms.title}</h2>}>
      <div className={s.terms}>{terms.body}</div>
      <p className={s.mut}>Phiên bản {terms.version}</p>
    </Dialog>
  );
}

/** Thoả thuận hiện hành (tải một lần khi cần). */
function useTerms(enabled: boolean): ConnectAccountTerms | undefined {
  const [terms, setTerms] = useState<ConnectAccountTerms>();
  useEffect(() => {
    if (!enabled || terms) return;
    void accountAuthApi.currentTerms().then(setTerms).catch(() => undefined);
  }, [enabled, terms]);
  return terms;
}

function TermsCheck({ checked, onChange, terms }: { checked: boolean; onChange: (value: boolean) => void; terms?: ConnectAccountTerms }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <label className={s.check}>
        <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
        <span>
          Tôi đồng ý với{' '}
          <button type="button" className={s.link} onClick={(e) => { e.preventDefault(); setOpen(true); }} disabled={!terms}>
            Thoả thuận ứng dụng
          </button>
        </span>
      </label>
      {open && terms ? <TermsDialog terms={terms} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

/* ------------------------------------------------------------------ Màn 1 + 2: nhận lời mời, xác minh để vào kênh ------------------------------------------------------------------ */

type InviteStep = 'invite' | 'verify' | 'login' | 'guest';

/** Tên chào ở màn 2: tên điền sẵn của lời mời, không có thì tên công ty của khách theo CRM ("KH0123 – Cty Minh Phát" → "Cty Minh Phát"). */
export function welcomeName(invitation: NonNullable<ConnectPortalInfo['invitation']>): string {
  if (invitation.inviteeName) return invitation.inviteeName;
  const crm = invitation.crmCustomerLabel ?? '';
  return crm.includes('–') ? crm.split('–').slice(1).join('–').trim() : crm;
}

/**
 * Trang mời (link cá nhân, QR công ty, link nhóm, mã gõ tay) theo mẫu màn 1 "Nhận QR mời & kích hoạt" và màn 2 "Đăng nhập / Xác thực" (không OTP: số + mật khẩu tạo tài khoản).
 * Đã đăng nhập tài khoản thì vào thẳng kênh (`account/link`). Số đã có tài khoản thì mời "Đăng nhập để liên kết". Vẫn còn đường vào nhanh không cần tài khoản.
 */
export function InviteLanding({ tenantCode, invitationCode, navigate }: { tenantCode: string; invitationCode: string; navigate: (path: string) => void }) {
  const [info, setInfo] = useState<ConnectPortalInfo & { captchaSiteKey: string | null }>();
  const [account, setAccount] = useState<ConnectAccountMeResponse | null>();
  const [loadError, setLoadError] = useState<string>();
  const [step, setStep] = useState<InviteStep>('invite');
  const [href, setHref] = useState('');
  const [device, setDevice] = useState<'android' | 'ios' | 'desktop'>('desktop');
  const [stores, setStores] = useState(false);
  const [notice, setNotice] = useState<string>();
  useEffect(() => {
    setHref(window.location.href);
    setDevice(deviceKind(navigator.userAgent));
  }, []);
  useEffect(() => {
    customerApi
      .portal(tenantCode, invitationCode)
      .then(setInfo)
      .catch((cause: unknown) => setLoadError(errorText(cause, 'Không mở được lời mời.')));
    void accountAuthApi.current().then(setAccount).catch(() => setAccount(null));
  }, [tenantCode, invitationCode]);
  const qr = useQr(href || undefined, 360);

  if (loadError && !info) return <AccountScreen title={PRODUCT} center><p className={s.err} role="alert">{loadError}</p></AccountScreen>;
  if (!info) return <AccountScreen title={PRODUCT} center><p className={s.mut}>Đang mở lời mời…</p></AccountScreen>;
  const invitation = info.invitation;
  if (!invitation) {
    return (
      <AccountScreen title={PRODUCT} center>
        <p className={s.lead}>Công ty <b>{info.tenantName}</b></p>
        <p className={s.note} role="alert">Link đã hết hạn hoặc đã dùng. Nhờ doanh nghiệp gửi link mới.</p>
        <button type="button" className={s.link} onClick={() => navigate('/')}>Về trang chủ</button>
      </AccountScreen>
    );
  }
  const entered = (code: string, name: string, joined?: string | null) => {
    rememberTenant(code, name);
    navigate(companyHomePath(code, joined));
  };

  if (step === 'verify' || step === 'login' || step === 'guest') {
    return (
      <VerifyStep
        info={info}
        invitation={invitation}
        account={account ?? null}
        tenantCode={tenantCode}
        invitationCode={invitationCode}
        step={step}
        setStep={setStep}
        onAccountGone={() => setAccount(null)}
        onEntered={(joined) => entered(tenantCode, info.tenantName, joined)}
      />
    );
  }

  const { app } = info;
  const store = device === 'android' ? app.androidUrl : device === 'ios' ? app.iosUrl : null;
  const appTarget = (device === 'android' ? openAppHref(device, href, app) : null) ?? store;
  const expiry = inviteExpiryText(invitation.expiresAt, invitation.maxUses);
  const shortCode = invitation.shortCode ? normalizeInviteShortCode(invitation.shortCode) : null;
  return (
    <AccountScreen title={PRODUCT} center>
      <p className={s.lead}>
        Công ty <b>{info.tenantName}</b>{' '}
        {invitation.kind === 'group' ? <>mời bạn tham gia nhóm <b>{invitation.label}</b></> : 'mời bạn tham gia kênh làm việc'}
      </p>
      {qr ? <img className={s.qr} src={qr} alt="QR lời mời" width={150} height={150} /> : <span className={s.qr} aria-hidden="true" />}
      <p className={s.mut}>Quét QR hoặc mở link mời{expiry ? ` (${expiry})` : ''}</p>
      {appTarget ? (
        <a className={s.btn} href={appTarget} rel="noopener noreferrer">Mở ứng dụng / Tải app</a>
      ) : (
        <button type="button" className={s.btn} onClick={() => setStores((value) => !value)} aria-expanded={stores}>Mở ứng dụng / Tải app</button>
      )}
      {stores && !appTarget ? (
        <p className={s.mut}>
          {app.iosUrl ? <a className={s.link} href={app.iosUrl} rel="noopener noreferrer">App Store</a> : null}
          {app.iosUrl && app.androidUrl ? ' · ' : null}
          {app.androidUrl ? <a className={s.link} href={app.androidUrl} rel="noopener noreferrer">CH Play</a> : null}
        </p>
      ) : null}
      {shortCode ? (
        <button
          type="button"
          className={`${s.btn} ${s.outline}`}
          onClick={() => void copyText(shortCode).then((ok) => setNotice(ok ? 'Đã sao chép mã mời. Trong ứng dụng, chọn "Nhập mã mời" rồi dán mã.' : `Mã mời: ${shortCode}`))}
        >
          Nhập mã mời: <span className={s.code}>{shortCode}</span>
        </button>
      ) : null}
      {notice ? <p className={s.ok} role="status">{notice}</p> : null}
      {invitation.crmCustomerLabel ? <p className={s.mut}>Mã mời gắn sẵn với khách hàng trong ERP ({invitation.crmCustomerLabel})</p> : null}
      <div className={s.grow} />
      <button type="button" className={s.link} onClick={() => setStep('verify')}>Tiếp tục trên trình duyệt</button>
    </AccountScreen>
  );
}

function VerifyStep({ info, invitation, account, tenantCode, invitationCode, step, setStep, onAccountGone, onEntered }: {
  info: ConnectPortalInfo & { captchaSiteKey: string | null };
  invitation: NonNullable<ConnectPortalInfo['invitation']>;
  account: ConnectAccountMeResponse | null;
  tenantCode: string;
  invitationCode: string;
  step: InviteStep;
  setStep: (step: InviteStep) => void;
  onAccountGone: () => void;
  onEntered: (joinedConversationId?: string | null) => void;
}) {
  const prefilled = invitation.inviteeName ?? '';
  const [name, setName] = useState(prefilled);
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [agree, setAgree] = useState(false);
  const [captcha, setCaptcha] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [phoneTaken, setPhoneTaken] = useState(false);
  const [groupReady, setGroupReady] = useState(false);
  const terms = useTerms(step === 'verify');
  const needName = !prefilled;
  const captchaNeeded = Boolean(info.captchaSiteKey);
  // Mã gõ tay → "Qua mã"; link trong QR có `?v=qr` (phần W3: lưu vết "Qua QR"); còn lại "Qua link".
  const qrParam = typeof window === 'undefined' ? null : new URLSearchParams(window.location.search).get('v');
  const via = /^[23456789A-HJ-NP-Z]{3}-[23456789A-HJ-NP-Z]{4}$/.test(invitationCode) ? 'code' : qrParam === 'qr' ? 'qr' : 'link';
  const title = `Chào mừng ${welcomeName(invitation) || 'bạn'}`;
  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(undefined);
    try {
      await work();
    } finally {
      setBusy(false);
    }
  };

  const linkWithAccount = () =>
    run(async () => {
      try {
        const linked = await accountAuthApi.link({ tenantCode, invitationCode, via });
        onEntered(linked.session.joinedConversationId);
      } catch (cause) {
        if (cause instanceof ConnectApiError && cause.status === 401) onAccountGone();
        setError(errorText(cause, 'Không vào được kênh.'));
      }
    });

  const register = (event: FormEvent) => {
    event.preventDefault();
    const problem = passwordFormProblem({ phone, password, confirm, terms: agree, name, needName });
    if (problem) return setError(problem);
    if (!terms) return setError('Chưa tải được Thoả thuận ứng dụng. Vui lòng thử lại.');
    void run(async () => {
      try {
        const session = await accountAuthApi.register({
          tenantCode, invitationCode, displayName: name.trim(), phone: phone.trim(), password, acceptTermsVersion: terms.version, via, ...(captcha ? { captchaToken: captcha } : {}),
        });
        onEntered(session.session?.joinedConversationId);
      } catch (cause) {
        if (isCode(cause, CONNECT_ACCOUNT_ERRORS.phoneTaken)) {
          setPhoneTaken(true);
          setError(undefined);
          return;
        }
        setError(isCode(cause, CONNECT_ACCOUNT_ERRORS.termsOutdated) ? 'Thoả thuận ứng dụng vừa được cập nhật. Tải lại trang rồi đồng ý bản mới.' : errorText(cause, 'Không tạo được tài khoản.'));
      }
    });
  };

  const loginAndLink = (event: FormEvent) => {
    event.preventDefault();
    const problem = passwordFormProblem({ phone, password });
    if (problem) return setError(problem);
    void run(async () => {
      try {
        await accountAuthApi.login({ phone: phone.trim(), password, platform: 'web', ...(captcha ? { captchaToken: captcha } : {}) });
        const linked = await accountAuthApi.link({ tenantCode, invitationCode, via });
        onEntered(linked.session.joinedConversationId);
      } catch (cause) {
        setError(errorText(cause, 'Không đăng nhập được.'));
      }
    });
  };

  const startGuest = (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim()) return setError('Nhập tên của bạn.');
    void run(async () => {
      try {
        const session = await customerApi.startGuest({ tenantCode, invitationCode, displayName: name.trim(), ...(captcha ? { captchaToken: captcha } : {}), via });
        onEntered(session?.joinedConversationId);
      } catch (cause) {
        setError(errorText(cause, 'Không bắt đầu được.'));
      }
    });
  };

  // Máy chủ đối chiếu tên thao tác của mã: đăng ký/đăng nhập tài khoản `login`, vào nhanh `connect-guest`.
  const captchaBox = captchaNeeded ? <TurnstileWidget key={step} siteKey={info.captchaSiteKey as string} action={step === 'guest' ? 'connect-guest' : 'login'} onToken={setCaptcha} /> : null;
  const blocked = busy || (captchaNeeded && !captcha);
  const ticks = (
    <ul className={s.ticks}>
      <li>✔ Tên &amp; công ty tự điền từ lời mời</li>
      <li>✔ Hỗ trợ Face ID / vân tay lần sau</li>
      <li>✔ Khách chỉ thấy kênh của mình (phân quyền ERP)</li>
    </ul>
  );

  // Đã đăng nhập tài khoản trên trình duyệt này: vào thẳng kênh của lời mời.
  if (account && step === 'verify') {
    return (
      <AccountScreen title={title} onBack={() => setStep('invite')}>
        <p>Bạn đang đăng nhập bằng số <b>{account.account.phone ?? account.account.displayName}</b>.</p>
        {error ? <p className={s.err} role="alert">{error}</p> : null}
        <button type="button" className={s.btn} disabled={busy} onClick={() => void linkWithAccount()}>Vào kênh</button>
        <button type="button" className={s.link} onClick={() => void accountAuthApi.logout().catch(() => undefined).then(onAccountGone)}>Dùng tài khoản khác</button>
        {ticks}
      </AccountScreen>
    );
  }

  if (step === 'login') {
    return (
      <AccountScreen title={title} onBack={() => setStep('verify')}>
        <p>Đăng nhập để liên kết <b>{info.tenantName}</b> vào tài khoản của bạn:</p>
        <form onSubmit={loginAndLink} noValidate>
          <input className={s.input} aria-label="Số điện thoại" placeholder="Số điện thoại" inputMode="tel" autoComplete="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />
          <input className={s.input} aria-label="Mật khẩu" placeholder="Mật khẩu" type="password" autoComplete="current-password" maxLength={CONNECT_PASSWORD_MAX_LENGTH} value={password} onChange={(e) => setPassword(e.target.value)} />
          {captchaBox}
          {error ? <p className={s.err} role="alert">{error}</p> : null}
          <button type="submit" className={s.btn} disabled={blocked}>Đăng nhập</button>
        </form>
        <p className={s.mut}>Quên mật khẩu? Nhờ nhân viên phụ trách gửi “link vào lại”, mở link rồi đặt mật khẩu mới.</p>
      </AccountScreen>
    );
  }

  if (step === 'guest') {
    return (
      <AccountScreen title={title} onBack={() => setStep('verify')}>
        <p>Vào nhanh không cần tài khoản (chỉ trên trình duyệt này):</p>
        <form onSubmit={startGuest} noValidate>
          <input className={s.input} aria-label="Tên của bạn" placeholder="Tên của bạn" maxLength={80} autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} />
          {captchaBox}
          {error ? <p className={s.err} role="alert">{error}</p> : null}
          <button type="submit" className={s.btn} disabled={blocked || !name.trim()}>Bắt đầu chat</button>
        </form>
      </AccountScreen>
    );
  }

  return (
    <AccountScreen title={title} onBack={() => setStep('invite')}>
      {invitation.kind === 'group' && !groupReady ? (
        /* Màn 21 (phần W3): ảnh/tên nhóm, số thành viên, người mời; "Xin tham gia" mở tiếp phần xác minh bên dưới. */
        <GroupInvitePreview tenantCode={tenantCode} invitationCode={invitationCode} onJoin={() => setGroupReady(true)} onDecline={() => setStep('invite')} />
      ) : null}
      {invitation.kind === 'group' && !groupReady ? null : <>
      <p>Xác minh để vào kênh:</p>
      <form onSubmit={register} noValidate>
        {needName ? <input className={s.input} aria-label="Tên của bạn" placeholder="Tên của bạn" maxLength={80} autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} /> : null}
        <input className={s.input} aria-label="Số điện thoại" placeholder="Số điện thoại" inputMode="tel" autoComplete="tel" value={phone} onChange={(e) => { setPhone(e.target.value); setPhoneTaken(false); }} />
        <input className={s.input} aria-label="Mật khẩu" placeholder={`Mật khẩu (từ ${CONNECT_PASSWORD_MIN_LENGTH} ký tự)`} type="password" autoComplete="new-password" maxLength={CONNECT_PASSWORD_MAX_LENGTH} value={password} onChange={(e) => setPassword(e.target.value)} />
        <input className={s.input} aria-label="Nhập lại mật khẩu" placeholder="Nhập lại mật khẩu" type="password" autoComplete="new-password" maxLength={CONNECT_PASSWORD_MAX_LENGTH} value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        <TermsCheck checked={agree} onChange={setAgree} terms={terms} />
        {captchaBox}
        {error ? <p className={s.err} role="alert">{error}</p> : null}
        {phoneTaken ? (
          <div className={s.note} role="alert">
            Số này đã có tài khoản.{' '}
            <button type="button" className={s.link} onClick={() => { setError(undefined); setStep('login'); }}>Đăng nhập để liên kết</button>
          </div>
        ) : null}
        <button type="submit" className={s.btn} disabled={blocked}>Tạo tài khoản và vào kênh</button>
      </form>
      <button type="button" className={s.link} onClick={() => { setError(undefined); setStep('login'); }}>Đã có tài khoản? Đăng nhập để liên kết</button>
      {ticks}
      <div className={s.grow} />
      <button type="button" className={s.link} onClick={() => { setError(undefined); setStep('guest'); }}>Vào nhanh không cần tài khoản</button>
      </>}
    </AccountScreen>
  );
}

/* ------------------------------------------------------------------ Trang chủ cổng khách ------------------------------------------------------------------ */

/** Ô "Nhập mã mời" (mã gõ tay ABC-7K2Q): tra mã rồi mở đúng lời mời. */
export function InviteCodeBox({ navigate }: { navigate: (path: string) => void }) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const normalized = normalizeInviteShortCode(code);
    if (!normalized) return setError('Mã mời gồm 7 ký tự, ví dụ ABC-7K2Q.');
    setBusy(true);
    setError(undefined);
    accountAuthApi
      .resolveInviteCode(normalized)
      .then((found) => navigate(found.path))
      .catch((cause: unknown) => setError(cause instanceof ConnectApiError && cause.status === 404 ? 'Mã mời không đúng hoặc đã hết hạn.' : errorText(cause, 'Không mở được mã mời.')))
      .finally(() => setBusy(false));
  };
  return (
    <form onSubmit={submit} noValidate>
      <p className={s.section}>Nhập mã mời</p>
      <input className={s.input} aria-label="Mã mời" placeholder="ABC-7K2Q" autoCapitalize="characters" autoCorrect="off" autoComplete="off" maxLength={9} value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} />
      {error ? <p className={s.err} role="alert">{error}</p> : null}
      <button type="submit" className={`${s.btn} ${s.outline}`} disabled={busy || !code.trim()}>Mở lời mời</button>
    </form>
  );
}

function CompanyRow({ company, onOpen }: { company: ConnectAccountCompany; onOpen: () => void }) {
  return (
    <button type="button" className={s.row} onClick={onOpen} disabled={company.status !== 'active'}>
      <span className={s.av}>{company.logoUrl ? <img src={company.logoUrl} alt="" /> : brandInitials(company.tenantName)}</span>
      <span className={s.rowText}>
        <b>{company.tenantName}</b>
        <span className={s.mut}>{company.status === 'blocked' ? 'Doanh nghiệp đã tạm dừng kênh với bạn' : (company.lastMessagePreview ?? (company.myCompanyName ? `Khách hàng: ${company.myCompanyName}` : 'Chưa có tin nhắn'))}</span>
      </span>
      {company.unread > 0 ? <span className={s.badge}>{company.unread > 99 ? '99+' : company.unread}</span> : company.lastMessageAt ? <span className={s.mut}>{shortTime(company.lastMessageAt)}</span> : null}
    </button>
  );
}

/**
 * Trang chủ cổng khách. Đã đăng nhập tài khoản: vùng "Công việc" (các doanh nghiệp đang làm việc cùng, số chưa đọc; bấm là vào, không đăng nhập lại) + ô "Nhập mã mời".
 * Chưa đăng nhập: doanh nghiệp đã vào trên máy này, ô "Nhập mã mời", nút "Đăng nhập" mở trang đăng nhập chung của SVN ERP (không có ô đăng nhập riêng ở đây).
 * Vùng "Cá nhân" và Cài đặt tài khoản do phần khác (W7, W1) gắn vào sau.
 */
export function PortalHome({ navigate, erpLoginUrl }: { navigate: (path: string) => void; erpLoginUrl?: string }) {
  const [account, setAccount] = useState<ConnectAccountMeResponse | null>();
  const [error, setError] = useState<string>();
  const known = useMemo(() => (typeof window === 'undefined' ? [] : recalledTenants()), []);
  useEffect(() => {
    void accountAuthApi.current().then(setAccount).catch(() => setAccount(null));
  }, []);
  const open = useCallback(
    (company: ConnectAccountCompany) => {
      setError(undefined);
      accountAuthApi
        .companyToken(company.tenantCode)
        .then((session) => {
          rememberTenant(session.profile.tenantCode, session.profile.tenantName);
          navigate(`/${session.profile.tenantCode}`);
        })
        .catch((cause: unknown) => setError(errorText(cause, 'Không vào được doanh nghiệp này.')));
    },
    [navigate],
  );

  if (account === undefined) return <AccountScreen title={PRODUCT} center><p className={s.mut}>Đang tải…</p></AccountScreen>;
  if (account) {
    const logout = () => void accountAuthApi.logout().catch(() => undefined).then(() => setAccount(null));
    return (
      <AccountScreen title={PRODUCT} right={<button type="button" onClick={logout} aria-label="Đăng xuất"><LogOut size={17} aria-hidden="true" /></button>}>
        <p className={s.mut}>Xin chào <b>{account.account.displayName}</b></p>
        <p className={s.section}>Công việc</p>
        {error ? <p className={s.err} role="alert">{error}</p> : null}
        {account.companies.length === 0 ? <p className={s.mut}>Chưa có doanh nghiệp nào. Mở link, quét QR hoặc nhập mã mời của doanh nghiệp.</p> : null}
        {account.companies.map((company) => <CompanyRow key={company.tenantCode} company={company} onOpen={() => open(company)} />)}
        <InviteCodeBox navigate={navigate} />
      </AccountScreen>
    );
  }
  return (
    <AccountScreen title={PRODUCT}>
      <p className={`${s.lead} ${s.center}`}>Mở link hoặc quét QR của doanh nghiệp để bắt đầu</p>
      {known.length > 0 ? (
        <>
          <p className={s.section}>Đã vào trên máy này</p>
          {known.map((item) => (
            <button key={item.code} type="button" className={s.row} onClick={() => navigate(`/${item.code}`)}>
              <span className={s.av}>{brandInitials(item.name)}</span>
              <span className={s.rowText}><b>{item.name}</b></span>
            </button>
          ))}
        </>
      ) : null}
      <InviteCodeBox navigate={navigate} />
      <div className={s.grow} />
      {erpLoginUrl ? (
        <>
          <a className={s.btn} href={erpLoginUrl}><LogIn size={15} aria-hidden="true" /> Đăng nhập</a>
          <p className={`${s.mut} ${s.center}`}>Đã có tài khoản? Đăng nhập bằng số điện thoại và mật khẩu ở trang đăng nhập SVN ERP.</p>
        </>
      ) : null}
      <button type="button" className={s.link} onClick={() => navigate('/ghep')}><MonitorSmartphone size={14} aria-hidden="true" /> Đăng nhập bằng mã từ máy khác</button>
    </AccountScreen>
  );
}

/* ------------------------------------------------------------------ Tạo tài khoản khi đang ở phiên doanh nghiệp ------------------------------------------------------------------ */

const claimDismissKey = (tenantCode: string, accountId: string) => `connect.claim-later:${tenantCode}:${accountId}`;

/** Lời nhắc ở đầu danh sách (thay lời nhắc "đặt mật khẩu" cũ): khách vào bằng link, chưa có tài khoản. "Để sau" nhớ theo doanh nghiệp + tài khoản. */
export function ClaimPrompt({ tenantCode, accountId, hasAccount, onOpen }: { tenantCode: string; accountId: string; hasAccount: boolean | undefined; onOpen: () => void }) {
  const [dismissed, setDismissed] = useState(() => {
    try {
      return typeof window !== 'undefined' && window.localStorage.getItem(claimDismissKey(tenantCode, accountId)) === '1';
    } catch {
      return false;
    }
  });
  if (hasAccount !== false || dismissed) return null;
  const later = () => {
    setDismissed(true);
    try {
      window.localStorage.setItem(claimDismissKey(tenantCode, accountId), '1');
    } catch {
      /* chặn lưu trữ: chỉ ẩn trong lần mở này */
    }
  };
  return (
    <div className={s.banner} style={accountThemeStyle()} role="note">
      <span>Tạo tài khoản để lần sau đăng nhập bằng số điện thoại</span>
      <span className={s.bannerActions}>
        <button type="button" className={`${s.btn} ${s.small}`} onClick={onOpen}>Tạo tài khoản</button>
        <button type="button" className={s.link} onClick={later}>Để sau</button>
      </span>
    </div>
  );
}

/** Hộp "Tạo tài khoản" (account/claim): số + mật khẩu + đồng ý thoả thuận; số đã có tài khoản thì "Đăng nhập để liên kết" (claim `existing`). */
export function ClaimDialog({ displayName, onClose, onDone }: { displayName: string; onClose: () => void; onDone: () => void }) {
  const [mode, setMode] = useState<'create' | 'existing'>('create');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [agree, setAgree] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const terms = useTerms(mode === 'create');
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const problem = mode === 'create' ? passwordFormProblem({ phone, password, confirm, terms: agree }) : passwordFormProblem({ phone, password });
    if (problem) return setError(problem);
    if (mode === 'create' && !terms) return setError('Chưa tải được Thoả thuận ứng dụng. Vui lòng thử lại.');
    setBusy(true);
    setError(undefined);
    accountAuthApi
      .claim(mode === 'create' ? { phone: phone.trim(), password, displayName, acceptTermsVersion: terms?.version ?? '' } : { phone: phone.trim(), password, acceptTermsVersion: '', existing: true })
      .then(() => onDone())
      .catch((cause: unknown) => {
        if (isCode(cause, CONNECT_ACCOUNT_ERRORS.phoneTaken)) {
          setMode('existing');
          setPassword('');
          setConfirm('');
          setError('Số này đã có tài khoản. Đăng nhập để liên kết doanh nghiệp này vào tài khoản đó.');
          return;
        }
        setError(errorText(cause, 'Không tạo được tài khoản.'));
      })
      .finally(() => setBusy(false));
  };
  return (
    <Dialog label="Tạo tài khoản" onClose={onClose} head={<h2 style={{ margin: 0, fontSize: 17 }}>{mode === 'create' ? 'Tạo tài khoản' : 'Đăng nhập để liên kết'}</h2>}>
      <div style={accountThemeStyle()}>
        <form onSubmit={submit} noValidate>
          <p className={s.mut}>{mode === 'create' ? 'Lần sau đăng nhập bằng số điện thoại và mật khẩu, trên mọi máy, không cần link.' : 'Doanh nghiệp này sẽ hiện trong tài khoản của bạn.'}</p>
          <input className={s.input} aria-label="Số điện thoại" placeholder="Số điện thoại" inputMode="tel" autoComplete="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />
          <input className={s.input} aria-label="Mật khẩu" placeholder={mode === 'create' ? `Mật khẩu (từ ${CONNECT_PASSWORD_MIN_LENGTH} ký tự)` : 'Mật khẩu'} type="password" autoComplete={mode === 'create' ? 'new-password' : 'current-password'} maxLength={CONNECT_PASSWORD_MAX_LENGTH} value={password} onChange={(e) => setPassword(e.target.value)} />
          {mode === 'create' ? (
            <>
              <input className={s.input} aria-label="Nhập lại mật khẩu" placeholder="Nhập lại mật khẩu" type="password" autoComplete="new-password" maxLength={CONNECT_PASSWORD_MAX_LENGTH} value={confirm} onChange={(e) => setConfirm(e.target.value)} />
              <TermsCheck checked={agree} onChange={setAgree} terms={terms} />
            </>
          ) : null}
          {error ? <p className={s.err} role="alert">{error}</p> : null}
          <button type="submit" className={s.btn} disabled={busy}>{mode === 'create' ? 'Tạo tài khoản' : 'Đăng nhập và liên kết'}</button>
          {mode === 'existing' ? <button type="button" className={s.link} onClick={() => { setMode('create'); setError(undefined); }}>Dùng số khác</button> : null}
        </form>
      </div>
    </Dialog>
  );
}
