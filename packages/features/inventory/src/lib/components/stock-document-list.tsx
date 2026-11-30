'use client';

import {
  STOCK_DOCUMENT_STATUSES,
  STOCK_DOCUMENT_TYPES,
  type Material,
  type StockDocument,
  type StockDocumentListQuery,
  type StockDocumentStatus,
  type StockDocumentType,
  type Warehouse,
} from '@enterprise-platform/contracts-inventory';
import { formatDate } from '@enterprise-platform/shared-ui';
import { FilePlus2, RotateCw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { loadStockDocuments } from '../inventory-api';
import { formatNumber } from '../inventory-labels';
import { directionOfType } from '../inventory-overview.model';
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
  DocumentActionBar,
  StockDocumentDetail,
} from './stock-document-detail';
import { StockDocumentForm } from './stock-document-form';
import { DocumentStatusBadge, errorMessage } from './stock-document-parts';
import {
  DocumentQuantityText,
  ListHeader,
  MovementTypeTag,
  documentQuantity,
  unitColumn,
} from './movement-cells';
import { Button } from '../ui/button';
import { DataTable, type DataColumn } from '../ui/data-table';
import { FillCard } from '../ui/fill-card';
import {
  FilterBar,
  FilterDateRange,
  FilterReset,
  FilterSelect,
} from '../ui/filter-bar';
import { usePersistedPageSize } from '../ui/use-page-size';

/** Tải một trang chứng từ theo bộ lọc; lỗi server hiện nguyên văn. */
function useDocumentPage(query: StockDocumentListQuery) {
  const [items, setItems] = useState<StockDocument[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const key = JSON.stringify(query);
  const reload = useCallback(async () => {
    setLoading(true);
    setError(undefined);
    try {
      const page = await loadStockDocuments(
        JSON.parse(key) as StockDocumentListQuery,
      );
      setItems([...page.items]);
      setTotal(page.total);
    } catch (cause) {
      setError(errorMessage(cause, 'Không tải được danh sách chứng từ.'));
    } finally {
      setLoading(false);
    }
  }, [key]);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { items, total, loading, error, reload };
}

/**
 * Cột chuẩn của bảng chứng từ: số chứng từ đứng đầu (định danh phiếu), số lượng căn phải chỉ có số rồi cột ĐVT riêng
 * (mọi dòng cùng đơn vị; khác đơn vị thì "—" và "nhiều ĐVT"). Bảng chờ duyệt bỏ cột Nguồn và Trạng thái rồi thêm Ghi chú, Thao tác.
 */
function baseColumns(): DataColumn<StockDocument>[] {
  return [
    {
      key: 'code',
      header: 'Số chứng từ',
      width: 200,
      minWidth: 150,
      sortValue: (document) => document.code,
      render: (document) => (
        <span className="break-words font-semibold text-blue-700">
          {document.code}
        </span>
      ),
    },
    {
      key: 'documentDate',
      header: 'Ngày',
      width: 112,
      minWidth: 104,
      sortValue: (document) => document.documentDate,
      render: (document) => formatDate(document.documentDate),
    },
    {
      key: 'docType',
      header: 'Loại',
      width: 160,
      minWidth: 112,
      sortValue: (document) => STOCK_DOCUMENT_TYPE_LABEL[document.docType],
      render: (document) => (
        <MovementTypeTag
          label={STOCK_DOCUMENT_TYPE_LABEL[document.docType]}
          direction={directionOfType(document.docType)}
        />
      ),
    },
    {
      key: 'warehouse',
      header: 'Kho',
      width: 150,
      minWidth: 88,
      sortValue: (document) => document.warehouseCode,
      render: (document) =>
        document.targetWarehouseCode
          ? `${document.warehouseCode} → ${document.targetWarehouseCode}`
          : document.warehouseCode,
    },
    {
      key: 'lines',
      header: 'Số dòng',
      width: 92,
      minWidth: 84,
      align: 'right',
      sortValue: (document) => document.lines.length,
      render: (document) => formatNumber(document.lines.length),
    },
    {
      key: 'quantity',
      header: 'Số lượng',
      width: 124,
      minWidth: 92,
      align: 'right',
      sortValue: (document) => documentQuantity(document).total,
      render: (document) => <DocumentQuantityText direction={directionOfType(document.docType)} document={document} />,
    },
    unitColumn((document) => documentQuantity(document).unit, { isMixed: (document) => documentQuantity(document).mixed }),
    {
      key: 'sourceType',
      header: 'Nguồn',
      width: 130,
      minWidth: 100,
      sortValue: (document) => sourceTypeLabel(document.sourceType),
      render: (document) => sourceTypeLabel(document.sourceType),
    },
    {
      key: 'status',
      header: 'Trạng thái',
      width: 124,
      minWidth: 108,
      sortValue: (document) => document.status,
      render: (document) => <DocumentStatusBadge status={document.status} />,
    },
  ];
}

const TYPE_OPTIONS = [
  { value: '', label: 'Mọi loại' },
  ...STOCK_DOCUMENT_TYPES.map((type) => ({
    value: type,
    label: STOCK_DOCUMENT_TYPE_LABEL[type],
  })),
];
const STATUS_OPTIONS = [
  { value: '', label: 'Mọi trạng thái' },
  ...STOCK_DOCUMENT_STATUSES.map((status) => ({
    value: status,
    label: STOCK_DOCUMENT_STATUS_LABEL[status],
  })),
];

/**
 * Danh sách chứng từ kho (T1-28): lọc theo loại, trạng thái, kho, khoảng ngày;
 * mở chi tiết để xem dòng, giá vốn, lô, serial, lịch sử và làm thao tác theo
 * trạng thái; lập chứng từ mới hoặc sửa nháp. Phân trang ở máy chủ (limit/offset);
 * API chưa sắp xếp theo cột nên bấm tiêu đề chỉ sắp xếp trong trang hiện tại.
 */
export function StockDocumentList({
  warehouses,
  materials,
  onNotice,
  onStockChanged,
}: {
  warehouses: readonly Warehouse[];
  materials: readonly Material[];
  onNotice: (message: string) => void;
  onStockChanged?: () => void;
}) {
  const permissions = useInventoryPermissions();
  const capabilities = {
    canWriteTransactions: permissions.canWriteTransactions,
    canApproveDocuments: permissions.canApproveDocuments,
    canReverseDocuments: permissions.canReverseDocuments,
  };
  const [docType, setDocType] = useState('');
  const [status, setStatus] = useState('');
  const [warehouseCode, setWarehouseCode] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = usePersistedPageSize(
    'inventory.documents.list',
  );
  const query = useMemo<StockDocumentListQuery>(
    () => ({
      docType: (docType || undefined) as StockDocumentType | undefined,
      status: (status || undefined) as StockDocumentStatus | undefined,
      warehouseCode: warehouseCode || undefined,
      fromDate: fromDate || undefined,
      toDate: toDate || undefined,
      limit: pageSize,
      offset: (page - 1) * pageSize,
    }),
    [docType, status, warehouseCode, fromDate, toDate, page, pageSize],
  );
  const { items, total, loading, error, reload } = useDocumentPage(query);
  const [opened, setOpened] = useState<StockDocument>();
  const [form, setForm] = useState<{
    draft: DocumentDraft;
    id?: string;
    key: number;
  }>();
  const columns = useMemo(() => baseColumns(), []);

  const warehouseOptions = [
    { value: '', label: 'Mọi kho' },
    ...warehouses.map((item) => ({
      value: item.code,
      label: `${item.code} - ${item.name}`,
    })),
  ];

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
  const filtered = Boolean(
    docType || status || warehouseCode || fromDate || toDate,
  );

  return (
    <FillCard>
      <ListHeader
        title="Chứng từ kho"
        subtitle={`${formatNumber(total)} chứng từ`}
      >
        <Button
          type="button"
          variant="outline"
          onClick={() => void reload()}
          disabled={loading}
        >
          <RotateCw size={15} /> Tải lại
        </Button>
        {capabilities.canWriteTransactions ? (
          <Button
            type="button"
            onClick={() =>
              setForm({
                draft: emptyDraft(
                  'RECEIPT_PURCHASE',
                  warehouses.find((item) => item.isActive)?.code ?? '',
                ),
                key: Date.now(),
              })
            }
          >
            <FilePlus2 size={15} /> Lập chứng từ
          </Button>
        ) : null}
      </ListHeader>

      <FilterBar>
        <FilterSelect
          aria-label="Loại chứng từ"
          value={docType}
          options={TYPE_OPTIONS}
          onChange={(value) => filtersChanged(() => setDocType(value))}
        />
        <FilterSelect
          aria-label="Trạng thái"
          value={status}
          options={STATUS_OPTIONS}
          onChange={(value) => filtersChanged(() => setStatus(value))}
        />
        <FilterSelect
          aria-label="Kho"
          searchable
          value={warehouseCode}
          options={warehouseOptions}
          onChange={(value) => filtersChanged(() => setWarehouseCode(value))}
        />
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
        <p
          role="alert"
          className="m-3 rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-800"
        >
          {error}
        </p>
      ) : null}

      <DataTable<StockDocument>
        tableId="inventory.documents.list"
        aria-label="Danh sách chứng từ kho"
        columns={columns}
        rows={items}
        rowKey={(document) => document.id}
        loading={loading}
        onRowClick={setOpened}
        className="min-h-0 flex-1"
        empty="Chưa có chứng từ nào khớp bộ lọc."
        summaryExtra="Sắp xếp trong trang hiện tại"
        pagination={{
          controlled: {
            page,
            pageSize,
            total,
            onPageChange: setPage,
            onPageSizeChange: (next) => {
              setPageSize(next);
              setPage(1);
            },
          },
        }}
      />

      {opened ? (
        <StockDocumentDetail
          document={opened}
          capabilities={capabilities}
          onEdit={(document) => {
            setOpened(undefined);
            setForm({
              draft: documentToDraft(document),
              id: document.id,
              key: Date.now(),
            });
          }}
          onChanged={changed}
          onClose={() => setOpened(undefined)}
        />
      ) : null}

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
 * Danh sách chứng từ Chờ duyệt (T1-29): nhập khác, xuất khác, điều chỉnh. Nút
 * Duyệt, Từ chối chỉ hiện khi có quyền duyệt chứng từ; server vẫn kiểm quyền và
 * chặn người lập tự duyệt, lỗi trả về hiện nguyên văn. Tải tối đa 100 chứng từ
 * một lần; sắp xếp và phân trang tại chỗ.
 */
export function StockDocumentApproval({
  warehouses,
  onNotice,
  onStockChanged,
}: {
  warehouses: readonly Warehouse[];
  onNotice: (message: string) => void;
  onStockChanged?: () => void;
}) {
  const permissions = useInventoryPermissions();
  const capabilities = {
    canWriteTransactions: permissions.canWriteTransactions,
    canApproveDocuments: permissions.canApproveDocuments,
    canReverseDocuments: permissions.canReverseDocuments,
  };
  const [docType, setDocType] = useState('');
  const [warehouseCode, setWarehouseCode] = useState('');
  const query = useMemo<StockDocumentListQuery>(
    () => ({
      status: 'PENDING',
      docType: (docType || undefined) as StockDocumentType | undefined,
      warehouseCode: warehouseCode || undefined,
      limit: 100,
    }),
    [docType, warehouseCode],
  );
  const { items, total, loading, error, reload } = useDocumentPage(query);
  const [opened, setOpened] = useState<StockDocument>();

  const changed = (document: StockDocument, message: string) => {
    onNotice(message);
    setOpened(undefined);
    void reload();
    if (document.status === 'POSTED') onStockChanged?.();
  };

  // Không ghi nhớ cột: nút Duyệt gọi `changed` (dùng `reload` theo bộ lọc hiện tại) nên phải dựng lại mỗi lần.
  const columns: DataColumn<StockDocument>[] = [
    ...baseColumns().filter(
      (column) => column.key !== 'status' && column.key !== 'sourceType',
    ),
    {
      key: 'note',
      header: 'Ghi chú',
      width: 200,
      minWidth: 110,
      sortValue: (document) => document.note ?? '',
      render: (document) => document.note ?? '—',
    },
    {
      key: 'actions',
      header: 'Thao tác',
      width: 250,
      minWidth: 184,
      align: 'right',
      sortValue: false,
      render: (document) => (
        <div
          className="flex justify-end"
          onClick={(event) => event.stopPropagation()}
        >
          <DocumentActionBar
            document={document}
            capabilities={capabilities}
            exclude={['cancel', 'edit']}
            onChanged={changed}
          />
        </div>
      ),
    },
  ];

  return (
    <FillCard>
      <ListHeader
        title="Chứng từ chờ duyệt"
        subtitle={`${formatNumber(total)} chứng từ đang chờ`}
      >
        <Button
          type="button"
          variant="outline"
          onClick={() => void reload()}
          disabled={loading}
        >
          <RotateCw size={15} /> Tải lại
        </Button>
      </ListHeader>
      {capabilities.canApproveDocuments ? null : (
        <p className="mx-4 mb-3 mt-0 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
          Bạn chỉ xem được danh sách; duyệt hoặc từ chối cần quyền "Duyệt chứng
          từ kho".
        </p>
      )}
      <FilterBar>
        <FilterSelect
          aria-label="Loại chứng từ"
          value={docType}
          options={TYPE_OPTIONS}
          onChange={setDocType}
        />
        <FilterSelect
          aria-label="Kho"
          searchable
          value={warehouseCode}
          options={[
            { value: '', label: 'Mọi kho' },
            ...warehouses.map((item) => ({
              value: item.code,
              label: `${item.code} - ${item.name}`,
            })),
          ]}
          onChange={setWarehouseCode}
        />
        {docType || warehouseCode ? (
          <FilterReset
            onClick={() => {
              setDocType('');
              setWarehouseCode('');
            }}
          />
        ) : null}
      </FilterBar>
      {error ? (
        <p
          role="alert"
          className="m-3 rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-800"
        >
          {error}
        </p>
      ) : null}
      <DataTable<StockDocument>
        tableId="inventory.documents.approval"
        aria-label="Chứng từ chờ duyệt"
        columns={columns}
        rows={items}
        rowKey={(document) => document.id}
        loading={loading}
        onRowClick={setOpened}
        className="min-h-0 flex-1"
        empty="Không có chứng từ nào chờ duyệt."
        pagination={{ defaultPageSize: 20 }}
        summaryExtra={
          total > items.length
            ? `Chỉ tải ${items.length} trong ${formatNumber(total)} chứng từ; lọc thêm để thu hẹp`
            : undefined
        }
      />
      {opened ? (
        <StockDocumentDetail
          document={opened}
          capabilities={capabilities}
          onChanged={changed}
          onClose={() => setOpened(undefined)}
        />
      ) : null}
    </FillCard>
  );
}
