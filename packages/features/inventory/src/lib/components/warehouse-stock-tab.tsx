'use client';

import {
  STOCK_LEVEL_SORT_KEYS,
  type Material,
  type StockLevelPage,
  type StockLevelRow,
  type StockLevelSortKey,
  type Warehouse,
} from '@enterprise-platform/contracts-inventory';
import { toast } from '@enterprise-platform/shared-ui';
import { ChevronDown, Download, Plus, Upload } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { loadStockLevels } from '../inventory-api';
import { formatNumber } from '../inventory-labels';
import {
  DEFAULT_STOCK_EXPORT_COLUMNS,
  STOCK_EXPORT_COLUMNS,
  STOCK_LEVEL_FILTERS,
  exportStockLevelsToExcel,
  filterCounts,
  statusQuery,
  type StockExportColumnKey,
  type StockLevelFilterId,
} from '../stock-levels.model';
import { ExportColumnsDialog } from './export-columns-dialog';
import { DrawerField, DrawerSection, MaterialHistorySection, MaterialStockSection, type StockRow } from './material-drawer-sections';
import { SerialPanel } from './serial-panel';
import { StorageLocationPanel } from './storage-location-panel';
import { StockLevelBadge } from './stock-level-badge';
import { ActionMenu } from '../ui/action-menu';
import { Button } from '../ui/button';
import { cn } from '../ui/cn';
import { DataTable, type DataColumn } from '../ui/data-table';
import { DialogCloseButton } from '../ui/dialog';
import { FillCard } from '../ui/fill-card';
import { FilterBar, FilterChips, FilterReset, FilterSearch, FilterSelect } from '../ui/filter-bar';
import { Sheet, SheetBody, SheetContent, SheetHeader } from '../ui/sheet';
import type { SortState } from '../ui/sort';

const EMPTY_SUMMARY = { OK: 0, NEAR_MIN: 0, BELOW_MIN: 0, OUT: 0, NO_NORM: 0 } as const;
const PAGE_SIZES = [10, 20, 50, 100] as const;
const SEARCH_DELAY_MS = 300;
const DEFAULT_SORT: SortState = { key: 'status', direction: 'asc' };

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

function isSortKey(key: string): key is StockLevelSortKey {
  return (STOCK_LEVEL_SORT_KEYS as readonly string[]).includes(key);
}

/**
 * Giải thích bốn con số tồn (INV-07, mục 10 BRD). Không có cột "đang vận chuyển" ở MVP (quyết định Q2).
 */
const STOCK_HINT = {
  onHand: 'Tồn thực tế: số hàng đang nằm trong kho theo sổ, gồm cả phần đã giữ và hàng chưa Đạt.',
  reserved: 'Đã giữ: phần tồn đã giữ cho đơn bán hoặc lệnh công tác, chưa xuất kho.',
  blocked:
    'Chờ kiểm định/không đạt: hàng ở trạng thái Cách ly, Lỗi hoặc Chờ kiểm định; vẫn trong kho nhưng không được xuất.',
  available: 'Khả dụng = tồn thực tế − đã giữ − chờ kiểm định/không đạt; là số còn bán hoặc xuất được.',
} as const;

/**
 * Tab Nhà kho của trang Kho hàng: mỗi mặt hàng một dòng với tồn thực tế, khả dụng, mức tối thiểu/tối đa, số còn
 * thiếu, số đề xuất nhập và trạng thái so với định mức (Đủ, Sắp hết, Dưới tối thiểu, Hết hàng, Chưa đặt định mức).
 * Số liệu, lọc, sắp xếp, phân trang đều ở máy chủ (`GET /stock-levels`). Chọn một kho thì chỉ hiện mặt hàng có tồn ở
 * kho đó và thêm cột "Tồn tại kho"; định mức vẫn áp cho tổng mọi kho. Người có quyền sửa danh mục sửa tối thiểu/tối đa
 * ngay trên dòng. Dịch vụ không có tồn nên không xuất hiện. Bấm một dòng mở drawer chi tiết (tồn theo kho, lịch sử).
 */
export function WarehouseStockTab({
  materials,
  warehouses,
  stock,
  canManage = false,
  canEditLocation = false,
  locationLevels,
  categories = [],
  needOrderRequested = false,
  focusMaterialId,
  onLevelsChanged,
  onOpenMovement,
  onOpenStocktake,
  onOpenBulkImport,
  onCreateProposal,
  statuses = [],
  usageStates = [],
}: {
  materials: readonly Material[];
  warehouses: readonly Warehouse[];
  stock: readonly StockRow[];
  /** Có quyền sửa danh mục (inventory.manage). */
  canManage?: boolean;
  /** Có quyền ghi phát sinh tồn kho (thủ kho) thì sửa được vị trí lưu trữ ngay trong drawer. */
  canEditLocation?: boolean;
  /** Mẫu tên cấp vị trí lưu trữ khai ở Cài đặt (kho không có tên cấp riêng thì dùng mẫu này). */
  locationLevels?: readonly string[];
  /** Phân loại hàng hóa khai trong Cài đặt, làm lựa chọn cho ô lọc. */
  categories?: readonly string[];
  /** Liên kết `#stock/warehouse/need-order` (từ Tổng quan): bật sẵn bộ lọc "Cần nhập". */
  needOrderRequested?: boolean;
  /**
   * Liên kết `#stock/<id mặt hàng>` (thông báo tồn kho dưới ngưỡng): tìm sẵn theo mã mặt hàng (bỏ các lọc khác) để dòng
   * của nó có trên trang, rồi mở drawer của nó. Mỗi id chỉ áp một lần; id lạ (đã xoá, không thấy) thì không làm gì.
   */
  focusMaterialId?: string;
  /** Sau khi đổi định mức: để màn Kho nạp lại danh mục và tổng quan. */
  onLevelsChanged?: () => void;
  /** Có quyền ghi giao dịch kho mới truyền; mở form nhập/xuất/chuyển sẵn mã vật tư. */
  onOpenMovement?: (init: { kind: 'receipt' | 'issue' | 'transfer'; materialCode?: string }) => void;
  onOpenStocktake?: (init?: { warehouseCode?: string }) => void;
  /** Nhập kho hàng loạt từ Excel (tạo phiếu nhập cho nhiều kho cùng lúc), khác "Nạp dòng từ Excel" trong form phiếu. */
  onOpenBulkImport?: () => void;
  /** Chuyển sang một tab con khác của trang Kho (đề xuất vật tư, phiếu yêu cầu xuất của đơn bán). */
  /** Mở form lập đề xuất vật tư mới (chỉ hiện mục menu khi có). */
  onCreateProposal?: () => void;
  /** Danh mục tình trạng và vị trí sử dụng của serial, theo cấu hình admin. */
  statuses?: readonly string[];
  usageStates?: readonly string[];
}) {
  // Mở thẳng từ liên kết mặt hàng: dựng sẵn ô tìm và dòng chọn ngay lần vẽ đầu để lượt tải đầu đã đúng mặt hàng.
  const focusCode = focusMaterialId ? materials.find((item) => item.id === focusMaterialId)?.code : undefined;
  const focusedRef = useRef(focusCode ? focusMaterialId : undefined);
  const [search, setSearch] = useState(focusCode ?? '');
  const [debouncedSearch, setDebouncedSearch] = useState(focusCode ?? '');
  const [filter, setFilter] = useState<StockLevelFilterId>(needOrderRequested ? 'NEED_ORDER' : 'ALL');
  const [category, setCategory] = useState('');
  const [warehouseId, setWarehouseId] = useState('');
  const [sort, setSort] = useState<SortState>(DEFAULT_SORT);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(20);
  const [data, setData] = useState<StockLevelPage>();
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string>();
  const [exportOpen, setExportOpen] = useState(false);
  const [selectedCode, setSelectedCode] = useState<string | undefined>(focusCode);
  const warehouseCodeById = useMemo(() => new Map(warehouses.map((w) => [w.id, w.code])), [warehouses]);
  const warehouse = warehouses.find((item) => item.id === warehouseId);

  // Từ Tổng quan bấm "Xem tất cả" khi đang ở sẵn tab này: bật bộ lọc Cần nhập.
  useEffect(() => {
    if (needOrderRequested) {
      setFilter('NEED_ORDER');
      setPage(1);
    }
  }, [needOrderRequested]);

  // Bấm liên kết mặt hàng khác khi đang ở sẵn tab này (chỉ đổi hash): tìm và mở mặt hàng mới.
  useEffect(() => {
    if (!focusMaterialId || focusedRef.current === focusMaterialId) return;
    const material = materials.find((item) => item.id === focusMaterialId);
    if (!material) return;
    focusedRef.current = focusMaterialId;
    setSearch(material.code);
    setDebouncedSearch(material.code);
    setFilter('ALL');
    setCategory('');
    setWarehouseId('');
    setPage(1);
    setSelectedCode(material.code);
  }, [focusMaterialId, materials]);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search.trim()), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [search]);

  const query = useMemo(
    () => ({
      search: debouncedSearch || undefined,
      category: category || undefined,
      warehouseCode: warehouse?.code,
      ...statusQuery(filter),
    }),
    [debouncedSearch, category, warehouse?.code, filter],
  );

  // Chỉ nhận kết quả của lượt tải mới nhất: đổi lọc liên tiếp (gõ tìm, mở từ liên kết) không bị lượt cũ về sau ghi đè.
  const generation = useRef(0);
  const reload = useCallback(async () => {
    const mine = ++generation.current;
    try {
      const result = await loadStockLevels({
        ...query,
        sort: sort && isSortKey(sort.key) ? sort.key : undefined,
        direction: sort?.direction,
        limit: pageSize,
        offset: (page - 1) * pageSize,
      });
      if (mine !== generation.current) return;
      setData(result);
      setLoadError(undefined);
    } catch (error) {
      if (mine === generation.current) setLoadError(errorMessage(error, 'Không tải được tồn kho.'));
    } finally {
      if (mine === generation.current) setLoading(false);
    }
  }, [query, sort, page, pageSize]);

  useEffect(() => {
    void reload();
  }, [reload]);

  /** Đổi bộ lọc thì về trang đầu. */
  const resetPage = () => setPage(1);

  /**
   * Xuất đúng tập đang lọc (tìm kiếm, phân loại, kho, trạng thái) chứ không riêng "cần nhập": tải lại không phân trang
   * (tối đa 5000 dòng) rồi ghi các cột đã chọn.
   */
  const exportRows = async (keys: string[]) => {
    const result = await loadStockLevels({ ...query, sort: 'status', direction: 'asc', limit: 5000, offset: 0 });
    if (result.rows.length === 0) throw new Error('Không có vật tư nào theo bộ lọc hiện tại để xuất.');
    const fileName = await exportStockLevelsToExcel(result.rows, keys as StockExportColumnKey[]);
    toast.success(`Đã xuất ${result.rows.length} vật tư ra tệp ${fileName}.`);
  };

  const counts = filterCounts(data?.summary ?? EMPTY_SUMMARY);
  const filtering = filter !== 'ALL' || category !== '' || warehouseId !== '' || search !== '';

  const selectedRow = data?.rows.find((row) => row.code === selectedCode);
  const selectedMaterial = selectedCode ? materials.find((item) => item.code === selectedCode) : undefined;
  const selected =
    selectedRow && selectedMaterial
      ? {
          level: selectedRow,
          material: selectedMaterial,
          line: warehouse ? stock.find((item) => item.materialId === selectedMaterial.id && item.warehouseId === warehouse.id) : undefined,
        }
      : undefined;

  const warehouseOptions = [
    { value: '', label: 'Mọi kho' },
    ...warehouses.map((item) => ({ value: item.id, label: item.name ? `${item.name} (${item.code})` : item.code })),
  ];

  const columns = useMemo<DataColumn<StockLevelRow>[]>(() => {
    const number = (
      key: string,
      header: string,
      value: (row: StockLevelRow) => number,
      tone?: (row: StockLevelRow) => string | undefined,
    ): DataColumn<StockLevelRow> => ({
      key,
      header,
      width: 100,
      minWidth: 76,
      align: 'right',
      render: (row) => <span className={cn('tabular-nums', tone?.(row))}>{formatNumber(value(row))}</span>,
    });
    return [
      {
        key: 'code',
        header: 'Mã vật tư',
        width: 140,
        minWidth: 110,
        render: (row) => <span className="font-mono text-sm font-semibold text-slate-800">{row.code}</span>,
      },
      {
        key: 'name',
        header: 'Tên vật tư',
        width: 300,
        minWidth: 160,
        render: (row) => <span className="break-words text-sm text-slate-800">{row.name}</span>,
      },
      { key: 'category', header: 'Phân loại', width: 150, minWidth: 100, render: (row) => <span className="text-sm text-slate-700">{row.category || '—'}</span> },
      { key: 'unit', header: 'ĐVT', width: 76, minWidth: 72, render: (row) => <span className="text-sm text-slate-600">{row.unit || '—'}</span> },
      ...(warehouse
        ? [
            {
              key: 'warehouseOnHand',
              header: 'Tồn tại kho',
              width: 110,
              minWidth: 90,
              align: 'right',
              sortValue: false,
              render: (row: StockLevelRow) => <span className="tabular-nums font-semibold text-slate-800">{formatNumber(row.warehouseOnHand ?? 0)}</span>,
            } satisfies DataColumn<StockLevelRow>,
          ]
        : []),
      number('onHand', 'Tồn thực tế', (row) => row.onHand, () => 'font-semibold text-slate-800'),
      number('available', 'Khả dụng', (row) => row.available, (row) => (row.available <= 0 ? 'font-semibold text-red-700' : 'font-semibold text-emerald-700')),
      {
        key: 'status',
        header: 'Trạng thái',
        width: 150,
        minWidth: 124,
        render: (row) => <StockLevelBadge status={row.status} />,
      },
    ];
  }, [warehouse]);

  return (
    <section className="flex flex-col gap-3">
      <FillCard>
        <FilterBar className="flex-nowrap items-start">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2.5">
            <FilterSearch
              value={search}
              onChange={(value) => {
                setSearch(value);
                resetPage();
              }}
              placeholder="Tìm mã, tên hoặc mã vạch…"
              aria-label="Tìm trong kho"
            />
            <FilterSelect
              aria-label="Phân loại"
              value={category}
              options={[{ value: '', label: 'Mọi phân loại' }, ...categories.map((value) => ({ value, label: value }))]}
              searchable
              onChange={(value) => {
                setCategory(value);
                resetPage();
              }}
              className="w-[180px]"
            />
            <FilterSelect
              aria-label="Kho"
              value={warehouseId}
              options={warehouseOptions}
              onChange={(value) => {
                setWarehouseId(value);
                resetPage();
              }}
              searchable
              className="w-[220px]"
            />
            <FilterChips
              aria-label="Lọc theo trạng thái tồn"
              value={filter}
              onChange={(value) => {
                setFilter(value);
                resetPage();
              }}
              options={STOCK_LEVEL_FILTERS.map((item) => ({
                id: item.id,
                label: item.label,
                count: counts[item.id],
                alert: item.id === 'NEED_ORDER' && counts.NEED_ORDER > 0,
              }))}
            />
            {filtering ? (
              <FilterReset
                onClick={() => {
                  setSearch('');
                  setDebouncedSearch('');
                  setFilter('ALL');
                  setCategory('');
                  setWarehouseId('');
                  resetPage();
                }}
              />
            ) : null}
          </div>
          <div className="ml-auto flex shrink-0 flex-wrap items-center justify-end gap-2">
            {onOpenBulkImport ? (
              <Button type="button" variant="outline" size="lg" className="whitespace-nowrap" onClick={() => onOpenBulkImport()}>
                <Upload size={14} />
                Import
              </Button>
            ) : null}
            <Button type="button" variant="outline" size="lg" className="whitespace-nowrap" onClick={() => setExportOpen(true)}>
              <Download size={14} />
              Xuất Excel
            </Button>
            <ActionMenu
              label="Tạo phiếu"
              trigger={
                <>
                  <Plus size={14} />
                  Tạo phiếu
                  <ChevronDown size={14} />
                </>
              }
              items={[
                { key: 'receipt', label: 'Nhập kho', description: 'Ghi hàng nhập vào kho', hidden: !onOpenMovement, onSelect: () => onOpenMovement?.({ kind: 'receipt' }) },
                { key: 'issue', label: 'Xuất kho', description: 'Ghi hàng xuất khỏi kho', hidden: !onOpenMovement, onSelect: () => onOpenMovement?.({ kind: 'issue' }) },
                { key: 'transfer', label: 'Chuyển kho', description: 'Chuyển hàng giữa hai kho', hidden: !onOpenMovement, onSelect: () => onOpenMovement?.({ kind: 'transfer' }) },
                {
                  key: 'stocktake',
                  label: 'Kiểm kê',
                  description: 'Lập đợt kiểm đếm tồn kho',
                  separated: true,
                  hidden: !onOpenStocktake,
                  onSelect: () => onOpenStocktake?.(warehouse ? { warehouseCode: warehouse.code } : undefined),
                },
                { key: 'proposal', label: 'Đề xuất vật tư', description: 'Lập đề xuất vật tư để thủ kho xử lý', hidden: !onCreateProposal, onSelect: () => onCreateProposal?.() },
              ]}
            />
          </div>
        </FilterBar>
        <DataTable<StockLevelRow>
          tableId="inventory.stock.warehouse"
          aria-label="Tồn kho theo nhà kho"
          columns={columns}
          rows={data?.rows ?? []}
          rowKey={(row) => row.materialId}
          loading={loading}
          onRowClick={(row) => setSelectedCode(row.code)}
          selectedKey={selectedRow?.materialId}
          className="min-h-0 flex-1"
          sort={sort}
          onSortChange={(next) => {
            setSort(next ?? DEFAULT_SORT);
            resetPage();
          }}
          pagination={{
            pageSizeOptions: PAGE_SIZES,
            defaultPageSize: 20,
            controlled: {
              page,
              pageSize,
              total: data?.total ?? 0,
              onPageChange: setPage,
              onPageSizeChange: (size) => {
                setPageSize(size);
                setPage(1);
              },
            },
          }}
          empty={
            <span role={loadError ? 'alert' : undefined}>
              {loadError ?? (filtering ? 'Không có vật tư phù hợp bộ lọc.' : 'Chưa có tồn kho nào.')}
            </span>
          }
        />
      </FillCard>

      {exportOpen ? (
        <ExportColumnsDialog
          title="Xuất tồn kho ra Excel"
          rowCount={data?.total ?? 0}
          options={STOCK_EXPORT_COLUMNS.filter((column) => column.key !== 'warehouseOnHand' || warehouse).map((column) => ({
            key: column.key,
            label: column.header,
          }))}
          defaults={DEFAULT_STOCK_EXPORT_COLUMNS}
          storageKey="inventory.stock.export-columns"
          onExport={exportRows}
          onClose={() => setExportOpen(false)}
        />
      ) : null}

      {selected ? (
        <Sheet onEscape={() => setSelectedCode(undefined)} onBackdropClick={() => setSelectedCode(undefined)}>
          <SheetContent aria-label={`Tồn ${selected.material.code}`}>
            <SheetHeader>
              <div className="flex min-w-0 flex-1 flex-col gap-[0.3rem]">
                <span className="flex items-center gap-2 text-xs font-bold uppercase tracking-[0.04em] text-slate-500">{warehouse?.name ?? 'Mọi kho'}</span>
                <h2 className="m-0 text-xl font-bold leading-[1.3] text-slate-900">{selected.material.name}</h2>
                <p className="m-0 flex flex-wrap items-center gap-2 text-sm text-slate-500">
                  <span className="font-mono font-semibold text-slate-700">{selected.material.code}</span>
                  {!selected.material.isActive ? <span>Đã ngừng dùng</span> : null}
                </p>
              </div>
              <div className="flex items-center gap-2">
                {onOpenMovement ? (
                  <>
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => onOpenMovement({ kind: 'issue', materialCode: selected.material.code })}
                    >
                      Xuất kho
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => onOpenMovement({ kind: 'receipt', materialCode: selected.material.code })}
                    >
                      Nhập kho
                    </Button>
                  </>
                ) : null}
                <DialogCloseButton onClick={() => setSelectedCode(undefined)} />
              </div>
            </SheetHeader>

            <SheetBody className="flex flex-col gap-4">
              <DrawerSection title="Thông tin tồn kho">
                <div className="grid grid-cols-2 gap-x-5 gap-y-3.5">
                  <DrawerField label="Mã">{selected.material.code}</DrawerField>
                  <DrawerField label="Tên">{selected.material.name}</DrawerField>
                  <DrawerField label="Kho">{warehouse?.name ?? 'Mọi kho'}</DrawerField>
                  <DrawerField label="Đơn vị">{selected.material.unit}</DrawerField>
                  <DrawerField label="Tồn thực tế" hint={STOCK_HINT.onHand}>
                    {formatNumber((selected.line?.quantity ?? selected.level.onHand))}
                  </DrawerField>
                  <DrawerField label="Đã giữ" hint={STOCK_HINT.reserved}>
                    {formatNumber((selected.line?.quantityReserved ?? selected.level.reserved))}
                  </DrawerField>
                  <DrawerField label="Chờ kiểm định/không đạt" hint={STOCK_HINT.blocked}>
                    {formatNumber(selected.line?.quantityBlocked ?? selected.level.blocked)}
                  </DrawerField>
                  <DrawerField label="Khả dụng" hint={STOCK_HINT.available}>
                    {formatNumber((selected.line?.available ?? selected.level.available))}
                  </DrawerField>
                  <DrawerField label="Tồn tối thiểu">{selected.level.minStock > 0 ? formatNumber(selected.level.minStock) : ''}</DrawerField>
                  <DrawerField label="Tồn tối đa">{selected.level.maxStock > 0 ? formatNumber(selected.level.maxStock) : ''}</DrawerField>
                </div>
              </DrawerSection>

              {selected.material.isSerialized || selected.material.trackingMode === 'SERIAL' ? (
                <DrawerSection title={warehouse ? 'Serial tại kho này' : 'Serial'}>
                  <SerialPanel
                    material={selected.material}
                    statuses={statuses}
                    usageStates={usageStates}
                    warehouseCode={warehouse?.code}
                    warehouseCodeById={warehouseCodeById}
                  />
                </DrawerSection>
              ) : null}

              <DrawerSection title={warehouse ? 'Lịch sử xuất nhập tại kho này' : 'Lịch sử xuất nhập'}>
                <MaterialHistorySection
                  material={selected.material}
                  warehouses={warehouses}
                  warehouseId={warehouse?.id}
                />
              </DrawerSection>

              <DrawerSection title="Tồn theo kho">
                <MaterialStockSection material={selected.material} stock={stock} warehouses={warehouses} />
              </DrawerSection>

              {selected.material.kind !== 'SERVICE' ? (
                <DrawerSection title="Vị trí lưu trữ">
                  <StorageLocationPanel
                    material={selected.material}
                    warehouses={warehouses}
                    templateLevels={locationLevels}
                    canManage={canEditLocation && selected.material.isActive}
                    requireEditMode
                  />
                </DrawerSection>
              ) : null}
            </SheetBody>
          </SheetContent>
        </Sheet>
      ) : null}
    </section>
  );
}
