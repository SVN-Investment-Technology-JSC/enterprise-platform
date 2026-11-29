import {
  MAINTENANCE_ATTACHMENT_MAX_BYTES,
  MAINTENANCE_ATTACHMENT_TYPES,
  type MaintenanceOccurrence,
  type MaintenanceOccurrenceKind,
  type OccurrenceChecklistItem,
  type OccurrenceChecklistStatus,
  type OccurrenceProcedureStep,
  type MaintenanceOccurrenceStatus,
  type MaintenancePriority,
} from '@enterprise-platform/contracts-maintenance';

/**
 * Định nghĩa "phiếu chưa đóng", "quá hạn", "đến hạn 7 ngày" và "giao cho tôi" dùng chung cho thẻ Tổng quan và danh sách
 * Phiếu phát sinh. Một nơi duy nhất để con số trên thẻ luôn khớp với danh sách mà thẻ dẫn tới.
 */

/** Bộ lọc nhanh của màn Phiếu phát sinh. `all` là không lọc. */
export type OccurrenceQuickFilter = 'all' | 'open' | 'overdue' | 'due7' | 'mine' | 'rejected';

export const QUICK_FILTER_LABEL: Readonly<Record<OccurrenceQuickFilter, string>> = {
  all: 'Tất cả',
  open: 'Đang mở',
  overdue: 'Quá hạn',
  due7: 'Đến hạn 7 ngày',
  mine: 'Giao cho tôi',
  rejected: 'Bị từ chối',
};

export const QUICK_FILTER_ORDER: readonly OccurrenceQuickFilter[] = ['all', 'open', 'overdue', 'due7', 'mine', 'rejected'];

/** Chưa đóng, kể cả phiếu gửi Quy trình lỗi: nó vẫn cần người xử lý (thử lại hoặc đóng tay). */
export function isOpenOccurrence(occurrence: MaintenanceOccurrence): boolean {
  return occurrence.status !== 'completed';
}

/** Đầu ngày (giờ máy) cách hôm nay `offsetDays` ngày; làm mốc cho "quá hạn" và "7 ngày tới". */
export function startOfDay(offsetDays = 0, now: Date = new Date()): number {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + offsetDays).getTime();
}

export function dueTime(occurrence: MaintenanceOccurrence): number {
  const value = Date.parse(occurrence.dueAt);
  return Number.isNaN(value) ? Number.POSITIVE_INFINITY : value;
}

export function isOverdueOccurrence(occurrence: MaintenanceOccurrence, now: Date = new Date()): boolean {
  return isOpenOccurrence(occurrence) && dueTime(occurrence) < startOfDay(0, now);
}

/** Chưa đóng và hạn nằm từ đầu hôm nay đến hết 7 ngày kế tiếp. */
export function isDueWithinSevenDays(occurrence: MaintenanceOccurrence, now: Date = new Date()): boolean {
  const due = dueTime(occurrence);
  return isOpenOccurrence(occurrence) && due >= startOfDay(0, now) && due < startOfDay(8, now);
}

export function isAssignedTo(occurrence: MaintenanceOccurrence, userId: string): boolean {
  return Boolean(userId) && occurrence.assigneeId === userId;
}

/** Phiếu có thoả bộ lọc nhanh không. `userId` là người đang xem (cho "Giao cho tôi"). */
export function matchesQuickFilter(
  occurrence: MaintenanceOccurrence,
  filter: OccurrenceQuickFilter,
  userId: string,
  now: Date = new Date(),
): boolean {
  switch (filter) {
    case 'open':
      return isOpenOccurrence(occurrence);
    case 'overdue':
      return isOverdueOccurrence(occurrence, now);
    case 'due7':
      return isDueWithinSevenDays(occurrence, now);
    case 'mine':
      return isOpenOccurrence(occurrence) && isAssignedTo(occurrence, userId);
    case 'rejected':
      return isProcedureRejected(occurrence);
    default:
      return true;
  }
}

/** Số ngày từ hôm nay tới ngày đến hạn (đầu ngày); âm là đã quá hạn. `null` khi hạn không đọc được. */
export function daysUntilDue(occurrence: MaintenanceOccurrence, now: Date = new Date()): number | null {
  const due = dueTime(occurrence);
  if (!Number.isFinite(due)) return null;
  const dueDate = new Date(due);
  const dueDay = new Date(dueDate.getFullYear(), dueDate.getMonth(), dueDate.getDate()).getTime();
  return Math.round((dueDay - startOfDay(0, now)) / 86_400_000);
}

/**
 * Hạn của phiếu bằng lời cho người đọc lướt: "Quá hạn 3 ngày", "Hôm nay", "Ngày mai", "Còn 5 ngày".
 * `late` để tô đỏ; phiếu đã đóng không có hạn cần nhắc (chuỗi rỗng).
 */
export function describeDue(occurrence: MaintenanceOccurrence, now: Date = new Date()): { text: string; late: boolean } {
  if (!isOpenOccurrence(occurrence)) return { text: '', late: false };
  const days = daysUntilDue(occurrence, now);
  if (days === null) return { text: '', late: false };
  if (days < 0) return { text: `Quá hạn ${-days} ngày`, late: true };
  if (days === 0) return { text: 'Hôm nay', late: false };
  if (days === 1) return { text: 'Ngày mai', late: false };
  return { text: `Còn ${days} ngày`, late: false };
}

// ---------------------------------------------------------------- Nhãn chữ dùng chung cho Phiếu phát sinh và Lịch sử

/** Tên trạng thái cho người dùng; "failed" luôn là lỗi tạo phiếu bên Quy trình (không phải việc bảo trì thất bại). */
export const OCCURRENCE_STATUS_LABEL: Readonly<Record<MaintenanceOccurrenceStatus, string>> = {
  planned: 'Đã lên lịch',
  dispatch_pending: 'Chờ tạo phiếu',
  generated: 'Đã tạo phiếu',
  in_progress: 'Đang xử lý',
  blocked: 'Bị chặn',
  failed: 'Lỗi tạo phiếu',
  completed: 'Hoàn thành',
};

/** Thứ tự trạng thái trong ô chọn: việc cần để ý trước, đã xong sau cùng. */
export const OCCURRENCE_STATUS_ORDER: readonly MaintenanceOccurrenceStatus[] = [
  'failed',
  'blocked',
  'in_progress',
  'dispatch_pending',
  'generated',
  'planned',
  'completed',
];

export const OCCURRENCE_PRIORITY_LABEL: Readonly<Record<MaintenancePriority, string>> = {
  High: 'Cao',
  Normal: 'Thường',
  Low: 'Thấp',
};

/** Thứ tự để sắp xếp theo ưu tiên: cao nhất trước khi sắp tăng dần. */
export const OCCURRENCE_PRIORITY_RANK: Readonly<Record<MaintenancePriority, number>> = { High: 0, Normal: 1, Low: 2 };

export const OCCURRENCE_KIND_LABEL: Readonly<Record<MaintenanceOccurrenceKind, string>> = {
  preventive: 'Định kỳ',
  incident: 'Sự cố',
};

// ---------------------------------------------------------------- Việc người dùng làm được trên một phiếu

/** Đóng phiếu được với mọi phiếu chưa hoàn thành (máy chủ chỉ chặn phiếu đã đóng). */
export function canCompleteOccurrence(occurrence: MaintenanceOccurrence): boolean {
  return occurrence.status !== 'completed';
}

/**
 * Phiếu gắn quy trình mà hồ sơ bị từ chối hoặc huỷ: phiếu mở lại và cần người bảo trì sửa rồi gửi lại quy trình.
 * Phiếu đã hoàn thành thì không còn việc gì để xử lý.
 */
export function isProcedureRejected(occurrence: MaintenanceOccurrence): boolean {
  const status = occurrence.procedure?.status;
  return occurrence.status !== 'completed' && (status === 'rejected' || status === 'cancelled');
}

/** Gửi lại quy trình được khi hồ sơ bị từ chối hoặc huỷ và phiếu chưa đóng. */
export function canResubmit(occurrence: MaintenanceOccurrence): boolean {
  return isProcedureRejected(occurrence);
}

/**
 * Lý do phiếu CHƯA hoàn thành được, hoặc `undefined` khi hoàn thành được. Phiếu gắn quy trình chỉ hoàn thành khi hồ sơ
 * Quy trình hoàn thành (máy chủ tự đóng, hoặc quản trị đóng tay có lý do): dùng chung cho nút ở dòng bảng, Tổng quan
 * và chi tiết để câu chữ luôn khớp.
 */
export function completionBlockReason(occurrence: MaintenanceOccurrence): string | undefined {
  const procedure = occurrence.procedure;
  if (!procedure || occurrence.status === 'completed' || procedure.status === 'completed') return undefined;
  const code = procedure.instanceCode || occurrence.procedureInstanceCode || '';
  const ref = code ? `Quy trình ${code}` : 'Quy trình';
  if (procedure.status === 'rejected' || procedure.status === 'cancelled') {
    return `Hồ sơ ${code || 'Quy trình'} ${procedure.status === 'rejected' ? 'bị từ chối' : 'đã bị huỷ'}: hãy sửa rồi gửi lại quy trình, phiếu hoàn thành khi hồ sơ mới được duyệt xong.`;
  }
  if (procedure.status === 'reversed') {
    return `Hồ sơ ${code || 'Quy trình'} đã bị đảo ngược nên phiếu chưa hoàn thành được. Liên hệ người phụ trách Quy trình.`;
  }
  const where = [
    procedure.currentStepName ? `đang ở bước “${procedure.currentStepName}”` : '',
    procedure.checklistTotal ? `đầu việc ${procedure.checklistDone ?? 0}/${procedure.checklistTotal}` : '',
  ].filter(Boolean);
  return `Phiếu hoàn thành khi hồ sơ ${ref} hoàn thành${where.length ? `: ${where.join(', ')}` : ''}.`;
}

/** Hoàn thành được ngay (bằng cách ghi nội dung thực hiện): chưa đóng và không bị hồ sơ Quy trình chặn. */
export function canCompleteNow(occurrence: MaintenanceOccurrence): boolean {
  return canCompleteOccurrence(occurrence) && completionBlockReason(occurrence) === undefined;
}

/** Quản trị đóng tay được phiếu đang bị hồ sơ Quy trình chặn (phải ghi lý do). */
export function canOverrideComplete(occurrence: MaintenanceOccurrence, isAdmin: boolean): boolean {
  return isAdmin && canCompleteOccurrence(occurrence) && completionBlockReason(occurrence) !== undefined;
}

export type ChipTone = 'blue' | 'red' | 'green' | 'slate' | 'amber';

export interface ProcedureChip {
  readonly tone: ChipTone;
  readonly text: string;
}

/**
 * Các chip tiến độ quy trình gọn cho một dòng danh sách: "Bước 2/3 · Quản lý xác nhận · chờ Nguyễn A", "Đầu việc 1/3",
 * "Bị từ chối", "Gửi lại lần 2". Mảng rỗng khi phiếu không gắn quy trình.
 */
export function describeProcedureChips(occurrence: MaintenanceOccurrence): ProcedureChip[] {
  const procedure = occurrence.procedure;
  if (!procedure) return [];
  const chips: ProcedureChip[] = [];
  if (procedure.status === 'rejected' || procedure.status === 'cancelled') {
    chips.push({ tone: 'red', text: procedure.status === 'rejected' ? 'Bị từ chối' : 'Hồ sơ bị huỷ' });
  } else if (procedure.status === 'completed') {
    chips.push({ tone: 'green', text: procedure.stepsTotal ? `Đủ ${procedure.stepsTotal}/${procedure.stepsTotal} bước` : 'Hồ sơ hoàn thành' });
  } else if (procedure.status === 'reversed') {
    chips.push({ tone: 'amber', text: 'Hồ sơ bị đảo ngược' });
  } else {
    const total = procedure.stepsTotal;
    const position = total ? Math.min((procedure.stepsDone ?? 0) + 1, total) : undefined;
    const parts = [
      position && total ? `Bước ${position}/${total}` : 'Đang chạy',
      procedure.currentStepName,
      procedure.currentAssigneeLabel ? `chờ ${procedure.currentAssigneeLabel}` : '',
    ].filter(Boolean);
    chips.push({ tone: 'blue', text: parts.join(' · ') });
  }
  if (procedure.checklistTotal && procedure.status !== 'completed') {
    const done = procedure.checklistDone ?? 0;
    chips.push({ tone: done >= procedure.checklistTotal ? 'green' : 'slate', text: `Đầu việc ${done}/${procedure.checklistTotal}` });
  }
  if (procedure.attempt > 1) chips.push({ tone: 'amber', text: `Gửi lại lần ${procedure.attempt}` });
  return chips;
}

/** Lý do từ chối ngắn của phiếu để ghi dưới chip "Bị từ chối"; rỗng khi không bị từ chối. */
export function rejectionReasonOf(occurrence: MaintenanceOccurrence): string {
  return isProcedureRejected(occurrence) ? occurrence.procedure?.rejectionReason?.trim() ?? '' : '';
}

/** Giá trị sắp xếp theo tiến độ quy trình: phiếu bị từ chối trước, rồi theo tỷ lệ bước đã xong; không quy trình thì cuối. */
export function procedureSortValue(occurrence: MaintenanceOccurrence): number | undefined {
  const procedure = occurrence.procedure;
  if (!procedure) return undefined;
  if (isProcedureRejected(occurrence)) return -1;
  if (!procedure.stepsTotal) return 0;
  return (procedure.stepsDone ?? 0) / procedure.stepsTotal;
}

/** Hạn xử lý của một bước (SLA) bằng lời: "Còn 5 giờ" hoặc "Quá hạn 2 ngày"; `late` để tô đỏ. */
export function describeSla(slaDueAt: string | undefined, now: Date = new Date()): { text: string; late: boolean } | undefined {
  if (!slaDueAt) return undefined;
  const due = Date.parse(slaDueAt);
  if (Number.isNaN(due)) return undefined;
  const diff = due - now.getTime();
  const abs = Math.abs(diff);
  const minutes = Math.max(1, Math.round(abs / 60_000));
  const span = minutes < 60 ? `${minutes} phút` : minutes < 48 * 60 ? `${Math.round(minutes / 60)} giờ` : `${Math.round(minutes / 1440)} ngày`;
  return diff < 0 ? { text: `Quá hạn ${span}`, late: true } : { text: `Còn ${span}`, late: false };
}

export const PROCEDURE_STEP_STATUS_LABEL: Readonly<Record<OccurrenceProcedureStep['status'], string>> = {
  pending: 'Chưa tới',
  ready: 'Đang chờ',
  in_progress: 'Đang làm',
  completed: 'Đã xong',
  rejected: 'Bị từ chối',
  cancelled: 'Đã huỷ',
  skipped: 'Bỏ qua',
};

/** Nhãn trạng thái đầu việc con bên Quy trình. */
export const TASK_STATUS_LABEL: Readonly<Record<OccurrenceChecklistStatus, string>> = {
  open: 'Chưa làm',
  in_progress: 'Đang làm',
  completed: 'Xong',
  cancelled: 'Đã huỷ',
};

/** Thứ tự khi sắp theo cột Trạng thái: đang làm, chưa làm, xong, huỷ (việc cần chú ý lên trước). */
export const TASK_STATUS_RANK: Readonly<Record<OccurrenceChecklistStatus, number>> = { in_progress: 0, open: 1, completed: 2, cancelled: 3 };

/** Trạng thái hiệu lực của một đầu việc (Quy trình bản cũ không trả `status` thì suy từ `done`). */
export function taskStatusOf(item: OccurrenceChecklistItem): OccurrenceChecklistStatus {
  return item.status ?? (item.done ? 'completed' : 'open');
}

export interface ChecklistSummary {
  /** Đầu việc chưa huỷ. */
  readonly total: number;
  readonly done: number;
  readonly cancelled: number;
  /** Số người được giao khác nhau (trên việc chưa huỷ). */
  readonly people: number;
}

/** Tóm tắt "x/y xong · n người tham gia"; việc đã huỷ không tính vào x/y và người tham gia. */
export function summarizeChecklist(checklist: readonly OccurrenceChecklistItem[]): ChecklistSummary {
  const active = checklist.filter((item) => taskStatusOf(item) !== 'cancelled');
  const names = new Set<string>();
  for (const item of active) {
    const name = (item.assigneeName ?? item.doneByName)?.trim().toLowerCase();
    if (name) names.add(name);
  }
  return {
    total: active.length,
    done: active.filter((item) => taskStatusOf(item) === 'completed').length,
    cancelled: checklist.length - active.length,
    people: names.size,
  };
}

/** Cách phiếu được đóng (cho phiếu đã hoàn thành). */
export const COMPLETION_MODE_LABEL: Readonly<Record<NonNullable<MaintenanceOccurrence['completionMode']>, string>> = {
  procedure: 'Tự hoàn thành khi hồ sơ Quy trình hoàn thành',
  manual: 'Đóng tay',
  override: 'Quản trị đóng tay khi hồ sơ chưa xong',
};

/** Máy chủ chỉ cho gửi lại phiếu đã báo lỗi và chưa có hồ sơ bên Quy trình. */
export function canRetryDispatch(occurrence: MaintenanceOccurrence): boolean {
  return occurrence.status === 'failed' && !occurrence.procedureInstanceId && !occurrence.procedureInstanceCode;
}

/** Liên kết sang hồ sơ Quy trình của phiếu (có `returnTo` để quay lại đúng phiếu); `undefined` khi chưa có hồ sơ. */
export function procedureHref(occurrence: MaintenanceOccurrence): string | undefined {
  if (!occurrence.procedureInstanceId) return undefined;
  const back = encodeURIComponent(`/modules/maintenance#history/${occurrence.id}`);
  return `/modules/procedure?returnTo=${back}#workspace/${encodeURIComponent(occurrence.procedureInstanceId)}`;
}

/** Hạn của phiếu đã đóng bằng lời: "Đúng hạn" hoặc "Trễ 2 ngày" (so theo ngày). Rỗng khi phiếu chưa đóng. */
export function describeCompletion(occurrence: MaintenanceOccurrence): { text: string; late: boolean } {
  if (occurrence.status !== 'completed' || !occurrence.completedAt) return { text: '', late: false };
  const done = Date.parse(occurrence.completedAt);
  const due = dueTime(occurrence);
  if (Number.isNaN(done) || !Number.isFinite(due)) return { text: '', late: false };
  const dayOf = (time: number) => {
    const date = new Date(time);
    return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  };
  const days = Math.round((dayOf(done) - dayOf(due)) / 86_400_000);
  return days > 0 ? { text: `Trễ ${days} ngày`, late: true } : { text: 'Đúng hạn', late: false };
}

/** Một câu nói phiếu đang ở đâu và người dùng nên làm gì tiếp, theo vòng đời của phiếu. */
export function describeNextStep(occurrence: MaintenanceOccurrence): string {
  const procedure = occurrence.procedure;
  if (procedure && occurrence.status !== 'completed') {
    if (procedure.status === 'rejected' || procedure.status === 'cancelled') {
      return `Hồ sơ Quy trình ${procedure.instanceCode} ${procedure.status === 'rejected' ? 'bị từ chối' : 'đã bị huỷ'}. Xem lý do bên dưới, sửa hoặc bổ sung rồi bấm Gửi lại quy trình để duyệt lại.`;
    }
    if (procedure.status === 'completed') return `Hồ sơ Quy trình ${procedure.instanceCode} đã hoàn thành. Hệ thống sẽ tự đóng phiếu.`;
    return `Làm theo các bước của quy trình bên dưới; hồ sơ ${procedure.instanceCode} xong thì phiếu tự hoàn thành, bạn không cần ghi tay.${procedure.currentStepName ? ` Hiện ở bước “${procedure.currentStepName}”${procedure.currentAssigneeLabel ? `, chờ ${procedure.currentAssigneeLabel}` : ''}.` : ''}`;
  }
  switch (occurrence.status) {
    case 'planned':
      return 'Phiếu đã lên lịch và chưa gắn quy trình. Làm xong việc thì ghi nội dung thực hiện và hoàn thành phiếu.';
    case 'dispatch_pending':
      return 'Đang gửi sang Quy trình để tạo phiếu công việc. Hệ thống tự thử lại, bạn không cần làm gì thêm.';
    case 'generated':
      return 'Đã có phiếu bên Quy trình. Người thực hiện làm theo quy trình; làm xong thì ghi nội dung thực hiện và hoàn thành phiếu ở đây.';
    case 'in_progress':
      return 'Phiếu đang được xử lý. Làm xong thì ghi nội dung thực hiện và hoàn thành phiếu.';
    case 'blocked':
      return 'Phiếu đang bị chặn. Xử lý vướng mắc rồi hoàn thành phiếu.';
    case 'failed':
      return canRetryDispatch(occurrence)
        ? 'Chưa tạo được phiếu bên Quy trình. Bấm Thử lại tạo phiếu sau khi xử lý nguyên nhân, hoặc hoàn thành phiếu nếu việc đã làm xong ngoài hệ thống.'
        : 'Phiếu đang ở trạng thái lỗi. Hoàn thành phiếu khi việc đã xong.';
    case 'completed':
      return occurrence.completionMode === 'procedure'
        ? 'Phiếu đã tự hoàn thành khi hồ sơ Quy trình hoàn thành, và được khoá, không mở lại được.'
        : 'Phiếu đã hoàn thành và được khoá, không mở lại được.';
    default:
      return '';
  }
}

export interface OccurrenceTimelineEntry {
  /** Thời điểm; thiếu khi hệ thống không ghi lại (ví dụ lúc giao người). */
  readonly at?: string;
  readonly text: string;
}

/**
 * Các mốc của phiếu dựng từ dữ liệu đang có (máy chủ chưa lưu nhật ký từng bước): tạo phiếu, giao người, tạo hồ sơ
 * Quy trình hoặc lỗi, hoàn thành. Thứ tự từ cũ đến mới.
 */
export function describeTimeline(occurrence: MaintenanceOccurrence): OccurrenceTimelineEntry[] {
  const entries: OccurrenceTimelineEntry[] = [];
  entries.push({
    at: occurrence.createdAt,
    text:
      occurrence.kind === 'incident'
        ? occurrence.createdByName
          ? `${occurrence.createdByName} ghi nhận sự cố`
          : 'Ghi nhận sự cố'
        : 'Hệ thống tự sinh phiếu theo lịch bảo trì',
  });
  if (occurrence.assigneeName) entries.push({ text: `Giao cho ${occurrence.assigneeName}` });
  if (occurrence.procedureInstanceCode) entries.push({ text: 'Đã tạo phiếu công việc bên Quy trình' });
  else if (occurrence.status === 'failed') entries.push({ text: 'Chưa tạo được phiếu bên Quy trình' });
  else if (occurrence.status === 'dispatch_pending') entries.push({ text: 'Đang gửi sang Quy trình' });
  if (occurrence.completedAt) {
    entries.push({
      at: occurrence.completedAt,
      text: occurrence.completedByName ? `${occurrence.completedByName} hoàn thành phiếu` : 'Phiếu được hoàn thành',
    });
  }
  return entries;
}

// ---------------------------------------------------------------- Bộ lọc của màn Phiếu phát sinh

export interface OccurrenceFilter {
  /** Chữ tìm: tên việc, thiết bị, mã sự cố, mã phiếu Quy trình, người phụ trách. */
  readonly search: string;
  readonly quick: OccurrenceQuickFilter;
  /** '' là mọi giá trị. */
  readonly kind: MaintenanceOccurrenceKind | '';
  readonly status: MaintenanceOccurrenceStatus | '';
  readonly priority: MaintenancePriority | '';
  readonly assetCode: string;
  /** Hạn từ ngày / đến ngày (gồm cả ngày đó), dạng YYYY-MM-DD; '' là không giới hạn. */
  readonly from: string;
  readonly to: string;
}

export const EMPTY_OCCURRENCE_FILTER: OccurrenceFilter = {
  search: '',
  quick: 'all',
  kind: '',
  status: '',
  priority: '',
  assetCode: '',
  from: '',
  to: '',
};

/** Có điều kiện lọc nào đang bật không (kể cả lọc nhanh khác "Tất cả"). */
export function isOccurrenceFilterActive(filter: OccurrenceFilter, baseline: OccurrenceFilter = EMPTY_OCCURRENCE_FILTER): boolean {
  return (Object.keys(baseline) as (keyof OccurrenceFilter)[]).some((key) => (key === 'search' ? filter.search.trim() !== '' : filter[key] !== baseline[key]));
}

/** Văn bản dùng để tìm một phiếu; gồm cả các mã không hiện thành cột (mã sự cố, mã phiếu Quy trình). */
export function occurrenceSearchText(occurrence: MaintenanceOccurrence): string {
  return [
    occurrence.title,
    occurrence.scheduleTitle,
    occurrence.assetCode,
    occurrence.assetName,
    occurrence.code,
    occurrence.procedureInstanceCode,
    occurrence.assigneeName,
  ]
    .filter((part): part is string => Boolean(part))
    .join(' ')
    .toLowerCase();
}

/** Ngày YYYY-MM-DD theo giờ máy → đầu ngày; `NaN` khi không đọc được. */
function dayStart(value: string): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!match) return Number.NaN;
  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])).getTime();
}

export function matchesOccurrenceFilter(
  occurrence: MaintenanceOccurrence,
  filter: OccurrenceFilter,
  userId: string,
  now: Date = new Date(),
): boolean {
  if (filter.kind && occurrence.kind !== filter.kind) return false;
  if (filter.status && occurrence.status !== filter.status) return false;
  if (filter.priority && occurrence.priority !== filter.priority) return false;
  if (filter.assetCode && occurrence.assetCode !== filter.assetCode) return false;
  if (!matchesQuickFilter(occurrence, filter.quick, userId, now)) return false;
  const due = dueTime(occurrence);
  const from = filter.from ? dayStart(filter.from) : Number.NaN;
  const to = filter.to ? dayStart(filter.to) : Number.NaN;
  if (!Number.isNaN(from) && !(due >= from)) return false;
  if (!Number.isNaN(to) && !(due < to + 86_400_000)) return false;
  const query = filter.search.trim().toLowerCase();
  return !query || occurrenceSearchText(occurrence).includes(query);
}

export function filterOccurrences(
  occurrences: readonly MaintenanceOccurrence[],
  filter: OccurrenceFilter,
  userId: string,
  now: Date = new Date(),
): MaintenanceOccurrence[] {
  return occurrences.filter((occurrence) => matchesOccurrenceFilter(occurrence, filter, userId, now));
}

// ---------------------------------------------------------------- Tệp đính kèm khi hoàn thành phiếu

/** Đuôi tệp cho phép, đọc từ hợp đồng để khớp với máy chủ. */
export const ATTACHMENT_EXTENSIONS: readonly string[] = Object.keys(MAINTENANCE_ATTACHMENT_TYPES);

/** Chuỗi cho thuộc tính `accept` của ô chọn tệp. */
export const ATTACHMENT_ACCEPT = ATTACHMENT_EXTENSIONS.map((extension) => `.${extension}`).join(',');

export function formatFileSize(bytes: number): string {
  return bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Lý do không đính kèm được tệp này (viết cho người dùng), hoặc `null` khi tệp hợp lệ. */
export function checkAttachment(file: { readonly name: string; readonly size: number }): string | null {
  const extension = file.name.split('.').pop()?.toLowerCase() ?? '';
  if (!ATTACHMENT_EXTENSIONS.includes(extension)) return `${file.name}: định dạng không được hỗ trợ`;
  if (file.size > MAINTENANCE_ATTACHMENT_MAX_BYTES) return `${file.name}: vượt quá 25 MB`;
  return null;
}
