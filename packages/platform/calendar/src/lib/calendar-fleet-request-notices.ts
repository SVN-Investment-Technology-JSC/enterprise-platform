import { tenantActionAcceptors } from '@enterprise-platform/contracts-identity';
import {
  fleetRequestLink,
  type CalendarFleetRequest,
  type CalendarFleetRequestNoticeAudience,
  type CalendarFleetRequestNoticeKind,
  type CoreCalendarFleetRequestPayload,
} from '@enterprise-platform/contracts-calendar';

/** Những người được báo ngoài người duyệt: cấu hình của luồng duyệt cộng người đăng ký chọn thêm. */
export interface RequestAudiences {
  /** Người phụ trách duyệt xe trong cấu hình: nhận mỗi đăng ký mới (cùng người giữ quyền duyệt). */
  readonly approverUserIds: readonly string[];
  /** Người nhận mỗi đăng ký mới (chỉ để biết). */
  readonly notifyUserIds: readonly string[];
  /** Người nhận khi đăng ký chọn "cần báo lãnh đạo". */
  readonly bossUserIds: readonly string[];
}

export interface RequestDecisionDetail {
  readonly vehicleName?: string | null;
  readonly plateNo?: string | null;
  readonly driverName?: string | null;
  readonly reason?: string | null;
}

/** Quyền nhận thông báo "có đăng ký xe mới": người giữ quyền duyệt hoặc quyền rộng hơn đã gồm nó (điều xe, cấu hình). */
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

/** Người được báo thêm (không phải người duyệt): lãnh đạo khi đăng ký chọn "cần báo", và người đăng ký chọn thêm. */
function informedOnRequest(request: CalendarFleetRequest, audiences: RequestAudiences, includeAlwaysNotified: boolean): string[] {
  return dedupe([
    ...(includeAlwaysNotified ? audiences.notifyUserIds : []),
    ...(request.notifyBoss ? audiences.bossUserIds : []),
    ...request.notifyUsers.map((person) => person.userId),
  ]).filter((id) => id.toLowerCase() !== request.requesterUserId.toLowerCase());
}

/**
 * Các thông báo cần phát cho một bước của đăng ký xe. Chỉ trả nhóm có người nhận; người thao tác bị loại ở bộ thông báo (`actorUserId`).
 * - submitted: người duyệt (cấu hình + người giữ quyền duyệt), và người được báo (`informed`) không trùng người duyệt đã chỉ định;
 * - approved: người đăng ký, và người được báo (lãnh đạo, người chọn thêm);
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
    out.push(base('approver', dedupe(audiences.approverUserIds), REQUEST_APPROVER_PERMISSIONS));
    if (kind === 'submitted') {
      const approvers = new Set(audiences.approverUserIds.map((id) => id.toLowerCase()));
      const informed = informedOnRequest(request, audiences, true).filter((id) => !approvers.has(id.toLowerCase()));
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
