'use client';

import {
  accessLogCsv,
  CONNECT_ACCESS_EVENT_LABELS,
  CONNECT_ACCESS_LOG_EXPORT_LIMIT,
  CONNECT_MODERATION_ACTION_LABELS,
  CONNECT_MODERATION_REASON_MAX,
  moderationReason,
  type ConnectAccessEvent,
  type ConnectAccessLogEntry,
  type ConnectModerationEntry,
} from '@enterprise-platform/contracts-connect';
import { DataGrid, SearchableSelect, type DataGridColumn } from '@enterprise-platform/shared-ui';
import { DatePickerInput } from '@enterprise-platform/shared-ui/date-picker';
import { Download, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { staffApi } from './connect-api';
import { Dialog } from './ui-parts';
import ui from './ui.module.css';

let canModerateLoad: Promise<boolean> | null = null;

/** Nhân viên có quyền kiểm duyệt không (`caps.canModerate`, hỏi máy chủ một lần mỗi phiên trang; lỗi = không). */
export function useCanModerate(enabled = true): boolean {
  const [can, setCan] = useState(false);
  useEffect(() => {
    if (!enabled) return undefined;
    let live = true;
    if (!canModerateLoad) {
      canModerateLoad = Promise.resolve()
        .then(() => staffApi.capabilities())
        .then((caps) => Boolean(caps?.canModerate))
        .catch(() => {
          canModerateLoad = null;
          return false;
        });
    }
    void canModerateLoad.then((value) => live && setCan(value));
    return () => {
      live = false;
    };
  }, [enabled]);
  return can;
}

/** Thời điểm ngắn gọn dd/MM/yyyy HH:mm (giờ máy). */
export function logTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
}

/** Lưu chuỗi thành tệp tải về (CSV nhật ký). */
export function saveTextFile(name: string, text: string, type = 'text/csv;charset=utf-8'): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

/** Hộp nhập LÝ DO bắt buộc cho mọi thao tác kiểm duyệt (gỡ tin, khoá, mở khoá). Bấm ra ngoài / Esc là đóng. */
export function ReasonDialog({ title, confirm, danger, onSubmit, onClose }: { title: string; confirm: string; danger?: boolean; onSubmit: (reason: string) => Promise<unknown>; onClose: () => void }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const reason = moderationReason(text);
  return (
    <Dialog label={title} onClose={onClose}>
      <form
        className={ui.stack}
        onSubmit={(event) => {
          event.preventDefault();
          if (!reason || busy) return;
          setBusy(true);
          setError(undefined);
          void onSubmit(reason)
            .then(onClose)
            .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Không thực hiện được.'))
            .finally(() => setBusy(false));
        }}
      >
        <label className={ui.stack} style={{ gap: 4 }}>
          <span style={{ fontWeight: 600, fontSize: 13 }}>Lý do</span>
          <textarea className={ui.input} rows={3} maxLength={CONNECT_MODERATION_REASON_MAX} value={text} onChange={(e) => setText(e.target.value)} autoFocus aria-label="Lý do" />
        </label>
        {error ? <p className={ui.err} role="alert">{error}</p> : null}
        <div className={ui.actions}>
          <button type="button" className={ui.btn} onClick={onClose}>Huỷ</button>
          <button type="submit" className={`${ui.btn} ${danger ? ui.danger : ui.primary}`} disabled={!reason || busy}>{busy ? 'Đang xử lý…' : confirm}</button>
        </div>
      </form>
    </Dialog>
  );
}

type LogTab = 'access' | 'moderation';

const EVENT_OPTIONS = [{ value: '', label: 'Mọi sự kiện' }, ...(Object.keys(CONNECT_ACCESS_EVENT_LABELS) as ConnectAccessEvent[]).map((key) => ({ value: key, label: CONNECT_ACCESS_EVENT_LABELS[key] }))];

const accessColumns = (withCustomer: boolean): DataGridColumn<ConnectAccessLogEntry>[] => [
  { key: 'at', title: 'Thời gian', width: 140, render: (r) => logTime(r.at), sortValue: (r) => r.at },
  { key: 'event', title: 'Sự kiện', width: 110, render: (r) => CONNECT_ACCESS_EVENT_LABELS[r.event] ?? r.event, sortValue: (r) => CONNECT_ACCESS_EVENT_LABELS[r.event] ?? r.event },
  ...(withCustomer ? [{ key: 'customer', title: 'Khách', width: 150, render: (r: ConnectAccessLogEntry) => r.customerName ?? '', sortValue: (r: ConnectAccessLogEntry) => r.customerName ?? '' }] : []),
  { key: 'device', title: 'Thiết bị', width: 150, render: (r) => r.device, sortValue: (r) => r.device },
  { key: 'ip', title: 'IP', width: 120, render: (r) => r.ip ?? '', sortValue: (r) => r.ip ?? '' },
];

const moderationColumns: DataGridColumn<ConnectModerationEntry>[] = [
  { key: 'at', title: 'Thời gian', width: 140, render: (r) => logTime(r.at), sortValue: (r) => r.at },
  { key: 'action', title: 'Thao tác', width: 110, render: (r) => CONNECT_MODERATION_ACTION_LABELS[r.action] ?? r.action, sortValue: (r) => r.action },
  { key: 'customer', title: 'Khách', width: 140, render: (r) => r.customerName ?? '', sortValue: (r) => r.customerName ?? '' },
  { key: 'actor', title: 'Người làm', width: 130, render: (r) => r.actorName, sortValue: (r) => r.actorName },
  { key: 'reason', title: 'Lý do', width: 180, render: (r) => r.reason, sortValue: (r) => r.reason },
  {
    key: 'original',
    title: 'Nội dung gốc',
    width: 220,
    render: (r) =>
      r.original ? (
        <span style={{ whiteSpace: 'pre-wrap' }}>
          {r.original.body}
          {r.original.attachments.length > 0 ? `${r.original.body ? '\n' : ''}${r.original.attachments.map((a) => a.name).join(', ')}` : ''}
        </span>
      ) : null,
  },
];

/**
 * "Nhật ký" của quản trị (quyền `connect.moderate`): tab Truy cập (đăng nhập, đăng xuất, hết phiên, thu hồi; thiết bị, IP) và tab Kiểm duyệt (gỡ tin, khoá, mở khoá
 * kèm lý do, bản gốc tin bị gỡ). Lọc theo ngày, sự kiện, ô tìm; xuất CSV. Mở từ Thông tin khách thì chỉ của khách đó.
 */
export function ConnectLogsDialog({ customerId, customerName, initialTab = 'access', onClose }: { customerId?: string; customerName?: string; initialTab?: LogTab; onClose: () => void }) {
  const [tab, setTab] = useState<LogTab>(initialTab);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [event, setEvent] = useState('');
  const [q, setQ] = useState('');
  const [access, setAccess] = useState<{ entries: readonly ConnectAccessLogEntry[]; truncated: boolean; retentionMonths: number }>();
  const [moderation, setModeration] = useState<{ entries: readonly ConnectModerationEntry[]; truncated: boolean }>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const query = useMemo(() => ({ ...(customerId ? { customerId } : {}), ...(from ? { from } : {}), ...(to ? { to } : {}) }), [customerId, from, to]);

  const load = useCallback(async () => {
    setBusy(true);
    setError(undefined);
    try {
      if (tab === 'access') setAccess(await staffApi.accessLog({ ...query, ...(event ? { event } : {}) }));
      else setModeration(await staffApi.moderationLog(query));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không tải được nhật ký.');
    } finally {
      setBusy(false);
    }
  }, [tab, query, event]);

  useEffect(() => {
    void load();
  }, [load]);

  const needle = q.trim().toLowerCase();
  const accessRows = useMemo(
    () => (access?.entries ?? []).filter((r) => !needle || [r.customerName, r.phone, r.ip, r.device].some((v) => (v ?? '').toLowerCase().includes(needle))),
    [access, needle],
  );
  const moderationRows = useMemo(
    () => (moderation?.entries ?? []).filter((r) => !needle || [r.customerName, r.actorName, r.reason, r.original?.body].some((v) => (v ?? '').toLowerCase().includes(needle))),
    [moderation, needle],
  );

  const exportCsv = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const page = await staffApi.accessLog({ ...query, ...(event ? { event } : {}), limit: String(CONNECT_ACCESS_LOG_EXPORT_LIMIT) });
      saveTextFile(`nhat-ky-truy-cap${customerId ? '-khach' : ''}-${new Date().toISOString().slice(0, 10)}.csv`, accessLogCsv(page.entries));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không xuất được.');
    } finally {
      setBusy(false);
    }
  };

  const title = customerName ? `Nhật ký · ${customerName}` : 'Nhật ký';
  return (
    <Dialog label={title} onClose={onClose} size="xl">
      <div className={ui.stack}>
        <div role="tablist" aria-label="Loại nhật ký" style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <button type="button" role="tab" className={ui.chip} aria-selected={tab === 'access'} onClick={() => setTab('access')}>Truy cập</button>
          <button type="button" role="tab" className={ui.chip} aria-selected={tab === 'moderation'} onClick={() => setTab('moderation')}>Kiểm duyệt</button>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <div style={{ width: 150 }}><DatePickerInput aria-label="Từ ngày" placeholder="Từ ngày" value={from} onChange={setFrom} height={36} /></div>
          <div style={{ width: 150 }}><DatePickerInput aria-label="Đến ngày" placeholder="Đến ngày" value={to} onChange={setTo} height={36} /></div>
          {tab === 'access' ? (
            <div style={{ width: 160 }}>
              <SearchableSelect options={EVENT_OPTIONS} value={event} onChange={setEvent} searchInDropdown hideDropdownSearch height={36} dropdownMinWidth={160} placeholder="Mọi sự kiện" />
            </div>
          ) : null}
          <input className={ui.input} style={{ flex: '1 1 140px', width: 'auto', minHeight: 36 }} placeholder="Tìm" aria-label="Tìm trong nhật ký" value={q} onChange={(e) => setQ(e.target.value)} />
          <button type="button" className={`${ui.btn} ${ui.sm}`} onClick={() => void load()} disabled={busy} aria-label="Tải lại" title="Tải lại"><RefreshCw size={15} aria-hidden="true" /></button>
          {tab === 'access' ? (
            <button type="button" className={`${ui.btn} ${ui.sm}`} onClick={() => void exportCsv()} disabled={busy}><Download size={15} aria-hidden="true" /> Xuất</button>
          ) : null}
        </div>
        {error ? <p className={ui.err} role="alert">{error}</p> : null}
        {tab === 'access' ? (
          <DataGrid columns={accessColumns(!customerId)} rows={accessRows} rowKey={(r) => r.id} empty={busy ? 'Đang tải…' : 'Chưa có dữ liệu'} maxHeight="60dvh" />
        ) : (
          <DataGrid columns={moderationColumns} rows={moderationRows} rowKey={(r) => r.id} empty={busy ? 'Đang tải…' : 'Chưa có dữ liệu'} maxHeight="60dvh" />
        )}
        {(tab === 'access' ? access?.truncated : moderation?.truncated) ? <p className={ui.muted} style={{ margin: 0, fontSize: 12.5 }}>Hiện 500 dòng mới nhất</p> : null}
      </div>
    </Dialog>
  );
}
