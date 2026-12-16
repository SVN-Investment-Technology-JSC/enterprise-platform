import type {
  CalendarFeedSetting,
  CalendarFeedSource,
  CalendarItem,
  CalendarRelation,
  CalendarPendingItem,
  HrmCalendarFeed,
  HrmCalendarPending,
} from '@enterprise-platform/contracts-calendar';
import { localDayStart } from './calendar-recurrence.js';

const DAY_MS = 24 * 60 * 60 * 1000;

/** Nguồn dữ liệu HRM cho lịch (leave, trip, sinh nhật, ngày lễ). Có thể thay bằng bản giả khi kiểm thử. */
export interface HrmCalendarFeedClient {
  /** Trả null khi không lấy được (HRM tắt, lỗi, quá hạn): lịch vẫn hiển thị các mục EVENT. */
  read(tenantId: string, query: { readonly from: string; readonly to: string; readonly userIds: readonly string[] }): Promise<HrmCalendarFeed | null>;
  /** Đơn nghỉ và công tác CHƯA duyệt cho cột "Chờ duyệt". Trả null khi không lấy được; cột chỉ trống, lịch vẫn dùng được. */
  readPending(tenantId: string, query: { readonly from: string; readonly to: string; readonly userIds: readonly string[] }): Promise<HrmCalendarPending | null>;
}

export const HRM_CALENDAR_FEED_CLIENT = Symbol('HRM_CALENDAR_FEED_CLIENT');

/** Số người tối đa mỗi lần gọi HRM (HRM giới hạn 300). */
const FEED_BATCH = 250;

const EMPTY_FEED: HrmCalendarFeed = { leaves: [], trips: [], birthdays: [], holidays: [] };

/**
 * Gọi `GET /v1/internal/calendar/feed` của HRM bằng service token (cùng cách `HttpFleetAvailabilityClient` của
 * Workspace). Core không đọc `hrm_schema`. Mọi lỗi đều được nuốt và trả null: thiếu dữ liệu HRM không được làm hỏng
 * các lịch do người dùng tạo.
 */
export class HttpHrmCalendarFeedClient implements HrmCalendarFeedClient {
  constructor(
    private readonly hrmApiUrl: string = process.env['HRM_API_URL'] ?? 'http://localhost:3339/api/hrm',
    private readonly timeoutMs = 5000,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly warn: (message: string) => void = (message) => console.warn(message),
  ) {}

  /** HRM nhận tối đa 300 người mỗi lần: phạm vi lớn hơn thì chia lô rồi gộp lại. */
  async read(
    tenantId: string,
    query: { readonly from: string; readonly to: string; readonly userIds: readonly string[] },
  ): Promise<HrmCalendarFeed | null> {
    const results = await this.readBatches(tenantId, query, 'feed', normalizeFeed);
    if (results.length === 0) return null;
    const holidays = new Map(results.flatMap((feed) => feed.holidays).map((h) => [`${h.date}|${h.name}`, h]));
    return {
      leaves: results.flatMap((feed) => feed.leaves),
      trips: results.flatMap((feed) => feed.trips),
      birthdays: results.flatMap((feed) => feed.birthdays),
      holidays: [...holidays.values()],
    };
  }

  async readPending(
    tenantId: string,
    query: { readonly from: string; readonly to: string; readonly userIds: readonly string[] },
  ): Promise<HrmCalendarPending | null> {
    const results = await this.readBatches(tenantId, query, 'pending', normalizePending);
    if (results.length === 0) return null;
    return { leaves: results.flatMap((r) => r.leaves), trips: results.flatMap((r) => r.trips) };
  }

  /** Gọi từng lô (tối đa `FEED_BATCH` người); lô lỗi bị bỏ, không lô nào đọc được thì mảng rỗng. */
  private async readBatches<T>(
    tenantId: string,
    query: { readonly from: string; readonly to: string; readonly userIds: readonly string[] },
    route: 'feed' | 'pending',
    normalize: (value: never) => T,
  ): Promise<T[]> {
    const batches: string[][] = [];
    for (let i = 0; i < query.userIds.length; i += FEED_BATCH) batches.push(query.userIds.slice(i, i + FEED_BATCH));
    if (batches.length === 0) batches.push([]);
    const results = await Promise.all(batches.map((userIds) => this.readBatch(tenantId, { ...query, userIds }, route, normalize)));
    return results.filter((result) => result !== null) as T[];
  }

  private async readBatch<T>(
    tenantId: string,
    query: { readonly from: string; readonly to: string; readonly userIds: readonly string[] },
    route: 'feed' | 'pending',
    normalize: (value: never) => T,
  ): Promise<T | null> {
    const token = process.env['INTERNAL_SERVICE_TOKEN'];
    if (!token) {
      this.warn('[calendar] Chưa cấu hình INTERNAL_SERVICE_TOKEN: bỏ qua nguồn nghỉ phép/công tác/sinh nhật/ngày lễ của HRM.');
      return null;
    }
    const params = new URLSearchParams({ from: query.from, to: query.to, userIds: query.userIds.join(',') });
    try {
      const response = await this.fetchImpl(`${this.hrmApiUrl.replace(/\/+$/, '')}/v1/internal/calendar/${route}?${params}`, {
        headers: { 'x-tenant-id': tenantId, 'x-service-token': token },
        signal: AbortSignal.timeout(this.timeoutMs),
        redirect: 'error',
      });
      if (!response.ok) {
        this.warn(`[calendar] HRM không trả nguồn lịch (${response.status}).`);
        return null;
      }
      const body = (await response.json()) as { data?: unknown };
      return normalize((body && typeof body === 'object' && 'data' in body && body.data ? body.data : body) as never);
    } catch (error) {
      this.warn(`[calendar] Không kết nối được HRM để lấy nguồn lịch: ${error instanceof Error ? error.message : 'lỗi không rõ'}.`);
      return null;
    }
  }
}

/** Chấp nhận phản hồi thiếu trường: mảng thiếu coi là rỗng, phần tử sai hình dạng bị bỏ. */
export function normalizeFeed(value: Partial<HrmCalendarFeed> | null | undefined): HrmCalendarFeed {
  if (!value || typeof value !== 'object') return EMPTY_FEED;
  const list = <T>(items: unknown, valid: (item: Record<string, unknown>) => boolean): T[] =>
    Array.isArray(items) ? (items.filter((item) => item && typeof item === 'object' && valid(item as Record<string, unknown>)) as T[]) : [];
  const text = (item: Record<string, unknown>, key: string) => typeof item[key] === 'string' && (item[key] as string).length > 0;
  return {
    leaves: list(value.leaves, (i) => text(i, 'requestId') && text(i, 'userId') && text(i, 'fromDate') && text(i, 'toDate')),
    trips: list(value.trips, (i) => text(i, 'requestId') && text(i, 'userId') && text(i, 'fromDate') && text(i, 'toDate')),
    birthdays: list(value.birthdays, (i) => text(i, 'userId') && text(i, 'date')),
    holidays: list(value.holidays, (i) => text(i, 'date') && text(i, 'name')),
  };
}

export interface FeedItemContext {
  /** Cấu hình bật/tắt và màu của từng nguồn. Nguồn thiếu cấu hình coi là tắt. */
  readonly settings: ReadonlyMap<CalendarFeedSource, CalendarFeedSetting>;
  /** Những người đang được xem; mục của người ngoài tập này bị bỏ. */
  readonly subjectUserIds: ReadonlySet<string>;
  readonly names: ReadonlyMap<string, string>;
  readonly relationOf: (userId: string) => CalendarRelation;
  /** Nguồn người xem muốn (rỗng/undefined là tất cả). */
  readonly sources?: ReadonlySet<string>;
}

/** Ngày yyyy-mm-dd (giờ địa phương) -> khoảng thời gian cả ngày `[00:00, 00:00 ngày sau)`. */
function dayRange(fromDate: string, toDate: string): { startAt: string; endAt: string } | null {
  const start = localDayStart(fromDate);
  const lastDay = localDayStart(toDate);
  if (!start || !lastDay || lastDay.getTime() < start.getTime()) return null;
  return { startAt: start.toISOString(), endAt: new Date(lastDay.getTime() + DAY_MS).toISOString() };
}

/** Chuyển phản hồi của HRM thành các mục lịch, áp bật/tắt, màu và phạm vi người xem. */
export function feedToItems(feed: HrmCalendarFeed, context: FeedItemContext): CalendarItem[] {
  const items: CalendarItem[] = [];
  const wants = (source: CalendarFeedSource) =>
    context.settings.get(source)?.enabled === true && (!context.sources || context.sources.size === 0 || context.sources.has(source));
  const colorOf = (source: CalendarFeedSource) => context.settings.get(source)?.color ?? '#64748b';
  // Đơn của chính mình mở ở "Đơn từ của tôi"; đơn của người khác mở ở màn Duyệt đơn (HRM tự kiểm quyền xem đơn đó).
  const linkFor = (userId: string, requestId: string, type: 'leave' | 'business_trip') =>
    context.relationOf(userId) === 'SELF'
      ? `/modules/hrm/requests?request=${encodeURIComponent(requestId)}`
      : `/modules/hrm/approvals?type=${type}&request=${encodeURIComponent(requestId)}`;

  if (wants('LEAVE')) {
    for (const leave of feed.leaves) {
      if (!context.subjectUserIds.has(leave.userId)) continue;
      const range = dayRange(leave.fromDate, leave.toDate);
      if (!range) continue;
      const half = leave.halfDay && leave.fromDate === leave.toDate ? ' (nửa ngày)' : '';
      items.push({
        key: `LEAVE:${leave.requestId}:${leave.userId}`,
        source: 'LEAVE',
        refId: leave.requestId,
        occurrenceStart: null,
        title: `${leave.leaveTypeName?.trim() || 'Nghỉ phép'}${half}`,
        ...range,
        allDay: true,
        color: colorOf('LEAVE'),
        subjectUserId: leave.userId,
        subjectName: context.names.get(leave.userId) ?? null,
        masked: false,
        roomName: null,
        typeName: leave.leaveTypeName ?? null,
        link: linkFor(leave.userId, leave.requestId, 'leave'),
      });
    }
  }

  if (wants('TRIP')) {
    for (const trip of feed.trips) {
      if (!context.subjectUserIds.has(trip.userId)) continue;
      const range = dayRange(trip.fromDate, trip.toDate);
      if (!range) continue;
      const half = trip.halfDay && trip.fromDate === trip.toDate ? ' (nửa ngày)' : '';
      const where = trip.destination?.trim() || trip.projectName?.trim();
      items.push({
        key: `TRIP:${trip.requestId}:${trip.userId}`,
        source: 'TRIP',
        refId: trip.requestId,
        occurrenceStart: null,
        title: `Công tác${where ? `: ${where}` : ''}${half}`,
        ...range,
        allDay: true,
        color: colorOf('TRIP'),
        subjectUserId: trip.userId,
        subjectName: context.names.get(trip.userId) ?? null,
        masked: false,
        roomName: null,
        typeName: null,
        link: linkFor(trip.userId, trip.requestId, 'business_trip'),
      });
    }
  }

  if (wants('BIRTHDAY')) {
    for (const birthday of feed.birthdays) {
      if (!context.subjectUserIds.has(birthday.userId)) continue;
      const range = dayRange(birthday.date, birthday.date);
      if (!range) continue;
      const name = context.names.get(birthday.userId) ?? null;
      items.push({
        key: `BIRTHDAY:${birthday.date}:${birthday.userId}`,
        source: 'BIRTHDAY',
        refId: null,
        occurrenceStart: null,
        title: name ? `Sinh nhật ${name}` : 'Sinh nhật',
        ...range,
        allDay: true,
        color: colorOf('BIRTHDAY'),
        subjectUserId: birthday.userId,
        subjectName: name,
        masked: false,
        roomName: null,
        typeName: null,
        link: null,
      });
    }
  }

  if (wants('HOLIDAY')) {
    for (const holiday of feed.holidays) {
      const range = dayRange(holiday.date, holiday.date);
      if (!range) continue;
      items.push({
        key: `HOLIDAY:${holiday.date}`,
        source: 'HOLIDAY',
        refId: null,
        occurrenceStart: null,
        title: holiday.name,
        ...range,
        allDay: true,
        color: colorOf('HOLIDAY'),
        subjectUserId: null,
        subjectName: null,
        masked: false,
        roomName: null,
        typeName: holiday.paid ? 'Nghỉ hưởng lương' : null,
        link: null,
      });
    }
  }
  return items;
}

const EMPTY_PENDING: HrmCalendarPending = { leaves: [], trips: [] };

/** Như `normalizeFeed` cho đơn chưa duyệt: thiếu mảng coi là rỗng, phần tử sai hình dạng bị bỏ, tên người duyệt chỉ nhận chuỗi. */
export function normalizePending(value: Partial<HrmCalendarPending> | null | undefined): HrmCalendarPending {
  if (!value || typeof value !== 'object') return EMPTY_PENDING;
  const text = (item: Record<string, unknown>, key: string) => typeof item[key] === 'string' && (item[key] as string).length > 0;
  const list = <T>(items: unknown): T[] =>
    Array.isArray(items)
      ? (items
          .filter((item) => item && typeof item === 'object' && text(item as Record<string, unknown>, 'requestId') && text(item as Record<string, unknown>, 'userId') && text(item as Record<string, unknown>, 'fromDate') && text(item as Record<string, unknown>, 'toDate'))
          .map((item) => {
            const names = (item as { approverNames?: unknown }).approverNames;
            return { ...(item as object), approverNames: Array.isArray(names) ? names.filter((n): n is string => typeof n === 'string' && n.length > 0) : [] };
          }) as T[])
      : [];
  return { leaves: list(value.leaves), trips: list(value.trips) };
}

export interface PendingItemContext {
  /** Cấu hình nguồn LEAVE/TRIP: nguồn tắt hoặc không có trong `sources` thì không có đơn của nguồn đó. */
  readonly settings: ReadonlyMap<CalendarFeedSource, CalendarFeedSetting>;
  /** Những người được phép xem (đã kiểm theo phạm vi xem ở tầng gọi); đơn của người ngoài tập này bị bỏ. */
  readonly subjectUserIds: ReadonlySet<string>;
  readonly names: ReadonlyMap<string, string>;
  readonly relationOf: (userId: string) => CalendarRelation;
  readonly sources?: ReadonlySet<string>;
}

/**
 * Đơn chưa duyệt -> mục cột "Chờ duyệt". Cùng quy tắc nguồn/màu/phạm vi như `feedToItems` nhưng KHÔNG đưa vào lưới lịch.
 * Chỉ có người, loại đơn (tên loại nghỉ hoặc "Công tác"), nơi đến của công tác (cùng mức lộ với tiêu đề công tác đã duyệt), ngày và người chờ duyệt; không lý do, không nội dung chi tiết.
 */
export function pendingToItems(pending: HrmCalendarPending, context: PendingItemContext): CalendarPendingItem[] {
  const wants = (source: CalendarFeedSource) =>
    context.settings.get(source)?.enabled === true && (!context.sources || context.sources.size === 0 || context.sources.has(source));
  const colorOf = (source: CalendarFeedSource) => context.settings.get(source)?.color ?? '#64748b';
  const linkFor = (userId: string, requestId: string, type: 'leave' | 'business_trip') =>
    context.relationOf(userId) === 'SELF'
      ? `/modules/hrm/requests?request=${encodeURIComponent(requestId)}`
      : `/modules/hrm/approvals?type=${type}&request=${encodeURIComponent(requestId)}`;
  const valid = (fromDate: string, toDate: string) => localDayStart(fromDate) !== null && localDayStart(toDate) !== null && fromDate <= toDate;
  const items: CalendarPendingItem[] = [];

  if (wants('LEAVE')) {
    for (const leave of pending.leaves) {
      if (!context.subjectUserIds.has(leave.userId) || !valid(leave.fromDate, leave.toDate)) continue;
      items.push({
        key: `LEAVE:${leave.requestId}`,
        kind: 'LEAVE',
        requestId: leave.requestId,
        subjectUserId: leave.userId,
        subjectName: context.names.get(leave.userId) ?? null,
        title: leave.leaveTypeName?.trim() || 'Nghỉ phép',
        fromDate: leave.fromDate,
        toDate: leave.toDate,
        halfDay: leave.halfDay && leave.fromDate === leave.toDate,
        approverNames: leave.approverNames,
        color: colorOf('LEAVE'),
        link: linkFor(leave.userId, leave.requestId, 'leave'),
      });
    }
  }
  if (wants('TRIP')) {
    for (const trip of pending.trips) {
      if (!context.subjectUserIds.has(trip.userId) || !valid(trip.fromDate, trip.toDate)) continue;
      items.push({
        key: `TRIP:${trip.requestId}`,
        kind: 'TRIP',
        requestId: trip.requestId,
        subjectUserId: trip.userId,
        subjectName: context.names.get(trip.userId) ?? null,
        title: 'Công tác',
        destination: trip.destination?.trim() || trip.projectName?.trim() || null,
        fromDate: trip.fromDate,
        toDate: trip.toDate,
        halfDay: trip.halfDay && trip.fromDate === trip.toDate,
        approverNames: trip.approverNames,
        color: colorOf('TRIP'),
        link: linkFor(trip.userId, trip.requestId, 'business_trip'),
      });
    }
  }
  return items.sort((a, b) => a.fromDate.localeCompare(b.fromDate) || a.toDate.localeCompare(b.toDate) || a.key.localeCompare(b.key));
}
