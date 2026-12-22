import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { TenantUserPrincipal } from '@enterprise-platform/contracts-identity';
import { TENANT_CORE_MIGRATIONS } from '@enterprise-platform/platform-entitlement/migrations';
import { Pool, type PoolClient } from 'pg';
import type { ChatDatabases } from './chat.service.js';
import { MeetingService } from './meeting.service.js';

const integration = process.env.CORE_CHAT_TEST_ADMIN_URL ? describe : describe.skip;
const MEETING_MIGRATION = '0037-chat-meetings';
const PARTICIPANT_MIGRATION = '0060-chat-meeting-participants';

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
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }
}

function principal(userId: string, tenantId: string, displayName: string): TenantUserPrincipal {
  return {
    kind: 'tenant-user',
    userId,
    sessionId: randomUUID(),
    email: `${displayName}@test.local`,
    displayName,
    roles: [],
    permissions: [],
    tenantId,
    tenantSlug: 'test',
    membershipId: userId,
  };
}

integration('Họp bằng link (PostgreSQL)', () => {
  const suffix = randomUUID().replace(/-/g, '');
  const ids = { an: randomUUID(), binh: randomUUID(), chi: randomUUID(), nghi: randomUUID() };
  const TENANT_A = randomUUID();
  const TENANT_B = randomUUID();
  const an = principal(ids.an, TENANT_A, 'An');
  const binh = principal(ids.binh, TENANT_A, 'Binh');
  const chi = principal(ids.chi, TENANT_A, 'Chi');
  const outsider = principal(randomUUID(), TENANT_B, 'Ngoai');
  let admin: Pool;
  let poolA: Pool;
  let poolB: Pool;
  let legacy: Pool;
  let clock = Date.now();
  let codes: string[] = [];
  let service: MeetingService;
  let serviceB: MeetingService;
  let legacyService: MeetingService;

  const status = async (promise: Promise<unknown>) => {
    const error = await promise.then(() => null, (e: { getStatus?: () => number; message?: string }) => e);
    return { status: error?.getStatus?.(), message: error?.message };
  };

  async function createDatabase(name: string, includeMeetings: boolean, users: Record<string, string>): Promise<Pool> {
    const url = new URL(process.env.CORE_CHAT_TEST_ADMIN_URL as string);
    await admin.query(`CREATE DATABASE "${name}"`);
    url.pathname = `/${name}`;
    const created = new Pool({ connectionString: url.toString(), max: 4 });
    const root = resolve(process.cwd(), '../../../migrations');
    await created.query(await readFile(resolve(root, 'tenant/0001-integration.sql'), 'utf8'));
    for (const migration of TENANT_CORE_MIGRATIONS) {
      if (!includeMeetings && migration.version === MEETING_MIGRATION) continue;
      await created.query(await readFile(resolve(root, migration.path), 'utf8'));
      // Chạy lại lần hai: migration phải chạy lại được.
      if (migration.version === MEETING_MIGRATION || migration.version === PARTICIPANT_MIGRATION) {
        await created.query(await readFile(resolve(root, migration.path), 'utf8'));
      }
    }
    for (const [id, name2] of Object.entries(users)) {
      await created.query(
        `INSERT INTO core_schema.users (id, username, full_name, email, password_hash, status, is_active) VALUES ($1, $2, $3, $2, 'x', 'active', true)`,
        [id, `${name2}@test.local`, name2],
      );
    }
    return created;
  }

  beforeAll(async () => {
    const url = new URL(process.env.CORE_CHAT_TEST_ADMIN_URL as string);
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Only local disposable PostgreSQL is allowed');
    admin = new Pool({ connectionString: url.toString(), max: 1 });
    poolA = await createDatabase(`core_meet_a_${suffix}`, true, { [ids.an]: 'An', [ids.binh]: 'Binh', [ids.chi]: 'Chi', [ids.nghi]: 'Nghi' });
    await poolA.query(`UPDATE core_schema.users SET status = 'disabled', is_active = false WHERE id = $1`, [ids.nghi]);
    // Sơ đồ tổ chức: Binh là "Trưởng phòng" (vị trí) thuộc "Hành chính" (đơn vị).
    const tree = randomUUID();
    const unit = randomUUID();
    const position = randomUUID();
    await poolA.query(`INSERT INTO core_schema.organization_trees (id, code, name) VALUES ($1, 'main', 'Chính')`, [tree]);
    await poolA.query(`INSERT INTO core_schema.organization_nodes (id, tree_id, parent_id, category, code, name) VALUES ($1, $2, NULL, 'unit', 'hc', 'Hành chính')`, [unit, tree]);
    await poolA.query(`INSERT INTO core_schema.organization_nodes (id, tree_id, parent_id, category, code, name) VALUES ($1, $2, $3, 'position', 'tp', 'Trưởng phòng')`, [position, tree, unit]);
    await poolA.query(`INSERT INTO core_schema.organization_node_assignments (id, node_id, user_id, is_primary) VALUES ($1, $2, $3, true)`, [randomUUID(), position, ids.binh]);
    poolB = await createDatabase(`core_meet_b_${suffix}`, true, { [outsider.userId]: 'Ngoai' });
    legacy = await createDatabase(`core_meet_old_${suffix}`, false, { [ids.an]: 'An' });
    const make = (pool: Pool) => new MeetingService(new TestDatabases(pool) as unknown as ChatDatabases, () => clock, () => codes.shift() ?? undefined as never, 'https://erp.test');
    service = make(poolA);
    serviceB = make(poolB);
    legacyService = make(legacy);
  }, 120_000);

  afterAll(async () => {
    await Promise.all([poolA?.end(), poolB?.end(), legacy?.end()]);
    if (admin) {
      for (const name of [`core_meet_a_${suffix}`, `core_meet_b_${suffix}`, `core_meet_old_${suffix}`]) {
        await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
      }
      await admin.end();
    }
  }, 60_000);

  it('tạo cuộc họp: mã 12 ký tự, link đầy đủ, người tạo là chủ; đọc theo mã (cả chữ hoa) bởi người khác cùng công ty', async () => {
    codes = ['a1b2c3d4e5f6'];
    const created = await service.create(an, { title: '  Họp   giao ban ', description: 'Chuẩn bị Q1', scheduledAt: '2026-12-07T09:00:00+07:00' });
    expect(created.code).toMatch(/^[0-9a-hjkmnp-tv-z]{12}$/);
    expect(created).toMatchObject({
      title: 'Họp giao ban',
      description: 'Chuẩn bị Q1',
      scheduledAt: '2026-12-07T02:00:00.000Z',
      createdBy: ids.an,
      createdByName: 'An',
      isOwner: true,
      path: `/meet/${created.code}`,
      url: `https://erp.test/meet/${created.code}`,
    });
    const seen = await service.byCode(binh, created.code.toUpperCase());
    expect(seen).toMatchObject({ id: created.id, title: 'Họp giao ban', isOwner: false, createdByName: 'An' });
    // Người khác không thấy trong "của tôi".
    expect((await service.mine(binh)).items).toHaveLength(0);
    expect((await service.mine(an)).items.map((item) => item.id)).toEqual([created.id]);
  });

  it('người công ty khác (DB khác) và mã sai/không có nhận cùng một 404, không lộ tên', async () => {
    const meeting = (await service.mine(an)).items[0]!;
    const other = await status(serviceB.byCode(outsider, meeting.code));
    const missing = await status(service.byCode(binh, 'zzzzzzzzzzzz'));
    const malformed = await status(service.byCode(binh, 'abc'));
    expect(other).toEqual(missing);
    expect(other).toEqual(malformed);
    expect(other.status).toBe(404);
    expect(other.message).toBe('Cuộc họp không tồn tại hoặc bạn không có quyền.');
    expect(other.message).not.toContain(meeting.title);
  });

  it('tạo: tên bắt buộc, mã trùng thì sinh mã khác, hết lượt thử thì 503', async () => {
    expect((await status(service.create(an, { title: '  ' }))).status).toBe(400);
    expect((await status(service.create(an, null))).status).toBe(400);
    const first = (await service.mine(an)).items[0]!;
    codes = [first.code, first.code, 'ab34cd56ef78'];
    const second = await service.create(an, { title: 'Họp thứ hai' });
    expect(second.code).toBe('ab34cd56ef78');
    codes = Array(6).fill(first.code);
    expect((await status(service.create(an, { title: 'Họp lỗi mã' }))).status).toBe(503);
  });

  it('danh sách của tôi: sắp diễn ra lên đầu theo giờ gần nhất, rồi mới tạo trước', async () => {
    const future = new Date(Date.now() + 3 * 86_400_000).toISOString();
    const sooner = new Date(Date.now() + 86_400_000).toISOString();
    codes = ['mmmmmmmmmm01'];
    await service.create(an, { title: 'Xa', scheduledAt: future });
    codes = ['mmmmmmmmmm02'];
    await service.create(an, { title: 'Gần', scheduledAt: sooner });
    const titles = (await service.mine(an)).items.map((item) => item.title);
    // Mọi cuộc có giờ dự kiến chưa qua đứng trước cuộc không có giờ / đã qua; trong nhóm đó gần nhất trước.
    expect(titles.indexOf('Gần')).toBeLessThan(titles.indexOf('Xa'));
    expect(titles.indexOf('Xa')).toBeLessThan(titles.indexOf('Họp thứ hai'));
    expect(titles).toContain('Họp giao ban');
  });

  it('hết hạn sau 30 ngày không dùng; mở link gia hạn (tối đa mỗi giờ một lần); hết hạn thì 404 và biến mất khỏi danh sách', async () => {
    codes = ['nnnnnnnnnn01'];
    const meeting = await service.create(an, { title: 'Sắp hết hạn' });
    await poolA.query(`UPDATE chat_schema.meetings SET last_used_at = now() - interval '29 days' WHERE id = $1`, [meeting.id]);
    const renewed = await service.byCode(binh, meeting.code);
    expect(Date.parse(renewed.expiresAt)).toBeGreaterThan(Date.now() + 29 * 86_400_000);
    const row = await poolA.query<{ fresh: boolean }>(`SELECT last_used_at > now() - interval '1 minute' AS fresh FROM chat_schema.meetings WHERE id = $1`, [meeting.id]);
    expect(row.rows[0]?.fresh).toBe(true);

    await poolA.query(`UPDATE chat_schema.meetings SET last_used_at = now() - interval '31 days' WHERE id = $1`, [meeting.id]);
    expect((await status(service.byCode(binh, meeting.code))).status).toBe(404);
    expect((await service.mine(an)).items.map((item) => item.id)).not.toContain(meeting.id);
  });

  it('thu hồi: chỉ người tạo; người khác/đã thu hồi/không có đều 404; sau thu hồi link không vào được', async () => {
    codes = ['pppppppppp01'];
    const meeting = await service.create(an, { title: 'Sẽ thu hồi' });
    expect((await status(service.revoke(binh, meeting.id))).status).toBe(404);
    expect((await service.byCode(binh, meeting.code)).id).toBe(meeting.id);
    expect(await service.revoke(an, meeting.id.toUpperCase())).toEqual({ id: meeting.id, revoked: true });
    expect((await status(service.byCode(binh, meeting.code))).status).toBe(404);
    expect((await status(service.byCode(an, meeting.code))).status).toBe(404);
    expect((await service.mine(an)).items.map((item) => item.id)).not.toContain(meeting.id);
    expect((await status(service.revoke(an, meeting.id))).status).toBe(404);
    expect((await status(service.revoke(an, 'khong-phai-uuid'))).status).toBe(404);
    expect((await status(service.revoke(an, randomUUID()))).status).toBe(404);
  });

  it('công ty khác không thu hồi được cuộc họp của công ty mình (id khác DB)', async () => {
    const meeting = (await service.mine(an)).items[0]!;
    expect((await status(serviceB.revoke(outsider, meeting.id))).status).toBe(404);
    expect((await service.byCode(binh, meeting.code)).id).toBe(meeting.id);
  });

  it('khách: tạo có "cho khách" thì người tạo nhận link khách (kèm mã công ty), người khác không; tra nội bộ theo công ty + mã', async () => {
    codes = ['gggggggggg01'];
    const meeting = await service.create(an, { title: 'Họp với đối tác', allowGuests: true });
    expect(meeting.allowGuests).toBe(true);
    expect(meeting.guestUrl).toBe(`https://erp.test/meet/${meeting.code}?org=${TENANT_A}`);
    const seenByOther = await service.byCode(binh, meeting.code);
    expect(seenByOther.allowGuests).toBe(true);
    expect(seenByOther.guestUrl).toBeUndefined();
    expect(await service.guestLookup(TENANT_A.toUpperCase(), meeting.code.toUpperCase())).toEqual({
      id: meeting.id,
      code: meeting.code,
      title: 'Họp với đối tác',
      createdBy: ids.an,
      tenantId: TENANT_A,
    });
    for (const [tenant, code] of [['khong-phai-uuid', meeting.code], [TENANT_A, 'sai'], [TENANT_A, 'zzzzzzzzzzzz']]) {
      expect((await status(service.guestLookup(tenant, code))).status).toBe(404);
    }
  });

  it('khách: mặc định tắt; chỉ người tạo bật/tắt được; tắt hoặc thu hồi thì tra cho khách 404', async () => {
    codes = ['gggggggggg02'];
    const meeting = await service.create(an, { title: 'Nội bộ' });
    expect(meeting.allowGuests).toBe(false);
    expect(meeting.guestUrl).toBeUndefined();
    expect((await status(service.guestLookup(TENANT_A, meeting.code))).status).toBe(404);
    expect((await status(service.update(binh, meeting.id, { allowGuests: true }))).status).toBe(404);
    expect((await status(service.update(an, meeting.id, { allowGuests: 'có' }))).status).toBe(400);
    expect((await status(service.update(an, meeting.id, {}))).status).toBe(400);
    const opened = await service.update(an, meeting.id, { allowGuests: true });
    expect(opened.guestUrl).toContain('?org=');
    expect((await service.guestLookup(TENANT_A, meeting.code)).id).toBe(meeting.id);
    expect((await service.update(an, meeting.id, { allowGuests: false })).allowGuests).toBe(false);
    expect((await status(service.guestLookup(TENANT_A, meeting.code))).status).toBe(404);
    await service.update(an, meeting.id, { allowGuests: true });
    await service.revoke(an, meeting.id);
    expect((await status(service.guestLookup(TENANT_A, meeting.code))).status).toBe(404);
    expect((await status(service.update(an, meeting.id, { allowGuests: true }))).status).toBe(404);
    expect((await status(service.create(an, { title: 'x', allowGuests: 'yes' }))).status).toBe(400);
  });

  it('giới hạn tần suất: 10 lần tạo mỗi phút, 60 lần tra mỗi phút, qua phút mới thì được lại', async () => {
    clock += 120_000;
    const limited = principal(randomUUID(), TENANT_A, 'Nhanh');
    await poolA.query(`INSERT INTO core_schema.users (id, username, full_name, email, password_hash, status, is_active) VALUES ($1, 'nhanh@test.local', 'Nhanh', 'nhanh@test.local', 'x', 'active', true)`, [limited.userId]);
    codes = Array.from({ length: 12 }, (_, index) => `qqqqqqqqq${String(index).padStart(3, '0')}`);
    for (let index = 0; index < 10; index += 1) await service.create(limited, { title: `Họp ${index}` });
    expect((await status(service.create(limited, { title: 'Họp 11' }))).status).toBe(429);
    for (let index = 0; index < 60; index += 1) await status(service.byCode(limited, 'zzzzzzzzzzzz'));
    expect((await status(service.byCode(limited, 'zzzzzzzzzzzz'))).status).toBe(429);
    clock += 61_000;
    expect((await status(service.byCode(limited, 'zzzzzzzzzzzz'))).status).toBe(404);
    codes = ['rrrrrrrrrr01'];
    await service.create(limited, { title: 'Họp sau phút' });
  });

  it('công ty chưa chạy migration 0037: danh sách rỗng, đọc 404, tạo 503 (không 500)', async () => {
    expect(await legacyService.mine(an)).toEqual({ items: [] });
    expect((await status(legacyService.byCode(an, 'k3m9x2tq7d4h'))).status).toBe(404);
    expect((await status(legacyService.create(an, { title: 'Họp' }))).status).toBe(503);
  });

  it('migration 0037 có ràng buộc: mã đúng 12 ký tự trong bảng chữ cái, mã duy nhất', async () => {
    const insert = (code: string) => poolA.query(`INSERT INTO chat_schema.meetings (code, title, created_by) VALUES ($1, 'x', $2)`, [code, ids.an]);
    await expect(insert('short')).rejects.toThrow();
    await expect(insert('ABCDEFGHJKMN')).rejects.toThrow();
    await expect(insert('abcdefghjkmi')).rejects.toThrow();
    await insert('tttttttttt01');
    await expect(insert('tttttttttt01')).rejects.toThrow();
  });

  it('người tham gia: mời người đang hoạt động, người tạo tự là chủ; người được mời thấy phòng (vai "invited", không có link khách); có tên + chức danh + đơn vị', async () => {
    codes = ['ssssssssss01'];
    const start = '2026-12-20T02:00:00.000Z';
    const meeting = await service.create(an, {
      title: 'Họp kế hoạch',
      scheduledAt: start,
      endAt: '2026-12-20T03:00:00.000Z',
      allowGuests: true,
      participantUserIds: [ids.binh.toUpperCase(), ids.binh, ids.an, ids.chi],
    });
    expect(meeting).toMatchObject({ role: 'owner', isOwner: true, endAt: '2026-12-20T03:00:00.000Z' });
    expect(meeting.participants.map((item) => item.userId).sort()).toEqual([ids.binh, ids.chi].sort());
    expect(meeting.participants.find((item) => item.userId === ids.binh)).toMatchObject({ name: 'Binh', positionName: 'Trưởng phòng', unitName: 'Hành chính' });
    expect(meeting.participants.find((item) => item.userId === ids.chi)).toMatchObject({ name: 'Chi', positionName: null, unitName: null });

    const invited = (await service.mine(binh)).items.find((item) => item.id === meeting.id);
    expect(invited).toMatchObject({ role: 'invited', isOwner: false, allowGuests: true, createdByName: 'An' });
    expect(invited?.guestUrl).toBeUndefined();
    // Người được mời không sửa/thu hồi/bật khách được.
    expect((await status(service.update(binh, meeting.id, { allowGuests: false }))).status).toBe(404);
    expect((await status(service.update(binh, meeting.id, { participantUserIds: [] }))).status).toBe(404);
    expect((await status(service.revoke(binh, meeting.id))).status).toBe(404);

    // Thông báo mời: một sự kiện outbox cho Binh + Chi (không gồm người tạo), bấm mở /meet/<mã>.
    const outbox = await poolA.query<{ payload: { type: string; payload: { recipientUserIds: string[]; deepLink: string; summary: string; actorName: string } } }>(
      `SELECT payload FROM integration_schema.outbox_events WHERE event_type = 'core.chat.meeting.invited' AND aggregate_id = $1`,
      [meeting.id],
    );
    expect(outbox.rows).toHaveLength(1);
    const event = outbox.rows[0]!.payload.payload;
    expect(event.recipientUserIds.sort()).toEqual([ids.binh, ids.chi].sort());
    expect(event.deepLink).toBe(`/meet/${meeting.code}`);
    expect(event.summary).toBe('An mời bạn họp trực tuyến: Họp kế hoạch lúc 09:00 ngày 20/12/2026');
  });

  it('người tham gia không hợp lệ (đã nghỉ, không tồn tại, sai dạng, quá nhiều) thì 400 và không tạo gì', async () => {
    const before = (await service.mine(an)).items.length;
    codes = ['ssssssssss02', 'ssssssssss03', 'ssssssssss04'];
    expect((await status(service.create(an, { title: 'Mời người nghỉ', participantUserIds: [ids.nghi] }))).status).toBe(400);
    expect((await status(service.create(an, { title: 'Mời người lạ', participantUserIds: [randomUUID()] }))).status).toBe(400);
    expect((await status(service.create(an, { title: 'Sai dạng', participantUserIds: ['abc'] }))).status).toBe(400);
    expect((await status(service.create(an, { title: 'Sai dạng', participantUserIds: 'abc' }))).status).toBe(400);
    expect((await status(service.create(an, { title: 'Quá nhiều', participantUserIds: Array.from({ length: 201 }, () => randomUUID()) }))).status).toBe(400);
    expect((await service.mine(an)).items.length).toBe(before);
  });

  it('giờ kết thúc: phải có giờ bắt đầu, sau giờ bắt đầu, tối đa 7 ngày; ràng buộc trong DB cũng chặn', async () => {
    const start = '2026-12-20T02:00:00.000Z';
    expect((await status(service.create(an, { title: 'x', endAt: '2026-12-20T03:00:00.000Z' }))).status).toBe(400);
    expect((await status(service.create(an, { title: 'x', scheduledAt: start, endAt: start }))).status).toBe(400);
    expect((await status(service.create(an, { title: 'x', scheduledAt: start, endAt: '2026-12-28T03:00:00.000Z' }))).status).toBe(400);
    expect((await status(service.create(an, { title: 'x', scheduledAt: start, endAt: 'sai' }))).status).toBe(400);
    await expect(
      poolA.query(`INSERT INTO chat_schema.meetings (code, title, created_by, scheduled_at, end_at) VALUES ('uuuuuuuuuu01', 'x', $1, $2, $2)`, [ids.an, start]),
    ).rejects.toThrow();
  });

  it('sửa người tham gia (chỉ người tạo): thay toàn bộ, chỉ người MỚI nhận thông báo, người bị bỏ không còn thấy phòng', async () => {
    codes = ['vvvvvvvvvv01'];
    const meeting = await service.create(an, { title: 'Họp sửa danh sách', participantUserIds: [ids.binh] });
    const updated = await service.update(an, meeting.id, { participantUserIds: [ids.chi] });
    expect(updated.participants.map((item) => item.userId)).toEqual([ids.chi]);
    expect((await service.mine(binh)).items.map((item) => item.id)).not.toContain(meeting.id);
    expect((await service.mine(chi)).items.find((item) => item.id === meeting.id)?.role).toBe('invited');
    const events = await poolA.query<{ payload: { payload: { recipientUserIds: string[] } } }>(
      `SELECT payload FROM integration_schema.outbox_events WHERE event_type = 'core.chat.meeting.invited' AND aggregate_id = $1 ORDER BY occurred_at`,
      [meeting.id],
    );
    expect(events.rows.map((row) => row.payload.payload.recipientUserIds)).toEqual([[ids.binh], [ids.chi]]);
    // Gửi lại đúng danh sách cũ: không ai mới, không thông báo thêm.
    await service.update(an, meeting.id, { participantUserIds: [ids.chi] });
    const again = await poolA.query(`SELECT 1 FROM integration_schema.outbox_events WHERE event_type = 'core.chat.meeting.invited' AND aggregate_id = $1`, [meeting.id]);
    expect(again.rowCount).toBe(2);
    expect((await status(service.update(an, meeting.id, { participantUserIds: [ids.nghi] }))).status).toBe(400);
  });

  it('người biết link mà không được mời: đọc theo mã có vai "link"', async () => {
    codes = ['wwwwwwwwww01'];
    const meeting = await service.create(an, { title: 'Họp mở' });
    expect((await service.byCode(chi, meeting.code)).role).toBe('link');
  });
});
