'use client';
import { formatDateTime as formatSharedDateTime } from '@enterprise-platform/shared-ui';
import { useInventoryPermissions } from '../inventory-permissions';
import { formatNoteDates } from '../inventory-labels';

import type {
  InventoryLedgerRow,
  InventoryWorkspace,
  ProcedureRequisition,
  ProcedureOption,
} from '../inventory-api';
import { useEffect, useMemo, useState, useCallback } from 'react';
import { ChevronDown, ChevronUp, Eye, FileSpreadsheet } from 'lucide-react';
import { MovementForm, type MovementInput } from './movement-form';
import { BatchRequisitionModal } from './batch-requisition-modal';
import { MaterialRequisitionsCard } from './material-requisitions-card';
import { PurchaseReceiptsPanel } from './purchase-receipts-panel';
import { StocktakeHub } from './stocktake-hub';
import { MovementDetailDrawer } from './movement-detail-drawer';
import { loadProcedureRequisitions, loadProcedureOptions } from '../inventory-api';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { cn } from '../ui/cn';
import { DataTable, type DataColumn } from '../ui/data-table';
import { FillCard } from '../ui/fill-card';
import { FilterBar, FilterReset, FilterSearch, FilterSelect } from '../ui/filter-bar';
import { DateTimeCell, ListHeader, MovementTypeTag, QuantityText, unitColumn } from './movement-cells';

const TRANSACTION_TYPE_LABEL: Record<string, string> = {
  RECEIPT: 'Nhập kho',
  IMPORT: 'Nhập kho',
  ISSUE: 'Xuất kho',
  EXPORT: 'Xuất kho',
  TRANSFER_IN: 'Nhập kho',
  TRANSFER_OUT: 'Xuất kho',
  BORROW: 'Xuất kho',
  RETURN: 'Nhập kho',
  ADJUST: 'Điều chỉnh',
};

function formatDateTime(value?: string): string {
  if (!value) return '—';
  return formatSharedDateTime(value, '—');
}

export function TransactionHub({
  workspace,
  ledger = [],
  busy = false,
  onSubmitMovement,
  onSubmitMovementInDialog,
  onReload,
  onNotice,
  hideSubTabs = false,
  onOpenProfile,
}: {
  workspace: InventoryWorkspace;
  ledger?: readonly InventoryLedgerRow[];
  busy?: boolean;
  onSubmitMovement: (input: MovementInput) => Promise<void>;
  /** Như `onSubmitMovement` nhưng từ chối (reject) khi lỗi, để phiếu đang mở hiện lý do. */
  onSubmitMovementInDialog?: (input: MovementInput) => Promise<void>;
  onReload?: () => Promise<void>;
  onNotice?: (message: string) => void;
  hideSubTabs?: boolean;
  onOpenProfile?: (materialCode: string) => void;
}) {
  const [selectedTx, setSelectedTx] = useState<InventoryLedgerRow | null>(null);
  const [popupMovement, setPopupMovement] = useState<{
    open: boolean;
    kind?: 'receipt' | 'issue' | 'transfer';
    initialMaterialCode?: string;
    initialQuantity?: number;
    initialNote?: string;
    title?: string;
    reqCode?: string;
  }>({
    open: false,
    kind: 'receipt',
  });

  // Batch Requisition Modal state (khi xuất theo bảng kê có nhiều vật tư)
  const [batchReq, setBatchReq] = useState<ProcedureRequisition | null>(null);
  const { canWriteTransactions } = useInventoryPermissions();

  // Procedure Requisitions state
  const [requisitions, setRequisitions] = useState<ProcedureRequisition[]>([]);
  const [loadingRequisitions, setLoadingRequisitions] = useState(false);
  const [requisitionError, setRequisitionError] = useState<string | null>(null);
  const [procedures, setProcedures] = useState<ProcedureOption[]>([]);

  const reloadRequisitions = useCallback(async () => {
    setLoadingRequisitions(true);
    try {
      const data = await loadProcedureRequisitions();
      setRequisitions(data);
      setRequisitionError(null);
    } catch (error) {
      // Không nuốt lỗi thành danh sách rỗng: thủ kho phải biết có thể còn yêu cầu chưa thấy.
      setRequisitionError(
        error instanceof Error && error.message
          ? `Không tải được yêu cầu cấp vật tư từ Quy trình: ${error.message}`
          : 'Không tải được yêu cầu cấp vật tư từ Quy trình.',
      );
    } finally {
      setLoadingRequisitions(false);
    }
  }, []);

  useEffect(() => {
    void reloadRequisitions();
    void loadProcedureOptions().then(setProcedures);
  }, [reloadRequisitions]);

  /**
   * Mọi lần cấp theo yêu cầu đi qua MỘT lời gọi `POST /requisitions/:mã/fulfil`
   * (ISS-BE-031): server chống cấp lặp và trả trạng thái cấp, danh sách đọc lại
   * từ server sau khi cấp. Không còn đánh dấu ở trình duyệt hay đoán theo ghi chú sổ.
   */
  const handleOpenIssueFromRequisition = (req: ProcedureRequisition) => {
    setBatchReq(req);
  };

  const handleOpenTransfer = (materialCode: string) => {
    setPopupMovement({
      open: true,
      kind: 'transfer',
      initialMaterialCode: materialCode,
      title: `Điều chuyển ${materialCode} về một kho trước khi cấp`,
    });
  };

  // Filter state for Ledger view
  const [ledgerTypeFilter, setLedgerTypeFilter] = useState('all');
  const [ledgerWarehouseFilter, setLedgerWarehouseFilter] = useState('all');
  const [ledgerSearch, setLedgerSearch] = useState('');
  const [showRequisitions, setShowRequisitions] = useState(false);

  const materialById = useMemo(
    () => new Map(workspace.materials.map((m) => [m.id, m])),
    [workspace.materials],
  );

  const [activeSubTab, setActiveSubTab] = useState<'ledger' | 'stocktake'>('ledger');

  const warehouseById = useMemo(
    () => new Map(workspace.warehouses.map((w) => [w.id, w])),
    [workspace.warehouses],
  );

  // Filtered Ledger
  const filteredLedger = useMemo(() => {
    return ledger.filter((row) => {
      if (ledgerTypeFilter !== 'all') {
        const isReceiptRow =
          row.quantity > 0 ||
          ['IMPORT', 'RECEIPT', 'TRANSFER_IN', 'RETURN'].includes(row.type);
        if (ledgerTypeFilter === 'IMPORT' && !isReceiptRow) {
          return false;
        }
        if (ledgerTypeFilter === 'EXPORT' && isReceiptRow) {
          return false;
        }
      }
      if (ledgerWarehouseFilter !== 'all') {
        if (row.warehouseId !== ledgerWarehouseFilter) {
          return false;
        }
      }
      if (ledgerSearch.trim()) {
        const q = ledgerSearch.toLowerCase();
        const mat = materialById.get(row.materialId);
        const matchCode = row.transactionCode?.toLowerCase().includes(q);
        const matchMat =
          mat?.code.toLowerCase().includes(q) || mat?.name.toLowerCase().includes(q);
        if (!matchCode && !matchMat) return false;
      }
      return true;
    });
  }, [ledger, ledgerTypeFilter, ledgerWarehouseFilter, ledgerSearch, materialById]);

  const ledgerColumns: DataColumn<InventoryLedgerRow>[] = [
    {
      key: 'code',
      header: 'Mã giao dịch',
      width: 210,
      minWidth: 150,
      sortValue: (row) => row.transactionCode,
      render: (row) => <span className="break-words font-semibold text-blue-700">{row.transactionCode}</span>,
    },
    {
      key: 'createdAt',
      header: 'Thời gian',
      width: 120,
      minWidth: 108,
      sortValue: (row) => row.createdAt,
      render: (row) => <DateTimeCell value={row.createdAt} format={formatDateTime} />,
    },
    {
      key: 'type',
      header: 'Loại',
      width: 124,
      minWidth: 112,
      sortValue: (row) => TRANSACTION_TYPE_LABEL[row.type] ?? row.type,
      render: (row) => <MovementTypeTag label={TRANSACTION_TYPE_LABEL[row.type] ?? row.type} direction={row.quantity > 0 ? 'in' : 'out'} />,
    },
    {
      key: 'material',
      header: 'Vật tư',
      width: 230,
      minWidth: 130,
      sortValue: (row) => materialById.get(row.materialId)?.code ?? row.materialId,
      render: (row) => {
        const material = materialById.get(row.materialId);
        return (
          <span className="flex flex-col">
            <span className="break-words font-medium">
              {material?.code ?? row.materialId}
              {material && material.isActive === false ? (
                <Badge variant="outline" className="ml-1.5 h-auto rounded px-1.5 py-px text-xs font-medium text-slate-500">
                  Ngừng dùng
                </Badge>
              ) : null}
            </span>
            {material ? <span className="break-words text-xs text-slate-500">{material.name}</span> : null}
          </span>
        );
      },
    },
    {
      key: 'warehouse',
      header: 'Kho hàng',
      width: 150,
      minWidth: 100,
      sortValue: (row) => warehouseById.get(row.warehouseId)?.name ?? row.warehouseId,
      render: (row) => warehouseById.get(row.warehouseId)?.name ?? row.warehouseId,
    },
    {
      key: 'quantity',
      header: 'Số lượng',
      width: 124,
      minWidth: 96,
      align: 'right',
      sortValue: (row) => row.quantity,
      render: (row) => <QuantityText direction={row.quantity > 0 ? 'in' : 'out'} value={row.quantity} />,
    },
    unitColumn((row) => materialById.get(row.materialId)?.unit),
    {
      key: 'note',
      header: 'Ghi chú / Tham chiếu',
      width: 240,
      minWidth: 120,
      sortValue: (row) => row.note ?? '',
      render: (row) => (row.note ? <span className="text-xs text-slate-500">{formatNoteDates(row.note)}</span> : '—'),
    },
    {
      key: 'view',
      header: 'Thao tác',
      width: 120,
      minWidth: 112,
      align: 'right',
      sortValue: false,
      render: (row) => (
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-label={`Xem chi tiết ${row.transactionCode}`}
          onClick={(event) => {
            event.stopPropagation();
            setSelectedTx(row);
          }}
        >
          <Eye size={14} />
          Chi tiết
        </Button>
      ),
    },
  ];

  return (
    <div className="flex flex-col gap-4">
      {/* Header & Sub-Tab Switcher (ẩn khi nhúng vào Sub-tab của Kho) */}
      {!hideSubTabs ? (
        <>
          <div className="flex flex-wrap items-center justify-between gap-[0.85rem]">
            <div>
              <span className="inline-flex items-center rounded-full border border-primary/30 bg-primary/10 px-[0.65rem] py-[0.2rem] text-xs font-bold text-slate-900">
                Tác nghiệp kho bãi
              </span>
              <h1 className="m-0 text-xl font-bold tracking-[-0.02em] text-slate-900">Trung tâm Giao dịch &amp; Nhập xuất Kho</h1>
            </div>
          </div>

          <div className="mb-2 flex flex-wrap gap-[0.35rem]">
            <button
              type="button"
              className={cn(
                'cursor-pointer rounded-[0.65rem] border-0 px-[0.95rem] py-2 text-sm font-medium',
                activeSubTab === 'ledger'
                  ? 'bg-primary font-semibold text-primary-foreground'
                  : 'bg-transparent text-slate-600 hover:bg-slate-100 hover:text-slate-900',
              )}
              onClick={() => setActiveSubTab('ledger')}
            >
              Sổ giao dịch &amp; Xuất nhập
            </button>
            <button
              type="button"
              className={cn(
                'cursor-pointer rounded-[0.65rem] border-0 px-[0.95rem] py-2 text-sm font-medium',
                activeSubTab === 'stocktake'
                  ? 'bg-primary font-semibold text-primary-foreground'
                  : 'bg-transparent text-slate-600 hover:bg-slate-100 hover:text-slate-900',
              )}
              onClick={() => setActiveSubTab('stocktake')}
            >
              Kiểm kê kho &amp; Đối soát
            </button>
          </div>
        </>
      ) : null}

      {activeSubTab === 'ledger' && requisitionError ? (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900"
        >
          <span>{requisitionError}</span>
          <Button type="button" variant="outline" size="sm" onClick={() => void reloadRequisitions()}>
            Tải lại
          </Button>
        </div>
      ) : null}

      {activeSubTab === 'ledger' && (requisitions.length > 0 || loadingRequisitions) ? (
        // Danh sách yêu cầu có thể rất dài: mặc định thu gọn thành một thanh để sổ cái vừa một khung hình; mở ra thì cuộn riêng.
        <div className="flex-none">
          <button
            type="button"
            aria-expanded={showRequisitions}
            className="flex w-full cursor-pointer items-center justify-between gap-3 rounded-xl border border-l-4 border-slate-200 border-l-blue-600 bg-white px-4 py-2.5 text-left shadow-sm hover:bg-slate-50"
            onClick={() => setShowRequisitions((open) => !open)}
          >
            <span className="flex min-w-0 items-center gap-2 text-sm font-bold text-slate-900">
              <FileSpreadsheet size={16} className="flex-none text-blue-600" />
              Nhu cầu cấp phát vật tư từ Quy trình (Bảng kê CSV)
              <span className="rounded-full bg-blue-50 px-2 text-xs font-semibold tabular-nums text-blue-700">
                {loadingRequisitions ? 'Đang tải…' : `${requisitions.length} yêu cầu`}
              </span>
            </span>
            <span className="flex flex-none items-center gap-1 text-sm font-medium text-blue-700">
              {showRequisitions ? 'Thu gọn' : 'Xem danh sách'}
              {showRequisitions ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
            </span>
          </button>
          {showRequisitions ? (
            <div className="mt-2 max-h-[40vh] overflow-y-auto rounded-2xl">
              <MaterialRequisitionsCard
                requisitions={requisitions}
                loading={loadingRequisitions}
                workspace={workspace}
                onOpenIssueFromRequisition={handleOpenIssueFromRequisition}
                onOpenTransfer={canWriteTransactions ? handleOpenTransfer : undefined}
                onCheckStock={onOpenProfile}
              />
            </div>
          ) : null}
        </div>
      ) : null}

      {activeSubTab === 'ledger' ? (
        <PurchaseReceiptsPanel
          workspace={workspace}
          canWrite={canWriteTransactions}
          onNotice={onNotice}
          onReceived={onReload}
        />
      ) : null}

      {activeSubTab === 'stocktake' ? (
        <StocktakeHub
          workspace={workspace}
          busy={busy}
          onNotice={onNotice}
        />
      ) : (
        /* Sổ cái Giao dịch Kho (Stock Ledger) */
        <FillCard>
          <ListHeader title="Sổ cái Giao dịch Kho" subtitle={`${filteredLedger.length} giao dịch ghi nhận`} />

          <FilterBar>
            <FilterSearch
              value={ledgerSearch}
              onChange={setLedgerSearch}
              placeholder="Tìm mã phiếu, mã hoặc tên vật tư"
              aria-label="Tìm kiếm mã phiếu hoặc vật tư"
            />
            <FilterSelect
              aria-label="Loại giao dịch"
              value={ledgerTypeFilter}
              options={[
                { value: 'all', label: 'Tất cả loại' },
                { value: 'IMPORT', label: 'Nhập kho' },
                { value: 'EXPORT', label: 'Xuất kho' },
              ]}
              onChange={(value) => setLedgerTypeFilter(value || 'all')}
            />
            <FilterSelect
              aria-label="Kho hàng"
              searchable
              value={ledgerWarehouseFilter}
              options={[
                { value: 'all', label: 'Tất cả kho' },
                ...workspace.warehouses.map((w) => ({ value: w.id, label: `${w.code} ${w.name ? `— ${w.name}` : ''}` })),
              ]}
              onChange={(value) => setLedgerWarehouseFilter(value || 'all')}
            />
            {ledgerTypeFilter !== 'all' || ledgerWarehouseFilter !== 'all' || ledgerSearch.trim() ? (
              <FilterReset
                onClick={() => {
                  setLedgerTypeFilter('all');
                  setLedgerWarehouseFilter('all');
                  setLedgerSearch('');
                }}
              />
            ) : null}
          </FilterBar>

          <DataTable<InventoryLedgerRow>
            tableId="inventory.history.ledger"
            aria-label="Sổ cái giao dịch kho"
            columns={ledgerColumns}
            rows={filteredLedger}
            rowKey={(row) => row.id}
            selectedKey={selectedTx?.id ?? null}
            onRowClick={setSelectedTx}
            className="min-h-0 flex-1"
            empty="Không có giao dịch nào khớp bộ lọc."
            pagination={{ defaultPageSize: 20 }}
          />
        </FillCard>
      )}

      {/* Popup Form Xuất / Nhập Kho (Dialog đơn lẻ) */}
      {popupMovement.open && canWriteTransactions ? (
        <MovementForm
          workspace={workspace}
          initialKind={popupMovement.kind ?? 'receipt'}
          initialMaterialCode={popupMovement.initialMaterialCode}
          initialQuantity={popupMovement.initialQuantity}
          initialNote={popupMovement.initialNote}
          procedures={procedures}
          title={popupMovement.title}
          isDialog={true}
          busy={busy}
          onCancel={() => setPopupMovement({ open: false })}
          onSubmit={async (input) => {
            await (onSubmitMovementInDialog ?? onSubmitMovement)(input);
            setPopupMovement({ open: false });
          }}
        />
      ) : null}

      {/* Modal Xuất kho hàng loạt theo Bảng kê (Batch Requisition) */}
      {batchReq && canWriteTransactions ? (
        <BatchRequisitionModal
          req={batchReq}
          workspace={workspace}
          busy={busy}
          onClose={() => setBatchReq(null)}
          onSuccess={async (message) => {
            setBatchReq(null);
            if (onNotice) onNotice(message);
            // Đọc lại trạng thái cấp từ server: yêu cầu đã cấp tự rời danh sách.
            await reloadRequisitions();
            if (onReload) await onReload();
          }}
        />
      ) : null}

      {/* Drawer Xem Chi Tiết Giao Dịch Xuất Nhập Kho */}
      <MovementDetailDrawer
        transaction={selectedTx}
        workspace={workspace}
        ledger={ledger}
        onClose={() => setSelectedTx(null)}
        onSelectTransaction={(tx) => setSelectedTx(tx)}
      />
    </div>
  );
}
