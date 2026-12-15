import { tenantActionAcceptors } from '@enterprise-platform/contracts-identity';
import {
  fleetRequestLink,
  type CalendarFleetRequest,
  type CalendarFleetRequestNoticeAudience,
  type CalendarFleetRequestNoticeKind,
  type CoreCalendarFleetRequestPayload,
} from '@enterprise-platform/contracts-calendar';

/** Người nhận mọi đăng ký mới (chỉ để biết) cấu hình trong cài đặt luồng duyệt. Người duyệt không lưu ở đây: họ là người giữ quyền duyệt. */
export interface RequestAudiences {
  readonly notifyUserIds: readonly string[];
}

export interface RequestDecisionDetail {
  readonly vehicleName?: string | null;
  readonly plateNo?: string | null;
  readonly driverName?: string | null;
  readonly reason?: string | null;
}

/** Quyền nhận thông báo "có đăng ký xe mới": người giữ quyền duyệt hoặc quyền rộng hơn đã gồm nó (cấu hình Lịch biểu). Người chỉ điều chỉnh lịch thì không. */
export const REQUEST_APPROVER_PERMISSIONS: readonly string[] = tenantActionAcceptors('core.calendar.fleet.approve');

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
 * - submitted: người giữ quyền duyệt, và người được báo (`informed`: người nhận mọi đăng ký, người đăng ký chọn thêm);
 * - approved: người đăng ký, và người được báo thêm cho chuyến này (không gồm người nhận mọi đăng ký mới);
 * - rejected, returned: người đăng ký;
 * - withdrawn: người duyệt.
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
    out.push(base('approver', [], REQUEST_APPROVER_PERMISSIONS));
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
