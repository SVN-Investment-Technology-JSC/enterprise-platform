'use client';

import { CONNECT_PASSWORD_MAX_LENGTH, CONNECT_PERSONAL_SPACE_SLUG, type ConnectAccountMeResponse, type ConnectAccountTerms, type ConnectPersonalInvitePreview } from '@enterprise-platform/contracts-connect';
import { useEffect, useState, type FormEvent } from 'react';
import { accountAuthApi } from '../account-auth-api';
import { passwordFormProblem } from '../customer-account';
import { personalApi } from './personal-api';
import { PersonalAvatar, PersonalTop, personalErrorText } from './personal-parts';
import p from './personal.module.css';

const viaOf = (code: string): 'link' | 'qr' | 'code' => {
  if (/^[23456789A-HJ-NP-Z]{3}-[23456789A-HJ-NP-Z]{4}$/.test(code)) return 'code';
  const v = typeof window === 'undefined' ? null : new URLSearchParams(window.location.search).get('v');
  return v === 'qr' ? 'qr' : 'link';
};

/**
 * Lời mời của VÙNG CÁ NHÂN (`/ca-nhan/nhom/<mã>`: vào nhóm cá nhân — mẫu màn 21; `/ca-nhan/moi/<mã>`: kết bạn). Đã đăng nhập tài khoản: "Xin tham gia" / "Kết bạn".
 * Chưa có tài khoản: tạo tài khoản ngay tại đây (số + mật khẩu, không OTP) — máy chủ không nối doanh nghiệp nào. Không có mã mời → không vào được nhóm.
 */
export function PersonalInviteLanding({ invitationCode, navigate }: { readonly invitationCode: string; readonly navigate: (path: string) => void }) {
  const [preview, setPreview] = useState<ConnectPersonalInvitePreview>();
  const [account, setAccount] = useState<ConnectAccountMeResponse | null>();
  const [loadError, setLoadError] = useState<string>();
  const [step, setStep] = useState<'preview' | 'register' | 'login'>('preview');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);
  const [terms, setTerms] = useState<ConnectAccountTerms>();
  const [form, setForm] = useState({ name: '', phone: '', password: '', confirm: '', agree: false });
  const via = viaOf(invitationCode);

  useEffect(() => {
    personalApi.invitePreview(invitationCode).then(setPreview).catch((cause: unknown) => setLoadError(personalErrorText(cause, 'Lời mời không còn hiệu lực.')));
    accountAuthApi.current().then(setAccount).catch(() => setAccount(null));
  }, [invitationCode]);
  useEffect(() => {
    if (step === 'register' && !terms) void accountAuthApi.currentTerms().then(setTerms).catch(() => undefined);
  }, [step, terms]);

  const opened = (conversationId: string | null | undefined, wait: boolean) => {
    if (wait) return setPending(true);
    navigate(conversationId ? `/${CONNECT_PERSONAL_SPACE_SLUG}/chat/${conversationId}` : `/${CONNECT_PERSONAL_SPACE_SLUG}`);
  };
  const run = (work: () => Promise<void>) => {
    setBusy(true);
    setError(undefined);
    work().catch((cause: unknown) => setError(personalErrorText(cause, 'Không thực hiện được.'))).finally(() => setBusy(false));
  };
  const join = () => run(async () => {
    const result = await personalApi.accept({ code: invitationCode, via });
    opened(result.conversationId, result.pending);
  });
  const register = (event: FormEvent) => {
    event.preventDefault();
    const problem = passwordFormProblem({ phone: form.phone, password: form.password, confirm: form.confirm, terms: form.agree, name: form.name, needName: true });
    if (problem) return setError(problem);
    if (!terms) return setError('Chưa tải được Thoả thuận ứng dụng. Vui lòng thử lại.');
    run(async () => {
      const issued = await accountAuthApi.register({ tenantCode: CONNECT_PERSONAL_SPACE_SLUG, invitationCode, displayName: form.name.trim(), phone: form.phone.trim(), password: form.password, acceptTermsVersion: terms.version, via });
      opened(issued.session?.joinedConversationId, preview?.kind === 'group' && !issued.session?.joinedConversationId);
    });
  };
  const login = (event: FormEvent) => {
    event.preventDefault();
    const problem = passwordFormProblem({ phone: form.phone, password: form.password });
    if (problem) return setError(problem);
    run(async () => {
      await accountAuthApi.login({ phone: form.phone.trim(), password: form.password, platform: 'web' });
      const result = await personalApi.accept({ code: invitationCode, via });
      opened(result.conversationId, result.pending);
    });
  };

  if (loadError) return <main className={p.page}><PersonalTop title="Lời mời" /><div className={`${p.body} ${p.center}`}><p className={p.err} role="alert">{loadError}</p><p className={p.mut}>Không có mã mời → không thể vào nhóm.</p></div></main>;
  if (!preview) return <main className={p.page}><PersonalTop title="Lời mời" /><div className={p.body}><p className={p.mut}>Đang mở lời mời…</p></div></main>;
  const group = preview.kind === 'group';
  const set = (key: keyof typeof form) => (e: { target: { value: string; checked?: boolean } }) => setForm((old) => ({ ...old, [key]: key === 'agree' ? Boolean(e.target.checked) : e.target.value }));

  return (
    <main className={p.page}>
      <PersonalTop title={group ? 'Lời mời tham gia nhóm' : 'Lời mời kết bạn'} onBack={step === 'preview' ? undefined : () => setStep('preview')} />
      <div className={`${p.body} ${p.center}`}>
        <PersonalAvatar name={preview.title} big />
        <h3 style={{ margin: 4 }}>{preview.title}</h3>
        {group && preview.memberCount !== null ? <p className={p.mut}>{preview.memberCount} thành viên</p> : null}
        {preview.inviterName ? (
          <div className={p.card} style={{ textAlign: 'left' }}>
            <b>Được mời bởi {preview.inviterName}</b>
            <br />
            <span className={p.mut}>{[preview.inviterRoleLabel, `mã ${preview.code}`].filter(Boolean).join(' · ')}</span>
          </div>
        ) : null}
        <p className={p.mut}>Khi tham gia, thành viên trong nhóm sẽ thấy tên, ảnh của bạn. Bạn không chia sẻ dữ liệu công việc.</p>
        {pending ? <p className={p.ok} role="status">Đã gửi yêu cầu. Quản trị viên nhóm sẽ duyệt trước khi bạn vào.</p> : null}
        {error ? <p className={p.err} role="alert">{error}</p> : null}
        {!pending && step === 'preview' ? (
          account === undefined ? <p className={p.mut}>Đang kiểm tra đăng nhập…</p> : account ? (
            <>
              <button type="button" className={p.btn} disabled={busy} onClick={join}>{busy ? 'Đang gửi…' : group ? 'Xin tham gia' : 'Kết bạn'}</button>
              <button type="button" className={`${p.btn} ${p.btnO}`} onClick={() => navigate('/')}>Từ chối</button>
              <p className={p.mut}>Bạn đang đăng nhập: {account.account.displayName}.</p>
            </>
          ) : (
            <>
              <button type="button" className={p.btn} onClick={() => setStep('register')}>{group ? 'Xin tham gia' : 'Kết bạn'} — tạo tài khoản</button>
              <button type="button" className={`${p.btn} ${p.btnO}`} onClick={() => setStep('login')}>Đã có tài khoản? Đăng nhập</button>
              <button type="button" className={p.link} onClick={() => navigate('/')}>Từ chối</button>
            </>
          )
        ) : null}
        {!pending && step === 'register' ? (
          <form onSubmit={register} noValidate style={{ textAlign: 'left' }}>
            <input className={p.input} aria-label="Tên của bạn" placeholder="Tên của bạn" maxLength={80} value={form.name} onChange={set('name')} />
            <input className={p.input} aria-label="Số điện thoại" placeholder="Số điện thoại" inputMode="tel" autoComplete="tel" value={form.phone} onChange={set('phone')} />
            <input className={p.input} aria-label="Mật khẩu" placeholder="Mật khẩu" type="password" autoComplete="new-password" maxLength={CONNECT_PASSWORD_MAX_LENGTH} value={form.password} onChange={set('password')} />
            <input className={p.input} aria-label="Nhập lại mật khẩu" placeholder="Nhập lại mật khẩu" type="password" autoComplete="new-password" maxLength={CONNECT_PASSWORD_MAX_LENGTH} value={form.confirm} onChange={set('confirm')} />
            <label className={p.check}><input type="checkbox" checked={form.agree} onChange={set('agree')} /> Tôi đồng ý {terms?.title ?? 'Thoả thuận ứng dụng'}</label>
            <button type="submit" className={p.btn} disabled={busy}>Tạo tài khoản và {group ? 'xin tham gia' : 'kết bạn'}</button>
          </form>
        ) : null}
        {!pending && step === 'login' ? (
          <form onSubmit={login} noValidate style={{ textAlign: 'left' }}>
            <input className={p.input} aria-label="Số điện thoại" placeholder="Số điện thoại" inputMode="tel" autoComplete="tel" value={form.phone} onChange={set('phone')} />
            <input className={p.input} aria-label="Mật khẩu" placeholder="Mật khẩu" type="password" autoComplete="current-password" maxLength={CONNECT_PASSWORD_MAX_LENGTH} value={form.password} onChange={set('password')} />
            <button type="submit" className={p.btn} disabled={busy}>Đăng nhập và {group ? 'xin tham gia' : 'kết bạn'}</button>
          </form>
        ) : null}
        <p className={p.mut}>Không cần mã OTP. Không có mã mời → không thể vào nhóm.</p>
      </div>
    </main>
  );
}
