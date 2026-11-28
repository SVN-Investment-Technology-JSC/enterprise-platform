'use client';

import {
  CRM_LIST_PAGE_SIZE,
  ADJUSTMENT_DIRECTION_LABELS,
  ADJUSTMENT_STATUS_LABELS,
  CREDIT_LIMIT_MODE_LABELS,
  RECEIPT_METHOD_LABELS,
  RECEIPT_STATUS_LABELS,
  type AdjustmentStatus,
  type CreditLimitMode,
  type CustomerAgingRow,
  type ReceiptStatus,
  type ReceiptSummary,
  type ReceivableAdjustment,
  type ReceivableSettings,
} from '@enterprise-platform/contracts-crm';
import { SearchableSelect, toast } from '@enterprise-platform/shared-ui';
import { BookOpen, Check, Wallet, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { CrmDialog, Field, StatusPill } from '../components/crm-ui';
import { useDebounced } from '../components/use-debounced';
import { usePagedList } from '../components/use-paged-list';
import {
  adjustmentAction,
  errorMessage,
  listAdjustments,
  listReceipts,
  loadAging,
  loadReceivableSettings,
  saveReceivableSettings,
} from '../crm-api';
import { labelOptions, useCrm } from '../crm-context';
import { formatMoney, personName } from '../sales.model';
import styles from '../sales.module.scss';
import {
  ApprovalPanel,
  Card,
  ChipGroup,
  DataTable,
  DateCell,
  ErrorState,
  FilterBar,
  FilterItem,
  FlowList,
  FormSection,
  IconAction,
  InfoItem,
  InfoList,
  LoadingState,
  MoneyCell,
  NUMERIC_COLUMN,
  PageHeader,
  PersonChip,
  PersonSelect,
  PrimaryCell,
  SearchInput,
  Stat,
  StatGrid,
  TabBar,
  TextCell,
  actionsColumn,
  formatDisplayDate,
  toSortParam,
  useLeaveGuard,
  type DataColumn,
  type SortState,
} from '../ui';
import local from '../orders/fulfillment.module.scss';
import { useClientTable } from './client-table';
import { ADJUSTMENT_STATUS_TONE, RECEIPT_STATUS_TONE, adjustmentActions, adjustmentFlow } from './receivables.model';

type ReceivablesTab = 'aging' | 'receipts' | 'adjustments' | 'settings';

/**
 * Công nợ (T5-12): tuổi nợ theo khách (0–30, 31–60, 61–90, trên 90 ngày), lần thu tiền và trạng thái phiếu thu Tài
 * chính, điều chỉnh chờ duyệt, cấu hình (quản trị bán hàng). Mở một khách để xem sổ công nợ, thu tiền và phân bổ.
 */
export function ReceivablesPage({ onOpenCustomer }: { onOpenCustomer: (customerId: string) => void }) {
  const { capabilities } = useCrm();
  const [tab, setTab] = useState<ReceivablesTab>('aging');
  const canConfigure = capabilities.isTenantAdmin || capabilities.canManage;
  return (
    <div className={styles.page}>
      <PageHeader title="Công nợ" description="Dư nợ, tuổi nợ của khách hàng, các lần thu tiền và điều chỉnh. Bấm một khách để mở sổ công nợ, thu tiền và phân bổ." />
      <TabBar<ReceivablesTab>
        aria-label="Công nợ"
        value={tab}
        onChange={setTab}
        tabs={[
          { id: 'aging', label: 'Tuổi nợ theo khách' },
          { id: 'receipts', label: 'Lần thu tiền' },
          { id: 'adjustments', label: 'Điều chỉnh công nợ' },
          { id: 'settings', label: 'Cấu hình', hidden: !canConfigure },
        ]}
      />
      <div role="tabpanel" aria-label={tab === 'aging' ? 'Tuổi nợ theo khách' : tab === 'receipts' ? 'Lần thu tiền' : tab === 'adjustments' ? 'Điều chỉnh công nợ' : 'Cấu hình'} className={styles.page}>
        {tab === 'aging' ? (
          <AgingTable onOpenCustomer={onOpenCustomer} />
        ) : tab === 'receipts' ? (
          <ReceiptsTable onOpenCustomer={onOpenCustomer} />
        ) : tab === 'adjustments' ? (
          <AdjustmentsTable onOpenCustomer={onOpenCustomer} />
        ) : (
          <ReceivableSettingsPanel />
        )}
      </div>
    </div>
  );
}

type OverdueFilter = 'all' | 'overdue';

const OVERDUE_OPTIONS = [
  { value: 'all' as const, label: 'Mọi khách còn nợ' },
  { value: 'overdue' as const, label: 'Có nợ đến hạn, quá hạn' },
];

/** Cột một nhóm tuổi nợ; trống thì gạch, nhóm quá hạn lâu màu đỏ. */
function bucketColumn(title: string, key: keyof CustomerAgingRow['buckets'], danger = false): DataColumn<CustomerAgingRow> {
  return {
    title,
    dataIndex: ['buckets', key],
    width: 130,
    ...NUMERIC_COLUMN,
    render: (value: number) => (value ? <MoneyCell value={value} danger={danger} /> : <TextCell value={null} />),
  };
}

function AgingTable({ onOpenCustomer }: { onOpenCustomer: (customerId: string) => void }) {
  const { people, currentUserId } = useCrm();
  const [search, setSearch] = useState('');
  const [ownerUserId, setOwnerUserId] = useState('');
  const [overdue, setOverdue] = useState<OverdueFilter>('all');
  const [rows, setRows] = useState<readonly CustomerAgingRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [version, setVersion] = useState(0);
  const q = useDebounced(search.trim(), 350);

  useEffect(() => {
    let active = true;
    setLoading(true);
    loadAging({ q, ownerUserId, overdue: overdue === 'overdue' || undefined, limit: 500 })
      .then((page) => {
        if (!active) return;
        setRows(page.items);
        setError(undefined);
      })
      .catch((cause) => active && setError(errorMessage(cause, 'Không tải được tuổi nợ.')))
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, [q, ownerUserId, overdue, version]);

  const columns = useMemo<DataColumn<CustomerAgingRow>[]>(
    () => [
      {
        title: 'Khách hàng',
        dataIndex: 'customerName',
        width: 280,
        render: (value: string, row) => (
          <PrimaryCell
            title={
              <span className={local.inline}>
                {value}
                {row.creditExceeded ? <StatusPill tone="danger">Vượt hạn mức</StatusPill> : null}
              </span>
            }
            sub={row.paymentTermDays === null ? undefined : `Thanh toán ${row.paymentTermDays} ngày`}
          />
        ),
      },
      {
        title: 'Hạn mức',
        dataIndex: 'creditLimit',
        width: 150,
        ...NUMERIC_COLUMN,
        render: (value: number | null) => (value === null ? <span className={local.sub}>Không giới hạn</span> : <MoneyCell value={value} />),
      },
      { title: 'Dư nợ', dataIndex: 'balance', width: 150, ...NUMERIC_COLUMN, render: (value: number) => <strong><MoneyCell value={value} /></strong> },
      {
        title: 'Đến hạn, quá hạn',
        dataIndex: 'overdueAmount',
        width: 150,
        ...NUMERIC_COLUMN,
        render: (value: number) => (value ? <MoneyCell value={value} danger /> : <TextCell value={null} />),
      },
      bucketColumn('Chưa đến hạn', 'NOT_DUE'),
      bucketColumn('0–30 ngày', 'D0_30'),
      bucketColumn('31–60 ngày', 'D31_60'),
      bucketColumn('61–90 ngày', 'D61_90', true),
      bucketColumn('Trên 90 ngày', 'D90_PLUS', true),
      {
        title: 'Thời hạn thanh toán',
        dataIndex: 'paymentTermDays',
        width: 130,
        ...NUMERIC_COLUMN,
        render: (value: number | null) => (value === null ? <TextCell value={null} /> : `${value} ngày`),
      },
      {
        title: 'Người phụ trách',
        dataIndex: 'ownerUserId',
        width: 190,
        render: (value: string) => <PersonChip name={value ? personName(people, value) : undefined} userId={value} />,
      },
      actionsColumn<CustomerAgingRow>((row) => <IconAction label="Mở sổ công nợ" icon={<BookOpen size={15} />} onClick={() => onOpenCustomer(row.customerId)} />, 56),
    ],
    [people, onOpenCustomer],
  );
  const table = useClientTable(rows, columns);

  const total = rows.reduce((sum, row) => sum + row.balance, 0);
  const overdueTotal = rows.reduce((sum, row) => sum + row.overdueAmount, 0);
  const over90 = rows.reduce((sum, row) => sum + row.buckets.D90_PLUS, 0);
  const exceeded = rows.filter((row) => row.creditExceeded).length;
  const filtered = Boolean(search || ownerUserId || overdue !== 'all');
  const resetFilters = () => {
    setSearch('');
    setOwnerUserId('');
    setOverdue('all');
  };

  return (
    <>
      <StatGrid aria-label="Tổng hợp công nợ">
        <Stat label="Tổng dư nợ" value={formatMoney(total)} hint={`${rows.length.toLocaleString('vi-VN')} khách`} />
        <Stat
          label="Đến hạn và quá hạn"
          value={formatMoney(overdueTotal)}
          tone={overdueTotal > 0 ? 'warning' : 'neutral'}
          hint={overdue === 'overdue' ? 'Đang lọc khách có nợ đến hạn' : 'Bấm để lọc khách có nợ đến hạn'}
          onClick={() => setOverdue(overdue === 'overdue' ? 'all' : 'overdue')}
        />
        <Stat label="Quá hạn trên 90 ngày" value={formatMoney(over90)} tone={over90 > 0 ? 'danger' : 'neutral'} />
        <Stat label="Khách vượt hạn mức" value={exceeded.toLocaleString('vi-VN')} tone={exceeded ? 'danger' : 'neutral'} />
      </StatGrid>
      <Card flush aria-label="Tuổi nợ theo khách">
        <FilterBar active={filtered} onReset={resetFilters}>
          <SearchInput value={search} onChange={setSearch} placeholder="Tìm theo mã, tên khách…" aria-label="Tìm khách" />
          <FilterItem wide>
            <PersonSelect people={people} currentUserId={currentUserId} value={ownerUserId} placeholder="Mọi người phụ trách" onChange={setOwnerUserId} />
          </FilterItem>
          <ChipGroup aria-label="Tình trạng nợ" options={OVERDUE_OPTIONS} value={overdue} onChange={setOverdue} />
        </FilterBar>
        <DataTable<CustomerAgingRow>
          tableId="crm.receivables.aging"
          aria-label="Bảng tuổi nợ theo khách"
          rowKey="customerId"
          columns={columns}
          rows={table.rows}
          loading={loading}
          error={error}
          onRetry={() => setVersion((value) => value + 1)}
          sort={table.sort}
          onSortChange={table.setSort}
          onRowClick={(row) => onOpenCustomer(row.customerId)}
          noun="khách"
          empty={
            filtered
              ? {
                  title: 'Không có khách phù hợp bộ lọc',
                  action: (
                    <button type="button" className={styles.buttonGhost} onClick={resetFilters}>
                      Xoá bộ lọc
                    </button>
                  ),
                }
              : { title: 'Chưa có công nợ nào', description: 'Công nợ ghi khi chứng từ xuất giao hàng được ghi sổ.', icon: <Wallet size={22} /> }
          }
          pagination={table.pagination}
        />
      </Card>
    </>
  );
}

function ReceiptsTable({ onOpenCustomer }: { onOpenCustomer: (customerId: string) => void }) {
  const { people } = useCrm();
  const [status, setStatus] = useState('');
  const [sort, setSort] = useState<SortState>();
  const [pageSize, setPageSize] = useState(CRM_LIST_PAGE_SIZE);
  const query = { status: (status || undefined) as ReceiptStatus | undefined, sort: toSortParam(sort) };
  const list = usePagedList(JSON.stringify({ ...query, pageSize }), pageSize, (page) => listReceipts({ ...query, page, limit: pageSize }));
  const columns = useMemo<DataColumn<ReceiptSummary>[]>(() => receiptColumns(people, true), [people]);
  return (
    <Card flush aria-label="Lần thu tiền">
      <FilterBar active={Boolean(status)} onReset={() => setStatus('')}>
        <FilterItem wide>
          <SearchableSelect options={labelOptions(RECEIPT_STATUS_LABELS)} value={status} placeholder="Mọi trạng thái phiếu thu" clearable onChange={setStatus} />
        </FilterItem>
      </FilterBar>
      <DataTable<ReceiptSummary>
        tableId="crm.receivables.receipts"
        aria-label="Bảng lần thu tiền"
        rowKey="id"
        columns={columns}
        rows={list.items}
        loading={list.loading}
        error={list.error}
        onRetry={list.reload}
        sort={sort}
        onSortChange={setSort}
        onRowClick={(row) => onOpenCustomer(row.customerId)}
        noun="lần thu"
        empty={status ? { title: 'Không có lần thu ở trạng thái này' } : { title: 'Chưa có lần thu nào', description: 'Ghi nhận thu tiền ở sổ công nợ của từng khách.' }}
        pagination={{ page: list.page, total: list.total, pageSize, onChange: list.goTo, onPageSizeChange: setPageSize }}
      />
    </Card>
  );
}

/** Cột bảng lần thu; dùng ở trang công nợ (có cột khách) và sổ công nợ của một khách. */
export function receiptColumns(people: Parameters<typeof personName>[0], withCustomer: boolean): DataColumn<ReceiptSummary>[] {
  return [
    // Ô chính là khách (trang công nợ) hoặc ngày thu (sổ của một khách); mã lần thu, mã phiếu không hiện ở bảng.
    ...(withCustomer
      ? [
          {
            title: 'Khách hàng',
            dataIndex: 'customerName',
            width: 260,
            render: (value: string, row: ReceiptSummary) => (
              <PrimaryCell title={value} sub={`Thu ngày ${formatDisplayDate(row.receiptDate)} · ${RECEIPT_METHOD_LABELS[row.method]}`} />
            ),
          },
        ]
      : []),
    { title: 'Ngày thu', dataIndex: 'receiptDate', width: 120, render: (value: string) => <DateCell value={value} /> },
    { title: 'Hình thức', dataIndex: 'method', width: 130, render: (value: ReceiptSummary['method']) => RECEIPT_METHOD_LABELS[value] },
    { title: 'Số tiền', dataIndex: 'amount', width: 150, ...NUMERIC_COLUMN, render: (value: number) => <MoneyCell value={value} /> },
    { title: 'Đã phân bổ', dataIndex: 'allocatedAmount', width: 150, ...NUMERIC_COLUMN, render: (value: number) => <MoneyCell value={value} /> },
    {
      title: 'Trạng thái',
      dataIndex: 'status',
      width: 190,
      render: (value: ReceiptStatus) => <StatusPill tone={RECEIPT_STATUS_TONE[value]}>{RECEIPT_STATUS_LABELS[value]}</StatusPill>,
    },
    { title: 'Người thu', dataIndex: 'createdBy', width: 190, render: (value: string) => <PersonChip name={personName(people, value) || undefined} userId={value} /> },
    { title: 'Lập lúc', dataIndex: 'createdAt', width: 140, render: (value: string) => <DateCell value={value} withTime /> },
  ];
}

type AdjustmentFilter = 'all' | AdjustmentStatus;

const ADJUSTMENT_FILTERS: { value: AdjustmentFilter; label: string }[] = [
  { value: 'all', label: 'Tất cả' },
  { value: 'DRAFT', label: ADJUSTMENT_STATUS_LABELS.DRAFT },
  { value: 'APPROVED', label: ADJUSTMENT_STATUS_LABELS.APPROVED },
  { value: 'CANCELLED', label: ADJUSTMENT_STATUS_LABELS.CANCELLED },
];

type AdjustmentMode = 'view' | 'cancel';

/**
 * Bảng điều chỉnh công nợ; dùng ở trang công nợ (mọi khách) và sổ nợ của một khách. Bấm dòng (hoặc nút Duyệt ở dòng
 * chờ duyệt) để mở điều chỉnh: khối duyệt chung ở đầu hộp (Duyệt / Từ chối cạnh nhau, một ô ý kiến) và luồng duyệt.
 * Người lập tự huỷ điều chỉnh của mình bằng nút Huỷ.
 */
export function AdjustmentsTable({ customerId, onOpenCustomer, onChanged }: { customerId?: string; onOpenCustomer?: (customerId: string) => void; onChanged?: () => void }) {
  const { people, capabilities, currentUserId } = useCrm();
  const [status, setStatus] = useState<AdjustmentFilter>('all');
  const [sort, setSort] = useState<SortState>();
  const [pageSize, setPageSize] = useState(CRM_LIST_PAGE_SIZE);
  const [acting, setActing] = useState<{ adjustment: ReceivableAdjustment; mode: AdjustmentMode }>();
  const query = { customerId, status: status === 'all' ? undefined : status, sort: toSortParam(sort) };
  const list = usePagedList(JSON.stringify({ ...query, pageSize }), pageSize, (page) => listAdjustments({ ...query, page, limit: pageSize }));
  // Ô chính là khách kèm lý do (trang công nợ) hoặc lý do kèm ngày lập (sổ của một khách); không hiện mã điều chỉnh, mã đơn.
  const columns: DataColumn<ReceivableAdjustment>[] = [
    customerId
      ? {
          title: 'Lý do',
          dataIndex: 'reason',
          width: 300,
          render: (value: string, row: ReceivableAdjustment) => <PrimaryCell title={value} sub={`Lập ${formatDisplayDate(row.createdAt)}`} />,
        }
      : {
          title: 'Khách hàng',
          dataIndex: 'customerName',
          width: 280,
          render: (value: string, row: ReceivableAdjustment) => <PrimaryCell title={value} sub={row.reason} />,
        },
    { title: 'Loại', dataIndex: 'direction', width: 160, render: (value: ReceivableAdjustment['direction']) => ADJUSTMENT_DIRECTION_LABELS[value] },
    { title: 'Số tiền', dataIndex: 'amount', width: 150, ...NUMERIC_COLUMN, render: (value: number) => <MoneyCell value={value} /> },
    {
      title: 'Trạng thái',
      dataIndex: 'status',
      width: 120,
      render: (value: AdjustmentStatus) => <StatusPill tone={ADJUSTMENT_STATUS_TONE[value]}>{ADJUSTMENT_STATUS_LABELS[value]}</StatusPill>,
    },
    {
      title: 'Người lập',
      dataIndex: 'createdBy',
      width: 200,
      render: (value: string, row) => <PersonChip name={personName(people, value) || undefined} userId={value} sub={formatDisplayDate(row.createdAt, true)} />,
    },
    {
      title: 'Người duyệt',
      dataIndex: 'approvedBy',
      width: 200,
      render: (value: string | null, row) =>
        value ? <PersonChip name={personName(people, value)} userId={value} sub={formatDisplayDate(row.approvedAt, true) || undefined} /> : <TextCell value={null} />,
    },
    actionsColumn<ReceivableAdjustment>(
      (row) => (
        <>
          {adjustmentActions(row, capabilities, currentUserId).map((action) =>
            action === 'approve' ? (
              <IconAction key={action} label="Mở để duyệt" icon={<Check size={16} />} onClick={() => setActing({ adjustment: row, mode: 'view' })} />
            ) : (
              <IconAction key={action} label="Huỷ điều chỉnh" icon={<X size={16} />} danger onClick={() => setActing({ adjustment: row, mode: 'cancel' })} />
            ),
          )}
        </>
      ),
      84,
    ),
  ];
  return (
    <Card flush aria-label="Điều chỉnh công nợ">
      <FilterBar active={status !== 'all'} onReset={() => setStatus('all')}>
        <ChipGroup aria-label="Trạng thái điều chỉnh" options={ADJUSTMENT_FILTERS} value={status} onChange={setStatus} />
      </FilterBar>
      <DataTable<ReceivableAdjustment>
        tableId={customerId ? 'crm.ledger.adjustments' : 'crm.receivables.adjustments'}
        aria-label="Bảng điều chỉnh công nợ"
        rowKey="id"
        columns={columns}
        rows={list.items}
        loading={list.loading}
        error={list.error}
        onRetry={list.reload}
        sort={sort}
        onSortChange={setSort}
        onRowClick={(row) => setActing({ adjustment: row, mode: 'view' })}
        noun="điều chỉnh"
        empty={status !== 'all' ? { title: 'Không có điều chỉnh ở trạng thái này' } : { title: 'Chưa có điều chỉnh nào', description: 'Điều chỉnh lập ở sổ công nợ của khách, cần người khác duyệt.' }}
        pagination={{ page: list.page, total: list.total, pageSize, onChange: list.goTo, onPageSizeChange: setPageSize }}
      />
      {acting ? (
        <AdjustmentActionDialog
          adjustment={acting.adjustment}
          mode={acting.mode}
          actions={adjustmentActions(acting.adjustment, capabilities, currentUserId)}
          onMode={(mode) => setActing({ adjustment: acting.adjustment, mode })}
          onOpenCustomer={onOpenCustomer}
          onClose={() => setActing(undefined)}
          onDone={() => {
            setActing(undefined);
            list.reload();
            onChanged?.();
          }}
        />
      ) : null}
    </Card>
  );
}

/**
 * Xem một điều chỉnh: khối duyệt chung ở đầu (chờ duyệt: Duyệt / Từ chối cạnh nhau, từ chối bắt buộc lý do và huỷ điều
 * chỉnh), thông tin, luồng duyệt. Người lập (không duyệt được) có nút Huỷ điều chỉnh ở chân hộp.
 */
function AdjustmentActionDialog({
  adjustment,
  mode,
  actions,
  onMode,
  onOpenCustomer,
  onClose,
  onDone,
}: {
  adjustment: ReceivableAdjustment;
  mode: AdjustmentMode;
  actions: readonly ('approve' | 'cancel')[];
  onMode: (mode: AdjustmentMode) => void;
  onOpenCustomer?: (customerId: string) => void;
  onClose: () => void;
  onDone: () => void;
}) {
  const { people } = useCrm();
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const [reasonError, setReasonError] = useState<string>();
  const subtitle = `${ADJUSTMENT_DIRECTION_LABELS[adjustment.direction]} ${formatMoney(adjustment.amount)} · ${adjustment.customerName}`;
  const flow = adjustmentFlow(adjustment, (userId) => personName(people, userId), (at) => formatDisplayDate(at, true));

  async function submit() {
    if (mode === 'view') return onClose();
    if (!reason.trim()) return setReasonError('Vui lòng ghi lý do huỷ.');
    setSaving(true);
    setError(undefined);
    try {
      await adjustmentAction(adjustment.id, 'cancel', { revision: adjustment.revision, reason: reason.trim() });
      toast.success(`Đã huỷ điều chỉnh ${adjustment.code}.`);
      onDone();
    } catch (cause) {
      setError(errorMessage(cause, 'Không thực hiện được thao tác.'));
    } finally {
      setSaving(false);
    }
  }

  /** Duyệt (ý kiến tuỳ chọn) hoặc từ chối (lý do bắt buộc, huỷ điều chỉnh) từ khối duyệt; lỗi hiện ngay trong khối. */
  async function decide(decision: 'approve' | 'cancel', comment: string) {
    try {
      await adjustmentAction(adjustment.id, decision, { revision: adjustment.revision, reason: comment || null });
    } catch (cause) {
      throw new Error(errorMessage(cause, 'Không thực hiện được thao tác.'));
    }
    toast.success(
      decision === 'approve' ? 'Đã duyệt điều chỉnh; sổ công nợ có dòng điều chỉnh mới.' : 'Đã từ chối và huỷ điều chỉnh.',
    );
    onDone();
  }
  const canDecide = actions.includes('approve');
  const approval =
    adjustment.status === 'DRAFT' ? (
      <ApprovalPanel
        subject={`Điều chỉnh ${ADJUSTMENT_DIRECTION_LABELS[adjustment.direction].toLowerCase()} ${formatMoney(adjustment.amount)}`}
        state="pending"
        canDecide={canDecide}
        submitted={`${personName(people, adjustment.createdBy) || 'Người lập'} · ${formatDisplayDate(adjustment.createdAt, true)}`}
        waitingOn="Quản lý công nợ (người khác người lập)"
        reasons={[adjustment.reason]}
        facts={[
          { label: 'Khách hàng', value: adjustment.customerName },
          { label: 'Số tiền', value: formatMoney(adjustment.amount) },
        ]}
        rejectLabel="Từ chối"
        onApprove={canDecide ? (comment) => decide('approve', comment) : undefined}
        onReject={canDecide ? (comment) => decide('cancel', comment) : undefined}
      />
    ) : null;

  const summary = (
    <InfoList columns={2}>
      <InfoItem label="Khách hàng">
        {onOpenCustomer ? (
          <button type="button" className={styles.linkButton} onClick={() => onOpenCustomer(adjustment.customerId)}>
            {adjustment.customerName}
          </button>
        ) : (
          adjustment.customerName
        )}
      </InfoItem>
      <InfoItem label="Số tiền">{formatMoney(adjustment.amount)}</InfoItem>
      <InfoItem label="Loại">{ADJUSTMENT_DIRECTION_LABELS[adjustment.direction]}</InfoItem>
      <InfoItem label="Đơn">{adjustment.orderCode}</InfoItem>
      <InfoItem label="Lý do" wide>
        {adjustment.reason}
      </InfoItem>
    </InfoList>
  );

  if (mode === 'view') {
    return (
      <CrmDialog
        open
        hideCancel
        title={`Điều chỉnh ${adjustment.code}`}
        subtitle={subtitle}
        submitLabel="Đóng"
        footerStart={
          // Người duyệt từ chối ngay ở khối duyệt; nút Huỷ ở chân chỉ cho người lập tự huỷ.
          actions.includes('cancel') && !canDecide ? (
            <button type="button" className={styles.buttonDangerGhost} onClick={() => onMode('cancel')}>
              Huỷ điều chỉnh
            </button>
          ) : undefined
        }
        onClose={onClose}
        onSubmit={onClose}
      >
        {approval}
        {summary}
        <FormSection title="Luồng duyệt" columns={1}>
          <FlowList entries={flow} aria-label="Luồng duyệt điều chỉnh" />
        </FormSection>
      </CrmDialog>
    );
  }

  return (
    <CrmDialog
      open
      title={`Huỷ điều chỉnh ${adjustment.code}`}
      subtitle={subtitle}
      submitLabel="Huỷ điều chỉnh"
      danger
      submitting={saving}
      dirty={Boolean(reason.trim())}
      error={error}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
      {summary}
      <Field label="Lý do huỷ" required wide error={reasonError}>
        <textarea
          className={styles.textarea}
          rows={3}
          maxLength={2000}
          value={reason}
          onChange={(event) => {
            setReason(event.target.value);
            setReasonError(undefined);
          }}
        />
      </Field>
    </CrmDialog>
  );
}

function ReceivableSettingsPanel() {
  const { people, currentUserId } = useCrm();
  const [settings, setSettings] = useState<ReceivableSettings>();
  const [mode, setMode] = useState<CreditLimitMode>('APPROVAL');
  const [userIds, setUserIds] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState<string>();
  const [error, setError] = useState<string>();
  const [version, setVersion] = useState(0);

  useEffect(() => {
    setLoadError(undefined);
    loadReceivableSettings()
      .then((next) => {
        setSettings(next);
        setMode(next.creditLimitMode);
        setUserIds([...next.alertUserIds]);
      })
      .catch((cause) => setLoadError(errorMessage(cause, 'Không tải được cấu hình công nợ.')));
  }, [version]);

  const dirty = Boolean(settings) && (mode !== settings?.creditLimitMode || JSON.stringify(userIds) !== JSON.stringify(settings?.alertUserIds));
  useLeaveGuard(dirty && !saving);

  async function save() {
    setSaving(true);
    setError(undefined);
    try {
      const next = await saveReceivableSettings({ creditLimitMode: mode, alertUserIds: userIds });
      setSettings(next);
      setMode(next.creditLimitMode);
      setUserIds([...next.alertUserIds]);
      toast.success('Đã lưu cấu hình công nợ.');
    } catch (cause) {
      setError(errorMessage(cause, 'Không lưu được cấu hình công nợ.'));
    } finally {
      setSaving(false);
    }
  }

  if (!settings) {
    return <Card>{loadError ? <ErrorState message={loadError} onRetry={() => setVersion((value) => value + 1)} /> : <LoadingState lines={4} label="Đang tải cấu hình" />}</Card>;
  }
  return (
    <Card title="Cấu hình công nợ" subtitle="Áp dụng cho mọi khách hàng của tenant.">
      <FormSection title="Ghi nhận và hạn mức">
        <Field label="Ghi nhận nợ" hint="Hợp đồng có đợt thanh toán thì ghi nợ theo đợt">
          <input className={styles.input} value="Khi chứng từ xuất giao hàng được ghi sổ" disabled readOnly />
        </Field>
        <Field label="Vượt hạn mức công nợ khi xác nhận đơn">
          <SearchableSelect options={labelOptions(CREDIT_LIMIT_MODE_LABELS)} value={mode} onChange={(value) => setMode((value || 'APPROVAL') as CreditLimitMode)} />
        </Field>
      </FormSection>
      <FormSection title="Người nhận cảnh báo" hint="Ngoài người phụ trách khách hàng và đơn, những người dưới đây nhận thêm cảnh báo quá hạn, vượt hạn mức." columns={1}>
        <Field label="Thêm người nhận">
          <PersonSelect
            people={people.filter((person) => !userIds.includes(person.userId))}
            currentUserId={currentUserId}
            value=""
            placeholder="Chọn người để thêm"
            clearable={false}
            onChange={(value) => value && setUserIds((current) => [...new Set([...current, value])])}
          />
        </Field>
        {userIds.length ? (
          <ul className={local.chipList} aria-label="Người nhận cảnh báo">
            {userIds.map((id) => (
              <li key={id} className={local.personChip}>
                <PersonChip name={personName(people, id)} userId={id} size={22} />
                <button type="button" className={local.chipRemove} aria-label={`Bỏ ${personName(people, id)}`} onClick={() => setUserIds((current) => current.filter((value) => value !== id))}>
                  <X size={12} />
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className={local.sub}>Chưa có người nhận thêm.</p>
        )}
      </FormSection>
      {error ? <p className={styles.alert}>{error}</p> : null}
      <div className={styles.formActions}>
        <button
          type="button"
          className={styles.buttonGhost}
          disabled={!dirty || saving}
          onClick={() => {
            setMode(settings.creditLimitMode);
            setUserIds([...settings.alertUserIds]);
          }}
        >
          Bỏ thay đổi
        </button>
        <button type="button" className={styles.buttonPrimary} disabled={saving || !dirty} onClick={() => void save()}>
          {saving ? 'Đang lưu…' : 'Lưu cấu hình'}
        </button>
      </div>
    </Card>
  );
}
