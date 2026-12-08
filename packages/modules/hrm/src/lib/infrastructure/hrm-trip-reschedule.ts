import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { createIntegrationEvent } from '@enterprise-platform/contracts-integration';
import { businessTripDetails, type RequestProjectDetail } from './hrm-trip-details.js';
import { ACTIVE_TRIP_STATUSES, DATED_REQUESTS, attachOverlappingRequestsToTrip, findRequestProjectLink } from './hrm-request-project-links.js';
import type { HrmRequestKind } from '@enterprise-platform/contracts-hrm';

/**
 * Đơn công tác gắn dự án vừa ĐỔI THỜI GIAN (sửa trực tiếp, kể cả sửa đơn đã duyệt): báo Workspace cập nhật thời gian ở lịch/đơn của dự án.
 * HRM không ghi vào bảng của Workspace, chỉ phát sự kiện; Workspace tự sửa dòng yêu cầu của đơn đó.
 */
export const HRM_PROJECT_REQUEST_RESCHEDULED = 'hrm.project_request.rescheduled';

/** Đơn đã được kéo vào dự án theo đơn công tác này nhưng sau khi đổi thời gian không còn rơi vào khoảng công tác: gỡ khỏi dự án (hoặc chuyển sang đơn công tác khác còn phủ nó). */
export const HRM_PROJECT_REQUEST_UNLINKED = 'hrm.project_request.unlinked';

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
  // Gỡ trước, kéo thêm sau: đơn đã gỡ không bị kéo lại, đơn mới rơi vào khoảng mới được gắn.
  await unlinkNoLongerOverlapping(db, tenantId, {
    id: payload.requestId,
    employeeId: String(updated.employee_id),
    projectId: payload.projectId,
    fromDate: payload.fromDate,
    toDate: payload.toDate,
  });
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

export interface TripUnlinkedPayload {
  readonly requestKind: string;
  readonly requestId: string;
  /** Đơn công tác vừa đổi thời gian (đơn đã kéo đơn này vào dự án). */
  readonly tripId: string;
  /** Có: đơn vẫn nằm trong dự án nhưng nay đi theo đơn công tác khác còn phủ ngày của nó. Vắng: gỡ khỏi dự án. */
  readonly newViaRequestId: string | null;
  readonly changedAt: string;
}

/** Hai khoảng ngày (YYYY-MM-DD) có giao nhau không. */
export function rangesOverlap(aFrom: string, aTo: string, bFrom: string, bTo: string): boolean {
  return aFrom <= bTo && aTo >= bFrom;
}

/**
 * Sau khi đơn công tác đổi thời gian: duyệt các đơn đã được kéo vào dự án theo nó. Đơn không còn rơi vào khoảng mới thì gỡ liên kết ở HRM và báo Workspace gỡ khỏi
 * dự án; nếu một đơn công tác KHÁC của cùng nhân viên, cùng dự án vẫn phủ ngày của đơn đó thì chuyển liên kết sang đơn công tác ấy thay vì gỡ.
 */
export async function unlinkNoLongerOverlapping(
  db: PoolClient,
  tenantId: string,
  trip: { readonly id: string; readonly employeeId: string; readonly projectId: string; readonly fromDate: string; readonly toDate: string },
): Promise<{ readonly unlinked: number; readonly moved: number }> {
  const linked = await db.query(
    `SELECT id, request_kind, request_id FROM hrm_schema.request_project_links
      WHERE tenant_id=$1 AND link_type='BUSINESS_TRIP' AND via_request_id=$2`,
    [tenantId, trip.id],
  );
  let unlinked = 0;
  let moved = 0;
  for (const link of linked.rows) {
    const spec = DATED_REQUESTS[link.request_kind as HrmRequestKind];
    if (!spec) continue;
    const range = (
      await db.query(
        `SELECT to_char(${spec.from},'YYYY-MM-DD') AS from_date, to_char(${spec.to},'YYYY-MM-DD') AS to_date
           FROM hrm_schema.${spec.table} WHERE tenant_id=$1 AND id=$2`,
        [tenantId, link.request_id],
      )
    ).rows[0];
    // Đơn đã bị xoá khỏi HRM: không còn gì để giữ trong dự án.
    const from = range?.from_date as string | undefined;
    const to = range?.to_date as string | undefined;
    if (from && to && rangesOverlap(from, to, trip.fromDate, trip.toDate)) continue;
    let newVia: string | null = null;
    if (from && to) {
      const other = await db.query(
        `SELECT t.id FROM hrm_schema.business_trip_requests t
           JOIN hrm_schema.request_project_links l
             ON l.tenant_id=t.tenant_id AND l.request_kind='business_trip' AND l.request_id=t.id AND l.link_type='DIRECT'
            AND l.project_id=$3 AND l.status<>'REJECTED'
          WHERE t.tenant_id=$1 AND t.employee_id=$2 AND t.id<>$4 AND t.status = ANY($5::text[])
            AND t.from_date <= $7::date AND t.to_date >= $6::date
          LIMIT 1`,
        [tenantId, trip.employeeId, trip.projectId, trip.id, ACTIVE_TRIP_STATUSES, from, to],
      );
      newVia = (other.rows[0]?.id as string | undefined) ?? null;
    }
    if (newVia) {
      await db.query(`UPDATE hrm_schema.request_project_links SET via_request_id=$2 WHERE id=$1`, [link.id, newVia]);
      moved += 1;
    } else {
      await db.query(`DELETE FROM hrm_schema.request_project_links WHERE id=$1`, [link.id]);
      unlinked += 1;
    }
    const payload: TripUnlinkedPayload = {
      requestKind: String(link.request_kind),
      requestId: String(link.request_id),
      tripId: trip.id,
      newViaRequestId: newVia,
      changedAt: new Date().toISOString(),
    };
    const event = createIntegrationEvent({
      id: randomUUID(),
      type: HRM_PROJECT_REQUEST_UNLINKED,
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
  }
  return { unlinked, moved };
}
