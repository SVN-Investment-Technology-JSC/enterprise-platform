'use client';

import {
  AMIS_DEFAULT_BASE_URL,
  PLATFORM_AMIS_ENDPOINT,
  isPlatformAmisSettings,
  type PlatformAmisSettings,
  type SavePlatformAmisRequest,
} from '@enterprise-platform/contracts-identity';
import { authFetch } from '@enterprise-platform/shared-ui';
import { Save } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Badge, ErrorNote, Field, INPUT_CLASS, NoticeNote, PrimaryButton, Spinner } from '../limits/limits-controls';
import { errorMessageOf } from '../limits/limits-api';

async function call<T>(init: RequestInit | undefined, fallback: string): Promise<T> {
  let response: Response;
  try {
    response = await authFetch(PLATFORM_AMIS_ENDPOINT, {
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

/**
 * Ứng dụng đối tác MISA dùng chung cho "Kết nối AMIS Kế toán" (chỉ web). Client ID chỉ ghi: nhập để đặt hoặc đổi, không hiện lại.
 * Bật cho từng công ty ở tính năng "Kết nối AMIS Kế toán" (Khách hàng và Gói dịch vụ); mã kết nối do từng công ty tự dán trong Kho.
 */
export function AmisSettings() {
  const [settings, setSettings] = useState<PlatformAmisSettings>();
  const [loadError, setLoadError] = useState<string>();
  const [clientId, setClientId] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();

  const apply = useCallback((value: PlatformAmisSettings) => {
    setSettings(value);
    setClientId('');
    setBaseUrl(value.baseUrl);
  }, []);

  useEffect(() => {
    call<unknown>(undefined, 'Không tải được cấu hình AMIS.')
      .then((value) => {
        if (!isPlatformAmisSettings(value)) throw new Error('Máy chủ trả dữ liệu không đúng định dạng (cấu hình AMIS).');
        apply(value);
      })
      .catch((cause) => setLoadError(cause instanceof Error ? cause.message : 'Không tải được cấu hình AMIS.'));
  }, [apply]);

  async function submit(body: SavePlatformAmisRequest, done: string) {
    setSaving(true);
    setError(undefined);
    setNotice(undefined);
    try {
      apply(await call<PlatformAmisSettings>({ method: 'PUT', body: JSON.stringify(body) }, 'Không lưu được cấu hình.'));
      setNotice(done);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không lưu được cấu hình.');
    } finally {
      setSaving(false);
    }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void submit(
      {
        baseUrl: baseUrl.trim() || AMIS_DEFAULT_BASE_URL,
        // Vắng = giữ nguyên Client ID đang có.
        ...(clientId.trim() ? { clientId: clientId.trim() } : {}),
      },
      'Đã lưu cấu hình AMIS.',
    );
  }

  if (loadError) return <ErrorNote message={loadError} />;
  if (!settings) return <Spinner label="Đang tải cấu hình AMIS..." />;

  return (
    <form className="grid max-w-3xl gap-5 rounded-xl border border-slate-200 bg-white p-5" onSubmit={save} aria-label="Cấu hình AMIS Kế toán">
      <div className="flex flex-wrap items-center gap-2">
        {settings.configured ? <Badge tone="emerald">Đã cấu hình</Badge> : <Badge tone="amber">Chưa cấu hình</Badge>}
        {settings.encryptionAvailable ? <Badge tone="slate">Có khoá mã hoá</Badge> : <Badge tone="red">Thiếu AMIS_SECRET_KEY</Badge>}
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Client ID" hint={settings.clientIdSet ? `Đã đặt (…${settings.clientIdHint ?? ''}). Nhập giá trị mới để đổi.` : 'Chỉ ghi, không hiện lại.'}>
          <div className="flex gap-2">
            <input
              aria-label="Client ID"
              autoComplete="new-password"
              className={INPUT_CLASS}
              maxLength={128}
              onChange={(event) => setClientId(event.target.value)}
              placeholder={settings.clientIdSet ? '••••••••' : ''}
              type="password"
              value={clientId}
            />
            {settings.clientIdSet ? (
              <button
                className="shrink-0 rounded-lg border border-slate-300 px-3 text-sm text-slate-700 hover:bg-slate-50"
                disabled={saving}
                onClick={() => void submit({ clientId: '' }, 'Đã xoá Client ID.')}
                type="button"
              >
                Xoá
              </button>
            ) : null}
          </div>
        </Field>
        <Field label="Địa chỉ API">
          <input aria-label="Địa chỉ API" autoComplete="off" className={INPUT_CLASS} maxLength={255} onChange={(event) => setBaseUrl(event.target.value)} value={baseUrl} />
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
