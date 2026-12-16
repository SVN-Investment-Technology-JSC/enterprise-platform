import type { TenantUserPrincipal } from '@enterprise-platform/contracts-identity';
import {
  fleetRequestPriorityRank,
  FLEET_REQUEST_PRIORITIES,
  type ApproveCalendarFleetRequest,
  type ApproveCalendarFleetRequestsBatch,
  type CalendarDispatch,
  type CalendarFleetPerson,
  type CalendarFleetRequest,
  type CalendarFleetRequestBusy,
  type CalendarFleetRequestNoticeKind,
  type CalendarFleetRequestRival,
  type CalendarFleetRequestSettings,
  type CalendarFleetRequestsResponse,
  type DecideCalendarFleetRequest,
  type FleetRequestPriority,
  type FleetRequestStatus,
  type SaveCalendarFleetRequest,
  type UpdateCalendarFleetRequestSettings,
} from '@enterprise-platform/contracts-calendar';
import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import type { CalendarDatabases } from './calendar.service.js';
import { writeFleetRequestEvent } from './calendar-events.js';
import { requestPayloads, type RequestAudiences, type RequestDecisionDetail } from './calendar-fleet-request-notices.js';
import * as requests from './calendar-fleet-requests.store.js';
import { fleetAccess, held, type FleetAccess } from './calendar-fleet-access.js';
import { parseDispatchProjects, type CalendarFleetService } from './calendar-fleet.service.js';
import * as fleetStore from './calendar-fleet.store.js';
import { bool, csv, fail, instant, optionalInteger, range, text, uuid, uuidList } from './calendar-input.js';

/** Nhật ký thay đổi cấu hình luồng xe trong `authorization_audit` (một đối tượng cố định: cấu hình của Lịch biểu). */
export const FLEET_SETTINGS_AUDIT = 'calendar.fleet.settings.update';
export const FLEET_SETTINGS_SUBJECT = '00000000-0000-4000-8000-0000000000ca';

const MAX_REQUEST_DAYS = 31;
const MAX_QUERY_DAYS = 93;
const MAX_LIST = 200;
const MAX_BATCH = 20;
const MAX_PEOPLE = 50;
const STATUSES: readonly FleetRequestStatus[] = ['PENDING', 'APPROVED', 'REJECTED', 'RETURNED', 'CANCELLED'];

function forbidden(message: string): never {
  throw new ForbiddenException({ statusCode: 403, code: 'FORBIDDEN', message });
}
function notFound(message: string): never {
  throw new NotFoundException({ statusCode: 404, code: 'NOT_FOUND', message });
}
function conflict(code: string, message: string): never {
  throw new ConflictException({ statusCode: 409, code, message });
}

/** Hai khoảng [aStart, aEnd) và [bStart, bEnd) giao nhau (ISO). */
const overlaps = (aStart: string, aEnd: string, bStart: string, bEnd: string): boolean => aStart < bEnd && aEnd > bStart;

/**
 * Đăng ký xe và duyệt (Lịch biểu, Điều xe). Người có `core.calendar.fleet.request` đăng ký; người có `core.calendar.fleet.approve`
 * xem mọi đăng ký, duyệt (tạo chuyến điều xe qua `CalendarFleetService`), từ chối hoặc trả lại. Đăng ký chưa duyệt không phải chuyến:
 * không lên lịch, không chiếm xe. Dữ liệu ở `calendar_fleet_requests` (migration core 0053); chưa có bảng thì tính năng "chưa sẵn sàng"
 * và phần còn lại của Lịch biểu không đổi.
 */
export class CalendarFleetRequestService {
  constructor(
    private readonly databases: CalendarDatabases,
    private readonly fleet: CalendarFleetService,
  ) {}

  private reader(principal: TenantUserPrincipal): void {
    if (!held(principal, 'core.calendar.read')) forbidden('Bạn không có quyền xem Lịch biểu.');
  }
  private requester(principal: TenantUserPrincipal): void {
    if (!held(principal, 'core.calendar.fleet.request')) forbidden('Bạn không có quyền đăng ký xe.');
  }
  /** Quyền duyệt theo cấu hình "Người duyệt đăng ký xe" của Lịch biểu (xem `fleetAccess`); đọc cấu hình mỗi lần để đổi danh sách có hiệu lực ngay. */
  private async fleetAccessOf(principal: TenantUserPrincipal): Promise<FleetAccess> {
    const db = await this.databases.pool(principal.tenantId);
    return fleetAccess(principal, await requests.readSettings(db).catch(() => null));
  }
  private async approver(principal: TenantUserPrincipal): Promise<void> {
    if (!(await this.fleetAccessOf(principal)).approve) forbidden('Bạn không có quyền duyệt đăng ký xe. Nhờ quản trị thêm tên bạn vào "Người duyệt đăng ký xe" trong Cài đặt Lịch biểu.');
  }
  private configurer(principal: TenantUserPrincipal): void {
    if (!held(principal, 'core.calendar.settings')) forbidden('Bạn không có quyền cấu hình luồng duyệt xe.');
  }

  /* ------------------------------ cấu hình ------------------------------ */

  private async describeSettings(db: fleetStore.FleetDb, raw: requests.RawFleetSettings | null): Promise<CalendarFleetRequestSettings> {
    if (!raw) return { available: false, enabled: false, approvers: [], adjustersAvailable: false, adjusters: [], notifyUsers: [] };
    const people = await requests.peopleByIds(db, [...raw.approverUserIds, ...raw.adjusterUserIds, ...raw.notifyUserIds]);
    const named = (ids: readonly string[]): CalendarFleetPerson[] => ids.flatMap((id) => (people.has(id) ? [people.get(id) as CalendarFleetPerson] : []));
    return { available: true, enabled: raw.enabled, approvers: named(raw.approverUserIds), adjustersAvailable: raw.adjustersAvailable, adjusters: named(raw.adjusterUserIds), notifyUsers: named(raw.notifyUserIds) };
  }

  async settings(principal: TenantUserPrincipal): Promise<CalendarFleetRequestSettings> {
    this.configurer(principal);
    const db = await this.databases.pool(principal.tenantId);
    return this.describeSettings(db, await requests.readSettings(db));
  }

  /**
   * Lưu cấu hình luồng xe của Lịch biểu: bật tắt, NGƯỜI DUYỆT, NGƯỜI ĐIỀU CHỈNH, người nhận thông báo. Người có `core.calendar.settings` chỉnh được (không cần quyền quản trị
   * phân quyền) vì đây là cấu hình riêng của Lịch biểu, không phải quyền chung. Thêm bớt người được ghi vào nhật ký phân quyền lõi (`authorization_audit`):
   * ai đổi, lúc nào, trước và sau.
   */
  async updateSettings(principal: TenantUserPrincipal, request: UpdateCalendarFleetRequestSettings): Promise<CalendarFleetRequestSettings> {
    this.configurer(principal);
    const body = (request ?? {}) as unknown as Record<string, unknown>;
    return this.databases.transaction(principal.tenantId, async (db) => {
      const current = await requests.readSettings(db);
      if (!current) conflict('FLEET_REQUESTS_UNAVAILABLE', 'Cơ sở dữ liệu chưa cập nhật cho tính năng đăng ký xe. Liên hệ quản trị hệ thống.');
      const base = current as requests.RawFleetSettings;
      const pick = async (key: string, label: string, fallback: readonly string[]): Promise<string[]> => {
        if (body[key] === undefined) return [...fallback];
        const ids = uuidList(body[key], label, MAX_PEOPLE);
        const found = await requests.peopleByIds(db, ids);
        if (found.size !== ids.length) fail(`${label}: có người không tồn tại hoặc đã nghỉ.`);
        return ids;
      };
      if (body['adjusterUserIds'] !== undefined && !base.adjustersAvailable && uuidList(body['adjusterUserIds'], 'Người điều chỉnh lịch điều xe', MAX_PEOPLE).length > 0) {
        conflict('FLEET_ADJUSTERS_UNAVAILABLE', 'Cơ sở dữ liệu chưa cập nhật cho danh sách người điều chỉnh (migration 0055). Liên hệ quản trị hệ thống.');
      }
      const next: requests.RawFleetSettings = {
        ...base,
        enabled: bool(body['enabled'], base.enabled),
        approverUserIds: await pick('approverUserIds', 'Người duyệt đăng ký xe', base.approverUserIds),
        adjusterUserIds: base.adjustersAvailable ? await pick('adjusterUserIds', 'Người điều chỉnh lịch điều xe', base.adjusterUserIds) : [],
        notifyUserIds: await pick('notifyUserIds', 'Người nhận thông báo đăng ký mới', base.notifyUserIds),
      };
      await requests.writeSettings(db, next);
      const names = await requests.peopleByIds(db, [...base.approverUserIds, ...base.adjusterUserIds, ...base.notifyUserIds, ...next.approverUserIds, ...next.adjusterUserIds, ...next.notifyUserIds]);
      const view = (ids: readonly string[]) => ids.map((id) => ({ userId: id, name: names.get(id)?.name ?? null }));
      const snapshot = (value: requests.RawFleetSettings) => ({ enabled: value.enabled, approvers: view(value.approverUserIds), adjusters: view(value.adjusterUserIds), notifyUsers: view(value.notifyUserIds) });
      const before = snapshot(base);
      const after = snapshot(next);
      if (JSON.stringify(before) !== JSON.stringify(after)) {
        await db.query(
          `INSERT INTO core_schema.authorization_audit (id, actor_id, operation, subject_id, before_data, after_data) VALUES (gen_random_uuid(), $1, $2, $3, $4::jsonb, $5::jsonb)`,
          [principal.userId, FLEET_SETTINGS_AUDIT, FLEET_SETTINGS_SUBJECT, JSON.stringify(before), JSON.stringify(after)],
        );
      }
      return this.describeSettings(db, next);
    });
  }

  /* ------------------------------- đọc ------------------------------- */

  async list(principal: TenantUserPrincipal, query: { view?: unknown; status?: unknown; from?: unknown; to?: unknown }): Promise<CalendarFleetRequestsResponse> {
    this.reader(principal);
    const view = query.view === 'queue' || query.view === 'all' ? query.view : 'mine';
    const db = await this.databases.pool(principal.tenantId);
    if (view === 'mine') {
      this.requester(principal);
      return { requests: await requests.listRequests(db, { requesterUserId: principal.userId.toLowerCase(), order: 'recent', limit: MAX_LIST }) };
    }
    await this.approver(principal);
    if (view === 'queue') {
      const pending = await requests.listRequests(db, { statuses: ['PENDING'], order: 'queue', limit: MAX_LIST });
      return { requests: await this.withConflicts(db, pending) };
    }
    const statuses = csv(query.status).filter((status): status is FleetRequestStatus => (STATUSES as readonly string[]).includes(status));
    const window = query.from || query.to ? range(query.from, query.to, MAX_QUERY_DAYS) : null;
    const rows = await requests.listRequests(db, { statuses, from: window?.from, to: window?.to, order: 'recent', limit: MAX_LIST });
    return { requests: await this.withConflicts(db, rows) };
  }

  async get(principal: TenantUserPrincipal, id: string): Promise<CalendarFleetRequest> {
    this.reader(principal);
    const requestId = uuid(id, 'Đăng ký xe');
    const db = await this.databases.pool(principal.tenantId);
    let found: CalendarFleetRequest | null = null;
    try {
      found = await requests.getRequest(db, requestId);
    } catch (error) {
      if (!requests.isMissingTable(error)) throw error;
    }
    if (!found) notFound('Không tìm thấy đăng ký xe.');
    const request = found as CalendarFleetRequest;
    const self = principal.userId.toLowerCase();
    const mayApprove = (await this.fleetAccessOf(principal)).approve;
    const informed = request.notifyUsers.some((person) => person.userId === self);
    if (request.requesterUserId.toLowerCase() !== self && !mayApprove && !informed) notFound('Không tìm thấy đăng ký xe.');
    return mayApprove && request.status === 'PENDING' ? ((await this.withConflicts(db, [request]))[0] as CalendarFleetRequest) : request;
  }

  /**
   * Gắn cho mỗi đăng ký CÒN CHỜ DUYỆT: các đăng ký chờ khác giao giờ (cạnh tranh, kèm ưu tiên và dự án để người duyệt cân nhắc) và
   * các chuyến đã xếp giao giờ (xe và tài xế đang bận). Đăng ký đã xử lý không gắn gì.
   */
  private async withConflicts(db: fleetStore.FleetDb, rows: readonly CalendarFleetRequest[]): Promise<CalendarFleetRequest[]> {
    const pending = rows.filter((row) => row.status === 'PENDING');
    if (pending.length === 0) return [...rows];
    const from = new Date(Math.min(...pending.map((row) => Date.parse(row.startAt))));
    const to = new Date(Math.max(...pending.map((row) => Date.parse(row.endAt))));
    const [dispatches, allPending] = await Promise.all([
      fleetStore.listDispatches(db, from, to, null),
      // Đối thủ có thể nằm ngoài danh sách đang lọc: đọc riêng mọi đăng ký chờ trong khoảng.
      requests.listRequests(db, { statuses: ['PENDING'], from, to, order: 'queue', limit: 500 }),
    ]);
    return rows.map((row) => {
      if (row.status !== 'PENDING') return row;
      const rivals: CalendarFleetRequestRival[] = allPending
        .filter((other) => other.id !== row.id && overlaps(row.startAt, row.endAt, other.startAt, other.endAt))
        .sort((a, b) => fleetRequestPriorityRank(b.priority) - fleetRequestPriorityRank(a.priority) || a.createdAt.localeCompare(b.createdAt))
        .map((other) => ({
          requestId: other.id,
          requesterName: other.requesterName,
          priority: other.priority,
          startAt: other.startAt,
          endAt: other.endAt,
          destination: other.destination,
          projects: other.projects.map((project) => project.code || project.name).filter(Boolean),
          preferredVehicleId: other.preferredVehicleId,
          sameVehicle: row.preferredVehicleId !== null && row.preferredVehicleId === other.preferredVehicleId,
        }));
      const busy: CalendarFleetRequestBusy[] = dispatches
        .filter((dispatch) => overlaps(row.startAt, row.endAt, dispatch.startAt, dispatch.endAt))
        .map((dispatch) => ({
          dispatchId: dispatch.id,
          vehicleId: dispatch.vehicleId,
          plateNo: dispatch.plateNo,
          driverId: dispatch.driverId,
          driverName: dispatch.driverName,
          startAt: dispatch.startAt,
          endAt: dispatch.endAt,
          destination: dispatch.destination,
          requesterName: dispatch.requesterName,
        }));
      return { ...row, rivals, busy };
    });
  }

  /* ------------------------------ đăng ký ------------------------------ */

  private async audiences(db: fleetStore.FleetDb): Promise<RequestAudiences> {
    const raw = await requests.readSettings(db);
    return { approverUserIds: raw?.approverUserIds ?? [], notifyUserIds: raw?.notifyUserIds ?? [] };
  }

  private async tell(
    db: fleetStore.FleetDb,
    principal: TenantUserPrincipal,
    kind: CalendarFleetRequestNoticeKind,
    request: CalendarFleetRequest,
    detail: RequestDecisionDetail = {},
  ): Promise<void> {
    const payloads = requestPayloads(kind, request, await this.audiences(db), { userId: principal.userId, name: principal.displayName }, detail);
    for (const payload of payloads) await writeFleetRequestEvent(db, principal.tenantId, payload);
  }

  private async parseRequest(db: fleetStore.FleetDb, request: SaveCalendarFleetRequest): Promise<requests.RequestInput> {
    const body = (request ?? {}) as unknown as Record<string, unknown>;
    const startAt = instant(body['startAt'], 'Giờ đi');
    const endAt = instant(body['endAt'], 'Giờ về');
    if (endAt.getTime() <= startAt.getTime()) fail('Giờ về phải sau giờ đi.');
    if (endAt.getTime() - startAt.getTime() > MAX_REQUEST_DAYS * 24 * 60 * 60 * 1000) fail(`Một đăng ký xe dài tối đa ${MAX_REQUEST_DAYS} ngày.`);
    const priorityRaw = body['priority'] === undefined || body['priority'] === null || body['priority'] === '' ? 'NORMAL' : body['priority'];
    if (typeof priorityRaw !== 'string' || !(FLEET_REQUEST_PRIORITIES as readonly string[]).includes(priorityRaw)) fail('Mức ưu tiên không hợp lệ.');
    const passengerUserIds = uuidList(body['passengerUserIds'], 'Người đi cùng', MAX_PEOPLE);
    const notifyUserIds = uuidList(body['notifyUserIds'], 'Người được báo', 20);
    const people = await requests.peopleByIds(db, [...passengerUserIds, ...notifyUserIds]);
    if ([...passengerUserIds, ...notifyUserIds].some((id) => !people.has(id))) fail('Có người được chọn không tồn tại hoặc đã nghỉ.');
    const preferred = body['preferredVehicleId'] === undefined || body['preferredVehicleId'] === null || body['preferredVehicleId'] === '' ? null : uuid(body['preferredVehicleId'], 'Xe mong muốn');
    if (preferred) {
      const vehicle = await fleetStore.getVehicle(db, preferred);
      if (!vehicle || !vehicle.active) fail('Xe mong muốn không tồn tại hoặc đã ngừng sử dụng.');
    }
    return {
      startAt,
      endAt,
      origin: text(body['origin'], 'Điểm đi', { max: 255 }),
      destination: text(body['destination'], 'Điểm đến', { max: 255, required: true }) as string,
      purpose: text(body['purpose'], 'Mục đích, nội dung chuyến đi', { max: 2000, required: true }) as string,
      passengers: optionalInteger(body['passengers'], 'Số người đi', 0, 200),
      passengerUserIds,
      priority: priorityRaw as FleetRequestPriority,
      projects: parseDispatchProjects(body['projects']),
      preferredVehicleId: preferred,
      notifyUserIds,
      note: text(body['note'], 'Ghi chú', { max: 2000 }),
    };
  }

  private async openFlow(db: fleetStore.FleetDb): Promise<void> {
    const raw = await requests.readSettings(db);
    if (!raw) conflict('FLEET_REQUESTS_UNAVAILABLE', 'Cơ sở dữ liệu chưa cập nhật cho tính năng đăng ký xe. Liên hệ quản trị hệ thống.');
    if (!(raw as requests.RawFleetSettings).enabled) conflict('FLEET_REQUESTS_DISABLED', 'Luồng đăng ký xe đang tắt. Liên hệ người phụ trách xe để được điều xe.');
  }

  async create(principal: TenantUserPrincipal, request: SaveCalendarFleetRequest): Promise<CalendarFleetRequest> {
    this.requester(principal);
    return this.databases.transaction(principal.tenantId, async (db) => {
      await this.openFlow(db);
      const input = await this.parseRequest(db, request);
      const id = await requests.insertRequest(db, input, principal.userId);
      const created = (await requests.getRequest(db, id)) as CalendarFleetRequest;
      await this.tell(db, principal, 'submitted', created);
      return created;
    });
  }

  /** Sửa đăng ký của chính mình khi còn chờ duyệt hoặc được trả lại; sau khi sửa đăng ký quay về "Chờ duyệt" và được báo lại cho người duyệt. */
  async update(principal: TenantUserPrincipal, id: string, request: SaveCalendarFleetRequest): Promise<CalendarFleetRequest> {
    this.requester(principal);
    const requestId = uuid(id, 'Đăng ký xe');
    return this.databases.transaction(principal.tenantId, async (db) => {
      const existing = await this.own(db, principal, requestId);
      if (existing.status !== 'PENDING' && existing.status !== 'RETURNED') conflict('FLEET_REQUEST_LOCKED', 'Đăng ký này đã được xử lý nên không sửa được.');
      await this.openFlow(db);
      const input = await this.parseRequest(db, request);
      await requests.updateRequest(db, requestId, input);
      const updated = (await requests.getRequest(db, requestId)) as CalendarFleetRequest;
      await this.tell(db, principal, 'submitted', updated);
      return updated;
    });
  }

  /** Tự rút đăng ký khi còn chờ duyệt hoặc đang được trả lại. */
  async cancel(principal: TenantUserPrincipal, id: string): Promise<CalendarFleetRequest> {
    this.requester(principal);
    const requestId = uuid(id, 'Đăng ký xe');
    return this.databases.transaction(principal.tenantId, async (db) => {
      const existing = await this.own(db, principal, requestId);
      if (existing.status !== 'PENDING' && existing.status !== 'RETURNED') conflict('FLEET_REQUEST_LOCKED', 'Đăng ký này đã được xử lý nên không huỷ được. Nhờ người duyệt huỷ chuyến.');
      await requests.decideRequest(db, requestId, { status: 'CANCELLED', by: principal.userId, note: null });
      const cancelled = (await requests.getRequest(db, requestId)) as CalendarFleetRequest;
      if (existing.status === 'PENDING') await this.tell(db, principal, 'withdrawn', cancelled);
      return cancelled;
    });
  }

  private async own(db: fleetStore.FleetDb, principal: TenantUserPrincipal, requestId: string): Promise<CalendarFleetRequest> {
    const existing = await requests.getRequest(db, requestId, true);
    // Không phải của mình thì coi như không thấy (không lộ đăng ký của người khác).
    if (!existing || existing.requesterUserId.toLowerCase() !== principal.userId.toLowerCase()) notFound('Không tìm thấy đăng ký xe.');
    return existing as CalendarFleetRequest;
  }

  /* ------------------------------- duyệt ------------------------------- */

  private async pendingRequest(db: fleetStore.FleetDb, requestId: string): Promise<CalendarFleetRequest> {
    let existing: CalendarFleetRequest | null = null;
    try {
      existing = await requests.getRequest(db, requestId, true);
    } catch (error) {
      if (!requests.isMissingTable(error)) throw error;
    }
    if (!existing) notFound('Không tìm thấy đăng ký xe.');
    if ((existing as CalendarFleetRequest).status !== 'PENDING') conflict('FLEET_REQUEST_DECIDED', 'Đăng ký này đã được xử lý.');
    return existing as CalendarFleetRequest;
  }

  /** Duyệt một đăng ký trong giao dịch của người gọi: tạo chuyến (kiểm trùng xe, tài xế), gắn vào đăng ký, báo người đăng ký và người được báo. */
  private async approveIn(db: fleetStore.FleetDb, principal: TenantUserPrincipal, requestId: string, body: Record<string, unknown>): Promise<CalendarFleetRequest> {
    const existing = await this.pendingRequest(db, requestId);
    const vehicleId = uuid(body['vehicleId'], 'Xe');
    const driverId = body['driverId'] === undefined || body['driverId'] === null || body['driverId'] === '' ? null : uuid(body['driverId'], 'Tài xế');
    const startAt = body['startAt'] === undefined || body['startAt'] === null ? new Date(existing.startAt) : instant(body['startAt'], 'Giờ đi');
    const endAt = body['endAt'] === undefined || body['endAt'] === null ? new Date(existing.endAt) : instant(body['endAt'], 'Giờ về');
    if (endAt.getTime() <= startAt.getTime()) fail('Giờ về phải sau giờ đi.');
    const note = [existing.origin ? `Điểm đi: ${existing.origin}` : null, existing.note].filter(Boolean).join('\n') || null;
    const dispatch: CalendarDispatch = await this.fleet.dispatchApproved(db, principal, {
      vehicleId,
      driverId,
      startAt,
      endAt,
      destination: existing.destination,
      purpose: existing.purpose,
      passengers: existing.passengers,
      requesterUserId: existing.requesterUserId,
      projects: existing.projects,
      note: note ? note.slice(0, 2000) : null,
    }, existing.id);
    await requests.decideRequest(db, requestId, { status: 'APPROVED', by: principal.userId, note: null, dispatchId: dispatch.id });
    const approved = (await requests.getRequest(db, requestId)) as CalendarFleetRequest;
    await this.tell(db, principal, 'approved', approved, { vehicleName: dispatch.vehicleName, plateNo: dispatch.plateNo, driverName: dispatch.driverName });
    return approved;
  }

  async approve(principal: TenantUserPrincipal, id: string, request: ApproveCalendarFleetRequest): Promise<CalendarFleetRequest> {
    await this.approver(principal);
    const requestId = uuid(id, 'Đăng ký xe');
    const body = (request ?? {}) as unknown as Record<string, unknown>;
    return this.databases.transaction(principal.tenantId, (db) => this.approveIn(db, principal, requestId, body));
  }

  /** Duyệt nhiều đăng ký một lượt: tất cả hoặc không (một đăng ký trùng giờ thì cả lượt bị từ chối, nêu rõ đăng ký nào). */
  async approveBatch(principal: TenantUserPrincipal, request: ApproveCalendarFleetRequestsBatch): Promise<CalendarFleetRequestsResponse> {
    await this.approver(principal);
    const body = (request ?? {}) as unknown as Record<string, unknown>;
    const items = body['items'];
    if (!Array.isArray(items) || items.length === 0) fail('Chọn ít nhất một đăng ký để duyệt.');
    if ((items as unknown[]).length > MAX_BATCH) fail(`Một lần duyệt tối đa ${MAX_BATCH} đăng ký.`);
    const parsed = (items as unknown[]).map((item) => {
      const entry = (item ?? {}) as Record<string, unknown>;
      return { requestId: uuid(entry['requestId'], 'Đăng ký xe'), entry };
    });
    if (new Set(parsed.map((item) => item.requestId)).size !== parsed.length) fail('Một đăng ký xe chỉ được duyệt một lần trong lượt.');
    return this.databases.transaction(principal.tenantId, async (db) => {
      const done: CalendarFleetRequest[] = [];
      for (const [index, item] of parsed.entries()) {
        try {
          done.push(await this.approveIn(db, principal, item.requestId, item.entry));
        } catch (error) {
          if (error instanceof ConflictException) {
            const response = error.getResponse() as Record<string, unknown>;
            throw new ConflictException({ ...response, message: `Đăng ký ${index + 1}: ${String(response['message'] ?? 'không duyệt được')}` });
          }
          throw error;
        }
      }
      return { requests: done };
    });
  }

  private async decide(principal: TenantUserPrincipal, id: string, request: DecideCalendarFleetRequest, status: 'REJECTED' | 'RETURNED'): Promise<CalendarFleetRequest> {
    await this.approver(principal);
    const requestId = uuid(id, 'Đăng ký xe');
    const body = (request ?? {}) as unknown as Record<string, unknown>;
    const reason = text(body['reason'], 'Lý do', { max: 1000, required: true }) as string;
    return this.databases.transaction(principal.tenantId, async (db) => {
      await this.pendingRequest(db, requestId);
      await requests.decideRequest(db, requestId, { status, by: principal.userId, note: reason });
      const decided = (await requests.getRequest(db, requestId)) as CalendarFleetRequest;
      await this.tell(db, principal, status === 'REJECTED' ? 'rejected' : 'returned', decided, { reason });
      return decided;
    });
  }

  reject(principal: TenantUserPrincipal, id: string, request: DecideCalendarFleetRequest): Promise<CalendarFleetRequest> {
    return this.decide(principal, id, request, 'REJECTED');
  }

  /** Trả lại để người đăng ký chỉnh sửa rồi gửi lại. */
  returnBack(principal: TenantUserPrincipal, id: string, request: DecideCalendarFleetRequest): Promise<CalendarFleetRequest> {
    return this.decide(principal, id, request, 'RETURNED');
  }
}
