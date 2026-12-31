'use client';

import type {
  CreateMaterialRequest,
  ImportConflictPolicy,
  ImportFailure,
  ImportMaterialRow,
  InventoryTradeCatalog,
  Material,
  UpdateMaterialRequest,
  Warehouse,
} from '@enterprise-platform/contracts-inventory';
import { toast } from '@enterprise-platform/shared-ui';
import { ChevronDown, Download, Plus, QrCode, Upload } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  createMaterial,
  deleteMaterial,
  importMaterials,
  loadInventorySettings,
  loadStorageLocations,
  loadTradeItems,
  saveInventorySetting,
  reactivateMaterial,
  retireMaterial,
  updateMaterial,
} from '../inventory-api';
import {
  DEFAULT_EXPORT_COLUMNS,
  EMPTY_FILTER,
  EXPORT_COLUMNS,
  TRADE_STATUS_LABEL,
  TRADE_GROUP_LABEL,
  categoryChoices,
  exportTradeItems,
  filterTradeItems,
  formatSalePrice,
  tradeGroupOf,
  usageChoices,
  usageLabel,
  type ExportColumnKey,
  type TradeFilter,
  type TradeGroup,
  type TradeStatus,
} from '../trade-items.model';
import { ExportColumnsDialog } from './export-columns-dialog';
import type { StockRow } from './material-drawer-sections';
import { PrintQrDialog } from './print-qr-dialog';
import { TradeItemDrawer } from './trade-item-drawer';
import { TradeItemFormDialog } from './trade-item-form-dialog';
import { TradeStatusBadge } from './trade-status-badge';
import { TradeItemImportDialog } from './trade-item-import-dialog';
import type { CatalogAdditions } from '../trade-import.model';
import { ActionMenu } from '../ui/action-menu';
import { Button } from '../ui/button';
import { cn } from '../ui/cn';
import { DataTable, type DataColumn } from '../ui/data-table';
import { FillCard } from '../ui/fill-card';
import { FilterBar, FilterReset, FilterSearch, FilterSelect } from '../ui/filter-bar';

/** Số dòng mỗi yêu cầu nhập Excel; 50 dòng dài nhất cũng còn xa mức 100 KB. */
const IMPORT_BATCH_SIZE = 50;

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

/**
 * Tab Hàng hóa của trang Kho hàng: danh mục mặt hàng (hàng hóa, dịch vụ) với phân loại, cách sử dụng và giá bán.
 * Phân loại và cách sử dụng chọn từ danh mục khai trong Cài đặt. Tab này không đổi tồn, chỉ xem, tạo, sửa,
 * nhập và xuất danh sách; tồn kho và lịch sử xuất nhập hiện ở drawer chi tiết.
 */
export function TradeItemsPage({
  canManage,
  canDeleteMaterial,
  warehouses,
  stock = [],
  catalog,
  units,
  serviceUnits,
  locationLevels,
  onChanged,
  onCatalogChanged,
}: {
  canManage: boolean;
  canDeleteMaterial?: boolean;
  warehouses: readonly Warehouse[];
  /** Tồn theo kho của mọi mặt hàng, để drawer hiện nhóm Tồn kho. */
  stock?: readonly StockRow[];
  /** Danh mục phân loại và sử dụng; chưa nạp xong thì các ô chọn tạm rỗng. */
  catalog?: InventoryTradeCatalog;
  /** Danh mục đơn vị tính khai ở Cài đặt, làm lựa chọn cho ô Đơn vị của form. */
  units?: readonly string[];
  /** Danh mục đơn vị của dịch vụ khai ở Cài đặt; dịch vụ chọn từ đây, không dùng đơn vị của hàng hóa. */
  serviceUnits?: readonly string[];
  /** Mẫu tên cấp vị trí lưu trữ khai ở Cài đặt, cho nhóm Vị trí lưu trữ của drawer. */
  locationLevels?: readonly string[];
  /** Gọi sau khi tạo, sửa hoặc nhập xong, để tab Nhà kho nạp lại danh mục. */
  onChanged?: () => void;
  /** Gọi sau khi nhập Excel thêm mục vào danh mục Cài đặt, để màn hình tải lại danh mục. */
  onCatalogChanged?: () => void;
}) {
  const [items, setItems] = useState<readonly Material[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string>();
  const [filter, setFilter] = useState<TradeFilter>(EMPTY_FILTER);
  const [selectedCode, setSelectedCode] = useState<string>();
  const [dialog, setDialog] = useState<{ kind: 'form' } | { kind: 'import' } | { kind: 'export' }>();
  /** Mã đang tích chọn để in tem QR (giữ khi đổi bộ lọc). */
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());
  const [printing, setPrinting] = useState(false);
  /** Vị trí kệ chính của từng mã, nạp khi mở hộp thoại in. */
  const [shelves, setShelves] = useState<ReadonlyMap<string, string>>(new Map());
  const [saving, setSaving] = useState(false);

  const reload = useCallback(async () => {
    try {
      setItems(await loadTradeItems());
      setLoadError(undefined);
    } catch (error) {
      setLoadError(errorMessage(error, 'Không tải được danh sách hàng hóa.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const categoryOptions = useMemo(
    () => categoryChoices(items, catalog, filter.group),
    [items, catalog, filter.group],
  );
  const usageOptions = useMemo(() => usageChoices(items, catalog), [items, catalog]);
  /** Mã mặt hàng có vị trí lưu trữ khớp chữ đang tìm; server tìm có chờ nhịp gõ, lỗi thì bỏ qua (chỉ tìm theo mã, tên). */
  const [locationMatches, setLocationMatches] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    const term = filter.search.trim();
    if (term.length < 2) {
      setLocationMatches(new Set());
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      loadStorageLocations({ q: term, limit: 500 })
        .then((rows) => {
          if (!cancelled) setLocationMatches(new Set(rows.map((row) => row.materialCode)));
        })
        .catch(() => {
          if (!cancelled) setLocationMatches(new Set());
        });
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [filter.search]);
  const filtered = useMemo(() => filterTradeItems(items, filter, locationMatches), [items, filter, locationMatches]);
  const selected = items.find((item) => item.code === selectedCode);

  const change = (patch: Partial<TradeFilter>) => {
    setFilter((current) => ({ ...current, ...patch }));
  };

  const statusOptions = (Object.keys(TRADE_STATUS_LABEL) as TradeStatus[]).map((value) => ({
    value,
    label: TRADE_STATUS_LABEL[value],
  }));

  /**
   * Ghi một thay đổi rồi nạp lại danh sách. Thất bại thì ném lại để form hoặc drawer đang mở
   * hiện lý do ngay trong khung của nó (thông báo ở đầu trang bị lớp phủ che mất).
   */
  const save = async (work: () => Promise<string | { title: string; description?: string }>) => {
    setSaving(true);
    try {
      const text = await work();
      await reload();
      onChanged?.();
      // Kết quả hiện bằng toast tự ẩn (như HRM), không để dải thông báo nằm lại trên trang.
      toast.success(text);
      setDialog(undefined);
    } finally {
      setSaving(false);
    }
  };

  /** Thêm vào Cài đặt các phân loại, cách sử dụng mới của tệp; đọc bản mới nhất để không ghi đè người khác vừa sửa. */
  const addToCatalog = async (additions: CatalogAdditions) => {
    if (additions.goodsCategories.length + additions.serviceCategories.length + additions.usageModes.length === 0) {
      return;
    }
    const settings = await loadInventorySettings();
    const entry = settings['catalog.trade'];
    const merge = (current: readonly string[], added: readonly string[]) => [
      ...current,
      ...added.filter((value) => !current.includes(value)),
    ];
    await saveInventorySetting(
      'catalog.trade',
      {
        ...entry.value,
        goodsCategories: merge(entry.value.goodsCategories, additions.goodsCategories),
        serviceCategories: merge(entry.value.serviceCategories, additions.serviceCategories),
        usageModes: merge(entry.value.usageModes, additions.usageModes),
      },
      entry.version,
    );
    onCatalogChanged?.();
  };

  const importRows = async (rows: ImportMaterialRow[], additions: CatalogAdditions, onConflict: ImportConflictPolicy) => {
    const failures: ImportFailure[] = [];
    const skipped: { line: number; message: string }[] = [];
    let created = 0;
    let updated = 0;
    try {
      await addToCatalog(additions);
    } catch (error) {
      // Không thêm được danh mục thì không nhập: dòng sẽ mang phân loại chưa khai báo.
      return {
        created,
        updated,
        skipped,
        failures: [{ line: 0, message: errorMessage(error, 'Không cập nhật được danh mục trong Cài đặt.') }],
      };
    }
    // Chia lô nhỏ: thân yêu cầu mặc định của máy chủ chỉ 100 KB, mà một dòng có thể dài vài trăm byte (tên, mô tả).
    for (let start = 0; start < rows.length; start += IMPORT_BATCH_SIZE) {
      const batch = rows.slice(start, start + IMPORT_BATCH_SIZE);
      try {
        const outcome = await importMaterials({ rows: batch, onConflict });
        created += outcome.created;
        updated += outcome.updated;
        skipped.push(...outcome.skipped);
        failures.push(...outcome.failures);
      } catch (error) {
        const message = errorMessage(error, 'Không nhập được lô này.');
        failures.push(...batch.map((row) => ({ line: row.line, message })));
      }
    }
    await reload();
    if (created + updated > 0) onChanged?.();
    return { created, updated, skipped, failures };
  };

  const groupOptions = [
    { value: '', label: 'Mọi nhóm' },
    ...(Object.keys(TRADE_GROUP_LABEL) as TradeGroup[]).map((value) => ({ value, label: TRADE_GROUP_LABEL[value] })),
  ];
  const categoryFilterOptions = [{ value: '', label: 'Mọi phân loại' }, ...categoryOptions];
  const usageFilterOptions = [{ value: '', label: 'Mọi cách sử dụng' }, ...usageOptions];
  const isFiltered =
    filter.search !== EMPTY_FILTER.search ||
    filter.group !== EMPTY_FILTER.group ||
    filter.category !== EMPTY_FILTER.category ||
    filter.usage !== EMPTY_FILTER.usage ||
    filter.status !== EMPTY_FILTER.status;

  const allChecked = filtered.length > 0 && filtered.every((item) => checked.has(item.code));
  const someChecked = !allChecked && filtered.some((item) => checked.has(item.code));
  const toggleOne = (code: string) =>
    setChecked((current) => {
      const next = new Set(current);
      if (next.has(code)) next.delete(code);
      else next.add(code);
      return next;
    });
  const toggleAll = () =>
    setChecked((current) => {
      const next = new Set(current);
      if (allChecked) for (const item of filtered) next.delete(item.code);
      else for (const item of filtered) next.add(item.code);
      return next;
    });
  const openPrint = () => {
    setPrinting(true);
    // Vị trí kệ chỉ để in thêm trên tem: lỗi thì in không có kệ.
    loadStorageLocations({ limit: 5000 })
      .then((rows) => {
        const map = new Map<string, string>();
        for (const row of rows) if (row.isPrimary || !map.has(row.materialCode)) map.set(row.materialCode, row.locationText);
        setShelves(map);
      })
      .catch(() => undefined);
  };
  const printItems = useMemo(
    () =>
      items
        .filter((item) => checked.has(item.code))
        .map((item) => ({ code: item.code, name: item.name, unit: item.unit, location: shelves.get(item.code) })),
    [items, checked, shelves],
  );

  const columns = useMemo<DataColumn<Material>[]>(() => {
    // Mã đã ngừng dùng: chữ xám hơn để phân biệt ngay trong danh sách "Tất cả trạng thái".
    const tone = (item: Material) => (item.isActive ? undefined : 'text-slate-500');
    return [
      {
        key: 'select',
        header: (
          <input
            type="checkbox"
            aria-label="Chọn tất cả hàng hóa đang lọc"
            title="Chọn tất cả đang lọc để in mã QR"
            className="cursor-pointer"
            checked={allChecked}
            ref={(element) => {
              if (element) element.indeterminate = someChecked;
            }}
            onChange={toggleAll}
          />
        ),
        label: 'Chọn',
        width: 44,
        minWidth: 44,
        align: 'center',
        sortValue: false,
        render: (item) => (
          <span className="inline-flex" onClick={(event) => event.stopPropagation()}>
            <input
              type="checkbox"
              aria-label={`Chọn ${item.code}`}
              className="cursor-pointer"
              checked={checked.has(item.code)}
              onChange={() => toggleOne(item.code)}
            />
          </span>
        ),
      },
      {
        key: 'code',
        header: 'Mã',
        width: 140,
        minWidth: 100,
        sortValue: (item) => item.code,
        render: (item) => <span className={cn('font-mono text-sm', tone(item))}>{item.code}</span>,
      },
      {
        key: 'name',
        header: 'Tên',
        width: 280,
        minWidth: 160,
        sortValue: (item) => item.name,
        render: (item) => <span className={tone(item)}>{item.name}</span>,
      },
      {
        key: 'group',
        header: 'Nhóm',
        width: 100,
        minWidth: 84,
        sortValue: (item) => TRADE_GROUP_LABEL[tradeGroupOf(item)],
        render: (item) => <span className={tone(item)}>{TRADE_GROUP_LABEL[tradeGroupOf(item)]}</span>,
      },
      {
        key: 'category',
        header: 'Phân loại',
        width: 150,
        minWidth: 100,
        sortValue: (item) => item.tradeCategory,
        render: (item) => <span className={tone(item)}>{item.tradeCategory || '—'}</span>,
      },
      {
        key: 'unit',
        header: 'ĐVT',
        width: 76,
        minWidth: 72,
        sortValue: (item) => item.unit,
        render: (item) => <span className={cn('text-sm text-slate-600', tone(item))}>{item.unit || '—'}</span>,
      },
      {
        key: 'usage',
        header: 'Sử dụng',
        width: 140,
        minWidth: 100,
        sortValue: (item) => usageLabel(item.tradeMode),
        render: (item) => <span className={tone(item)}>{usageLabel(item.tradeMode) || '—'}</span>,
      },
      {
        key: 'price',
        header: 'Giá',
        width: 120,
        minWidth: 90,
        align: 'right',
        sortValue: (item) => item.salePrice,
        render: (item) => <span className={cn('tabular-nums', tone(item))}>{formatSalePrice(item.salePrice)}</span>,
      },
      {
        key: 'status',
        header: 'Trạng thái',
        width: 140,
        minWidth: 124,
        sortValue: (item) => (item.isActive ? 1 : 0),
        render: (item) => <TradeStatusBadge active={item.isActive} />,
      },
    ];
  }, [checked, allChecked, someChecked]);

  return (
    <section className="flex flex-col gap-3">
      <FillCard>
        <FilterBar className="flex-nowrap items-start">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2.5">
          <FilterSearch
            value={filter.search}
            placeholder="Tìm mã, tên, barcode hoặc vị trí…"
            aria-label="Tìm hàng hóa"
            onChange={(value) => change({ search: value })}
          />
          <FilterSelect
            aria-label="Lọc theo nhóm"
            value={filter.group}
            options={groupOptions}
            // Phân loại thuộc danh sách của từng nhóm: đổi nhóm thì bỏ phân loại đang lọc.
            onChange={(value) => change({ group: (value || '') as TradeGroup | '', category: '' })}
          />
          <FilterSelect
            aria-label="Lọc theo phân loại"
            value={filter.category}
            options={categoryFilterOptions}
            searchable
            onChange={(value) => change({ category: value || '' })}
          />
          <FilterSelect
            aria-label="Lọc theo cách sử dụng"
            value={filter.usage}
            options={usageFilterOptions}
            onChange={(value) => change({ usage: value || '' })}
          />
          <FilterSelect
            aria-label="Lọc theo trạng thái"
            value={filter.status}
            options={statusOptions}
            onChange={(value) => change({ status: (value || 'ACTIVE') as TradeStatus })}
          />
          {isFiltered ? <FilterReset onClick={() => change(EMPTY_FILTER)} /> : null}
          </div>
          <div className="ml-auto flex shrink-0 flex-wrap items-center justify-end gap-2">
            <Button type="button" variant="outline" size="lg" className="whitespace-nowrap" disabled={checked.size === 0} onClick={openPrint}>
              <QrCode size={14} />
              In mã QR{checked.size > 0 ? ` (${checked.size})` : ''}
            </Button>
            <ActionMenu
              label="Export"
              trigger={
                <>
                  <Download size={14} />
                  Export
                  <ChevronDown size={14} />
                </>
              }
              items={[
                { key: 'all', label: 'Xuất tất cả', hidden: filtered.length === 0, onSelect: () => void exportTradeItems(filtered, DEFAULT_EXPORT_COLUMNS) },
                { key: 'pick', label: 'Chọn trường để export', hidden: filtered.length === 0, onSelect: () => setDialog({ kind: 'export' }) },
              ]}
            />
            {canManage ? (
              <Button type="button" variant="outline" size="lg" className="whitespace-nowrap" onClick={() => setDialog({ kind: 'import' })}>
                <Upload size={14} />
                Nhập Excel
              </Button>
            ) : null}
            {canManage ? (
              <Button type="button" size="lg" className="whitespace-nowrap" onClick={() => setDialog({ kind: 'form' })}>
                <Plus size={14} />
                Tạo mới
              </Button>
            ) : null}
          </div>
        </FilterBar>

        <DataTable<Material>
          tableId="inventory.goods.items"
          aria-label="Danh sách hàng hóa"
          className="min-h-0 flex-1"
          columns={columns}
          rows={filtered}
          rowKey={(item) => item.id}
          selectedKey={selected?.id ?? null}
          onRowClick={(item) => setSelectedCode(item.code)}
          loading={loading}
          pagination={{ defaultPageSize: 20 }}
          empty={
            <span role={loadError ? 'alert' : undefined}>
              {loadError ?? (items.length === 0 ? 'Chưa có hàng hóa nào.' : 'Không có hàng hóa phù hợp bộ lọc.')}
            </span>
          }
        />
      </FillCard>

      {selected ? (
        <TradeItemDrawer
          key={selected.code}
          item={selected}
          warehouses={warehouses}
          stock={stock}
          canManage={canManage}
          busy={saving}
          onRetire={() =>
            save(async () => {
              const result = await retireMaterial(selected.code);
              setSelectedCode(undefined);
              // Lý do của Kho mở đầu bằng "Đã ngừng dùng." nên bỏ câu đó khỏi phần mô tả để tiêu đề không lặp lại.
              const reason = (result.reason ?? '').replace(/^Đã ngừng dùng[.,]?\s*/, '').trim();
              return { title: `Đã ngừng dùng ${selected.code}`, ...(reason ? { description: reason } : {}) };
            })
          }
          onReactivate={() =>
            save(async () => {
              await reactivateMaterial(selected.code);
              // Đang xem danh sách "Ngừng dùng" thì mã vừa dùng lại không còn trong danh sách: đóng drawer.
              if (filter.status === 'INACTIVE') setSelectedCode(undefined);
              return `Đã dùng lại ${selected.code}`;
            })
          }
          onDelete={canDeleteMaterial ? () =>
            save(async () => {
              await deleteMaterial(selected.code);
              setSelectedCode(undefined);
              return `Đã xóa ${selected.code}`;
            })
          : undefined}
          onClose={() => setSelectedCode(undefined)}
          catalog={catalog}
          units={units}
          serviceUnits={serviceUnits}
          locationLevels={locationLevels}
          onSave={(patch: UpdateMaterialRequest) =>
            save(async () => `Đã cập nhật ${(await updateMaterial(selected.code, patch)).code}.`)
          }
        />
      ) : null}

      {printing ? <PrintQrDialog items={printItems} onClose={() => setPrinting(false)} /> : null}
      {dialog?.kind === 'form' ? (
        <TradeItemFormDialog
          catalog={catalog}
          units={units}
          serviceUnits={serviceUnits}
          busy={saving}
          onCancel={() => setDialog(undefined)}
          onCreate={(input: CreateMaterialRequest) =>
            save(async () => `Đã tạo ${(await createMaterial(input)).code}.`)
          }
        />
      ) : null}
      {dialog?.kind === 'export' ? (
        <ExportColumnsDialog
          title="Xuất hàng hóa ra Excel"
          rowCount={filtered.length}
          options={EXPORT_COLUMNS.map((column) => ({ key: column.key, label: column.header }))}
          defaults={DEFAULT_EXPORT_COLUMNS}
          storageKey="inventory.goods.export-columns"
          onExport={(keys) => exportTradeItems(filtered, keys as ExportColumnKey[])}
          onClose={() => setDialog(undefined)}
        />
      ) : null}
      {dialog?.kind === 'import' ? (
        <TradeItemImportDialog catalog={catalog} existingCodes={items.map((item) => item.code)} onCancel={() => setDialog(undefined)} onImport={importRows} />
      ) : null}
    </section>
  );
}
