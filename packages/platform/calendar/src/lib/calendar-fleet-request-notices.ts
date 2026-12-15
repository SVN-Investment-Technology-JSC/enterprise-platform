import { LEGACY_FLEET_NOTICE_PERMISSIONS } from './calendar-fleet-access.js';
import {
  fleetRequestLink,
  type CalendarFleetRequest,
  type CalendarFleetRequestNoticeAudience,
  type CalendarFleetRequestNoticeKind,
  type CoreCalendarFleetRequestPayload,
} from '@enterprise-platform/contracts-calendar';

/** Hai danh sách trong cài đặt luồng xe của Lịch biểu: người duyệt (nhận mỗi đăng ký mới) và người nhận thông báo (chỉ để biết). */
export interface RequestAudiences {
  readonly approverUserIds: readonly string[];
  readonly notifyUserIds: readonly string[];
}

export interface RequestDecisionDetail {
  readonly vehicleName?: string | null;
  readonly plateNo?: string | null;
  readonly driverName?: string | null;
  readonly reason?: string | null;
}

/**
 * Dự phòng khi Lịch biểu chưa chọn người duyệt nào: báo người giữ khoá cũ `dispatch` hoặc `settings` (như hành vi cũ). Đã chọn người duyệt thì chỉ báo họ,
 * không còn báo theo vai trò hay quyền.
 */
export const REQUEST_APPROVER_PERMISSIONS: readonly string[] = LEGACY_FLEET_NOTICE_PERMISSIONS;

const dedupe = (ids: readonly string[]): string[] => {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of ids) {
    const key = id.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(id);
  }
  return out;
};

/** Người được báo thêm (không phải người duyệt): người đăng ký chọn thêm cho chuyến này, và (khi có đăng ký mới) người nhận mọi đăng ký trong cấu hình. */
function informedOnRequest(request: CalendarFleetRequest, audiences: RequestAudiences, includeAlwaysNotified: boolean): string[] {
  return dedupe([...(includeAlwaysNotified ? audiences.notifyUserIds : []), ...request.notifyUsers.map((person) => person.userId)]).filter(
    (id) => id.toLowerCase() !== request.requesterUserId.toLowerCase(),
  );
}

/**
 * Các thông báo cần phát cho một bước của đăng ký xe. Chỉ trả nhóm có người nhận; người thao tác bị loại ở bộ thông báo (`actorUserId`).
 * - submitted: người duyệt trong cấu hình (chưa chọn ai thì dự phòng theo quyền cũ), và người được báo (`informed`: người nhận mọi đăng ký, người đăng ký chọn thêm);
 * - approved: người đăng ký, và người được báo thêm cho chuyến này (không gồm người nhận mọi đăng ký mới);
 * - rejected, returned: người đăng ký;
 * - withdrawn: người duyệt trong cấu hình.
 */
export function requestPayloads(
  kind: CalendarFleetRequestNoticeKind,
  request: CalendarFleetRequest,
  audiences: RequestAudiences,
  actor: { readonly userId: string; readonly name: string },
  detail: RequestDecisionDetail = {},
): CoreCalendarFleetRequestPayload[] {
  const base = (audience: CalendarFleetRequestNoticeAudience, recipientUserIds: readonly string[], recipientPermissions: readonly string[]): CoreCalendarFleetRequestPayload => ({
    requestId: request.id,
    kind,
    audience,
    recipientUserIds,
    recipientPermissions,
    requesterUserId: request.requesterUserId,
    requesterName: request.requesterName,
    startAt: request.startAt,
    endAt: request.endAt,
    origin: request.origin,
    destination: request.destination,
    purpose: request.purpose,
    priority: request.priority,
    projects: request.projects.map((project) => project.code || project.name).filter(Boolean),
    vehicleName: detail.vehicleName ?? null,
    plateNo: detail.plateNo ?? null,
    driverName: detail.driverName ?? null,
    reason: detail.reason ?? null,
    actorUserId: actor.userId,
    actorName: actor.name,
    deepLink: fleetRequestLink(request.id),
  });
  const out: CoreCalendarFleetRequestPayload[] = [];
  if (kind === 'submitted' || kind === 'withdrawn') {
    const approvers = dedupe(audiences.approverUserIds);
    out.push(base('approver', approvers, approvers.length > 0 ? [] : REQUEST_APPROVER_PERMISSIONS));
    if (kind === 'submitted') {
      const informed = informedOnRequest(request, audiences, true);
      if (informed.length > 0) out.push(base('informed', informed, []));
    }
  } else {
    out.push(base('requester', [request.requesterUserId], []));
    if (kind === 'approved') {
      const informed = informedOnRequest(request, audiences, false);
      if (informed.length > 0) out.push(base('informed', informed, []));
    }
  }
  return out;
}
