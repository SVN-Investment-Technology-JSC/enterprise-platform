'use client';

import {
  PURCHASE_ORDER_STATUS_LABELS,
  PURCHASE_PURPOSE_LABELS,
  type PurchaseOrder,
  type PurchaseOrderLine,
  type PurchaseOrderStatus,
  type Supplier,
} from '@enterprise-platform/contracts-inventory';
import { Popconfirm, formatDate, toast } from '@enterprise-platform/shared-ui';
import { X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  approvePurchaseOrder,
  cancelPurchaseOrder,
  loadPurchaseOrders,
  loadSuppliers,
  rejectPurchaseOrder,
  submitPurchaseOrder,
  withdrawPurchaseOrder,
  type InventoryWorkspace,
} from '../inventory-api';
import { formatDateTime, formatNumber } from '../inventory-labels';
import { useInventoryPermissions } from '../inventory-permissions';
import { draftLinesFromOrder } from '../purchasing.model';
import { fold } from '../trade-items.model';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { DataTable, type DataColumn } from '../ui/data-table';
import { FillCard } from '../ui/fill-card';
import { FilterBar, FilterReset, FilterSearch, FilterSelect } from '../ui/filter-bar';
import { Sheet, SheetBody, SheetContent, SheetFooter, SheetHeader, SheetTitle } from '../ui/sheet';
import { ApprovalProgressSection } from './approval-progress-section';
import { PurchaseOrderDialog } from './purchase-order-dialog';
import { PurchaseOrderReceiveDialog } from './purchase-order-receive-dialog';

const STATUS_STYLE: Readonly<Record<PurchaseOrderStatus, { bg: string; text: string; border: string }>> = {
  DRAFT: { bg: '#f1f5f9', text: '#475569', border: '#e2e8f0' },
  PENDING_APPROVAL: { bg: '#fffbeb', text: '#b45309', border: '#fde68a' },
  APPROVED: { bg: '#eff6ff', text: '#1d4ed8', border: '#bfdbfe' },
  REJECTED: { bg: '#fef2f2', text: '#b91c1c', border: '#fecaca' },
  PARTIALLY_RECEIVED: { bg: '#fefce8', text: '#a16207', border: '#fde68a' },
  RECEIVED: { bg: '#f0fdf4', text: '#15803d', border: '#bbf7d0' },
  CANCELLED: { bg: '#f1f5f9', text: '#64748b', border: '#e2e8f0' },
};

export function PurchaseOrderStatusBadge({ status }: { readonly status: PurchaseOrderStatus }) {
  const style = STATUS_STYLE[status];
  return (
    <Badge className="whitespace-nowrap font-bold" style={{ background: style.bg, color: style.text, border: `1px solid ${style.border}` }}>
      {PURCHASE_ORDER_STATUS_LABELS[status]}
    </Badge>
  );
}

const PROPOSAL_APPROVED_LABEL: Readonly<Record<PurchaseOrder['proposalApproved'], string>> = {
  APPROVED: 'Đề xuất đã duyệt',
  PENDING: 'Đề xuất chờ duyệt',
  NONE: 'Chưa gắn đề xuất',
};

const PROPOSAL_APPROVED_STYLE: Readonly<Record<PurchaseOrder['proposalApproved'], string>> = {
  APPROVED: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  PENDING: 'border-amber-200 bg-amber-50 text-amber-700',
  NONE: 'border-slate-200 bg-slate-50 text-slate-600',
};

/** Cho người duyệt đơn biết nhu cầu của đơn đã được duyệt ở đề xuất vật tư chưa. */
export function ProposalApprovedBadge({ value }: { readonly value: PurchaseOrder['proposalApproved'] }) {
  return (
    <Badge className={`whitespace-nowrap border font-semibold ${PROPOSAL_APPROVED_STYLE[value]}`}>{PROPOSAL_APPROVED_LABEL[value]}</Badge>
  );
}

const STATUS_OPTIONS = [
  { value: '', label: 'Mọi trạng thái' },
  ...(Object.keys(PURCHASE_ORDER_STATUS_LABELS) as PurchaseOrderStatus[]).map((status) => ({ value: status, label: PURCHASE_ORDER_STATUS_LABELS[status] })),
];

function Field({ label, children }: { readonly label: string; readonly children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <span className="text-xs font-semibold uppercase tracking-[0.04em] text-slate-500">{label}</span>
      <span className="break-words text-sm text-slate-900">{children}</span>
    </div>
  );
}

const LINE_COLUMNS: DataColumn<PurchaseOrderLine>[] = [
  {
    key: 'material',
    header: 'Vật tư',
    width: 240,
    minWidth: 150,
    render: (line) => (
      <span className="flex flex-col">
        <span className="font-mono text-sm font-semibold text-slate-800">{line.materialCode}</span>
        <span className="break-words text-xs text-slate-500">{line.materialName}</span>
        {line.sources.length ? <span className="text-xs text-sky-700">Phục vụ {line.sources.map((source) => `${source.proposalCode} (${formatNumber(source.quantity)})`).join(', ')}</span> : null}
      </span>
    ),
  },
  { key: 'unit', header: 'ĐVT', width: 70, minWidth: 64, render: (line) => <span className="text-slate-600">{line.unit || '—'}</span> },
  { key: 'quantity', header: 'Số lượng', width: 90, minWidth: 76, align: 'right', render: (line) => <span className="tabular-nums font-semibold">{formatNumber(line.quantity)}</span> },
  { key: 'received', header: 'Đã nhập', width: 90, minWidth: 76, align: 'right', render: (line) => <span className="tabular-nums">{line.received === undefined ? '—' : formatNumber(line.received)}</span> },
  { key: 'price', header: 'Đơn giá', width: 100, minWidth: 84, align: 'right', render: (line) => <span className="tabular-nums">{formatNumber(line.unitPrice)}</span> },
  { key: 'vat', header: 'VAT (%)', width: 76, minWidth: 64, align: 'right', render: (line) => <span className="tabular-nums">{line.vatRate === null ? '—' : formatNumber(line.vatRate)}</span> },
  { key: 'amount', header: 'Thành tiền', width: 110, minWidth: 90, align: 'right', render: (line) => <span className="tabular-nums">{formatNumber(Math.round(line.quantity * line.unitPrice * 100) / 100)}</span> },
];

function OrderDrawer({
  order,
  canWrite,
  busy,
  onClose,
  onEdit,
  onReceive,
  onApprove,
  onReject,
  onWithdraw,
  onCancel,
}: {
  readonly order: PurchaseOrder;
  readonly canWrite: boolean;
  readonly busy: boolean;
  readonly onClose: () => void;
  readonly onEdit: () => void;
  readonly onReceive: () => void;
  readonly onApprove: () => Promise<void> | void;
  readonly onReject: (note: string) => Promise<void> | void;
  readonly onWithdraw: () => Promise<void> | void;
  readonly onCancel: () => Promise<void> | void;
}) {
  const approval = order.approval;
  return (
    <Sheet onEscape={onClose} onBackdropClick={onClose}>
      <SheetContent className="max-w-[760px]" aria-label={`Chi tiết đơn mua ${order.code}`}>
        <SheetHeader>
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="text-xs font-bold uppercase tracking-[0.04em] text-blue-600">Đơn mua</span>
            <div className="flex flex-wrap items-center gap-2">
              <SheetTitle className="m-0 font-mono text-xl font-bold text-slate-900">{order.code}</SheetTitle>
              <PurchaseOrderStatusBadge status={order.status} />
            </div>
          </div>
          <Button type="button" variant="ghost" aria-label="Đóng" onClick={onClose}>
            <X size={16} />
          </Button>
        </SheetHeader>
        <SheetBody className="bg-white p-0">
          <div className="flex flex-1 flex-col gap-5 overflow-y-auto px-[1.6rem] py-5">
            <div className="grid grid-cols-2 gap-4">
              <Field label="Nhà cung cấp">{order.supplierName} <span className="font-mono text-slate-500">({order.supplierCode})</span></Field>
              <Field label="Tổng tiền hàng (chưa VAT)"><span className="tabular-nums font-semibold">{formatNumber(order.subtotal)}</span></Field>
              <Field label="Ngày đặt">{formatDate(order.orderDate)}</Field>
              <Field label="Dự kiến hàng về">{order.expectedOn ? formatDate(order.expectedOn) : '—'}</Field>
              <Field label="Mua cho">
                <span className="flex flex-wrap items-center gap-1.5">
                  <span>{PURCHASE_PURPOSE_LABELS[order.purpose]}</span>
                  {order.purposeRefs.map((ref) => (
                    <span key={`${ref.type}:${ref.code}`} className="font-mono text-xs text-slate-600">
                      {ref.code}
                      {ref.label ? ` · ${ref.label}` : ''}
                    </span>
                  ))}
                </span>
              </Field>
              <Field label="Đề xuất vật tư"><ProposalApprovedBadge value={order.proposalApproved} /></Field>
              <Field label="Ngày tạo">{formatDateTime(order.createdAt)}</Field>
              {order.approvedAt ? <Field label="Duyệt lúc">{formatDateTime(order.approvedAt)}</Field> : null}
              {order.cancelledAt ? <Field label="Huỷ lúc">{formatDateTime(order.cancelledAt)}</Field> : null}
              {order.cancelNote ? <Field label="Lý do huỷ">{order.cancelNote}</Field> : null}
              {order.status === 'REJECTED' && order.rejectNote ? <Field label="Lý do từ chối">{order.rejectNote}</Field> : null}
              {order.note ? <Field label="Ghi chú">{order.note}</Field> : null}
            </div>
            {approval && approval.mode !== 'NOT_APPLICABLE' ? (
              <ApprovalProgressSection approval={approval} title="Duyệt đơn" pending={order.status === 'PENDING_APPROVAL'} />
            ) : null}
            <section className="flex flex-col gap-2">
              <h3 className="m-0 text-sm font-bold text-slate-900">Vật tư đặt mua</h3>
              <DataTable<PurchaseOrderLine> tableId="inventory.purchase-order.lines" aria-label="Vật tư của đơn mua" columns={LINE_COLUMNS} rows={order.lines as PurchaseOrderLine[]} rowKey={(line) => line.id} pagination={false} />
            </section>
            {order.receipts?.length ? (
              <section className="flex flex-col gap-2" aria-label="Phiếu nhập kho của đơn">
                <h3 className="m-0 text-sm font-bold text-slate-900">Phiếu nhập kho</h3>
                <ul className="m-0 flex list-none flex-col gap-1 p-0 text-sm">
                  {order.receipts.map((receipt) => (
                    <li key={receipt.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5">
                      <span className="font-mono font-semibold text-slate-800">{receipt.code}</span>
                      <span className="text-slate-600">Kho {receipt.warehouseCode}</span>
                      <span className="text-slate-500">{formatDate(receipt.documentDate)}</span>
                      {receipt.postedAt ? <span className="text-slate-500">Ghi sổ {formatDateTime(receipt.postedAt)}</span> : null}
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
          </div>
        </SheetBody>
        <SheetFooter className="justify-between">
          <Button type="button" variant="outline" onClick={onClose}>Đóng</Button>
          <span className="flex flex-wrap items-center gap-2">
            {canWrite && (order.status === 'DRAFT' || order.status === 'REJECTED') ? (
              <Button type="button" variant="outline" disabled={busy} onClick={onEdit}>
                {order.status === 'REJECTED' ? 'Sửa lại và gửi duyệt' : 'Sửa và gửi duyệt'}
              </Button>
            ) : null}
            {canWrite && (order.status === 'APPROVED' || order.status === 'PARTIALLY_RECEIVED') ? (
              <Button type="button" disabled={busy} onClick={onReceive}>
                Tạo phiếu nhập kho
              </Button>
            ) : null}
            {order.status === 'PENDING_APPROVAL' && approval?.canApprove ? (
              <>
                <Popconfirm title="Duyệt đơn mua?" description="Đơn được duyệt khi đủ người duyệt theo cấu hình." okText="Duyệt" cancelText="Quay lại" okType="primary" loading={busy} onConfirm={onApprove}>
                  <Button type="button" disabled={busy}>Duyệt</Button>
                </Popconfirm>
                <Popconfirm title="Từ chối đơn mua?" okText="Từ chối" cancelText="Quay lại" okType="danger" loading={busy} reasonRequired reasonLabel="Lý do từ chối" reasonPlaceholder="Nhập lý do (tối thiểu 5 ký tự)" onConfirm={(reason) => onReject(reason ?? '')}>
                  <Button type="button" variant="outline" disabled={busy}>Từ chối</Button>
                </Popconfirm>
              </>
            ) : null}
            {order.status === 'PENDING_APPROVAL' && approval?.canWithdraw ? (
              <Popconfirm title="Thu hồi đơn mua?" description="Đơn về trạng thái chưa gửi duyệt để sửa; sửa xong lưu là gửi duyệt lại, các bản duyệt đã có bị bỏ." okText="Thu hồi" cancelText="Quay lại" okType="primary" loading={busy} onConfirm={onWithdraw}>
                <Button type="button" variant="outline" disabled={busy}>Thu hồi</Button>
              </Popconfirm>
            ) : null}
            {canWrite && (order.status === 'DRAFT' || order.status === 'APPROVED' || order.status === 'PENDING_APPROVAL' || order.status === 'REJECTED') ? (
              <Popconfirm title="Huỷ đơn mua?" description="Các dòng đề xuất vật tư trong đơn quay lại danh sách Nhu cầu cần mua." okText="Huỷ đơn" cancelText="Quay lại" okType="danger" loading={busy} onConfirm={onCancel}>
                <Button type="button" variant="outline" disabled={busy}>Huỷ đơn</Button>
              </Popconfirm>
            ) : null}
          </span>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}

/** Danh sách đơn mua của Kho; bấm một dòng mở chi tiết, chốt hoặc huỷ ngay trong drawer. */
export function PurchaseOrdersPage({ workspace }: { readonly workspace: InventoryWorkspace }) {
  const { canManage, canWriteTransactions } = useInventoryPermissions();
  const canWrite = canWriteTransactions || canManage;
  const [rows, setRows] = useState<PurchaseOrder[]>();
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [error, setError] = useState<string>();
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<PurchaseOrderStatus | ''>('');
  const [awaitingMe, setAwaitingMe] = useState(false);
  const [openedId, setOpenedId] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<'new' | PurchaseOrder>();
  const [receiving, setReceiving] = useState<PurchaseOrder>();

  const reload = useCallback(async () => {
    try {
      const [orders, list] = await Promise.all([loadPurchaseOrders({ awaitingMe }), loadSuppliers({ status: 'all' })]);
      setRows(orders);
      setSuppliers(list);
      setError(undefined);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không đọc được danh sách đơn mua.');
    }
  }, [awaitingMe]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const filtered = useMemo(() => {
    const needle = fold(query.trim());
    return (rows ?? []).filter((row) => {
      if (status && row.status !== status) return false;
      if (!needle) return true;
      return [row.code, row.supplierName, row.supplierCode, ...row.lines.flatMap((line) => [line.materialCode, line.materialName])].some((value) => fold(value).includes(needle));
    });
  }, [rows, query, status]);

  const opened = rows?.find((row) => row.id === openedId);

  const act = useCallback(
    async (order: PurchaseOrder, action: 'submit' | 'approve' | 'reject' | 'withdraw' | 'cancel', note?: string) => {
      setBusy(true);
      try {
        if (action === 'submit') {
          const result = await submitPurchaseOrder(order.id);
          toast.success(result.status === 'APPROVED' ? `Đơn mua ${order.code} đã được duyệt.` : `Đã gửi đơn mua ${order.code} đi duyệt.`);
        } else if (action === 'approve') {
          const result = await approvePurchaseOrder(order.id);
          toast.success(result.status === 'APPROVED' ? `Đã duyệt đơn mua ${order.code}.` : `Đã ghi nhận bản duyệt của bạn cho ${order.code}; còn chờ người duyệt khác.`);
        } else if (action === 'reject') {
          await rejectPurchaseOrder(order.id, { note: note ?? '' });
          toast.success(`Đã từ chối đơn mua ${order.code}.`);
        } else if (action === 'withdraw') {
          await withdrawPurchaseOrder(order.id);
          toast.success(`Đã thu hồi đơn mua ${order.code}, sửa rồi lưu để gửi duyệt lại.`);
        } else {
          await cancelPurchaseOrder(order.id);
          toast.success(`Đã huỷ đơn mua ${order.code}.`);
        }
        await reload();
      } catch (cause) {
        toast.error(cause instanceof Error ? cause.message : 'Không cập nhật được đơn mua.');
      } finally {
        setBusy(false);
      }
    },
    [reload],
  );

  const columns = useMemo<DataColumn<PurchaseOrder>[]>(
    () => [
      { key: 'code', header: 'Mã đơn', width: 130, minWidth: 110, sortValue: (row) => row.code, render: (row) => <span className="font-mono text-sm font-semibold text-slate-800">{row.code}</span> },
      {
        key: 'supplier',
        header: 'Nhà cung cấp',
        width: 240,
        minWidth: 150,
        sortValue: (row) => row.supplierName,
        render: (row) => (
          <span className="flex flex-col">
            <span className="break-words text-sm text-slate-800">{row.supplierName}</span>
            <span className="font-mono text-xs text-slate-500">{row.supplierCode}</span>
          </span>
        ),
      },
      {
        key: 'lines',
        header: 'Vật tư',
        width: 300,
        minWidth: 180,
        render: (row) => (
          <span className="break-words text-sm text-slate-700">
            {row.lines.slice(0, 3).map((line) => line.materialCode).join(', ')}
            {row.lines.length > 3 ? ` và ${row.lines.length - 3} vật tư khác` : ''}
          </span>
        ),
      },
      { key: 'purpose', header: 'Mua cho', width: 150, minWidth: 110, sortValue: (row) => PURCHASE_PURPOSE_LABELS[row.purpose], render: (row) => <span className="text-sm text-slate-700">{PURCHASE_PURPOSE_LABELS[row.purpose]}</span> },
      { key: 'proposalApproved', header: 'Đề xuất', width: 150, minWidth: 120, sortValue: (row) => row.proposalApproved, render: (row) => <ProposalApprovedBadge value={row.proposalApproved} /> },
      { key: 'subtotal', header: 'Tổng tiền hàng', width: 130, minWidth: 100, align: 'right', sortValue: (row) => row.subtotal, render: (row) => <span className="tabular-nums">{formatNumber(row.subtotal)}</span> },
      { key: 'orderDate', header: 'Ngày đặt', width: 110, minWidth: 96, sortValue: (row) => row.orderDate, render: (row) => formatDate(row.orderDate) },
      { key: 'expectedOn', header: 'Dự kiến về', width: 110, minWidth: 96, sortValue: (row) => row.expectedOn ?? '', render: (row) => (row.expectedOn ? formatDate(row.expectedOn) : '—') },
      { key: 'status', header: 'Trạng thái', width: 130, minWidth: 110, sortValue: (row) => PURCHASE_ORDER_STATUS_LABELS[row.status], render: (row) => <PurchaseOrderStatusBadge status={row.status} /> },
    ],
    [],
  );

  return (
    <section className="flex flex-col gap-3">
      <FillCard>
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 pt-3 pb-3">
          <h2 className="m-0 text-base font-bold text-slate-900">Đơn mua</h2>
          {canWrite ? (
            <Button type="button" onClick={() => setEditing('new')}>
              Tạo đơn mua
            </Button>
          ) : null}
        </div>
        <FilterBar className="border-t">
          <FilterSearch value={query} onChange={setQuery} placeholder="Tìm mã đơn, nhà cung cấp, vật tư…" aria-label="Tìm đơn mua" />
          <FilterSelect aria-label="Trạng thái đơn mua" value={status} options={STATUS_OPTIONS} onChange={(value) => setStatus((value || '') as PurchaseOrderStatus | '')} className="w-[180px]" />
          <label className="inline-flex cursor-pointer items-center gap-1.5 text-sm text-slate-700">
            <input type="checkbox" checked={awaitingMe} onChange={(event) => setAwaitingMe(event.target.checked)} />
            Chờ tôi duyệt
          </label>
          {query.trim() || status || awaitingMe ? <FilterReset onClick={() => { setQuery(''); setStatus(''); setAwaitingMe(false); }} /> : null}
        </FilterBar>
        {error ? (
          <p role="alert" className="m-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-700">{error}</p>
        ) : null}
        <DataTable<PurchaseOrder>
          tableId="inventory.purchase-orders"
          aria-label="Danh sách đơn mua"
          columns={columns}
          rows={filtered}
          rowKey={(row) => row.id}
          onRowClick={(row) => setOpenedId(row.id)}
          loading={!rows && !error}
          className="min-h-0 flex-1"
          pagination={{ defaultPageSize: 20 }}
          empty={rows && rows.length === 0 ? 'Chưa có đơn mua nào. Tạo từ Nhu cầu cần mua hoặc bấm Tạo đơn mua.' : 'Không có đơn mua khớp bộ lọc.'}
        />
      </FillCard>
      {opened ? (
        <OrderDrawer
          order={opened}
          canWrite={canWrite}
          busy={busy}
          onClose={() => setOpenedId(undefined)}
          onEdit={() => setEditing(opened)}
          onReceive={() => setReceiving(opened)}
          onApprove={() => act(opened, 'approve')}
          onReject={(note) => act(opened, 'reject', note)}
          onWithdraw={() => act(opened, 'withdraw')}
          onCancel={() => act(opened, 'cancel')}
        />
      ) : null}
      {receiving ? (
        <PurchaseOrderReceiveDialog
          order={receiving}
          workspace={workspace}
          onClose={() => setReceiving(undefined)}
          onReceived={(message) => {
            toast.success(message);
            void reload();
          }}
        />
      ) : null}
      {editing ? (
        <PurchaseOrderDialog
          order={editing === 'new' ? undefined : editing}
          initialLines={editing === 'new' ? [] : draftLinesFromOrder(editing)}
          suppliers={suppliers}
          materials={workspace.materials}
          onClose={() => setEditing(undefined)}
          onSaved={reload}
        />
      ) : null}
    </section>
  );
}
