'use client';

import type { MaterialProposal, PurchaseOrder, StockDocument, Supplier } from '@enterprise-platform/contracts-inventory';
import { formatDate } from '@enterprise-platform/shared-ui';
import { RotateCw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  EMPTY_QUEUE_ADVANCED,
  QUEUE_BASE_HASH,
  VISIBLE_QUEUE_KINDS,
  QUEUE_KIND_LABEL,
  QUEUE_TABS,
  filterQueue,
  mineCount,
  queueAdvancedCount,
  queueIndexOf,
  queueItemHash,
  queueKeyFromHash,
  queueKindCounts,
  queueTabCounts,
  type QueueAdvancedFilter,
  type QueueItem,
  type QueueKind,
  type QueueTab,
} from '../approval-queue.model';
import { loadApprovalQueue, queueLoadWarning } from '../approval-queue.loader';
import { loadSuppliers, type InventoryWorkspace } from '../inventory-api';
import { useInventoryPermissions } from '../inventory-permissions';
import { draftLinesFromOrder } from '../purchasing.model';
import { documentToDraft } from '../stock-document.model';
import { Button } from '../ui/button';
import { DataTable, type DataColumn } from '../ui/data-table';
import { sortRows, type SortState } from '../ui/sort';
import { FillCard } from '../ui/fill-card';
import { FilterBar, FilterChips, FilterDateRange, FilterReset, FilterSearch, FilterSelect } from '../ui/filter-bar';
import { useUserLabel } from '../user-names';
import { ListHeader } from './movement-cells';
import { ApprovalQueueDetailModal, QueueStatusBadge } from './approval-queue-detail';
import { ApprovalQueueFilterPopover } from './approval-queue-filter';
import { BatchRequisitionModal } from './batch-requisition-modal';
import { MaterialProposalCreateDialog } from './material-proposal-create-dialog';
import { ProposalDrawerLayer, useProposalActions } from './material-proposal-hub';
import { PurchaseOrderDialog } from './purchase-order-dialog';
import { PurchaseReceiveModal } from './purchase-receive-modal';
import { StockDocumentForm } from './stock-document-form';

/**
 * Nhóm "Cần xử lý": một hàng đợi duy nhất cho mọi việc đang chờ ở Kho, theo mẫu màn "Duyệt đơn" của HRM. Bốn tab
 * (Chờ tôi xử lý, Đang xử lý, Đã xử lý, Tất cả) và ô chọn lọc theo loại (kèm số việc), mỗi dòng là một bản ghi; bấm
 * dòng mở hộp thoại chi tiết có nút lùi/tiến giữa các mục đang hiện. Đề xuất vật tư xử lý ngay tại đây: duyệt, từ chối,
 * thu hồi, gửi lại trong hộp thoại; theo dõi tiến độ mua, gắn hồ sơ mua và tạo đơn mua trong ngăn chi tiết đề xuất.
 */
export function ApprovalQueueHub({
  workspace,
  requestedTab,
  requestedKind,
  onNotice,
  onStockChanged,
  onMineCount,
}: {
  workspace: InventoryWorkspace;
  /** Tab mở sẵn theo đường dẫn (ví dụ link cũ "Lịch sử xuất nhập" mở tab Đã xử lý). */
  requestedTab?: QueueTab;
  /** Loại việc lọc sẵn theo đường dẫn (ví dụ link cũ "Đề xuất vật tư" mở loại Đề xuất vật tư). */
  requestedKind?: QueueKind;
  onNotice?: (message: string) => void;
  onStockChanged?: () => void;
  /** Số việc chờ chính người xem, để nhãn nhóm "Cần xử lý" hiện số. */
  onMineCount?: (count: number) => void;
  /** Không còn dùng: mọi mục xem và sửa ngay trong màn này, không chuyển trang. */
  onOpenFull?: (item: QueueItem) => void;
}) {
  const permissions = useInventoryPermissions();
  const userLabel = useUserLabel();
  const viewer = useMemo(
    () => ({ canWriteTransactions: permissions.canWriteTransactions, canApproveDocuments: permissions.canApproveDocuments }),
    [permissions.canWriteTransactions, permissions.canApproveDocuments],
  );
  const [items, setItems] = useState<QueueItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [warning, setWarning] = useState<string>();
  const [tab, setTab] = useState<QueueTab>(requestedTab ?? 'MINE');
  const [kind, setKind] = useState<QueueKind | ''>(requestedKind ?? '');
  const [search, setSearch] = useState('');
  const [advanced, setAdvanced] = useState<QueueAdvancedFilter>(EMPTY_QUEUE_ADVANCED);
  const [openKey, setOpenKey] = useState<string>();
  // Sắp xếp do màn này giữ (không để bảng tự sắp xếp): hộp thoại chi tiết đi lùi/tiến theo đúng thứ tự đang thấy trên bảng.
  const [sort, setSort] = useState<SortState>(null);
  const [receiving, setReceiving] = useState<QueueItem>();
  const [issuing, setIssuing] = useState<QueueItem>();
  const [proposalId, setProposalId] = useState<string>();
  const [documentForm, setDocumentForm] = useState<{ readonly document: StockDocument; readonly key: number }>();
  const [orderForm, setOrderForm] = useState<PurchaseOrder>();
  const [proposalForm, setProposalForm] = useState<MaterialProposal>();
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const lastIndexRef = useRef(0);
  // Mục cần mở theo liên kết `#stock/queue/<loại>/<id>`: đọc khi tải trang và mỗi khi hash đổi, mở khi danh sách đã tải.
  const pendingKeyRef = useRef<string | undefined>(typeof window === 'undefined' ? undefined : queueKeyFromHash(window.location.hash));
  const [hashTick, setHashTick] = useState(0);

  useEffect(() => {
    if (requestedTab) setTab(requestedTab);
  }, [requestedTab]);
  useEffect(() => {
    if (requestedKind) setKind(requestedKind);
  }, [requestedKind]);

  useEffect(() => {
    const onHashChange = () => {
      const key = queueKeyFromHash(window.location.hash);
      if (!key) return;
      pendingKeyRef.current = key;
      setHashTick((tick) => tick + 1);
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  const reload = useCallback(async () => {
    setLoading(true);
    const { items: loaded, failed, reasons } = await loadApprovalQueue(viewer);
    setWarning(queueLoadWarning(failed, 'Danh sách bên dưới có thể còn thiếu.', reasons));
    setItems(loaded);
    setLoading(false);
  }, [viewer]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const proposalActions = useProposalActions(reload);
  const openedProposal = useMemo(() => {
    const found = items.find((item) => item.source.kind === 'PROPOSAL' && item.source.proposal.id === proposalId);
    return found && found.source.kind === 'PROPOSAL' ? found.source.proposal : undefined;
  }, [items, proposalId]);

  const mine = useMemo(() => mineCount(items), [items]);
  useEffect(() => {
    if (!loading) onMineCount?.(mine);
  }, [loading, mine, onMineCount]);

  const visible = useMemo(() => filterQueue(items, { tab, kind, search, userName: userLabel, advanced }), [items, tab, kind, search, userLabel, advanced]);

  const columns = useMemo<DataColumn<QueueItem>[]>(
    () => [
      {
        key: 'code',
        header: 'Mã',
        width: 170,
        minWidth: 130,
        sortValue: (row) => row.code,
        render: (row) => <span className="break-words font-semibold text-blue-700">{row.code}</span>,
      },
      {
        key: 'kind',
        header: 'Loại',
        width: 180,
        minWidth: 120,
        sortValue: (row) => QUEUE_KIND_LABEL[row.kind],
        render: (row) => <span className="text-slate-700">{QUEUE_KIND_LABEL[row.kind]}</span>,
      },
      {
        key: 'title',
        header: 'Nội dung',
        width: 280,
        minWidth: 160,
        sortValue: (row) => row.title,
        render: (row) => <span className="break-words">{row.title}</span>,
      },
      {
        key: 'creator',
        header: 'Người tạo',
        width: 150,
        minWidth: 100,
        sortValue: (row) => (row.createdBy ? userLabel(row.createdBy) : ''),
        render: (row) => (row.createdBy ? userLabel(row.createdBy) : '—'),
      },
      {
        key: 'createdAt',
        header: 'Ngày tạo',
        width: 110,
        minWidth: 96,
        sortValue: (row) => row.createdAt,
        render: (row) => formatDate(row.createdAt),
      },
      {
        key: 'status',
        header: 'Trạng thái',
        width: 130,
        minWidth: 110,
        sortValue: (row) => row.statusLabel,
        render: (row) => <QueueStatusBadge label={row.statusLabel} tone={row.tone} />,
      },
      {
        key: 'step',
        header: 'Bước hiện tại',
        width: 200,
        minWidth: 120,
        sortValue: (row) => row.step,
        render: (row) => <span className="break-words text-slate-600">{row.step}</span>,
      },
    ],
    [userLabel],
  );

  // Thứ tự đang hiện trên bảng (đã lọc rồi sắp xếp): bảng, vị trí "n / tổng" và nút lùi/tiến của hộp thoại cùng theo thứ tự này.
  const ordered = useMemo(() => {
    const column = sort ? columns.find((entry) => entry.key === sort.key) : undefined;
    return column && typeof column.sortValue === 'function' ? sortRows(visible, sort, column.sortValue) : visible;
  }, [visible, sort, columns]);
  const tabCounts = useMemo(() => queueTabCounts(items), [items]);
  const kindCounts = useMemo(() => queueKindCounts(items, tab), [items, tab]);
  const kindOptions = useMemo(
    () => [
      { value: '', label: 'Mọi loại' },
      ...VISIBLE_QUEUE_KINDS.map((key) => ({ value: key, label: kindCounts[key] > 0 ? `${QUEUE_KIND_LABEL[key]} · ${kindCounts[key]}` : QUEUE_KIND_LABEL[key] })),
    ],
    [kindCounts],
  );

  const openIndex = queueIndexOf(ordered, openKey);
  if (openIndex >= 0) lastIndexRef.current = openIndex;
  // Mục đang mở rời danh sách (đã xử lý xong): chuyển sang mục kế tiếp ở đúng vị trí đó, hết thì đóng.
  useEffect(() => {
    if (!openKey || loading || openIndex >= 0) return;
    setOpenKey(ordered[Math.min(lastIndexRef.current, ordered.length - 1)]?.key);
  }, [openKey, loading, openIndex, ordered]);

  // Mở mục theo liên kết: bỏ mọi bộ lọc để mục chắc chắn nằm trong danh sách đang hiện.
  useEffect(() => {
    const key = pendingKeyRef.current;
    if (!key || loading) return;
    pendingKeyRef.current = undefined;
    // Liên kết cũ dạng `ISSUE_REQUEST/<id>` (khoá cũ của phiếu yêu cầu xuất) trỏ về `DOCUMENT/<id>` như mọi phiếu kho.
    const resolved = key.startsWith('ISSUE_REQUEST:') ? `DOCUMENT:${key.slice('ISSUE_REQUEST:'.length)}` : key;
    if (items.some((item) => item.key === resolved)) {
      setTab('ALL');
      setKind('');
      setSearch('');
      setAdvanced(EMPTY_QUEUE_ADVANCED);
      setOpenKey(resolved);
    } else {
      window.history.replaceState(null, '', QUEUE_BASE_HASH);
      onNotice?.('Không tìm thấy mục theo liên kết: có thể đã bị xoá hoặc bạn không có quyền xem.');
    }
  }, [items, loading, hashTick, onNotice]);

  // Hash luôn trỏ tới mục đang mở (đổi bằng nút lùi/tiến cũng cập nhật); đóng thì về `#stock/queue`.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (openKey) {
      const target = queueItemHash({ key: openKey });
      if (window.location.hash !== target) window.history.replaceState(null, '', target);
    } else if (!pendingKeyRef.current && window.location.hash.startsWith(`${QUEUE_BASE_HASH}/`)) {
      window.history.replaceState(null, '', QUEUE_BASE_HASH);
    }
  }, [openKey]);

  const filtered = Boolean(kind || search.trim() || queueAdvancedCount(advanced));
  const emptyText =
    tab === 'MINE' ? 'Bạn không còn việc nào cần xử lý.' : tab === 'PROCESSING' ? 'Không có việc nào đang chờ người khác.' : tab === 'DONE' ? 'Chưa có việc nào đã xử lý.' : 'Không có việc nào.';

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <FillCard>
        <ListHeader title="Cần xử lý" subtitle={`${visible.length} việc`}>
          <Button type="button" variant="outline" onClick={() => void reload()} disabled={loading}>
            <RotateCw size={15} /> Tải lại
          </Button>
        </ListHeader>
        {warning ? (
          <p role="alert" className="mx-4 mb-2 mt-0 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
            {warning}
          </p>
        ) : null}
        <FilterBar>
          <FilterChips<QueueTab>
            aria-label="Nhóm việc"
            value={tab}
            onChange={setTab}
            options={QUEUE_TABS.map((entry) => ({ id: entry.id, label: entry.label, count: tabCounts[entry.id] }))}
          />
          <FilterSelect aria-label="Loại việc" value={kind} options={kindOptions} onChange={(value) => setKind((value || '') as QueueKind | '')} />
          <FilterSearch value={search} onChange={setSearch} placeholder="Tìm mã, nội dung hoặc người tạo" aria-label="Tìm việc cần xử lý" />
          <ApprovalQueueFilterPopover items={items} value={advanced} onChange={setAdvanced} onClear={() => setAdvanced((current) => ({ ...EMPTY_QUEUE_ADVANCED, from: current.from, to: current.to }))} />
          <FilterDateRange
            fromLabel="Ngày tạo từ"
            toLabel="Ngày tạo đến"
            from={advanced.from}
            to={advanced.to}
            onFromChange={(from) => setAdvanced((current) => ({ ...current, from }))}
            onToChange={(to) => setAdvanced((current) => ({ ...current, to }))}
          />
          {filtered ? (
            <FilterReset
              onClick={() => {
                setKind('');
                setSearch('');
                setAdvanced(EMPTY_QUEUE_ADVANCED);
              }}
            />
          ) : null}
        </FilterBar>
        <DataTable<QueueItem>
          tableId="inventory.approval-queue"
          aria-label="Danh sách việc cần xử lý"
          columns={columns}
          rows={ordered}
          sort={sort}
          onSortChange={setSort}
          rowKey={(row) => row.key}
          selectedKey={openKey ?? null}
          onRowClick={(row) => setOpenKey(row.key)}
          loading={loading}
          className="min-h-0 flex-1"
          empty={filtered ? 'Không có việc nào khớp bộ lọc.' : emptyText}
          pagination={{ defaultPageSize: 20 }}
        />
      </FillCard>

      {openIndex >= 0 ? (
        <ApprovalQueueDetailModal
          items={ordered}
          index={openIndex}
          onIndexChange={(next) => setOpenKey(ordered[next]?.key)}
          onClose={() => setOpenKey(undefined)}
          handlers={{
            onChanged: (options) => {
              void reload();
              if (options?.stockChanged) onStockChanged?.();
            },
            onReceive: (item) => {
              setOpenKey(undefined);
              setReceiving(item);
            },
            onIssue: (item) => {
              setOpenKey(undefined);
              setIssuing(item);
            },
            onEditDocument: (document) => {
              setOpenKey(undefined);
              setDocumentForm({ document, key: Date.now() });
            },
            onEditOrder: (order) => {
              setOpenKey(undefined);
              setOrderForm(order);
              void loadSuppliers({ status: 'all' })
                .then(setSuppliers)
                .catch(() => undefined);
            },
            onEditProposal: (proposal) => {
              setOpenKey(undefined);
              setProposalForm(proposal);
            },
            onOpenProposal: (proposal) => {
              setOpenKey(undefined);
              setProposalId(proposal.id);
            },
          }}
        />
      ) : null}

      {documentForm ? (
        <StockDocumentForm
          key={documentForm.key}
          open
          documentId={documentForm.document.id}
          initial={documentToDraft(documentForm.document)}
          warehouses={workspace.warehouses}
          materials={workspace.materials}
          onSaved={(saved, message) => {
            setDocumentForm(undefined);
            onNotice?.(message);
            void reload();
            if (saved.status === 'POSTED') onStockChanged?.();
          }}
          onClose={() => setDocumentForm(undefined)}
        />
      ) : null}

      {orderForm ? (
        <PurchaseOrderDialog
          order={orderForm}
          initialLines={draftLinesFromOrder(orderForm)}
          suppliers={suppliers}
          materials={workspace.materials}
          onClose={() => setOrderForm(undefined)}
          onSaved={async () => {
            setOrderForm(undefined);
            await reload();
          }}
        />
      ) : null}

      {proposalForm ? (
        <MaterialProposalCreateDialog
          workspace={workspace}
          proposal={proposalForm}
          onClose={() => setProposalForm(undefined)}
          onCreated={(saved) => {
            onNotice?.(saved.status === 'PENDING_APPROVAL' ? `Đã lưu và gửi duyệt đề xuất ${saved.code}.` : `Đã lưu đề xuất ${saved.code}.`);
            void reload();
          }}
        />
      ) : null}

      <ProposalDrawerLayer
        proposal={openedProposal}
        workspace={workspace}
        canSettle={permissions.canWriteTransactions || permissions.canManage}
        actions={proposalActions}
        reload={reload}
        onClose={() => setProposalId(undefined)}
      />

      {receiving && receiving.source.kind === 'PROCEDURE_PURCHASE' && permissions.canWriteTransactions ? (
        <PurchaseReceiveModal
          order={receiving.source.receipt}
          workspace={workspace}
          onClose={() => setReceiving(undefined)}
          onSuccess={(message) => {
            onNotice?.(message);
            setReceiving(undefined);
            void reload();
            onStockChanged?.();
          }}
        />
      ) : null}

      {issuing && issuing.source.kind === 'PROCEDURE_ISSUE' && permissions.canWriteTransactions ? (
        <BatchRequisitionModal
          req={issuing.source.requisition}
          workspace={workspace}
          onClose={() => setIssuing(undefined)}
          onSuccess={(message) => {
            onNotice?.(message);
            setIssuing(undefined);
            void reload();
            onStockChanged?.();
          }}
        />
      ) : null}
    </div>
  );
}
