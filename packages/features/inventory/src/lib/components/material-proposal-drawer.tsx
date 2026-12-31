'use client';

import {
  MATERIAL_PROPOSAL_STATUS_LABELS,
  PURCHASE_ORDER_STATUS_LABELS,
  type MaterialProposal,
  type MaterialProposalLine,
  type PurchaseOrderStatus,
} from '@enterprise-platform/contracts-inventory';
import { Popconfirm, formatDate } from '@enterprise-platform/shared-ui';
import { X } from 'lucide-react';
import { useMemo } from 'react';
import { formatDateTime, formatNumber } from '../inventory-labels';
import { proposalApprovalActions } from '../proposal-approval.model';
import { Button } from '../ui/button';
import { DataTable, type DataColumn } from '../ui/data-table';
import { Sheet, SheetBody, SheetContent, SheetFooter, SheetHeader, SheetTitle } from '../ui/sheet';
import { useUserLabel } from '../user-names';
import { ApprovalProgressSection } from './approval-progress-section';

function Field({ label, children }: { readonly label: string; readonly children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <span className="text-xs font-semibold uppercase tracking-[0.04em] text-slate-500">{label}</span>
      <span className="break-words text-sm text-slate-900">{children}</span>
    </div>
  );
}

/**
 * Chi tiết một đề xuất vật tư: nguồn (đơn bán), từng dòng thiếu kèm tiến độ đặt mua và nhập, các hồ sơ mua đã gắn.
 * Thao tác (gắn hồ sơ mua, đã xử lý, huỷ) nằm ở chân drawer, dùng chung với danh sách.
 */
export function MaterialProposalDrawer({
  proposal,
  canSettle,
  busy,
  stageBadge,
  statusBadge,
  onClose,
  onLink,
  onCreateOrder,
  onSettle,
  onUnlink,
  onApproval,
}: {
  readonly proposal: MaterialProposal;
  readonly canSettle: boolean;
  readonly busy: boolean;
  readonly stageBadge?: React.ReactNode;
  readonly statusBadge: React.ReactNode;
  readonly onClose: () => void;
  readonly onLink: () => void;
  /** Không truyền thì không hiện nút Tạo đơn mua. */
  readonly onCreateOrder?: () => void;
  readonly onSettle: (action: 'close' | 'cancel') => Promise<void> | void;
  readonly onUnlink: (instanceId: string, orderCode: string) => Promise<void> | void;
  /** Gửi duyệt, thu hồi, duyệt, từ chối; `note` là lý do khi từ chối. */
  readonly onApproval?: (action: 'submit' | 'withdraw' | 'approve' | 'reject', note?: string) => Promise<void> | void;
}) {
  const userLabel = useUserLabel();
  const open = proposal.status === 'OPEN';
  const actions = proposalApprovalActions(proposal, canSettle);
  const showApproval = Boolean(proposal.approval && proposal.approval.mode !== 'NOT_APPLICABLE');

  const columns = useMemo<DataColumn<MaterialProposalLine>[]>(() => {
    const progressOf = (line: MaterialProposalLine) => proposal.progress?.lines.find((item) => item.lineId === line.id);
    return [
      {
        key: 'material',
        header: 'Vật tư',
        width: 220,
        minWidth: 150,
        render: (line) => (
          <span className="flex flex-col">
            <span className="font-mono text-sm font-semibold text-slate-800">{line.materialCode}</span>
            <span className="break-words text-xs text-slate-500">{line.materialName}</span>
          </span>
        ),
      },
      { key: 'unit', header: 'ĐVT', width: 70, minWidth: 64, render: (line) => <span className="text-slate-600">{line.unit || '—'}</span> },
      { key: 'needed', header: 'Cần', width: 80, minWidth: 70, align: 'right', render: (line) => <span className="tabular-nums font-semibold">{formatNumber(line.quantity)}</span> },
      { key: 'ordered', header: 'Đã đặt', width: 80, minWidth: 70, align: 'right', render: (line) => <span className="tabular-nums">{progressOf(line) ? formatNumber(progressOf(line)!.ordered) : '—'}</span> },
      { key: 'received', header: 'Đã nhập', width: 90, minWidth: 76, align: 'right', render: (line) => <span className="tabular-nums">{progressOf(line) ? formatNumber(progressOf(line)!.received) : '—'}</span> },
      {
        key: 'remaining',
        header: 'Còn thiếu',
        width: 96,
        minWidth: 80,
        align: 'right',
        render: (line) => {
          const progress = progressOf(line);
          const remaining = progress ? progress.remaining : line.quantity;
          return remaining > 0 ? <span className="tabular-nums font-semibold text-red-700">{formatNumber(remaining)}</span> : <span className="text-emerald-700">Đủ</span>;
        },
      },
      { key: 'warehouse', header: 'Kho', width: 90, minWidth: 70, render: (line) => <span className="text-slate-600">{line.warehouseCode ?? '—'}</span> },
      { key: 'neededOn', header: 'Cần trước', width: 110, minWidth: 96, render: (line) => (line.neededOn ? formatDate(line.neededOn) : '—') },
    ];
  }, [proposal.progress]);

  return (
    <Sheet onEscape={onClose} onBackdropClick={onClose}>
      <SheetContent className="max-w-[760px]" aria-label={`Chi tiết đề xuất vật tư ${proposal.code}`}>
        <SheetHeader>
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="text-xs font-bold uppercase tracking-[0.04em] text-blue-600">Đề xuất vật tư</span>
            <div className="flex flex-wrap items-center gap-2">
              <SheetTitle className="m-0 font-mono text-xl font-bold text-slate-900">{proposal.code}</SheetTitle>
              {statusBadge}
              {open ? stageBadge : null}
            </div>
          </div>
          <Button type="button" variant="ghost" aria-label="Đóng" onClick={onClose}>
            <X size={16} />
          </Button>
        </SheetHeader>
        <SheetBody className="bg-white p-0">
          <div className="flex flex-1 flex-col gap-5 overflow-y-auto px-[1.6rem] py-5">
            <div className="grid grid-cols-2 gap-4">
              <Field label="Đơn bán nguồn">{proposal.sourceCode ? <span className="font-mono">{proposal.sourceCode}</span> : '—'}</Field>
              <Field label="Trạng thái">{MATERIAL_PROPOSAL_STATUS_LABELS[proposal.status]}</Field>
              <Field label="Ngày tạo">{formatDateTime(proposal.createdAt)}</Field>
              <Field label="Người tạo">{proposal.createdBy ? userLabel(proposal.createdBy) : 'Hệ thống (tự sinh khi xác nhận đơn)'}</Field>
              {proposal.closedAt ? <Field label="Đóng lúc">{formatDateTime(proposal.closedAt)}</Field> : null}
              {proposal.closeNote ? <Field label="Ghi chú khi đóng">{proposal.closeNote}</Field> : null}
              {proposal.note ? <Field label="Ghi chú">{proposal.note}</Field> : null}
              {proposal.status === 'REJECTED' && proposal.rejectNote ? <Field label="Lý do từ chối">{proposal.rejectNote}</Field> : null}
            </div>

            {showApproval && proposal.approval ? (
              <ApprovalProgressSection approval={proposal.approval} title="Duyệt đề xuất" pending={proposal.status === 'PENDING_APPROVAL'} createdAt={proposal.createdAt} createdBy={proposal.createdBy} />
            ) : null}

            <section className="flex flex-col gap-2">
              <h3 className="m-0 text-sm font-bold text-slate-900">Vật tư cần mua hoặc điều chuyển</h3>
              <DataTable<MaterialProposalLine> tableId="inventory.material-proposal.lines" aria-label="Vật tư của đề xuất" columns={columns} rows={proposal.lines as MaterialProposalLine[]} rowKey={(line) => line.id} />
              {proposal.progressUnavailable ? <p className="m-0 text-xs text-amber-700">Chưa đọc được tiến độ từ Quy trình; số đã đặt và đã nhập tạm trống.</p> : null}
            </section>

            <section className="flex flex-col gap-2" aria-label="Đơn mua của đề xuất">
              <h3 className="m-0 text-sm font-bold text-slate-900">Đơn mua của Kho</h3>
              {proposal.purchaseOrders?.length ? (
                <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
                  {proposal.purchaseOrders.map((order) => (
                    <li key={order.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm">
                      <span>
                        <span className="font-mono font-semibold text-slate-800">{order.code}</span>
                        <span className="text-slate-500"> · {order.supplierName}</span>
                      </span>
                      <span className="flex items-center gap-2 text-slate-600">
                        <span className="tabular-nums">{formatNumber(order.quantity)}</span>
                        <span>{PURCHASE_ORDER_STATUS_LABELS[order.status as PurchaseOrderStatus] ?? order.status}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="m-0 text-sm text-slate-500">Chưa có đơn mua nào của Kho cho đề xuất này.</p>
              )}
            </section>

            <section className="flex flex-col gap-2">
              <h3 className="m-0 text-sm font-bold text-slate-900">Hồ sơ mua đã gắn</h3>
              {proposal.purchases.length === 0 ? (
                <p className="m-0 text-sm text-slate-500">Chưa gắn hồ sơ mua nào.</p>
              ) : (
                <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
                  {proposal.purchases.map((purchase) => (
                    <li key={purchase.instanceId} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm">
                      <span>
                        <span className="font-mono font-semibold text-slate-800">{purchase.orderCode}</span>
                        <span className="text-slate-500"> · gắn lúc {formatDateTime(purchase.linkedAt)}</span>
                      </span>
                      {canSettle && open ? (
                        <Popconfirm
                          title="Bỏ hồ sơ mua khỏi đề xuất?"
                          description="Tiến độ mua và nhập của hồ sơ này sẽ không tính vào đề xuất nữa."
                          okText="Bỏ gắn"
                          cancelText="Quay lại"
                          loading={busy}
                          onConfirm={() => onUnlink(purchase.instanceId, purchase.orderCode)}
                        >
                          <Button type="button" variant="outline" className="h-7 px-2 text-xs" disabled={busy}>
                            Bỏ gắn
                          </Button>
                        </Popconfirm>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        </SheetBody>
        <SheetFooter className="justify-between">
          <Button type="button" variant="outline" onClick={onClose}>
            Đóng
          </Button>
          {onApproval && (actions.submit || actions.withdraw || actions.approve) ? (
            <span className="flex flex-wrap items-center gap-2">
              {actions.submit ? (
                <Popconfirm title="Gửi đề xuất đi duyệt?" description="Đề xuất chỉ vào Nhu cầu cần mua sau khi được duyệt." okText="Gửi duyệt" cancelText="Quay lại" okType="primary" loading={busy} onConfirm={() => onApproval('submit')}>
                  <Button type="button" disabled={busy}>Gửi duyệt</Button>
                </Popconfirm>
              ) : null}
              {actions.approve ? (
                <>
                  <Popconfirm title="Duyệt đề xuất vật tư?" description="Đề xuất đã duyệt sẽ vào Nhu cầu cần mua của trang Mua hàng." okText="Duyệt" cancelText="Quay lại" okType="primary" loading={busy} onConfirm={() => onApproval('approve')}>
                    <Button type="button" disabled={busy}>Duyệt</Button>
                  </Popconfirm>
                  <Popconfirm title="Từ chối đề xuất vật tư?" okText="Từ chối" cancelText="Quay lại" okType="danger" loading={busy} reasonRequired reasonLabel="Lý do từ chối" reasonPlaceholder="Nhập lý do (tối thiểu 5 ký tự)" onConfirm={(reason) => onApproval('reject', reason ?? '')}>
                    <Button type="button" variant="outline" disabled={busy}>Từ chối</Button>
                  </Popconfirm>
                </>
              ) : null}
              {actions.withdraw ? (
                <Popconfirm title="Thu hồi đề xuất?" description="Đề xuất về trạng thái Bị từ chối để sửa và gửi lại; các bản duyệt đã có bị bỏ." okText="Thu hồi" cancelText="Quay lại" okType="primary" loading={busy} onConfirm={() => onApproval('withdraw')}>
                  <Button type="button" variant="outline" disabled={busy}>Thu hồi</Button>
                </Popconfirm>
              ) : null}
            </span>
          ) : null}
          {canSettle && open ? (
            <span className="flex flex-wrap items-center gap-2">
              {onCreateOrder ? (
                <Button type="button" disabled={busy} onClick={onCreateOrder}>
                  Tạo đơn mua
                </Button>
              ) : null}
              <Button type="button" variant="outline" disabled={busy} onClick={onLink}>
                Gắn hồ sơ mua
              </Button>
              <Popconfirm title="Đánh dấu đã xử lý?" description="Dùng khi đã đặt mua hoặc điều chuyển đủ vật tư cho phiếu này." okText="Đã xử lý" cancelText="Quay lại" loading={busy} onConfirm={() => onSettle('close')}>
                <Button type="button" variant="outline" disabled={busy}>
                  Đã xử lý
                </Button>
              </Popconfirm>
              <Popconfirm title="Huỷ đề xuất vật tư?" description="Phiếu không còn nhu cầu nên được huỷ." okText="Huỷ phiếu" cancelText="Quay lại" okType="danger" loading={busy} onConfirm={() => onSettle('cancel')}>
                <Button type="button" variant="outline" disabled={busy}>
                  Huỷ phiếu
                </Button>
              </Popconfirm>
            </span>
          ) : null}
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
