'use client';

import {
  CONNECT_ACCOUNT_ERRORS,
  CONNECT_ACCOUNT_LOCKED_TEXT,
  CONNECT_PASSWORD_MAX_LENGTH,
  CONNECT_PASSWORD_MIN_LENGTH,
  looksLikeCustomerPhone,
  termsAcceptanceRequired,
  normalizeInviteShortCode,
  type ConnectAccountCompany,
  type ConnectAccountMeResponse,
  type ConnectAccountTerms,
  type ConnectInvitePhoneResponse,
  type ConnectPortalInfo,
} from '@enterprise-platform/contracts-connect';
import { ArrowLeft, LogIn, LogOut, MonitorSmartphone } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { accountAuthApi, ConnectAccountApiError } from './account-auth-api';
import { accountApi } from './account-settings-api';
import { ConnectApiError } from './connect-api';
import s from './customer-account.module.css';
import { recalledTenants, rememberTenant } from './portal-local';
import { GroupInvitePreview } from './group-invite-preview';
import { TurnstileWidget } from './turnstile';
import { useCxThemeRoot } from './customer-theme';
import { TermsBody } from './terms-body';
import { brandInitials, Dialog, shortTime } from './ui-parts';

/* ------------------------------------------------------------------ Khung chung (giao diện ERP của công ty) ------------------------------------------------------------------ */

/**
 * Màn kiểu điện thoại: thanh tiêu đề TRẮNG kiểu ERP + thân. Màu theo giao diện của doanh nghiệp đang mở (`CxThemeProvider` của trang mời / cổng; chưa biết công ty thì
 * mặc định ERP); biến `--ca-*` dẫn xuất từ `--cx-*` ở customer-account.module.css.
 */
export function AccountScreen({ title, onBack, right, children, center }: { title: ReactNode; onBack?: () => void; right?: ReactNode; children: ReactNode; center?: boolean }) {
  const theme = useCxThemeRoot();
  return (
    <main className={`${s.screen} ${theme.className}`} style={theme.style}>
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

const PRODUCT = 'ERP Connect';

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
      <TermsBody body={terms.body} />
      <p className={s.mut}>Phiên bản {terms.version}</p>
    </Dialog>
  );
}

/**
 * Thoả thuận đã đổi (hoặc tài khoản chưa từng đồng ý): chặn vào ứng dụng tới khi khách đồng ý bản hiện hành (Luật BVDLCN 2025). "Không đồng ý" thì đăng xuất;
 * rút đồng ý sau này ở Cài đặt › Thoả thuận (= yêu cầu xoá tài khoản).
 */
export function TermsGate({ terms, onAccepted, onDecline }: { terms: ConnectAccountTerms; onAccepted: () => Promise<void> | void; onDecline: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const accept = () => {
    setBusy(true);
    setError(undefined);
    accountApi
      .acceptTerms(terms.version)
      .then(() => onAccepted())
      .catch((cause: unknown) => setError(errorText(cause, 'Không lưu được. Vui lòng thử lại.')))
      .finally(() => setBusy(false));
  };
  return (
    <AccountScreen title={terms.title}>
      <TermsBody body={terms.body} />
      <p className={s.mut}>Phiên bản {terms.version}</p>
      {error ? <p className={s.err} role="alert">{error}</p> : null}
      <button type="button" className={s.btn} disabled={busy} onClick={accept}>Đồng ý</button>
      <button type="button" className={s.link} disabled={busy} onClick={onDecline}>Không đồng ý</button>
    </AccountScreen>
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
            {terms?.title ?? 'Thoả thuận ứng dụng'}
          </button>
        </span>
      </label>
      {open && terms ? <TermsDialog terms={terms} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

/* ------------------------------------------------------------------ Trang mời: xác nhận số → mật khẩu → vào chat ------------------------------------------------------------------ */

type InviteStep = 'phone' | 'login' | 'create' | 'reset';

/** Tên chào: tên điền sẵn của lời mời, không có thì tên công ty của khách theo CRM ("KH0123 – Cty Minh Phát" → "Cty Minh Phát"). */
export function welcomeName(invitation: NonNullable<ConnectPortalInfo['invitation']>): string {
  if (invitation.inviteeName) return invitation.inviteeName;
  const crm = invitation.crmCustomerLabel ?? '';
  return crm.includes('–') ? crm.split('–').slice(1).join('–').trim() : crm;
}

/** Lối vào để lưu vết người mời: mã gõ tay → "Qua mã"; link trong QR có `?v=qr` → "Qua QR"; còn lại "Qua link". */
export function inviteVia(invitationCode: string): 'link' | 'qr' | 'code' {
  if (/^[23456789A-HJ-NP-Z]{3}-[23456789A-HJ-NP-Z]{4}$/.test(invitationCode)) return 'code';
  const qr = typeof window === 'undefined' ? null : new URLSearchParams(window.location.search).get('v');
  return qr === 'qr' ? 'qr' : 'link';
}

/**
 * Đã đăng nhập tài khoản trên trình duyệt này: áp lời mời ngay (`account/link`) rồi vào chat, không hỏi gì. Trả trạng thái: `checking` (đang xem có phiên không),
 * `none` (chưa đăng nhập → hiện bước xác nhận số), `error` (có phiên nhưng không áp được lời mời: kèm lời nhắn, có thể đăng xuất để dùng số khác).
 */
export function useInviteAutoLink(tenantCode: string, invitationCode: string, onEntered: (joinedConversationId?: string | null) => void, enabled = true) {
  const [state, setState] = useState<{ status: 'checking' | 'none' | 'error'; message?: string; phone?: string | null }>({ status: 'checking' });
  const entered = useRef(onEntered);
  entered.current = onEntered;
  useEffect(() => {
    if (!enabled) return undefined;
    let live = true;
    void (async () => {
      const account = await accountAuthApi.current().catch(() => null);
      if (!live) return;
      if (!account) return setState({ status: 'none' });
      try {
        const linked = await accountAuthApi.link({ tenantCode, invitationCode, via: inviteVia(invitationCode) });
        if (live) entered.current(linked.session.joinedConversationId);
      } catch (cause) {
        if (!live) return;
        if (cause instanceof ConnectApiError && cause.status === 401) return setState({ status: 'none' });
        setState({ status: 'error', message: errorText(cause, 'Không vào được kênh của lời mời này.'), phone: account.account.phone });
      }
    })();
    return () => {
      live = false;
    };
  }, [tenantCode, invitationCode, enabled]);
  const useOther = useCallback(() => {
    void accountAuthApi.logout().catch(() => undefined).then(() => setState({ status: 'none' }));
  }, []);
  return { ...state, useOther };
}

/**
 * Bước vào kênh của MỌI lời mời doanh nghiệp (link cá nhân, link chung/QR, link nhóm, mời đồng nghiệp, mã gõ tay) khi CHƯA đăng nhập:
 *  1. Xác nhận số điện thoại (lời mời gắn sẵn số: điền sẵn dạng che, không đổi được) → máy chủ cho biết số đã có tài khoản chưa (`account/invite/phone`).
 *  2a. Có tài khoản: nhập mật khẩu (`account/invite/login`, áp lời mời luôn); "Quên mật khẩu" theo luật hiện có (link doanh nghiệp cấp cho đúng tài khoản thì đặt lại ngay).
 *  2b. Chưa có: đặt mật khẩu 2 lần + tên (điền sẵn) + đồng ý Thoả thuận (+ mã OTP nếu nền tảng bật) → `account/register`.
 *  3. Xong mới vào chat. Phiên tài khoản nhớ trên trình duyệt (cookie), lần sau mở link là vào thẳng.
 */
export function InviteAccountFlow({ info, invitation, tenantCode, invitationCode, onEntered, onBack }: {
  info: ConnectPortalInfo & { captchaSiteKey: string | null };
  invitation: NonNullable<ConnectPortalInfo['invitation']>;
  tenantCode: string;
  invitationCode: string;
  onEntered: (joinedConversationId?: string | null) => void;
  onBack?: () => void;
}) {
  const prefilled = invitation.inviteeName ?? '';
  const fixedPhone = invitation.phoneMasked ?? null;
  const [step, setStep] = useState<InviteStep>('phone');
  const [name, setName] = useState(prefilled);
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [agree, setAgree] = useState(false);
  const [captcha, setCaptcha] = useState<string | null>(null);
  const [checked, setChecked] = useState<ConnectInvitePhoneResponse>();
  const [otp, setOtp] = useState<{ requestId?: string; code: string; sent?: string }>({ code: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [forgot, setForgot] = useState(false);
  const [groupReady, setGroupReady] = useState(false);
  const terms = useTerms(step === 'create');
  const needName = !prefilled;
  const captchaNeeded = Boolean(info.captchaSiteKey);
  const via = inviteVia(invitationCode);
  const title = `Chào mừng ${welcomeName(invitation) || 'bạn'}`;
  const phoneBody = fixedPhone ? {} : { phone: phone.trim() };
  const run = async (work: () => Promise<void>, fallback: string) => {
    setBusy(true);
    setError(undefined);
    try {
      await work();
    } catch (cause) {
      setError(errorText(cause, fallback));
    } finally {
      setBusy(false);
    }
  };
  const go = (next: InviteStep) => {
    setError(undefined);
    setPassword('');
    setConfirm('');
    setForgot(false);
    setStep(next);
  };

  const confirmPhone = (event: FormEvent) => {
    event.preventDefault();
    if (!fixedPhone && !looksLikeCustomerPhone(phone)) return setError('Số điện thoại chưa đúng.');
    void run(async () => {
      const result = await accountAuthApi.invitePhone({ tenantCode, invitationCode, ...phoneBody });
      setChecked(result);
      go(result.hasAccount ? 'login' : 'create');
    }, 'Không kiểm tra được số điện thoại.');
  };

  const login = (event: FormEvent) => {
    event.preventDefault();
    if (!password) return setError('Nhập mật khẩu.');
    void run(async () => {
      const issued = await accountAuthApi.inviteLogin({ tenantCode, invitationCode, ...phoneBody, password, via, platform: 'web', ...(captcha ? { captchaToken: captcha } : {}) });
      onEntered(issued.session?.joinedConversationId);
    }, 'Không đăng nhập được.');
  };

  const sendOtp = () =>
    void run(async () => {
      const sent = await accountAuthApi.requestOtp({ tenantCode, invitationCode, ...phoneBody, ...(captcha ? { captchaToken: captcha } : {}) });
      setOtp({ requestId: sent.requestId, code: '', sent: `Đã gửi mã tới ${checked?.phoneMasked ?? 'số của bạn'}` });
    }, 'Không gửi được mã xác minh.');

  const register = (event: FormEvent) => {
    event.preventDefault();
    if (needName && !name.trim()) return setError('Nhập tên của bạn.');
    if (password.length < CONNECT_PASSWORD_MIN_LENGTH || password.length > CONNECT_PASSWORD_MAX_LENGTH) return setError(`Mật khẩu cần từ ${CONNECT_PASSWORD_MIN_LENGTH} ký tự.`);
    if (confirm !== password) return setError('Hai lần nhập mật khẩu chưa khớp.');
    if (!agree) return setError('Bạn cần đồng ý Thoả thuận ứng dụng.');
    if (!terms) return setError('Chưa tải được Thoả thuận ứng dụng. Vui lòng thử lại.');
    if (checked?.otpRequired && (!otp.requestId || !otp.code.trim())) return setError('Nhập mã xác minh gửi tới số điện thoại của bạn.');
    void run(async () => {
      try {
        const issued = await accountAuthApi.register({
          tenantCode, invitationCode, displayName: name.trim(), ...phoneBody, password, acceptTermsVersion: terms.version, via,
          ...(captcha ? { captchaToken: captcha } : {}), ...(otp.requestId ? { otpRequestId: otp.requestId, otpCode: otp.code.trim() } : {}),
        });
        onEntered(issued.session?.joinedConversationId);
      } catch (cause) {
        if (isCode(cause, CONNECT_ACCOUNT_ERRORS.phoneTaken)) {
          go('login');
          setError('Số này đã có tài khoản. Nhập mật khẩu để vào.');
          return;
        }
        if (isCode(cause, CONNECT_ACCOUNT_ERRORS.termsOutdated)) throw new Error('Thoả thuận ứng dụng vừa được cập nhật. Tải lại trang rồi đồng ý bản mới.');
        throw cause;
      }
    }, 'Không tạo được tài khoản.');
  };

  const reset = (event: FormEvent) => {
    event.preventDefault();
    if (password.length < CONNECT_PASSWORD_MIN_LENGTH || password.length > CONNECT_PASSWORD_MAX_LENGTH) return setError(`Mật khẩu cần từ ${CONNECT_PASSWORD_MIN_LENGTH} ký tự.`);
    if (confirm !== password) return setError('Hai lần nhập mật khẩu chưa khớp.');
    void run(async () => {
      const issued = await accountAuthApi.inviteResetPassword({ tenantCode, invitationCode, newPassword: password, platform: 'web' });
      onEntered(issued.session?.joinedConversationId);
    }, 'Không đặt lại được mật khẩu.');
  };

  // Máy chủ đối chiếu tên thao tác của mã captcha: đăng nhập/đăng ký tài khoản `login`.
  const captchaBox = captchaNeeded ? <TurnstileWidget key={step} siteKey={info.captchaSiteKey as string} action="login" onToken={setCaptcha} /> : null;
  const blocked = busy || (captchaNeeded && !captcha && step !== 'phone' && step !== 'reset');
  const phoneLine = (
    <p className={s.lead}>
      Số điện thoại: <b>{checked?.phoneMasked ?? fixedPhone ?? phone}</b>{' '}
      {!fixedPhone ? <button type="button" className={s.link} onClick={() => go('phone')}>Đổi số</button> : null}
    </p>
  );
  const errorBox = error ? <p className={s.err} role="alert">{error}</p> : null;
  const passwordPair = (
    <>
      <input className={s.input} aria-label="Mật khẩu" placeholder={`Mật khẩu (từ ${CONNECT_PASSWORD_MIN_LENGTH} ký tự)`} type="password" autoComplete="new-password" maxLength={CONNECT_PASSWORD_MAX_LENGTH} value={password} onChange={(e) => setPassword(e.target.value)} />
      <input className={s.input} aria-label="Nhập lại mật khẩu" placeholder="Nhập lại mật khẩu" type="password" autoComplete="new-password" maxLength={CONNECT_PASSWORD_MAX_LENGTH} value={confirm} onChange={(e) => setConfirm(e.target.value)} />
    </>
  );

  if (step === 'login') {
    return (
      <AccountScreen title={title} onBack={() => go('phone')}>
        <p>Nhập mật khẩu ERP Connect để vào <b>{info.tenantName}</b>:</p>
        {phoneLine}
        <form onSubmit={login} noValidate>
          <input className={s.input} aria-label="Mật khẩu" placeholder="Mật khẩu" type="password" autoComplete="current-password" maxLength={CONNECT_PASSWORD_MAX_LENGTH} value={password} onChange={(e) => setPassword(e.target.value)} autoFocus />
          {captchaBox}
          {errorBox}
          <button type="submit" className={s.btn} disabled={blocked}>Đăng nhập và vào chat</button>
        </form>
        <button type="button" className={s.link} onClick={() => (checked?.canReset ? go('reset') : setForgot((v) => !v))}>Quên mật khẩu?</button>
        {forgot ? <p className={s.mut} role="note">Nhờ nhân viên phụ trách gửi “link vào lại”, mở link đó rồi đặt mật khẩu mới. Hoặc duyệt đăng nhập từ máy đang dùng ERP Connect (ghép bằng mã QR).</p> : null}
      </AccountScreen>
    );
  }

  if (step === 'reset') {
    return (
      <AccountScreen title="Đặt lại mật khẩu" onBack={() => go('login')}>
        {phoneLine}
        <form onSubmit={reset} noValidate>
          {passwordPair}
          {errorBox}
          <button type="submit" className={s.btn} disabled={busy}>Đặt mật khẩu và vào chat</button>
        </form>
      </AccountScreen>
    );
  }

  if (step === 'create') {
    return (
      <AccountScreen title={title} onBack={() => go('phone')}>
        {phoneLine}
        <form onSubmit={register} noValidate>
          {needName ? <input className={s.input} aria-label="Tên của bạn" placeholder="Tên của bạn" maxLength={80} autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} /> : <p className={s.mut}>Tên: <b>{prefilled}</b></p>}
          {passwordPair}
          {checked?.otpRequired ? (
            <div>
              <input className={s.input} aria-label="Mã xác minh" placeholder="Mã xác minh" inputMode="numeric" autoComplete="one-time-code" maxLength={8} value={otp.code} onChange={(e) => setOtp((o) => ({ ...o, code: e.target.value }))} />
              <button type="button" className={s.link} onClick={sendOtp} disabled={busy}>{otp.requestId ? 'Gửi lại mã' : 'Gửi mã xác minh'}</button>
              {otp.sent ? <p className={s.ok} role="status">{otp.sent}</p> : null}
            </div>
          ) : null}
          <TermsCheck checked={agree} onChange={setAgree} terms={terms} />
          {captchaBox}
          {errorBox}
          <button type="submit" className={s.btn} disabled={blocked}>Tạo tài khoản và vào chat</button>
        </form>
      </AccountScreen>
    );
  }

  return (
    <AccountScreen title={title} onBack={onBack}>
      {invitation.kind === 'group' && !groupReady ? (
        /* Màn 21 (phần W3): ảnh/tên nhóm, số thành viên, người mời; "Xin tham gia" mở bước xác nhận số. */
        <GroupInvitePreview tenantCode={tenantCode} invitationCode={invitationCode} onJoin={() => setGroupReady(true)} onDecline={() => onBack?.()} />
      ) : (
        <>
          <p>Xác nhận số điện thoại để vào kênh của <b>{info.tenantName}</b>:</p>
          <form onSubmit={confirmPhone} noValidate>
            {fixedPhone ? (
              <>
                <input className={s.input} aria-label="Số điện thoại" value={fixedPhone} readOnly />
              </>
            ) : (
              <input className={s.input} aria-label="Số điện thoại" placeholder="Số điện thoại" inputMode="tel" autoComplete="tel" value={phone} onChange={(e) => setPhone(e.target.value)} autoFocus />
            )}
            {errorBox}
            <button type="submit" className={s.btn} disabled={busy}>{fixedPhone ? 'Đúng số của tôi, tiếp tục' : 'Tiếp tục'}</button>
          </form>
        </>
      )}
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
        <span className={s.mut}>{company.status === 'blocked' ? CONNECT_ACCOUNT_LOCKED_TEXT : (company.lastMessagePreview ?? (company.myCompanyName ? `Khách hàng: ${company.myCompanyName}` : 'Chưa có tin nhắn'))}</span>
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
    if (termsAcceptanceRequired(account.terms)) {
      return <TermsGate terms={account.terms} onAccepted={() => accountAuthApi.current().then(setAccount).catch(() => undefined)} onDecline={logout} />;
    }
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

/** Biểu mẫu "Tạo tài khoản" (account/claim): số + mật khẩu (2 lần) + đồng ý thoả thuận; số đã có tài khoản thì "Đăng nhập để liên kết" (claim `existing`). */
export function ClaimForm({ displayName, onDone, intro }: { displayName: string; onDone: () => void; intro?: ReactNode }) {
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
    <form onSubmit={submit} noValidate>
      {intro ?? null}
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
  );
}

/** Hộp "Tạo tài khoản" (Cài đặt › Tạo tài khoản). */
export function ClaimDialog({ displayName, onClose, onDone }: { displayName: string; onClose: () => void; onDone: () => void }) {
  return (
    <Dialog label="Tạo tài khoản" onClose={onClose} head={<h2 style={{ margin: 0, fontSize: 17 }}>Tạo tài khoản</h2>}>
      <div className={s.vars}>
        <ClaimForm displayName={displayName} onDone={onDone} />
      </div>
    </Dialog>
  );
}

/**
 * Khách vào nhanh bằng link KIỂU CŨ (phiên doanh nghiệp chưa có tài khoản số + mật khẩu): máy chủ đã chặn chat (403 `account_required`), màn này bắt đặt mật khẩu
 * trước khi chat tiếp. Nhận tài khoản giữ NGUYÊN khách và mọi hội thoại cũ ở doanh nghiệp này (chỉ gắn thêm số + mật khẩu).
 */
export function ClaimGate({ tenantName, displayName, onDone, onLogout }: { tenantName: string; displayName: string; onDone: () => void; onLogout: () => void }) {
  return (
    <AccountScreen title={PRODUCT}>
      <p className={s.lead}>Đặt mật khẩu để tiếp tục trò chuyện{tenantName ? <> với <b>{tenantName}</b></> : null}</p>
      <ClaimForm
        displayName={displayName}
        onDone={onDone}
      />
      <div className={s.grow} />
      <button type="button" className={s.link} onClick={onLogout}>Đăng xuất</button>
    </AccountScreen>
  );
}

/**
 * Tài khoản đã gắn nhưng CHƯA có mật khẩu (vd. tạo qua OTP cũ): máy chủ chặn chat (403 `password_required`), màn này bắt đặt mật khẩu (`PUT account/password`,
 * lần đầu không cần mật khẩu cũ) trước khi chat tiếp. Hội thoại giữ nguyên.
 */
export function PasswordGate({ tenantName, onDone, onLogout }: { tenantName: string; onDone: () => void; onLogout: () => void }) {
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (password.length < CONNECT_PASSWORD_MIN_LENGTH || password.length > CONNECT_PASSWORD_MAX_LENGTH) return setError(`Mật khẩu cần từ ${CONNECT_PASSWORD_MIN_LENGTH} ký tự.`);
    if (confirm !== password) return setError('Hai lần nhập mật khẩu chưa khớp.');
    setBusy(true);
    setError(undefined);
    accountApi
      .setPassword({ newPassword: password })
      .then(() => onDone())
      .catch((cause: unknown) => setError(errorText(cause, 'Không đặt được mật khẩu.')))
      .finally(() => setBusy(false));
  };
  return (
    <AccountScreen title={PRODUCT}>
      <p className={s.lead}>Đặt mật khẩu để tiếp tục trò chuyện{tenantName ? <> với <b>{tenantName}</b></> : null}</p>
      <form onSubmit={submit} noValidate>
        <input className={s.input} aria-label="Mật khẩu" placeholder={`Mật khẩu (từ ${CONNECT_PASSWORD_MIN_LENGTH} ký tự)`} type="password" autoComplete="new-password" maxLength={CONNECT_PASSWORD_MAX_LENGTH} value={password} onChange={(e) => setPassword(e.target.value)} />
        <input className={s.input} aria-label="Nhập lại mật khẩu" placeholder="Nhập lại mật khẩu" type="password" autoComplete="new-password" maxLength={CONNECT_PASSWORD_MAX_LENGTH} value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        {error ? <p className={s.err} role="alert">{error}</p> : null}
        <button type="submit" className={s.btn} disabled={busy}>Đặt mật khẩu và tiếp tục</button>
      </form>
      <div className={s.grow} />
      <button type="button" className={s.link} onClick={onLogout}>Đăng xuất</button>
    </AccountScreen>
  );
}
