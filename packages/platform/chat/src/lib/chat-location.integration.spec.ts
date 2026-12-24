import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { TenantUserPrincipal } from '@enterprise-platform/contracts-identity';
import { TENANT_CORE_MIGRATIONS } from '@enterprise-platform/platform-entitlement/migrations';
import { Pool, type PoolClient } from 'pg';
import { ChatService, type ChatDatabases, type ChatStorage } from './chat.service.js';

const integration = process.env.CORE_CHAT_TEST_ADMIN_URL ? describe : describe.skip;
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

const storage = {} as ChatStorage;

function principal(userId: string, displayName: string): TenantUserPrincipal {
  return { kind: 'tenant-user', userId, sessionId: randomUUID(), email: `${displayName}@test.local`, displayName, roles: [], permissions: [], tenantId: TENANT, tenantSlug: 'test', membershipId: userId };
}

/** Chia sẻ vị trí và hành trình trong chat (PostgreSQL thật). */
integration('Chia sẻ vị trí trong chat (PostgreSQL)', () => {
  const databaseName = `core_chat_loc_${randomUUID().replace(/-/g, '')}`;
  let admin: Pool;
  let pool: Pool;
  let chat: ChatService;
  let clock = new Date();
  const tick = (seconds: number) => {
    clock = new Date(clock.getTime() + seconds * 1000);
  };

  const ids = { an: randomUUID(), binh: randomUUID(), chi: randomUUID() };
  const an = principal(ids.an, 'An');
  const binh = principal(ids.binh, 'Binh');
  const chi = principal(ids.chi, 'Chi');
  const rejects = async (promise: Promise<unknown>, status: number) => {
    const error = await promise.then(() => null, (e: { getStatus?: () => number }) => e);
    expect(error).not.toBeNull();
    expect(error?.getStatus?.()).toBe(status);
  };
  const signals = async () =>
    (await pool.query<{ payload: { payload: Record<string, unknown> } }>(`SELECT payload FROM integration_schema.outbox_events WHERE event_type = 'core.chat.changed' ORDER BY occurred_at, id`)).rows.map((row) => row.payload.payload);

  beforeAll(async () => {
    const url = new URL(process.env.CORE_CHAT_TEST_ADMIN_URL as string);
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Only local disposable PostgreSQL is allowed');
    admin = new Pool({ connectionString: url.toString(), max: 1 });
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    url.pathname = `/${databaseName}`;
    pool = new Pool({ connectionString: url.toString(), max: 4 });
    const root = resolve(process.cwd(), '../../../migrations');
    await pool.query(await readFile(resolve(root, 'tenant/0001-integration.sql'), 'utf8'));
    for (const migration of TENANT_CORE_MIGRATIONS) {
      await pool.query(await readFile(resolve(root, migration.path), 'utf8'));
      // Migration chạy lại được.
      if (migration.version === '0047-chat-locations') await pool.query(await readFile(resolve(root, migration.path), 'utf8'));
    }
    for (const [key, id] of Object.entries(ids)) {
      await pool.query(`INSERT INTO core_schema.users (id, username, full_name, email, password_hash, status, is_active) VALUES ($1, $2, $2, $2, 'x', 'active', true)`, [id, `${key}@test.local`]);
    }
    // Cuộc 'company' cũ (tenant chưa chạy migration 0080): máy chủ không còn tự tạo cuộc chung nên dựng sẵn để thử các nhánh cũ.
    await pool.query(`INSERT INTO chat_schema.conversations (kind, created_by) VALUES ('company', $1)`, [ids.an]);
    chat = new ChatService(new TestDatabases(pool) as unknown as ChatDatabases, storage, () => clock);
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      await admin.end();
    }
  }, 60_000);

  beforeEach(async () => {
    // Giờ thật (kho đọc tin tính cờ `live` theo giờ thật): thử hết hạn bằng cách lùi `liveUntil` trong CSDL.
    clock = new Date();
    await pool.query('DELETE FROM integration_schema.outbox_events');
  });
  const expire = (messageId: string) =>
    pool.query(`UPDATE chat_schema.messages SET location_meta = jsonb_set(location_meta, '{liveUntil}', to_jsonb((now() - interval '1 minute')::text)) WHERE id = $1`, [messageId]);

  it('gửi vị trí tĩnh: tin text có chữ dự phòng + link, `location` có toạ độ, không live; người nhận thấy chưa đọc', async () => {
    const direct = await chat.openDirect(an, ids.binh);
    const sent = await chat.send(an, direct.id, { body: '', location: { lat: 21.0285, lng: 105.8542, label: 'Văn phòng Hà Nội', accuracy: 12 } });
    expect(sent.message.kind).toBe('text');
    expect(sent.message.body).toBe('Vị trí: Văn phòng Hà Nội\nhttps://www.google.com/maps?q=21.028500,105.854200');
    expect(sent.message.location).toMatchObject({ lat: 21.0285, lng: 105.8542, label: 'Văn phòng Hà Nội', accuracy: 12, live: false, liveUntil: null });
    expect((await chat.unread(binh)).unreadTotal).toBeGreaterThanOrEqual(1);
    const listed = await chat.messages(binh, direct.id, {});
    expect(listed.messages.at(-1)?.location?.lat).toBe(21.0285);
    const preview = (await chat.conversations(binh)).items.find((c) => c.id === direct.id)?.lastMessage;
    expect(preview?.excerpt).toContain('Vị trí: Văn phòng Hà Nội');
  });

  it('toạ độ sai bị từ chối; tin vị trí không sửa được', async () => {
    const direct = await chat.openDirect(an, ids.binh);
    await rejects(chat.send(an, direct.id, { body: '', location: { lat: 200, lng: 0 } }), 400);
    await rejects(chat.send(an, direct.id, { body: '', location: { lat: 1, lng: 2, liveMinutes: 7 } }), 400);
    const sent = await chat.send(an, direct.id, { body: '', location: { lat: 1, lng: 2 } });
    await rejects(chat.edit(an, sent.message.id, { body: 'đổi chữ' }), 409);
  });

  it('chia sẻ trực tiếp: có hạn, điểm đầu của hành trình, không dùng được ở cuộc chung toàn công ty', async () => {
    const group = await chat.createGroup(an, { title: 'Đội giao hàng', memberIds: [ids.binh, ids.chi] });
    const startedAt = clock.toISOString();
    const sent = await chat.send(an, group.id, { body: 'Tôi đang đến', location: { lat: 10.8, lng: 106.6, liveMinutes: 15 } });
    expect(sent.message.location).toMatchObject({ live: true, liveUntil: new Date(clock.getTime() + 15 * 60_000).toISOString(), distanceMeters: 0 });
    expect(sent.message.body.startsWith('Tôi đang đến\nVị trí trực tiếp')).toBe(true);
    const trail = await chat.locationTrail(binh, group.id, sent.message.id);
    expect(trail.points).toEqual([{ lat: 10.8, lng: 106.6, at: startedAt }]);
    const company = await chat.company(an);
    await rejects(chat.send(an, company.id, { body: '', location: { lat: 1, lng: 2, liveMinutes: 15 } }), 400);
    // Vị trí tĩnh ở cuộc chung vẫn gửi được.
    const fixed = await chat.send(an, company.id, { body: '', location: { lat: 1, lng: 2 } });
    expect(fixed.message.location?.live).toBe(false);
  });

  it('cập nhật vị trí: chỉ người gửi; đến dày bị bỏ qua; ghi điểm khi đi đủ xa; báo location.updated cho cả nhóm (trừ người gửi)', async () => {
    const group = await chat.createGroup(an, { title: 'Chuyến đi', memberIds: [ids.binh, ids.chi] });
    const sent = await chat.send(an, group.id, { body: '', location: { lat: 10, lng: 20, liveMinutes: 60 } });
    const mid = sent.message.id;
    await pool.query('DELETE FROM integration_schema.outbox_events');

    await rejects(chat.updateLiveLocation(binh, group.id, mid, { lat: 10.001, lng: 20 }), 403);
    tick(2);
    expect(await chat.updateLiveLocation(an, group.id, mid, { lat: 10.001, lng: 20 })).toEqual({ live: true });
    expect((await chat.locationTrail(binh, group.id, mid)).points).toHaveLength(1);

    tick(10);
    await chat.updateLiveLocation(an, group.id, mid, { lat: 10.001, lng: 20, accuracy: 6 });
    const trail = await chat.locationTrail(chi, group.id, mid);
    expect(trail.points.map((p) => p.lat)).toEqual([10, 10.001]);
    expect(trail.location).toMatchObject({ lat: 10.001, lng: 20, accuracy: 6, live: true });
    expect(trail.location.distanceMeters).toBeCloseTo(111, 0);

    const emitted = (await signals()).filter((s) => s.change === 'location.updated');
    expect(emitted.length).toBeGreaterThanOrEqual(1);
    expect(emitted[0]).toMatchObject({ conversationId: group.id, messageId: mid, audience: 'members' });
    expect([...(emitted[0]!.recipientUserIds as string[])].sort()).toEqual([ids.binh, ids.chi].sort());
  });

  it('dừng chia sẻ: chỉ người gửi; sau đó không cập nhật được nữa; gọi lại không lỗi; hết hạn tự thôi', async () => {
    const direct = await chat.openDirect(an, ids.binh);
    const sent = await chat.send(an, direct.id, { body: '', location: { lat: 5, lng: 6, liveMinutes: 15 } });
    const mid = sent.message.id;
    await rejects(chat.stopLiveLocation(binh, direct.id, mid), 403);
    tick(30);
    const stopped = await chat.stopLiveLocation(an, direct.id, mid);
    expect(stopped.location).toMatchObject({ live: false, endedAt: expect.any(String) });
    tick(10);
    expect(await chat.updateLiveLocation(an, direct.id, mid, { lat: 5.1, lng: 6 })).toEqual({ live: false });
    expect((await chat.stopLiveLocation(an, direct.id, mid)).location?.live).toBe(false);

    const second = await chat.send(an, direct.id, { body: '', location: { lat: 7, lng: 8, liveMinutes: 15 } });
    await expire(second.message.id);
    tick(16 * 60);
    const listed = await chat.messages(binh, direct.id, {});
    expect(listed.messages.find((m) => m.id === second.message.id)?.location?.live).toBe(false);
    expect(await chat.updateLiveLocation(an, direct.id, second.message.id, { lat: 7.1, lng: 8 })).toEqual({ live: false });
  });

  it('người ngoài cuộc không xem hành trình, không cập nhật; tin không phải vị trí / sai cuộc thì 404', async () => {
    const direct = await chat.openDirect(an, ids.binh);
    const sent = await chat.send(an, direct.id, { body: '', location: { lat: 1, lng: 2, liveMinutes: 15 } });
    await rejects(chat.locationTrail(chi, direct.id, sent.message.id), 404);
    await rejects(chat.updateLiveLocation(chi, direct.id, sent.message.id, { lat: 1, lng: 2 }), 404);
    const text = await chat.send(an, direct.id, { body: 'xin chào' });
    await rejects(chat.locationTrail(an, direct.id, text.message.id), 404);
    const other = await chat.openDirect(an, ids.chi);
    await rejects(chat.locationTrail(an, other.id, sent.message.id), 404);
  });

  it('thu hồi tin vị trí: ẩn vị trí khỏi tin, hành trình không xem được', async () => {
    const direct = await chat.openDirect(an, ids.binh);
    const sent = await chat.send(an, direct.id, { body: '', location: { lat: 3, lng: 4, liveMinutes: 15 } });
    await chat.recall(an, sent.message.id);
    const listed = await chat.messages(binh, direct.id, {});
    const recalled = listed.messages.find((m) => m.id === sent.message.id);
    expect(recalled?.isDeleted).toBe(true);
    expect(recalled?.location).toBeUndefined();
    await rejects(chat.locationTrail(binh, direct.id, sent.message.id), 404);
  });

  it('bản đồ Google của tin vị trí: ghim ở vị trí mới nhất kèm đường đi (trực tiếp); chỉ thành viên xem; tin tĩnh không có đường', async () => {
    const saved = process.env['GOOGLE_MAPS_API_KEY'];
    process.env['GOOGLE_MAPS_API_KEY'] = 'KEY-TEST';
    try {
      const requested: string[] = [];
      const maps = new ChatService(new TestDatabases(pool) as unknown as ChatDatabases, storage, () => clock, undefined, undefined, (async (url: string) => {
        requested.push(url);
        return { ok: true, headers: { get: () => 'image/png' }, arrayBuffer: async () => new ArrayBuffer(4) } as unknown as Response;
      }) as never);
      const direct = await chat.openDirect(an, ids.binh);
      const live = await chat.send(an, direct.id, { body: '', location: { lat: 10, lng: 20, liveMinutes: 15 } });
      tick(10);
      await chat.updateLiveLocation(an, direct.id, live.message.id, { lat: 10.001, lng: 20.001 });
      const image = await maps.staticMapOfMessage(binh, direct.id, live.message.id, { w: 300, h: 200 });
      expect(image.contentType).toBe('image/png');
      const url = new URL(requested[0]!);
      expect(url.searchParams.get('path')).toMatch(/^color:0x2563ebff\|weight:5\|enc:/);
      expect(url.searchParams.getAll('markers').at(-1)).toBe('color:red|10.001000,20.001000');
      expect(url.searchParams.get('key')).toBe('KEY-TEST');

      const fixed = await chat.send(an, direct.id, { body: '', location: { lat: 5, lng: 6 } });
      await maps.staticMapOfMessage(an, direct.id, fixed.message.id, {});
      const fixedUrl = new URL(requested[1]!);
      expect(fixedUrl.searchParams.get('path')).toBeNull();
      expect(fixedUrl.searchParams.get('center')).toBe('5.000000,6.000000');

      await rejects(maps.staticMapOfMessage(chi, direct.id, live.message.id, {}), 404);
      const text = await chat.send(an, direct.id, { body: 'xin chào' });
      await rejects(maps.staticMapOfMessage(an, direct.id, text.message.id, {}), 404);
    } finally {
      if (saved === undefined) delete process.env['GOOGLE_MAPS_API_KEY'];
      else process.env['GOOGLE_MAPS_API_KEY'] = saved;
    }
  });
});
