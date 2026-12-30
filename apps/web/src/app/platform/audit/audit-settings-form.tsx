'use client';

import {
  AUDIT_HOT_MIN_MONTHS,
  AUDIT_RETENTION_MAX_MONTHS,
  AUDIT_RETENTION_MIN_MONTHS,
  type AuditSettingsView,
  type TenantAuditSettingsView,
} from '@enterprise-platform/contracts-identity';
import { authFetch, SearchableSelect } from '@enterprise-platform/shared-ui';
import { Save } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { errorMessageOf } from '../limits/limits-api';
import { ErrorNote, Field, INPUT_CLASS, NoticeNote, PrimaryButton } from '../limits/limits-controls';

type Key = keyof AuditSettingsView;
const NUMBER_FIELDS: ReadonlyArray<{ key: Exclude<Key, 'newDeviceAlert'>; label: string; min: number; max: number }> = [
  { key: 'retentionMonths', label: 'Thời hạn lưu (tháng)', min: AUDIT_RETENTION_MIN_MONTHS, max: AUDIT_RETENTION_MAX_MONTHS },
  { key: 'hotMonths', label: 'Giữ trong CSDL (tháng)', min: AUDIT_HOT_MIN_MONTHS, max: AUDIT_RETENTION_MAX_MONTHS },
  { key: 'failedLoginThreshold', label: 'Đăng nhập sai (lần)', min: 3, max: 100 },
  { key: 'failedLoginWindowMinutes', label: 'Trong (phút)', min: 1, max: 1440 },
  { key: 'exportThresholdPerHour', label: 'Xuất dữ liệu (lần/giờ)', min: 1, max: 10000 },
];

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await authFetch(url, { ...init, cache: 'no-store', headers: init?.body ? { 'content-type': 'application/json' } : undefined }).catch(() => {
    throw new Error('Mất kết nối tới máy chủ. Kiểm tra mạng rồi thử lại.');
  });
  const payload: unknown = await response.json().catch(() => undefined);
  if (!response.ok) throw new Error(errorMessageOf(payload, 'Không lưu được.'));
  return payload as T;
}

/**
 * Cấu hình nhật ký hoạt động. `tenantId` vắng: mặc định toàn hệ thống. Có `tenantId`: ghi đè cho doanh nghiệp đó (ô trống = theo mặc định).
 * Thời hạn lưu không dưới 24 tháng (Luật An ninh mạng 2018, NĐ 53/2022, NĐ 147/2024).
 */
export function AuditSettingsForm({ tenantId }: { tenantId?: string }) {
  const endpoint = tenantId ? `/api/platform/v1/tenants/${encodeURIComponent(tenantId)}/audit-settings` : '/api/platform/v1/admin/audit/settings';
  const [values, setValues] = useState<Record<Key, string>>({ retentionMonths: '', hotMonths: '', failedLoginThreshold: '', failedLoginWindowMinutes: '', exportThresholdPerHour: '', newDeviceAlert: '' });
  const [defaults, setDefaults] = useState<AuditSettingsView>();
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [busy, setBusy] = useState(false);

  const apply = (view: AuditSettingsView | TenantAuditSettingsView) => {
    if (tenantId) {
      const tenant = view as TenantAuditSettingsView;
      setDefaults(tenant.defaults);
      setValues(Object.fromEntries(Object.entries(tenant.override).map(([k, v]) => [k, v === null ? '' : String(v)])) as Record<Key, string>);
    } else {
      const plain = view as AuditSettingsView;
      setValues(Object.fromEntries(Object.entries(plain).map(([k, v]) => [k, String(v)])) as Record<Key, string>);
    }
  };

  useEffect(() => {
    void call<AuditSettingsView | TenantAuditSettingsView>(endpoint).then(apply).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Không tải được cấu hình.'));
  }, [endpoint]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      const body: Record<string, number | boolean | null> = {};
      for (const field of NUMBER_FIELDS) {
        const raw = values[field.key].trim();
        if (raw === '') {
          if (tenantId) body[field.key] = null;
          continue;
        }
        body[field.key] = Number(raw);
      }
      const device = values.newDeviceAlert;
      body['newDeviceAlert'] = device === '' ? (tenantId ? null : true) : device === 'true';
      apply(await call<AuditSettingsView | TenantAuditSettingsView>(endpoint, { method: 'PUT', body: JSON.stringify(body) }));
      setNotice('Đã lưu.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không lưu được.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="flex flex-wrap items-end gap-3" onSubmit={(e) => void submit(e)}>
      {NUMBER_FIELDS.map((field) => (
        <Field key={field.key} label={field.label} className="w-40">
          <input
            aria-label={field.label}
            className={INPUT_CLASS}
            inputMode="numeric"
            type="number"
            min={field.min}
            max={field.max}
            placeholder={tenantId && defaults ? `Mặc định ${defaults[field.key]}` : ''}
            value={values[field.key]}
            onChange={(e) => setValues((current) => ({ ...current, [field.key]: e.target.value }))}
          />
        </Field>
      ))}
      <Field label="Cảnh báo thiết bị mới" className="w-44">
        <SearchableSelect
          options={[
            ...(tenantId ? [{ value: '', label: defaults ? `Mặc định (${defaults.newDeviceAlert ? 'bật' : 'tắt'})` : 'Mặc định' }] : []),
            { value: 'true', label: 'Bật' },
            { value: 'false', label: 'Tắt' },
          ]}
          value={values.newDeviceAlert}
          onChange={(value) => setValues((current) => ({ ...current, newDeviceAlert: value }))}
          searchInDropdown
          hideDropdownSearch
          height={36}
          placeholder="Mặc định"
        />
      </Field>
      <PrimaryButton busy={busy} type="submit">
        <Save />
        Lưu
      </PrimaryButton>
      <div className="basis-full">
        <ErrorNote message={error} />
        <NoticeNote message={notice} />
      </div>
    </form>
  );
}
