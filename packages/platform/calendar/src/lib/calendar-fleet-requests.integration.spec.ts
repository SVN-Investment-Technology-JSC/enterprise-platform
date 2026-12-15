import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { CalendarFleetRequest, SaveCalendarFleetRequest } from '@enterprise-platform/contracts-calendar';
import type { TenantUserPrincipal } from '@enterprise-platform/contracts-identity';
import { TENANT_CORE_MIGRATIONS } from '@enterprise-platform/platform-entitlement/migrations';
import { Pool, type PoolClient } from 'pg';
import { CalendarFleetRequestService } from './calendar-fleet-requests.service.js';
import { CalendarFleetService } from './calendar-fleet.service.js';
import { CalendarService, type CalendarDatabases } from './calendar.service.js';
import type { HrmCalendarFeedClient } from './hrm-calendar-feed.js';

const integration = process.env.CORE_CALENDAR_TEST_ADMIN_URL ? describe : describe.skip;
const TENANT = '22222222-2222-4222-8222-222222222222';

class TestDatabases {
  constructor(private readonly testPool: Pool) {}
  async pool() {
    return this.testPool;
  }
  async transaction<T>(_tenantId: string, work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.testPool.connect();
    try {
      await client.query('BEGIN');
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
}

/** Giờ địa phương (UTC+7) -> ISO UTC. */
function local(date: string, time = '09:00'): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const [hh, mm] = time.split(':').map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1, d, hh - 7, mm)).toISOString();
}

integration('Đăng ký xe và duyệt (PostgreSQL)', () => {
  const databaseName = `core_fleet_req_test_${randomUUID().replace(/-/g, '')}`;
  let admin: Pool;
  let pool: Pool;
  let fleet: CalendarFleetService;
  let requests: CalendarFleetRequestService;
  let calendar: CalendarService;
  const ids = {
    staff: randomUUID(),
    staff2: randomUUID(),
    approver: randomUUID(),
    dispatcher: randomUUID(),
    manager: randomUUID(),
    boss: randomUUID(),
    driverUser: randomUUID(),
    reader: randomUUID(),
  };

  const principal = (key: keyof typeof ids, permissions: string[]): TenantUserPrincipal => ({
    kind: 'tenant-user',
    userId: ids[key],
    sessionId: randomUUID(),
    email: `${key}@test.local`,
    displayName: key,
    roles: [],
    permissions,
    tenantId: TENANT,
    tenantSlug: 'test',
    membershipId: ids[key],
  });
  const staff = principal('staff', ['core.calendar.fleet.request']);
  const staff2 = principal('staff2', ['core.calendar.fleet.request']);
  const approver = principal('approver', ['core.calendar.fleet.approve']);
  const dispatcher = principal('dispatcher', ['core.calendar.fleet.dispatch']);
  const manager = principal('manager', ['core.calendar.settings']);
  const reader = principal('reader', ['core.calendar.read']);

  const rejects = async (promise: Promise<unknown>, status: number, message?: RegExp) => {
    const error = await promise.then(
      () => null,
      (e: { getStatus?: () => number; message?: string }) => e,
    );
    expect(error).not.toBeNull();
    expect(error?.getStatus?.()).toBe(status);
    if (message) expect(error?.message).toMatch(message);
    return error as unknown as { getResponse(): Record<string, unknown> };
  };

  beforeAll(async () => {
    const url = new URL(process.env.CORE_CALENDAR_TEST_ADMIN_URL as string);
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Only local disposable PostgreSQL is allowed');
    admin = new Pool({ connectionString: url.toString(), max: 1 });
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    url.pathname = `/${databaseName}`;
    pool = new Pool({ connectionString: url.toString(), max: 6 });
    const root = resolve(process.cwd(), '../../../migrations');
    await pool.query(await readFile(resolve(root, 'tenant/0001-integration.sql'), 'utf8'));
    for (const migration of TENANT_CORE_MIGRATIONS) await pool.query(await readFile(resolve(root, migration.path), 'utf8'));
    // Chạy lại migration đăng ký xe không được lỗi, và không làm mất cấu hình đã có.
    await pool.query(`UPDATE core_schema.calendar_fleet_settings SET requests_enabled = false WHERE id = 1`);
    await pool.query(await readFile(resolve(root, 'tenant/core/0053-calendar-fleet-requests.sql'), 'utf8'));
    expect((await pool.query('SELECT requests_enabled FROM core_schema.calendar_fleet_settings')).rows).toEqual([{ requests_enabled: false }]);
    await pool.query(`UPDATE core_schema.calendar_fleet_settings SET requests_enabled = true WHERE id = 1`);
    for (const [key, id] of Object.entries(ids)) {
      await pool.query(
        `INSERT INTO core_schema.users (id, username, full_name, email, password_hash, status, is_active) VALUES ($1, $2, $3, $2, 'x', 'active', true)`,
        [id, `${key}@test.local`, key === 'driverUser' ? 'Nguyễn Văn Tài' : key],
      );
    }
    const databases = new TestDatabases(pool) as unknown as CalendarDatabases;
    fleet = new CalendarFleetService(databases);
    requests = new CalendarFleetRequestService(databases, fleet);
    const emptyHrm: HrmCalendarFeedClient = { read: async () => ({ leaves: [], trips: [], birthdays: [], holidays: [] }), readPending: async () => ({ leaves: [], trips: [] }) };
    calendar = new CalendarService(databases, emptyHrm);
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      await admin.end();
    }
  });

  beforeEach(async () => {
    await pool.query('DELETE FROM core_schema.calendar_fleet_requests');
    await pool.query('DELETE FROM core_schema.calendar_dispatches');
    await pool.query('DELETE FROM core_schema.calendar_drivers');
    await pool.query('DELETE FROM core_schema.calendar_vehicles');
    await pool.query(`DELETE FROM integration_schema.outbox_events WHERE event_type LIKE 'core.calendar-fleet.%'`);
    await pool.query(`UPDATE core_schema.calendar_fleet_settings SET requests_enabled = true, approver_user_ids = '[]', notify_user_ids = '[]', boss_user_ids = '[]'`);
  });

  const addVehicle = (plateNo = '51A-123.45', seats = 7) => fleet.saveVehicle(manager, { plateNo, name: `Xe ${plateNo}`, seats });
  const addDriver = () => fleet.saveDriver(manager, { userId: ids.driverUser });
  const form = (day = '2026-12-21', from = '08:00', to = '17:00', extra: Partial<SaveCalendarFleetRequest> = {}): SaveCalendarFleetRequest => ({
    startAt: local(day, from),
    endAt: local(day, to),
    origin: 'Văn phòng',
    destination: 'Nhà máy Tây Ninh',
    purpose: 'Khảo sát hiện trường',
    ...extra,
  });
  const events = async (type = 'core.calendar-fleet.request-notified') =>
    (await pool.query(`SELECT payload FROM integration_schema.outbox_events WHERE event_type = $1 ORDER BY occurred_at, id`, [type])).rows.map((row) => row.payload.payload as Record<string, unknown>);

  describe('đăng ký', () => {
    it('người có quyền đăng ký tạo được; trường bắt buộc, mức ưu tiên, giờ hợp lệ; người không có quyền thì 403', async () => {
      const vehicle = await addVehicle();
      const made = await requests.create(staff, form('2026-12-21', '08:00', '17:00', { priority: 'HIGH', passengers: 3, preferredVehicleId: vehicle.id, note: 'Mang theo máy đo' }));
      expect(made).toMatchObject({ status: 'PENDING', requesterUserId: ids.staff, priority: 'HIGH', passengers: 3, preferredVehicleName: '51A-123.45', origin: 'Văn phòng', dispatch: null });
      await rejects(requests.create(reader, form()), 403, /đăng ký xe/);
      await rejects(requests.create(principal('staff', []), form()), 403);
      await rejects(requests.create(staff, { ...form(), destination: '' }), 400, /Điểm đến/);
      await rejects(requests.create(staff, { ...form(), purpose: '' }), 400, /Mục đích/);
      await rejects(requests.create(staff, { ...form(), priority: 'GẤP' as never }), 400, /ưu tiên/);
      await rejects(requests.create(staff, { ...form(), endAt: local('2026-12-21', '07:00') }), 400, /Giờ về/);
      await rejects(requests.create(staff, { ...form(), preferredVehicleId: randomUUID() }), 400, /Xe mong muốn/);
      await rejects(requests.create(staff, { ...form(), notifyUserIds: [randomUUID()] }), 400, /không tồn tại/);
    });

    it('quyền duyệt, điều xe, cấu hình đều gồm đăng ký xe; quyền chỉ xem Lịch biểu thì không', async () => {
      for (const who of [approver, dispatcher, manager]) await expect(requests.create(who, form())).resolves.toMatchObject({ status: 'PENDING' });
      await rejects(requests.create(reader, form()), 403);
    });

    it('đăng ký chưa duyệt KHÔNG phải chuyến: không lên lịch, không chiếm xe, không đếm', async () => {
      const vehicle = await addVehicle();
      await requests.create(staff, form('2026-12-21', '08:00', '17:00', { preferredVehicleId: vehicle.id }));
      expect((await fleet.dispatches(reader, { from: local('2026-12-01'), to: local('2026-12-31') })).dispatches).toHaveLength(0);
      // Xe vẫn xếp được đúng giờ đó (đăng ký chưa duyệt không chặn).
      await expect(fleet.createDispatch(dispatcher, { vehicleId: vehicle.id, startAt: local('2026-12-21', '09:00'), endAt: local('2026-12-21', '11:00') })).resolves.toBeDefined();
      expect(Number((await pool.query('SELECT count(*)::int AS n FROM core_schema.calendar_dispatches')).rows[0].n)).toBe(1);
    });

    it('người đăng ký chỉ thấy đăng ký của mình; người duyệt thấy tất cả; người ngoài không mở được đăng ký của người khác', async () => {
      const mine = await requests.create(staff, form('2026-12-21'));
      const other = await requests.create(staff2, form('2026-12-22'));
      expect((await requests.list(staff, { view: 'mine' })).requests.map((r) => r.id)).toEqual([mine.id]);
      expect((await requests.list(staff2, { view: 'mine' })).requests.map((r) => r.id)).toEqual([other.id]);
      await rejects(requests.list(staff, { view: 'queue' }), 403);
      await rejects(requests.list(staff, { view: 'all' }), 403);
      await expect(requests.get(staff, mine.id)).resolves.toMatchObject({ id: mine.id });
      await rejects(requests.get(staff, other.id), 404);
      await rejects(requests.get(reader, mine.id), 404);
      expect((await requests.list(approver, { view: 'queue' })).requests).toHaveLength(2);
      await expect(requests.get(approver, other.id)).resolves.toMatchObject({ id: other.id });
      await rejects(requests.list(reader, { view: 'mine' }), 403);
    });

    it('sửa khi còn chờ; người khác không sửa được; huỷ rút đăng ký và báo người duyệt', async () => {
      const made = await requests.create(staff, form('2026-12-21'));
      await rejects(requests.update(staff2, made.id, form('2026-12-22')), 404);
      await rejects(requests.update(approver, made.id, form('2026-12-22')), 404);
      const edited = await requests.update(staff, made.id, form('2026-12-22', '09:00', '12:00', { destination: 'Đồng Nai' }));
      expect(edited).toMatchObject({ status: 'PENDING', destination: 'Đồng Nai' });
      await rejects(requests.cancel(staff2, made.id), 404);
      const cancelled = await requests.cancel(staff, made.id);
      expect(cancelled.status).toBe('CANCELLED');
      await rejects(requests.update(staff, made.id, form()), 409, /đã được xử lý/);
      await rejects(requests.cancel(staff, made.id), 409);
      expect((await events()).map((p) => p['kind'])).toEqual(['submitted', 'submitted', 'withdrawn']);
      await rejects(requests.approve(approver, made.id, { vehicleId: randomUUID() }), 409, /đã được xử lý/);
    });
  });

  describe('cấu hình luồng duyệt', () => {
    it('chỉ người có quyền cấu hình đọc và đổi; kiểm người được chọn; cảnh báo người duyệt chưa có quyền', async () => {
      await rejects(requests.settings(approver), 403);
      await rejects(requests.updateSettings(dispatcher, { enabled: false }), 403);
      const saved = await requests.updateSettings(manager, { approverUserIds: [ids.approver, ids.staff], notifyUserIds: [ids.boss], bossUserIds: [ids.boss] });
      expect(saved).toMatchObject({ available: true, enabled: true });
      expect(saved.approvers.map((p) => p.userId).sort()).toEqual([ids.approver, ids.staff].sort());
      expect(saved.bossUsers.map((p) => p.userId)).toEqual([ids.boss]);
      await rejects(requests.updateSettings(manager, { approverUserIds: [randomUUID()] }), 400, /không tồn tại/);
      // Người duyệt được chỉ định nhưng chưa được cấp quyền duyệt: báo ra để quản trị cấp quyền.
      await pool.query(`UPDATE core_schema.calendar_fleet_settings SET approver_user_ids = $1::jsonb`, [JSON.stringify([ids.staff])]);
      expect((await requests.settings(manager)).approversWithoutPermission).toEqual([ids.staff]);
    });

    it('tắt luồng: không nhận đăng ký mới (409) nhưng điều xe trực tiếp và duyệt đăng ký đang chờ vẫn dùng được', async () => {
      const vehicle = await addVehicle();
      const pending = await requests.create(staff, form());
      await requests.updateSettings(manager, { enabled: false });
      await rejects(requests.create(staff, form('2026-12-22')), 409, /đang tắt/);
      await rejects(requests.update(staff, pending.id, form('2026-12-23')), 409, /đang tắt/);
      const scope = await calendar.scope(staff);
      expect(scope).toMatchObject({ canRequestFleet: true, fleetRequestsEnabled: false, fleetRequestsAvailable: true });
      await expect(fleet.createDispatch(dispatcher, { vehicleId: vehicle.id, startAt: local('2026-12-24'), endAt: local('2026-12-24', '12:00') })).resolves.toBeDefined();
      await expect(requests.approve(approver, pending.id, { vehicleId: vehicle.id })).resolves.toMatchObject({ status: 'APPROVED' });
    });

    it('scope cho biết quyền đăng ký, duyệt và luồng đang bật', async () => {
      expect(await calendar.scope(staff)).toMatchObject({ canRequestFleet: true, canApproveFleet: false, canDispatch: false, fleetRequestsEnabled: true });
      expect(await calendar.scope(approver)).toMatchObject({ canRequestFleet: true, canApproveFleet: true, canDispatch: false });
      expect(await calendar.scope(dispatcher)).toMatchObject({ canRequestFleet: true, canApproveFleet: true, canDispatch: true });
      expect(await calendar.scope(manager)).toMatchObject({ canRequestFleet: true, canApproveFleet: true, canDispatch: true, canManage: true });
      expect(await calendar.scope(reader)).toMatchObject({ canRequestFleet: false, canApproveFleet: false });
    });
  });

  describe('duyệt', () => {
    it('duyệt: tạo chuyến lên lịch gắn vào đăng ký, báo tài xế và người đăng ký; người đăng ký không bị báo hai lần', async () => {
      const vehicle = await addVehicle();
      const driver = await addDriver();
      const made = await requests.create(staff, form('2026-12-21', '08:00', '17:00', { passengers: 4, projects: [{ id: randomUUID(), code: 'DA01', name: 'Dự án 1' }] }));
      await rejects(requests.approve(staff, made.id, { vehicleId: vehicle.id }), 403);
      await rejects(requests.approve(reader, made.id, { vehicleId: vehicle.id }), 403);
      const approved = await requests.approve(approver, made.id, { vehicleId: vehicle.id, driverId: driver.id });
      expect(approved).toMatchObject({ status: 'APPROVED', decisionByUserId: ids.approver });
      expect(approved.dispatch).toMatchObject({ plateNo: '51A-123.45', driverName: 'Nguyễn Văn Tài', status: 'ACTIVE' });
      const onCalendar = (await fleet.dispatches(reader, { from: local('2026-12-01'), to: local('2026-12-31') })).dispatches;
      expect(onCalendar).toHaveLength(1);
      expect(onCalendar[0]).toMatchObject({ id: approved.dispatch?.id, requesterUserId: ids.staff, destination: 'Nhà máy Tây Ninh', purpose: 'Khảo sát hiện trường', passengers: 4, note: 'Điểm đi: Văn phòng' });
      expect(onCalendar[0]?.projects[0]).toMatchObject({ code: 'DA01' });
      const trips = await events('core.calendar-fleet.trip-notified');
      expect(trips.map((p) => [p['audience'], p['kind']])).toEqual([['driver', 'assigned']]);
      expect(trips[0]?.['recipientUserIds']).toEqual([ids.driverUser]);
      const notices = await events();
      expect(notices.map((p) => [p['audience'], p['kind']])).toEqual([['approver', 'submitted'], ['requester', 'approved']]);
      expect(notices[1]).toMatchObject({ recipientUserIds: [ids.staff], plateNo: '51A-123.45', driverName: 'Nguyễn Văn Tài', deepLink: `/calendar?fleetRequest=${made.id}` });
      await rejects(requests.approve(approver, made.id, { vehicleId: vehicle.id }), 409, /đã được xử lý/);
    });

    it('xe hoặc tài xế bận: 409 FLEET_CONFLICT, đăng ký vẫn chờ duyệt, không tạo chuyến, không báo', async () => {
      const vehicle = await addVehicle();
      await fleet.createDispatch(dispatcher, { vehicleId: vehicle.id, startAt: local('2026-12-21', '10:00'), endAt: local('2026-12-21', '12:00') });
      const made = await requests.create(staff, form('2026-12-21', '08:00', '17:00'));
      const error = await rejects(requests.approve(approver, made.id, { vehicleId: vehicle.id }), 409, /đã có lịch điều trùng giờ/);
      expect(error.getResponse()).toMatchObject({ code: 'FLEET_CONFLICT', resource: 'vehicle' });
      expect(await requests.get(approver, made.id)).toMatchObject({ status: 'PENDING', dispatch: null });
      expect(Number((await pool.query('SELECT count(*)::int AS n FROM core_schema.calendar_dispatches')).rows[0].n)).toBe(1);
      expect((await events()).map((p) => p['kind'])).toEqual(['submitted']);
      // Chọn xe khác hoặc chỉnh giờ khi duyệt thì được.
      const second = await addVehicle('51B-000.01');
      await expect(requests.approve(approver, made.id, { vehicleId: second.id })).resolves.toMatchObject({ status: 'APPROVED' });
      const third = await requests.create(staff2, form('2026-12-21', '08:00', '17:00'));
      await expect(requests.approve(approver, third.id, { vehicleId: vehicle.id, startAt: local('2026-12-21', '13:00'), endAt: local('2026-12-21', '17:00') })).resolves.toMatchObject({ status: 'APPROVED' });
    });

    it('trùng: danh sách chờ duyệt hiện đăng ký cạnh tranh (kèm ưu tiên, dự án, cùng xe) và chuyến đã xếp giao giờ; xếp theo ưu tiên', async () => {
      const vehicle = await addVehicle();
      await fleet.createDispatch(dispatcher, { vehicleId: vehicle.id, startAt: local('2026-12-21', '14:00'), endAt: local('2026-12-21', '16:00'), destination: 'Biên Hoà' });
      const low = await requests.create(staff, form('2026-12-21', '08:00', '12:00', { priority: 'LOW', preferredVehicleId: vehicle.id }));
      const urgent = await requests.create(staff2, form('2026-12-21', '10:00', '15:00', { priority: 'URGENT', preferredVehicleId: vehicle.id, projects: [{ id: randomUUID(), code: 'DA09', name: 'Dự án 9' }] }));
      const other = await requests.create(staff2, form('2026-12-23', '08:00', '09:00'));
      const queue = (await requests.list(approver, { view: 'queue' })).requests;
      expect(queue.map((r) => r.id)).toEqual([urgent.id, other.id, low.id]);
      const lowRow = queue.find((r) => r.id === low.id) as CalendarFleetRequest;
      expect(lowRow.rivals).toEqual([expect.objectContaining({ requestId: urgent.id, priority: 'URGENT', sameVehicle: true, projects: ['DA09'], requesterName: 'staff2' })]);
      expect(lowRow.busy).toEqual([]);
      const urgentRow = queue.find((r) => r.id === urgent.id) as CalendarFleetRequest;
      expect(urgentRow.rivals?.map((r) => r.requestId)).toEqual([low.id]);
      expect(urgentRow.busy).toEqual([expect.objectContaining({ plateNo: '51A-123.45', destination: 'Biên Hoà' })]);
      expect(queue.find((r) => r.id === other.id)?.rivals).toEqual([]);
      // Chi tiết một đăng ký chờ cũng kèm thông tin trùng cho người duyệt, và không lộ cho người đăng ký.
      expect((await requests.get(approver, low.id)).rivals).toHaveLength(1);
      expect((await requests.get(staff, low.id)).rivals).toBeUndefined();
      expect((await requests.list(staff, { view: 'mine' })).requests[0]?.busy).toBeUndefined();
    });

    it('duyệt một lượt nhiều đăng ký: tất cả hoặc không, nêu rõ đăng ký nào trùng', async () => {
      const v1 = await addVehicle('51A-1');
      const v2 = await addVehicle('51A-2');
      const a = await requests.create(staff, form('2026-12-21', '08:00', '12:00'));
      const b = await requests.create(staff2, form('2026-12-21', '10:00', '14:00'));
      await rejects(requests.approveBatch(approver, { items: [{ requestId: a.id, vehicleId: v1.id }, { requestId: b.id, vehicleId: v1.id }] }), 409, /Đăng ký 2/);
      expect((await requests.get(approver, a.id)).status).toBe('PENDING');
      expect(Number((await pool.query('SELECT count(*)::int AS n FROM core_schema.calendar_dispatches')).rows[0].n)).toBe(0);
      const done = await requests.approveBatch(approver, { items: [{ requestId: a.id, vehicleId: v1.id }, { requestId: b.id, vehicleId: v2.id }] });
      expect(done.requests.map((r) => r.status)).toEqual(['APPROVED', 'APPROVED']);
      expect(Number((await pool.query('SELECT count(*)::int AS n FROM core_schema.calendar_dispatches')).rows[0].n)).toBe(2);
      await rejects(requests.approveBatch(staff, { items: [{ requestId: a.id, vehicleId: v1.id }] }), 403);
      await rejects(requests.approveBatch(approver, { items: [] }), 400);
      await rejects(requests.approveBatch(approver, { items: [{ requestId: a.id, vehicleId: v1.id }, { requestId: a.id, vehicleId: v2.id }] }), 400, /một lần/);
    });

    it('từ chối và trả lại đều cần lý do, báo người đăng ký; trả lại thì sửa gửi lại được; đăng ký đã xử lý không duyệt lại', async () => {
      const vehicle = await addVehicle();
      const made = await requests.create(staff, form());
      await rejects(requests.reject(staff, made.id, { reason: 'x' }), 403);
      await rejects(requests.reject(approver, made.id, { reason: '' }), 400, /Lý do/);
      const returned = await requests.returnBack(approver, made.id, { reason: 'Bổ sung dự án' });
      expect(returned).toMatchObject({ status: 'RETURNED', decisionNote: 'Bổ sung dự án' });
      await rejects(requests.approve(approver, made.id, { vehicleId: vehicle.id }), 409, /đã được xử lý/);
      const resent = await requests.update(staff, made.id, form('2026-12-21', '08:00', '17:00', { note: 'Đã bổ sung' }));
      expect(resent).toMatchObject({ status: 'PENDING', decisionNote: null });
      const rejected = await requests.reject(approver, made.id, { reason: 'Trùng chuyến ưu tiên cao' });
      expect(rejected).toMatchObject({ status: 'REJECTED', decisionNote: 'Trùng chuyến ưu tiên cao' });
      await rejects(requests.update(staff, made.id, form()), 409);
      await rejects(requests.cancel(staff, made.id), 409);
      const notices = await events();
      expect(notices.map((p) => [p['audience'], p['kind']])).toEqual([['approver', 'submitted'], ['requester', 'returned'], ['approver', 'submitted'], ['requester', 'rejected']]);
      expect(notices[3]).toMatchObject({ recipientUserIds: [ids.staff], reason: 'Trùng chuyến ưu tiên cao' });
      expect((await fleet.dispatches(reader, { from: local('2026-12-01'), to: local('2026-12-31') })).dispatches).toHaveLength(0);
    });

    it('huỷ chuyến đã duyệt: đăng ký vẫn là "đã duyệt" nhưng chuyến cho biết đã huỷ, xe được giải phóng', async () => {
      const vehicle = await addVehicle();
      const made = await requests.create(staff, form());
      const approved = await requests.approve(approver, made.id, { vehicleId: vehicle.id });
      await fleet.cancelDispatch(dispatcher, approved.dispatch?.id as string);
      expect((await requests.get(staff, made.id)).dispatch?.status).toBe('CANCELLED');
      await expect(fleet.createDispatch(dispatcher, { vehicleId: vehicle.id, startAt: local('2026-12-21', '09:00'), endAt: local('2026-12-21', '11:00') })).resolves.toBeDefined();
      // Người đăng ký nhận thông báo huỷ chuyến qua luồng chuyến đã có.
      const trips = await events('core.calendar-fleet.trip-notified');
      expect(trips.some((p) => p['audience'] === 'requester' && p['kind'] === 'cancelled' && (p['recipientUserIds'] as string[]).includes(ids.staff))).toBe(true);
    });

    it('chỉ người có quyền duyệt xem được lịch sử mọi đăng ký (lọc theo trạng thái)', async () => {
      const a = await requests.create(staff, form('2026-12-21'));
      const b = await requests.create(staff2, form('2026-12-22'));
      await requests.reject(approver, a.id, { reason: 'Không cần' });
      const rejected = (await requests.list(approver, { view: 'all', status: 'REJECTED' })).requests;
      expect(rejected.map((r) => r.id)).toEqual([a.id]);
      expect((await requests.list(approver, { view: 'all' })).requests.map((r) => r.id).sort()).toEqual([a.id, b.id].sort());
      expect((await requests.list(approver, { view: 'all', from: local('2026-12-22', '00:00'), to: local('2026-12-23', '00:00') })).requests.map((r) => r.id)).toEqual([b.id]);
    });
  });

  describe('thông báo', () => {
    it('đăng ký mới: người duyệt (quyền + người chỉ định) và người được báo; "cần báo lãnh đạo" thêm lãnh đạo; duyệt báo thêm lãnh đạo; người thao tác không nhận', async () => {
      await requests.updateSettings(manager, { approverUserIds: [ids.approver], notifyUserIds: [ids.manager], bossUserIds: [ids.boss] });
      const plain = await requests.create(staff, form('2026-12-21'));
      let notices = await events();
      expect(notices).toHaveLength(2);
      expect(notices[0]).toMatchObject({ audience: 'approver', kind: 'submitted', recipientUserIds: [ids.approver], recipientPermissions: ['core.calendar.fleet.approve', 'core.calendar.fleet.dispatch', 'core.calendar.settings'] });
      expect(notices[1]).toMatchObject({ audience: 'informed', recipientUserIds: [ids.manager] });
      await pool.query(`DELETE FROM integration_schema.outbox_events WHERE event_type = 'core.calendar-fleet.request-notified'`);
      const boss = await requests.create(staff2, form('2026-12-22', '08:00', '12:00', { notifyBoss: true, notifyUserIds: [ids.reader] }));
      notices = await events();
      expect(notices[1]?.['recipientUserIds']).toEqual([ids.manager, ids.boss, ids.reader]);
      expect(notices[1]?.['recipientUserIds']).not.toContain(ids.staff2);
      const vehicle = await addVehicle();
      await requests.approve(approver, boss.id, { vehicleId: vehicle.id });
      notices = await events();
      const approvedNotices = notices.filter((p) => p['kind'] === 'approved');
      expect(approvedNotices.map((p) => [p['audience'], p['recipientUserIds']])).toEqual([
        ['requester', [ids.staff2]],
        ['informed', [ids.boss, ids.reader]],
      ]);
      // Đăng ký không đánh dấu báo lãnh đạo thì lãnh đạo không nhận khi duyệt.
      await requests.approve(approver, plain.id, { vehicleId: (await addVehicle('51C-1')).id });
      expect((await events()).filter((p) => p['kind'] === 'approved' && p['requestId'] === plain.id).map((p) => p['audience'])).toEqual(['requester']);
    });
  });

  describe('chưa chạy migration đăng ký xe', () => {
    it('Lịch biểu và điều xe vẫn dùng bình thường; đăng ký xe báo chưa sẵn sàng thay vì lỗi', async () => {
      await pool.query('ALTER TABLE core_schema.calendar_fleet_requests RENAME TO calendar_fleet_requests_off');
      await pool.query('ALTER TABLE core_schema.calendar_fleet_settings RENAME TO calendar_fleet_settings_off');
      try {
        expect(await calendar.scope(staff)).toMatchObject({ canRequestFleet: true, fleetRequestsEnabled: false, fleetRequestsAvailable: false });
        const vehicle = await addVehicle();
        await expect(fleet.createDispatch(dispatcher, { vehicleId: vehicle.id, startAt: local('2026-12-21'), endAt: local('2026-12-21', '12:00') })).resolves.toBeDefined();
        await expect(requests.settings(manager)).resolves.toMatchObject({ available: false });
        expect((await requests.list(staff, { view: 'mine' })).requests).toEqual([]);
        expect((await requests.list(approver, { view: 'queue' })).requests).toEqual([]);
        await rejects(requests.create(staff, form()), 409, /chưa cập nhật/);
        await rejects(requests.updateSettings(manager, { enabled: false }), 409, /chưa cập nhật/);
        await rejects(requests.get(staff, randomUUID()), 404);
      } finally {
        await pool.query('ALTER TABLE core_schema.calendar_fleet_requests_off RENAME TO calendar_fleet_requests');
        await pool.query('ALTER TABLE core_schema.calendar_fleet_settings_off RENAME TO calendar_fleet_settings');
      }
    });
  });
});
