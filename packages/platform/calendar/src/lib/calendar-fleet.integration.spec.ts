import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { CalendarFleetConflict } from '@enterprise-platform/contracts-calendar';
import type { TenantUserPrincipal } from '@enterprise-platform/contracts-identity';
import { TENANT_CORE_MIGRATIONS } from '@enterprise-platform/platform-entitlement/migrations';
import { Pool, type PoolClient } from 'pg';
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

integration('Điều xe của Lịch biểu (PostgreSQL)', () => {
  const databaseName = `core_fleet_test_${randomUUID().replace(/-/g, '')}`;
  let admin: Pool;
  let pool: Pool;
  let fleet: CalendarFleetService;
  let calendar: CalendarService;
  const ids = { staff: randomUUID(), dispatcher: randomUUID(), manager: randomUUID(), driverUser: randomUUID(), driver2: randomUUID() };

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
  const staff = principal('staff', ['core.calendar.read']);
  // Người điều chỉnh là cấu hình của Lịch biểu (không phải quyền chung): các principal này chỉ có quyền xem hoặc cấu hình, tên được thêm vào danh sách ở beforeAll.
  const dispatcher = principal('dispatcher', ['core.calendar.read']);
  const manager = principal('manager', ['core.calendar.settings']);
  const tenantAdmin: TenantUserPrincipal = { ...principal('manager', ['core.calendar.settings']), roles: ['tenant-admin'] };
  const setAdjusters = (adjusters: string[]) => pool.query('UPDATE core_schema.calendar_fleet_settings SET adjuster_user_ids = $1::jsonb', [JSON.stringify(adjusters)]);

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
    // Chạy lại một migration không được lỗi.
    await pool.query(await readFile(resolve(root, 'tenant/core/0032-calendar-fleet.sql'), 'utf8'));
    for (const [key, id] of Object.entries(ids)) {
      await pool.query(
        `INSERT INTO core_schema.users (id, username, full_name, email, password_hash, status, is_active) VALUES ($1, $2, $3, $2, 'x', 'active', true)`,
        [id, `${key}@test.local`, key === 'driverUser' ? 'Nguyễn Văn Tài' : key],
      );
    }
    await setAdjusters([ids.dispatcher, ids.manager, ids.driverUser]);
    fleet = new CalendarFleetService(new TestDatabases(pool) as unknown as CalendarDatabases);
    const emptyHrm: HrmCalendarFeedClient = { read: async () => ({ leaves: [], trips: [], birthdays: [], holidays: [] }), readPending: async () => ({ leaves: [], trips: [] }) };
    calendar = new CalendarService(new TestDatabases(pool) as unknown as CalendarDatabases, emptyHrm);
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      await admin.end();
    }
  });

  beforeEach(async () => {
    await pool.query('DELETE FROM core_schema.calendar_dispatches');
    await pool.query('DELETE FROM core_schema.calendar_drivers');
    await pool.query('DELETE FROM core_schema.calendar_vehicles');
  });

  const addVehicle = (plateNo = '51A-123.45', seats = 7) => fleet.saveVehicle(manager, { plateNo, name: `Xe ${plateNo}`, seats });
  const addDriver = () => fleet.saveDriver(manager, { userId: ids.driverUser });
  const range = (day: string, from: string, to: string) => ({ startAt: local(day, from), endAt: local(day, to) });

  describe('danh mục xe và tài xế', () => {
    it('chỉ người có quyền cấu hình mới khai báo; người chỉ xem thì xem được danh mục', async () => {
      await rejects(fleet.saveVehicle(staff, { plateNo: '1', name: 'x' }), 403);
      await rejects(fleet.saveVehicle(dispatcher, { plateNo: '1', name: 'x' }), 403);
      const vehicle = await addVehicle();
      expect(vehicle).toMatchObject({ plateNo: '51A-123.45', seats: 7, active: true });
      expect((await fleet.fleet(staff)).vehicles).toHaveLength(1);
      await rejects(fleet.fleet(principal('staff', [])), 403);
    });

    it('quyền khai báo xe riêng (fleet.manage): khai báo được xe và tài xế nhưng không điều xe; quyền điều xe không khai báo được', async () => {
      const declarer = principal('staff', ['core.calendar.fleet.manage']);
      const vehicle = await fleet.saveVehicle(declarer, { plateNo: '51B-000.01', name: 'Xe B', seats: 4 });
      expect(vehicle).toMatchObject({ plateNo: '51B-000.01' });
      await expect(fleet.saveDriver(declarer, { name: 'Tài xế ngoài' })).resolves.toBeDefined();
      await rejects(fleet.createDispatch(declarer, { vehicleId: vehicle.id, ...range('2026-03-02', '08:00', '10:00') }), 403);
      await rejects(fleet.saveVehicle(dispatcher, { plateNo: '2', name: 'y' }), 403);
      // Quyền cấu hình Lịch biểu cũ đã gồm khai báo xe (bao hàm), nên người đang giữ vẫn khai báo được.
      await expect(fleet.saveVehicle(manager, { plateNo: '51B-000.02', name: 'Xe C' })).resolves.toBeDefined();
    });

    it('biển số không trùng (không phân biệt hoa thường); sửa chính xe đó thì được', async () => {
      const vehicle = await addVehicle('51a-999.99');
      await rejects(addVehicle('51A-999.99'), 400, /đã có/);
      const edited = await fleet.saveVehicle(manager, { plateNo: '51A-999.99', name: 'Đổi tên', seats: 5 }, vehicle.id);
      expect(edited).toMatchObject({ name: 'Đổi tên', seats: 5 });
    });

    it('tài xế là nhân viên thì tên theo hồ sơ nhân viên; một nhân viên chỉ làm tài xế một lần; tài xế ngoài cần tên', async () => {
      const driver = await addDriver();
      expect(driver).toMatchObject({ userId: ids.driverUser, name: 'Nguyễn Văn Tài' });
      await rejects(addDriver(), 400, /đã là tài xế/);
      await rejects(fleet.saveDriver(manager, {}), 400, /Chọn nhân viên hoặc nhập tên/);
      expect(await fleet.saveDriver(manager, { name: 'Anh Ba (thuê ngoài)', phone: '0901' })).toMatchObject({ userId: null, name: 'Anh Ba (thuê ngoài)' });
      await rejects(fleet.saveDriver(manager, { userId: randomUUID() }), 400, /không tồn tại/);
    });

    it('xoá xe chưa dùng thì xoá hẳn; xe đã có lịch điều thì chỉ ngừng dùng', async () => {
      const unused = await addVehicle('A-1');
      await fleet.deleteVehicle(manager, unused.id);
      expect((await fleet.fleet(staff)).vehicles).toHaveLength(0);
      const used = await addVehicle('A-2');
      await fleet.createDispatch(dispatcher, { vehicleId: used.id, ...range('2026-12-07', '08:00', '10:00') });
      await fleet.deleteVehicle(manager, used.id);
      const left = (await fleet.fleet(staff)).vehicles;
      expect(left).toHaveLength(1);
      expect(left[0]?.active).toBe(false);
      await rejects(fleet.createDispatch(dispatcher, { vehicleId: used.id, ...range('2026-12-08', '08:00', '10:00') }), 400, /ngừng sử dụng/);
    });
  });

  describe('điều xe', () => {
    it('chỉ người có quyền điều xe (hoặc cấu hình) mới xếp lịch; người chỉ xem thì không', async () => {
      const vehicle = await addVehicle();
      await rejects(fleet.createDispatch(staff, { vehicleId: vehicle.id, ...range('2026-12-07', '08:00', '10:00') }), 403, /điều xe/);
      const made = await fleet.createDispatch(manager, { vehicleId: vehicle.id, ...range('2026-12-07', '08:00', '10:00') });
      expect(made).toMatchObject({ plateNo: '51A-123.45', status: 'ACTIVE', driverId: null, createdBy: ids.manager });
    });

    it('xếp lịch ghi outbox "điều xe mới" cho người điều chỉnh đã chọn, kèm người xếp để bỏ qua; một lượt nhiều khoảng chỉ một sự kiện', async () => {
      const vehicle = await addVehicle();
      const count = async () =>
        Number((await pool.query(`SELECT count(*)::int AS n FROM integration_schema.outbox_events WHERE event_type = 'core.calendar-fleet.dispatched'`)).rows[0].n);
      const before = await count();
      await fleet.createDispatch(dispatcher, { vehicleId: vehicle.id, ...range('2026-12-20', '08:00', '10:00') });
      expect(await count()).toBe(before + 1);
      await fleet.createDispatches(dispatcher, { vehicleId: vehicle.id, periods: [range('2026-12-21', '08:00', '10:00'), range('2026-12-22', '08:00', '10:00')] });
      expect(await count()).toBe(before + 2);
      const row = (await pool.query(`SELECT payload FROM integration_schema.outbox_events WHERE event_type = 'core.calendar-fleet.dispatched' ORDER BY occurred_at DESC LIMIT 1`)).rows[0].payload;
      expect(row.payload).toMatchObject({ periodCount: 2, actorUserId: ids.dispatcher, recipientUserIds: [ids.dispatcher, ids.manager, ids.driverUser], recipientPermissions: [] });
      // Liên kết mở thẳng lịch điều xe đầu tiên của lượt, kèm giờ bắt đầu để trang tìm đúng khoảng ngày.
      expect(row.payload.deepLink).toBe(`/calendar?dispatch=${row.payload.eventId}&at=${encodeURIComponent(row.payload.startAt)}`);
      // Xếp thất bại (trùng giờ) thì không để lại sự kiện nào.
      await rejects(fleet.createDispatch(dispatcher, { vehicleId: vehicle.id, ...range('2026-12-20', '09:00', '11:00') }), 409);
      expect(await count()).toBe(before + 2);
    });

    it('danh sách người điều chỉnh trống: chỉ quản trị tenant điều xe được (khoá cũ dispatch và quyền cấu hình không còn dự phòng); báo quản trị tenant', async () => {
      const vehicle = await addVehicle();
      const legacy = principal('staff', ['core.calendar.fleet.dispatch', 'core.calendar.settings']);
      await setAdjusters([]);
      try {
        for (const who of [legacy, manager, dispatcher]) {
          await rejects(fleet.createDispatch(who, { vehicleId: vehicle.id, ...range('2026-12-25', '08:00', '10:00') }), 403, /điều chỉnh/);
          expect(await calendar.scope(who)).toMatchObject({ canDispatch: false, canApproveFleet: false });
        }
        expect(await calendar.scope(tenantAdmin)).toMatchObject({ canDispatch: true, canApproveFleet: true });
        await expect(fleet.createDispatch(tenantAdmin, { vehicleId: vehicle.id, ...range('2026-12-25', '08:00', '10:00') })).resolves.toBeDefined();
        const row = (await pool.query(`SELECT payload FROM integration_schema.outbox_events WHERE event_type = 'core.calendar-fleet.dispatched' ORDER BY occurred_at DESC LIMIT 1`)).rows[0].payload;
        expect(row.payload).toMatchObject({ recipientUserIds: [], recipientPermissions: ['tenant.manage'] });
      } finally {
        await setAdjusters([ids.dispatcher, ids.manager, ids.driverUser]);
      }
    });

    it('xếp kèm tài xế, nơi đến, số người; người xem thấy trong khoảng ngày', async () => {
      const vehicle = await addVehicle();
      const driver = await addDriver();
      const made = await fleet.createDispatch(dispatcher, {
        vehicleId: vehicle.id,
        driverId: driver.id,
        ...range('2026-12-07', '08:00', '17:00'),
        destination: 'Nhà máy Tây Ninh',
        purpose: 'Kiểm định định kỳ',
        passengers: 4,
        requesterUserId: ids.staff,
      });
      expect(made).toMatchObject({ driverName: 'Nguyễn Văn Tài', destination: 'Nhà máy Tây Ninh', passengers: 4, requesterName: 'staff' });
      const list = await fleet.dispatches(staff, { from: local('2026-12-01', '00:00'), to: local('2026-12-31', '00:00') });
      expect(list.dispatches.map((item) => item.id)).toEqual([made.id]);
      const other = await fleet.dispatches(staff, { from: local('2026-12-08', '00:00'), to: local('2026-12-09', '00:00') });
      expect(other.dispatches).toEqual([]);
    });

    it('xe trùng giờ bị từ chối (409) kèm lịch đang trùng; liền kề giờ thì được', async () => {
      const vehicle = await addVehicle();
      const first = await fleet.createDispatch(dispatcher, { vehicleId: vehicle.id, ...range('2026-12-07', '08:00', '10:00') });
      const error = await rejects(fleet.createDispatch(dispatcher, { vehicleId: vehicle.id, ...range('2026-12-07', '09:00', '11:00') }), 409, /đã có lịch điều trùng giờ/);
      const body = error.getResponse() as unknown as CalendarFleetConflict;
      expect(body).toMatchObject({ code: 'FLEET_CONFLICT', resource: 'vehicle' });
      expect(body.conflicts[0]?.dispatchId).toBe(first.id);
      await expect(fleet.createDispatch(dispatcher, { vehicleId: vehicle.id, ...range('2026-12-07', '10:00', '12:00') })).resolves.toBeDefined();
    });

    it('tài xế trùng giờ ở xe khác bị từ chối; sửa chính lịch của mình không tự trùng', async () => {
      const car1 = await addVehicle('A-1');
      const car2 = await addVehicle('A-2');
      const driver = await addDriver();
      const first = await fleet.createDispatch(dispatcher, { vehicleId: car1.id, driverId: driver.id, ...range('2026-12-07', '08:00', '10:00') });
      const error = await rejects(fleet.createDispatch(dispatcher, { vehicleId: car2.id, driverId: driver.id, ...range('2026-12-07', '09:00', '11:00') }), 409, /Tài xế/);
      expect((error.getResponse() as unknown as CalendarFleetConflict).resource).toBe('driver');
      const moved = await fleet.updateDispatch(dispatcher, first.id, { vehicleId: car1.id, driverId: driver.id, ...range('2026-12-07', '08:30', '10:30'), destination: 'Dời giờ' });
      expect(moved.destination).toBe('Dời giờ');
    });

    it('huỷ lịch thì xe và tài xế được giải phóng; lịch đã huỷ không sửa được', async () => {
      const vehicle = await addVehicle();
      const first = await fleet.createDispatch(dispatcher, { vehicleId: vehicle.id, ...range('2026-12-07', '08:00', '10:00') });
      await fleet.cancelDispatch(dispatcher, first.id);
      await expect(fleet.createDispatch(dispatcher, { vehicleId: vehicle.id, ...range('2026-12-07', '08:00', '10:00') })).resolves.toBeDefined();
      await rejects(fleet.updateDispatch(dispatcher, first.id, { vehicleId: vehicle.id, ...range('2026-12-07', '12:00', '13:00') }), 404);
      await rejects(fleet.cancelDispatch(dispatcher, first.id), 404);
    });

    it('kiểm đầu vào: giờ về sau giờ đi, quá 31 ngày, quá số chỗ, tài xế ngừng làm việc', async () => {
      const vehicle = await addVehicle('A-1', 4);
      await rejects(fleet.createDispatch(dispatcher, { vehicleId: vehicle.id, ...range('2026-12-07', '10:00', '09:00') }), 400, /sau giờ đi/);
      await rejects(fleet.createDispatch(dispatcher, { vehicleId: vehicle.id, startAt: local('2026-12-01'), endAt: local('2027-02-01') }), 400, /tối đa 31 ngày/);
      await rejects(fleet.createDispatch(dispatcher, { vehicleId: vehicle.id, ...range('2026-12-07', '08:00', '10:00'), passengers: 9 }), 400, /chỉ có 4 chỗ/);
      const driver = await addDriver();
      await fleet.saveDriver(manager, { userId: ids.driverUser, active: false }, driver.id);
      await rejects(fleet.createDispatch(dispatcher, { vehicleId: vehicle.id, driverId: driver.id, ...range('2026-12-07', '08:00', '10:00') }), 400, /ngừng làm việc/);
    });

    it('hai người điều cùng lúc vào một xe, một giờ: chỉ một lịch được ghi', async () => {
      const vehicle = await addVehicle();
      const results = await Promise.allSettled(
        [dispatcher, manager, dispatcher, manager].map((who) => fleet.createDispatch(who, { vehicleId: vehicle.id, ...range('2026-12-07', '08:00', '10:00') })),
      );
      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      expect((await fleet.dispatches(staff, { from: local('2026-12-07', '00:00'), to: local('2026-12-08', '00:00') })).dispatches).toHaveLength(1);
    });
  });

  describe('nhiều khoảng thời gian một lượt', () => {
    const common = { destination: 'Tây Ninh', projects: [{ id: randomUUID(), code: 'DA-1', name: 'A' }] };
    const periods = [
      { startAt: local('2026-12-03', '07:00'), endAt: local('2026-12-05', '19:00') },
      { startAt: local('2026-12-10', '07:00'), endAt: local('2026-12-12', '19:00') },
    ];

    it('tạo mỗi khoảng một lịch điều xe, cùng xe, tài xế, nơi đến, dự án', async () => {
      const vehicle = await addVehicle();
      const driver = await addDriver();
      const { dispatches } = await fleet.createDispatches(dispatcher, { vehicleId: vehicle.id, driverId: driver.id, ...common, periods });
      expect(dispatches).toHaveLength(2);
      expect(dispatches.map((item) => [item.startAt, item.endAt])).toEqual(periods.map((period) => [period.startAt, period.endAt]));
      for (const item of dispatches) expect(item).toMatchObject({ vehicleId: vehicle.id, driverId: driver.id, destination: 'Tây Ninh' });
      expect(dispatches[0]?.projects).toHaveLength(1);
    });

    it('tất cả hoặc không: một khoảng trùng giờ thì không khoảng nào được lưu, lỗi nói rõ khoảng nào', async () => {
      const vehicle = await addVehicle();
      await fleet.createDispatch(dispatcher, { vehicleId: vehicle.id, startAt: local('2026-12-11', '08:00'), endAt: local('2026-12-11', '09:00') });
      const error = await rejects(fleet.createDispatches(dispatcher, { vehicleId: vehicle.id, periods }), 409, /Khoảng thời gian 2:/);
      expect((error.getResponse() as unknown as CalendarFleetConflict).code).toBe('FLEET_CONFLICT');
      const left = await fleet.dispatches(staff, { from: local('2026-12-01', '00:00'), to: local('2026-12-31', '00:00') });
      expect(left.dispatches).toHaveLength(1);
    });

    it('hai khoảng chồng nhau trong cùng lượt bị chặn', async () => {
      const vehicle = await addVehicle();
      await rejects(
        fleet.createDispatches(dispatcher, {
          vehicleId: vehicle.id,
          periods: [
            { startAt: local('2026-12-03', '08:00'), endAt: local('2026-12-03', '12:00') },
            { startAt: local('2026-12-03', '11:00'), endAt: local('2026-12-03', '15:00') },
          ],
        }),
        409,
        /Khoảng thời gian 2/,
      );
    });

    it('kiểm đầu vào: cần ít nhất một khoảng, tối đa 20, mỗi khoảng hợp lệ; cần quyền điều xe', async () => {
      const vehicle = await addVehicle();
      await rejects(fleet.createDispatches(dispatcher, { vehicleId: vehicle.id, periods: [] }), 400, /ít nhất một khoảng/);
      const many = Array.from({ length: 21 }, (_, index) => ({ startAt: local('2026-12-01', '08:00').replace(/.{10}T/, `2027-01-${String(index + 1).padStart(2, '0')}T`), endAt: local('2026-12-01', '09:00').replace(/.{10}T/, `2027-01-${String(index + 1).padStart(2, '0')}T`) }));
      await rejects(fleet.createDispatches(dispatcher, { vehicleId: vehicle.id, periods: many }), 400, /tối đa 20 khoảng/);
      await rejects(fleet.createDispatches(dispatcher, { vehicleId: vehicle.id, periods: [{ startAt: local('2026-12-03', '10:00'), endAt: local('2026-12-03', '09:00') }] }), 400, /Khoảng thời gian 1: Giờ về phải sau giờ đi/);
      await rejects(fleet.createDispatches(staff, { vehicleId: vehicle.id, periods }), 403);
    });
  });

  describe('gán dự án', () => {
    const P1 = { id: randomUUID(), code: 'DA-001', name: 'Dự án Tây Ninh' };
    const P2 = { id: randomUUID(), code: 'DA-002', name: 'Dự án Bình Dương' };

    it('gán nhiều dự án (bản chụp mã, tên); trùng id chỉ giữ một; sửa được; rỗng là bỏ hết', async () => {
      const vehicle = await addVehicle();
      const made = await fleet.createDispatch(dispatcher, { vehicleId: vehicle.id, ...range('2026-12-07', '08:00', '10:00'), projects: [P1, P2, { ...P1, name: 'Trùng' }] });
      expect(made.projects).toEqual([P1, P2]);
      const edited = await fleet.updateDispatch(dispatcher, made.id, { vehicleId: vehicle.id, ...range('2026-12-07', '08:00', '10:00'), projects: [{ id: P2.id, name: 'Chỉ có tên' }] });
      expect(edited.projects).toEqual([{ id: P2.id, code: '', name: 'Chỉ có tên' }]);
      const cleared = await fleet.updateDispatch(dispatcher, made.id, { vehicleId: vehicle.id, ...range('2026-12-07', '08:00', '10:00'), projects: [] });
      expect(cleared.projects).toEqual([]);
    });

    it('từ chối dự án sai dạng và quá 20 dự án', async () => {
      const vehicle = await addVehicle();
      const base = { vehicleId: vehicle.id, ...range('2026-12-07', '08:00', '10:00') };
      await rejects(fleet.createDispatch(dispatcher, { ...base, projects: [{ id: 'khong-phai-uuid' }] }), 400, /Dự án không hợp lệ/);
      await rejects(fleet.createDispatch(dispatcher, { ...base, projects: Array.from({ length: 21 }, () => ({ id: randomUUID() })) }), 400, /tối đa 20 dự án/);
    });
  });

  describe('thông báo cho tài xế và người đặt xe', () => {
    /** Các thông báo chuyến (outbox) của một lịch điều xe, cũ trước: "vai:loại:người nhận". */
    const sent = async (dispatchId: string) =>
      (await pool.query(`SELECT payload FROM integration_schema.outbox_events WHERE event_type = 'core.calendar-fleet.trip-notified' AND aggregate_id = $1 ORDER BY occurred_at, id`, [dispatchId])).rows.map(
        (row) => row.payload.payload as { audience: string; kind: string; recipientUserIds: string[]; changes: string[]; deepLink: string; periodCount: number },
      );
    const brief = (rows: Awaited<ReturnType<typeof sent>>) => rows.map((row) => `${row.audience}:${row.kind}:${row.recipientUserIds.map((id) => (id === ids.driverUser ? 'tai-xe' : id === ids.driver2 ? 'tai-xe-2' : id === ids.staff ? 'nguoi-dat' : id)).join(',')}`);
    const addDriver2 = () => fleet.saveDriver(manager, { userId: ids.driver2 });

    it('điều xe có tài xế (có tài khoản): tài xế nhận "được điều", người đặt nhận "xe đã điều"; mở thẳng chuyến', async () => {
      const vehicle = await addVehicle();
      const driver = await addDriver();
      const made = await fleet.createDispatch(dispatcher, { vehicleId: vehicle.id, driverId: driver.id, requesterUserId: ids.staff, ...range('2026-12-07', '08:00', '17:00'), destination: 'Tây Ninh' });
      const rows = await sent(made.id);
      expect(brief(rows).sort()).toEqual(['driver:assigned:tai-xe', 'requester:assigned:nguoi-dat']);
      expect(rows.find((row) => row.audience === 'driver')?.deepLink).toBe(`/calendar?dispatch=${made.id}&at=${encodeURIComponent(made.startAt)}`);
    });

    it('tài xế chỉ có tên (không tài khoản) hoặc chuyến không có tài xế: bỏ qua êm, điều xe vẫn thành công', async () => {
      const vehicle = await addVehicle();
      const named = await fleet.saveDriver(manager, { name: 'Bác Tư' });
      const made = await fleet.createDispatch(dispatcher, { vehicleId: vehicle.id, driverId: named.id, ...range('2026-12-07', '08:00', '17:00') });
      expect(await sent(made.id)).toEqual([]);
      const none = await fleet.createDispatch(dispatcher, { vehicleId: vehicle.id, ...range('2026-12-08', '08:00', '17:00') });
      expect(await sent(none.id)).toEqual([]);
    });

    it('người điều chính là tài xế thì không tự báo cho mình', async () => {
      const vehicle = await addVehicle();
      const driver = await addDriver();
      const self = principal('driverUser', ['core.calendar.read']);
      const made = await fleet.createDispatch(self, { vehicleId: vehicle.id, driverId: driver.id, ...range('2026-12-07', '08:00', '17:00') });
      expect(await sent(made.id)).toEqual([]);
    });

    it('điều theo lô: tài xế nhận một thông báo cho cả lượt, không phải mỗi khoảng một cái', async () => {
      const vehicle = await addVehicle();
      const driver = await addDriver();
      const { dispatches } = await fleet.createDispatches(dispatcher, { vehicleId: vehicle.id, driverId: driver.id, periods: [range('2026-12-21', '08:00', '10:00'), range('2026-12-22', '08:00', '10:00')] });
      const rows = await sent((dispatches[0] as { id: string }).id);
      expect(brief(rows)).toEqual(['driver:assigned:tai-xe']);
      expect(rows[0]?.periodCount).toBe(2);
      expect(await sent((dispatches[1] as { id: string }).id)).toEqual([]);
    });

    it('sửa: đổi giờ báo "đã đổi"; sửa số người và ghi chú thì không báo; đổi tài xế báo cả người cũ lẫn người mới', async () => {
      const vehicle = await addVehicle();
      const driver = await addDriver();
      const driver2 = await addDriver2();
      const base = { vehicleId: vehicle.id, driverId: driver.id, requesterUserId: ids.staff, destination: 'Tây Ninh' };
      const made = await fleet.createDispatch(dispatcher, { ...base, ...range('2026-12-07', '08:00', '17:00') });
      await fleet.updateDispatch(dispatcher, made.id, { ...base, ...range('2026-12-07', '08:00', '17:00'), passengers: 2, note: 'mang giấy tờ' });
      expect(await sent(made.id)).toHaveLength(2);
      await fleet.updateDispatch(dispatcher, made.id, { ...base, ...range('2026-12-07', '09:00', '17:00') });
      let rows = await sent(made.id);
      expect(brief(rows).slice(2).sort()).toEqual(['driver:changed:tai-xe', 'requester:changed:nguoi-dat']);
      expect(rows.slice(2).every((row) => row.changes.join() === 'giờ đi')).toBe(true);
      await fleet.updateDispatch(dispatcher, made.id, { ...base, driverId: driver2.id, ...range('2026-12-07', '09:00', '17:00') });
      rows = await sent(made.id);
      expect(brief(rows).slice(4).sort()).toEqual(['driver:assigned:tai-xe-2', 'driver:released:tai-xe', 'requester:changed:nguoi-dat']);
    });

    it('huỷ chuyến: tài xế và người đặt nhận "đã huỷ"', async () => {
      const vehicle = await addVehicle();
      const driver = await addDriver();
      const made = await fleet.createDispatch(dispatcher, { vehicleId: vehicle.id, driverId: driver.id, requesterUserId: ids.staff, ...range('2026-12-07', '08:00', '17:00') });
      await fleet.cancelDispatch(dispatcher, made.id);
      expect(brief(await sent(made.id)).slice(2).sort()).toEqual(['driver:cancelled:tai-xe', 'requester:cancelled:nguoi-dat']);
    });

    it('điều xe thất bại (trùng giờ) thì không để lại thông báo', async () => {
      const vehicle = await addVehicle();
      const driver = await addDriver();
      await fleet.createDispatch(dispatcher, { vehicleId: vehicle.id, driverId: driver.id, ...range('2026-12-07', '08:00', '17:00') });
      const count = async () => Number((await pool.query(`SELECT count(*)::int AS n FROM integration_schema.outbox_events WHERE event_type = 'core.calendar-fleet.trip-notified'`)).rows[0].n);
      const before = await count();
      await rejects(fleet.createDispatch(dispatcher, { vehicleId: vehicle.id, driverId: driver.id, ...range('2026-12-07', '09:00', '10:00') }), 409);
      expect(await count()).toBe(before);
    });
  });

  describe('hiện trên tab Lịch (nguồn "Điều xe")', () => {
    const WINDOW = { from: local('2026-12-01', '00:00'), to: local('2026-12-31', '00:00') };

    it('mọi người xem được Lịch đều thấy lịch điều xe: tiêu đề có biển số, nơi đến, tài xế; mã dự án ở nhãn; màu theo cấu hình', async () => {
      const vehicle = await addVehicle();
      const driver = await addDriver();
      const made = await fleet.createDispatch(dispatcher, {
        vehicleId: vehicle.id,
        driverId: driver.id,
        ...range('2026-12-07', '08:00', '17:00'),
        destination: 'Nhà máy Tây Ninh',
        projects: [{ id: randomUUID(), code: 'DA-001', name: 'Dự án A' }, { id: randomUUID(), code: 'DA-002', name: 'Dự án B' }],
      });
      const { items } = await calendar.items(staff, WINDOW);
      const item = items.find((entry) => entry.source === 'DISPATCH');
      expect(item).toMatchObject({
        key: `DISPATCH:${made.id}`,
        refId: made.id,
        title: '51A-123.45 · Nhà máy Tây Ninh · Nguyễn Văn Tài',
        typeName: 'Dự án: DA-001, DA-002',
        color: '#14b8a6',
        masked: false,
        allDay: false,
      });
    });

    it('lọc theo nguồn; tắt nguồn "Điều xe" trong cấu hình thì không còn hiện; lịch đã huỷ không hiện', async () => {
      const vehicle = await addVehicle();
      const made = await fleet.createDispatch(dispatcher, { vehicleId: vehicle.id, ...range('2026-12-07', '08:00', '10:00') });
      expect((await calendar.items(staff, { ...WINDOW, sources: 'EVENT' })).items.filter((entry) => entry.source === 'DISPATCH')).toHaveLength(0);
      expect((await calendar.items(staff, { ...WINDOW, sources: 'DISPATCH' })).items).toHaveLength(1);
      await calendar.updateSettings(manager, { feeds: [{ source: 'LEAVE', enabled: true, color: '#f59e0b' }, { source: 'TRIP', enabled: true, color: '#0ea5e9' }, { source: 'BIRTHDAY', enabled: true, color: '#ec4899' }, { source: 'HOLIDAY', enabled: true, color: '#ef4444' }, { source: 'DISPATCH', enabled: false, color: '#14b8a6' }] });
      expect((await calendar.items(staff, WINDOW)).items.filter((entry) => entry.source === 'DISPATCH')).toHaveLength(0);
      await calendar.updateSettings(manager, { feeds: [{ source: 'DISPATCH', enabled: true, color: '#112233' }] });
      expect((await calendar.items(staff, WINDOW)).items.find((entry) => entry.source === 'DISPATCH')?.color).toBe('#112233');
      await fleet.cancelDispatch(dispatcher, made.id);
      expect((await calendar.items(staff, WINDOW)).items.filter((entry) => entry.source === 'DISPATCH')).toHaveLength(0);
    });
  });
});
