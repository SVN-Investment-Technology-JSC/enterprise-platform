import type {
  MaintenanceFrequency,
  MaintenanceMatrixRow,
  MaintenancePriority,
} from '@enterprise-platform/contracts-maintenance';
import type { IntervalUnit } from '../schedule-rules';

/**
 * Logic thuần của Ma trận bảo trì: bản nháp từng thiết bị, gán lịch hàng loạt, bộ lọc trạng thái.
 * Tách khỏi giao diện để kiểm thử được mà không cần dựng màn hình.
 */

export interface FrequencyOption {
  readonly id: MaintenanceFrequency;
  readonly label: string;
  /** Chu kỳ lặp trong danh mục tần suất; vắng thì suy ra từ mã dựng sẵn (xem `cycleOf`). */
  readonly intervalUnit?: IntervalUnit;
  readonly intervalCount?: number;
}

/** Trạng thái đang sửa của một thiết bị, tách khỏi dữ liệu máy chủ để tick nhiều ô rồi mới lưu một lần. */
export interface Draft {
  frequencies: Set<MaintenanceFrequency>;
  /**
   * Ngày bắt đầu cho từng tần suất VỪA BẬT, dạng `YYYY-MM-DD`.
   *
   * Chỉ có nghĩa cho ô mới bật: ô đã có lịch đang chạy thì hạn thuộc về lịch đó, máy chủ bỏ qua ngày này.
   */
  startDates: Map<MaintenanceFrequency, string>;
  procedureDefinitionId: string;
  priority: MaintenancePriority;
  /** Người phụ trách (id người dùng); rỗng là chưa giao. Phiếu định kỳ sinh ra được giao cho người này. */
  assigneeId: string;
}

/** Hôm nay theo GIỜ MÁY (không dùng `toISOString`: 0–7 giờ sáng ở Việt Nam sẽ ra ngày hôm qua). */
export function localToday(now: Date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/**
 * Bản nháp ban đầu của một thiết bị. Giữ cả những chu kỳ đang chạy mà danh mục tần suất không còn (admin đã xoá): ô đó
 * không hiện trên bảng, nhưng nếu bỏ khỏi bản nháp thì lần lưu sẽ tạm dừng lịch ấy mà người dùng không hề biết.
 */
export function toDraft(row: MaintenanceMatrixRow): Draft {
  return {
    frequencies: new Set(
      (Object.keys(row.cells) as MaintenanceFrequency[]).filter((id) => Boolean(row.cells[id])),
    ),
    startDates: new Map(),
    procedureDefinitionId: row.procedureDefinitionId ?? '',
    priority: row.priority,
    assigneeId: row.assigneeId ?? '',
  };
}

/** Hai bản nháp giống nhau về những thứ người dùng chỉnh được (ngày bắt đầu chỉ có nghĩa kèm ô vừa tick). */
export function sameDraft(left: Draft, right: Draft): boolean {
  if (left.procedureDefinitionId !== right.procedureDefinitionId) return false;
  if (left.priority !== right.priority) return false;
  if (left.assigneeId !== right.assigneeId) return false;
  if (left.frequencies.size !== right.frequencies.size) return false;
  return [...left.frequencies].every((frequency) => right.frequencies.has(frequency));
}

/** Bật hoặc tắt một chu kỳ. Bật thì kèm ngày bắt đầu (mặc định hôm nay), tắt thì bỏ ngày đó. */
export function toggleFrequency(draft: Draft, frequency: MaintenanceFrequency, today: string = localToday()): Draft {
  const frequencies = new Set(draft.frequencies);
  const startDates = new Map(draft.startDates);
  if (frequencies.has(frequency)) {
    frequencies.delete(frequency);
    startDates.delete(frequency);
  } else {
    frequencies.add(frequency);
    startDates.set(frequency, today);
  }
  return { ...draft, frequencies, startDates };
}

export type BulkFrequencyChoice = 'keep' | 'on' | 'off';

/** Giá trị riêng của ô "Người phụ trách" trong hộp gán hàng loạt: bỏ người phụ trách hiện có. */
export const BULK_NO_ASSIGNEE = '__none__';

/** Việc người dùng chọn trong hộp "Gán lịch hàng loạt". Chuỗi rỗng / `keep` là giữ nguyên. */
export interface BulkPlan {
  readonly frequencies: Readonly<Record<string, BulkFrequencyChoice>>;
  /** Ngày bắt đầu cho chu kỳ BẬT MỚI; chu kỳ đang chạy giữ hạn của nó. */
  readonly startDate: string;
  readonly priority: '' | MaintenancePriority;
  readonly procedureDefinitionId: string;
  /** Id người dùng, `BULK_NO_ASSIGNEE` để bỏ người phụ trách, rỗng để giữ nguyên. */
  readonly assigneeId: string;
}

export function emptyBulkPlan(today: string = localToday()): BulkPlan {
  return { frequencies: {}, startDate: today, priority: '', procedureDefinitionId: '', assigneeId: '' };
}

/** Chưa chọn thay đổi nào thì không có gì để áp. */
export function bulkPlanIsEmpty(plan: BulkPlan): boolean {
  return (
    Object.values(plan.frequencies).every((choice) => choice === 'keep') &&
    !plan.priority &&
    !plan.procedureDefinitionId &&
    !plan.assigneeId
  );
}

/** Áp kế hoạch hàng loạt lên bản nháp của một thiết bị. Chu kỳ đã bật mà chọn "Bật" thì giữ nguyên, kể cả ngày. */
export function applyBulkPlan(draft: Draft, plan: BulkPlan): Draft {
  const frequencies = new Set(draft.frequencies);
  const startDates = new Map(draft.startDates);
  for (const [id, choice] of Object.entries(plan.frequencies)) {
    if (choice === 'on' && !frequencies.has(id)) {
      frequencies.add(id);
      startDates.set(id, plan.startDate);
    } else if (choice === 'off' && frequencies.has(id)) {
      frequencies.delete(id);
      startDates.delete(id);
    }
  }
  return {
    frequencies,
    startDates,
    priority: plan.priority || draft.priority,
    procedureDefinitionId: plan.procedureDefinitionId || draft.procedureDefinitionId,
    assigneeId: plan.assigneeId === BULK_NO_ASSIGNEE ? '' : plan.assigneeId || draft.assigneeId,
  };
}

/** Bộ lọc trạng thái của bảng ma trận. */
export type MatrixStatusFilter = 'all' | 'idle' | 'paused' | 'unsaved';

export const STATUS_FILTER_LABEL: Readonly<Record<MatrixStatusFilter, string>> = {
  all: 'Mọi trạng thái',
  idle: 'Chưa bật chu kỳ nào',
  paused: 'Bị tạm dừng tự động (quy trình, thiết bị thanh lý)',
  unsaved: 'Có thay đổi chưa lưu',
};

/** Thiết bị chưa có chu kỳ nào đang bật (vừa thêm từ Kho, hoặc đã tắt hết). */
export function isIdle(draft: Draft): boolean {
  return draft.frequencies.size === 0;
}

export function matchesStatusFilter(row: MaintenanceMatrixRow, draft: Draft, filter: MatrixStatusFilter): boolean {
  switch (filter) {
    case 'idle':
      return isIdle(draft);
    case 'paused':
      return Boolean(row.pausedReason);
    case 'unsaved':
      return !sameDraft(draft, toDraft(row));
    default:
      return true;
  }
}

const PRIORITY_RANK: Readonly<Record<MaintenancePriority, number>> = { Low: 1, Normal: 2, High: 3, Emergency: 4 };

/** Thứ hạng để sắp xếp mức ưu tiên: thấp, thường, cao. */
export function priorityRank(priority: MaintenancePriority): number {
  return PRIORITY_RANK[priority];
}

/**
 * Giá trị sắp xếp của cột chu kỳ: ngày đến hạn (hoặc ngày bắt đầu đang nhập), ô tắt xếp cuối.
 * Ngày dạng `YYYY-MM-DD…` nên so chuỗi cũng đúng thứ tự thời gian.
 */
export function frequencySortValue(row: MaintenanceMatrixRow, draft: Draft, frequency: MaintenanceFrequency): string | null {
  if (!draft.frequencies.has(frequency)) return null;
  return row.cells[frequency]?.nextDueAt ?? draft.startDates.get(frequency) ?? '0';
}
