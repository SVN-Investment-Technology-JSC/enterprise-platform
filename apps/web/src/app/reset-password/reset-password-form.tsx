'use client';

import type { LoginThemeResponse } from '@enterprise-platform/contracts-identity';
import { AlertCircle, ArrowRight, CheckCircle2, Eye, EyeOff, Loader2, Lock } from 'lucide-react';
import Link from 'next/link';
import { useId, useState, type FormEvent } from 'react';
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from '../(tenant)/account/password-rules';
import { LoginBrand, LoginScreen } from '../_components/login/login-screen';
import styles from '../_components/login/login-screen.module.css';

const INVALID_LINK = 'Liên kết đặt lại mật khẩu không hợp lệ hoặc đã hết hạn.';

/**
 * Trang mở từ liên kết đặt lại mật khẩu mà quản trị nền tảng cấp cho Tenant Admin (`/reset-password?token=...`).
 * Đặt mật khẩu mới xong thì mọi phiên cũ của người đó bị thu hồi (xử lý ở `POST /api/auth/v1/tenant-password-reset`).
 */
export function ResetPasswordForm({ token, theme }: { token: string; theme: LoginThemeResponse }) {
  const ids = useId();
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(token ? undefined : INVALID_LINK);
  const [done, setDone] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!token) return setError(INVALID_LINK);
    if (password.length < PASSWORD_MIN_LENGTH || password.length > PASSWORD_MAX_LENGTH)
      return setError(`Mật khẩu cần từ ${PASSWORD_MIN_LENGTH} đến ${PASSWORD_MAX_LENGTH} ký tự.`);
    if (password !== confirmation) return setError('Hai lần nhập mật khẩu không khớp.');
    setBusy(true);
    setError(undefined);
    try {
      const response = await fetch('/api/auth/v1/tenant-password-reset', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token, password }),
      });
      if (response.ok) {
        setDone(true);
        return;
      }
      if (response.status >= 500) throw new Error('Dịch vụ tạm thời chưa sẵn sàng. Vui lòng thử lại sau.');
      const payload = (await response.json().catch(() => null)) as { message?: unknown } | null;
      throw new Error(typeof payload?.message === 'string' && payload.message ? payload.message : INVALID_LINK);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : INVALID_LINK);
    } finally {
      setBusy(false);
    }
  }

  const passwordId = `${ids}-password`;
  const confirmationId = `${ids}-confirmation`;
  const titleId = `${ids}-title`;

  return (
    <main>
      <LoginScreen theme={theme} portal="tenant">
        <div className={styles['card']} role="group" aria-labelledby={titleId}>
          <div className={styles['cardBrand']}>
            <LoginBrand name={theme.texts.brandName} />
          </div>
          <h1 id={titleId} className={styles['title']}>
            Đặt lại mật khẩu
          </h1>

          {done ? (
            <div className={styles['form']}>
              <p className={styles['note']} role="status">
                <CheckCircle2 size={18} aria-hidden /> Đã đặt lại mật khẩu.
              </p>
              <Link href="/login" className={styles['submit']}>
                <span>Đăng nhập</span>
                <ArrowRight size={20} aria-hidden />
              </Link>
            </div>
          ) : (
            <form className={styles['form']} onSubmit={submit}>
              <div className={styles['field']}>
                <label htmlFor={passwordId} className={styles['label']}>
                  Mật khẩu mới
                </label>
                <div className={styles['control']}>
                  <span className={styles['lead']}>
                    <Lock size={20} strokeWidth={1.7} aria-hidden />
                  </span>
                  <input
                    id={passwordId}
                    name="password"
                    className={`${styles['input']} ${styles['inputWithTail']}`}
                    autoComplete="new-password"
                    autoFocus
                    disabled={!token}
                    maxLength={PASSWORD_MAX_LENGTH}
                    onChange={(event) => setPassword(event.currentTarget.value)}
                    required
                    type={visible ? 'text' : 'password'}
                    value={password}
                  />
                  <button
                    type="button"
                    className={styles['eye']}
                    onClick={() => setVisible((prev) => !prev)}
                    aria-label={visible ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
                    aria-pressed={visible}
                  >
                    {visible ? <EyeOff size={20} strokeWidth={1.7} aria-hidden /> : <Eye size={20} strokeWidth={1.7} aria-hidden />}
                  </button>
                </div>
              </div>

              <div className={styles['field']}>
                <label htmlFor={confirmationId} className={styles['label']}>
                  Nhập lại mật khẩu mới
                </label>
                <div className={styles['control']}>
                  <span className={styles['lead']}>
                    <Lock size={20} strokeWidth={1.7} aria-hidden />
                  </span>
                  <input
                    id={confirmationId}
                    name="confirmation"
                    className={styles['input']}
                    autoComplete="new-password"
                    disabled={!token}
                    maxLength={PASSWORD_MAX_LENGTH}
                    onChange={(event) => setConfirmation(event.currentTarget.value)}
                    required
                    type={visible ? 'text' : 'password'}
                    value={confirmation}
                  />
                </div>
              </div>

              {error ? (
                <div role="alert" className={styles['error']}>
                  <AlertCircle size={18} aria-hidden />
                  <span>{error}</span>
                </div>
              ) : null}

              <button type="submit" disabled={busy || !token} className={styles['submit']}>
                {busy ? (
                  <>
                    <Loader2 size={20} className={styles['spin']} aria-hidden />
                    <span>Đang lưu…</span>
                  </>
                ) : (
                  <span>Đặt lại mật khẩu</span>
                )}
              </button>
            </form>
          )}
        </div>
      </LoginScreen>
    </main>
  );
}
