import { OCCURRENCE_EVENT_TYPES, type OccurrenceChecklistItem, type OccurrenceEvent, type OccurrenceEventType } from '@enterprise-platform/contracts-maintenance';
import { formatDateTime } from '@enterprise-platform/shared-ui';
import { COMPLETION_MODE_LABEL } from './occurrence-rules';

/**
 * Lịch sử thao tác của một phiếu: nhãn tiếng Việt cho từng loại sự kiện, cách đọc phần chi tiết và thứ tự hiển thị.
 * Tách khỏi giao diện để kiểm bằng test.
 */

export type EventTone = 'blue' | 'green' | 'red' | 'amber' | 'slate' | 'purple';

export interface EventTypeInfo {
  readonly label: string;
  readonly tone: EventTone;
}

/** Mọi giá trị của `OCCURRENCE_EVENT_TYPES` đều có nhãn (test kiểm). */
export const EVENT_TYPE_INFO: Readonly<Record<OccurrenceEventType, EventTypeInfo>> = {
  created: { label: 'Tạo phiếu', tone: 'slate' },
  assigned: { label: 'Giao người', tone: 'blue' },
  dispatched: { label: 'Gửi sang Quy trình', tone: 'blue' },
  dispatch_failed: { label: 'Gửi Quy trình lỗi', tone: 'red' },
  procedure_step_changed: { label: 'Quy trình chuyển bước', tone: 'blue' },
  procedure_completed: { label: 'Hồ sơ hoàn thành', tone: 'green' },
  procedure_rejected: { label: 'Hồ sơ bị từ chối', tone: 'red' },
  procedure_cancelled: { label: 'Hồ sơ bị huỷ', tone: 'red' },
  procedure_reversed: { label: 'Hồ sơ bị đảo ngược', tone: 'amber' },
  resubmitted: { label: 'Gửi lại quy trình', tone: 'purple' },
  reopened: { label: 'Mở lại phiếu', tone: 'amber' },
  task_completed: { label: 'Xong đầu việc', tone: 'green' },
  completed: { label: 'Hoàn thành phiếu', tone: 'green' },
  completion_blocked: { label: 'Chặn hoàn thành', tone: 'amber' },
  attachment_added: { label: 'Thêm tệp', tone: 'slate' },
  attachment_removed: { label: 'Gỡ tệp', tone: 'slate' },
  note: { label: 'Ghi chú', tone: 'slate' },
  // Sự cố từ chat khách hàng (SVN Connect).
  checked_in: { label: 'Check-in hiện trường', tone: 'blue' },
  accepted: { label: 'Khách nghiệm thu', tone: 'green' },
  acceptance_rejected: { label: 'Khách báo chưa đạt', tone: 'red' },
};

/** Nhãn của một loại; loại lạ (máy chủ mới hơn giao diện) vẫn hiện được. */
export function eventTypeInfo(type: string): EventTypeInfo {
  return (EVENT_TYPE_INFO as Readonly<Record<string, EventTypeInfo>>)[type] ?? { label: 'Thao tác khác', tone: 'slate' };
}

export const KNOWN_EVENT_TYPES: readonly OccurrenceEventType[] = OCCURRENCE_EVENT_TYPES;

const pad = (value: number) => String(value).padStart(2, '0');

/** `dd/MM/yyyy HH:mm:ss`; chuỗi rỗng khi không đọc được. */
export function formatDateTimeSeconds(value: string | number | Date | undefined): string {
  if (value === undefined) return '';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return `${formatDateTime(date)}:${pad(date.getSeconds())}`;
}

/** Người thực hiện hiện trên dòng: tên người, hoặc "Quy trình" khi do sự kiện của Quy trình, "Hệ thống" còn lại. */
export function eventActor(event: OccurrenceEvent): string {
  if (event.actorName?.trim()) return event.actorName.trim();
  return event.type.startsWith('procedure_') ? 'Quy trình' : 'Hệ thống';
}

/** Sắp theo thời điểm; cùng giây thì giữ thứ tự máy chủ trả (ổn định). `oldest` là cũ trước. */
export function orderEvents(events: readonly OccurrenceEvent[], direction: 'oldest' | 'newest'): OccurrenceEvent[] {
  const indexed = events.map((event, index) => ({ event, index, time: Date.parse(event.at) }));
  const sign = direction === 'oldest' ? 1 : -1;
  indexed.sort((left, right) => {
    const l = Number.isNaN(left.time) ? 0 : left.time;
    const r = Number.isNaN(right.time) ? 0 : right.time;
    return (l - r) * sign || (left.index - right.index) * sign;
  });
  return indexed.map((entry) => entry.event);
}

export interface EventDetailRow {
  readonly label: string;
  readonly value: string;
}

/**
 * Mốc "đầu việc xong" dựng từ tiến độ đọc của Quy trình, để lịch sử phiếu nói ai làm xong việc gì lúc nào. Chỉ đọc, không
 * ghi vào cơ sở dữ liệu (mỗi lần mở chi tiết dựng lại). Bỏ mốc mà lịch sử đã có sẵn (cùng thời điểm, nhắc đúng tên việc).
 */
export function taskDoneEvents(occurrenceId: string, checklist: readonly OccurrenceChecklistItem[], existing: readonly OccurrenceEvent[]): OccurrenceEvent[] {
  const result: OccurrenceEvent[] = [];
  for (const item of checklist) {
    if (item.status === 'cancelled' || !item.done || !item.doneAt || Number.isNaN(Date.parse(item.doneAt))) continue;
    const at = Date.parse(item.doneAt);
    if (existing.some((entry) => Date.parse(entry.at) === at && entry.summary.includes(item.title))) continue;
    const who = item.doneByName ?? item.assigneeName;
    result.push({
      id: `task-done-${item.id}`,
      occurrenceId,
      at: item.doneAt,
      type: 'task_completed',
      ...(who && { actorName: who }),
      summary: `${who ?? 'Người thực hiện'} làm xong đầu việc “${item.title}”`,
      ...((item.stepName || item.assigneeName) && { detail: { ...(item.stepName && { stepName: item.stepName }), ...(item.assigneeName && { assigneeName: item.assigneeName }) } }),
    });
  }
  return result;
}

/** Tên tiếng Việt cho các khoá thường gặp trong `detail`; khoá lạ hiện nguyên tên. */
const DETAIL_LABEL: Readonly<Record<string, string>> = {
  reason: 'Lý do',
  rejectionReason: 'Lý do',
  note: 'Nội dung',
  stepName: 'Bước',
  step: 'Bước',
  attempt: 'Lần gửi',
  instanceCode: 'Mã hồ sơ',
  procedureInstanceCode: 'Mã hồ sơ',
  previousInstanceCode: 'Mã hồ sơ cũ',
  previousInstance: 'Mã hồ sơ cũ',
  mode: 'Cách đóng',
  completionMode: 'Cách đóng',
  assigneeName: 'Người được giao',
  fileName: 'Tệp',
  checklist: 'Đầu việc',
};

function detailValue(key: string, value: unknown): string {
  if (value === null || value === undefined) return '';
  if ((key === 'mode' || key === 'completionMode') && typeof value === 'string') {
    return (COMPLETION_MODE_LABEL as Readonly<Record<string, string>>)[value] ?? value;
  }
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return '';
}

/** Phần chi tiết mở rộng của một dòng lịch sử: chỉ các giá trị đọc được, thứ tự ổn định (lý do trước). */
export function describeEventDetail(event: OccurrenceEvent): EventDetailRow[] {
  const detail = event.detail;
  if (!detail) return [];
  const priority = ['reason', 'rejectionReason', 'note', 'stepName', 'step', 'attempt', 'instanceCode', 'procedureInstanceCode', 'previousInstanceCode', 'previousInstance', 'mode', 'completionMode'];
  const keys = Object.keys(detail).sort((left, right) => {
    const l = priority.indexOf(left);
    const r = priority.indexOf(right);
    return (l < 0 ? 99 : l) - (r < 0 ? 99 : r);
  });
  const rows: EventDetailRow[] = [];
  for (const key of keys) {
    const value = detailValue(key, detail[key]);
    if (value) rows.push({ label: DETAIL_LABEL[key] ?? key, value });
  }
  return rows;
}
