import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { createIntegrationEvent } from '@enterprise-platform/contracts-integration';
import { businessTripDetails, type RequestProjectDetail } from './hrm-trip-details.js';
import { attachOverlappingRequestsToTrip, findRequestProjectLink } from './hrm-request-project-links.js';

/**
 * Đơn công tác gắn dự án vừa ĐỔI THỜI GIAN (sửa trực tiếp, kể cả sửa đơn đã duyệt): báo Workspace cập nhật thời gian ở lịch/đơn của dự án.
 * HRM không ghi vào bảng của Workspace, chỉ phát sự kiện; Workspace tự sửa dòng yêu cầu của đơn đó.
 */
export const HRM_PROJECT_REQUEST_RESCHEDULED = 'hrm.project_request.rescheduled';

/** Các dòng chi tiết có liên quan thời gian / nơi công tác; Workspace chỉ thay đúng các dòng này, giữ phần còn lại (phụ phí, lý do...). */
export const RESCHEDULE_DETAIL_LABELS: readonly string[] = ['Địa điểm công tác', 'Từ', 'Đến', 'Số ngày công tác'];

export interface TripRescheduledPayload {
  readonly requestKind: 'business_trip';
  readonly requestId: string;
  readonly projectId: string;
  readonly fromDate: string;
  readonly toDate: string;
  readonly detailsPatch: readonly RequestProjectDetail[];
  readonly changedAt: string;
}

/** Dựng nội dung sự kiện từ dòng đơn công tác SAU khi sửa. */
export function tripRescheduledPayload(updated: Record<string, unknown>, now: Date = new Date()): TripRescheduledPayload {
  const day = (value: unknown) => (value instanceof Date ? value.toISOString().slice(0, 10) : String(value ?? '').slice(0, 10));
  return {
    requestKind: 'business_trip',
    requestId: String(updated.id),
    projectId: String(updated.project_id),
    fromDate: day(updated.from_date),
    toDate: day(updated.to_date),
    detailsPatch: businessTripDetails(updated).filter((detail) => RESCHEDULE_DETAIL_LABELS.includes(detail.label)),
    changedAt: now.toISOString(),
  };
}

/**
 * Cùng giao dịch với việc sửa đơn: ghi sự kiện vào outbox (đi cùng hoặc không đi cùng việc sửa) và kéo thêm các đơn của nhân viên có ngày rơi vào
 * khoảng công tác mới (đơn đã gắn rồi thì giữ nguyên).
 */
export async function announceTripRescheduled(db: PoolClient, tenantId: string, updated: Record<string, unknown>): Promise<void> {
  if (!updated.project_id) return;
  const payload = tripRescheduledPayload(updated);
  const event = createIntegrationEvent({
    id: randomUUID(),
    type: HRM_PROJECT_REQUEST_RESCHEDULED,
    version: 1,
    tenantId,
    source: 'hrm',
    correlationId: payload.requestId,
    payload,
  });
  await db.query(
    `INSERT INTO integration_schema.outbox_events (id, aggregate_type, aggregate_id, event_type, event_version, payload, occurred_at)
     VALUES ($1,'hrm-request',$2,$3,$4,$5::jsonb,$6)`,
    [event.id, payload.requestId, event.type, event.version, JSON.stringify(event), event.occurredAt],
  );
  const link = await findRequestProjectLink(db, tenantId, 'business_trip', payload.requestId);
  if (!link) return;
  await attachOverlappingRequestsToTrip(db, {
    tenantId,
    tripId: payload.requestId,
    employeeId: String(updated.employee_id),
    initiatedBy: String(updated.created_by ?? updated.employee_id),
    project: { id: payload.projectId, code: link.projectCode ?? undefined, name: link.projectName ?? undefined },
    fromDate: payload.fromDate,
    toDate: payload.toDate,
  });
}
