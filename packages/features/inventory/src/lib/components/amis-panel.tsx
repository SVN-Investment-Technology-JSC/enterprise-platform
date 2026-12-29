'use client';

import type {
  AmisBalanceRow,
  AmisMatchState,
  AmisReconcileKind,
  AmisReconcileResult,
  AmisReconcileRow,
  AmisStatus,
  AmisSyncRun,
} from '@enterprise-platform/contracts-inventory';
import { RefreshCw, Save, Unplug, Zap } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { amisApi } from '../amis-api';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { cn } from '../ui/cn';
import { DataTable, type DataColumn } from '../ui/data-table';
import { Input } from '../ui/input';
import { FormError, submitErrorMessage } from './form-error';

type Section = 'connection' | 'reconcile' | 'balances';

const SECTIONS: readonly { id: Section; label: string }[] = [
  { id: 'connection', label: 'Kết nối' },
  { id: 'reconcile', label: 'Đối chiếu mã' },
  { id: 'balances', label: 'Tồn kho AMIS' },
];

const STATE_LABEL: Record<AmisMatchState, string> = {
  matched: 'Khớp',
  name_differs: 'Khác tên',
  erp_only: 'Chỉ có ERP',
  amis_only: 'Chỉ có AMIS',
};

const KINDS: readonly { id: AmisReconcileKind; label: string }[] = [
  { id: 'item', label: 'Hàng hóa' },
  { id: 'stock', label: 'Kho' },
  { id: 'unit', label: 'Đơn vị tính' },
];

const dateTime = (value: string | null | undefined) => (value ? new Date(value).toLocaleString('vi-VN') : '');
const qty = (value: number | null | undefined) => (value === null || value === undefined ? '' : value.toLocaleString('vi-VN', { maximumFractionDigits: 4 }));

function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: readonly { id: T; label: string }[]; onChange: (next: T) => void; label: string }) {
  return (
    <div role="tablist" aria-label={label} className="inline-flex flex-wrap gap-1 rounded-lg border border-slate-200 bg-white p-1">
      {options.map((option) => (
        <button
          key={option.id}
          type="button"
          role="tab"
          aria-selected={value === option.id}
          onClick={() => onChange(option.id)}
          className={cn('rounded-md px-3 py-1 text-sm', value === option.id ? 'bg-blue-600 text-white' : 'text-slate-700 hover:bg-slate-100')}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

function StatusBadge({ status }: { status: AmisStatus }) {
  if (status.running) return <Badge variant="secondary">Đang đồng bộ</Badge>;
  if (!status.configured) return <Badge variant="outline">Chưa cấu hình</Badge>;
  if (status.status === 'ok') return <Badge className="bg-emerald-100 text-emerald-800">Đã kết nối</Badge>;
  if (status.status === 'blocked') return <Badge variant="destructive">MISA tạm khoá</Badge>;
  if (status.status === 'error') return <Badge variant="destructive">Lỗi</Badge>;
  return <Badge variant="outline">Chưa kiểm tra</Badge>;
}

/** Kết nối MISA AMIS Kế toán của Kho (docs/amis-ke-toan.md): cấu hình, đối chiếu mã ERP ↔ AMIS, tồn kho theo AMIS. */
export function AmisPanel({ canManage }: { canManage: boolean }) {
  const [section, setSection] = useState<Section>('connection');
  const [status, setStatus] = useState<AmisStatus>();
  const [loadError, setLoadError] = useState<string>();

  const reload = useCallback(async () => {
    try {
      setStatus(await amisApi.status());
      setLoadError(undefined);
    } catch (cause) {
      setLoadError(submitErrorMessage(cause, 'Không tải được trạng thái AMIS.'));
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  // Đang đồng bộ thì hỏi lại trạng thái mỗi 3 giây.
  useEffect(() => {
    if (!status?.running) return;
    const timer = window.setInterval(() => void reload(), 3_000);
    return () => window.clearInterval(timer);
  }, [status?.running, reload]);

  if (loadError) return <FormError error={loadError} />;
  if (!status) return <p className="text-sm text-slate-500">Đang tải...</p>;
  if (!status.available) return <p className="text-sm text-slate-500">Kết nối AMIS chưa được bật cho công ty.</p>;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <Segmented label="Mục AMIS" value={section} options={SECTIONS} onChange={setSection} />
        <StatusBadge status={status} />
        {status.companyName ? <span className="text-sm text-slate-600">{status.companyName}</span> : null}
      </div>
      {section === 'connection' ? <ConnectionSection status={status} canManage={canManage} onChanged={setStatus} onReload={reload} /> : null}
      {section === 'reconcile' ? <ReconcileSection /> : null}
      {section === 'balances' ? <BalancesSection /> : null}
    </div>
  );
}

function ConnectionSection({
  status,
  canManage,
  onChanged,
  onReload,
}: {
  status: AmisStatus;
  canManage: boolean;
  onChanged: (next: AmisStatus) => void;
  onReload: () => Promise<void>;
}) {
  const [orgCompanyCode, setOrgCompanyCode] = useState(status.orgCompanyCode ?? '');
  const [accessCode, setAccessCode] = useState('');
  const [interval, setIntervalMinutes] = useState(String(status.intervalMinutes));
  const [enabled, setEnabled] = useState(status.enabled);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [runs, setRuns] = useState<AmisSyncRun[]>([]);

  const loadRuns = useCallback(() => {
    amisApi.runs().then(setRuns).catch(() => setRuns([]));
  }, []);
  useEffect(() => loadRuns(), [loadRuns, status.lastBalanceSyncAt, status.running]);

  async function act(work: () => Promise<string | undefined>) {
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      setNotice(await work());
    } catch (cause) {
      setError(submitErrorMessage(cause, 'Không hoàn tất được.'));
    } finally {
      setBusy(false);
    }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void act(async () => {
      const next = await amisApi.save({
        orgCompanyCode: orgCompanyCode.trim(),
        intervalMinutes: Number(interval),
        enabled,
        // Vắng = giữ nguyên mã kết nối đang có.
        ...(accessCode.trim() ? { accessCode: accessCode.trim() } : {}),
      });
      setAccessCode('');
      onChanged(next);
      return 'Đã lưu.';
    });
  }

  const runColumns = useMemo<DataColumn<AmisSyncRun>[]>(
    () => [
      { key: 'startedAt', header: 'Bắt đầu', width: 170, sortValue: (run) => run.startedAt, render: (run) => dateTime(run.startedAt) },
      { key: 'trigger', header: 'Kiểu', width: 110, sortValue: (run) => run.trigger, render: (run) => (run.trigger === 'manual' ? 'Bấm tay' : run.trigger === 'schedule' ? 'Định kỳ' : 'Kiểm tra') },
      { key: 'full', header: 'Toàn bộ', width: 90, sortValue: (run) => run.fullRefresh, render: (run) => (run.fullRefresh ? 'Có' : '') },
      {
        key: 'result',
        header: 'Kết quả',
        width: 120,
        sortValue: (run) => String(run.ok),
        render: (run) => (run.ok === null ? 'Đang chạy' : run.ok ? 'Thành công' : 'Lỗi'),
      },
      {
        key: 'counts',
        header: 'Số dòng',
        width: 260,
        sortValue: (run) => run.counts.balances ?? 0,
        render: (run) =>
          [
            run.counts.item !== undefined ? `Hàng ${run.counts.item}` : '',
            run.counts.stock !== undefined ? `Kho ${run.counts.stock}` : '',
            run.counts.balances !== undefined ? `Tồn ${run.counts.balances}` : '',
          ]
            .filter(Boolean)
            .join(' · '),
      },
      { key: 'error', header: 'Lỗi', width: 280, sortValue: (run) => run.error ?? '', render: (run) => run.error ?? '' },
    ],
    [],
  );

  return (
    <div className="flex flex-col gap-4">
      <form className="grid max-w-3xl gap-3 rounded-xl border border-slate-200 bg-white p-4 sm:grid-cols-2" onSubmit={save} aria-label="Cấu hình kết nối AMIS">
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium text-slate-700">Mã công ty</span>
          <Input value={orgCompanyCode} onChange={(event) => setOrgCompanyCode(event.target.value)} placeholder="posotec" maxLength={100} disabled={!canManage || busy} autoComplete="off" />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium text-slate-700">Mã kết nối</span>
          <Input
            type="password"
            value={accessCode}
            onChange={(event) => setAccessCode(event.target.value)}
            placeholder={status.accessCodeSet ? '••••••••' : ''}
            disabled={!canManage || busy}
            autoComplete="new-password"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium text-slate-700">Chu kỳ (phút)</span>
          <Input type="number" min={5} max={1440} value={interval} onChange={(event) => setIntervalMinutes(event.target.value)} disabled={!canManage || busy} />
        </label>
        <label className="flex items-center gap-2 self-end pb-2 text-sm text-slate-700">
          <input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} disabled={!canManage || busy} />
          Tự đồng bộ
        </label>
        <div className="flex flex-wrap gap-2 sm:col-span-2">
          <Button type="submit" disabled={!canManage || busy}>
            <Save /> Lưu
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={!canManage || busy || !status.configured}
            onClick={() =>
              void act(async () => {
                const result = await amisApi.test();
                await onReload();
                if (!result.ok) throw new Error(result.message);
                return result.companyName ? `${result.message} ${result.companyName}` : result.message;
              })
            }
          >
            <Zap /> Kiểm tra kết nối
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={!canManage || busy || !status.configured || status.running}
            onClick={() =>
              void act(async () => {
                const result = await amisApi.sync(false);
                await onReload();
                return result.message;
              })
            }
          >
            <RefreshCw /> Đồng bộ ngay
          </Button>
          <Button
            type="button"
            variant="ghost"
            disabled={!canManage || busy || !status.configured || status.running}
            onClick={() =>
              void act(async () => {
                const result = await amisApi.sync(true);
                await onReload();
                return result.message;
              })
            }
          >
            Lấy lại toàn bộ
          </Button>
          {status.accessCodeSet ? (
            <Button
              type="button"
              variant="ghost"
              className="text-red-700"
              disabled={!canManage || busy}
              onClick={() =>
                void act(async () => {
                  onChanged(await amisApi.disconnect());
                  return 'Đã ngắt kết nối.';
                })
              }
            >
              <Unplug /> Ngắt kết nối
            </Button>
          ) : null}
        </div>
        <div className="sm:col-span-2">
          <FormError error={error ?? (status.status === 'error' || status.status === 'blocked' ? (status.lastError ?? undefined) : undefined)} />
          {notice ? <p className="text-sm text-emerald-700">{notice}</p> : null}
        </div>
      </form>

      <dl className="grid max-w-3xl grid-cols-2 gap-x-6 gap-y-1 text-sm sm:grid-cols-3">
        <div><dt className="text-slate-500">Hàng hóa</dt><dd className="font-medium">{qty(status.counts.items)}</dd></div>
        <div><dt className="text-slate-500">Kho</dt><dd className="font-medium">{qty(status.counts.stocks)}</dd></div>
        <div><dt className="text-slate-500">Dòng tồn</dt><dd className="font-medium">{qty(status.counts.balances)}</dd></div>
        <div><dt className="text-slate-500">Danh mục lấy lúc</dt><dd>{dateTime(status.lastCatalogSyncAt)}</dd></div>
        <div><dt className="text-slate-500">Tồn kho lấy lúc</dt><dd>{dateTime(status.lastBalanceSyncAt)}</dd></div>
        {status.blockedUntil ? <div><dt className="text-slate-500">Mở khoá lúc</dt><dd>{dateTime(status.blockedUntil)}</dd></div> : null}
      </dl>

      <DataTable
        tableId="inventory.amis.runs"
        aria-label="Lịch sử đồng bộ AMIS"
        columns={runColumns}
        rows={runs}
        rowKey={(run) => run.id}
        empty="Chưa đồng bộ lần nào."
        pagination={false}
      />
    </div>
  );
}

function ReconcileSection() {
  const [kind, setKind] = useState<AmisReconcileKind>('item');
  const [state, setState] = useState<AmisMatchState | undefined>();
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [result, setResult] = useState<AmisReconcileResult>();
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(q.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [q]);
  useEffect(() => setPage(1), [kind, state, search, pageSize]);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    amisApi
      .reconciliation({ kind, state, q: search || undefined, limit: pageSize, offset: (page - 1) * pageSize })
      .then((value) => alive && (setResult(value), setError(undefined)))
      .catch((cause) => alive && setError(submitErrorMessage(cause, 'Không tải được bảng đối chiếu.')))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [kind, state, search, page, pageSize]);

  const columns = useMemo<DataColumn<AmisReconcileRow>[]>(() => {
    const base: DataColumn<AmisReconcileRow>[] = [
      { key: 'code', header: 'Mã', width: 150, sortValue: (row) => row.code, render: (row) => row.code },
      { key: 'erpName', header: 'Tên trên ERP', width: 260, sortValue: (row) => row.erpName ?? '', render: (row) => row.erpName ?? '' },
      { key: 'amisName', header: 'Tên trên AMIS', width: 260, sortValue: (row) => row.amisName ?? '', render: (row) => row.amisName ?? '' },
    ];
    if (kind === 'item') {
      base.push(
        { key: 'erpUnit', header: 'ĐVT ERP', width: 100, sortValue: (row) => row.erpUnit ?? '', render: (row) => row.erpUnit ?? '' },
        {
          key: 'amisUnit',
          header: 'ĐVT AMIS',
          width: 100,
          sortValue: (row) => row.amisUnit ?? '',
          render: (row) => <span className={row.unitDiffers ? 'font-semibold text-amber-700' : undefined}>{row.amisUnit ?? ''}</span>,
        },
      );
    }
    base.push({
      key: 'state',
      header: 'Kết quả',
      width: 120,
      sortValue: (row) => row.state,
      render: (row) => (
        <Badge variant={row.state === 'matched' ? 'secondary' : row.state === 'name_differs' ? 'outline' : 'destructive'}>{STATE_LABEL[row.state]}</Badge>
      ),
    });
    return base;
  }, [kind]);

  const stateOptions = useMemo(
    () => [
      { id: 'all' as const, label: `Tất cả ${result ? Object.values(result.summary).reduce((sum, value) => sum + value, 0) : ''}`.trim() },
      ...(Object.keys(STATE_LABEL) as AmisMatchState[]).map((id) => ({ id, label: `${STATE_LABEL[id]} ${result?.summary[id] ?? ''}`.trim() })),
    ],
    [result],
  );

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Segmented label="Loại danh mục" value={kind} options={KINDS} onChange={setKind} />
        <Segmented label="Kết quả đối chiếu" value={state ?? 'all'} options={stateOptions} onChange={(next) => setState(next === 'all' ? undefined : next)} />
        <Input className="max-w-xs" placeholder="Tìm mã, tên" value={q} onChange={(event) => setQ(event.target.value)} aria-label="Tìm mã, tên" />
      </div>
      <FormError error={error} />
      <DataTable
        tableId={`inventory.amis.reconcile.${kind}`}
        aria-label="Đối chiếu mã ERP và AMIS"
        columns={columns}
        rows={result?.rows ?? []}
        rowKey={(row) => `${row.state}:${row.code}`}
        loading={loading}
        empty="Chưa có dữ liệu. Đồng bộ AMIS trước."
        pagination={{ controlled: { page, pageSize, total: result?.total ?? 0, onPageChange: setPage, onPageSizeChange: setPageSize } }}
      />
    </div>
  );
}

function BalancesSection() {
  const [q, setQ] = useState('');
  const [stockCode, setStockCode] = useState('');
  const [filters, setFilters] = useState({ q: '', stockCode: '' });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [rows, setRows] = useState<AmisBalanceRow[]>([]);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const timer = window.setTimeout(() => setFilters({ q: q.trim(), stockCode: stockCode.trim() }), 300);
    return () => window.clearTimeout(timer);
  }, [q, stockCode]);
  useEffect(() => setPage(1), [filters, pageSize]);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    amisApi
      .balances({ q: filters.q || undefined, stockCode: filters.stockCode || undefined, limit: pageSize, offset: (page - 1) * pageSize })
      .then((value) => {
        if (!alive) return;
        setRows([...value.rows]);
        setTotal(value.total);
        setError(undefined);
      })
      .catch((cause) => alive && setError(submitErrorMessage(cause, 'Không tải được tồn kho AMIS.')))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [filters, page, pageSize]);

  const showCost = rows.some((row) => row.amount !== null || row.unitPrice !== null);
  const columns = useMemo<DataColumn<AmisBalanceRow>[]>(() => {
    const list: DataColumn<AmisBalanceRow>[] = [
      { key: 'stock', header: 'Kho', width: 140, sortValue: (row) => row.stockCode ?? '', render: (row) => row.stockCode ?? '' },
      { key: 'itemCode', header: 'Mã hàng', width: 140, sortValue: (row) => row.itemCode ?? '', render: (row) => row.itemCode ?? '' },
      { key: 'itemName', header: 'Tên hàng', width: 260, sortValue: (row) => row.itemName ?? '', render: (row) => row.itemName ?? '' },
      { key: 'lot', header: 'Lô', width: 110, sortValue: (row) => row.lotNo ?? '', render: (row) => row.lotNo ?? '' },
      { key: 'quantity', header: 'Tồn AMIS', width: 110, align: 'right', sortValue: (row) => row.quantity, render: (row) => qty(row.quantity) },
      { key: 'erp', header: 'Tồn ERP', width: 110, align: 'right', sortValue: (row) => row.erpQuantity ?? -Infinity, render: (row) => qty(row.erpQuantity) },
      {
        key: 'diff',
        header: 'Chênh',
        width: 100,
        align: 'right',
        sortValue: (row) => (row.erpQuantity === null ? 0 : row.quantity - row.erpQuantity),
        render: (row) => {
          if (row.erpQuantity === null) return '';
          const diff = row.quantity - row.erpQuantity;
          return <span className={diff !== 0 ? 'font-semibold text-amber-700' : undefined}>{qty(diff)}</span>;
        },
      },
    ];
    if (showCost) {
      list.push({ key: 'amount', header: 'Giá trị', width: 130, align: 'right', sortValue: (row) => row.amount ?? 0, render: (row) => qty(row.amount) });
    }
    return list;
  }, [showCost]);

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Input className="max-w-xs" placeholder="Tìm mã, tên hàng" value={q} onChange={(event) => setQ(event.target.value)} aria-label="Tìm mã, tên hàng" />
        <Input className="max-w-[10rem]" placeholder="Mã kho" value={stockCode} onChange={(event) => setStockCode(event.target.value)} aria-label="Mã kho" />
      </div>
      <FormError error={error} />
      <DataTable
        tableId="inventory.amis.balances"
        aria-label="Tồn kho AMIS"
        columns={columns}
        rows={rows}
        rowKey={(row) => `${row.stockCode}:${row.itemCode}:${row.lotNo ?? ''}`}
        loading={loading}
        empty="Chưa có dữ liệu. Đồng bộ AMIS trước."
        pagination={{ controlled: { page, pageSize, total, onPageChange: setPage, onPageSizeChange: setPageSize } }}
      />
    </div>
  );
}
