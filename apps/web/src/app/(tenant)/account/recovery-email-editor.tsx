'use client';

import {
  EMAIL_CODE_LENGTH,
  RECOVERY_EMAIL_ENDPOINT,
  RECOVERY_EMAIL_RESEND_ENDPOINT,
  RECOVERY_EMAIL_VERIFY_ENDPOINT,
  type RecoveryEmailCodeSent,
  type RecoveryEmailState,
} from '@enterprise-platform/contracts-identity';
import { AppIcon, authFetch } from '@enterprise-platform/shared-ui';
import { Loader2, MailCheck } from 'lucide-react';
import { useEffect, useId, useState, type FormEvent } from 'react';
import { useCountdown } from '../../_components/use-countdown';

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await authFetch(url, {
      ...init,
      cache: 'no-store',
      headers: init?.body ? { 'content-type': 'application/json' } : undefined,
    });
  } catch {
    throw new Error('Mất kết nối tới máy chủ. Kiểm tra mạng rồi thử lại.');
  }
  if (response.status === 204) return undefined as T;
  const payload = (await response.json().catch(() => null)) as { message?: unknown } | null;
  if (!response.ok) {
    const message = Array.isArray(payload?.message) ? payload?.message[0] : payload?.message;
    throw new Error(typeof message === 'string' && message ? message : `Không thực hiện được (HTTP ${response.status}).`);
  }
  return payload as T;
}

/** Mã đang chờ nhập (vừa gửi hoặc còn hạn khi mở lại trang). */
interface Pending {
  readonly requestId: string;
  readonly email: string;
  readonly resendAfterSeconds: number;
}

const BUTTON =
  'inline-flex h-9 cursor-pointer items-center justify-center gap-1.5 rounded-lg px-3.5 text-[13.5px] font-semibold disabled:cursor-not-allowed disabled:opacity-60';
const PRIMARY = `${BUTTON} bg-[#ffc90a] text-[#18181b] hover:bg-[#f5bf00]`;
const LINK =
  'cursor-pointer border-0 bg-transparent p-0 text-[13px] font-semibold text-[#1d4ed8] hover:underline disabled:cursor-default disabled:text-slate-400 disabled:no-underline';
const INPUT =
  'h-9 min-w-0 rounded-lg border border-[#e4e7ec] bg-white px-3 text-[14px] text-slate-900 outline-none focus-visible:border-[#e8b400] focus-visible:ring-2 focus-visible:ring-[#ffc90a]/30';

/**
 * "Email cá nhân" trong Tài khoản của tôi: email riêng (khác email đăng nhập công ty) để nhận mật khẩu mới khi quên mật khẩu.
 * Nhập email → mã 6 số gửi tới email đó → nhập mã là xác nhận. Đổi email thì email cũ vẫn dùng cho tới khi email mới được xác nhận.
 */
export function RecoveryEmailEditor() {
  const ids = useId();
  const [state, setState] = useState<RecoveryEmailState>();
  const [loadError, setLoadError] = useState<string>();
  const [editing, setEditing] = useState(false);
  const [email, setEmail] = useState('');
  const [pending, setPending] = useState<Pending>();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const resendIn = useCountdown(pending?.resendAfterSeconds ?? 0, pending?.requestId ?? '');

  function adopt(value: RecoveryEmailState) {
    setState(value);
    setPending(
      value.pendingEmail && value.pendingRequestId
        ? { requestId: value.pendingRequestId, email: value.pendingEmail, resendAfterSeconds: value.resendAfterSeconds ?? 0 }
        : undefined,
    );
  }

  useEffect(() => {
    let active = true;
    call<RecoveryEmailState>(RECOVERY_EMAIL_ENDPOINT)
      .then((value) => {
        if (active) adopt(value);
      })
      .catch((cause: unknown) => {
        if (active) setLoadError(cause instanceof Error ? cause.message : 'Không tải được email cá nhân.');
      });
    return () => {
      active = false;
    };
  }, []);

  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      await work();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không thực hiện được. Vui lòng thử lại.');
    } finally {
      setBusy(false);
    }
  }

  function codeSent(sent: RecoveryEmailCodeSent, target: string) {
    setPending({ requestId: sent.requestId, email: target, resendAfterSeconds: sent.resendAfterSeconds });
    setCode('');
    setEditing(false);
    setNotice(`Đã gửi mã tới ${sent.maskedEmail}.`);
  }

  function sendCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const target = email.trim().toLowerCase();
    if (!target) return;
    void run(async () => {
      const sent = await call<RecoveryEmailCodeSent>(RECOVERY_EMAIL_ENDPOINT, { method: 'PUT', body: JSON.stringify({ email: target }) });
      codeSent(sent, target);
    });
  }

  function resend() {
    if (!pending) return;
    const target = pending.email;
    void run(async () => {
      const sent = await call<RecoveryEmailCodeSent>(RECOVERY_EMAIL_RESEND_ENDPOINT, { method: 'POST', body: JSON.stringify({ requestId: pending.requestId }) });
      codeSent(sent, target);
    });
  }

  function verify(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!pending) return;
    void run(async () => {
      await call(RECOVERY_EMAIL_VERIFY_ENDPOINT, { method: 'POST', body: JSON.stringify({ requestId: pending.requestId, code: code.trim() }) });
      adopt(await call<RecoveryEmailState>(RECOVERY_EMAIL_ENDPOINT));
      setCode('');
      setNotice('Đã xác nhận email cá nhân.');
    });
  }

  function remove() {
    void run(async () => {
      await call(RECOVERY_EMAIL_ENDPOINT, { method: 'DELETE' });
      adopt(await call<RecoveryEmailState>(RECOVERY_EMAIL_ENDPOINT));
      setEditing(false);
    });
  }

  function startEdit() {
    setEmail('');
    setEditing(true);
    setError(undefined);
    setNotice(undefined);
  }

  const verified = state?.verified ? state.email : null;
  const showEmailForm = Boolean(state) && !pending && (editing || !verified);
  /** Dòng giá trị: email đang chờ mã (đang nhập mã) hoặc email đã xác nhận. */
  const shown = pending ? pending.email : verified;

  return (
    <section aria-labelledby={`${ids}-title`} className="border-t border-[#f1f3f6] px-5 py-3">
      <div className="flex items-center gap-2.5">
        <span className="shrink-0 text-slate-500 [&_svg]:size-4">
          <AppIcon slot="profile.recovery-email" fallback={MailCheck} />
        </span>
        <h3 id={`${ids}-title`} className="m-0 shrink-0 basis-[120px] text-[13px] font-normal text-slate-500">
          Email cá nhân
        </h3>
        {shown ? (
          <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <span className="min-w-0 font-semibold [overflow-wrap:break-word]">
              {shown.slice(0, shown.indexOf('@') + 1)}
              <wbr />
              {shown.slice(shown.indexOf('@') + 1)}
            </span>
            {pending ? (
              <span className="whitespace-nowrap rounded-full bg-[#fff7e0] px-1.5 py-0.5 text-[12px] font-semibold text-[#a16207]">Chờ xác nhận</span>
            ) : (
              <span className="whitespace-nowrap rounded-full bg-[#ecfdf5] px-1.5 py-0.5 text-[12px] font-semibold text-[#047857]">Đã xác nhận</span>
            )}
          </span>
        ) : state ? (
          <span className="text-[13px] text-slate-400">Chưa có</span>
        ) : null}
      </div>

      <div className="mt-2.5 flex flex-col gap-2 pl-[26px]">
        {loadError ? (
          <p className="m-0 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[13px] text-red-800" role="alert">
            {loadError}
          </p>
        ) : null}
        {!state && !loadError ? <Loader2 aria-label="Đang tải" className="size-4 animate-spin text-slate-400" /> : null}

        {verified && !editing && !pending ? (
          <div className="flex flex-wrap gap-x-4 gap-y-1">
            <button type="button" className={LINK} disabled={busy} onClick={startEdit}>
              Đổi email
            </button>
            <button type="button" className={LINK} disabled={busy} onClick={remove}>
              Xoá
            </button>
          </div>
        ) : null}

        {showEmailForm ? (
          <form className="flex flex-col gap-2" onSubmit={sendCode}>
            <div className="flex gap-2">
              <input
                aria-label="Email cá nhân"
                autoCapitalize="none"
                autoComplete="email"
                className={`${INPUT} min-w-0 flex-1`}
                inputMode="email"
                maxLength={254}
                onChange={(event) => setEmail(event.target.value)}
                placeholder="ten@gmail.com"
                required
                spellCheck={false}
                type="email"
                value={email}
              />
              <button type="submit" className={`${PRIMARY} shrink-0`} disabled={busy || !email.trim()}>
                {busy ? <Loader2 className="size-4 animate-spin" /> : null}
                Gửi mã
              </button>
            </div>
            {editing ? (
              <div>
                <button type="button" className={LINK} disabled={busy} onClick={() => setEditing(false)}>
                  Huỷ
                </button>
              </div>
            ) : null}
          </form>
        ) : null}

        {pending ? (
          <form className="flex flex-col gap-2" onSubmit={verify}>
            <div className="flex gap-2">
              <input
                aria-label="Mã xác nhận"
                autoComplete="one-time-code"
                className={`${INPUT} w-[8.5rem] shrink-0 tracking-[0.3em] tabular-nums`}
                inputMode="numeric"
                maxLength={EMAIL_CODE_LENGTH}
                onChange={(event) => setCode(event.target.value.replace(/\D/g, '').slice(0, EMAIL_CODE_LENGTH))}
                pattern={`\\d{${EMAIL_CODE_LENGTH}}`}
                placeholder="000000"
                required
                value={code}
              />
              <button type="submit" className={`${PRIMARY} shrink-0`} disabled={busy || code.length !== EMAIL_CODE_LENGTH}>
                {busy ? <Loader2 className="size-4 animate-spin" /> : null}
                Xác nhận
              </button>
            </div>
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              <button type="button" className={LINK} disabled={busy || resendIn > 0} onClick={resend}>
                {resendIn > 0 ? `Gửi lại (${resendIn}s)` : 'Gửi lại'}
              </button>
              <button
                type="button"
                className={LINK}
                disabled={busy}
                onClick={() => {
                  setPending(undefined);
                  setNotice(undefined);
                  setError(undefined);
                }}
              >
                Huỷ
              </button>
            </div>
          </form>
        ) : null}

        {error ? (
          <p className="m-0 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[13px] text-red-800" role="alert">
            {error}
          </p>
        ) : null}
        {notice ? (
          <p className="m-0 text-[13px] font-medium text-[#047857]" role="status">
            {notice}
          </p>
        ) : null}
      </div>
    </section>
  );
}
