import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import {
  CORE_CALENDAR_CANCELLED_EVENT,
  CORE_CALENDAR_INVITED_EVENT,
  CORE_CALENDAR_REMINDER_EVENT,
  CORE_CALENDAR_RESPONDED_EVENT,
  CORE_CALENDAR_UPDATED_EVENT,
  type CalendarEvent,
  type CalendarRoomConflict,
  type CoreCalendarEventPayload,
  type HrmCalendarFeed,
  type HrmCalendarPending,
  type SaveCalendarEventRequest,
} from '@enterprise-platform/contracts-calendar';
import { TENANT_ADMIN_ROLE, type TenantUserPrincipal } from '@enterprise-platform/contracts-identity';
import { TENANT_CORE_MIGRATIONS } from '@enterprise-platform/platform-entitlement/migrations';
import { Pool, type PoolClient } from 'pg';
import { sweepCalendarReminders } from './calendar-reminders.js';
import { CalendarService, type CalendarDatabases } from './calendar.service.js';
import type { HrmCalendarFeedClient } from './hrm-calendar-feed.js';

const integration = process.env.CORE_CALENDAR_TEST_ADMIN_URL ? describe : describe.skip;
const TENANT = '11111111-1111-4111-8111-111111111111';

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

class FakeHrm implements HrmCalendarFeedClient {
  feed: HrmCalendarFeed | null = { leaves: [], trips: [], birthdays: [], holidays: [] };
  throws = false;
  readonly calls: { from: string; to: string; userIds: readonly string[] }[] = [];
  async read(_tenantId: string, query: { from: string; to: string; userIds: readonly string[] }) {
    this.calls.push(query);
    if (this.throws) throw new Error('HRM hỏng');
    return this.feed;
  }
  pending: HrmCalendarPending | null = { leaves: [], trips: [] };
  readonly pendingCalls: { from: string; to: string; userIds: readonly string[] }[] = [];
  async readPending(_tenantId: string, query: { from: string; to: string; userIds: readonly string[] }) {
    this.pendingCalls.push(query);
    if (this.throws) throw new Error('HRM hỏng');
    return this.pending;
  }
}

/** Giờ địa phương (UTC+7) -> ISO UTC. */
function local(date: string, time = '09:00'): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const [hh, mm] = time.split(':').map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1, d, hh - 7, mm)).toISOString();
}

const WINDOW = { from: local('2026-12-01', '00:00'), to: local('2027-01-31', '00:00') };

integration('Lịch biểu của core (PostgreSQL)', () => {
  const databaseName = `core_calendar_test_${randomUUID().replace(/-/g, '')}`;
  let admin: Pool;
  let pool: Pool;
  let hrm: FakeHrm;
  let calendar: CalendarService;

  const ids = {
    gd: randomUUID(), // giám đốc
    tp: randomUUID(), // trưởng phòng kinh doanh
    nv: randomUUID(), // nhân viên kinh doanh (báo cáo cho tp)
    nv2: randomUUID(), // nhân viên kinh doanh thứ hai
    kt: randomUUID(), // nhân viên kỹ thuật (không thuộc tp)
    admin: randomUUID(), // có core.calendar.settings và core.calendar.event.manage
    viewer: randomUUID(), // có core.calendar.view_all
    off: randomUUID(), // đã nghỉ
  };
  const names: Record<keyof typeof ids, string> = {
    gd: 'Giám Đốc',
    tp: 'Trưởng Phòng',
    nv: 'Nhân Viên Một',
    nv2: 'Nhân Viên Hai',
    kt: 'Kỹ Thuật',
    admin: 'Quản Trị Lịch',
    viewer: 'Người Xem Hết',
    off: 'Người Đã Nghỉ',
  };

  /** Quyền mặc định của vai trò "Nhân viên mặc định" (migration 0021). */
  const BASE = ['core.calendar.read', 'core.calendar.create', 'core.calendar.room.book', 'core.calendar.view_team'];
  const principal = (key: keyof typeof ids, extra: string[] = [], base: string[] = BASE): TenantUserPrincipal => ({
    kind: 'tenant-user',
    userId: ids[key],
    sessionId: randomUUID(),
    email: `${key}@test.local`,
    displayName: names[key],
    roles: [],
    permissions: [...base, ...extra],
    tenantId: TENANT,
    tenantSlug: 'test',
    membershipId: ids[key],
  });
  const gd = principal('gd');
  const tp = principal('tp');
  const nv = principal('nv');
  const nv2 = principal('nv2');
  const kt = principal('kt');
  const manager = principal('admin', ['core.calendar.settings', 'core.calendar.event.manage']);
  const viewAll = principal('viewer', ['core.calendar.view_all']);
  /** Chỉ xem và tạo lịch, không có đặt phòng, không xem cấp dưới. */
  const plain = (key: keyof typeof ids = 'tp') => principal(key, [], ['core.calendar.read', 'core.calendar.create']);
  const only = (key: keyof typeof ids, actions: string[]) => principal(key, [], actions);

  const outbox = async (type: string) =>
    (
      await pool.query<{ payload: { payload: CoreCalendarEventPayload; type: string; tenantId: string } }>(
        `SELECT payload FROM integration_schema.outbox_events WHERE event_type = $1 ORDER BY occurred_at, id`,
        [type],
      )
    ).rows.map((row) => row.payload);
  const clearOutbox = () => pool.query('DELETE FROM integration_schema.outbox_events');
  const clearEvents = async () => {
    await pool.query('DELETE FROM core_schema.calendar_events');
    await clearOutbox();
  };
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

  const eventBody = (overrides: Partial<SaveCalendarEventRequest> = {}): SaveCalendarEventRequest => ({
    title: 'Họp giao ban',
    startAt: local('2026-12-07', '09:00'),
    endAt: local('2026-12-07', '10:00'),
    ...overrides,
  });
  const items = (who: TenantUserPrincipal, query: Record<string, unknown> = {}) =>
    calendar.items(who, { ...WINDOW, ...query }).then((r) => r.items);

  async function insertNode(id: string, treeId: string, category: 'unit' | 'position', code: string, name: string, extra: { parentId?: string; reportsTo?: string; head?: string } = {}) {
    await pool.query(
      `INSERT INTO core_schema.organization_nodes (id, tree_id, parent_id, category, code, name, reports_to_position_id, head_position_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [id, treeId, extra.parentId ?? null, category, code, name, extra.reportsTo ?? null, extra.head ?? null],
    );
  }
  async function assign(userId: string, nodeId: string, isPrimary = true) {
    await pool.query(
      `INSERT INTO core_schema.organization_node_assignments (id, node_id, user_id, is_primary) VALUES ($1, $2, $3, $4)`,
      [randomUUID(), nodeId, userId, isPrimary],
    );
  }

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
    // Chạy lại toàn bộ core không được lỗi (identity chạy lại khi tạo tenant).
    for (const migration of TENANT_CORE_MIGRATIONS.slice(-1)) await pool.query(await readFile(resolve(root, migration.path), 'utf8'));

    for (const [key, id] of Object.entries(ids) as [keyof typeof ids, string][]) {
      await pool.query(
        `INSERT INTO core_schema.users (id, username, full_name, email, password_hash, status, is_active)
         VALUES ($1, $2, $3, $2, 'x', $4, $5)`,
        [id, `${key}@test.local`, names[key], key === 'off' ? 'disabled' : 'active', key !== 'off'],
      );
    }
    /*
     * Công ty
     *  ├─ Giám đốc (position)                       gd
     *  ├─ Khối Kinh doanh (unit, head = TP KD)
     *  │    ├─ TP Kinh doanh (position)  -> GĐ     tp
     *  │    └─ NV Kinh doanh (position)  -> TP KD  nv, nv2
     *  └─ Khối Kỹ thuật (unit, head = TP KT bỏ trống)
     *       └─ NV Kỹ thuật (position)    -> GĐ     kt
     */
    const tree = randomUUID();
    await pool.query(`INSERT INTO core_schema.organization_trees (id, code, name, is_primary) VALUES ($1, 'main', 'Sơ đồ', true)`, [tree]);
    const n = { company: randomUUID(), gd: randomUUID(), kd: randomUUID(), tpKd: randomUUID(), nvKd: randomUUID(), kt: randomUUID(), nvKt: randomUUID() };
    await insertNode(n.company, tree, 'unit', 'cty', 'Công ty');
    await insertNode(n.gd, tree, 'position', 'gd', 'Giám đốc', { parentId: n.company });
    await insertNode(n.kd, tree, 'unit', 'kd', 'Khối Kinh doanh', { parentId: n.company });
    await insertNode(n.tpKd, tree, 'position', 'tp-kd', 'Trưởng phòng Kinh doanh', { parentId: n.kd, reportsTo: n.gd });
    await pool.query('UPDATE core_schema.organization_nodes SET head_position_id = $2 WHERE id = $1', [n.kd, n.tpKd]);
    await insertNode(n.nvKd, tree, 'position', 'nv-kd', 'Nhân viên Kinh doanh', { parentId: n.kd, reportsTo: n.tpKd });
    await insertNode(n.kt, tree, 'unit', 'kt', 'Khối Kỹ thuật', { parentId: n.company });
    await insertNode(n.nvKt, tree, 'position', 'nv-kt', 'Nhân viên Kỹ thuật', { parentId: n.kt, reportsTo: n.gd });
    await assign(ids.gd, n.gd);
    await assign(ids.tp, n.tpKd);
    await assign(ids.nv, n.nvKd);
    await assign(ids.nv2, n.nvKd);
    await assign(ids.kt, n.nvKt);

    hrm = new FakeHrm();
    calendar = new CalendarService(new TestDatabases(pool) as unknown as CalendarDatabases, hrm);
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      await admin.end();
    }
  }, 60_000);

  beforeEach(async () => {
    await clearEvents();
    hrm.feed = { leaves: [], trips: [], birthdays: [], holidays: [] };
    hrm.throws = false;
    hrm.calls.length = 0;
    hrm.pending = { leaves: [], trips: [] };
    hrm.pendingCalls.length = 0;
    await pool.query('DELETE FROM core_schema.calendar_rooms');
    await pool.query('DELETE FROM core_schema.calendar_tools');
    await pool.query("DELETE FROM core_schema.calendar_event_types WHERE NOT builtin");
    await pool.query('DELETE FROM core_schema.calendar_attendee_groups');
    await pool.query("UPDATE core_schema.calendar_settings SET default_reminder_minutes = '{15}', everyone_can_book_rooms = true, day_start = '07:00', day_end = '19:00'");
    await pool.query("UPDATE core_schema.calendar_feed_settings SET enabled = true");
  });

  describe('migration và cấu hình', () => {
    it('có sẵn 4 loại lịch, 5 nguồn tự động bật (gồm Điều xe) và cấu hình mặc định', async () => {
      const settings = await calendar.settings(nv);
      expect(settings.eventTypes.map((t) => t.name)).toEqual(['Họp', 'Công việc', 'Đào tạo', 'Khác']);
      expect(settings.eventTypes.every((t) => t.builtin && t.active)).toBe(true);
      expect(settings.feeds.map((f) => [f.source, f.enabled])).toEqual([
        ['LEAVE', true],
        ['TRIP', true],
        ['BIRTHDAY', true],
        ['HOLIDAY', true],
        ['DISPATCH', true],
      ]);
      expect(settings).toMatchObject({ defaultReminderMinutes: [15], everyoneCanBookRooms: true, dayStart: '07:00', dayEnd: '19:00', rooms: [], tools: [] });
    });

    it('chỉ người có core.calendar.settings mới đổi cấu hình', async () => {
      await rejects(calendar.updateSettings(nv, { dayStart: '08:00' }), 403, /quyền/);
      await rejects(calendar.saveRoom(nv, { name: 'Phòng A' }), 403);
      await rejects(calendar.saveTool(nv, { name: 'Micro' }), 403);
      await rejects(calendar.saveEventType(nv, { name: 'X', color: '#112233' }), 403);
      const updated = await calendar.updateSettings(manager, {
        dayStart: '08:00',
        dayEnd: '18:00',
        defaultReminderMinutes: [30, 10],
        everyoneCanBookRooms: false,
        feeds: [{ source: 'LEAVE', enabled: false, color: '#112233' }],
      });
      expect(updated).toMatchObject({ dayStart: '08:00', dayEnd: '18:00', defaultReminderMinutes: [30, 10], everyoneCanBookRooms: false });
      expect(updated.feeds.find((f) => f.source === 'LEAVE')).toEqual({ source: 'LEAVE', enabled: false, color: '#112233' });
      await rejects(calendar.updateSettings(manager, { dayStart: '19:00', dayEnd: '08:00' }), 400, /trước/);
      await rejects(calendar.updateSettings(manager, { dayStart: '8h' }), 400);
      await rejects(calendar.updateSettings(manager, { feeds: [{ source: 'EVENT' as never, enabled: true, color: '#112233' }] }), 400);
    });

    it('loại lịch: thêm, sửa; loại có sẵn không xoá/tắt; loại đang dùng chỉ bị tắt', async () => {
      const created = await calendar.saveEventType(manager, { name: 'Tiếp khách', color: '#abcdef' });
      expect(created).toMatchObject({ name: 'Tiếp khách', color: '#abcdef', builtin: false, active: true });
      const renamed = await calendar.saveEventType(manager, { name: 'Tiếp khách VIP', color: '#abcdef' }, created.id);
      expect(renamed.name).toBe('Tiếp khách VIP');
      const builtin = (await calendar.settings(nv)).eventTypes.find((t) => t.name === 'Họp');
      await rejects(calendar.deleteEventType(manager, builtin?.id as string), 400, /có sẵn/);
      await rejects(calendar.saveEventType(manager, { name: 'Họp', color: '#112233', active: false }, builtin?.id), 400);
      const renamedBuiltin = await calendar.saveEventType(manager, { name: 'Cuộc họp', color: '#112233' }, builtin?.id);
      expect(renamedBuiltin).toMatchObject({ name: 'Cuộc họp', builtin: true });
      await calendar.saveEventType(manager, { name: 'Họp', color: '#2563eb' }, builtin?.id);

      await calendar.createEvent(nv, eventBody({ typeId: created.id }));
      await calendar.deleteEventType(manager, created.id);
      expect((await calendar.settings(nv)).eventTypes.find((t) => t.id === created.id)).toMatchObject({ active: false });
      await rejects(calendar.createEvent(nv, eventBody({ typeId: created.id })), 400, /Loại lịch/);
      const unused = await calendar.saveEventType(manager, { name: 'Tạm', color: '#abcdef' });
      await calendar.deleteEventType(manager, unused.id);
      expect((await calendar.settings(nv)).eventTypes.find((t) => t.id === unused.id)).toBeUndefined();
      await rejects(calendar.saveEventType(manager, { name: '', color: '#abcdef' }), 400);
      await rejects(calendar.saveEventType(manager, { name: 'Sai màu', color: 'red' }), 400, /#rrggbb/);
    });

    it('phòng họp và công cụ: thêm, sửa, ẩn khi đã có lịch dùng, xoá khi chưa dùng', async () => {
      const room = await calendar.saveRoom(manager, { name: 'Phòng họp lớn', location: 'Tầng 3', capacity: 20, equipment: ['Máy chiếu', 'TV', 'Máy chiếu'], color: '#ff0000', note: 'Ghi chú' });
      expect(room).toMatchObject({ name: 'Phòng họp lớn', capacity: 20, equipment: ['Máy chiếu', 'TV'], active: true });
      const edited = await calendar.saveRoom(manager, { name: 'Phòng họp lớn A', capacity: 25 }, room.id);
      expect(edited).toMatchObject({ name: 'Phòng họp lớn A', capacity: 25, color: '#0ea5e9' });
      await calendar.createEvent(nv, eventBody({ roomId: room.id }));
      await calendar.deleteRoom(manager, room.id);
      expect((await calendar.settings(nv)).rooms.find((r) => r.id === room.id)).toMatchObject({ active: false });
      const spare = await calendar.saveRoom(manager, { name: 'Phòng nhỏ' });
      await calendar.deleteRoom(manager, spare.id);
      expect((await calendar.settings(nv)).rooms.find((r) => r.id === spare.id)).toBeUndefined();
      await rejects(calendar.saveRoom(manager, { name: 'Phòng', capacity: 0 }), 400);

      const tool = await calendar.saveTool(manager, { name: 'Micro không dây' });
      expect(tool).toMatchObject({ name: 'Micro không dây', active: true });
      expect(await calendar.saveTool(manager, { name: 'Micro', active: false }, tool.id)).toMatchObject({ name: 'Micro', active: false });
      await calendar.deleteTool(manager, tool.id);
      expect((await calendar.settings(nv)).tools).toEqual([]);
      await rejects(calendar.deleteTool(manager, randomUUID()), 404);
    });
  });

  describe('migration 0021: quyền mặc định', () => {
    const roleActions = async () =>
      (
        await pool.query<{ action_key: string }>(
          `SELECT pa.action_key FROM core_schema.roles r
             JOIN core_schema.role_permissions rp ON rp.role_id = r.id
             JOIN core_schema.permission_actions pa ON pa.permission_id = rp.permission_id
            WHERE r.key = 'tenant-user' AND pa.action_key LIKE 'core.calendar.%' ORDER BY pa.action_key`,
        )
      ).rows.map((row) => row.action_key);

    it('vai trò Nhân viên mặc định có read, create, room.book, view_team; không có view_all, event.manage, settings', async () => {
      expect(await roleActions()).toEqual([
        'core.calendar.create',
        'core.calendar.read',
        'core.calendar.room.book',
        'core.calendar.view_team',
      ]);
    });

    it('chạy lại không tạo thêm và không cấp lại gói đã bị quản trị gỡ', async () => {
      const root = resolve(process.cwd(), '../../../migrations');
      const sql = await readFile(resolve(root, 'tenant/core/0021-calendar-default-permissions.sql'), 'utf8');
      await pool.query(sql);
      expect(await roleActions()).toHaveLength(4);
      const bundles = await pool.query("SELECT count(*)::int AS n FROM core_schema.permissions WHERE name = 'Lịch biểu (mặc định)'");
      expect(bundles.rows[0].n).toBe(1);
      await pool.query("DELETE FROM core_schema.role_permissions WHERE permission_id = 'a1000000-0000-4000-8000-000000000021'");
      await pool.query(sql);
      expect(await roleActions()).toEqual([]);
      await pool.query(
        `INSERT INTO core_schema.role_permissions(role_id, permission_id)
         SELECT r.id, 'a1000000-0000-4000-8000-000000000021' FROM core_schema.roles r WHERE r.key = 'tenant-user'`,
      );
      expect(await roleActions()).toHaveLength(4);
    });
  });

  describe('phạm vi xem', () => {
    it('nhân viên thường chỉ có chính mình', async () => {
      const scope = await calendar.scope(nv);
      expect(scope).toMatchObject({ selfUserId: ids.nv, canViewAll: false, canManage: false, canBookRooms: true });
      expect(scope.people.map((p) => p.userId)).toEqual([ids.nv]);
      expect(scope.people[0]).toMatchObject({ relation: 'SELF', positionName: 'Nhân viên Kinh doanh', unitName: 'Khối Kinh doanh' });
    });

    it('canCreate theo quyền tạo lịch: người chỉ xem thì false (giao diện ẩn nút Tạo lịch), người tạo được thì true', async () => {
      expect((await calendar.scope(only('nv', ['core.calendar.read']))).canCreate).toBe(false);
      expect((await calendar.scope(only('nv', ['core.calendar.create']))).canCreate).toBe(true);
      expect((await calendar.scope(nv)).canCreate).toBe(true);
    });

    it('quản lý có chính mình, cấp dưới (theo chuỗi) và thành viên đơn vị mình làm trưởng', async () => {
      const scope = await calendar.scope(tp);
      expect(scope.people[0]).toMatchObject({ userId: ids.tp, relation: 'SELF' });
      expect(scope.people.slice(1).map((p) => p.userId).sort()).toEqual([ids.nv, ids.nv2].sort());
      expect(scope.people.slice(1).every((p) => p.relation === 'SUBORDINATE')).toBe(true);
      // Giám đốc thấy cả cấp dưới gián tiếp (nv, nv2 qua tp) và trực tiếp (tp, kt).
      const boss = await calendar.scope(gd);
      expect(boss.people.map((p) => p.userId).sort()).toEqual([ids.gd, ids.tp, ids.nv, ids.nv2, ids.kt].sort());
    });

    it('view_all thấy mọi người đang hoạt động (không gồm người đã nghỉ); manage bật cờ canManage', async () => {
      const all = await calendar.scope(viewAll);
      expect(all.canViewAll).toBe(true);
      expect(all.people.map((p) => p.userId).sort()).toEqual(
        [ids.gd, ids.tp, ids.nv, ids.nv2, ids.kt, ids.admin, ids.viewer].sort(),
      );
      expect(all.people.find((p) => p.userId === ids.kt)?.relation).toBe('OTHER');
      expect((await calendar.scope(manager)).canManage).toBe(true);
    });

    it('canBookRooms theo cấu hình', async () => {
      await calendar.updateSettings(manager, { everyoneCanBookRooms: false });
      expect((await calendar.scope(plain('nv'))).canBookRooms).toBe(false);
      expect((await calendar.scope(nv)).canBookRooms).toBe(true); // có core.calendar.room.book
      await calendar.updateSettings(manager, { everyoneCanBookRooms: true });
      expect((await calendar.scope(plain('nv'))).canBookRooms).toBe(true);
      expect((await calendar.scope(only('nv', ['core.calendar.read']))).canBookRooms).toBe(false); // không tạo được lịch
    });

    it('cây đơn vị và người cho ô chọn người tham gia: ai cũng đọc được', async () => {
      const tree = await calendar.peopleTree(nv);
      expect(tree.units.map((u) => u.name).sort()).toEqual(['Công ty', 'Khối Kinh doanh', 'Khối Kỹ thuật']);
      const kd = tree.units.find((u) => u.name === 'Khối Kinh doanh');
      expect(kd?.parentId).toBe(tree.units.find((u) => u.name === 'Công ty')?.id);
      expect(tree.people.find((p) => p.userId === ids.tp)).toMatchObject({ positionName: 'Trưởng phòng Kinh doanh', unitId: kd?.id });
      expect(tree.people.some((p) => p.userId === ids.off)).toBe(false);
    });

    it('userIds ngoài phạm vi: 403; trong phạm vi: được xem', async () => {
      await rejects(items(nv, { userIds: ids.tp }), 403, /không có quyền xem/);
      await rejects(items(kt, { userIds: `${ids.kt},${ids.nv}` }), 403);
      await rejects(items(tp, { userIds: ids.kt }), 403);
      await expect(items(tp, { userIds: `${ids.nv},${ids.nv2}` })).resolves.toEqual([]);
      await expect(items(viewAll, { userIds: ids.kt })).resolves.toEqual([]);
      await rejects(items(nv, { userIds: 'khong-hop-le' }), 400);
    });

    it('khoảng thời gian bắt buộc và có giới hạn', async () => {
      await rejects(calendar.items(nv, {}), 400, /khoảng thời gian/);
      await rejects(calendar.items(nv, { from: WINDOW.to, to: WINDOW.from }), 400);
      await rejects(calendar.items(nv, { from: local('2026-01-01'), to: local('2028-01-01') }), 400, /tối đa/);
    });
  });

  describe('tạo lịch, xem theo người và che mặt', () => {
    it('lịch họp xuất hiện ở lịch của từng người tham gia; thông báo mời không gửi cho người tạo', async () => {
      const event = await calendar.createEvent(
        tp,
        eventBody({ attendeeUserIds: [ids.nv, ids.nv2], supportUserIds: [ids.kt], toolIds: [] }),
      );
      expect(event).toMatchObject({ title: 'Họp giao ban', canEdit: true, createdBy: ids.tp, createdByName: names.tp, mode: 'OFFLINE' });
      expect(event.attendees.map((a) => [a.userId, a.role, a.response]).sort()).toEqual(
        [
          [ids.tp, 'HOST', 'ACCEPTED'],
          [ids.nv, 'ATTENDEE', 'PENDING'],
          [ids.nv2, 'ATTENDEE', 'PENDING'],
          [ids.kt, 'SUPPORT', 'PENDING'],
        ].sort(),
      );
      for (const who of [nv, nv2, kt, tp]) {
        const mine = await items(who);
        expect(mine).toHaveLength(1);
        expect(mine[0]).toMatchObject({ source: 'EVENT', refId: event.id, title: 'Họp giao ban', masked: false, subjectUserId: who.userId, occurrenceStart: null });
        expect(mine[0]?.key).toBe(`EVENT:${event.id}:${who.userId}`);
      }
      // Xem nhiều người cùng lúc: cùng eventId, khác subjectUserId.
      const team = await items(tp, { userIds: `${ids.tp},${ids.nv}` });
      expect(team.map((i) => i.subjectUserId).sort()).toEqual([ids.nv, ids.tp].sort());

      const invited = await outbox(CORE_CALENDAR_INVITED_EVENT);
      expect(invited).toHaveLength(1);
      expect(invited[0]).toMatchObject({ tenantId: TENANT, type: CORE_CALENDAR_INVITED_EVENT });
      expect(invited[0]?.payload).toMatchObject({
        eventId: event.id,
        title: 'Họp giao ban',
        actorUserId: ids.tp,
        actorName: names.tp,
        mode: 'OFFLINE',
        roomName: null,
        deepLink: `/calendar?event=${event.id}`,
      });
      expect([...(invited[0]?.payload.recipientUserIds ?? [])].sort()).toEqual([ids.nv, ids.nv2, ids.kt].sort());
      expect(invited[0]?.payload.summary).toContain('Họp giao ban');
    });

    it('notify = false hoặc không có ai khác thì không ghi outbox', async () => {
      await calendar.createEvent(tp, eventBody({ attendeeUserIds: [ids.nv], notify: false }));
      await calendar.createEvent(tp, eventBody({ title: 'Việc riêng không mời ai' }));
      expect(await outbox(CORE_CALENDAR_INVITED_EVENT)).toHaveLength(0);
    });

    it('lịch ngoài khoảng xem thì không có; trong khoảng thì có', async () => {
      await calendar.createEvent(nv, eventBody({ startAt: local('2027-03-01'), endAt: local('2027-03-01', '10:00') }));
      expect(await items(nv)).toHaveLength(0);
      expect(await items(nv, { from: local('2027-03-01', '00:00'), to: local('2027-03-02', '00:00') })).toHaveLength(1);
    });

    it('lọc theo loại và nguồn', async () => {
      const meeting = (await calendar.settings(nv)).eventTypes.find((t) => t.name === 'Họp');
      const training = (await calendar.settings(nv)).eventTypes.find((t) => t.name === 'Đào tạo');
      await calendar.createEvent(nv, eventBody({ title: 'A', typeId: meeting?.id }));
      await calendar.createEvent(nv, eventBody({ title: 'B', typeId: training?.id, startAt: local('2026-12-08'), endAt: local('2026-12-08', '10:00') }));
      expect((await items(nv, { typeIds: training?.id })).map((i) => i.title)).toEqual(['B']);
      expect((await items(nv, { typeIds: `${meeting?.id},${training?.id}` })).map((i) => i.title)).toEqual(['A', 'B']);
      expect(await items(nv, { sources: 'LEAVE' })).toEqual([]);
      expect(await items(nv, { sources: 'EVENT' })).toHaveLength(2);
      await rejects(items(nv, { sources: 'KHAC' }), 400);
      const first = (await items(nv, { typeIds: training?.id }))[0];
      expect(first).toMatchObject({ typeName: 'Đào tạo', color: training?.color });
    });

    it('lịch riêng tư: chỉ người tạo thấy; người khác (kể cả quản lý, quản trị) chỉ thấy "Bận"; không ai được mời', async () => {
      const event = await calendar.createEvent(nv, eventBody({ title: 'Khám bệnh', isPrivate: true, attendeeUserIds: [ids.nv2, ids.tp], roomId: null }));
      expect(event.attendees.map((a) => a.userId)).toEqual([ids.nv]);
      expect(await outbox(CORE_CALENDAR_INVITED_EVENT)).toHaveLength(0);
      expect(await items(nv)).toMatchObject([{ title: 'Khám bệnh', masked: false, refId: event.id }]);
      // Quản lý trực tiếp, cấp trên gián tiếp và người xem mọi lịch đều chỉ thấy khung giờ bận.
      for (const viewer of [tp, gd, viewAll]) {
        expect(await items(viewer, { userIds: ids.nv })).toMatchObject([
          { title: 'Bận', masked: true, refId: null, roomName: null, typeName: null, link: null, subjectUserId: ids.nv },
        ]);
      }
      // Quản trị lịch chỉ sửa được lịch người khác, không có phạm vi xem người khác.
      await rejects(items(manager, { userIds: ids.nv }), 403);
      for (const viewer of [tp, viewAll, manager]) await rejects(calendar.event(viewer, event.id), 404);
      await rejects(calendar.updateEvent(manager, event.id, eventBody()), 404);
      await rejects(calendar.deleteEvent(manager, event.id), 404);
      expect((await calendar.event(nv, event.id)).title).toBe('Khám bệnh');
    });

    it('lịch ẩn danh: người tham gia thấy đủ, người ngoài chỉ thấy "Bận" và không mở được chi tiết', async () => {
      const event = await calendar.createEvent(nv, eventBody({ title: 'Việc nhạy cảm', isAnonymous: true, attendeeUserIds: [ids.nv2] }));
      expect((await items(nv2, { userIds: ids.nv2 }))[0]).toMatchObject({ title: 'Việc nhạy cảm', masked: false });
      // tp quản lý nv và nv2 nhưng không tham gia.
      const seenByManager = await items(tp, { userIds: `${ids.nv},${ids.nv2}` });
      expect(seenByManager).toHaveLength(2);
      expect(seenByManager.every((i) => i.masked && i.title === 'Bận' && i.refId === null)).toBe(true);
      await rejects(calendar.event(tp, event.id), 403);
      await rejects(calendar.event(viewAll, event.id), 403);
      expect((await calendar.event(nv2, event.id)).title).toBe('Việc nhạy cảm');
      // Người có core.calendar.event.manage mở và sửa được.
      expect((await calendar.event(manager, event.id)).canEdit).toBe(true);
    });

    it('lịch thường: mở được khi người tham gia nằm trong phạm vi xem, ngoài phạm vi thì 403', async () => {
      const event = await calendar.createEvent(nv, eventBody({ attendeeUserIds: [ids.nv2] }));
      expect((await calendar.event(tp, event.id)).canEdit).toBe(false);
      expect((await calendar.event(viewAll, event.id)).title).toBe('Họp giao ban');
      await rejects(calendar.event(kt, event.id), 403, /quyền xem/);
      expect((await calendar.event(nv2, event.id)).canEdit).toBe(false);
      await rejects(calendar.event(nv, randomUUID()), 404);
      await rejects(calendar.event(nv, 'abc'), 400);
    });

    it('người từ chối thì không còn bận vì lịch đó', async () => {
      const event = await calendar.createEvent(tp, eventBody({ attendeeUserIds: [ids.nv] }));
      expect(await items(nv)).toHaveLength(1);
      await calendar.respond(nv, event.id, { response: 'DECLINED' });
      expect(await items(nv)).toHaveLength(0);
      expect(await items(tp)).toHaveLength(1);
    });
  });

  describe('phân quyền theo action', () => {
    const none = only('nv', []);
    const readOnly = only('nv', ['core.calendar.read']);

    it('không có core.calendar.read thì mọi route xem đều 403 (kể cả khi có quyền khác không bao hàm read)', async () => {
      const event = await calendar.createEvent(nv, eventBody());
      for (const who of [none]) {
        await rejects(calendar.scope(who), 403, /xem Lịch biểu/);
        await rejects(calendar.peopleTree(who), 403);
        await rejects(calendar.items(who, WINDOW), 403);
        await rejects(calendar.roomBookings(who, WINDOW), 403);
        await rejects(calendar.settings(who), 403);
        await rejects(calendar.event(who, event.id), 403);
        await rejects(calendar.respond(who, event.id, { response: 'ACCEPTED' }), 403);
        await rejects(calendar.createEvent(who, eventBody()), 403);
        await rejects(calendar.groups(who), 403);
      }
    });

    it('chỉ có read: xem được lịch của mình và phản hồi, nhưng không tạo, sửa, xoá lịch hay nhóm', async () => {
      const event = await calendar.createEvent(tp, eventBody({ attendeeUserIds: [ids.nv] }));
      expect((await calendar.scope(readOnly)).people.map((p) => p.userId)).toEqual([ids.nv]);
      expect(await items(readOnly)).toHaveLength(1);
      expect((await calendar.respond(readOnly, event.id, { response: 'ACCEPTED' })).canEdit).toBe(false);
      await rejects(calendar.createEvent(readOnly, eventBody()), 403, /quyền tạo/);
      await rejects(calendar.updateEvent(readOnly, event.id, eventBody()), 403);
      await rejects(calendar.deleteEvent(readOnly, event.id), 403);
      await rejects(calendar.saveGroup(readOnly, { name: 'X', userIds: [] }), 403);
      await rejects(calendar.deleteGroup(readOnly, randomUUID()), 403);
      await rejects(calendar.groups(readOnly), 403);
      const settings = await calendar.settings(readOnly);
      expect(settings.eventTypes.length).toBeGreaterThan(0);
    });

    it('create bao hàm read; tạo và sửa lịch của chính mình, sửa lịch người khác cần event.manage', async () => {
      const creator = only('nv', ['core.calendar.create']);
      expect((await calendar.scope(creator)).selfUserId).toBe(ids.nv);
      const mine = await calendar.createEvent(creator, eventBody({ attendeeUserIds: [ids.nv2] }));
      await calendar.updateEvent(creator, mine.id, eventBody({ title: 'Sửa của mình', attendeeUserIds: [ids.nv2] }));
      const other = await calendar.createEvent(nv2, eventBody({ title: 'Của người khác', attendeeUserIds: [ids.nv] }));
      await rejects(calendar.updateEvent(creator, other.id, eventBody()), 403);
      await rejects(calendar.deleteEvent(creator, other.id), 403);
      const moderator = only('kt', ['core.calendar.event.manage']);
      expect((await calendar.event(moderator, other.id)).canEdit).toBe(true);
      await calendar.updateEvent(moderator, other.id, eventBody({ title: 'Người quản lý sửa', attendeeUserIds: [ids.nv] }));
      await calendar.deleteEvent(moderator, other.id);
      await rejects(calendar.createEvent(moderator, eventBody()), 403); // event.manage không tự có quyền tạo
    });

    it('người tạo mất quyền create (không có event.manage) thì không sửa được lịch cũ của mình', async () => {
      const mine = await calendar.createEvent(nv, eventBody());
      await rejects(calendar.updateEvent(readOnly, mine.id, eventBody()), 403);
      expect((await calendar.event(readOnly, mine.id)).canEdit).toBe(false);
    });

    it('không có view_team thì quản lý cũng chỉ thấy chính mình; có view_team thì thấy cấp dưới', async () => {
      const noTeam = principal('tp', [], ['core.calendar.read', 'core.calendar.create']);
      expect((await calendar.scope(noTeam)).people.map((p) => p.userId)).toEqual([ids.tp]);
      await rejects(items(noTeam, { userIds: ids.nv }), 403);
      expect((await calendar.scope(tp)).people).toHaveLength(3);
      // view_team ở người không có cấp dưới không mở thêm ai.
      expect((await calendar.scope(kt)).people.map((p) => p.userId)).toEqual([ids.kt]);
      const event = await calendar.createEvent(nv, eventBody());
      await rejects(calendar.event(noTeam, event.id), 403);
      expect((await calendar.event(tp, event.id)).title).toBe('Họp giao ban');
    });

    it('view_all bao hàm view_team và read (chỉ cần một action)', async () => {
      const everything = only('viewer', ['core.calendar.view_all']);
      const scope = await calendar.scope(everything);
      expect(scope).toMatchObject({ canViewAll: true, canManage: false, canBookRooms: false });
      expect(scope.people).toHaveLength(7);
      await expect(items(everything, { userIds: ids.kt })).resolves.toEqual([]);
      await rejects(calendar.createEvent(everything, eventBody()), 403);
    });

    it('room.book bao hàm read; có quyền đặt phòng nhưng không có create thì không tạo được lịch', async () => {
      const booker = only('nv', ['core.calendar.room.book']);
      expect((await calendar.scope(booker)).canBookRooms).toBe(true);
      await rejects(calendar.createEvent(booker, eventBody()), 403);
      const room = await calendar.saveRoom(manager, { name: 'Phòng A' });
      await calendar.updateSettings(manager, { everyoneCanBookRooms: false });
      await rejects(calendar.createEvent(only('nv', ['core.calendar.create']), eventBody({ roomId: room.id })), 403, /đặt phòng/);
      await calendar.createEvent(only('nv', ['core.calendar.create', 'core.calendar.room.book']), eventBody({ roomId: room.id }));
    });

    it('settings bao hàm read, canManage = settings; event.manage một mình không cấu hình được', async () => {
      const admin = only('admin', ['core.calendar.settings']);
      expect((await calendar.scope(admin)).canManage).toBe(true);
      await calendar.updateSettings(admin, { dayStart: '08:30' });
      await calendar.saveRoom(admin, { name: 'Phòng cấu hình' });
      const moderator = only('admin', ['core.calendar.event.manage']);
      expect((await calendar.scope(moderator)).canManage).toBe(false);
      await rejects(calendar.updateSettings(moderator, { dayStart: '09:00' }), 403, /cấu hình/);
      await rejects(calendar.saveEventType(moderator, { name: 'X', color: '#112233' }), 403);
      await rejects(calendar.deleteRoom(moderator, randomUUID()), 403);
      await rejects(calendar.saveTool(moderator, { name: 'X' }), 403);
      await rejects(calendar.deleteTool(moderator, randomUUID()), 403);
      await rejects(calendar.deleteEventType(moderator, randomUUID()), 403);
      await rejects(calendar.updateSettings(nv, { dayStart: '09:00' }), 403);
    });

    it('quản trị tenant (tenant.manage) có đủ mọi quyền', async () => {
      const owner = only('admin', ['tenant.manage']);
      await calendar.updateSettings(owner, { dayStart: '06:00' });
      const event = await calendar.createEvent(owner, eventBody());
      expect((await calendar.scope(owner)).canViewAll).toBe(true);
      expect(event.canEdit).toBe(true);
    });

    it('quản trị tenant theo vai trò (không có quyền nào trong danh sách) vẫn có đủ mọi quyền', async () => {
      const admin: TenantUserPrincipal = { ...only('admin', []), roles: [TENANT_ADMIN_ROLE] };
      expect((await calendar.scope(admin)).canManage).toBe(true);
      expect((await calendar.scope(admin)).canViewAll).toBe(true);
      await calendar.updateSettings(admin, { dayStart: '06:30' });
      const event = await calendar.createEvent(admin, eventBody());
      expect(event.canEdit).toBe(true);
    });

    it('event.manage không xem được lịch riêng tư của người khác nhưng mở được lịch ẩn danh', async () => {
      const moderator = only('admin', ['core.calendar.event.manage']);
      const priv = await calendar.createEvent(nv, eventBody({ isPrivate: true }));
      const anon = await calendar.createEvent(nv, eventBody({ isAnonymous: true, startAt: local('2026-12-08'), endAt: local('2026-12-08', '10:00') }));
      await rejects(calendar.event(moderator, priv.id), 404);
      expect((await calendar.event(moderator, anon.id)).title).toBe('Họp giao ban');
    });
  });

  describe('kiểm tra dữ liệu', () => {
    it('từ chối dữ liệu sai bằng tiếng Việt', async () => {
      await rejects(calendar.createEvent(nv, eventBody({ title: '   ' })), 400, /Tiêu đề/);
      await rejects(calendar.createEvent(nv, eventBody({ endAt: local('2026-12-07', '08:00') })), 400, /sau giờ bắt đầu/);
      await rejects(calendar.createEvent(nv, eventBody({ startAt: 'hôm nay' })), 400);
      await rejects(calendar.createEvent(nv, eventBody({ attendeeUserIds: [randomUUID()] })), 400, /không tồn tại/);
      await rejects(calendar.createEvent(nv, eventBody({ attendeeUserIds: [ids.off] })), 400, /nghỉ việc/);
      await rejects(calendar.createEvent(nv, eventBody({ mode: 'ONLINE', onlineUrl: 'ftp://x' })), 400, /http/);
      await rejects(calendar.createEvent(nv, eventBody({ toolIds: [randomUUID()] })), 400, /công cụ/);
      await rejects(calendar.createEvent(nv, eventBody({ reminderMinutes: [1, 2, 3, 4, 5, 6] })), 400);
      await rejects(calendar.createEvent(nv, eventBody({ recurrence: { frequency: 'WEEKLY', interval: 0 } })), 400);
      await rejects(calendar.createEvent(nv, eventBody({ recurrence: { frequency: 'DAILY', interval: 1, until: '2020-01-01' } })), 400, /từ ngày bắt đầu/);
      await rejects(calendar.createEvent(nv, eventBody({ recurrence: { frequency: 'WEEKLY', interval: 1, byWeekday: [7] } })), 400);
      await rejects(calendar.createEvent(nv, { ...eventBody(), mode: 'KHAC' as never }), 400);
    });

    it('lịch trực tuyến lưu đường dẫn; lịch trực tiếp bỏ đường dẫn', async () => {
      const online = await calendar.createEvent(nv, eventBody({ mode: 'ONLINE', onlineUrl: 'https://meet.example.com/abc' }));
      expect(online).toMatchObject({ mode: 'ONLINE', onlineUrl: 'https://meet.example.com/abc' });
      const offline = await calendar.createEvent(nv, eventBody({ mode: 'OFFLINE', onlineUrl: 'https://meet.example.com/abc', location: 'Phòng 3' }));
      expect(offline).toMatchObject({ mode: 'OFFLINE', onlineUrl: null, location: 'Phòng 3' });
    });

    it('nhắc trước lấy mặc định trong cấu hình khi không gửi', async () => {
      await calendar.updateSettings(manager, { defaultReminderMinutes: [30, 5] });
      expect((await calendar.createEvent(nv, eventBody())).reminderMinutes).toEqual([30, 5]);
      expect((await calendar.createEvent(nv, eventBody({ reminderMinutes: [] }))).reminderMinutes).toEqual([]);
      expect((await calendar.createEvent(nv, eventBody({ reminderMinutes: [5, 60, 5] }))).reminderMinutes).toEqual([60, 5]);
    });

    it('lịch lặp theo tuần có thứ không trùng ngày bắt đầu: lần đầu dời tới thứ được chọn', async () => {
      // 2026-12-07 là thứ Hai; lặp thứ Tư và thứ Sáu -> lần đầu là thứ Tư 09/12.
      const event = await calendar.createEvent(nv, eventBody({ recurrence: { frequency: 'WEEKLY', interval: 1, byWeekday: [5, 3], count: 3 } }));
      expect(event.startAt).toBe(local('2026-12-09', '09:00'));
      expect(event.recurrence.byWeekday).toEqual([3, 5]);
      expect((await items(nv)).map((i) => i.startAt)).toEqual([local('2026-12-09', '09:00'), local('2026-12-11', '09:00'), local('2026-12-16', '09:00')]);
    });
  });

  describe('lịch lặp', () => {
    it('mở rộng đúng các lần lặp trong khoảng, mỗi lần có key và occurrenceStart riêng', async () => {
      const event = await calendar.createEvent(nv, eventBody({ recurrence: { frequency: 'WEEKLY', interval: 1, count: 4 } }));
      const all = await items(nv);
      expect(all.map((i) => i.startAt)).toEqual([
        local('2026-12-07'), local('2026-12-14'), local('2026-12-21'), local('2026-12-28'),
      ]);
      expect(all[1]).toMatchObject({ refId: event.id, occurrenceStart: local('2026-12-14'), key: `EVENT:${event.id}@${local('2026-12-14')}:${ids.nv}` });
      const narrow = await items(nv, { from: local('2026-12-10', '00:00'), to: local('2026-12-20', '00:00') });
      expect(narrow.map((i) => i.startAt)).toEqual([local('2026-12-14')]);
    });

    it('xoá một lần lặp: thêm exdate, các lần khác còn, thông báo huỷ đúng lần', async () => {
      const event = await calendar.createEvent(tp, eventBody({ attendeeUserIds: [ids.nv], recurrence: { frequency: 'DAILY', interval: 1, count: 3 } }));
      await clearOutbox();
      await calendar.deleteEvent(tp, event.id, local('2026-12-08'));
      expect((await items(nv)).map((i) => i.startAt)).toEqual([local('2026-12-07'), local('2026-12-09')]);
      expect((await items(tp)).map((i) => i.startAt)).toEqual([local('2026-12-07'), local('2026-12-09')]);
      const cancelled = await outbox(CORE_CALENDAR_CANCELLED_EVENT);
      expect(cancelled).toHaveLength(1);
      expect(cancelled[0]?.payload).toMatchObject({ eventId: event.id, startAt: local('2026-12-08'), recipientUserIds: [ids.nv] });
      expect((await calendar.event(nv, event.id)).title).toBe('Họp giao ban');
      await rejects(calendar.deleteEvent(tp, event.id, local('2026-12-08', '09:30')), 400, /lần lặp/);
      // Xoá nốt các lần còn lại thì cả lịch bị huỷ.
      await calendar.deleteEvent(tp, event.id, local('2026-12-07'));
      await calendar.deleteEvent(tp, event.id, local('2026-12-09'));
      await rejects(calendar.event(tp, event.id), 404);
    });

    it('xoá cả chuỗi: lịch được đánh dấu huỷ (không xoá cứng) và biến khỏi lịch mọi người', async () => {
      const event = await calendar.createEvent(tp, eventBody({ attendeeUserIds: [ids.nv, ids.nv2], recurrence: { frequency: 'DAILY', interval: 1, count: 3 } }));
      await clearOutbox();
      await calendar.deleteEvent(tp, event.id);
      expect(await items(nv)).toHaveLength(0);
      const row = await pool.query<{ cancelled_at: Date | null; cancelled_by: string }>('SELECT cancelled_at, cancelled_by FROM core_schema.calendar_events WHERE id = $1', [event.id]);
      expect(row.rows[0]?.cancelled_at).not.toBeNull();
      expect(row.rows[0]?.cancelled_by).toBe(ids.tp);
      const cancelled = await outbox(CORE_CALENDAR_CANCELLED_EVENT);
      expect(cancelled).toHaveLength(1);
      expect([...(cancelled[0]?.payload.recipientUserIds ?? [])].sort()).toEqual([ids.nv, ids.nv2].sort());
      await rejects(calendar.deleteEvent(tp, event.id), 404);
    });

    it('sửa giờ bắt đầu hoặc kiểu lặp thì bỏ danh sách lần đã xoá; sửa giờ kết thúc thì giữ', async () => {
      const event = await calendar.createEvent(nv, eventBody({ recurrence: { frequency: 'DAILY', interval: 1, count: 4 } }));
      await calendar.deleteEvent(nv, event.id, local('2026-12-08'));
      await calendar.updateEvent(nv, event.id, eventBody({ endAt: local('2026-12-07', '11:00'), recurrence: { frequency: 'DAILY', interval: 1, count: 4 } }));
      expect((await items(nv)).map((i) => i.startAt)).toEqual([local('2026-12-07'), local('2026-12-09'), local('2026-12-10')]);
      await calendar.updateEvent(nv, event.id, eventBody({ startAt: local('2026-12-07', '14:00'), endAt: local('2026-12-07', '15:00'), recurrence: { frequency: 'DAILY', interval: 1, count: 4 } }));
      expect(await items(nv)).toHaveLength(4);
    });
  });

  describe('sửa, phản hồi và phân quyền sửa', () => {
    it('sửa lịch: người còn lại nhận "updated", người mới nhận "invited", người bị bỏ nhận "cancelled"; đổi giờ thì phản hồi về chờ', async () => {
      const event = await calendar.createEvent(tp, eventBody({ attendeeUserIds: [ids.nv, ids.nv2] }));
      await calendar.respond(nv, event.id, { response: 'ACCEPTED' });
      await calendar.respond(nv2, event.id, { response: 'TENTATIVE' });
      await clearOutbox();
      const updated = await calendar.updateEvent(
        tp,
        event.id,
        eventBody({ title: 'Họp giao ban (dời)', startAt: local('2026-12-08', '14:00'), endAt: local('2026-12-08', '15:00'), attendeeUserIds: [ids.nv, ids.kt] }),
      );
      expect(updated).toMatchObject({ title: 'Họp giao ban (dời)', startAt: local('2026-12-08', '14:00') });
      expect(updated.attendees.map((a) => [a.userId, a.response]).sort()).toEqual(
        [[ids.tp, 'ACCEPTED'], [ids.nv, 'PENDING'], [ids.kt, 'PENDING']].sort(),
      );
      const upd = await outbox(CORE_CALENDAR_UPDATED_EVENT);
      expect(upd).toHaveLength(1);
      expect(upd[0]?.payload).toMatchObject({ eventId: event.id, title: 'Họp giao ban (dời)', startAt: local('2026-12-08', '14:00'), recipientUserIds: [ids.nv], actorUserId: ids.tp });
      expect((await outbox(CORE_CALENDAR_INVITED_EVENT))[0]?.payload.recipientUserIds).toEqual([ids.kt]);
      expect((await outbox(CORE_CALENDAR_CANCELLED_EVENT))[0]?.payload.recipientUserIds).toEqual([ids.nv2]);
      expect(await items(nv2)).toHaveLength(0);
      expect(await items(kt)).toHaveLength(1);
    });

    it('chỉ đổi người tham gia (nội dung không đổi) thì không gửi "updated" cho người cũ', async () => {
      const event = await calendar.createEvent(tp, eventBody({ attendeeUserIds: [ids.nv] }));
      await calendar.respond(nv, event.id, { response: 'ACCEPTED' });
      await clearOutbox();
      const updated = await calendar.updateEvent(tp, event.id, eventBody({ attendeeUserIds: [ids.nv, ids.nv2] }));
      expect(updated.attendees.find((a) => a.userId === ids.nv)?.response).toBe('ACCEPTED');
      expect(await outbox(CORE_CALENDAR_UPDATED_EVENT)).toHaveLength(0);
      expect((await outbox(CORE_CALENDAR_INVITED_EVENT))[0]?.payload.recipientUserIds).toEqual([ids.nv2]);
    });

    it('ai được sửa/xoá: người tạo, người chủ trì, quản trị lịch; người tham gia thường thì không', async () => {
      const event = await calendar.createEvent(tp, eventBody({ hostUserIds: [ids.nv], attendeeUserIds: [ids.nv2] }));
      expect(event.attendees.find((a) => a.userId === ids.nv)?.role).toBe('HOST');
      expect(event.attendees.find((a) => a.userId === ids.tp)?.role).toBe('ATTENDEE');
      await rejects(calendar.updateEvent(nv2, event.id, eventBody()), 403, /quyền sửa/);
      await rejects(calendar.deleteEvent(nv2, event.id), 403, /quyền xoá/);
      await rejects(calendar.updateEvent(kt, event.id, eventBody()), 403);
      expect((await calendar.event(nv, event.id)).canEdit).toBe(true);
      await calendar.updateEvent(nv, event.id, eventBody({ title: 'Do chủ trì sửa', hostUserIds: [ids.nv], attendeeUserIds: [ids.nv2] }));
      const byManager = await calendar.updateEvent(manager, event.id, eventBody({ title: 'Do quản trị sửa', hostUserIds: [ids.nv], attendeeUserIds: [ids.nv2] }));
      expect(byManager.title).toBe('Do quản trị sửa');
      // Người tạo vẫn là người tạo và vẫn nằm trong danh sách khi người khác sửa.
      expect(byManager.createdBy).toBe(ids.tp);
      expect(byManager.attendees.some((a) => a.userId === ids.tp)).toBe(true);
      await calendar.deleteEvent(manager, event.id);
      await rejects(calendar.event(tp, event.id), 404);
    });

    it('phản hồi: ghi nhận, báo cho người tạo (không báo người tự phản hồi cho chính mình), chặn người ngoài', async () => {
      const event = await calendar.createEvent(tp, eventBody({ attendeeUserIds: [ids.nv] }));
      await clearOutbox();
      const after = await calendar.respond(nv, event.id, { response: 'ACCEPTED' });
      expect(after.attendees.find((a) => a.userId === ids.nv)?.response).toBe('ACCEPTED');
      const responded = await outbox(CORE_CALENDAR_RESPONDED_EVENT);
      expect(responded).toHaveLength(1);
      expect(responded[0]?.payload).toMatchObject({ eventId: event.id, response: 'ACCEPTED', recipientUserIds: [ids.tp], actorUserId: ids.nv, actorName: names.nv });
      // Cùng phản hồi lần nữa: không gửi lại.
      await calendar.respond(nv, event.id, { response: 'ACCEPTED' });
      expect(await outbox(CORE_CALENDAR_RESPONDED_EVENT)).toHaveLength(1);
      // Người tạo tự phản hồi: không có ai để báo.
      await calendar.respond(tp, event.id, { response: 'TENTATIVE' });
      expect(await outbox(CORE_CALENDAR_RESPONDED_EVENT)).toHaveLength(1);
      await rejects(calendar.respond(kt, event.id, { response: 'ACCEPTED' }), 403, /danh sách tham gia/);
      await rejects(calendar.respond(nv, event.id, { response: 'PENDING' as never }), 400);
      await rejects(calendar.respond(nv, randomUUID(), { response: 'ACCEPTED' }), 404);
    });
  });

  describe('phòng họp', () => {
    it('chặn đặt trùng giờ (409 ROOM_CONFLICT kèm danh sách lịch trùng), cho phép sát giờ', async () => {
      const room = await calendar.saveRoom(manager, { name: 'Phòng A' });
      const first = await calendar.createEvent(nv, eventBody({ title: 'Họp của An', roomId: room.id }));
      expect(first).toMatchObject({ roomId: room.id, roomName: 'Phòng A' });
      const error = await rejects(
        calendar.createEvent(nv2, eventBody({ title: 'Họp trùng', startAt: local('2026-12-07', '09:30'), endAt: local('2026-12-07', '10:30'), roomId: room.id })),
        409,
        /Phòng "Phòng A"/,
      );
      const body = error.getResponse() as unknown as CalendarRoomConflict;
      expect(body.code).toBe('ROOM_CONFLICT');
      expect(body.conflicts).toEqual([{ eventId: first.id, title: 'Họp của An', startAt: local('2026-12-07', '09:00'), endAt: local('2026-12-07', '10:00') }]);
      // Sát giờ (10:00-11:00) và phòng khác cùng giờ: được.
      const other = await calendar.saveRoom(manager, { name: 'Phòng B' });
      await calendar.createEvent(nv2, eventBody({ startAt: local('2026-12-07', '10:00'), endAt: local('2026-12-07', '11:00'), roomId: room.id }));
      await calendar.createEvent(nv2, eventBody({ roomId: other.id }));
      expect(await items(nv2)).toHaveLength(2);
    });

    it('chặn trùng ở lần lặp sau cùng trong 2 năm; lần đã xoá không chiếm phòng', async () => {
      const room = await calendar.saveRoom(manager, { name: 'Phòng A' });
      const daily = await calendar.createEvent(nv, eventBody({ title: 'Giao ban', roomId: room.id, recurrence: { frequency: 'WEEKLY', interval: 1 } }));
      // 18 tháng sau, đúng thứ Hai 09:00 (07/12/2026 + 78 tuần = 05/06/2028).
      await rejects(
        calendar.createEvent(nv2, eventBody({ title: 'Họp lẻ', startAt: local('2028-06-05', '09:30'), endAt: local('2028-06-05', '10:30'), roomId: room.id })),
        409,
      );
      // Quá 2 năm kể từ lần đầu thì phòng không còn bị chiếm.
      await calendar.createEvent(nv2, eventBody({ title: 'Họp xa', startAt: local('2028-12-18', '09:00'), endAt: local('2028-12-18', '10:00'), roomId: room.id }));
      await calendar.deleteEvent(nv, daily.id, local('2028-06-05'));
      await calendar.createEvent(nv2, eventBody({ title: 'Họp lẻ', startAt: local('2028-06-05', '09:30'), endAt: local('2028-06-05', '10:30'), roomId: room.id }));
    });

    it('lịch lặp mới đặt phòng: phát hiện trùng với một lịch đã đặt ở tương lai', async () => {
      const room = await calendar.saveRoom(manager, { name: 'Phòng A' });
      await calendar.createEvent(nv, eventBody({ title: 'Họp tháng 3', startAt: local('2027-03-09', '09:00'), endAt: local('2027-03-09', '10:00'), roomId: room.id }));
      const error = await rejects(
        calendar.createEvent(nv2, eventBody({ title: 'Hằng tuần', startAt: local('2026-12-01', '09:30'), endAt: local('2026-12-01', '10:30'), roomId: room.id, recurrence: { frequency: 'WEEKLY', interval: 1 } })),
        409,
      );
      const body = error.getResponse() as unknown as CalendarRoomConflict;
      expect(body.conflicts.map((c) => c.title)).toEqual(['Họp tháng 3']);
    });

    it('sửa lịch không tự xung đột với chính nó; sửa sang giờ trùng thì 409', async () => {
      const room = await calendar.saveRoom(manager, { name: 'Phòng A' });
      const mine = await calendar.createEvent(nv, eventBody({ roomId: room.id }));
      await calendar.updateEvent(nv, mine.id, eventBody({ title: 'Đổi tên', roomId: room.id }));
      await calendar.createEvent(nv2, eventBody({ title: 'Sau', startAt: local('2026-12-07', '10:00'), endAt: local('2026-12-07', '11:00'), roomId: room.id }));
      await rejects(calendar.updateEvent(nv, mine.id, eventBody({ endAt: local('2026-12-07', '10:30'), roomId: room.id })), 409);
    });

    it('lịch đã huỷ không chiếm phòng', async () => {
      const room = await calendar.saveRoom(manager, { name: 'Phòng A' });
      const first = await calendar.createEvent(nv, eventBody({ roomId: room.id }));
      await calendar.deleteEvent(nv, first.id);
      await calendar.createEvent(nv2, eventBody({ roomId: room.id }));
    });

    it('chỉ người có quyền (hoặc khi mở cho mọi người) mới đặt phòng', async () => {
      const room = await calendar.saveRoom(manager, { name: 'Phòng A' });
      await calendar.updateSettings(manager, { everyoneCanBookRooms: false });
      await rejects(calendar.createEvent(plain('nv'), eventBody({ roomId: room.id })), 403, /đặt phòng/);
      await calendar.createEvent(plain('nv'), eventBody({ title: 'Không phòng' }));
      const booked = await calendar.createEvent(nv, eventBody({ roomId: room.id })); // nv có core.calendar.room.book
      expect(booked.roomId).toBe(room.id);
      await calendar.updateSettings(manager, { everyoneCanBookRooms: true });
      await calendar.createEvent(plain('nv'), eventBody({ roomId: room.id, startAt: local('2026-12-08'), endAt: local('2026-12-08', '10:00') }));
    });

    it('phòng không tồn tại hoặc đã ẩn thì từ chối', async () => {
      await rejects(calendar.createEvent(nv, eventBody({ roomId: randomUUID() })), 400, /Phòng họp/);
      const room = await calendar.saveRoom(manager, { name: 'Phòng A', active: false });
      await rejects(calendar.createEvent(nv, eventBody({ roomId: room.id })), 400, /ngừng/);
    });

    it('lưới đặt phòng theo tuần: có tên người đặt, che lịch riêng tư/ẩn danh của người khác', async () => {
      const a = await calendar.saveRoom(manager, { name: 'Phòng A' });
      const b = await calendar.saveRoom(manager, { name: 'Phòng B' });
      const open = await calendar.createEvent(nv, eventBody({ title: 'Họp mở', roomId: a.id }));
      await calendar.createEvent(nv2, eventBody({ title: 'Họp kín', startAt: local('2026-12-08'), endAt: local('2026-12-08', '10:00'), roomId: a.id, isAnonymous: true }));
      await calendar.createEvent(nv, eventBody({ title: 'Riêng tư', startAt: local('2026-12-09'), endAt: local('2026-12-09', '10:00'), roomId: b.id, isPrivate: true }));
      await calendar.createEvent(tp, eventBody({ title: 'Lặp', startAt: local('2026-12-10'), endAt: local('2026-12-10', '10:00'), roomId: b.id, recurrence: { frequency: 'DAILY', interval: 1, count: 2 } }));

      const asKt = (await calendar.roomBookings(kt, WINDOW)).bookings;
      expect(asKt.find((x) => x.eventId === open.id)).toMatchObject({ title: 'Họp mở', organizerName: names.nv, roomId: a.id, masked: false, occurrenceStart: null });
      expect(asKt.filter((x) => x.masked).map((x) => [x.title, x.organizerName])).toEqual([['Bận', ''], ['Bận', '']]);
      expect(asKt.filter((x) => x.title === 'Lặp').map((x) => x.occurrenceStart)).toEqual([local('2026-12-10'), local('2026-12-11')]);
      const asNv = (await calendar.roomBookings(nv, WINDOW)).bookings;
      expect(asNv.find((x) => x.startAt === local('2026-12-09'))).toMatchObject({ title: 'Riêng tư', masked: false });
      expect(asNv.find((x) => x.startAt === local('2026-12-08'))?.masked).toBe(true);
      const onlyB = (await calendar.roomBookings(nv, { ...WINDOW, roomIds: b.id })).bookings;
      expect(onlyB.every((x) => x.roomId === b.id)).toBe(true);
      expect((await calendar.roomBookings(nv, { from: local('2026-12-10', '00:00'), to: local('2026-12-11', '00:00') })).bookings).toHaveLength(1);
    });
  });

  describe('nguồn tự động từ HRM', () => {
    const feed = (): HrmCalendarFeed => ({
      leaves: [
        { requestId: 'req-leave-1', userId: ids.nv, fromDate: '2026-12-10', toDate: '2026-12-12', halfDay: false, leaveTypeName: 'Phép năm', paid: true },
        { requestId: 'req-leave-2', userId: ids.kt, fromDate: '2026-12-10', toDate: '2026-12-10', halfDay: true, leaveTypeName: null, paid: false },
      ],
      trips: [{ requestId: 'req-trip-1', userId: ids.nv, fromDate: '2026-12-15', toDate: '2026-12-15', halfDay: true, destination: 'Đà Nẵng', projectName: null }],
      birthdays: [{ userId: ids.nv, date: '2026-12-20' }],
      holidays: [{ date: '2026-12-25', name: 'Lễ Giáng sinh', paid: true }],
    });

    it('gộp nghỉ phép, công tác, sinh nhật, ngày lễ của người được xem; ghi đúng màu cấu hình', async () => {
      hrm.feed = feed();
      await calendar.updateSettings(manager, { feeds: [{ source: 'LEAVE', enabled: true, color: '#010203' }] });
      const mine = await items(nv);
      expect(mine.map((i) => [i.source, i.title])).toEqual([
        ['LEAVE', 'Phép năm'],
        ['TRIP', 'Công tác: Đà Nẵng (nửa ngày)'],
        ['BIRTHDAY', 'Sinh nhật Nhân Viên Một'],
        ['HOLIDAY', 'Lễ Giáng sinh'],
      ]);
      const leave = mine[0];
      expect(leave).toMatchObject({ allDay: true, color: '#010203', refId: 'req-leave-1', subjectUserId: ids.nv, masked: false, link: '/modules/hrm/requests?request=req-leave-1' });
      expect(leave?.startAt).toBe(local('2026-12-10', '00:00'));
      expect(leave?.endAt).toBe(local('2026-12-13', '00:00'));
      expect(mine[3]).toMatchObject({ subjectUserId: null, key: 'HOLIDAY:2026-12-25' });
      expect(hrm.calls).toHaveLength(1);
      expect(hrm.calls[0]).toMatchObject({ from: '2026-12-01', to: '2027-01-30', userIds: [ids.nv] });
    });

    it('chỉ trả đơn của người được hỏi, không lộ đơn người khác', async () => {
      hrm.feed = feed();
      expect((await items(nv)).some((i) => i.refId === 'req-leave-2')).toBe(false);
      const team = await items(gd, { userIds: `${ids.nv},${ids.kt}` });
      expect(team.filter((i) => i.source === 'LEAVE').map((i) => i.subjectUserId).sort()).toEqual([ids.nv, ids.kt].sort());
    });

    it('nguồn tắt thì không có; lọc theo nguồn', async () => {
      hrm.feed = feed();
      await calendar.updateSettings(manager, {
        feeds: [{ source: 'LEAVE', enabled: false, color: '#111111' }, { source: 'BIRTHDAY', enabled: false, color: '#222222' }],
      });
      expect((await items(nv)).map((i) => i.source)).toEqual(['TRIP', 'HOLIDAY']);
      expect((await items(nv, { sources: 'HOLIDAY' })).map((i) => i.source)).toEqual(['HOLIDAY']);
      hrm.calls.length = 0;
      await items(nv, { sources: 'EVENT' });
      expect(hrm.calls).toHaveLength(0);
      await pool.query('UPDATE core_schema.calendar_feed_settings SET enabled = false');
      await items(nv);
      expect(hrm.calls).toHaveLength(0);
    });

    it('HRM lỗi hoặc không trả lời: vẫn trả các lịch EVENT, không ném lỗi', async () => {
      await calendar.createEvent(nv, eventBody());
      hrm.feed = null;
      expect(await items(nv)).toHaveLength(1);
      hrm.throws = true;
      expect(await items(nv)).toHaveLength(1);
    });

    it('lịch EVENT và dữ liệu HRM xếp chung theo thời gian', async () => {
      hrm.feed = feed();
      await calendar.createEvent(nv, eventBody({ startAt: local('2026-12-05', '09:00'), endAt: local('2026-12-05', '10:00') }));
      const list = await items(nv);
      expect(list.map((i) => i.startAt)).toEqual([...list.map((i) => i.startAt)].sort());
      expect(list[0]?.source).toBe('EVENT');
    });
  });

  describe('cột "Chờ duyệt" (đơn chưa duyệt)', () => {
    const pendingSet = (): HrmCalendarPending => ({
      leaves: [
        { requestId: 'p-leave-nv', userId: ids.nv, fromDate: '2026-12-10', toDate: '2026-12-11', halfDay: false, leaveTypeName: 'Phép năm', approverNames: ['Trưởng Phòng'] },
        { requestId: 'p-leave-kt', userId: ids.kt, fromDate: '2026-12-09', toDate: '2026-12-09', halfDay: true, leaveTypeName: null, approverNames: [] },
      ],
      trips: [{ requestId: 'p-trip-tp', userId: ids.tp, fromDate: '2026-12-15', toDate: '2026-12-16', halfDay: false, approverNames: ['Giám Đốc'] }],
    });
    const pending = (who: TenantUserPrincipal, query: Record<string, unknown> = {}) => calendar.pending(who, { ...WINDOW, ...query }).then((r) => r.items);

    it('nhân viên thường chỉ thấy đơn chờ duyệt của chính mình; đơn người khác không lộ', async () => {
      hrm.pending = pendingSet();
      const mine = await pending(nv);
      expect(mine.map((i) => i.requestId)).toEqual(['p-leave-nv']);
      expect(mine[0]).toMatchObject({ kind: 'LEAVE', title: 'Phép năm', subjectName: names.nv, approverNames: ['Trưởng Phòng'], link: '/modules/hrm/requests?request=p-leave-nv' });
      // Chỉ hỏi HRM đúng những người được phép xem.
      expect(hrm.pendingCalls[0]?.userIds).toEqual([ids.nv]);
      // HRM (giả) trả thừa đơn của người khác thì vẫn bị loại; người kia chỉ thấy đơn của mình.
      expect((await pending(kt)).map((i) => i.requestId)).toEqual(['p-leave-kt']);
    });

    it('quản lý thấy cả cấp dưới; đơn người khác mở ở màn Duyệt đơn; xếp theo ngày bắt đầu', async () => {
      hrm.pending = pendingSet();
      const list = await pending(tp, { userIds: `${ids.tp},${ids.nv}` });
      expect(list.map((i) => i.requestId)).toEqual(['p-leave-nv', 'p-trip-tp']);
      expect(list[0]?.link).toBe('/modules/hrm/approvals?type=leave&request=p-leave-nv');
      expect(list[1]).toMatchObject({ kind: 'TRIP', title: 'Công tác', link: '/modules/hrm/requests?request=p-trip-tp' });
      // Quản lý không xem được người ngoài nhánh.
      await rejects(pending(tp, { userIds: ids.kt }), 403);
    });

    it('không có view_team thì quản lý cũng chỉ thấy chính mình; view_all thấy mọi người', async () => {
      hrm.pending = pendingSet();
      await rejects(pending(plain('tp'), { userIds: ids.nv }), 403);
      expect((await pending(plain('tp'))).map((i) => i.requestId)).toEqual(['p-trip-tp']);
      const all = await pending(viewAll, { userIds: `${ids.nv},${ids.kt},${ids.tp}` });
      expect(all.map((i) => i.requestId)).toEqual(['p-leave-kt', 'p-leave-nv', 'p-trip-tp']);
    });

    it('công tác chờ duyệt có nơi đến như công tác đã duyệt; không lộ lý do hay nội dung chi tiết', async () => {
      hrm.pending = {
        leaves: [],
        trips: [
          { requestId: 'p-trip-nv', userId: ids.nv, fromDate: '2026-12-15', toDate: '2026-12-15', halfDay: true, approverNames: [], destination: 'Đà Nẵng', projectName: 'Dự án mật', reason: 'Việc riêng' } as never,
          { requestId: 'p-trip-nv2', userId: ids.nv, fromDate: '2026-12-16', toDate: '2026-12-16', halfDay: false, approverNames: [], destination: null, projectName: ' Dự án X ' } as never,
          { requestId: 'p-trip-nv3', userId: ids.nv, fromDate: '2026-12-17', toDate: '2026-12-17', halfDay: false, approverNames: [] },
        ],
      };
      const [withPlace, withProject, bare] = await pending(nv);
      expect(withPlace).toMatchObject({ title: 'Công tác', destination: 'Đà Nẵng', halfDay: true });
      // Giống tiêu đề đã duyệt: không có nơi đến thì lấy tên dự án.
      expect(withProject?.destination).toBe('Dự án X');
      expect(bare?.destination).toBeNull();
      expect(JSON.stringify(withPlace)).not.toMatch(/Việc riêng|projectName|reason/);
      expect(JSON.stringify(withPlace)).not.toContain('Dự án mật');
    });

    it('nơi đến chỉ theo phạm vi xem: người ngoài phạm vi không thấy đơn (nên không thấy nơi đến)', async () => {
      hrm.pending = { leaves: [], trips: [{ requestId: 'p-trip-kt', userId: ids.kt, fromDate: '2026-12-15', toDate: '2026-12-15', halfDay: false, approverNames: [], destination: 'Hà Nội', projectName: null }] };
      expect(JSON.stringify(await pending(nv))).not.toContain('Hà Nội');
      await rejects(pending(nv, { userIds: ids.kt }), 403);
      expect((await pending(kt))[0]?.destination).toBe('Hà Nội');
    });

    it('theo bộ lọc nguồn và cấu hình: nguồn tắt hoặc không được chọn thì không có đơn của nguồn đó', async () => {
      hrm.pending = { ...pendingSet(), trips: [{ requestId: 'p-trip-nv', userId: ids.nv, fromDate: '2026-12-15', toDate: '2026-12-15', halfDay: false, approverNames: [] }] };
      expect((await pending(nv)).map((i) => i.kind)).toEqual(['LEAVE', 'TRIP']);
      expect((await pending(nv, { sources: 'TRIP' })).map((i) => i.kind)).toEqual(['TRIP']);
      hrm.pendingCalls.length = 0;
      expect(await pending(nv, { sources: 'EVENT,HOLIDAY' })).toEqual([]);
      expect(hrm.pendingCalls).toHaveLength(0);
      await calendar.updateSettings(manager, { feeds: [{ source: 'LEAVE', enabled: false, color: '#111111' }] });
      expect((await pending(nv)).map((i) => i.kind)).toEqual(['TRIP']);
      await pool.query('UPDATE core_schema.calendar_feed_settings SET enabled = false');
      hrm.pendingCalls.length = 0;
      expect(await pending(nv)).toEqual([]);
      expect(hrm.pendingCalls).toHaveLength(0);
    });

    it('màu lấy từ cấu hình nguồn; đơn chưa duyệt KHÔNG lẫn vào lưới lịch (items)', async () => {
      hrm.pending = pendingSet();
      await calendar.updateSettings(manager, { feeds: [{ source: 'LEAVE', enabled: true, color: '#0a0b0c' }] });
      expect((await pending(nv))[0]?.color).toBe('#0a0b0c');
      expect((await items(nv)).some((i) => i.refId === 'p-leave-nv')).toBe(false);
    });

    it('HRM lỗi hoặc không trả lời: cột trống, không ném lỗi; khoảng sai là 400', async () => {
      hrm.pending = null;
      expect(await pending(nv)).toEqual([]);
      hrm.throws = true;
      expect(await pending(nv)).toEqual([]);
      await rejects(calendar.pending(nv, { from: 'x', to: 'y' }), 400);
    });

    it('không có core.calendar.read thì 403', async () => {
      await rejects(pending(only('nv', [])), 403);
    });
  });

  describe('nhóm người tham gia', () => {
    it('mỗi người chỉ thấy và sửa nhóm của mình', async () => {
      const group = await calendar.saveGroup(nv, { name: 'Tổ dự án', userIds: [ids.tp, ids.nv2, ids.off, randomUUID()] });
      expect(group.name).toBe('Tổ dự án');
      expect([...group.userIds].sort()).toEqual([ids.tp, ids.nv2].sort());
      expect(await calendar.groups(nv)).toHaveLength(1);
      expect(await calendar.groups(tp)).toEqual([]);
      const renamed = await calendar.saveGroup(nv, { name: 'Tổ dự án A', userIds: [ids.tp] }, group.id);
      expect(renamed).toMatchObject({ name: 'Tổ dự án A', userIds: [ids.tp] });
      await rejects(calendar.saveGroup(tp, { name: 'Chiếm quyền', userIds: [] }, group.id), 404);
      await rejects(calendar.deleteGroup(tp, group.id), 404);
      await rejects(calendar.saveGroup(nv, { name: '', userIds: [] }), 400);
      await calendar.deleteGroup(nv, group.id);
      expect(await calendar.groups(nv)).toEqual([]);
    });
  });

  describe('nhắc trước giờ họp', () => {
    const NOW = new Date('2026-12-07T01:00:00.000Z'); // 08:00 giờ địa phương
    const at = (minutesFromNow: number) => new Date(NOW.getTime() + minutesFromNow * 60_000).toISOString();

    const create = (overrides: Partial<SaveCalendarEventRequest>) =>
      calendar.createEvent(tp, { title: 'Họp nhắc', startAt: at(10), endAt: at(70), attendeeUserIds: [ids.nv, ids.nv2], reminderMinutes: [15], ...overrides });
    const reminders = () => outbox(CORE_CALENDAR_REMINDER_EVENT);
    const sweep = (now: Date = NOW) => sweepCalendarReminders(pool, TENANT, now);

    it('nhắc đúng một lần cho mọi người tham gia (kể cả người tạo); quét lại không nhắc trùng', async () => {
      const event = await create({});
      await clearOutbox();
      const first = await sweep();
      expect(first.reminders).toBe(1);
      const sent = await reminders();
      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({ tenantId: TENANT, type: CORE_CALENDAR_REMINDER_EVENT });
      expect(sent[0]?.payload).toMatchObject({ eventId: event.id, title: 'Họp nhắc', startAt: at(10), endAt: at(70), deepLink: `/calendar?event=${event.id}` });
      expect([...(sent[0]?.payload.recipientUserIds ?? [])].sort()).toEqual([ids.tp, ids.nv, ids.nv2].sort());
      expect(sent[0]?.payload.summary).toContain('Họp nhắc');
      // Quét lại cùng thời điểm và các lần sau trước giờ họp: không nhắc nữa.
      expect((await sweep()).reminders).toBe(0);
      expect((await sweep(new Date(NOW.getTime() + 5 * 60_000))).reminders).toBe(0);
      expect(await reminders()).toHaveLength(1);
      const log = await pool.query('SELECT count(*)::int AS n FROM core_schema.calendar_reminder_log WHERE event_id = $1', [event.id]);
      expect(log.rows[0].n).toBe(3);
    });

    it('chưa đến mốc nhắc thì chưa nhắc; đến mốc thì nhắc', async () => {
      await create({ startAt: at(40), endAt: at(100) });
      await clearOutbox();
      expect((await sweep()).reminders).toBe(0);
      expect((await sweep(new Date(NOW.getTime() + 24 * 60_000))).reminders).toBe(0);
      expect((await sweep(new Date(NOW.getTime() + 25 * 60_000))).reminders).toBe(1);
    });

    it('lịch đã bắt đầu hoặc đã huỷ thì không nhắc', async () => {
      await create({ title: 'Đã bắt đầu', startAt: at(-5), endAt: at(30) });
      const cancelled = await create({ title: 'Đã huỷ' });
      await calendar.deleteEvent(tp, cancelled.id);
      await clearOutbox();
      expect((await sweep()).reminders).toBe(0);
    });

    it('nhiều mốc cùng đến hạn: chỉ nhắc mốc sát giờ nhất; mốc xa hơn nhắc đúng lúc nếu quét sớm hơn', async () => {
      await create({ startAt: at(40), endAt: at(100), reminderMinutes: [60, 30, 5] });
      await clearOutbox();
      expect((await sweep()).reminders).toBe(1); // mốc 60 (còn 40 phút nên 60 đã đến hạn, 30 và 5 chưa)
      expect((await sweep(new Date(NOW.getTime() + 10 * 60_000))).reminders).toBe(1); // mốc 30
      expect((await sweep(new Date(NOW.getTime() + 36 * 60_000))).reminders).toBe(1); // mốc 5
      expect(await reminders()).toHaveLength(3);
    });

    it('worker quét trễ cả hai mốc cùng lúc thì chỉ gửi một nhắc, mốc kia đánh dấu luôn', async () => {
      await create({ startAt: at(4), endAt: at(60), reminderMinutes: [15, 5] });
      await clearOutbox();
      const result = await sweep();
      expect(result.reminders).toBe(1);
      expect(result.marked).toBe(6);
      expect((await sweep(new Date(NOW.getTime() + 60_000))).reminders).toBe(0);
    });

    it('lịch lặp: nhắc riêng từng lần lặp, bỏ lần đã xoá', async () => {
      const event = await create({ startAt: at(10), endAt: at(70), recurrence: { frequency: 'DAILY', interval: 1, count: 3 } });
      await calendar.deleteEvent(tp, event.id, at(10 + 24 * 60 * 2));
      await clearOutbox();
      expect((await sweep()).reminders).toBe(1);
      const next = new Date(NOW.getTime() + 24 * 60 * 60_000);
      expect((await sweep(next)).reminders).toBe(1);
      expect((await sweep(new Date(NOW.getTime() + 48 * 60 * 60_000))).reminders).toBe(0);
      const sent = await reminders();
      expect(sent.map((s) => s.payload.startAt)).toEqual([at(10), at(10 + 24 * 60)]);
      expect(sent[1]?.payload.deepLink).toBe(`/calendar?event=${event.id}&at=${encodeURIComponent(at(10 + 24 * 60))}`);
    });

    it('người đã từ chối hoặc đã nghỉ việc không được nhắc; không có ai thì không ghi outbox', async () => {
      const event = await create({});
      await calendar.respond(nv, event.id, { response: 'DECLINED' });
      await pool.query('UPDATE core_schema.users SET is_active = false, status = $2 WHERE id = $1', [ids.nv2, 'disabled']);
      await clearOutbox();
      try {
        expect((await sweep()).reminders).toBe(1);
        expect((await reminders())[0]?.payload.recipientUserIds).toEqual([ids.tp]);
      } finally {
        await pool.query("UPDATE core_schema.users SET is_active = true, status = 'active' WHERE id = $1", [ids.nv2]);
      }
    });

    it('lịch cả ngày và lịch không đặt nhắc thì không nhắc', async () => {
      await create({ title: 'Cả ngày', allDay: true });
      await create({ title: 'Không nhắc', reminderMinutes: [] });
      await clearOutbox();
      expect((await sweep()).reminders).toBe(0);
    });

    it('hai bộ quét chạy đồng thời vẫn chỉ nhắc một lần', async () => {
      await create({});
      await clearOutbox();
      const [a, b] = await Promise.all([sweep(), sweep()]);
      expect(a.reminders + b.reminders).toBe(1);
      expect(await reminders()).toHaveLength(1);
    });

    it('dọn dấu nhắc của các lần đã qua lâu', async () => {
      const event = await create({});
      await sweep();
      await sweep(new Date(NOW.getTime() + 5 * 24 * 60 * 60_000));
      const log = await pool.query('SELECT count(*)::int AS n FROM core_schema.calendar_reminder_log WHERE event_id = $1', [event.id]);
      expect(log.rows[0].n).toBe(0);
    });
  });

  describe('thông báo cùng giao dịch', () => {
    it('lỗi giữa chừng thì không ghi gì (cả lịch lẫn outbox)', async () => {
      // Phòng không tồn tại được kiểm sau khi chuẩn bị nhưng trước khi ghi; cố tình gây lỗi sau khi ghi outbox là khó,
      // nên kiểm theo hướng ngược lại: lịch bị từ chối vì phòng trùng không để lại dòng nào.
      const room = await calendar.saveRoom(manager, { name: 'Phòng A' });
      await calendar.createEvent(nv, eventBody({ roomId: room.id }));
      await clearOutbox();
      await rejects(calendar.createEvent(tp, eventBody({ title: 'Trùng', roomId: room.id, attendeeUserIds: [ids.nv2] })), 409);
      expect(await outbox(CORE_CALENDAR_INVITED_EVENT)).toHaveLength(0);
      const count = await pool.query<{ n: number }>("SELECT count(*)::int AS n FROM core_schema.calendar_events WHERE title = 'Trùng'");
      expect(count.rows[0]?.n).toBe(0);
    });

    it('loại sự kiện đúng hợp đồng và deepLink mở được lịch', async () => {
      const event = (await calendar.createEvent(tp, eventBody({ attendeeUserIds: [ids.nv] }))) as CalendarEvent;
      const [invited] = await outbox(CORE_CALENDAR_INVITED_EVENT);
      expect(invited?.type).toBe('core.calendar-event.invited');
      expect(invited?.payload.deepLink).toBe(`/calendar?event=${event.id}`);
    });
  });
});
