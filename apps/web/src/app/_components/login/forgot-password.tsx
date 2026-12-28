'use client';

import {
  EMAIL_CODE_LENGTH,
  PASSWORD_FORGOT_ENDPOINT,
  PASSWORD_FORGOT_RESEND_ENDPOINT,
  PASSWORD_FORGOT_VERIFY_ENDPOINT,
  type PasswordForgotResponse,
} from '@enterprise-platform/contracts-identity';
import { AlertCircle, ArrowRight, KeyRound, Loader2, User } from 'lucide-react';
import { useId, useState, type FormEvent } from 'react';
import styles from './login-screen.module.css';
import { useCountdown } from '../use-countdown';

type Step = { readonly kind: 'email' } | { readonly kind: 'code'; readonly request: PasswordForgotResponse } | { readonly kind: 'done' };

async function post<T>(url: string, body: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error('Mất kết nối tới máy chủ. Kiểm tra mạng rồi thử lại.');
  }
  const text = await response.text();
  let payload: unknown = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = null;
  }
  if (!response.ok) {
    const message = (payload as { message?: unknown } | null)?.message;
    const first = Array.isArray(message) ? message[0] : message;
    throw new Error(typeof first === 'string' && first ? first : response.status >= 500 ? 'Dịch vụ tạm thời chưa sẵn sàng. Vui lòng thử lại sau.' : 'Không thực hiện được. Vui lòng thử lại.');
  }
  return payload as T;
}

/**
 * Quên mật khẩu của nhân viên (thay chỗ biểu mẫu đăng nhập trong cùng thẻ): nhập email đăng nhập → mã 6 số gửi tới email cá nhân đã xác nhận
 * → nhập đúng mã thì mật khẩu mới được gửi tới email đó. Máy chủ không cho biết tài khoản có tồn tại không (`maskedEmail = null`).
 */
export function ForgotPassword({ initialEmail, onBack }: { initialEmail: string; onBack: (email: string) => void }) {
  const ids = useId();
  const [email, setEmail] = useState(initialEmail.trim());
  const [code, setCode] = useState('');
  const [step, setStep] = useState<Step>({ kind: 'email' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const request = step.kind === 'code' ? step.request : undefined;
  const resendIn = useCountdown(request?.resendAfterSeconds ?? 0, request?.requestId ?? '');

  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError(undefined);
    try {
      await work();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không thực hiện được. Vui lòng thử lại.');
    } finally {
      setBusy(false);
    }
  }

  function sendCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void run(async () => {
      const result = await post<PasswordForgotResponse>(PASSWORD_FORGOT_ENDPOINT, { email: email.trim() });
      setCode('');
      setStep({ kind: 'code', request: result });
    });
  }

  function resend() {
    if (!request) return;
    void run(async () => {
      const result = await post<PasswordForgotResponse>(PASSWORD_FORGOT_RESEND_ENDPOINT, { requestId: request.requestId });
      setCode('');
      setStep({ kind: 'code', request: result });
    });
  }

  function verify(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!request) return;
    void run(async () => {
      await post(PASSWORD_FORGOT_VERIFY_ENDPOINT, { requestId: request.requestId, code: code.trim() });
      setStep({ kind: 'done' });
    });
  }

  const back = (
    <button type="button" className={styles['link']} onClick={() => onBack(email.trim())}>
      Quay lại đăng nhập
    </button>
  );
  const errorBox = error ? (
    <div role="alert" className={styles['error']}>
      <AlertCircle size={18} aria-hidden />
      <span>{error}</span>
    </div>
  ) : null;
  const titleId = `${ids}-forgot`;

  return (
    <section aria-labelledby={titleId}>
      <h2 id={titleId} className={styles['forgotTitle']}>
        Quên mật khẩu
      </h2>

      {step.kind === 'email' ? (
        <form className={styles['form']} onSubmit={sendCode}>
          <div className={styles['field']}>
            <label htmlFor={`${ids}-email`} className={styles['label']}>
              Email đăng nhập
            </label>
            <div className={styles['control']}>
              <span className={styles['lead']}>
                <User size={20} strokeWidth={1.7} aria-hidden />
              </span>
              <input
                id={`${ids}-email`}
                className={styles['input']}
                autoComplete="username"
                autoCapitalize="none"
                autoFocus
                inputMode="email"
                maxLength={254}
                onChange={(event) => setEmail(event.currentTarget.value)}
                required
                spellCheck={false}
                type="text"
                value={email}
              />
            </div>
          </div>
          {errorBox}
          <button type="submit" className={styles['submit']} disabled={busy || !email.trim()}>
            {busy ? <Loader2 size={20} className={styles['spin']} aria-hidden /> : null}
            <span>Gửi mã</span>
            {busy ? null : <ArrowRight size={20} aria-hidden />}
          </button>
          <div className={styles['row']}>{back}</div>
        </form>
      ) : null}

      {step.kind === 'code' && request ? (
        <form className={styles['form']} onSubmit={verify}>
          <p className={styles['note']} role="status">
            {request.maskedEmail
              ? `Đã gửi mã tới ${request.maskedEmail}.`
              : 'Nếu tài khoản có email cá nhân đã xác nhận, mã đã được gửi tới email đó.'}
          </p>
          <div className={styles['field']}>
            <label htmlFor={`${ids}-code`} className={styles['label']}>
              Mã xác nhận
            </label>
            <div className={styles['control']}>
              <span className={styles['lead']}>
                <KeyRound size={20} strokeWidth={1.7} aria-hidden />
              </span>
              <input
                id={`${ids}-code`}
                className={`${styles['input']} ${styles['codeInput']}`}
                autoComplete="one-time-code"
                autoFocus
                inputMode="numeric"
                maxLength={EMAIL_CODE_LENGTH}
                onChange={(event) => setCode(event.currentTarget.value.replace(/\D/g, '').slice(0, EMAIL_CODE_LENGTH))}
                pattern={`\\d{${EMAIL_CODE_LENGTH}}`}
                required
                type="text"
                value={code}
              />
            </div>
          </div>
          {errorBox}
          <button type="submit" className={styles['submit']} disabled={busy || code.length !== EMAIL_CODE_LENGTH}>
            {busy ? <Loader2 size={20} className={styles['spin']} aria-hidden /> : null}
            <span>Xác nhận</span>
          </button>
          <div className={styles['row']}>
            {back}
            <button type="button" className={styles['link']} disabled={busy || resendIn > 0} onClick={resend}>
              {resendIn > 0 ? `Gửi lại mã (${resendIn}s)` : 'Gửi lại mã'}
            </button>
          </div>
        </form>
      ) : null}

      {step.kind === 'done' ? (
        <div className={styles['form']}>
          <p className={styles['note']} role="status">
            Đã gửi mật khẩu mới tới email cá nhân.
          </p>
          <button type="button" className={styles['submit']} onClick={() => onBack(email.trim())}>
            <span>Đăng nhập</span>
            <ArrowRight size={20} aria-hidden />
          </button>
        </div>
      ) : null}
    </section>
  );
}
