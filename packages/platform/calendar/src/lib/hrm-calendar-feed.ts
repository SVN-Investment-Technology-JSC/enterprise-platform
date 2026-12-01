import type {
  CalendarFeedSetting,
  CalendarFeedSource,
  CalendarItem,
  CalendarRelation,
  HrmCalendarFeed,
} from '@enterprise-platform/contracts-calendar';
import { localDayStart } from './calendar-recurrence.js';

const DAY_MS = 24 * 60 * 60 * 1000;

/** Nguồn dữ liệu HRM cho lịch (leave, trip, sinh nhật, ngày lễ). Có thể thay bằng bản giả khi kiểm thử. */
export interface HrmCalendarFeedClient {
  /** Trả null khi không lấy được (HRM tắt, lỗi, quá hạn): lịch vẫn hiển thị các mục EVENT. */
  read(tenantId: string, query: { readonly from: string; readonly to: string; readonly userIds: readonly string[] }): Promise<HrmCalendarFeed | null>;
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
    if (query.userIds.length <= FEED_BATCH) return this.readBatch(tenantId, query);
    const batches: string[][] = [];
    for (let i = 0; i < query.userIds.length; i += FEED_BATCH) batches.push(query.userIds.slice(i, i + FEED_BATCH));
    const results = (await Promise.all(batches.map((userIds) => this.readBatch(tenantId, { ...query, userIds })))).filter(
      (feed): feed is HrmCalendarFeed => feed !== null,
    );
    if (results.length === 0) return null;
    const holidays = new Map(results.flatMap((feed) => feed.holidays).map((h) => [`${h.date}|${h.name}`, h]));
    return {
      leaves: results.flatMap((feed) => feed.leaves),
      trips: results.flatMap((feed) => feed.trips),
      birthdays: results.flatMap((feed) => feed.birthdays),
      holidays: [...holidays.values()],
    };
  }

  private async readBatch(
    tenantId: string,
    query: { readonly from: string; readonly to: string; readonly userIds: readonly string[] },
  ): Promise<HrmCalendarFeed | null> {
    const token = process.env['INTERNAL_SERVICE_TOKEN'];
    if (!token) {
      this.warn('[calendar] Chưa cấu hình INTERNAL_SERVICE_TOKEN: bỏ qua nguồn nghỉ phép/công tác/sinh nhật/ngày lễ của HRM.');
      return null;
    }
    const params = new URLSearchParams({ from: query.from, to: query.to, userIds: query.userIds.join(',') });
    try {
      const response = await this.fetchImpl(`${this.hrmApiUrl.replace(/\/+$/, '')}/v1/internal/calendar/feed?${params}`, {
        headers: { 'x-tenant-id': tenantId, 'x-service-token': token },
        signal: AbortSignal.timeout(this.timeoutMs),
        redirect: 'error',
      });
      if (!response.ok) {
        this.warn(`[calendar] HRM không trả nguồn lịch (${response.status}).`);
        return null;
      }
      const body = (await response.json()) as { data?: Partial<HrmCalendarFeed> } & Partial<HrmCalendarFeed>;
      return normalizeFeed(body && typeof body === 'object' && 'data' in body && body.data ? body.data : body);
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
