'use client';

import {
  CONTRACT_STATUS_LABELS,
  CONTRACT_TYPE_LABELS,
  DEFAULT_VAT_RATE,
  MATERIAL_MISSING_LABEL,
  PAYMENT_TERM_CONDITION_LABELS,
  PAYMENT_TERM_STATUS_LABELS,
  RESERVATION_STATUS_LABELS,
  SALES_ORDER_STATUS_LABELS,
  type ContractDetail as ContractDetailData,
  type ContractLine,
  type ContractOrderRef,
  type PaymentTerm,
  type PaymentTermCondition,
  type SalesOrderStatus,
  type SavePaymentTermRequest,
} from '@enterprise-platform/contracts-crm';
import { Popconfirm, SearchableSelect, VnNumberInput, toast } from '@enterprise-platform/shared-ui';
import { DatePickerInput } from '@enterprise-platform/shared-ui/date-picker';
import { Banknote, Building2, CalendarRange, CheckCircle2, FileCheck2, FileText, FolderPlus, Info, Pencil, Plus, Trash2, XCircle } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { CrmDialog, Field, ReadOnlyPill, StatusPill } from '../components/crm-ui';
import { todayLocalIso } from '../components/dates';
import { MaterialPickerDialog } from '../components/material-picker';
import { linePageSize } from '../components/pagination.model';
import { contractAction, errorMessage, getContract, savePaymentTerms, submitObjectApproval, triggerPaymentTerm, updateContract, withdrawObjectApproval, type ContractAction } from '../crm-api';
import { approvalBlocksConfirm, ObjectApprovalCard } from '../approval-flows/object-approval-card';
import { CrmReadOnlyScope, labelOptions, readOnlyCapabilities, useCrm } from '../crm-context';
import { DocumentsPanel } from '../documents';
import {
  CONTRACT_STATUS_TONE,
  FULFILLMENT_ACTION_LABELS,
  ORDER_STATUS_TONE,
  canTriggerPaymentTerm,
  contractActions,
  contractMaterialMissingNotice,
  formatDay,
  formatQuantity,
  paymentTermTotals,
  paymentTermTriggerLabels,
} from '../fulfillment.model';
import { formatPercent, parseInputNumber } from '../pricing/pricing.model';
import { formatMoney } from '../sales.model';
import styles from '../sales.module.scss';
import {
  ActionMenu,
  Callout,
  Card,
  ConfirmDecision,
  PrimaryCell,
  DataTable,
  DateCell,
  DetailHeader,
  DetailLayout,
  DetailPage,
  ErrorState,
  IconAction,
  InfoItem,
  InfoList,
  LoadingState,
  MetaItem,
  MoneyCell,
  NUMERIC_COLUMN,
  PersonById,
  TabBar,
  TextCell,
  actionsColumn,
  formatDisplayDate,
  type DataColumn,
  type MenuAction,
} from '../ui';
import { contractSteps, daysUntil } from '../orders/fulfillment-steps';
import { HistoryCard, MaterialCell, ReasonDialog, StepsCard, TotalRow, Totals } from '../orders/fulfillment-ui';
import local from '../orders/fulfillment.module.scss';
import { ContractFormDialog } from './contracts-page';
import { projectFromContractHref, useContractPlacements, useProjectFromContractCapability } from './related-projects';
import { RelatedProjectsPanel } from './related-projects-panel';
import { ContractLineDialog } from './contract-line-dialog';
import { ContractProcessStepsCard, pendingGateSteps } from './contract-process-steps';
import { PAYMENT_BY_ISSUE_TEXT, canOfferProjectFromContract, contractLineTotals, contractLineVatOf, contractValidityText, contractValueSummary, linkedProjectCount, paymentTermsText, sourceQuoteLabel } from './contract.model';

/** Dòng hợp đồng gửi lại khi thay dòng: mặt hàng, số lượng (nếu có), giá khung, VAT. Hợp đồng không có kho. */
const contractLineRequest = (line: ContractLine) => ({
  materialId: line.materialId,
  quantity: line.quantity,
  unit: line.unit,
  unitPrice: line.unitPrice,
  vatRate: line.vatRate,
  discountPercent: line.discountPercent,
  note: line.note,
});

type LineRequest = ReturnType<typeof contractLineRequest>;

/** Đổi dòng làm giá trị hợp đồng nhập tay khác tổng dòng: chờ người dùng chọn giữ hay cập nhật. */
interface ValueChoice {
  readonly kept: number;
  readonly computed: number;
  readonly choose: (choice: 'keep' | 'update' | 'cancel') => void;
}

/** Số chuẩn của ô nhập số (`VnNumberInput`); rỗng hoặc sai trả `undefined`. */
const inputNumber = (value: string): number | undefined => parseInputNumber(value);

const ACTION_DONE: Readonly<Record<ContractAction, string>> = {
  confirm: 'Đã xác nhận hợp đồng.',
  cancel: 'Đã huỷ hợp đồng.',
  complete: 'Đã chuyển hợp đồng sang Hoàn thành.',
  liquidate: 'Đã thanh lý hợp đồng.',
};

/** Dòng lưới đợt thanh toán đang sửa (giá trị số ở dạng chuẩn của ô nhập số). */
interface TermDraft {
  readonly key: string;
  name: string;
  mode: 'percent' | 'amount';
  value: string;
  condition: PaymentTermCondition;
  dueDate: string;
  dueDays: string;
  note: string;
}

const termDraft = (term: PaymentTerm): TermDraft => ({
  key: term.id,
  name: term.name,
  mode: term.percent === null ? 'amount' : 'percent',
  value: String(term.percent ?? term.amount),
  condition: term.condition,
  dueDate: term.dueDate ?? '',
  dueDays: term.dueDays === null ? '' : String(term.dueDays),
  note: term.note ?? '',
});

const MODE_OPTIONS = [
  { value: 'percent', label: 'Phần trăm' },
  { value: 'amount', label: 'Số tiền' },
];

type ContractTab = 'lines' | 'terms' | 'orders' | 'related' | 'documents';

const TAB_LABELS: Readonly<Record<ContractTab, string>> = {
  lines: 'Mặt hàng & giá khung',
  terms: 'Đợt thanh toán',
  orders: 'Đơn bán',
  related: 'Liên quan',
  documents: 'Tài liệu',
};

/**
 * Chi tiết hợp đồng (T4-15). Đầu trang: mã, trạng thái, loại, tên, một dòng khách, hiệu lực, giá trị, báo giá gốc; một
 * nút cho bước kế tiếp. Dưới thanh bước: thẻ "Thông tin hợp đồng" (mọi trường của hợp đồng) rồi các tab mặt hàng và giá
 * khung, đợt thanh toán (tổng phải bằng 100% giá trị), đơn bán, tài liệu. Cột phải: tóm tắt giá trị (đã lên đơn, còn
 * lại, thanh toán) và lịch sử. Hợp đồng là giấy tờ: không có kho, không giữ hàng; hợp đồng lập từ báo giá giữ đúng mặt
 * hàng của báo giá (chỉ xem).
 */
export function ContractDetail({
  contractId,
  onBack,
  onOpenCustomer,
  onOpenOrder,
  onOpenQuote,
}: {
  contractId: string;
  onBack: () => void;
  onOpenCustomer: (id: string) => void;
  onOpenOrder: (id: string) => void;
  onOpenQuote: (id: string) => void;
}) {
  const { people, capabilities: roleCapabilities } = useCrm();
  const [detail, setDetail] = useState<ContractDetailData>();
  // Hợp đồng chỉ thấy nhờ phạm vi xem theo nhánh: mọi quyền ghi tắt (máy chủ vẫn chặn 403).
  const capabilities = detail?.readOnly ? readOnlyCapabilities(roleCapabilities) : roleCapabilities;
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<ContractTab>('lines');
  const { placements, reload: reloadPlacements } = useContractPlacements(contractId);
  // Chỉ hỏi Không gian làm việc khi hợp đồng có thể tạo dự án (đang Hiệu lực, không chỉ xem).
  const workspaceCanPropose = useProjectFromContractCapability(detail?.status === 'ACTIVE' && detail.readOnly !== true);
  const [editing, setEditing] = useState(false);
  const [picking, setPicking] = useState(false);
  /** Dòng mất vật tư đang chọn vật tư thay thế. */
  const [replacing, setReplacing] = useState<ContractLine>();
  /** Dòng đang sửa số lượng, giá, chiết khấu. */
  const [editingLine, setEditingLine] = useState<ContractLine>();
  const [valueChoice, setValueChoice] = useState<ValueChoice>();
  /** Việc sửa đang chờ người dùng đồng ý bỏ lần duyệt đã xong; đồng ý một lần thì không hỏi lại cho lần duyệt đó. */
  const [voidApprovalFor, setVoidApprovalFor] = useState<{ readonly run: () => void }>();
  const [acceptedVoid, setAcceptedVoid] = useState<string>();
  const [reasonFor, setReasonFor] = useState<Exclude<ContractAction, 'confirm'>>();
  /** Hộp xác nhận hợp đồng đang mở: giá trị là ngày ký đang chọn. */
  const [confirmDate, setConfirmDate] = useState<string>();
  const [signer, setSigner] = useState({ name: '', title: '', authorization: '' });
  const [signerError, setSignerError] = useState<string>();
  const [terms, setTerms] = useState<TermDraft[]>([]);
  const [triggering, setTriggering] = useState<PaymentTerm>();
  const [triggerDate, setTriggerDate] = useState('');
  const [fileCount, setFileCount] = useState<number>();

  const load = useCallback(
    () =>
      getContract(contractId)
        .then((next) => {
          setDetail(next);
          setTerms(next.paymentTerms.map(termDraft));
          setError(undefined);
        })
        .catch((cause) => setError(errorMessage(cause, 'Không tải được hợp đồng.'))),
    [contractId],
  );

  useEffect(() => {
    void load();
  }, [load]);

  // Số tài liệu đổi (vừa tải lên, xoá) thì điều kiện của bước chuẩn bị đổi: tải lại hợp đồng, giữ đợt thanh toán đang sửa.
  const seenFileCount = useRef<number>(undefined);
  const hasProcessSteps = Boolean(detail?.processSteps?.length);
  useEffect(() => {
    const before = seenFileCount.current;
    seenFileCount.current = fileCount;
    if (!hasProcessSteps || before === undefined || before === fileCount) return;
    getContract(contractId)
      .then(setDetail)
      .catch(() => undefined);
  }, [fileCount, hasProcessSteps, contractId]);

  async function run(work: () => Promise<ContractDetailData>, success?: string): Promise<boolean> {
    setBusy(true);
    try {
      const next = await work();
      setDetail(next);
      setTerms(next.paymentTerms.map(termDraft));
      if (success) toast.success(success);
      return true;
    } catch (cause) {
      toast.error(errorMessage(cause, 'Không thực hiện được thao tác.'));
      return false;
    } finally {
      setBusy(false);
    }
  }

  /** Trình duyệt, thu hồi: ném lỗi để hộp xác nhận giữ mở và hiện câu lỗi của máy chủ. */
  async function decideApproval(send: typeof submitObjectApproval | typeof withdrawObjectApproval, success: string) {
    const next = (await send('CONTRACT', contractId)) as ContractDetailData;
    setDetail(next);
    setTerms(next.paymentTerms.map(termDraft));
    toast.success(success);
  }

  if (error && !detail) {
    return (
      <DetailPage>
        <DetailHeader backLabel="Hợp đồng" onBack={onBack} title="Không mở được hợp đồng" />
        <Card>
          <ErrorState message={error} onRetry={() => void load()} />
        </Card>
      </DetailPage>
    );
  }
  if (!detail) {
    return (
      <DetailPage>
        <Card>
          <LoadingState lines={6} label="Đang tải hợp đồng" />
        </Card>
      </DetailPage>
    );
  }

  const current = detail;
  const actions = contractActions(current, capabilities);
  const editable = actions.includes('edit');
  // Hợp đồng lập từ báo giá: mặt hàng theo đúng báo giá đã chốt (máy chủ cũng chặn sửa dòng).
  const fromQuote = Boolean(current.quoteId);
  const linesEditable = editable && !fromQuote;
  const quoteLabel = sourceQuoteLabel(current);
  const openQuote = () => current.quoteId && onOpenQuote(current.quoteId);
  const act = (action: ContractAction, reason?: string) =>
    run(() => contractAction(current.id, action, { revision: current.revision, reason }), ACTION_DONE[action]);

  /** Hợp đồng đã duyệt mà chưa xác nhận: hỏi trước khi sửa vì lần duyệt sẽ hết hiệu lực. */
  const approvalKey = current.approval?.status === 'APPROVED' ? `${current.approval.instanceId}|${current.approval.decidedAt}` : undefined;
  function beforeEdit(run: () => void) {
    if (!approvalKey || approvalKey === acceptedVoid) run();
    else setVoidApprovalFor({ run });
  }

  /**
   * Lưu lại toàn bộ dòng. Giá trị hợp đồng đang bằng tổng dòng thì để máy chủ tính lại; đang là số nhập tay thì hỏi giữ
   * hay cập nhật. Trả `false` khi người dùng huỷ hoặc lưu lỗi.
   */
  async function saveLines(lines: readonly LineRequest[], success: string): Promise<boolean> {
    const computed = contractLineTotals(lines).total;
    let value: number | undefined;
    if (current.value !== contractLineTotals(current.lines).total) {
      value = current.value;
      if (computed !== current.value) {
        const choice = await new Promise<'keep' | 'update' | 'cancel'>((choose) => setValueChoice({ kept: current.value, computed, choose }));
        setValueChoice(undefined);
        if (choice === 'cancel') return false;
        if (choice === 'update') value = undefined;
      }
    }
    return run(() => updateContract(current.id, { revision: current.revision, lines, ...(value === undefined ? {} : { value }) }), success);
  }

  const parsedTerms = new Map(
    terms.map((term) => {
      const number = inputNumber(term.value);
      return [term.key, term.mode === 'percent' ? { percent: number ?? null, amount: null } : { percent: null, amount: number ?? null }] as const;
    }),
  );
  const totals = paymentTermTotals([...parsedTerms.values()], current.value);
  const termsDirty = JSON.stringify(terms) !== JSON.stringify(current.paymentTerms.map(termDraft));
  const termAmount = (key: string): number | null => {
    const parsed = parsedTerms.get(key);
    if (!parsed) return null;
    return parsed.percent !== null ? Math.round((current.value * parsed.percent) / 100) : parsed.amount;
  };
  const savedTerm = (key: string) => current.paymentTerms.find((term) => term.id === key);
  const summary = contractValueSummary(current);
  const lineTotals = contractLineTotals(current.lines);
  const missingNotice = contractMaterialMissingNotice(current, linesEditable, capabilities.isTenantAdmin || capabilities.canWriteContract);

  function updateTerm(key: string, patch: Partial<TermDraft>) {
    setTerms((rows) => rows.map((term) => (term.key === key ? { ...term, ...patch } : term)));
  }

  function addTerm() {
    setTerms((rows) => [
      ...rows,
      { key: `new-${Date.now()}`, name: `Đợt ${rows.length + 1}`, mode: 'percent', value: '', condition: 'SIGN', dueDate: '', dueDays: '', note: '' },
    ]);
    setTab('terms');
  }

  function saveTerms() {
    const body: SavePaymentTermRequest[] = terms.map((term, index) => ({
      name: term.name.trim() || `Đợt ${index + 1}`,
      percent: term.mode === 'percent' ? (inputNumber(term.value) ?? Number.NaN) : null,
      amount: term.mode === 'amount' ? (inputNumber(term.value) ?? Number.NaN) : null,
      condition: term.condition,
      dueDate: term.dueDate || null,
      dueDays: term.dueDays.trim() ? (inputNumber(term.dueDays) ?? Number.NaN) : null,
      note: term.note.trim() || null,
    }));
    return run(() => savePaymentTerms(current.id, { revision: current.revision, terms: body }), 'Đã lưu đợt thanh toán.');
  }

  const lineColumns: DataColumn<ContractLine>[] = [
    { title: '#', dataIndex: 'lineNo', width: 56, ...NUMERIC_COLUMN },
    {
      title: 'Mặt hàng',
      key: 'material',
      width: 320,
      sortValue: (row) => row.materialName,
      render: (_: unknown, row) => (
        <MaterialCell
          code={row.materialCode}
          name={row.materialName}
          kind={row.materialKind}
          missing={row.materialMissing === true}
          recreated={row.materialCodeInKho === true}
          onReplace={linesEditable ? () => beforeEdit(() => setReplacing(row)) : undefined}
          replaceDisabled={busy}
        />
      ),
    },
    {
      title: 'Số lượng',
      dataIndex: 'quantity',
      width: 130,
      ...NUMERIC_COLUMN,
      render: (_: unknown, row) => (row.quantity === null ? <TextCell value={null} /> : `${formatQuantity(row.quantity)} ${row.unit}`),
    },
    { title: 'Chiết khấu', dataIndex: 'discountPercent', width: 110, ...NUMERIC_COLUMN, render: (value: number) => formatPercent(value) },
    { title: 'Giá khung', dataIndex: 'unitPrice', width: 150, ...NUMERIC_COLUMN, render: (value: number) => <MoneyCell value={value} /> },
    { title: 'VAT', dataIndex: 'vatRate', width: 80, ...NUMERIC_COLUMN, render: (value: number) => formatPercent(value) },
    { title: 'Thành tiền', dataIndex: 'lineAmount', width: 160, ...NUMERIC_COLUMN, render: (value: number | null) => <MoneyCell value={value} /> },
    {
      title: 'Tiền thuế',
      key: 'vatAmount',
      width: 140,
      ...NUMERIC_COLUMN,
      sortValue: (row) => contractLineVatOf(row),
      render: (_: unknown, row) => <MoneyCell value={contractLineVatOf(row)} />,
    },
    ...(linesEditable
      ? [
          actionsColumn<ContractLine>(
            (row) => (
              <>
                <IconAction label="Sửa dòng" icon={<Pencil size={15} />} disabled={busy} onClick={() => beforeEdit(() => setEditingLine(row))} />
                <IconAction
                  label="Bỏ dòng"
                  icon={<Trash2 size={15} />}
                  danger
                  disabled={busy}
                  confirm={{
                    title: 'Bỏ dòng này?',
                    description: `${row.materialName} (${row.materialCode}) sẽ bị bỏ khỏi hợp đồng.`,
                    okText: 'Bỏ dòng',
                    // Không chờ lưu xong: hộp hỏi giá trị hợp đồng (nếu có) mở sau khi hộp này đóng.
                    onConfirm: () =>
                      beforeEdit(() => void saveLines(current.lines.filter((line) => line.id !== row.id).map(contractLineRequest), 'Đã bỏ dòng.')),
                  }}
                />
              </>
            ),
            96,
          ),
        ]
      : []),
  ];

  const termColumns: DataColumn<TermDraft>[] = [
    { title: '#', key: 'seq', width: 56, ...NUMERIC_COLUMN, sortValue: (row) => terms.indexOf(row), render: (_: unknown, row) => terms.indexOf(row) + 1 },
    {
      title: 'Tên đợt',
      dataIndex: 'name',
      width: 190,
      render: (_: unknown, row) =>
        editable ? (
          <input
            className={local.cellInput}
            maxLength={200}
            aria-label={`Tên đợt ${terms.indexOf(row) + 1}`}
            value={row.name}
            onChange={(event) => updateTerm(row.key, { name: event.target.value })}
          />
        ) : (
          row.name
        ),
    },
    {
      title: 'Nhập theo',
      dataIndex: 'mode',
      width: 140,
      render: (_: unknown, row) =>
        editable ? (
          <SearchableSelect options={MODE_OPTIONS} value={row.mode} height={32} onChange={(value) => updateTerm(row.key, { mode: (value || 'percent') as TermDraft['mode'] })} />
        ) : row.mode === 'percent' ? (
          'Phần trăm'
        ) : (
          'Số tiền'
        ),
    },
    {
      title: 'Giá trị',
      dataIndex: 'value',
      width: 150,
      ...NUMERIC_COLUMN,
      sortValue: (row) => inputNumber(row.value),
      render: (_: unknown, row) =>
        editable ? (
          <VnNumberInput
            className={`${local.cellInput} ${local.cellInputRight}`}
            style={{ textAlign: 'right' }}
            maxDecimals={row.mode === 'percent' ? 2 : 0}
            aria-label={`Giá trị đợt ${terms.indexOf(row) + 1}`}
            placeholder={row.mode === 'percent' ? '%' : 'VND'}
            value={row.value}
            onChange={(value) => updateTerm(row.key, { value })}
          />
        ) : row.mode === 'percent' ? (
          formatPercent(inputNumber(row.value))
        ) : (
          <MoneyCell value={inputNumber(row.value)} />
        ),
    },
    {
      title: 'Số tiền',
      key: 'amount',
      width: 150,
      ...NUMERIC_COLUMN,
      sortValue: (row) => termAmount(row.key),
      render: (_: unknown, row) => <MoneyCell value={termAmount(row.key)} />,
    },
    {
      title: 'Điều kiện',
      dataIndex: 'condition',
      width: 190,
      sortValue: (row) => PAYMENT_TERM_CONDITION_LABELS[row.condition],
      render: (_: unknown, row) =>
        editable ? (
          <SearchableSelect
            options={labelOptions(PAYMENT_TERM_CONDITION_LABELS)}
            value={row.condition}
            height={32}
            onChange={(value) => value && updateTerm(row.key, { condition: value as PaymentTermCondition })}
          />
        ) : (
          PAYMENT_TERM_CONDITION_LABELS[row.condition]
        ),
    },
    {
      title: 'Hạn thanh toán',
      dataIndex: 'dueDate',
      width: 170,
      render: (_: unknown, row) =>
        editable ? (
          <DatePickerInput value={row.dueDate || undefined} onChange={(value) => updateTerm(row.key, { dueDate: value })} height={32} aria-label="Hạn thanh toán" />
        ) : (
          <DateCell value={row.dueDate} />
        ),
    },
    {
      title: 'Số ngày sau điều kiện',
      dataIndex: 'dueDays',
      width: 130,
      ...NUMERIC_COLUMN,
      sortValue: (row) => inputNumber(row.dueDays),
      render: (_: unknown, row) =>
        editable ? (
          <VnNumberInput
            className={`${local.cellInput} ${local.cellInputRight}`}
            style={{ textAlign: 'right' }}
            maxDecimals={0}
            aria-label={`Số ngày đợt ${terms.indexOf(row) + 1}`}
            value={row.dueDays}
            onChange={(value) => updateTerm(row.key, { dueDays: value })}
          />
        ) : row.dueDays ? (
          `${row.dueDays} ngày`
        ) : (
          <span className={local.sub}>—</span>
        ),
    },
    {
      title: 'Trạng thái',
      key: 'status',
      width: 130,
      sortValue: (row) => {
        const saved = savedTerm(row.key);
        return saved ? PAYMENT_TERM_STATUS_LABELS[saved.status] : '';
      },
      render: (_: unknown, row) => {
        const saved = savedTerm(row.key);
        return saved ? (
          <StatusPill tone={saved.status === 'PENDING' ? 'neutral' : 'info'}>{PAYMENT_TERM_STATUS_LABELS[saved.status]}</StatusPill>
        ) : (
          <StatusPill tone="warning">Chưa lưu</StatusPill>
        );
      },
    },
    actionsColumn<TermDraft>((row) => {
      const saved = savedTerm(row.key);
      if (editable) {
        return (
          <IconAction
            label="Bỏ đợt"
            icon={<Trash2 size={15} />}
            danger
            onClick={() => setTerms((rows) => rows.filter((term) => term.key !== row.key))}
          />
        );
      }
      return saved && canTriggerPaymentTerm(current, saved, capabilities) ? (
        <button
          type="button"
          className={styles.rowActionPrimary}
          disabled={busy}
          onClick={() => {
            setTriggerDate(todayLocalIso());
            setTriggering(saved);
          }}
        >
          {paymentTermTriggerLabels(saved).action}
        </button>
      ) : null;
    }, editable ? 64 : 170),
  ];

  const orderColumns: DataColumn<ContractOrderRef>[] = [
    // Đơn của cùng một khách: ô chính là ngày đơn, không hiện mã đơn.
    { title: 'Đơn bán', dataIndex: 'orderDate', width: 200, render: (value: string) => <PrimaryCell title={`Đơn ngày ${formatDay(value)}`} /> },
    {
      title: 'Trạng thái',
      dataIndex: 'status',
      width: 170,
      sortValue: (row) => SALES_ORDER_STATUS_LABELS[row.status as SalesOrderStatus] ?? row.status,
      render: (value: SalesOrderStatus) => <StatusPill tone={ORDER_STATUS_TONE[value]}>{SALES_ORDER_STATUS_LABELS[value]}</StatusPill>,
    },
    { title: 'Tổng cộng', dataIndex: 'totalAmount', width: 160, ...NUMERIC_COLUMN, render: (value: number) => <MoneyCell value={value} /> },
  ];

  // Một nút chính cho bước kế tiếp (Xác nhận, rồi Hoàn thành, rồi Thanh lý); các chuyển trạng thái còn lại vào menu.
  // Có luồng duyệt Hoạt động: chưa duyệt xong thì không xác nhận được (nút Trình duyệt nằm ở khối duyệt bên dưới).
  const confirmBlocked = approvalBlocksConfirm(current.approval);
  const primary = actions.includes('confirm') && !confirmBlocked ? 'confirm' : actions.includes('complete') ? 'complete' : actions.includes('liquidate') ? 'liquidate' : undefined;
  const menu: MenuAction[] = [
    ...(actions.includes('complete') && primary !== 'complete'
      ? [{ key: 'complete', label: 'Hoàn thành', icon: <CheckCircle2 size={15} />, disabled: busy, onClick: () => setReasonFor('complete') }]
      : []),
    ...(actions.includes('liquidate') && primary !== 'liquidate'
      ? [{ key: 'liquidate', label: 'Thanh lý', icon: <FileCheck2 size={15} />, disabled: busy, onClick: () => setReasonFor('liquidate') }]
      : []),
    ...(actions.includes('cancel')
      ? [{ key: 'cancel', label: 'Huỷ hợp đồng', icon: <XCircle size={15} />, danger: true, divider: (actions.includes('complete') && primary !== 'complete') || (actions.includes('liquidate') && primary !== 'liquidate'), disabled: busy, onClick: () => setReasonFor('cancel') }]
      : []),
  ];
  const blockingSteps = pendingGateSteps(current.processSteps);
  const submitSteps = blockingSteps.filter((step) => step.gate === 'SUBMIT');
  const signerMode = current.signerMode ?? 'OFF';

  function openConfirm() {
    setSigner({ name: current.signer?.name ?? '', title: current.signer?.title ?? '', authorization: current.signer?.authorization ?? '' });
    setSignerError(undefined);
    setConfirmDate(current.signedDate ?? todayLocalIso());
  }

  /** Ném lỗi thì hộp xác nhận giữ mở và hiện câu lỗi. */
  async function confirmContract() {
    const name = signer.name.trim();
    const title = signer.title.trim();
    const authorization = signer.authorization.trim();
    if (signerMode !== 'OFF' && !name && (signerMode === 'REQUIRED' || title || authorization)) {
      setSignerError('Vui lòng nhập họ tên người ký.');
      throw new Error('Kiểm tra lại thông tin người ký.');
    }
    const next = await contractAction(current.id, 'confirm', {
      revision: current.revision,
      signedDate: confirmDate || null,
      ...(signerMode !== 'OFF' && name ? { signer: { name, title: title || null, authorization: authorization || null } } : {}),
    });
    setDetail(next);
    setTerms(next.paymentTerms.map(termDraft));
    toast.success(ACTION_DONE.confirm);
  }

  const validDays = current.status === 'ACTIVE' ? daysUntil(current.validTo) : undefined;
  const offerProject = canOfferProjectFromContract(current, workspaceCanPropose);
  const linkedProjects = placements.state === 'ready' ? linkedProjectCount(placements.items) : 0;
  const expiringSoon = validDays !== undefined && validDays >= 0 && validDays <= 30;
  const customerLink = (
    <button type="button" className={styles.linkButton} onClick={() => onOpenCustomer(current.customerId)}>
      {current.customerName}
    </button>
  );
  const quoteLink = current.quoteId ? (
    <button type="button" className={styles.linkButton} onClick={openQuote}>
      Mở báo giá gốc
    </button>
  ) : null;

  return (
    <CrmReadOnlyScope readOnly={current.readOnly}>
    <DetailPage>
      <DetailHeader
        backLabel="Hợp đồng"
        onBack={onBack}
        code={current.code}
        status={
          <>
            <StatusPill tone={CONTRACT_STATUS_TONE[current.status]}>{CONTRACT_STATUS_LABELS[current.status]}</StatusPill>
            {current.readOnly ? <ReadOnlyPill /> : null}
          </>
        }
        eyebrow={<StatusPill tone="neutral">{CONTRACT_TYPE_LABELS[current.type]}</StatusPill>}
        title={current.title}
        meta={
          <>
            <MetaItem icon={<Building2 size={14} />} title="Khách hàng">
              {customerLink}
            </MetaItem>
            <MetaItem icon={<CalendarRange size={14} />} title="Hiệu lực">
              {contractValidityText(current)}
              {expiringSoon ? <span className={local.danger}> · còn {validDays} ngày</span> : null}
            </MetaItem>
            <MetaItem icon={<Banknote size={14} />} title="Giá trị hợp đồng">
              {formatMoney(current.value)}
            </MetaItem>
            {quoteLink ? (
              <MetaItem icon={<FileText size={14} />} title={quoteLabel ? `Báo giá gốc: ${quoteLabel}` : 'Báo giá gốc'}>
                {quoteLink}
              </MetaItem>
            ) : null}
          </>
        }
        actions={
          actions.length || offerProject ? (
            <>
              {offerProject ? <CreateProjectButton contractId={current.id} linkedProjects={linkedProjects} /> : null}
              {editable ? (
                <button type="button" className={styles.buttonGhost} disabled={busy} onClick={() => beforeEdit(() => setEditing(true))}>
                  Sửa thông tin
                </button>
              ) : null}
              {actions.length ? <ActionMenu actions={menu} /> : null}
              {primary === 'complete' || primary === 'liquidate' ? (
                <button type="button" className={styles.buttonPrimary} disabled={busy} onClick={() => setReasonFor(primary)}>
                  {primary === 'complete' ? 'Hoàn thành' : 'Thanh lý'}
                </button>
              ) : null}
              {primary === 'confirm' ? (
                <button
                  type="button"
                  className={styles.buttonPrimary}
                  disabled={busy || termsDirty || blockingSteps.length > 0}
                  title={
                    termsDirty
                      ? 'Lưu đợt thanh toán trước khi xác nhận'
                      : blockingSteps.length
                        ? 'Đánh dấu xong các bước chuẩn bị trước khi xác nhận'
                        : undefined
                  }
                  onClick={openConfirm}
                >
                  Xác nhận hợp đồng
                </button>
              ) : null}
            </>
          ) : null
        }
      />

      <StepsCard steps={contractSteps(current)} aria-label="Các bước hợp đồng" />

      {current.processSteps?.length ? (
        <ContractProcessStepsCard
          contract={current}
          people={people}
          onChanged={(next) => {
            setDetail(next);
            // Không đè đợt thanh toán đang sửa dở.
            if (!termsDirty) setTerms(next.paymentTerms.map(termDraft));
          }}
          onOpenDocuments={current.readOnly ? undefined : () => setTab('documents')}
        />
      ) : null}

      <ObjectApprovalCard
        kind="CONTRACT"
        id={current.id}
        approval={current.approval}
        canWrite={capabilities.canWriteContract && current.status === 'DRAFT'}
        busy={busy}
        submitBlocker={submitSteps.length ? `Còn bước chuẩn bị chưa xong: ${submitSteps.map((step) => step.name).join(', ')}.` : undefined}
        onSubmit={() => decideApproval(submitObjectApproval, 'Đã trình duyệt hợp đồng.')}
        onWithdraw={() => decideApproval(withdrawObjectApproval, 'Đã thu hồi lần trình duyệt.')}
      />

      {missingNotice ? (
        <Callout tone="danger" title={MATERIAL_MISSING_LABEL} role="alert">
          <p>{missingNotice.text}</p>
          <p className={local.sub}>{missingNotice.lines.join(' · ')}</p>
          {missingNotice.help ? <p>{missingNotice.help}</p> : null}
        </Callout>
      ) : null}

      {primary === 'confirm' && blockingSteps.length ? (
        <Callout tone="warning" title="Chưa xác nhận được hợp đồng">
          Còn bước chuẩn bị chưa xong: {blockingSteps.map((step) => step.name).join(', ')}.
        </Callout>
      ) : null}

      {termsDirty && actions.includes('confirm') ? (
        <Callout tone="warning" title="Đợt thanh toán chưa lưu">
          Lưu hoặc bỏ thay đổi ở tab Đợt thanh toán trước khi xác nhận hợp đồng.
        </Callout>
      ) : null}

      <DetailLayout
        main={
          <>
            <Card title="Thông tin hợp đồng" icon={<Info size={15} />} aria-label="Thông tin hợp đồng">
              <InfoList columns={3}>
                <InfoItem label="Loại hợp đồng">{CONTRACT_TYPE_LABELS[current.type]}</InfoItem>
                <InfoItem label="Khách hàng">{customerLink}</InfoItem>
                <InfoItem label="Người phụ trách">
                  <PersonById people={people} userId={current.ownerUserId} />
                </InfoItem>
                <InfoItem label="Ngày ký">{formatDay(current.signedDate)}</InfoItem>
                {current.signer ? (
                  <>
                    <InfoItem label="Người ký">{[current.signer.name, current.signer.title].filter(Boolean).join(' · ')}</InfoItem>
                    <InfoItem label="Căn cứ uỷ quyền">{current.signer.authorization}</InfoItem>
                  </>
                ) : null}
                <InfoItem label="Hiệu lực">
                  {contractValidityText(current)}
                  {expiringSoon ? <span className={local.danger}> · còn {validDays} ngày</span> : null}
                </InfoItem>
                <InfoItem label="Bảo hành">{current.warrantyMonths !== null ? `${current.warrantyMonths} tháng` : 'Theo mặt hàng'}</InfoItem>
                <InfoItem label="Nguồn">
                  {current.quoteId ? (
                    <button type="button" className={styles.linkButton} onClick={openQuote}>
                      Báo giá {quoteLabel}
                    </button>
                  ) : (
                    'Lập riêng'
                  )}
                </InfoItem>
                <InfoItem label="Điều khoản thanh toán" wide>
                  {paymentTermsText(current.paymentTerms)}
                </InfoItem>
                {current.reservation ? (
                  // Hợp đồng cũ (trước khi xác nhận hợp đồng thôi giữ hàng): vẫn hiện phần đang giữ để theo dõi, nhả.
                  <InfoItem label="Giữ hàng ở Kho (hợp đồng cũ)">
                    <span className={local.inline}>
                      <span className={styles.mono}>{current.reservation.reservationCode}</span>
                      <StatusPill tone={current.reservation.status === 'HELD' ? 'success' : current.reservation.status === 'EXPIRED' ? 'danger' : 'neutral'}>
                        {RESERVATION_STATUS_LABELS[current.reservation.status]}
                      </StatusPill>
                      {current.reservation.expiresAt ? <span className={local.sub}>Hạn {formatDisplayDate(current.reservation.expiresAt, true)}</span> : null}
                    </span>
                  </InfoItem>
                ) : null}
                <InfoItem label="Ghi chú" wide>
                  {current.note ? <p className={local.prewrap}>{current.note}</p> : undefined}
                </InfoItem>
              </InfoList>
            </Card>
            <TabBar<ContractTab>
              aria-label="Nội dung hợp đồng"
              value={tab}
              onChange={setTab}
              tabs={[
                { id: 'lines', label: TAB_LABELS.lines, count: current.lines.length },
                { id: 'terms', label: TAB_LABELS.terms, count: terms.length },
                { id: 'orders', label: TAB_LABELS.orders, count: current.orders.length },
                { id: 'related', label: TAB_LABELS.related, count: placements.state === 'ready' ? placements.items.length : undefined, hidden: placements.state === 'hidden' },
                // Tài liệu chưa mở theo phạm vi xem theo nhánh: hợp đồng chỉ xem thì ẩn.
                { id: 'documents', label: TAB_LABELS.documents, count: fileCount, hidden: current.readOnly === true },
              ]}
            />
            <div role="tabpanel" aria-label={TAB_LABELS[tab]}>
              {tab === 'lines' ? (
                <Card flush aria-label={TAB_LABELS.lines}>
                  <div className={local.tableTools}>
                    <span className={local.toolsNote}>
                      {fromQuote ? (
                        <>
                          Mặt hàng theo báo giá {quoteLabel} đã chốt với khách.{' '}
                          <button type="button" className={styles.linkButton} onClick={openQuote}>
                            Mở báo giá gốc
                          </button>
                        </>
                      ) : (
                        'Giá khung trước VAT, sau chiết khấu, áp cho đơn bán lập từ hợp đồng. Số lượng không bắt buộc.'
                      )}
                    </span>
                    {linesEditable ? (
                      <div className={local.tableToolsEnd}>
                        <button type="button" className={styles.buttonGhost} disabled={busy} onClick={() => beforeEdit(() => setPicking(true))}>
                          <Plus size={14} /> Thêm dòng
                        </button>
                      </div>
                    ) : null}
                  </div>
                  <DataTable<ContractLine>
                    tableId="crm.contract.lines"
                    aria-label="Bảng mặt hàng và giá khung"
                    rowKey="id"
                    columns={lineColumns}
                    rows={current.lines}
                    clientSort
                    clientPageSize={linePageSize(current.lines.length)}
                    noun="dòng"
                    empty={{
                      title: 'Chưa có mặt hàng',
                      description: linesEditable ? 'Bấm "Thêm dòng" để chọn mặt hàng và giá khung.' : undefined,
                    }}
                  />
                  {lineTotals.unpriced < current.lines.length ? (
                    <div className={local.tableNote} role="status" aria-label="Tổng các dòng mặt hàng">
                      <span>Tiền hàng: {formatMoney(lineTotals.goods)}</span>
                      <span>Tiền thuế: {formatMoney(lineTotals.vat)}</span>
                      <strong>Tổng cộng: {formatMoney(lineTotals.total)}</strong>
                      {lineTotals.unpriced ? <span>{lineTotals.unpriced} dòng chưa có số lượng, chưa tính vào tổng.</span> : null}
                      {lineTotals.total !== current.value ? (
                        <span>
                          Giá trị hợp đồng {current.value > lineTotals.total ? 'cao hơn' : 'thấp hơn'} tổng dòng {formatMoney(Math.abs(current.value - lineTotals.total))}
                          {fromQuote ? ' (phí, giảm giá của báo giá hoặc giá trị nhập tay).' : ' (giá trị nhập tay).'}
                        </span>
                      ) : null}
                    </div>
                  ) : null}
                </Card>
              ) : tab === 'terms' ? (
                <Card flush aria-label={TAB_LABELS.terms}>
                  <div className={local.tableTools}>
                    <span className={local.toolsNote}>Tổng các đợt phải bằng 100% giá trị hợp đồng. Không có đợt thì công nợ ghi theo từng đơn xuất kho.</span>
                    {editable ? (
                      <div className={local.tableToolsEnd}>
                        <button type="button" className={styles.buttonGhost} disabled={busy} onClick={addTerm}>
                          <Plus size={14} /> Thêm đợt
                        </button>
                      </div>
                    ) : null}
                  </div>
                  <DataTable<TermDraft>
                    tableId="crm.contract.payment-terms"
                    aria-label="Bảng đợt thanh toán"
                    rowKey="key"
                    columns={termColumns}
                    rows={terms}
                    clientSort
                    noun="đợt"
                    empty={{ title: 'Chưa có đợt thanh toán' }}
                  />
                  {terms.length ? (
                    <div className={local.tableNote} role="status">
                      <span className={totals.balanced ? undefined : local.tableNoteWarning}>
                        Tổng: {formatPercent(totals.percent)} · {formatMoney(totals.amount)} / {formatMoney(current.value)}
                        {totals.balanced ? '' : '. Tổng các đợt phải bằng 100% giá trị hợp đồng.'}
                      </span>
                      {editable && termsDirty ? (
                        <span className={local.tableNoteEnd}>
                          <button type="button" className={styles.buttonGhost} disabled={busy} onClick={() => setTerms(current.paymentTerms.map(termDraft))}>
                            Bỏ thay đổi
                          </button>
                          <button type="button" className={styles.buttonPrimary} disabled={busy} onClick={() => beforeEdit(() => void saveTerms())}>
                            Lưu đợt thanh toán
                          </button>
                        </span>
                      ) : null}
                    </div>
                  ) : editable && termsDirty ? (
                    <div className={local.tableNote} role="status">
                      <span>Đã bỏ hết đợt: công nợ sẽ ghi theo từng đơn xuất kho.</span>
                      <span className={local.tableNoteEnd}>
                        <button type="button" className={styles.buttonGhost} disabled={busy} onClick={() => setTerms(current.paymentTerms.map(termDraft))}>
                          Bỏ thay đổi
                        </button>
                        <button type="button" className={styles.buttonPrimary} disabled={busy} onClick={() => beforeEdit(() => void saveTerms())}>
                          Lưu đợt thanh toán
                        </button>
                      </span>
                    </div>
                  ) : null}
                </Card>
              ) : tab === 'orders' ? (
                <Card flush aria-label="Đơn bán của hợp đồng">
                  <DataTable<ContractOrderRef>
                    tableId="crm.contract.orders"
                    aria-label="Bảng đơn bán của hợp đồng"
                    rowKey="id"
                    columns={orderColumns}
                    rows={current.orders}
                    clientSort
                    onRowClick={(row) => onOpenOrder(row.id)}
                    noun="đơn"
                    empty={{ title: 'Chưa có đơn nào từ hợp đồng này' }}
                  />
                </Card>
              ) : tab === 'related' ? (
                <RelatedProjectsPanel contractId={current.id} placements={placements} onReload={reloadPlacements} />
              ) : current.readOnly ? null : (
                <DocumentsPanel entityType="contract" entityId={current.id} onCountChange={setFileCount} />
              )}
            </div>
          </>
        }
        aside={
          <>
            <Card title="Giá trị" icon={<Banknote size={15} />}>
              <Totals aria-label="Tóm tắt giá trị hợp đồng">
                <TotalRow label="Giá trị hợp đồng" grand>
                  {formatMoney(summary.value)}
                </TotalRow>
                <TotalRow label={`Đã lên đơn bán (${summary.orderCount})`}>{formatMoney(summary.ordersTotal)}</TotalRow>
                {summary.remaining >= 0 ? (
                  <TotalRow label="Còn lại chưa lên đơn">{formatMoney(summary.remaining)}</TotalRow>
                ) : (
                  <TotalRow label="Đơn vượt giá trị hợp đồng" tone="danger">
                    {formatMoney(-summary.remaining)}
                  </TotalRow>
                )}
                {summary.termCount ? (
                  <TotalRow label={`Thanh toán: ${summary.termCount} đợt`} tone={summary.termsBalanced ? 'success' : 'danger'}>
                    {formatMoney(summary.termsTotal)}
                  </TotalRow>
                ) : (
                  <TotalRow label="Thanh toán">{PAYMENT_BY_ISSUE_TEXT.toLowerCase()}</TotalRow>
                )}
              </Totals>
              {summary.termCount && !summary.termsBalanced ? (
                <p className={local.sub}>Tổng các đợt chưa bằng giá trị hợp đồng; sửa ở tab Đợt thanh toán trước khi xác nhận.</p>
              ) : null}
            </Card>
            <HistoryCard title="Lịch sử" entries={current.history} actionLabels={FULFILLMENT_ACTION_LABELS} statusLabels={CONTRACT_STATUS_LABELS} />
          </>
        }
      />

      {triggering ? (
        <CrmDialog
          open
          title={paymentTermTriggerLabels(triggering).action}
          subtitle={`${triggering.name} · ${formatMoney(triggering.amount)}`}
          submitLabel="Ghi nhận"
          submitting={busy}
          dirty={triggerDate !== todayLocalIso()}
          onClose={() => setTriggering(undefined)}
          onSubmit={() =>
            void run(async () => {
              await triggerPaymentTerm(current.id, triggering.id, triggerDate || undefined);
              return getContract(current.id);
            }, 'Đã ghi nhận đợt thanh toán đến hạn.').then((done) => {
              if (done) setTriggering(undefined);
            })
          }
        >
          <Field label={paymentTermTriggerLabels(triggering).dateLabel} help="Điền sẵn hôm nay; bỏ trống cũng tính là hôm nay">
            <DatePickerInput value={triggerDate || undefined} onChange={(value) => setTriggerDate(value)} height={38} aria-label={paymentTermTriggerLabels(triggering).dateLabel} />
          </Field>
        </CrmDialog>
      ) : null}
      {editing ? (
        <ContractFormDialog
          contract={current}
          onClose={() => setEditing(false)}
          onSaved={(next) => {
            setEditing(false);
            setDetail(next);
            setTerms(next.paymentTerms.map(termDraft));
          }}
        />
      ) : null}
      {picking ? (
        <MaterialPickerDialog
          title="Thêm mặt hàng vào hợp đồng"
          withPrice
          withDiscount
          quantityOptional
          onClose={() => setPicking(false)}
          onPick={async (picked) => {
            const done = await saveLines(
              [
                ...current.lines.map(contractLineRequest),
                {
                  materialId: picked.material.id,
                  quantity: picked.quantity,
                  unit: picked.material.unit ?? '',
                  unitPrice: picked.unitPrice ?? 0,
                  vatRate: picked.vatRate ?? DEFAULT_VAT_RATE,
                  discountPercent: picked.discountPercent ?? 0,
                  note: null,
                },
              ],
              'Đã thêm dòng.',
            );
            if (done) setPicking(false);
          }}
        />
      ) : null}
      {replacing ? (
        <MaterialPickerDialog
          title={`Đổi vật tư dòng ${replacing.lineNo}`}
          subtitle={`Chọn vật tư thay cho ${replacing.materialCode} (đã bị xoá khỏi Kho). Số lượng, giá khung và thuế suất của dòng cũ được điền sẵn; sửa hoặc xoá nếu không muốn giữ.`}
          submitLabel="Đổi vật tư"
          withPrice
          withDiscount
          quantityOptional
          initial={{
            search: replacing.materialCodeInKho ? replacing.materialCode : undefined,
            quantity: replacing.quantity,
            price: replacing.unitPrice,
            vat: replacing.vatRate,
            discount: replacing.discountPercent,
          }}
          onClose={() => setReplacing(undefined)}
          onPick={async (picked) => {
            const target = replacing;
            const done = await saveLines(
              current.lines.map((line) =>
                line.id !== target.id
                  ? contractLineRequest(line)
                  : {
                      ...contractLineRequest(line),
                      materialId: picked.material.id,
                      quantity: picked.quantity,
                      unit: picked.material.unit ?? '',
                      unitPrice: picked.unitPrice ?? 0,
                      vatRate: picked.vatRate ?? DEFAULT_VAT_RATE,
                      discountPercent: picked.discountPercent ?? 0,
                    },
              ),
              `Đã đổi vật tư dòng ${target.lineNo} sang ${picked.material.code}.`,
            );
            if (done) setReplacing(undefined);
          }}
        />
      ) : null}
      {editingLine ? (
        <ContractLineDialog
          line={editingLine}
          submitting={busy}
          onClose={() => setEditingLine(undefined)}
          onSave={(next) =>
            void saveLines(
              current.lines.map((line) => contractLineRequest(line.id === editingLine.id ? { ...line, ...next } : line)),
              `Đã sửa dòng ${editingLine.lineNo}.`,
            ).then((done) => {
              if (done) setEditingLine(undefined);
            })
          }
        />
      ) : null}
      {valueChoice ? (
        <CrmDialog
          open
          title="Giá trị hợp đồng"
          submitLabel={`Cập nhật thành ${formatMoney(valueChoice.computed)}`}
          footerStart={
            <button type="button" className={styles.buttonGhost} onClick={() => valueChoice.choose('keep')}>
              Giữ {formatMoney(valueChoice.kept)}
            </button>
          }
          onClose={() => valueChoice.choose('cancel')}
          onSubmit={() => valueChoice.choose('update')}
        >
          <p>
            Giá trị hợp đồng đang là {formatMoney(valueChoice.kept)}, khác tổng các dòng. Sau thay đổi này, tổng các dòng gồm thuế là{' '}
            {formatMoney(valueChoice.computed)}. Bạn muốn giữ hay cập nhật giá trị hợp đồng?
          </p>
        </CrmDialog>
      ) : null}
      {voidApprovalFor ? (
        <CrmDialog
          open
          title="Sửa hợp đồng đã duyệt?"
          subtitle={`${current.code} · ${current.title}`}
          submitLabel="Tiếp tục sửa"
          onClose={() => setVoidApprovalFor(undefined)}
          onSubmit={() => {
            setAcceptedVoid(approvalKey);
            setVoidApprovalFor(undefined);
            voidApprovalFor.run();
          }}
        >
          <p>Khi lưu thay đổi, lần duyệt hiện tại hết hiệu lực và hợp đồng phải trình duyệt lại trước khi xác nhận.</p>
        </CrmDialog>
      ) : null}
      {confirmDate !== undefined ? (
        <ConfirmDecision
          title="Xác nhận hợp đồng"
          subtitle={`${current.code} · ${current.title}`}
          confirmLabel="Xác nhận"
          onClose={() => setConfirmDate(undefined)}
          onConfirm={confirmContract}
        >
          {current.lines.length ? null : (
            <Callout tone="warning" title="Hợp đồng chưa có mặt hàng">
              Sau khi xác nhận sẽ không thêm được mặt hàng. Vẫn xác nhận được nếu đây là hợp đồng nguyên tắc.
            </Callout>
          )}
          <Field label="Ngày ký" help="Điền sẵn hôm nay; sửa nếu hợp đồng đã ký ngày khác">
            <DatePickerInput value={confirmDate || undefined} onChange={setConfirmDate} height={38} aria-label="Ngày ký" />
          </Field>
          {signerMode !== 'OFF' ? (
            <>
              <Field label="Người ký" required={signerMode === 'REQUIRED'} error={signerError}>
                <input
                  className={styles.input}
                  maxLength={200}
                  value={signer.name}
                  aria-invalid={signerError ? true : undefined}
                  onChange={(event) => {
                    setSigner({ ...signer, name: event.target.value });
                    setSignerError(undefined);
                  }}
                />
              </Field>
              <Field label="Chức vụ người ký">
                <input className={styles.input} maxLength={200} value={signer.title} onChange={(event) => setSigner({ ...signer, title: event.target.value })} />
              </Field>
              <Field label="Căn cứ uỷ quyền" help="Ghi khi người ký được uỷ quyền, ví dụ số giấy uỷ quyền">
                <input
                  className={styles.input}
                  maxLength={500}
                  value={signer.authorization}
                  onChange={(event) => setSigner({ ...signer, authorization: event.target.value })}
                />
              </Field>
            </>
          ) : null}
          <p>
            Hợp đồng chuyển Hiệu lực và không sửa được nữa. Hợp đồng không giữ hàng; đơn bán lập từ hợp đồng tự giữ hàng khi xác nhận.
          </p>
        </ConfirmDecision>
      ) : null}
      {reasonFor ? (
        <ReasonDialog
          title={REASON_TITLES[reasonFor].title}
          subtitle={`${current.code} · ${current.title}`}
          label={REASON_TITLES[reasonFor].label}
          submitLabel={REASON_TITLES[reasonFor].submit}
          danger={REASON_TITLES[reasonFor].danger}
          onClose={() => setReasonFor(undefined)}
          onConfirm={async (reason) => {
            if (await act(reasonFor, reason)) setReasonFor(undefined);
          }}
        />
      ) : null}
    </DetailPage>
    </CrmReadOnlyScope>
  );
}

const REASON_TITLES: Readonly<Record<Exclude<ContractAction, 'confirm'>, { title: string; label: string; submit: string; danger: boolean }>> = {
  cancel: { title: 'Huỷ hợp đồng', label: 'Lý do huỷ', submit: 'Huỷ hợp đồng', danger: true },
  complete: { title: 'Hoàn thành hợp đồng', label: 'Lý do (đã giao và thu đủ)', submit: 'Hoàn thành', danger: false },
  liquidate: { title: 'Thanh lý hợp đồng', label: 'Nội dung xác nhận thanh lý', submit: 'Thanh lý', danger: false },
};

/**
 * "Tạo dự án" từ hợp đồng Hiệu lực: mở trang Dự án của Không gian làm việc với hộp thoại tạo từ hợp đồng. Hợp đồng đã gắn
 * với dự án thì hỏi lại trước để tránh tạo trùng.
 */
function CreateProjectButton({ contractId, linkedProjects }: { readonly contractId: string; readonly linkedProjects: number }) {
  const open = () => window.location.assign(projectFromContractHref(contractId));
  const button = (
    <button type="button" className={styles.buttonGhost} onClick={linkedProjects ? undefined : open}>
      <FolderPlus size={15} /> Tạo dự án
    </button>
  );
  if (!linkedProjects) return button;
  return (
    <Popconfirm
      title={`Hợp đồng đã gắn với ${linkedProjects} dự án`}
      description="Vẫn tạo thêm dự án mới từ hợp đồng này?"
      okText="Tạo dự án mới"
      cancelText="Không"
      okType="primary"
      onConfirm={open}
    >
      {button}
    </Popconfirm>
  );
}
