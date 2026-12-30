'use client';

import { AUDIT_CATEGORIES, AUDIT_CATEGORY_LABELS, AUDIT_OUTCOMES, AUDIT_OUTCOME_LABELS } from '@enterprise-platform/contracts-identity';
import { authFetch, DataGrid, SearchableSelect, type DataGridColumn } from '@enterprise-platform/shared-ui';
import { DatePickerInput } from '@enterprise-platform/shared-ui/date-picker';
import { RefreshCw, Search } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { errorMessageOf } from '../limits/limits-api';
import { ErrorNote, INPUT_CLASS, PrimaryButton } from '../limits/limits-controls';

interface PlatformAuditRow {
  readonly id: string;
  readonly createdAt: string;
  readonly actorName: string | null;
  readonly actorKind: string | null;
  readonly tenantId: string | null;
  readonly action: string;
  readonly label: string;
  readonly outcome: string | null;
  readonly ip: string | null;
  readonly device: string | null;
  readonly metadata: Record<string, unknown>;
}

interface PlatformAuditPage {
  readonly items: readonly PlatformAuditRow[];
  readonly nextCursor: string | null;
}

const time = (iso: string) => new Date(iso).toLocaleString('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });

const COLUMNS: DataGridColumn<PlatformAuditRow>[] = [
  { key: 'at', title: 'Thời gian', width: 140, render: (r) => time(r.createdAt), sortValue: (r) => r.createdAt },
  { key: 'actor', title: 'Người thực hiện', width: 170, render: (r) => r.actorName ?? (typeof r.metadata['identifier'] === 'string' ? r.metadata['identifier'] : r.actorKind === 'anonymous' ? 'Chưa xác định' : ''), sortValue: (r) => r.actorName ?? '' },
  { key: 'label', title: 'Thao tác', width: 240, render: (r) => r.label, sortValue: (r) => r.label },
  { key: 'outcome', title: 'Kết quả', width: 110, render: (r) => (r.outcome ? (AUDIT_OUTCOME_LABELS as Record<string, string>)[r.outcome] ?? r.outcome : ''), sortValue: (r) => r.outcome ?? '' },
  { key: 'ip', title: 'IP', width: 120, render: (r) => r.ip ?? '', sortValue: (r) => r.ip ?? '' },
  { key: 'device', title: 'Thiết bị', width: 150, render: (r) => r.device ?? '', sortValue: (r) => r.device ?? '' },
];

const CATEGORY_OPTIONS = [{ value: '', label: 'Mọi loại' }, ...AUDIT_CATEGORIES.map((value) => ({ value, label: AUDIT_CATEGORY_LABELS[value] }))];
const OUTCOME_OPTIONS = [{ value: '', label: 'Mọi kết quả' }, ...AUDIT_OUTCOMES.map((value) => ({ value, label: AUDIT_OUTCOME_LABELS[value] }))];

/** Nhật ký cấp nền tảng: thao tác của Super admin, đăng nhập sai không xác định được doanh nghiệp. */
export function PlatformAuditLog() {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [q, setQ] = useState('');
  const [category, setCategory] = useState('');
  const [outcome, setOutcome] = useState('');
  const [rows, setRows] = useState<readonly PlatformAuditRow[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const load = useCallback(
    async (next?: string | null) => {
      setBusy(true);
      setError(undefined);
      const params = new URLSearchParams({ limit: '100' });
      if (from) params.set('from', new Date(`${from}T00:00:00`).toISOString());
      if (to) params.set('to', new Date(`${to}T23:59:59.999`).toISOString());
      if (q.trim()) params.set('q', q.trim());
      if (category) params.set('category', category);
      if (outcome) params.set('outcome', outcome);
      if (next) params.set('cursor', next);
      try {
        const response = await authFetch(`/api/platform/v1/admin/audit?${params}`, { cache: 'no-store' });
        const payload: unknown = await response.json().catch(() => undefined);
        if (!response.ok) throw new Error(errorMessageOf(payload, 'Không tải được nhật ký.'));
        const page = payload as PlatformAuditPage;
        setRows((current) => (next ? [...current, ...page.items] : page.items));
        setCursor(page.nextCursor);
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : 'Không tải được nhật ký.');
      } finally {
        setBusy(false);
      }
    },
    [from, to, q, category, outcome],
  );

  useEffect(() => {
    void load();
  }, []);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void load();
  };

  return (
    <div>
      <form className="mb-3 flex flex-wrap items-end gap-2" onSubmit={submit}>
        <div className="w-36"><DatePickerInput aria-label="Từ ngày" placeholder="Từ ngày" value={from} onChange={setFrom} height={36} /></div>
        <div className="w-36"><DatePickerInput aria-label="Đến ngày" placeholder="Đến ngày" value={to} onChange={setTo} height={36} /></div>
        <div className="w-36"><SearchableSelect options={CATEGORY_OPTIONS} value={category} onChange={setCategory} searchInDropdown hideDropdownSearch height={36} placeholder="Mọi loại" /></div>
        <div className="w-36"><SearchableSelect options={OUTCOME_OPTIONS} value={outcome} onChange={setOutcome} searchInDropdown hideDropdownSearch height={36} placeholder="Mọi kết quả" /></div>
        <input aria-label="Tìm" className={`${INPUT_CLASS} w-48`} placeholder="Tìm thao tác, IP, email…" value={q} onChange={(e) => setQ(e.target.value)} />
        <PrimaryButton busy={busy} type="submit">
          <Search />
          Lọc
        </PrimaryButton>
      </form>
      <ErrorNote message={error} />
      <DataGrid columns={COLUMNS} rows={rows} rowKey={(r) => r.id} empty={busy ? 'Đang tải…' : 'Chưa có dữ liệu'} maxHeight="60vh" />
      {cursor ? (
        <div className="mt-2 flex justify-center">
          <button type="button" className="inline-flex h-9 items-center gap-1.5 rounded-md border border-slate-300 px-3 text-sm" disabled={busy} onClick={() => void load(cursor)}>
            <RefreshCw className="size-4" />
            Tải thêm
          </button>
        </div>
      ) : null}
    </div>
  );
}
