import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseMessageCryptoConfig, setMessageCryptoConfigForTests } from '@enterprise-platform/contracts-integration/message-crypto';
import { Pool } from 'pg';
import { PostgresAssistantInbox, stableUuid, type DraftNotice } from './realtime-assistant';

// Opt-in: tạo và xoá CHỈ database ngẫu nhiên tên assistant_test_*, trên máy chủ PostgreSQL cục bộ.
const integration = process.env.ASSISTANT_TEST_ADMIN_URL ? describe : describe.skip;

integration('Hộp thông báo của trợ lý máy tính (core 0034) trên PostgreSQL', () => {
  const databaseName = 'assistant_test_' + randomUUID().replace(/-/g, '');
  const user = randomUUID();
  const other = randomUUID();
  let admin: Pool;
  let pool: Pool;
  let inbox: PostgresAssistantInbox;

  const notice = (key: string, over: Partial<DraftNotice> = {}): DraftNotice => ({
    id: stableUuid(key),
    category: 'chat',
    title: `Tin ${key}`,
    body: 'Nội dung',
    link: '/dashboard#chat/x',
    occurredAt: new Date().toISOString(),
    ...over,
  });

  beforeAll(async () => {
    const url = new URL(process.env.ASSISTANT_TEST_ADMIN_URL as string);
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Test tích hợp chỉ chạy trên PostgreSQL cục bộ dùng một lần.');
    admin = new Pool({ connectionString: url.toString() });
    await admin.query(`CREATE DATABASE ${databaseName}`);
    url.pathname = `/${databaseName}`;
    pool = new Pool({ connectionString: url.toString() });
    await pool.query('CREATE SCHEMA core_schema');
    const migration = await readFile(resolve(process.cwd(), '../../migrations/tenant/core/0034-desktop-notices.sql'), 'utf8');
    await pool.query(`BEGIN; ${migration}; COMMIT;`);
    inbox = new PostgresAssistantInbox(async () => pool, 1);
  });

  afterAll(async () => {
    await pool?.end();
    await admin?.query(`DROP DATABASE IF EXISTS ${databaseName}`);
    await admin?.end();
  });

  it('ghi một lần cho mỗi (người, mã); ghi lại thì trả false', async () => {
    expect(await inbox.add('t', user, notice('a1'))).toBe(true);
    expect(await inbox.add('t', user, notice('a1'))).toBe(false);
    // Cùng mã nhưng người khác vẫn được ghi.
    expect(await inbox.add('t', other, notice('a1'))).toBe(true);
  });

  it('bảng chặn đường dẫn không tương đối', async () => {
    await expect(pool.query(`INSERT INTO core_schema.desktop_notices (id, user_id, category, title, link) VALUES ($1, $2, 'chat', 't', 'https://evil.test')`, [randomUUID(), user])).rejects.toBeDefined();
    await expect(pool.query(`INSERT INTO core_schema.desktop_notices (id, user_id, category, title, link) VALUES ($1, $2, 'chat', 't', '//evil.test')`, [randomUUID(), user])).rejects.toBeDefined();
    await expect(pool.query(`INSERT INTO core_schema.desktop_notices (id, user_id, category, title, link) VALUES ($1, $2, 'khac', 't', '/x')`, [randomUUID(), user])).rejects.toBeDefined();
  });

  it('bù theo mốc: cũ → mới, chỉ của người đó; không có mốc thì lấy mới nhất; mốc không còn thì lấy mới nhất', async () => {
    const who = randomUUID();
    for (let index = 1; index <= 5; index += 1) await inbox.add('t', who, notice(`b${index}`, { title: `Tin ${index}` }));
    await inbox.add('t', other, notice('b-khac'));

    const latest = await inbox.list('t', who, undefined, 100);
    expect(latest.items.map((item) => item.title)).toEqual(['Tin 1', 'Tin 2', 'Tin 3', 'Tin 4', 'Tin 5']);
    expect(latest.hasMore).toBe(false);
    expect(latest.items.every((item) => item.alert === false)).toBe(true);

    const afterThree = await inbox.list('t', who, stableUuid('b3'), 100);
    expect(afterThree.items.map((item) => item.title)).toEqual(['Tin 4', 'Tin 5']);

    // Giới hạn nhỏ: không mốc thì lấy phần mới nhất; có mốc thì lấy phần kế tiếp và báo còn nữa.
    expect((await inbox.list('t', who, undefined, 2)).items.map((item) => item.title)).toEqual(['Tin 4', 'Tin 5']);
    const page = await inbox.list('t', who, stableUuid('b1'), 2);
    expect(page.items.map((item) => item.title)).toEqual(['Tin 2', 'Tin 3']);
    expect(page.hasMore).toBe(true);

    expect((await inbox.list('t', who, randomUUID(), 100)).items).toHaveLength(5);
    expect((await inbox.list('t', who, 'không-phải-uuid', 100)).items).toHaveLength(5);
  });

  it('cuộn xuống tải thêm: trang cũ hơn mốc, lọc theo mục, cũ → mới, báo còn cũ hơn', async () => {
    const who = randomUUID();
    for (let index = 1; index <= 7; index += 1) {
      await inbox.add('t', who, notice(`p${index}`, { title: `Tin ${index}`, category: index % 2 === 0 ? 'chat' : 'work_chat' }));
    }
    // Không có mốc: trang mới nhất.
    const first = await inbox.listOlder('t', who, undefined, undefined, 3);
    expect(first.items.map((item) => item.title)).toEqual(['Tin 5', 'Tin 6', 'Tin 7']);
    expect(first.hasMore).toBe(true);
    // Mốc là mục cũ nhất của trang trước.
    const second = await inbox.listOlder('t', who, first.items[0].id, undefined, 3);
    expect(second.items.map((item) => item.title)).toEqual(['Tin 2', 'Tin 3', 'Tin 4']);
    expect(second.hasMore).toBe(true);
    const third = await inbox.listOlder('t', who, second.items[0].id, undefined, 3);
    expect(third.items.map((item) => item.title)).toEqual(['Tin 1']);
    expect(third.hasMore).toBe(false);
    // Lọc theo mục: chỉ chat (Tin 2, 4, 6).
    const chats = await inbox.listOlder('t', who, undefined, 'chat', 2);
    expect(chats.items.map((item) => item.title)).toEqual(['Tin 4', 'Tin 6']);
    expect(chats.hasMore).toBe(true);
    expect((await inbox.listOlder('t', who, chats.items[0].id, 'chat', 2)).items.map((item) => item.title)).toEqual(['Tin 2']);
    // Mốc lạ hoặc của người khác: không lộ dữ liệu.
    expect((await inbox.listOlder('t', who, randomUUID(), undefined, 3)).items).toEqual([]);
    expect((await inbox.listOlder('t', other, first.items[0].id, undefined, 3)).items).toEqual([]);
    expect((await inbox.listOlder('t', who, 'khong-phai-uuid', undefined, 3)).items).toEqual([]);
  });

  it('dọn: bỏ mục quá 14 ngày và giữ tối đa 500 mục mỗi người', async () => {
    const who = randomUUID();
    await pool.query(
      `INSERT INTO core_schema.desktop_notices (id, user_id, category, title, link, occurred_at)
       VALUES ($1, $2, 'chat', 'cũ', '/x', now() - interval '15 days')`,
      [randomUUID(), who],
    );
    await pool.query(
      `INSERT INTO core_schema.desktop_notices (id, user_id, category, title, link)
       SELECT gen_random_uuid(), $1, 'chat', 'bulk ' || g, '/x' FROM generate_series(1, 520) g`,
      [who],
    );
    await inbox.add('t', who, notice('kich-hoat-don'));
    await new Promise((done) => setTimeout(done, 300));
    const counted = await pool.query<{ n: string; old: string }>(
      `SELECT count(*)::text n, count(*) FILTER (WHERE title = 'cũ')::text old FROM core_schema.desktop_notices WHERE user_id = $1`,
      [who],
    );
    expect(Number(counted.rows[0].old)).toBe(0);
    expect(Number(counted.rows[0].n)).toBeLessThanOrEqual(500);
    expect(Number(counted.rows[0].n)).toBeGreaterThan(490);
  });

  it('công ty chưa chạy migration: ghi coi như đã giao (không ném), đọc trả rỗng', async () => {
    const bare = new PostgresAssistantInbox(async () => ({ query: async () => Promise.reject(Object.assign(new Error('relation does not exist'), { code: '42P01' })) }) as never);
    expect(await bare.add('t', user, notice('z'))).toBe(true);
    expect(await bare.list('t', user, undefined, 10)).toEqual({ items: [], hasMore: false });
  });
});

integration('Trợ lý: thông báo chuông CŨ và trạng thái đã đọc (core 0008 + 0034 + 0035)', () => {
  const databaseName = 'assistant_test_' + randomUUID().replace(/-/g, '');
  const user = randomUUID();
  const neighbour = randomUUID();
  let admin: Pool;
  let pool: Pool;
  let inbox: PostgresAssistantInbox;
  let sequence = 0;

  async function bell(userId: string, title: string, options: { minutesAgo?: number; daysAgo?: number; read?: boolean; expired?: boolean } = {}) {
    const id = randomUUID();
    sequence += 1;
    const ago = `${options.daysAgo ?? 0} days ${options.minutesAgo ?? 0} minutes`;
    await pool.query(
      `INSERT INTO notification_schema.notifications
         (id, user_id, module, category, priority, title, body, deep_link, source_type, source_id, sequence, created_at, read_at, expires_at)
       VALUES ($1, $2, 'procedure', 'result', 'informational', $3, 'Nội dung', '/modules/procedure#workspace/abc', 'test', $8, $4,
               now() - $5::interval, CASE WHEN $6 THEN now() ELSE NULL END,
               CASE WHEN $7 THEN now() - interval '1 minute' ELSE now() + interval '90 days' END)`,
      [id, userId, title, sequence, ago, options.read === true, options.expired === true, id],
    );
    return id;
  }

  beforeAll(async () => {
    const url = new URL(process.env.ASSISTANT_TEST_ADMIN_URL as string);
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Test tích hợp chỉ chạy trên PostgreSQL cục bộ dùng một lần.');
    admin = new Pool({ connectionString: url.toString() });
    await admin.query(`CREATE DATABASE ${databaseName}`);
    url.pathname = `/${databaseName}`;
    pool = new Pool({ connectionString: url.toString() });
    await pool.query('CREATE SCHEMA core_schema; CREATE TABLE core_schema.users (id uuid PRIMARY KEY)');
    for (const file of ['0008-notifications.sql', '0034-desktop-notices.sql', '0035-desktop-notices-read.sql']) {
      const migration = await readFile(resolve(process.cwd(), `../../migrations/tenant/core/${file}`), 'utf8');
      await pool.query(`BEGIN; ${migration}; COMMIT;`);
    }
    await pool.query('INSERT INTO core_schema.users (id) VALUES ($1), ($2)', [user, neighbour]);
    inbox = new PostgresAssistantInbox(async () => pool, 1000);
  });

  afterAll(async () => {
    await pool?.end();
    await admin?.query(`DROP DATABASE IF EXISTS ${databaseName}`);
    await admin?.end();
  });

  it('đồng bộ lần đầu: có cả thông báo cũ (14 ngày), đúng trạng thái đã đọc, không lấy của người khác, quá hạn hay quá cũ', async () => {
    const readOne = await bell(user, 'Đã đọc trên web', { minutesAgo: 30, read: true });
    const unread = await bell(user, 'Chưa đọc', { minutesAgo: 10 });
    await bell(user, 'Quá 14 ngày', { daysAgo: 20 });
    await bell(user, 'Hết hạn', { minutesAgo: 5, expired: true });
    await bell(neighbour, 'Của người khác', { minutesAgo: 5 });

    const first = await inbox.list('t', user, undefined, 100);
    expect(first.items.map((item) => item.title)).toEqual(['Đã đọc trên web', 'Chưa đọc']);
    expect(first.items.map((item) => Boolean(item.read))).toEqual([true, false]);
    expect(first.items.every((item) => item.category === 'notification' && item.alert === false)).toBe(true);
    expect(first.items[1].id).toBe(stableUuid(`n:${unread}`));
    expect(first.items[0].link).toBe('/modules/procedure#workspace/abc');

    // Gọi lại không nhân đôi; thông báo mới giao trực tiếp cùng nguồn cũng không nhân đôi.
    await inbox.list('t', user, undefined, 100);
    expect(await inbox.add('t', user, { id: stableUuid(`n:${unread}`), sourceId: unread, category: 'notification', title: 'Chưa đọc', body: 'Nội dung', link: '/x', occurredAt: new Date().toISOString() })).toBe(false);
    expect((await inbox.list('t', user, undefined, 100)).items).toHaveLength(2);

    // Đọc trên web sau đó: trợ lý thấy đã đọc khi tải lại.
    await pool.query('UPDATE notification_schema.notifications SET read_at = now() WHERE id = $1', [unread]);
    const older = await inbox.listOlder('t', user, undefined, 'notification', 30);
    expect(older.items.every((item) => item.read === true)).toBe(true);
    expect(readOne).toBeTruthy();
  });

  it('hộp đã có tin chat (đồng bộ bằng mốc) mà chưa có chuông gắn nguồn: vẫn bù thông báo cũ', async () => {
    const who = randomUUID();
    await pool.query('INSERT INTO core_schema.users (id) VALUES ($1)', [who]);
    await inbox.add('t', who, { id: stableUuid('c:old-chat'), category: 'chat', title: 'Tin chat', body: '', link: '/dashboard#chat/x', occurredAt: new Date().toISOString() });
    const chatId = stableUuid('c:old-chat');
    await bell(who, 'Hồ sơ đã qua bước', { minutesAgo: 3 });
    const page = await inbox.list('t', who, chatId, 100);
    expect(page.items.map((item) => item.title)).toEqual(['Hồ sơ đã qua bước']);
    // Lần sau theo mốc mới không bù lại.
    expect((await inbox.list('t', who, page.items[0].id, 100)).items).toEqual([]);
  });

  it('thông báo chuông bị xoá vì việc đã xong: bản sao trong hộp cũng bị xoá, chỉ của người đó, mục khác và tin chat giữ nguyên; xoá lại êm', async () => {
    const who = randomUUID();
    await pool.query('INSERT INTO core_schema.users (id) VALUES ($1)', [who]);
    const gone = await bell(who, 'Đến lượt bạn xử lý', { minutesAgo: 4 });
    const kept = await bell(who, 'Việc khác', { minutesAgo: 3 });
    const neighbours = await bell(neighbour, 'Việc của người khác', { minutesAgo: 3 });
    await inbox.add('t', who, { id: stableUuid('c:chat-1'), category: 'chat', title: 'Tin chat', body: '', link: '/dashboard#chat/x', occurredAt: new Date().toISOString() });
    expect((await inbox.list('t', who, undefined, 100)).items).toHaveLength(3);

    // Mã gốc của người khác không xoá được mục của người này.
    expect(await inbox.removeBySource('t', who, [neighbours])).toBe(0);
    expect(await inbox.removeBySource('t', who, [gone])).toBe(1);
    // Chuông đã xoá thông báo đó (nếu còn, lần liệt kê sau sẽ bù lại từ chuông).
    await pool.query('DELETE FROM notification_schema.notifications WHERE id = $1', [gone]);
    expect((await inbox.list('t', who, undefined, 100)).items.map((item) => item.title).sort()).toEqual(['Tin chat', 'Việc khác']);
    expect(kept).toBeTruthy();
    // Xoá lại, hay danh sách rỗng: không lỗi, không xoá thêm.
    expect(await inbox.removeBySource('t', who, [gone])).toBe(0);
    expect(await inbox.removeBySource('t', who, [])).toBe(0);
    expect((await inbox.list('t', neighbour, undefined, 100)).items.some((item) => item.title === 'Việc của người khác')).toBe(true);
  });

  it('trợ lý báo đã đọc rồi hỏi trạng thái: đọc theo mã hoặc cả mục, chỉ của người đó; mục không còn trong hộp báo là đã gỡ', async () => {
    const who = randomUUID();
    const notice = (key: string, over: Partial<DraftNotice> = {}): DraftNotice => ({
      id: stableUuid(key),
      category: 'chat',
      title: `Tin ${key}`,
      body: 'Nội dung',
      link: '/dashboard#chat/x',
      occurredAt: new Date().toISOString(),
      ...over,
    });
    await pool.query('INSERT INTO core_schema.users (id) VALUES ($1)', [who]);
    const a = notice('read-a');
    const b = notice('read-b');
    const c = notice('read-c', { category: 'work_chat' });
    for (const item of [a, b, c]) await inbox.add('t', who, item);
    await inbox.add('t', neighbour, a);
    const ids = [a.id, b.id, c.id];

    expect(await inbox.stateOf('t', who, ids)).toEqual({ read: [], removed: [] });
    expect(await inbox.markRead('t', who, { ids: [a.id] })).toBe(1);
    expect(await inbox.markRead('t', who, { ids: [a.id] })).toBe(0);
    expect((await inbox.stateOf('t', who, ids)).read).toEqual([a.id]);
    // Cả mục chat: chỉ b, không đụng c (work_chat) và không đụng người khác.
    expect(await inbox.markRead('t', who, { category: 'chat' })).toBe(1);
    expect((await inbox.stateOf('t', who, ids)).read.sort()).toEqual([a.id, b.id].sort());
    expect((await inbox.stateOf('t', neighbour, [a.id])).read).toEqual([]);
    // Mã lạ / không phải uuid: bỏ qua; mã không còn trong hộp: báo đã gỡ.
    const gone = randomUUID();
    expect(await inbox.stateOf('t', who, [c.id, gone, 'khong-phai-uuid'])).toEqual({ read: [], removed: [gone] });
    expect(await inbox.markRead('t', who, { ids: ['khong-phai-uuid'] })).toBe(0);
  });
  it('mã hoá khi lưu: tiêu đề/nội dung trong hộp là bản mã, trợ lý vẫn nhận bản rõ', async () => {
    await pool.query(`CREATE TABLE IF NOT EXISTS core_schema.message_encryption_keys (
      version integer PRIMARY KEY, wrapped_key text NOT NULL, kek_version varchar(32) NOT NULL, label varchar(64),
      is_active boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT now(), rewrapped_at timestamptz, retired_at timestamptz)`);
    await pool.query(`ALTER TABLE core_schema.desktop_notices ALTER COLUMN title TYPE text, ALTER COLUMN body TYPE text`);
    setMessageCryptoConfigForTests(parseMessageCryptoConfig({ CHAT_ENCRYPTION: 'on', CHAT_ENCRYPTION_KEYS: `v1:${randomBytes(32).toString('base64')}` }));
    try {
      const who = randomUUID();
      expect(await inbox.add('t', who, { id: stableUuid('enc1'), category: 'chat', title: 'Tin mới từ An', body: 'Báo giá hợp đồng tháng 12', link: '/dashboard#chat/x', occurredAt: new Date().toISOString() })).toBe(true);
      const row = (await pool.query<{ title: string; body: string }>(`SELECT title, body FROM core_schema.desktop_notices WHERE user_id = $1`, [who])).rows[0]!;
      expect(row.title.startsWith('enc:v1:')).toBe(true);
      expect(row.body.startsWith('enc:v1:')).toBe(true);
      const listed = await inbox.list('t', who, undefined, 10);
      expect(listed.items.map((item) => [item.title, item.body])).toEqual([['Tin mới từ An', 'Báo giá hợp đồng tháng 12']]);
      expect((await inbox.listOlder('t', who, undefined, undefined, 10)).items[0]?.body).toBe('Báo giá hợp đồng tháng 12');
    } finally {
      setMessageCryptoConfigForTests(null);
    }
  });
});
