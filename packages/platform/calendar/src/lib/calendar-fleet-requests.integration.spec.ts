import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { CalendarFleetRequest, SaveCalendarFleetRequest } from '@enterprise-platform/contracts-calendar';
import type { TenantUserPrincipal } from '@enterprise-platform/contracts-identity';
import { TENANT_CORE_MIGRATIONS } from '@enterprise-platform/platform-entitlement/migrations';
import { Pool, type PoolClient } from 'pg';
import { CalendarFleetRequestService, FLEET_SETTINGS_AUDIT } from './calendar-fleet-requests.service.js';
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
    legacy: randomUUID(),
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
  const driverP = principal('driverUser', ['core.calendar.read']);
  const tenantAdmin: TenantUserPrincipal = { ...principal('manager', ['core.calendar.settings']), roles: ['tenant-admin'] };
  // Cấu hình mặc định của các test: một người duyệt, một người điều chỉnh (đúng như công ty đã chọn).
  const configure = (approvers: string[], adjusters: string[]) =>
    pool.query('UPDATE core_schema.calendar_fleet_settings SET approver_user_ids = $1::jsonb, adjuster_user_ids = $2::jsonb', [JSON.stringify(approvers), JSON.stringify(adjusters)]);
  const staff2 = principal('staff2', ['core.calendar.fleet.request']);
  // Người duyệt, người điều chỉnh là cấu hình của Lịch biểu (không phải quyền chung): các principal này chỉ có quyền xem, tên được thêm vào cấu hình khi test cần.
  const approver = principal('approver', ['core.calendar.read']);
  const dispatcher = principal('dispatcher', ['core.calendar.read']);
  const legacyDispatcher = principal('legacy', ['core.calendar.fleet.dispatch']);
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
    await pool.query(`UPDATE core_schema.calendar_fleet_settings SET requests_enabled = true, notify_user_ids = '[]'`);
    await pool.query(`DELETE FROM core_schema.authorization_audit WHERE operation = $1`, [FLEET_SETTINGS_AUDIT]);
    await configure([ids.approver], [ids.dispatcher]);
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
  const range = (day: string, from: string, to: string) => ({ startAt: local(day, from), endAt: local(day, to) });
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

    it('đăng ký xe là quyền chung (request, cấu hình Lịch biểu gồm nó); người duyệt, người điều chỉnh trong cấu hình không tự có quyền đăng ký', async () => {
      await expect(requests.create(manager, form())).resolves.toMatchObject({ status: 'PENDING' });
      await expect(requests.create(tenantAdmin, form())).resolves.toMatchObject({ status: 'PENDING' });
      for (const who of [approver, dispatcher, reader]) await rejects(requests.create(who, form()), 403, /đăng ký xe/);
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
      await rejects(requests.update(manager, made.id, form('2026-12-22')), 404);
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
    it('người có quyền cấu hình Lịch biểu (không cần quản trị phân quyền) đọc và đổi ba danh sách; người khác 403; kiểm người được chọn', async () => {
      await rejects(requests.settings(approver), 403);
      await rejects(requests.updateSettings(dispatcher, { enabled: false }), 403);
      await rejects(requests.updateSettings(approver, { approverUserIds: [ids.approver] }), 403);
      const saved = await requests.updateSettings(manager, { approverUserIds: [ids.approver, ids.staff], adjusterUserIds: [ids.dispatcher], notifyUserIds: [ids.boss] });
      expect(saved).toMatchObject({ available: true, enabled: true, adjustersAvailable: true });
      expect(saved.approvers.map((p) => p.userId).sort()).toEqual([ids.approver, ids.staff].sort());
      expect(saved.adjusters).toEqual([{ userId: ids.dispatcher, name: 'dispatcher' }]);
      expect(saved.notifyUsers).toEqual([{ userId: ids.boss, name: 'boss' }]);
      expect(await requests.settings(manager)).toEqual(saved);
      for (const key of ['approverUserIds', 'adjusterUserIds', 'notifyUserIds'] as const)
        await rejects(requests.updateSettings(manager, { [key]: [randomUUID()] }), 400, /không tồn tại/);
      // Gửi riêng một danh sách thì các danh sách khác giữ nguyên.
      await requests.updateSettings(manager, { notifyUserIds: [] });
      expect((await requests.settings(manager)).approvers).toHaveLength(2);
    });

    it('ghi nhật ký thay đổi cấu hình vào audit lõi: ai đổi, lúc nào, trước và sau (có tên); không ghi khi không đổi gì', async () => {
      await requests.updateSettings(manager, { approverUserIds: [ids.approver, ids.staff] });
      await requests.updateSettings(manager, { approverUserIds: [ids.approver, ids.staff] });
      await requests.updateSettings(manager, { adjusterUserIds: [] });
      const rows = (await pool.query('SELECT actor_id, before_data, after_data, created_at FROM core_schema.authorization_audit WHERE operation = $1 ORDER BY created_at', [FLEET_SETTINGS_AUDIT])).rows;
      expect(rows).toHaveLength(2);
      expect(rows[0]).toMatchObject({ actor_id: ids.manager });
      expect(rows[0].before_data.approvers).toEqual([{ userId: ids.approver, name: 'approver' }]);
      expect(rows[0].after_data.approvers.map((p: { name: string }) => p.name)).toEqual(['approver', 'staff']);
      expect(rows[1].before_data.adjusters).toEqual([{ userId: ids.dispatcher, name: 'dispatcher' }]);
      expect(rows[1].after_data.adjusters).toEqual([]);
    });

    it('chưa chạy migration 0055 (thiếu cột người điều chỉnh): vẫn đọc, lưu người duyệt và người nhận; danh sách điều chỉnh coi như rỗng, không lưu được', async () => {
      await pool.query('ALTER TABLE core_schema.calendar_fleet_settings RENAME COLUMN adjuster_user_ids TO adjuster_user_ids_off');
      try {
        const read = await requests.settings(manager);
        expect(read).toMatchObject({ available: true, adjustersAvailable: false, adjusters: [] });
        expect(read.approvers.map((p) => p.userId)).toEqual([ids.approver]);
        await expect(requests.updateSettings(manager, { approverUserIds: [ids.staff] })).resolves.toMatchObject({ adjustersAvailable: false });
        await rejects(requests.updateSettings(manager, { adjusterUserIds: [ids.dispatcher] }), 409, /0055/);
        // Danh sách điều chỉnh coi như rỗng: chỉ quản trị tenant điều chỉnh được (quyền cũ không còn dự phòng); người duyệt vẫn theo cấu hình.
        expect(await calendar.scope(legacyDispatcher)).toMatchObject({ canDispatch: false, canApproveFleet: false });
        expect(await calendar.scope(tenantAdmin)).toMatchObject({ canDispatch: true, canApproveFleet: true });
        expect(await calendar.scope(dispatcher)).toMatchObject({ canDispatch: false });
      } finally {
        await pool.query('ALTER TABLE core_schema.calendar_fleet_settings RENAME COLUMN adjuster_user_ids_off TO adjuster_user_ids');
      }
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

    it('scope theo cấu hình của Lịch biểu: chỉ người trong danh sách (và quản trị tenant) duyệt, điều chỉnh; cấu hình Lịch biểu hay vai trò quản lý không tự có', async () => {
      expect(await calendar.scope(staff)).toMatchObject({ canRequestFleet: true, canApproveFleet: false, canDispatch: false, fleetRequestsEnabled: true });
      expect(await calendar.scope(approver)).toMatchObject({ canRequestFleet: false, canApproveFleet: true, canDispatch: false });
      expect(await calendar.scope(dispatcher)).toMatchObject({ canRequestFleet: false, canApproveFleet: false, canDispatch: true });
      expect(await calendar.scope(manager)).toMatchObject({ canRequestFleet: true, canApproveFleet: false, canDispatch: false, canManage: true });
      expect(await calendar.scope(legacyDispatcher)).toMatchObject({ canApproveFleet: false, canDispatch: false });
      expect(await calendar.scope(tenantAdmin)).toMatchObject({ canApproveFleet: true, canDispatch: true });
      expect(await calendar.scope(reader)).toMatchObject({ canRequestFleet: false, canApproveFleet: false, canDispatch: false });
    });

    it('CHƯA chọn ai: chỉ quản trị tenant duyệt và điều chỉnh; người giữ khoá cũ dispatch hay settings không còn dự phòng; chọn một người thì chỉ người đó (và quản trị)', async () => {
      await configure([], []);
      expect(await calendar.scope(tenantAdmin)).toMatchObject({ canApproveFleet: true, canDispatch: true });
      for (const who of [legacyDispatcher, manager, approver, dispatcher, staff, reader]) expect(await calendar.scope(who)).toMatchObject({ canApproveFleet: false, canDispatch: false });
      const vehicle = await addVehicle();
      const made = await requests.create(staff, form());
      await rejects(requests.approve(legacyDispatcher, made.id, { vehicleId: vehicle.id }), 403, /duyệt/);
      await rejects(requests.approve(manager, made.id, { vehicleId: vehicle.id }), 403, /duyệt/);
      await rejects(requests.list(manager, { view: 'queue' }), 403);
      await rejects(fleet.createDispatch(manager, { vehicleId: vehicle.id, ...range('2026-12-29', '08:00', '09:00') }), 403, /điều chỉnh/);
      await rejects(fleet.createDispatch(legacyDispatcher, { vehicleId: vehicle.id, ...range('2026-12-29', '08:00', '09:00') }), 403, /điều chỉnh/);
      await expect(fleet.createDispatch(tenantAdmin, { vehicleId: vehicle.id, ...range('2026-12-29', '08:00', '09:00') })).resolves.toBeDefined();
      await expect(requests.approve(tenantAdmin, made.id, { vehicleId: (await addVehicle('51E-1')).id })).resolves.toMatchObject({ status: 'APPROVED' });
      // Chỉ chọn người duyệt: người điều chỉnh vẫn chỉ quản trị tenant; quyền cũ không có tác dụng ở cả hai danh sách.
      await configure([ids.approver], []);
      expect(await calendar.scope(legacyDispatcher)).toMatchObject({ canApproveFleet: false, canDispatch: false });
      expect(await calendar.scope(approver)).toMatchObject({ canApproveFleet: true, canDispatch: false });
      await configure([ids.approver], [ids.dispatcher]);
      expect(await calendar.scope(legacyDispatcher)).toMatchObject({ canApproveFleet: false, canDispatch: false });
      expect(await calendar.scope(dispatcher)).toMatchObject({ canApproveFleet: false, canDispatch: true });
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
      await fleet.cancelDispatch(dispatcher, approved.dispatch?.id as string, { reason: 'Khách hàng huỷ hẹn' });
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
    it('đăng ký mới: người giữ quyền duyệt, người nhận mọi đăng ký và người được chọn thêm; duyệt báo người được chọn thêm; người thao tác không nhận', async () => {
      await requests.updateSettings(manager, { notifyUserIds: [ids.manager] });
      const plain = await requests.create(staff, form('2026-12-21'));
      let notices = await events();
      expect(notices).toHaveLength(2);
      // Đã chọn người duyệt: chỉ báo họ, không báo theo vai trò hay quyền.
      expect(notices.find((p) => p['audience'] === 'approver')).toMatchObject({ kind: 'submitted', recipientUserIds: [ids.approver], recipientPermissions: [] });
      expect(notices.find((p) => p['audience'] === 'informed')).toMatchObject({ recipientUserIds: [ids.manager] });
      await pool.query(`DELETE FROM integration_schema.outbox_events WHERE event_type = 'core.calendar-fleet.request-notified'`);
      const chosen = await requests.create(staff2, form('2026-12-22', '08:00', '12:00', { notifyUserIds: [ids.boss, ids.staff2] }));
      notices = await events();
      expect(notices.find((p) => p['audience'] === 'informed')?.['recipientUserIds']).toEqual([ids.manager, ids.boss]);
      const vehicle = await addVehicle();
      await requests.approve(approver, chosen.id, { vehicleId: vehicle.id });
      const approvedNotices = (await events()).filter((p) => p['kind'] === 'approved');
      expect(approvedNotices.map((p) => [p['audience'], p['recipientUserIds']]).sort((a, b) => String(a[0]).localeCompare(String(b[0])))).toEqual([
        ['informed', [ids.boss]],
        ['requester', [ids.staff2]],
      ]);
      // Đăng ký không chọn ai thì không báo thêm khi duyệt.
      await requests.approve(approver, plain.id, { vehicleId: (await addVehicle('51C-1')).id });
      expect((await events()).filter((p) => p['kind'] === 'approved' && p['requestId'] === plain.id).map((p) => p['audience'])).toEqual(['requester']);
    });

    it('chuyến xếp mới báo người điều chỉnh đã chọn (không theo vai trò); chưa chọn thì chỉ báo quản trị tenant (không theo khoá cũ)', async () => {
      const vehicle = await addVehicle();
      const dispatched = async () => (await events('core.calendar-fleet.dispatched')).pop() as Record<string, unknown>;
      await fleet.createDispatch(dispatcher, { vehicleId: vehicle.id, ...range('2026-12-30', '08:00', '09:00') });
      expect(await dispatched()).toMatchObject({ recipientUserIds: [ids.dispatcher], recipientPermissions: [] });
      await configure([], []);
      await fleet.createDispatch(tenantAdmin, { vehicleId: vehicle.id, ...range('2026-12-30', '10:00', '11:00') });
      expect(await dispatched()).toMatchObject({ recipientUserIds: [], recipientPermissions: ['tenant.manage'] });
    });

    it('đăng ký cũ có cờ "cần báo lãnh đạo": vẫn đọc, xem, duyệt bình thường, không lỗi', async () => {
      const vehicle = await addVehicle();
      const made = await requests.create(staff, form());
      await pool.query('UPDATE core_schema.calendar_fleet_requests SET notify_boss = true WHERE id = $1', [made.id]);
      expect(await requests.get(staff, made.id)).toMatchObject({ id: made.id, notifyBoss: true });
      expect((await requests.list(approver, { view: 'queue' })).requests[0]).toMatchObject({ notifyBoss: true });
      await expect(requests.update(staff, made.id, form('2026-12-23'))).resolves.toMatchObject({ status: 'PENDING', notifyBoss: true });
      await expect(requests.approve(approver, made.id, { vehicleId: vehicle.id })).resolves.toMatchObject({ status: 'APPROVED' });
    });
  });

  describe('người duyệt và người điều chỉnh theo cấu hình của Lịch biểu', () => {
    it('đã chọn: người ngoài danh sách (kể cả người cấu hình Lịch biểu, người giữ khoá cũ) bị 403 ở từng endpoint; người duyệt không điều chỉnh được và ngược lại', async () => {
      const vehicle = await addVehicle();
      const made = await requests.create(staff, form());
      const other = await requests.create(staff2, form('2026-12-22'));
      for (const who of [dispatcher, manager, legacyDispatcher]) {
        await rejects(requests.list(who, { view: 'queue' }), 403);
        await rejects(requests.list(who, { view: 'all' }), 403);
        await rejects(requests.approve(who, made.id, { vehicleId: vehicle.id }), 403, /duyệt/);
        await rejects(requests.reject(who, made.id, { reason: 'x' }), 403);
        await rejects(requests.returnBack(who, made.id, { reason: 'x' }), 403);
        await rejects(requests.approveBatch(who, { items: [{ requestId: made.id, vehicleId: vehicle.id }] }), 403);
        await rejects(requests.get(who, made.id), 404);
      }
      const approved = await requests.approve(approver, made.id, { vehicleId: vehicle.id });
      const tripId = approved.dispatch?.id as string;
      for (const who of [approver, manager, legacyDispatcher]) {
        await rejects(fleet.createDispatch(who, { vehicleId: vehicle.id, ...range('2026-12-30', '08:00', '09:00') }), 403, /điều chỉnh/);
        await rejects(fleet.updateDispatch(who, tripId, { vehicleId: vehicle.id, ...range('2026-12-21', '09:00', '10:00'), reason: 'Đổi giờ' }), 403);
        await rejects(fleet.cancelDispatch(who, tripId, { reason: 'Huỷ' }), 403);
        await rejects(fleet.restoreDispatch(who, tripId, { reason: 'Khôi phục' }), 403);
      }
      await expect(fleet.updateDispatch(dispatcher, tripId, { vehicleId: vehicle.id, ...range('2026-12-21', '09:00', '10:00'), reason: 'Đổi giờ theo khách' })).resolves.toMatchObject({ id: tripId });
      await rejects(requests.approve(dispatcher, other.id, { vehicleId: vehicle.id }), 403);
      // Quản trị tenant luôn làm được cả hai.
      await expect(requests.approve(tenantAdmin, other.id, { vehicleId: (await addVehicle('51D-1')).id })).resolves.toMatchObject({ status: 'APPROVED' });
      await expect(fleet.createDispatch(tenantAdmin, { vehicleId: vehicle.id, ...range('2026-12-30', '08:00', '09:00') })).resolves.toBeDefined();
    });

    it('thêm người vào danh sách có hiệu lực ngay (không cần đăng nhập lại); gỡ hết thì chỉ còn quản trị tenant', async () => {
      const vehicle = await addVehicle();
      const made = await requests.create(staff, form());
      await rejects(requests.approve(staff2, made.id, { vehicleId: vehicle.id }), 403);
      await requests.updateSettings(manager, { approverUserIds: [ids.approver, ids.staff2] });
      await expect(requests.approve(staff2, made.id, { vehicleId: vehicle.id })).resolves.toMatchObject({ status: 'APPROVED' });
      await requests.updateSettings(manager, { approverUserIds: [] });
      await expect(requests.list(tenantAdmin, { view: 'queue' })).resolves.toBeDefined();
      await rejects(requests.list(manager, { view: 'queue' }), 403);
      await rejects(requests.list(approver, { view: 'queue' }), 403);
    });
  });

  describe('lịch sử điều chỉnh chuyến', () => {
    const edit = (vehicleId: string, day = '2026-12-21', from = '08:00', to = '17:00', extra: Record<string, unknown> = {}) => ({ vehicleId, ...range(day, from, to), ...extra });
    const history = (who: TenantUserPrincipal, dispatchId: string) => fleet.dispatchHistory(who, dispatchId);

    it('duyệt ghi "Duyệt đăng ký" kèm đăng ký gốc; chuyến xếp trực tiếp ghi "Xếp chuyến"', async () => {
      const vehicle = await addVehicle();
      const made = await requests.create(staff, form());
      const approved = await requests.approve(approver, made.id, { vehicleId: vehicle.id });
      const first = await history(approver, approved.dispatch?.id as string);
      expect(first).toMatchObject({ available: true, level: 'full', requestId: made.id });
      expect(first.entries).toHaveLength(1);
      expect(first.entries[0]).toMatchObject({ action: 'APPROVED', actorName: 'approver', requestId: made.id, reason: null, changes: [] });
      const direct = await fleet.createDispatch(dispatcher, edit(vehicle.id, '2026-12-25'));
      const created = await history(dispatcher, direct.id);
      expect(created.requestId).toBeNull();
      expect(created.entries.map((e) => [e.action, e.actorName])).toEqual([['CREATED', 'dispatcher']]);
    });

    it('sửa chuyến ĐÃ DUYỆT bắt buộc lý do 3 đến 500 ký tự; ghi cũ sang mới bằng tên dễ đọc, người làm, lúc nào; báo tài xế cũ và mới', async () => {
      const v1 = await addVehicle('51A-111.11');
      const v2 = await addVehicle('51B-222.22');
      const driver = await addDriver();
      const made = await requests.create(staff, form('2026-12-21', '08:00', '17:00', { passengers: 3 }));
      const tripId = ((await requests.approve(approver, made.id, { vehicleId: v1.id })).dispatch?.id) as string;
      await rejects(fleet.updateDispatch(dispatcher, tripId, edit(v2.id)), 400, /Nhập lý do điều chỉnh/);
      await rejects(fleet.updateDispatch(dispatcher, tripId, edit(v2.id, '2026-12-21', '08:00', '17:00', { reason: 'ab' })), 400, /tối thiểu 3/);
      await rejects(fleet.updateDispatch(dispatcher, tripId, edit(v2.id, '2026-12-21', '08:00', '17:00', { reason: 'x'.repeat(501) })), 400, /tối đa 500/);
      // Chưa lưu gì khi bị từ chối.
      expect((await history(dispatcher, tripId)).entries).toHaveLength(1);
      const before = Date.now();
      await fleet.updateDispatch(dispatcher, tripId, { ...edit(v2.id, '2026-12-21', '09:30', '16:00', { reason: 'Khách đổi giờ, xe cũ hỏng' }), driverId: driver.id, destination: 'Đồng Nai', passengers: 3, requesterUserId: ids.staff, purpose: 'Khảo sát hiện trường', note: 'Điểm đi: Văn phòng' });
      const entries = (await history(dispatcher, tripId)).entries;
      expect(entries.map((e) => e.action)).toEqual(['UPDATED', 'APPROVED']);
      const updated = entries[0];
      expect(updated).toMatchObject({ actorName: 'dispatcher', reason: 'Khách đổi giờ, xe cũ hỏng', requestId: made.id });
      expect(Date.parse(updated?.createdAt as string)).toBeGreaterThanOrEqual(before - 1000);
      const byField = Object.fromEntries((updated?.changes ?? []).map((c) => [c.field, c]));
      expect(byField['vehicle']).toMatchObject({ label: 'Xe', from: '51A-111.11 (Xe 51A-111.11)', to: '51B-222.22 (Xe 51B-222.22)' });
      expect(byField['driver']).toMatchObject({ label: 'Tài xế', from: null, to: 'Nguyễn Văn Tài' });
      expect(byField['startAt']).toMatchObject({ from: '08:00 ngày 21/12/2026', to: '09:30 ngày 21/12/2026' });
      expect(byField['endAt']).toMatchObject({ from: '17:00 ngày 21/12/2026', to: '16:00 ngày 21/12/2026' });
      expect(byField['destination']).toMatchObject({ from: 'Nhà máy Tây Ninh', to: 'Đồng Nai' });
      expect(byField['passengers']).toBeUndefined();
      // Thông báo chuyến vẫn phát: tài xế mới được điều, người đăng ký thấy chuyến đổi.
      const trips = await events('core.calendar-fleet.trip-notified');
      expect(trips.some((p) => p['audience'] === 'driver' && p['kind'] === 'assigned' && (p['recipientUserIds'] as string[]).includes(ids.driverUser))).toBe(true);
      const changed = trips.find((p) => p['audience'] === 'requester' && p['kind'] === 'changed');
      expect(changed?.['changes']).toEqual(expect.arrayContaining(['xe', 'tài xế', 'giờ đi', 'giờ về', 'nơi đến']));
    });

    it('sửa không đổi gì thì không ghi lịch sử, không đòi lý do; chuyến xếp trực tiếp: lý do tuỳ chọn nhưng nếu nhập thì được lưu', async () => {
      const v1 = await addVehicle();
      const direct = await fleet.createDispatch(dispatcher, edit(v1.id, '2026-12-26'));
      await fleet.updateDispatch(dispatcher, direct.id, edit(v1.id, '2026-12-26'));
      expect((await history(dispatcher, direct.id)).entries).toHaveLength(1);
      await fleet.updateDispatch(dispatcher, direct.id, edit(v1.id, '2026-12-26', '10:00', '12:00'));
      await fleet.updateDispatch(dispatcher, direct.id, edit(v1.id, '2026-12-26', '10:00', '13:00', { reason: 'Kéo dài buổi họp' }));
      const entries = (await history(dispatcher, direct.id)).entries;
      expect(entries.map((e) => [e.action, e.reason])).toEqual([['UPDATED', 'Kéo dài buổi họp'], ['UPDATED', null], ['CREATED', null]]);
    });

    it('huỷ rồi khôi phục chuyến đã duyệt đều cần lý do và đều ghi lịch sử; khôi phục kiểm lại xe rảnh', async () => {
      const v1 = await addVehicle();
      const made = await requests.create(staff, form());
      const tripId = ((await requests.approve(approver, made.id, { vehicleId: v1.id })).dispatch?.id) as string;
      await rejects(fleet.cancelDispatch(dispatcher, tripId), 400, /Nhập lý do điều chỉnh/);
      await fleet.cancelDispatch(dispatcher, tripId, { reason: 'Khách huỷ hẹn' });
      await rejects(fleet.restoreDispatch(dispatcher, tripId), 400, /Nhập lý do điều chỉnh/);
      // Xe bị xếp chuyến khác trong lúc huỷ: khôi phục bị chặn như xếp mới.
      const blocker = await fleet.createDispatch(dispatcher, edit(v1.id, '2026-12-21', '10:00', '12:00'));
      await rejects(fleet.restoreDispatch(dispatcher, tripId, { reason: 'Khách hẹn lại' }), 409);
      await fleet.cancelDispatch(dispatcher, blocker.id);
      const restored = await fleet.restoreDispatch(dispatcher, tripId, { reason: 'Khách hẹn lại' });
      expect(restored.status).toBe('ACTIVE');
      expect((await history(dispatcher, tripId)).entries.map((e) => [e.action, e.reason])).toEqual([['RESTORED', 'Khách hẹn lại'], ['CANCELLED', 'Khách huỷ hẹn'], ['APPROVED', null]]);
      await rejects(fleet.restoreDispatch(dispatcher, tripId, { reason: 'lần nữa' }), 404);
    });

    it('ai xem được: duyệt, điều chỉnh, cấu hình, người dùng xe (đầy đủ); tài xế (cơ bản: không người làm, lý do, đăng ký); người khác 403', async () => {
      const v1 = await addVehicle();
      const driver = await addDriver();
      const made = await requests.create(staff, form());
      const tripId = ((await requests.approve(approver, made.id, { vehicleId: v1.id, driverId: driver.id })).dispatch?.id) as string;
      await fleet.updateDispatch(dispatcher, tripId, { ...edit(v1.id, '2026-12-21', '09:00', '17:00', { reason: 'Đổi giờ vì mưa' }), driverId: driver.id, requesterUserId: ids.staff, destination: 'Nhà máy Tây Ninh', purpose: 'Khảo sát hiện trường', passengers: null, note: 'Điểm đi: Văn phòng' });
      for (const who of [approver, dispatcher, manager, staff]) {
        const full = await history(who, tripId);
        expect(full.level).toBe('full');
        expect(full.entries[0]).toMatchObject({ actorName: 'dispatcher', reason: 'Đổi giờ vì mưa' });
      }
      const basic = await history(driverP, tripId);
      expect(basic.level).toBe('basic');
      expect(basic.requestId).toBe(made.id);
      expect(basic.entries[0]).toMatchObject({ action: 'UPDATED', actorName: null, reason: null, requestId: null });
      expect(basic.entries[0]?.changes.map((c) => c.label)).toEqual(['Giờ đi']);
      await rejects(history(reader, tripId), 403);
      await rejects(history(staff2, tripId), 403);
      await rejects(history(principal('staff', []), tripId), 403);
      await rejects(history(approver, randomUUID()), 404);
    });

    it('chưa có bảng lịch sử (chưa chạy migration 0054): điều chỉnh, huỷ vẫn chạy như cũ không cần lý do; lịch sử báo chưa khả dụng', async () => {
      const v1 = await addVehicle();
      const made = await requests.create(staff, form());
      const tripId = ((await requests.approve(approver, made.id, { vehicleId: v1.id })).dispatch?.id) as string;
      await pool.query('ALTER TABLE core_schema.calendar_fleet_dispatch_history RENAME TO calendar_fleet_dispatch_history_off');
      try {
        await expect(fleet.updateDispatch(dispatcher, tripId, edit(v1.id, '2026-12-21', '09:00', '17:00'))).resolves.toMatchObject({ id: tripId });
        expect(await history(dispatcher, tripId)).toEqual({ available: false, level: 'full', requestId: null, entries: [] });
        await expect(fleet.createDispatch(dispatcher, edit(v1.id, '2026-12-28'))).resolves.toBeDefined();
        await expect(fleet.cancelDispatch(dispatcher, tripId)).resolves.toBeUndefined();
      } finally {
        await pool.query('ALTER TABLE core_schema.calendar_fleet_dispatch_history_off RENAME TO calendar_fleet_dispatch_history');
      }
    });
  });

  describe('chưa chạy migration đăng ký xe', () => {
    it('Lịch biểu và điều xe vẫn dùng bình thường; đăng ký xe báo chưa sẵn sàng thay vì lỗi', async () => {
      await pool.query('ALTER TABLE core_schema.calendar_fleet_requests RENAME TO calendar_fleet_requests_off');
      await pool.query('ALTER TABLE core_schema.calendar_fleet_settings RENAME TO calendar_fleet_settings_off');
      try {
        expect(await calendar.scope(staff)).toMatchObject({ canRequestFleet: true, fleetRequestsEnabled: false, fleetRequestsAvailable: false });
        const vehicle = await addVehicle();
        await expect(fleet.createDispatch(tenantAdmin, { vehicleId: vehicle.id, startAt: local('2026-12-21'), endAt: local('2026-12-21', '12:00') })).resolves.toBeDefined();
        await expect(requests.settings(manager)).resolves.toMatchObject({ available: false });
        expect((await requests.list(staff, { view: 'mine' })).requests).toEqual([]);
        expect((await requests.list(tenantAdmin, { view: 'queue' })).requests).toEqual([]);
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
