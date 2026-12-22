'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Loader2, Lock, Plus, Sparkles, Trash2, X } from 'lucide-react';
import {
  MODULE_EMBED_MESSAGE,
  askAssistantFile,
  loadAssistantEnabled,
  postModuleEmbedMessage,
  type AssistantActionContext,
} from '@enterprise-platform/feature-module-shell';
import { SearchableSelect, fileDropGuardProps, toast } from '@enterprise-platform/shared-ui';
import { DatePickerInput } from '@enterprise-platform/shared-ui/date-picker';
import {
  FINANCE_SOURCE_MODULE_PROCEDURE,
  financeIncludedTax,
  financeLineTotal,
  financeLinesTotal,
  financeMissingFields,
  financeMissingFieldsMessage,
  procedureVoucherPrefill,
  type FinanceAccount,
  type FinanceAllocationType,
  type FinanceCatalogs,
  type FinanceExtractDocument,
  type FinanceRequiredField,
  type FinanceSettings,
  type FinanceSourceLockedField,
  type FinanceVoucher,
  type FinanceVoucherSource,
  type FinanceVoucherAttachment,
  type FinanceVoucherKind,
  type SaveFinanceVoucherRequest,
} from '@enterprise-platform/contracts-finance';
import { MAX_ATTACHMENTS, MAX_ATTACHMENT_BYTES, attachmentProblem, removeFinanceAttachment, uploadFinanceAttachment } from '../attachment-upload';
import { FinanceApiError, financeErrorMessage, financeFetch, financePost, financePut, toQuery } from '../finance-api';
import { useFinanceCrumbs } from '../finance-crumbs';
import { money, todayVn } from '../finance-format';
import { FINANCE_KIND_CONFIG } from '../finance-kinds';
import { FINANCE_EMBED_PREFIX, isFinanceEmbedPath } from '../finance-navigation';
import { dropFileMarks, fillEmpty, invoiceDraft, liveOwned, type InvoiceFillDocument, type InvoiceFillMark, type InvoiceFillOwned } from '../invoice-fill';
import { PROJECT_STATUS_LABELS, loadWorkspaceProjects, projectLabel, type WorkspaceProjectOption } from '../workspace-links';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { AttachmentsField } from '../ui/attachments-field';
import { ErrorBanner, Field, FormSection, MoneyInput } from '../ui/form-parts';
import { NoteEditor } from '../ui/note-editor';

interface LineState {
  key: number;
  description: string;
  quantity: number;
  unitAmount: number;
}
interface InvoiceState {
  key: number;
  invoiceNo: string;
  invoiceDate: string;
  taxCode: string;
  amount: number;
}
interface FormState {
  voucherDate: string;
  postingDate: string;
  content: string;
  reasonId: string;
  accountId: string;
  destAccountId: string;
  counterpartyGroupId: string;
  counterpartyName: string;
  counterpartyAccountNo: string;
  counterpartyBank: string;
  /** Hạch toán nội bộ chỉ ở cấp dự án; rỗng: không hạch toán. */
  allocType: '' | FinanceAllocationType;
  allocProjectId: string;
  taxIncluded: boolean;
  taxRate: number;
  note: string;
  amount: number;
  lines: LineState[];
  invoices: InvoiceState[];
  /** Dự án liên quan (chỉ tham chiếu). */
  relatedProjectIds: string[];
  /** Ô Trợ lý điền từ hoá đơn vừa đính kèm, kèm giá trị lúc điền; không gửi lên máy chủ. */
  owned?: InvoiceFillOwned;
}

let keySeed = 0;
const nextKey = () => (keySeed += 1);
const blankLine = (): LineState => ({ key: nextKey(), description: '', quantity: 1, unitAmount: 0 });

function emptyState(): FormState {
  const today = todayVn();
  return {
    voucherDate: today,
    postingDate: today,
    content: '',
    reasonId: '',
    accountId: '',
    destAccountId: '',
    counterpartyGroupId: '',
    counterpartyName: '',
    counterpartyAccountNo: '',
    counterpartyBank: '',
    allocType: '',
    allocProjectId: '',
    taxIncluded: false,
    taxRate: 0,
    note: '',
    amount: 0,
    lines: [blankLine()],
    invoices: [],
    relatedProjectIds: [],
  };
}

function fromVoucher(voucher: FinanceVoucher): FormState {
  return {
    voucherDate: voucher.voucherDate,
    postingDate: voucher.postingDate,
    content: voucher.content,
    reasonId: voucher.reasonId ?? '',
    accountId: voucher.accountId ?? '',
    destAccountId: voucher.destAccountId ?? '',
    counterpartyGroupId: voucher.counterpartyGroupId ?? '',
    counterpartyName: voucher.counterpartyName ?? '',
    counterpartyAccountNo: voucher.counterpartyAccountNo ?? '',
    counterpartyBank: voucher.counterpartyBank ?? '',
    allocType: voucher.allocation?.type ?? '',
    allocProjectId: voucher.allocation?.projectId ?? '',
    taxIncluded: voucher.taxIncluded,
    taxRate: voucher.taxRate,
    note: voucher.note ?? '',
    amount: voucher.kind === 'TRANSFER' ? voucher.totalAmount : 0,
    lines: voucher.lines.length
      ? voucher.lines.map((line) => ({ key: nextKey(), description: line.description, quantity: line.quantity, unitAmount: line.unitAmount }))
      : [blankLine()],
    invoices: voucher.invoices.map((invoice) => ({
      key: nextKey(),
      invoiceNo: invoice.invoiceNo,
      invoiceDate: invoice.invoiceDate ?? '',
      taxCode: invoice.taxCode ?? '',
      amount: invoice.amount,
    })),
    relatedProjectIds: voucher.relatedProjects.map((project) => project.projectId),
  };
}

/** Lỗi hạch toán chưa đủ thông tin (đã chọn hạch toán mà thiếu dự án); null khi hợp lệ. */
export function allocationProblem(form: Pick<FormState, 'allocType' | 'allocProjectId'>): string | null {
  if (!form.allocType) return null;
  if (!form.allocProjectId) return 'Chọn dự án để hạch toán.';
  return null;
}

/** Dữ liệu gửi lên server; server tính lại thành tiền và tổng. */
export function buildRequest(kind: FinanceVoucherKind, form: FormState, revision?: number): SaveFinanceVoucherRequest {
  const base: SaveFinanceVoucherRequest = {
    kind,
    voucherDate: form.voucherDate,
    postingDate: form.postingDate,
    content: form.content,
    accountId: form.accountId || null,
    note: form.note || null,
    relatedProjectIds: form.relatedProjectIds,
    revision,
  };
  if (kind === 'TRANSFER') return { ...base, destAccountId: form.destAccountId || null, amount: form.amount };
  return {
    ...base,
    reasonId: form.reasonId || null,
    counterpartyGroupId: form.counterpartyGroupId || null,
    counterpartyName: form.counterpartyName.trim() || null,
    counterpartyAccountNo: form.counterpartyAccountNo.trim() || null,
    counterpartyBank: form.counterpartyBank.trim() || null,
    allocation: form.allocType && form.allocProjectId ? { type: 'PROJECT', projectId: form.allocProjectId } : null,
    taxIncluded: form.taxIncluded,
    taxRate: form.taxIncluded ? form.taxRate : 0,
    lines: form.lines.map((line) => ({
      description: line.description,
      quantity: line.quantity,
      unitAmount: line.unitAmount,
      total: financeLineTotal(line.quantity, line.unitAmount),
    })),
    invoices: form.invoices
      .filter((invoice) => invoice.invoiceNo.trim())
      .map((invoice) => ({ invoiceNo: invoice.invoiceNo, invoiceDate: invoice.invoiceDate || null, taxCode: invoice.taxCode || null, amount: invoice.amount })),
  };
}

const textOf = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
/** Chuỗi có dấu phân cách ("540.000") không đoán được là bao nhiêu: để trống cho người dùng nhập. */
const numberOf = (value: unknown) => (typeof value === 'number' ? Math.max(0, value) : /^\d+$/.test(textOf(value)) ? Number(value) : 0);
const dateOf = (value: unknown) => (/^\d{4}-\d{2}-\d{2}$/.test(textOf(value)) ? textOf(value) : '');
const rowsOf = (value: unknown) =>
  Array.isArray(value) ? value.filter((row): row is Record<string, unknown> => typeof row === 'object' && row !== null) : [];

/** Bản nháp của Trợ lý (theo tên trường của request) thành các ô của form; mã không có trong danh mục và giá trị sai kiểu bị bỏ. */
export function assistantPatch(
  draft: Readonly<Record<string, unknown>>,
  options: Readonly<Record<'reasonId' | 'accountId' | 'allocation', readonly { value: string }[]>>,
): Partial<FormState> {
  const picked = (field: keyof typeof options) => options[field].find((option) => option.value === draft[field])?.value;
  const projectId = picked('allocation');
  const taxRate = Math.min(100, numberOf(draft.taxRate));
  const patch: Partial<FormState> = {
    content: textOf(draft.content),
    voucherDate: dateOf(draft.voucherDate),
    reasonId: picked('reasonId'),
    accountId: picked('accountId'),
    counterpartyName: textOf(draft.counterpartyName),
    ...(projectId ? { allocType: 'PROJECT', allocProjectId: projectId } : {}),
    ...(taxRate ? { taxIncluded: true, taxRate } : {}),
    lines: rowsOf(draft.lines).map((line) => ({
      key: nextKey(),
      description: textOf(line.description),
      quantity: numberOf(line.quantity ?? 1),
      unitAmount: numberOf(line.unitAmount),
    })),
    invoices: rowsOf(draft.invoices).map((invoice) => ({
      key: nextKey(),
      invoiceNo: textOf(invoice.invoiceNo),
      invoiceDate: dateOf(invoice.invoiceDate),
      taxCode: textOf(invoice.taxCode),
      amount: numberOf(invoice.amount),
    })),
  };
  // Ô Trợ lý không điền thì giữ nguyên trên form.
  return Object.fromEntries(Object.entries(patch).filter(([, value]) => (Array.isArray(value) ? value.length : value)));
}

/** Trợ lý đọc hoá đơn vừa đính kèm ở form phiếu chi: tối đa ngần này tệp mỗi lần mở form, lần lượt từng tệp. */
const INVOICE_READ_MAX = 3;
const INVOICE_READ_TYPES = /\.(pdf|png|jpe?g|jfif|webp)$/i;
const INVOICE_EXTRACT = 'extracts/finance.invoice.extract';
/** `paused`: dừng vì đang lưu; lưu không xong thì đọc lại nếu tệp vẫn còn chờ. */
type InvoiceReadState = 'queued' | 'reading' | 'paused' | 'read' | 'none';
interface InvoiceRead {
  /** Mã của tệp trong lần mở form, để gỡ dấu khi gỡ tệp. */
  readonly key: string;
  state: InvoiceReadState;
  stop?: () => void;
}

/** Dấu ô do Trợ lý điền: rê chuột thấy tệp, trang, câu trích. Số tiền đọc từ ảnh màu hổ phách. */
function AssistantMark({ mark }: { mark: InvoiceFillMark | null | undefined }) {
  if (!mark) return null;
  const tip = `Trợ lý · ${mark.fileName} · trang ${mark.page}${mark.quote ? `: «${mark.quote}»` : ''}`;
  return (
    <span title={tip} className={`ml-1 inline-flex shrink-0 align-middle ${mark.uncertain ? 'text-amber-600' : 'text-sky-600'}`}>
      <Sparkles className="size-3" aria-hidden />
    </span>
  );
}

/** Form dựng trong card của khung chat Trợ lý: điền các bản nháp nhận được và báo kết quả về card thay cho chuyển trang. */
interface AssistantVoucher {
  readonly drafts: readonly Readonly<Record<string, unknown>>[];
  readonly report: AssistantActionContext['report'];
}

export default function VoucherFormScreen({ kind, id, assistant }: { kind: FinanceVoucherKind; id?: string; assistant?: AssistantVoucher }) {
  const config = FINANCE_KIND_CONFIG[kind];
  const router = useRouter();
  // Trang nhúng trong popup của phân hệ khác (`/embed/...`): sau khi lưu hoặc hủy quay về phiếu trong khung nhúng.
  const embedded = isFinanceEmbedPath(usePathname()) || Boolean(assistant);
  const basePath = embedded ? `${FINANCE_EMBED_PREFIX}${config.path}` : config.path;
  /** Nhân bản: tạo mới điền sẵn dữ liệu từ phiếu nguồn (`?from=<id>`), chỉ áp dụng khi đang tạo mới (không có `id`). */
  const fromId = useSearchParams().get('from');
  const [form, setForm] = useState<FormState>(emptyState);
  const [catalogs, setCatalogs] = useState<FinanceCatalogs | null>(null);
  const [accounts, setAccounts] = useState<FinanceAccount[]>([]);
  const [code, setCode] = useState('');
  const [revision, setRevision] = useState<number | undefined>();
  const [savedId, setSavedId] = useState<string | undefined>(id);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Đã lưu nháp nhưng chưa gửi duyệt / ghi sổ được vì còn thiếu trường bắt buộc: cảnh báo vàng, không phải lỗi. */
  const [warning, setWarning] = useState<string | null>(null);
  /** Đã bấm lưu ít nhất một lần: từ đó các ô bắt buộc còn trống được đánh dấu. */
  const [showMissing, setShowMissing] = useState(false);
  const [locked, setLocked] = useState(false);
  /**
   * Phiếu có nguồn. Từ hồ sơ Quy trình: các trường điền sẵn từ hồ sơ vẫn sửa được hết (kể cả số tiền), chỉ mã phiếu cố định. Từ
   * nguồn khác (lần thu của Bán hàng): trường lấy từ nguồn vẫn khoá vì số tiền đã phân bổ vào công nợ bên đó.
   */
  const [source, setSource] = useState<FinanceVoucherSource | null>(null);
  const [savedFiles, setSavedFiles] = useState<FinanceVoucherAttachment[]>([]);
  const [pendingFiles, setPendingFiles] = useState<File[]>([]);
  // Dự án/công việc của Workspace: nạp riêng, lỗi (Workspace tắt hoặc chưa kết nối) chỉ báo ở ô hạch toán, không chặn lưu phiếu.
  const [projects, setProjects] = useState<WorkspaceProjectOption[] | null>(null);
  const [projectsTruncated, setProjectsTruncated] = useState(false);
  const [workspaceProblem, setWorkspaceProblem] = useState<string | null>(null);
  /** Cài đặt Tài chính: có bắt buộc hạch toán dự án cho mọi phiếu không. Đọc không được thì coi như không bắt buộc. */
  const [settings, setSettings] = useState<FinanceSettings | null>(null);
  /** Nhãn đã lưu trên phiếu, để phiếu cũ vẫn hiện dự án dù Workspace không trả về nữa (huỷ, tạm tắt). */
  const [storedProjects, setStoredProjects] = useState<WorkspaceProjectOption[]>([]);

  useFinanceCrumbs([config.singular.replace(/^./, (c) => c.toUpperCase()), id ? 'Sửa phiếu' : 'Tạo mới']);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const [loadedCatalogs, loadedAccounts] = await Promise.all([
          financeFetch<FinanceCatalogs>('/catalogs'),
          financeFetch<FinanceAccount[]>('/accounts'),
        ]);
        if (!active) return;
        setCatalogs(loadedCatalogs);
        setAccounts(loadedAccounts);
        const applyStoredLinks = (voucher: FinanceVoucher) => {
          const stored = new Map<string, WorkspaceProjectOption>();
          for (const project of voucher.relatedProjects) stored.set(project.projectId, { id: project.projectId, code: project.projectCode, name: project.projectName, status: '' });
          if (voucher.allocation)
            stored.set(voucher.allocation.projectId, { id: voucher.allocation.projectId, code: voucher.allocation.projectCode, name: voucher.allocation.projectName, status: '' });
          setStoredProjects([...stored.values()]);
        };
        if (id) {
          const voucher = await financeFetch<FinanceVoucher>(`/vouchers/${id}`);
          if (!active) return;
          // Phiếu sinh từ hồ sơ quy trình, đang được phép sửa: ô lý do / tài khoản còn trống thì điền sẵn mặc định của tenant (chỉ trên form, chưa lưu).
          const fromProcedure =
            voucher.approvalMode === 'INHERITED' &&
            voucher.source !== null &&
            (voucher.source.sourceModule ?? FINANCE_SOURCE_MODULE_PROCEDURE) === FINANCE_SOURCE_MODULE_PROCEDURE &&
            (voucher.permissions.canEdit || voucher.permissions.sourced.canEditSourced);
          const prefill = fromProcedure
            ? procedureVoucherPrefill(
                voucher.kind,
                { reasonId: voucher.reasonId, accountId: voucher.accountId },
                await financeFetch<FinanceSettings>('/settings')
                  .then((loaded) => loaded.procedureVoucherDefaults)
                  .catch(() => null),
                loadedCatalogs,
                loadedAccounts,
              )
            : {};
          if (!active) return;
          setForm({ ...fromVoucher(voucher), ...prefill });
          setCode(voucher.code);
          setRevision(voucher.revision);
          setLocked(!voucher.permissions.canEdit && !voucher.permissions.sourced.canEditSourced);
          setSource(voucher.approvalMode === 'INHERITED' ? voucher.source : null);
          setSavedFiles(voucher.attachments);
          applyStoredLinks(voucher);
        } else {
          const next = await financeFetch<{ code: string }>(`/vouchers/next-code${toQuery({ kind, date: todayVn() })}`);
          if (active) setCode(next.code);
          if (fromId) {
            // Nhân bản: điền sẵn dữ liệu phiếu nguồn, trừ ngày (đặt lại hôm nay) và tệp đính kèm (không copy).
            const source = await financeFetch<FinanceVoucher>(`/vouchers/${fromId}`);
            if (!active) return;
            const today = todayVn();
            setForm({ ...fromVoucher(source), voucherDate: today, postingDate: today });
            applyStoredLinks(source);
          }
        }
      } catch (e) {
        if (active) setError(financeErrorMessage(e, 'Không tải được dữ liệu.'));
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [id, kind, fromId]);

  useEffect(() => {
    let active = true;
    loadWorkspaceProjects()
      .then((result) => {
        if (!active) return;
        setProjects(result.items);
        setProjectsTruncated(result.truncated);
      })
      .catch((e) => {
        if (active) setWorkspaceProblem(financeErrorMessage(e, 'Chưa kết nối được Workspace.'));
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    financeFetch<FinanceSettings>('/settings')
      .then((loaded) => active && setSettings(loaded))
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  const set = <K extends keyof FormState>(key: K, value: FormState[K]) => setForm((current) => ({ ...current, [key]: value }));
  /** Nguồn ngoài Quy trình (Bán hàng) mới khoá trường; nội dung và dòng chi tiết luôn thuộc nguồn đó. Phiếu từ hồ sơ Quy trình không khoá trường nào. */
  const lockedSource = source && (source.sourceModule ?? FINANCE_SOURCE_MODULE_PROCEDURE) !== FINANCE_SOURCE_MODULE_PROCEDURE ? source : null;
  const fromSource = (field: FinanceSourceLockedField) =>
    Boolean(lockedSource && (field === 'content' || field === 'amount' || lockedSource.lockedFields.includes(field)));
  const patchLine = (key: number, patch: Partial<LineState>) =>
    setForm((current) => ({ ...current, lines: current.lines.map((line) => (line.key === key ? { ...line, ...patch } : line)) }));

  const reasonOptions = useMemo(
    () => (catalogs?.reasons ?? []).filter((r) => r.kind === kind && r.isActive).map((r) => ({ value: r.id, label: r.name })),
    [catalogs, kind],
  );
  const groupOptions = useMemo(() => (catalogs?.counterpartyGroups ?? []).filter((g) => g.isActive).map((g) => ({ value: g.id, label: g.name })), [catalogs]);
  /** Dự án để chọn: danh sách Workspace cộng dự án đã lưu trên phiếu (nếu Workspace không còn trả về). */
  const projectOptions = useMemo(() => {
    const byId = new Map((projects ?? []).map((project) => [project.id, project]));
    for (const project of storedProjects) if (!byId.has(project.id)) byId.set(project.id, project);
    return [...byId.values()]
      .sort((a, b) => a.code.localeCompare(b.code, 'vi', { numeric: true }))
      .map((project) => ({ value: project.id, label: projectLabel(project), description: PROJECT_STATUS_LABELS[project.status] ?? undefined }));
  }, [projects, storedProjects]);
  /** Phiếu bắt buộc chọn dự án: cài đặt chung bật, hoặc lý do đã chọn bắt buộc (như "Chi theo dự án"). */
  const projectRequired = Boolean(settings?.requireAllocation || catalogs?.reasons.find((r) => r.id === form.reasonId)?.requireProject);
  const relatedChoices = useMemo(
    () => projectOptions.filter((option) => !form.relatedProjectIds.includes(option.value) && option.value !== form.allocProjectId),
    [projectOptions, form.relatedProjectIds, form.allocProjectId],
  );
  const labelOfProject = (id: string) => projectOptions.find((option) => option.value === id)?.label ?? 'Dự án không còn trong danh sách';
  const workspaceHint = workspaceProblem
    ? `${workspaceProblem} Phiếu vẫn lưu được, chỉ chưa chọn được dự án.`
    : projectsTruncated
      ? 'Danh sách dự án quá dài, chỉ hiện một phần; gõ mã dự án để lọc trong phần đang hiện.'
      : undefined;
  // Quỹ tiền mặt lên đầu (phần lớn khoản thu chi là tiền mặt), sau đó giữ nguyên thứ tự tài khoản như danh sách trả về.
  const accountOptions = useMemo(
    () =>
      accounts
        .filter((a) => a.isActive)
        .map((a, index) => ({ a, index }))
        .sort((x, y) => Number(y.a.accountType === 'CASH') - Number(x.a.accountType === 'CASH') || x.index - y.index)
        .map(({ a }) => ({
          value: a.id,
          label: a.name,
          description: [a.accountType === 'CASH' ? 'Quỹ tiền mặt' : a.accountNumber, a.balance === null ? null : `Số dư ${money(a.balance)}`].filter(Boolean).join(' · '),
        })),
    [accounts],
  );
  /** Số bản nháp của Trợ lý đã điền; chờ đủ danh mục vì mã được đối chiếu với danh mục. */
  const [filled, setFilled] = useState(0);
  const drafts = assistant?.drafts ?? [];
  const catalogsReady = !loading && (projects !== null || workspaceProblem !== null);
  useEffect(() => {
    if (!catalogsReady || filled === drafts.length) return;
    const draft: Record<string, unknown> = Object.assign({}, ...drafts.slice(filled));
    const patch = assistantPatch(draft, { reasonId: reasonOptions, accountId: accountOptions, allocation: projectOptions });
    setForm((current) => ({ ...current, ...patch }));
    setFilled(drafts.length);
  }, [catalogsReady, drafts.length]);

  /**
   * Hoá đơn vừa đính kèm (chưa lưu) ở form phiếu chi: Trợ lý đọc từng tệp, mã điền các ô còn trống. Không ghi gì vào máy chủ;
   * Trợ lý tắt, bận hay lỗi thì form vẫn như thường. Hàng đợi nằm trong ref theo từng tệp, chỉ dừng khi đóng form.
   */
  const reads = useRef({
    files: new Map<File, InvoiceRead>(),
    queue: [] as File[],
    busy: false,
    started: 0,
    seq: 0,
    documents: [] as InvoiceFillDocument[],
    mounted: false,
  });
  const [readStates, setReadStates] = useState<ReadonlyMap<File, InvoiceReadState>>(new Map());
  /** Tệp đang chờ ở lần vẽ gần nhất: kết quả của tệp đã gỡ hay đã tải lên thì bỏ. */
  const pendingNow = useRef(pendingFiles);
  pendingNow.current = pendingFiles;
  const publishReads = () => {
    if (reads.current.mounted) setReadStates(new Map([...reads.current.files].map(([file, read]) => [file, read.state])));
  };
  useEffect(() => {
    const book = reads.current;
    book.mounted = true;
    return () => {
      book.mounted = false;
      for (const read of book.files.values()) read.stop?.();
    };
  }, []);

  function applyInvoices(fileKey: string, fileName: string, documents: readonly FinanceExtractDocument[]) {
    const book = reads.current;
    book.documents = [...book.documents, ...documents.map((document) => ({ ...document, fileKey, fileName }))];
    const { draft, marks } = invoiceDraft(book.documents);
    const patch = assistantPatch(draft, { reasonId: [], accountId: [], allocation: [] });
    setForm((current) => {
      const filled = fillEmpty(current, patch, current.owned, marks);
      return { ...filled.form, owned: filled.owned };
    });
  }

  function readNextInvoice() {
    const book = reads.current;
    if (book.busy || !book.mounted) return;
    const file = book.queue.shift();
    if (!file) return;
    const read = book.files.get(file);
    if (!read || read.state !== 'queued') {
      readNextInvoice();
      return;
    }
    book.busy = true;
    read.state = 'reading';
    publishReads();
    read.stop = askAssistantFile(INVOICE_EXTRACT, file, (reply) => {
      book.busy = false;
      read.stop = undefined;
      if (read.state === 'reading' && pendingNow.current.includes(file)) {
        const documents = reply.status === 'ready' && Array.isArray(reply.documents) ? reply.documents : null;
        read.state = documents ? 'read' : 'none';
        if (documents) applyInvoices(read.key, file.name, documents);
      }
      publishReads();
      readNextInvoice();
    });
  }

  const canReadInvoices = kind === 'PAYMENT' && !assistant && !source && !locked && !loading;
  useEffect(() => {
    if (!canReadInvoices) return;
    const book = reads.current;
    const accepted: File[] = [];
    for (const file of pendingFiles) {
      if (book.files.has(file)) continue;
      const readable =
        INVOICE_READ_TYPES.test(file.name) && file.size > 0 && file.size <= MAX_ATTACHMENT_BYTES && book.started < INVOICE_READ_MAX;
      book.seq += 1;
      const read: InvoiceRead = { key: `tep-${book.seq}`, state: readable ? 'queued' : 'none' };
      book.files.set(file, read);
      if (readable) {
        book.started += 1;
        accepted.push(file);
      }
    }
    if (!accepted.length) return;
    void loadAssistantEnabled().then((enabled) => {
      if (!book.mounted) return;
      if (!enabled) {
        for (const file of accepted) {
          const read = book.files.get(file);
          if (read) read.state = 'none';
        }
        return;
      }
      book.queue.push(...accepted);
      readNextInvoice();
    });
  }, [pendingFiles, canReadInvoices]);

  /** Bấm Lưu: tạm dừng mọi lượt đọc đang chạy hay đang chờ, để kết quả về sau không điền vào phiếu đã lưu. */
  function pauseInvoiceReads() {
    const book = reads.current;
    for (const read of book.files.values()) {
      if (read.state !== 'reading' && read.state !== 'queued') continue;
      read.stop?.();
      read.stop = undefined;
      read.state = 'paused';
    }
    book.queue.length = 0;
    book.busy = false;
    publishReads();
  }

  /** Lưu xong mà vẫn ở form: tệp tạm dừng còn chờ (lưu lỗi, tải lên lỗi) thì đọc tiếp; tệp đã tải lên thì thôi hẳn. */
  function resumeInvoiceReads(stillPending: readonly File[]) {
    const book = reads.current;
    for (const [file, read] of book.files) {
      if (read.state !== 'paused') continue;
      read.state = stillPending.includes(file) ? 'queued' : 'none';
      if (read.state === 'queued') book.queue.push(file);
    }
    publishReads();
    readNextInvoice();
  }

  /** Gỡ tệp đang chờ: thôi đọc, bỏ dấu của tệp, giữ giá trị đã điền. */
  function removePending(index: number) {
    const file = pendingFiles[index];
    const book = reads.current;
    const read = file ? book.files.get(file) : undefined;
    if (read) {
      if (read.state === 'reading') {
        read.stop?.();
        read.stop = undefined;
        book.busy = false;
      }
      read.state = 'none';
      book.documents = book.documents.filter((document) => document.fileKey !== read.key);
      setForm((current) => (current.owned ? { ...current, owned: dropFileMarks(current.owned, read.key) } : current));
      publishReads();
      readNextInvoice();
    }
    setPendingFiles((current) => current.filter((_, i) => i !== index));
  }
  const assistantMarks = liveOwned(form, form.owned);

  const total = config.hasLines ? financeLinesTotal(form.lines) : form.amount;
  const includedTax = form.taxIncluded ? financeIncludedTax(total, form.taxRate) : 0;
  const accountType = accounts.find((a) => a.id === form.accountId)?.accountType ?? null;
  /** Trường bắt buộc còn thiếu, đúng luật máy chủ dùng khi gửi duyệt / duyệt ghi sổ (lưu nháp thì vẫn được). */
  const missing: FinanceRequiredField[] = config.hasLines
    ? financeMissingFields({
        kind,
        voucherDate: form.voucherDate,
        postingDate: form.postingDate,
        content: form.content,
        totalAmount: total,
        reasonId: form.reasonId,
        accountId: form.accountId,
        accountType,
        counterpartyGroupId: form.counterpartyGroupId,
        counterpartyName: form.counterpartyName,
        counterpartyAccountNo: form.counterpartyAccountNo,
        counterpartyBank: form.counterpartyBank,
        hasAllocation: Boolean(form.allocProjectId),
        allocationRequired: projectRequired,
      })
    : [];
  const missingError = (field: FinanceRequiredField) => (showMissing && missing.includes(field) ? 'Chưa nhập: bắt buộc để duyệt ghi sổ' : null);

  /**
   * Lưu phiếu, tải các tệp đang chờ, rồi gửi duyệt nếu phiếu chưa sang trạng thái chờ duyệt. Tệp phải lên TRƯỚC khi gửi
   * duyệt vì phiếu đã gửi duyệt không còn nhận tệp. Tải tệp lỗi thì dừng tại form (phiếu đã lưu, tệp lỗi còn trong danh
   * sách để thử lại) và không gửi duyệt. Sửa phiếu đang chờ duyệt (trực tiếp) hoặc bị từ chối thì máy chủ đã tự chuyển
   * thẳng về chờ duyệt trong lần lưu (PUT) nên không cần gọi thêm — chỉ phiếu còn ở dạng nháp mới cần gọi gửi duyệt riêng.
   */
  async function save() {
    const problem = config.hasLines ? allocationProblem(form) : null;
    if (problem) {
      setError(problem);
      return;
    }
    pauseInvoiceReads();
    /** Tệp còn chờ sau lần lưu này: tới bước tải lên thì chỉ còn tệp tải lỗi. */
    let stillPending: readonly File[] = pendingFiles;
    setSaving(true);
    setError(null);
    setWarning(null);
    setShowMissing(true);
    const body = buildRequest(kind, form, revision);
    try {
      const saved = savedId
        ? await financePut<FinanceVoucher>(`/vouchers/${savedId}`, body)
        : await financePost<FinanceVoucher>('/vouchers', body);
      setSavedId(saved.id);
      setCode(saved.code);
      setRevision(saved.revision);

      const failed: { file: File; message: string }[] = [];
      const uploaded: FinanceVoucherAttachment[] = [];
      for (const file of pendingFiles) {
        try {
          uploaded.push(await uploadFinanceAttachment(saved.id, file));
        } catch (e) {
          failed.push({ file, message: financeErrorMessage(e, `${file.name}: không tải lên được.`) });
        }
      }
      if (uploaded.length) setSavedFiles((current) => [...current, ...uploaded]);
      const failedFiles = failed.map((item) => item.file);
      stillPending = failedFiles;
      setPendingFiles(failedFiles);
      if (failed.length) {
        setError(`Phiếu ${saved.code} đã được lưu nhưng ${failed.length} tệp chưa tải lên được:\n${failed.map((item) => item.message).join('\n')}`);
        return;
      }

      if (source) {
        toast.success(`Đã lưu ${saved.code}`);
        // Phiếu có nguồn còn thiếu trường: lưu được nhưng ở lại form, báo rõ trường cần bổ sung trước khi ghi sổ.
        const left = saved.missingFields ?? missing;
        if (left.length) {
          setWarning(`Đã lưu ${saved.code}. Chưa ghi sổ được: ${financeMissingFieldsMessage(kind, left)} Bổ sung các ô được đánh dấu rồi lưu lại.`);
          postModuleEmbedMessage(MODULE_EMBED_MESSAGE.changed);
          return;
        }
      } else {
        if (saved.status !== 'PENDING') {
          try {
            await financePost<FinanceVoucher>(`/vouchers/${saved.id}/submit`);
          } catch (e) {
            // Chưa đủ điều kiện gửi duyệt: phiếu đã lưu nháp; ở lại form, cảnh báo đúng các trường còn thiếu (máy chủ kiểm cùng luật).
            if (!(e instanceof FinanceApiError && e.code === 'FINANCE_SUBMIT_INVALID')) throw e;
            toast.success(`Đã lưu nháp ${saved.code}`);
            setWarning(`Đã lưu nháp ${saved.code} nhưng chưa gửi duyệt được. ${financeErrorMessage(e)} Bổ sung các ô được đánh dấu rồi bấm Gửi duyệt lại.`);
            postModuleEmbedMessage(MODULE_EMBED_MESSAGE.changed);
            return;
          }
        }
        toast.success(`Đã gửi duyệt ${saved.code}`);
      }
      postModuleEmbedMessage(MODULE_EMBED_MESSAGE.changed);
      if (assistant) reportSaved(saved.id, saved.code);
      else router.push(`${basePath}/${saved.id}`);
    } catch (e) {
      setError(financeErrorMessage(e));
    } finally {
      setSaving(false);
      resumeInvoiceReads(stillPending);
    }
  }

  const reportSaved = (voucherId: string, label: string, message?: string) =>
    assistant?.report('saved', { id: voucherId, label, href: `/modules/finance${config.path}/${voucherId}`, message });

  function cancel() {
    if (!assistant) router.push(embedded && (id || fromId) ? `${basePath}/${id ?? fromId}` : config.path);
    else if (savedId) reportSaved(savedId, code, 'Phiếu đã lưu nháp, chưa gửi duyệt.');
    else assistant.report('cancelled');
  }

  /** Ảnh dán/thả vào Ghi chú đi thẳng sang Đính kèm (tải lên khi lưu), cùng kiểm tra định dạng/dung lượng/số lượng. */
  function addPastedImages(files: File[]) {
    const stamp = Date.now();
    const named = files.map((file, index) => {
      // Ảnh dán từ clipboard thường tên "image.png" cho mọi lần: đặt tên riêng để phân biệt trong danh sách.
      const ext = file.type.split('/')[1]?.replace('jpeg', 'jpg') || 'png';
      return new File([file], `anh-dan-${stamp}-${index + 1}.${ext}`, { type: file.type });
    });
    const problems = named.map((file) => attachmentProblem(file)).filter((p): p is string => Boolean(p));
    const valid = named.filter((file) => !attachmentProblem(file));
    const room = MAX_ATTACHMENTS - savedFiles.length - pendingFiles.length;
    if (valid.length > room) problems.push(`Mỗi phiếu đính kèm tối đa ${MAX_ATTACHMENTS} tệp.`);
    setError(problems.length ? problems.join('\n') : null);
    if (valid.length && room > 0) setPendingFiles((current) => [...current, ...valid.slice(0, room)]);
  }

  async function removeSaved(file: FinanceVoucherAttachment) {
    if (!savedId) return;
    try {
      await removeFinanceAttachment(savedId, file.id);
      setSavedFiles((current) => current.filter((item) => item.id !== file.id));
    } catch (e) {
      setError(financeErrorMessage(e));
    }
  }

  if (loading || (assistant && !filled)) return <div role="status" className="p-8 text-sm text-slate-500">Đang tải biểu mẫu…</div>;
  if (locked)
    return (
      <div role="alert" className="m-4 rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
        {source
          ? 'Phiếu tạo từ hồ sơ quy trình: chỉ kế toán đang được giao bước Tài chính mới nhập được.'
          : 'Phiếu này không còn sửa được (đã gửi duyệt hoặc đã xử lý).'}{' '}
        <button type="button" className="font-semibold underline" onClick={() => router.push(`${basePath}/${id}`)}>
          Xem phiếu
        </button>
      </div>
    );

  const saveButton = (
    <Button type="button" disabled={saving} onClick={() => void save()}>
      {source ? 'Lưu' : 'Gửi duyệt'}
    </Button>
  );
  const cancelButton = (
    <Button
      type="button"
      variant="outline"
      disabled={saving}
      onClick={cancel}
    >
      Hủy bỏ
    </Button>
  );

  /** Card Trợ lý hẹp: ô ngắn xếp hai cột cho form đỡ dài. */
  const cardColumns = assistant ? ' grid-cols-2' : '';

  // Tệp kéo vào form mà thả trượt ra ngoài ô "Đính kèm": không để trình duyệt mở tệp (mất dữ liệu đang nhập).
  return (
    <div className="flex h-full min-h-0 flex-col" {...fileDropGuardProps}>
      {embedded ? null : (
        <header className="flex items-center justify-between border-b border-slate-200 bg-white px-5 py-3">
          <h1 className="text-lg font-semibold text-slate-900">{id ? `Sửa ${config.singular}` : config.createTitle}</h1>
        </header>
      )}

      {/* Trong popup: nền trắng, không thẻ bao quanh biểu mẫu (popup đã là khung, không để thẻ lồng thẻ). */}
      <div className={embedded ? 'min-h-0 flex-1 overflow-y-auto bg-white px-5 pb-4' : 'min-h-0 flex-1 overflow-y-auto bg-slate-50 p-4'}>
        <div
          className={
            embedded ? 'w-full' : 'mx-auto max-w-4xl rounded-xl border border-slate-200 bg-white px-5 shadow-sm'
          }
        >
          <ErrorBanner message={error} />
          {warning ? (
            <div role="alert" aria-label="Phiếu còn thiếu thông tin" className="mt-4 whitespace-pre-line rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
              {warning}
            </div>
          ) : null}
          {source ? (
            <p role="note" className="mt-4 rounded-lg border border-sky-200 bg-sky-50 p-3 text-sm text-sky-900">
              Phiếu tạo từ hồ sơ {source.instanceCode}
              {source.definitionName ? ` (${source.definitionName})` : ''}
              {source.allocation
                ? `, phiếu ${source.allocation.index}/${source.allocation.count} cho dự án ${source.allocation.projectCode ?? ''}${source.allocation.projectName ? ` - ${source.allocation.projectName}` : ''}`
                : ''}
              .
            </p>
          ) : null}

          <FormSection title="Thông tin chung">
            <div className={`grid gap-3 sm:grid-cols-3${cardColumns}`}>
              <Field label={config.codeLabel}>{(fieldId) => <Input id={fieldId} value={code} disabled readOnly />}</Field>
              <Field label={config.dateLabel} required locked={fromSource('voucherDate')} missing={missingError('voucherDate')}>
                {(fieldId) => <DatePickerInput id={fieldId} value={form.voucherDate} disabled={fromSource('voucherDate')} onChange={(value) => set('voucherDate', value)} />}
              </Field>
              <Field label="Ngày hạch toán" required missing={missingError('postingDate')}>
                {(fieldId) => <DatePickerInput id={fieldId} value={form.postingDate} onChange={(value) => set('postingDate', value)} />}
              </Field>
            </div>
            <div className={`mt-3 grid gap-3 sm:grid-cols-2${cardColumns}`}>
              <Field
                label={config.contentLabel}
                required
                className="col-span-full"
                locked={fromSource('content')}
                missing={missingError('content')}
                badge={<AssistantMark mark={assistantMarks.content?.mark} />}
              >
                {(fieldId) => (
                  <Input id={fieldId} value={form.content} disabled={fromSource('content')} placeholder={config.contentPlaceholder} maxLength={500} onChange={(e) => set('content', e.target.value)} />
                )}
              </Field>

              {config.hasLines ? (
                <>
                  <Field label={config.reasonLabel} required missing={missingError('reason')}>
                    {(fieldId) => <SearchableSelect name={fieldId} options={reasonOptions} value={form.reasonId} onChange={(v) => set('reasonId', v)} placeholder={`Chọn ${config.reasonLabel.toLowerCase()}`} clearable height={32} />}
                  </Field>
                  <Field label={config.accountLabel} required missing={missingError('account')}>
                    {(fieldId) => <SearchableSelect name={fieldId} options={accountOptions} value={form.accountId} onChange={(v) => set('accountId', v)} placeholder={`Chọn ${config.accountLabel.toLowerCase()}`} clearable height={32} />}
                  </Field>
                  <Field label={config.counterpartyLabel}>
                    {(fieldId) => <SearchableSelect name={fieldId} options={groupOptions} value={form.counterpartyGroupId} onChange={(v) => set('counterpartyGroupId', v)} placeholder={`Chọn ${config.counterpartyLabel.toLowerCase()}`} clearable height={32} />}
                  </Field>
                  <Field
                    label={config.personLabel}
                    locked={fromSource('counterpartyName')}
                    badge={<AssistantMark mark={assistantMarks.counterpartyName?.mark} />}
                  >
                    {(fieldId) => (
                      <Input id={fieldId} value={form.counterpartyName} disabled={fromSource('counterpartyName')} maxLength={255} onChange={(e) => set('counterpartyName', e.target.value)} />
                    )}
                  </Field>
                  <Field
                    label={config.personAccountLabel}
                    locked={fromSource('counterpartyAccountNo')}
                  >
                    {(fieldId) => (
                      <Input id={fieldId} value={form.counterpartyAccountNo} disabled={fromSource('counterpartyAccountNo')} maxLength={60} onChange={(e) => set('counterpartyAccountNo', e.target.value)} />
                    )}
                  </Field>
                  <Field label={config.personBankLabel} locked={fromSource('counterpartyBank')}>
                    {(fieldId) => (
                      <Input id={fieldId} value={form.counterpartyBank} disabled={fromSource('counterpartyBank')} maxLength={120} onChange={(e) => set('counterpartyBank', e.target.value)} />
                    )}
                  </Field>
                  <Field
                    label="Hạch toán nội bộ (dự án)"
                    className={assistant ? 'col-span-full' : undefined}
                    required={projectRequired}
                    locked={fromSource('allocation')}
                    missing={missingError('allocation')}
                    hint={workspaceHint}
                  >
                    {(fieldId) => (
                      <SearchableSelect
                        disabled={fromSource('allocation')}
                        name={fieldId}
                        options={projectOptions}
                        value={form.allocProjectId}
                        onChange={(v) => setForm((current) => ({ ...current, allocProjectId: v, allocType: v ? 'PROJECT' : '' }))}
                        placeholder={projectRequired ? 'Chọn dự án' : 'Không hạch toán'}
                        searchPlaceholder="Gõ mã hoặc tên dự án"
                        emptyText={workspaceProblem ?? 'Không có dự án nào'}
                        clearable
                        height={32}
                      />
                    )}
                  </Field>
                </>
              ) : (
                <>
                  <Field label="Số tiền" required>{(fieldId) => <MoneyInput id={fieldId} value={form.amount} onChange={(v) => set('amount', v)} />}</Field>
                  <span className="hidden sm:block" />
                  <Field label={config.accountLabel} required>
                    {(fieldId) => <SearchableSelect name={fieldId} options={accountOptions} value={form.accountId} onChange={(v) => set('accountId', v)} placeholder="Chọn tài khoản nguồn" clearable height={32} />}
                  </Field>
                  <Field label="Tài khoản đích" required>
                    {(fieldId) => (
                      <SearchableSelect name={fieldId} options={accountOptions.filter((o) => o.value !== form.accountId)} value={form.destAccountId} onChange={(v) => set('destAccountId', v)} placeholder="Chọn tài khoản đích" clearable height={32} />
                    )}
                  </Field>
                </>
              )}
            </div>
          </FormSection>

          {config.hasLines ? (
            <>
              <FormSection title={config.detailTitle}>
                <label className="mb-3 flex items-center gap-2 text-sm text-slate-700">
                  <input type="checkbox" checked={form.taxIncluded} onChange={(e) => set('taxIncluded', e.target.checked)} className="size-4 rounded border-slate-300" />
                  Bao gồm thuế
                  {form.taxIncluded ? (
                    <span className="ml-3 flex items-center gap-1 text-xs text-slate-600">
                      Thuế suất
                      <input
                        aria-label="Thuế suất (%)"
                        inputMode="decimal"
                        value={form.taxRate || ''}
                        onChange={(e) => set('taxRate', Math.min(100, Math.max(0, Number(e.target.value.replace(',', '.')) || 0)))}
                        className="h-7 w-16 rounded-md border border-slate-200 px-2 text-right"
                      />
                      %
                      <AssistantMark mark={assistantMarks.taxRate?.mark} />
                    </span>
                  ) : null}
                </label>

                <div role="table" aria-label="Chi tiết" className="grid gap-2">
                  <div role="row" data-ep-grid-head="" className="hidden grid-cols-[1fr_90px_150px_150px_28px] gap-2 px-1 text-xs font-medium text-slate-500 sm:grid">
                    <span>Diễn giải <span className="text-red-500">*</span></span>
                    <span>Số lượng <span className="text-red-500">*</span></span>
                    <span>Số tiền <span className="text-red-500">*</span></span>
                    <span>Tổng tiền</span>
                    <span />
                  </div>
                  {form.lines.map((line, index) => (
                    <div role="row" key={line.key} className="grid grid-cols-2 items-center gap-2 sm:grid-cols-[1fr_90px_150px_150px_28px]">
                      <Input aria-label={`Diễn giải dòng ${index + 1}`} className="col-span-2 sm:col-span-1" disabled={fromSource('amount')} placeholder={config.lineDescriptionPlaceholder} value={line.description} maxLength={500} onChange={(e) => patchLine(line.key, { description: e.target.value })} />
                      <input
                        aria-label={`Số lượng dòng ${index + 1}`}
                        inputMode="decimal"
                        disabled={fromSource('amount')}
                        value={line.quantity || ''}
                        onChange={(e) => patchLine(line.key, { quantity: Number(e.target.value.replace(',', '.')) || 0 })}
                        className="h-8 w-full rounded-lg border border-slate-200 px-2.5 text-right text-sm disabled:cursor-not-allowed disabled:bg-slate-100 disabled:opacity-60"
                      />
                      <MoneyInput aria-label={`Số tiền dòng ${index + 1}`} disabled={fromSource('amount')} value={line.unitAmount} onChange={(v) => patchLine(line.key, { unitAmount: v })} />
                      <div aria-label={`Thành tiền dòng ${index + 1}`} className="flex h-8 items-center justify-end gap-1 rounded-lg bg-slate-50 px-2.5 text-sm tabular-nums text-slate-700">
                        <AssistantMark mark={assistantMarks.lines?.marks[index]} />
                        {money(financeLineTotal(line.quantity, line.unitAmount))}
                      </div>
                      <button
                        type="button"
                        aria-label={`Xoá dòng ${index + 1}`}
                        disabled={form.lines.length === 1 || fromSource('amount')}
                        onClick={() => set('lines', form.lines.filter((l) => l.key !== line.key))}
                        className="flex size-7 items-center justify-center rounded-md text-slate-500 hover:bg-red-50 hover:text-red-600 disabled:opacity-30"
                      >
                        <Trash2 className="size-4" aria-hidden />
                      </button>
                    </div>
                  ))}
                </div>
                <div className="mt-2 flex items-center justify-between">
                  {fromSource('amount') ? (
                    <span className="flex items-center gap-1 text-xs text-slate-500">
                      <Lock className="size-3" aria-hidden /> Dòng chi tiết và số tiền lấy từ hồ sơ
                    </span>
                  ) : (
                    <Button type="button" variant="outline" size="sm" onClick={() => set('lines', [...form.lines, blankLine()])}>
                      <Plus aria-hidden /> Thêm dòng
                    </Button>
                  )}
                  <div className="text-right text-sm">
                    <div className="font-semibold text-slate-900">Tổng tiền: <span data-testid="voucher-total" className="tabular-nums">{money(total)}</span></div>
                    {missingError('amount') ? (
                      <p className="text-xs font-medium text-amber-700">Số tiền phải lớn hơn 0 để duyệt ghi sổ</p>
                    ) : null}
                    {form.taxIncluded ? <div className="text-xs text-slate-500">Trong đó thuế: {money(includedTax)}</div> : null}
                  </div>
                </div>
              </FormSection>

              {/* Trợ lý thêm hoá đơn đầu tiên thì mở khối này ra (dựng lại một lần) để người lập thấy ngay. */}
              <FormSection key={form.owned?.offered?.length ? 'tro-ly' : 'tay'} title="Hóa đơn" defaultOpen={form.invoices.length > 0}>
                <div className="grid gap-2">
                  {form.invoices.map((invoice, index) => {
                    const invoiceMark = assistantMarks.invoices?.find((item) => item.row.key === invoice.key)?.mark;
                    return (
                    <div key={invoice.key} className="grid grid-cols-2 items-center gap-2 sm:grid-cols-[1fr_150px_150px_150px_28px]">
                      <div className="relative min-w-0">
                        <Input aria-label={`Số hoá đơn ${index + 1}`} placeholder="Số hóa đơn" className={invoiceMark ? 'pr-7' : undefined} value={invoice.invoiceNo} onChange={(e) => set('invoices', form.invoices.map((i) => (i.key === invoice.key ? { ...i, invoiceNo: e.target.value } : i)))} />
                        {invoiceMark ? (
                          <span className="absolute top-1/2 right-2 flex -translate-y-1/2">
                            <AssistantMark mark={invoiceMark} />
                          </span>
                        ) : null}
                      </div>
                      <DatePickerInput aria-label={`Ngày hoá đơn ${index + 1}`} value={invoice.invoiceDate} onChange={(v) => set('invoices', form.invoices.map((i) => (i.key === invoice.key ? { ...i, invoiceDate: v } : i)))} />
                      <Input aria-label={`Mã số thuế hoá đơn ${index + 1}`} placeholder="Mã số thuế" value={invoice.taxCode} onChange={(e) => set('invoices', form.invoices.map((i) => (i.key === invoice.key ? { ...i, taxCode: e.target.value } : i)))} />
                      <MoneyInput aria-label={`Số tiền hoá đơn ${index + 1}`} value={invoice.amount} onChange={(v) => set('invoices', form.invoices.map((i) => (i.key === invoice.key ? { ...i, amount: v } : i)))} />
                      <button type="button" aria-label={`Xoá hoá đơn ${index + 1}`} onClick={() => set('invoices', form.invoices.filter((i) => i.key !== invoice.key))} className="flex size-7 items-center justify-center rounded-md text-slate-500 hover:bg-red-50 hover:text-red-600">
                        <Trash2 className="size-4" aria-hidden />
                      </button>
                    </div>
                    );
                  })}
                </div>
                <Button type="button" variant="outline" size="sm" className="mt-2" onClick={() => set('invoices', [...form.invoices, { key: nextKey(), invoiceNo: '', invoiceDate: '', taxCode: '', amount: 0 }])}>
                  <Plus aria-hidden /> Thêm hóa đơn
                </Button>
              </FormSection>
            </>
          ) : null}

          <FormSection title="Đính kèm">
            <AttachmentsField
              voucherId={savedId}
              saved={savedFiles}
              pending={pendingFiles}
              disabled={saving}
              onAdd={(files) => setPendingFiles((current) => [...current, ...files])}
              onRemovePending={removePending}
              onRemoveSaved={(file) => void removeSaved(file)}
              onProblem={setError}
              pendingStatus={(file) => {
                const state = readStates.get(file);
                if (state === 'reading')
                  return (
                    <span className="inline-flex items-center gap-1 text-xs text-slate-500">
                      <Loader2 className="size-3 animate-spin" aria-hidden />
                      Đang đọc
                    </span>
                  );
                if (state === 'read')
                  return (
                    <span className="inline-flex items-center gap-1 text-xs text-sky-700">
                      <Sparkles className="size-3" aria-hidden />
                      Đã đọc
                    </span>
                  );
                return null;
              }}
            />
          </FormSection>

          <FormSection title="Ghi chú" defaultOpen={!assistant}>
            <NoteEditor value={form.note} onChange={(html) => set('note', html)} voucherId={savedId} disabled={saving} onProblem={setError} onPasteImages={addPastedImages} />
          </FormSection>

          <FormSection title="Đối tượng liên quan" defaultOpen={form.relatedProjectIds.length > 0}>
            <p className="mb-2 text-xs text-slate-500">Không cộng vào tổng thu chi của dự án; chỉ phần Hạch toán nội bộ được cộng.</p>
            <Field label="Thêm dự án liên quan" hint={workspaceHint}>
              {(fieldId) => (
                <SearchableSelect
                  name={fieldId}
                  options={relatedChoices}
                  value=""
                  onChange={(v) => v && set('relatedProjectIds', [...form.relatedProjectIds, v])}
                  placeholder="Chọn dự án liên quan"
                  searchPlaceholder="Gõ mã hoặc tên dự án"
                  emptyText={workspaceProblem ?? 'Không còn dự án nào để thêm'}
                  height={32}
                />
              )}
            </Field>
            {form.relatedProjectIds.length ? (
              <ul aria-label="Dự án liên quan" className="mt-2 flex flex-wrap gap-2">
                {form.relatedProjectIds.map((projectId) => (
                  <li key={projectId} className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-slate-50 py-1 pr-1 pl-3 text-xs text-slate-700">
                    {labelOfProject(projectId)}
                    <button
                      type="button"
                      aria-label={`Bỏ dự án liên quan ${labelOfProject(projectId)}`}
                      onClick={() => set('relatedProjectIds', form.relatedProjectIds.filter((id) => id !== projectId))}
                      className="flex size-5 items-center justify-center rounded-full text-slate-500 hover:bg-red-50 hover:text-red-600"
                    >
                      <X className="size-3" aria-hidden />
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </FormSection>
        </div>
      </div>

      <footer className={`flex items-center gap-2 border-t border-slate-200 bg-white px-5 py-3${embedded ? ' justify-end' : ''}`}>
        {embedded ? (
          <>
            {cancelButton}
            {saveButton}
          </>
        ) : (
          <>
            {saveButton}
            {cancelButton}
          </>
        )}
      </footer>
    </div>
  );
}
