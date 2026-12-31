'use client';

import {
  AUDIT_CATEGORIES,
  AUDIT_AUTH_ACTIONS,
  AUDIT_LOGIN_TRACE_ACTIONS,
  AUDIT_CATEGORY_LABELS,
  AUDIT_MODULE_LABELS,
  AUDIT_OUTCOMES,
  AUDIT_OUTCOME_LABELS,
  type AuditArchiveView,
  type AuditDeviceUser,
  type AuditEventView,
  type AuditLoginTrace,
  type AuditSettingsView,
  type AuditVerifyResult,
} from '@enterprise-platform/contracts-identity';
import { AppIcon, DataGrid, SearchableSelect, type DataGridColumn } from '@enterprise-platform/shared-ui';
import { DatePickerInput } from '@enterprise-platform/shared-ui/date-picker';
import { Archive, Download, RefreshCw, Search, ShieldCheck } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import {
  downloadAuditArchive,
  downloadAuditCsv,
  EMPTY_FILTERS,
  fetchAuditArchives,
  fetchAuditPage,
  fetchAuditSettings,
  fetchAuditUsers,
  fetchLoginTrace,
  verifyAudit,
  type AuditFilters,
  type AuditMode,
  type AuditUserOption,
} from './audit-api';

const time = (iso: string) =>
  new Date(iso).toLocaleString('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });

const OUTCOME_TONE: Record<string, string> = {
  success: 'bg-emerald-50 text-emerald-700',
  denied: 'bg-amber-50 text-amber-700',
  failed: 'bg-rose-50 text-rose-700',
  error: 'bg-rose-100 text-rose-800',
};

const MODULE_OPTIONS = [
  { value: '', label: 'Mọi phân hệ' },
  ...Object.entries(AUDIT_MODULE_LABELS)
    .filter(([key]) => !['procedure-engine', 'reports', 'auth'].includes(key))
    .map(([value, label]) => ({ value, label })),
  { value: 'auth', label: 'Đăng nhập' },
];
const CATEGORY_OPTIONS = [{ value: '', label: 'Mọi loại' }, ...AUDIT_CATEGORIES.map((value) => ({ value, label: AUDIT_CATEGORY_LABELS[value] }))];
const OUTCOME_OPTIONS = [{ value: '', label: 'Mọi kết quả' }, ...AUDIT_OUTCOMES.map((value) => ({ value, label: AUDIT_OUTCOME_LABELS[value] }))];

const INPUT = 'h-9 rounded-md border border-slate-300 bg-white px-3 text-sm text-slate-900 outline-none focus:border-blue-500';
const BTN = 'inline-flex h-9 items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50';
const PRIMARY = 'inline-flex h-9 items-center gap-1.5 rounded-md bg-blue-600 px-3 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50';

function OutcomeBadge({ item }: { item: AuditEventView }) {
  return <span className={`inline-flex rounded px-1.5 py-0.5 text-xs font-semibold ${OUTCOME_TONE[item.outcome] ?? ''}`}>{item.outcomeLabel}</span>;
}

/**
 * Nhật ký hoạt động (docs/nhat-ky-hoat-dong.md). `admin`: quản trị doanh nghiệp xem mọi người (lọc theo người), xuất CSV, kiểm toàn vẹn,
 * tải bản lưu trữ. `mine`: mỗi người xem lịch sử đăng nhập và thao tác của chính mình. Bấm một dòng để xem đủ chi tiết.
 */
export function AuditLogView({ mode, initialActorId = '', compact = false }: { mode: AuditMode; initialActorId?: string; compact?: boolean }) {
  const [filters, setFilters] = useState<AuditFilters>({ ...EMPTY_FILTERS, actorId: mode === 'admin' ? initialActorId : '' });
  const [items, setItems] = useState<readonly AuditEventView[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [range, setRange] = useState<{ from: string; to: string }>();
  const [busy, setBusy] = useState<'load' | 'more' | 'export' | 'verify'>();
  const [error, setError] = useState<string>();
  const [selected, setSelected] = useState<AuditEventView>();
  const [users, setUsers] = useState<readonly AuditUserOption[]>([]);
  const [settings, setSettings] = useState<AuditSettingsView>();
  const [verify, setVerify] = useState<AuditVerifyResult>();
  const [archives, setArchives] = useState<readonly AuditArchiveView[]>();

  const set = <K extends keyof AuditFilters>(key: K, value: AuditFilters[K]) => setFilters((current) => ({ ...current, [key]: value }));

  const load = useCallback(
    async (next?: string | null) => {
      setBusy(next ? 'more' : 'load');
      setError(undefined);
      try {
        const page = await fetchAuditPage(mode, filters, next ?? undefined);
        setItems((current) => (next ? [...current, ...page.items] : page.items));
        setCursor(page.nextCursor);
        setRange({ from: page.from, to: page.to });
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : 'Không tải được nhật ký hoạt động.');
      } finally {
        setBusy(undefined);
      }
    },
    [mode, filters],
  );

  useEffect(() => {
    void load();
    if (mode === 'admin') {
      void fetchAuditUsers().then(setUsers).catch(() => setUsers([]));
      void fetchAuditSettings().then(setSettings).catch(() => undefined);
    }
    // Chỉ tải lần đầu; đổi bộ lọc thì bấm "Lọc".
  }, []);

  const userOptions = useMemo(
    () => [{ value: '', label: 'Mọi người' }, ...users.map((user) => ({ value: user.id, label: user.fullName || user.email }))],
    [users],
  );

  const columns = useMemo<DataGridColumn<AuditEventView>[]>(() => {
    const list: DataGridColumn<AuditEventView>[] = [
      { key: 'at', title: 'Thời gian', width: 150, render: (r) => time(r.occurredAt), sortValue: (r) => r.occurredAt },
    ];
    if (mode === 'admin') list.push({ key: 'actor', title: 'Người thực hiện', width: 170, render: (r) => r.actorName ?? r.actorEmail ?? 'Chưa xác định', sortValue: (r) => r.actorName ?? r.actorEmail ?? '' });
    list.push(
      { key: 'label', title: 'Thao tác', width: 230, render: (r) => r.label, sortValue: (r) => r.label },
      { key: 'module', title: 'Phân hệ', width: 140, render: (r) => r.moduleLabel, sortValue: (r) => r.moduleLabel },
      { key: 'outcome', title: 'Kết quả', width: 110, render: (r) => <OutcomeBadge item={r} />, sortValue: (r) => r.outcomeLabel },
      { key: 'ip', title: 'IP', width: 120, render: (r) => r.ip ?? '', sortValue: (r) => r.ip ?? '' },
      { key: 'device', title: 'Thiết bị', width: 160, render: (r) => r.device ?? '', sortValue: (r) => r.device ?? '' },
    );
    return list;
  }, [mode]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void load();
  };

  const exportCsv = async () => {
    setBusy('export');
    setError(undefined);
    try {
      await downloadAuditCsv(mode, filters);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không xuất được.');
    } finally {
      setBusy(undefined);
    }
  };

  const runVerify = async () => {
    setBusy('verify');
    setError(undefined);
    try {
      setVerify(await verifyAudit());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không kiểm tra được.');
    } finally {
      setBusy(undefined);
    }
  };

  const openArchives = async () => {
    setError(undefined);
    try {
      setArchives(await fetchAuditArchives());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không tải được bản lưu trữ.');
    }
  };

  return (
    <section className={compact ? 'p-3' : ''} aria-label={mode === 'admin' ? 'Nhật ký hoạt động' : 'Lịch sử hoạt động'}>
      <form className="mb-3 flex flex-wrap items-end gap-2" onSubmit={submit}>
        <div className="w-36"><DatePickerInput aria-label="Từ ngày" placeholder="Từ ngày" value={filters.from} onChange={(v) => set('from', v)} height={36} /></div>
        <div className="w-36"><DatePickerInput aria-label="Đến ngày" placeholder="Đến ngày" value={filters.to} onChange={(v) => set('to', v)} height={36} /></div>
        {mode === 'admin' ? (
          <div className="w-48">
            <SearchableSelect options={userOptions} value={filters.actorId} onChange={(v) => set('actorId', v)} searchInDropdown height={36} dropdownMinWidth={220} placeholder="Mọi người" />
          </div>
        ) : null}
        <div className="w-40">
          <SearchableSelect options={MODULE_OPTIONS} value={filters.module} onChange={(v) => set('module', v)} searchInDropdown hideDropdownSearch height={36} dropdownMinWidth={180} placeholder="Mọi phân hệ" />
        </div>
        <div className="w-36">
          <SearchableSelect options={CATEGORY_OPTIONS} value={filters.category} onChange={(v) => set('category', v)} searchInDropdown hideDropdownSearch height={36} dropdownMinWidth={180} placeholder="Mọi loại" />
        </div>
        <div className="w-32">
          <SearchableSelect options={OUTCOME_OPTIONS} value={filters.outcome} onChange={(v) => set('outcome', v)} searchInDropdown hideDropdownSearch height={36} dropdownMinWidth={150} placeholder="Mọi kết quả" />
        </div>
        <input aria-label="Tìm" className={`${INPUT} w-44`} placeholder="Tìm thao tác, IP…" value={filters.q} onChange={(e) => set('q', e.target.value)} />
        <button type="submit" className={PRIMARY} disabled={Boolean(busy)}>
          <AppIcon slot="audit.search" fallback={Search} className="size-4" />
          Lọc
        </button>
        <button type="button" className={BTN} disabled={Boolean(busy)} onClick={() => void exportCsv()}>
          <AppIcon slot="audit.export" fallback={Download} className="size-4" />
          Xuất CSV
        </button>
        {mode === 'admin' ? (
          <>
            <button type="button" className={BTN} disabled={Boolean(busy)} onClick={() => void runVerify()}>
              <AppIcon slot="audit.verify" fallback={ShieldCheck} className="size-4" />
              Kiểm tra toàn vẹn
            </button>
            <button type="button" className={BTN} onClick={() => void openArchives()}>
              <AppIcon slot="audit.archive" fallback={Archive} className="size-4" />
              Bản lưu trữ
            </button>
          </>
        ) : null}
      </form>

      {range ? (
        <p className="m-0 mb-2 text-xs text-slate-500">
          {new Date(range.from).toLocaleDateString('vi-VN')} – {new Date(range.to).toLocaleDateString('vi-VN')}
          {settings ? ` · Lưu ${settings.retentionMonths} tháng` : ''}
        </p>
      ) : null}
      {error ? <p role="alert" className="m-0 mb-2 rounded-md bg-rose-50 px-3 py-2 text-sm text-rose-700">{error}</p> : null}
      {verify ? (
        <p role="status" className={`m-0 mb-2 rounded-md px-3 py-2 text-sm ${verify.ok ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'}`}>
          {verify.ok
            ? `Toàn vẹn: ${verify.checked.toLocaleString('vi-VN')} dòng, không bị sửa/xoá.`
            : `Phát hiện sai lệch tại dòng số ${verify.firstBrokenSeq ?? '?'} (${verify.problem === 'gap' ? 'thiếu dòng' : 'nội dung bị sửa'}).`}
        </p>
      ) : null}

      <DataGrid
        columns={columns}
        rows={items}
        rowKey={(r) => r.id}
        onRowClick={setSelected}
        empty={busy === 'load' ? 'Đang tải…' : 'Chưa có hoạt động'}
        maxHeight={compact ? '70vh' : '64vh'}
      />
      {cursor ? (
        <div className="mt-2 flex justify-center">
          <button type="button" className={BTN} disabled={Boolean(busy)} onClick={() => void load(cursor)}>
            <AppIcon slot="audit.refresh" fallback={RefreshCw} className="size-4" />
            {busy === 'more' ? 'Đang tải…' : 'Tải thêm'}
          </button>
        </div>
      ) : null}

      <Sheet open={selected !== undefined} onOpenChange={(open) => !open && setSelected(undefined)}>
        <SheetContent className="gap-0 border-l border-slate-200 bg-white p-0 data-[side=right]:w-[94vw] data-[side=right]:sm:max-w-md">
          <SheetHeader className="border-b border-slate-200 px-4 py-3">
            <SheetTitle className="pr-8 text-base">{selected?.label}</SheetTitle>
          </SheetHeader>
          {selected ? <AuditDetail item={selected} admin={mode === 'admin'} /> : null}
        </SheetContent>
      </Sheet>

      <Sheet open={archives !== undefined} onOpenChange={(open) => !open && setArchives(undefined)}>
        <SheetContent className="gap-0 border-l border-slate-200 bg-white p-0 data-[side=right]:w-[94vw] data-[side=right]:sm:max-w-md">
          <SheetHeader className="border-b border-slate-200 px-4 py-3">
            <SheetTitle className="text-base">Bản lưu trữ</SheetTitle>
          </SheetHeader>
          <div className="overflow-y-auto p-4">
            {archives && archives.length === 0 ? <p className="m-0 text-sm text-slate-500">Chưa có tháng nào được chuyển sang lưu trữ.</p> : null}
            <ul className="m-0 flex list-none flex-col gap-2 p-0">
              {(archives ?? []).map((archive) => (
                <li key={archive.month} className="flex items-center justify-between gap-2 rounded-md border border-slate-200 px-3 py-2 text-sm">
                  <span>
                    <b>Tháng {archive.month.slice(5)}/{archive.month.slice(0, 4)}</b>
                    <span className="ml-2 text-slate-500">{archive.rowCount.toLocaleString('vi-VN')} dòng</span>
                  </span>
                  {archive.purgedAt ? (
                    <span className="text-xs text-slate-400">Đã hết hạn lưu</span>
                  ) : (
                    <button
                      type="button"
                      className={BTN}
                      onClick={() => void downloadAuditArchive(archive.month).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Không tải được.'))}
                    >
                      <AppIcon slot="audit.export" fallback={Download} className="size-4" />
                      Tải
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </div>
        </SheetContent>
      </Sheet>
    </section>
  );
}

function Row({ label, value }: { label: string; value: React.ReactNode }) {
  if (value === null || value === undefined || value === '') return null;
  return (
    <div className="grid grid-cols-[110px_1fr] gap-2 border-b border-slate-100 py-1.5 text-sm">
      <dt className="text-slate-500">{label}</dt>
      <dd className="m-0 break-words text-slate-900">{value}</dd>
    </div>
  );
}

function AuditDetail({ item, admin }: { item: AuditEventView; admin: boolean }) {
  const fields = Array.isArray(item.detail['fields']) ? (item.detail['fields'] as unknown[]).map(String).join(', ') : '';
  // Đăng nhập sai / bị chặn / cảnh báo: "người thực hiện" là TÀI KHOẢN bị gõ sai, không phải người gõ; người gõ xem ở mục "Lần đăng nhập sai".
  const loginTrace = AUDIT_LOGIN_TRACE_ACTIONS.includes(item.action);
  return (
    <div className="overflow-y-auto">
      <dl className="m-0 px-4 py-2">
        <Row label="Thời gian" value={time(item.occurredAt)} />
        <Row label={loginTrace ? 'Tài khoản bị thử' : 'Người thực hiện'} value={item.actorName ?? item.actorEmail} />
        <Row label="Email" value={item.actorEmail} />
        <Row label="Phân hệ" value={item.moduleLabel} />
        <Row label="Loại" value={item.categoryLabel} />
        <Row label="Kết quả" value={<><OutcomeBadge item={item} />{item.status ? <span className="ml-2 text-slate-500">HTTP {item.status}</span> : null}</>} />
        <Row label="Lý do" value={item.reason} />
        <Row label="Đối tượng" value={[item.targetType, item.targetId].filter(Boolean).join(' · ')} />
        <Row label="Trường đã gửi" value={fields} />
        <Row label="IP" value={item.ip} />
        <Row label="Thiết bị" value={item.device} />
        <Row label="Trình duyệt" value={item.userAgent} />
        <Row label="Đường dẫn" value={item.path ? <code className="text-xs">{item.method} {item.path}</code> : null} />
        <Row label="Thời gian xử lý" value={item.durationMs !== null ? `${item.durationMs} ms` : null} />
        <Row label="Số thứ tự" value={`#${item.seq}`} />
      </dl>
      {loginTrace && admin ? <LoginTraceSection key={item.seq} seq={item.seq} alert={item.action === AUDIT_AUTH_ACTIONS.alertFailedLogins} /> : null}
    </div>
  );
}

const shortTime = (iso: string) => new Date(iso).toLocaleString('vi-VN', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
const personName = (u: AuditDeviceUser) => u.name ?? u.email ?? 'Không rõ tên';

/** "Lần đăng nhập sai": giờ · IP · thiết bị của từng lần thử, và ai từng đăng nhập đúng trên chính thiết bị đó (mã thiết bị). */
function LoginTraceSection({ seq, alert }: { seq: number; alert: boolean }) {
  const [trace, setTrace] = useState<AuditLoginTrace>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    let live = true;
    fetchLoginTrace(seq)
      .then((value) => live && setTrace(value))
      .catch((cause: unknown) => live && setError(cause instanceof Error ? cause.message : 'Không tải được.'));
    return () => {
      live = false;
    };
  }, [seq]);
  return (
    <section className="border-t border-slate-200 px-4 py-3" aria-label="Lần đăng nhập sai">
      <h3 className="m-0 mb-2 text-sm font-semibold text-slate-900">{alert ? `Lần đăng nhập sai${trace ? ` (${trace.attempts.length})` : ''}` : 'Ai đã thử'}</h3>
      {error ? <p className="m-0 text-sm text-rose-700">{error}</p> : null}
      {!trace && !error ? <p className="m-0 text-sm text-slate-500">Đang tải…</p> : null}
      {trace && trace.attempts.length === 0 ? <p className="m-0 text-sm text-slate-500">Không có lần thử nào.</p> : null}
      <ol className="m-0 flex list-none flex-col gap-2 p-0">
        {(trace?.attempts ?? []).map((attempt) => (
          <li key={attempt.seq} className="rounded-md border border-slate-200 px-3 py-2 text-sm">
            <div className="flex flex-wrap gap-x-2 text-slate-900">
              <b>{shortTime(attempt.occurredAt)}</b>
              <span>{attempt.ip ?? 'IP ?'}</span>
              <span className="text-slate-500">{attempt.device ?? ''}</span>
            </div>
            {attempt.reason ? <div className="text-xs text-slate-500">{attempt.reason}</div> : null}
            {attempt.hasDevice ? (
              attempt.deviceUsers.length > 0 ? (
                <div className="mt-1">
                  <span className="text-slate-500">Máy này từng đăng nhập: </span>
                  {attempt.deviceUsers.map((u, index) => (
                    <span key={u.userId}>
                      {index > 0 ? ', ' : ''}
                      <b>{personName(u)}</b>
                      <span className="text-slate-500"> ({shortTime(u.lastAt)})</span>
                    </span>
                  ))}
                </div>
              ) : (
                <div className="mt-1 text-amber-700">Máy lạ: chưa ai đăng nhập đúng trên máy này.</div>
              )
            ) : (
              <div className="mt-1 text-slate-500">
                Chưa có mã máy (trước khi bật).
                {attempt.sameNetwork.length > 0 ? (
                  <>
                    {' '}Cùng IP và trình duyệt trong ngày (chỉ gợi ý): {attempt.sameNetwork.map(personName).join(', ')}
                  </>
                ) : null}
              </div>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}
