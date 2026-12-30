'use client';

import { QuoteReviewTools } from './quote-review-tools';

import {
  QUOTE_STATUS_LABELS,
  type CustomerDetail,
  type QuoteDetail,
  type QuoteLine,
  type QuoteLineCellValue,
  type QuoteLineColumn,
  type UpdateQuoteVersionRequest,
} from '@enterprise-platform/contracts-crm';
import { Popconfirm, SearchableSelect, formatDateTime, toast } from '@enterprise-platform/shared-ui';
import { ArrowLeft, Building2, CalendarClock, Eye, FolderKanban, GitCompare, RotateCw, Trash2, Undo2, Wallet } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CrmDialog, ReadOnlyPill, StatusPill } from '../components/crm-ui';
import { useDebounced } from '../components/use-debounced';
import {
  addQuoteLine,
  addQuoteLines,
  convertQuote,
  deleteQuote,
  errorMessage,
  getCustomer,
  getQuote,
  quoteAction,
  removeQuoteLine,
  updateQuoteLine,
  updateQuoteVersion,
  type QuoteAction,
} from '../crm-api';
import { CrmReadOnlyScope, readOnlyCapabilities, useCrm } from '../crm-context';
import { CHANGE_PRICE_LIST_CONFIRM, PICK_PRICE_LIST_FIRST, todayInVietnam, usePriceLists } from '../pricing/price-list-select';
import { priceListDisplayName } from '../pricing/pricing.model';
import { QuotePriceListField } from './quote-price-list-field';
import { buildQuoteLayoutData, emptyQuoteLayoutData, quoteExportFileName } from '../quote-layout/quote-layout.data';
import { formatMoney, personName } from '../sales.model';
import styles from '../sales.module.scss';
import {
  ActionMenu,
  Callout,
  ErrorState,
  InfoItem,
  InfoList,
  LoadingState,
  MetaItem,
  PersonChip,
  TabBar,
  formatDisplayDate,
  useLeaveGuard,
  DetailHeader,
  Card,
  type MenuAction,
} from '../ui';
import { BusinessPlanPanel } from './business-plan-panel';
import { QuoteCompare } from './quote-compare';
import { FollowersPanel, GeneralFields, LinksPanel, TemplatePicker, useQuoteFormLookups, type GeneralState } from './quote-form-parts';
import { RelatedProjectsSection } from '../contracts/related-projects-panel';
import {
  buildQuoteDetailsPatch,
  generalInfoError,
  quoteDetailsOf,
  quoteFormErrorMessage,
  sameQuoteDetails,
  templateModes,
  type QuoteDetailsState,
} from './quote-form-edit.model';
import { ORDER_DISCOUNT_ANCHOR, QuoteDetailsBlock } from './quote-details-block';
import { DocumentsPanel } from '../documents';
import { canEditQuotePromotions } from '../promotions.model';
import { QuoteDocumentReferences } from './quote-document-references';
import { QuoteVolumeFilesBlock, useQuoteVolumeFiles } from './quote-volume-files';
import { QuotePromotionsPanel } from './quote-promotions-panel';
import { lineErrorsOf } from './quote-line-picker.model';
import { LineDetailsDialog, LineDialog, MaterialPicker } from './quote-line-dialogs';
import { TestinghubErrorCallout, TestinghubPill, lockedByTestinghub } from './quote-external';
import { QuoteLinesTable } from './quote-lines-table';
import { QuoteLineColumnsPanel, type ColumnsPatch } from './quote-line-columns-panel';
import type { FreeLineInput } from './quote-free-line-row';
import { useMySavedColumns, useMySavedLayout } from './use-my-saved-lines';
import { QuotePreviewPane, previewLayoutChoice } from './quote-preview-pane';
import { QUOTE_STATUS_TONE, canDeleteQuote, linesInOrder, quoteActions } from './quote.model';
import { QuoteActionBar, QuoteWorkspace, draftedDetail, generalPatch, sameGeneral, savedGeneral } from './quote-workspace';
import { QuoteSellerSection } from './quote-seller-section';
import {
  sameSeller,
  savedSeller,
  sellerErrors,
  sellerFieldErrorsOf,
  sellerPatch,
  withSellerDraft,
  type SellerField,
  type SellerState,
  organizationIdOf,
} from './quote-seller.model';
import { useSalesOrganization, useSalesOrganizations } from './use-sales-organizations';
import { QuoteApprovalFlowProgress } from '../approval-flows/approval-flow-progress';
import { useQuoteApprovalWaiting, waitingNames } from '../approval-flows/approval-waiting';
import {
  ApprovalCheckCallout,
  BUSINESS_PLAN_SECTION_ID,
  DeclineDialog,
  ReopenDialog,
  QuoteApprovalPanels,
  QuoteHistory,
  QuoteProgress,
  type QuoteDecision,
} from './quote-approval';
import { QuoteTotals } from './quote-totals';
import { BACK_TO_TASKS_LABEL, type QuotePanel } from '../tasks/tasks.model';
import local from './quote-workspace.module.scss';

export { TAX_BY_ORDER_HINT } from './quote-line-dialogs';

/** Người chỉ có quyền xem mở báo giá: nói rõ vì sao không có ô nhập và nút thao tác. */
export const QUOTE_READ_ONLY_NOTE = 'Bạn chỉ có quyền xem báo giá này. Cần quyền lập báo giá để sửa.';

/** Người ngoài phạm vi mở được vì đang đến lượt duyệt. */
export const QUOTE_APPROVER_NOTE = 'Bạn xem được báo giá này vì đang đến lượt bạn duyệt. Xử lý xong thì báo giá không còn hiển thị với bạn.';
export const QUOTE_APPROVER_LEFT_TEXT = 'Báo giá không còn chờ bạn duyệt, đã quay về danh sách.';

/** Thông báo khi thao tác xong. */
const ACTION_DONE: Readonly<Record<QuoteAction, string>> = {
  recalculate: 'Đã tính lại theo bảng giá, chính sách và giá vốn hiện tại.',
  revise: 'Đã tạo phiên bản mới ở Nháp.',
  submit: 'Đã trình duyệt, đang chờ duyệt.',
  approve: 'Đã duyệt báo giá.',
  reject: 'Đã từ chối duyệt báo giá.',
  send: 'Đã đánh dấu gửi khách.',
  accept: 'Đã ghi nhận khách chấp nhận.',
  decline: 'Đã ghi nhận khách từ chối.',
  reopen: 'Đã hoàn tác, báo giá trở lại Gửi khách.',
};

/** Trình duyệt xong thì báo theo trạng thái máy chủ trả về: được duyệt ngay hay còn chờ người duyệt. */
function submitDoneMessage(next: QuoteDetail): string {
  return next.version.status === 'APPROVED' ? 'Báo giá được duyệt ngay, có thể gửi khách.' : ACTION_DONE.submit;
}

/** Màn lập mới vừa tạo báo giá bằng nút thêm dòng: mở chọn mặt hàng ngay khi màn báo giá tải xong (plan 9.5 bước 3). */
let pickerAfterOpen: { quoteId: string; search: string } | undefined;
export function openPickerAfterLoad(quoteId: string, search = ''): void {
  pickerAfterOpen = { quoteId, search };
}

/** Đích của hộp chọn mặt hàng: thêm cuối, hoặc chèn trước một dòng (`beforeLineNo`, D3-12). */
interface PickTarget {
  readonly search: string;
  readonly beforeLineNo?: number;
}

/** Các tab phụ dưới bảng dòng hàng. */
export type QuoteSectionTab = 'plan' | 'promotions' | 'documents' | 'related' | 'history';

/**
 * Màn báo giá (T3-15, T3-16): dòng hàng lấy từ danh mục Kho kèm tồn khả dụng, chính sách đã áp từng dòng, giá vốn ước
 * tính và biên; cảnh báo cần duyệt kèm lý do; gửi duyệt, duyệt, gửi khách, khách chấp nhận hoặc từ chối; xem phiên bản
 * cũ (chỉ đọc), so sánh hai phiên bản, lịch sử duyệt.
 *
 * Bố cục: đầu trang (mã, trạng thái, phiên bản, khách, người phụ trách, hiệu lực, tổng tiền, nút thao tác), thanh tiến
 * độ, khối duyệt (báo giá, PAKD đang chờ duyệt hoặc vừa bị từ chối), rồi khung 2 cột `QuoteWorkspace` (plan 9.4): trái nhập liệu (tổ chức, thông tin chung, dòng hàng, các tab PAKD, khuyến
 * mãi, tài liệu, liên quan, lịch sử), phải xem trước theo mẫu cùng thanh Huỷ / Lưu / Trình duyệt / Đã gửi khách.
 */
export function QuoteEditor({
  quoteId,
  openPanel,
  onBack,
  onBackToTasks,
  onOpenCustomer,
  onOpenOpportunity,
  onOpenOrder,
  onOpenContract,
}: {
  quoteId: string;
  /** Khối mở sẵn khi vào (mở từ việc PAKD ở trang Việc cần xử lý). */
  openPanel?: QuotePanel;
  onBack: () => void;
  /** Mở từ trang Việc cần xử lý: thêm nút quay về trang đó. */
  onBackToTasks?: () => void;
  onOpenCustomer: (id: string) => void;
  onOpenOpportunity: (id: string) => void;
  /** Mở đơn sinh khi chuyển báo giá khách chấp nhận (T4-06). */
  onOpenOrder?: (id: string) => void;
  /** Mở hợp đồng đã gắn báo giá (hợp đồng lập tay có chọn báo giá, không sinh đơn). */
  onOpenContract?: (id: string) => void;
}) {
  const { people, currentUserId, capabilities: roleCapabilities } = useCrm();
  const [detail, setDetail] = useState<QuoteDetail>();
  // Báo giá chỉ thấy nhờ phạm vi xem theo nhánh: mọi quyền ghi tắt (không sửa, trình, duyệt, xoá; máy chủ vẫn chặn 403).
  const capabilities = detail?.readOnly
    ? readOnlyCapabilities(roleCapabilities)
    : detail?.external?.origin === 'EXTERNAL'
      ? lockedByTestinghub(roleCapabilities)
      : roleCapabilities;
  const [viewing, setViewing] = useState<number>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState<PickTarget>();
  const [editingLine, setEditingLine] = useState<QuoteLine>();
  const [viewingLine, setViewingLine] = useState<QuoteLine>();
  const [declining, setDeclining] = useState(false);
  const [reopening, setReopening] = useState(false);
  const [columnsOpen, setColumnsOpen] = useState(false);
  const [comparing, setComparing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [section, setSection] = useState<QuoteSectionTab>('plan');
  /** Thông tin chung đang sửa ở cột trái; rỗng là chưa sửa (hiện bản đã lưu). */
  const [draft, setDraft] = useState<GeneralState | null>(null);
  const [generalError, setGeneralError] = useState<string>();
  /** Tổ chức báo giá đang sửa (plan 16.4); rỗng là chưa sửa. */
  const [sellerDraft, setSellerDraft] = useState<SellerState | null>(null);
  /**
   * Khối "Cập nhật thông tin báo giá" đang sửa (ngày tính giá, vận chuyển, chiết khấu và thuế tổng đơn, phí, ghi chú,
   * trường tuỳ biến), lưu chung bằng nút Lưu; rỗng là chưa sửa.
   */
  const [detailsDraft, setDetailsDraft] = useState<QuoteDetailsState | null>(null);
  const [detailsMissing, setDetailsMissing] = useState<string[]>([]);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [sellerFieldErrors, setSellerFieldErrors] = useState<Partial<Record<SellerField, string>>>({});
  const { organizations } = useSalesOrganizations();
  const [customer, setCustomer] = useState<CustomerDetail | null>(null);
  const waiting = useQuoteApprovalWaiting(detail);
  const volume = useQuoteVolumeFiles(quoteId, Boolean(detail && !detail.readOnly && (capabilities.isTenantAdmin || capabilities.canWriteQuote)));
  const lookups = useQuoteFormLookups();
  // Ô của cột thêm nhanh lưu ngay khi rời ô: xếp hàng để hai lần lưu liên tiếp luôn dùng `revision` mới nhất.
  const detailRef = useRef<QuoteDetail | undefined>(undefined);
  detailRef.current = detail;
  const cellQueue = useRef<Promise<unknown>>(Promise.resolve());
  /** Thứ tự dòng vừa kéo, hiện ngay trong lúc chờ lưu; rỗng là theo bản đã lưu. */
  const [lineOrder, setLineOrder] = useState<readonly string[] | null>(null);
  const savedLayout = useMySavedLayout(Boolean(detail && quoteActions(detail, capabilities, currentUserId).includes('edit')));
  const savedColumns = useMySavedColumns(Boolean(detail && quoteActions(detail, capabilities, currentUserId).includes('edit')));
  const { lists: priceLists, loaded: priceListsLoaded } = usePriceLists();
  /** Bảng giá vừa chọn đang chờ xác nhận (báo giá đã có dòng thì giá tính lại). */
  const [pendingPriceList, setPendingPriceList] = useState<string | null>(null);
  const [priceListError, setPriceListError] = useState<string>();
  /** Nút "Nhập Excel" do `QuoteReviewTools` dựng nhưng đặt cạnh nút "Thêm dòng" của khối dòng hàng. */
  const [importSlot, setImportSlot] = useState<HTMLSpanElement | null>(null);
  const [importReady, setImportReady] = useState(false);

  const load = useCallback(
    (versionNo?: number) =>
      getQuote(quoteId, versionNo)
        .then((next) => {
          setDetail(next);
          setError(undefined);
        })
        .catch((cause) => setError(errorMessage(cause, 'Không tải được báo giá.'))),
    [quoteId],
  );

  useEffect(() => {
    void load(viewing);
  }, [load, viewing]);

  /**
   * Tải lại sau khi duyệt hoặc khi hồ sơ đã đổi. Người chỉ xem được vì đang đến lượt duyệt mà máy chủ trả 404 là đã hết
   * lượt: quay về danh sách thay vì giữ màn cũ hay báo không tìm thấy. Vừa tự ghi quyết định (`decided`) thì đã có
   * thông báo kết quả, không báo thêm câu nữa đè lên.
   */
  function reloadAfterDecision(decided = false): void {
    if (!detail?.approverOnly) {
      void load(viewing);
      return;
    }
    getQuote(quoteId, viewing).then(setDetail, (cause) => {
      if ((cause as { statusCode?: number } | null)?.statusCode !== 404) {
        toast.error(errorMessage(cause, 'Không tải được báo giá.'));
        return;
      }
      if (!decided) toast.success(QUOTE_APPROVER_LEFT_TEXT);
      (onBackToTasks ?? onBack)();
    });
  }

  // Đổi phiên bản đang xem thì bỏ phần đang sửa (phiên bản cũ chỉ đọc).
  useEffect(() => {
    setDraft(null);
    setGeneralError(undefined);
    setSellerDraft(null);
    setSellerFieldErrors({});
    setDetailsDraft(null);
    setDetailsMissing([]);
  }, [viewing]);

  // Công ty không dùng PAKD và phiên bản chưa có PAKD: ẩn cả tab.
  const planHidden = detail?.businessPlanGate?.mode === 'OFF' && !detail.businessPlan;
  const planBlocker = detail?.businessPlanGate?.blocker ?? undefined;

  /** Sang tab Phương án kinh doanh rồi cuộn tới. */
  const openBusinessPlan = useCallback(() => {
    setSection('plan');
    window.setTimeout(() => document.getElementById(BUSINESS_PLAN_SECTION_ID)?.scrollIntoView?.({ block: 'start', behavior: 'smooth' }), 0);
  }, []);

  const loadedId = detail?.id;
  // Mở từ việc PAKD: cuộn tới tab PAKD khi báo giá tải xong.
  useEffect(() => {
    if (loadedId && openPanel === 'business-plan') openBusinessPlan();
  }, [loadedId, openPanel, openBusinessPlan]);

  const hasPriceList = Boolean(detail?.version.priceListId);
  useEffect(() => {
    // Chưa chọn bảng giá thì chưa thêm dòng được: giữ yêu cầu mở chọn mặt hàng cho tới khi có bảng giá.
    if (!loadedId || !hasPriceList || pickerAfterOpen?.quoteId !== loadedId) return;
    setPicking({ search: pickerAfterOpen.search });
    pickerAfterOpen = undefined;
  }, [loadedId, hasPriceList]);

  // Chi tiết khách cho biến `customer.*` của bố cục in; đọc lỗi thì dùng mã, tên trên báo giá.
  const customerId = detail?.customerId;
  useEffect(() => {
    if (!customerId) return undefined;
    let active = true;
    getCustomer(customerId)
      .then((next) => active && setCustomer(next))
      .catch(() => active && setCustomer(null));
    return () => {
      active = false;
    };
  }, [customerId]);

  const saved = useMemo(() => (detail ? savedGeneral(detail) : undefined), [detail]);
  const shownGeneral = draft ?? saved;
  const generalDirty = Boolean(draft && saved && !sameGeneral(draft, saved));
  const savedSellerState = useMemo(() => (detail ? savedSeller(detail) : undefined), [detail]);
  const shownSeller = sellerDraft ?? savedSellerState;
  const sellerDirty = Boolean(sellerDraft && savedSellerState && !sameSeller(sellerDraft, savedSellerState));
  const savedDetails = useMemo(() => (detail ? quoteDetailsOf(detail.version) : undefined), [detail]);
  const shownDetails = detailsDraft ?? savedDetails;
  const detailsDirty = Boolean(detailsDraft && savedDetails && !sameQuoteDetails(detailsDraft, savedDetails));
  const dirty = generalDirty || sellerDirty || detailsDirty;
  // Rời trang (tải lại, đóng tab) khi còn thay đổi chưa lưu: trình duyệt hỏi lại.
  useLeaveGuard(dirty && !busy);
  /** Chế độ chiết khấu, thuế của mẫu đang chọn trên màn (đổi mẫu chưa lưu cũng tính). */
  const shownModes = (() => {
    const templateId = (draft ?? saved)?.templateId;
    const fallback = templateModes(detail ? { discountMode: detail.version.form.discountMode, taxMode: detail.version.form.taxMode } : undefined);
    if (!templateId) return fallback;
    const chosen = lookups.templates.find((item) => item.id === templateId);
    return chosen ? templateModes(chosen) : fallback;
  })();
  // Xem trước dựng lại sau khi ngừng gõ 300 ms; riêng mẫu thì đổi ngay (bố cục lấy theo `shownGeneral.templateId`).
  const previewGeneral = useDebounced(shownGeneral, 300);
  const previewSeller = useDebounced(shownSeller, 300);
  // Logo của tổ chức vừa chọn (chưa lưu) cho xem trước; tổ chức đã lưu thì dùng `sellerLogo` của server.
  const chosenOrganization = useSalesOrganization(previewSeller ? organizationIdOf(previewSeller) : null);
  const { templates, types, fields } = lookups;
  const previewData = useMemo(() => {
    if (!detail || !previewGeneral) return undefined;
    const drafted = draftedDetail(detail, previewGeneral, { templates, types });
    return buildQuoteLayoutData({
      detail: previewSeller ? withSellerDraft(drafted, previewSeller, chosenOrganization) : drafted,
      customer,
      people,
      customFields: fields,
    });
  }, [detail, previewGeneral, previewSeller, chosenOrganization, templates, types, fields, customer, people]);

  /** Chạy một thao tác trả về báo giá mới; sau khi sửa luôn về phiên bản hiện tại. */
  async function run(work: () => Promise<QuoteDetail>, success?: string | ((next: QuoteDetail) => string)): Promise<boolean> {
    setBusy(true);
    try {
      const next = await work();
      setViewing(undefined);
      setDetail(next);
      if (success) toast.success(typeof success === 'function' ? success(next) : success);
      return true;
    } catch (cause) {
      toast.error(quoteFormErrorMessage(cause, 'Không thực hiện được thao tác.'));
      return false;
    } finally {
      setBusy(false);
    }
  }

  /** Thêm một dòng tự do (không có trong danh mục Kho); trả câu lỗi, rỗng là đã thêm. */
  async function addFreeLine(line: FreeLineInput): Promise<string | undefined> {
    const current = detailRef.current;
    if (!current) return 'Báo giá chưa tải xong.';
    setBusy(true);
    try {
      const next = await addQuoteLine(current.id, current.version.versionNo, { revision: current.version.revision, ...line });
      setViewing(undefined);
      setDetail(next);
      detailRef.current = next;
      toast.success('Đã thêm dòng tự do.');
      return undefined;
    } catch (cause) {
      return quoteFormErrorMessage(cause, 'Không thêm được dòng tự do.');
    } finally {
      setBusy(false);
    }
  }

  /**
   * Lưu ngay một phần sửa của phiên bản (ô, cột thêm nhanh, cột có sẵn); các lần lưu xếp hàng để luôn dùng `revision` mới
   * nhất. Trả câu lỗi, rỗng là đã lưu.
   */
  function saveQuickEdit(patch: Partial<Pick<UpdateQuoteVersionRequest, 'lineCells' | 'lineColumns' | 'hiddenLineColumns' | 'lineColumnOrder' | 'lineSequence'>>): Promise<string | undefined> {
    const job = cellQueue.current.then(async (): Promise<string | undefined> => {
      const current = detailRef.current;
      if (!current) return 'Báo giá chưa tải xong.';
      try {
        const next = await updateQuoteVersion(current.id, current.version.versionNo, { revision: current.version.revision, ...patch });
        detailRef.current = next;
        setViewing(undefined);
        setDetail(next);
        return undefined;
      } catch (cause) {
        return quoteFormErrorMessage(cause, 'Không lưu được thay đổi.');
      }
    });
    cellQueue.current = job;
    return job;
  }

  const changeCell = (line: QuoteLine, column: QuoteLineColumn, value: QuoteLineCellValue | null) =>
    saveQuickEdit({ lineCells: { [line.id]: { [column.id]: value } } });
  const applyColumns = (patch: ColumnsPatch) => saveQuickEdit(patch);
  /** Đổi thứ tự dòng: hiện ngay rồi lưu; lỗi thì báo và về thứ tự đã lưu. Khoá bảng tới khi lưu xong. */
  async function reorderLines(lineIds: string[]) {
    setLineOrder(lineIds);
    setBusy(true);
    try {
      const failed = await saveQuickEdit({ lineSequence: lineIds });
      if (failed) toast.error(failed);
    } finally {
      setLineOrder(null);
      setBusy(false);
    }
  }
  const closeColumns = useCallback(() => setColumnsOpen(false), []);

  const version = detail?.version;
  const actions = detail ? quoteActions(detail, capabilities, currentUserId) : [];
  const editable = actions.includes('edit');
  const canWrite = capabilities.isTenantAdmin || capabilities.canWriteQuote;
  const act = (action: QuoteAction, reason?: string) =>
    detail && version
      ? run(() => quoteAction(detail.id, version.versionNo, action, { revision: version.revision, reason }), ACTION_DONE[action])
      : Promise.resolve(false);

  /**
   * Duyệt hoặc từ chối duyệt từ khối duyệt dưới đầu trang (ý kiến là `reason`). Lỗi ném ra câu cho người dùng để khối
   * duyệt hiện ngay dưới hai nút và giữ ý kiến đang nhập.
   */
  async function decideQuote(decision: QuoteDecision, comment: string): Promise<void> {
    if (!detail || !version) return;
    setBusy(true);
    try {
      const next = await quoteAction(detail.id, version.versionNo, decision, { revision: version.revision, reason: comment || undefined });
      setViewing(undefined);
      setDetail(next);
      toast.success(ACTION_DONE[decision]);
    } catch (cause) {
      throw new Error(quoteFormErrorMessage(cause, 'Không thực hiện được thao tác.'));
    } finally {
      setBusy(false);
    }
  }

  /**
   * Lưu thông tin chung đang sửa (`PATCH` phiên bản). Trả báo giá sau khi lưu (không có gì để lưu thì trả bản hiện tại)
   * để thao tác kế tiếp dùng đúng `revision`; lỗi thì trả rỗng.
   */
  async function saveGeneral(): Promise<QuoteDetail | undefined> {
    if (!detail || !version || !saved) return undefined;
    if (!dirty) return detail;
    const general = draft ?? saved;
    const details = detailsDraft ?? savedDetails;
    const invalid = generalInfoError({ name: general.name, code: general.code, requireCode: true });
    // Trường cấu hình sẵn không còn là ô mặc định nên không ép bắt buộc khi lưu (server cũng không ép).
    const absent: string[] = [];
    const builtDetails = detailsDirty && details ? buildQuoteDetailsPatch(details, lookups.fields, shownModes) : undefined;
    const problem =
      invalid ?? (builtDetails && !builtDetails.ok ? builtDetails.error : undefined);
    setGeneralError(invalid && invalid.includes('tên') ? invalid : undefined);
    setDetailsMissing(absent);
    // Lỗi nằm ở khối thông tin thêm thì mở khối để thấy ô cần sửa.
    if (absent.length || (builtDetails && !builtDetails.ok)) setDetailsOpen(true);
    if (problem) {
      toast.error(problem);
      return undefined;
    }
    const sellerProblems = sellerDirty && sellerDraft ? sellerErrors(sellerDraft) : {};
    setSellerFieldErrors(sellerProblems);
    const firstSellerProblem = Object.values(sellerProblems)[0];
    if (firstSellerProblem) {
      toast.error(firstSellerProblem);
      return undefined;
    }
    setBusy(true);
    try {
      const next = await updateQuoteVersion(detail.id, version.versionNo, {
        ...generalPatch(detail, general),
        ...(sellerDirty && sellerDraft ? sellerPatch(sellerDraft) : {}),
        ...(builtDetails?.ok ? builtDetails.patch : {}),
      });
      setViewing(undefined);
      setDetail(next);
      setDraft(null);
      setSellerDraft(null);
      setDetailsDraft(null);
      setDetailsMissing([]);
      toast.success('Đã lưu báo giá.');
      return next;
    } catch (cause) {
      setSellerFieldErrors(sellerFieldErrorsOf(cause));
      toast.error(quoteFormErrorMessage(cause, 'Không lưu được báo giá.'));
      return undefined;
    } finally {
      setBusy(false);
    }
  }

  /** Bỏ mọi thay đổi chưa lưu (nút Huỷ đã hỏi lại). */
  function discardChanges() {
    setDraft(null);
    setGeneralError(undefined);
    setSellerDraft(null);
    setSellerFieldErrors({});
    setDetailsDraft(null);
    setDetailsMissing([]);
  }

  /** Chọn bảng giá: báo giá đã có dòng thì hỏi lại trước (đơn giá gốc của mọi dòng tính lại). */
  function choosePriceList(next: string) {
    if (!version || next === (version.priceListId ?? '')) return;
    if (version.lines.length) setPendingPriceList(next);
    else void applyPriceList(next);
  }

  /**
   * Lưu bảng giá ngay (`PATCH` phiên bản chỉ gồm `priceListId`); ô chọn đọc theo bản đã lưu nên lỗi (ví dụ
   * `PRICE_NOT_FOUND` kèm dòng) thì tự quay về bảng cũ.
   */
  async function applyPriceList(next: string) {
    if (!detail || !version) return;
    setBusy(true);
    setPriceListError(undefined);
    try {
      const updated = await updateQuoteVersion(detail.id, version.versionNo, { revision: version.revision, priceListId: next || null });
      setViewing(undefined);
      setDetail(updated);
      toast.success(version.lines.length ? 'Đã đổi bảng giá và tính lại giá các dòng.' : 'Đã chọn bảng giá.');
    } catch (cause) {
      const message = quoteFormErrorMessage(cause, 'Không đổi được bảng giá.');
      setPriceListError(message);
      toast.error(message);
    } finally {
      setBusy(false);
    }
  }

  /** Nút "Sửa % chiết khấu": mở khối thông tin báo giá và cuộn tới ô chiết khấu tổng đơn (theo mẫu đang chọn trên màn). */
  function openOrderDiscount() {
    setDetailsOpen(true);
    window.setTimeout(() => {
      const anchor = document.getElementById(ORDER_DISCOUNT_ANCHOR);
      anchor?.scrollIntoView?.({ block: 'center' });
      anchor?.querySelector<HTMLInputElement>('input:not([disabled])')?.focus();
    }, 0);
  }

  /** Trình duyệt hoặc gửi khách; có thay đổi chưa lưu thì lưu trước, lưu lỗi thì dừng (plan 9.4). */
  async function saveThen(action: 'submit' | 'send') {
    const current = await saveGeneral();
    if (!current) return;
    const target = current.version;
    await run(
      () => quoteAction(current.id, target.versionNo, action, { revision: target.revision }),
      action === 'submit' ? submitDoneMessage : ACTION_DONE[action],
    );
  }

  const canConvert = !!detail && detail.status === 'ACCEPTED' && (capabilities.isTenantAdmin || capabilities.canWriteOrder) && !!onOpenOrder;
  /** Chuyển thành hợp đồng, đơn, kế hoạch giao; đã chuyển thì trả đúng đơn lần đầu. */
  async function convert() {
    if (!detail || !onOpenOrder) return;
    setBusy(true);
    try {
      const result = await convertQuote(detail.id);
      toast.success(
        result.created
          ? `Đã tạo hợp đồng ${result.contractCode} và đơn ${result.orderCode}.`
          : `Báo giá đã chuyển thành hợp đồng ${result.contractCode} và đơn ${result.orderCode}.`,
      );
      onOpenOrder(result.orderId);
    } catch (cause) {
      toast.error(errorMessage(cause, 'Không chuyển được báo giá.'));
    } finally {
      setBusy(false);
    }
  }

  const backToTasks = onBackToTasks ? (
    <button type="button" className={styles.buttonGhost} onClick={onBackToTasks}>
      <ArrowLeft size={14} /> {BACK_TO_TASKS_LABEL}
    </button>
  ) : null;

  if (error && !detail) {
    return (
      <div className={styles.page}>
        <div className={local.backRow}>
          {backToTasks}
          <button type="button" className={styles.buttonGhost} onClick={onBack}>
            <ArrowLeft size={14} /> Danh sách báo giá
          </button>
        </div>
        <ErrorState message={error} onRetry={() => void load(viewing)} />
      </div>
    );
  }
  if (!detail || !version || !shownGeneral || !shownSeller) {
    return (
      <div className={styles.page}>
        <LoadingState lines={6} label="Đang tải báo giá" />
      </div>
    );
  }

  const isCurrent = version.versionNo === detail.currentVersion;
  const form = version.form;
  const selectedTemplate = lookups.templates.find((item) => item.id === shownGeneral.templateId);
  /** Chế độ chiết khấu theo mẫu đang chọn trên màn; mẫu không còn trong danh sách thì theo bản đã lưu. */
  const shownDiscountMode = selectedTemplate?.discountMode ?? version.form.discountMode;
  const canWriteRelated = isCurrent && canWrite;
  const quoteName = (editable ? shownGeneral.name : form.quoteName) || detail.quoteName;

  const menuActions: MenuAction[] = [
    ...(detail.versions.length > 1
      ? [{ key: 'compare', label: comparing ? 'Ẩn so sánh phiên bản' : 'So sánh phiên bản', icon: <GitCompare size={15} />, onClick: () => setComparing((value) => !value) }]
      : []),
    ...(actions.includes('reopen')
      ? [{ key: 'reopen', label: 'Hoàn tác phản hồi của khách', icon: <Undo2 size={15} />, disabled: busy, onClick: () => setReopening(true) }]
      : []),
    ...(canDeleteQuote(detail, capabilities, currentUserId)
      ? [{ key: 'delete', label: 'Xoá báo giá', icon: <Trash2 size={15} />, danger: true, divider: detail.versions.length > 1, disabled: busy, onClick: () => setDeleting(true) }]
      : []),
  ];

  const headerActions = (
    <>
      {backToTasks}
      {actions.includes('revise') ? (
        <Popconfirm
          title="Sửa báo giá?"
          description={`Phiên bản ${version.versionNo} chuyển "Đã thay thế" và giữ nguyên để đối chiếu; sửa trên phiên bản mới ở Nháp, phải duyệt lại nếu vượt ngưỡng.`}
          okText="Tạo phiên bản mới"
          cancelText="Huỷ"
          onConfirm={() => act('revise').then(() => undefined)}
        >
          <button type="button" className={styles.buttonGhost} disabled={busy}>
            Sửa (tạo phiên bản mới)
          </button>
        </Popconfirm>
      ) : null}
      {actions.includes('decline') ? (
        <button type="button" className={styles.buttonDangerGhost} disabled={busy} onClick={() => setDeclining(true)}>
          Khách từ chối
        </button>
      ) : null}
      {actions.includes('accept') ? (
        <Popconfirm
          placement="bottom-end"
          title="Ghi nhận khách chấp nhận?"
          description="Báo giá được chốt theo phiên bản này và chuyển được thành hợp đồng, đơn."
          okText="Ghi nhận"
          cancelText="Huỷ"
          onConfirm={() => act('accept').then(() => undefined)}
        >
          <button type="button" className={styles.buttonPrimary} disabled={busy}>
            Khách chấp nhận
          </button>
        </Popconfirm>
      ) : null}
      {canConvert && !detail.convertedAt ? (
        <Popconfirm
          placement="bottom-end"
          title="Chuyển thành hợp đồng và đơn?"
          description="Tạo hợp đồng mua bán, đơn bán (Nháp) cùng dòng, giá của phiên bản khách chấp nhận và một đợt giao mặc định. Mỗi báo giá chỉ chuyển một lần."
          okText="Chuyển"
          cancelText="Huỷ"
          onConfirm={() => convert()}
        >
          <button type="button" className={styles.buttonPrimary} disabled={busy}>
            Chuyển thành hợp đồng, đơn
          </button>
        </Popconfirm>
      ) : null}
      <ActionMenu actions={menuActions} />
    </>
  );

  const header = (
    <>
      <DetailHeader
        backLabel="Danh sách báo giá"
        onBack={onBack}
        code={detail.code}
        status={
          <>
            <StatusPill tone={QUOTE_STATUS_TONE[version.status]}>{QUOTE_STATUS_LABELS[version.status]}</StatusPill>
            {detail.approverOnly ? <StatusPill tone="neutral">Chỉ xem để duyệt</StatusPill> : detail.readOnly ? <ReadOnlyPill /> : null}
            <TestinghubPill link={detail.external} />
          </>
        }
        eyebrow={
          detail.versions.length > 1 ? (
            <span className={local.versionPicker}>
              <SearchableSelect
                options={detail.versions.map((entry) => ({
                  value: String(entry.versionNo),
                  label: `Phiên bản ${entry.versionNo}`,
                  description: `${QUOTE_STATUS_LABELS[entry.status]} · ${formatMoney(entry.totalAmount)}`,
                }))}
                value={String(version.versionNo)}
                clearable={false}
                height={30}
                name="Phiên bản đang xem"
                onChange={(value) => {
                  const number = Number(value);
                  setViewing(number === detail.currentVersion ? undefined : number);
                }}
              />
            </span>
          ) : (
            <span className={local.versionText}>Phiên bản {version.versionNo}</span>
          )
        }
        title={quoteName || <span className={local.untitled}>Báo giá chưa đặt tên</span>}
        meta={
          <>
            <MetaItem icon={<Building2 size={14} />} title="Khách hàng">
              {detail.approverOnly ? (
                detail.customerName
              ) : (
                <button type="button" className={styles.linkButton} onClick={() => onOpenCustomer(detail.customerId)}>
                  {detail.customerName}
                </button>
              )}
            </MetaItem>
            {detail.opportunityId ? (
              <MetaItem icon={<FolderKanban size={14} />} title="Dự án bán hàng">
                {detail.approverOnly ? (
                  detail.opportunityName
                ) : (
                  <button type="button" className={styles.linkButton} onClick={() => onOpenOpportunity(detail.opportunityId as string)}>
                    {detail.opportunityName}
                  </button>
                )}
              </MetaItem>
            ) : null}
            <MetaItem title="Người phụ trách">
              <PersonChip name={personName(people, detail.ownerUserId)} userId={detail.ownerUserId} size={20} />
            </MetaItem>
            <MetaItem icon={<CalendarClock size={14} />} title="Hiệu lực đến">
              {version.validUntil ? `Hiệu lực đến ${formatDisplayDate(version.validUntil)}` : 'Chưa đặt hạn hiệu lực'}
            </MetaItem>
            <MetaItem icon={<Wallet size={14} />} title="Tổng cộng">
              <strong className={local.metaMoney}>{formatMoney(version.totals.totalAmount)}</strong>
            </MetaItem>
          </>
        }
        actions={headerActions}
      />
      <QuoteProgress detail={detail} waiting={waiting} />
      <QuoteApprovalFlowProgress detail={detail} assignee={waitingNames(waiting, people)?.short} />
      <QuoteApprovalPanels
        detail={detail}
        waiting={waiting}
        canDecideQuote={actions.includes('approve')}
        onDecideQuote={decideQuote}
        onReload={reloadAfterDecision}
        onOpenBusinessPlan={openBusinessPlan}
      />
      {deleting ? (
        <DeleteQuoteDialog
          code={detail.code}
          viaProcedure={version.status === 'PENDING' && !!detail.procedure}
          onClose={() => setDeleting(false)}
          onConfirm={async () => {
            await deleteQuote(detail.id);
            toast.success(`Đã xoá báo giá ${detail.code}.`);
            setDeleting(false);
            onBack();
          }}
        />
      ) : null}
    </>
  );

  const conversion =
    detail.convertedAt && detail.conversion && !detail.conversion.orderId ? (
      // Gắn vào hợp đồng lập tay: không có đơn từ báo giá nên không có nút chuyển, mở hợp đồng thay cho mở đơn.
      <Callout
        tone="success"
        title="Đã gắn vào hợp đồng"
        actions={
          onOpenContract ? (
            <button type="button" className={styles.buttonGhost} onClick={() => onOpenContract(detail.conversion?.contractId as string)}>
              Mở hợp đồng
            </button>
          ) : undefined
        }
      >
        Ngày {formatDateTime(detail.convertedAt)}; đơn bán lập từ hợp đồng.
      </Callout>
    ) : canConvert && detail.convertedAt ? (
      <Callout
        tone="success"
        title="Đã chuyển thành hợp đồng và đơn bán"
        actions={
          <button type="button" className={styles.buttonGhost} disabled={busy} onClick={() => void convert()}>
            Mở đơn bán
          </button>
        }
      >
        Ngày {formatDateTime(detail.convertedAt)}.
      </Callout>
    ) : null;

  const general = (
    <Card title="Thông tin chung" aria-label="Thông tin báo giá">
      {canWrite ? null : (
        <p className={local.readOnlyNote} role="note">
          <Eye size={15} aria-hidden="true" /> {detail.approverOnly ? QUOTE_APPROVER_NOTE : QUOTE_READ_ONLY_NOTE}
        </p>
      )}
      {!isCurrent ? (
        <Callout
          tone="warning"
          actions={
            <button type="button" className={styles.buttonGhost} onClick={() => setViewing(undefined)}>
              Xem phiên bản hiện tại
            </button>
          }
        >
          Đang xem phiên bản cũ (chỉ đọc). Phiên bản hiện tại là v{detail.currentVersion}.
        </Callout>
      ) : null}
      {editable ? (
        <GeneralFields
          value={shownGeneral}
          onChange={(next) => {
            setDraft(next);
            setGeneralError(undefined);
          }}
          templates={lookups.templates}
          types={lookups.types}
          codeEditable
          generateCode={false}
          nameError={generalError}
          showTemplate={false}
          before={
            <QuotePriceListField
              lists={priceLists}
              loaded={priceListsLoaded}
              date={version.priceDate ?? todayInVietnam()}
              value={version.priceListId ?? ''}
              current={
                version.priceListId
                  ? { id: version.priceListId, code: version.priceListCode, name: version.priceListName, status: version.priceListStatus }
                  : null
              }
              disabled={busy}
              error={priceListError}
              onChange={choosePriceList}
            />
          }
        />
      ) : (
        <InfoList columns={2}>
          <InfoItem label="Tên báo giá">{form.quoteName || null}</InfoItem>
          <InfoItem label="Ngày báo giá">{formatDisplayDate(form.quoteDate)}</InfoItem>
          <InfoItem label="Mẫu báo giá">{form.templateName}</InfoItem>
          <InfoItem label="Loại báo giá">{form.quoteTypeName}</InfoItem>
          <InfoItem label="Hiệu lực đến">{formatDisplayDate(version.validUntil)}</InfoItem>
          <InfoItem label="Ngày tính giá">{formatDisplayDate(version.priceDate ?? version.pricedOn) || 'Hôm nay'}</InfoItem>
          <InfoItem label="Bảng giá">
            {version.priceListName ? (
              <>
                {priceListDisplayName(version.priceListName, version.priceListStatus)}{' '}
                {version.priceListCode ? <span className={styles.mono}>{version.priceListCode}</span> : null}
              </>
            ) : null}
          </InfoItem>
          {version.decisionReason ? <InfoItem label="Lý do">{version.decisionReason}</InfoItem> : null}
        </InfoList>
      )}
      {shownDetails ? (
        <QuoteDetailsBlock
          open={detailsOpen}
          onToggle={() => setDetailsOpen((value) => !value)}
          editable={editable}
          value={shownDetails}
          onChange={(next) => {
            setDetailsDraft(next);
            setDetailsMissing([]);
          }}
          fields={lookups.fields}
          missing={detailsMissing}
          modes={shownModes}
          version={version}
        />
      ) : null}
    </Card>
  );

  const activeSection: QuoteSectionTab = planHidden && section === 'plan' ? 'promotions' : section;

  const sectionTabs = (
    <Card className={local.sectionsCard} aria-label="Thông tin thêm của báo giá">
      <TabBar<QuoteSectionTab>
        aria-label="Thông tin thêm của báo giá"
        value={activeSection}
        onChange={setSection}
        tabs={[
          { id: 'plan', label: 'Phương án kinh doanh', hidden: planHidden },
          { id: 'promotions', label: 'Khuyến mãi', count: version.promotions?.length || undefined },
          // Tài liệu chưa mở theo phạm vi xem theo nhánh: báo giá chỉ xem thì ẩn.
          { id: 'documents', label: 'Tài liệu', hidden: detail.readOnly === true },
          // Người theo dõi, đối tượng và dự án liên quan là bản ghi khác: người chỉ xem để duyệt không thấy.
          { id: 'related', label: 'Liên quan', hidden: detail.approverOnly === true },
          { id: 'history', label: 'Lịch sử', count: detail.history.length || undefined },
        ]}
      />
      <div role="tabpanel" id={activeSection === 'plan' ? BUSINESS_PLAN_SECTION_ID : `quote-section-${activeSection}`} aria-label={sectionLabel(activeSection)} className={local.tabPanel}>
        {activeSection === 'plan' ? <BusinessPlanPanel detail={detail} onChanged={() => void load(viewing)} /> : null}
        {activeSection === 'promotions' ? (
          <QuotePromotionsPanel
            quoteId={detail.id}
            opportunityId={detail.opportunityId}
            versionNo={version.versionNo}
            revision={version.revision}
            applied={version.promotions ?? []}
            editable={canEditQuotePromotions(version.status, isCurrent, canWrite)}
            onSaved={() => void load(viewing)}
          />
        ) : null}
        {activeSection === 'documents' && !detail.readOnly ? (
          <div className={local.stack}>
            <DocumentsPanel entityType="quote" entityId={detail.id} showTitle onCountChange={volume.refresh} />
            <QuoteVolumeFilesBlock volume={volume} />
            <QuoteDocumentReferences quoteId={detail.id} canWrite={capabilities.isTenantAdmin || capabilities.canWriteDocument} />
          </div>
        ) : null}
        {activeSection === 'related' ? (
          <div className={local.relatedGrid}>
            <section aria-label="Người theo dõi">
              <h3 className={local.blockTitle}>Người theo dõi</h3>
              <FollowersPanel quoteId={detail.id} editable={canWriteRelated} />
            </section>
            <section aria-label="Đối tượng liên quan">
              <h3 className={local.blockTitle}>Đối tượng liên quan</h3>
              <LinksPanel quoteId={detail.id} editable={canWriteRelated} />
            </section>
            <RelatedProjectsSection
              kind="crm.quote"
              objectId={detail.id}
              frame={(panel) => (
                <section aria-label="Dự án liên quan">
                  <h3 className={local.blockTitle}>Dự án liên quan</h3>
                  {panel}
                </section>
              )}
            />
          </div>
        ) : null}
        {activeSection === 'history' ? <QuoteHistory detail={detail} waiting={waiting} /> : null}
      </div>
    </Card>
  );

  const left = (
    <>
      {isCurrent && !detail.readOnly && detail.external?.origin !== 'EXTERNAL' ? (
        <QuoteReviewTools key={detail.id} detail={detail} busy={busy} dirty={dirty} editable={editable}
          sent={version.status==='SENT' && actions.includes('revise')} run={run}
          importSlot={importSlot} onImportReady={setImportReady} />
      ) : null}
      <ApprovalCheckCallout detail={detail} onOpenBusinessPlan={planHidden ? undefined : openBusinessPlan} />
      <TestinghubErrorCallout link={detail.external} />
      {conversion}
      <QuoteSellerSection
        value={shownSeller}
        onChange={(next) => {
          setSellerDraft(next);
          setSellerFieldErrors({});
        }}
        editable={editable}
        organizations={organizations}
        organizationName={form.organizationName}
        errors={sellerFieldErrors}
      />
      {general}
      {comparing ? <QuoteCompare detail={detail} /> : null}
      <QuoteLinesTable
        title={`Dòng hàng · phiên bản ${version.versionNo}`}
        lines={lineOrder ? linesInOrder(version.lines, lineOrder) : version.lines}
        priceParts={version.priceParts}
        costHidden={Boolean(version.costHidden)}
        editable={editable}
        busy={busy}
        addBlockedText={editable && !version.priceListId ? PICK_PRICE_LIST_FIRST : undefined}
        emptyText={editable ? 'Chưa có dòng nào.' : 'Không có dòng nào.'}
        extra={
          editable ? (
            <Popconfirm
              title="Tính lại giá?"
              description="Đơn giá các dòng được tính lại theo bảng giá, chính sách và giá vốn hiện tại."
              okText="Đồng ý tính lại"
              cancelText="Huỷ"
              okType="primary"
              onConfirm={() => act('recalculate').then(() => undefined)}
            >
              <button type="button" className={styles.buttonGhost} disabled={busy} title="Tính lại theo bảng giá, chính sách và giá vốn hiện tại">
                <RotateCw size={14} aria-hidden="true" /> Tính lại giá
              </button>
            </Popconfirm>
          ) : undefined
        }
        discount={{
          // Theo mẫu đang chọn trên màn (đổi mẫu chưa lưu cũng tính).
          enabled: shownDiscountMode === 'ORDER',
          hint: shownDiscountMode === 'ORDER' ? undefined : 'Mẫu báo giá này tính chiết khấu theo dòng.',
          onOpen: openOrderDiscount,
        }}
        lineColumns={form.lineColumns}
        taxByOrder={form.taxMode === 'ORDER'}
        onCellChange={editable ? changeCell : undefined}
        hiddenColumns={form.hiddenLineColumns}
        columnOrder={form.lineColumnOrder}
        onManageColumns={editable ? () => setColumnsOpen((open) => !open) : undefined}
        columnsPanel={
          columnsOpen ? (
            <QuoteLineColumnsPanel
              order={form.lineColumnOrder}
              columns={form.lineColumns}
              hidden={form.hiddenLineColumns}
              costHidden={Boolean(version.costHidden)}
              savedLayout={savedLayout.items}
              legacySaved={savedColumns.columns}
              onApply={applyColumns}
              onSaveLayout={savedLayout.save}
              onClose={closeColumns}
            />
          ) : undefined
        }
        importSlot={<span ref={setImportSlot} style={{ display: 'contents' }} />}
        importAvailable={importReady}
        onAddFree={editable ? addFreeLine : undefined}
        onAdd={(search) => setPicking({ search })}
        onInsert={(line) => setPicking({ search: '', beforeLineNo: line.lineNo })}
        onEdit={setEditingLine}
        onView={setViewingLine}
        onRemove={(row) => run(() => removeQuoteLine(detail.id, version.versionNo, row.id, version.revision), 'Đã bỏ dòng.')}
        onReorder={editable ? (lineIds) => void reorderLines(lineIds) : undefined}
        note={
          form.discountMode === 'ORDER' || form.taxMode === 'ORDER' ? (
            <p className={local.hint}>
              Mẫu {form.templateName ?? ''}: {form.discountMode === 'ORDER' ? 'chiết khấu tính theo tổng đơn' : 'chiết khấu tính theo dòng'},{' '}
              {form.taxMode === 'ORDER' ? 'thuế tính theo tổng đơn' : 'thuế tính theo dòng'}.
            </p>
          ) : undefined
        }
      >
        <QuoteTotals version={version} />
      </QuoteLinesTable>
      {sectionTabs}
    </>
  );

  return (
    <CrmReadOnlyScope readOnly={detail.readOnly}>
      <QuoteWorkspace
        header={header}
        left={left}
        summary={
          <>
            <StatusPill tone={QUOTE_STATUS_TONE[version.status]}>{QUOTE_STATUS_LABELS[version.status]}</StatusPill>
            <span>Phiên bản {version.versionNo}</span>
            <strong className={local.summaryMoney}>{formatMoney(version.totals.totalAmount)}</strong>
            {dirty ? <span className={local.unsaved}>Có thay đổi chưa lưu</span> : null}
            {isCurrent ? null : <span>Đang xem bản cũ</span>}
          </>
        }
        preview={
          <QuotePreviewPane
            choice={previewLayoutChoice(version)}
            templateId={shownGeneral.templateId || null}
            templateName={selectedTemplate?.name ?? form.templateName}
            templateHasLayout={selectedTemplate?.hasLayout}
            templatePicker={
              editable ? (
                <TemplatePicker
                  templates={lookups.templates}
                  value={shownGeneral.templateId}
                  onChange={(templateId) => {
                    setDraft({ ...shownGeneral, templateId });
                    setGeneralError(undefined);
                  }}
                />
              ) : undefined
            }
            data={previewData ?? emptyQuoteLayoutData()}
            fileName={quoteExportFileName(detail.code, version.versionNo)}
          />
        }
        actions={
          canWrite && isCurrent ? (
            <QuoteActionBar
              dirty={dirty}
              busy={busy}
              canSave={editable && dirty}
              canSubmit={actions.includes('submit') && version.lines.length > 0 && !planBlocker}
              submitHint={actions.includes('submit') ? (version.lines.length ? planBlocker : 'Báo giá chưa có dòng hàng.') : undefined}
              canSend={actions.includes('send')}
              onCancel={discardChanges}
              onSave={() => void saveGeneral()}
              submitSummary={
                <p className={styles.muted}>
                  {detail.code} · phiên bản {version.versionNo} · tổng cộng <strong>{formatMoney(version.totals.totalAmount)}</strong>
                  {dirty ? ' (theo bản đã lưu)' : ''}.
                </p>
              }
              onSubmit={() => saveThen('submit')}
              onSend={() => void saveThen('send')}
            />
          ) : undefined
        }
      />

      {picking ? (
        <MaterialPicker
          pricedFor={{ quoteId: detail.id, versionNo: version.versionNo }}
          existingMaterialIds={new Set(version.lines.map((line) => line.materialId))}
          initialSearch={picking.search}
          beforeLineNo={picking.beforeLineNo}
          taxByOrder={form.taxMode === 'ORDER'}
          onClose={() => setPicking(undefined)}
          onAdd={async (lines) => {
            setBusy(true);
            try {
              const next = await addQuoteLines(detail.id, version.versionNo, {
                revision: version.revision,
                lines,
                ...(picking.beforeLineNo ? { beforeLineNo: picking.beforeLineNo } : {}),
              });
              setViewing(undefined);
              setDetail(next);
              toast.success(
                picking.beforeLineNo ? `Đã chèn ${lines.length} dòng trước dòng ${picking.beforeLineNo}.` : `Đã thêm ${lines.length} dòng vào báo giá.`,
              );
              setPicking(undefined);
              return undefined;
            } catch (cause) {
              return { message: errorMessage(cause, 'Không thêm được các dòng.'), lineErrors: lineErrorsOf(cause) };
            } finally {
              setBusy(false);
            }
          }}
        />
      ) : null}
      {pendingPriceList !== null ? (
        <CrmDialog
          open
          title="Đổi bảng giá?"
          submitLabel="Đồng ý"
          cancelLabel="Huỷ"
          onClose={() => setPendingPriceList(null)}
          onSubmit={() => {
            const next = pendingPriceList;
            setPendingPriceList(null);
            void applyPriceList(next);
          }}
        >
          <p className={styles.muted}>{CHANGE_PRICE_LIST_CONFIRM}</p>
        </CrmDialog>
      ) : null}
      {editingLine ? (
        <LineDialog
          line={editingLine}
          pricedFor={{ quoteId: detail.id, versionNo: version.versionNo }}
          lockDiscountOverride={form.discountMode === 'ORDER'}
          lockVatOverride={form.taxMode === 'ORDER'}
          costHidden={Boolean(version.costHidden)}
          onClose={() => setEditingLine(undefined)}
          onSave={async (patch) => {
            const done = await run(() =>
              updateQuoteLine(detail.id, version.versionNo, editingLine.id, {
                revision: version.revision,
                materialId: editingLine.materialId,
                ...patch,
              }),
            );
            if (done) setEditingLine(undefined);
          }}
        />
      ) : null}
      {viewingLine ? <LineDetailsDialog line={viewingLine} costHidden={Boolean(version.costHidden)} onClose={() => setViewingLine(undefined)} /> : null}
      {reopening ? (
        <ReopenDialog
          detail={detail}
          expired={Boolean(version.validUntil && version.validUntil < todayInVietnam())}
          onClose={() => setReopening(false)}
          onConfirm={async (reason) => {
            const done = await act('reopen', reason);
            if (done) setReopening(false);
          }}
        />
      ) : null}
      {declining ? (
        <DeclineDialog
          detail={detail}
          onClose={() => setDeclining(false)}
          onConfirm={async (reason) => {
            const done = await act('decline', reason);
            if (done) setDeclining(false);
          }}
        />
      ) : null}
    </CrmReadOnlyScope>
  );
}

function sectionLabel(section: QuoteSectionTab): string {
  return {
    plan: 'Phương án kinh doanh',
    promotions: 'Khuyến mãi',
    documents: 'Tài liệu',
    related: 'Liên quan',
    history: 'Lịch sử',
  }[section];
}

/** Hỏi lại trước khi xoá hẳn báo giá; lỗi (ví dụ hồ sơ Quy trình vừa duyệt xong) hiện trong hộp, báo giá giữ nguyên. */
function DeleteQuoteDialog({
  code,
  viaProcedure,
  onClose,
  onConfirm,
}: {
  code: string;
  viaProcedure: boolean;
  onClose: () => void;
  onConfirm: () => Promise<void>;
}) {
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string>();
  async function confirm() {
    setSubmitting(true);
    setError(undefined);
    try {
      await onConfirm();
    } catch (cause) {
      setError(errorMessage(cause, 'Không xoá được báo giá.'));
      setSubmitting(false);
    }
  }
  return (
    <CrmDialog
      open
      danger
      title={`Xoá báo giá ${code}?`}
      submitLabel="Xoá báo giá"
      cancelLabel="Không xoá"
      submitting={submitting}
      error={error}
      onClose={onClose}
      onSubmit={() => void confirm()}
    >
      <Callout tone="danger" title="Không khôi phục được">
        Báo giá cùng dòng hàng, phương án kinh doanh, người theo dõi, liên kết và tài liệu đính kèm sẽ bị xoá hẳn, không khôi phục được.
        {viaProcedure ? ' Hồ sơ duyệt bên Quy trình của báo giá này sẽ được huỷ.' : ''}
      </Callout>
    </CrmDialog>
  );
}
