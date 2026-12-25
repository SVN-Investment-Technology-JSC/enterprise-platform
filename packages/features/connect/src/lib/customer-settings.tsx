'use client';

import {
  CONNECT_AUTO_DELETE_LABELS,
  CONNECT_AUTO_DELETES,
  CONNECT_DEFAULT_ACCOUNT_PRIVACY,
  CONNECT_HISTORY_RETENTION_LABELS,
  CONNECT_HISTORY_RETENTIONS,
  CONNECT_PASSWORD_MIN_LENGTH,
  connectPasswordStrength,
  type ConnectAccountLoginMethods,
  type ConnectAccountMeResponse,
  type ConnectAccountPrivacy,
  type ConnectAccountSessionRow,
  type ConnectAccountTerms,
  type ConnectAutoDelete,
  type ConnectCallDevicePrefs,
  type ConnectConversationView,
  type ConnectCustomerCallPrefs,
  type ConnectHistoryRetention,
  type ConnectStorageSummary,
} from '@enterprise-platform/contracts-connect';
import { DeleteConversationDialog } from '@enterprise-platform/feature-chat';
import { SearchableSelect } from '@enterprise-platform/shared-ui';
import { Bell, Building2, Camera, Download, FileText, Fingerprint, Globe, HardDrive, Headphones, Image as ImageIcon, KeyRound, Lock, Mic, Monitor, Paperclip, Phone, PhoneIncoming, QrCode, ShieldCheck, Smartphone, Star, Trash2, Upload, User, UserPlus, Video, Volume2 } from 'lucide-react';
import { ConnectIcon } from './connect-icon';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { accountApi, companySettingsApi } from './account-settings-api';
import { customerApi } from './connect-api';
import { TermsBody } from './terms-body';
import { AvatarCropDialog, avatarFileProblem } from './customer-avatar-crop';
import { readCustomerCallPrefs, saveCustomerCallPrefs } from './customer-call-prefs';
import { CX_LANG_NAMES, useCxT, type CxKey, type CxLang } from './customer-i18n';
import { NotifyPrefs } from './customer-notify';
import { PromotionNotifyToggle } from './customer-orders';
import { customerMeetingsApi } from './meetings/connect-meetings-api';
import { CxAvatar, CxTopBar } from './customer-shell';
import s from './customer-shell.module.css';

export type SettingsPage = 'hub' | 'profile' | 'security' | 'devices' | 'privacy' | 'calls' | 'notifications' | 'storage' | 'language' | 'terms' | 'methods' | 'delete' | 'claim';

export interface CustomerSettingsProps {
  /** Doanh nghiệp đang mở (phiên `cx1`); null khi đang ở danh sách doanh nghiệp của tài khoản. */
  readonly tenantCode: string | null;
  readonly tenantName: string;
  readonly me: { readonly id: string; readonly displayName: string } | null;
  /** Phiên tài khoản (null: khách chỉ có phiên doanh nghiệp). */
  readonly account: ConnectAccountMeResponse | null;
  readonly conversations: readonly ConnectConversationView[];
  readonly lang: CxLang;
  onLang(lang: CxLang): void;
  /** Đọc lại `account/me` sau khi đổi hồ sơ, ảnh, số, quyền riêng tư, thoả thuận. */
  onAccountChanged(): Promise<void>;
  /** Khách không có tài khoản đổi tên trong doanh nghiệp. */
  onNameChanged(displayName: string): void;
  /** "Đánh dấu đã đọc tất cả": trả số cuộc vừa đánh dấu. */
  onReadAll(): Promise<number>;
  /** Sau "Xoá toàn bộ cuộc trò chuyện". */
  onCleared(): void;
  onLogout(): Promise<void>;
  /** Sau "Xoá tài khoản". */
  onDeleted(): void;
  /** Khách chưa có tài khoản: về trang chủ để vào doanh nghiệp khác. */
  onOtherCompany?(): void;
  readonly initialPage?: SettingsPage;
  /** Duyệt máy mới (ghép QR) — khối có sẵn của cổng. */
  readonly pairingApproval?: ReactNode;
  /** "Tạo tài khoản" (phần W0). */
  readonly claimAccountPanel?: ReactNode;
  /** "⭐ Tin nhắn đã lưu" của doanh nghiệp đang mở (W2); vắng = không hiện dòng. */
  onOpenSaved?(): void;
  /** "📹 Cuộc họp online" của doanh nghiệp đang mở (W6, `/<mã-dn>/hop`); vắng = không hiện dòng. */
  onOpenMeetings?(): void;
}

const formatSize = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
};

/** Số đăng nhập dạng +84… hiện kiểu Việt Nam "0903 123 456". */
export function displayPhone(phone: string | null | undefined): string {
  if (!phone) return '';
  const local = phone.startsWith('+84') ? `0${phone.slice(3)}` : phone;
  return local.length === 10 ? `${local.slice(0, 4)} ${local.slice(4, 7)} ${local.slice(7)}` : local;
}

const errorText = (cause: unknown, fallback = 'Có lỗi xảy ra. Vui lòng thử lại.') => (cause instanceof Error && cause.message ? cause.message : fallback);

/** "Bật" / "Tắt" như mẫu (viên tròn bấm được). */
function Switch({ label, checked, disabled, onChange }: { label: string; checked: boolean; disabled?: boolean; onChange: (value: boolean) => void }) {
  const { t } = useCxT();
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} className={s.switch} disabled={disabled} onClick={() => onChange(!checked)}>
      {checked ? t('settings.on') : t('settings.off')}
    </button>
  );
}

function Row({ icon, label, hint, value, onOpen, danger, disabled, children }: { icon?: ReactNode; label: ReactNode; hint?: ReactNode; value?: ReactNode; onOpen?: () => void; danger?: boolean; disabled?: boolean; children?: ReactNode }) {
  const body = (
    <>
      {icon ? <span aria-hidden="true">{icon}</span> : null}
      <span className={s.settingLabel}>
        <span>{label}</span>
        {hint ? <span className={s.mut}>{hint}</span> : null}
      </span>
      {value !== undefined ? <span className={s.settingValue}>{value}</span> : null}
      {children}
      {onOpen ? <span className={s.chevron} aria-hidden="true">›</span> : null}
    </>
  );
  return onOpen ? (
    <button type="button" className={`${s.settingRow} ${danger ? s.dangerRow : ''}`} onClick={onOpen} disabled={disabled}>{body}</button>
  ) : (
    <div className={`${s.settingRow} ${danger ? s.dangerRow : ''}`}>{body}</div>
  );
}

function Page({ title, onBack, actions, children }: { title: string; onBack?: () => void; actions?: ReactNode; children: ReactNode }) {
  return (
    <div className={s.page}>
      <CxTopBar title={title} onBack={onBack} actions={actions} />
      <div className={s.pageBody}>
        <div className={s.pageInner}>{children}</div>
      </div>
    </div>
  );
}

function Status({ error, ok }: { error?: string; ok?: string }) {
  if (error) return <p className={s.err} role="alert">{error}</p>;
  if (ok) return <p className={s.ok} role="status">{ok}</p>;
  return null;
}

/**
 * Cài đặt của khách (mẫu màn 8 và danh sách "Cài đặt người dùng" của sơ đồ). Có tài khoản: hồ sơ/ảnh/số/mật khẩu/quyền riêng tư dùng chung mọi doanh nghiệp
 * (`account/*`). Chỉ có phiên doanh nghiệp: tên trong doanh nghiệp, mật khẩu cũ theo doanh nghiệp, quyền riêng tư (`me/privacy`), thông báo, thiết bị, và
 * lối "Tạo tài khoản".
 */
export function CustomerSettings(props: CustomerSettingsProps) {
  const { t } = useCxT();
  const [page, setPage] = useState<SettingsPage>(props.initialPage ?? 'hub');
  useEffect(() => {
    if (props.initialPage) setPage(props.initialPage);
  }, [props.initialPage]);
  const back = () => setPage(page === 'devices' ? 'security' : 'hub');
  const account = props.account;
  const company = account?.companies.find((c) => c.tenantCode === props.tenantCode) ?? null;
  const name = account?.account.displayName ?? props.me?.displayName ?? '';

  switch (page) {
    case 'profile':
      return <ProfilePage {...props} onBack={back} />;
    case 'security':
      return <SecurityPage {...props} onBack={back} onDevices={() => setPage('devices')} onClaim={() => setPage('claim')} />;
    case 'devices':
      return (
        <Page title={t('security.devicesTitle')} onBack={back}>
          <DevicesList account={Boolean(account)} hasTenant={Boolean(props.tenantCode)} />
          {props.tenantCode ? props.pairingApproval : null}
        </Page>
      );
    case 'privacy':
      return <PrivacyPage {...props} onBack={back} />;
    case 'calls':
      return <CallsPage onBack={back} hasTenant={Boolean(props.tenantCode)} onOpenMeetings={props.onOpenMeetings} />;
    case 'notifications':
      return (
        <Page title={t('notify.title')} onBack={back}>
          {props.tenantCode ? (
            <>
              <NotifyPrefs zaloAvailable={false} />
              {/* Thông báo chương trình khuyến mãi của doanh nghiệp (W4): tự ẩn khi doanh nghiệp chưa gắn CRM. */}
              <PromotionNotifyToggle />
            </>
          ) : <p className={s.notice}>{t('shell.pickCompany')}</p>}
        </Page>
      );
    case 'storage':
      return <StoragePage hasTenant={Boolean(props.tenantCode)} tenantName={props.tenantName} onBack={back} />;
    case 'language':
      return (
        <Page title={t('language.title')} onBack={back}>
          <div role="radiogroup" aria-label={t('language.title')}>
            {(['vi', 'en'] as const).map((code) => (
              <label key={code} className={s.settingRow} style={{ cursor: 'pointer' }}>
                <input type="radio" name="cx-lang" checked={props.lang === code} onChange={() => props.onLang(code)} />
                <span className={s.settingLabel}>{CX_LANG_NAMES[code]}</span>
              </label>
            ))}
          </div>
        </Page>
      );
    case 'terms':
      return <TermsPage onBack={back} onAccepted={props.onAccountChanged} onWithdraw={() => setPage('delete')} />;
    case 'methods':
      return <MethodsPage onBack={back} />;
    case 'delete':
      return <DeletePage onBack={back} onDeleted={props.onDeleted} />;
    case 'claim':
      return (
        <Page title={t('settings.createAccount')} onBack={back}>
          {props.claimAccountPanel ?? <p className={s.notice}>{t('settings.createAccountHint')}</p>}
        </Page>
      );
    default:
      break;
  }

  const subtitle = [company?.myCompanyName ? company.myCompanyName : account ? null : props.tenantName, account?.account.phone ? displayPhone(account.account.phone) : null].filter(Boolean).join(' · ');
  return (
    <Page title={t('settings.title')}>
      <div className={s.profileHead}>
        <CxAvatar seed={account?.account.id ?? props.me?.id ?? name} name={name} src={account?.account.avatarUrl} size={54} />
        <div className={s.rowText}>
          <b>{name}</b>
          {subtitle ? <span className={s.mut}>{subtitle}</span> : null}
          <button type="button" className={s.link} style={{ justifySelf: 'start' }} onClick={() => setPage('profile')}>{t('settings.editProfile')}</button>
        </div>
      </div>
      <Row icon={<ConnectIcon slot="connect.portal.settings.profile" icon={User} size={18} />} label={t('settings.profile')} onOpen={() => setPage('profile')} />
      <Row icon={<ConnectIcon slot="connect.portal.settings.security" icon={Lock} size={18} />} label={t('settings.security')} onOpen={() => setPage('security')} />
      <Row icon={<ConnectIcon slot="connect.portal.settings.privacy" icon={ShieldCheck} size={18} />} label={t('settings.privacy')} onOpen={() => setPage('privacy')} />
      {props.onOpenSaved ? <Row icon={<Star size={18} />} label={t('settings.savedMessages')} onOpen={props.onOpenSaved} /> : null}
      <Row icon={<ConnectIcon slot="connect.portal.settings.calls" icon={Phone} size={18} />} label={t('settings.calls')} onOpen={() => setPage('calls')} />
      <Row icon={<ConnectIcon slot="connect.portal.settings.notify" icon={Bell} size={18} />} label={t('settings.notifications')} onOpen={() => setPage('notifications')} />
      <Row icon={<ConnectIcon slot="connect.portal.settings.storage" icon={HardDrive} size={18} />} label={t('settings.storage')} onOpen={() => setPage('storage')} />
      <Row icon={<ConnectIcon slot="connect.portal.settings.language" icon={Globe} size={18} />} label={t('settings.language', { lang: CX_LANG_NAMES[props.lang] })} onOpen={() => setPage('language')} />
      {account ? (
        <>
          <Row icon={<ConnectIcon slot="connect.portal.settings.terms" icon={FileText} size={18} />} label={t('settings.terms')} onOpen={() => setPage('terms')} value={account.terms.acceptedVersion !== account.terms.version ? <span className={s.badge}>!</span> : undefined} />
          <Row icon={<ConnectIcon slot="connect.portal.settings.methods" icon={KeyRound} size={18} />} label={t('settings.loginMethods')} onOpen={() => setPage('methods')} />
          <Row icon={<ConnectIcon slot="connect.portal.settings.delete" icon={Trash2} size={18} />} label={t('settings.deleteAccount')} onOpen={() => setPage('delete')} danger />
        </>
      ) : (
        <>
          <Row icon={<ConnectIcon slot="connect.portal.settings.claim" icon={UserPlus} size={18} />} label={t('settings.createAccount')} onOpen={() => setPage('claim')} />
          {props.onOtherCompany ? <Row icon={<ConnectIcon slot="connect.portal.settings.companies" icon={Building2} size={18} />} label={t('settings.otherCompany')} onOpen={props.onOtherCompany} /> : null}
        </>
      )}
      <LogoutButton onLogout={props.onLogout} />
    </Page>
  );
}

function LogoutButton({ onLogout }: { onLogout: () => Promise<void> }) {
  const { t } = useCxT();
  const [busy, setBusy] = useState(false);
  return (
    <button type="button" className={`${s.btn} ${s.btnDanger} ${s.btnBlock}`} style={{ marginTop: 14 }} disabled={busy} onClick={() => { setBusy(true); void onLogout().finally(() => setBusy(false)); }}>
      {t('settings.logout')}
    </button>
  );
}

/* -------------------------------- Màn 9: Hồ sơ cá nhân -------------------------------- */

function ProfilePage(props: CustomerSettingsProps & { onBack: () => void }) {
  const { t } = useCxT();
  const account = props.account?.account ?? null;
  const [name, setName] = useState(account?.displayName ?? props.me?.displayName ?? '');
  const [jobTitle, setJobTitle] = useState(account?.jobTitle ?? '');
  const [phone, setPhone] = useState(displayPhone(account?.phone));
  const [password, setPassword] = useState('');
  const [photoMenu, setPhotoMenu] = useState(false);
  const [cropping, setCropping] = useState<File>();
  const [avatar, setAvatar] = useState<string | null>(account?.avatarUrl ?? null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ error?: string; ok?: string }>({});
  const camera = useRef<HTMLInputElement>(null);
  const library = useRef<HTMLInputElement>(null);
  const phoneChanged = Boolean(account) && phone.replace(/\D/g, '') !== displayPhone(account?.phone).replace(/\D/g, '');

  const pick = (file: File | undefined) => {
    if (!file) return;
    const problem = avatarFileProblem(file);
    if (problem) {
      setStatus({ error: t(problem) });
      return;
    }
    setStatus({});
    setPhotoMenu(false);
    setCropping(file);
  };
  const upload = async (blob: Blob) => {
    setCropping(undefined);
    setBusy(true);
    try {
      setAvatar(await accountApi.uploadAvatar(blob, 'avatar.jpg'));
      await props.onAccountChanged();
      setStatus({ ok: t('settings.saved') });
    } catch (cause) {
      setStatus({ error: errorText(cause) });
    } finally {
      setBusy(false);
    }
  };
  const removePhoto = async () => {
    setPhotoMenu(false);
    setBusy(true);
    try {
      await accountApi.removeAvatar();
      setAvatar(null);
      await props.onAccountChanged();
    } catch (cause) {
      setStatus({ error: errorText(cause) });
    } finally {
      setBusy(false);
    }
  };
  const save = async () => {
    const clean = name.replace(/\s+/g, ' ').trim();
    if (!clean) {
      setStatus({ error: 'Tên hiển thị không được trống.' });
      return;
    }
    setBusy(true);
    setStatus({});
    try {
      if (account) {
        await accountApi.updateProfile({ displayName: clean, jobTitle: jobTitle.trim() || null });
        if (phoneChanged) {
          if (!password) throw new Error('Nhập mật khẩu để đổi số điện thoại đăng nhập.');
          await accountApi.changePhone({ phone: phone.replace(/\s+/g, ''), password });
          setPassword('');
        }
        await props.onAccountChanged();
      } else {
        const saved = await companySettingsApi.updateName(clean);
        props.onNameChanged(saved?.displayName ?? clean);
      }
      setStatus({ ok: t('settings.saved') });
    } catch (cause) {
      setStatus({ error: errorText(cause) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Page
      title={t('settings.profile').replace(/\s*\(.*\)$/, '')}
      onBack={props.onBack}
      actions={<button type="button" className={s.topButton} onClick={() => void save()} disabled={busy}>{t('settings.save')}</button>}
    >
      <div className={s.center}>
        <div className={s.bigAvatar} style={{ width: 90 }}>
          <CxAvatar seed={account?.id ?? props.me?.id ?? name} name={name} src={avatar} size={90} />
        </div>
        <button type="button" className={`${s.btn} ${s.btnOutline}`} style={{ padding: '6px 14px' }} disabled={!account || busy} aria-expanded={photoMenu} onClick={() => setPhotoMenu((v) => !v)}>
          <Camera size={16} aria-hidden="true" style={{ verticalAlign: 'middle' }} /> {t('profile.changePhoto')}
        </button>
        {photoMenu ? (
          <div className={s.photoMenu}>
            <button type="button" className={`${s.btn} ${s.btnOutline}`} onClick={() => camera.current?.click()}>{t('profile.takePhoto')}</button>
            <button type="button" className={`${s.btn} ${s.btnOutline}`} onClick={() => library.current?.click()}>{t('profile.pickPhoto')}</button>
            {avatar ? <button type="button" className={`${s.btn} ${s.btnDanger}`} onClick={() => void removePhoto()}>{t('profile.removePhoto')}</button> : null}
          </div>
        ) : null}
        <input ref={camera} type="file" accept="image/jpeg,image/png" capture="user" hidden aria-label={t('profile.takePhoto')} onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ''; }} />
        <input ref={library} type="file" accept="image/jpeg,image/png" hidden aria-label={t('profile.pickPhoto')} onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ''; }} />
        <br />
      </div>
      {!account ? <p className={s.mut} style={{ whiteSpace: 'normal', marginTop: 10 }}>{t('settings.guestNote')}</p> : null}
      <label className={s.field}>
        {t('profile.name')}
        <input className={s.input} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoComplete="name" />
      </label>
      <label className={s.field}>
        {t('profile.jobTitle')}
        <input className={s.input} value={jobTitle} onChange={(e) => setJobTitle(e.target.value)} maxLength={80} disabled={!account} autoComplete="organization-title" />
      </label>
      <label className={s.field}>
        {t('profile.phone')}
        <input className={s.input} value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" disabled={!account} autoComplete="tel" />
      </label>
      {phoneChanged ? (
        <label className={s.field}>
          {t('profile.phonePassword')}
          <input className={s.input} type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
        </label>
      ) : null}
      <Status {...status} />
      {cropping ? <AvatarCropDialog file={cropping} onCancel={() => setCropping(undefined)} onDone={(blob) => void upload(blob)} /> : null}
    </Page>
  );
}

/* -------------------------------- Màn 10: Bảo mật -------------------------------- */

function SecurityPage(props: CustomerSettingsProps & { onBack: () => void; onDevices: () => void; onClaim: () => void }) {
  const { t } = useCxT();
  const account = props.account;
  const [devices, setDevices] = useState<number | null>(null);
  useEffect(() => {
    const load = account ? accountApi.sessions() : props.tenantCode ? customerApi.sessions() : Promise.resolve([]);
    void load.then((rows) => setDevices(rows.length)).catch(() => setDevices(null));
  }, [account, props.tenantCode]);
  return (
    <Page title={t('security.title')} onBack={props.onBack}>
      {account ? <AccountPasswordForm needsCurrent={account.account.hasPassword && !account.canResetPasswordWithoutCurrent} /> : null}
      <Row icon={<ShieldCheck size={18} />} label={t('security.otp')} hint={t('security.otpUnavailable')}>
        <Switch label={t('security.otp')} checked={false} disabled onChange={() => undefined} />
      </Row>
      <Row icon={<Fingerprint size={18} />} label={t('security.biometric')} value={<span className={s.mut}>{t('security.biometricWeb')}</span>} />
      <Row icon={<Smartphone size={18} />} label={t('security.devices', { n: devices ?? '…' })} onOpen={props.onDevices} />
      {!account ? <Row icon={<ConnectIcon slot="connect.portal.settings.claim" icon={UserPlus} size={18} />} label={t('settings.createAccount')} onOpen={props.onClaim} /> : null}
    </Page>
  );
}

/** Đổi mật khẩu tài khoản (màn 10): thanh độ mạnh "Mạnh · ≥ 8 ký tự, gồm chữ hoa, số, ký tự đặc biệt". */
export function AccountPasswordForm({ needsCurrent }: { needsCurrent: boolean }) {
  const { t } = useCxT();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ error?: string; ok?: string }>({});
  const strength = connectPasswordStrength(next);
  const submit = async () => {
    if (next.length < CONNECT_PASSWORD_MIN_LENGTH) return setStatus({ error: t('security.tooShort') });
    if (next !== again) return setStatus({ error: t('security.mismatch') });
    setBusy(true);
    setStatus({});
    try {
      await accountApi.setPassword({ newPassword: next, ...(needsCurrent || current ? { currentPassword: current } : {}) });
      setCurrent('');
      setNext('');
      setAgain('');
      setStatus({ ok: t('security.updated') });
    } catch (cause) {
      setStatus({ error: errorText(cause) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={(e) => { e.preventDefault(); if (!busy) void submit(); }}>
      <b>{t('security.changePassword')}</b>
      {needsCurrent ? <input className={s.input} type="password" placeholder={t('security.current')} aria-label={t('security.current')} value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" /> : null}
      <input className={s.input} type="password" placeholder={t('security.new')} aria-label={t('security.new')} value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" />
      <div className={s.meter} role="meter" aria-label="Độ mạnh mật khẩu" aria-valuemin={0} aria-valuemax={4} aria-valuenow={strength.score}>
        <div className={s.meterFill} style={{ width: `${strength.score * 25}%`, background: strength.score >= 3 ? undefined : strength.score === 2 ? '#f59e0b' : '#ef4444' }} />
      </div>
      <span className={s.mut}>{next ? `${strength.label} · ` : ''}{t('security.policy')}</span>
      <input className={s.input} type="password" placeholder={t('security.confirm')} aria-label={t('security.confirm')} value={again} onChange={(e) => setAgain(e.target.value)} autoComplete="new-password" />
      <button type="submit" className={`${s.btn} ${s.btnBlock}`} disabled={busy || !next || (needsCurrent && !current)}>{t('security.update')}</button>
      <Status {...status} />
    </form>
  );
}

function DevicesList({ account, hasTenant }: { account: boolean; hasTenant: boolean }) {
  const { t } = useCxT();
  const [rows, setRows] = useState<ConnectAccountSessionRow[]>();
  const [error, setError] = useState<string>();
  const load = useCallback(() => {
    const request: Promise<ConnectAccountSessionRow[]> = account
      ? accountApi.sessions()
      : hasTenant
        ? customerApi.sessions().then((list) => list.map((row) => ({ id: row.id, platform: row.platform, deviceLabel: null, userAgent: row.userAgent, createdAt: row.lastUsedAt, lastUsedAt: row.lastUsedAt, current: row.current })))
        : Promise.resolve([]);
    void request.then(setRows).catch((cause: unknown) => setError(errorText(cause)));
  }, [account, hasTenant]);
  useEffect(load, [load]);
  const revoke = async (id: string) => {
    try {
      if (account) await accountApi.revokeSession(id);
      else await customerApi.revokeSession(id);
      load();
    } catch (cause) {
      setError(errorText(cause));
    }
  };
  if (!rows && !error) return <p className={s.notice}>{t('shell.loading')}</p>;
  return (
    <div>
      {(rows ?? []).map((row) => (
        <Row key={row.id} icon={row.platform === 'web' ? <Monitor size={18} /> : <Smartphone size={18} />} label={<>{row.deviceLabel ?? row.platform} {row.current ? <span className={s.mut}>{t('security.thisDevice')}</span> : null}</>} hint={row.userAgent.slice(0, 80)}>
          {!row.current ? <button type="button" className={s.link} onClick={() => void revoke(row.id)}>{t('security.revoke')}</button> : null}
        </Row>
      ))}
      <Status error={error} />
    </div>
  );
}

/* -------------------------------- Màn 11: Tin nhắn & quyền riêng tư -------------------------------- */

function PrivacyPage(props: CustomerSettingsProps & { onBack: () => void }) {
  const { t } = useCxT();
  const account = Boolean(props.account);
  const [privacy, setPrivacy] = useState<ConnectAccountPrivacy>(props.account?.privacy ?? CONNECT_DEFAULT_ACCOUNT_PRIVACY);
  const [allowed, setAllowed] = useState({ autoDelete: true, export: true, ready: account });
  const [status, setStatus] = useState<{ error?: string; ok?: string }>({});
  const [confirmClear, setConfirmClear] = useState(false);
  const [confirmReadAll, setConfirmReadAll] = useState(false);
  const unread = props.conversations.filter((c) => c.unreadCount > 0 || c.markedUnread).length;
  const [exporting, setExporting] = useState(false);
  useEffect(() => {
    // Có doanh nghiệp: hỏi công ty có cho tự xoá / xuất PDF không (và quyền riêng tư của khách vãng lai).
    if (!props.tenantCode) return;
    void companySettingsApi
      .privacy()
      .then((state) => {
        setAllowed({ autoDelete: state.autoDeleteAllowed, export: state.exportAllowed, ready: account || state.ready });
        if (!account) setPrivacy(state.privacy);
      })
      .catch(() => undefined);
  }, [props.tenantCode, account]);
  useEffect(() => {
    if (account) void accountApi.privacy().then(setPrivacy).catch(() => undefined);
  }, [account]);

  const update = async (patch: Partial<ConnectAccountPrivacy>) => {
    const before = privacy;
    setPrivacy({ ...privacy, ...patch });
    setStatus({});
    try {
      if (account) {
        setPrivacy(await accountApi.updatePrivacy(patch));
        void props.onAccountChanged();
      } else {
        setPrivacy((await companySettingsApi.updatePrivacy(patch)).privacy);
      }
    } catch (cause) {
      setPrivacy(before);
      setStatus({ error: errorText(cause) });
    }
  };
  const readAll = async () => {
    try {
      const count = await props.onReadAll();
      setStatus({ ok: count > 0 ? t('privacy.readAllDone', { n: count }) : t('privacy.readAllNone') });
    } catch (cause) {
      setStatus({ error: errorText(cause) });
    }
  };
  const locked = !allowed.ready;
  return (
    <Page title={t('privacy.title')} onBack={props.onBack}>
      {locked ? <p className={s.mut} style={{ whiteSpace: 'normal' }}>{t('privacy.notReady')}</p> : null}
      <b>{t('privacy.read')}</b>
      <Row label={t('privacy.readReceipts')}><Switch label={t('privacy.readReceipts')} checked={privacy.readReceipts} disabled={locked} onChange={(v) => void update({ readReceipts: v })} /></Row>
      <Row label={t('privacy.typing')}><Switch label={t('privacy.typing')} checked={privacy.typingIndicator} disabled={locked} onChange={(v) => void update({ typingIndicator: v })} /></Row>
      {/* Nhiều cuộc thì hỏi lại cho chắc; một cuộc thì làm luôn (như chat nội bộ). */}
      <Row label={t('privacy.readAll')} onOpen={() => (unread > 1 ? setConfirmReadAll(true) : void readAll())} disabled={!props.tenantCode} />
      <b>{t('privacy.keep')}</b>
      <Row label={t('privacy.history')}>
        <SearchableSelect
          style={{ width: 180, marginLeft: 'auto' }}
          height={32}
          dropdownMinWidth={180}
          searchInDropdown
          hideDropdownSearch
          clearable={false}
          options={CONNECT_HISTORY_RETENTIONS.map((value) => ({ value, label: CONNECT_HISTORY_RETENTION_LABELS[value] }))}
          value={privacy.historyRetention}
          disabled={locked}
          onChange={(v) => void update({ historyRetention: v as ConnectHistoryRetention })}
        />
      </Row>
      <Row label={t('privacy.autoSave')} hint={t('privacy.autoSaveWeb')}><Switch label={t('privacy.autoSave')} checked={privacy.autoSaveMedia} disabled onChange={() => undefined} /></Row>
      <Row label={t('privacy.export')} onOpen={() => setExporting((v) => !v)} disabled={!props.tenantCode || !allowed.export} />
      {exporting ? (
        <div role="list" aria-label={t('privacy.exportPick')}>
          {props.conversations.map((c) => (
            <div role="listitem" key={c.id}>
              <a className={s.row} href={companySettingsApi.exportUrl(c.id)} download>
                <span className={s.rowText}><b>{c.alias ?? (c.isMainChannel ? props.tenantName : (c.title ?? props.tenantName))}</b></span>
                <span className={s.mut}>PDF ⬇</span>
              </a>
            </div>
          ))}
        </div>
      ) : null}
      <b>{t('privacy.delete')}</b>
      <Row label={t('privacy.autoDelete')} hint={allowed.autoDelete ? undefined : t('privacy.autoDeleteOff')}>
        <SearchableSelect
          style={{ width: 180, marginLeft: 'auto' }}
          height={32}
          dropdownMinWidth={180}
          searchInDropdown
          hideDropdownSearch
          clearable={false}
          options={CONNECT_AUTO_DELETES.map((value) => ({ value, label: CONNECT_AUTO_DELETE_LABELS[value], disabled: value !== 'off' && !allowed.autoDelete }))}
          value={privacy.autoDelete}
          disabled={locked || (!allowed.autoDelete && privacy.autoDelete === 'off')}
          onChange={(v) => void update({ autoDelete: v as ConnectAutoDelete })}
        />
      </Row>
      <Row label={t('privacy.clearAll')} onOpen={() => setConfirmClear(true)} danger disabled={!props.tenantCode} />
      <b>{t('privacy.other')}</b>
      <Row label={t('privacy.discoverable')}><Switch label={t('privacy.discoverable')} checked={privacy.discoverableByPhone} disabled={locked} onChange={(v) => void update({ discoverableByPhone: v })} /></Row>
      <Row label={t('privacy.friendRequests')}>
        <SearchableSelect
          style={{ width: 180, marginLeft: 'auto' }}
          height={32}
          dropdownMinWidth={180}
          searchInDropdown
          hideDropdownSearch
          clearable={false}
          options={[{ value: 'everyone', label: t('privacy.friendEveryone') }, { value: 'nobody', label: t('privacy.friendNobody') }]}
          value={privacy.friendRequests}
          disabled={locked}
          onChange={(v) => void update({ friendRequests: v as ConnectAccountPrivacy['friendRequests'] })}
        />
      </Row>
      <Row label={t('privacy.diary')}>
        <SearchableSelect
          style={{ width: 180, marginLeft: 'auto' }}
          height={32}
          dropdownMinWidth={180}
          searchInDropdown
          hideDropdownSearch
          clearable={false}
          options={[{ value: 'private', label: t('privacy.diaryPrivate') }, { value: 'community', label: t('privacy.diaryCommunity') }]}
          value={privacy.diaryDefaultVisibility}
          disabled={locked}
          onChange={(v) => void update({ diaryDefaultVisibility: v as ConnectAccountPrivacy['diaryDefaultVisibility'] })}
        />
      </Row>
      <Row label={t('privacy.online')}><Switch label={t('privacy.online')} checked={privacy.showOnlineStatus} disabled={locked} onChange={(v) => void update({ showOnlineStatus: v })} /></Row>
      <Status {...status} />
      {confirmReadAll ? (
        <DeleteConversationDialog
          title={`${t('privacy.readAll')}?`}
          name={`${unread} cuộc trò chuyện`}
          description="Mọi cuộc trò chuyện chưa đọc, kể cả cuộc đã tắt thông báo và cuộc bạn đánh dấu chưa đọc, sẽ chuyển sang đã đọc."
          confirmLabel="Đánh dấu đã đọc"
          busyLabel="Đang đánh dấu…"
          errorFallback="Không đánh dấu đã đọc tất cả được."
          danger={false}
          onConfirm={readAll}
          onClose={() => setConfirmReadAll(false)}
        />
      ) : null}
      {confirmClear ? (
        <DeleteConversationDialog
          title={t('privacy.clearAllConfirm')}
          name={`${props.conversations.length} cuộc trò chuyện`}
          description={t('privacy.clearAllHint')}
          confirmLabel={t('privacy.clearAll')}
          busyLabel="Đang xoá…"
          errorFallback="Không xoá được."
          onConfirm={async () => {
            const { count } = await companySettingsApi.clearAll();
            setStatus({ ok: t('privacy.clearAllDone', { n: count }) });
            props.onCleared();
          }}
          onClose={() => setConfirmClear(false)}
        />
      ) : null}
    </Page>
  );
}

/* -------------------------------- Cuộc gọi, dung lượng, thoả thuận, phương thức, xoá -------------------------------- */

/**
 * "📞 Cuộc gọi & họp online": micro/camera khi vào lưu ở MÁY (localStorage, W1) và — khi đang mở một doanh nghiệp — cả ở máy chủ (`GET|PUT me/call-prefs`, W6)
 * để màn cuộc gọi/phòng họp và app dùng chung; "Nhận cuộc gọi đến", loa ngoài, lọc tiếng ồn là của máy chủ; tiếng chuông là của máy.
 */
function CallsPage({ onBack, hasTenant, onOpenMeetings }: { onBack: () => void; hasTenant: boolean; onOpenMeetings?: () => void }) {
  const { t } = useCxT();
  const [prefs, setPrefs] = useState<ConnectCallDevicePrefs>(() => readCustomerCallPrefs());
  const [server, setServer] = useState<ConnectCustomerCallPrefs | null>(null);
  const [error, setError] = useState<string>();
  useEffect(() => {
    if (!hasTenant) return undefined;
    let alive = true;
    void customerMeetingsApi.prefs().then((value) => {
      if (!alive) return;
      setServer(value);
      setPrefs(saveCustomerCallPrefs({ micOnJoin: value.micOn, cameraOnJoin: value.cameraOn }));
    });
    return () => {
      alive = false;
    };
  }, [hasTenant]);
  const set = (patch: Partial<ConnectCallDevicePrefs>) => setPrefs(saveCustomerCallPrefs(patch));
  const saveServer = (patch: Partial<ConnectCustomerCallPrefs>) => {
    if (!server) return;
    const before = server;
    setServer({ ...server, ...patch });
    setError(undefined);
    void customerMeetingsApi.savePrefs(patch).then(setServer).catch((cause: unknown) => {
      setServer(before);
      setError(errorText(cause));
    });
  };
  return (
    <Page title={t('calls.title')} onBack={onBack}>
      {onOpenMeetings ? <Row icon={<Video size={18} />} label={t('calls.meetings')} onOpen={onOpenMeetings} /> : null}
      <Row icon={<Mic size={18} />} label={t('calls.mic')}><Switch label={t('calls.mic')} checked={prefs.micOnJoin} onChange={(v) => { set({ micOnJoin: v }); saveServer({ micOn: v }); }} /></Row>
      <Row icon={<Video size={18} />} label={t('calls.camera')}><Switch label={t('calls.camera')} checked={prefs.cameraOnJoin} onChange={(v) => { set({ cameraOnJoin: v }); saveServer({ cameraOn: v }); }} /></Row>
      <Row icon={<Bell size={18} />} label={t('calls.ringtone')}><Switch label={t('calls.ringtone')} checked={prefs.ringtone} onChange={(v) => set({ ringtone: v })} /></Row>
      {server ? (
        <>
          <Row icon={<PhoneIncoming size={18} />} label={t('calls.receive')}><Switch label={t('calls.receive')} checked={server.ringEnabled} onChange={(v) => saveServer({ ringEnabled: v })} /></Row>
          <Row icon={<Volume2 size={18} />} label={t('calls.speaker')}><Switch label={t('calls.speaker')} checked={server.speakerOn} onChange={(v) => saveServer({ speakerOn: v })} /></Row>
          <Row icon={<Headphones size={18} />} label={t('calls.noise')}><Switch label={t('calls.noise')} checked={server.noiseSuppression} onChange={(v) => saveServer({ noiseSuppression: v })} /></Row>
        </>
      ) : null}
      <Status error={error} />
    </Page>
  );
}

function StoragePage({ hasTenant, tenantName, onBack }: { hasTenant: boolean; tenantName: string; onBack: () => void }) {
  const { t } = useCxT();
  const [summary, setSummary] = useState<ConnectStorageSummary>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    if (hasTenant) void companySettingsApi.storage(100).then(setSummary).catch((cause: unknown) => setError(errorText(cause)));
  }, [hasTenant]);
  return (
    <Page title={t('storage.title')} onBack={onBack}>
      {!hasTenant ? <p className={s.notice}>{t('shell.pickCompany')}</p> : null}
      {hasTenant && !summary && !error ? <p className={s.notice}>{t('shell.loading')}</p> : null}
      <Status error={error} />
      {summary ? (
        <>
          <b>{tenantName}</b>
          <Row icon={<Upload size={18} />} label={t('storage.sent')} value={t('storage.files', { n: summary.sentCount, size: formatSize(summary.sentBytes) })} />
          <Row icon={<Download size={18} />} label={t('storage.received')} value={t('storage.files', { n: summary.receivedCount, size: formatSize(summary.receivedBytes) })} />
          {summary.items.length === 0 ? <p className={s.notice}>{t('storage.empty')}</p> : null}
          {summary.items.map((item) => (
            <Row key={item.attachmentId} icon={item.isImage ? <ImageIcon size={18} /> : <Paperclip size={18} />} label={item.fileName} hint={`${item.direction === 'sent' ? t('storage.sent') : t('storage.received')} · ${item.conversationTitle} · ${new Date(item.createdAt).toLocaleDateString('vi-VN')}`} value={formatSize(item.sizeBytes)} />
          ))}
          {summary.truncated ? <p className={s.mut}>{t('storage.more')}</p> : null}
        </>
      ) : null}
    </Page>
  );
}

/** Cài đặt › Thoả thuận: nội dung, đồng ý bản mới; đã đồng ý thì "Rút lại đồng ý" (= yêu cầu xoá tài khoản, mở trang Xoá tài khoản). */
function TermsPage({ onBack, onAccepted, onWithdraw }: { onBack: () => void; onAccepted: () => Promise<void>; onWithdraw: () => void }) {
  const { t } = useCxT();
  const [terms, setTerms] = useState<ConnectAccountTerms>();
  const [status, setStatus] = useState<{ error?: string; ok?: string }>({});
  useEffect(() => {
    void accountApi.terms().then(setTerms).catch((cause: unknown) => setStatus({ error: errorText(cause) }));
  }, []);
  const accept = async () => {
    if (!terms) return;
    try {
      setTerms(await accountApi.acceptTerms(terms.version));
      await onAccepted();
    } catch (cause) {
      setStatus({ error: errorText(cause) });
    }
  };
  return (
    <Page title={t('terms.title')} onBack={onBack}>
      {!terms && !status.error ? <p className={s.notice}>{t('shell.loading')}</p> : null}
      {terms ? (
        <article>
          <h2 style={{ fontSize: 16 }}>{terms.title}</h2>
          <TermsBody body={terms.body} />
          {terms.acceptedVersion === terms.version ? (
            <>
              <p className={s.ok}>{t('terms.accepted', { v: terms.version })}</p>
              <button type="button" className={`${s.btn} ${s.btnBlock}`} onClick={onWithdraw}>{t('terms.withdraw')}</button>
            </>
          ) : (
            <>
              <p className={s.mut} style={{ whiteSpace: 'normal' }}>{t('terms.new')}</p>
              <button type="button" className={`${s.btn} ${s.btnBlock}`} onClick={() => void accept()}>{t('terms.accept', { v: terms.version })}</button>
            </>
          )}
        </article>
      ) : null}
      <Status {...status} />
    </Page>
  );
}

function MethodsPage({ onBack }: { onBack: () => void }) {
  const { t } = useCxT();
  const [methods, setMethods] = useState<ConnectAccountLoginMethods>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    void accountApi.loginMethods().then(setMethods).catch((cause: unknown) => setError(errorText(cause)));
  }, []);
  const state = (on: boolean) => <span className={s.mut}>{on ? t('methods.available') : t('methods.unavailable')}</span>;
  return (
    <Page title={t('methods.title')} onBack={onBack}>
      {!methods && !error ? <p className={s.notice}>{t('shell.loading')}</p> : null}
      <Status error={error} />
      {methods ? (
        <>
          <Row icon={<KeyRound size={18} />} label={t('methods.password')} value={state(methods.password)} />
          <Row icon={<ShieldCheck size={18} />} label={t('methods.otp')} hint={methods.otpAvailable ? undefined : t('security.otpUnavailable')} value={state(methods.otpAvailable)} />
          <Row icon={<QrCode size={18} />} label={t('methods.qr')} value={state(methods.qrPairing)} />
          <Row icon={<Fingerprint size={18} />} label={t('methods.biometric')} value={state(methods.biometricDevices.length > 0)} />
          {methods.biometricDevices.map((device) => <Row key={device.sessionId} label={device.deviceLabel} hint={new Date(device.enabledAt).toLocaleDateString('vi-VN')} />)}
        </>
      ) : null}
    </Page>
  );
}

/** Từ khoá xác nhận xoá tài khoản (máy chủ nhận cả "XOA"). */
export const isDeleteConfirmation = (value: string): boolean => ['XOÁ', 'XÓA', 'XOA'].includes(value.trim().toUpperCase());

function DeletePage({ onBack, onDeleted }: { onBack: () => void; onDeleted: () => void }) {
  const { t } = useCxT();
  const [confirm, setConfirm] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const submit = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await accountApi.deleteAccount({ confirm: confirm.trim(), password });
      onDeleted();
    } catch (cause) {
      setError(errorText(cause));
      setBusy(false);
    }
  };
  return (
    <Page title={t('delete.title')} onBack={onBack}>
      <p style={{ whiteSpace: 'normal' }}>{t('delete.warning')}</p>
      <label className={s.field}>
        {t('delete.type')}
        <input className={s.input} value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="off" autoCapitalize="characters" />
      </label>
      <label className={s.field}>
        {t('delete.password')}
        <input className={s.input} type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
      </label>
      <Status error={error} />
      <button type="button" className={`${s.btn} ${s.btnDanger} ${s.btnBlock}`} disabled={busy || !password || !isDeleteConfirmation(confirm)} onClick={() => void submit()}>{t('delete.confirm')}</button>
    </Page>
  );
}

/** Nhãn chữ của mục cài đặt (dùng ở tìm nhanh/điều hướng ngoài). */
export const SETTINGS_PAGE_KEYS: Readonly<Partial<Record<SettingsPage, CxKey>>> = {
  profile: 'settings.profile',
  security: 'settings.security',
  privacy: 'settings.privacy',
  calls: 'settings.calls',
  notifications: 'settings.notifications',
  storage: 'settings.storage',
  terms: 'settings.terms',
  methods: 'settings.loginMethods',
  delete: 'settings.deleteAccount',
};

