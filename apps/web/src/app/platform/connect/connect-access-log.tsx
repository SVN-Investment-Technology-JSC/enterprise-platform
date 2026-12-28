'use client';

import {
  accessLogCsv,
  accessLogRetentionProblem,
  CONNECT_ACCESS_EVENT_LABELS,
  CONNECT_ACCESS_LOG_EXPORT_LIMIT,
  CONNECT_ACCESS_LOG_MAX_MONTHS,
  CONNECT_ACCESS_LOG_MIN_MONTHS,
  type ConnectAccessEvent,
  type ConnectAccessLogEntry,
  type ConnectAccessLogPage,
  type ConnectAccessLogRetention,
} from '@enterprise-platform/contracts-connect';
import { authFetch, DataGrid, SearchableSelect, type DataGridColumn } from '@enterprise-platform/shared-ui';
import { DatePickerInput } from '@enterprise-platform/shared-ui/date-picker';
import { Download, RefreshCw, Save } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { errorMessageOf } from '../limits/limits-api';
import { ErrorNote, Field, INPUT_CLASS, NoticeNote, PrimaryButton } from '../limits/limits-controls';

const ROOT = '/api/platform/v1/connect-admin/access-log';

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

const time = (iso: string) => new Date(iso).toLocaleString('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });

const EVENT_OPTIONS = [{ value: '', label: 'Mọi sự kiện' }, ...(Object.keys(CONNECT_ACCESS_EVENT_LABELS) as ConnectAccessEvent[]).map((key) => ({ value: key, label: CONNECT_ACCESS_EVENT_LABELS[key] }))];

const COLUMNS: DataGridColumn<ConnectAccessLogEntry>[] = [
  { key: 'at', title: 'Thời gian', width: 140, render: (r) => time(r.at), sortValue: (r) => r.at },
  { key: 'event', title: 'Sự kiện', width: 110, render: (r) => CONNECT_ACCESS_EVENT_LABELS[r.event] ?? r.event, sortValue: (r) => r.event },
  { key: 'customer', title: 'Khách', width: 150, render: (r) => r.customerName ?? '', sortValue: (r) => r.customerName ?? '' },
  { key: 'phone', title: 'Số điện thoại', width: 120, render: (r) => r.phone ?? '', sortValue: (r) => r.phone ?? '' },
  { key: 'tenant', title: 'Doanh nghiệp', width: 150, render: (r) => (r.scope === 'account' ? 'Tài khoản' : (r.tenantName ?? '')), sortValue: (r) => r.tenantName ?? '' },
  { key: 'device', title: 'Thiết bị', width: 150, render: (r) => r.device, sortValue: (r) => r.device },
  { key: 'ip', title: 'IP', width: 120, render: (r) => r.ip ?? '', sortValue: (r) => r.ip ?? '' },
];

function saveCsv(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

/**
 * Nhật ký truy cập của khách ERP Connect (NĐ 147/2024): đăng nhập, đăng xuất, hết phiên, thu hồi phiên của mọi doanh nghiệp + tài khoản chung; lọc theo số điện thoại,
 * ngày, sự kiện; xuất CSV. Thời hạn giữ (tháng) chỉnh được, không dưới 24; quá hạn thì máy chủ tự xoá.
 */
export function ConnectAccessLog() {
  const [months, setMonths] = useState('');
  const [savedMonths, setSavedMonths] = useState<number>();
  const [phone, setPhone] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [event, setEvent] = useState('');
  const [page, setPage] = useState<ConnectAccessLogPage>();
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [busy, setBusy] = useState<'load' | 'save' | 'export'>();

  const params = useCallback(
    (limit?: number) => new URLSearchParams({ ...(phone.trim() ? { phone: phone.trim() } : {}), ...(from ? { from } : {}), ...(to ? { to } : {}), ...(event ? { event } : {}), ...(limit ? { limit: String(limit) } : {}) }),
    [phone, from, to, event],
  );

  const load = useCallback(async () => {
    setBusy('load');
    setError(undefined);
    try {
      setPage(await call<ConnectAccessLogPage>(`${ROOT}?${params()}`, undefined, 'Không tải được nhật ký truy cập.'));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không tải được nhật ký truy cập.');
    } finally {
      setBusy(undefined);
    }
  }, [params]);

  useEffect(() => {
    void call<ConnectAccessLogRetention>(`${ROOT}/retention`, undefined, 'Không tải được thời hạn giữ.')
      .then((value) => {
        setSavedMonths(value.months);
        setMonths(String(value.months));
      })
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Không tải được thời hạn giữ.'));
  }, []);

  useEffect(() => {
    void load();
    // Chỉ tải lần đầu; đổi bộ lọc thì bấm "Lọc".
  }, []);

  const problem = useMemo(() => accessLogRetentionProblem(months), [months]);
  const saveRetention = async (e: FormEvent) => {
    e.preventDefault();
    if (problem) return;
    setBusy('save');
    setError(undefined);
    setNotice(undefined);
    try {
      const value = await call<ConnectAccessLogRetention>(`${ROOT}/retention`, { method: 'PUT', body: JSON.stringify({ months: Number(months) }) }, 'Không lưu được thời hạn giữ.');
      setSavedMonths(value.months);
      setNotice(`Đã lưu: giữ ${value.months} tháng.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không lưu được thời hạn giữ.');
    } finally {
      setBusy(undefined);
    }
  };

  const exportCsv = async () => {
    setBusy('export');
    setError(undefined);
    try {
      const all = await call<ConnectAccessLogPage>(`${ROOT}?${params(CONNECT_ACCESS_LOG_EXPORT_LIMIT)}`, undefined, 'Không xuất được.');
      saveCsv(`nhat-ky-truy-cap-connect-${new Date().toISOString().slice(0, 10)}.csv`, accessLogCsv(all.entries, { withTenant: true }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không xuất được.');
    } finally {
      setBusy(undefined);
    }
  };

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-5" aria-labelledby="connect-access-log-title">
      <h2 id="connect-access-log-title" className="m-0 mb-3 text-base font-bold text-slate-900">Nhật ký truy cập của khách</h2>
      <form className="mb-4 flex flex-wrap items-end gap-3" onSubmit={(e) => void saveRetention(e)}>
        <Field label="Giữ (tháng)">
          <input
            aria-label="Thời hạn giữ (tháng)"
            className={`${INPUT_CLASS} w-28`}
            inputMode="numeric"
            min={CONNECT_ACCESS_LOG_MIN_MONTHS}
            max={CONNECT_ACCESS_LOG_MAX_MONTHS}
            type="number"
            value={months}
            onChange={(e) => setMonths(e.target.value)}
          />
        </Field>
        <PrimaryButton busy={busy === 'save'} disabled={Boolean(problem) || Number(months) === savedMonths} type="submit">
          <Save />
          Lưu
        </PrimaryButton>
        {months && problem ? <span className="text-sm text-red-600">{problem}</span> : null}
      </form>
      <form
        className="mb-3 flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void load();
        }}
      >
        <input aria-label="Số điện thoại" className={`${INPUT_CLASS} w-44`} placeholder="Số điện thoại" value={phone} onChange={(e) => setPhone(e.target.value)} />
        <div className="w-40"><DatePickerInput aria-label="Từ ngày" placeholder="Từ ngày" value={from} onChange={setFrom} height={36} /></div>
        <div className="w-40"><DatePickerInput aria-label="Đến ngày" placeholder="Đến ngày" value={to} onChange={setTo} height={36} /></div>
        <div className="w-40">
          <SearchableSelect options={EVENT_OPTIONS} value={event} onChange={setEvent} searchInDropdown hideDropdownSearch height={36} dropdownMinWidth={160} placeholder="Mọi sự kiện" />
        </div>
        <PrimaryButton busy={busy === 'load'} type="submit">
          <RefreshCw />
          Lọc
        </PrimaryButton>
        <button type="button" className="inline-flex h-9 items-center gap-1.5 rounded-md border border-slate-300 px-3 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50" disabled={Boolean(busy)} onClick={() => void exportCsv()}>
          <Download className="size-4" />
          Xuất CSV
        </button>
      </form>
      <ErrorNote message={error} />
      <NoticeNote message={notice} />
      <DataGrid columns={COLUMNS} rows={page?.entries ?? []} rowKey={(r) => r.id} empty={busy === 'load' ? 'Đang tải…' : 'Chưa có dữ liệu'} maxHeight="60vh" />
      {page?.truncated ? <p className="m-0 mt-2 text-xs text-slate-500">Hiện 500 dòng mới nhất</p> : null}
    </section>
  );
}
