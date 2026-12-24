/**
 * Sự cố bảo trì GẮN VỚI CHAT KHÁCH (ERP Connect): Bảo trì phát `maintenance.incident.changed` cùng transaction với mỗi thay đổi của phiếu có
 * `connect_conversation_id` (giao người, check-in, hoàn thành, nghiệm thu, mở lại, đổi trạng thái theo Quy trình). Worker (hàng đợi
 * `connect.work.v1`) cập nhật thẻ phiếu trong chat, ghi một dòng hệ thống ("SAVINA đã điều KS. Dũng đến hiện trường") và gửi thẻ
 * "Báo cáo xử lý" khi hoàn thành. Payload là ẢNH CHỤP đủ để dựng lại thẻ, nên Connect không phải đọc schema của Bảo trì.
 * Phiếu không gắn chat thì không phát (thông báo thường vẫn đi qua `maintenance.occurrence.*`).
 */
export const MAINTENANCE_INCIDENT_CHANGED = 'maintenance.incident.changed';

export type MaintenanceIncidentChange =
  | 'created'
  | 'assigned'
  | 'checked_in'
  | 'status'
  | 'completed'
  | 'accepted'
  | 'acceptance_rejected'
  | 'reopened';

export interface MaintenanceIncidentChangedPayload {
  readonly change: MaintenanceIncidentChange;
  readonly occurrenceId: string;
  readonly code: string;
  readonly title: string;
  readonly assetCode: string;
  /** Emergency | High | Normal | Low. */
  readonly priority: string;
  /** Trạng thái phiếu của Bảo trì (`in_progress`, `completed`...). */
  readonly status: string;
  readonly assigneeId: string | null;
  readonly assigneeName: string | null;
  readonly slaResponseDueAt: string | null;
  readonly slaResolveDueAt: string | null;
  readonly checkedInAt: string | null;
  readonly checkInNote: string | null;
  readonly completedAt: string | null;
  readonly completionNote: string | null;
  readonly acceptance: { readonly decision: 'accepted' | 'rejected'; readonly note: string | null; readonly byName: string | null; readonly at: string } | null;
  /** Chat phiếu (nhóm Connect) và tin gốc của khách. */
  readonly connectConversationId: string;
  readonly connectMessageId: string | null;
  readonly crmCustomerId: string | null;
  /** Người thao tác (tên hiển thị) và câu tóm tắt cho dòng hệ thống; rỗng khi do hệ thống. */
  readonly actorName: string | null;
  readonly summary: string | null;
  readonly changedAt: string;
}

export function isMaintenanceIncidentChangedEvent(type: string): boolean {
  return type === MAINTENANCE_INCIDENT_CHANGED;
}
