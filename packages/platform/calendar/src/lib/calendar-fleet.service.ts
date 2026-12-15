import { type TenantUserPrincipal } from '@enterprise-platform/contracts-identity';
import {
  fleetDispatchLink,
  type CalendarDispatch,
  type CalendarDispatchHistory,
  type CalendarDispatchReasonRequest,
  type CalendarDispatchProject,
  type CalendarDispatchesResponse,
  type CalendarDriver,
  type CalendarFleet,
  type CalendarFleetConflict,
  type CalendarVehicle,
  type SaveCalendarDispatchBatchRequest,
  type SaveCalendarDispatchRequest,
  type SaveCalendarDriverRequest,
  type SaveCalendarVehicleRequest,
} from '@enterprise-platform/contracts-calendar';
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import type { CalendarDatabases } from './calendar.service.js';
import * as store from './calendar-fleet.store.js';
import { fleetAccess, held, FLEET_ADMIN_NOTICE_PERMISSIONS, type FleetAccess } from './calendar-fleet-access.js';
import * as requestStore from './calendar-fleet-requests.store.js';
import { writeFleetDispatchEvent, writeFleetTripEvent } from './calendar-events.js';
import { dispatchHistoryChanges, MAX_REASON, MIN_REASON, toHistoryEntry } from './calendar-fleet-history.js';
import { noticesForCancel, noticesForCreate, noticesForUpdate, tripPayloads, type TripNotice, type TripSnapshot } from './calendar-fleet-notices.js';
import { bool, color, csv, fail, instant, integer, optionalInteger, range, text, uuid, uuidList } from './calendar-input.js';

/** Số khoảng thời gian tối đa trong một lần điều xe. */
const MAX_PERIODS = 20;

/** Số dự án tối đa gắn vào một lịch điều xe. */
const MAX_PROJECTS = 20;

/** Một lịch điều xe dài tối đa 31 ngày (chuyến dài hơn thì tách lịch). */
const MAX_DISPATCH_DAYS = 31;
const MAX_QUERY_DAYS = 93;


/** Dự án gửi lên: mỗi dự án có id hợp lệ; mã và tên là bản chụp để hiển thị. Trùng id chỉ giữ một. */
export function parseDispatchProjects(value: unknown): CalendarDispatchProject[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) fail('Danh sách dự án không hợp lệ.');
  if ((value as unknown[]).length > MAX_PROJECTS) fail(`Chọn tối đa ${MAX_PROJECTS} dự án cho một lịch điều xe.`);
  const seen = new Map<string, CalendarDispatchProject>();
  for (const raw of value as unknown[]) {
    const entry = (raw ?? {}) as Record<string, unknown>;
    const id = uuid(entry['id'], 'Dự án');
    if (seen.has(id)) continue;
    const code = text(entry['code'], 'Mã dự án', { max: 50 }) ?? '';
    const name = text(entry['name'], 'Tên dự án', { max: 255 }) ?? '';
    seen.set(id, { id, code, name: name || code });
  }
  return [...seen.values()];
}


function notFound(message: string): never {
  throw new NotFoundException({ statusCode: 404, code: 'NOT_FOUND', message });
}

function forbidden(message: string): never {
  throw new ForbiddenException({ statusCode: 403, code: 'FORBIDDEN', message });
}

/**
 * Điều xe của Lịch biểu: xe, tài xế và lịch điều xe. Chức năng độc lập, chỉ dùng DB core (`core_schema.calendar_*`, migration
 * core 0032). Xem cần `core.calendar.read`; khai báo xe/tài xế cần `core.calendar.fleet.manage` (`core.calendar.settings` đã gồm); xếp và điều chỉnh
 * lịch chỉ dành cho "Người điều chỉnh lịch điều xe" trong cấu hình Lịch biểu (trống thì chỉ quản trị tenant), xem `fleetAccess`. Xe và tài xế không bị xếp trùng giờ.
 */
export class CalendarFleetService {
  constructor(private readonly databases: CalendarDatabases) {}

  private reader(principal: TenantUserPrincipal): void {
    if (!held(principal, 'core.calendar.read')) forbidden('Bạn không có quyền xem Lịch biểu.');
  }

  private settings(principal: TenantUserPrincipal): void {
    // `core.calendar.settings` đã gồm `fleet.manage` (bảng bao hàm), nên người cấu hình Lịch biểu vẫn khai báo được xe và tài xế như trước.
    if (!held(principal, 'core.calendar.fleet.manage')) forbidden('Bạn không có quyền khai báo xe và tài xế.');
  }

  /** Quyền duyệt, điều chỉnh theo cấu hình của Lịch biểu (xem `fleetAccess`); đọc cấu hình mỗi lần để đổi danh sách có hiệu lực ngay. */
  private async access(principal: TenantUserPrincipal): Promise<FleetAccess> {
    const db = await this.databases.pool(principal.tenantId);
    return fleetAccess(principal, await requestStore.readSettings(db).catch(() => null));
  }

  /** Người điều chỉnh lịch điều xe (và điều xe trực tiếp): có tên trong danh sách cấu hình, hoặc quản trị tenant (danh sách trống thì chỉ quản trị tenant). */
  private async dispatcher(principal: TenantUserPrincipal): Promise<void> {
    if (!(await this.access(principal)).adjust) forbidden('Bạn không có quyền điều chỉnh lịch điều xe. Nhờ quản trị thêm tên bạn vào "Người điều chỉnh lịch điều xe" trong Cài đặt Lịch biểu.');
  }

  /* ----------------------------- danh mục ----------------------------- */

  async fleet(principal: TenantUserPrincipal): Promise<CalendarFleet> {
    this.reader(principal);
    const db = await this.databases.pool(principal.tenantId);
    const [vehicles, drivers] = await Promise.all([store.listVehicles(db), store.listDrivers(db)]);
    return { vehicles, drivers };
  }

  async saveVehicle(principal: TenantUserPrincipal, request: SaveCalendarVehicleRequest, id?: string): Promise<CalendarVehicle> {
    this.settings(principal);
    const body = (request ?? {}) as unknown as Record<string, unknown>;
    const targetId = id ? uuid(id, 'Xe') : null;
    const plateNo = (text(body['plateNo'], 'Biển số', { max: 30, required: true }) as string).replace(/\s+/g, ' ');
    const input: store.VehicleInput = {
      plateNo,
      name: text(body['name'], 'Tên xe', { max: 120, required: true }) as string,
      seats: body['seats'] === undefined ? 4 : integer(body['seats'], 'Số chỗ', 1, 100),
      color: color(body['color'], '#0ea5e9'),
      active: bool(body['active'], true),
      sortOrder: optionalInteger(body['sortOrder'], 'Thứ tự', -100000, 100000) ?? 0,
      note: text(body['note'], 'Ghi chú', { max: 2000 }),
    };
    return this.databases.transaction(principal.tenantId, async (db) => {
      if (await store.plateTaken(db, plateNo, targetId)) fail('Biển số này đã có.', 'DUPLICATE_PLATE');
      if (!targetId) return store.insertVehicle(db, input);
      const existing = await store.getVehicle(db, targetId);
      if (!existing) notFound('Không tìm thấy xe.');
      const merged = {
        ...input,
        sortOrder: body['sortOrder'] === undefined ? (existing as CalendarVehicle).sortOrder : input.sortOrder,
        active: body['active'] === undefined ? (existing as CalendarVehicle).active : input.active,
      };
      return (await store.updateVehicle(db, targetId, merged)) as CalendarVehicle;
    });
  }

  async deleteVehicle(principal: TenantUserPrincipal, id: string): Promise<void> {
    this.settings(principal);
    const vehicleId = uuid(id, 'Xe');
    await this.databases.transaction(principal.tenantId, async (db) => {
      if (!(await store.getVehicle(db, vehicleId))) notFound('Không tìm thấy xe.');
      // Xe đã có lịch điều thì chỉ ngừng dùng, để lịch cũ còn biển số.
      if ((await store.vehicleUsage(db, vehicleId)) > 0) await store.deactivateVehicle(db, vehicleId);
      else await store.deleteVehicle(db, vehicleId);
    });
  }

  async saveDriver(principal: TenantUserPrincipal, request: SaveCalendarDriverRequest, id?: string): Promise<CalendarDriver> {
    this.settings(principal);
    const body = (request ?? {}) as unknown as Record<string, unknown>;
    const targetId = id ? uuid(id, 'Tài xế') : null;
    const userId = body['userId'] === undefined || body['userId'] === null || body['userId'] === '' ? null : uuid(body['userId'], 'Nhân viên');
    const typedName = text(body['name'], 'Tên tài xế', { max: 120 });
    if (!userId && !typedName) fail('Chọn nhân viên hoặc nhập tên tài xế.');
    return this.databases.transaction(principal.tenantId, async (db) => {
      let name = typedName;
      if (userId) {
        const userName = await store.activeUserName(db, userId);
        if (!userName) fail('Nhân viên không tồn tại hoặc đã nghỉ.');
        if (await store.driverUserTaken(db, userId, targetId)) fail('Nhân viên này đã là tài xế.', 'DUPLICATE_DRIVER');
        // Tài xế là nhân viên thì tên luôn theo hồ sơ nhân viên.
        name = userName;
      }
      const input: store.DriverInput = {
        userId,
        name: name as string,
        phone: text(body['phone'], 'Số điện thoại', { max: 30 }),
        licenseNo: text(body['licenseNo'], 'Số bằng lái', { max: 50 }),
        active: bool(body['active'], true),
        sortOrder: optionalInteger(body['sortOrder'], 'Thứ tự', -100000, 100000) ?? 0,
        note: text(body['note'], 'Ghi chú', { max: 2000 }),
      };
      if (!targetId) return store.insertDriver(db, input);
      const existing = await store.getDriver(db, targetId);
      if (!existing) notFound('Không tìm thấy tài xế.');
      const merged = {
        ...input,
        sortOrder: body['sortOrder'] === undefined ? (existing as CalendarDriver).sortOrder : input.sortOrder,
        active: body['active'] === undefined ? (existing as CalendarDriver).active : input.active,
      };
      return (await store.updateDriver(db, targetId, merged)) as CalendarDriver;
    });
  }

  async deleteDriver(principal: TenantUserPrincipal, id: string): Promise<void> {
    this.settings(principal);
    const driverId = uuid(id, 'Tài xế');
    await this.databases.transaction(principal.tenantId, async (db) => {
      if (!(await store.getDriver(db, driverId))) notFound('Không tìm thấy tài xế.');
      if ((await store.driverUsage(db, driverId)) > 0) await store.deactivateDriver(db, driverId);
      else await store.deleteDriver(db, driverId);
    });
  }

  /* ----------------------- lịch sử điều chỉnh chuyến ----------------------- */

  /** Ghi một dòng lịch sử (khi đã có bảng, migration core 0054; chưa có thì bỏ qua êm). Gọi trong giao dịch của thao tác. */
  private async trace(
    db: store.FleetDb,
    principal: TenantUserPrincipal,
    dispatchId: string,
    action: 'CREATED' | 'APPROVED' | 'UPDATED' | 'CANCELLED' | 'RESTORED',
    detail: { readonly requestId?: string | null; readonly reason?: string | null; readonly changes?: readonly unknown[] } = {},
  ): Promise<void> {
    if (!(await store.historyAvailable(db))) return;
    await store.insertHistory(db, {
      dispatchId,
      requestId: detail.requestId ?? null,
      action,
      actorUserId: principal.userId,
      actorName: principal.displayName,
      reason: detail.reason ?? null,
      changes: detail.changes ?? [],
    });
  }

  /**
   * Lý do điều chỉnh gửi lên (3 đến 500 ký tự). BẮT BUỘC khi chuyến đã duyệt từ một đăng ký xe và đã có bảng lịch sử; chuyến xếp trực tiếp thì tuỳ chọn.
   * Trả lý do (hoặc null) và đăng ký gốc của chuyến để ghi cùng dòng lịch sử.
   */
  private async adjustReason(db: store.FleetDb, dispatchId: string, value: unknown): Promise<{ readonly reason: string | null; readonly requestId: string | null }> {
    const reason = text(value, 'Lý do điều chỉnh', { max: MAX_REASON });
    const available = await store.historyAvailable(db);
    const requestId = available ? await store.requestOfDispatch(db, dispatchId) : null;
    if (reason !== null && reason.length < MIN_REASON) fail(`Lý do điều chỉnh tối thiểu ${MIN_REASON} ký tự.`);
    if (requestId && reason === null) fail(`Nhập lý do điều chỉnh (${MIN_REASON} đến ${MAX_REASON} ký tự): chuyến này đã được duyệt từ đăng ký xe.`);
    return { reason, requestId };
  }

  /**
   * Lịch sử của một chuyến, mới nhất trên cùng. Mức đầy đủ (người làm, lý do): người duyệt, người điều chỉnh, người cấu hình và người dùng xe của chuyến.
   * Mức cơ bản (chỉ đổi gì, lúc nào, không người làm và lý do): tài xế của chuyến. Người khác 403.
   */
  async dispatchHistory(principal: TenantUserPrincipal, id: string): Promise<CalendarDispatchHistory> {
    this.reader(principal);
    const dispatchId = uuid(id, 'Lịch điều xe');
    const db = await this.databases.pool(principal.tenantId);
    const dispatch = await store.getDispatch(db, dispatchId);
    if (!dispatch) notFound('Không tìm thấy lịch điều xe.');
    const self = principal.userId.toLowerCase();
    const access = await this.access(principal);
    const full = access.adjust || access.approve || held(principal, 'core.calendar.settings') || (dispatch as CalendarDispatch).requesterUserId?.toLowerCase() === self;
    let level: CalendarDispatchHistory['level'] = 'full';
    if (!full) {
      const driver = (dispatch as CalendarDispatch).driverId ? await store.getDriver(db, (dispatch as CalendarDispatch).driverId as string) : null;
      if (!driver || driver.userId?.toLowerCase() !== self) forbidden('Bạn không có quyền xem lịch sử chuyến này.');
      level = 'basic';
    }
    if (!(await store.historyAvailable(db))) return { available: false, level, requestId: null, entries: [] };
    const [rows, requestId] = await Promise.all([store.listHistoryRows(db, dispatchId), store.requestOfDispatch(db, dispatchId)]);
    return { available: true, level, requestId, entries: rows.map((row) => toHistoryEntry(row, level)) };
  }

  /* ---------------------------- lịch điều xe ---------------------------- */

  async dispatches(principal: TenantUserPrincipal, query: { from?: unknown; to?: unknown; vehicleIds?: unknown }): Promise<CalendarDispatchesResponse> {
    this.reader(principal);
    const window = range(query.from, query.to, MAX_QUERY_DAYS);
    const vehicleIds = uuidList(csv(query.vehicleIds), 'Xe', 200);
    const db = await this.databases.pool(principal.tenantId);
    return { dispatches: await store.listDispatches(db, window.from, window.to, vehicleIds.length > 0 ? vehicleIds : null) };
  }

  async createDispatch(principal: TenantUserPrincipal, request: SaveCalendarDispatchRequest): Promise<CalendarDispatch> {
    await this.dispatcher(principal);
    const input = this.parseDispatch(request);
    return this.databases.transaction(principal.tenantId, async (db) => {
      await this.check(db, input, null);
      const id = await store.insertDispatch(db, input, principal.userId);
      const created = (await store.getDispatch(db, id)) as CalendarDispatch;
      await this.trace(db, principal, created.id, 'CREATED');
      await this.announce(db, principal, [created]);
      await this.tell(db, principal, [created], noticesForCreate(await this.snapshot(db, created)));
      return created;
    });
  }

  /** Báo cho người giữ quyền điều xe (trừ người vừa xếp lịch) biết có lịch điều xe mới; ghi outbox cùng giao dịch. */
  private async announce(db: Parameters<typeof store.getDispatch>[0], principal: TenantUserPrincipal, created: readonly CalendarDispatch[]): Promise<void> {
    const first = created[0];
    if (!first) return;
    const last = created[created.length - 1] as CalendarDispatch;
    // Báo những người điều chỉnh đã chọn; chưa chọn ai thì báo quản trị tenant.
    const adjusters = (await requestStore.readSettings(db).catch(() => null))?.adjusterUserIds ?? [];
    await writeFleetDispatchEvent(db, principal.tenantId, {
      eventId: first.id,
      dispatchIds: created.map((dispatch) => dispatch.id),
      vehicleName: first.vehicleName,
      plateNo: first.plateNo,
      driverName: first.driverName,
      startAt: first.startAt,
      endAt: last.endAt,
      periodCount: created.length,
      destination: first.destination,
      purpose: first.purpose,
      actorUserId: principal.userId,
      actorName: principal.displayName,
      recipientUserIds: adjusters,
      recipientPermissions: adjusters.length > 0 ? [] : FLEET_ADMIN_NOTICE_PERMISSIONS,
      deepLink: fleetDispatchLink(first.id, first.startAt),
    });
  }

  /** Lịch điều xe kèm tài khoản của tài xế (tài xế chỉ có tên, không có tài khoản, thì không có người để báo). */
  private async snapshot(db: store.FleetDb, dispatch: CalendarDispatch): Promise<TripSnapshot> {
    const driver = dispatch.driverId ? await store.getDriver(db, dispatch.driverId) : null;
    return { dispatch, driverUserId: driver?.userId ?? null };
  }

  /**
   * Báo tài xế và người đặt xe về chuyến (được điều, đổi, thôi phụ trách, huỷ): một dòng outbox cho mỗi nhóm cùng loại, ghi trong
   * CÙNG giao dịch với việc xếp lịch. `created` là các khoảng thời gian của lượt (một khoảng khi sửa hoặc huỷ). Người thao tác không
   * được báo; không có người nhận thì không ghi gì.
   */
  private async tell(db: store.FleetDb, principal: TenantUserPrincipal, created: readonly CalendarDispatch[], notices: readonly TripNotice[]): Promise<void> {
    const first = created[0];
    if (!first || notices.length === 0) return;
    const last = created[created.length - 1] as CalendarDispatch;
    const payloads = tripPayloads(notices, { first, last, periodCount: created.length }, { userId: principal.userId, name: principal.displayName });
    for (const payload of payloads) await writeFleetTripEvent(db, principal.tenantId, payload);
  }

  /**
   * Tạo chuyến khi DUYỆT một đăng ký xe, trong giao dịch của người gọi: kiểm xe và tài xế (trùng giờ, đủ chỗ), ghi chuyến, báo người giữ quyền điều xe
   * và báo TÀI XẾ. Người đăng ký (là `requesterUserId` của chuyến) không nhận thông báo "được điều xe" vì đã nhận thông báo "đăng ký đã được duyệt".
   */
  async dispatchApproved(db: store.FleetDb, principal: TenantUserPrincipal, input: store.DispatchInput, requestId: string): Promise<CalendarDispatch> {
    await this.check(db, input, null);
    const id = await store.insertDispatch(db, input, principal.userId);
    const created = (await store.getDispatch(db, id)) as CalendarDispatch;
    await this.trace(db, principal, id, 'APPROVED', { requestId });
    await this.announce(db, principal, [created]);
    await this.tell(db, principal, [created], noticesForCreate(await this.snapshot(db, created)).filter((notice) => notice.audience === 'driver'));
    return created;
  }

  /** Điều xe cho nhiều khoảng thời gian (mỗi khoảng một lịch). Tất cả hoặc không: khoảng nào trùng giờ thì cả lượt bị từ chối. */
  async createDispatches(principal: TenantUserPrincipal, request: SaveCalendarDispatchBatchRequest): Promise<CalendarDispatchesResponse> {
    await this.dispatcher(principal);
    const body = (request ?? {}) as unknown as Record<string, unknown>;
    const periods = body['periods'];
    if (!Array.isArray(periods) || periods.length === 0) fail('Chọn ít nhất một khoảng thời gian.');
    if ((periods as unknown[]).length > MAX_PERIODS) fail(`Một lần điều xe tối đa ${MAX_PERIODS} khoảng thời gian.`);
    const inputs = (periods as unknown[]).map((period, index) => {
      const entry = (period ?? {}) as Record<string, unknown>;
      try {
        return this.parseDispatch({ ...body, startAt: entry['startAt'], endAt: entry['endAt'] } as unknown as SaveCalendarDispatchRequest);
      } catch (error) {
        const message = error instanceof Error ? error.message : 'không hợp lệ';
        throw new BadRequestException({ statusCode: 400, code: 'VALIDATION', message: `Khoảng thời gian ${index + 1}: ${message}` });
      }
    });
    return this.databases.transaction(principal.tenantId, async (db) => {
      const created: CalendarDispatch[] = [];
      // Kiểm rồi ghi lần lượt: khoảng sau thấy khoảng trước nên hai khoảng chồng nhau cũng bị chặn.
      for (const [index, input] of inputs.entries()) {
        try {
          await this.check(db, input, null);
        } catch (error) {
          if (error instanceof ConflictException) {
            const response = error.getResponse() as Record<string, unknown>;
            throw new ConflictException({ ...response, message: `Khoảng thời gian ${index + 1}: ${String(response['message'] ?? 'trùng lịch')}` });
          }
          throw error;
        }
        const id = await store.insertDispatch(db, input, principal.userId);
        created.push((await store.getDispatch(db, id)) as CalendarDispatch);
        await this.trace(db, principal, id, 'CREATED');
      }
      await this.announce(db, principal, created);
      // Cả lượt chung một thông báo cho tài xế và người đặt (mọi khoảng thời gian cùng xe, tài xế, người đặt).
      const first = created[0];
      if (first) await this.tell(db, principal, created, noticesForCreate(await this.snapshot(db, first)));
      return { dispatches: created };
    });
  }

  async updateDispatch(principal: TenantUserPrincipal, id: string, request: SaveCalendarDispatchRequest): Promise<CalendarDispatch> {
    await this.dispatcher(principal);
    const dispatchId = uuid(id, 'Lịch điều xe');
    const input = this.parseDispatch(request);
    return this.databases.transaction(principal.tenantId, async (db) => {
      const existing = await store.getDispatch(db, dispatchId);
      if (!existing || existing.status !== 'ACTIVE') notFound('Không tìm thấy lịch điều xe.');
      await this.check(db, input, dispatchId);
      const before = await this.snapshot(db, existing);
      await store.updateDispatch(db, dispatchId, input);
      const after = (await store.getDispatch(db, dispatchId)) as CalendarDispatch;
      const changes = dispatchHistoryChanges(existing, after);
      if (changes.length > 0) {
        const why = await this.adjustReason(db, dispatchId, (request as unknown as Record<string, unknown> | undefined)?.['reason']);
        await this.trace(db, principal, dispatchId, 'UPDATED', { requestId: why.requestId, reason: why.reason, changes });
      }
      await this.tell(db, principal, [after], noticesForUpdate(before, await this.snapshot(db, after)));
      return after;
    });
  }

  /** Huỷ lịch điều xe (giữ lại để tra cứu, không còn chiếm xe và tài xế). */
  async cancelDispatch(principal: TenantUserPrincipal, id: string, request?: CalendarDispatchReasonRequest): Promise<void> {
    await this.dispatcher(principal);
    const dispatchId = uuid(id, 'Lịch điều xe');
    await this.databases.transaction(principal.tenantId, async (db) => {
      const existing = await store.getDispatch(db, dispatchId);
      if (!existing || existing.status !== 'ACTIVE') notFound('Không tìm thấy lịch điều xe.');
      const why = await this.adjustReason(db, dispatchId, request?.reason);
      const notices = noticesForCancel(await this.snapshot(db, existing as CalendarDispatch));
      await store.cancelDispatch(db, dispatchId);
      await this.trace(db, principal, dispatchId, 'CANCELLED', { requestId: why.requestId, reason: why.reason });
      await this.tell(db, principal, [existing as CalendarDispatch], notices);
    });
  }

  /** Khôi phục chuyến đã huỷ: kiểm lại xe và tài xế còn rảnh như khi xếp mới, báo tài xế và người dùng xe như được điều lại. */
  async restoreDispatch(principal: TenantUserPrincipal, id: string, request?: CalendarDispatchReasonRequest): Promise<CalendarDispatch> {
    await this.dispatcher(principal);
    const dispatchId = uuid(id, 'Lịch điều xe');
    return this.databases.transaction(principal.tenantId, async (db) => {
      const existing = await store.getDispatch(db, dispatchId);
      if (!existing || existing.status !== 'CANCELLED') notFound('Không tìm thấy chuyến đã huỷ.');
      const chuyen = existing as CalendarDispatch;
      const why = await this.adjustReason(db, dispatchId, request?.reason);
      await this.check(
        db,
        {
          vehicleId: chuyen.vehicleId,
          driverId: chuyen.driverId,
          startAt: new Date(chuyen.startAt),
          endAt: new Date(chuyen.endAt),
          destination: chuyen.destination,
          purpose: chuyen.purpose,
          passengers: chuyen.passengers,
          requesterUserId: chuyen.requesterUserId,
          projects: chuyen.projects,
          note: chuyen.note,
        },
        dispatchId,
      );
      await store.restoreDispatch(db, dispatchId);
      const restored = (await store.getDispatch(db, dispatchId)) as CalendarDispatch;
      await this.trace(db, principal, dispatchId, 'RESTORED', { requestId: why.requestId, reason: why.reason });
      await this.tell(db, principal, [restored], noticesForCreate(await this.snapshot(db, restored)));
      return restored;
    });
  }

  private parseProjects(value: unknown): CalendarDispatchProject[] {
    return parseDispatchProjects(value);
  }

  private parseDispatch(request: SaveCalendarDispatchRequest): store.DispatchInput {
    const body = (request ?? {}) as unknown as Record<string, unknown>;
    const startAt = instant(body['startAt'], 'Giờ đi');
    const endAt = instant(body['endAt'], 'Giờ về');
    if (endAt.getTime() <= startAt.getTime()) fail('Giờ về phải sau giờ đi.');
    if (endAt.getTime() - startAt.getTime() > MAX_DISPATCH_DAYS * 24 * 60 * 60 * 1000) fail(`Một lịch điều xe dài tối đa ${MAX_DISPATCH_DAYS} ngày.`);
    const driverId = body['driverId'] === undefined || body['driverId'] === null || body['driverId'] === '' ? null : uuid(body['driverId'], 'Tài xế');
    const requesterUserId = body['requesterUserId'] === undefined || body['requesterUserId'] === null || body['requesterUserId'] === '' ? null : uuid(body['requesterUserId'], 'Người dùng xe');
    return {
      vehicleId: uuid(body['vehicleId'], 'Xe'),
      driverId,
      startAt,
      endAt,
      destination: text(body['destination'], 'Nơi đến', { max: 255 }),
      purpose: text(body['purpose'], 'Mục đích', { max: 2000 }),
      passengers: optionalInteger(body['passengers'], 'Số người đi', 0, 200),
      requesterUserId,
      projects: this.parseProjects(body['projects']),
      note: text(body['note'], 'Ghi chú', { max: 2000 }),
    };
  }

  /** Xe và tài xế phải còn dùng, đủ chỗ, và không trùng giờ. Khoá dòng trước khi dò để hai người điều cùng lúc không xếp trùng. */
  private async check(db: store.FleetDb, input: store.DispatchInput, exclude: string | null): Promise<void> {
    const vehicle = await store.getVehicle(db, input.vehicleId);
    if (!vehicle || !vehicle.active) fail('Xe không tồn tại hoặc đã ngừng sử dụng.');
    if (input.passengers !== null && input.passengers > (vehicle as CalendarVehicle).seats) {
      fail(`Xe ${(vehicle as CalendarVehicle).plateNo} chỉ có ${(vehicle as CalendarVehicle).seats} chỗ.`);
    }
    if (input.driverId) {
      const driver = await store.getDriver(db, input.driverId);
      if (!driver || !driver.active) fail('Tài xế không tồn tại hoặc đã ngừng làm việc.');
    }
    // Khoá theo thứ tự cố định (xe trước, tài xế sau) để tránh khoá chéo.
    await store.lockVehicle(db, input.vehicleId);
    if (input.driverId) await store.lockDriver(db, input.driverId);
    const vehicleBusy = await store.overlapping(db, { vehicleId: input.vehicleId }, input.startAt, input.endAt, exclude);
    if (vehicleBusy.length > 0) {
      const body: CalendarFleetConflict & { statusCode: 409 } = {
        statusCode: 409,
        code: 'FLEET_CONFLICT',
        resource: 'vehicle',
        message: `Xe ${(vehicle as CalendarVehicle).plateNo} đã có lịch điều trùng giờ.`,
        conflicts: vehicleBusy,
      };
      throw new ConflictException(body);
    }
    if (input.driverId) {
      const driverBusy = await store.overlapping(db, { driverId: input.driverId }, input.startAt, input.endAt, exclude);
      if (driverBusy.length > 0) {
        const driver = (await store.getDriver(db, input.driverId)) as CalendarDriver;
        const body: CalendarFleetConflict & { statusCode: 409 } = {
          statusCode: 409,
          code: 'FLEET_CONFLICT',
          resource: 'driver',
          message: `Tài xế ${driver.name} đã có lịch điều trùng giờ.`,
          conflicts: driverBusy,
        };
        throw new ConflictException(body);
      }
    }
  }
}
