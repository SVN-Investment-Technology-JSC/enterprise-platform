import {
  ADJUSTMENT_DIRECTION_LABELS,
  CRM_TASK_KIND_LABELS,
  CRM_TASK_SUBJECTS,
  CRM_TASK_SUBJECT_LABELS,
  crmTaskSubject,
  procedureInstanceHref,
  type CrmTask,
  type CrmTaskApprovalTarget,
  type CrmTaskKind,
  type CrmTaskSubject,
} from '@enterprise-platform/contracts-crm';

/**
 * Logic thuần của trang Việc cần xử lý và các lối vào từ phần Báo giá (plan mục 17.4, D3-32, D3-33): mở việc ở đâu,
 * đường quay về, chữ của cột Cách duyệt. Server đã lọc việc theo quyền và phạm vi; ở đây chỉ dựng link.
 */

/** Đường dẫn trang Việc cần xử lý; Quy trình quay về đây sau khi thao tác (`returnTo`). */
export const CRM_TASKS_PATH = '/modules/crm#tasks';
/** Đường dẫn danh sách báo giá, đích quay về khi mở việc từ khối "Cần tôi duyệt". */
export const CRM_QUOTES_PATH = '/modules/crm#quotes';
/** Gốc đường dẫn của phân hệ, ghép với hash hiện tại để làm `returnTo`. */
export const CRM_BASE_PATH = '/modules/crm';

export const DIRECT_APPROVAL_TEXT = 'Trực tiếp';
export const PROCEDURE_ACTION_LABEL = 'Duyệt trên Quy trình';
export const BACK_TO_TASKS_LABEL = 'Quay lại Việc cần xử lý';

/** Khối mở sẵn khi vào màn báo giá. */
export type QuotePanel = 'business-plan';

export interface QuoteSub {
  readonly quoteId: string;
  readonly panel?: QuotePanel;
  /** Mở từ trang Việc cần xử lý: màn báo giá có nút quay về. */
  readonly fromTasks: boolean;
}

/** Đoạn sau `#quotes/` để mở báo giá, ví dụ `<id>?panel=business-plan&from=tasks`. */
export function quoteSub(quoteId: string, options: { panel?: QuotePanel; fromTasks?: boolean } = {}): string {
  const query = new URLSearchParams();
  if (options.panel) query.set('panel', options.panel);
  if (options.fromTasks) query.set('from', 'tasks');
  const text = query.toString();
  return text ? `${quoteId}?${text}` : quoteId;
}

/** Đọc lại `quoteSub`; tham số lạ bỏ qua, `sub` không có `?` thì cả chuỗi là id báo giá như trước. */
export function parseQuoteSub(sub: string): QuoteSub {
  const separator = sub.indexOf('?');
  if (separator < 0) return { quoteId: sub, fromTasks: false };
  const params = new URLSearchParams(sub.slice(separator + 1));
  return {
    quoteId: sub.slice(0, separator),
    panel: params.get('panel') === 'business-plan' ? 'business-plan' : undefined,
    fromTasks: params.get('from') === 'tasks',
  };
}

export function isBusinessPlanTask(kind: CrmTaskKind): boolean {
  return kind === 'BUSINESS_PLAN_APPROVAL' || kind === 'BUSINESS_PLAN_REJECTED' || kind === 'BUSINESS_PLAN_PENDING';
}

/** Việc chỉ để theo dõi (người xem không duyệt được): luôn mở chứng từ trong CRM, không sang Quy trình. */
export function isWaitingTask(kind: CrmTaskKind): boolean {
  return kind.endsWith('_PENDING');
}

/** Việc chờ chính người xem duyệt (mọi loại). */
export function isApprovalTask(kind: CrmTaskKind): boolean {
  return kind.endsWith('_APPROVAL');
}

/** Việc của báo giá hoặc PAKD (có báo giá để mở). */
export function isQuoteTask(task: Pick<CrmTask, 'kind' | 'subjectType'>): boolean {
  const subject = crmTaskSubject(task);
  return subject === 'QUOTE' || subject === 'BUSINESS_PLAN';
}

/** Link sang hồ sơ Quy trình kèm `returnTo`; rỗng khi duyệt trực tiếp hoặc hồ sơ chưa tạo xong. */
export function procedureHrefOf(target: CrmTaskApprovalTarget | null | undefined, returnTo: string): string | undefined {
  if (!target || target.mode !== 'PROCEDURE' || !target.procedureInstanceId) return undefined;
  return procedureInstanceHref(target.procedureInstanceId, returnTo);
}

export type TaskTarget =
  | { readonly kind: 'procedure'; readonly href: string }
  | { readonly kind: 'quote'; readonly sub: string }
  | { readonly kind: 'order'; readonly orderId: string }
  | { readonly kind: 'contract'; readonly contractId: string }
  | { readonly kind: 'receivables'; readonly customerId: string }
  | { readonly kind: 'receipt'; readonly customerId: string; readonly receiptId: string }
  | { readonly kind: 'opportunity'; readonly opportunityId: string };

/**
 * Nơi mở một việc: duyệt qua Quy trình thì sang hồ sơ bên Quy trình (Quy trình tự quay về `returnTo`); còn lại mở báo
 * giá trong CRM (việc PAKD thì mở sẵn khối PAKD), đơn bán (vượt hạn mức), sổ công nợ của khách (điều chỉnh), cơ hội
 * (phương án thầu).
 */
export function taskTarget(task: CrmTask, options: { returnTo?: string; fromTasks?: boolean } = {}): TaskTarget {
  const { returnTo = CRM_TASKS_PATH, fromTasks = true } = options;
  const href = isWaitingTask(task.kind) ? undefined : procedureHrefOf(task.approval, returnTo);
  if (href) return { kind: 'procedure', href };
  return recordTarget(task, fromTasks);
}

/** Nơi mở chứng từ của việc trong CRM (không sang Quy trình): nút "Mở" của mỗi việc. */
export function recordTarget(task: CrmTask, fromTasks = true): TaskTarget {
  const subject = crmTaskSubject(task);
  const id = task.subjectId ?? task.quoteId;
  if (subject === 'CONTRACT') return { kind: 'contract', contractId: id };
  if (subject === 'ORDER_CREDIT' || subject === 'ORDER') return { kind: 'order', orderId: task.orderId ?? id };
  if (subject === 'ADJUSTMENT') return { kind: 'receivables', customerId: task.customerId ?? '' };
  if (subject === 'RECEIPT') return { kind: 'receipt', customerId: task.customerId ?? '', receiptId: id };
  if (subject === 'TENDER_PLAN') return { kind: 'opportunity', opportunityId: task.opportunityId ?? id };
  return {
    kind: 'quote',
    sub: quoteSub(task.quoteId, { panel: isBusinessPlanTask(task.kind) ? 'business-plan' : undefined, fromTasks }),
  };
}

/** Nhãn nút của một việc. */
export function taskActionLabel(task: CrmTask): string {
  if (!isQuoteTask(task)) return !isWaitingTask(task.kind) && procedureHrefOf(task.approval, CRM_TASKS_PATH) ? PROCEDURE_ACTION_LABEL : 'Mở';
  if (isWaitingTask(task.kind)) return isBusinessPlanTask(task.kind) ? 'Mở phương án' : 'Mở báo giá';
  if (procedureHrefOf(task.approval, CRM_TASKS_PATH)) return PROCEDURE_ACTION_LABEL;
  if (task.kind === 'QUOTE_APPROVAL' || task.kind === 'BUSINESS_PLAN_APPROVAL') return 'Mở để duyệt';
  return isBusinessPlanTask(task.kind) ? 'Mở phương án' : 'Mở báo giá';
}

/** Chữ cột Cách duyệt: "Qua Quy trình <mã hồ sơ>" hoặc "Trực tiếp". */
export function approvalModeText(target: CrmTaskApprovalTarget | null | undefined): string {
  if (!target) return '';
  if (target.mode !== 'PROCEDURE') return DIRECT_APPROVAL_TEXT;
  if (target.procedureInstanceCode) return `Qua Quy trình ${target.procedureInstanceCode}`;
  return target.procedureInstanceId ? 'Qua Quy trình' : 'Qua Quy trình (đang tạo hồ sơ)';
}

/** Bộ lọc theo loại việc. */
export type TaskFilter = 'ALL' | CrmTaskSubject;

/** Nhãn và số việc của từng nút lọc theo loại (Tất cả trước). */
export function taskFilterOptions(tasks: readonly CrmTask[]): { value: TaskFilter; label: string; count: number }[] {
  const counts = new Map<CrmTaskSubject, number>();
  for (const task of tasks) counts.set(crmTaskSubject(task), (counts.get(crmTaskSubject(task)) ?? 0) + 1);
  return [
    { value: 'ALL', label: 'Tất cả', count: tasks.length },
    ...CRM_TASK_SUBJECTS.map((subject) => ({ value: subject, label: CRM_TASK_SUBJECT_LABELS[subject], count: counts.get(subject) ?? 0 })),
  ];
}

export function filterTasks(tasks: readonly CrmTask[], filter: TaskFilter): readonly CrmTask[] {
  return filter === 'ALL' ? tasks : tasks.filter((task) => crmTaskSubject(task) === filter);
}

/** Tên dễ đọc của việc (cột đầu bảng, không dùng mã): tên báo giá, tên gói thầu, hoặc tên khách. */
export function taskTitle(task: CrmTask): string {
  const subject = crmTaskSubject(task);
  if (subject === 'QUOTE' || subject === 'BUSINESS_PLAN') return task.quoteName || task.subjectTitle || task.customerName || task.quoteCode;
  return task.subjectTitle || task.customerName || task.subjectCode || CRM_TASK_SUBJECT_LABELS[subject];
}

/** Dòng phụ dưới tên: loại chứng từ, mã, phiên bản ("Báo giá BG2600001 · v2", "Đơn bán DB2600001"). */
export function taskSubLine(task: CrmTask): string {
  const subject = crmTaskSubject(task);
  switch (subject) {
    case 'QUOTE':
      return [`Báo giá ${task.quoteCode || task.subjectCode || ''}`.trim(), `v${task.versionNo}`].join(' · ');
    case 'BUSINESS_PLAN':
      return `Phương án kinh doanh · báo giá ${task.quoteCode || task.subjectCode || ''} v${task.versionNo}`;
    case 'CONTRACT':
      return ['Hợp đồng', task.subjectCode].filter(Boolean).join(' ');
    case 'ORDER':
    case 'ORDER_CREDIT':
      return ['Đơn bán', task.subjectCode ?? task.orderCode].filter(Boolean).join(' ');
    case 'ADJUSTMENT': {
      const direction = task.adjustmentDirection ? ADJUSTMENT_DIRECTION_LABELS[task.adjustmentDirection] : 'Điều chỉnh công nợ';
      return [direction, task.subjectCode, task.orderCode ? `đơn ${task.orderCode}` : null].filter(Boolean).join(' · ');
    }
    case 'TENDER_PLAN':
      return ['Phương án chào thầu', task.subjectCode, task.inviterName].filter(Boolean).join(' · ');
    case 'RECEIPT':
      return ['Lần thu tiền', task.subjectCode].filter(Boolean).join(' ');
  }
}

/** Câu tiêu đề trong khối duyệt: "Báo giá bơm (v2)", "Đơn bán DB2600001 vượt hạn mức công nợ". */
export function taskHeading(task: CrmTask): string {
  const subject = crmTaskSubject(task);
  switch (subject) {
    case 'QUOTE':
      return `Báo giá ${task.quoteName || task.quoteCode} (v${task.versionNo})`;
    case 'BUSINESS_PLAN':
      return `Phương án kinh doanh của báo giá ${task.quoteName || task.quoteCode} (v${task.versionNo})`;
    case 'CONTRACT':
      // Tên hợp đồng thường đã mở đầu bằng "Hợp đồng": không ghép lặp.
      return /^hợp đồng/i.test(task.subjectTitle ?? '') ? (task.subjectTitle as string) : `Hợp đồng ${task.subjectTitle || task.subjectCode || ''}`.trim();
    case 'ORDER':
      return `Đơn bán ${task.subjectCode ?? ''}`.trim();
    case 'ORDER_CREDIT':
      return ['Đơn bán', task.subjectCode ?? task.orderCode, 'vượt hạn mức công nợ'].filter(Boolean).join(' ');
    case 'ADJUSTMENT':
      return `${task.adjustmentDirection ? ADJUSTMENT_DIRECTION_LABELS[task.adjustmentDirection] : 'Điều chỉnh công nợ'}${task.subjectCode ? ` ${task.subjectCode}` : ''}`;
    case 'TENDER_PLAN':
      return `Phương án chào thầu ${task.subjectTitle ?? task.subjectCode ?? ''}`.trim();
    case 'RECEIPT':
      return `Lần thu ${task.subjectCode ?? ''}`.trim();
  }
}

/** Nhãn số tiền chính của việc. */
export function taskAmountLabel(task: CrmTask): string {
  switch (crmTaskSubject(task)) {
    case 'CONTRACT':
      return 'Giá trị hợp đồng';
    case 'ORDER':
    case 'ORDER_CREDIT':
      return 'Giá trị đơn';
    case 'ADJUSTMENT':
      return 'Số tiền';
    case 'TENDER_PLAN':
      return 'Giá trị dự kiến';
    case 'RECEIPT':
      return 'Số tiền thu';
    default:
      return 'Tổng cộng';
  }
}

/** Số tiền chính (giá trị 0 của phương án thầu chưa có giá trị dự kiến thì để trống). */
export function taskAmount(task: CrmTask): number | null {
  const value = task.amount ?? task.totalAmount;
  if (crmTaskSubject(task) === 'TENDER_PLAN' && !value) return null;
  return value;
}

/** Có ít nhất một việc có biên lợi nhuận; không thì ẩn cột Biên. */
export function hasMargin(tasks: readonly CrmTask[]): boolean {
  return tasks.some((task) => task.marginPercent !== null);
}

/** Mã và tên báo giá kèm phiên bản: "BG2600001 - Báo giá bơm (v2)". */
export function taskQuoteLabel(task: Pick<CrmTask, 'quoteCode' | 'quoteName' | 'versionNo'>): string {
  return `${task.quoteCode}${task.quoteName ? ` - ${task.quoteName}` : ''} (v${task.versionNo})`;
}

/** Đường dẫn CRM hiện tại (gồm hash) làm `returnTo`; hash rỗng thì dùng `fallbackHash`. */
export function crmReturnPath(hash: string | undefined, fallbackHash: string): string {
  const current = hash && hash !== '#' ? hash : fallbackHash;
  return `${CRM_BASE_PATH}${current.startsWith('#') ? current : `#${current}`}`;
}

/** Câu thông báo trên màn báo giá đang chờ chính người xem duyệt. */
export function awaitingNoticeText(target: CrmTaskApprovalTarget): string {
  return target.subject === 'BUSINESS_PLAN'
    ? 'Phương án kinh doanh của báo giá này đang chờ bạn duyệt.'
    : 'Báo giá này đang chờ bạn duyệt.';
}

/** Mở một đường dẫn trong cùng tab (sang Quy trình). Tách ra để spec thay được. */
export function openPath(href: string): void {
  if (typeof window !== 'undefined') window.location.assign(href);
}

/** Khoá sắp xếp của bảng việc (trùng `sortKey` của cột). */
export type TaskSortKey =
  | 'title'
  | 'amount'
  | 'quoteCode'
  | 'customerName'
  | 'kind'
  | 'versionNo'
  | 'totalAmount'
  | 'marginPercent'
  | 'waitingOn'
  | 'approval'
  | 'owner'
  | 'actor'
  | 'at'
  | 'reasons';

/**
 * Giá trị để sắp xếp một việc theo cột (bảng việc phân trang ngay trên trang nên sắp cả danh sách rồi mới cắt trang).
 * `nameOf` đổi id người thành tên khi server không trả sẵn tên.
 */
export function taskSortValue(task: CrmTask, key: string, nameOf: (userId: string | null) => string): unknown {
  switch (key as TaskSortKey) {
    case 'title':
      return taskTitle(task);
    case 'amount':
      return taskAmount(task);
    case 'quoteCode':
      return task.quoteCode;
    case 'customerName':
      return task.customerName;
    case 'kind':
      return CRM_TASK_KIND_LABELS[task.kind];
    case 'versionNo':
      return task.versionNo;
    case 'totalAmount':
      return task.totalAmount;
    case 'marginPercent':
      return task.marginPercent;
    case 'waitingOn':
      return task.waitingOn ?? null;
    case 'approval':
      return approvalModeText(task.approval);
    case 'owner':
      return task.ownerName ?? nameOf(task.ownerUserId);
    case 'actor':
      return task.actorName ?? nameOf(task.actorUserId);
    case 'at':
      return task.at;
    case 'reasons':
      return task.reasons[0] ?? null;
    default:
      return undefined;
  }
}

/** Khoá dòng của một việc (một báo giá có thể có nhiều việc theo phiên bản và loại). */
export function taskRowId(task: Pick<CrmTask, 'kind' | 'quoteId' | 'versionNo' | 'subjectId'>): string {
  return `${task.kind}:${task.quoteId || task.subjectId || ''}:${task.versionNo}`;
}
