import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createPostgresPool } from '@enterprise-platform/adapter-database';
import { ChatService } from '../application/chat.service.js';
import { ProjectService } from '../application/project.service.js';
import { WorkItemService } from '../application/work-item.service.js';
import type { WorkspaceActor } from '../application/workspace.application.js';
import { PostgresWorkspaceStore } from './postgres-workspace-store.js';

const adminUrl = process.env.WORKSPACE_TEST_ADMIN_URL;
const integration = adminUrl ? describe : describe.skip;

/** Migration của tenant theo thứ tự đăng ký: core, integration, rồi workspace (như khi bật phân hệ). */
async function registeredMigrations(): Promise<string[]> {
  const source = await readFile(
    resolve(process.cwd(), '../../../packages/platform/entitlement/src/lib/tenant-migrations.ts'),
    'utf8',
  );
  const pathsBetween = (from: string, to: string) => {
    const start = source.indexOf(from);
    const end = source.indexOf(to, start + 1);
    return [...source.slice(start, end === -1 ? undefined : end).matchAll(/path:\s*'([^']+)'/g)].map((m) => m[1]);
  };
  return [
    ...pathsBetween('export const TENANT_CORE_MIGRATIONS', 'export const TENANT_MODULE_MIGRATIONS'),
    'tenant/0001-integration.sql',
    ...pathsBetween('  workspace: [', '  shared: ['),
  ];
}

/** Hộp thư theo SỐ TRANG của tab "Dự án & Công việc": tổng, thứ tự, ghim, tìm không dấu, lọc, quá cuối: SQL thật (PostgreSQL). */
integration('Workspace: hộp thư chat phân trang theo số trang (PostgreSQL)', () => {
  const databaseName = 'ws_test_' + randomUUID().replace(/-/g, '');
  const tenantId = randomUUID();
  const [owner, member, mentionedBy, outsider] = Array.from({ length: 4 }, () => randomUUID());
  const actor: WorkspaceActor = {
    tenantId,
    userId: owner,
    displayName: 'Chủ nhiệm',
    isTenantAdmin: false,
    canManage: false,
    canWriteTasks: true,
    canWriteDocuments: true,
    canDeleteDocuments: true,
  };
  const as = (userId: string): WorkspaceActor => ({ ...actor, userId });
  let admin: ReturnType<typeof createPostgresPool>;
  let pool: ReturnType<typeof createPostgresPool>;
  let store: PostgresWorkspaceStore;
  let items: WorkItemService;
  let chat: ChatService;
  let projectA: string;
  let projectB: string;
  const channelOf = new Map<string, string>();
  const titleOf = new Map<string, string>();

  beforeAll(async () => {
    const url = new URL(adminUrl as string);
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Only local disposable PostgreSQL is allowed');
    admin = createPostgresPool(url.toString());
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    url.pathname = '/' + databaseName;
    pool = createPostgresPool(url.toString());
    for (const path of await registeredMigrations())
      await pool.query(await readFile(resolve(process.cwd(), '../../../migrations', path), 'utf8'));
    store = new PostgresWorkspaceStore({ require: () => ({}) } as never, { forTenant: async () => pool } as never);
    items = new WorkItemService(store, new ProjectService(store));
    chat = new ChatService(store, new ProjectService(store));
    projectA = await newProject('PG-A', 'Dự án Đàm phán PPA');
    projectB = await newProject('PG-B', 'Dự án Kho vận');
  }, 180_000);

  afterAll(async () => {
    await pool?.end();
    if (admin) {
      if (!/^ws_test_[a-f0-9]{32}$/.test(databaseName)) throw new Error('Invalid test database');
      await admin.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      await admin.end();
    }
  }, 60_000);

  async function newProject(code: string, name: string) {
    const id = (await store.project.create(tenantId, owner, { code, name } as never)).id;
    await store.member.replaceAll(tenantId, id, owner, [
      { userId: owner, role: 'owner' },
      { userId: member, role: 'member' },
      { userId: mentionedBy, role: 'member' },
    ]);
    return id;
  }

  async function say(entityType: 'project' | 'work_item', entityId: string, project: string, body: string, mentions: string[] = []) {
    const channel = await store.chat.ensureChannel(tenantId, owner, { entityType, entityId, projectId: project });
    channelOf.set(entityId, channel.id);
    return store.chat.sendMessage(tenantId, owner, { channelId: channel.id, body, mentions });
  }

  /** 25 công việc ở dự án A (tin cũ → mới theo thứ tự tạo) + 3 ở dự án B + kênh chung của dự án A. */
  const inboxPage = (userId: string, query: { page: number; limit?: number; q?: string; filter?: string; projectId?: string }) =>
    chat.inbox(as(userId), query);

  it('nạp dữ liệu: 25 công việc ở dự án A, 3 ở dự án B và kênh chung của dự án A', async () => {
    const titles = [
      'Thanh toán vé máy bay',
      ...Array.from({ length: 24 }, (_, index) => `Việc số ${index + 1}`),
    ];
    for (const title of titles) {
      const task = await items.create(actor, { projectId: projectA, title, assigneeUserId: member } as never);
      titleOf.set(task.id, title);
      await say('work_item', task.id, projectA, `Tin của ${title}`);
    }
    for (const title of ['Nhập kho đợt 1', 'Nhập kho đợt 2', 'Xuất kho']) {
      const task = await items.create(actor, { projectId: projectB, title, assigneeUserId: member } as never);
      await say('work_item', task.id, projectB, `Tin của ${title}`);
    }
    await say('project', projectA, projectA, 'Họp tuần này lúc 9h');
    expect(channelOf.size).toBe(25 + 3 + 1);
  }, 120_000);

  it('chia trang đúng: tổng, số trang, không trùng không sót, kênh mới nhất trước; kênh chung của dự án cũng có mặt', async () => {
    const first = await inboxPage(member, { page: 1, limit: 10 });
    expect(first).toMatchObject({ total: 29, page: 1, pageCount: 3, pageSize: 10, hasMore: true, nextBefore: null });
    const second = await inboxPage(member, { page: 2, limit: 10 });
    const third = await inboxPage(member, { page: 3, limit: 10 });
    expect([first.items.length, second.items.length, third.items.length]).toEqual([10, 10, 9]);
    expect(third.hasMore).toBe(false);
    const ids = [...first.items, ...second.items, ...third.items].map((entry) => entry.channelId);
    expect(new Set(ids).size).toBe(29);
    const times = [...first.items, ...second.items, ...third.items].map((entry) => Date.parse(entry.lastMessageAt));
    expect(times).toEqual([...times].sort((a, b) => b - a));
    // Tin gửi sau cùng là kênh chung của dự án A: đứng đầu trang 1.
    expect(first.items[0]).toMatchObject({ kind: 'project', projectId: projectA });
  });

  it('kênh ghim đứng đầu trang 1 rồi mới tới mới nhất; bỏ ghim thì về chỗ cũ', async () => {
    const oldest = [...channelOf.entries()].find(([entityId]) => titleOf.get(entityId) === 'Thanh toán vé máy bay');
    expect(oldest).toBeDefined();
    await store.chat.updateChannelPrefs(tenantId, member, (oldest as [string, string])[1], { pinned: true });
    const first = await inboxPage(member, { page: 1, limit: 10 });
    expect(first.items[0]).toMatchObject({ workItemTitle: 'Thanh toán vé máy bay', pinnedAt: expect.any(String) });
    expect(first.total).toBe(29);
    await store.chat.updateChannelPrefs(tenantId, member, (oldest as [string, string])[1], { pinned: false });
    const last = await inboxPage(member, { page: 3, limit: 10 });
    expect(last.items.at(-1)?.workItemTitle).toBe('Thanh toán vé máy bay');
  });

  it('xin trang quá cuối thì trả trang cuối; số trang sai thì báo lỗi', async () => {
    const beyond = await inboxPage(member, { page: 99, limit: 10 });
    expect(beyond).toMatchObject({ page: 3, pageCount: 3, hasMore: false });
    expect(beyond.items).toHaveLength(9);
    await expect(inboxPage(member, { page: 0 })).rejects.toThrow();
    await expect(inboxPage(member, { page: 1, filter: 'bậy' })).rejects.toThrow();
    await expect(inboxPage(member, { page: 1, projectId: 'không-phải-uuid' })).rejects.toThrow();
  });

  it('tìm không dấu theo tên/mã công việc, tên dự án và tên gợi nhớ; tổng theo kết quả tìm', async () => {
    const byTitle = await inboxPage(member, { page: 1, limit: 10, q: 'thanh toan ve' });
    expect(byTitle.total).toBe(1);
    expect(byTitle.items[0]?.workItemTitle).toBe('Thanh toán vé máy bay');
    // Tên dự án có dấu, gõ không dấu và khác chữ hoa: 25 việc + kênh chung = 26 kênh của dự án A.
    expect((await inboxPage(member, { page: 1, limit: 50, q: 'DAM PHAN ppa' })).total).toBe(26);
    expect((await inboxPage(member, { page: 1, limit: 50, q: 'kho van' })).total).toBe(3);
    // Kênh chung của dự án tìm được bằng "trao doi chung".
    expect((await inboxPage(member, { page: 1, q: 'trao doi chung' })).total).toBe(1);
    // Tên gợi nhớ riêng.
    const target = [...channelOf.entries()].find(([entityId]) => titleOf.get(entityId) === 'Việc số 3') as [string, string];
    await store.chat.updateChannelPrefs(tenantId, member, target[1], { alias: 'Sếp dặn gấp' });
    const byAlias = await inboxPage(member, { page: 1, q: 'sep dan' });
    expect(byAlias.total).toBe(1);
    expect(byAlias.items[0]).toMatchObject({ workItemTitle: 'Việc số 3', alias: 'Sếp dặn gấp' });
    expect((await inboxPage(member, { page: 1, q: 'không có chữ này đâu' })).total).toBe(0);
  });

  it('lọc theo dự án', async () => {
    const onlyB = await inboxPage(member, { page: 1, limit: 50, projectId: projectB });
    expect(onlyB.total).toBe(3);
    expect(onlyB.items.every((entry) => entry.projectId === projectB)).toBe(true);
  });

  it('lọc Chưa đọc và Có @ theo con trỏ đọc; đọc rồi thì rời khỏi bộ lọc; tự đánh dấu chưa đọc vẫn tính', async () => {
    const all = await inboxPage(member, { page: 1, limit: 50 });
    // Mọi kênh đều có tin của owner mà member chưa đọc.
    const unread = await inboxPage(member, { page: 1, limit: 50, filter: 'unread' });
    expect(unread.total).toBe(29);
    expect((await inboxPage(member, { page: 1, filter: 'mentions' })).total).toBe(0);

    const vietnamese = all.items.find((entry) => entry.workItemTitle === 'Việc số 5') as (typeof all.items)[number];
    const channelId = vietnamese.channelId;
    // Owner nhắc tên member trong kênh "Việc số 5".
    const taskId = [...channelOf.entries()].find(([, id]) => id === channelId)?.[0] as string;
    const asked = await say('work_item', taskId, projectA, 'Nhờ anh xem giúp', [member]);
    const mentions = await inboxPage(member, { page: 1, filter: 'mentions' });
    expect(mentions.total).toBe(1);
    expect(mentions.items[0]).toMatchObject({ workItemTitle: 'Việc số 5', unreadMentions: 1 });

    // Member đọc tới tin cuối của một kênh: kênh đó rời bộ lọc Chưa đọc.
    await store.chat.markRead(tenantId, channelId, member, asked.id);
    expect((await inboxPage(member, { page: 1, limit: 50, filter: 'unread' })).total).toBe(28);
    expect((await inboxPage(member, { page: 1, filter: 'mentions' })).total).toBe(0);
    // Tự đánh dấu chưa đọc: lại hiện ở bộ lọc Chưa đọc.
    await store.chat.updateChannelPrefs(tenantId, member, channelId, { markedUnread: true });
    expect((await inboxPage(member, { page: 1, limit: 50, filter: 'unread' })).total).toBe(29);
  });

  it('kênh ẩn không có trong tổng; người ngoài dự án không thấy gì; tổng không đổi khi đổi cỡ trang', async () => {
    const target = [...channelOf.entries()].find(([entityId]) => titleOf.get(entityId) === 'Việc số 10') as [string, string];
    await store.chat.updateChannelPrefs(tenantId, member, target[1], { hidden: true });
    expect((await inboxPage(member, { page: 1, limit: 5 })).total).toBe(28);
    expect((await inboxPage(member, { page: 2, limit: 12 })).total).toBe(28);
    expect((await inboxPage(outsider, { page: 1, limit: 10 })).total).toBe(0);
    expect((await inboxPage(outsider, { page: 1, limit: 10 })).items).toEqual([]);
  });

  it('danh sách dự án cho ô lọc: chỉ dự án mình là thành viên và đã có trao đổi, tên A→Z', async () => {
    expect((await chat.inboxProjects(as(member))).map((entry) => entry.name)).toEqual(['Dự án Đàm phán PPA', 'Dự án Kho vận']);
    expect(await chat.inboxProjects(as(outsider))).toEqual([]);
    const empty = await newProject('PG-C', 'Dự án chưa có trao đổi');
    expect((await chat.inboxProjects(as(member))).some((entry) => entry.id === empty)).toBe(false);
  });
});
