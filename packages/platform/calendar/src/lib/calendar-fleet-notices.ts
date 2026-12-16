import {
  fleetDispatchLink,
  type CalendarDispatch,
  type CalendarFleetTripAudience,
  type CalendarFleetTripKind,
  type CoreCalendarFleetTripPayload,
} from '@enterprise-platform/contracts-calendar';

/** Một lịch điều xe kèm tài khoản của tài xế (tài xế có thể chỉ là tên, không có tài khoản). */
export interface TripSnapshot {
  readonly dispatch: CalendarDispatch;
  readonly driverUserId: string | null;
}

/** Một thông báo cần phát: ai nhận, loại, và những gì đã đổi (chỉ có với `changed`). */
export interface TripNotice {
  readonly audience: CalendarFleetTripAudience;
  readonly kind: CalendarFleetTripKind;
  readonly userId: string;
  readonly changes: readonly string[];
}

const same = (a: string | null, b: string | null): boolean => (a ?? '').toLowerCase() === (b ?? '').toLowerCase();

const projectKey = (dispatch: CalendarDispatch): string =>
  dispatch.projects
    .map((project) => project.id)
    .sort()
    .join(',');

/**
 * Những điều người đi xe quan tâm đã đổi giữa hai bản của một lịch điều xe. Số người đi và ghi chú không tính:
 * sửa hai thứ đó không làm phát sinh thông báo.
 */
export function tripChanges(before: CalendarDispatch, after: CalendarDispatch): string[] {
  const changes: string[] = [];
  if (before.vehicleId !== after.vehicleId) changes.push('xe');
  if ((before.driverId ?? '') !== (after.driverId ?? '')) changes.push('tài xế');
  if (before.startAt !== after.startAt) changes.push('giờ đi');
  if (before.endAt !== after.endAt) changes.push('giờ về');
  if ((before.destination ?? '') !== (after.destination ?? '')) changes.push('nơi đến');
  if ((before.purpose ?? '') !== (after.purpose ?? '')) changes.push('mục đích');
  if (projectKey(before) !== projectKey(after)) changes.push('dự án');
  return changes;
}

/** Thông báo cho một vai (tài xế hoặc người đặt xe) khi người giữ vai đổi từ `from` sang `to`. */
function transition(audience: CalendarFleetTripAudience, from: string | null, to: string | null, changes: readonly string[]): TripNotice[] {
  if (from && to && same(from, to)) return changes.length > 0 ? [{ audience, kind: 'changed', userId: to, changes }] : [];
  const out: TripNotice[] = [];
  if (from) out.push({ audience, kind: 'released', userId: from, changes: [] });
  if (to) out.push({ audience, kind: 'assigned', userId: to, changes: [] });
  return out;
}

/** Người vừa là tài xế vừa là người đặt xe chỉ nhận một thông báo (của tài xế), trừ khi họ vừa thôi làm tài xế. */
function dedupe(notices: readonly TripNotice[]): TripNotice[] {
  const driving = new Set(notices.filter((notice) => notice.audience === 'driver' && notice.kind !== 'released').map((notice) => notice.userId.toLowerCase()));
  return notices.filter((notice) => notice.audience === 'driver' || !driving.has(notice.userId.toLowerCase()));
}

export function noticesForCreate(snapshot: TripSnapshot): TripNotice[] {
  const { dispatch, driverUserId } = snapshot;
  return dedupe([...transition('driver', null, driverUserId, []), ...transition('requester', null, dispatch.requesterUserId, [])]);
}

export function noticesForUpdate(before: TripSnapshot, after: TripSnapshot): TripNotice[] {
  const changes = tripChanges(before.dispatch, after.dispatch);
  if (changes.length === 0 && same(before.driverUserId, after.driverUserId) && same(before.dispatch.requesterUserId, after.dispatch.requesterUserId)) return [];
  return dedupe([
    ...transition('driver', before.driverUserId, after.driverUserId, changes),
    ...transition('requester', before.dispatch.requesterUserId, after.dispatch.requesterUserId, changes),
  ]);
}

export function noticesForCancel(snapshot: TripSnapshot): TripNotice[] {
  const { dispatch, driverUserId } = snapshot;
  const notices: TripNotice[] = [];
  if (driverUserId) notices.push({ audience: 'driver', kind: 'cancelled', userId: driverUserId, changes: [] });
  if (dispatch.requesterUserId) notices.push({ audience: 'requester', kind: 'cancelled', userId: dispatch.requesterUserId, changes: [] });
  return dedupe(notices);
}

/**
 * Gom các thông báo cùng (vai, loại, nội dung thay đổi) thành một sự kiện để một lô nhiều người nhận chung một dòng outbox.
 * `trip` là lịch dùng để viết nội dung (với lô nhiều khoảng thời gian: khoảng đầu và cuối).
 */
export function tripPayloads(
  notices: readonly TripNotice[],
  trip: { readonly first: CalendarDispatch; readonly last: CalendarDispatch; readonly periodCount: number },
  actor: { readonly userId: string; readonly name: string },
): CoreCalendarFleetTripPayload[] {
  const groups = new Map<string, { audience: CalendarFleetTripAudience; kind: CalendarFleetTripKind; changes: readonly string[]; users: string[] }>();
  for (const notice of notices) {
    const key = `${notice.audience}|${notice.kind}|${notice.changes.join(',')}`;
    const group = groups.get(key) ?? { audience: notice.audience, kind: notice.kind, changes: notice.changes, users: [] };
    group.users.push(notice.userId);
    groups.set(key, group);
  }
  const { first, last, periodCount } = trip;
  return [...groups.values()].map((group) => ({
    eventId: first.id,
    kind: group.kind,
    audience: group.audience,
    recipientUserIds: group.users,
    vehicleName: first.vehicleName,
    plateNo: first.plateNo,
    driverName: first.driverName,
    startAt: first.startAt,
    endAt: last.endAt,
    periodCount,
    destination: first.destination,
    purpose: first.purpose,
    projects: first.projects.map((project) => project.code || project.name).filter(Boolean),
    changes: group.changes,
    actorUserId: actor.userId,
    actorName: actor.name,
    deepLink: fleetDispatchLink(first.id, first.startAt),
  }));
}
