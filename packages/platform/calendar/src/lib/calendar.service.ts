import { randomUUID } from 'node:crypto';
import {
  CALENDAR_FEED_SOURCES,
  CALENDAR_HRM_FEED_SOURCES,
  CORE_CALENDAR_CANCELLED_EVENT,
  CORE_CALENDAR_INVITED_EVENT,
  CORE_CALENDAR_RESPONDED_EVENT,
  CORE_CALENDAR_UPDATED_EVENT,
  calendarEventLink,
  type CalendarAttendeeGroup,
  type CalendarEvent,
  type CalendarEventType,
  type CalendarFeedSetting,
  type CalendarFeedSource,
  type CalendarItem,
  type CalendarItemsResponse,
  type CalendarPendingResponse,
  type CalendarPeopleTree,
  type CalendarRecurrence,
  type CalendarRelation,
  type CalendarRoom,
  type CalendarRoomBooking,
  type CalendarRoomBookingsResponse,
  type CalendarRoomConflict,
  type CalendarScope,
  type CalendarSettings,
  type CalendarSource,
  type CalendarTool,
  type CoreCalendarEventPayload,
  type RespondCalendarEventRequest,
  type SaveCalendarAttendeeGroupRequest,
  type SaveCalendarEventRequest,
  type SaveCalendarEventTypeRequest,
  type SaveCalendarRoomRequest,
  type SaveCalendarToolRequest,
  type UpdateCalendarSettingsRequest,
} from '@enterprise-platform/contracts-calendar';
import { isTenantAdmin, tenantActionHeld, type TenantUserPrincipal } from '@enterprise-platform/contracts-identity';
import type { TenantCoreAccess } from '@enterprise-platform/platform-identity';
import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { writeCalendarEvent } from './calendar-events.js';
import {
  bool,
  color,
  csv,
  fail,
  formatLocalDateTime,
  optionalInteger,
  parseEventRequest,
  planAttendees,
  range,
  reminders,
  respondValue,
  text,
  timeOfDay,
  uuid,
  uuidList,
  instant,
} from './calendar-input.js';
import {
  expandRecurrence,
  isOccurrenceStart,
  localDateString,
  seriesEnd,
  allOccurrences,
} from './calendar-recurrence.js';
import * as fleetStore from './calendar-fleet.store.js';
import { fleetAccess } from './calendar-fleet-access.js';
import { flowState } from './calendar-fleet-requests.store.js';
import { canOpenEvent, findRoomConflicts, isParticipant, itemVisibility, type EventAudience } from './calendar-rules.js';
import { buildScopePeople, placements, type OrgSnapshot } from './calendar-scope.js';
import { DataScopeResolver } from '@enterprise-platform/platform-data-scope';
import * as store from './calendar.store.js';
import type { CalendarDb, EventRecord } from './calendar.store.js';
import { feedToItems, pendingToItems, type HrmCalendarFeedClient } from './hrm-calendar-feed.js';

export type CalendarDatabases = Pick<TenantCoreAccess, 'pool' | 'transaction'>;

const MASKED_TITLE = 'Bận';
const MASKED_COLOR = '#94a3b8';
const MAX_GROUPS_PER_USER = 50;
const MAX_ITEMS_USERS = 200;

interface Viewer {
  readonly principal: TenantUserPrincipal;
  readonly userId: string;
  /** `core.calendar.read`: xem lịch của mình, lịch được mời, lưới phòng họp và cấu hình. */
  readonly canRead: boolean;
  /** `core.calendar.create`: tạo, sửa, xoá lịch của chính mình. */
  readonly canCreate: boolean;
  /** `core.calendar.room.book`: đặt phòng họp (khi tắt `everyoneCanBookRooms`). */
  readonly canBookRoom: boolean;
  /** `core.calendar.view_team`: xem lịch cấp dưới. */
  readonly canViewTeam: boolean;
  /** `core.calendar.view_all`: xem lịch mọi người. */
  readonly canViewAll: boolean;
  /** `core.calendar.event.manage`: sửa, xoá lịch do người khác tạo. */
  readonly canManageEvents: boolean;
  /** `core.calendar.settings`: cấu hình Lịch biểu. */
  readonly canSettings: boolean;
}

/**
 * Người giữ action (kể cả khi được bao hàm bởi action rộng hơn). Quản trị tenant có đủ mọi quyền: nhận diện theo vai trò
 * (như `tenantAction` của identity) hoặc theo quyền `tenant.manage`.
 */
function held(principal: TenantUserPrincipal, action: string): boolean {
  return (
    isTenantAdmin(principal.roles) ||
    principal.permissions.includes('tenant.manage') ||
    tenantActionHeld(principal.permissions, action)
  );
}

/** Đặt phòng được khi có quyền đặt phòng, hoặc cấu hình mở cho mọi người dùng Lịch biểu. */
function mayBookRooms(viewer: Viewer, everyoneCanBookRooms: boolean): boolean {
  return viewer.canBookRoom || (everyoneCanBookRooms && (viewer.canCreate || viewer.canManageEvents));
}

function viewerOf(principal: TenantUserPrincipal): Viewer {
  return {
    principal,
    userId: principal.userId.toLowerCase(),
    canRead: held(principal, 'core.calendar.read'),
    canCreate: held(principal, 'core.calendar.create'),
    canBookRoom: held(principal, 'core.calendar.room.book'),
    canViewTeam: held(principal, 'core.calendar.view_team'),
    canViewAll: held(principal, 'core.calendar.view_all'),
    canManageEvents: held(principal, 'core.calendar.event.manage'),
    canSettings: held(principal, 'core.calendar.settings'),
  };
}

function notFound(message = 'Không tìm thấy lịch.'): never {
  throw new NotFoundException({ statusCode: 404, code: 'NOT_FOUND', message });
}

function forbidden(message: string): never {
  throw new ForbiddenException({ statusCode: 403, code: 'FORBIDDEN', message });
}

function audienceOf(event: EventRecord): EventAudience {
  return {
    createdBy: event.createdBy,
    isPrivate: event.isPrivate,
    isAnonymous: event.isAnonymous,
    participantIds: new Set(event.attendees.map((attendee) => attendee.userId)),
  };
}

/** Phạm vi xem theo nhánh sơ đồ tổ chức, giữ ngắn hạn (màn lịch gọi nhiều API cùng lúc). */
const calendarDataScopes = new DataScopeResolver();

/**
 * Người xem sửa/xoá được lịch: người tạo hoặc người chủ trì (cần `core.calendar.create`), hoặc người có
 * `core.calendar.event.manage`. Lịch riêng tư: chỉ người tạo.
 */
function canEditEvent(event: EventRecord, viewer: Viewer): boolean {
  if (event.createdBy.toLowerCase() === viewer.userId) return viewer.canCreate || viewer.canManageEvents;
  if (event.isPrivate) return false;
  if (viewer.canManageEvents) return true;
  return viewer.canCreate && event.attendees.some((attendee) => attendee.userId.toLowerCase() === viewer.userId && attendee.role === 'HOST');
}

function sameInstant(a: Date, b: Date): boolean {
  return a.getTime() === b.getTime();
}

function sameRecurrence(a: CalendarRecurrence, b: CalendarRecurrence): boolean {
  return JSON.stringify(normalizedRule(a)) === JSON.stringify(normalizedRule(b));
}

function normalizedRule(rule: CalendarRecurrence) {
  return {
    f: rule.frequency,
    i: rule.interval,
    w: [...(rule.byWeekday ?? [])].sort(),
    u: rule.until ?? null,
    c: rule.count ?? null,
  };
}

export class CalendarService {
  constructor(
    private readonly databases: CalendarDatabases,
    private readonly hrm: HrmCalendarFeedClient,
  ) {}

  /* ------------------------------ phạm vi xem ------------------------------ */

  private async org(db: CalendarDb): Promise<{ users: store.CalendarUser[]; org: OrgSnapshot }> {
    const [users, org] = await Promise.all([store.activeUsers(db), store.organizationSnapshot(db)]);
    return { users, org };
  }

  private async scopeOf(db: CalendarDb, viewer: Viewer): Promise<CalendarScope> {
    const { users, org } = await this.org(db);
    const settings = await store.generalSettings(db);
    const fleet = await flowState(db);
    const access = fleetAccess(viewer.principal, fleet.config);
    const known = users.some((user) => user.id.toLowerCase() === viewer.userId);
    // Phạm vi xem "Đơn từ và lịch công tác" theo nhánh: thấy lịch (công tác, vắng) của mọi người trong nhánh.
    const branch = viewer.canViewAll
      ? null
      : await calendarDataScopes.resolve(viewer.principal.tenantId, db, viewer.userId, 'hrm.request');
    const people = buildScopePeople({
      viewerUserId: viewer.userId,
      canViewAll: viewer.canViewAll,
      canViewTeam: viewer.canViewTeam,
      branchUserIds: branch ? new Set(branch.userIds.map((id) => id.toLowerCase())) : undefined,
      users: [
        ...users.map((user) => ({ userId: user.id.toLowerCase(), name: user.name })),
        ...(known ? [] : [{ userId: viewer.userId, name: viewer.principal.displayName }]),
      ],
      org: {
        nodes: org.nodes,
        assignments: org.assignments.map((assignment) => ({ ...assignment, userId: assignment.userId.toLowerCase() })),
      },
    });
    return {
      selfUserId: viewer.userId,
      canViewAll: viewer.canViewAll,
      canManage: viewer.canSettings,
      canBookRooms: mayBookRooms(viewer, settings.everyoneCanBookRooms),
      // Duyệt, điều chỉnh theo cấu hình riêng của Lịch biểu (Cài đặt, Duyệt xe), không theo vai trò: xem `fleetAccess`.
      canDispatch: access.adjust,
      canRequestFleet: held(viewer.principal, 'core.calendar.fleet.request'),
      canApproveFleet: access.approve,
      fleetRequestsEnabled: fleet.available && fleet.enabled,
      fleetRequestsAvailable: fleet.available,
      canCreate: viewer.canCreate,
      people,
    };
  }

  async scope(principal: TenantUserPrincipal): Promise<CalendarScope> {
    const viewer = this.reader(principal);
    return this.scopeOf(await this.databases.pool(principal.tenantId), viewer);
  }

  async peopleTree(principal: TenantUserPrincipal): Promise<CalendarPeopleTree> {
    this.reader(principal);
    const db = await this.databases.pool(principal.tenantId);
    const [{ users, org }, units] = await Promise.all([this.org(db), store.organizationUnits(db)]);
    const where = placements(org);
    return {
      units,
      people: users.map((user) => {
        const placement = where.get(user.id);
        return { userId: user.id, name: user.name, positionName: placement?.positionName ?? null, unitId: placement?.unitId ?? null };
      }),
    };
  }

  /* ------------------------------- cấu hình ------------------------------- */

  async settings(principal: TenantUserPrincipal): Promise<CalendarSettings> {
    this.reader(principal);
    return this.loadSettings(await this.databases.pool(principal.tenantId));
  }

  private async loadSettings(db: CalendarDb): Promise<CalendarSettings> {
    // Tuần tự: chạy được cả trên client đang trong giao dịch (cập nhật cấu hình rồi đọc lại).
    const eventTypes = await store.listEventTypes(db);
    const feeds = await store.listFeedSettings(db);
    const rooms = await store.listRooms(db);
    const tools = await store.listTools(db);
    const general = await store.generalSettings(db);
    return { eventTypes, feeds, rooms, tools, ...general };
  }

  private requireSettings(principal: TenantUserPrincipal): void {
    if (!viewerOf(principal).canSettings) forbidden('Bạn không có quyền cấu hình Lịch biểu.');
  }

  /** Xem Lịch biểu cần `core.calendar.read`. */
  private reader(principal: TenantUserPrincipal): Viewer {
    const viewer = viewerOf(principal);
    if (!viewer.canRead) forbidden('Bạn không có quyền xem Lịch biểu.');
    return viewer;
  }

  /** Tạo, sửa, xoá lịch cần `core.calendar.create` (hoặc `core.calendar.event.manage` khi sửa lịch người khác). */
  private writerOf(principal: TenantUserPrincipal, allowManage = false): Viewer {
    const viewer = viewerOf(principal);
    if (!viewer.canCreate && !(allowManage && viewer.canManageEvents)) forbidden('Bạn không có quyền tạo hoặc sửa lịch.');
    return viewer;
  }

  async updateSettings(principal: TenantUserPrincipal, request: UpdateCalendarSettingsRequest): Promise<CalendarSettings> {
    this.requireSettings(principal);
    if (!request || typeof request !== 'object') fail('Dữ liệu cấu hình không hợp lệ.');
    const body = request as unknown as Record<string, unknown>;
    return this.databases.transaction(principal.tenantId, async (db) => {
      const current = await store.generalSettings(db);
      if (body['feeds'] !== undefined) {
        if (!Array.isArray(body['feeds'])) fail('Cấu hình nguồn tự động không hợp lệ.');
        const seen = new Set<string>();
        for (const item of body['feeds'] as unknown[]) {
          const feed = (item ?? {}) as Record<string, unknown>;
          if (!CALENDAR_FEED_SOURCES.includes(feed['source'] as CalendarFeedSource)) fail('Nguồn tự động không hợp lệ.');
          if (seen.has(feed['source'] as string)) fail('Nguồn tự động bị lặp.');
          seen.add(feed['source'] as string);
          const setting: CalendarFeedSetting = {
            source: feed['source'] as CalendarFeedSource,
            enabled: bool(feed['enabled'], true),
            color: color(feed['color']),
          };
          await store.saveFeedSetting(db, setting);
        }
      }
      const defaultReminderMinutes = body['defaultReminderMinutes'] === undefined ? current.defaultReminderMinutes : (reminders(body['defaultReminderMinutes']) ?? current.defaultReminderMinutes);
      const dayStart = body['dayStart'] === undefined ? current.dayStart : timeOfDay(body['dayStart'], 'Giờ bắt đầu ngày');
      const dayEnd = body['dayEnd'] === undefined ? current.dayEnd : timeOfDay(body['dayEnd'], 'Giờ kết thúc ngày');
      if (dayStart >= dayEnd) fail('Giờ bắt đầu ngày phải trước giờ kết thúc ngày.');
      await store.saveGeneralSettings(db, {
        defaultReminderMinutes,
        everyoneCanBookRooms: bool(body['everyoneCanBookRooms'], current.everyoneCanBookRooms),
        dayStart,
        dayEnd,
      });
      return this.loadSettings(db);
    });
  }

  async saveEventType(principal: TenantUserPrincipal, request: SaveCalendarEventTypeRequest, id?: string): Promise<CalendarEventType> {
    this.requireSettings(principal);
    const body = (request ?? {}) as unknown as Record<string, unknown>;
    const targetId = id ?? (body['id'] ? uuid(body['id'], 'Loại lịch') : null);
    const name = text(body['name'], 'Tên loại lịch', { max: 80, required: true }) as string;
    const hex = color(body['color']);
    const sortOrder = optionalInteger(body['sortOrder'], 'Thứ tự', -100000, 100000);
    const active = body['active'] === undefined ? null : bool(body['active'], true);
    return this.databases.transaction(principal.tenantId, async (db) => {
      if (!targetId) {
        return store.insertEventType(db, {
          name,
          color: hex,
          active: active ?? true,
          sortOrder: sortOrder ?? (await store.nextSortOrder(db, 'calendar_event_types')),
        });
      }
      const existing = await store.getEventType(db, targetId);
      if (!existing) notFound('Không tìm thấy loại lịch.');
      // Loại có sẵn chỉ đổi tên và màu: không tắt được.
      if (existing?.builtin && active === false) fail('Loại lịch có sẵn không tắt được.');
      return (await store.updateEventType(db, targetId, { name, color: hex, active, sortOrder })) as CalendarEventType;
    });
  }

  async deleteEventType(principal: TenantUserPrincipal, id: string): Promise<void> {
    this.requireSettings(principal);
    const typeId = uuid(id, 'Loại lịch');
    await this.databases.transaction(principal.tenantId, async (db) => {
      const existing = await store.getEventType(db, typeId);
      if (!existing) notFound('Không tìm thấy loại lịch.');
      if (existing?.builtin) fail('Loại lịch có sẵn không xoá được.');
      // Loại còn lịch dùng thì chỉ tắt, để lịch cũ vẫn giữ nhãn.
      if ((await store.eventTypeUsage(db, typeId)) > 0) await store.deactivateEventType(db, typeId);
      else await store.deleteEventType(db, typeId);
    });
  }

  async saveRoom(principal: TenantUserPrincipal, request: SaveCalendarRoomRequest, id?: string): Promise<CalendarRoom> {
    this.requireSettings(principal);
    const body = (request ?? {}) as unknown as Record<string, unknown>;
    const targetId = id ?? (body['id'] ? uuid(body['id'], 'Phòng họp') : null);
    const equipment = body['equipment'] === undefined || body['equipment'] === null ? [] : body['equipment'];
    if (!Array.isArray(equipment) || equipment.length > 50) fail('Danh sách thiết bị không hợp lệ.');
    const input: store.RoomInput = {
      name: text(body['name'], 'Tên phòng họp', { max: 120, required: true }) as string,
      location: text(body['location'], 'Vị trí', { max: 200 }),
      capacity: optionalInteger(body['capacity'], 'Sức chứa', 1, 100000),
      equipment: [...new Set((equipment as unknown[]).map((item) => text(item, 'Thiết bị', { max: 80 })).filter((item): item is string => !!item))],
      color: color(body['color'], '#0ea5e9'),
      active: bool(body['active'], true),
      sortOrder: optionalInteger(body['sortOrder'], 'Thứ tự', -100000, 100000) ?? 0,
      note: text(body['note'], 'Ghi chú', { max: 2000 }),
    };
    return this.databases.transaction(principal.tenantId, async (db) => {
      if (!targetId) {
        const sortOrder = body['sortOrder'] === undefined ? await store.nextSortOrder(db, 'calendar_rooms') : input.sortOrder;
        return store.insertRoom(db, { ...input, sortOrder });
      }
      const existing = await store.getRoom(db, targetId);
      if (!existing) notFound('Không tìm thấy phòng họp.');
      const merged = {
        ...input,
        // Trường không gửi thì giữ nguyên giá trị cũ (đặt sửa một phần).
        sortOrder: body['sortOrder'] === undefined ? (existing as CalendarRoom).sortOrder : input.sortOrder,
        active: body['active'] === undefined ? (existing as CalendarRoom).active : input.active,
      };
      return (await store.updateRoom(db, targetId, merged)) as CalendarRoom;
    });
  }

  async deleteRoom(principal: TenantUserPrincipal, id: string): Promise<void> {
    this.requireSettings(principal);
    const roomId = uuid(id, 'Phòng họp');
    await this.databases.transaction(principal.tenantId, async (db) => {
      if (!(await store.getRoom(db, roomId))) notFound('Không tìm thấy phòng họp.');
      // Phòng đã có lịch thì chỉ ẩn, để lịch cũ còn tên phòng.
      if ((await store.roomUsage(db, roomId)) > 0) await store.deactivateRoom(db, roomId);
      else await store.deleteRoom(db, roomId);
    });
  }

  async saveTool(principal: TenantUserPrincipal, request: SaveCalendarToolRequest, id?: string): Promise<CalendarTool> {
    this.requireSettings(principal);
    const body = (request ?? {}) as unknown as Record<string, unknown>;
    const targetId = id ?? (body['id'] ? uuid(body['id'], 'Công cụ') : null);
    const name = text(body['name'], 'Tên công cụ', { max: 120, required: true }) as string;
    const sortOrder = optionalInteger(body['sortOrder'], 'Thứ tự', -100000, 100000);
    const active = body['active'] === undefined ? null : bool(body['active'], true);
    return this.databases.transaction(principal.tenantId, async (db) => {
      if (!targetId) {
        return store.insertTool(db, {
          name,
          active: active ?? true,
          sortOrder: sortOrder ?? (await store.nextSortOrder(db, 'calendar_tools')),
        });
      }
      const updated = await store.updateTool(db, targetId, { name, active, sortOrder });
      if (!updated) notFound('Không tìm thấy công cụ.');
      return updated as CalendarTool;
    });
  }

  async deleteTool(principal: TenantUserPrincipal, id: string): Promise<void> {
    this.requireSettings(principal);
    const toolId = uuid(id, 'Công cụ');
    await this.databases.transaction(principal.tenantId, async (db) => {
      if (!(await store.deleteTool(db, toolId))) notFound('Không tìm thấy công cụ.');
    });
  }

  /* ---------------------------- nhóm người tham gia ---------------------------- */

  async groups(principal: TenantUserPrincipal): Promise<CalendarAttendeeGroup[]> {
    this.writerOf(principal);
    return store.listGroups(await this.databases.pool(principal.tenantId), principal.userId);
  }

  async saveGroup(principal: TenantUserPrincipal, request: SaveCalendarAttendeeGroupRequest, id?: string): Promise<CalendarAttendeeGroup> {
    this.writerOf(principal);
    const body = (request ?? {}) as unknown as Record<string, unknown>;
    const name = text(body['name'], 'Tên nhóm', { max: 120, required: true }) as string;
    const userIds = uuidList(body['userIds'], 'Thành viên nhóm');
    const targetId = id ? uuid(id, 'Nhóm') : body['id'] ? uuid(body['id'], 'Nhóm') : null;
    return this.databases.transaction(principal.tenantId, async (db) => {
      const known = await store.activeUsers(db, userIds);
      const valid = userIds.filter((userId) => known.some((user) => user.id.toLowerCase() === userId));
      if (!targetId) {
        if ((await store.countGroups(db, principal.userId)) >= MAX_GROUPS_PER_USER) {
          fail(`Mỗi người tạo tối đa ${MAX_GROUPS_PER_USER} nhóm.`);
        }
        return store.insertGroup(db, principal.userId, name, valid);
      }
      const updated = await store.updateGroup(db, principal.userId, targetId, name, valid);
      if (!updated) notFound('Không tìm thấy nhóm.');
      return updated as CalendarAttendeeGroup;
    });
  }

  async deleteGroup(principal: TenantUserPrincipal, id: string): Promise<void> {
    this.writerOf(principal);
    const groupId = uuid(id, 'Nhóm');
    await this.databases.transaction(principal.tenantId, async (db) => {
      if (!(await store.deleteGroup(db, principal.userId, groupId))) notFound('Không tìm thấy nhóm.');
    });
  }

  /* ------------------------------ mục trên lịch ------------------------------ */

  /**
   * Phần dùng chung của `items` và `pending`: khoảng thời gian, những người được xem (mặc định chính mình; người ngoài phạm
   * vi xem bị từ chối 403) và các nguồn được hỏi.
   */
  private async subjectsOf(
    principal: TenantUserPrincipal,
    query: { from?: unknown; to?: unknown; userIds?: unknown; sources?: unknown },
  ) {
    const viewer = this.reader(principal);
    const window = range(query.from, query.to);
    const db = await this.databases.pool(principal.tenantId);
    const scope = await this.scopeOf(db, viewer);
    const requested = uuidList(csv(query.userIds), 'Người xem', MAX_ITEMS_USERS);
    const allowed = new Set(scope.people.map((person) => person.userId.toLowerCase()));
    const subjects = requested.length > 0 ? requested : [viewer.userId];
    if (subjects.some((userId) => !allowed.has(userId))) forbidden('Bạn không có quyền xem lịch của một hoặc nhiều người đã chọn.');
    const sources = new Set(csv(query.sources).map((source) => source.toUpperCase()));
    for (const source of sources) if (!['EVENT', 'LEAVE', 'TRIP', 'BIRTHDAY', 'HOLIDAY', 'DISPATCH'].includes(source)) fail('Nguồn lịch không hợp lệ.');
    return { viewer, window, db, scope, subjects, sources };
  }

  /**
   * Cột "Chờ duyệt" cạnh lịch: đơn nghỉ và công tác CHƯA duyệt của đúng những người đang được xem (cùng phạm vi xem, cùng
   * khoảng thời gian, cùng bộ lọc nguồn với `items`). Chỉ người, loại đơn, ngày và người chờ duyệt; không lý do hay nơi đến.
   * HRM lỗi hoặc quá hạn thì trả danh sách rỗng. Không đổi gì ở HRM và không cấp quyền duyệt.
   */
  async pending(
    principal: TenantUserPrincipal,
    query: { from?: unknown; to?: unknown; userIds?: unknown; sources?: unknown },
  ): Promise<CalendarPendingResponse> {
    const { window, db, scope, subjects, sources } = await this.subjectsOf(principal, query);
    const wantsLeaveOrTrip = sources.size === 0 || sources.has('LEAVE') || sources.has('TRIP');
    if (!wantsLeaveOrTrip) return { items: [] };
    const settings = new Map((await store.listFeedSettings(db)).map((setting) => [setting.source, setting]));
    if (!settings.get('LEAVE')?.enabled && !settings.get('TRIP')?.enabled) return { items: [] };
    const pending = await this.hrm
      .readPending(principal.tenantId, {
        from: localDateString(window.from),
        to: localDateString(new Date(window.to.getTime() - 1)),
        userIds: subjects,
      })
      .catch(() => null);
    if (!pending) return { items: [] };
    const people = new Map(scope.people.map((person) => [person.userId.toLowerCase(), person]));
    return {
      items: pendingToItems(pending, {
        settings,
        subjectUserIds: new Set(subjects),
        names: new Map([...people].map(([id, person]) => [id, person.name])),
        relationOf: (userId): CalendarRelation => people.get(userId.toLowerCase())?.relation ?? 'OTHER',
        sources,
      }),
    };
  }

  async items(
    principal: TenantUserPrincipal,
    query: { from?: unknown; to?: unknown; userIds?: unknown; sources?: unknown; typeIds?: unknown },
  ): Promise<CalendarItemsResponse> {
    const { viewer, window, db, scope, subjects, sources } = await this.subjectsOf(principal, query);
    const typeIds = new Set(uuidList(csv(query.typeIds), 'Loại lịch', 100));
    const wantEvents = sources.size === 0 || sources.has('EVENT');
    const people = new Map(scope.people.map((person) => [person.userId.toLowerCase(), person]));
    const items: CalendarItem[] = [];

    if (wantEvents) {
      const events = await store.eventsForUsers(db, subjects, window.from, window.to);
      for (const event of events) {
        const audience = audienceOf(event);
        const visibility = itemVisibility(audience, viewer.userId, viewer.canManageEvents);
        const masked = visibility === 'MASKED';
        if (!masked && typeIds.size > 0 && (!event.typeId || !typeIds.has(event.typeId))) continue;
        const occurrences = expandRecurrence(event, window.from, window.to);
        if (occurrences.length === 0) continue;
        for (const subject of subjects) {
          const attendee = event.attendees.find((candidate) => candidate.userId.toLowerCase() === subject);
          // Người đã từ chối không còn bận vì lịch này.
          if (!attendee || attendee.response === 'DECLINED') continue;
          const recurring = event.recurrence.frequency !== 'NONE';
          for (const occurrence of occurrences) {
            const occurrenceIso = occurrence.start.toISOString();
            items.push({
              key: `EVENT:${event.id}${recurring ? `@${occurrenceIso}` : ''}:${subject}`,
              source: 'EVENT',
              refId: masked ? null : event.id,
              occurrenceStart: masked || !recurring ? null : occurrenceIso,
              title: masked ? MASKED_TITLE : event.title,
              startAt: occurrenceIso,
              endAt: occurrence.end.toISOString(),
              allDay: event.allDay,
              color: masked ? MASKED_COLOR : event.color,
              subjectUserId: subject,
              subjectName: people.get(subject)?.name ?? attendee.name,
              masked,
              roomName: masked ? null : event.roomName,
              typeName: masked ? null : event.typeName,
              link: null,
            });
          }
        }
      }
    }

    const feedSources: CalendarSource[] = ['LEAVE', 'TRIP', 'BIRTHDAY', 'HOLIDAY'];
    const wantsHrmFeed = sources.size === 0 || feedSources.some((source) => sources.has(source));
    const wantsDispatch = sources.size === 0 || sources.has('DISPATCH');
    if (wantsHrmFeed || wantsDispatch) {
      const settings = new Map((await store.listFeedSettings(db)).map((setting) => [setting.source, setting]));
      if (wantsHrmFeed && CALENDAR_HRM_FEED_SOURCES.some((source) => settings.get(source)?.enabled)) {
        // HRM lỗi hay quá hạn thì thôi: vẫn trả các lịch do người dùng tạo.
        const feed = await this.hrm
          .read(principal.tenantId, {
            from: localDateString(window.from),
            to: localDateString(new Date(window.to.getTime() - 1)),
            userIds: subjects,
          })
          .catch(() => null);
        if (feed) {
          items.push(
            ...feedToItems(feed, {
              settings,
              subjectUserIds: new Set(subjects),
              names: new Map([...people].map(([id, person]) => [id, person.name])),
              relationOf: (userId): CalendarRelation => people.get(userId.toLowerCase())?.relation ?? 'OTHER',
              sources,
            }),
          );
        }
      }
      // Lịch điều xe là dữ liệu của chính Lịch biểu, hiện cho mọi người xem được Lịch (không theo người được chọn).
      const dispatchSetting = settings.get('DISPATCH');
      if (wantsDispatch && dispatchSetting?.enabled) {
        const dispatches = await fleetStore.listDispatches(db, window.from, window.to, null);
        for (const dispatch of dispatches) {
          const what = dispatch.destination || dispatch.purpose || 'Điều xe';
          const projects = dispatch.projects.map((project) => project.code || project.name).filter(Boolean);
          items.push({
            key: `DISPATCH:${dispatch.id}`,
            source: 'DISPATCH',
            refId: dispatch.id,
            occurrenceStart: null,
            title: `${dispatch.plateNo} · ${what}${dispatch.driverName ? ` · ${dispatch.driverName}` : ''}`,
            startAt: dispatch.startAt,
            endAt: dispatch.endAt,
            allDay: false,
            color: dispatchSetting.color,
            subjectUserId: dispatch.requesterUserId,
            subjectName: dispatch.requesterName,
            masked: false,
            roomName: null,
            typeName: projects.length > 0 ? `Dự án: ${projects.join(', ')}` : null,
            link: null,
          });
        }
      }
    }

    items.sort((a, b) => a.startAt.localeCompare(b.startAt) || a.key.localeCompare(b.key));
    return { items };
  }

  /* ------------------------------- phòng họp ------------------------------- */

  async roomBookings(
    principal: TenantUserPrincipal,
    query: { from?: unknown; to?: unknown; roomIds?: unknown },
  ): Promise<CalendarRoomBookingsResponse> {
    const viewer = this.reader(principal);
    const window = range(query.from, query.to, 93);
    const roomIds = uuidList(csv(query.roomIds), 'Phòng họp', 200);
    const db = await this.databases.pool(principal.tenantId);
    const events = await store.roomEvents(db, roomIds.length > 0 ? roomIds : null, window.from, window.to);
    const bookings: CalendarRoomBooking[] = [];
    for (const event of events) {
      if (!event.roomId) continue;
      const masked = itemVisibility(audienceOf(event), viewer.userId, viewer.canManageEvents) === 'MASKED';
      const recurring = event.recurrence.frequency !== 'NONE';
      for (const occurrence of expandRecurrence(event, window.from, window.to)) {
        bookings.push({
          eventId: event.id,
          occurrenceStart: recurring ? occurrence.start.toISOString() : null,
          roomId: event.roomId,
          title: masked ? MASKED_TITLE : event.title,
          startAt: occurrence.start.toISOString(),
          endAt: occurrence.end.toISOString(),
          organizerName: masked ? '' : event.createdByName,
          masked,
        });
      }
    }
    bookings.sort((a, b) => a.startAt.localeCompare(b.startAt) || a.eventId.localeCompare(b.eventId));
    return { bookings };
  }

  /** Kiểm tra phòng có đặt được không: phòng tồn tại, quyền đặt, không trùng giờ (kể cả các lần lặp trong 2 năm). */
  private async checkRoom(
    db: CalendarDb,
    viewer: Viewer,
    roomId: string,
    schedule: { startAt: Date; endAt: Date; recurrence: CalendarRecurrence; exdates: Date[] },
    excludeEventId: string | null,
    needsPermission: boolean,
  ): Promise<void> {
    const room = await store.getRoom(db, roomId);
    if (!room || !room.active) fail('Phòng họp không tồn tại hoặc đã ngừng sử dụng.');
    if (needsPermission && !mayBookRooms(viewer, (await store.generalSettings(db)).everyoneCanBookRooms)) {
      forbidden('Bạn không có quyền đặt phòng họp.');
    }
    await store.lockRoom(db, roomId);
    const horizon = seriesEnd(schedule);
    const existing = await store.roomEvents(db, [roomId], schedule.startAt, horizon, { exclude: excludeEventId ?? undefined });
    const conflicts = findRoomConflicts(
      schedule,
      existing.map((event) => ({
        id: event.id,
        title: itemVisibility(audienceOf(event), viewer.userId, viewer.canManageEvents) === 'MASKED' ? MASKED_TITLE : event.title,
        startAt: event.startAt,
        endAt: event.endAt,
        recurrence: event.recurrence,
        exdates: event.exdates,
      })),
    );
    if (conflicts.length > 0) {
      const body: CalendarRoomConflict & { statusCode: 409 } = {
        statusCode: 409,
        code: 'ROOM_CONFLICT',
        message: `Phòng "${room.name}" đã có lịch trùng giờ.`,
        conflicts,
      };
      throw new ConflictException(body);
    }
  }

  /* ---------------------------------- lịch ---------------------------------- */

  private toView(event: EventRecord, viewer: Viewer, toolIds = event.toolIds): CalendarEvent {
    return {
      id: event.id,
      title: event.title,
      typeId: event.typeId,
      typeName: event.typeName,
      color: event.color,
      allDay: event.allDay,
      startAt: event.startAt.toISOString(),
      endAt: event.endAt.toISOString(),
      mode: event.mode,
      onlineUrl: event.onlineUrl,
      location: event.location,
      description: event.description,
      isPrivate: event.isPrivate,
      isAnonymous: event.isAnonymous,
      roomId: event.roomId,
      roomName: event.roomName,
      toolIds,
      expectedAttendees: event.expectedAttendees,
      attendees: event.attendees.map((attendee) => ({
        userId: attendee.userId,
        name: attendee.name,
        role: attendee.role,
        response: attendee.response,
      })),
      recurrence: event.recurrence,
      reminderMinutes: event.reminderMinutes,
      createdBy: event.createdBy,
      createdByName: event.createdByName,
      createdAt: event.createdAt.toISOString(),
      updatedAt: event.updatedAt.toISOString(),
      canEdit: canEditEvent(event, viewer),
    };
  }

  async event(principal: TenantUserPrincipal, id: string): Promise<CalendarEvent> {
    const viewer = this.reader(principal);
    const db = await this.databases.pool(principal.tenantId);
    const event = await store.getEvent(db, uuid(id, 'Lịch'));
    if (!event || event.cancelledAt) notFound();
    await this.requireOpen(db, viewer, event as EventRecord);
    return this.toView(event as EventRecord, viewer);
  }

  private async requireOpen(db: CalendarDb, viewer: Viewer, event: EventRecord): Promise<void> {
    const audience = audienceOf(event);
    if (isParticipant(audience, viewer.userId)) return;
    // Lịch riêng tư của người khác coi như không tồn tại.
    if (event.isPrivate) notFound();
    const scopeIds =
      viewer.canViewAll || viewer.canManageEvents
        ? new Set<string>()
        : new Set((await this.scopeOf(db, viewer)).people.map((person) => person.userId.toLowerCase()));
    if (!canOpenEvent(audience, viewer.userId, { canManage: viewer.canManageEvents, canViewAll: viewer.canViewAll, scopeUserIds: scopeIds })) {
      forbidden('Bạn không có quyền xem lịch này.');
    }
  }

  private async validateEventInput(db: CalendarDb, input: ReturnType<typeof parseEventRequest>, viewer: Viewer) {
    const plan = planAttendees({
      creatorUserId: viewer.userId,
      isPrivate: input.isPrivate,
      hostUserIds: input.hostUserIds,
      supportUserIds: input.supportUserIds,
      attendeeUserIds: input.attendeeUserIds,
    });
    const known = await store.activeUsers(
      db,
      plan.map((attendee) => attendee.userId),
    );
    const knownIds = new Set(known.map((user) => user.id.toLowerCase()));
    if (plan.some((attendee) => !knownIds.has(attendee.userId))) fail('Có người tham gia không tồn tại hoặc đã nghỉ việc.');
    if (input.typeId) {
      const type = await store.getEventType(db, input.typeId);
      if (!type || !type.active) fail('Loại lịch không tồn tại hoặc đã ngừng sử dụng.');
    }
    const toolIds = await store.activeToolIds(db, input.toolIds);
    if (toolIds.length !== input.toolIds.length) fail('Có công cụ hỗ trợ không tồn tại hoặc đã ngừng sử dụng.');
    return plan;
  }

  async createEvent(principal: TenantUserPrincipal, request: SaveCalendarEventRequest): Promise<CalendarEvent> {
    const viewer = this.writerOf(principal);
    const input = parseEventRequest(request);
    return this.databases.transaction(principal.tenantId, async (db) => {
      const plan = await this.validateEventInput(db, input, viewer);
      const settings = await store.generalSettings(db);
      const reminderMinutes = input.reminderMinutes ?? settings.defaultReminderMinutes;
      const schedule = {
        startAt: input.startAt,
        endAt: input.endAt,
        recurrence: input.recurrence,
        exdates: [] as Date[],
      };
      if (input.roomId) await this.checkRoom(db, viewer, input.roomId, schedule, null, true);
      const id = randomUUID();
      await store.insertEvent(db, id, viewer.userId, {
        title: input.title,
        typeId: input.typeId,
        allDay: input.allDay,
        startAt: input.startAt,
        endAt: input.endAt,
        mode: input.mode,
        onlineUrl: input.onlineUrl,
        location: input.location,
        description: input.description,
        isPrivate: input.isPrivate,
        isAnonymous: input.isAnonymous,
        roomId: input.roomId,
        expectedAttendees: input.expectedAttendees,
        recurrence: input.recurrence,
        seriesEndAt: seriesEnd(schedule),
        exdates: [],
        reminderMinutes,
      });
      await store.replaceAttendees(
        db,
        id,
        plan.map((attendee) => ({
          userId: attendee.userId,
          role: attendee.role,
          response: attendee.userId === viewer.userId ? 'ACCEPTED' : 'PENDING',
        })),
      );
      await store.replaceTools(db, id, input.toolIds);
      const created = (await store.getEvent(db, id)) as EventRecord;
      if (input.notify && !input.isPrivate) {
        await writeCalendarEvent(
          db,
          principal.tenantId,
          CORE_CALENDAR_INVITED_EVENT,
          this.payload(created, principal, plan.map((attendee) => attendee.userId), `${principal.displayName} mời bạn tham gia "${created.title}" lúc ${formatLocalDateTime(created.startAt)}.`),
        );
      }
      return this.toView(created, viewer);
    });
  }

  async updateEvent(principal: TenantUserPrincipal, id: string, request: SaveCalendarEventRequest): Promise<CalendarEvent> {
    const viewer = this.writerOf(principal, true);
    const eventId = uuid(id, 'Lịch');
    const input = parseEventRequest(request);
    return this.databases.transaction(principal.tenantId, async (db) => {
      const before = await store.getEvent(db, eventId, true);
      if (!before || before.cancelledAt) notFound();
      const old = before as EventRecord;
      if (old.isPrivate && old.createdBy.toLowerCase() !== viewer.userId) notFound();
      if (!canEditEvent(old, viewer)) forbidden('Bạn không có quyền sửa lịch này.');

      // Người sửa không phải người tạo thì người tạo vẫn là người tạo (và luôn có mặt trong danh sách).
      const creator = old.createdBy.toLowerCase();
      const plan = await this.validateEventInput(db, input, { ...viewer, userId: creator });
      const identityChanged = !sameInstant(old.startAt, input.startAt) || !sameRecurrence(old.recurrence, input.recurrence);
      const scheduleChanged = identityChanged || !sameInstant(old.endAt, input.endAt);
      // Đổi giờ bắt đầu hoặc kiểu lặp thì các lần lặp cũ không còn khớp: bỏ danh sách lần đã xoá.
      const exdates = identityChanged ? [] : old.exdates;
      const schedule = { startAt: input.startAt, endAt: input.endAt, recurrence: input.recurrence, exdates };
      if (input.roomId) {
        const roomChanged = input.roomId !== old.roomId;
        await this.checkRoom(db, viewer, input.roomId, schedule, eventId, roomChanged || scheduleChanged);
      }
      const settings = await store.generalSettings(db);
      await store.updateEvent(db, eventId, {
        title: input.title,
        typeId: input.typeId,
        allDay: input.allDay,
        startAt: input.startAt,
        endAt: input.endAt,
        mode: input.mode,
        onlineUrl: input.onlineUrl,
        location: input.location,
        description: input.description,
        isPrivate: input.isPrivate,
        isAnonymous: input.isAnonymous,
        roomId: input.roomId,
        expectedAttendees: input.expectedAttendees,
        recurrence: input.recurrence,
        seriesEndAt: seriesEnd(schedule),
        exdates,
        reminderMinutes: input.reminderMinutes ?? old.reminderMinutes ?? settings.defaultReminderMinutes,
      });
      const oldIds = new Set(old.attendees.map((attendee) => attendee.userId.toLowerCase()));
      const newIds = new Set(plan.map((attendee) => attendee.userId));
      await store.replaceAttendees(
        db,
        eventId,
        plan.map((attendee) => ({
          userId: attendee.userId,
          role: attendee.role,
          // Đổi giờ thì mọi người (trừ người tạo) phải xác nhận lại.
          response: attendee.userId === creator ? 'ACCEPTED' : 'PENDING',
        })),
        { resetResponses: false },
      );
      if (scheduleChanged) {
        await resetResponses(db, eventId, creator);
      }
      await store.replaceTools(db, eventId, input.toolIds);
      const after = (await store.getEvent(db, eventId)) as EventRecord;

      if (input.notify) {
        const removed = [...oldIds].filter((userId) => !newIds.has(userId));
        const added = [...newIds].filter((userId) => !oldIds.has(userId));
        const kept = [...newIds].filter((userId) => oldIds.has(userId));
        const contentChanged =
          scheduleChanged ||
          old.title !== after.title ||
          old.roomId !== after.roomId ||
          old.mode !== after.mode ||
          old.onlineUrl !== after.onlineUrl ||
          old.location !== after.location;
        if (!input.isPrivate) {
          if (added.length > 0) {
            await writeCalendarEvent(db, principal.tenantId, CORE_CALENDAR_INVITED_EVENT, this.payload(after, principal, added, `${principal.displayName} mời bạn tham gia "${after.title}" lúc ${formatLocalDateTime(after.startAt)}.`));
          }
          if (contentChanged && kept.length > 0) {
            await writeCalendarEvent(db, principal.tenantId, CORE_CALENDAR_UPDATED_EVENT, this.payload(after, principal, kept, `${principal.displayName} đã cập nhật lịch "${after.title}", bắt đầu lúc ${formatLocalDateTime(after.startAt)}.`));
          }
        }
        if (removed.length > 0) {
          await writeCalendarEvent(db, principal.tenantId, CORE_CALENDAR_CANCELLED_EVENT, this.payload(after, principal, removed, `${principal.displayName} đã bỏ bạn khỏi lịch "${after.title}".`));
        }
      }
      return this.toView(after, viewer);
    });
  }

  async deleteEvent(principal: TenantUserPrincipal, id: string, occurrenceStart?: unknown): Promise<void> {
    const viewer = this.writerOf(principal, true);
    const eventId = uuid(id, 'Lịch');
    const occurrence =
      occurrenceStart === undefined || occurrenceStart === null || occurrenceStart === '' ? null : instant(occurrenceStart, 'Lần lặp');
    await this.databases.transaction(principal.tenantId, async (db) => {
      const found = await store.getEvent(db, eventId, true);
      if (!found || found.cancelledAt) notFound();
      const event = found as EventRecord;
      if (event.isPrivate && event.createdBy.toLowerCase() !== viewer.userId) notFound();
      if (!canEditEvent(event, viewer)) forbidden('Bạn không có quyền xoá lịch này.');
      const recurring = event.recurrence.frequency !== 'NONE';
      let single: { start: Date; end: Date } | null = null;
      if (recurring && occurrence) {
        if (!isOccurrenceStart(event, occurrence)) fail('Không có lần lặp nào bắt đầu vào thời điểm này.');
        const match = allOccurrences(event).find((candidate) => sameInstant(candidate.start, occurrence));
        single = match ? { start: match.start, end: match.end } : null;
        await store.addExdate(db, eventId, occurrence);
        const remaining = allOccurrences({ ...event, exdates: [...event.exdates, occurrence] }).filter(
          (candidate) => ![...event.exdates, occurrence].some((ex) => sameInstant(ex, candidate.start)),
        );
        if (remaining.length === 0) {
          await store.cancelEvent(db, eventId, viewer.userId);
          single = null;
        }
      } else {
        await store.cancelEvent(db, eventId, viewer.userId);
      }
      if (!event.isPrivate) {
        const targetIds = event.attendees.map((attendee) => attendee.userId);
        const shown = single ?? { start: event.startAt, end: event.endAt };
        await writeCalendarEvent(db, principal.tenantId, CORE_CALENDAR_CANCELLED_EVENT, {
          ...this.payload(event, principal, targetIds, single
            ? `${principal.displayName} đã huỷ một lần của lịch "${event.title}" lúc ${formatLocalDateTime(single.start)}.`
            : `${principal.displayName} đã huỷ lịch "${event.title}" lúc ${formatLocalDateTime(event.startAt)}.`),
          startAt: shown.start.toISOString(),
          endAt: shown.end.toISOString(),
        });
      }
    });
  }

  async respond(principal: TenantUserPrincipal, id: string, request: RespondCalendarEventRequest): Promise<CalendarEvent> {
    const viewer = this.reader(principal);
    const eventId = uuid(id, 'Lịch');
    const response = respondValue((request as unknown as Record<string, unknown> | undefined)?.['response']);
    return this.databases.transaction(principal.tenantId, async (db) => {
      const found = await store.getEvent(db, eventId, true);
      if (!found || found.cancelledAt) notFound();
      const event = found as EventRecord;
      const attendee = event.attendees.find((candidate) => candidate.userId.toLowerCase() === viewer.userId);
      if (!attendee) forbidden('Bạn không có tên trong danh sách tham gia lịch này.');
      if (attendee?.response !== response) {
        await store.setResponse(db, eventId, viewer.userId, response);
        const label = response === 'ACCEPTED' ? 'tham gia' : response === 'DECLINED' ? 'từ chối' : 'tạm chấp nhận';
        await writeCalendarEvent(db, principal.tenantId, CORE_CALENDAR_RESPONDED_EVENT, {
          ...this.payload(event, principal, [event.createdBy], `${principal.displayName} ${label} lịch "${event.title}".`),
          response,
        });
      }
      return this.toView((await store.getEvent(db, eventId)) as EventRecord, viewer);
    });
  }

  private payload(
    event: EventRecord,
    actor: TenantUserPrincipal,
    recipientUserIds: readonly string[],
    summary: string,
  ): CoreCalendarEventPayload {
    return {
      eventId: event.id,
      title: event.title,
      startAt: event.startAt.toISOString(),
      endAt: event.endAt.toISOString(),
      roomName: event.roomName,
      mode: event.mode,
      actorUserId: actor.userId,
      actorName: actor.displayName,
      recipientUserIds,
      summary,
      deepLink: calendarEventLink(event.id),
    };
  }
}

async function resetResponses(db: CalendarDb, eventId: string, exceptUserId: string): Promise<void> {
  await db.query(
    `UPDATE core_schema.calendar_event_attendees SET response = 'PENDING', responded_at = NULL
      WHERE event_id = $1 AND user_id <> $2 AND response <> 'PENDING'`,
    [eventId, exceptUserId],
  );
}
