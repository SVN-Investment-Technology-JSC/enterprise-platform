'use client';

import { CONNECT_PERSONAL_SETTING_RANGES, type ConnectPersonalSpaceAdmin, type ConnectPersonalSpaceSettings } from '@enterprise-platform/contracts-connect';
import { authFetch } from '@enterprise-platform/shared-ui';
import { Save } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { errorMessageOf } from '../limits/limits-api';
import { ErrorNote, Field, INPUT_CLASS, NoticeNote, PrimaryButton, Spinner } from '../limits/limits-controls';

const URL_ = '/api/platform/v1/connect-admin/personal-space';

async function call<T>(init: RequestInit | undefined, fallback: string): Promise<T> {
  let response: Response;
  try {
    response = await authFetch(URL_, { ...init, cache: 'no-store', headers: init?.body ? { 'content-type': 'application/json' } : undefined });
  } catch {
    throw new Error('Mất kết nối tới máy chủ. Kiểm tra mạng rồi thử lại.');
  }
  const payload: unknown = await response.json().catch(() => undefined);
  if (!response.ok) throw new Error(errorMessageOf(payload, fallback));
  return payload as T;
}

type NumberKey = keyof typeof CONNECT_PERSONAL_SETTING_RANGES;
const FIELDS: ReadonlyArray<{ key: NumberKey; label: string; hint: string }> = [
  { key: 'relayTtlDays', label: 'Giữ tệp "chỉ lưu điện thoại" tối đa (ngày)', hint: 'Tệp/ảnh trong chat cá nhân bị xoá khỏi máy chủ khi mọi người nhận đã tải, hoặc quá số ngày này.' },
  { key: 'relayFileMaxMb', label: 'Dung lượng mỗi tệp trong chat cá nhân (MB)', hint: 'Áp cho tệp gửi trong nhóm và chat bạn bè.' },
  { key: 'diaryMaxImages', label: 'Số ảnh tối đa mỗi bài nhật ký', hint: '0 = nhật ký chỉ có chữ.' },
  { key: 'diaryImageMaxMb', label: 'Dung lượng mỗi ảnh nhật ký (MB)', hint: '' },
  { key: 'friendLimit', label: 'Số bạn bè tối đa mỗi người', hint: '' },
  { key: 'groupMaxMembers', label: 'Thành viên tối đa mỗi nhóm cá nhân', hint: '' },
  { key: 'callMax', label: 'Số người tối đa một cuộc gọi cá nhân', hint: 'Gọi khách ↔ khách trong nhóm cá nhân (chat bạn bè chỉ 2 người).' },
  { key: 'inviteDefaultHours', label: 'Hạn mặc định của link mời (giờ)', hint: 'Link kết bạn và link vào nhóm cá nhân.' },
  { key: 'inviteDefaultUses', label: 'Số lượt mặc định của link mời', hint: '' },
];

/**
 * Super admin › SVN Connect › "Vùng Cá nhân của khách" (phần W7): bật/tắt, hạn giữ tệp "chỉ lưu điện thoại", giới hạn bạn bè / nhóm / ảnh nhật ký, hạn và lượt của link
 * mời. Dữ liệu cá nhân nằm ở tenant hệ thống riêng (không công ty nào, không nhân viên ERP nào xem được); trang này chỉ hiện số tài khoản đã bật, không lộ ai.
 */
export function ConnectPersonalSpace() {
  const [data, setData] = useState<ConnectPersonalSpaceAdmin>();
  const [draft, setDraft] = useState<ConnectPersonalSpaceSettings>();
  const [loadError, setLoadError] = useState<string>();
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try {
      const value = await call<ConnectPersonalSpaceAdmin>(undefined, 'Không tải được cấu hình vùng Cá nhân.');
      setData(value);
      setDraft(value.settings);
    } catch (cause) {
      setLoadError(cause instanceof Error ? cause.message : 'Không tải được cấu hình vùng Cá nhân.');
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!draft) return;
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      const value = await call<ConnectPersonalSpaceAdmin>({ method: 'PUT', body: JSON.stringify(draft) }, 'Không lưu được cấu hình vùng Cá nhân.');
      setData(value);
      setDraft(value.settings);
      setNotice('Đã lưu cấu hình vùng Cá nhân.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không lưu được cấu hình vùng Cá nhân.');
    } finally {
      setBusy(false);
    }
  };
  if (loadError) return <ErrorNote message={loadError} />;
  if (!data || !draft) return <Spinner label="Đang tải vùng Cá nhân..." />;
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-5" aria-labelledby="connect-personal-title">
      <h2 id="connect-personal-title" className="m-0 mb-1 text-base font-bold text-slate-900">Vùng Cá nhân của khách</h2>
      <p className="m-0 mb-3 text-sm text-slate-500">
        {data.provisioned ? `Đã dựng · ${data.accounts} tài khoản đã bật Cá nhân.` : 'Chưa dựng tenant hệ thống của vùng Cá nhân (chạy script dựng một lần khi deploy).'} Bạn bè, nhóm cá nhân, sự kiện, nhật ký và tệp
        của khách nằm NGOÀI mọi công ty: không nhân viên ERP nào xem được.
      </p>
      <form className="grid gap-3 sm:grid-cols-2" onSubmit={(event) => void save(event)}>
        <label className="flex items-center gap-2 text-sm sm:col-span-2">
          <input type="checkbox" checked={draft.enabled} onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })} /> Mở vùng Cá nhân cho khách
        </label>
        <label className="flex items-center gap-2 text-sm sm:col-span-2">
          <input type="checkbox" checked={draft.callsEnabled} onChange={(e) => setDraft({ ...draft, callsEnabled: e.target.checked })} /> Cho gọi thoại/video trong vùng Cá nhân (khách ↔ khách)
        </label>
        {FIELDS.map((field) => {
          const [min, max] = CONNECT_PERSONAL_SETTING_RANGES[field.key];
          return (
            <Field key={field.key} label={field.label} hint={field.hint ? `${field.hint} (${min}–${max})` : `${min}–${max}`}>
              <input aria-label={field.label} className={INPUT_CLASS} type="number" min={min} max={max} value={draft[field.key]} onChange={(e) => setDraft({ ...draft, [field.key]: Number(e.target.value) })} />
            </Field>
          );
        })}
        <div className="sm:col-span-2">
          <ErrorNote message={error} />
          <NoticeNote message={notice} />
          <PrimaryButton busy={busy} type="submit">
            <Save />
            Lưu cấu hình
          </PrimaryButton>
        </div>
      </form>
    </section>
  );
}
