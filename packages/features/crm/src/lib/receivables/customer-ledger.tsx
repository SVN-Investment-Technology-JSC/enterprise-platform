'use client';

import {
  CRM_LIST_PAGE_SIZE,
  ADJUSTMENT_DIRECTION_LABELS,
  AGING_BUCKET_LABELS,
  AGING_BUCKETS,
  RECEIPT_METHOD_LABELS,
  RECEIPT_STATUS_LABELS,
  RECEIVABLE_ENTRY_KIND_LABELS,
  type AdjustmentDirection,
  type CustomerLedger as Ledger,
  type ReceiptDetail,
  type ReceiptMethod,
  type ReceiptSummary,
  type ReceivableEntry,
  type ReceivableOpenItem,
} from '@enterprise-platform/contracts-crm';
import { SearchableSelect, VnNumberInput, toast } from '@enterprise-platform/shared-ui';
import { DatePickerInput } from '@enterprise-platform/shared-ui/date-picker';
import { CalendarClock, Plus, ShieldCheck, SlidersHorizontal, UserRound } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { CrmDialog, Field, StatusPill } from '../components/crm-ui';
import { usePagedList } from '../components/use-paged-list';
import { cancelReceipt, createAdjustment, createReceipt, errorMessage, getReceipt, listReceipts, loadLedger, resendReceipt } from '../crm-api';
import { labelOptions, useCrm } from '../crm-context';
import { formatMoney, personName, RECEIVABLE_ACTION_LABELS } from '../sales.model';
import styles from '../sales.module.scss';
import {
  Card,
  DataTable,
  DateCell,
  DetailHeader,
  DetailLayout,
  DetailPage,
  ErrorState,
  FlowList,
  FormSection,
  InfoItem,
  InfoList,
  LoadingState,
  MetaItem,
  MoneyCell,
  NUMERIC_COLUMN,
  PersonById,
  Stat,
  StatGrid,
  Steps,
  TabBar,
  TextCell,
  formatDisplayDate,
  toSortParam,
  type DataColumn,
  type SortState,
} from '../ui';
import { historyFlow } from '../orders/fulfillment-steps';
import { todayLocalIso } from '../components/dates';
import { TotalRow, Totals, canonicalNumber, toCanonical } from '../orders/fulfillment-ui';
import local from '../orders/fulfillment.module.scss';
import { useClientTable } from './client-table';
import { AdjustmentsTable, receiptColumns } from './receivables-page';
import { FinanceVoucherDialog } from './finance-voucher-dialog';
import {
  AGING_BUCKET_TONE,
  ENTRY_KIND_TONE,
  allocationError,
  allocationRequests,
  autoAllocate,
  canWriteReceivable,
  receiptActions,
  receiptFinanceSteps,
  receiptSteps,
} from './receivables.model';

type LedgerTab = 'open' | 'receipts' | 'adjustments' | 'entries';

/**
 * Sổ công nợ của một khách (T5-12): hạn mức, dư nợ, tuổi nợ; khoản nợ còn mở (đang được lần thu giữ chỗ); lần thu và
 * trạng thái phiếu thu Tài chính; điều chỉnh và luồng duyệt; dòng sổ chỉ ghi thêm. Thu tiền phân bổ vào một hay nhiều
 * khoản.
 */
export function CustomerLedger({
  customerId,
  openReceiptId,
  onReceiptClosed,
  onBack,
  onOpenCustomer,
  onOpenOrder,
}: {
  customerId: string;
  /** Mở sẵn hộp chi tiết lần thu này (đường dẫn `#receivables/<khách>?receipt=<id>` từ thông báo, Việc cần xử lý). */
  openReceiptId?: string;
  /** Đóng hộp lần thu đã mở theo đường dẫn: màn gọi bỏ tham số khỏi hash. */
  onReceiptClosed?: () => void;
  onBack: () => void;
  onOpenCustomer: (id: string) => void;
  onOpenOrder: (id: string) => void;
}) {
  const { capabilities, people } = useCrm();
  const [ledger, setLedger] = useState<Ledger>();
  const [error, setError] = useState<string>();
  const [tab, setTab] = useState<LedgerTab>(openReceiptId ? 'receipts' : 'open');
  const [receiving, setReceiving] = useState(false);
  const [adjusting, setAdjusting] = useState(false);
  const [openReceipt, setOpenReceipt] = useState<string | undefined>(openReceiptId);
  useEffect(() => {
    if (!openReceiptId) return;
    setOpenReceipt(openReceiptId);
    setTab('receipts');
  }, [openReceiptId]);
  const closeReceipt = () => {
    setOpenReceipt(undefined);
    if (openReceiptId) onReceiptClosed?.();
  };
  const [version, setVersion] = useState(0);
  const canWrite = canWriteReceivable(capabilities);

  const load = useCallback(
    () =>
      loadLedger(customerId)
        .then((next) => {
          setLedger(next);
          setError(undefined);
        })
        .catch((cause) => setError(errorMessage(cause, 'Không tải được sổ công nợ.'))),
    [customerId],
  );
  useEffect(() => {
    void load();
  }, [load, version]);
  const refresh = () => setVersion((value) => value + 1);

  const openColumns = useMemo<DataColumn<ReceivableOpenItem>[]>(
    () => [
      {
        title: 'Khoản nợ',
        key: 'item',
        width: 280,
        sortValue: (row) => row.description ?? row.orderCode,
        render: (_: unknown, row) => (
          <span className={local.stack}>
            {row.orderId ? (
              <button type="button" className={styles.linkButton} onClick={() => onOpenOrder(row.orderId as string)}>
                {row.description ?? `Đơn ${row.orderCode}`}
              </button>
            ) : (
              <span>{row.description ?? RECEIVABLE_ENTRY_KIND_LABELS[row.kind]}</span>
            )}
          </span>
        ),
      },
      { title: 'Ngày', dataIndex: 'entryDate', width: 110, render: (value: string) => <DateCell value={value} /> },
      { title: 'Hạn', dataIndex: 'dueDate', width: 110, render: (value: string | null, row) => <DateCell value={value} overdue={(row.daysOverdue ?? 0) > 0} /> },
      { title: 'Phát sinh', dataIndex: 'amount', width: 140, ...NUMERIC_COLUMN, render: (value: number) => <MoneyCell value={value} /> },
      { title: 'Còn nợ', dataIndex: 'openAmount', width: 140, ...NUMERIC_COLUMN, render: (value: number) => <strong><MoneyCell value={value} /></strong> },
      {
        title: 'Đang chờ ghi sổ',
        dataIndex: 'pendingAmount',
        width: 140,
        ...NUMERIC_COLUMN,
        render: (value: number) => (value ? <MoneyCell value={value} /> : <TextCell value={null} />),
      },
      {
        title: 'Tuổi nợ',
        dataIndex: 'daysOverdue',
        width: 190,
        render: (_: unknown, row) => (
          <StatusPill tone={AGING_BUCKET_TONE[row.bucket]}>
            {AGING_BUCKET_LABELS[row.bucket]}
            {row.daysOverdue !== null && row.daysOverdue > 0 ? ` · quá ${row.daysOverdue} ngày` : ''}
          </StatusPill>
        ),
      },
    ],
    [onOpenOrder],
  );
  const entryColumns = useMemo<DataColumn<ReceivableEntry>[]>(
    () => [
      { title: 'Ngày', dataIndex: 'entryDate', width: 110, render: (value: string) => <DateCell value={value} /> },
      {
        title: 'Loại',
        dataIndex: 'kind',
        width: 140,
        sortValue: (row) => RECEIVABLE_ENTRY_KIND_LABELS[row.kind],
        render: (value: ReceivableEntry['kind']) => <StatusPill tone={ENTRY_KIND_TONE[value]}>{RECEIVABLE_ENTRY_KIND_LABELS[value]}</StatusPill>,
      },
      { title: 'Diễn giải', dataIndex: 'description', width: 300, render: (value: string | null) => <TextCell value={value} /> },
      { title: 'Hạn', dataIndex: 'dueDate', width: 110, render: (value: string | null) => <DateCell value={value} /> },
      {
        title: 'Tăng nợ',
        key: 'debit',
        width: 140,
        ...NUMERIC_COLUMN,
        sortValue: (row) => (row.amount > 0 ? row.amount : undefined),
        render: (_: unknown, row) => (row.amount > 0 ? <MoneyCell value={row.amount} /> : <TextCell value={null} />),
      },
      {
        title: 'Giảm nợ',
        key: 'credit',
        width: 140,
        ...NUMERIC_COLUMN,
        sortValue: (row) => (row.amount < 0 ? -row.amount : undefined),
        render: (_: unknown, row) => (row.amount < 0 ? <MoneyCell value={-row.amount} /> : <TextCell value={null} />),
      },
    ],
    [],
  );
  const entries = useClientTable(ledger?.entries ?? EMPTY_ENTRIES, entryColumns);

  if (error && !ledger) {
    return (
      <DetailPage>
        <DetailHeader backLabel="Công nợ" onBack={onBack} title="Không mở được sổ công nợ" />
        <Card>
          <ErrorState message={error} onRetry={() => void load()} />
        </Card>
      </DetailPage>
    );
  }
  if (!ledger) {
    return (
      <DetailPage>
        <Card>
          <LoadingState lines={6} label="Đang tải sổ công nợ" />
        </Card>
      </DetailPage>
    );
  }

  const remainingLimit = ledger.creditLimit === null ? null : ledger.creditLimit - ledger.balance;

  return (
    <DetailPage>
      <DetailHeader
        backLabel="Công nợ"
        onBack={onBack}
        code={ledger.customerCode}
        status={ledger.creditExceeded ? <StatusPill tone="danger">Vượt hạn mức</StatusPill> : <StatusPill tone="success">Trong hạn mức</StatusPill>}
        eyebrow={<span className={local.sub}>Sổ công nợ</span>}
        title={
          <button type="button" className={local.titleLink} title="Mở hồ sơ khách hàng" onClick={() => onOpenCustomer(ledger.customerId)}>
            {ledger.customerName}
          </button>
        }
        meta={
          <>
            <MetaItem icon={<ShieldCheck size={14} />} title="Hạn mức">
              Hạn mức {ledger.creditLimit === null ? 'không giới hạn' : formatMoney(ledger.creditLimit)}
            </MetaItem>
            <MetaItem icon={<CalendarClock size={14} />} title="Thời hạn thanh toán">
              {ledger.paymentTermDays === null ? 'Chưa đặt thời hạn thanh toán' : `Thanh toán trong ${ledger.paymentTermDays} ngày`}
            </MetaItem>
            <MetaItem icon={<UserRound size={14} />} title="Người phụ trách">
              <PersonById people={people} userId={ledger.ownerUserId} />
            </MetaItem>
          </>
        }
        actions={
          canWrite ? (
            <>
              <button type="button" className={styles.buttonGhost} onClick={() => setAdjusting(true)}>
                <SlidersHorizontal size={14} /> Điều chỉnh công nợ
              </button>
              <button type="button" className={styles.buttonPrimary} onClick={() => setReceiving(true)}>
                <Plus size={15} /> Ghi nhận thu tiền
              </button>
            </>
          ) : null
        }
      />

      <StatGrid aria-label="Tổng hợp công nợ của khách">
        <Stat label="Dư nợ" value={formatMoney(ledger.balance)} tone={ledger.creditExceeded ? 'danger' : 'info'} hint={ledger.balance < 0 ? 'Khách đang trả trước' : undefined} />
        <Stat
          label="Đến hạn và quá hạn"
          value={formatMoney(ledger.overdueAmount)}
          tone={ledger.overdueAmount > 0 ? 'warning' : 'neutral'}
          hint={ledger.overdueAmount > 0 ? 'Bấm để xem khoản nợ còn mở' : undefined}
          onClick={ledger.overdueAmount > 0 ? () => setTab('open') : undefined}
        />
        <Stat
          label="Hạn mức còn lại"
          value={remainingLimit === null ? 'Không giới hạn' : formatMoney(remainingLimit)}
          tone={remainingLimit !== null && remainingLimit < 0 ? 'danger' : 'neutral'}
        />
        {ledger.unappliedAmount ? <Stat label="Thu chưa phân bổ" value={formatMoney(ledger.unappliedAmount)} tone="success" hint="Tiền trả trước" /> : null}
      </StatGrid>

      <DetailLayout
        main={
          <>
            <TabBar<LedgerTab>
              aria-label="Sổ công nợ"
              value={tab}
              onChange={setTab}
              tabs={[
                { id: 'open', label: 'Khoản nợ còn mở', count: ledger.openItems.length },
                { id: 'receipts', label: 'Lần thu tiền' },
                { id: 'adjustments', label: 'Điều chỉnh' },
                { id: 'entries', label: 'Sổ chi tiết', count: ledger.entries.length },
              ]}
            />
            {tab === 'open' ? (
              <Card flush aria-label="Khoản nợ còn mở">
                <DataTable<ReceivableOpenItem>
                  tableId="crm.ledger.open-items"
                  aria-label="Bảng khoản nợ còn mở"
                  rowKey="entryId"
                  columns={openColumns}
                  rows={ledger.openItems}
                  clientSort
                  noun="khoản nợ"
                  empty={{ title: 'Không còn khoản nợ nào', description: 'Khách đã thanh toán đủ các khoản đã ghi nợ.' }}
                />
              </Card>
            ) : tab === 'receipts' ? (
              <CustomerReceipts customerId={customerId} version={version} onOpen={setOpenReceipt} />
            ) : tab === 'adjustments' ? (
              <AdjustmentsTable customerId={customerId} onChanged={refresh} key={`adjustments-${version}`} />
            ) : (
              <Card flush aria-label="Sổ công nợ chi tiết" title="Sổ công nợ (chỉ ghi thêm)" subtitle="Mỗi phát sinh, lần thu, điều chỉnh, bút đảo là một dòng; không sửa, không xoá.">
                <DataTable<ReceivableEntry>
                  tableId="crm.ledger.entries"
                  aria-label="Bảng sổ công nợ"
                  rowKey="id"
                  columns={entryColumns}
                  rows={entries.rows}
                  sort={entries.sort}
                  onSortChange={entries.setSort}
                  noun="dòng sổ"
                  empty={{ title: 'Chưa có phát sinh' }}
                  pagination={entries.pagination}
                />
              </Card>
            )}
          </>
        }
        aside={
          <>
            <Card title="Tuổi nợ">
              <Totals aria-label="Tuổi nợ">
                {AGING_BUCKETS.map((bucket) => (
                  <TotalRow key={bucket} label={AGING_BUCKET_LABELS[bucket]} tone={(bucket === 'D61_90' || bucket === 'D90_PLUS') && ledger.buckets[bucket] > 0 ? 'danger' : undefined}>
                    {formatMoney(ledger.buckets[bucket])}
                  </TotalRow>
                ))}
                <TotalRow label="Dư nợ" grand>
                  {formatMoney(ledger.balance)}
                </TotalRow>
              </Totals>
            </Card>
            <Card title="Điều khoản công nợ">
              <InfoList columns={1}>
                <InfoItem label="Hạn mức">{ledger.creditLimit === null ? 'Không giới hạn' : formatMoney(ledger.creditLimit)}</InfoItem>
                <InfoItem label="Thời hạn thanh toán">{ledger.paymentTermDays === null ? undefined : `${ledger.paymentTermDays} ngày`}</InfoItem>
                <InfoItem label="Người phụ trách">
                  <PersonById people={people} userId={ledger.ownerUserId} />
                </InfoItem>
              </InfoList>
            </Card>
          </>
        }
      />

      {receiving ? (
        <ReceiptDialog
          ledger={ledger}
          onClose={() => setReceiving(false)}
          onSaved={() => {
            setReceiving(false);
            setTab('receipts');
            refresh();
          }}
        />
      ) : null}
      {adjusting ? (
        <AdjustmentDialog
          ledger={ledger}
          onClose={() => setAdjusting(false)}
          onSaved={() => {
            setAdjusting(false);
            setTab('adjustments');
            refresh();
          }}
        />
      ) : null}
      {openReceipt ? <ReceiptDetailDialog receiptId={openReceipt} ledger={ledger} onClose={closeReceipt} onChanged={refresh} /> : null}
    </DetailPage>
  );
}

const EMPTY_ENTRIES: readonly ReceivableEntry[] = [];

function CustomerReceipts({ customerId, version, onOpen }: { customerId: string; version: number; onOpen: (id: string) => void }) {
  const { people } = useCrm();
  const [sort, setSort] = useState<SortState>();
  const [pageSize, setPageSize] = useState(CRM_LIST_PAGE_SIZE);
  const sortParam = toSortParam(sort);
  const list = usePagedList(`${customerId}|${version}|${sortParam ?? ''}|${pageSize}`, pageSize, (page) => listReceipts({ customerId, sort: sortParam, page, limit: pageSize }));
  const columns = useMemo(() => receiptColumns(people, false), [people]);
  return (
    <Card flush aria-label="Lần thu tiền của khách">
      <DataTable<ReceiptSummary>
        tableId="crm.ledger.receipts"
        aria-label="Bảng lần thu tiền của khách"
        rowKey="id"
        columns={columns}
        rows={list.items}
        loading={list.loading}
        error={list.error}
        onRetry={list.reload}
        sort={sort}
        onSortChange={setSort}
        onRowClick={(row) => onOpen(row.id)}
        noun="lần thu"
        empty={{ title: 'Chưa có lần thu nào', description: 'Bấm "Ghi nhận thu tiền" khi khách chuyển khoản hoặc nộp tiền mặt.' }}
        pagination={{ page: list.page, total: list.total, pageSize, onChange: list.goTo, onPageSizeChange: setPageSize }}
      />
    </Card>
  );
}

/** Bảng nhập phân bổ: mỗi khoản nợ còn mở một ô số tiền (gõ 1000000 hiện 1.000.000). */
function AllocationTable({
  items,
  allocations,
  onChange,
}: {
  items: readonly ReceivableOpenItem[];
  allocations: Readonly<Record<string, number>>;
  onChange: (next: Record<string, number>) => void;
}) {
  const columns: DataColumn<ReceivableOpenItem>[] = [
    {
      title: 'Khoản nợ',
      key: 'item',
      width: 240,
      sortValue: (row) => row.description ?? row.orderCode,
      render: (_: unknown, row) => <TextCell value={row.description ?? (row.orderCode ? `Đơn ${row.orderCode}` : 'Khoản nợ')} />,
    },
    { title: 'Hạn', dataIndex: 'dueDate', width: 110, render: (value: string | null, row) => <DateCell value={value} overdue={(row.daysOverdue ?? 0) > 0} /> },
    { title: 'Còn phân bổ được', dataIndex: 'allocatableAmount', width: 150, ...NUMERIC_COLUMN, render: (value: number) => <MoneyCell value={value} /> },
    {
      title: 'Phân bổ',
      key: 'allocate',
      width: 170,
      sortValue: (row) => allocations[row.entryId] || undefined,
      render: (_: unknown, row) => (
        <VnNumberInput
          className={`${local.cellInput} ${local.cellInputRight}`}
          style={{ textAlign: 'right' }}
          maxDecimals={0}
          placeholder="0"
          aria-label={`Phân bổ vào ${row.description ?? 'khoản nợ'}`}
          value={allocations[row.entryId] ? String(allocations[row.entryId]) : ''}
          onChange={(value) => onChange({ ...allocations, [row.entryId]: canonicalNumber(value) ?? 0 })}
        />
      ),
    },
  ];
  return (
    <div className={local.formTable}>
      <DataTable<ReceivableOpenItem>
        tableId="crm.ledger.allocation"
        aria-label="Phân bổ vào khoản nợ"
        rowKey="entryId"
        columns={columns}
        rows={items.filter((item) => item.allocatableAmount > 0 || allocations[item.entryId])}
        clientSort
        scrollY={300}
        noun="khoản nợ"
        empty={{ title: 'Không còn khoản nợ nào để phân bổ', description: 'Số thu ghi nhận là tiền trả trước.' }}
      />
    </div>
  );
}

function AllocationSummary({ value, allocated, onAuto }: { value: number; allocated: number; onAuto: () => void }) {
  return (
    <div className={local.allocationBar}>
      <button type="button" className={styles.buttonGhost} disabled={!value} onClick={onAuto}>
        Phân bổ theo hạn sớm trước
      </button>
      <span className={local.amountHint}>
        Đã phân bổ <strong>{formatMoney(allocated)}</strong> / {formatMoney(value)}
        {value > allocated ? ` · chưa phân bổ ${formatMoney(value - allocated)} (trả trước)` : ''}
      </span>
    </div>
  );
}

function ReceiptDialog({ ledger, onClose, onSaved }: { ledger: Ledger; onClose: () => void; onSaved: () => void }) {
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<ReceiptMethod>('BANK_TRANSFER');
  // Ngày thu điền sẵn hôm nay; sửa lại nếu thu ngày khác.
  const [initialDate] = useState(todayLocalIso);
  const [receiptDate, setReceiptDate] = useState(initialDate);
  const [note, setNote] = useState('');
  const [allocations, setAllocations] = useState<Record<string, number>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const value = canonicalNumber(amount) ?? 0;
  const allocated = Object.values(allocations).reduce((sum, item) => sum + (item || 0), 0);
  const dirty = Boolean(amount || receiptDate !== initialDate || note.trim() || method !== 'BANK_TRANSFER' || Object.values(allocations).some(Boolean));

  async function save() {
    const problem = allocationError(value, allocations, ledger.openItems);
    if (problem) return setError(problem);
    setSaving(true);
    setError(undefined);
    try {
      const created = await createReceipt({
        customerId: ledger.customerId,
        amount: value,
        method,
        receiptDate: receiptDate || null,
        note: note.trim() || null,
        allocations: allocationRequests(allocations),
      });
      toast.success(
        created.status === 'VOUCHER_DRAFT'
          ? `Đã ghi nhận lần thu ${created.code}; Tài chính đã có phiếu thu nháp ${created.financeVoucherCode ?? ''}, chờ kế toán ghi sổ.`
          : `Đã ghi nhận lần thu ${created.code}; đang chờ Tài chính tạo phiếu thu.`,
      );
      onSaved();
    } catch (cause) {
      setError(errorMessage(cause, 'Không ghi nhận được lần thu.'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <CrmDialog
      open
      drawer
      wide
      title="Ghi nhận thu tiền"
      subtitle={`${ledger.customerCode} - ${ledger.customerName} · có hiệu lực khi Tài chính ghi sổ`}
      submitLabel="Ghi nhận"
      submitting={saving}
      dirty={dirty}
      error={error}
      footerStart="Các trường có * là bắt buộc"
      onClose={onClose}
      onSubmit={() => void save()}
    >
      <FormSection title="Lần thu" hint={`Dư nợ hiện tại ${formatMoney(ledger.balance)}, đến hạn và quá hạn ${formatMoney(ledger.overdueAmount)}.`}>
        <Field label="Số tiền thu (VND)" required>
          <VnNumberInput className={styles.input} maxDecimals={0} placeholder="0" value={amount} onChange={setAmount} />
        </Field>
        <Field label="Hình thức">
          <SearchableSelect options={labelOptions(RECEIPT_METHOD_LABELS)} value={method} onChange={(next) => setMethod((next || 'BANK_TRANSFER') as ReceiptMethod)} />
        </Field>
        <Field label="Ngày thu" hint="Bỏ trống: hôm nay">
          <DatePickerInput value={receiptDate || undefined} onChange={setReceiptDate} height={38} aria-label="Ngày thu" />
        </Field>
        <Field label="Ghi chú" wide>
          <textarea className={styles.textarea} rows={2} maxLength={2000} value={note} onChange={(event) => setNote(event.target.value)} />
        </Field>
      </FormSection>
      <FormSection title="Phân bổ vào khoản nợ" hint="Số không phân bổ hết được ghi là tiền trả trước của khách." columns={1}>
        <AllocationSummary value={value} allocated={allocated} onAuto={() => setAllocations(autoAllocate(ledger.openItems, value))} />
        <AllocationTable items={ledger.openItems} allocations={allocations} onChange={setAllocations} />
      </FormSection>
    </CrmDialog>
  );
}

function ReceiptDetailDialog({
  receiptId,
  ledger,
  onClose,
  onChanged,
}: {
  receiptId: string;
  ledger: Ledger;
  onClose: () => void;
  onChanged: () => void;
}) {
  const { capabilities, people, canViewFinanceVouchers } = useCrm();
  const [receipt, setReceipt] = useState<ReceiptDetail>();
  const [mode, setMode] = useState<'view' | 'resend' | 'cancel'>('view');
  const [voucherOpen, setVoucherOpen] = useState(false);
  const [amount, setAmount] = useState('');
  const [allocations, setAllocations] = useState<Record<string, number>>({});
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    getReceipt(receiptId)
      .then((next) => {
        setReceipt(next);
        setAmount(toCanonical(next.amount));
        setAllocations(Object.fromEntries(next.allocations.map((line) => [line.entryId, line.amount])));
      })
      .catch((cause) => setError(errorMessage(cause, 'Không tải được lần thu.')));
  }, [receiptId]);

  if (!receipt) {
    return (
      <CrmDialog open hideCancel title="Lần thu" submitLabel="Đóng" error={error} onClose={onClose} onSubmit={onClose}>
        {error ? null : <LoadingState lines={4} label="Đang tải lần thu" />}
      </CrmDialog>
    );
  }
  const actions = receiptActions(receipt, capabilities);
  // Khoản nợ khi sửa: phần đang giữ của chính lần thu này được cộng lại vào số phân bổ được.
  const editable = ledger.openItems.map((item) => {
    const own = receipt.allocations.find((line) => line.entryId === item.entryId)?.amount ?? 0;
    return { ...item, allocatableAmount: item.allocatableAmount + own };
  });
  const value = canonicalNumber(amount) ?? 0;
  const allocated = Object.values(allocations).reduce((sum, item) => sum + (item || 0), 0);
  const original = Object.fromEntries(receipt.allocations.map((line) => [line.entryId, line.amount]));
  const dirty =
    mode === 'resend'
      ? amount !== toCanonical(receipt.amount) || JSON.stringify(allocations) !== JSON.stringify(original)
      : mode === 'cancel'
        ? Boolean(reason.trim())
        : false;

  async function submit() {
    if (!receipt) return;
    if (mode === 'view') return onClose();
    setSaving(true);
    setError(undefined);
    try {
      if (mode === 'resend') {
        const problem = allocationError(value, allocations, editable);
        if (problem) {
          setError(problem);
          return;
        }
        await resendReceipt(receipt.id, { revision: receipt.revision, amount: value, allocations: allocationRequests(allocations) });
        toast.success(`Đã gửi lại lần thu ${receipt.code} sang Tài chính.`);
      } else {
        if (!reason.trim()) {
          setError('Vui lòng ghi lý do huỷ.');
          return;
        }
        await cancelReceipt(receipt.id, { revision: receipt.revision, reason: reason.trim() });
        toast.success(`Đã huỷ lần thu ${receipt.code}.`);
      }
      onChanged();
      onClose();
    } catch (cause) {
      setError(errorMessage(cause, 'Không thực hiện được thao tác.'));
    } finally {
      setSaving(false);
    }
  }

  const allocationColumns: DataColumn<ReceiptDetail['allocations'][number]>[] = [
    {
      title: 'Khoản nợ',
      key: 'item',
      width: 240,
      sortValue: (row) => row.entryDescription ?? row.orderCode,
      render: (_: unknown, row) => <TextCell value={row.entryDescription ?? row.orderCode} />,
    },
    { title: 'Hạn', dataIndex: 'dueDate', width: 110, render: (value: string | null) => <DateCell value={value} /> },
    { title: 'Phân bổ', dataIndex: 'amount', width: 140, ...NUMERIC_COLUMN, render: (value: number) => <MoneyCell value={value} /> },
    {
      title: 'Hiệu lực',
      dataIndex: 'effective',
      width: 130,
      render: (value: boolean) => <StatusPill tone={value ? 'success' : 'neutral'}>{value ? 'Đã ghi sổ' : 'Chờ ghi sổ'}</StatusPill>,
    },
  ];

  const financeSteps = receiptFinanceSteps(receipt);
  const info = (
    <>
      <Steps steps={receiptSteps(receipt)} aria-label="Các bước lần thu" />
      <InfoList columns={2}>
        <InfoItem label="Số tiền">{formatMoney(receipt.amount)}</InfoItem>
        <InfoItem label="Đã phân bổ">{formatMoney(receipt.allocatedAmount)}</InfoItem>
        <InfoItem label="Hình thức">{RECEIPT_METHOD_LABELS[receipt.method]}</InfoItem>
        <InfoItem label="Ngày thu">{formatDisplayDate(receipt.receiptDate)}</InfoItem>
        <InfoItem label="Người thu">
          <PersonById people={people} userId={receipt.createdBy} />
        </InfoItem>
        {/* Mã phiếu là chữ, tiến độ xem ngay ở đây; ai xem được phiếu Tài chính thì có thêm nút xem nhanh phiếu. */}
        <InfoItem label="Phiếu Tài chính">
          {receipt.financeVoucherCode || receipt.financeVoucherId ? (
            <span className={local.inline}>
              {receipt.financeVoucherCode ? <span className={styles.mono}>{receipt.financeVoucherCode}</span> : null}
              {canViewFinanceVouchers && receipt.financeVoucherId ? (
                <button type="button" className={styles.linkButton} onClick={() => setVoucherOpen(true)}>
                  Xem phiếu thu
                </button>
              ) : null}
            </span>
          ) : undefined}
        </InfoItem>
        {financeSteps.map((step) => (
          <InfoItem key={step.action} label={`Kế toán ${step.label.toLocaleLowerCase('vi-VN')}`} wide={Boolean(step.reason)}>
            <span className={local.stack}>
              <PersonById people={people} userId={step.actorId} fallbackName={step.actorName} emptyText="Tài chính" sub={formatDisplayDate(step.at, true)} />
              {step.reason && !(step.action === 'return' && step.reason === receipt.returnReason) ? <span>Lý do: {step.reason}</span> : null}
            </span>
          </InfoItem>
        ))}
        {receipt.returnReason ? (
          <InfoItem label="Lý do trả lại" wide>
            <span className={local.danger}>{receipt.returnReason}</span>
          </InfoItem>
        ) : null}
        {receipt.voucherError ? (
          <InfoItem label="Tài chính từ chối" wide>
            <span className={local.danger}>{receipt.voucherError}</span>
          </InfoItem>
        ) : null}
        {receipt.note ? (
          <InfoItem label="Ghi chú" wide>
            {receipt.note}
          </InfoItem>
        ) : null}
      </InfoList>
      {voucherOpen && receipt.financeVoucherId ? (
        <FinanceVoucherDialog voucherId={receipt.financeVoucherId} voucherCode={receipt.financeVoucherCode} onClose={() => setVoucherOpen(false)} />
      ) : null}
    </>
  );

  if (mode === 'view') {
    return (
      <CrmDialog
        open
        hideCancel
        wide
        title={`Lần thu ${receipt.code}`}
        subtitle={`${RECEIPT_STATUS_LABELS[receipt.status]}${receipt.financeVoucherCode ? ` · phiếu ${receipt.financeVoucherCode}` : ''}`}
        submitLabel="Đóng"
        error={error}
        footerStart={
          actions.length ? (
            <span className={local.inline}>
              {actions.includes('cancel') ? (
                <button type="button" className={styles.buttonDangerGhost} onClick={() => setMode('cancel')}>
                  Huỷ lần thu
                </button>
              ) : null}
              {actions.includes('resend') ? (
                <button type="button" className={styles.buttonPrimary} onClick={() => setMode('resend')}>
                  Sửa và gửi lại
                </button>
              ) : null}
            </span>
          ) : undefined
        }
        onClose={onClose}
        onSubmit={onClose}
      >
        {info}
        <FormSection title="Phân bổ" columns={1}>
          <div className={local.formTable}>
            <DataTable<ReceiptDetail['allocations'][number]>
              tableId="crm.ledger.receipt-allocations"
              aria-label="Phân bổ của lần thu"
              rowKey="id"
              columns={allocationColumns}
              rows={receipt.allocations}
              clientSort
              noun="khoản"
              empty={{ title: 'Lần thu không phân bổ vào khoản nào', description: 'Số thu ghi là tiền trả trước.' }}
            />
          </div>
        </FormSection>
        {receipt.history.length ? (
          <FormSection title="Lịch sử" columns={1}>
            <FlowList
              aria-label="Lịch sử lần thu"
              entries={historyFlow(receipt.history, {
                actionLabels: RECEIVABLE_ACTION_LABELS,
                statusLabels: RECEIPT_STATUS_LABELS,
                personName: (userId) => personName(people, userId),
                formatAt: (at) => formatDisplayDate(at, true),
              })}
            />
          </FormSection>
        ) : null}
      </CrmDialog>
    );
  }

  return (
    <CrmDialog
      open
      wide
      drawer={mode === 'resend'}
      title={mode === 'resend' ? `Sửa và gửi lại lần thu ${receipt.code}` : `Huỷ lần thu ${receipt.code}`}
      subtitle={`${RECEIPT_STATUS_LABELS[receipt.status]}${receipt.financeVoucherCode ? ` · phiếu ${receipt.financeVoucherCode}` : ''}`}
      submitLabel={mode === 'resend' ? 'Gửi lại Tài chính' : 'Huỷ lần thu'}
      cancelLabel="Quay lại"
      danger={mode === 'cancel'}
      submitting={saving}
      dirty={dirty}
      error={error}
      onClose={() => {
        setError(undefined);
        setMode('view');
      }}
      onSubmit={() => void submit()}
    >
      {info}
      {mode === 'resend' ? (
        <FormSection title="Số tiền và phân bổ" columns={1}>
          <Field label="Số tiền thu (VND)" required>
            <VnNumberInput className={styles.input} maxDecimals={0} value={amount} onChange={setAmount} />
          </Field>
          <AllocationSummary value={value} allocated={allocated} onAuto={() => setAllocations(autoAllocate(editable, value))} />
          <AllocationTable items={editable} allocations={allocations} onChange={setAllocations} />
        </FormSection>
      ) : (
        <Field label="Lý do huỷ" required wide>
          <textarea className={styles.textarea} rows={3} maxLength={2000} value={reason} onChange={(event) => setReason(event.target.value)} />
        </Field>
      )}
    </CrmDialog>
  );
}

function AdjustmentDialog({ ledger, onClose, onSaved }: { ledger: Ledger; onClose: () => void; onSaved: () => void }) {
  const [direction, setDirection] = useState<AdjustmentDirection>('DECREASE');
  const [entryId, setEntryId] = useState('');
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const [fieldErrors, setFieldErrors] = useState<{ amount?: string; reason?: string }>({});
  const dirty = Boolean(amount || reason.trim() || entryId || direction !== 'DECREASE');

  async function save() {
    const value = canonicalNumber(amount) ?? 0;
    const errors = {
      amount: value > 0 ? undefined : 'Số tiền điều chỉnh phải lớn hơn 0.',
      reason: reason.trim() ? undefined : 'Vui lòng ghi lý do điều chỉnh.',
    };
    setFieldErrors(errors);
    if (errors.amount || errors.reason) return;
    setSaving(true);
    setError(undefined);
    try {
      const item = ledger.openItems.find((candidate) => candidate.entryId === entryId);
      const created = await createAdjustment({
        customerId: ledger.customerId,
        direction,
        amount: value,
        reason: reason.trim(),
        entryId: direction === 'DECREASE' && entryId ? entryId : null,
        orderId: item?.orderId ?? null,
      });
      toast.success(`Đã lập điều chỉnh ${created.code}; chờ quản lý duyệt.`);
      onSaved();
    } catch (cause) {
      setError(errorMessage(cause, 'Không lập được điều chỉnh.'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <CrmDialog
      open
      title="Điều chỉnh công nợ"
      subtitle="Cần người khác người lập duyệt rồi mới vào sổ."
      submitLabel="Lập điều chỉnh"
      submitting={saving}
      dirty={dirty}
      error={error}
      onClose={onClose}
      onSubmit={() => void save()}
    >
      <FormSection>
        <Field label="Loại điều chỉnh" required>
          <SearchableSelect options={labelOptions(ADJUSTMENT_DIRECTION_LABELS)} value={direction} onChange={(next) => setDirection((next || 'DECREASE') as AdjustmentDirection)} />
        </Field>
        <Field label="Số tiền (VND)" required error={fieldErrors.amount}>
          <VnNumberInput
            className={styles.input}
            maxDecimals={0}
            placeholder="0"
            value={amount}
            onChange={(next) => {
              setAmount(next);
              setFieldErrors((current) => ({ ...current, amount: undefined }));
            }}
          />
        </Field>
        {direction === 'DECREASE' ? (
          <Field label="Khoản nợ" hint="Bỏ trống: trừ vào các khoản theo hạn sớm trước" wide>
            <SearchableSelect
              options={ledger.openItems
                .filter((item) => item.openAmount > 0)
                .map((item) => ({
                  value: item.entryId,
                  label: item.description ?? (item.orderCode ? `Đơn ${item.orderCode}` : 'Khoản nợ'),
                  badge: formatMoney(item.openAmount),
                  description: item.dueDate ? `Hạn ${formatDisplayDate(item.dueDate)}` : undefined,
                }))}
              value={entryId}
              placeholder="Mọi khoản còn nợ"
              clearable
              onChange={setEntryId}
            />
          </Field>
        ) : null}
        <Field label="Lý do" required wide error={fieldErrors.reason}>
          <textarea
            className={styles.textarea}
            rows={3}
            maxLength={2000}
            value={reason}
            onChange={(event) => {
              setReason(event.target.value);
              setFieldErrors((current) => ({ ...current, reason: undefined }));
            }}
          />
        </Field>
      </FormSection>
    </CrmDialog>
  );
}
