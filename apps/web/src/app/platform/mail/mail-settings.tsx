'use client';

import {
  PLATFORM_MAIL_SETTINGS_ENDPOINT,
  PLATFORM_MAIL_TEST_ENDPOINT,
  isPlatformMailSettings,
  type PlatformMailSettings,
  type PlatformMailTestResponse,
  type SavePlatformMailSettingsRequest,
} from '@enterprise-platform/contracts-identity';
import { authFetch } from '@enterprise-platform/shared-ui';
import { Save, Send } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Badge, ErrorNote, Field, INPUT_CLASS, NoticeNote, PrimaryButton, SegmentedControl, Spinner, WarningNote } from '../limits/limits-controls';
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

type Security = 'starttls' | 'tls';

const SECURITY_OPTIONS = [
  { value: 'starttls', label: 'STARTTLS' },
  { value: 'tls', label: 'TLS' },
] as const;

const SOURCE_BADGE: Record<PlatformMailSettings['source'], { tone: 'emerald' | 'blue' | 'amber'; label: string }> = {
  database: { tone: 'emerald', label: 'Đã cấu hình' },
  env: { tone: 'blue', label: 'Theo biến môi trường' },
  none: { tone: 'amber', label: 'Chưa cấu hình' },
};

interface Draft {
  host: string;
  port: string;
  security: Security;
  user: string;
  password: string;
  from: string;
  fromName: string;
}

function draftOf(settings: PlatformMailSettings): Draft {
  return {
    host: settings.host ?? '',
    port: settings.port ? String(settings.port) : '587',
    security: settings.secure ? 'tls' : 'starttls',
    user: settings.user ?? '',
    password: '',
    from: settings.from ?? '',
    fromName: settings.fromName ?? '',
  };
}

/** Trang "Thư điện tử": cấu hình SMTP của thư hệ thống (mật khẩu chỉ ghi) và gửi thư thử. */
export function MailSettings() {
  const [settings, setSettings] = useState<PlatformMailSettings>();
  const [draft, setDraft] = useState<Draft>();
  const [loadError, setLoadError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string>();
  const [saveNotice, setSaveNotice] = useState<string>();
  const [to, setTo] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();

  const apply = useCallback((value: unknown) => {
    if (!isPlatformMailSettings(value)) throw new Error('Máy chủ trả dữ liệu không đúng định dạng (cấu hình thư).');
    setSettings(value);
    setDraft(draftOf(value));
  }, []);

  const load = useCallback(async () => {
    setLoadError(undefined);
    try {
      apply(await call<unknown>(PLATFORM_MAIL_SETTINGS_ENDPOINT, undefined, 'Không tải được cấu hình thư điện tử.'));
    } catch (cause) {
      setLoadError(cause instanceof Error ? cause.message : 'Không tải được cấu hình thư điện tử.');
    }
  }, [apply]);

  useEffect(() => {
    void load();
  }, [load]);

  function change<K extends keyof Draft>(key: K, value: Draft[K]) {
    setDraft((current) => (current ? { ...current, [key]: value } : current));
    setSaveNotice(undefined);
  }

  function changeSecurity(value: Security) {
    setDraft((current) => {
      if (!current) return current;
      // Đổi kiểu bảo mật thì đổi cổng mặc định theo, trừ khi đã nhập cổng khác.
      const port = value === 'tls' && current.port === '587' ? '465' : value === 'starttls' && current.port === '465' ? '587' : current.port;
      return { ...current, security: value, port };
    });
    setSaveNotice(undefined);
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft) return;
    setSaving(true);
    setSaveError(undefined);
    setSaveNotice(undefined);
    const body: SavePlatformMailSettingsRequest = {
      host: draft.host.trim(),
      port: Number(draft.port),
      secure: draft.security === 'tls',
      user: draft.user.trim() || null,
      ...(draft.password ? { password: draft.password } : {}),
      from: draft.from.trim(),
      fromName: draft.fromName.trim() || null,
    };
    try {
      apply(await call<unknown>(PLATFORM_MAIL_SETTINGS_ENDPOINT, { method: 'PUT', body: JSON.stringify(body) }, 'Không lưu được cấu hình thư.'));
      setSaveNotice('Đã lưu.');
    } catch (cause) {
      setSaveError(cause instanceof Error ? cause.message : 'Không lưu được cấu hình thư.');
    } finally {
      setSaving(false);
    }
  }

  async function sendTest(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const recipient = to.trim();
    if (!recipient) return;
    setSending(true);
    setError(undefined);
    setNotice(undefined);
    try {
      const result = await call<PlatformMailTestResponse | undefined>(
        PLATFORM_MAIL_TEST_ENDPOINT,
        { method: 'POST', body: JSON.stringify({ to: recipient }) },
        'Không gửi được thư thử.',
      );
      setNotice(result?.message || `Đã gửi thư thử tới ${recipient}.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không gửi được thư thử.');
    } finally {
      setSending(false);
    }
  }

  if (loadError) return <ErrorNote message={loadError} />;
  if (!settings || !draft) return <Spinner label="Đang tải cấu hình thư điện tử..." />;

  const badge = SOURCE_BADGE[settings.source];
  const passwordSaved = settings.source === 'database' && settings.hasPassword;
  const canSave = Boolean(draft.host.trim() && draft.port.trim() && draft.from.trim());

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <section className="min-w-0 rounded-xl border border-slate-200 bg-white p-4 sm:p-5" aria-labelledby="mail-config-title">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <h2 id="mail-config-title" className="m-0 text-base font-bold text-slate-900">
            Máy chủ thư (SMTP)
          </h2>
          <Badge tone={badge.tone}>{badge.label}</Badge>
        </div>
        <form className="grid gap-4" onSubmit={save}>
          {settings.problem ? <WarningNote message={settings.problem} /> : null}
          {settings.encryptionReady ? null : <WarningNote message="Máy chủ chưa có khoá MAIL_SECRET_KEY: chưa lưu được mật khẩu SMTP." />}
          <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_7rem]">
            <Field label="Máy chủ">
              <input
                aria-label="Máy chủ"
                autoCapitalize="none"
                className={INPUT_CLASS}
                maxLength={253}
                onChange={(event) => change('host', event.target.value)}
                placeholder="smtp.gmail.com"
                required
                spellCheck={false}
                value={draft.host}
              />
            </Field>
            <Field label="Cổng">
              <input
                aria-label="Cổng"
                className={INPUT_CLASS}
                inputMode="numeric"
                maxLength={5}
                onChange={(event) => change('port', event.target.value.replace(/\D/g, ''))}
                required
                value={draft.port}
              />
            </Field>
          </div>
          <Field label="Bảo mật">
            <div>
              <SegmentedControl aria-label="Bảo mật" onChange={changeSecurity} options={SECURITY_OPTIONS} value={draft.security} />
            </div>
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Tài khoản">
              <input
                aria-label="Tài khoản"
                autoCapitalize="none"
                autoComplete="off"
                className={INPUT_CLASS}
                maxLength={255}
                onChange={(event) => change('user', event.target.value)}
                spellCheck={false}
                value={draft.user}
              />
            </Field>
            <Field label="Mật khẩu">
              <input
                aria-label="Mật khẩu"
                autoComplete="new-password"
                className={INPUT_CLASS}
                disabled={!settings.encryptionReady || !draft.user.trim()}
                maxLength={512}
                onChange={(event) => change('password', event.target.value)}
                placeholder={passwordSaved ? '••••••••' : ''}
                type="password"
                value={draft.password}
              />
            </Field>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Địa chỉ gửi">
              <input
                aria-label="Địa chỉ gửi"
                autoCapitalize="none"
                className={INPUT_CLASS}
                inputMode="email"
                maxLength={254}
                onChange={(event) => change('from', event.target.value)}
                placeholder="no-reply@congty.vn"
                required
                spellCheck={false}
                type="email"
                value={draft.from}
              />
            </Field>
            <Field label="Tên người gửi">
              <input
                aria-label="Tên người gửi"
                className={INPUT_CLASS}
                maxLength={120}
                onChange={(event) => change('fromName', event.target.value)}
                placeholder="SVN ERP"
                value={draft.fromName}
              />
            </Field>
          </div>
          <ErrorNote message={saveError} />
          <NoticeNote message={saveNotice} />
          <div>
            <PrimaryButton busy={saving} disabled={!canSave} type="submit">
              <Save />
              Lưu
            </PrimaryButton>
          </div>
        </form>
      </section>

      <section className="min-w-0 self-start rounded-xl border border-slate-200 bg-white p-4 sm:p-5" aria-labelledby="mail-test-title">
        <h2 id="mail-test-title" className="m-0 mb-4 text-base font-bold text-slate-900">
          Gửi thư thử
        </h2>
        <form className="grid gap-4" onSubmit={sendTest}>
          <Field label="Địa chỉ nhận">
            <input
              aria-label="Địa chỉ nhận"
              autoComplete="email"
              className={INPUT_CLASS}
              disabled={!settings.configured}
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
            <PrimaryButton busy={sending} disabled={!settings.configured || !to.trim()} type="submit">
              <Send />
              Gửi thư thử
            </PrimaryButton>
          </div>
        </form>
      </section>
    </div>
  );
}
