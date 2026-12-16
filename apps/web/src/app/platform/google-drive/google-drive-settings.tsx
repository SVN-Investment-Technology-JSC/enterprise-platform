'use client';

import {
  PLATFORM_GOOGLE_DRIVE_ENDPOINT,
  isPlatformGoogleDriveSettings,
  type PlatformGoogleDriveMode,
  type PlatformGoogleDriveSettings,
  type SavePlatformGoogleDriveRequest,
} from '@enterprise-platform/contracts-identity';
import { authFetch } from '@enterprise-platform/shared-ui';
import { CircleHelp, Save } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Badge, ErrorNote, Field, INPUT_CLASS, NoticeNote, PrimaryButton, SegmentedControl, Spinner } from '../limits/limits-controls';
import { errorMessageOf } from '../limits/limits-api';

async function call<T>(init: RequestInit | undefined, fallback: string): Promise<T> {
  let response: Response;
  try {
    response = await authFetch(PLATFORM_GOOGLE_DRIVE_ENDPOINT, {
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

const MODES: readonly { value: PlatformGoogleDriveMode; label: string }[] = [
  { value: 'picker', label: 'Chọn tệp (Picker)' },
  { value: 'browse', label: 'Duyệt đầy đủ' },
];

/** Địa chỉ gọi lại mặc định theo tên miền đang mở trang; Super admin sửa được. */
export function defaultRedirectUri(origin: string): string {
  return `${origin.replace(/\/+$/, '')}/api/shared/v1/google-drive/callback`;
}

function Help({ text }: { text: string }) {
  return (
    <span className="inline-flex cursor-help text-slate-400" title={text} role="img" aria-label={text}>
      <CircleHelp size={14} />
    </span>
  );
}

/**
 * Ứng dụng Google dùng chung cho "Google Drive cá nhân" (chỉ web): client OAuth, khoá Picker, chế độ truy cập. Mã bí mật chỉ ghi: nhập
 * để đặt hoặc đổi, không bao giờ hiện lại. Bật cho từng công ty ở tính năng "Google Drive cá nhân" (Khách hàng và Gói dịch vụ).
 */
export function GoogleDriveSettings() {
  const [settings, setSettings] = useState<PlatformGoogleDriveSettings>();
  const [loadError, setLoadError] = useState<string>();
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [pickerApiKey, setPickerApiKey] = useState('');
  const [pickerAppId, setPickerAppId] = useState('');
  const [mode, setMode] = useState<PlatformGoogleDriveMode>('picker');
  const [mobileReturnUrl, setMobileReturnUrl] = useState('');
  const [redirectUri, setRedirectUri] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();

  const apply = useCallback((value: PlatformGoogleDriveSettings) => {
    setSettings(value);
    setClientId(value.clientId ?? '');
    setClientSecret('');
    setPickerApiKey(value.pickerApiKey ?? '');
    setPickerAppId(value.pickerAppId ?? '');
    setMode(value.mode);
    setMobileReturnUrl(value.mobileReturnUrl ?? '');
    setRedirectUri(value.redirectUri ?? defaultRedirectUri(window.location.origin));
  }, []);

  useEffect(() => {
    call<unknown>(undefined, 'Không tải được cấu hình Google Drive.')
      .then((value) => {
        if (!isPlatformGoogleDriveSettings(value)) throw new Error('Máy chủ trả dữ liệu không đúng định dạng (cấu hình Google Drive).');
        apply(value);
      })
      .catch((cause) => setLoadError(cause instanceof Error ? cause.message : 'Không tải được cấu hình Google Drive.'));
  }, [apply]);

  const scopes = useMemo(
    () => (mode === 'browse' ? 'drive.file và drive.readonly (restricted, cần Google xác minh)' : 'drive.file (không cần xác minh nặng)'),
    [mode],
  );

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError(undefined);
    setNotice(undefined);
    const body: SavePlatformGoogleDriveRequest = {
      clientId: clientId.trim() || null,
      pickerApiKey: pickerApiKey.trim() || null,
      pickerAppId: pickerAppId.trim() || null,
      mode,
      mobileReturnUrl: mobileReturnUrl.trim() || null,
      redirectUri: redirectUri.trim() || null,
      // Vắng = giữ nguyên mã bí mật đang có.
      ...(clientSecret.trim() ? { clientSecret: clientSecret.trim() } : {}),
    };
    try {
      const value = await call<PlatformGoogleDriveSettings>({ method: 'PUT', body: JSON.stringify(body) }, 'Không lưu được cấu hình.');
      apply(value);
      setNotice('Đã lưu cấu hình Google Drive.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không lưu được cấu hình.');
    } finally {
      setSaving(false);
    }
  }

  async function clearSecret() {
    setSaving(true);
    setError(undefined);
    try {
      apply(await call<PlatformGoogleDriveSettings>({ method: 'PUT', body: JSON.stringify({ clientSecret: '' }) }, 'Không xoá được mã bí mật.'));
      setNotice('Đã xoá mã bí mật.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không xoá được mã bí mật.');
    } finally {
      setSaving(false);
    }
  }

  if (loadError) return <ErrorNote message={loadError} />;
  if (!settings) return <Spinner label="Đang tải cấu hình Google Drive..." />;

  return (
    <form className="grid max-w-3xl gap-5 rounded-xl border border-slate-200 bg-white p-5" onSubmit={save} aria-label="Cấu hình Google Drive">
      <div className="flex flex-wrap items-center gap-2">
        {settings.configured ? <Badge tone="emerald">Đã cấu hình</Badge> : <Badge tone="amber">Chưa cấu hình</Badge>}
        {settings.encryptionAvailable ? <Badge tone="slate">Có khoá mã hoá</Badge> : <Badge tone="red">Thiếu GOOGLE_DRIVE_SECRET_KEY</Badge>}
        <Help text="Công ty chỉ thấy tính năng khi ứng dụng Google đã cấu hình đủ VÀ tính năng “Google Drive cá nhân” được bật cho công ty đó (Khách hàng, hoặc theo Gói dịch vụ). Mặc định tắt." />
      </div>

      <Field label="Chế độ truy cập">
        <div className="flex flex-wrap items-center gap-2">
          <SegmentedControl aria-label="Chế độ truy cập" options={MODES} value={mode} onChange={setMode} />
          <Help text="Chọn tệp: người dùng chọn từng tệp bằng Google Picker (scope drive.file), dùng ngay. Duyệt đầy đủ: xem Của tôi, Được chia sẻ, Gần đây ngay trong ERP (scope drive.readonly), chỉ bật khi ứng dụng Google đã được xác minh." />
        </div>
        <span className="text-xs text-slate-500">Phạm vi Google: {scopes}</span>
      </Field>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Client ID">
          <input aria-label="Client ID" autoComplete="off" className={INPUT_CLASS} maxLength={255} onChange={(event) => setClientId(event.target.value)} value={clientId} />
        </Field>
        <Field label="Client secret" hint={settings.clientSecretSet ? 'Đã đặt. Nhập giá trị mới để đổi.' : 'Chỉ ghi, không hiện lại.'}>
          <div className="flex gap-2">
            <input
              aria-label="Client secret"
              autoComplete="new-password"
              className={INPUT_CLASS}
              maxLength={512}
              onChange={(event) => setClientSecret(event.target.value)}
              placeholder={settings.clientSecretSet ? '••••••••' : ''}
              type="password"
              value={clientSecret}
            />
            {settings.clientSecretSet ? (
              <button className="shrink-0 rounded-lg border border-slate-300 px-3 text-sm text-slate-700 hover:bg-slate-50" onClick={() => void clearSecret()} type="button" disabled={saving}>
                Xoá
              </button>
            ) : null}
          </div>
        </Field>
        <Field label="Địa chỉ chuyển hướng (Redirect URI)" className="sm:col-span-2">
          <div className="flex items-center gap-2">
            <input aria-label="Redirect URI" className={INPUT_CLASS} maxLength={500} onChange={(event) => setRedirectUri(event.target.value)} value={redirectUri} />
            <Help text="Khai đúng địa chỉ này trong Google Cloud, mục Authorized redirect URIs của OAuth client loại Web." />
          </div>
        </Field>
        <Field label="Khoá trình duyệt (Picker)">
          <input aria-label="Khoá trình duyệt" autoComplete="off" className={INPUT_CLASS} maxLength={255} onChange={(event) => setPickerApiKey(event.target.value)} value={pickerApiKey} />
        </Field>
        <Field label="Mã dự án (App ID)">
          <input aria-label="Mã dự án" autoComplete="off" className={INPUT_CLASS} maxLength={64} onChange={(event) => setPickerAppId(event.target.value)} value={pickerAppId} />
        </Field>
        <Field label="Quay về ứng dụng di động" className="sm:col-span-2">
          <div className="flex items-center gap-2">
            <input aria-label="Quay về ứng dụng di động" className={INPUT_CLASS} maxLength={500} onChange={(event) => setMobileReturnUrl(event.target.value)} placeholder="svnerp://google-drive" value={mobileReturnUrl} />
            <Help text="Deep link ứng dụng mở sau khi kết nối Google xong trên di động. Để trống thì quay về trang web." />
          </div>
        </Field>
      </div>

      <ErrorNote message={error} />
      <NoticeNote message={notice} />
      <div>
        <PrimaryButton busy={saving} type="submit">
          <Save />
          Lưu cấu hình
        </PrimaryButton>
      </div>
    </form>
  );
}
