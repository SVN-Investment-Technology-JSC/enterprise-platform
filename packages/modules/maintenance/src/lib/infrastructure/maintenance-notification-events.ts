export type MaintenanceNotificationKind =
  | 'assigned'
  | 'completed'
  | 'dispatch-failed'
  /** Phiếu quay lại mở vì hồ sơ Quy trình bị từ chối, huỷ hoặc huỷ hiệu lực; `summary` nêu lý do. */
  | 'reopened';

export interface MaintenanceOccurrenceNotificationInput {
  readonly occurrenceId: string;
  readonly code?: string;
  readonly title: string;
  readonly assigneeUserId?: string;
  readonly actorUserId?: string;
  readonly recipientUserIds?: readonly string[];
  readonly summary?: string;
}

export interface MaintenanceNotificationEvent {
  readonly type: string;
  readonly aggregateType: 'maintenance-occurrence';
  readonly aggregateId: string;
  readonly payload: Readonly<Record<string, unknown>>;
}

export function maintenanceOccurrenceEvent(
  kind: MaintenanceNotificationKind,
  input: MaintenanceOccurrenceNotificationInput,
): MaintenanceNotificationEvent {
  const eventType = {
    assigned: 'maintenance.occurrence.assigned',
    completed: 'maintenance.occurrence.completed',
    'dispatch-failed': 'maintenance.dispatch.failed',
    reopened: 'maintenance.occurrence.reopened',
  }[kind];
  return {
    type: eventType,
    aggregateType: 'maintenance-occurrence',
    aggregateId: input.occurrenceId,
    payload: {
      occurrenceId: input.occurrenceId,
      code: input.code,
      title: input.title,
      assigneeUserId: input.assigneeUserId,
      actorUserId: input.actorUserId,
      recipientUserIds: input.recipientUserIds ?? [],
      summary: input.summary,
    },
  };
}
