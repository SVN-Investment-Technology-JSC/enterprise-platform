'use client';

import {
  PLATFORM_MAIL_ENDPOINT,
  PLATFORM_MAIL_TEST_ENDPOINT,
  isPlatformMailStatus,
  type PlatformMailStatus,
} from '@enterprise-platform/contracts-identity';
import { authFetch } from '@enterprise-platform/shared-ui';
import { Send } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Badge, ErrorNote, Field, INPUT_CLASS, NoticeNote, PrimaryButton, Spinner } from '../limits/limits-controls';
import { errorMessageOf } from '../limits/limits-api';

async function call<T>(url: string, init: RequestInit | undefined, fallback: string): Promise<T> {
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
  const payload: unknown = await response.json().catch(() => undefined);
  if (!response.ok) throw new Error(errorMessageOf(payload, fallback));
  return payload as T;
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[10rem_minmax(0,1fr)] gap-3 border-b border-slate-100 py-2.5 text-sm last:border-b-0">
      <dt className="font-medium text-slate-500">{label}</dt>
      <dd className="m-0 min-w-0 break-words text-slate-900">{children}</dd>
    </div>
  );
}

/** Trang "Thư điện tử": cấu hình SMTP đang chạy trên `api` (không có mật khẩu) và gửi thư thử. */
export function MailSettings() {
  const [status, setStatus] = useState<PlatformMailStatus>();
  const [loadError, setLoadError] = useState<string>();
  const [to, setTo] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();

  const load = useCallback(async () => {
    setLoadError(undefined);
    try {
      const value = await call<unknown>(PLATFORM_MAIL_ENDPOINT, undefined, 'Không tải được cấu hình thư điện tử.');
      if (!isPlatformMailStatus(value)) throw new Error('Máy chủ trả dữ liệu không đúng định dạng (cấu hình thư).');
      setStatus(value);
    } catch (cause) {
      setLoadError(cause instanceof Error ? cause.message : 'Không tải được cấu hình thư điện tử.');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function sendTest(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const recipient = to.trim();
    if (!recipient) return;
    setSending(true);
    setError(undefined);
    setNotice(undefined);
    try {
      await call(PLATFORM_MAIL_TEST_ENDPOINT, { method: 'POST', body: JSON.stringify({ to: recipient }) }, 'Không gửi được thư thử.');
      setNotice(`Đã gửi thư thử tới ${recipient}.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không gửi được thư thử.');
    } finally {
      setSending(false);
    }
  }

  if (loadError) return <ErrorNote message={loadError} />;
  if (!status) return <Spinner label="Đang tải cấu hình thư điện tử..." />;

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <section className="rounded-xl border border-slate-200 bg-white p-5" aria-labelledby="mail-config-title">
        <h2 id="mail-config-title" className="m-0 mb-3 text-base font-bold text-slate-900">
          Máy chủ thư (SMTP)
        </h2>
        <dl className="m-0">
          <Row label="Trạng thái">
            {status.configured ? <Badge tone="emerald">Đã cấu hình</Badge> : <Badge tone="amber">Chưa cấu hình</Badge>}
          </Row>
          {status.configured ? (
            <>
              <Row label="Máy chủ">
                {status.host}:{status.port}
              </Row>
              <Row label="Mã hoá">{status.secure ? 'TLS' : 'STARTTLS'}</Row>
              <Row label="Đăng nhập SMTP">{status.authenticated ? 'Có' : 'Không'}</Row>
              <Row label="Người gửi">{status.from}</Row>
            </>
          ) : null}
        </dl>
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-5" aria-labelledby="mail-test-title">
        <h2 id="mail-test-title" className="m-0 mb-3 text-base font-bold text-slate-900">
          Gửi thư thử
        </h2>
        <form className="grid gap-4" onSubmit={sendTest}>
          <Field label="Địa chỉ nhận">
            <input
              aria-label="Địa chỉ nhận"
              autoComplete="email"
              className={INPUT_CLASS}
              disabled={!status.configured}
              inputMode="email"
              maxLength={254}
              onChange={(event) => setTo(event.target.value)}
              required
              type="email"
              value={to}
            />
          </Field>
          <ErrorNote message={error} />
          <NoticeNote message={notice} />
          <div>
            <PrimaryButton busy={sending} disabled={!status.configured || !to.trim()} type="submit">
              <Send />
              Gửi thư thử
            </PrimaryButton>
          </div>
        </form>
      </section>
    </div>
  );
}
