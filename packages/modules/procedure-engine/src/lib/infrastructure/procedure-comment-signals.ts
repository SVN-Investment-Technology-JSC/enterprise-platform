import type { ProcedureInstance } from '@enterprise-platform/contracts-procedure-engine';

export interface ProcedureCommentSignalEvent {
  readonly type: 'procedure.comment.posted';
  readonly aggregateType: 'procedure-instance';
  readonly aggregateId: string;
  readonly payload: {
    readonly instanceId: string;
    readonly activityId: string;
    readonly actorUserId: string;
  };
}

/**
 * Tín hiệu thời gian thực "hồ sơ có thay đổi ở trao đổi": một cái cho mỗi trao đổi MỚI, mỗi trao đổi vừa được SỬA (`editedAt` đổi) và
 * mỗi trao đổi vừa bị XOÁ (có ở bản trước, không còn ở bản sau) để người đang mở hồ sơ tải lại.
 *
 * Chỉ mang id, không mang nội dung: người đang mở hồ sơ gọi lại API có kiểm quyền để lấy tin.
 * Không có danh sách người nhận: tín hiệu được đưa vào PHÒNG của hồ sơ, nơi chỉ những người đang
 * mở hồ sơ (và đã được kiểm là người tham gia) có mặt. Chỉ tính các mục `comment` nên các thao tác
 * khác trên hồ sơ không sinh tín hiệu.
 */
export function procedureCommentSignals(
  before: readonly ProcedureInstance[],
  after: readonly ProcedureInstance[],
): readonly ProcedureCommentSignalEvent[] {
  const previous = new Map(before.map((instance) => [instance.id, instance]));
  const events: ProcedureCommentSignalEvent[] = [];
  const push = (instanceId: string, entry: { id: string; actorId: string }) =>
    events.push({
      type: 'procedure.comment.posted',
      aggregateType: 'procedure-instance',
      aggregateId: instanceId,
      payload: { instanceId, activityId: entry.id, actorUserId: entry.actorId },
    });
  for (const instance of after) {
    const prior = previous.get(instance.id);
    const priorById = new Map((prior?.activity ?? []).map((entry) => [entry.id, entry]));
    for (const entry of instance.activity) {
      if (entry.action !== 'comment') continue;
      const old = priorById.get(entry.id);
      if (!old || old.editedAt !== entry.editedAt) push(instance.id, entry);
    }
    // Trao đổi đã xoá khỏi nhật ký: người đang xem phải thấy nó biến mất.
    if (prior) {
      const now = new Set(instance.activity.map((entry) => entry.id));
      for (const entry of prior.activity) if (entry.action === 'comment' && !now.has(entry.id)) push(instance.id, entry);
    }
  }
  return events;
}
