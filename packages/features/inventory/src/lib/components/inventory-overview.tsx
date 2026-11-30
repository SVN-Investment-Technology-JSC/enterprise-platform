'use client';

import type { StockDocument } from '@enterprise-platform/contracts-inventory';
import { formatDate, toast } from '@enterprise-platform/shared-ui';
import { ArrowRight, ChevronRight, Eye, FilePlus2, RotateCw, TriangleAlert, Warehouse as WarehouseIcon } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  loadStockDocument,
  loadStockDocuments,
  loadStockMovements,
  type InventoryLedgerRow,
  type InventoryWorkspace,
} from '../inventory-api';
import { formatNumber } from '../inventory-labels';
import {
  OVERVIEW_TABS,
  lowStockRows,
  rowFromDocument,
  rowFromEntry,
  warehouseSummaries,
  type LowStockRow,
  type OverviewRow,
  type OverviewTab,
  type WarehouseSummary,
} from '../inventory-overview.model';
import { useInventoryPermissions } from '../inventory-permissions';
import { ISSUE_REQUEST_TYPES } from '../stock-document.model';
import { Button } from '../ui/button';
import { cn } from '../ui/cn';
import { DataTable, type DataColumn } from '../ui/data-table';
import { Sheet, SheetBody, SheetContent, SheetFooter, SheetHeader, SheetTitle } from '../ui/sheet';
import { useFillViewportHeight } from '../ui/use-fill-viewport';
import { MovementDetailDrawer } from './movement-detail-drawer';
import { StockDocumentDetail } from './stock-document-detail';
import { DocumentStatusBadge } from './stock-document-parts';

/**
 * Tổng quan Kho: một khung hình, không cuộn trang. Trên cùng là thanh số liệu bấm được; dưới là hai khung cao bằng nhau:
 * bên trái các phiếu kho (Chờ duyệt, Yêu cầu xuất từ đơn bán, Gần đây) có XEM NHANH ngay trên dòng; bên phải các kho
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
  readonly recent: readonly OverviewRow[];
  readonly pending: readonly OverviewRow[];
  readonly requests: readonly OverviewRow[];
  readonly pendingCount: number;
}

const DIRECTION_SIGN: Readonly<Record<OverviewRow['direction'], string>> = { in: '+', out: '−', transfer: '⇄ ', adjust: '± ' };
const DIRECTION_TONE: Readonly<Record<OverviewRow['direction'], string>> = { in: 'text-emerald-700', out: 'text-red-700', transfer: 'text-blue-700', adjust: 'text-amber-700' };

export function InventoryOverview({ workspace, ledger, onNavigate, onOpenMovement, onOpenDocument, onStockChanged, onRefresh }: InventoryOverviewProps) {
  const permissions = useInventoryPermissions();
  const capabilities = {
    canWriteTransactions: permissions.canWriteTransactions,
    canApproveDocuments: permissions.canApproveDocuments,
    canReverseDocuments: permissions.canReverseDocuments,
  };
  const [lists, setLists] = useState<Lists>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  const [tab, setTab] = useState<OverviewTab>();
  const [quickDoc, setQuickDoc] = useState<StockDocument>();
  const [legacyRow, setLegacyRow] = useState<InventoryLedgerRow>();
  const [opening, setOpening] = useState<string>();
  const [quickWarehouse, setQuickWarehouse] = useState<{ code: string; onlyLow: boolean }>();

  const load = useCallback(async () => {
    setLoading(true);
    setError(undefined);
    try {
      const [recent, pending, requests, returns] = await Promise.all([
        loadStockMovements({ limit: 200 }),
        loadStockMovements({ status: 'PENDING', limit: 200 }),
        loadStockDocuments({ docTypes: [...ISSUE_REQUEST_TYPES], status: 'DRAFT', limit: 200 }),
        // Phiếu nhập trả nháp do Bán hàng yêu cầu: danh sách phụ, lỗi thì bỏ qua.
        loadStockDocuments({ docType: 'RECEIPT_SALES_RETURN', status: 'DRAFT', sourceType: 'crm_delivery', limit: 100 }).catch(() => ({ items: [] as StockDocument[] })),
      ]);
      setLists({
        recent: recent.rows.map(rowFromEntry),
        pending: pending.rows.map(rowFromEntry),
        requests: [...requests.items, ...returns.items].map(rowFromDocument),
        pendingCount: recent.pendingCount,
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không tải được danh sách phiếu kho.');
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  // Tab mở sẵn: việc đang chờ trước, không có thì phiếu gần đây. Chỉ chọn một lần; người dùng chọn rồi thì giữ.
  const activeTab: OverviewTab = tab ?? (lists ? (lists.pending.length > 0 ? 'pending' : lists.requests.length > 0 ? 'requests' : 'recent') : 'pending');
  const rows = lists?.[activeTab] ?? [];

  const openRow = async (row: OverviewRow) => {
    if (row.kind === 'document') {
      setOpening(row.id);
      try {
        setQuickDoc(await loadStockDocument(row.id));
      } catch (cause) {
        toast.error(cause instanceof Error ? cause.message : 'Không mở được chứng từ.');
      } finally {
        setOpening(undefined);
      }
      return;
    }
    const entry = ledger.find((item) => item.id === row.id);
    if (entry) setLegacyRow(entry);
    else onNavigate('transactions');
  };

  const warehouseName = useMemo(() => new Map(workspace.warehouses.map((warehouse) => [warehouse.code, warehouse.name])), [workspace.warehouses]);
  const unitByCode = useMemo(() => new Map(workspace.materials.map((material) => [material.code, material.unit])), [workspace.materials]);
  /** Đơn vị của dòng: có sẵn từ chứng từ; dòng gộp từ máy chủ chỉ biết mặt hàng đầu nên chỉ tin khi phiếu có một dòng. */
  const unitOf = (row: OverviewRow): string | undefined => row.unit ?? (row.lineCount === 1 && row.materialCode ? unitByCode.get(row.materialCode) : undefined);
  const columns = useMemo<DataColumn<OverviewRow>[]>(
    () => [
      {
        key: 'doc',
        header: 'Chứng từ',
        width: 250,
        minWidth: 190,
        sortValue: (row) => row.occurredAt,
        render: (row) => (
          <span className="flex flex-col">
            <span className="break-words text-sm font-semibold text-blue-700">{row.code}</span>
            <span className="break-words text-xs text-slate-500">{row.typeLabel} · {formatDate(row.date)}</span>
            {row.sourceType !== 'manual' ? <span className="break-words text-xs text-slate-500">Nguồn: {row.sourceLabel}</span> : null}
          </span>
        ),
      },
      {
        key: 'warehouse',
        header: 'Kho',
        width: 120,
        minWidth: 90,
        sortValue: (row) => row.warehouseCode,
        render: (row) => (
          <span className="flex flex-col">
            <span className="break-words">{warehouseName.get(row.warehouseCode) ?? row.warehouseCode}</span>
            {row.targetWarehouseCode ? <span className="break-words text-xs text-slate-500">→ {warehouseName.get(row.targetWarehouseCode) ?? row.targetWarehouseCode}</span> : null}
          </span>
        ),
      },
      {
        key: 'item',
        header: 'Vật tư',
        width: 220,
        minWidth: 150,
        sortValue: (row) => row.materialCode,
        render: (row) =>
          row.materialCode ? (
            <span className="flex flex-col">
              <span className="break-words font-medium">{row.materialCode}{row.lineCount > 1 ? <span className="font-normal text-slate-500"> +{row.lineCount - 1} dòng</span> : null}</span>
              {row.materialName ? <span className="break-words text-xs text-slate-500">{row.materialName}</span> : null}
            </span>
          ) : (
            <span className="text-slate-400">—</span>
          ),
      },
      {
        key: 'qty',
        header: 'Số lượng',
        width: 104,
        minWidth: 92,
        align: 'right',
        sortValue: (row) => row.quantityTotal,
        render: (row) =>
          row.unitMixed ? (
            <span className="text-slate-400" title="Phiếu có nhiều đơn vị tính, xem chi tiết">—</span>
          ) : (
            <span className={cn('font-semibold tabular-nums', DIRECTION_TONE[row.direction])}>{DIRECTION_SIGN[row.direction]}{formatNumber(Math.abs(row.quantityTotal))}</span>
          ),
      },
      {
        key: 'unit',
        header: 'ĐVT',
        width: 80,
        minWidth: 72,
        sortValue: (row) => unitOf(row) ?? '',
        render: (row) => (row.unitMixed ? <span className="text-slate-500">nhiều ĐVT</span> : <span className="text-slate-600">{unitOf(row) || '—'}</span>),
      },
      { key: 'status', header: 'Trạng thái', width: 120, minWidth: 108, sortValue: (row) => row.status, render: (row) => <DocumentStatusBadge status={row.status} /> },
      {
        key: 'view',
        header: 'Xem nhanh',
        label: 'Thao tác',
        width: 104,
        minWidth: 96,
        sortValue: false,
        render: (row) => (
          <Button type="button" variant="outline" size="sm" disabled={opening === row.id} aria-label={`Xem nhanh ${row.code}`} onClick={(event) => { event.stopPropagation(); void openRow(row); }}>
            <Eye size={14} />
            {opening === row.id ? 'Đang mở…' : 'Xem'}
          </Button>
        ),
      },
    ],
    // `openRow` đổi mỗi lần dựng nhưng chỉ dùng sổ cái và hàm điều hướng hiện tại; cột dựng lại khi sổ cái đổi là đủ.
    [warehouseName, unitByCode, opening, ledger],
  );

  // Số liệu
  const lowRows = useMemo(() => lowStockRows(workspace.stock, workspace.materials, workspace.warehouses), [workspace]);
  const summaries = useMemo(() => warehouseSummaries(workspace.warehouses, workspace.stock, workspace.materials), [workspace]);
  const totalAvailable = workspace.stock.reduce((sum, row) => sum + row.available, 0);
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
          {onOpenMovement ? (
            <Button type="button" onClick={onOpenMovement}>
              <FilePlus2 size={14} />
              Lập phiếu nhập/xuất
            </Button>
          ) : null}
        </div>
      </div>

      <div className="grid grid-cols-2 divide-x divide-y divide-slate-100 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm lg:grid-cols-5 lg:divide-y-0">
        <Stat label="Tồn khả dụng" value={formatNumber(totalAvailable)} tone="slate" sub={`${formatNumber(activeMaterials)} mã vật tư · ${workspace.warehouses.length} kho`} onClick={() => onNavigate('stock')} />
        <Stat label="Dưới mức tối thiểu" value={formatNumber(lowRows.length)} tone={lowRows.length > 0 ? 'red' : 'green'} sub={lowRows.length === 0 ? 'Không có vật tư thiếu' : `${lowMaterials} vật tư cần bổ sung`} onClick={() => onNavigate('reorder')} />
        <Stat label="Chờ duyệt" value={lists ? formatNumber(lists.pendingCount) : '—'} tone={lists && lists.pendingCount > 0 ? 'amber' : 'green'} sub={permissions.canApproveDocuments ? 'Bạn có quyền duyệt' : 'Chờ người có quyền duyệt'} onClick={() => setTab('pending')} />
        <Stat label="Yêu cầu xuất từ đơn bán" value={lists ? formatNumber(lists.requests.length) : '—'} tone={lists && lists.requests.length > 0 ? 'blue' : 'green'} sub="Phiếu nháp Bán hàng gửi sang" onClick={() => setTab('requests')} />
        <Stat label="Vật tư lắp đặt" value={formatNumber(workspace.assets.length)} tone={missingTasks > 0 ? 'amber' : 'slate'} sub={missingTasks > 0 ? `${missingTasks} chưa có đầu việc` : 'Đều đã có đầu việc'} onClick={() => onNavigate('assets')} />
      </div>

      <div ref={gridRef} className="grid min-h-0 gap-4 xl:grid-cols-[minmax(0,1fr)_20rem] 2xl:grid-cols-[minmax(0,1fr)_24rem]">
        <div className="min-h-[28rem] xl:min-h-0">
          <Panel
            title="Phiếu kho"
            icon={<FilePlus2 size={16} className="text-slate-400" />}
            className="h-full"
            aside={
              <div role="tablist" aria-label="Nhóm phiếu" className="flex flex-wrap gap-1 rounded-lg bg-slate-100 p-1">
                {OVERVIEW_TABS.map((entry) => {
                  const count = entry.id === 'pending' ? (lists?.pendingCount ?? lists?.pending.length) : lists?.[entry.id].length;
                  return (
                    <button
                      key={entry.id}
                      type="button"
                      role="tab"
                      aria-selected={activeTab === entry.id}
                      className={cn('inline-flex cursor-pointer items-center gap-1.5 rounded-md border-0 px-2.5 py-1 text-xs font-semibold transition-colors', activeTab === entry.id ? 'bg-white text-slate-900 shadow-sm' : 'bg-transparent text-slate-600 hover:text-slate-900')}
                      onClick={() => setTab(entry.id)}
                    >
                      {entry.label}
                      {count !== undefined && entry.id !== 'recent' ? <span className={cn('rounded-full px-1.5 text-xs tabular-nums', activeTab === entry.id ? 'bg-blue-600 text-white' : 'bg-slate-200 text-slate-700')}>{count}</span> : null}
                    </button>
                  );
                })}
              </div>
            }
          >
            {error ? (
              <div role="alert" className="m-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
                <span className="flex items-center gap-2"><TriangleAlert size={16} /> {error}</span>
                <Button type="button" variant="outline" size="sm" onClick={() => void load()}>Thử lại</Button>
              </div>
            ) : null}
            <div role="tabpanel" className="flex min-h-0 flex-1 flex-col">
              <DataTable<OverviewRow>
                tableId={`inventory.overview.documents.${activeTab}`}
                aria-label="Danh sách phiếu kho"
                columns={columns}
                rows={rows}
                rowKey={(row) => `${row.kind}:${row.id}`}
                onRowClick={(row) => void openRow(row)}
                loading={loading}
                className="min-h-0 flex-1"
                pagination={{ defaultPageSize: 10 }}
                empty={activeTab === 'pending' ? 'Không có phiếu nào đang chờ duyệt.' : activeTab === 'requests' ? 'Chưa có yêu cầu xuất nào từ đơn bán.' : 'Chưa có phiếu kho nào.'}
                footerExtra={<Button type="button" variant="outline" size="sm" onClick={() => onNavigate('transactions')}>Mở Xuất/nhập kho <ArrowRight size={14} /></Button>}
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
      {legacyRow ? <MovementDetailDrawer transaction={legacyRow} workspace={workspace} ledger={ledger} onClose={() => setLegacyRow(undefined)} onSelectTransaction={setLegacyRow} /> : null}
      {quickSummary && quickWarehouse ? (
        <WarehouseQuickView
          key={`${quickWarehouse.code}:${quickWarehouse.onlyLow}`}
          summary={quickSummary}
          workspace={workspace}
          onlyLow={quickWarehouse.onlyLow}
          onClose={() => setQuickWarehouse(undefined)}
          onOpenStock={() => { setQuickWarehouse(undefined); onNavigate('stock'); }}
        />
      ) : null}
    </div>
  );
}
