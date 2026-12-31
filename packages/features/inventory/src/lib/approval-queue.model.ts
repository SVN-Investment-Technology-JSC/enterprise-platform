import {
  MATERIAL_PROPOSAL_STAGE_LABELS,
  MATERIAL_PROPOSAL_STATUS_LABELS,
  PURCHASE_ORDER_STATUS_LABELS,
  STOCK_DOCUMENT_EVENT_LABELS,
  STOCK_DOCUMENT_STATUS_LABEL,
  STOCK_DOCUMENT_TYPE_LABEL,
  type InventoryApprovalState,
  type MaterialProposal,
  type PurchaseOrder,
  type PurchaseReceiptOrder,
  type StockDocument,
  type StockDocumentEvent,
  type StockDocumentType,
} from '@enterprise-platform/contracts-inventory';
import { isRequisitionApproved, type ProcedureRequisition } from './inventory-api';
import { ISSUE_REQUEST_TYPES } from './stock-document.model';

/**
 * Hàng đợi "Cần xử lý" của Kho: gộp mọi việc đang chờ một người ở Kho (duyệt phiếu nhập, phiếu xuất, xử lý yêu cầu xuất,
 * duyệt và theo dõi đề xuất vật tư, duyệt đơn mua, nhập kho theo hồ sơ mua, cấp vật tư theo yêu cầu từ Quy trình)
 * thành một danh sách bản ghi.
 * Mô hình thuần, không gọi mạng: màn hình tải dữ liệu rồi đưa vào đây để phân loại và lọc.
 */

export const QUEUE_KINDS = ['DOCUMENT_IN', 'DOCUMENT_OUT', 'DOCUMENT_ADJUST', 'ISSUE_REQUEST', 'PROPOSAL', 'ORDER', 'PROCEDURE_PURCHASE', 'PROCEDURE_ISSUE'] as const;
export type QueueKind = (typeof QUEUE_KINDS)[number];

/**
 * Hiện mục "Yêu cầu cấp vật tư từ Quy trình" ở Kho hay không. Tắt tạm: Quy trình đã gỡ tab "Xin vật tư" (commit 1b346fad9),
 * đường xin vật tư còn lại là khung WBS của vai E nên chỉ ẩn giao diện, giữ nguyên API và code xử lý. Bật lại: đổi thành `true`.
 */
export const SHOW_PROCEDURE_REQUISITIONS = false;

/** Các loại hiện trong bộ lọc và thẻ thống kê (theo cờ trên). */
export const VISIBLE_QUEUE_KINDS: readonly QueueKind[] = QUEUE_KINDS.filter(
  (kind) => SHOW_PROCEDURE_REQUISITIONS || kind !== 'PROCEDURE_ISSUE',
);

export const QUEUE_KIND_LABEL: Readonly<Record<QueueKind, string>> = {
  DOCUMENT_IN: 'Phiếu nhập kho',
  DOCUMENT_OUT: 'Phiếu xuất kho',
  DOCUMENT_ADJUST: 'Phiếu điều chỉnh, điều chuyển',
  ISSUE_REQUEST: 'Phiếu yêu cầu vật tư',
  PROPOSAL: 'Đề xuất vật tư',
  ORDER: 'Đơn mua',
  PROCEDURE_PURCHASE: 'Hồ sơ mua từ Quy trình',
  PROCEDURE_ISSUE: 'Yêu cầu cấp vật tư từ Quy trình',
};

/** Chờ tôi xử lý, đang xử lý (chờ người khác hoặc bước sau), đã xử lý xong. */
export type QueueBucket = 'MINE' | 'PROCESSING' | 'DONE';
export type QueueTab = QueueBucket | 'ALL';

export const QUEUE_TABS: readonly { id: QueueTab; label: string }[] = [
  { id: 'MINE', label: 'Chờ tôi xử lý' },
  { id: 'PROCESSING', label: 'Đang xử lý' },
  { id: 'DONE', label: 'Đã xử lý' },
  { id: 'ALL', label: 'Tất cả' },
];

export type QueueTone = 'amber' | 'blue' | 'green' | 'red' | 'slate';

export type QueueSource =
  | { readonly kind: 'DOCUMENT' | 'ISSUE_REQUEST'; readonly document: StockDocument }
  | { readonly kind: 'PROPOSAL'; readonly proposal: MaterialProposal }
  | { readonly kind: 'ORDER'; readonly order: PurchaseOrder }
  | { readonly kind: 'PROCEDURE_PURCHASE'; readonly receipt: PurchaseReceiptOrder }
  | { readonly kind: 'PROCEDURE_ISSUE'; readonly requisition: ProcedureRequisition };

export interface QueueItem {
  /** Khoá duy nhất giữa các loại, dạng `<loại>:<id>`. */
  readonly key: string;
  readonly kind: QueueKind;
  readonly code: string;
  readonly title: string;
  readonly createdBy: string | null;
  readonly createdAt: string;
  readonly statusLabel: string;
  readonly tone: QueueTone;
  /** Bước hiện tại, ví dụ "Chờ duyệt", "Chờ nhập kho". */
  readonly step: string;
  readonly bucket: QueueBucket;
  readonly source: QueueSource;
}

export interface QueueViewer {
  readonly canWriteTransactions: boolean;
  readonly canApproveDocuments: boolean;
  /** Người xem; có thì phiếu Nháp của chính họ (ví dụ phiếu vừa thu hồi) hiện trong hàng đợi để sửa và gửi lại. */
  readonly userId?: string;
}

const bucketOf = (mine: boolean): QueueBucket => (mine ? 'MINE' : 'PROCESSING');

/** Phiếu kho thuộc loại nào trong hàng đợi: nhập (RECEIPT_*), xuất (ISSUE_*), còn lại là điều chỉnh tồn và điều chuyển giữa kho. */
export function documentQueueKind(docType: StockDocumentType): QueueKind {
  if (docType.startsWith('RECEIPT_')) return 'DOCUMENT_IN';
  if (docType.startsWith('ISSUE_')) return 'DOCUMENT_OUT';
  return 'DOCUMENT_ADJUST';
}

export function documentQueueItem(document: StockDocument, viewer: QueueViewer): QueueItem | undefined {
  const isRequest = document.status === 'DRAFT' && ISSUE_REQUEST_TYPES.includes(document.docType);
  let bucket: QueueBucket;
  let step: string;
  let tone: QueueTone;
  switch (document.status) {
    case 'PENDING':
      bucket = bucketOf(viewer.canApproveDocuments);
      step = 'Chờ duyệt phiếu';
      tone = 'amber';
      break;
    case 'DRAFT':
      // Nháp thường chỉ là việc của người lập (sửa rồi gửi duyệt): hiện cho chính họ, kể cả phiếu vừa thu hồi. Phiếu yêu
      // cầu xuất từ đơn bán là việc của thủ kho.
      if (!isRequest) {
        if (!viewer.userId || document.createdBy !== viewer.userId) return undefined;
        bucket = 'MINE';
        step = 'Nháp, chờ bạn sửa và gửi duyệt';
        tone = 'slate';
        break;
      }
      bucket = bucketOf(viewer.canWriteTransactions);
      step = 'Chờ thủ kho xử lý';
      tone = 'blue';
      break;
    case 'APPROVED':
      bucket = bucketOf(viewer.canWriteTransactions);
      step = 'Chưa ghi nhận biến động';
      tone = 'blue';
      break;
    case 'POSTED':
      bucket = 'DONE';
      step = 'Đã ghi sổ';
      tone = 'green';
      break;
    case 'REJECTED':
      bucket = 'DONE';
      step = 'Đã bị từ chối';
      tone = 'red';
      break;
    default:
      bucket = 'DONE';
      step = 'Đã huỷ';
      tone = 'slate';
  }
  const kind: QueueKind = isRequest ? 'ISSUE_REQUEST' : documentQueueKind(document.docType);
  const sourceKind = isRequest ? 'ISSUE_REQUEST' : 'DOCUMENT';
  return {
    // Khoá luôn là `DOCUMENT:<id>` dù phiếu là yêu cầu xuất hay không: phiếu đổi trạng thái (Nháp -> Đã ghi sổ) vẫn giữ một khoá,
    // nên liên kết `#stock/queue/DOCUMENT/<id>` và hộp thoại đang mở không lệch khi phiếu được xử lý.
    key: `DOCUMENT:${document.id}`,
    kind,
    code: document.code,
    title: `${STOCK_DOCUMENT_TYPE_LABEL[document.docType]}, kho ${document.warehouseCode}`,
    createdBy: document.createdBy ?? null,
    createdAt: document.createdAt,
    statusLabel: STOCK_DOCUMENT_STATUS_LABEL[document.status],
    tone,
    step,
    bucket,
    source: { kind: sourceKind, document },
  };
}

/** Bước hiện tại của một mục đang Chờ duyệt: bước ở Quy trình nếu duyệt theo quy trình, không thì danh sách người duyệt. */
function pendingStep(approval: InventoryApprovalState | undefined): string {
  if (approval?.procedure?.currentStepName) return approval.procedure.currentStepName;
  if (approval?.mode === 'PROCEDURE') return 'Chờ duyệt ở Quy trình';
  return 'Chờ duyệt';
}

/**
 * Mọi đề xuất vật tư đều nằm trong hàng đợi để theo dõi từ lúc gửi duyệt tới khi nhập đủ hàng: Chờ duyệt là việc của
 * người duyệt; đã duyệt (Chờ xử lý) là đang mua và nhập hàng, hiện giai đoạn theo tiến độ; xong hoặc huỷ là đã xử lý.
 */
export function proposalQueueItem(proposal: MaterialProposal): QueueItem {
  const pending = proposal.status === 'PENDING_APPROVAL';
  const mine = pending && Boolean(proposal.approval?.canApprove);
  const stage = proposal.progress?.stage;
  let bucket: QueueBucket;
  let step: string;
  let tone: QueueTone;
  switch (proposal.status) {
    case 'PENDING_APPROVAL':
      bucket = bucketOf(mine);
      step = pendingStep(proposal.approval);
      tone = 'amber';
      break;
    case 'OPEN':
      bucket = 'PROCESSING';
      step = stage ? MATERIAL_PROPOSAL_STAGE_LABELS[stage] : 'Chờ mua hàng';
      tone = 'blue';
      break;
    case 'REJECTED':
      bucket = 'DONE';
      step = 'Bị từ chối';
      tone = 'red';
      break;
    case 'CLOSED':
      bucket = 'DONE';
      step = 'Đã xử lý xong';
      tone = 'green';
      break;
    default:
      bucket = 'DONE';
      step = 'Đã huỷ';
      tone = 'slate';
  }
  return {
    key: `PROPOSAL:${proposal.id}`,
    kind: 'PROPOSAL',
    code: proposal.code,
    title: proposal.sourceCode ? `Đề xuất vật tư cho đơn ${proposal.sourceCode}` : 'Đề xuất vật tư',
    createdBy: proposal.createdBy,
    createdAt: proposal.createdAt,
    statusLabel: MATERIAL_PROPOSAL_STATUS_LABELS[proposal.status],
    tone,
    step,
    bucket,
    source: { kind: 'PROPOSAL', proposal },
  };
}

export function orderQueueItem(order: PurchaseOrder): QueueItem | undefined {
  const pending = order.status === 'PENDING_APPROVAL';
  if (!pending && (order.status === 'DRAFT' || !order.approval)) return undefined;
  const mine = pending && Boolean(order.approval?.canApprove);
  return {
    key: `ORDER:${order.id}`,
    kind: 'ORDER',
    code: order.code,
    title: `Đơn mua của ${order.supplierName}`,
    createdBy: order.createdBy,
    createdAt: order.createdAt,
    statusLabel: PURCHASE_ORDER_STATUS_LABELS[order.status],
    tone: pending ? 'amber' : order.status === 'REJECTED' ? 'red' : order.status === 'CANCELLED' ? 'slate' : 'green',
    step: pending ? pendingStep(order.approval) : order.status === 'REJECTED' ? 'Bị từ chối' : 'Đã có quyết định duyệt',
    bucket: pending ? bucketOf(mine) : 'DONE',
    source: { kind: 'ORDER', order },
  };
}

export function receiptQueueItem(receipt: PurchaseReceiptOrder, viewer: QueueViewer): QueueItem {
  const done = receipt.status === 'RECEIVED';
  const ready = receipt.approvalsComplete && !done;
  return {
    key: `PROCEDURE_PURCHASE:${receipt.instanceId}`,
    kind: 'PROCEDURE_PURCHASE',
    code: receipt.orderCode,
    title: receipt.title,
    createdBy: null,
    createdAt: receipt.createdAt,
    statusLabel: done ? 'Đã nhận đủ' : receipt.status === 'PARTIAL' ? 'Nhận một phần' : receipt.approvalsComplete ? 'Chưa nhận' : 'Chờ duyệt',
    tone: done ? 'green' : ready ? 'blue' : 'amber',
    step: done ? 'Đã nhập đủ' : ready ? 'Chờ nhập kho' : 'Chờ duyệt ở Quy trình',
    bucket: done ? 'DONE' : bucketOf(ready && viewer.canWriteTransactions),
    source: { kind: 'PROCEDURE_PURCHASE', receipt },
  };
}

export function requisitionQueueItem(requisition: ProcedureRequisition, viewer: QueueViewer): QueueItem {
  const approved = isRequisitionApproved(requisition);
  return {
    key: `PROCEDURE_ISSUE:${requisition.code}`,
    kind: 'PROCEDURE_ISSUE',
    code: requisition.code,
    title: requisition.title,
    createdBy: null,
    createdAt: requisition.startedAt,
    statusLabel: requisition.fulfilment?.status === 'PARTIAL' ? 'Đã cấp một phần' : approved ? 'Chưa cấp' : 'Chờ duyệt',
    tone: approved ? 'blue' : 'amber',
    step: approved ? 'Chờ cấp vật tư' : 'Chờ duyệt ở Quy trình',
    bucket: bucketOf(approved && viewer.canWriteTransactions),
    source: { kind: 'PROCEDURE_ISSUE', requisition },
  };
}

export interface QueueInput {
  readonly documents: readonly StockDocument[];
  readonly proposals: readonly MaterialProposal[];
  readonly orders: readonly PurchaseOrder[];
  readonly receipts: readonly PurchaseReceiptOrder[];
  readonly requisitions: readonly ProcedureRequisition[];
}

/** Dựng toàn bộ hàng đợi, mới nhất trước; phiếu kho trùng id (do nhiều lần tải) chỉ lấy một. */
export function buildQueue(input: QueueInput, viewer: QueueViewer, showRequisitions: boolean = SHOW_PROCEDURE_REQUISITIONS): QueueItem[] {
  const seen = new Set<string>();
  const items: QueueItem[] = [];
  const push = (item: QueueItem | undefined) => {
    if (!item || seen.has(item.key)) return;
    seen.add(item.key);
    items.push(item);
  };
  for (const document of input.documents) push(documentQueueItem(document, viewer));
  for (const proposal of input.proposals) push(proposalQueueItem(proposal));
  for (const order of input.orders) push(orderQueueItem(order));
  for (const receipt of input.receipts) push(receiptQueueItem(receipt, viewer));
  if (showRequisitions) for (const requisition of input.requisitions) push(requisitionQueueItem(requisition, viewer));
  return items.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || a.code.localeCompare(b.code));
}

export function queueTabCounts(items: readonly QueueItem[]): Record<QueueTab, number> {
  const counts: Record<QueueTab, number> = { MINE: 0, PROCESSING: 0, DONE: 0, ALL: items.length };
  for (const item of items) counts[item.bucket] += 1;
  return counts;
}

export function inTab(item: QueueItem, tab: QueueTab): boolean {
  return tab === 'ALL' || item.bucket === tab;
}

/** Số mục theo loại trong một tab, để hiện ở các thẻ thống kê. */
export function queueKindCounts(items: readonly QueueItem[], tab: QueueTab): Record<QueueKind, number> {
  const counts = Object.fromEntries(QUEUE_KINDS.map((kind) => [kind, 0])) as Record<QueueKind, number>;
  for (const item of items) if (inTab(item, tab)) counts[item.kind] += 1;
  return counts;
}

const fold = (value: string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').toLowerCase();

/** Bộ lọc nâng cao của hàng đợi (hộp "Bộ lọc" và khoảng ngày tạo); chuỗi rỗng là không lọc. */
export interface QueueAdvancedFilter {
  /** Mã kho của phiếu kho (loại khác không có kho nên không khớp khi đã chọn kho). */
  readonly warehouse: string;
  /** Mã người tạo. */
  readonly creator: string;
  /** Nhãn trạng thái, ví dụ "Chờ duyệt". */
  readonly status: string;
  /** Bước hiện tại, ví dụ "Chờ duyệt phiếu". */
  readonly step: string;
  /** Ngày tạo từ, dạng yyyy-mm-dd. */
  readonly from: string;
  /** Ngày tạo đến, dạng yyyy-mm-dd. */
  readonly to: string;
}

export const EMPTY_QUEUE_ADVANCED: QueueAdvancedFilter = { warehouse: '', creator: '', status: '', step: '', from: '', to: '' };

/** Số bộ lọc nâng cao đang bật (khoảng ngày tính một). */
export function queueAdvancedCount(filter: QueueAdvancedFilter): number {
  return [filter.warehouse, filter.creator, filter.status, filter.step].filter(Boolean).length + (filter.from || filter.to ? 1 : 0);
}

/** Kho của một mục: chỉ phiếu kho có; điều chuyển hiện kho đi. */
export function queueItemWarehouse(item: QueueItem): string | undefined {
  const source = item.source;
  return source.kind === 'DOCUMENT' || source.kind === 'ISSUE_REQUEST' ? source.document.warehouseCode : undefined;
}

/** Các giá trị có thật trong danh sách để dựng ô chọn của hộp lọc, mỗi loại một danh sách không trùng. */
export function queueFilterOptions(items: readonly QueueItem[]): {
  readonly warehouses: string[];
  readonly creators: string[];
  readonly statuses: string[];
  readonly steps: string[];
} {
  const warehouses = new Set<string>();
  const creators = new Set<string>();
  const statuses = new Set<string>();
  const steps = new Set<string>();
  for (const item of items) {
    const warehouse = queueItemWarehouse(item);
    if (warehouse) warehouses.add(warehouse);
    if (item.createdBy) creators.add(item.createdBy);
    statuses.add(item.statusLabel);
    steps.add(item.step);
  }
  const sort = (values: Set<string>) => [...values].sort((a, b) => a.localeCompare(b, 'vi'));
  return { warehouses: sort(warehouses), creators: [...creators], statuses: sort(statuses), steps: sort(steps) };
}

const startOfDay = (value: string) => Date.parse(`${value}T00:00:00`);
const endOfDay = (value: string) => Date.parse(`${value}T23:59:59.999`);

export function filterQueue(
  items: readonly QueueItem[],
  filter: {
    readonly tab: QueueTab;
    readonly kind: QueueKind | '';
    readonly search: string;
    readonly userName?: (id: string | undefined) => string;
    readonly advanced?: QueueAdvancedFilter;
  },
): QueueItem[] {
  const needle = fold(filter.search.trim());
  const advanced = filter.advanced;
  const from = advanced?.from ? startOfDay(advanced.from) : undefined;
  const to = advanced?.to ? endOfDay(advanced.to) : undefined;
  return items.filter((item) => {
    if (!inTab(item, filter.tab)) return false;
    if (filter.kind && item.kind !== filter.kind) return false;
    if (advanced) {
      if (advanced.warehouse && queueItemWarehouse(item) !== advanced.warehouse) return false;
      if (advanced.creator && item.createdBy !== advanced.creator) return false;
      if (advanced.status && item.statusLabel !== advanced.status) return false;
      if (advanced.step && item.step !== advanced.step) return false;
      if (from !== undefined || to !== undefined) {
        const created = Date.parse(item.createdAt);
        if (Number.isNaN(created)) return false;
        if (from !== undefined && created < from) return false;
        if (to !== undefined && created > to) return false;
      }
    }
    if (!needle) return true;
    const creator = item.createdBy && filter.userName ? filter.userName(item.createdBy) : '';
    return [item.code, item.title, creator, item.step].some((value) => fold(value).includes(needle));
  });
}

// ---------------------------------------------------------------- Liên kết tới một mục

/** Hash gốc của hàng đợi; mục đang mở nối thêm `/<loại nguồn>/<id>`. */
export const QUEUE_BASE_HASH = '#stock/queue';

/** Hash trỏ thẳng tới một mục, ví dụ `#stock/queue/DOCUMENT/<id>`; mở hash này thì hàng đợi tự mở đúng mục. */
export function queueItemHash(item: Pick<QueueItem, 'key'>): string {
  const split = item.key.indexOf(':');
  if (split < 0) return `${QUEUE_BASE_HASH}/${encodeURIComponent(item.key)}`;
  return `${QUEUE_BASE_HASH}/${encodeURIComponent(item.key.slice(0, split))}/${encodeURIComponent(item.key.slice(split + 1))}`;
}

/** Khoá mục (`<loại nguồn>:<id>`) trong hash `#stock/queue/<loại nguồn>/<id>`; hash khác trả `undefined`. */
export function queueKeyFromHash(hash: string): string | undefined {
  const [head, second, source, id] = hash.replace(/^#/, '').split('/');
  if (head !== 'stock' || second !== 'queue' || !source || !id) return undefined;
  try {
    return `${decodeURIComponent(source)}:${decodeURIComponent(id)}`;
  } catch {
    return undefined;
  }
}

/** Số việc đang chờ chính người xem (hiện ở nhãn nhóm "Cần xử lý"). */
export function mineCount(items: readonly QueueItem[]): number {
  return items.filter((item) => item.bucket === 'MINE').length;
}

// ---------------------------------------------------------------- Dòng thời gian người duyệt

export type TimelineState = 'done' | 'rejected' | 'current' | 'pending';

export interface TimelineStep {
  readonly key: string;
  readonly label: string;
  readonly state: TimelineState;
  /** Mã người thực hiện (đổi sang tên khi hiện); rỗng khi chưa có. */
  readonly actorId?: string | null;
  readonly actorLabel?: string;
  readonly at?: string | null;
  readonly note?: string | null;
  /** Dòng trạng thái dưới tên người, ví dụ "Đã gửi", "Đang chờ duyệt"; trống thì lấy theo `state`. */
  readonly statusLabel?: string;
}

/** Dòng trạng thái mặc định theo trạng thái bước. */
export const TIMELINE_STATE_LABEL: Readonly<Record<TimelineState, string>> = {
  done: 'Hoàn tất',
  rejected: 'Từ chối',
  current: 'Đang chờ',
  pending: 'Chưa đến lượt',
};

/** Các bước duyệt của đề xuất hoặc đơn mua: lập, từng quyết định đã có, rồi bước đang chờ. */
export function approvalTimeline(input: {
  readonly createdBy: string | null;
  readonly createdAt: string;
  readonly approval: InventoryApprovalState | undefined;
  readonly pending: boolean;
}): TimelineStep[] {
  const steps: TimelineStep[] = [{ key: 'created', label: 'Người gửi', state: 'done', actorId: input.createdBy, at: input.createdAt, statusLabel: 'Đã gửi' }];
  for (const [index, record] of (input.approval?.approvals ?? []).entries()) {
    steps.push({
      key: `decision-${index}`,
      label: 'Người duyệt',
      statusLabel: record.decision === 'APPROVED' ? 'Đã duyệt' : 'Từ chối',
      state: record.decision === 'APPROVED' ? 'done' : 'rejected',
      actorId: record.userId,
      at: record.decidedAt,
      note: record.note,
    });
  }
  if (input.pending) {
    const procedure = input.approval?.procedure;
    const who = procedure?.currentAssigneeName ?? input.approval?.approverLabels.join(', ');
    steps.push({
      key: 'current',
      label: procedure?.currentStepName ?? 'Duyệt',
      statusLabel: 'Đang chờ duyệt',
      state: 'current',
      actorLabel: who || undefined,
    });
  }
  return steps;
}

const DOCUMENT_EVENT_ROLE: Readonly<Record<StockDocumentEvent['action'], string>> = {
  CREATED: 'Người lập',
  UPDATED: 'Người sửa',
  SUBMITTED: 'Người gửi',
  APPROVED: 'Người duyệt',
  REJECTED: 'Người duyệt',
  POSTED: 'Người ghi sổ',
  CANCELLED: 'Người huỷ',
  REVERSED: 'Người đảo',
  WITHDRAWN: 'Người thu hồi',
};

const DOCUMENT_EVENT_STATUS: Readonly<Record<StockDocumentEvent['action'], string>> = {
  CREATED: 'Đã lập',
  UPDATED: 'Đã sửa',
  SUBMITTED: 'Đã gửi duyệt',
  APPROVED: 'Đã duyệt',
  REJECTED: STOCK_DOCUMENT_EVENT_LABELS.REJECTED,
  POSTED: 'Đã ghi sổ',
  CANCELLED: 'Đã huỷ',
  REVERSED: 'Đã đảo',
  WITHDRAWN: 'Đã thu hồi về Nháp',
};

/** Các bước của phiếu kho, lấy từ nhật ký xử lý (cũ trước mới sau). */
export function documentTimeline(document: StockDocument, events: readonly StockDocumentEvent[] | undefined): TimelineStep[] {
  const steps: TimelineStep[] = [];
  for (const [index, event] of (events ?? []).entries()) {
    steps.push({
      key: `event-${index}`,
      label: DOCUMENT_EVENT_ROLE[event.action],
      statusLabel: DOCUMENT_EVENT_STATUS[event.action],
      state: event.action === 'REJECTED' ? 'rejected' : event.action === 'CANCELLED' || event.action === 'WITHDRAWN' ? 'pending' : 'done',
      actorId: event.actorId,
      at: event.occurredAt,
      note: event.note,
    });
  }
  if (steps.length === 0) {
    steps.push({ key: 'created', label: 'Người lập', state: 'done', actorId: document.createdBy, at: document.createdAt, statusLabel: 'Đã lập' });
  }
  if (document.status === 'PENDING') steps.push({ key: 'current', label: 'Duyệt', statusLabel: 'Đang chờ duyệt', state: 'current' });
  // Duyệt là ghi nhận biến động luôn nên không có bước ghi sổ riêng; phiếu cũ chưa ghi nhận chỉ hiện nút ở chân hộp thoại.
  return steps;
}

/** Vị trí của một khoá trong danh sách đang hiện (để nút lùi/tiến); -1 khi không còn. */
export function queueIndexOf(items: readonly QueueItem[], key: string | undefined): number {
  return key ? items.findIndex((item) => item.key === key) : -1;
}
