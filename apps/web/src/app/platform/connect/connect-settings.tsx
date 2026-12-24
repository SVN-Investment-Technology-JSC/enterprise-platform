'use client';

import type { ConnectAdminOverview, OtpSettings, SaveZaloOaBody, SendTestOtpResponse, ZaloOaStatus } from '@enterprise-platform/contracts-connect';
import { authFetch } from '@enterprise-platform/shared-ui';
import { HelpCircle, RefreshCw, Save, Send } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Badge, ErrorNote, Field, INPUT_CLASS, NoticeNote, PrimaryButton, Spinner } from '../limits/limits-controls';
import { errorMessageOf } from '../limits/limits-api';

const ROOT = '/api/platform/v1/connect-admin';

async function call<T>(url: string, init: RequestInit | undefined, fallback: string): Promise<T> {
  let response: Response;
  try {
    response = await authFetch(url, { ...init, cache: 'no-store', headers: init?.body ? { 'content-type': 'application/json' } : undefined });
  } catch {
    throw new Error('Mất kết nối tới máy chủ. Kiểm tra mạng rồi thử lại.');
  }
  const payload: unknown = await response.json().catch(() => undefined);
  if (!response.ok) throw new Error(errorMessageOf(payload, fallback));
  return payload as T;
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[11rem_minmax(0,1fr)] gap-3 border-b border-slate-100 py-2.5 text-sm last:border-b-0">
      <dt className="font-medium text-slate-500">{label}</dt>
      <dd className="m-0 min-w-0 break-words text-slate-900">{children}</dd>
    </div>
  );
}

/** Dấu "?" gọn: lời giải thích nằm trong tooltip thay vì đoạn chữ trên màn hình. */
function Hint({ text }: { text: string }) {
  return <span aria-label={text} className="inline-flex align-middle text-slate-400" role="img" title={text}><HelpCircle size={13} /></span>;
}

const time = (value: string | null) => (value ? new Date(value).toLocaleString('vi-VN') : 'Chưa có');

interface OaForm {
  appId: string;
  oaId: string;
  otpTemplateId: string;
  otpParamName: string;
  notifyTemplateId: string;
  notifyParamName: string;
  inviteTemplateId: string;
  inviteNameParam: string;
  inviteLinkParam: string;
  appSecret: string;
  refreshToken: string;
}

const toForm = (status: ZaloOaStatus): OaForm => ({ appId: status.appId, oaId: status.oaId, otpTemplateId: status.otpTemplateId, otpParamName: status.otpParamName, notifyTemplateId: status.notifyTemplateId, notifyParamName: status.notifyParamName, inviteTemplateId: status.inviteTemplateId, inviteNameParam: status.inviteNameParam, inviteLinkParam: status.inviteLinkParam, appSecret: '', refreshToken: '' });

const NUMBER_FIELDS: ReadonlyArray<{ key: keyof OtpSettings; label: string; min: number; max: number }> = [
  { key: 'otpTtlSeconds', label: 'Hạn mã OTP (giây)', min: 60, max: 1800 },
  { key: 'otpMaxAttempts', label: 'Số lần nhập mã tối đa', min: 1, max: 20 },
  { key: 'otpResendSeconds', label: 'Giãn cách gửi lại (giây)', min: 10, max: 900 },
  { key: 'lockSeconds', label: 'Khoá tạm khi sai nhiều (giây)', min: 60, max: 86400 },
  { key: 'perPhoneHour', label: 'Mã tối đa mỗi số điện thoại mỗi giờ', min: 1, max: 100 },
  { key: 'perIpHour', label: 'Mã tối đa mỗi IP mỗi giờ', min: 1, max: 1000 },
  { key: 'guestSessionDays', label: 'Khách vãng lai: số ngày nhớ phiên', min: 1, max: 365 },
  { key: 'guestFileMaxMb', label: 'Khách vãng lai: tệp tối đa (MB)', min: 1, max: 100 },
  { key: 'guestStartPerIpHour', label: 'Khách vãng lai: lần "Bắt đầu" mỗi IP mỗi giờ', min: 1, max: 1000 },
];

/**
 * Trang Super admin "ERP Connect": cấu hình Zalo OA CHUNG của hệ thống (App ID, OA ID, mẫu OTP, App Secret và refresh token ở dạng GHI-CHỈ: không bao giờ hiện lại),
 * trạng thái token, làm mới thủ công, gửi thử, công tắc kênh Zalo và các thông số OTP/khách vãng lai. Hạn mức OTP, số khách, dung lượng và bật tính năng Connect
 * theo từng công ty đặt ở trang Hạn mức của công ty (danh mục hạn mức chung).
 */
export function ConnectSettings() {
  const [overview, setOverview] = useState<ConnectAdminOverview>();
  const [loadError, setLoadError] = useState<string>();
  const [form, setForm] = useState<OaForm>();
  const [settings, setSettings] = useState<OtpSettings>();
  const [phone, setPhone] = useState('');
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();

  const load = useCallback(async () => {
    setLoadError(undefined);
    try {
      const value = await call<ConnectAdminOverview>(ROOT, undefined, 'Không tải được cấu hình ERP Connect.');
      setOverview(value);
      setForm(toForm(value.zalo));
      setSettings(value.settings);
    } catch (cause) {
      setLoadError(cause instanceof Error ? cause.message : 'Không tải được cấu hình ERP Connect.');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function run<T>(label: string, action: () => Promise<T>, done: (value: T) => string): Promise<void> {
    setBusy(label);
    setError(undefined);
    setNotice(undefined);
    try {
      setNotice(done(await action()));
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Thao tác không thành công.');
    } finally {
      setBusy(undefined);
    }
  }

  const saveOa = (event: FormEvent) => {
    event.preventDefault();
    if (!form) return;
    const body: SaveZaloOaBody = {
      appId: form.appId, oaId: form.oaId, otpTemplateId: form.otpTemplateId, otpParamName: form.otpParamName, notifyTemplateId: form.notifyTemplateId, notifyParamName: form.notifyParamName, inviteTemplateId: form.inviteTemplateId, inviteNameParam: form.inviteNameParam, inviteLinkParam: form.inviteLinkParam,
      ...(form.appSecret ? { appSecret: form.appSecret } : {}), ...(form.refreshToken ? { refreshToken: form.refreshToken } : {}),
    };
    void run('save', () => call(`${ROOT}/zalo`, { method: 'PUT', body: JSON.stringify(body) }, 'Không lưu được cấu hình Zalo OA.'), () => 'Đã lưu cấu hình Zalo OA. Ô bí mật đã được xoá khỏi màn hình.');
  };

  const saveSettings = (event: FormEvent) => {
    event.preventDefault();
    void run('settings', () => call(`${ROOT}/settings`, { method: 'PUT', body: JSON.stringify(settings) }, 'Không lưu được thiết lập.'), () => 'Đã lưu thiết lập OTP và khách vãng lai.');
  };

  if (loadError) return <ErrorNote message={loadError} />;
  if (!overview || !form || !settings) return <Spinner label="Đang tải cấu hình ERP Connect..." />;
  const zalo = overview.zalo;
  const set = (patch: Partial<OaForm>) => setForm({ ...form, ...patch });

  return (
    <div className="grid gap-6 xl:grid-cols-2">
      <section className="rounded-xl border border-slate-200 bg-white p-5" aria-labelledby="connect-status-title">
        <h2 id="connect-status-title" className="m-0 mb-3 text-base font-bold text-slate-900">Trạng thái Zalo OA</h2>
        <dl className="m-0">
          <Row label="Cấu hình">{zalo.configured ? <Badge tone="emerald">Đã đủ thông tin</Badge> : <Badge tone="amber">Chưa cấu hình</Badge>}</Row>
          <Row label="Khoá mã hoá">{zalo.encryptionReady ? <Badge tone="emerald">Đã đặt CONNECT_SECRET_KEY</Badge> : <Badge tone="amber">Chưa đặt CONNECT_SECRET_KEY trên api</Badge>}</Row>
          <Row label="Access token">{zalo.accessTokenValid ? <Badge tone="emerald">Còn hạn đến {time(zalo.accessTokenExpiresAt)}</Badge> : <Badge tone="slate">Chưa có hoặc hết hạn</Badge>}</Row>
          <Row label="Làm mới gần nhất">{time(zalo.lastRefreshedAt)}</Row>
          <Row label="Kênh đang dùng">{overview.activeChannel === 'zalo' ? 'Zalo (OTP qua tin ZNS)' : 'Chưa bật: khách vào bằng link/QR, ẩn xác minh số điện thoại'}</Row>
          <Row label="Mã đã gửi">Hôm nay {overview.otpSentToday}, tháng này {overview.otpSentMonth}</Row>
          {zalo.lastError ? (
            <Row label="Lỗi gần nhất">
              <span className="text-red-700">{zalo.lastError}</span> ({time(zalo.lastErrorAt)}, liên tiếp {zalo.consecutiveFailures} lần)
            </Row>
          ) : null}
        </dl>
        <div className="mt-4 flex flex-wrap gap-2">
          <PrimaryButton busy={busy === 'refresh'} disabled={!zalo.configured} type="button" onClick={() => void run('refresh', () => call(`${ROOT}/zalo/refresh`, { method: 'POST' }, 'Không làm mới được token.'), () => 'Đã làm mới token Zalo OA.')}>
            <RefreshCw />
            Làm mới token ngay
          </PrimaryButton>
        </div>
        <form
          className="mt-5 grid gap-3 border-t border-slate-100 pt-4"
          onSubmit={(event) => {
            event.preventDefault();
            void run('test', () => call<SendTestOtpResponse>(`${ROOT}/zalo/test`, { method: 'POST', body: JSON.stringify({ phone }) }, 'Không gửi thử được.'), (value) => value.message);
          }}
        >
          <Field label="Gửi thử tới số điện thoại">
            <input aria-label="Số điện thoại gửi thử" className={INPUT_CLASS} inputMode="tel" maxLength={20} onChange={(e) => setPhone(e.target.value)} placeholder="0901 234 567" type="tel" value={phone} />
          </Field>
          <div>
            <PrimaryButton busy={busy === 'test'} disabled={!zalo.configured || !phone.trim()} type="submit">
              <Send />
              Gửi thử
            </PrimaryButton>
          </div>
        </form>
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-5" aria-labelledby="connect-oa-title">
        <h2 id="connect-oa-title" className="m-0 mb-3 text-base font-bold text-slate-900">Thông tin Zalo OA chung của SVN</h2>
        <form className="grid gap-3" onSubmit={saveOa} autoComplete="off">
          <Field label="App ID"><input aria-label="App ID" className={INPUT_CLASS} maxLength={64} onChange={(e) => set({ appId: e.target.value })} value={form.appId} /></Field>
          <Field label="OA ID"><input aria-label="OA ID" className={INPUT_CLASS} maxLength={64} onChange={(e) => set({ oaId: e.target.value })} value={form.oaId} /></Field>
          <Field label="ID mẫu OTP (ZNS)"><input aria-label="ID mẫu OTP" className={INPUT_CLASS} maxLength={64} onChange={(e) => set({ otpTemplateId: e.target.value })} value={form.otpTemplateId} /></Field>
          <Field label="Tên tham số mã trong mẫu"><input aria-label="Tên tham số mã" className={INPUT_CLASS} maxLength={40} onChange={(e) => set({ otpParamName: e.target.value })} value={form.otpParamName} /></Field>
          <Field label={<>Mẫu "Có tin nhắn mới" <Hint text="Mẫu ZNS báo khách có tin mới (không kèm nội dung). Trống = không gửi." /></>}><input aria-label="ID mẫu tin mới" className={INPUT_CLASS} maxLength={64} onChange={(e) => set({ notifyTemplateId: e.target.value })} value={form.notifyTemplateId} /></Field>
          <Field label="Tham số tên doanh nghiệp"><input aria-label="Tham số tên doanh nghiệp" className={INPUT_CLASS} maxLength={40} onChange={(e) => set({ notifyParamName: e.target.value })} value={form.notifyParamName} /></Field>
          <Field label={<>Mẫu lời mời <Hint text="Mẫu ZNS gửi link mời vào chat tới số điện thoại của khách. Trống = ẩn nút Gửi qua Zalo." /></>}><input aria-label="ID mẫu lời mời" className={INPUT_CLASS} maxLength={64} onChange={(e) => set({ inviteTemplateId: e.target.value })} value={form.inviteTemplateId} /></Field>
          <Field label="Tham số tên khách"><input aria-label="Tham số tên khách" className={INPUT_CLASS} maxLength={40} onChange={(e) => set({ inviteNameParam: e.target.value })} value={form.inviteNameParam} /></Field>
          <Field label="Tham số link"><input aria-label="Tham số link" className={INPUT_CLASS} maxLength={40} onChange={(e) => set({ inviteLinkParam: e.target.value })} value={form.inviteLinkParam} /></Field>
          <Field label={zalo.hasAppSecret ? 'App Secret (đã lưu, để trống để giữ nguyên)' : 'App Secret'}>
            <input aria-label="App Secret" autoComplete="new-password" className={INPUT_CLASS} maxLength={256} onChange={(e) => set({ appSecret: e.target.value })} placeholder={zalo.hasAppSecret ? '••••••••' : ''} type="password" value={form.appSecret} />
          </Field>
          <Field label={zalo.hasRefreshToken ? 'Refresh token (đã lưu, nhập token mới để thay)' : 'Refresh token'}>
            <input aria-label="Refresh token" autoComplete="new-password" className={INPUT_CLASS} maxLength={2048} onChange={(e) => set({ refreshToken: e.target.value })} placeholder={zalo.hasRefreshToken ? '••••••••' : ''} type="password" value={form.refreshToken} />
          </Field>
          <p className="m-0 text-xs text-slate-500">Bí mật chỉ ghi, không hiện lại.</p>
          <ErrorNote message={error} />
          <NoticeNote message={notice} />
          <div>
            <PrimaryButton busy={busy === 'save'} type="submit">
              <Save />
              Lưu cấu hình OA
            </PrimaryButton>
          </div>
        </form>
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-5 xl:col-span-2" aria-labelledby="connect-settings-title">
        <h2 id="connect-settings-title" className="m-0 mb-3 text-base font-bold text-slate-900">Kênh xác minh và thông số</h2>
        <form className="grid gap-4" onSubmit={saveSettings}>
          <label className="flex items-center gap-2 text-sm text-slate-900">
            <input checked={settings.zaloEnabled} className="h-4 w-4" onChange={(e) => setSettings({ ...settings, zaloEnabled: e.target.checked })} type="checkbox" />
            Xác minh số điện thoại bằng OTP Zalo <Hint text="Chỉ chạy khi Zalo OA đã cấu hình đủ. Tắt thì khách vẫn vào bằng link/QR." />
          </label>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {NUMBER_FIELDS.map((field) => (
              <Field key={field.key} label={field.label}>
                <input
                  aria-label={field.label}
                  className={INPUT_CLASS}
                  inputMode="numeric"
                  max={field.max}
                  min={field.min}
                  onChange={(e) => setSettings({ ...settings, [field.key]: Number(e.target.value) })}
                  type="number"
                  value={settings[field.key] as number}
                />
              </Field>
            ))}
          </div>
          <div>
            <PrimaryButton busy={busy === 'settings'} type="submit">
              <Save />
              Lưu thiết lập
            </PrimaryButton>
          </div>
        </form>
      </section>
    </div>
  );
}
