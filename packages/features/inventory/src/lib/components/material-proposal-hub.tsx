'use client';

import {
  MATERIAL_PROPOSAL_STAGE_LABELS,
  MATERIAL_PROPOSAL_STATUS_LABELS,
  type MaterialProposal,
  type MaterialProposalLineProgress,
  type MaterialProposalStage,
  type MaterialProposalStatus,
  type Supplier,
} from '@enterprise-platform/contracts-inventory';
import { Popconfirm, formatDate, toast } from '@enterprise-platform/shared-ui';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  approveMaterialProposal,
  loadMaterialProposals,
  loadPurchaseDemand,
  loadSuppliers,
  rejectMaterialProposal,
  settleMaterialProposal,
  submitMaterialProposal,
  unlinkMaterialProposalPurchase,
  withdrawMaterialProposal,
  type InventoryWorkspace,
} from '../inventory-api';
import { proposalApprovalActions } from '../proposal-approval.model';
import { draftLinesFromDemand, suggestedSupplierId, type PurchaseDraftLine } from '../purchasing.model';
import { formatNumber } from '../inventory-labels';
import { useInventoryPermissions } from '../inventory-permissions';
import { fold } from '../trade-items.model';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { DataTable, type DataColumn } from '../ui/data-table';
import { FillCard } from '../ui/fill-card';
import { FilterBar, FilterReset, FilterSearch, FilterSelect } from '../ui/filter-bar';
import { MaterialProposalDrawer } from './material-proposal-drawer';
import { MaterialProposalLinkDialog } from './material-proposal-link-dialog';
import { PurchaseOrderDialog } from './purchase-order-dialog';

const STATUS_STYLE: Readonly<Record<MaterialProposalStatus, { bg: string; text: string; border: string }>> = {
  PENDING_APPROVAL: { bg: '#eff6ff', text: '#1d4ed8', border: '#bfdbfe' },
  REJECTED: { bg: '#fef2f2', text: '#b91c1c', border: '#fecaca' },
  OPEN: { bg: '#fffbeb', text: '#b45309', border: '#fde68a' },
  CLOSED: { bg: '#f0fdf4', text: '#15803d', border: '#bbf7d0' },
  CANCELLED: { bg: '#f1f5f9', text: '#475569', border: '#e2e8f0' },
};

function StatusBadge({ status }: { readonly status: MaterialProposalStatus }) {
  const style = STATUS_STYLE[status];
  return (
    <Badge className="whitespace-nowrap font-bold" style={{ background: style.bg, color: style.text, border: `1px solid ${style.border}` }}>
      {MATERIAL_PROPOSAL_STATUS_LABELS[status]}
    </Badge>
  );
}

const STAGE_STYLE: Readonly<Record<MaterialProposalStage, { bg: string; text: string; border: string }>> = {
  WAITING: { bg: '#fef2f2', text: '#b91c1c', border: '#fecaca' },
  PURCHASING: { bg: '#eff6ff', text: '#1d4ed8', border: '#bfdbfe' },
  RECEIVED: { bg: '#f0fdf4', text: '#15803d', border: '#bbf7d0' },
};

function StageBadge({ stage }: { readonly stage: MaterialProposalStage }) {
  const style = STAGE_STYLE[stage];
  return (
    <Badge className="whitespace-nowrap font-bold" style={{ background: style.bg, color: style.text, border: `1px solid ${style.border}` }}>
      {MATERIAL_PROPOSAL_STAGE_LABELS[stage]}
    </Badge>
  );
}

/** Dòng tiến độ: cần, đã đặt, đã nhập, còn thiếu. */
function ProgressText({ progress, unit }: { readonly progress: MaterialProposalLineProgress; readonly unit: string }) {
  return (
    <span className="text-slate-600">
      Cần {formatNumber(progress.needed)} · Đã đặt {formatNumber(progress.ordered)} · Đã nhập {formatNumber(progress.received)}
      {progress.remaining > 0 ? (
        <span className="font-semibold text-red-700">
          {' '}
          · Còn thiếu {formatNumber(progress.remaining)} {unit}
        </span>
      ) : (
        <span className="font-semibold text-emerald-700"> · Đủ</span>
      )}
    </span>
  );
}

const STATUS_OPTIONS = [
  { value: '', label: 'Mọi trạng thái' },
  ...(['PENDING_APPROVAL', 'REJECTED', 'OPEN', 'CLOSED', 'CANCELLED'] as const).map((status) => ({ value: status, label: MATERIAL_PROPOSAL_STATUS_LABELS[status] })),
];

/**
 * Các thao tác trên một đề xuất vật tư (gửi duyệt, duyệt, từ chối, thu hồi, đóng hoặc huỷ, gắn hồ sơ mua, tạo đơn mua), dùng
 * chung cho bảng đề xuất và hàng đợi "Cần xử lý". `reload` chạy sau mỗi thao tác thành công.
 */
export function useProposalActions(reload: () => Promise<void> | void) {
  const [busyId, setBusyId] = useState<string>();
  const [linking, setLinking] = useState<MaterialProposal>();
  const [creatingOrder, setCreatingOrder] = useState<{ readonly suppliers: Supplier[]; readonly lines: PurchaseDraftLine[]; readonly supplierId: string }>();
  const [prepareBusy, setPrepareBusy] = useState(false);

  /** Tạo nhanh đơn mua cho đúng đề xuất đang mở: các dòng còn thiếu của đề xuất, đã gộp theo vật tư. */
  const startOrder = useCallback(async (proposal: MaterialProposal) => {
    setPrepareBusy(true);
    try {
      const [demand, suppliers] = await Promise.all([loadPurchaseDemand(), loadSuppliers({ status: 'active' })]);
      const mine = demand.filter((line) => line.proposalId === proposal.id && line.remaining > 0);
      const lines = draftLinesFromDemand(mine);
      if (lines.length === 0) {
        toast.error('Đề xuất này không còn dòng nào cần đặt mua.');
        return;
      }
      setCreatingOrder({ suppliers, lines, supplierId: suggestedSupplierId(mine) });
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'Không chuẩn bị được đơn mua.');
    } finally {
      setPrepareBusy(false);
    }
  }, []);

  const settle = useCallback(
    async (row: MaterialProposal, action: 'close' | 'cancel') => {
      setBusyId(row.id);
      try {
        await settleMaterialProposal(row.id, action);
        toast.success(action === 'close' ? `Đã đánh dấu ${row.code} là đã xử lý.` : `Đã huỷ ${row.code}.`);
        await reload();
      } catch (cause) {
        toast.error(cause instanceof Error ? cause.message : 'Không cập nhật được đề xuất vật tư.');
      } finally {
        setBusyId(undefined);
      }
    },
    [reload],
  );

  const decide = useCallback(
    async (row: MaterialProposal, action: 'submit' | 'withdraw' | 'approve' | 'reject', note?: string) => {
      setBusyId(row.id);
      try {
        if (action === 'submit') {
          const result = await submitMaterialProposal(row.id);
          toast.success(result.status === 'OPEN' ? `Đề xuất ${row.code} đã được duyệt.` : `Đã gửi đề xuất ${row.code} đi duyệt.`);
        } else if (action === 'approve') {
          const result = await approveMaterialProposal(row.id);
          toast.success(result.status === 'OPEN' ? `Đã duyệt đề xuất ${row.code}; các dòng vào Nhu cầu cần mua.` : `Đã ghi nhận bản duyệt của bạn cho ${row.code}; còn chờ người duyệt khác.`);
        } else if (action === 'reject') {
          await rejectMaterialProposal(row.id, { note: note ?? '' });
          toast.success(`Đã từ chối đề xuất ${row.code}.`);
        } else {
          await withdrawMaterialProposal(row.id);
          toast.success(`Đã thu hồi đề xuất ${row.code}.`);
        }
        await reload();
      } catch (cause) {
        toast.error(cause instanceof Error ? cause.message : 'Không cập nhật được duyệt đề xuất vật tư.');
      } finally {
        setBusyId(undefined);
      }
    },
    [reload],
  );

  const unlink = useCallback(
    async (row: MaterialProposal, instanceId: string, orderCode: string) => {
      setBusyId(row.id);
      try {
        await unlinkMaterialProposalPurchase(row.id, instanceId);
        toast.success(`Đã bỏ hồ sơ mua ${orderCode} khỏi ${row.code}.`);
        await reload();
      } catch (cause) {
        toast.error(cause instanceof Error ? cause.message : 'Không bỏ được hồ sơ mua.');
      } finally {
        setBusyId(undefined);
      }
    },
    [reload],
  );

  return { busyId, linking, setLinking, creatingOrder, setCreatingOrder, prepareBusy, startOrder, settle, decide, unlink };
}

export type ProposalActions = ReturnType<typeof useProposalActions>;

/** Ngăn chi tiết của một đề xuất cùng hộp thoại gắn hồ sơ mua và tạo đơn mua; `proposal` trống thì chỉ hiện hộp thoại đang mở. */
export function ProposalDrawerLayer({
  proposal,
  workspace,
  canSettle,
  actions,
  reload,
  onClose,
}: {
  readonly proposal?: MaterialProposal;
  readonly workspace?: InventoryWorkspace;
  readonly canSettle: boolean;
  readonly actions: ProposalActions;
  readonly reload: () => Promise<void> | void;
  readonly onClose: () => void;
}) {
  const { busyId, linking, setLinking, creatingOrder, setCreatingOrder, prepareBusy, startOrder, settle, decide, unlink } = actions;
  return (
    <>
      {proposal ? (
        <MaterialProposalDrawer
          proposal={proposal}
          canSettle={canSettle}
          busy={busyId === proposal.id}
          statusBadge={<StatusBadge status={proposal.status} />}
          stageBadge={proposal.progress ? <StageBadge stage={proposal.progress.stage} /> : undefined}
          onClose={onClose}
          onLink={() => setLinking(proposal)}
          onCreateOrder={workspace && !prepareBusy ? () => void startOrder(proposal) : undefined}
          onSettle={(action) => settle(proposal, action)}
          onUnlink={(instanceId, orderCode) => unlink(proposal, instanceId, orderCode)}
          onApproval={(action, note) => decide(proposal, action, note)}
        />
      ) : null}
      {creatingOrder && workspace ? (
        <PurchaseOrderDialog
          initialLines={creatingOrder.lines}
          initialSupplierId={creatingOrder.supplierId}
          suppliers={creatingOrder.suppliers}
          materials={workspace.materials}
          onClose={() => setCreatingOrder(undefined)}
          onSaved={reload}
        />
      ) : null}
      {linking ? <MaterialProposalLinkDialog proposal={linking} onClose={() => setLinking(undefined)} onLinked={reload} /> : null}
    </>
  );
}

/**
 * Đề xuất vật tư: phiếu Bán hàng gửi sang khi một đơn bán được xác nhận mà tồn không đủ. Mỗi phiếu liệt kê phần thiếu
 * theo vật tư và kho; thủ kho lên kế hoạch mua hoặc điều chuyển rồi đánh dấu "Đã xử lý", hoặc huỷ phiếu.
 */
export function MaterialProposalHub({ workspace }: { readonly workspace?: InventoryWorkspace } = {}) {
  const { canManage, canWriteTransactions } = useInventoryPermissions();
  const canSettle = canWriteTransactions || canManage;
  const [rows, setRows] = useState<MaterialProposal[]>();
  const [error, setError] = useState<string>();
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<MaterialProposalStatus | ''>('OPEN');
  const [openedId, setOpenedId] = useState<string>();
  const [awaitingMe, setAwaitingMe] = useState(false);

  const reload = useCallback(async () => {
    try {
      setRows(await loadMaterialProposals({ awaitingMe }));
      setError(undefined);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không đọc được danh sách đề xuất vật tư.');
    }
  }, [awaitingMe]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const actions = useProposalActions(reload);
  const filtered = useMemo(() => {
    const needle = fold(query.trim());
    return (rows ?? []).filter((row) => {
      if (status && row.status !== status) return false;
      if (!needle) return true;
      return [row.code, row.sourceCode ?? '', ...row.lines.flatMap((line) => [line.materialCode, line.materialName])].some((value) => fold(value).includes(needle));
    });
  }, [rows, query, status]);

  const { busyId, setLinking, settle, decide, unlink } = actions;

  const columns = useMemo<DataColumn<MaterialProposal>[]>(
    () => [
      {
        key: 'code',
        header: 'Mã phiếu',
        width: 130,
        minWidth: 110,
        sortValue: (row) => row.code,
        render: (row) => <span className="font-mono text-sm font-semibold text-slate-800">{row.code}</span>,
      },
      {
        key: 'source',
        header: 'Đơn bán',
        width: 150,
        minWidth: 110,
        sortValue: (row) => row.sourceCode ?? '',
        render: (row) => <span className="font-mono text-sm text-slate-700">{row.sourceCode || '—'}</span>,
      },
      {
        key: 'lines',
        header: 'Vật tư thiếu và tiến độ',
        width: 480,
        minWidth: 280,
        render: (row) => (
          <ul className="m-0 list-none space-y-1 p-0">
            {row.lines.map((line) => {
              const progress = row.progress?.lines.find((item) => item.lineId === line.id);
              return (
                <li key={line.id} className="text-sm">
                  <span className="font-mono text-slate-700">{line.materialCode}</span>
                  <span className="text-slate-600"> · {line.materialName}</span>
                  {line.warehouseCode ? <span className="text-slate-500"> ({line.warehouseCode})</span> : null}
                  {line.neededOn ? <span className="text-slate-500"> · Cần trước {formatDate(line.neededOn)}</span> : null}
                  <br />
                  {progress ? (
                    <ProgressText progress={progress} unit={line.unit} />
                  ) : (
                    <span className="font-semibold text-red-700">
                      Thiếu {line.quantity.toLocaleString('vi-VN')} {line.unit}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        ),
      },
      {
        key: 'purchases',
        header: 'Hồ sơ mua',
        width: 190,
        minWidth: 150,
        render: (row) =>
          row.purchases.length || row.progressUnavailable ? (
            <span className="flex flex-col items-start gap-1">
              {row.purchases.map((purchase) => (
                <span key={purchase.instanceId} className="inline-flex items-center gap-1 rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 font-mono text-xs text-slate-700">
                  {purchase.orderCode}
                  {canSettle && row.status === 'OPEN' ? (
                    <Popconfirm
                      title="Bỏ hồ sơ mua khỏi đề xuất?"
                      description="Tiến độ mua và nhập của hồ sơ này sẽ không tính vào đề xuất nữa."
                      okText="Bỏ gắn"
                      cancelText="Quay lại"
                      loading={busyId === row.id}
                      onConfirm={() => unlink(row, purchase.instanceId, purchase.orderCode)}
                    >
                      <button type="button" aria-label={`Bỏ hồ sơ mua ${purchase.orderCode}`} className="cursor-pointer border-0 bg-transparent px-0.5 text-slate-400 hover:text-red-600">
                        ×
                      </button>
                    </Popconfirm>
                  ) : null}
                </span>
              ))}
              {row.progressUnavailable ? <span className="text-xs text-amber-700">Chưa đọc được tiến độ từ Quy trình</span> : null}
            </span>
          ) : (
            <span className="text-sm text-slate-400">Chưa gắn</span>
          ),
      },
      {
        key: 'createdAt',
        header: 'Ngày tạo',
        width: 120,
        minWidth: 100,
        sortValue: (row) => row.createdAt,
        render: (row) => formatDate(row.createdAt),
      },
      {
        key: 'status',
        header: 'Trạng thái',
        width: 130,
        minWidth: 110,
        sortValue: (row) => MATERIAL_PROPOSAL_STATUS_LABELS[row.status],
        render: (row) => (
          <span className="flex flex-col items-start gap-1">
            <StatusBadge status={row.status} />
            {row.status === 'OPEN' && row.progress ? <StageBadge stage={row.progress.stage} /> : null}
          </span>
        ),
      },
      {
        key: 'actions',
        header: '',
        width: 300,
        minWidth: 270,
        render: (row) =>
          row.status === 'PENDING_APPROVAL' || row.status === 'REJECTED' ? (
            <span className="flex items-center gap-2" onClick={(event) => event.stopPropagation()}>
              {proposalApprovalActions(row, canSettle).approve ? (
                <>
                  <Popconfirm title="Duyệt đề xuất vật tư?" description="Đề xuất đã duyệt sẽ vào Nhu cầu cần mua của trang Mua hàng." okText="Duyệt" cancelText="Quay lại" okType="primary" loading={busyId === row.id} onConfirm={() => decide(row, 'approve')}>
                    <Button type="button" className="h-8 px-2.5 text-xs" disabled={busyId === row.id}>Duyệt</Button>
                  </Popconfirm>
                  <Popconfirm title="Từ chối đề xuất vật tư?" okText="Từ chối" cancelText="Quay lại" okType="danger" loading={busyId === row.id} reasonRequired reasonLabel="Lý do từ chối" reasonPlaceholder="Nhập lý do (tối thiểu 5 ký tự)" onConfirm={(reason) => decide(row, 'reject', reason ?? '')}>
                    <Button type="button" variant="outline" className="h-8 px-2.5 text-xs" disabled={busyId === row.id}>Từ chối</Button>
                  </Popconfirm>
                </>
              ) : null}
              {proposalApprovalActions(row, canSettle).submit ? (
                <Popconfirm title="Gửi đề xuất đi duyệt?" description="Đề xuất chỉ vào Nhu cầu cần mua sau khi được duyệt." okText="Gửi duyệt" cancelText="Quay lại" okType="primary" loading={busyId === row.id} onConfirm={() => decide(row, 'submit')}>
                  <Button type="button" className="h-8 px-2.5 text-xs" disabled={busyId === row.id}>Gửi duyệt</Button>
                </Popconfirm>
              ) : null}
            </span>
          ) : canSettle && row.status === 'OPEN' ? (
            <span className="flex items-center gap-2" onClick={(event) => event.stopPropagation()}>
              <Button type="button" variant="outline" className="h-8 px-2.5 text-xs" disabled={busyId === row.id} onClick={() => setLinking(row)}>
                Gắn hồ sơ mua
              </Button>
              <Popconfirm
                title="Đánh dấu đã xử lý?"
                description="Dùng khi đã đặt mua hoặc điều chuyển đủ vật tư cho phiếu này."
                okText="Đã xử lý"
                cancelText="Quay lại"
                loading={busyId === row.id}
                onConfirm={() => settle(row, 'close')}
              >
                <Button type="button" variant="outline" className="h-8 px-2.5 text-xs" disabled={busyId === row.id}>
                  Đã xử lý
                </Button>
              </Popconfirm>
              <Popconfirm
                title="Huỷ đề xuất vật tư?"
                description="Phiếu không còn nhu cầu nên được huỷ."
                okText="Huỷ phiếu"
                cancelText="Quay lại"
                okType="danger"
                loading={busyId === row.id}
                onConfirm={() => settle(row, 'cancel')}
              >
                <Button type="button" variant="outline" className="h-8 px-2.5 text-xs" disabled={busyId === row.id}>
                  Huỷ
                </Button>
              </Popconfirm>
            </span>
          ) : null,
      },
    ],
    [busyId, canSettle, decide, settle, unlink],
  );

  const opened = rows?.find((row) => row.id === openedId);

  const filtering = Boolean(query.trim() || status !== 'OPEN' || awaitingMe);

  return (
    <section className="flex flex-col gap-3">
      <FillCard>
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 pt-3 pb-3">
          <h2 className="m-0 text-base font-bold text-slate-900">Đề xuất vật tư</h2>
          <p className="m-0 text-sm text-slate-500">
            Phiếu tự sinh khi đơn bán được xác nhận mà tồn kho không đủ; khi Kho bật duyệt đề xuất, phiếu phải được duyệt mới vào Nhu cầu cần mua. Gắn hồ sơ mua để theo dõi phần đã mua và đã nhập; nhập đủ thì phiếu tự đóng.
          </p>
        </div>
        <FilterBar className="border-t">
          <FilterSearch value={query} onChange={setQuery} placeholder="Tìm mã phiếu, mã đơn, vật tư…" aria-label="Tìm đề xuất vật tư" />
          <FilterSelect aria-label="Trạng thái" value={status} options={STATUS_OPTIONS} onChange={(value) => setStatus((value || '') as MaterialProposalStatus | '')} className="w-[180px]" />
          <label className="inline-flex cursor-pointer items-center gap-1.5 text-sm text-slate-700">
            <input
              type="checkbox"
              checked={awaitingMe}
              onChange={(event) => {
                setAwaitingMe(event.target.checked);
                if (event.target.checked) setStatus('PENDING_APPROVAL');
              }}
            />
            Chờ tôi duyệt
          </label>
          {filtering ? (
            <FilterReset
              onClick={() => {
                setQuery('');
                setAwaitingMe(false);
                setStatus('OPEN');
              }}
            />
          ) : null}
        </FilterBar>

        {error ? (
          <p role="alert" className="m-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-700">
            {error}
          </p>
        ) : null}

        <DataTable<MaterialProposal>
          tableId="inventory.material-proposals"
          aria-label="Danh sách đề xuất vật tư"
          columns={columns}
          rows={filtered}
          rowKey={(row) => row.id}
          onRowClick={(row) => setOpenedId(row.id)}
          loading={!rows && !error}
          className="min-h-0 flex-1"
          pagination={{ defaultPageSize: 20 }}
          empty={rows && rows.length === 0 ? 'Chưa có đề xuất vật tư nào.' : 'Không có đề xuất khớp bộ lọc.'}
        />
      </FillCard>
      <ProposalDrawerLayer proposal={opened} workspace={workspace} canSettle={canSettle} actions={actions} reload={reload} onClose={() => setOpenedId(undefined)} />
    </section>
  );
}
