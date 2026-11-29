import type { OccurrenceProcedureSummary } from '@enterprise-platform/contracts-maintenance';

export type ProcedureStatus = OccurrenceProcedureSummary['status'];

const STATUSES: ReadonlySet<string> = new Set(['running', 'completed', 'rejected', 'cancelled', 'reversed']);

export function isProcedureStatus(value: unknown): value is ProcedureStatus {
  return typeof value === 'string' && STATUSES.has(value);
}

/** Các cột của phiếu đủ để biết phiếu có gắn hồ sơ Quy trình hay không. */
export interface ProcedureTrackingFacts {
  readonly procedureInstanceId?: string | null;
  readonly procedureStatus?: string | null;
  /** Lần gửi sang Quy trình; lớn hơn 1 nghĩa là đã từng gửi lại (kể cả lúc hồ sơ mới chưa mở được). */
  readonly procedureAttempt?: number | null;
}

/**
 * Phiếu gắn hồ sơ Quy trình: đã có hồ sơ, đã có bản chiếu hồ sơ, hoặc đã gửi lại (hồ sơ mới đang mở).
 * Phiếu chưa gửi được sang Quy trình (lỗi) thì chưa gắn gì nên vẫn đóng tay được như phiếu không có quy trình.
 */
export function isProcedureAttached(facts: ProcedureTrackingFacts): boolean {
  return (
    Boolean(facts.procedureInstanceId) ||
    Boolean(facts.procedureStatus) ||
    Number(facts.procedureAttempt ?? 1) > 1
  );
}

/** Hồ sơ đang ở đâu, bằng lời, cho câu báo "chưa hoàn thành được". */
function position(status: string | null | undefined, stepName?: string | null): string {
  if (status === 'rejected') return 'hồ sơ đã bị từ chối';
  if (status === 'cancelled') return 'hồ sơ đã bị huỷ';
  if (status === 'reversed') return 'hồ sơ đã bị huỷ hiệu lực';
  return stepName ? `đang ở bước “${stepName}”` : 'chưa hoàn thành';
}

/** Lời báo 409 `PROCEDURE_NOT_COMPLETED` khi đóng tay phiếu mà hồ sơ chưa hoàn thành. */
export function completionBlockedMessage(input: {
  readonly instanceCode?: string | null;
  readonly procedureStatus?: string | null;
  readonly stepName?: string | null;
}): string {
  const subject = input.instanceCode ? `Phiếu gắn hồ sơ Quy trình ${input.instanceCode}` : 'Phiếu gắn hồ sơ Quy trình';
  const tail =
    input.procedureStatus === 'rejected' || input.procedureStatus === 'cancelled'
      ? 'Hãy xử lý theo lý do bị từ chối rồi gửi lại Quy trình.'
      : input.procedureStatus === 'reversed'
        ? 'Chờ Quy trình xử lý lại hồ sơ.'
        : 'Hoàn thành các đầu việc và chờ người duyệt xác nhận.';
  return `${subject} nên chỉ hoàn thành khi hồ sơ hoàn thành (hiện ${position(input.procedureStatus, input.stepName)}). ${tail}`;
}

/** Vế "hiện ..." dùng lại cho dòng lịch sử `completion_blocked`. */
export function procedurePositionText(status: string | null | undefined, stepName?: string | null): string {
  return position(status, stepName);
}

/** Tên chỗ đang chờ ghép từ danh sách nhãn; id thô (uuid) không phải nhãn đọc được nên bỏ. */
export function assigneeLabelFrom(labels: unknown, assignees: unknown): string | undefined {
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const readable = (value: unknown): string[] =>
    Array.isArray(value)
      ? value.filter((item): item is string => typeof item === 'string' && item.trim() !== '').map((item) => item.trim())
      : [];
  const fromLabels = readable(labels);
  const names = fromLabels.length > 0 ? fromLabels : readable(assignees).filter((item) => !UUID.test(item));
  return names.length > 0 ? names.join(', ').slice(0, 255) : undefined;
}
