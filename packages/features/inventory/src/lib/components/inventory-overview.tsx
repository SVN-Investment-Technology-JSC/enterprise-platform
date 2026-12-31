'use client';

import type { StockDocument } from '@enterprise-platform/contracts-inventory';
import { formatDate, toast } from '@enterprise-platform/shared-ui';
import { ArrowRight, ChevronRight, CircleCheck, Eye, ShoppingCart, FilePlus2, RotateCw, TriangleAlert, Warehouse as WarehouseIcon } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { QUEUE_KIND_LABEL, mineCount, type QueueItem } from '../approval-queue.model';
import { loadApprovalQueue, queueLoadWarning } from '../approval-queue.loader';
import {
  loadStockDocument,
  loadStockDocuments,
  type InventoryLedgerRow,
  type InventoryWorkspace,
} from '../inventory-api';
import { formatNumber } from '../inventory-labels';
import {
  lowStockRows,
  rowFromDocument,
  materialDemandRows,
  warehouseSummaries,
  type LowStockRow,
  type OverviewRow,
  type WarehouseSummary,
} from '../inventory-overview.model';
import { useInventoryPermissions } from '../inventory-permissions';
import { ISSUE_REQUEST_TYPES } from '../stock-document.model';
import { Button } from '../ui/button';
import { cn } from '../ui/cn';
import { DataTable, type DataColumn } from '../ui/data-table';
import { Sheet, SheetBody, SheetContent, SheetFooter, SheetHeader, SheetTitle } from '../ui/sheet';
import { useFillViewportHeight } from '../ui/use-fill-viewport';
import { useUserLabel } from '../user-names';
import { QueueStatusBadge } from './approval-queue-detail';
import { StockDocumentDetail } from './stock-document-detail';

/**
 * Tổng quan Kho: một khung hình, không cuộn trang. Trên cùng là thanh số liệu bấm được; dưới là hai khung cao bằng nhau:
 * bên trái các phiếu kho cần duyệt của người xem (lấy từ cùng nguồn với hàng đợi Cần xử lý) có XEM NHANH ngay trên dòng; bên phải các kho
 * (bấm để xem nhanh tồn từng kho) và vật tư dưới mức tối thiểu cần bổ sung.
 */

export interface InventoryOverviewProps {
  readonly workspace: InventoryWorkspace;
  readonly ledger: readonly InventoryLedgerRow[];
  readonly onNavigate: (tab: 'stock' | 'assets' | 'transactions' | 'reorder' | 'settings') => void;
  readonly onOpenMovement?: () => void;
  /** Mở chứng từ ở tab Xuất/nhập kho, đủ chức năng sửa. */
  readonly onOpenDocument: (id: string) => void;
  /** Sau khi ghi sổ từ xem nhanh: nạp lại tồn và sổ cái. */
  readonly onStockChanged?: () => void;
  readonly onRefresh?: () => void;
}

// ---------------------------------------------------------------- Điều hướng bằng hash

/** Hash các màn đích mà Tổng quan mở thẳng, không qua `onNavigate` (màn Kho tự đọc hash). */
export const OVERVIEW_HASH = {
  queue: '#stock/queue',
  /** Hash cũ vẫn mở Cần xử lý với bộ lọc loại "Phiếu yêu cầu vật tư". */
  requests: '#stock/demand',
  warehouse: '#stock/warehouse',
  purchaseOrders: '#stock/purchase-orders',
} as const;

function goHash(hash: string) {
  if (typeof window !== 'undefined') window.location.hash = hash;
}

// ---------------------------------------------------------------- Khung dùng chung

function Panel(props: { title: string; icon?: ReactNode; aside?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cn('flex min-h-0 min-w-0 flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm', props.className)}>
      <header className="flex flex-none flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3">
        <h2 className="m-0 flex items-center gap-2 text-sm font-bold text-slate-800">
          {props.icon}
          {props.title}
        </h2>
        {props.aside}
      </header>
      {props.children}
    </section>
  );
}

function Empty(props: { children: ReactNode }) {
  return <p className="m-0 px-4 py-8 text-center text-sm text-slate-500">{props.children}</p>;
}

type Tone = 'red' | 'green' | 'blue' | 'amber' | 'slate';
const TONE_TEXT: Readonly<Record<Tone, string>> = { red: 'text-red-700', green: 'text-emerald-700', blue: 'text-blue-700', amber: 'text-amber-700', slate: 'text-slate-900' };
const TONE_BAR: Readonly<Record<Tone, string>> = { red: 'bg-red-500', green: 'bg-emerald-500', blue: 'bg-blue-500', amber: 'bg-amber-500', slate: 'bg-slate-300' };

function Stat(props: { label: string; value: string; tone: Tone; sub: string; onClick: () => void }) {
  return (
    <button
      type="button"
      className="group relative flex min-w-0 cursor-pointer items-center gap-2.5 border-0 bg-transparent px-3 py-2.5 text-left 2xl:gap-3 2xl:px-4 transition-colors hover:bg-slate-50 focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-blue-600"
      aria-label={`${props.label}: ${props.value}. ${props.sub}. Bấm để xem`}
      onClick={props.onClick}
    >
      <span className={cn('absolute inset-y-2 left-0 w-1 rounded-r-full', TONE_BAR[props.tone])} aria-hidden="true" />
      <span className={cn('min-w-8 text-2xl font-bold leading-none tabular-nums', TONE_TEXT[props.tone])}>{props.value}</span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="break-words text-xs font-semibold text-slate-800">{props.label}</span>
        <span className="break-words text-xs leading-snug text-slate-500">{props.sub}</span>
      </span>
      <ChevronRight className="hidden size-4 flex-none text-slate-300 group-hover:text-blue-600 2xl:block" aria-hidden="true" />
    </button>
  );
}

// ---------------------------------------------------------------- Xem nhanh một kho

function WarehouseQuickView({
  summary,
  workspace,
  onlyLow,
  onClose,
  onOpenStock,
}: {
  summary: WarehouseSummary;
  workspace: InventoryWorkspace;
  onlyLow: boolean;
  onClose: () => void;
  onOpenStock: () => void;
}) {
  const [low, setLow] = useState(onlyLow);
  const { warehouse } = summary;
  const rows = useMemo(() => {
    const lowKeys = new Set(lowStockRows(workspace.stock, workspace.materials, workspace.warehouses).filter((row) => row.warehouseCode === warehouse.code).map((row) => row.key));
    const byId = new Map(workspace.materials.map((material) => [material.id, material]));
    return workspace.stock
      .filter((row) => row.warehouseId === warehouse.id)
      .map((row) => {
        const material = byId.get(row.materialId);
        return { id: row.id, code: material?.code ?? row.materialCode ?? row.materialId, name: material?.name ?? '', unit: material?.unit ?? '', quantity: row.quantity, reserved: row.quantityReserved, available: row.available, min: material?.minStock ?? 0, low: lowKeys.has(`${row.warehouseId}:${row.materialId}`) };
      })
      .filter((row) => !low || row.low)
      .sort((left, right) => Number(right.low) - Number(left.low) || left.code.localeCompare(right.code, 'vi'));
  }, [workspace, warehouse, low]);

  type Row = (typeof rows)[number];
  const columns: DataColumn<Row>[] = [
    {
      key: 'material',
      header: 'Vật tư',
      width: 240,
      minWidth: 150,
      sortValue: (row) => row.code,
      render: (row) => (
        <span className="flex flex-col">
          <span className="break-words text-sm font-semibold text-slate-800">{row.code}</span>
          <span className="break-words text-xs text-slate-500">{row.name}</span>
        </span>
      ),
    },
    { key: 'unit', header: 'ĐVT', width: 76, minWidth: 72, sortValue: (row) => row.unit, render: (row) => <span className="text-slate-600">{row.unit || '—'}</span> },
    { key: 'quantity', header: 'Tồn', width: 90, minWidth: 70, align: 'right', sortValue: (row) => row.quantity, render: (row) => formatNumber(row.quantity) },
    { key: 'reserved', header: 'Giữ chỗ', width: 90, minWidth: 70, align: 'right', sortValue: (row) => row.reserved, render: (row) => formatNumber(row.reserved) },
    {
      key: 'available',
      header: 'Khả dụng',
      width: 100,
      minWidth: 80,
      align: 'right',
      sortValue: (row) => row.available,
      render: (row) => <span className={cn('font-semibold tabular-nums', row.low && 'text-red-700')}>{formatNumber(row.available)}</span>,
    },
    { key: 'min', header: 'Tối thiểu', width: 90, minWidth: 70, align: 'right', sortValue: (row) => row.min, render: (row) => (row.min > 0 ? formatNumber(row.min) : '—') },
  ];

  return (
    <Sheet onEscape={onClose} onBackdropClick={onClose}>
      <SheetContent className="max-w-[720px]" aria-label={`Xem nhanh ${warehouse.name}`}>
        <SheetHeader>
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <SheetTitle className="break-words">{warehouse.name}</SheetTitle>
            <span className="text-xs text-slate-500">Mã kho {warehouse.code}{warehouse.location ? ` · ${warehouse.location}` : ''}</span>
          </div>
        </SheetHeader>
        <SheetBody className="flex min-h-0 flex-col gap-3">
          <dl className="m-0 grid grid-cols-2 gap-2 sm:grid-cols-5">
            {[
              { label: 'Tổng tồn', value: formatNumber(summary.quantity), tone: 'text-slate-900' },
              { label: 'Khả dụng', value: formatNumber(summary.available), tone: 'text-slate-900' },
              { label: 'Giữ chỗ', value: formatNumber(summary.reserved), tone: 'text-slate-900' },
              { label: 'Danh mục', value: formatNumber(summary.items), tone: 'text-slate-900' },
              { label: 'Dưới tối thiểu', value: formatNumber(summary.belowMin), tone: summary.belowMin > 0 ? 'text-red-700' : 'text-emerald-700' },
            ].map((entry) => (
              <div key={entry.label} className="flex flex-col rounded-lg bg-slate-50 px-3 py-2">
                <dd className={cn('m-0 text-lg font-bold tabular-nums', entry.tone)}>{entry.value}</dd>
                <dt className="text-xs text-slate-500">{entry.label}</dt>
              </div>
            ))}
          </dl>
          <label className="inline-flex w-fit cursor-pointer items-center gap-2 text-sm text-slate-700">
            <input type="checkbox" checked={low} onChange={(event) => setLow(event.target.checked)} />
            Chỉ vật tư dưới mức tối thiểu
          </label>
          <DataTable<Row>
            tableId="inventory.overview.warehouse-stock"
            aria-label={`Tồn của ${warehouse.name}`}
            columns={columns}
            rows={rows}
            rowKey={(row) => row.id}
            className="min-h-0 flex-1"
            pagination={{ defaultPageSize: 10 }}
            empty={low ? 'Kho này không có vật tư nào dưới mức tối thiểu.' : 'Kho này chưa có tồn.'}
          />
        </SheetBody>
        <SheetFooter>
          <Button type="button" variant="outline" onClick={onClose}>Đóng</Button>
          <Button type="button" onClick={onOpenStock}>Mở Kho hàng <ArrowRight size={14} /></Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}

// ---------------------------------------------------------------- Khung phiếu kho

interface Lists {
  readonly requests: readonly OverviewRow[];
  /** Phiếu yêu cầu xuất đang chờ (có dòng), để cộng nhu cầu theo vật tư. */
  readonly requestDocuments: readonly StockDocument[];
  /** Việc đang chờ chính người xem, đúng tab "Chờ tôi xử lý" của hàng đợi Cần xử lý. */
  readonly queue: readonly QueueItem[];
  readonly mine: number;
  /** Nguồn của hàng đợi không tải được (danh sách có thể còn thiếu). */
  readonly queueWarning?: string;
}

export function InventoryOverview({ workspace, onNavigate, onOpenMovement, onOpenDocument, onStockChanged, onRefresh }: InventoryOverviewProps) {
  const permissions = useInventoryPermissions();
  const userLabel = useUserLabel();
  const capabilities = {
    canWriteTransactions: permissions.canWriteTransactions,
    canApproveDocuments: permissions.canApproveDocuments,
    canReverseDocuments: permissions.canReverseDocuments,
  };
  const viewer = useMemo(
    () => ({ canWriteTransactions: permissions.canWriteTransactions, canApproveDocuments: permissions.canApproveDocuments }),
    [permissions.canWriteTransactions, permissions.canApproveDocuments],
  );
  const [lists, setLists] = useState<Lists>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  const [quickDoc, setQuickDoc] = useState<StockDocument>();
  const [opening, setOpening] = useState<string>();
  const [quickWarehouse, setQuickWarehouse] = useState<{ code: string; onlyLow: boolean }>();

  const load = useCallback(async () => {
    setLoading(true);
    setError(undefined);
    try {
      const [requests, returns, queue] = await Promise.all([
        loadStockDocuments({ docTypes: [...ISSUE_REQUEST_TYPES], status: 'DRAFT', limit: 200 }),
        // Phiếu nhập trả nháp do Bán hàng yêu cầu: danh sách phụ, lỗi thì bỏ qua.
        loadStockDocuments({ docType: 'RECEIPT_SALES_RETURN', status: 'DRAFT', sourceType: 'crm_delivery', limit: 100 }).catch(() => ({ items: [] as StockDocument[] })),
        // Cùng nguồn và cùng cách dựng với màn Cần xử lý, để hai nơi cho cùng danh sách và cùng số việc.
        loadApprovalQueue(viewer),
      ]);
      // Khung này chỉ liệt kê phiếu kho cần duyệt của chính người xem; đề xuất, đơn mua xem ở Cần xử lý.
      const mine = queue.items.filter((item) => item.bucket === 'MINE' && (item.source.kind === 'DOCUMENT' || item.source.kind === 'ISSUE_REQUEST'));
      setLists({
        requests: [...requests.items, ...returns.items].map(rowFromDocument),
        requestDocuments: requests.items,
        queue: mine,
        mine: mineCount(queue.items),
        queueWarning: queueLoadWarning(queue.failed, undefined, queue.reasons),
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không tải được danh sách phiếu kho.');
    } finally {
      setLoading(false);
    }
  }, [viewer]);
  useEffect(() => {
    void load();
  }, [load]);

  const openDocument = async (id: string) => {
    setOpening(id);
    try {
      setQuickDoc(await loadStockDocument(id));
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'Không mở được chứng từ.');
    } finally {
      setOpening(undefined);
    }
  };

  /** Bấm một việc trong khung Cần xử lý: phiếu kho xem nhanh ngay tại đây, đề xuất và đơn mua mở đúng chỗ trong Cần xử lý. */
  const openQueueItem = (item: QueueItem) => {
    if (item.source.kind === 'DOCUMENT' || item.source.kind === 'ISSUE_REQUEST') void openDocument(item.source.document.id);
    else if (item.source.kind === 'PROPOSAL') goHash('#stock/proposals');
    else goHash(OVERVIEW_HASH.queue);
  };

  const warehouseName = useMemo(() => new Map(workspace.warehouses.map((warehouse) => [warehouse.code, warehouse.name])), [workspace.warehouses]);
  const queueColumns = useMemo<DataColumn<QueueItem>[]>(
    () => [
      {
        key: 'doc',
        header: 'Mã và nội dung',
        width: 260,
        minWidth: 190,
        sortValue: (row) => row.code,
        render: (row) => (
          <span className="flex flex-col">
            <span className="break-words text-sm font-semibold text-blue-700">{row.code}</span>
            <span className="break-words text-xs text-slate-500">{row.title}</span>
          </span>
        ),
      },
      { key: 'kind', header: 'Loại', width: 170, minWidth: 120, sortValue: (row) => QUEUE_KIND_LABEL[row.kind], render: (row) => <span className="text-slate-700">{QUEUE_KIND_LABEL[row.kind]}</span> },
      {
        key: 'creator',
        header: 'Người lập',
        width: 140,
        minWidth: 100,
        sortValue: (row) => (row.createdBy ? userLabel(row.createdBy) : ''),
        render: (row) => (row.createdBy ? userLabel(row.createdBy) : '—'),
      },
      { key: 'createdAt', header: 'Thời gian', width: 104, minWidth: 92, sortValue: (row) => row.createdAt, render: (row) => formatDate(row.createdAt) },
      {
        key: 'status',
        header: 'Trạng thái',
        width: 190,
        minWidth: 130,
        sortValue: (row) => row.statusLabel,
        render: (row) => (
          <span className="flex flex-col items-start gap-0.5">
            <QueueStatusBadge label={row.statusLabel} tone={row.tone} />
            <span className="break-words text-xs text-slate-500">{row.step}</span>
          </span>
        ),
      },
      {
        key: 'act',
        header: 'Thao tác',
        label: 'Thao tác',
        width: 110,
        minWidth: 96,
        sortValue: false,
        render: (row) => {
          const documentId = row.source.kind === 'DOCUMENT' || row.source.kind === 'ISSUE_REQUEST' ? row.source.document.id : undefined;
          const isDocument = documentId !== undefined;
          const approvable = row.source.kind === 'DOCUMENT' && row.source.document.status === 'PENDING' && permissions.canApproveDocuments;
          const busy = isDocument && opening === documentId;
          const label = approvable ? 'Duyệt' : isDocument ? 'Xem' : 'Mở';
          return (
            <Button
              type="button"
              variant={approvable ? 'default' : 'outline'}
              size="sm"
              disabled={busy}
              aria-label={approvable ? `Duyệt ${row.code}` : isDocument ? `Xem nhanh ${row.code}` : `Mở ${row.code} trong Cần xử lý`}
              onClick={(event) => {
                event.stopPropagation();
                openQueueItem(row);
              }}
            >
              {approvable ? <CircleCheck size={14} /> : <Eye size={14} />}
              {busy ? 'Đang mở…' : label}
            </Button>
          );
        },
      },
    ],
    // `openQueueItem` chỉ dùng hàm điều hướng và nạp chứng từ hiện tại; cột dựng lại khi người dùng hay trạng thái mở đổi là đủ.
    [userLabel, opening, permissions.canApproveDocuments],
  );

  // Số liệu
  const lowRows = useMemo(() => lowStockRows(workspace.stock, workspace.materials, workspace.warehouses), [workspace]);
  const summaries = useMemo(() => warehouseSummaries(workspace.warehouses, workspace.stock, workspace.materials), [workspace]);
  const totalAvailable = workspace.stock.reduce((sum, row) => sum + row.available, 0);
  const demandRows = useMemo(() => materialDemandRows(lists?.requestDocuments ?? [], workspace.stock, workspace.materials), [lists, workspace.stock, workspace.materials]);
  const shortDemand = demandRows.filter((row) => row.shortage > 0).length;
  const lowMaterials = new Set(lowRows.map((row) => row.materialCode)).size;
  const missingTasks = workspace.assets.filter((asset) => (asset.taskTemplate?.length ?? 0) === 0).length;
  const activeMaterials = workspace.materials.filter((material) => material.isActive !== false).length;

  // Hai khung chính cao bằng nhau và chiếm đúng phần màn hình còn lại (từ 1280px); hẹp hơn thì xếp một cột, trang cuộn.
  const gridRef = useRef<HTMLDivElement>(null);
  const [wide, setWide] = useState(false);
  useEffect(() => {
    const query = window.matchMedia('(min-width: 1280px)');
    const update = () => setWide(query.matches);
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  useEffect(() => {
    if (!wide && gridRef.current) {
      gridRef.current.style.height = '';
      gridRef.current.style.marginBottom = '';
    }
  }, [wide]);
  useFillViewportHeight(wide ? gridRef : { current: null }, 360, wide, 16);

  const changed = (document: StockDocument, message: string) => {
    toast.success(message);
    setQuickDoc(document);
    void load();
    if (document.status === 'POSTED') onStockChanged?.();
  };

  const lowColumns = useMemo<DataColumn<LowStockRow>[]>(
    () => [
      {
        key: 'material',
        header: 'Vật tư',
        width: 170,
        minWidth: 110,
        sortValue: (row) => row.materialCode,
        render: (row) => (
          <span className="flex flex-col">
            <span className="break-words text-sm font-semibold text-slate-800">{row.materialCode}</span>
            <span className="break-words text-xs text-slate-500">{row.materialName} · {warehouseName.get(row.warehouseCode) ?? row.warehouseCode}</span>
          </span>
        ),
      },
      { key: 'unit', header: 'ĐVT', width: 76, minWidth: 72, sortValue: (row) => row.unit, render: (row) => <span className="text-slate-600">{row.unit || '—'}</span> },
      { key: 'available', header: 'Còn', width: 72, minWidth: 64, align: 'right', sortValue: (row) => row.available, render: (row) => <span className="font-bold tabular-nums text-red-700">{formatNumber(row.available)}</span> },
      { key: 'min', header: 'Cần', width: 72, minWidth: 64, align: 'right', sortValue: (row) => row.minStock, render: (row) => <span className="tabular-nums text-slate-700">{formatNumber(row.minStock)}</span> },
      {
        key: 'buy',
        header: 'Thao tác',
        label: 'Thao tác',
        width: 96,
        minWidth: 90,
        sortValue: false,
        render: (row) => (
          <Button type="button" variant="outline" size="sm" aria-label={`Mua bổ sung ${row.materialCode}`} onClick={(event) => { event.stopPropagation(); goHash(OVERVIEW_HASH.purchaseOrders); }}>
            <ShoppingCart size={14} />
            Mua
          </Button>
        ),
      },
    ],
    [warehouseName],
  );

  const maxQuantity = Math.max(1, ...summaries.map((summary) => summary.quantity));
  const summaryOf = (code: string) => summaries.find((summary) => summary.warehouse.code === code);
  const quickSummary = quickWarehouse ? summaryOf(quickWarehouse.code) : undefined;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-col">
          <h1 className="m-0 text-xl font-bold tracking-tight text-slate-900">Tổng quan Kho &amp; Tài sản</h1>
          <span className="text-sm text-slate-500">Hôm nay, {formatDate(new Date())}</span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="ghost" onClick={() => { void load(); onRefresh?.(); }} disabled={loading}>
            <RotateCw size={14} className={loading ? 'animate-spin' : undefined} />
            {loading ? 'Đang làm mới…' : 'Làm mới'}
          </Button>
          <Button type="button" variant="outline" onClick={() => goHash(OVERVIEW_HASH.queue)}>
            <CircleCheck size={14} />
            Cần xử lý
            {lists && lists.mine > 0 ? <span className="rounded-full bg-amber-500 px-1.5 text-xs font-semibold tabular-nums text-white">{lists.mine}</span> : null}
          </Button>
          {onOpenMovement ? (
            <Button type="button" onClick={onOpenMovement}>
              <FilePlus2 size={14} />
              Lập phiếu nhập/xuất
            </Button>
          ) : null}
        </div>
      </div>

      <div className="grid grid-cols-2 divide-x divide-y divide-slate-100 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm lg:grid-cols-6 lg:divide-y-0">
        <Stat label="Tồn khả dụng" value={formatNumber(totalAvailable)} tone="slate" sub={`${formatNumber(activeMaterials)} mã vật tư · ${workspace.warehouses.length} kho`} onClick={() => goHash(OVERVIEW_HASH.warehouse)} />
        <Stat label="Dưới mức tối thiểu" value={formatNumber(lowRows.length)} tone={lowRows.length > 0 ? 'red' : 'green'} sub={lowRows.length === 0 ? 'Không có vật tư thiếu' : `${lowMaterials} vật tư cần bổ sung`} onClick={() => onNavigate('reorder')} />
        <Stat label="Chờ tôi xử lý" value={lists ? formatNumber(lists.mine) : '—'} tone={lists && lists.mine > 0 ? 'amber' : 'green'} sub={lists && lists.mine === 0 ? 'Không có việc chờ bạn' : 'Phiếu, đề xuất, đơn mua đang chờ bạn'} onClick={() => goHash(OVERVIEW_HASH.queue)} />
        <Stat label="Yêu cầu xuất từ đơn bán" value={lists ? formatNumber(lists.requests.length) : '—'} tone={lists && lists.requests.length > 0 ? 'blue' : 'green'} sub="Phiếu nháp Bán hàng gửi sang" onClick={() => goHash(OVERVIEW_HASH.requests)} />
        <Stat
          label="Nhu cầu vật tư"
          value={lists ? formatNumber(demandRows.length) : '—'}
          tone={shortDemand > 0 ? 'red' : demandRows.length > 0 ? 'blue' : 'green'}
          sub={!lists ? 'Đang tải' : demandRows.length === 0 ? 'Không có yêu cầu đang chờ' : shortDemand > 0 ? `${shortDemand} vật tư không đủ tồn` : 'Tồn đủ cho mọi yêu cầu'}
          onClick={() => goHash(OVERVIEW_HASH.requests)}
        />
        <Stat label="Vật tư lắp đặt" value={formatNumber(workspace.assets.length)} tone={missingTasks > 0 ? 'amber' : 'slate'} sub={missingTasks > 0 ? `${missingTasks} chưa có đầu việc` : 'Đều đã có đầu việc'} onClick={() => onNavigate('assets')} />
      </div>

      <div ref={gridRef} className="grid min-h-0 gap-4 xl:grid-cols-[minmax(0,1fr)_20rem] 2xl:grid-cols-[minmax(0,1fr)_24rem]">
        <div className="min-h-[28rem] xl:min-h-0">
          <Panel
            title="Phiếu kho cần duyệt"
            icon={<FilePlus2 size={16} className="text-slate-400" />}
            className="h-full"
            aside={lists ? <span className="rounded-full bg-amber-500 px-2 py-0.5 text-xs font-semibold tabular-nums text-white" aria-label={`${lists.queue.length} phiếu cần duyệt`}>{lists.queue.length}</span> : undefined}
          >
            {error ? (
              <div role="alert" className="m-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
                <span className="flex items-center gap-2"><TriangleAlert size={16} /> {error}</span>
                <Button type="button" variant="outline" size="sm" onClick={() => void load()}>Thử lại</Button>
              </div>
            ) : null}
            {lists?.queueWarning ? (
              <p role="alert" className="mx-3 mb-2 mt-0 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">{lists.queueWarning}</p>
            ) : null}
            <div role="tabpanel" className="flex min-h-0 flex-1 flex-col">
              <DataTable<QueueItem>
                tableId="inventory.overview.queue"
                aria-label="Phiếu kho cần duyệt"
                columns={queueColumns}
                rows={lists?.queue ?? []}
                rowKey={(row) => row.key}
                onRowClick={openQueueItem}
                loading={loading}
                className="min-h-0 flex-1"
                pagination={{ defaultPageSize: 10 }}
                empty="Không có phiếu kho nào cần duyệt."
                footerExtra={<Button type="button" variant="outline" size="sm" onClick={() => goHash(OVERVIEW_HASH.queue)}>Mở Cần xử lý <ArrowRight size={14} /></Button>}
              />
            </div>
          </Panel>
        </div>

        <div className="flex min-h-0 min-w-0 flex-col gap-4">
          <Panel title="Tồn theo kho" icon={<WarehouseIcon size={16} className="text-slate-400" />} aside={<span className="text-xs text-slate-500">{workspace.warehouses.length} kho</span>} className="max-h-[58%] shrink">
            {summaries.length === 0 ? (
              <Empty>Chưa có kho nào được thiết lập.</Empty>
            ) : (
              <ul className="m-0 min-h-0 flex-1 list-none overflow-y-auto p-0">
                {summaries.map((summary) => (
                  <li key={summary.warehouse.id} className="border-b border-slate-100 last:border-b-0">
                    <button type="button" className="flex w-full cursor-pointer flex-col gap-1 border-0 bg-transparent px-4 py-2 text-left hover:bg-slate-50" aria-label={`Xem nhanh ${summary.warehouse.name}`} onClick={() => setQuickWarehouse({ code: summary.warehouse.code, onlyLow: false })}>
                      <span className="flex items-center justify-between gap-2">
                        <span className="break-words text-sm font-semibold text-slate-900">{summary.warehouse.name}</span>
                        <span className="text-sm font-bold tabular-nums text-slate-900">{formatNumber(summary.quantity)}</span>
                      </span>
                      <span className="h-1.5 overflow-hidden rounded-full bg-slate-100"><span className="block h-full rounded-full bg-blue-500" style={{ width: `${(summary.quantity / maxQuantity) * 100}%` }} /></span>
                      <span className="flex flex-wrap items-center justify-between gap-x-3 text-xs text-slate-500">
                        <span>Mã {summary.warehouse.code} · {summary.items} danh mục</span>
                        {summary.belowMin > 0 ? <span className="font-semibold text-red-700">{summary.belowMin} dưới tối thiểu</span> : <span className="text-emerald-700">Đủ hàng</span>}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          <Panel title="Vật tư cần bổ sung" icon={<TriangleAlert size={16} className="text-slate-400" />} aside={
              <span className="flex items-center gap-3 text-xs text-slate-500">
                {lowRows.length} dòng
                <Button type="button" variant="outline" size="sm" onClick={() => onNavigate('reorder')}>
                  Xem tất cả <ArrowRight size={14} />
                </Button>
              </span>
            } className="min-h-0 flex-1">
            {lowRows.length === 0 ? (
              <Empty>Không có vật tư nào dưới mức tối thiểu.</Empty>
            ) : (
              <DataTable<LowStockRow>
                tableId="inventory.overview.low-stock"
                aria-label="Vật tư dưới mức tối thiểu"
                columns={lowColumns}
                rows={lowRows}
                rowKey={(row) => row.key}
                onRowClick={(row) => setQuickWarehouse({ code: row.warehouseCode, onlyLow: true })}
                className="min-h-0 flex-1"
                pagination={{ defaultPageSize: 10, pageSizeOptions: [10, 20, 50] }}
              />
            )}
          </Panel>
        </div>
      </div>

      {quickDoc ? (
        <StockDocumentDetail
          document={quickDoc}
          capabilities={capabilities}
          onEdit={(document) => { setQuickDoc(undefined); onOpenDocument(document.id); }}
          onChanged={changed}
          onClose={() => setQuickDoc(undefined)}
        />
      ) : null}
            {quickSummary && quickWarehouse ? (
        <WarehouseQuickView
          key={`${quickWarehouse.code}:${quickWarehouse.onlyLow}`}
          summary={quickSummary}
          workspace={workspace}
          onlyLow={quickWarehouse.onlyLow}
          onClose={() => setQuickWarehouse(undefined)}
          onOpenStock={() => { setQuickWarehouse(undefined); goHash(OVERVIEW_HASH.warehouse); }}
        />
      ) : null}
    </div>
  );
}
