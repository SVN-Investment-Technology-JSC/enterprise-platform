'use client';

import {
  STOCK_MOVEMENT_CATEGORIES,
  type InventoryTradeCatalog,
  type QualityStatus,
  type SerialStockState,
  type StockApprovalReport,
  type StockApprovalReportRow,
  type StockDocumentStatus,
  type StockDocumentType,
  type StockMovementBreakdownRow,
  type StockMovementCategory,
  type StockMovementLine,
  type StockMovementReport,
  type StockMovementSummaryRow,
  type StockReport,
  type StockReportGroupBy,
  type StockReportLotRow,
  type StockReportSerialRow,
  type StockReportWarehouseRow,
  type Warehouse,
} from '@enterprise-platform/contracts-inventory';
import { formatDate, toast } from '@enterprise-platform/shared-ui';
import { FileSpreadsheet, RotateCw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { cn } from '../ui/cn';
import { DataTable, type DataColumn } from '../ui/data-table';
import { FillCard } from '../ui/fill-card';
import { FilterBar, FilterChips, FilterDateRange, FilterSearch, FilterSelect } from '../ui/filter-bar';
import { usePersistedPageSize } from '../ui/use-page-size';
import { loadApprovalReport, loadMovementReport, loadStockReport } from '../inventory-api';
import { QUALITY_STATUS_LABEL, formatDateTime, formatNumber } from '../inventory-labels';
import {
  MAX_EXPORT_ROWS,
  MOVEMENT_CATEGORY_LABEL,
  SERIAL_STOCK_STATE_LABEL,
  STOCK_QUANTITY_LABEL,
  approvalReportSheet,
  downloadReportSheets,
  loadAllPages,
  movementReportSheets,
  stockReportSheet,
  todayInVietnam,
} from '../inventory-reports.model';
import { STOCK_DOCUMENT_STATUS_LABEL, STOCK_DOCUMENT_TYPE_LABEL } from '../stock-document.model';
import { DocumentStatusBadge, errorMessage } from './stock-document-parts';
import { useUserLabel } from '../user-names';
import { useInventoryPermissions } from '../inventory-permissions';
import { Button } from '../ui/button';

type ReportView = 'WAREHOUSE' | 'LOT' | 'SERIAL' | 'MOVEMENTS' | 'APPROVALS';

const VIEWS: readonly { id: ReportView; label: string }[] = [
  { id: 'WAREHOUSE', label: 'Tồn theo kho' },
  { id: 'LOT', label: 'Tồn theo lô' },
  { id: 'SERIAL', label: 'Tồn theo serial' },
  { id: 'MOVEMENTS', label: 'Nhập xuất' },
  { id: 'APPROVALS', label: 'Lịch sử duyệt' },
];

const PAGE_SIZES = [10, 20, 50, 100] as const;
/** Báo cáo xem nhiều dòng một lượt: mặc định 50 dòng mỗi trang (cũ), nhớ lựa chọn theo từng bảng. */
const DEFAULT_PAGE_SIZE = 50;

/** Bộ lọc phân loại của báo cáo tồn: phân loại hàng hóa và dịch vụ khai trong Cài đặt, bỏ trùng. */
function categoryFilterOptions(catalog?: InventoryTradeCatalog) {
  const names = [...new Set([...(catalog?.goodsCategories ?? []), ...(catalog?.serviceCategories ?? [])])];
  return [{ value: '', label: 'Mọi phân loại' }, ...names.map((value) => ({ value, label: value }))];
}

const QUALITY_OPTIONS = [
  { value: '', label: 'Mọi chất lượng' },
  ...(Object.keys(QUALITY_STATUS_LABEL) as QualityStatus[]).map((value) => ({
    value,
    label: QUALITY_STATUS_LABEL[value],
  })),
];

const EXPIRY_OPTIONS = [
  { value: '', label: 'Mọi hạn dùng' },
  { value: '0', label: 'Đã hết hạn' },
  { value: '30', label: 'Hết hạn trong 30 ngày' },
  { value: '60', label: 'Hết hạn trong 60 ngày' },
  { value: '90', label: 'Hết hạn trong 90 ngày' },
  { value: '180', label: 'Hết hạn trong 180 ngày' },
];

const STOCK_STATE_OPTIONS = [
  { value: 'ALL', label: 'Mọi trạng thái kho' },
  ...(Object.keys(SERIAL_STOCK_STATE_LABEL) as SerialStockState[]).map((value) => ({
    value,
    label: SERIAL_STOCK_STATE_LABEL[value],
  })),
];

const MOVEMENT_CATEGORY_OPTIONS = [
  { value: '', label: 'Mọi nhóm nhập xuất' },
  ...STOCK_MOVEMENT_CATEGORIES.map((value) => ({ value, label: MOVEMENT_CATEGORY_LABEL[value] })),
];

const DOC_TYPE_OPTIONS = [
  { value: '', label: 'Mọi loại chứng từ' },
  ...(Object.keys(STOCK_DOCUMENT_TYPE_LABEL) as StockDocumentType[]).map((value) => ({
    value,
    label: STOCK_DOCUMENT_TYPE_LABEL[value],
  })),
];

/** Loại chứng từ phải qua người duyệt; nhập mua, xuất dự án chỉ khi không có chứng từ nguồn (ISS-BE-006). */
const APPROVAL_DOC_TYPES: readonly StockDocumentType[] = [
  'ADJUSTMENT',
  'RECEIPT_OTHER',
  'ISSUE_OTHER',
  'RECEIPT_PURCHASE',
  'ISSUE_PROJECT',
];
const APPROVAL_TYPE_OPTIONS = [
  { value: '', label: 'Mọi chứng từ phải duyệt' },
  ...APPROVAL_DOC_TYPES.map((value) => ({ value, label: STOCK_DOCUMENT_TYPE_LABEL[value] })),
];
const STATUS_OPTIONS = [
  { value: '', label: 'Mọi trạng thái' },
  ...(Object.keys(STOCK_DOCUMENT_STATUS_LABEL) as StockDocumentStatus[]).map((value) => ({
    value,
    label: STOCK_DOCUMENT_STATUS_LABEL[value],
  })),
];

/** Giá trị trễ một nhịp gõ, để ô tìm không gọi API theo từng ký tự. */
function useDebounced<T>(value: T, delay = 400): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return debounced;
}

function warehouseOptions(warehouses: readonly Warehouse[]) {
  return [
    { value: '', label: 'Mọi kho' },
    ...warehouses.map((item) => ({ value: item.code, label: `${item.code} - ${item.name}` })),
  ];
}

// ---------------------------------------------------------------- Ô dùng chung của cột

const CODE = 'break-words text-sm font-semibold text-slate-800';
const SUB = 'break-words text-xs text-slate-500';

/** Hai dòng trong một ô: dòng chính (mã) và dòng phụ (tên, ghi chú). */
function TwoLine({ main, sub }: { main: ReactNode; sub?: ReactNode }) {
  return (
    <span className="flex flex-col">
      <span className={CODE}>{main}</span>
      {sub ? <span className={SUB}>{sub}</span> : null}
    </span>
  );
}

/** Người thực hiện: bản ghi chỉ có id người dùng nên tra tên trong danh bạ; không tra được thì hiện 8 ký tự đầu. */
function Actor({ id, at }: { id?: string; at?: string }) {
  const userName = useUserLabel();
  if (!id && !at) return <>—</>;
  return (
    <span className="flex flex-col">
      <span>{at ? formatDateTime(at) : '—'}</span>
      {id ? (
        <span className={SUB} title={id}>
          {userName(id)}
        </span>
      ) : null}
    </span>
  );
}

/** Cột số lượng hoặc giá trị: căn phải, số tabular, định dạng số Việt. Số âm hiện đỏ. */
function numberColumn<TRow extends object>(
  header: string,
  key: keyof TRow & string,
  width = 100,
  minWidth = 84,
  /** Cột chỉ là số đếm hoặc giá, không tô đỏ số âm. */
  plain = false,
): DataColumn<TRow> {
  return {
    key,
    header,
    width,
    minWidth,
    align: 'right',
    sortValue: (row) => row[key],
    render: (row) => {
      const value = row[key] as unknown as number;
      return <span className={cn('tabular-nums', !plain && value < 0 && 'text-red-700')}>{formatNumber(value)}</span>;
    },
  };
}

function materialColumn<TRow extends { materialCode: string; materialName: string }>(width = 230, minWidth = 150): DataColumn<TRow> {
  return {
    key: 'material',
    header: 'Vật tư',
    width,
    minWidth,
    sortValue: (row) => row.materialCode,
    render: (row) => <TwoLine main={row.materialCode} sub={row.materialName} />,
  };
}

const text = (value?: string) => value || '—';

/** Cột ĐVT riêng (chữ căn trái, sắp xếp được), đứng ngay sau cột số lượng: không ghép số với đơn vị trong một ô. */
function unitColumn<TRow extends { unit?: string }>(): DataColumn<TRow> {
  return { key: 'unit', header: 'ĐVT', label: 'Đơn vị tính', width: 72, minWidth: 68, sortValue: (row) => row.unit, render: (row) => text(row.unit) };
}

// ---------------------------------------------------------------- Khung của màn Báo cáo

interface ReportFrameProps {
  readonly view: ReportView;
  readonly onView: (view: ReportView) => void;
  readonly loading: boolean;
  readonly exporting: boolean;
  readonly onReload: () => void;
  readonly onExport: () => void;
  /** Các ô lọc trong thanh lọc chuẩn. */
  readonly filters: ReactNode;
  /** Thanh số liệu tổng (một hàng). */
  readonly stats?: ReactNode;
  readonly error?: string;
  readonly children: ReactNode;
}

/**
 * Khung một màn hình của Báo cáo kho: tiêu đề, năm tab con và nút Tải lại, Xuất Excel ở một hàng; thanh lọc chuẩn; thanh
 * số liệu tổng; bảng chiếm phần còn lại (chỉ thân bảng cuộn, chân phân trang luôn thấy).
 */
function ReportFrame(props: ReportFrameProps) {
  return (
    <FillCard minHeight={420}>
      <header className="flex flex-none flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-slate-200 px-4 py-3">
        <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
          <h2 className="m-0 text-base font-bold tracking-tight text-slate-900">Báo cáo kho</h2>
          <div role="tablist" aria-label="Loại báo cáo" className="flex flex-wrap gap-1">
            {VIEWS.map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={props.view === item.id}
                className={cn(
                  'inline-flex h-9 cursor-pointer items-center rounded-md border-0 px-3 text-sm font-medium',
                  props.view === item.id ? 'bg-primary font-semibold text-primary-foreground' : 'bg-transparent text-slate-600 hover:bg-slate-100 hover:text-slate-900',
                )}
                onClick={() => props.onView(item.id)}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>
        <div className="flex flex-none items-center gap-2">
          <Button type="button" variant="outline" size="lg" onClick={props.onReload} disabled={props.loading}>
            <RotateCw size={15} /> Tải lại
          </Button>
          <Button type="button" variant="outline" size="lg" onClick={props.onExport} disabled={props.exporting}>
            <FileSpreadsheet size={15} /> {props.exporting ? 'Đang xuất...' : 'Xuất Excel'}
          </Button>
        </div>
      </header>
      <FilterBar className="flex-none">{props.filters}</FilterBar>
      {props.stats}
      {props.error ? (
        <p role="alert" className="m-0 flex-none border-b border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-700">
          {props.error}
        </p>
      ) : null}
      <div className="flex min-h-0 flex-1 flex-col">{props.children}</div>
    </FillCard>
  );
}

interface Stat {
  readonly label: string;
  readonly value: number;
  /** Tô vàng khi khác 0 (ví dụ hàng chờ kiểm định). */
  readonly warn?: boolean;
}

/** Thanh số liệu tổng gọn một hàng, cùng kiểu thanh số liệu ở Tổng quan Kho: số lớn kèm tên. Tổng của cả tập đã lọc. */
function StatBar({ stats }: { readonly stats: readonly Stat[] }) {
  return (
    <div role="group" aria-label="Số liệu tổng của tập đã lọc" className="flex flex-none divide-x divide-slate-100 border-b border-slate-200 bg-white">
      {stats.map((stat) => (
        <div key={stat.label} className="flex min-w-0 flex-auto items-center gap-2 px-3 py-2 2xl:px-4">
          <span className={cn('text-xl font-bold leading-none tabular-nums', stat.warn && stat.value ? 'text-amber-700' : 'text-slate-900')}>{formatNumber(stat.value)}</span>
          <span className="min-w-0 break-words text-xs leading-snug text-slate-500">{stat.label}</span>
        </div>
      ))}
    </div>
  );
}

/** Phân trang ở máy chủ cho một bảng: số trang, số dòng mỗi trang (nhớ theo bảng). */
function useServerPaging(tableId: string) {
  const [page, setPage] = useState(1);
  const [pageSize, rememberPageSize] = usePersistedPageSize(tableId, PAGE_SIZES, DEFAULT_PAGE_SIZE);
  const setPageSize = useCallback(
    (next: number) => {
      rememberPageSize(next);
      setPage(1);
    },
    [rememberPageSize],
  );
  return { page, setPage, pageSize, setPageSize };
}

const SORT_NOTE = 'Sắp xếp trong trang đang xem';

/**
 * Báo cáo kho (T7-09): tồn theo kho, lô, serial với bốn loại tồn; nhập xuất theo
 * kỳ; lịch sử chứng từ phải duyệt. Mỗi bảng xuất được Excel toàn bộ tập đã lọc.
 *
 * Cả màn vừa một khung hình (`FillCard`); dữ liệu phân trang ở máy chủ (`pagination.controlled`), bấm tiêu đề cột sắp
 * xếp các dòng của trang đang xem.
 */
export function InventoryReports({
  warehouses,
  catalog,
}: {
  warehouses: readonly Warehouse[];
  /** Danh mục phân loại khai trong Cài đặt, dùng cho bộ lọc báo cáo tồn. */
  catalog?: InventoryTradeCatalog;
}) {
  const [view, setView] = useState<ReportView>('WAREHOUSE');
  if (view === 'MOVEMENTS') return <MovementReportView view={view} onView={setView} warehouses={warehouses} />;
  if (view === 'APPROVALS') return <ApprovalReportView view={view} onView={setView} warehouses={warehouses} />;
  return <StockReportView key={view} view={view} onView={setView} groupBy={view} warehouses={warehouses} catalog={catalog} />;
}

// ---------------------------------------------------------------- Tồn theo kho, lô, serial

interface StockFilters {
  search: string;
  category: string;
  warehouseCode: string;
  expiringWithinDays: string;
  qualityStatus: string;
  stockState: string;
  includeZero: boolean;
}

const INITIAL_STOCK_FILTERS: StockFilters = {
  search: '',
  category: '',
  warehouseCode: '',
  expiringWithinDays: '',
  qualityStatus: '',
  stockState: 'IN_STOCK',
  includeZero: false,
};

/** Tiêu đề cột "Chờ kiểm định": tên đầy đủ (kèm "không đạt") nằm ở chú thích và thanh số liệu, để tiêu đề cột không cao quá hai dòng. */
const BLOCKED_HEADER = <span title={STOCK_QUANTITY_LABEL.blocked}>Chờ kiểm định</span>;

/** Cột giá vốn / thành tiền theo giá vốn: bị bỏ khỏi bảng khi người xem không có `inventory.cost.read` (API cũng đã bỏ các trường này). */
const COST_COLUMN_KEYS: ReadonlySet<string> = new Set(['avgCost', 'stockValue', 'unitCost', 'value', 'valueIn', 'valueOut', 'costAmount', 'differenceValue']);

export function visibleReportColumns<TRow>(columns: readonly DataColumn<TRow>[], canReadCost: boolean): readonly DataColumn<TRow>[] {
  return canReadCost ? columns : columns.filter((column) => !COST_COLUMN_KEYS.has(column.key));
}

const WAREHOUSE_COLUMNS: readonly DataColumn<StockReportWarehouseRow>[] = [
  {
    key: 'warehouse',
    header: 'Kho',
    width: 130,
    minWidth: 96,
    sortValue: (row) => row.warehouseCode,
    render: (row) => <TwoLine main={row.warehouseCode} sub={row.warehouseName} />,
  },
  materialColumn<StockReportWarehouseRow>(200, 126),
  { key: 'category', header: 'Phân loại', width: 110, minWidth: 88, sortValue: (row) => row.category, render: (row) => text(row.category) },
  numberColumn<StockReportWarehouseRow>(STOCK_QUANTITY_LABEL.onHand, 'onHand', 106, 104),
  numberColumn<StockReportWarehouseRow>(STOCK_QUANTITY_LABEL.reserved, 'reserved', 90, 84),
  { ...numberColumn<StockReportWarehouseRow>('', 'blocked', 124, 112), header: BLOCKED_HEADER, label: STOCK_QUANTITY_LABEL.blocked },
  numberColumn<StockReportWarehouseRow>(STOCK_QUANTITY_LABEL.available, 'available', 100, 96),
  unitColumn<StockReportWarehouseRow>(),
  numberColumn<StockReportWarehouseRow>('Giá bình quân', 'avgCost', 112, 108, true),
  numberColumn<StockReportWarehouseRow>('Giá trị tồn', 'stockValue', 140, 132, true),
];

const LOT_COLUMNS: readonly DataColumn<StockReportLotRow>[] = [
  materialColumn<StockReportLotRow>(240, 136),
  { key: 'lotNo', header: 'Số lô', width: 130, minWidth: 90, sortValue: (row) => row.lotNo, render: (row) => row.lotNo },
  {
    key: 'warehouse',
    header: 'Kho',
    width: 140,
    minWidth: 96,
    sortValue: (row) => row.warehouseCode,
    render: (row) => <TwoLine main={row.warehouseCode} sub={row.warehouseName} />,
  },
  {
    key: 'expiry',
    header: 'Hạn dùng',
    width: 150,
    minWidth: 120,
    sortValue: (row) => row.expiresOn,
    render: (row) =>
      row.expiresOn ? (
        <span className="flex flex-col">
          <span>{formatDate(row.expiresOn)}</span>
          {row.daysToExpiry === undefined ? null : (
            <span className={cn('text-xs', row.daysToExpiry < 0 ? 'text-red-700' : 'text-slate-500')}>
              {row.daysToExpiry < 0 ? `Đã hết hạn ${-row.daysToExpiry} ngày` : `Còn ${row.daysToExpiry} ngày`}
            </span>
          )}
        </span>
      ) : (
        '—'
      ),
  },
  {
    key: 'quality',
    header: 'Chất lượng',
    width: 130,
    minWidth: 100,
    sortValue: (row) => QUALITY_STATUS_LABEL[row.qualityStatus],
    render: (row) => QUALITY_STATUS_LABEL[row.qualityStatus],
  },
  numberColumn<StockReportLotRow>(STOCK_QUANTITY_LABEL.onHand, 'onHand', 106, 104),
  numberColumn<StockReportLotRow>(STOCK_QUANTITY_LABEL.reserved, 'reserved', 90, 84),
  { ...numberColumn<StockReportLotRow>('', 'blocked', 124, 112), header: BLOCKED_HEADER, label: STOCK_QUANTITY_LABEL.blocked },
  numberColumn<StockReportLotRow>(STOCK_QUANTITY_LABEL.available, 'available', 100, 96),
  unitColumn<StockReportLotRow>(),
];

const SERIAL_COLUMNS: readonly DataColumn<StockReportSerialRow>[] = [
  materialColumn<StockReportSerialRow>(260, 160),
  { key: 'serial', header: 'Serial', width: 200, minWidth: 130, sortValue: (row) => row.serialNumber, render: (row) => row.serialNumber },
  { key: 'warehouse', header: 'Kho', width: 120, minWidth: 90, sortValue: (row) => row.warehouseCode, render: (row) => text(row.warehouseCode) },
  {
    key: 'stockState',
    header: 'Trạng thái kho',
    width: 150,
    minWidth: 110,
    sortValue: (row) => (row.stockState ? SERIAL_STOCK_STATE_LABEL[row.stockState] : undefined),
    render: (row) => (row.stockState ? SERIAL_STOCK_STATE_LABEL[row.stockState] : '—'),
  },
  {
    key: 'quality',
    header: 'Chất lượng',
    width: 140,
    minWidth: 100,
    sortValue: (row) => QUALITY_STATUS_LABEL[row.qualityStatus],
    render: (row) => QUALITY_STATUS_LABEL[row.qualityStatus],
  },
  { key: 'updatedAt', header: 'Cập nhật', width: 160, minWidth: 130, sortValue: (row) => row.updatedAt, render: (row) => formatDateTime(row.updatedAt) },
];

function StockReportView({
  view,
  onView,
  groupBy,
  warehouses,
  catalog,
}: {
  view: ReportView;
  onView: (view: ReportView) => void;
  groupBy: StockReportGroupBy;
  warehouses: readonly Warehouse[];
  catalog?: InventoryTradeCatalog;
}) {
  const { canReadCost } = useInventoryPermissions();
  const categoryOptions = useMemo(() => categoryFilterOptions(catalog), [catalog]);
  const warehouseChoices = useMemo(() => warehouseOptions(warehouses), [warehouses]);
  const [filters, setFilters] = useState<StockFilters>(INITIAL_STOCK_FILTERS);
  const { page, setPage, pageSize, setPageSize } = useServerPaging(`inventory.reports.${groupBy.toLowerCase()}`);
  const [report, setReport] = useState<StockReport>();
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string>();
  const [reloadKey, setReloadKey] = useState(0);
  const search = useDebounced(filters.search);

  const query = useMemo(
    () => ({
      groupBy,
      search: search.trim() || undefined,
      category: filters.category || undefined,
      warehouseCode: filters.warehouseCode || undefined,
      expiringWithinDays:
        groupBy === 'LOT' && filters.expiringWithinDays ? Number(filters.expiringWithinDays) : undefined,
      qualityStatus: groupBy !== 'WAREHOUSE' ? ((filters.qualityStatus || undefined) as QualityStatus | undefined) : undefined,
      stockState: groupBy === 'SERIAL' ? (filters.stockState as SerialStockState | 'ALL') : undefined,
      includeZero: groupBy !== 'SERIAL' ? filters.includeZero : undefined,
    }),
    [groupBy, search, filters],
  );

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(undefined);
    loadStockReport({ ...query, limit: pageSize, offset: (page - 1) * pageSize })
      .then((result) => {
        if (!cancelled) setReport(result);
      })
      .catch((cause) => {
        if (!cancelled) setError(errorMessage(cause, 'Không tải được báo cáo tồn.'));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [query, page, pageSize, reloadKey]);

  const update = (patch: Partial<StockFilters>) => {
    setFilters((current) => ({ ...current, ...patch }));
    setPage(1);
  };

  const exportExcel = async () => {
    setExporting(true);
    setError(undefined);
    try {
      let last: StockReport | undefined;
      const all = await loadAllPages<StockReport['rows'][number]>(async (paging) => {
        const page = await loadStockReport({ ...query, ...paging });
        last = page;
        return { rows: page.rows as readonly StockReport['rows'][number][], total: page.total };
      });
      if (!last) return;
      const intro = [
        `Báo cáo ${VIEWS.find((item) => item.id === groupBy)?.label.toLowerCase()} lúc ${formatDateTime(last.asOf)}`,
        ...(all.truncated ? [`Chỉ xuất ${MAX_EXPORT_ROWS} dòng đầu trên tổng ${all.total} dòng.`] : []),
      ];
      await downloadReportSheets(
        `bao-cao-ton-${groupBy.toLowerCase()}-${todayInVietnam()}.xlsx`,
        [stockReportSheet(last, all.rows as StockReport['rows'], intro)],
      );
    } catch (cause) {
      toast.error(errorMessage(cause, 'Không xuất được Excel.'));
    } finally {
      setExporting(false);
    }
  };

  const paging = {
    pageSizeOptions: PAGE_SIZES,
    controlled: { page, pageSize, total: report?.total ?? 0, onPageChange: setPage, onPageSizeChange: setPageSize },
  };
  const waiting = loading || (!report && !error);
  const tableProps = { loading: waiting, pagination: paging, summaryExtra: SORT_NOTE } as const;

  return (
    <ReportFrame
      view={view}
      onView={onView}
      loading={loading}
      exporting={exporting}
      onReload={() => setReloadKey((key) => key + 1)}
      onExport={() => void exportExcel()}
      error={error}
      stats={report ? <StockTotals report={report} /> : null}
      filters={
        <>
          <FilterSearch
            value={filters.search}
            placeholder={groupBy === 'SERIAL' ? 'Tìm mã, tên vật tư hoặc serial' : groupBy === 'LOT' ? 'Tìm mã, tên vật tư hoặc số lô' : 'Tìm mã hoặc tên vật tư'}
            aria-label="Tìm vật tư"
            onChange={(value) => update({ search: value })}
          />
          <FilterSelect aria-label="Lọc theo nhóm vật tư" value={filters.category} options={categoryOptions} searchable onChange={(value) => update({ category: value })} />
          <FilterSelect aria-label="Lọc theo kho" value={filters.warehouseCode} options={warehouseChoices} searchable onChange={(value) => update({ warehouseCode: value })} />
          {groupBy === 'LOT' ? (
            <FilterSelect aria-label="Lọc theo hạn dùng" value={filters.expiringWithinDays} options={EXPIRY_OPTIONS} onChange={(value) => update({ expiringWithinDays: value })} />
          ) : null}
          {groupBy === 'SERIAL' ? (
            <FilterSelect aria-label="Lọc theo trạng thái kho" value={filters.stockState} options={STOCK_STATE_OPTIONS} onChange={(value) => update({ stockState: value || 'IN_STOCK' })} />
          ) : null}
          {groupBy !== 'WAREHOUSE' ? (
            <FilterSelect aria-label="Lọc theo chất lượng" value={filters.qualityStatus} options={QUALITY_OPTIONS} onChange={(value) => update({ qualityStatus: value })} />
          ) : null}
          {groupBy !== 'SERIAL' ? (
            <label className="inline-flex h-9 cursor-pointer items-center gap-2 rounded-md border border-border bg-white px-3 text-sm text-slate-700">
              <input type="checkbox" checked={filters.includeZero} onChange={(event) => update({ includeZero: event.target.checked })} />
              <span>Hiện dòng tồn bằng 0</span>
            </label>
          ) : null}
        </>
      }
    >
      {groupBy === 'WAREHOUSE' ? (
        <DataTable<StockReportWarehouseRow>
          className="min-h-0 flex-1"
          tableId="inventory.reports.warehouse"
          aria-label="Tồn theo kho"
          columns={visibleReportColumns(WAREHOUSE_COLUMNS, canReadCost)}
          rows={report?.groupBy === 'WAREHOUSE' ? report.rows : []}
          rowKey={(row) => `${row.warehouseId}:${row.materialId}`}
          empty="Không có dòng tồn nào khớp bộ lọc."
          {...tableProps}
        />
      ) : groupBy === 'LOT' ? (
        <DataTable<StockReportLotRow>
          className="min-h-0 flex-1"
          tableId="inventory.reports.lot"
          aria-label="Tồn theo lô"
          columns={visibleReportColumns(LOT_COLUMNS, canReadCost)}
          rows={report?.groupBy === 'LOT' ? report.rows : []}
          rowKey={(row) => `${row.lotId}:${row.warehouseId}`}
          empty="Không có lô nào khớp bộ lọc."
          {...tableProps}
        />
      ) : (
        <DataTable<StockReportSerialRow>
          className="min-h-0 flex-1"
          tableId="inventory.reports.serial"
          aria-label="Tồn theo serial"
          columns={visibleReportColumns(SERIAL_COLUMNS, canReadCost)}
          rows={report?.groupBy === 'SERIAL' ? report.rows : []}
          rowKey={(row) => row.serialId}
          empty="Không có serial nào khớp bộ lọc."
          {...tableProps}
        />
      )}
    </ReportFrame>
  );
}

function StockTotals({ report }: { report: StockReport }) {
  if (report.groupBy === 'SERIAL') {
    const totals = report.totals;
    return (
      <StatBar
        stats={[
          { label: 'Serial', value: totals.serials },
          { label: 'Trong kho', value: totals.inStock },
          { label: STOCK_QUANTITY_LABEL.blocked, value: totals.blocked, warn: true },
          { label: STOCK_QUANTITY_LABEL.available, value: totals.available },
        ]}
      />
    );
  }
  const totals = report.totals;
  return (
    <StatBar
      stats={[
        { label: STOCK_QUANTITY_LABEL.onHand, value: totals.onHand },
        { label: STOCK_QUANTITY_LABEL.reserved, value: totals.reserved },
        { label: STOCK_QUANTITY_LABEL.blocked, value: totals.blocked, warn: true },
        { label: STOCK_QUANTITY_LABEL.available, value: totals.available },
        ...(totals.stockValue !== undefined ? [{ label: 'Giá trị tồn', value: totals.stockValue }] : []),
      ]}
    />
  );
}

// ---------------------------------------------------------------- Nhập xuất

interface PeriodFilters {
  fromDate: string;
  toDate: string;
  warehouseCode: string;
}

function initialPeriod(): PeriodFilters {
  const today = todayInVietnam();
  return { fromDate: `${today.slice(0, 8)}01`, toDate: today, warehouseCode: '' };
}

/** Ngày từ, ngày đến và kho: ba ô lọc chung của báo cáo theo kỳ. */
function PeriodFields({
  value,
  warehouses,
  onChange,
}: {
  value: PeriodFilters;
  warehouses: readonly Warehouse[];
  onChange: (patch: Partial<PeriodFilters>) => void;
}) {
  const choices = useMemo(() => warehouseOptions(warehouses), [warehouses]);
  return (
    <>
      <FilterDateRange
        fromLabel="Từ ngày"
        toLabel="Đến ngày"
        from={value.fromDate}
        to={value.toDate}
        onFromChange={(fromDate) => onChange({ fromDate })}
        onToChange={(toDate) => onChange({ toDate })}
      />
      <FilterSelect aria-label="Lọc theo kho" value={value.warehouseCode} options={choices} searchable onChange={(warehouseCode) => onChange({ warehouseCode })} />
    </>
  );
}

const amountColumns = <TRow extends object>(): DataColumn<TRow>[] => [
  numberColumn<TRow>('SL nhập', 'quantityIn' as keyof TRow & string, 110, 84, true),
  numberColumn<TRow>('SL xuất', 'quantityOut' as keyof TRow & string, 110, 84, true),
  numberColumn<TRow>('Giá trị nhập', 'valueIn' as keyof TRow & string, 140, 128, true),
  numberColumn<TRow>('Giá trị xuất', 'valueOut' as keyof TRow & string, 140, 128, true),
  numberColumn<TRow>('Số bút toán', 'entries' as keyof TRow & string, 110, 84, true),
];

const SUMMARY_COLUMNS: readonly DataColumn<StockMovementSummaryRow>[] = [
  {
    key: 'category',
    header: 'Nhóm',
    width: 220,
    minWidth: 140,
    sortValue: (row) => MOVEMENT_CATEGORY_LABEL[row.category],
    render: (row) => MOVEMENT_CATEGORY_LABEL[row.category],
  },
  ...amountColumns<StockMovementSummaryRow>(),
];

const BREAKDOWN_COLUMNS: readonly DataColumn<StockMovementBreakdownRow>[] = [
  {
    key: 'category',
    header: 'Nhóm',
    width: 150,
    minWidth: 110,
    sortValue: (row) => MOVEMENT_CATEGORY_LABEL[row.category],
    render: (row) => MOVEMENT_CATEGORY_LABEL[row.category],
  },
  {
    key: 'docType',
    header: 'Loại chứng từ',
    width: 190,
    minWidth: 130,
    sortValue: (row) => (row.docType ? STOCK_DOCUMENT_TYPE_LABEL[row.docType] : 'Không có chứng từ'),
    render: (row) => (row.docType ? STOCK_DOCUMENT_TYPE_LABEL[row.docType] : 'Không có chứng từ'),
  },
  {
    key: 'warehouse',
    header: 'Kho',
    width: 150,
    minWidth: 100,
    sortValue: (row) => row.warehouseCode,
    render: (row) => <TwoLine main={row.warehouseCode} sub={row.warehouseName} />,
  },
  ...amountColumns<StockMovementBreakdownRow>(),
];

const LINE_COLUMNS: readonly DataColumn<StockMovementLine>[] = [
  { key: 'postedAt', header: 'Ghi sổ', width: 140, minWidth: 110, sortValue: (line) => line.postedAt, render: (line) => formatDateTime(line.postedAt) },
  {
    key: 'document',
    header: 'Chứng từ',
    width: 190,
    minWidth: 130,
    sortValue: (line) => line.documentCode ?? line.transactionCode,
    render: (line) => (
      <TwoLine
        main={line.documentCode ?? line.transactionCode}
        sub={`${line.docType ? STOCK_DOCUMENT_TYPE_LABEL[line.docType] : 'Không có chứng từ'}${line.reversesDocumentCode ? ` · đảo ${line.reversesDocumentCode}` : ''}`}
      />
    ),
  },
  {
    key: 'category',
    header: 'Nhóm',
    width: 130,
    minWidth: 100,
    sortValue: (line) => MOVEMENT_CATEGORY_LABEL[line.category],
    render: (line) => MOVEMENT_CATEGORY_LABEL[line.category],
  },
  { key: 'warehouse', header: 'Kho', width: 90, minWidth: 76, sortValue: (line) => line.warehouseCode, render: (line) => line.warehouseCode },
  materialColumn<StockMovementLine>(250, 150),
  {
    key: 'quantity',
    header: 'Số lượng',
    width: 110,
    minWidth: 100,
    align: 'right',
    sortValue: (line) => line.quantity,
    render: (line) => (
      <span className={cn('font-semibold tabular-nums', line.quantity < 0 ? 'text-red-700' : 'text-emerald-700')}>
        {line.quantity > 0 ? '+' : ''}
        {formatNumber(line.quantity)}
      </span>
    ),
  },
  unitColumn<StockMovementLine>(),
  numberColumn<StockMovementLine>('Đơn giá', 'unitCost', 112, 104, true),
  numberColumn<StockMovementLine>('Giá trị', 'value', 140, 128, true),
];

type MovementPart = 'LINES' | 'SUMMARY' | 'BREAKDOWN';

function MovementReportView({
  view,
  onView,
  warehouses,
}: {
  view: ReportView;
  onView: (view: ReportView) => void;
  warehouses: readonly Warehouse[];
}) {
  const { canReadCost } = useInventoryPermissions();
  const [period, setPeriod] = useState<PeriodFilters>(initialPeriod);
  const [category, setCategory] = useState('');
  const [docType, setDocType] = useState('');
  const [searchText, setSearchText] = useState('');
  const [part, setPart] = useState<MovementPart>('LINES');
  const search = useDebounced(searchText);
  const { page, setPage, pageSize, setPageSize } = useServerPaging('inventory.reports.movements');
  const [report, setReport] = useState<StockMovementReport>();
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string>();
  const [reloadKey, setReloadKey] = useState(0);

  const query = useMemo(
    () => ({
      fromDate: period.fromDate || undefined,
      toDate: period.toDate || undefined,
      warehouseCode: period.warehouseCode || undefined,
      category: (category || undefined) as StockMovementCategory | undefined,
      docType: (docType || undefined) as StockDocumentType | undefined,
      search: search.trim() || undefined,
    }),
    [period, category, docType, search],
  );

  useEffect(() => {
    setPage(1);
  }, [query, setPage]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(undefined);
    loadMovementReport({ ...query, limit: pageSize, offset: (page - 1) * pageSize })
      .then((result) => {
        if (!cancelled) setReport(result);
      })
      .catch((cause) => {
        if (!cancelled) setError(errorMessage(cause, 'Không tải được báo cáo nhập xuất.'));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [query, page, pageSize, reloadKey]);

  const exportExcel = async () => {
    setExporting(true);
    setError(undefined);
    try {
      let last: StockMovementReport | undefined;
      const all = await loadAllPages(async (paging) => {
        last = await loadMovementReport({ ...query, ...paging });
        return { rows: last.lines, total: last.total };
      });
      if (!last) return;
      const intro = [
        `Báo cáo nhập xuất từ ${formatDate(last.fromDate)} đến ${formatDate(last.toDate)}${query.warehouseCode ? `, kho ${query.warehouseCode}` : ''}`,
        ...(all.truncated ? [`Chỉ xuất ${MAX_EXPORT_ROWS} bút toán đầu trên tổng ${all.total}.`] : []),
      ];
      await downloadReportSheets(`bao-cao-nhap-xuat-${last.fromDate}-${last.toDate}.xlsx`, movementReportSheets(last, all.rows, intro));
    } catch (cause) {
      toast.error(errorMessage(cause, 'Không xuất được Excel.'));
    } finally {
      setExporting(false);
    }
  };

  const totals = report?.totals;
  const waiting = loading || (!report && !error);
  const partOptions = [
    { id: 'LINES' as const, label: 'Bút toán chi tiết', count: report?.total },
    { id: 'SUMMARY' as const, label: 'Tổng theo nhóm', count: report?.summary.length },
    { id: 'BREAKDOWN' as const, label: 'Theo loại chứng từ và kho', count: report?.breakdown.length },
  ];

  return (
    <ReportFrame
      view={view}
      onView={onView}
      loading={loading}
      exporting={exporting}
      onReload={() => setReloadKey((key) => key + 1)}
      onExport={() => void exportExcel()}
      error={error}
      stats={
        totals ? (
          <StatBar
            stats={[
              { label: 'SL nhập', value: totals.quantityIn },
              { label: 'SL xuất', value: totals.quantityOut },
              { label: 'Giá trị nhập', value: totals.valueIn },
              { label: 'Giá trị xuất', value: totals.valueOut },
              { label: 'Bút toán', value: totals.entries },
            ]}
          />
        ) : null
      }
      filters={
        <>
          <FilterSearch value={searchText} placeholder="Tìm mã, tên vật tư hoặc mã chứng từ" aria-label="Tìm bút toán" onChange={setSearchText} />
          <PeriodFields value={period} warehouses={warehouses} onChange={(patch) => setPeriod((current) => ({ ...current, ...patch }))} />
          <FilterSelect aria-label="Lọc theo nhóm nhập xuất" value={category} options={MOVEMENT_CATEGORY_OPTIONS} onChange={setCategory} />
          <FilterSelect aria-label="Lọc theo loại chứng từ" value={docType} options={DOC_TYPE_OPTIONS} onChange={setDocType} />
          <FilterChips aria-label="Phần báo cáo" options={partOptions} value={part} onChange={setPart} />
        </>
      }
    >
      {part === 'LINES' ? (
        <DataTable<StockMovementLine>
          className="min-h-0 flex-1"
          tableId="inventory.reports.movements"
          aria-label="Bút toán chi tiết"
          columns={visibleReportColumns(LINE_COLUMNS, canReadCost)}
          rows={report?.lines ?? []}
          rowKey={(line) => line.transactionId}
          loading={waiting}
          empty="Không có bút toán trong kỳ."
          summaryExtra={SORT_NOTE}
          pagination={{
            pageSizeOptions: PAGE_SIZES,
            controlled: { page, pageSize, total: report?.total ?? 0, onPageChange: setPage, onPageSizeChange: setPageSize },
          }}
        />
      ) : part === 'SUMMARY' ? (
        <DataTable<StockMovementSummaryRow>
          className="min-h-0 flex-1"
          tableId="inventory.reports.movement-summary"
          aria-label="Tổng theo nhóm"
          columns={visibleReportColumns(SUMMARY_COLUMNS, canReadCost)}
          rows={report?.summary ?? []}
          rowKey={(row) => row.category}
          loading={waiting}
          empty="Không có phát sinh trong kỳ."
        />
      ) : (
        <DataTable<StockMovementBreakdownRow>
          className="min-h-0 flex-1"
          tableId="inventory.reports.movement-breakdown"
          aria-label="Theo loại chứng từ và kho"
          columns={visibleReportColumns(BREAKDOWN_COLUMNS, canReadCost)}
          rows={report?.breakdown ?? []}
          rowKey={(row) => `${row.category}:${row.docType ?? ''}:${row.warehouseCode}`}
          loading={waiting}
          empty="Không có phát sinh trong kỳ."
        />
      )}
    </ReportFrame>
  );
}

// ---------------------------------------------------------------- Lịch sử duyệt

const APPROVAL_COLUMNS: readonly DataColumn<StockApprovalReportRow>[] = [
  {
    key: 'document',
    header: 'Chứng từ',
    width: 200,
    minWidth: 140,
    sortValue: (row) => row.documentCode,
    render: (row) => <TwoLine main={row.documentCode} sub={`${STOCK_DOCUMENT_TYPE_LABEL[row.docType]} · ${formatDate(row.documentDate)}`} />,
  },
  { key: 'warehouse', header: 'Kho', width: 84, minWidth: 76, sortValue: (row) => row.warehouseCode, render: (row) => row.warehouseCode },
  {
    key: 'status',
    header: 'Trạng thái',
    width: 120,
    minWidth: 112,
    sortValue: (row) => STOCK_DOCUMENT_STATUS_LABEL[row.status],
    render: (row) => <DocumentStatusBadge status={row.status} />,
  },
  {
    key: 'reason',
    header: 'Lý do',
    width: 220,
    minWidth: 100,
    sortValue: (row) => row.reason,
    render: (row) => (
      <span className="flex flex-col">
        <span>{row.reason ?? '—'}</span>
        {row.rejectReason ? <span className="text-xs text-red-700">Từ chối: {row.rejectReason}</span> : null}
      </span>
    ),
  },
  { key: 'created', header: 'Lập', width: 130, minWidth: 100, sortValue: (row) => row.createdAt, render: (row) => <Actor id={row.createdBy} at={row.createdAt} /> },
  {
    key: 'decision',
    header: 'Duyệt / từ chối',
    label: 'Duyệt hoặc từ chối',
    width: 140,
    minWidth: 100,
    sortValue: (row) => row.rejectedAt ?? row.approvedAt,
    render: (row) => (row.rejectedAt ? <Actor id={row.rejectedBy} at={row.rejectedAt} /> : <Actor id={row.approvedBy} at={row.approvedAt} />),
  },
  { key: 'posted', header: 'Ghi sổ', width: 130, minWidth: 100, sortValue: (row) => row.postedAt, render: (row) => <Actor id={row.postedBy} at={row.postedAt} /> },
  numberColumn<StockApprovalReportRow>('SL tăng', 'quantityIn', 90, 84, true),
  numberColumn<StockApprovalReportRow>('SL giảm', 'quantityOut', 90, 84, true),
  numberColumn<StockApprovalReportRow>('Giá trị', 'value', 120, 116, true),
];

function ApprovalReportView({
  view,
  onView,
  warehouses,
}: {
  view: ReportView;
  onView: (view: ReportView) => void;
  warehouses: readonly Warehouse[];
}) {
  const { canReadCost } = useInventoryPermissions();
  const [period, setPeriod] = useState<PeriodFilters>(initialPeriod);
  const [docType, setDocType] = useState('');
  const [status, setStatus] = useState('');
  const { page, setPage, pageSize, setPageSize } = useServerPaging('inventory.reports.approvals');
  const [report, setReport] = useState<StockApprovalReport>();
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string>();
  const [reloadKey, setReloadKey] = useState(0);

  const query = useMemo(
    () => ({
      fromDate: period.fromDate || undefined,
      toDate: period.toDate || undefined,
      warehouseCode: period.warehouseCode || undefined,
      docType: (docType || undefined) as StockDocumentType | undefined,
      status: (status || undefined) as StockDocumentStatus | undefined,
    }),
    [period, docType, status],
  );

  useEffect(() => {
    setPage(1);
  }, [query, setPage]);

  const load = useCallback(
    (paging: { limit: number; offset: number }) => loadApprovalReport({ ...query, ...paging }),
    [query],
  );

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(undefined);
    load({ limit: pageSize, offset: (page - 1) * pageSize })
      .then((result) => {
        if (!cancelled) setReport(result);
      })
      .catch((cause) => {
        if (!cancelled) setError(errorMessage(cause, 'Không tải được lịch sử duyệt.'));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [load, page, pageSize, reloadKey]);

  const exportExcel = async () => {
    setExporting(true);
    setError(undefined);
    try {
      const all = await loadAllPages(load);
      const intro = [
        `Lịch sử chứng từ phải duyệt từ ${formatDate(query.fromDate ?? '')} đến ${formatDate(query.toDate ?? '')}`,
        'Người thực hiện ghi theo mã người dùng.',
      ];
      await downloadReportSheets(
        `lich-su-duyet-kho-${query.fromDate ?? ''}-${query.toDate ?? ''}.xlsx`,
        [approvalReportSheet(all.rows, intro)],
      );
    } catch (cause) {
      toast.error(errorMessage(cause, 'Không xuất được Excel.'));
    } finally {
      setExporting(false);
    }
  };

  return (
    <ReportFrame
      view={view}
      onView={onView}
      loading={loading}
      exporting={exporting}
      onReload={() => setReloadKey((key) => key + 1)}
      onExport={() => void exportExcel()}
      error={error}
      filters={
        <>
          <PeriodFields value={period} warehouses={warehouses} onChange={(patch) => setPeriod((current) => ({ ...current, ...patch }))} />
          <FilterSelect aria-label="Lọc theo loại chứng từ" value={docType} options={APPROVAL_TYPE_OPTIONS} onChange={setDocType} />
          <FilterSelect aria-label="Lọc theo trạng thái" value={status} options={STATUS_OPTIONS} onChange={setStatus} />
        </>
      }
    >
      <DataTable<StockApprovalReportRow>
        className="min-h-0 flex-1"
        tableId="inventory.reports.approvals"
        aria-label="Lịch sử duyệt"
        columns={visibleReportColumns(APPROVAL_COLUMNS, canReadCost)}
        rows={report?.rows ?? []}
        rowKey={(row) => row.documentId}
        loading={loading || (!report && !error)}
        empty="Không có chứng từ phải duyệt trong kỳ."
        summaryExtra={SORT_NOTE}
        pagination={{
          pageSizeOptions: PAGE_SIZES,
          controlled: { page, pageSize, total: report?.total ?? 0, onPageChange: setPage, onPageSizeChange: setPageSize },
        }}
      />
    </ReportFrame>
  );
}
