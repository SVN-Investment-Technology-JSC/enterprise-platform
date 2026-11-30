'use client';

import {
  STOCK_DOCUMENT_STATUSES,
  STOCK_DOCUMENT_TYPES,
  type Material,
  type StockDocument,
  type StockDocumentStatus,
  type StockDocumentType,
  type StockMovementEntry,
  type StockMovementListQuery,
  type Warehouse,
} from '@enterprise-platform/contracts-inventory';
import { formatDate } from '@enterprise-platform/shared-ui';
import { Drawer } from 'antd';
import { FilePlus2, RotateCw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { loadStockDocument, loadStockMovements } from '../inventory-api';
import { formatDateTime, formatNumber } from '../inventory-labels';
import { useInventoryPermissions } from '../inventory-permissions';
import {
  STOCK_DOCUMENT_STATUS_LABEL,
  STOCK_DOCUMENT_TYPE_LABEL,
  documentToDraft,
  emptyDraft,
  sourceTypeLabel,
  type DocumentDraft,
} from '../stock-document.model';
import {
  MOVEMENT_SOURCE_OPTIONS,
  MOVEMENT_VIEWS,
  movementTypeLabel,
  movementWarehouseLabel,
  type MovementHashTarget,
  type MovementView,
} from '../stock-movement.model';
import { directionOfType } from '../inventory-overview.model';
import { useUserLabel } from '../user-names';
import { IssueRequestPanel } from './issue-request-panel';
import { StockDocumentDetail } from './stock-document-detail';
import { StockDocumentForm } from './stock-document-form';
import { StockDocumentApproval } from './stock-document-list';
import { DocumentStatusBadge, errorMessage } from './stock-document-parts';
import { ListHeader, MovementTypeTag, QuantityText, UnitCell } from './movement-cells';
import { Button } from '../ui/button';
import { cn } from '../ui/cn';
import { DataTable, type DataColumn } from '../ui/data-table';
import { FillCard } from '../ui/fill-card';
import { FilterBar, FilterDateRange, FilterReset, FilterSearch, FilterSelect } from '../ui/filter-bar';
import { usePersistedPageSize } from '../ui/use-page-size';

const SEARCH_DELAY_MS = 300;

const TYPE_OPTIONS = [
  { value: '', label: 'Mọi loại' },
  ...STOCK_DOCUMENT_TYPES.map((type) => ({ value: type, label: STOCK_DOCUMENT_TYPE_LABEL[type] })),
];
const STATUS_OPTIONS = [
  { value: '', label: 'Mọi trạng thái' },
  ...STOCK_DOCUMENT_STATUSES.map((status) => ({ value: status, label: STOCK_DOCUMENT_STATUS_LABEL[status] })),
];

const rowKey = (entry: StockMovementEntry) => `${entry.kind}:${entry.id}`;

/** Bút toán từ trước khi có chứng từ: chỉ xem, không có thao tác. */
function LegacyEntryDrawer({ entry, onClose }: { entry: StockMovementEntry; onClose: () => void }) {
  const userName = useUserLabel();
  return (
    <Drawer open onClose={onClose} size="min(560px, 96vw)" destroyOnHidden title={`Bút toán cũ ${entry.code}`}>
      <p className="my-[0.6rem] rounded-[0.55rem] border border-amber-200 bg-amber-50 px-[0.8rem] py-[0.6rem] text-xs text-amber-800">
        Bút toán cũ không có chứng từ kèm theo; chỉ để tra cứu, không sửa hay đảo được.
      </p>
      <div className="my-4 grid grid-cols-[repeat(auto-fill,minmax(12rem,1fr))] gap-3 [&>div]:flex [&>div]:flex-col [&>div]:gap-[0.15rem] [&_span]:text-xs [&_span]:font-bold [&_span]:text-slate-500 [&_small]:break-all [&_small]:text-xs [&_small]:text-slate-500">
        <div>
          <span>Loại</span>
          <strong>{movementTypeLabel(entry)}</strong>
        </div>
        <div>
          <span>Kho</span>
          <strong>{entry.warehouseCode}</strong>
        </div>
        <div>
          <span>Thời điểm ghi</span>
          <strong>{formatDateTime(entry.occurredAt)}</strong>
        </div>
        <div>
          <span>Nguồn phát sinh</span>
          <strong>{sourceTypeLabel(entry.sourceType)}</strong>
        </div>
        <div>
          <span>Mặt hàng</span>
          <strong>{entry.materialCode ?? '—'}</strong>
          {entry.materialName ? <small>{entry.materialName}</small> : null}
        </div>
        <div>
          <span>Số lượng</span>
          <strong>{formatNumber(entry.quantityTotal)}</strong>
        </div>
        <div>
          <span>Người ghi</span>
          <strong>{userName(entry.createdBy)}</strong>
        </div>
      </div>
      {entry.note ? <p className="text-xs text-slate-500">Ghi chú: {entry.note}</p> : null}
    </Drawer>
  );
}

/** Danh sách gộp: một dòng cho mỗi chứng từ và mỗi bút toán cũ, do server gộp và phân trang. */
function MovementList({
  warehouses,
  materials,
  initialDocumentKey,
  onPendingCount,
  onNotice,
  onStockChanged,
}: {
  warehouses: readonly Warehouse[];
  materials: readonly Material[];
  initialDocumentKey?: string;
  onPendingCount: (count: number) => void;
  onNotice: (message: string) => void;
  onStockChanged?: () => void;
}) {
  const permissions = useInventoryPermissions();
  const capabilities = {
    canWriteTransactions: permissions.canWriteTransactions,
    canApproveDocuments: permissions.canApproveDocuments,
    canReverseDocuments: permissions.canReverseDocuments,
  };
  const userName = useUserLabel();
  const [searchText, setSearchText] = useState('');
  const [search, setSearch] = useState('');
  const [sourceType, setSourceType] = useState('');
  const [docType, setDocType] = useState('');
  const [status, setStatus] = useState('');
  const [warehouseCode, setWarehouseCode] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = usePersistedPageSize('inventory.movements.list');

  const [rows, setRows] = useState<StockMovementEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [opened, setOpened] = useState<StockDocument>();
  const [legacy, setLegacy] = useState<StockMovementEntry>();
  const [form, setForm] = useState<{ draft: DocumentDraft; id?: string; key: number }>();

  // Gõ xong mới tìm, để không gọi server theo từng phím.
  // Chỉ về trang 1 khi từ khoá thật sự đổi: lần chạy đầu lúc mở màn (từ khoá rỗng như cũ) không được kéo người
  // dùng đang bấm "Trang sau" về lại trang 1.
  useEffect(() => {
    const next = searchText.trim();
    if (next === search) return undefined;
    const timer = setTimeout(() => {
      setSearch(next);
      setPage(1);
    }, SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [searchText, search]);

  const query = useMemo<StockMovementListQuery>(
    () => ({
      search: search || undefined,
      sourceType: sourceType || undefined,
      docType: (docType || undefined) as StockDocumentType | undefined,
      status: (status || undefined) as StockDocumentStatus | undefined,
      warehouseCode: warehouseCode || undefined,
      fromDate: fromDate || undefined,
      toDate: toDate || undefined,
      limit: pageSize,
      offset: (page - 1) * pageSize,
    }),
    [search, sourceType, docType, status, warehouseCode, fromDate, toDate, page, pageSize],
  );
  const queryKey = JSON.stringify(query);

  const reload = useCallback(async () => {
    setLoading(true);
    setError(undefined);
    try {
      const result = await loadStockMovements(JSON.parse(queryKey) as StockMovementListQuery);
      setRows([...(result.rows ?? [])]);
      setTotal(result.total ?? 0);
      onPendingCount(result.pendingCount ?? 0);
    } catch (cause) {
      // Không quay về ghép hai API cũ: hai đường cho ra hai kết quả khác nhau.
      setError(errorMessage(cause, 'Không tải được danh sách xuất/nhập kho.'));
    } finally {
      setLoading(false);
    }
  }, [queryKey, onPendingCount]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const openDocument = useCallback(async (key: string) => {
    try {
      setOpened(await loadStockDocument(key));
    } catch (cause) {
      setError(errorMessage(cause, 'Không mở được chứng từ.'));
    }
  }, []);

  // Link cũ kiểu `#vouchers/<id>` hoặc `#stock/movements/<id>` mở thẳng chi tiết.
  useEffect(() => {
    if (initialDocumentKey) void openDocument(initialDocumentKey);
  }, [initialDocumentKey, openDocument]);

  const changed = (document: StockDocument, message: string) => {
    onNotice(message);
    setOpened(document);
    void reload();
    if (document.status === 'POSTED') onStockChanged?.();
  };

  const filtersChanged = (apply: () => void) => {
    apply();
    setPage(1);
  };

  const warehouseOptions = [
    { value: '', label: 'Mọi kho' },
    ...warehouses.map((item) => ({ value: item.code, label: `${item.code} - ${item.name}` })),
  ];

  const unitByCode = useMemo(() => new Map(materials.map((item) => [item.code, item.unit])), [materials]);
  const filtered = Boolean(searchText || sourceType || docType || status || warehouseCode || fromDate || toDate);

  const columns: DataColumn<StockMovementEntry>[] = [
    {
      key: 'code',
      header: 'Số chứng từ',
      width: 200,
      minWidth: 150,
      sortValue: (entry) => entry.code,
      render: (entry) => (
        <span className="flex flex-col">
          <span className="break-words font-semibold text-blue-700">{entry.code}</span>
          {entry.kind === 'legacy' ? <span className="text-xs text-slate-500">Bút toán cũ</span> : null}
        </span>
      ),
    },
    {
      key: 'movementDate',
      header: 'Ngày',
      width: 112,
      minWidth: 104,
      sortValue: (entry) => entry.occurredAt,
      render: (entry) => formatDate(entry.movementDate),
    },
    {
      key: 'type',
      header: 'Loại',
      width: 160,
      minWidth: 112,
      sortValue: (entry) => movementTypeLabel(entry),
      render: (entry) => <MovementTypeTag label={movementTypeLabel(entry)} direction={directionOfType(entry.type)} />,
    },
    {
      key: 'sourceType',
      header: 'Nguồn phát sinh',
      width: 140,
      minWidth: 88,
      sortValue: (entry) => sourceTypeLabel(entry.sourceType),
      render: (entry) => sourceTypeLabel(entry.sourceType),
    },
    {
      key: 'warehouse',
      header: 'Kho',
      width: 130,
      minWidth: 80,
      sortValue: (entry) => entry.warehouseCode,
      render: (entry) => movementWarehouseLabel(entry),
    },
    {
      key: 'material',
      header: 'Mặt hàng',
      width: 230,
      minWidth: 108,
      sortValue: (entry) => entry.materialCode ?? '',
      render: (entry) =>
        entry.materialCode ? (
          <span className="flex flex-col">
            <span className="break-words font-medium">
              {entry.materialCode}
              {entry.lineCount > 1 ? <span className="font-normal text-slate-500"> +{entry.lineCount - 1} dòng</span> : null}
            </span>
            {entry.materialName ? <span className="break-words text-xs text-slate-500">{entry.materialName}</span> : null}
          </span>
        ) : (
          <span className="text-slate-400">—</span>
        ),
    },
    {
      key: 'quantityTotal',
      header: 'Số lượng',
      width: 116,
      minWidth: 92,
      align: 'right',
      sortValue: (entry) => entry.quantityTotal,
      render: (entry) => <QuantityText direction={directionOfType(entry.type)} value={entry.quantityTotal} />,
    },
    {
      // Phiếu một dòng có ĐVT của vật tư; phiếu nhiều dòng không biết các dòng có cùng đơn vị hay không nên để "—" (xem ngăn kéo).
      key: 'unit',
      header: 'ĐVT',
      width: 76,
      minWidth: 72,
      sortValue: (entry) => (entry.lineCount === 1 && entry.materialCode ? (unitByCode.get(entry.materialCode) ?? '') : ''),
      render: (entry) =>
        entry.lineCount === 1 && entry.materialCode ? (
          <UnitCell unit={unitByCode.get(entry.materialCode)} />
        ) : (
          <span className="text-sm text-slate-600" title="Phiếu nhiều dòng: xem đơn vị từng dòng ở ngăn kéo">
            —
          </span>
        ),
    },
    {
      key: 'createdBy',
      header: 'Người lập',
      width: 140,
      minWidth: 76,
      sortValue: (entry) => userName(entry.createdBy),
      render: (entry) => userName(entry.createdBy),
    },
    {
      key: 'status',
      header: 'Trạng thái',
      width: 124,
      minWidth: 108,
      sortValue: (entry) => entry.status,
      render: (entry) => <DocumentStatusBadge status={entry.status} />,
    },
  ];

  return (
    <FillCard>
      <ListHeader title="Xuất/nhập kho" subtitle={`${formatNumber(total)} dòng`}>
        <Button type="button" variant="outline" onClick={() => void reload()} disabled={loading}>
          <RotateCw size={15} /> Tải lại
        </Button>
        {capabilities.canWriteTransactions ? (
          <Button
            type="button"
            onClick={() =>
              setForm({
                draft: emptyDraft('RECEIPT_PURCHASE', warehouses.find((item) => item.isActive)?.code ?? ''),
                key: Date.now(),
              })
            }
          >
            <FilePlus2 size={15} /> Lập chứng từ
          </Button>
        ) : null}
      </ListHeader>

      <FilterBar>
        <FilterSearch value={searchText} onChange={setSearchText} placeholder="Số chứng từ, mã hoặc tên mặt hàng" aria-label="Tìm kiếm" />
        <FilterSelect aria-label="Nguồn phát sinh" value={sourceType} options={MOVEMENT_SOURCE_OPTIONS} onChange={(value) => filtersChanged(() => setSourceType(value))} />
        <FilterSelect aria-label="Loại chứng từ" value={docType} options={TYPE_OPTIONS} onChange={(value) => filtersChanged(() => setDocType(value))} />
        <FilterSelect aria-label="Trạng thái" value={status} options={STATUS_OPTIONS} onChange={(value) => filtersChanged(() => setStatus(value))} />
        <FilterSelect aria-label="Kho" searchable value={warehouseCode} options={warehouseOptions} onChange={(value) => filtersChanged(() => setWarehouseCode(value))} />
        <FilterDateRange
          fromLabel="Từ ngày"
          toLabel="Đến ngày"
          from={fromDate}
          to={toDate}
          onFromChange={(value) => filtersChanged(() => setFromDate(value))}
          onToChange={(value) => filtersChanged(() => setToDate(value))}
        />
        {filtered ? (
          <FilterReset
            onClick={() => {
              setSearchText('');
              setSourceType('');
              setDocType('');
              setStatus('');
              setWarehouseCode('');
              setFromDate('');
              setToDate('');
              setPage(1);
            }}
          />
        ) : null}
      </FilterBar>

      {error ? (
        <p role="alert" className="m-3 flex flex-wrap items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-800">
          {error}
          <Button type="button" variant="outline" size="sm" onClick={() => void reload()}>
            Thử lại
          </Button>
        </p>
      ) : null}

      <DataTable<StockMovementEntry>
        tableId="inventory.movements.list"
        aria-label="Danh sách xuất/nhập kho"
        columns={columns}
        rows={rows}
        rowKey={rowKey}
        loading={loading}
        onRowClick={(entry) => (entry.kind === 'document' ? void openDocument(entry.id) : setLegacy(entry))}
        className="min-h-0 flex-1"
        empty="Chưa có phát sinh nào khớp bộ lọc."
        summaryExtra="Sắp xếp trong trang hiện tại"
        pagination={{ controlled: { page, pageSize, total, onPageChange: setPage, onPageSizeChange: (next) => { setPageSize(next); setPage(1); } } }}
      />

      {opened ? (
        <StockDocumentDetail
          document={opened}
          capabilities={capabilities}
          onEdit={(document) => {
            setOpened(undefined);
            setForm({ draft: documentToDraft(document), id: document.id, key: Date.now() });
          }}
          onChanged={changed}
          onClose={() => setOpened(undefined)}
        />
      ) : null}

      {legacy ? <LegacyEntryDrawer entry={legacy} onClose={() => setLegacy(undefined)} /> : null}

      {form ? (
        <StockDocumentForm
          key={form.key}
          open
          documentId={form.id}
          initial={form.draft}
          warehouses={warehouses}
          materials={materials}
          onSaved={(document, message) => {
            setForm(undefined);
            changed(document, message);
          }}
          onClose={() => setForm(undefined)}
        />
      ) : null}
    </FillCard>
  );
}

/**
 * Tab "Xuất/nhập kho": một nơi theo dõi mọi lần xuất, nhập, thay cho ba mục
 * Chứng từ kho, Duyệt chứng từ, Yêu cầu xuất từ đơn bán. Góc nhìn Chờ duyệt và
 * Yêu cầu xuất dùng lại nguyên màn cũ, nên quyền và nghiệp vụ không đổi.
 */
export function StockMovementHub({
  warehouses,
  materials,
  target,
  onNotice,
  onStockChanged,
}: {
  warehouses: readonly Warehouse[];
  materials: readonly Material[];
  /** Góc nhìn và chứng từ cần mở, phân giải từ hash (link cũ hoặc thông báo). */
  target?: MovementHashTarget;
  onNotice: (message: string) => void;
  onStockChanged?: () => void;
}) {
  const [view, setView] = useState<MovementView>(target?.view ?? 'all');
  const [pendingCount, setPendingCount] = useState<number>();

  useEffect(() => {
    if (target) setView(target.view);
  }, [target]);

  return (
    <>
      <div className="mb-4 flex flex-wrap gap-[0.35rem]" role="tablist" aria-label="Góc nhìn xuất/nhập kho">
        {MOVEMENT_VIEWS.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={view === item.id}
            className={cn(
              'cursor-pointer rounded-[0.65rem] border-0 px-[0.95rem] py-2 text-sm font-medium',
              view === item.id
                ? 'bg-primary font-semibold text-primary-foreground'
                : 'bg-transparent text-slate-600 hover:bg-slate-100 hover:text-slate-900',
            )}
            onClick={() => setView(item.id)}
          >
            {item.label}
            {item.id === 'pending' && pendingCount ? ` (${formatNumber(pendingCount)})` : ''}
          </button>
        ))}
      </div>

      {view === 'all' ? (
        <MovementList
          warehouses={warehouses}
          materials={materials}
          initialDocumentKey={target?.view === 'all' ? target.documentKey : undefined}
          onPendingCount={setPendingCount}
          onNotice={onNotice}
          onStockChanged={onStockChanged}
        />
      ) : null}

      {view === 'pending' ? (
        <StockDocumentApproval warehouses={warehouses} onNotice={onNotice} onStockChanged={onStockChanged} />
      ) : null}

      {view === 'requests' ? (
        <IssueRequestPanel
          warehouses={warehouses}
          materials={materials}
          onNotice={onNotice}
          onStockChanged={onStockChanged}
        />
      ) : null}
    </>
  );
}
